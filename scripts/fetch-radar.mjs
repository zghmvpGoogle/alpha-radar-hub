#!/usr/bin/env node
/**
 * Official zero-risk open-source & developer-tool radar collector (`pnpm run fetch:radar`).
 *
 * Signal sources (100% official public APIs, zero scraping):
 * 1. GitHub REST API: recently created (<= 7 days) high-velocity repositories
 *    (`created:>=YYYY-MM-DD stars:>=25`), enriched with top-level directory tree
 *    signals and README excerpts (first 3000 chars) for anti-wrapper auditing.
 * 2. Hacker News Algolia API: top `Show HN` launches in the last 72 hours.
 *
 * Outputs normalized candidates to `data/snapshots/radar-candidates.json`.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const OUT_PATH = path.join(ROOT_DIR, 'data', 'snapshots', 'radar-candidates.json');
const GITHUB_API_BASE = 'https://api.github.com';
const HN_ALGOLIA_BASE = 'https://hn.algolia.com/api/v1';

const GITHUB_WINDOW_DAYS = 7;
const GITHUB_MIN_STARS = 25;
const GITHUB_TOP_LIMIT = 14;
const HN_WINDOW_HOURS = 72;
const HN_TOP_LIMIT = 8;
const README_MAX_CHARS = 3000;
const REQUEST_TIMEOUT_MS = 12000;

const PACKAGE_MANIFESTS = new Set([
  'pyproject.toml',
  'package.json',
  'Cargo.toml',
  'go.mod',
  'CMakeLists.txt',
  'Makefile',
  'setup.py',
  'requirements.txt',
  'composer.json',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'Package.swift',
  'Gemfile',
  'mix.exs',
  'zig.zon',
  'build.zig',
]);

export function formatInt(n) {
  return String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

export function round1(n) {
  return Math.round(n * 10) / 10;
}

export function slugifyId(prefix, raw) {
  const clean = String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return `${prefix}-${clean || 'item'}`;
}

export function computeStarsPerDay(stars, createdAtIso, nowMs = Date.now()) {
  const createdMs = Date.parse(createdAtIso);
  if (!Number.isFinite(createdMs)) {
    return { ageDays: 1, starsPerDay: round1(stars) };
  }
  const ageDays = Math.max(1, round1((nowMs - createdMs) / 86_400_000));
  return {
    ageDays,
    starsPerDay: round1((Number(stars) || 0) / ageDays),
  };
}

export function analyzeRepoTree(contents) {
  if (!Array.isArray(contents)) {
    return {
      topLevelEntries: [],
      repoSignals: {
        hasTests: false,
        hasPackageManifest: [],
        hasSrcDir: false,
        hasCiWorkflows: false,
        hasDockerfile: false,
        entryCount: 0,
        isLikelyDocsOrListOnly: false,
      },
    };
  }

  const topLevelEntries = contents
    .map((item) => (item.type === 'dir' ? `${item.name}/` : String(item.name || '')))
    .filter(Boolean)
    .sort();

  const rawNames = contents.map((item) => String(item.name || ''));
  const hasTests = rawNames.some((name) => /^(__tests__|tests?|spec|specs|e2e)$/i.test(name));
  const hasPackageManifest = rawNames.filter((name) => PACKAGE_MANIFESTS.has(name)).sort();
  const hasSrcDir = contents.some(
    (item) =>
      item.type === 'dir' &&
      /^(src|lib|pkg|cmd|app|core|crates|internal|packages|python|cpp|rust|go|include|kernel|engine|server|cli)$/i.test(
        String(item.name || ''),
      ),
  );
  const hasCiWorkflows = contents.some((item) => item.type === 'dir' && item.name === '.github');
  const hasDockerfile = rawNames.some((name) =>
    /^(Dockerfile.*|docker-compose\.ya?ml|compose\.ya?ml)$/i.test(name),
  );
  const entryCount = topLevelEntries.length;
  const isLikelyDocsOrListOnly =
    entryCount > 0 && entryCount <= 4 && !hasSrcDir && hasPackageManifest.length === 0 && !hasTests;

  return {
    topLevelEntries,
    repoSignals: {
      hasTests,
      hasPackageManifest,
      hasSrcDir,
      hasCiWorkflows,
      hasDockerfile,
      entryCount,
      isLikelyDocsOrListOnly,
    },
  };
}

export function resolveGithubToken() {
  const envToken = (process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '').trim();
  if (envToken) {
    return { token: envToken, mode: 'env_token' };
  }
  try {
    const cliToken = execFileSync('gh', ['auth', 'token'], {
      encoding: 'utf8',
      timeout: 4000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (cliToken) {
      return { token: cliToken, mode: 'gh_cli' };
    }
  } catch {
    // gh CLI unavailable or not authenticated; fall back cleanly to anonymous API
  }
  return { token: null, mode: 'anonymous' };
}

function buildGithubHeaders(token, accept = 'application/vnd.github+json') {
  const headers = {
    Accept: accept,
    'User-Agent': 'alpha-radar-hub-radar-fetcher/2.0',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

async function fetchJsonWithTimeout(url, headers = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
  const res = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
  return res.json();
}

async function fetchTextWithTimeout(url, headers = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
  const res = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
  return res.text();
}

async function mapWithConcurrency(items, concurrency, fn) {
  const results = new Array(items.length);
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await fn(items[idx], idx);
    }
  }
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

async function enrichGithubRepo(fullName, token) {
  let treeInfo = analyzeRepoTree([]);
  let readmeExcerpt = '';

  try {
    const contents = await fetchJsonWithTimeout(
      `${GITHUB_API_BASE}/repos/${fullName}/contents`,
      buildGithubHeaders(token),
    );
    treeInfo = analyzeRepoTree(contents);
  } catch {
    // Keep empty tree signals on transient error/rate limit
  }

  try {
    const rawReadme = await fetchTextWithTimeout(
      `${GITHUB_API_BASE}/repos/${fullName}/readme`,
      buildGithubHeaders(token, 'application/vnd.github.raw+json'),
    );
    readmeExcerpt = rawReadme.replace(/\r\n/g, '\n').trim().slice(0, README_MAX_CHARS);
  } catch {
    // Repo may not have a README or hit rate limit
  }

  return { ...treeInfo, readmeExcerpt };
}

export async function fetchGithubAlphaCandidates(token, nowMs = Date.now()) {
  const sinceDate = new Date(nowMs - GITHUB_WINDOW_DAYS * 86_400_000).toISOString().slice(0, 10);
  const query = encodeURIComponent(`created:>=${sinceDate} stars:>=${GITHUB_MIN_STARS} is:public archived:false`);
  const searchUrl = `${GITHUB_API_BASE}/search/repositories?q=${query}&sort=stars&order=desc&per_page=${GITHUB_TOP_LIMIT}`;

  const data = await fetchJsonWithTimeout(searchUrl, buildGithubHeaders(token));
  const repos = Array.isArray(data.items) ? data.items.slice(0, GITHUB_TOP_LIMIT) : [];

  const enriched = await mapWithConcurrency(repos, 4, async (repo) => {
    const { ageDays, starsPerDay } = computeStarsPerDay(repo.stargazers_count, repo.created_at, nowMs);
    const { topLevelEntries, repoSignals, readmeExcerpt } = await enrichGithubRepo(repo.full_name, token);
    const stars = Number(repo.stargazers_count || 0);
    const forks = Number(repo.forks_count || 0);
    const openIssues = Number(repo.open_issues_count || 0);

    return {
      id: slugifyId('gh', repo.full_name),
      kind: 'github-alpha',
      title: repo.full_name,
      sourceUrl: repo.html_url,
      description: String(repo.description || '').trim(),
      language: repo.language || 'Unknown',
      license: repo.license?.spdx_id && repo.license.spdx_id !== 'NOASSERTION' ? repo.license.spdx_id : 'Unspecified',
      topics: Array.isArray(repo.topics) ? repo.topics.slice(0, 8) : [],
      createdAt: repo.created_at,
      verifiedStats: {
        primaryValue: stars,
        primaryUnit: 'stars',
        secondaryValue: starsPerDay,
        secondaryUnit: 'stars/day',
        label: `★ ${formatInt(stars)} · ${starsPerDay}/day`,
      },
      extraMetrics: {
        stars,
        forks,
        openIssues,
        ageDays,
        starsPerDay,
      },
      topLevelEntries,
      repoSignals,
      readmeExcerpt,
      dataSource: 'github_api_live',
    };
  });

  return {
    query: `created:>=${sinceDate} stars:>=${GITHUB_MIN_STARS}`,
    items: enriched,
  };
}

function parseGithubRepoFromUrl(urlStr) {
  try {
    const parsed = new URL(urlStr);
    if (parsed.hostname !== 'github.com') return null;
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (parts.length === 2) {
      return `${parts[0]}/${parts[1].replace(/\.git$/, '')}`;
    }
    return null;
  } catch {
    return null;
  }
}

function detectDealSignal(title, text) {
  const combined = `${title || ''} ${text || ''}`;
  return /\b(free\s+tier|lifetime\s+deal|developer\s+credits?|free\s+credits?|limited[- ]time\s+free|100%\s+free|open[- ]source\s+alternative\s+free)\b/i.test(
    combined,
  );
}

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&#x27;/g, "'")
    .replace(/&#x2F;/g, '/')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
}

export async function fetchShowHnCandidates(githubToken, existingSourceUrls = new Set(), nowMs = Date.now()) {
  const sinceUnix = Math.floor((nowMs - HN_WINDOW_HOURS * 3_600_000) / 1000);
  const url = `${HN_ALGOLIA_BASE}/search?tags=show_hn&numericFilters=created_at_i>${sinceUnix}&hitsPerPage=30`;

  const data = await fetchJsonWithTimeout(url, {
    'User-Agent': 'alpha-radar-hub-radar-fetcher/2.0',
  });

  const hits = Array.isArray(data.hits) ? data.hits : [];
  const ranked = hits
    .filter((h) => h && h.objectID && h.title)
    .sort((a, b) => Number(b.points || 0) - Number(a.points || 0));

  const selected = ranked
    .filter((h) => {
      const targetUrl = (h.url || `https://news.ycombinator.com/item?id=${h.objectID}`).trim();
      return !existingSourceUrls.has(targetUrl);
    })
    .slice(0, HN_TOP_LIMIT);

  const enriched = await mapWithConcurrency(selected, 3, async (hit) => {
    const points = Number(hit.points || 0);
    const comments = Number(hit.num_comments || 0);
    const rawTitle = decodeHtmlEntities(String(hit.title || '').trim());
    const cleanTitle = rawTitle.replace(/^Show HN:\s*/i, '').trim() || rawTitle;
    const hnDiscussionUrl = `https://news.ycombinator.com/item?id=${hit.objectID}`;
    const sourceUrl = (hit.url || hnDiscussionUrl).trim();
    const storyText = decodeHtmlEntities(
      String(hit.story_text || '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim(),
    ).slice(0, README_MAX_CHARS);

    let topLevelEntries = [];
    let repoSignals = {
      hasTests: false,
      hasPackageManifest: [],
      hasSrcDir: false,
      hasCiWorkflows: false,
      hasDockerfile: false,
      entryCount: 0,
      isLikelyDocsOrListOnly: false,
    };
    let readmeExcerpt = storyText;
    let language = 'Web / Tool';

    const ghFullName = parseGithubRepoFromUrl(sourceUrl);
    if (ghFullName) {
      const ghInfo = await enrichGithubRepo(ghFullName, githubToken);
      topLevelEntries = ghInfo.topLevelEntries;
      repoSignals = ghInfo.repoSignals;
      if (ghInfo.readmeExcerpt) {
        readmeExcerpt = ghInfo.readmeExcerpt;
      }
      language = 'Open-Source';
    }

    const kind = detectDealSignal(rawTitle, storyText) ? 'deal-alert' : 'show-hn-tool';

    return {
      id: slugifyId('hn', `${hit.objectID}-${cleanTitle.slice(0, 32)}`),
      kind,
      title: cleanTitle,
      sourceUrl,
      hnDiscussionUrl,
      description: storyText.slice(0, 280) || rawTitle,
      language,
      license: ghFullName ? 'See GitHub' : 'Web / Proprietary or OSS',
      topics: ['show-hn'],
      createdAt: hit.created_at || new Date(Number(hit.created_at_i || 0) * 1000).toISOString(),
      verifiedStats: {
        primaryValue: points,
        primaryUnit: 'points',
        secondaryValue: comments,
        secondaryUnit: 'comments',
        label: `▲ ${formatInt(points)} pts · ${formatInt(comments)} comments`,
      },
      extraMetrics: {
        points,
        comments,
        author: hit.author || 'unknown',
        hnObjectId: String(hit.objectID),
      },
      topLevelEntries,
      repoSignals,
      readmeExcerpt,
      dataSource: 'hn_algolia_live',
    };
  });

  return {
    windowHours: HN_WINDOW_HOURS,
    items: enriched,
  };
}

function buildOfflineSeedFallback(nowIso) {
  return [
    {
      id: 'seed-vllm-lite-router',
      kind: 'github-alpha',
      title: 'seed/offline-fallback-inference-router',
      sourceUrl: 'https://github.com/vllm-project/vllm',
      description: 'Offline seed fallback candidate used only when live GitHub & HN APIs are unreachable.',
      language: 'Python',
      license: 'Apache-2.0',
      topics: ['llm', 'inference'],
      createdAt: nowIso,
      verifiedStats: {
        primaryValue: 120,
        primaryUnit: 'stars',
        secondaryValue: 40,
        secondaryUnit: 'stars/day',
        label: '★ 120 · 40/day',
      },
      extraMetrics: { stars: 120, forks: 12, openIssues: 3, ageDays: 3, starsPerDay: 40 },
      topLevelEntries: ['README.md', 'pyproject.toml', 'src/', 'tests/'],
      repoSignals: {
        hasTests: true,
        hasPackageManifest: ['pyproject.toml'],
        hasSrcDir: true,
        hasCiWorkflows: false,
        hasDockerfile: false,
        entryCount: 4,
        isLikelyDocsOrListOnly: false,
      },
      readmeExcerpt: 'Offline fallback seed record.',
      dataSource: 'seed_fallback',
    },
  ];
}

export async function fetchRadarSnapshot(options = {}) {
  const nowMs = options.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const outPath = options.outPath ?? OUT_PATH;

  const { token, mode: githubAuthMode } = resolveGithubToken();
  const sources = {
    github: { status: 'pending', count: 0, query: '', error: null },
    hackerNews: { status: 'pending', count: 0, windowHours: HN_WINDOW_HOURS, error: null },
  };

  let githubItems = [];
  let hnItems = [];

  try {
    console.log(`[fetch-radar] Querying GitHub REST API (auth=${githubAuthMode}) ...`);
    const ghRes = await fetchGithubAlphaCandidates(token, nowMs);
    githubItems = ghRes.items;
    sources.github = { status: 'ok', count: githubItems.length, query: ghRes.query, error: null };
  } catch (err) {
    sources.github = { status: 'error', count: 0, query: '', error: err.message };
    console.warn(`[fetch-radar] GitHub API warning: ${err.message}`);
  }

  const seenUrls = new Set(githubItems.map((item) => item.sourceUrl));

  try {
    console.log('[fetch-radar] Querying Hacker News Algolia Show HN API ...');
    const hnRes = await fetchShowHnCandidates(token, seenUrls, nowMs);
    hnItems = hnRes.items;
    sources.hackerNews = { status: 'ok', count: hnItems.length, windowHours: hnRes.windowHours, error: null };
  } catch (err) {
    sources.hackerNews = { status: 'error', count: 0, windowHours: HN_WINDOW_HOURS, error: err.message };
    console.warn(`[fetch-radar] HN Algolia API warning: ${err.message}`);
  }

  let candidates = [...githubItems, ...hnItems];
  let fallbackUsed = false;
  let fallbackNote = '';

  if (candidates.length === 0) {
    candidates = buildOfflineSeedFallback(nowIso);
    fallbackUsed = true;
    fallbackNote = 'Live GitHub and Hacker News APIs were unreachable; transparent offline seed fallback was used.';
  }

  const snapshot = {
    meta: {
      schemaVersion: '2.0.0',
      fetchedAt: nowIso,
      githubWindowDays: GITHUB_WINDOW_DAYS,
      githubMinStars: GITHUB_MIN_STARS,
      hnWindowHours: HN_WINDOW_HOURS,
      githubAuthMode,
      sources,
      fallbackUsed,
      fallbackNote,
      totalCandidates: candidates.length,
    },
    candidates,
  };

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(snapshot, null, 2) + '\n', 'utf8');

  // Persist minimal verification records to archive index so historical curated radar issues
  // remain verifiable even after `radar-candidates.json` rotates on future days.
  if (!fallbackUsed && outPath === OUT_PATH) {
    const archivePath = path.join(path.dirname(outPath), 'radar-archive-index.json');
    let existing = [];
    if (fs.existsSync(archivePath)) {
      try {
        existing = JSON.parse(fs.readFileSync(archivePath, 'utf8')).candidates || [];
      } catch {
        existing = [];
      }
    }
    const byId = new Map(existing.map((item) => [item.id, item]));
    for (const c of candidates) {
      if (!byId.has(c.id)) {
        byId.set(c.id, {
          id: c.id,
          kind: c.kind,
          sourceUrl: c.sourceUrl,
          verifiedStats: c.verifiedStats,
          firstCapturedAt: nowIso,
        });
      }
    }
    const archivePayload = {
      meta: { updatedAt: nowIso, totalIndexed: byId.size },
      candidates: Array.from(byId.values()),
    };
    fs.writeFileSync(archivePath, JSON.stringify(archivePayload, null, 2) + '\n', 'utf8');
  }

  console.log(
    `[fetch-radar] Wrote ${candidates.length} candidates (GitHub: ${githubItems.length}, Show HN: ${hnItems.length}, fallback=${fallbackUsed}) -> ${path.relative(ROOT_DIR, outPath)}`,
  );
  return snapshot;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  fetchRadarSnapshot().catch((err) => {
    console.error('[fetch-radar] Fatal error:', err);
    process.exit(1);
  });
}
