#!/usr/bin/env node
/**
 * Unified Micro-Extensions & Agent Skills Factory Builder (`pnpm run extensions:build`).
 *
 * Product Line A: 3 Userscripts (`extensions/userscripts/*.user.js` -> `public/userscripts/*.user.js`)
 * Product Line B: VS Code extension (`.vsix` via `@vscode/vsce`) + Chrome MV3 offline `.zip`
 * Product Line C: 2 Agent Skills (`cloud-gpu-vram-auditor` & `open-source-wrapper-auditor` `.zip`)
 *
 * All binary build outputs (.vsix / .zip) are written into gitignored `dist-artifacts/`
 * (or a custom `--out-dir`) and NEVER committed to Git.
 */

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

export const DEFAULT_REPO = 'zghmvpGoogle/alpha-radar-hub';
export const DEFAULT_RELEASE_TAG = 'extension-assets';
export const DEFAULT_PAGES_BASE = 'https://zghmvpgoogle.github.io/alpha-radar-hub';

export const USERSCRIPT_SPECS = [
  {
    artifactId: 'llm-cost-inline-estimator',
    filename: 'llm-cost-inline-estimator.user.js',
    defaultMonetizationProviderId: 'openrouter',
    buildMonetizationBlock: (monetization, resolveUrl) => ({
      runpodUrl: resolveUrl('runpod', monetization),
      openrouterUrl: resolveUrl('openrouter', monetization),
      deepseekUrl: resolveUrl('deepseek', monetization),
      vastaiUrl: resolveUrl('vastai', monetization),
    }),
  },
  {
    artifactId: 'github-anti-wrapper-badge',
    filename: 'github-anti-wrapper-badge.user.js',
    defaultMonetizationProviderId: 'runpod',
    buildMonetizationBlock: (monetization, resolveUrl) => ({
      runpodUrl: resolveUrl('runpod', monetization),
      vastaiUrl: resolveUrl('vastai', monetization),
    }),
  },
  {
    artifactId: 'web-table-clean-exporter',
    filename: 'web-table-clean-exporter.user.js',
    defaultMonetizationProviderId: 'appsumo',
    buildMonetizationBlock: (monetization) => {
      const sponsors = monetization.sponsors || [];
      const findSponsor = (id, fallback) =>
        sponsors.find((s) => s.id === id && s.enabled && s.url)?.url || fallback;
      return {
        sponsorUrl: findSponsor('github_sponsors', 'https://github.com/sponsors/zghmvpGoogle'),
        buyMeACoffeeUrl: findSponsor('buymeacoffee', 'https://buymeacoffee.com/'),
        afdianUrl: findSponsor('afdian', 'https://afdian.com/'),
        gumroadUrl: (monetization.channels?.gumroadUrl || '').trim(),
      };
    },
  },
];

export const SKILL_SPECS = [
  {
    artifactId: 'cloud-gpu-vram-auditor',
    dirName: 'cloud-gpu-vram-auditor',
    defaultMonetizationProviderId: 'runpod',
  },
  {
    artifactId: 'open-source-wrapper-auditor',
    dirName: 'open-source-wrapper-auditor',
    defaultMonetizationProviderId: 'vastai',
  },
];

export function resolveProviderOutboundUrl(providerId, monetization) {
  const provider = monetization?.providers?.[providerId];
  if (!provider) return '';
  const affiliateUrl = (provider.affiliateUrl || '').trim();
  const referralParam = (provider.referralParam || '').trim();
  const officialUrl = (provider.officialUrl || '').trim();

  if (!affiliateUrl && !referralParam) {
    return officialUrl;
  }

  const baseTarget = affiliateUrl || officialUrl;
  if (!baseTarget) return '';

  let parsed;
  try {
    parsed = new URL(baseTarget);
  } catch {
    return baseTarget;
  }

  if (referralParam) {
    const cleanedParam = referralParam.replace(/^[?&]+/, '');
    const extraParams = new URLSearchParams(cleanedParam);
    for (const [k, v] of extraParams.entries()) {
      if (k && !parsed.searchParams.has(k)) {
        parsed.searchParams.set(k, v);
      }
    }
  }

  const utmSource = (monetization?.utmSource || 'alpha-radar-hub').trim();
  if (utmSource && !parsed.searchParams.has('utm_source')) {
    parsed.searchParams.set('utm_source', utmSource);
  }
  return parsed.toString();
}

export function parseUserScriptMetadata(sourceCode) {
  const blockMatch = String(sourceCode || '').match(
    /\/\/\s*==UserScript==\s*\r?\n([\s\S]*?)\r?\n\/\/\s*==\/UserScript==/,
  );
  if (!blockMatch) {
    return null;
  }

  const meta = {
    matches: [],
    grants: [],
    fields: {},
  };

  for (const line of blockMatch[1].split(/\r?\n/)) {
    const m = line.match(/^\/\/\s*@([a-zA-Z0-9_-]+)\s+(.+?)\s*$/);
    if (!m) continue;
    const key = m[1];
    const value = m[2];
    if (key === 'match') {
      meta.matches.push(value);
    } else if (key === 'grant') {
      meta.grants.push(value);
    } else {
      meta.fields[key] = value;
    }
  }
  return meta;
}

export function validateUserScriptHeader(sourceCode, expectedSlug, pagesBase = DEFAULT_PAGES_BASE) {
  const errors = [];
  const meta = parseUserScriptMetadata(sourceCode);
  if (!meta) {
    return { ok: false, meta: null, errors: ['Missing valid // ==UserScript== metadata block'] };
  }

  for (const req of ['name', 'namespace', 'version', 'description', 'author', 'license', 'downloadURL', 'updateURL']) {
    if (!meta.fields[req]) {
      errors.push(`Missing required @${req} header`);
    }
  }

  if (meta.matches.length === 0) {
    errors.push('At least one @match rule is required');
  }

  if (!meta.grants.includes('none')) {
    errors.push('Userscript must declare @grant none');
  }

  const expectedUrl = `${pagesBase.replace(/\/+$/, '')}/userscripts/${expectedSlug}.user.js`;
  if (meta.fields.downloadURL && meta.fields.downloadURL !== expectedUrl) {
    errors.push(`@downloadURL mismatch: expected "${expectedUrl}", got "${meta.fields.downloadURL}"`);
  }
  if (meta.fields.updateURL && meta.fields.updateURL !== expectedUrl) {
    errors.push(`@updateURL mismatch: expected "${expectedUrl}", got "${meta.fields.updateURL}"`);
  }

  return { ok: errors.length === 0, meta, errors };
}

export function parseSkillFrontmatter(markdownText) {
  const match = String(markdownText || '').match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return null;
  const body = match[1];
  const name = body.match(/^name:\s*["']?([^"'\r\n]+)["']?/m)?.[1]?.trim() || '';
  const description = body.match(/^description:\s*["']?([^"'\r\n]+)["']?/m)?.[1]?.trim() || '';
  const version = body.match(/^\s*version:\s*["']?([^"'\r\n]+)["']?/m)?.[1]?.trim() || '0.1.0';
  return { name, description, version };
}

export function computeFileHashAndSize(filePath) {
  const buf = fs.readFileSync(filePath);
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  return { bytes: buf.length, sha256 };
}

function createZipArchive(sourceDir, outputZipPath, includeRootFolder = false) {
  fs.rmSync(outputZipPath, { force: true });
  fs.mkdirSync(path.dirname(outputZipPath), { recursive: true });
  if (includeRootFolder) {
    const parentDir = path.dirname(sourceDir);
    const folderName = path.basename(sourceDir);
    execFileSync('zip', ['-rq', '-X', outputZipPath, folderName, '-x', '*.DS_Store', '*/.DS_Store'], {
      cwd: parentDir,
      stdio: 'inherit',
    });
  } else {
    execFileSync('zip', ['-rq', '-X', outputZipPath, '.', '-x', '*.DS_Store', '*/.DS_Store'], {
      cwd: sourceDir,
      stdio: 'inherit',
    });
  }
}

export function buildExtensions(options = {}) {
  const rootDir = options.rootDir || ROOT_DIR;
  const outDir = path.resolve(rootDir, options.outDir || 'dist-artifacts');
  const repo = options.repo || DEFAULT_REPO;
  const releaseTag = options.releaseTag || DEFAULT_RELEASE_TAG;
  const pagesBase = (options.pagesBase || DEFAULT_PAGES_BASE).replace(/\/+$/, '');
  const releaseBase = `https://github.com/${repo}/releases/download/${releaseTag}`;

  const monetizationPath = path.join(rootDir, 'config', 'monetization.json');
  const monetization = JSON.parse(fs.readFileSync(monetizationPath, 'utf8'));

  fs.mkdirSync(outDir, { recursive: true });
  const publicUserscriptsDir = path.join(rootDir, 'public', 'userscripts');
  fs.mkdirSync(publicUserscriptsDir, { recursive: true });

  const artifacts = [];

  // 1. Product Line A: 3 Userscripts
  for (const spec of USERSCRIPT_SPECS) {
    const srcPath = path.join(rootDir, 'extensions', 'userscripts', spec.filename);
    if (!fs.existsSync(srcPath)) {
      throw new Error(`Missing userscript source: ${srcPath}`);
    }
    let code = fs.readFileSync(srcPath, 'utf8');
    const monetizationPayload = spec.buildMonetizationBlock(monetization, resolveProviderOutboundUrl);
    const markerRe = /\/\*__MONETIZATION_CONFIG__\*\/[\s\S]*?\/\*__END_MONETIZATION_CONFIG__\*\//;
    if (!markerRe.test(code)) {
      throw new Error(`Userscript ${spec.filename} is missing __MONETIZATION_CONFIG__ markers`);
    }
    const injectedJson = JSON.stringify(monetizationPayload, null, 2)
      .split('\n')
      .map((line, idx) => (idx === 0 ? line : `  ${line}`))
      .join('\n');
    code = code.replace(
      markerRe,
      `/*__MONETIZATION_CONFIG__*/ ${injectedJson} /*__END_MONETIZATION_CONFIG__*/`,
    );

    const headerCheck = validateUserScriptHeader(code, spec.artifactId, pagesBase);
    if (!headerCheck.ok) {
      throw new Error(
        `Invalid UserScript metadata in ${spec.filename}: ${headerCheck.errors.join('; ')}`,
      );
    }

    const publicOut = path.join(publicUserscriptsDir, spec.filename);
    const artifactOut = path.join(outDir, spec.filename);
    if (!options.skipPublicWrite) {
      fs.writeFileSync(publicOut, code, 'utf8');
    }
    fs.writeFileSync(artifactOut, code, 'utf8');

    const { bytes, sha256 } = computeFileHashAndSize(artifactOut);
    artifacts.push({
      artifactId: spec.artifactId,
      kind: 'userscript',
      name: headerCheck.meta.fields.name,
      version: headerCheck.meta.fields.version,
      filename: spec.filename,
      localPath: artifactOut,
      publicPath: publicOut,
      downloadUrl: `${pagesBase}/userscripts/${spec.filename}`,
      releaseMirrorUrl: `${releaseBase}/${spec.filename}`,
      bytes,
      sha256,
      defaultMonetizationProviderId: spec.defaultMonetizationProviderId,
    });
  }

  // 2. Product Line B1: VS Code Extension (.vsix via @vscode/vsce)
  const vscodeDir = path.join(rootDir, 'extensions', 'vscode-alpha-compute');
  const vscodePkg = JSON.parse(fs.readFileSync(path.join(vscodeDir, 'package.json'), 'utf8'));
  const vsixFilename = `${vscodePkg.name}-${vscodePkg.version}.vsix`;
  const vsixOut = path.join(outDir, vsixFilename);
  const vsceBin = path.join(rootDir, 'node_modules', '.bin', process.platform === 'win32' ? 'vsce.cmd' : 'vsce');
  if (!fs.existsSync(vsceBin)) {
    throw new Error(`@vscode/vsce binary not found at ${vsceBin}. Run "pnpm install" first.`);
  }
  fs.rmSync(vsixOut, { force: true });
  execFileSync(vsceBin, ['package', '--no-dependencies', '--out', vsixOut], {
    cwd: vscodeDir,
    stdio: 'inherit',
  });
  if (!fs.existsSync(vsixOut)) {
    throw new Error(`vsce failed to generate ${vsixOut}`);
  }
  const vsixStats = computeFileHashAndSize(vsixOut);
  artifacts.push({
    artifactId: vscodePkg.name,
    kind: 'vscode-extension',
    name: vscodePkg.displayName || vscodePkg.name,
    version: vscodePkg.version,
    filename: vsixFilename,
    localPath: vsixOut,
    downloadUrl: `${releaseBase}/${vsixFilename}`,
    releaseMirrorUrl: `${releaseBase}/${vsixFilename}`,
    bytes: vsixStats.bytes,
    sha256: vsixStats.sha256,
    defaultMonetizationProviderId: 'runpod',
  });

  // 3. Product Line B2: Chrome Manifest V3 Offline Extension (.zip)
  const mv3Dir = path.join(rootDir, 'extensions', 'chrome-mv3-alpha-compute');
  const mv3Manifest = JSON.parse(fs.readFileSync(path.join(mv3Dir, 'manifest.json'), 'utf8'));
  if (mv3Manifest.manifest_version !== 3) {
    throw new Error(`Expected Chrome MV3 manifest_version 3, got ${mv3Manifest.manifest_version}`);
  }
  const mv3Filename = `alpha-compute-mv3-${mv3Manifest.version}.zip`;
  const mv3Out = path.join(outDir, mv3Filename);
  createZipArchive(mv3Dir, mv3Out, false);
  const mv3Stats = computeFileHashAndSize(mv3Out);
  artifacts.push({
    artifactId: 'alpha-compute-mv3',
    kind: 'chrome-mv3-zip',
    name: mv3Manifest.name,
    version: mv3Manifest.version,
    filename: mv3Filename,
    localPath: mv3Out,
    downloadUrl: `${releaseBase}/${mv3Filename}`,
    releaseMirrorUrl: `${releaseBase}/${mv3Filename}`,
    bytes: mv3Stats.bytes,
    sha256: mv3Stats.sha256,
    defaultMonetizationProviderId: 'openrouter',
  });

  // 4. Product Line C: 2 Agent Skills (.zip)
  for (const skill of SKILL_SPECS) {
    const skillDir = path.join(rootDir, 'extensions', 'skills', skill.dirName);
    const skillMdPath = path.join(skillDir, 'SKILL.md');
    if (!fs.existsSync(skillMdPath)) {
      throw new Error(`Missing SKILL.md for skill ${skill.artifactId}`);
    }
    const fm = parseSkillFrontmatter(fs.readFileSync(skillMdPath, 'utf8'));
    if (!fm || !fm.name || !fm.description) {
      throw new Error(`Invalid SKILL.md frontmatter in ${skillMdPath}`);
    }
    const zipFilename = `${skill.artifactId}-${fm.version}.zip`;
    const zipOut = path.join(outDir, zipFilename);
    createZipArchive(skillDir, zipOut, true);
    const skillStats = computeFileHashAndSize(zipOut);
    artifacts.push({
      artifactId: skill.artifactId,
      kind: 'agent-skill',
      name: fm.name,
      version: fm.version,
      filename: zipFilename,
      localPath: zipOut,
      downloadUrl: `${releaseBase}/${zipFilename}`,
      releaseMirrorUrl: `${releaseBase}/${zipFilename}`,
      bytes: skillStats.bytes,
      sha256: skillStats.sha256,
      defaultMonetizationProviderId: skill.defaultMonetizationProviderId,
    });
  }

  // Write checksums file and local build manifest into gitignored dist-artifacts/
  const checksumLines = artifacts.map((a) => `${a.sha256}  ${a.filename}`).join('\n') + '\n';
  const checksumsPath = path.join(outDir, 'SHA256SUMS.txt');
  fs.writeFileSync(checksumsPath, checksumLines, 'utf8');

  const manifest = {
    meta: {
      schemaVersion: '1.0',
      builtAt: new Date().toISOString(),
      repo,
      releaseTag,
      pagesBaseUrl: pagesBase,
      artifactCount: artifacts.length,
    },
    artifacts: artifacts.map(({ localPath, publicPath, ...rest }) => rest),
    _localFiles: artifacts.map((a) => a.localPath).concat([checksumsPath]),
  };

  fs.writeFileSync(
    path.join(outDir, 'build-manifest.json'),
    JSON.stringify(manifest, null, 2) + '\n',
    'utf8',
  );

  console.log(
    `[extensions:build] Built ${artifacts.length} extension/skill artifact(s) into ${path.relative(rootDir, outDir)}/ and public/userscripts/`,
  );
  for (const a of artifacts) {
    console.log(`  - [${a.kind}] ${a.filename} (${a.bytes} B, sha256=${a.sha256.slice(0, 12)}...)`);
  }

  return manifest;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  try {
    buildExtensions({ rootDir: ROOT_DIR });
  } catch (err) {
    console.error(`[extensions:build] Fatal error: ${err.message}`);
    process.exit(1);
  }
}
