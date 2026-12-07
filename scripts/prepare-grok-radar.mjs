#!/usr/bin/env node
/**
 * Deterministic anti-wrapper radar work-order generator for Grok (`pnpm run grok:prepare-radar`).
 *
 * Reads `data/snapshots/radar-candidates.json`, deduplicates against existing
 * `data/curated/radar/*.json` entries, binds valid monetization providerIds from
 * `config/monetization.json`, and writes locked-field audit tickets to
 * `data/inbox/pending-radar.json`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const SNAPSHOT_PATH = path.join(ROOT_DIR, 'data', 'snapshots', 'radar-candidates.json');
const MONETIZATION_PATH = path.join(ROOT_DIR, 'config', 'monetization.json');
const CURATED_RADAR_DIR = path.join(ROOT_DIR, 'data', 'curated', 'radar');
const OUT_PATH = path.join(ROOT_DIR, 'data', 'inbox', 'pending-radar.json');

export function suggestMonetizationProvider(candidate, validProviderIds) {
  const validSet = new Set(validProviderIds);
  const pick = (preferred, fallback = 'openrouter') => {
    for (const id of preferred) {
      if (validSet.has(id)) return id;
    }
    return validSet.has(fallback) ? fallback : validProviderIds[0] || 'openrouter';
  };

  if (candidate.kind === 'deal-alert') {
    return pick(['appsumo', 'digitalocean', 'openrouter']);
  }

  const haystack = [
    candidate.title,
    candidate.description,
    candidate.language,
    ...(candidate.topics || []),
    (candidate.readmeExcerpt || '').slice(0, 800),
  ]
    .join(' ')
    .toLowerCase();

  if (/\b(cuda|triton|vllm|gguf|quantiz|lora|fine[- ]?tun|diffusion|video|tts|whisper|gpu|tensorrt|pytorch|mlx|inference engine)\b/.test(haystack)) {
    return pick(['runpod', 'vastai', 'lambdalabs']);
  }
  if (/\b(deepseek|reasoning|open[- ]weights|llama|qwen|mistral)\b/.test(haystack)) {
    return pick(['deepseek', 'together', 'openrouter']);
  }
  if (/\b(agent|mcp|llm|openai|claude|anthropic|prompt|rag|coding assistant|copilot|chatbot)\b/.test(haystack)) {
    return pick(['openrouter', 'anthropic', 'openai']);
  }
  if (/\b(docker|self[- ]host|server|cloud|deploy|vps|kubernetes|database|postgres|proxy)\b/.test(haystack)) {
    return pick(['digitalocean', 'hetzner', 'vultr']);
  }

  return pick(['openrouter', 'runpod', 'digitalocean']);
}

export function loadCuratedRadarIndex(curatedRadarDir = CURATED_RADAR_DIR) {
  const seenIds = new Set();
  const seenUrls = new Set();
  const issueDates = [];

  if (!fs.existsSync(curatedRadarDir)) {
    return { seenIds, seenUrls, issueDates };
  }

  const files = fs
    .readdirSync(curatedRadarDir)
    .filter((f) => f.endsWith('.json'))
    .sort();

  for (const file of files) {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(curatedRadarDir, file), 'utf8'));
      if (parsed.date) issueDates.push(parsed.date);
      for (const entry of parsed.entries || []) {
        if (entry?.id) seenIds.add(entry.id);
        if (entry?.sourceUrl) seenUrls.add(entry.sourceUrl);
      }
    } catch {
      // Ignore malformed files here; `pnpm run validate` catches them
    }
  }

  return { seenIds, seenUrls, issueDates };
}

export function prepareGrokRadarWorkOrders(rootDir = ROOT_DIR) {
  const snapshotPath = path.join(rootDir, 'data', 'snapshots', 'radar-candidates.json');
  const monetizationPath = path.join(rootDir, 'config', 'monetization.json');
  const curatedRadarDir = path.join(rootDir, 'data', 'curated', 'radar');
  const outPath = path.join(rootDir, 'data', 'inbox', 'pending-radar.json');

  if (!fs.existsSync(snapshotPath)) {
    throw new Error(`Missing radar snapshot: ${snapshotPath}. Run "pnpm run fetch:radar" first.`);
  }

  const snapshot = JSON.parse(fs.readFileSync(snapshotPath, 'utf8'));
  const monetization = JSON.parse(fs.readFileSync(monetizationPath, 'utf8'));
  const validProviderIds = Object.keys(monetization.providers || {}).sort();

  const { seenIds, seenUrls, issueDates } = loadCuratedRadarIndex(curatedRadarDir);
  const candidates = Array.isArray(snapshot.candidates) ? snapshot.candidates : [];

  let alreadyCuratedCount = 0;
  const workOrders = [];

  for (const candidate of candidates) {
    if (seenIds.has(candidate.id) || seenUrls.has(candidate.sourceUrl)) {
      alreadyCuratedCount += 1;
      continue;
    }

    const suggestedProviderId = suggestMonetizationProvider(candidate, validProviderIds);
    const providerInfo = monetization.providers[suggestedProviderId];

    workOrders.push({
      status: 'pending',
      lockedFields: {
        id: candidate.id,
        kind: candidate.kind,
        sourceUrl: candidate.sourceUrl,
        verifiedStats: candidate.verifiedStats,
      },
      suggestedMonetization: {
        providerId: suggestedProviderId,
        providerName: providerInfo?.name || suggestedProviderId,
        defaultCtaLabel: providerInfo?.ctaLabel || `前往 ${suggestedProviderId}`,
      },
      auditContext: {
        title: candidate.title,
        description: candidate.description || '',
        language: candidate.language || 'Unknown',
        license: candidate.license || 'Unspecified',
        createdAt: candidate.createdAt || '',
        topics: candidate.topics || [],
        hnDiscussionUrl: candidate.hnDiscussionUrl || null,
        topLevelEntries: candidate.topLevelEntries || [],
        repoSignals: candidate.repoSignals || {},
        readmeExcerpt: candidate.readmeExcerpt || '',
        dataSource: candidate.dataSource || 'unknown',
      },
    });
  }

  const targetDate = new Date().toISOString().slice(0, 10);
  const output = {
    meta: {
      generatedAt: new Date().toISOString(),
      targetDate,
      snapshotFetchedAt: snapshot.meta?.fetchedAt || '',
      totalCandidates: candidates.length,
      alreadyCuratedCount,
      pendingCount: workOrders.length,
      existingIssueDates: issueDates,
      validProviderIds,
      rulesForGrok: [
        'NEVER fabricate or modify lockedFields (id, kind, sourceUrl, verifiedStats). Copy them verbatim.',
        'Evaluate wrapperRiskScore (integer 1-10): 1-3 hardcore original engineering, 4-6 practical wrapper/integration, 7-10 thin shell / pure prompt wrapper / docs-only alert.',
        'codeAuditNotes (>=45 chars) MUST cite concrete evidence from auditContext.topLevelEntries, repoSignals, or readmeExcerpt.',
        'monetizationHook is optional; when included, providerId MUST come from meta.validProviderIds.',
        'Only create/edit files under data/curated/radar/<YYYY-MM-DD>.json, then run: pnpm run validate && pnpm run check:grok-boundary',
      ],
    },
    workOrders,
  };

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(output, null, 2) + '\n', 'utf8');
  console.log(
    `[grok:prepare-radar] Generated ${workOrders.length} pending radar ticket(s) (${alreadyCuratedCount} already curated) -> ${path.relative(rootDir, outPath)}`,
  );
  return output;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  try {
    prepareGrokRadarWorkOrders(ROOT_DIR);
  } catch (err) {
    console.error(`[grok:prepare-radar] Fatal error: ${err.message}`);
    process.exit(1);
  }
}
