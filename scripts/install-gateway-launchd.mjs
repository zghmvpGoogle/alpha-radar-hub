#!/usr/bin/env node
/**
 * macOS launchd daemon installer for Alpha Radar Hub Live Gateway
 * (`pnpm run gateway:install-launchd`).
 *
 * Generates and loads `~/Library/LaunchAgents/com.lucky.alpha-live-gateway.plist`
 * pointing at the persistent repo checkout, listening on `127.0.0.1:18787`,
 * with `RunAtLoad = true` and `KeepAlive = true`.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_REPO_DIR = path.resolve(__dirname, '..');

export const GATEWAY_LAUNCHD_LABEL = 'com.lucky.alpha-live-gateway';

function xmlEscape(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function getDefaultGatewayPaths(homeDir = os.homedir()) {
  const dataDir = path.join(homeDir, '.local', 'share', 'alpha-live-gateway');
  const configDir = path.join(homeDir, '.config', 'alpha-live-gateway');
  return {
    plistPath: path.join(homeDir, 'Library', 'LaunchAgents', `${GATEWAY_LAUNCHD_LABEL}.plist`),
    dbPath: path.join(dataDir, 'gateway.sqlite'),
    logDir: path.join(dataDir, 'logs'),
    envFile: path.join(configDir, 'gateway.env'),
  };
}

export function buildGatewayLaunchdPlist({
  label = GATEWAY_LAUNCHD_LABEL,
  repoDir = DEFAULT_REPO_DIR,
  nodeBin = process.execPath,
  host = '127.0.0.1',
  port = 18787,
  dbPath,
  logDir,
} = {}) {
  const defaults = getDefaultGatewayPaths();
  const resolvedRepoDir = path.resolve(repoDir);
  const serverEntry = path.join(resolvedRepoDir, 'packages', 'live-gateway', 'src', 'server.mjs');
  const resolvedDbPath = dbPath || defaults.dbPath;
  const resolvedLogDir = logDir || defaults.logDir;
  const stdoutLog = path.join(resolvedLogDir, 'gateway.stdout.log');
  const stderrLog = path.join(resolvedLogDir, 'gateway.stderr.log');
  const envPath = `${path.dirname(nodeBin)}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin`;

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>Label</key>',
    `  <string>${xmlEscape(label)}</string>`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    `    <string>${xmlEscape(nodeBin)}</string>`,
    `    <string>${xmlEscape(serverEntry)}</string>`,
    '  </array>',
    '  <key>WorkingDirectory</key>',
    `  <string>${xmlEscape(resolvedRepoDir)}</string>`,
    '  <key>EnvironmentVariables</key>',
    '  <dict>',
    '    <key>GATEWAY_HOST</key>',
    `    <string>${xmlEscape(host)}</string>`,
    '    <key>GATEWAY_PORT</key>',
    `    <string>${xmlEscape(String(port))}</string>`,
    '    <key>GATEWAY_DB_PATH</key>',
    `    <string>${xmlEscape(resolvedDbPath)}</string>`,
    '    <key>NODE_ENV</key>',
    '    <string>production</string>',
    '    <key>PATH</key>',
    `    <string>${xmlEscape(envPath)}</string>`,
    '  </dict>',
    '  <key>RunAtLoad</key>',
    '  <true/>',
    '  <key>KeepAlive</key>',
    '  <true/>',
    '  <key>ThrottleInterval</key>',
    '  <integer>5</integer>',
    '  <key>StandardOutPath</key>',
    `  <string>${xmlEscape(stdoutLog)}</string>`,
    '  <key>StandardErrorPath</key>',
    `  <string>${xmlEscape(stderrLog)}</string>`,
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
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

export function installGatewayLaunchd(options = {}) {
  const defaults = getDefaultGatewayPaths(options.homeDir);
  const repoDir = path.resolve(options.repoDir || DEFAULT_REPO_DIR);
  const host = options.host || '127.0.0.1';
  const port = Number(options.port || 18787);
  const plistPath = options.plistPath || defaults.plistPath;
  const dbPath = options.dbPath || defaults.dbPath;
  const logDir = options.logDir || defaults.logDir;
  const dryRun = Boolean(options.dryRun);

  const plistXml = buildGatewayLaunchdPlist({
    repoDir,
    nodeBin: options.nodeBin || process.execPath,
    host,
    port,
    dbPath,
    logDir,
  });

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      label: GATEWAY_LAUNCHD_LABEL,
      plistPath,
      repoDir,
      host,
      port,
      plistXml,
    };
  }

  fs.mkdirSync(path.dirname(plistPath), { recursive: true });
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  fs.mkdirSync(logDir, { recursive: true });
  fs.writeFileSync(plistPath, plistXml, { encoding: 'utf8', mode: 0o644 });

  if (process.platform === 'darwin') {
    const uid = typeof process.getuid === 'function' ? process.getuid() : '';
    const domain = `gui/${uid}`;
    try {
      execFileSync('launchctl', ['bootout', `${domain}/${GATEWAY_LAUNCHD_LABEL}`], {
        stdio: 'ignore',
      });
    } catch {
      // ignore if not currently loaded
    }
    try {
      execFileSync('launchctl', ['bootstrap', domain, plistPath], { stdio: 'inherit' });
    } catch {
      execFileSync('launchctl', ['load', '-w', plistPath], { stdio: 'inherit' });
    }
    try {
      execFileSync('launchctl', ['kickstart', '-k', `${domain}/${GATEWAY_LAUNCHD_LABEL}`], {
        stdio: 'ignore',
      });
    } catch {
      // ignore kickstart error if already starting
    }
  }

  return {
    ok: true,
    dryRun: false,
    label: GATEWAY_LAUNCHD_LABEL,
    plistPath,
    repoDir,
    host,
    port,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  try {
    const flags = parseFlags(process.argv.slice(2));
    if (flags.unload && process.platform === 'darwin') {
      const uid = typeof process.getuid === 'function' ? process.getuid() : '';
      execFileSync('launchctl', ['bootout', `gui/${uid}/${GATEWAY_LAUNCHD_LABEL}`], {
        stdio: 'inherit',
      });
      console.log(`[gateway:install-launchd] Unloaded ${GATEWAY_LAUNCHD_LABEL}.`);
      process.exit(0);
    }

    const res = installGatewayLaunchd({
      repoDir: flags['repo-dir'] || DEFAULT_REPO_DIR,
      host: flags.host || '127.0.0.1',
      port: flags.port ? Number(flags.port) : 18787,
      dryRun: Boolean(flags['dry-run']),
    });

    if (res.dryRun) {
      console.log(res.plistXml);
    } else {
      console.log(
        `[gateway:install-launchd] Installed & loaded ${res.label} -> ${res.plistPath} (repo=${res.repoDir}, listen=http://${res.host}:${res.port})`,
      );
    }
  } catch (err) {
    console.error(`[gateway:install-launchd] Error: ${err.message}`);
    process.exit(1);
  }
}
