#!/usr/bin/env node
/**
 * Deterministic Grok work-order generator for 3:4 Visual Intelligence Card Decks (`pnpm run grok:prepare-cards`).
 *
 * Reads:
 *   - Latest `data/curated/radar/*.json`
 *   - All `data/curated/comparisons/*.json`
 *   - `data/snapshots/gpu-pricing.json` & `data/snapshots/llm-pricing.json`
 *   - `config/monetization.json`
 *   - Existing `data/curated/cards/*.json` (for deduplication)
 *
 * Outputs `data/inbox/pending-cards.json` with locked factual source IDs, exact snapshot
 * comparison numbers, canonical URLs, and allowed provider IDs so Grok NEVER hallucinates
 * metrics or URLs.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const SITE_BASE = 'https://zghmvpgoogle.github.io/alpha-radar-hub';
const CARD_THEMES = ['cyber-emerald', 'midnight-amber', 'editorial-slate'];

function readJsonSafe(filePath) {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

export function loadExistingCardDecks(cardsDir) {
  if (!fs.existsSync(cardsDir)) return new Map();
  const map = new Map();
  const files = fs
    .readdirSync(cardsDir)
    .filter((f) => f.endsWith('.json'))
    .sort();
  for (const file of files) {
    const parsed = readJsonSafe(path.join(cardsDir, file));
    if (!parsed) continue;
    const slug = parsed.slug || file.replace(/\.json$/, '');
    map.set(slug, {
      slug,
      file,
      date: parsed.date || '',
      theme: parsed.theme || '',
      sourceRefs: parsed.sourceRefs || {},
    });
  }
  return map;
}

export function buildCardDeckCandidates({ comparisons, latestRadar, gpuSnapshot, llmSnapshot }) {
  const candidates = [];
  const today = latestRadar?.date || new Date().toISOString().slice(0, 10);

  // 1. Comparison-anchored card deck candidates
  comparisons.forEach((cmp, idx) => {
    const deckSlug = `${cmp.slug}-cards`;
    const lockedMetrics = (cmp.verifiedMetrics || []).map((m) => ({
      key: m.key,
      label: m.label,
      value: m.value,
      unit: m.unit,
      snapshotSource: m.snapshotSource,
      snapshotRefId: m.snapshotRefId,
      field: m.field,
    }));

    candidates.push({
      deckSlug,
      date: cmp.updatedAt || today,
      kind: 'comparison-deck',
      suggestedTheme: CARD_THEMES[idx % CARD_THEMES.length],
      suggestedTitle: `${cmp.title.slice(0, 32)}｜3:4 视觉速查卡`,
      sourceRefs: {
        comparisonSlugs: [cmp.slug],
        radarIds: [],
      },
      lockedFacts: {
        canonicalSourceUrl: `${SITE_BASE}/compare/${cmp.slug}/`,
        verifiedMetrics: lockedMetrics,
        comparisonRows: cmp.comparisonTable?.rows || [],
        primaryProviders: cmp.primaryProviders || [],
      },
      suggestedMonetizationProviderId: cmp.primaryProviders?.[0] || 'runpod',
    });
  });

  // 2. Latest Radar + GPU/LLM Snapshot hybrid briefing deck candidate
  if (latestRadar && Array.isArray(latestRadar.entries) && latestRadar.entries.length > 0) {
    const topEntries = latestRadar.entries.slice(0, 4);
    const cheapest4090 = (gpuSnapshot?.summaryByGpu || []).find((g) => g.gpuModel === 'RTX 4090');
    const cheapestA100 = (gpuSnapshot?.summaryByGpu || []).find((g) => g.gpuModel === 'A100 80GB');
    const deepseek = (llmSnapshot?.models || []).find((m) => m.id === 'deepseek-chat');
    const gpt4o = (llmSnapshot?.models || []).find((m) => m.id === 'gpt-4o');

    candidates.push({
      deckSlug: `radar-briefing-${latestRadar.date}-cards`,
      date: latestRadar.date,
      kind: 'radar-hybrid-deck',
      suggestedTheme: 'editorial-slate',
      suggestedTitle: `${latestRadar.date} 硬核开源黑马与防套壳速览套卡`,
      sourceRefs: {
        comparisonSlugs: [],
        radarIds: topEntries.map((e) => e.id),
      },
      lockedFacts: {
        canonicalSourceUrl: `${SITE_BASE}/radar/`,
        radarEntries: topEntries.map((e) => ({
          id: e.id,
          title: e.title,
          sourceUrl: e.sourceUrl,
          verdictTag: e.verdictTag,
          wrapperRiskScore: e.wrapperRiskScore,
          verifiedStatsLabel: e.verifiedStats?.label || '',
        })),
        snapshotAnchors: {
          rtx4090OnDemandUsd: cheapest4090?.cheapestOnDemandUsd ?? null,
          rtx4090SpotUsd: cheapest4090?.cheapestSpotUsd ?? null,
          a100OnDemandUsd: cheapestA100?.cheapestOnDemandUsd ?? null,
          a100SpotUsd: cheapestA100?.cheapestSpotUsd ?? null,
          deepseekInputPer1M: deepseek?.inputPer1M ?? null,
          deepseekOutputPer1M: deepseek?.outputPer1M ?? null,
          gpt4oInputPer1M: gpt4o?.inputPer1M ?? null,
          gpt4oOutputPer1M: gpt4o?.outputPer1M ?? null,
        },
      },
      suggestedMonetizationProviderId:
        topEntries.find((e) => e.monetizationHook?.providerId)?.monetizationHook?.providerId ||
        'runpod',
    });
  }

  return candidates;
}

export function prepareGrokCardsWorkOrder(rootDir = ROOT_DIR) {
  const comparisonsDir = path.join(rootDir, 'data', 'curated', 'comparisons');
  const radarDir = path.join(rootDir, 'data', 'curated', 'radar');
  const cardsDir = path.join(rootDir, 'data', 'curated', 'cards');
  const gpuPath = path.join(rootDir, 'data', 'snapshots', 'gpu-pricing.json');
  const llmPath = path.join(rootDir, 'data', 'snapshots', 'llm-pricing.json');
  const monetizationPath = path.join(rootDir, 'config', 'monetization.json');
  const outPath = path.join(rootDir, 'data', 'inbox', 'pending-cards.json');

  const gpuSnapshot = readJsonSafe(gpuPath);
  const llmSnapshot = readJsonSafe(llmPath);
  if (!gpuSnapshot || !llmSnapshot) {
    throw new Error('Missing pricing snapshots. Run "pnpm run fetch:pricing" first.');
  }

  const monetization = readJsonSafe(monetizationPath) || { providers: {} };
  const allowedProviderIds = Object.keys(monetization.providers || {}).sort();

  const comparisons = fs.existsSync(comparisonsDir)
    ? fs
        .readdirSync(comparisonsDir)
        .filter((f) => f.endsWith('.json'))
        .sort()
        .map((f) => readJsonSafe(path.join(comparisonsDir, f)))
        .filter(Boolean)
    : [];

  const radarFiles = fs.existsSync(radarDir)
    ? fs
        .readdirSync(radarDir)
        .filter((f) => f.endsWith('.json'))
        .sort()
        .reverse()
    : [];
  const latestRadar = radarFiles.length > 0 ? readJsonSafe(path.join(radarDir, radarFiles[0])) : null;

  const existingDecks = loadExistingCardDecks(cardsDir);
  const coveredComparisonSlugs = new Set();
  const coveredRadarDates = new Set();
  for (const deck of existingDecks.values()) {
    for (const cs of deck.sourceRefs?.comparisonSlugs || []) {
      coveredComparisonSlugs.add(cs);
    }
    if (deck.date && (deck.sourceRefs?.radarIds || []).length > 0) {
      coveredRadarDates.add(deck.date);
    }
  }

  const rawCandidates = buildCardDeckCandidates({
    comparisons,
    latestRadar,
    gpuSnapshot,
    llmSnapshot,
  });

  const items = rawCandidates.map((cand) => {
    const directlyCovered = existingDecks.has(cand.deckSlug);
    const comparisonCovered =
      cand.sourceRefs.comparisonSlugs.length > 0 &&
      cand.sourceRefs.comparisonSlugs.every((s) => coveredComparisonSlugs.has(s));
    const radarCovered =
      cand.kind === 'radar-hybrid-deck' && coveredRadarDates.has(cand.date);

    const status = directlyCovered || comparisonCovered || radarCovered ? 'curated' : 'pending';

    return {
      slug: cand.deckSlug,
      targetFile: `data/curated/cards/${cand.deckSlug}.json`,
      status,
      date: cand.date,
      kind: cand.kind,
      suggestedTheme: cand.suggestedTheme,
      suggestedTitle: cand.suggestedTitle,
      sourceRefs: cand.sourceRefs,
      lockedFacts: cand.lockedFacts,
      suggestedMonetizationProviderId: cand.suggestedMonetizationProviderId,
      allowedProviderIds,
    };
  });

  const pendingCount = items.filter((i) => i.status === 'pending').length;

  const output = {
    meta: {
      generatedAt: new Date().toISOString(),
      gpuSnapshotFetchedAt: gpuSnapshot.meta?.fetchedAt || '',
      llmSnapshotFetchedAt: llmSnapshot.meta?.fetchedAt || '',
      latestRadarDate: latestRadar?.date || '',
      existingCardDeckCount: existingDecks.size,
      totalCandidates: items.length,
      pendingCount,
      allowedThemes: CARD_THEMES,
      allowedProviderIds,
      rulesForGrok: [
        'Copy all numeric values, sourceRefs (comparisonSlugs / radarIds), and URLs strictly from lockedFacts without mental math or fabricated URLs.',
        'theme MUST be one of: cyber-emerald | midnight-amber | editorial-slate.',
        'slides MUST contain 4 to 6 sequential slides (slideNumber 1..N), each with kind in (cover | metric-battle | audit-breakdown | verdict-cta), kicker, headline, footerNote, and either bullets (>=2) or metricRows (>=2).',
        'monetizationProviderId MUST be one of meta.allowedProviderIds.',
        'socialCopy constraints: xiaohongshuTitle <= 20 chars, xiaohongshuBody >= 60 chars, wechatMarkdown >= 100 chars, xThread 3..6 items each <= 270 chars, devtoMarkdown >= 120 chars.',
        'Strictly NO <script>, javascript:, eval(, innerHTML, or placeholder words (TODO, TBD, FIXME, Lorem ipsum, XXX, 待补充).',
        'Save output to data/curated/cards/<slug>.json and verify with: pnpm run validate && pnpm run check:grok-boundary',
      ],
    },
    items,
  };

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(output, null, 2) + '\n', 'utf8');

  console.log(
    `[grok:prepare-cards] Generated ${items.length} visual card work order(s) (${pendingCount} pending, ${existingDecks.size} existing) -> ${path.relative(rootDir, outPath)}`,
  );
  return output;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  try {
    prepareGrokCardsWorkOrder(ROOT_DIR);
  } catch (err) {
    console.error(`[grok:prepare-cards] Fatal error: ${err.message}`);
    process.exit(1);
  }
}
