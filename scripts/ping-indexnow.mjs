#!/usr/bin/env node
/**
 * IndexNow Instant Search Engine Submission Script (`pnpm run seo:indexnow`).
 *
 * Reads `config/indexnow.json`, extracts canonical URLs from `dist/sitemap.xml` (if present
 * locally) or a specified `--sitemap <path-or-url>`, optionally verifies `keyLocation` over
 * HTTPS (`--verify-key-url`), chunks URLs into IndexNow batches (max 10,000 URLs/POST), and
 * submits to `https://api.indexnow.org/indexnow`.
 *
 * Usage:
 *   node scripts/ping-indexnow.mjs --dry-run
 *   node scripts/ping-indexnow.mjs --sitemap https://alpha.19970128.xyz/sitemap.xml --verify-key-url
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

export const MAX_INDEXNOW_URLS_PER_BATCH = 10_000;
export const DEFAULT_CONFIG_PATH = path.join(ROOT_DIR, 'config', 'indexnow.json');

export function loadIndexNowConfig(configPath = DEFAULT_CONFIG_PATH) {
  if (!fs.existsSync(configPath)) {
    throw new Error(`Missing IndexNow config file: ${configPath}`);
  }
  const raw = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  const host = String(raw.host || '').trim();
  const key = String(raw.key || '').trim();
  const keyLocation = String(raw.keyLocation || '').trim();
  const endpoint = String(raw.endpoint || 'https://api.indexnow.org/indexnow').trim();

  if (!host) throw new Error('IndexNow config missing "host".');
  if (!/^[a-f0-9]{32}$/.test(key)) {
    throw new Error('IndexNow config "key" must be a 32-character lowercase hex string.');
  }
  if (!keyLocation.startsWith('https://')) {
    throw new Error('IndexNow config "keyLocation" must be an https:// URL.');
  }
  return { host, key, keyLocation, endpoint };
}

function unescapeXml(value) {
  return String(value || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

export function extractUrlsFromSitemapXml(xml, options = {}) {
  const allowedHost = options.host ? String(options.host).trim().toLowerCase() : null;
  const regex = /<loc>\s*([^<]+?)\s*<\/loc>/gi;
  const seen = new Set();
  const urls = [];

  let match;
  while ((match = regex.exec(String(xml || ''))) !== null) {
    const rawUrl = unescapeXml(match[1]).trim();
    if (!rawUrl) continue;
    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch {
      continue;
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') continue;
    if (allowedHost && parsed.hostname.toLowerCase() !== allowedHost) continue;
    const normalized = parsed.toString();
    if (!seen.has(normalized)) {
      seen.add(normalized);
      urls.push(normalized);
    }
  }
  return urls;
}

export function chunkArray(items, chunkSize = MAX_INDEXNOW_URLS_PER_BATCH) {
  const size = Math.max(1, Math.floor(chunkSize));
  const chunks = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

export function buildIndexNowPayload(config, urlList, options = {}) {
  const host = options.baseUrl ? new URL(options.baseUrl).hostname : config.host;
  const keyLocation = options.baseUrl
    ? `${options.baseUrl.replace(/\/+$/, '')}/${config.key}.txt`
    : config.keyLocation;

  return {
    host,
    key: config.key,
    keyLocation,
    urlList: Array.from(new Set(urlList)),
  };
}

export async function verifyKeyLocationUrl(keyLocation, expectedKey, fetchImpl = globalThis.fetch) {
  const res = await fetchImpl(keyLocation, {
    method: 'GET',
    headers: { 'User-Agent': 'AlphaRadarHub-IndexNow/1.0' },
  });
  const body = (await res.text()).trim();
  if (!res.ok) {
    throw new Error(`IndexNow keyLocation check failed: GET ${keyLocation} returned HTTP ${res.status}`);
  }
  if (body !== expectedKey) {
    throw new Error(
      `IndexNow keyLocation mismatch at ${keyLocation}: expected "${expectedKey}", received "${body.slice(0, 64)}"`,
    );
  }
  return { ok: true, status: res.status, keyLocation };
}

export async function loadSitemapXml(sitemapSource, options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  if (/^https?:\/\//i.test(sitemapSource)) {
    const res = await fetchImpl(sitemapSource, {
      method: 'GET',
      headers: { 'User-Agent': 'AlphaRadarHub-IndexNow/1.0' },
    });
    if (!res.ok) {
      throw new Error(`Failed to fetch sitemap ${sitemapSource}: HTTP ${res.status}`);
    }
    return await res.text();
  }
  const absPath = path.resolve(options.rootDir || ROOT_DIR, sitemapSource);
  if (!fs.existsSync(absPath)) {
    throw new Error(`Sitemap file not found: ${absPath}. Run "pnpm run build" or pass --sitemap https://...`);
  }
  return fs.readFileSync(absPath, 'utf8');
}

export async function submitIndexNow(options = {}) {
  const rootDir = options.rootDir || ROOT_DIR;
  const config = options.config || loadIndexNowConfig(options.configPath || path.join(rootDir, 'config', 'indexnow.json'));
  const dryRun = Boolean(options.dryRun);
  const verifyKeyUrl = Boolean(options.verifyKeyUrl);
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const baseUrl = options.baseUrl ? String(options.baseUrl).replace(/\/+$/, '') : `https://${config.host}`;

  let sitemapSource = options.sitemap;
  if (!sitemapSource) {
    const localDistSitemap = path.join(rootDir, 'dist', 'sitemap.xml');
    sitemapSource = fs.existsSync(localDistSitemap)
      ? localDistSitemap
      : `${baseUrl}/sitemap.xml`;
  }

  let urls = options.urls;
  if (!Array.isArray(urls)) {
    const xml = await loadSitemapXml(sitemapSource, { rootDir, fetchImpl });
    urls = extractUrlsFromSitemapXml(xml, {
      host: options.baseUrl ? new URL(baseUrl).hostname : config.host,
    });
  }

  if (urls.length === 0) {
    throw new Error(`No valid URLs extracted from sitemap source: ${sitemapSource}`);
  }

  const chunkSize = options.chunkSize || MAX_INDEXNOW_URLS_PER_BATCH;
  const chunks = chunkArray(urls, chunkSize);
  const payloads = chunks.map((batch) =>
    buildIndexNowPayload(config, batch, {
      baseUrl: options.baseUrl ? baseUrl : undefined,
    }),
  );

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      endpoint: config.endpoint,
      sitemapSource,
      totalUrls: urls.length,
      batchCount: payloads.length,
      payloads,
      results: [],
    };
  }

  let keyVerification = null;
  if (verifyKeyUrl) {
    keyVerification = await verifyKeyLocationUrl(payloads[0].keyLocation, config.key, fetchImpl);
  }

  const results = [];
  for (let i = 0; i < payloads.length; i += 1) {
    const payload = payloads[i];
    const res = await fetchImpl(config.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'User-Agent': 'AlphaRadarHub-IndexNow/1.0',
      },
      body: JSON.stringify(payload),
    });
    const text = await res.text().catch(() => '');
    const accepted = res.status === 200 || res.status === 202;
    results.push({
      batchIndex: i,
      urlCount: payload.urlList.length,
      status: res.status,
      ok: accepted,
      responseText: text.slice(0, 300),
    });
    if (!accepted) {
      throw new Error(
        `IndexNow batch #${i + 1} rejected with HTTP ${res.status}: ${text.slice(0, 200)}`,
      );
    }
  }

  return {
    ok: true,
    dryRun: false,
    endpoint: config.endpoint,
    sitemapSource,
    totalUrls: urls.length,
    batchCount: payloads.length,
    keyVerification,
    payloads,
    results,
  };
}

export function parseCliArgs(argv) {
  const opts = {
    dryRun: false,
    verifyKeyUrl: false,
    baseUrl: undefined,
    sitemap: undefined,
    configPath: undefined,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--verify-key-url') opts.verifyKeyUrl = true;
    else if (arg === '--base-url' && argv[i + 1]) opts.baseUrl = argv[++i];
    else if (arg.startsWith('--base-url=')) opts.baseUrl = arg.slice('--base-url='.length);
    else if (arg === '--sitemap' && argv[i + 1]) opts.sitemap = argv[++i];
    else if (arg.startsWith('--sitemap=')) opts.sitemap = arg.slice('--sitemap='.length);
    else if (arg === '--config' && argv[i + 1]) opts.configPath = argv[++i];
    else if (arg.startsWith('--config=')) opts.configPath = arg.slice('--config='.length);
  }
  return opts;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const opts = parseCliArgs(process.argv.slice(2));
  submitIndexNow(opts)
    .then((res) => {
      if (res.dryRun) {
        console.log(
          `[seo:indexnow] DRY-RUN OK | endpoint=${res.endpoint} | source=${res.sitemapSource} | urls=${res.totalUrls} | batches=${res.batchCount}`,
        );
        console.log(
          JSON.stringify(
            {
              host: res.payloads[0].host,
              key: res.payloads[0].key,
              keyLocation: res.payloads[0].keyLocation,
              urlCount: res.totalUrls,
              sampleUrls: res.payloads[0].urlList.slice(0, 8),
            },
            null,
            2,
          ),
        );
      } else {
        const statuses = res.results.map((r) => `HTTP ${r.status} (${r.urlCount} URLs)`).join(', ');
        console.log(
          `[seo:indexnow] SUBMITTED OK | endpoint=${res.endpoint} | totalUrls=${res.totalUrls} | results=${statuses}`,
        );
      }
    })
    .catch((err) => {
      console.error(`[seo:indexnow] Failed: ${err.message}`);
      process.exit(1);
    });
}
