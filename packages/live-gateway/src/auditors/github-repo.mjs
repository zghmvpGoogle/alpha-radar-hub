/**
 * GitHub Repository Authenticity & Anti-Wrapper Auditor (`packages/live-gateway/src/auditors/github-repo.mjs`).
 *
 * Calls GitHub public REST API through SSRF-guarded `safeFetch` to inspect:
 * - Repository metadata (stars, forks, open issues, created_at, pushed_at, license, language, size)
 * - Star velocity (stars/day since creation)
 * - Top-level file tree (source directories, test directories, build manifests, CI workflows)
 * - Deterministic wrapper risk score (1..10, 1 = hardcore original engineering, 10 = high wrapper risk)
 * - Linked cost-effective cloud GPU deployment recommendations with `buildOutboundUrl` monetization links
 */

import { buildOutboundUrl } from '../config-loader.mjs';
import { safeFetch } from '../security/ssrf.mjs';

const SOURCE_DIR_NAMES = new Set([
  'src',
  'lib',
  'pkg',
  'cmd',
  'core',
  'crates',
  'internal',
  'app',
  'packages',
  'engine',
  'kernel',
  'csrc',
  'python',
  'include',
]);

const TEST_DIR_NAMES = new Set([
  'test',
  'tests',
  '__tests__',
  'spec',
  'specs',
  'benchmarks',
  'bench',
  'eval',
  'evals',
]);

const BUILD_MANIFEST_NAMES = new Set([
  'cargo.toml',
  'package.json',
  'pyproject.toml',
  'setup.py',
  'go.mod',
  'cmakelists.txt',
  'makefile',
  'meson.build',
  'build.zig',
  'pom.xml',
  'build.gradle',
  'dockerfile',
  'docker-compose.yml',
]);

export function parseGitHubRepoInput(rawRepo) {
  const cleaned = String(rawRepo || '')
    .trim()
    .replace(/^https?:\/\/(?:www\.)?github\.com\//i, '')
    .replace(/\.git$/i, '')
    .replace(/^\/+|\/+$/g, '');
  const parts = cleaned.split('/').filter(Boolean);
  if (parts.length < 2) {
    const err = new Error('Invalid GitHub repository format. Expected "owner/repo" or "https://github.com/owner/repo".');
    err.code = 'INVALID_REPO';
    err.statusCode = 400;
    throw err;
  }
  const owner = parts[0];
  const repo = parts[1];
  if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo)) {
    const err = new Error('GitHub owner/repo contains invalid characters.');
    err.code = 'INVALID_REPO';
    err.statusCode = 400;
    throw err;
  }
  return { owner, repo, fullName: `${owner}/${repo}` };
}

function recommendGpuForRepo(repoMeta, gpuSnapshot, monetizationConfig) {
  const offers = gpuSnapshot?.offers || [];
  if (offers.length === 0) return [];

  const textBlob = `${repoMeta.name || ''} ${repoMeta.description || ''} ${(repoMeta.topics || []).join(' ')}`.toLowerCase();
  const wantsLargeVram =
    /\b(70b|72b|671b|r1|v3|llama-3|deepseek|vllm|sglang|tensorrt|inference|train|finetune|diffusion|flux|video)\b/.test(
      textBlob,
    );
  const minVram = wantsLargeVram ? 80 : 24;

  const candidates = offers
    .filter((o) => Number(o.vramGb) >= minVram && Number(o.hourlyPriceUsd) > 0)
    .sort((a, b) => a.hourlyPriceUsd - b.hourlyPriceUsd);

  const seenProviders = new Set();
  const top = [];
  for (const offer of candidates) {
    const key = `${offer.provider}:${offer.gpuModel}:${offer.pricingType}`;
    if (seenProviders.has(key)) continue;
    seenProviders.add(key);
    top.push({
      gpuModel: offer.gpuModel,
      vramGb: offer.vramGb,
      provider: offer.provider,
      providerName: offer.providerName,
      pricingType: offer.pricingType,
      hourlyPriceUsd: offer.hourlyPriceUsd,
      monthlyPriceUsd: offer.monthlyPriceUsd,
      outboundUrl: buildOutboundUrl(offer.provider, offer.providerUrl, monetizationConfig),
    });
    if (top.length >= 3) break;
  }

  return top;
}

export function scoreGitHubRepoSignals({ repoMeta, topLevelEntries }) {
  const names = (topLevelEntries || []).map((e) => String(e.name || '').trim());
  const lowerNames = names.map((n) => n.toLowerCase());

  const hasSourceDir = lowerNames.some((n) => SOURCE_DIR_NAMES.has(n));
  const hasTests = lowerNames.some((n) => TEST_DIR_NAMES.has(n));
  const hasBuildManifest = lowerNames.some((n) => BUILD_MANIFEST_NAMES.has(n));
  const hasCiWorkflow = lowerNames.includes('.github');
  const hasLicense = Boolean(repoMeta.license?.spdx_id && repoMeta.license.spdx_id !== 'NOASSERTION');
  const hasCodeLanguage = Boolean(repoMeta.language);
  const codeFileCount = lowerNames.filter((n) =>
    /\.(rs|go|py|ts|tsx|js|mjs|cpp|cc|c|cu|h|hpp|zig|java|kt|swift)$/.test(n),
  ).length;
  const isDocsOnly =
    !hasSourceDir &&
    !hasBuildManifest &&
    codeFileCount === 0 &&
    lowerNames.every((n) => n.endsWith('.md') || n === 'license' || n.startsWith('.'));

  const createdMs = Date.parse(repoMeta.created_at || '') || Date.now();
  const ageDays = Math.max(1, (Date.now() - createdMs) / 86_400_000);
  const stars = Number(repoMeta.stargazers_count || 0);
  const forks = Number(repoMeta.forks_count || 0);
  const starsPerDay = Math.round((stars / ageDays) * 100) / 100;

  // Compute deterministic wrapperRiskScore (1..10; lower = more hardcore/original)
  let risk = 5;
  if (hasSourceDir) risk -= 2;
  if (hasTests) risk -= 1;
  if (hasBuildManifest) risk -= 1;
  if (hasCiWorkflow) risk -= 1;
  if (hasLicense) risk -= 0.5;
  if (['Rust', 'C++', 'C', 'CUDA', 'Go', 'Zig'].includes(repoMeta.language)) risk -= 0.5;
  if (isDocsOnly) risk += 4;
  if (!hasCodeLanguage) risk += 2;
  if (!hasBuildManifest && !hasSourceDir) risk += 2;
  if (stars > 500 && forks < Math.max(5, stars * 0.015)) risk += 1;
  if (Number(repoMeta.size || 0) < 30 && stars > 300) risk += 1;

  const wrapperRiskScore = Math.max(1, Math.min(10, Math.round(risk)));

  let verdictTag = 'practical-tool';
  if (wrapperRiskScore <= 3) verdictTag = 'hardcore-alpha';
  else if (wrapperRiskScore <= 5) verdictTag = 'practical-tool';
  else if (wrapperRiskScore <= 7) verdictTag = 'watch-only';
  else verdictTag = 'wrapper-warning';

  const signals = {
    hasSourceDir,
    hasTests,
    hasBuildManifest,
    hasCiWorkflow,
    hasLicense,
    isDocsOnly,
    primaryLanguage: repoMeta.language || null,
    license: repoMeta.license?.spdx_id || null,
    topLevelFilesCount: names.length,
    topLevelSample: names.slice(0, 20),
  };

  return {
    stars,
    forks,
    openIssues: Number(repoMeta.open_issues_count || 0),
    ageDays: Math.round(ageDays),
    starsPerDay,
    wrapperRiskScore,
    verdictTag,
    signals,
  };
}

export async function auditGitHubRepo(rawRepo, options = {}) {
  const startedAt = Date.now();
  const { owner, repo, fullName } = parseGitHubRepoInput(rawRepo);
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  const ghToken = options.githubToken || process.env.GITHUB_TOKEN;
  if (ghToken) {
    headers.Authorization = `Bearer ${ghToken}`;
  }

  const fetchOpts = {
    headers,
    dnsLookup: options.dnsLookup,
    fetchImpl: options.fetchImpl,
    timeoutMs: options.timeoutMs ?? 10_000,
  };

  const repoUrl = `https://api.github.com/repos/${owner}/${repo}`;
  const contentsUrl = `https://api.github.com/repos/${owner}/${repo}/contents`;

  const [repoRes, contentsRes] = await Promise.all([
    safeFetch(repoUrl, fetchOpts),
    safeFetch(contentsUrl, fetchOpts).catch(() => ({ ok: false, status: 0, bodyText: '[]' })),
  ]);

  if (repoRes.status === 404) {
    const err = new Error(`GitHub repository "${fullName}" not found.`);
    err.code = 'REPO_NOT_FOUND';
    err.statusCode = 404;
    throw err;
  }
  if (!repoRes.ok) {
    const err = new Error(`GitHub API returned HTTP ${repoRes.status} for "${fullName}".`);
    err.code = 'GITHUB_API_ERROR';
    err.statusCode = repoRes.status === 403 ? 502 : 502;
    throw err;
  }

  const repoMeta = JSON.parse(repoRes.bodyText);
  let topLevelEntries = [];
  if (contentsRes.ok) {
    try {
      const parsed = JSON.parse(contentsRes.bodyText);
      if (Array.isArray(parsed)) topLevelEntries = parsed;
    } catch {
      topLevelEntries = [];
    }
  }

  const scored = scoreGitHubRepoSignals({ repoMeta, topLevelEntries });
  const gpuRecommendations = recommendGpuForRepo(
    repoMeta,
    options.gpuSnapshot,
    options.monetizationConfig,
  );

  const summary =
    scored.verdictTag === 'hardcore-alpha'
      ? `${repoMeta.full_name} exhibits strong engineering signals (${scored.signals.primaryLanguage || 'multi-lang'}, source tree + build/test structure, ${scored.stars} stars at ${scored.starsPerDay}/day) with low wrapper risk (${scored.wrapperRiskScore}/10).`
      : scored.verdictTag === 'wrapper-warning'
        ? `${repoMeta.full_name} triggers wrapper risk alerts (${scored.wrapperRiskScore}/10): limited source/test structure relative to hype (${scored.stars} stars). Inspect commits before adopting.`
        : `${repoMeta.full_name} scores ${scored.wrapperRiskScore}/10 wrapper risk (${scored.verdictTag}) with ${scored.stars} stars (${scored.starsPerDay}/day) and ${scored.signals.topLevelFilesCount} top-level entries.`;

  return {
    repo: repoMeta.full_name || fullName,
    sourceUrl: repoMeta.html_url || `https://github.com/${fullName}`,
    description: repoMeta.description || '',
    auditedAt: new Date().toISOString(),
    latencyMs: Date.now() - startedAt,
    overallScore: Math.max(10, Math.min(100, (11 - scored.wrapperRiskScore) * 10)),
    wrapperRiskScore: scored.wrapperRiskScore,
    verdictTag: scored.verdictTag,
    stats: {
      stars: scored.stars,
      forks: scored.forks,
      openIssues: scored.openIssues,
      ageDays: scored.ageDays,
      starsPerDay: scored.starsPerDay,
      pushedAt: repoMeta.pushed_at || null,
    },
    signals: scored.signals,
    summary,
    gpuRecommendations,
  };
}
