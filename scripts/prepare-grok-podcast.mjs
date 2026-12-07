#!/usr/bin/env node
/**
 * Deterministic dual-host podcast work-order generator for Grok (`pnpm run grok:prepare-podcast`).
 *
 * Reads the latest curated radar issue (falling back to `data/snapshots/radar-candidates.json`),
 * GPU & LLM pricing snapshots, and `config/monetization.json`, compares against existing
 * `data/curated/podcasts/*.json` episodes, and writes a locked-field podcast script work order
 * to `data/inbox/pending-podcast.json`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

export function loadExistingPodcasts(podcastsDir) {
  if (!fs.existsSync(podcastsDir)) return [];
  const files = fs
    .readdirSync(podcastsDir)
    .filter((f) => f.endsWith('.json'))
    .sort();
  const episodes = [];
  for (const file of files) {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(podcastsDir, file), 'utf8'));
      episodes.push({
        file,
        date: parsed.date || file.replace(/\.json$/, ''),
        slug: parsed.slug || `episode-${file.replace(/\.json$/, '')}`,
        episodeNumber: Number(parsed.episodeNumber) || 0,
        synthesized: Boolean(parsed.audio?.url && parsed.audio?.bytes > 0 && parsed.audio?.durationSeconds > 0),
      });
    } catch {
      // Ignore malformed files; `pnpm run validate` catches them
    }
  }
  return episodes;
}

export function loadLatestRadarSource(rootDir) {
  const radarDir = path.join(rootDir, 'data', 'curated', 'radar');
  if (fs.existsSync(radarDir)) {
    const files = fs
      .readdirSync(radarDir)
      .filter((f) => f.endsWith('.json'))
      .sort()
      .reverse();
    if (files.length > 0) {
      const issue = JSON.parse(fs.readFileSync(path.join(radarDir, files[0]), 'utf8'));
      return {
        sourceType: 'curated-radar',
        date: issue.date || files[0].replace(/\.json$/, ''),
        dailySummary: issue.dailySummary || '',
        entries: Array.isArray(issue.entries) ? issue.entries : [],
      };
    }
  }

  const snapPath = path.join(rootDir, 'data', 'snapshots', 'radar-candidates.json');
  if (!fs.existsSync(snapPath)) {
    throw new Error('Missing both curated radar issues and data/snapshots/radar-candidates.json. Run "pnpm run fetch:radar" first.');
  }
  const snapshot = JSON.parse(fs.readFileSync(snapPath, 'utf8'));
  const fetchedDate = (snapshot.meta?.fetchedAt || new Date().toISOString()).slice(0, 10);
  const entries = (snapshot.candidates || []).slice(0, 8).map((c) => ({
    id: c.id,
    kind: c.kind,
    title: c.title,
    sourceUrl: c.sourceUrl,
    verifiedStats: c.verifiedStats,
    wrapperRiskScore: c.repoSignals?.isLikelyDocsOrListOnly ? 9 : 3,
    verdictTag: c.repoSignals?.isLikelyDocsOrListOnly ? 'wrapper-warning' : 'hardcore-alpha',
    oneLinePitch: c.description || c.title,
    codeAuditNotes: `Top-level entries: ${(c.topLevelEntries || []).slice(0, 8).join(', ')}`,
    tags: c.topics?.slice(0, 4) || [],
  }));
  return {
    sourceType: 'radar-snapshot',
    date: fetchedDate,
    dailySummary: `Snapshot fallback (${entries.length} candidates fetched at ${snapshot.meta?.fetchedAt || fetchedDate})`,
    entries,
  };
}

export function selectFeaturedRadarEntries(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return [];
  const hardcore = entries.filter((e) => e.verdictTag === 'hardcore-alpha');
  const practical = entries.filter((e) => e.verdictTag === 'practical-tool');
  const warning = entries.filter((e) => e.verdictTag === 'wrapper-warning');

  const picked = [];
  const seen = new Set();
  const add = (item) => {
    if (item && !seen.has(item.id)) {
      seen.add(item.id);
      picked.push(item);
    }
  };

  for (const item of hardcore.slice(0, 3)) add(item);
  for (const item of practical.slice(0, 1)) add(item);
  for (const item of warning.slice(0, 1)) add(item);
  for (const item of entries) {
    if (picked.length >= 5) break;
    add(item);
  }
  return picked.slice(0, 5);
}

export function prepareGrokPodcastWorkOrder(rootDir = ROOT_DIR) {
  const gpuPath = path.join(rootDir, 'data', 'snapshots', 'gpu-pricing.json');
  const llmPath = path.join(rootDir, 'data', 'snapshots', 'llm-pricing.json');
  const monetizationPath = path.join(rootDir, 'config', 'monetization.json');
  const podcastsDir = path.join(rootDir, 'data', 'curated', 'podcasts');
  const outPath = path.join(rootDir, 'data', 'inbox', 'pending-podcast.json');

  if (!fs.existsSync(gpuPath) || !fs.existsSync(llmPath)) {
    throw new Error('Missing pricing snapshots. Run "pnpm run fetch:pricing" first.');
  }

  const gpuSnapshot = JSON.parse(fs.readFileSync(gpuPath, 'utf8'));
  const llmSnapshot = JSON.parse(fs.readFileSync(llmPath, 'utf8'));
  const monetization = JSON.parse(fs.readFileSync(monetizationPath, 'utf8'));
  const validProviderIds = Object.keys(monetization.providers || {}).sort();
  const validProviderSet = new Set(validProviderIds);

  const radarSource = loadLatestRadarSource(rootDir);
  const existingEpisodes = loadExistingPodcasts(podcastsDir);

  const targetDate = radarSource.date || new Date().toISOString().slice(0, 10);
  const existingForDate = existingEpisodes.find((e) => e.date === targetDate);
  const maxEpNum = existingEpisodes.reduce((max, e) => Math.max(max, e.episodeNumber), 0);
  const episodeNumber = existingForDate ? existingForDate.episodeNumber : maxEpNum + 1;
  const status = existingForDate ? 'curated' : 'pending';
  const slug = `episode-${targetDate}`;

  const featuredRadarEntries = selectFeaturedRadarEntries(radarSource.entries);
  const featuredRadarIds = featuredRadarEntries.map((e) => e.id);

  // Pick crisp GPU highlights from summaryByGpu
  const targetGpus = ['RTX 4090', 'L40S', 'A100 80GB', 'H100 80GB', 'H200 141GB'];
  const gpuPricingHighlights = targetGpus
    .map((model) => (gpuSnapshot.summaryByGpu || []).find((g) => g.gpuModel === model))
    .filter(Boolean)
    .map((g) => ({
      gpuModel: g.gpuModel,
      vramGb: g.vramGb,
      cheapestOnDemandUsd: g.cheapestOnDemandUsd,
      cheapestOnDemandProvider: g.cheapestOnDemandProvider,
      cheapestSpotUsd: g.cheapestSpotUsd,
      cheapestSpotProvider: g.cheapestSpotProvider,
      offerCount: g.offerCount,
    }));

  // Pick representative LLM highlights (budget/open-weights + frontier)
  const targetLlmIds = [
    'openrouter-deepseek-v4-flash',
    'deepseek-chat',
    'gpt-4o-mini',
    'gemini-2.5-flash',
    'gpt-4o',
    'claude-sonnet-4-6',
  ];
  const llmPricingHighlights = targetLlmIds
    .map((id) => (llmSnapshot.models || []).find((m) => m.id === id))
    .filter(Boolean)
    .map((m) => ({
      id: m.id,
      name: m.name,
      provider: m.provider,
      providerName: m.providerName,
      inputPer1M: m.inputPer1M,
      outputPer1M: m.outputPer1M,
      cacheReadPer1M: m.cacheReadPer1M,
    }));

  // Suggested monetization providers derived from featured radar + pricing highlights
  const suggestedSet = new Set();
  for (const item of featuredRadarEntries) {
    if (item.monetizationHook?.providerId && validProviderSet.has(item.monetizationHook.providerId)) {
      suggestedSet.add(item.monetizationHook.providerId);
    }
  }
  for (const fallbackId of ['runpod', 'vastai', 'deepseek', 'openrouter']) {
    if (validProviderSet.has(fallbackId)) suggestedSet.add(fallbackId);
  }
  const suggestedMonetizationProviderIds = Array.from(suggestedSet).slice(0, 5);

  const output = {
    meta: {
      generatedAt: new Date().toISOString(),
      radarSourceType: radarSource.sourceType,
      gpuSnapshotFetchedAt: gpuSnapshot.meta?.fetchedAt || '',
      llmSnapshotFetchedAt: llmSnapshot.meta?.fetchedAt || '',
      existingEpisodeCount: existingEpisodes.length,
      existingEpisodes,
      validMonetizationProviderIds: validProviderIds,
      rulesForGrok: [
        'NEVER fabricate prices, star counts, growth rates, radar IDs, or URLs. Only cite verified facts in workOrder.factualHighlights.',
        'Copy workOrder.lockedFields (slug, date, episodeNumber, featuredRadarIds) verbatim.',
        'Every providerId in monetizationProviderIds MUST come from meta.validMonetizationProviderIds.',
        'dialogue MUST contain >= 10 alternating turns between host_a and host_b, total 1000~2800 chars, each turn >= 20 chars.',
        'dialogue text MUST be natural spoken Chinese suitable for TTS — strictly NO Markdown symbols (#, **, [text](url)) and NO placeholders (TODO, TBD, 待补充).',
        'Save draft to data/curated/podcasts/<YYYY-MM-DD>.json, run: pnpm run validate -- --allow-unsynthesized && pnpm run podcast:publish-audio && pnpm run validate && pnpm run check:grok-boundary',
      ],
    },
    workOrder: {
      status,
      targetFile: `data/curated/podcasts/${targetDate}.json`,
      lockedFields: {
        slug,
        date: targetDate,
        episodeNumber,
        featuredRadarIds,
      },
      suggestedMonetizationProviderIds,
      dialogueSpec: {
        hosts: [
          {
            speaker: 'host_a',
            speakerName: '林远',
            voice: 'zh-CN-YunxiNeural',
            role: '云算力架构师与成本研究员',
          },
          {
            speaker: 'host_b',
            speakerName: '苏岚',
            voice: 'zh-CN-XiaoxiaoNeural',
            role: '开源代码审计员与开发者生态观察者',
          },
        ],
        minTurns: 10,
        minTurnChars: 20,
        minTotalChars: 1000,
        maxTotalChars: 2800,
      },
      factualHighlights: {
        radarDate: radarSource.date,
        radarDailySummary: radarSource.dailySummary,
        radarItems: featuredRadarEntries.map((item) => ({
          id: item.id,
          kind: item.kind,
          title: item.title,
          sourceUrl: item.sourceUrl,
          verdictTag: item.verdictTag,
          wrapperRiskScore: item.wrapperRiskScore,
          verifiedStats: item.verifiedStats,
          oneLinePitch: item.oneLinePitch,
          codeAuditNotes: item.codeAuditNotes,
        })),
        gpuPricingHighlights,
        llmPricingHighlights,
      },
    },
  };

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(output, null, 2) + '\n', 'utf8');
  console.log(
    `[grok:prepare-podcast] Generated podcast work order (${slug}, EP ${episodeNumber}, status=${status}, ${featuredRadarIds.length} radar highlights) -> ${path.relative(rootDir, outPath)}`,
  );
  return output;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  try {
    prepareGrokPodcastWorkOrder(ROOT_DIR);
  } catch (err) {
    console.error(`[grok:prepare-podcast] Fatal error: ${err.message}`);
    process.exit(1);
  }
}
