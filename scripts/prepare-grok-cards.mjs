#!/usr/bin/env node
/**
 * Deterministic Grok work-order generator for 3:4 Visual Intelligence Card Decks (`pnpm run grok:prepare-cards`).
 *
 * Scans:
 *   - All `data/curated/comparisons/*.json`
 *   - All `data/curated/radar/*.json` (daily briefings + high-value individual hardcore entries)
 *   - `data/snapshots/gpu-pricing.json` & `data/snapshots/llm-pricing.json`
 *   - `config/monetization.json`
 *   - Existing `data/curated/cards/*.json` (for strict deduplication)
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

const SITE_BASE = 'https://alpha.19970128.xyz';
const CARD_THEMES = ['cyber-emerald', 'midnight-amber', 'editorial-slate'];

function readJsonSafe(filePath) {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function slugifyToken(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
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

export function buildCardDeckCandidates({
  comparisons = [],
  latestRadar = null,
  radarIssues = null,
  gpuSnapshot = null,
  llmSnapshot = null,
}) {
  const candidates = [];
  const allRadarIssues = Array.isArray(radarIssues)
    ? radarIssues.filter(Boolean)
    : latestRadar
      ? [latestRadar]
      : [];
  const today = allRadarIssues[0]?.date || new Date().toISOString().slice(0, 10);

  // 1. Comparison-anchored card deck candidates (all curated comparisons)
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

  const cheapest4090 = (gpuSnapshot?.summaryByGpu || []).find((g) => g.gpuModel === 'RTX 4090');
  const cheapestA100 = (gpuSnapshot?.summaryByGpu || []).find((g) => g.gpuModel === 'A100 80GB');
  const deepseek = (llmSnapshot?.models || []).find((m) => m.id === 'deepseek-chat');
  const gpt4o = (llmSnapshot?.models || []).find((m) => m.id === 'gpt-4o');
  const snapshotAnchors = {
    rtx4090OnDemandUsd: cheapest4090?.cheapestOnDemandUsd ?? null,
    rtx4090SpotUsd: cheapest4090?.cheapestSpotUsd ?? null,
    a100OnDemandUsd: cheapestA100?.cheapestOnDemandUsd ?? null,
    a100SpotUsd: cheapestA100?.cheapestSpotUsd ?? null,
    deepseekInputPer1M: deepseek?.inputPer1M ?? null,
    deepseekOutputPer1M: deepseek?.outputPer1M ?? null,
    gpt4oInputPer1M: gpt4o?.inputPer1M ?? null,
    gpt4oOutputPer1M: gpt4o?.outputPer1M ?? null,
  };

  // 2. Daily Radar + GPU/LLM Snapshot hybrid briefing decks (across all curated radar issues)
  const seenSpotlightRadarIds = new Set();
  allRadarIssues.forEach((radarIssue, rIdx) => {
    if (!radarIssue || !Array.isArray(radarIssue.entries) || radarIssue.entries.length === 0) {
      return;
    }
    const topEntries = radarIssue.entries.slice(0, 4);
    candidates.push({
      deckSlug: `radar-briefing-${radarIssue.date}-cards`,
      date: radarIssue.date,
      kind: 'radar-hybrid-deck',
      suggestedTheme: CARD_THEMES[(rIdx + 2) % CARD_THEMES.length],
      suggestedTitle: `${radarIssue.date} 硬核开源黑马与防套壳速览套卡`,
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
        snapshotAnchors,
      },
      suggestedMonetizationProviderId:
        topEntries.find((e) => e.monetizationHook?.providerId)?.monetizationHook?.providerId ||
        'runpod',
    });

    // 3. Individual high-value radar spotlight decks (hardcore-alpha or low wrapper risk <= 3)
    const highValueEntries = radarIssue.entries.filter(
      (e) => e && e.id && (e.verdictTag === 'hardcore-alpha' || Number(e.wrapperRiskScore) <= 3),
    );
    highValueEntries.forEach((entry, eIdx) => {
      if (seenSpotlightRadarIds.has(entry.id)) return;
      seenSpotlightRadarIds.add(entry.id);
      const token = slugifyToken(entry.id.replace(/^(gh|hn)-/, '') || entry.title);
      if (!token) return;
      candidates.push({
        deckSlug: `radar-${token}-cards`,
        date: radarIssue.date,
        kind: 'radar-spotlight-deck',
        suggestedTheme: CARD_THEMES[(eIdx + 1) % CARD_THEMES.length],
        suggestedTitle: `${String(entry.title).slice(0, 28)} 防套壳源码拆解套卡`,
        sourceRefs: {
          comparisonSlugs: [],
          radarIds: [entry.id],
        },
        lockedFacts: {
          canonicalSourceUrl: `${SITE_BASE}/radar/`,
          radarEntries: [
            {
              id: entry.id,
              title: entry.title,
              sourceUrl: entry.sourceUrl,
              verdictTag: entry.verdictTag,
              wrapperRiskScore: entry.wrapperRiskScore,
              verifiedStatsLabel: entry.verifiedStats?.label || '',
              oneLinePitch: entry.oneLinePitch || '',
            },
          ],
          snapshotAnchors,
        },
        suggestedMonetizationProviderId: entry.monetizationHook?.providerId || 'runpod',
      });
    });
  });

  // Strictly deduplicate by deckSlug
  const unique = [];
  const seenSlugs = new Set();
  for (const cand of candidates) {
    if (!cand.deckSlug || seenSlugs.has(cand.deckSlug)) continue;
    seenSlugs.add(cand.deckSlug);
    unique.push(cand);
  }
  return unique;
}

export function prepareGrokCardsWorkOrder(rootDir = ROOT_DIR, options = {}) {
  const comparisonsDir = path.join(rootDir, 'data', 'curated', 'comparisons');
  const radarDir = path.join(rootDir, 'data', 'curated', 'radar');
  const cardsDir = path.join(rootDir, 'data', 'curated', 'cards');
  const gpuPath = path.join(rootDir, 'data', 'snapshots', 'gpu-pricing.json');
  const llmPath = path.join(rootDir, 'data', 'snapshots', 'llm-pricing.json');
  const monetizationPath = path.join(rootDir, 'config', 'monetization.json');
  const outPath = options.outPath || path.join(rootDir, 'data', 'inbox', 'pending-cards.json');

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

  const radarIssues = fs.existsSync(radarDir)
    ? fs
        .readdirSync(radarDir)
        .filter((f) => f.endsWith('.json'))
        .sort()
        .reverse()
        .map((f) => readJsonSafe(path.join(radarDir, f)))
        .filter(Boolean)
    : [];
  const latestRadar = radarIssues[0] || null;

  const existingDecks = loadExistingCardDecks(cardsDir);
  const coveredComparisonSlugs = new Set();
  const coveredRadarDates = new Set();
  const coveredSpotlightRadarIds = new Set();

  for (const deck of existingDecks.values()) {
    for (const cs of deck.sourceRefs?.comparisonSlugs || []) {
      coveredComparisonSlugs.add(cs);
    }
    const rIds = deck.sourceRefs?.radarIds || [];
    if (deck.date && rIds.length >= 2) {
      coveredRadarDates.add(deck.date);
    }
    if (rIds.length === 1) {
      coveredSpotlightRadarIds.add(rIds[0]);
    }
    // Also mark multi-item radar decks as covering dates
    if (deck.date && rIds.length > 0 && deck.slug.startsWith('radar-briefing-')) {
      coveredRadarDates.add(deck.date);
    }
  }

  const rawCandidates = buildCardDeckCandidates({
    comparisons,
    latestRadar,
    radarIssues,
    gpuSnapshot,
    llmSnapshot,
  });

  const items = rawCandidates.map((cand) => {
    const directlyCovered = existingDecks.has(cand.deckSlug);
    const comparisonCovered =
      cand.sourceRefs.comparisonSlugs.length > 0 &&
      cand.sourceRefs.comparisonSlugs.every((s) => coveredComparisonSlugs.has(s));
    const radarBriefingCovered =
      cand.kind === 'radar-hybrid-deck' && coveredRadarDates.has(cand.date);
    const radarSpotlightCovered =
      cand.kind === 'radar-spotlight-deck' &&
      cand.sourceRefs.radarIds.length > 0 &&
      cand.sourceRefs.radarIds.every((id) => coveredSpotlightRadarIds.has(id));

    const status =
      directlyCovered || comparisonCovered || radarBriefingCovered || radarSpotlightCovered
        ? 'curated'
        : 'pending';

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

  // Sort pending items first so Grok immediately sees uncovered high-value decks
  const sortedItems = [
    ...items.filter((i) => i.status === 'pending'),
    ...items.filter((i) => i.status === 'curated'),
  ];

  const pendingCount = items.filter((i) => i.status === 'pending').length;

  const output = {
    meta: {
      generatedAt: new Date().toISOString(),
      gpuSnapshotFetchedAt: gpuSnapshot.meta?.fetchedAt || '',
      llmSnapshotFetchedAt: llmSnapshot.meta?.fetchedAt || '',
      latestRadarDate: latestRadar?.date || '',
      scannedRadarIssueCount: radarIssues.length,
      scannedComparisonCount: comparisons.length,
      existingCardDeckCount: existingDecks.size,
      totalCandidates: sortedItems.length,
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
    items: sortedItems,
  };

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(output, null, 2) + '\n', 'utf8');

  console.log(
    `[grok:prepare-cards] Generated ${sortedItems.length} visual card work order(s) (${pendingCount} pending, ${existingDecks.size} existing) -> ${path.relative(rootDir, outPath)}`,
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
