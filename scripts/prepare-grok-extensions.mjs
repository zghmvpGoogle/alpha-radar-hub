#!/usr/bin/env node
/**
 * Deterministic Grok work-order generator for Micro-Extensions & Agent Skills (`pnpm run grok:prepare-extensions`).
 *
 * Reads `data/snapshots/extension-artifacts.json`, `config/monetization.json`, and existing
 * `data/curated/extensions/*.json` landing pages, then outputs `data/inbox/pending-extensions.json`
 * with locked `artifactId`, `kind`, `version`, `downloadUrl`, `sha256`, `bytes`, and allowed `providerId`s.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

export function loadExistingCuratedExtensions(extensionsDir) {
  if (!fs.existsSync(extensionsDir)) return new Map();
  const map = new Map();
  const files = fs
    .readdirSync(extensionsDir)
    .filter((f) => f.endsWith('.json'))
    .sort();
  for (const file of files) {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(extensionsDir, file), 'utf8'));
      const slug = parsed.slug || file.replace(/\.json$/, '');
      map.set(slug, {
        file,
        slug,
        artifactId: parsed.artifactId || '',
        version: parsed.version || '',
        sha256: parsed.sha256 || '',
      });
    } catch {
      // Malformed files will be flagged by `pnpm run validate`
    }
  }
  return map;
}

export function prepareGrokExtensionsWorkOrder(rootDir = ROOT_DIR) {
  const snapshotPath = path.join(rootDir, 'data', 'snapshots', 'extension-artifacts.json');
  const monetizationPath = path.join(rootDir, 'config', 'monetization.json');
  const curatedDir = path.join(rootDir, 'data', 'curated', 'extensions');
  const outPath = path.join(rootDir, 'data', 'inbox', 'pending-extensions.json');

  if (!fs.existsSync(snapshotPath)) {
    throw new Error(
      'Missing data/snapshots/extension-artifacts.json. Run "pnpm run extensions:publish-release" first.',
    );
  }

  const snapshot = JSON.parse(fs.readFileSync(snapshotPath, 'utf8'));
  const monetization = JSON.parse(fs.readFileSync(monetizationPath, 'utf8'));
  const allowedProviderIds = Object.keys(monetization.providers || {}).sort();
  const existingBySlug = loadExistingCuratedExtensions(curatedDir);

  const items = (snapshot.artifacts || []).map((art) => {
    const slug = art.artifactId;
    const existing = existingBySlug.get(slug);
    const isCurrent =
      Boolean(existing) &&
      existing.artifactId === art.artifactId &&
      existing.version === art.version &&
      existing.sha256 === art.sha256;

    return {
      slug,
      targetFile: `data/curated/extensions/${slug}.json`,
      status: isCurrent ? 'curated' : existing ? 'needs-refresh' : 'pending',
      lockedFields: {
        slug,
        artifactId: art.artifactId,
        kind: art.kind,
        version: art.version,
        downloadUrl: art.downloadUrl,
        sha256: art.sha256,
        bytes: art.bytes,
      },
      suggestedMonetizationProviderId: art.defaultMonetizationProviderId || 'runpod',
      allowedProviderIds,
      artifactMeta: {
        name: art.name,
        filename: art.filename,
        releaseMirrorUrl: art.releaseMirrorUrl,
      },
    };
  });

  const pendingCount = items.filter((i) => i.status !== 'curated').length;

  const output = {
    meta: {
      generatedAt: new Date().toISOString(),
      snapshotBuiltAt: snapshot.meta?.builtAt || '',
      snapshotPublishedAt: snapshot.meta?.publishedAt || '',
      totalArtifacts: items.length,
      pendingOrRefreshCount: pendingCount,
      allowedProviderIds,
      rulesForGrok: [
        'Copy lockedFields (slug, artifactId, kind, version, downloadUrl, sha256) verbatim without modification.',
        'monetizationProviderId MUST be one of meta.allowedProviderIds.',
        'Provide installSteps (>= 3 steps), useCases (>= 3 items), and faqs (>= 2 Q&A pairs).',
        'presetConfig MUST contain ONLY pure declarative static JSON data (e.g. supportedHosts, selectors, sampleCommand). Strictly NO <script>, javascript:, eval(, Function(, innerHTML, or executable code.',
        'Strictly NO placeholders (TODO, TBD, FIXME, Lorem ipsum, XXX, placeholder, 待补充).',
        'Save each curated entry to data/curated/extensions/<slug>.json and verify with: pnpm run validate && pnpm run check:grok-boundary',
      ],
    },
    items,
  };

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(output, null, 2) + '\n', 'utf8');

  console.log(
    `[grok:prepare-extensions] Generated ${items.length} extension work order(s) (${pendingCount} pending/refresh) -> ${path.relative(rootDir, outPath)}`,
  );
  return output;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  try {
    prepareGrokExtensionsWorkOrder(ROOT_DIR);
  } catch (err) {
    console.error(`[grok:prepare-extensions] Fatal error: ${err.message}`);
    process.exit(1);
  }
}
