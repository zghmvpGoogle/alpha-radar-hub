#!/usr/bin/env node
/**
 * Zero-Fee Micro-Extensions & Agent Skills GitHub Release Publisher (`pnpm run extensions:publish-release`).
 *
 * 1. Builds all extension & skill artifacts into gitignored `dist-artifacts/` (and `public/userscripts/`).
 * 2. Ensures public GitHub Release `extension-assets` exists on `zghmvpGoogle/alpha-radar-hub`.
 * 3. Uploads all built binary/script artifacts + SHA256SUMS.txt via `gh release upload --clobber`.
 * 4. Writes authoritative lightweight metadata (`downloadUrl`, `bytes`, `sha256`) to
 *    `data/snapshots/extension-artifacts.json` (zero binary files committed to Git).
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildExtensions,
  DEFAULT_PAGES_BASE,
  DEFAULT_RELEASE_TAG,
  DEFAULT_REPO,
} from './build-extensions.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

export const RELEASE_TITLE = 'Alpha Radar Micro-Extensions & Agent Skills Assets';
export const RELEASE_NOTES =
  'Automated zero-fee distribution assets for Alpha Radar Hub: VS Code/Cursor/Windsurf .vsix, Chrome MV3 offline .zip, Agent Skills .zip, Userscript mirrors, and SHA256SUMS.txt.';

function parseArgs(argv) {
  const args = {
    repo: DEFAULT_REPO,
    tag: DEFAULT_RELEASE_TAG,
    pagesBase: DEFAULT_PAGES_BASE,
    skipUpload: false,
    skipBuild: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--repo' && argv[i + 1]) args.repo = argv[++i];
    else if (token === '--tag' && argv[i + 1]) args.tag = argv[++i];
    else if (token === '--pages-base' && argv[i + 1]) args.pagesBase = argv[++i];
    else if (token === '--skip-upload') args.skipUpload = true;
    else if (token === '--skip-build') args.skipBuild = true;
  }
  return args;
}

function ensureGithubRelease(repo, tag) {
  try {
    execFileSync('gh', ['release', 'view', tag, '--repo', repo], {
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
    });
    console.log(`[extensions:publish-release] GitHub Release "${tag}" exists on ${repo}.`);
  } catch {
    console.log(`[extensions:publish-release] Creating GitHub Release "${tag}" on ${repo}...`);
    execFileSync(
      'gh',
      [
        'release',
        'create',
        tag,
        '--repo',
        repo,
        '--title',
        RELEASE_TITLE,
        '--notes',
        RELEASE_NOTES,
      ],
      { stdio: 'inherit' },
    );
  }
}

export function publishExtensionsRelease(options = {}) {
  const rootDir = options.rootDir || ROOT_DIR;
  const repo = options.repo || DEFAULT_REPO;
  const tag = options.tag || DEFAULT_RELEASE_TAG;
  const pagesBase = options.pagesBase || DEFAULT_PAGES_BASE;
  const skipUpload = Boolean(options.skipUpload);
  const outDir = path.resolve(rootDir, options.outDir || 'dist-artifacts');

  let manifest;
  const manifestPath = path.join(outDir, 'build-manifest.json');
  if (options.skipBuild && fs.existsSync(manifestPath)) {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } else {
    manifest = buildExtensions({ rootDir, outDir, repo, releaseTag: tag, pagesBase });
  }

  const uploadFiles = (manifest._localFiles || []).filter((f) => fs.existsSync(f));
  if (uploadFiles.length === 0) {
    throw new Error('No built artifacts found to upload.');
  }

  if (!skipUpload) {
    ensureGithubRelease(repo, tag);
    console.log(
      `[extensions:publish-release] Uploading ${uploadFiles.length} asset(s) to ${repo} release "${tag}"...`,
    );
    execFileSync('gh', ['release', 'upload', tag, ...uploadFiles, '--repo', repo, '--clobber'], {
      stdio: 'inherit',
    });
  } else {
    console.log('[extensions:publish-release] --skip-upload set; skipping GitHub Release upload.');
  }

  const snapshot = {
    meta: {
      ...manifest.meta,
      publishedAt: new Date().toISOString(),
      releaseUrl: `https://github.com/${repo}/releases/tag/${tag}`,
    },
    artifacts: manifest.artifacts,
  };

  const snapshotPath = path.join(rootDir, 'data', 'snapshots', 'extension-artifacts.json');
  fs.mkdirSync(path.dirname(snapshotPath), { recursive: true });
  fs.writeFileSync(snapshotPath, JSON.stringify(snapshot, null, 2) + '\n', 'utf8');

  console.log(
    `[extensions:publish-release] Wrote ${snapshot.artifacts.length} artifact metadata entries -> ${path.relative(rootDir, snapshotPath)}`,
  );
  return snapshot;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  try {
    const args = parseArgs(process.argv.slice(2));
    publishExtensionsRelease({
      rootDir: ROOT_DIR,
      repo: args.repo,
      tag: args.tag,
      pagesBase: args.pagesBase,
      skipUpload: args.skipUpload,
      skipBuild: args.skipBuild,
    });
  } catch (err) {
    console.error(`[extensions:publish-release] Fatal error: ${err.message}`);
    process.exit(1);
  }
}
