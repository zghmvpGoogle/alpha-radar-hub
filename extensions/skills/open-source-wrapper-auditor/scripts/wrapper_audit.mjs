#!/usr/bin/env node
/**
 * Zero-dependency Open-Source Repository Anti-Wrapper Auditor CLI.
 * Audits either a local directory (`--path`) or a public GitHub repo (`--repo owner/name`).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);

const SOURCE_DIRS = new Set([
  'src',
  'lib',
  'pkg',
  'cmd',
  'crates',
  'internal',
  'core',
  'app',
  'apps',
  'packages',
  'include',
  'kernel',
  'server',
  'client',
  'cli',
  'engine',
  'runtime',
  'python',
  'csrc',
]);

const BUILD_MANIFESTS = new Set([
  'package.json',
  'cargo.toml',
  'pyproject.toml',
  'setup.py',
  'go.mod',
  'cmakelists.txt',
  'makefile',
  'dockerfile',
  'docker-compose.yml',
  'docker-compose.yaml',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'composer.json',
  'gemfile',
  'mix.exs',
  'flake.nix',
  'meson.build',
  'build.bazel',
  'justfile',
]);

const TEST_PATTERNS = new Set([
  'test',
  'tests',
  '__tests__',
  'spec',
  'specs',
  'e2e',
  'pytest.ini',
  'vitest.config.ts',
  'vitest.config.js',
  'jest.config.js',
  'jest.config.ts',
]);

const CI_PATTERNS = new Set(['.github', '.gitlab-ci.yml', '.circleci', '.travis.yml']);

export function auditEntryList(entries, options = {}) {
  const clean = Array.from(
    new Set(
      (entries || [])
        .map((e) => String(e || '').trim().replace(/\/+$/, ''))
        .filter((e) => e && e !== '.git' && e !== 'node_modules' && e !== '.DS_Store'),
    ),
  ).sort();

  const lower = clean.map((e) => e.toLowerCase());
  const hasSourceDir = lower.some((n) => SOURCE_DIRS.has(n));
  const hasBuildManifest = lower.some((n) => BUILD_MANIFESTS.has(n));
  const hasTests = lower.some((n) => TEST_PATTERNS.has(n) || n.includes('test'));
  const hasCi = lower.some((n) => CI_PATTERNS.has(n));
  const hasLicense = lower.some((n) => n.startsWith('license') || n.startsWith('copying'));
  const hasCodeFiles = lower.some((n) =>
    /\.(ts|tsx|js|mjs|cjs|py|rs|go|cpp|cc|c|h|hpp|java|kt|swift|rb|php|cs|zig|cu)$/.test(n),
  );

  const nonDocEntries = lower.filter(
    (n) =>
      !/\.(md|txt|png|jpg|jpeg|gif|svg|webp|pdf)$/.test(n) &&
      !n.startsWith('readme') &&
      !n.startsWith('license') &&
      n !== '.gitignore' &&
      n !== 'assets' &&
      n !== 'docs' &&
      n !== 'images',
  );
  const isLikelyDocsOrListOnly =
    clean.length > 0 && !hasSourceDir && !hasBuildManifest && !hasCodeFiles && nonDocEntries.length === 0;

  let skeletonScore = 15;
  if (hasSourceDir) skeletonScore += 28;
  if (hasBuildManifest) skeletonScore += 22;
  if (hasTests) skeletonScore += 15;
  if (hasCi) skeletonScore += 10;
  if (hasLicense) skeletonScore += 5;
  if (hasCodeFiles) skeletonScore += 5;
  if (isLikelyDocsOrListOnly) skeletonScore = Math.min(skeletonScore, 20);

  const desc = String(options.description || '');
  if (/\b(awesome list|curated list|prompt templates?|collection of prompts)\b/i.test(desc) && !hasSourceDir) {
    skeletonScore = Math.min(skeletonScore, 22);
  }

  skeletonScore = Math.max(0, Math.min(100, skeletonScore));
  const wrapperRiskScore = Math.max(1, Math.min(10, Math.round(11 - skeletonScore / 10)));

  let verdictTag = 'practical-tool';
  let verdictLabel = '标准应用项目';
  if (skeletonScore >= 75) {
    verdictTag = 'hardcore-alpha';
    verdictLabel = '硬核工程骨架';
  } else if (skeletonScore < 40 || isLikelyDocsOrListOnly) {
    verdictTag = 'wrapper-warning';
    verdictLabel = '疑似文档/套壳预警';
  } else if (skeletonScore < 60) {
    verdictTag = 'watch-only';
    verdictLabel = '轻量工具/建议进一步代码审计';
  }

  return {
    target: options.target || 'unknown',
    entryCount: clean.length,
    topLevelEntries: clean.slice(0, 30),
    skeletonScore,
    wrapperRiskScore,
    verdictTag,
    verdictLabel,
    signals: {
      hasSourceDir,
      hasBuildManifest,
      hasTests,
      hasCi,
      hasLicense,
      hasCodeFiles,
      isLikelyDocsOrListOnly,
    },
    radarUrl: 'https://zghmvpgoogle.github.io/alpha-radar-hub/radar/',
  };
}

export function auditLocalRepo(dirPath) {
  const abs = path.resolve(dirPath);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) {
    throw new Error(`Directory does not exist: ${abs}`);
  }
  const entries = fs.readdirSync(abs);
  let description = '';
  const pkgPath = path.join(abs, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      description = JSON.parse(fs.readFileSync(pkgPath, 'utf8')).description || '';
    } catch {
      // ignore invalid package.json
    }
  }
  return auditEntryList(entries, { target: abs, description });
}

export async function auditGithubRepo(repoSlug) {
  const cleanSlug = String(repoSlug || '').trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\/+$/, '');
  const parts = cleanSlug.split('/').filter(Boolean);
  if (parts.length < 2) {
    throw new Error(`Invalid GitHub repo format "${repoSlug}". Expected owner/name.`);
  }
  const [owner, repo] = parts;
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'alpha-radar-hub-wrapper-auditor/0.1.0',
  };
  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }

  const [metaRes, contentsRes] = await Promise.all([
    fetch(`https://api.github.com/repos/${owner}/${repo}`, { headers }),
    fetch(`https://api.github.com/repos/${owner}/${repo}/contents`, { headers }),
  ]);

  if (!contentsRes.ok) {
    throw new Error(`GitHub API error (${contentsRes.status}) while fetching ${owner}/${repo} contents.`);
  }
  const contents = await contentsRes.json();
  const meta = metaRes.ok ? await metaRes.json() : {};
  const entries = Array.isArray(contents) ? contents.map((item) => item.name) : [];

  return auditEntryList(entries, {
    target: `${owner}/${repo}`,
    description: meta?.description || '',
  });
}

function parseCliArgs(argv) {
  const out = { path: null, repo: null, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--json') out.json = true;
    else if (a === '--path' && argv[i + 1]) out.path = argv[++i];
    else if (a === '--repo' && argv[i + 1]) out.repo = argv[++i];
  }
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  (async () => {
    const args = parseCliArgs(process.argv.slice(2));
    const report = args.repo
      ? await auditGithubRepo(args.repo)
      : auditLocalRepo(args.path || process.cwd());

    if (args.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`=== Open-Source Anti-Wrapper Audit: ${report.target} ===`);
      console.log(`Skeleton Score: ${report.skeletonScore}/100 | Wrapper Risk: ${report.wrapperRiskScore}/10 | Verdict: ${report.verdictLabel} (${report.verdictTag})`);
      console.log(`Signals: src=${report.signals.hasSourceDir}, manifest=${report.signals.hasBuildManifest}, tests=${report.signals.hasTests}, ci=${report.signals.hasCi}, license=${report.signals.hasLicense}, docsOnly=${report.signals.isLikelyDocsOrListOnly}`);
      console.log(`Top-level entries (${report.entryCount}): ${report.topLevelEntries.slice(0, 12).join(', ')}`);
      console.log(`Daily Radar: ${report.radarUrl}`);
    }
  })().catch((err) => {
    console.error(`[wrapper-auditor] Error: ${err.message}`);
    process.exit(1);
  });
}
