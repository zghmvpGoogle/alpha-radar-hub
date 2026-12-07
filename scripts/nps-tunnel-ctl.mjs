#!/usr/bin/env node
/**
 * NPS (`npc`) Tunnel Control & macOS launchd Manager (`pnpm run gateway:nps`).
 *
 * Commands:
 *   --status
 *   --download-npc --flavor djylb|yisier|ehang [--dry-run]
 *   --setup-tunnel --server <host:port> --vkey <key> [--type tcp] [--dry-run]
 *
 * Security invariants:
 * - Secrets (`NPS_SERVER`, `NPS_VKEY`) are NEVER written inside the Git repository.
 * - Written exclusively to `~/.config/alpha-live-gateway/nps.env` with `chmod 600`.
 * - Plist `~/Library/LaunchAgents/com.lucky.alpha-npc-tunnel.plist` invokes a wrapper
 *   script that sources `nps.env` at runtime so plaintext `vkey` is never stored in XML.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

export const NPC_LAUNCHD_LABEL = 'com.lucky.alpha-npc-tunnel';

export const NPS_FLAVORS = {
  djylb: {
    id: 'djylb',
    repo: 'djylb/nps',
    apiUrl: 'https://api.github.com/repos/djylb/nps/releases/latest',
    assetPrefix: 'darwin_arm64_client',
  },
  yisier: {
    id: 'yisier',
    repo: 'yisier/nps',
    apiUrl: 'https://api.github.com/repos/yisier/nps/releases/latest',
    assetPrefix: 'darwin_arm64_client',
  },
  ehang: {
    id: 'ehang',
    repo: 'ehang-io/nps',
    apiUrl: 'https://api.github.com/repos/ehang-io/nps/releases/latest',
    assetPrefix: 'darwin_arm64_client',
  },
};

function xmlEscape(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function getDefaultNpsPaths(homeDir = os.homedir()) {
  const dataDir = path.join(homeDir, '.local', 'share', 'alpha-live-gateway');
  const configDir = path.join(homeDir, '.config', 'alpha-live-gateway');
  return {
    binDir: path.join(dataDir, 'bin'),
    npcBin: path.join(dataDir, 'bin', 'npc'),
    wrapperScript: path.join(dataDir, 'bin', 'run-npc.sh'),
    logDir: path.join(dataDir, 'logs'),
    envFile: path.join(configDir, 'nps.env'),
    plistPath: path.join(homeDir, 'Library', 'LaunchAgents', `${NPC_LAUNCHD_LABEL}.plist`),
  };
}

export function assertPathOutsideRepo(targetPath, repoRoot = REPO_ROOT) {
  const resolvedTarget = path.resolve(targetPath);
  const resolvedRepo = path.resolve(repoRoot);
  if (
    resolvedTarget === resolvedRepo ||
    resolvedTarget.startsWith(resolvedRepo + path.sep)
  ) {
    throw new Error(
      `Security violation: Refusing to write NPS secrets inside Git repository ("${resolvedTarget}").`,
    );
  }
}

export function resolveNpcReleaseSpec(
  flavor = 'djylb',
  { platform = process.platform, arch = process.arch } = {},
) {
  const key = String(flavor || 'djylb').trim().toLowerCase();
  const entry = NPS_FLAVORS[key];
  if (!entry) {
    throw new Error(
      `Unsupported NPS flavor "${flavor}". Supported flavors: ${Object.keys(NPS_FLAVORS).join(', ')}`,
    );
  }
  const osTag = platform === 'darwin' ? 'darwin' : platform === 'linux' ? 'linux' : platform;
  const archTag = arch === 'arm64' ? 'arm64' : arch === 'x64' ? 'amd64' : arch;
  const assetPattern = `${osTag}_${archTag}_client`;
  return {
    flavor: entry.id,
    repo: entry.repo,
    apiUrl: entry.apiUrl,
    osTag,
    archTag,
    assetPattern,
    fallbackAssetName: `${osTag}_${archTag}_client.tar.gz`,
  };
}

export function buildNpsEnvContent({ server, vkey, type = 'tcp' }) {
  const cleanServer = String(server || '').trim();
  const cleanVkey = String(vkey || '').trim();
  const cleanType = String(type || 'tcp').trim();
  if (!cleanServer || !cleanServer.includes(':')) {
    throw new Error('Invalid --server value. Expected "host:port" (e.g. us-vps.example.com:8024).');
  }
  if (!cleanVkey || cleanVkey.length < 4) {
    throw new Error('Invalid --vkey value. Provide the NPS client verification key.');
  }
  if (/[\r\n'"]/.test(cleanServer) || /[\r\n'"]/.test(cleanVkey) || /[\r\n'"]/.test(cleanType)) {
    throw new Error('NPS config values must not contain newlines or quotes.');
  }
  return [
    '# Alpha Radar Hub NPS Tunnel Credentials (chmod 600 — NEVER commit to Git)',
    `NPS_SERVER=${cleanServer}`,
    `NPS_VKEY=${cleanVkey}`,
    `NPS_TYPE=${cleanType}`,
    '',
  ].join('\n');
}

export function buildNpcWrapperScript({ npcBin, envFile }) {
  return [
    '#!/bin/sh',
    'set -eu',
    `ENV_FILE="${envFile}"`,
    `NPC_BIN="${npcBin}"`,
    'if [ ! -f "$ENV_FILE" ]; then',
    '  echo "[alpha-npc-tunnel] Missing $ENV_FILE" >&2',
    '  exit 1',
    'fi',
    'set -a',
    '. "$ENV_FILE"',
    'set +a',
    'exec "$NPC_BIN" -server="$NPS_SERVER" -vkey="$NPS_VKEY" -type="${NPS_TYPE:-tcp}"',
    '',
  ].join('\n');
}

export function buildNpcLaunchdPlist({
  label = NPC_LAUNCHD_LABEL,
  wrapperScript,
  logDir,
} = {}) {
  const defaults = getDefaultNpsPaths();
  const resolvedWrapper = wrapperScript || defaults.wrapperScript;
  const resolvedLogDir = logDir || defaults.logDir;
  const stdoutLog = path.join(resolvedLogDir, 'npc.stdout.log');
  const stderrLog = path.join(resolvedLogDir, 'npc.stderr.log');

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>Label</key>',
    `  <string>${xmlEscape(label)}</string>`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    '    <string>/bin/sh</string>',
    `    <string>${xmlEscape(resolvedWrapper)}</string>`,
    '  </array>',
    '  <key>RunAtLoad</key>',
    '  <true/>',
    '  <key>KeepAlive</key>',
    '  <true/>',
    '  <key>ThrottleInterval</key>',
    '  <integer>10</integer>',
    '  <key>StandardOutPath</key>',
    `  <string>${xmlEscape(stdoutLog)}</string>`,
    '  <key>StandardErrorPath</key>',
    `  <string>${xmlEscape(stderrLog)}</string>`,
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

export function getNpsTunnelStatus(options = {}) {
  const paths = { ...getDefaultNpsPaths(options.homeDir), ...options };
  let envMode = null;
  if (fs.existsSync(paths.envFile)) {
    envMode = (fs.statSync(paths.envFile).mode & 0o777).toString(8).padStart(3, '0');
  }
  return {
    npcInstalled: fs.existsSync(paths.npcBin),
    npcBin: paths.npcBin,
    envConfigured: fs.existsSync(paths.envFile),
    envFile: paths.envFile,
    envMode,
    plistInstalled: fs.existsSync(paths.plistPath),
    plistPath: paths.plistPath,
    label: NPC_LAUNCHD_LABEL,
  };
}

export async function downloadNpcBinary({
  flavor = 'djylb',
  homeDir = os.homedir(),
  dryRun = false,
  fetchImpl = globalThis.fetch,
} = {}) {
  const spec = resolveNpcReleaseSpec(flavor);
  const paths = getDefaultNpsPaths(homeDir);

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      spec,
      destination: paths.npcBin,
    };
  }

  const res = await fetchImpl(spec.apiUrl, {
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'AlphaRadarLiveGateway/1.0',
    },
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch GitHub release metadata for ${spec.repo}: HTTP ${res.status}`);
  }
  const release = await res.json();
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const asset =
    assets.find(
      (a) =>
        String(a.name || '').toLowerCase().includes(spec.assetPattern) &&
        String(a.name || '').toLowerCase().endsWith('.tar.gz'),
    ) ||
    assets.find((a) => String(a.name || '').toLowerCase().includes(spec.assetPattern));

  if (!asset || !asset.browser_download_url) {
    throw new Error(
      `No matching "${spec.assetPattern}" release asset found in ${spec.repo} (${release.tag_name || 'latest'}).`,
    );
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'alpha-npc-dl-'));
  try {
    const archivePath = path.join(tmpDir, asset.name);
    const dlRes = await fetchImpl(asset.browser_download_url, {
      headers: { 'User-Agent': 'AlphaRadarLiveGateway/1.0' },
    });
    if (!dlRes.ok) {
      throw new Error(`Failed to download ${asset.browser_download_url}: HTTP ${dlRes.status}`);
    }
    const buf = Buffer.from(await dlRes.arrayBuffer());
    fs.writeFileSync(archivePath, buf);

    const extractDir = path.join(tmpDir, 'extracted');
    fs.mkdirSync(extractDir, { recursive: true });
    execFileSync('tar', ['-xzf', archivePath, '-C', extractDir], { stdio: 'inherit' });

    const candidateBin = path.join(extractDir, 'npc');
    if (!fs.existsSync(candidateBin)) {
      throw new Error(`Extracted archive "${asset.name}" did not contain expected "npc" binary.`);
    }

    fs.mkdirSync(paths.binDir, { recursive: true });
    fs.copyFileSync(candidateBin, paths.npcBin);
    fs.chmodSync(paths.npcBin, 0o755);

    return {
      ok: true,
      dryRun: false,
      flavor: spec.flavor,
      repo: spec.repo,
      releaseTag: release.tag_name,
      assetName: asset.name,
      destination: paths.npcBin,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export function setupNpsTunnel({
  server,
  vkey,
  type = 'tcp',
  homeDir = os.homedir(),
  envFile,
  plistPath,
  npcBin,
  wrapperScript,
  logDir,
  dryRun = false,
  repoRoot = REPO_ROOT,
} = {}) {
  const defaults = getDefaultNpsPaths(homeDir);
  const resolvedEnvFile = envFile || defaults.envFile;
  const resolvedPlistPath = plistPath || defaults.plistPath;
  const resolvedNpcBin = npcBin || defaults.npcBin;
  const resolvedWrapper = wrapperScript || defaults.wrapperScript;
  const resolvedLogDir = logDir || defaults.logDir;

  assertPathOutsideRepo(resolvedEnvFile, repoRoot);

  const envContent = buildNpsEnvContent({ server, vkey, type });
  const wrapperContent = buildNpcWrapperScript({
    npcBin: resolvedNpcBin,
    envFile: resolvedEnvFile,
  });
  const plistXml = buildNpcLaunchdPlist({
    wrapperScript: resolvedWrapper,
    logDir: resolvedLogDir,
  });

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      envFile: resolvedEnvFile,
      wrapperScript: resolvedWrapper,
      plistPath: resolvedPlistPath,
      plistXml,
    };
  }

  fs.mkdirSync(path.dirname(resolvedEnvFile), { recursive: true, mode: 0o700 });
  fs.writeFileSync(resolvedEnvFile, envContent, { encoding: 'utf8', mode: 0o600 });
  fs.chmodSync(resolvedEnvFile, 0o600);

  fs.mkdirSync(path.dirname(resolvedWrapper), { recursive: true });
  fs.writeFileSync(resolvedWrapper, wrapperContent, { encoding: 'utf8', mode: 0o700 });
  fs.chmodSync(resolvedWrapper, 0o700);

  fs.mkdirSync(resolvedLogDir, { recursive: true });
  fs.mkdirSync(path.dirname(resolvedPlistPath), { recursive: true });
  fs.writeFileSync(resolvedPlistPath, plistXml, { encoding: 'utf8', mode: 0o644 });

  if (process.platform === 'darwin') {
    const uid = typeof process.getuid === 'function' ? process.getuid() : '';
    const domain = `gui/${uid}`;
    try {
      execFileSync('launchctl', ['bootout', `${domain}/${NPC_LAUNCHD_LABEL}`], {
        stdio: 'ignore',
      });
    } catch {
      // ignore
    }
    try {
      execFileSync('launchctl', ['bootstrap', domain, resolvedPlistPath], { stdio: 'inherit' });
    } catch {
      execFileSync('launchctl', ['load', '-w', resolvedPlistPath], { stdio: 'inherit' });
    }
  }

  return {
    ok: true,
    dryRun: false,
    envFile: resolvedEnvFile,
    wrapperScript: resolvedWrapper,
    plistPath: resolvedPlistPath,
    label: NPC_LAUNCHD_LABEL,
  };
}

function parseFlags(rawArgv) {
  const argv = rawArgv[0] === '--' ? rawArgv.slice(1) : rawArgv;
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
    }
  }
  return flags;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  (async () => {
    try {
      const flags = parseFlags(process.argv.slice(2));
      if (flags.status) {
        console.log(JSON.stringify(getNpsTunnelStatus(), null, 2));
        return;
      }
      if (flags['download-npc']) {
        const flavor = String(flags.flavor || 'djylb');
        const result = await downloadNpcBinary({
          flavor,
          dryRun: Boolean(flags['dry-run']),
        });
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      if (flags['setup-tunnel']) {
        const result = setupNpsTunnel({
          server: flags.server,
          vkey: flags.vkey,
          type: flags.type || 'tcp',
          dryRun: Boolean(flags['dry-run']),
        });
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      console.log(
        [
          'Usage: pnpm run gateway:nps -- [options]',
          '  --status                                                Inspect npc binary, nps.env, and launchd plist',
          '  --download-npc --flavor djylb|yisier|ehang [--dry-run]  Download darwin_arm64 npc binary',
          '  --setup-tunnel --server <host:port> --vkey <key>        Write chmod 600 nps.env & install launchd plist',
        ].join('\n'),
      );
    } catch (err) {
      console.error(`[gateway:nps] Error: ${err.message}`);
      process.exit(1);
    }
  })();
}
