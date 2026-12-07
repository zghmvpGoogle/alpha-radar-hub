#!/usr/bin/env node
/**
 * Official Dev.to API Publisher with Canonical Backlink (`pnpm run publish:devto`).
 *
 * Publishes curated deep technical breakdowns from `data/curated/cards/<slug>.json`
 * to `https://dev.to/api/articles` with `canonical_url` pointing back to Alpha Radar Hub.
 *
 * Behavior:
 *   - `--dry-run`: validates Markdown & payload, prints rendered preview, exits 0.
 *   - Without `DEVTO_API_KEY` (non-dry-run): prints clear instruction and exits 0 gracefully.
 *   - With `DEVTO_API_KEY`: POSTs to Dev.to API (`published: false` by default unless `--publish` is set).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findForbiddenCodeSnippets, findPlaceholders } from './validate-curated.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

export const DEVTO_API_URL = 'https://dev.to/api/articles';
export const SITE_BASE_URL = 'https://zghmvpgoogle.github.io/alpha-radar-hub';

export function validateDevtoMarkdown(markdown) {
  const errors = [];
  const text = String(markdown || '').trim();
  if (text.length < 120) {
    errors.push(`devtoMarkdown is too short (${text.length} chars, minimum 120 chars)`);
  }
  if (!/^#{1,3}\s+\S+/m.test(text)) {
    errors.push('devtoMarkdown should contain at least one Markdown heading (# / ## / ###)');
  }
  errors.push(...findPlaceholders(text, 'devtoMarkdown'));
  errors.push(...findForbiddenCodeSnippets(text, 'devtoMarkdown'));
  return {
    ok: errors.length === 0,
    errors,
  };
}

export function sanitizeDevtoTags(rawTags = ['ai', 'gpu', 'llm', 'devtools']) {
  const cleaned = [];
  for (const tag of rawTags) {
    const norm = String(tag || '')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '')
      .slice(0, 20);
    if (norm && !cleaned.includes(norm)) {
      cleaned.push(norm);
    }
    if (cleaned.length >= 4) break;
  }
  return cleaned.length > 0 ? cleaned : ['ai', 'devtools'];
}

export function buildDevtoArticlePayload(deck, options = {}) {
  const canonicalUrl = `${SITE_BASE_URL}/cards/${deck.slug}/`;
  const rawMd = String(deck?.socialCopy?.devtoMarkdown || '').trim();
  const check = validateDevtoMarkdown(rawMd);
  if (!check.ok) {
    throw new Error(`Invalid Dev.to Markdown for "${deck.slug}": ${check.errors.join('; ')}`);
  }

  const hasBacklink = rawMd.includes(SITE_BASE_URL);
  const bodyMarkdown = hasBacklink
    ? rawMd
    : `${rawMd}\n\n---\n\nOriginally published with interactive 3:4 visual cards and live pricing calculators on [Alpha Radar Hub](${canonicalUrl}).`;

  // Prefer a clean English-friendly heading if present, else fallback to deck.title
  const firstHeadingMatch = rawMd.match(/^#{1,2}\s+(.+)$/m);
  const title = (options.title || firstHeadingMatch?.[1] || deck.title).trim().slice(0, 120);

  return {
    article: {
      title,
      published: Boolean(options.published),
      canonical_url: canonicalUrl,
      tags: sanitizeDevtoTags(options.tags || ['ai', 'llm', 'cloud', 'devtools']),
      body_markdown: bodyMarkdown,
      description: String(deck.subtitle || '').slice(0, 150),
    },
  };
}

export async function publishToDevto(deck, options = {}) {
  const dryRun = Boolean(options.dryRun);
  const apiKey = String(options.apiKey ?? process.env.DEVTO_API_KEY ?? '').trim();
  const fetchImpl = options.fetchImpl || globalThis.fetch;

  const payload = buildDevtoArticlePayload(deck, {
    published: Boolean(options.published),
    tags: options.tags,
  });

  if (dryRun) {
    return {
      status: 'dry-run',
      skipped: false,
      payload,
    };
  }

  if (!apiKey) {
    return {
      status: 'skipped-no-api-key',
      skipped: true,
      reason: 'DEVTO_API_KEY environment variable is not set.',
      payload,
    };
  }

  const res = await fetchImpl(DEVTO_API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'api-key': apiKey,
      'User-Agent': 'AlphaRadarHubPublisher/1.0',
    },
    body: JSON.stringify(payload),
  });

  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Dev.to API returned HTTP ${res.status}: ${text.slice(0, 300)}`);
  }

  const data = JSON.parse(text);
  return {
    status: 'published',
    skipped: false,
    id: data.id,
    url: data.url,
    canonicalUrl: data.canonical_url,
    payload,
  };
}

function loadCardDeck(rootDir, slug = '') {
  const cardsDir = path.join(rootDir, 'data', 'curated', 'cards');
  if (!fs.existsSync(cardsDir)) {
    throw new Error('Missing data/curated/cards directory.');
  }
  const files = fs
    .readdirSync(cardsDir)
    .filter((f) => f.endsWith('.json'))
    .sort();
  if (files.length === 0) {
    throw new Error('No card deck JSON files found under data/curated/cards/.');
  }
  if (slug) {
    const filePath = path.join(cardsDir, `${slug}.json`);
    if (!fs.existsSync(filePath)) {
      throw new Error(`Card deck "${slug}" not found at ${filePath}`);
    }
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  }
  return JSON.parse(fs.readFileSync(path.join(cardsDir, files[0]), 'utf8'));
}

function parseArgs(argv) {
  const args = {
    slug: '',
    dryRun: false,
    published: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--slug' && argv[i + 1]) args.slug = argv[++i];
    else if (token === '--dry-run') args.dryRun = true;
    else if (token === '--publish') args.published = true;
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const deck = loadCardDeck(ROOT_DIR, args.slug);
  const result = await publishToDevto(deck, {
    dryRun: args.dryRun,
    published: args.published,
  });

  if (result.status === 'dry-run') {
    console.log('[publish:devto] DRY-RUN PASSED — Markdown & canonical payload validated:');
    console.log(`  - Title:         ${result.payload.article.title}`);
    console.log(`  - Canonical URL: ${result.payload.article.canonical_url}`);
    console.log(`  - Tags:          ${result.payload.article.tags.join(', ')}`);
    console.log(`  - Published:     ${result.payload.article.published}`);
    console.log(`  - Body length:   ${result.payload.article.body_markdown.length} chars`);
    console.log('\n--- Markdown Preview (first 420 chars) ---');
    console.log(result.payload.article.body_markdown.slice(0, 420));
    console.log('--- End Preview ---');
    return;
  }

  if (result.status === 'skipped-no-api-key') {
    console.log(
      '[publish:devto] 未检测到环境变量 DEVTO_API_KEY，已优雅跳过 Dev.to 远端发布（exit 0）。如需正式发布，请在 https://dev.to/settings/extensions 生成 API Key 并设置 DEVTO_API_KEY 后重试，或使用 `--dry-run` 本地校验预览。',
    );
    return;
  }

  console.log(`[publish:devto] SUCCESS: Published Dev.to article -> ${result.url}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main().catch((err) => {
    console.error(`[publish:devto] Fatal error: ${err.message}`);
    process.exit(1);
  });
}
