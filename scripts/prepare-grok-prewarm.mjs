#!/usr/bin/env node
/**
 * Deterministic Grok Module 6 work-order generator (`pnpm run grok:prepare-prewarm`).
 *
 * Combines:
 *   1. Static high-traffic AI developer websites & flagship inference GitHub repos
 *   2. Daily auto-discovered high-star GitHub repos & official website URLs from
 *      `data/snapshots/radar-candidates.json`
 *   3. Latest curated radar entries (`data/curated/radar/*.json`)
 *
 * Filters out targets already present in `data/curated/prewarmed-audits/` and outputs fresh
 * pending work orders to `data/inbox/pending-prewarm.json`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const HIGH_TRAFFIC_SEO_TARGETS = [
  {
    slug: 'alpha-radar-hub-seo-geo',
    kind: 'seo-geo',
    target: 'https://alpha.19970128.xyz/',
    suggestedTitle: 'Alpha Radar Hub 官网 AI-SEO 与 GEO 预热体检',
    recommendedProviderId: 'runpod',
    source: 'seed',
  },
  {
    slug: 'docs-anthropic-com-seo-geo',
    kind: 'seo-geo',
    target: 'https://docs.anthropic.com/',
    suggestedTitle: 'Anthropic Claude 开发者文档站 AI-SEO 与 GEO 预热体检',
    recommendedProviderId: 'anthropic',
    source: 'seed',
  },
  {
    slug: 'openrouter-ai-seo-geo',
    kind: 'seo-geo',
    target: 'https://openrouter.ai/',
    suggestedTitle: 'OpenRouter 模型聚合网关 AI-SEO 与 GEO 预热体检',
    recommendedProviderId: 'openrouter',
    source: 'seed',
  },
  {
    slug: 'runpod-io-seo-geo',
    kind: 'seo-geo',
    target: 'https://www.runpod.io/',
    suggestedTitle: 'RunPod 云 GPU 平台官网 AI-SEO 与 GEO 预热体检',
    recommendedProviderId: 'runpod',
    source: 'seed',
  },
  {
    slug: 'deepseek-com-seo-geo',
    kind: 'seo-geo',
    target: 'https://www.deepseek.com/',
    suggestedTitle: 'DeepSeek 官网 AI-SEO 与 GEO 预热体检',
    recommendedProviderId: 'deepseek',
    source: 'seed',
  },
];

const HIGH_TRAFFIC_REPO_TARGETS = [
  {
    slug: 'vllm-project-vllm-repo',
    kind: 'github-repo',
    target: 'vllm-project/vllm',
    suggestedTitle: 'vLLM 推理引擎仓库防套壳审计与云 GPU 部署预热档案',
    recommendedProviderId: 'vastai',
    source: 'seed',
  },
  {
    slug: 'sgl-project-sglang-repo',
    kind: 'github-repo',
    target: 'sgl-project/sglang',
    suggestedTitle: 'SGLang 高性能推理框架仓库防套壳审计预热档案',
    recommendedProviderId: 'runpod',
    source: 'seed',
  },
  {
    slug: 'ggml-org-llama-cpp-repo',
    kind: 'github-repo',
    target: 'ggml-org/llama.cpp',
    suggestedTitle: 'llama.cpp 端侧与边缘推理引擎防套壳审计预热档案',
    recommendedProviderId: 'hetzner',
    source: 'seed',
  },
];

const EXCLUDED_WEBSITE_HOSTS = new Set([
  'github.com',
  'www.github.com',
  'gist.github.com',
  'news.ycombinator.com',
  'x.com',
  'twitter.com',
  'youtube.com',
  'www.youtube.com',
  'youtu.be',
  'reddit.com',
  'www.reddit.com',
  'arxiv.org',
  'huggingface.co',
  'localhost',
  '127.0.0.1',
]);

function readJsonSafe(filePath) {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

export function slugifyRepo(repoFullName) {
  return (
    String(repoFullName || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') + '-repo'
  );
}

export function slugifyWebsiteUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || '').trim());
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    const cleanPath = u.pathname.replace(/^\/+|\/+$/g, '');
    const base = cleanPath ? `${host}-${cleanPath.split('/').slice(0, 2).join('-')}` : host;
    const token = base
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64);
    return `${token}-seo-geo`;
  } catch {
    return '';
  }
}

export function normalizePrewarmTarget(kind, rawTarget) {
  const trimmed = String(rawTarget || '').trim();
  if (kind === 'github-repo') {
    const cleaned = trimmed
      .replace(/^https?:\/\/(?:www\.)?github\.com\//i, '')
      .replace(/\.git$/i, '')
      .replace(/^\/+|\/+$/g, '');
    const parts = cleaned.split('/');
    if (parts.length >= 2) {
      return `${parts[0].toLowerCase()}/${parts[1].toLowerCase()}`;
    }
    return cleaned.toLowerCase();
  }
  try {
    const u = new URL(trimmed);
    const pathname = u.pathname === '/' ? '/' : u.pathname.replace(/\/+$/, '') + '/';
    return `${u.protocol}//${u.hostname.toLowerCase()}${u.port ? `:${u.port}` : ''}${pathname}`;
  } catch {
    return trimmed.toLowerCase();
  }
}

function isSafePublicWebsiteUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || '').trim());
    if (u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    if (!host || !host.includes('.')) return false;
    if (EXCLUDED_WEBSITE_HOSTS.has(host)) return false;
    if (
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      /^(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function extractGitHubRepoFromUrl(rawUrl) {
  const m = String(rawUrl || '').match(/^https?:\/\/(?:www\.)?github\.com\/([a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+)(?:[/?#]|$)/i);
  if (!m) return null;
  const fullName = m[1].replace(/\.git$/i, '');
  const [owner, repo] = fullName.split('/');
  if (!owner || !repo || ['topics', 'search', 'orgs', 'sponsors', 'features'].includes(owner.toLowerCase())) {
    return null;
  }
  return fullName;
}

export function loadExistingPrewarmedAudits(prewarmDir) {
  const map = new Map();
  if (!fs.existsSync(prewarmDir)) return map;
  for (const file of fs.readdirSync(prewarmDir).filter((f) => f.endsWith('.json')).sort()) {
    const parsed = readJsonSafe(path.join(prewarmDir, file));
    if (!parsed) continue;
    const slug = parsed.slug || file.replace(/\.json$/, '');
    map.set(slug, {
      slug,
      kind: parsed.kind,
      target: parsed.target,
      normalizedTarget: normalizePrewarmTarget(parsed.kind, parsed.target),
      updatedAt: parsed.updatedAt || '',
      overallScore: parsed.overallScore ?? null,
    });
  }
  return map;
}

export function prepareGrokPrewarmWorkOrder(rootDir = ROOT_DIR, options = {}) {
  const prewarmDir = path.join(rootDir, 'data', 'curated', 'prewarmed-audits');
  const radarDir = path.join(rootDir, 'data', 'curated', 'radar');
  const radarCandidatesPath = path.join(rootDir, 'data', 'snapshots', 'radar-candidates.json');
  const monetizationPath = path.join(rootDir, 'config', 'monetization.json');
  const outPath = options.outPath || path.join(rootDir, 'data', 'inbox', 'pending-prewarm.json');
  const minGithubStars = Number(options.minGithubStars ?? 25);

  const monetization = readJsonSafe(monetizationPath) || { providers: {} };
  const allowedProviderIds = Object.keys(monetization.providers || {}).sort();
  const existing = loadExistingPrewarmedAudits(prewarmDir);
  const existingTargetKeys = new Set(
    Array.from(existing.values()).map((e) => `${e.kind}::${e.normalizedTarget}`),
  );

  const candidates = [];
  const seenSlugs = new Set();
  const seenTargetKeys = new Set();

  function addCandidate(cand) {
    if (!cand || !cand.slug || !cand.kind || !cand.target) return;
    const normKey = `${cand.kind}::${normalizePrewarmTarget(cand.kind, cand.target)}`;
    if (seenSlugs.has(cand.slug) || seenTargetKeys.has(normKey)) return;
    seenSlugs.add(cand.slug);
    seenTargetKeys.add(normKey);
    candidates.push(cand);
  }

  for (const seed of [...HIGH_TRAFFIC_SEO_TARGETS, ...HIGH_TRAFFIC_REPO_TARGETS]) {
    addCandidate(seed);
  }

  // 1. Auto-extract all high-star GitHub repos & official website URLs from daily radar-candidates.json
  const radarSnapshot = readJsonSafe(radarCandidatesPath);
  const snapshotCandidates = Array.isArray(radarSnapshot?.candidates) ? radarSnapshot.candidates : [];
  for (const entry of snapshotCandidates) {
    const sourceUrl = String(entry?.sourceUrl || '').trim();
    const ghRepo = extractGitHubRepoFromUrl(sourceUrl);
    if (ghRepo) {
      const stars = Number(entry?.extraMetrics?.stars ?? entry?.verifiedStats?.primaryValue ?? 0);
      if (entry.kind === 'github-alpha' && stars < minGithubStars) continue;
      addCandidate({
        slug: slugifyRepo(ghRepo),
        kind: 'github-repo',
        target: ghRepo,
        suggestedTitle: `${ghRepo} 高星开源项目防套壳预热审计档案`,
        recommendedProviderId: 'runpod',
        source: 'radar-candidates',
        radarCandidateId: entry.id || null,
        stars: stars || undefined,
      });
    } else if (isSafePublicWebsiteUrl(sourceUrl)) {
      const normalizedUrl = normalizePrewarmTarget('seo-geo', sourceUrl);
      const slug = slugifyWebsiteUrl(normalizedUrl);
      if (slug) {
        addCandidate({
          slug,
          kind: 'seo-geo',
          target: normalizedUrl,
          suggestedTitle: `${String(entry.title || normalizedUrl).slice(0, 48)} 官网 AI-SEO 与 GEO 预热体检`,
          recommendedProviderId: 'openrouter',
          source: 'radar-candidates',
          radarCandidateId: entry.id || null,
        });
      }
    }

    // Also inspect optional homepage URL on GitHub candidates
    const homepage = String(entry?.homepage || entry?.officialUrl || '').trim();
    if (homepage && isSafePublicWebsiteUrl(homepage)) {
      const normalizedHome = normalizePrewarmTarget('seo-geo', homepage);
      const slug = slugifyWebsiteUrl(normalizedHome);
      if (slug) {
        addCandidate({
          slug,
          kind: 'seo-geo',
          target: normalizedHome,
          suggestedTitle: `${String(entry.title || normalizedHome).slice(0, 48)} 官网 AI-SEO 与 GEO 预热体检`,
          recommendedProviderId: 'runpod',
          source: 'radar-candidates-homepage',
          radarCandidateId: entry.id || null,
        });
      }
    }
  }

  // 2. Append top GitHub repos & websites from curated radar issues
  if (fs.existsSync(radarDir)) {
    const radarFiles = fs
      .readdirSync(radarDir)
      .filter((f) => f.endsWith('.json'))
      .sort()
      .reverse();
    for (const file of radarFiles.slice(0, 3)) {
      const radarIssue = readJsonSafe(path.join(radarDir, file));
      for (const entry of radarIssue?.entries || []) {
        const ghRepo = extractGitHubRepoFromUrl(entry?.sourceUrl);
        if (ghRepo) {
          addCandidate({
            slug: slugifyRepo(ghRepo),
            kind: 'github-repo',
            target: ghRepo,
            suggestedTitle: `${ghRepo} 开源黑马仓库防套壳预热审计档案`,
            recommendedProviderId: entry.monetizationHook?.providerId || 'runpod',
            source: 'curated-radar',
            radarAnchor: {
              id: entry.id,
              wrapperRiskScore: entry.wrapperRiskScore,
              verdictTag: entry.verdictTag,
              verifiedStats: entry.verifiedStats,
            },
          });
        } else if (isSafePublicWebsiteUrl(entry?.sourceUrl)) {
          const normalizedUrl = normalizePrewarmTarget('seo-geo', entry.sourceUrl);
          const slug = slugifyWebsiteUrl(normalizedUrl);
          if (slug) {
            addCandidate({
              slug,
              kind: 'seo-geo',
              target: normalizedUrl,
              suggestedTitle: `${String(entry.title || normalizedUrl).slice(0, 48)} 官网 AI-SEO 与 GEO 预热体检`,
              recommendedProviderId: entry.monetizationHook?.providerId || 'openrouter',
              source: 'curated-radar',
            });
          }
        }
      }
    }
  }

  const today = new Date().toISOString().slice(0, 10);
  let doneCount = 0;
  const pendingItems = [];

  for (const c of candidates) {
    const normKey = `${c.kind}::${normalizePrewarmTarget(c.kind, c.target)}`;
    const existingItem = existing.get(c.slug) || (existingTargetKeys.has(normKey) ? { slug: c.slug } : null);
    if (existingItem) {
      doneCount += 1;
      continue;
    }
    pendingItems.push({
      ...c,
      status: 'pending',
      existingUpdatedAt: null,
      outputPath: `data/curated/prewarmed-audits/${c.slug}.json`,
      lockedFields: {
        slug: c.slug,
        kind: c.kind,
        target: c.target,
      },
    });
  }

  // Ensure doneCount reflects at least every curated file currently in prewarmed-audits/
  const effectiveDoneCount = Math.max(doneCount, existing.size);

  const payload = {
    meta: {
      module: 'module-6-prewarmed-audits',
      generatedAt: new Date().toISOString(),
      date: today,
      radarSnapshotFetchedAt: radarSnapshot?.meta?.fetchedAt || null,
      totalCandidates: candidates.length,
      pendingCount: pendingItems.length,
      doneCount: effectiveDoneCount,
      existingSlugs: Array.from(existing.keys()).sort(),
      allowedProviderIds,
      outputDirectory: 'data/curated/prewarmed-audits/',
      safetyNotes: [
        'Every file MUST match CuratedPrewarmedAuditSchema and pass `pnpm run validate`.',
        'Strictly forbid <script>, javascript:, eval(, innerHTML, and TODO/TBD placeholders.',
        'Store JSON-LD remediation inside `remediationTemplates.jsonLdObject` as pure JSON.',
      ],
    },
    items: pendingItems,
  };

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  return { outPath, payload };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  try {
    const { outPath, payload } = prepareGrokPrewarmWorkOrder(ROOT_DIR);
    console.log(
      `[grok:prepare-prewarm] Wrote ${path.relative(ROOT_DIR, outPath)} (${payload.meta.pendingCount} pending, ${payload.meta.doneCount} done, totalDiscovered=${payload.meta.totalCandidates}).`,
    );
  } catch (err) {
    console.error(`[grok:prepare-prewarm] Error: ${err.message}`);
    process.exit(1);
  }
}
