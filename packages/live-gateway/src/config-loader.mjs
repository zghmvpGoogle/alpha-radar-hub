/**
 * Runtime configuration, snapshot, curated data, and monetization helper for Live Gateway.
 * Pure ESM with zero external repo dependencies.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const DEFAULT_REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

export const DEFAULT_ENV_FILE = path.join(
  os.homedir(),
  '.config',
  'alpha-live-gateway',
  'gateway.env',
);

export const DEFAULT_DB_PATH = path.join(
  os.homedir(),
  '.local',
  'share',
  'alpha-live-gateway',
  'gateway.sqlite',
);

const PROVIDER_ALIASES = {
  lambda: 'lambdalabs',
  'lambda-labs': 'lambdalabs',
  'lambda labs': 'lambdalabs',
  vast: 'vastai',
  'vast.ai': 'vastai',
  'vast-ai': 'vastai',
  'runpod.io': 'runpod',
  together_ai: 'together',
  'together-ai': 'together',
  togetherai: 'together',
  fireworks_ai: 'fireworks',
  'fireworks-ai': 'fireworks',
  fireworksai: 'fireworks',
  gemini: 'google',
  vertex_ai: 'google',
  'google-cloud': 'gcp',
  datacrunch: 'verda',
  'digital-ocean': 'digitalocean',
  'tensor-dock': 'tensordock',
};

/**
 * Parse a simple KEY=VALUE .env file without mutating existing process.env entries.
 */
export function loadGatewayEnvFile(envFilePath = DEFAULT_ENV_FILE) {
  const loaded = {};
  if (!envFilePath || !fs.existsSync(envFilePath)) {
    return loaded;
  }
  const raw = fs.readFileSync(envFilePath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (key) {
      loaded[key] = val;
      if (process.env[key] === undefined) {
        process.env[key] = val;
      }
    }
  }
  return loaded;
}

function readJsonSafe(filePath, fallback = null) {
  if (!fs.existsSync(filePath)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

export function loadMonetizationConfig(repoRoot = DEFAULT_REPO_ROOT) {
  return readJsonSafe(path.join(repoRoot, 'config', 'monetization.json'), {
    utmSource: 'alpha-radar-hub',
    channels: {},
    providers: {},
    sponsors: [],
  });
}

export function normalizeProviderId(providerId) {
  const key = String(providerId || '').trim().toLowerCase();
  return PROVIDER_ALIASES[key] ?? key;
}

export function buildOutboundUrl(providerId, fallbackUrl, config) {
  const normalized = normalizeProviderId(providerId);
  const provider = config?.providers?.[normalized];
  const cleanFallback = String(fallbackUrl || '').trim();
  const officialBase = cleanFallback || provider?.officialUrl?.trim() || '';

  if (!provider) return officialBase;

  const affiliateUrl = String(provider.affiliateUrl || '').trim();
  const referralParam = String(provider.referralParam || '').trim();

  if (!affiliateUrl && !referralParam) {
    return cleanFallback || provider.officialUrl?.trim() || '';
  }

  const baseTarget = affiliateUrl || cleanFallback || provider.officialUrl?.trim() || '';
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

  const utmSource = String(config?.utmSource || 'alpha-radar-hub').trim();
  if (utmSource && !parsed.searchParams.has('utm_source')) {
    parsed.searchParams.set('utm_source', utmSource);
  }

  return parsed.toString();
}

export function loadSnapshots(repoRoot = DEFAULT_REPO_ROOT) {
  const gpuSnapshot = readJsonSafe(path.join(repoRoot, 'data', 'snapshots', 'gpu-pricing.json'), {
    meta: { fetchedAt: '', totalOffers: 0, liveProvidersSucceeded: [] },
    summaryByGpu: [],
    offers: [],
  });
  const llmSnapshot = readJsonSafe(path.join(repoRoot, 'data', 'snapshots', 'llm-pricing.json'), {
    meta: { fetchedAt: '', selectedCount: 0 },
    models: [],
  });

  const radarDir = path.join(repoRoot, 'data', 'curated', 'radar');
  let latestRadar = null;
  if (fs.existsSync(radarDir)) {
    const files = fs
      .readdirSync(radarDir)
      .filter((f) => f.endsWith('.json'))
      .sort()
      .reverse();
    if (files.length > 0) {
      latestRadar = readJsonSafe(path.join(radarDir, files[0]), null);
    }
  }

  const prewarmedDir = path.join(repoRoot, 'data', 'curated', 'prewarmed-audits');
  const prewarmedAudits = [];
  if (fs.existsSync(prewarmedDir)) {
    for (const file of fs.readdirSync(prewarmedDir).filter((f) => f.endsWith('.json')).sort()) {
      const parsed = readJsonSafe(path.join(prewarmedDir, file), null);
      if (parsed && parsed.slug && parsed.target) {
        prewarmedAudits.push(parsed);
      }
    }
  }

  return {
    gpuSnapshot,
    llmSnapshot,
    latestRadar,
    prewarmedAudits,
  };
}

/**
 * Lightweight filesystem metadata fingerprint (file count + mtimeMs + byte size)
 * for hot-reload change detection without reading file contents on idle ticks.
 */
export function computeDataFingerprint(repoRoot = DEFAULT_REPO_ROOT) {
  const dirs = [
    path.join(repoRoot, 'data', 'curated', 'prewarmed-audits'),
    path.join(repoRoot, 'data', 'snapshots'),
    path.join(repoRoot, 'data', 'curated', 'radar'),
  ];
  const parts = [];
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) {
      parts.push(`${path.basename(dir)}:missing`);
      continue;
    }
    let files;
    try {
      files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
    } catch {
      parts.push(`${path.basename(dir)}:err`);
      continue;
    }
    const entries = [];
    for (const f of files) {
      try {
        const st = fs.statSync(path.join(dir, f));
        entries.push(`${f}:${Math.trunc(st.mtimeMs)}:${st.size}`);
      } catch {
        entries.push(`${f}:gone`);
      }
    }
    parts.push(`${path.basename(dir)}[${files.length}]=${entries.join(',')}`);
  }
  return parts.join('|');
}

export function normalizeTargetKey(kind, rawTarget) {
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
