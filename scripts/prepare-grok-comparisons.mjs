#!/usr/bin/env node
/**
 * Deterministic comparison work-order generator for Grok (`pnpm run grok:prepare-comparisons`).
 *
 * Reads verified snapshots (`data/snapshots/gpu-pricing.json` & `data/snapshots/llm-pricing.json`),
 * algorithmically derives 200+ high-search-intent GPU×GPU, LLM×LLM (across 1k/10k/50k/200k daily
 * request tiers), and 8B/14B/32B/70B/671B self-host-vs-API breakeven combinations in Node.js
 * (ZERO LLM math), checks existing curated files for >14-day + >5% price drift, and writes a
 * bounded batch of work orders to `data/inbox/pending-comparisons.json`.
 *
 * Options:
 *   --pending-limit <N>  Include at most N `pending` tickets in the output inbox (default: 15)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

export const DEFAULT_PENDING_LIMIT = 15;
export const PRICE_DRIFT_MAX_AGE_DAYS = 14;
export const PRICE_DRIFT_THRESHOLD = 0.05;

const LLM_REQUEST_TIERS = [
  { key: '1k', label: '日均 1K 请求', dailyRequests: 1000, avgInputTokens: 1500, avgOutputTokens: 500, cacheHitRate: 0.2 },
  { key: '10k', label: '日均 10K 请求', dailyRequests: 10000, avgInputTokens: 1500, avgOutputTokens: 500, cacheHitRate: 0.3 },
  { key: '50k', label: '日均 50K 请求', dailyRequests: 50000, avgInputTokens: 2000, avgOutputTokens: 600, cacheHitRate: 0.35 },
  { key: '200k', label: '日均 200K 请求', dailyRequests: 200000, avgInputTokens: 1500, avgOutputTokens: 450, cacheHitRate: 0.4 },
];

const SELF_HOST_MODEL_TIERS = [
  { label: '8B', paramsB: 8, contextLength: 8192 },
  { label: '14B', paramsB: 14, contextLength: 8192 },
  { label: '32B', paramsB: 32, contextLength: 8192 },
  { label: '70B', paramsB: 70, contextLength: 8192 },
  { label: '671B', paramsB: 671, contextLength: 8192 },
];

const SELF_HOST_CONCURRENCIES = [1, 4, 16, 32];

function round2(n) {
  return Math.round(n * 100) / 100;
}

function slugifyToken(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function metricKeyToken(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function readJson(filePath) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Missing required snapshot file: ${filePath}. Run "pnpm run fetch:pricing" first.`);
  }
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function readJsonSafe(filePath) {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function findCheapestGpu(offers, gpuModel, pricingType = null) {
  const matches = offers.filter(
    (o) => o.gpuModel === gpuModel && (pricingType ? o.pricingType === pricingType : true),
  );
  if (matches.length === 0) return null;
  matches.sort((a, b) => a.hourlyPriceUsd - b.hourlyPriceUsd);
  return matches[0];
}

function listAvailableGpuCatalog(gpuSnapshot) {
  const offers = gpuSnapshot?.offers || [];
  const modelNames = Array.from(
    new Set([
      ...(gpuSnapshot?.summaryByGpu || []).map((g) => g.gpuModel),
      ...offers.map((o) => o.gpuModel),
    ]),
  ).filter(Boolean);

  const catalog = [];
  for (const gpuModel of modelNames) {
    const onDemand = findCheapestGpu(offers, gpuModel, 'on-demand') || findCheapestGpu(offers, gpuModel, null);
    if (!onDemand) continue;
    const spot = findCheapestGpu(offers, gpuModel, 'spot');
    catalog.push({
      gpuModel,
      slug: slugifyToken(gpuModel),
      key: metricKeyToken(gpuModel),
      vramGb: Number(onDemand.vramGb || 0),
      onDemand,
      spot,
    });
  }

  catalog.sort((a, b) => a.vramGb - b.vramGb || a.onDemand.hourlyPriceUsd - b.onDemand.hourlyPriceUsd);
  return catalog;
}

function findLlm(models, id) {
  return models.find((m) => m.id === id) || null;
}

function monthlyLlmCost(model, dailyRequests, avgInputTokens, avgOutputTokens, cacheHitRate = 0.3) {
  const cacheRate = model.cacheReadPer1M ?? model.inputPer1M;
  const effInput = model.inputPer1M * (1 - cacheHitRate) + cacheRate * cacheHitRate;
  const perReq = (avgInputTokens / 1e6) * effInput + (avgOutputTokens / 1e6) * model.outputPer1M;
  return round2(perReq * dailyRequests * 30);
}

function estimateInt4VramGb(paramsB, contextLength, concurrency) {
  // Deterministic INT4 weights + activation + KV cache estimate matching src/lib/vram.ts assumptions
  const weightsGb = paramsB * 0.52;
  const overheadGb = Math.max(1.5, weightsGb * 0.14);
  const kvPerSessionGb = paramsB * 0.0022 * (contextLength / 1024);
  return round2(weightsGb + overheadGb + kvPerSessionGb * concurrency);
}

function findCheapestClusterForVram(gpuCatalog, requiredVramGb) {
  const gpuCounts = [1, 2, 4, 8];
  let best = null;

  for (const entry of gpuCatalog) {
    if (!entry.onDemand || entry.vramGb <= 0) continue;
    for (const count of gpuCounts) {
      if (entry.vramGb * count < requiredVramGb) continue;
      const clusterHourlyUsd = round2(entry.onDemand.hourlyPriceUsd * count);
      const clusterMonthlyUsd = round2(entry.onDemand.monthlyPriceUsd * count);
      if (!best || clusterHourlyUsd < best.clusterHourlyUsd) {
        best = {
          entry,
          gpu: entry.onDemand,
          gpuCount: count,
          totalVramGb: entry.vramGb * count,
          clusterHourlyUsd,
          clusterMonthlyUsd,
        };
      }
      break;
    }
  }
  return best;
}

function gpuPairOrder({
  slug,
  targetTitleHint,
  gpuA,
  gpuB,
  spotA = null,
  spotB = null,
  keyA,
  keyB,
  existingSlugs,
  includeMonthly = true,
  priority = 50,
}) {
  if (!gpuA || !gpuB) return null;
  const metrics = [
    {
      key: `${keyA}_ondemand_hourly`,
      label: `${gpuA.gpuModel} 最低按需时租`,
      value: gpuA.hourlyPriceUsd,
      unit: 'USD/hr',
      snapshotSource: 'gpu',
      snapshotRefId: gpuA.id,
      field: 'hourlyPriceUsd',
    },
    ...(includeMonthly
      ? [
          {
            key: `${keyA}_ondemand_monthly`,
            label: `${gpuA.gpuModel} 按需月成本 (730h)`,
            value: gpuA.monthlyPriceUsd,
            unit: 'USD/mo',
            snapshotSource: 'gpu',
            snapshotRefId: gpuA.id,
            field: 'monthlyPriceUsd',
          },
        ]
      : []),
    {
      key: `${keyB}_ondemand_hourly`,
      label: `${gpuB.gpuModel} 最低按需时租`,
      value: gpuB.hourlyPriceUsd,
      unit: 'USD/hr',
      snapshotSource: 'gpu',
      snapshotRefId: gpuB.id,
      field: 'hourlyPriceUsd',
    },
    ...(includeMonthly
      ? [
          {
            key: `${keyB}_ondemand_monthly`,
            label: `${gpuB.gpuModel} 按需月成本 (730h)`,
            value: gpuB.monthlyPriceUsd,
            unit: 'USD/mo',
            snapshotSource: 'gpu',
            snapshotRefId: gpuB.id,
            field: 'monthlyPriceUsd',
          },
        ]
      : []),
    ...(spotA
      ? [
          {
            key: `${keyA}_spot_hourly`,
            label: `${gpuA.gpuModel} 最低竞价时租`,
            value: spotA.hourlyPriceUsd,
            unit: 'USD/hr',
            snapshotSource: 'gpu',
            snapshotRefId: spotA.id,
            field: 'hourlyPriceUsd',
          },
        ]
      : []),
    ...(spotB
      ? [
          {
            key: `${keyB}_spot_hourly`,
            label: `${gpuB.gpuModel} 最低竞价时租`,
            value: spotB.hourlyPriceUsd,
            unit: 'USD/hr',
            snapshotSource: 'gpu',
            snapshotRefId: spotB.id,
            field: 'hourlyPriceUsd',
          },
        ]
      : []),
  ];

  const primaryProviders = Array.from(new Set([gpuA.provider, gpuB.provider]));
  if (primaryProviders.length < 2 && spotB && !primaryProviders.includes(spotB.provider)) {
    primaryProviders.push(spotB.provider);
  }
  if (primaryProviders.length < 2) {
    primaryProviders.push(gpuB.provider === 'runpod' ? 'vastai' : 'runpod');
  }

  return {
    slug,
    status: existingSlugs.has(slug) ? 'curated' : 'pending',
    category: 'gpu-vs-gpu',
    priority,
    targetTitleHint,
    primaryProviders,
    verifiedMetrics: metrics,
    derivedCalculations: {
      [`${keyA}MonthlyUsd`]: gpuA.monthlyPriceUsd,
      [`${keyB}MonthlyUsd`]: gpuB.monthlyPriceUsd,
      costRatioBToA: round2(gpuB.hourlyPriceUsd / Math.max(0.01, gpuA.hourlyPriceUsd)),
      [`${keyA}UsdPerGbHour`]: round2(gpuA.hourlyPriceUsd / Math.max(1, gpuA.vramGb)),
      [`${keyB}UsdPerGbHour`]: round2(gpuB.hourlyPriceUsd / Math.max(1, gpuB.vramGb)),
      sameVramComparison: gpuA.vramGb === gpuB.vramGb,
      ...(spotA
        ? {
            [`${keyA}SpotSavingsPercent`]: round2(
              ((gpuA.hourlyPriceUsd - spotA.hourlyPriceUsd) / gpuA.hourlyPriceUsd) * 100,
            ),
          }
        : {}),
    },
  };
}

function llmPairOrder({
  slug,
  targetTitleHint,
  modelA,
  modelB,
  keyA,
  keyB,
  dailyRequests = 10000,
  avgInputTokens = 1500,
  avgOutputTokens = 500,
  cacheHitRate = 0.3,
  existingSlugs,
  priority = 50,
}) {
  if (!modelA || !modelB) return null;
  const monthlyA = monthlyLlmCost(modelA, dailyRequests, avgInputTokens, avgOutputTokens, cacheHitRate);
  const monthlyB = monthlyLlmCost(modelB, dailyRequests, avgInputTokens, avgOutputTokens, cacheHitRate);
  const maxBill = Math.max(monthlyA, monthlyB, 0.01);
  const minBill = Math.min(monthlyA, monthlyB);
  const savingsPct = round2(((maxBill - minBill) / maxBill) * 100);

  const primaryProviders = Array.from(new Set([modelA.provider, modelB.provider]));
  if (primaryProviders.length < 2) {
    primaryProviders.push('openrouter');
  }

  return {
    slug,
    status: existingSlugs.has(slug) ? 'curated' : 'pending',
    category: 'llm-vs-llm',
    priority,
    targetTitleHint,
    primaryProviders,
    verifiedMetrics: [
      {
        key: `${keyA}_input_1m`,
        label: `${modelA.name} 输入单价`,
        value: modelA.inputPer1M,
        unit: 'USD/1M',
        snapshotSource: 'llm',
        snapshotRefId: modelA.id,
        field: 'inputPer1M',
      },
      {
        key: `${keyA}_output_1m`,
        label: `${modelA.name} 输出单价`,
        value: modelA.outputPer1M,
        unit: 'USD/1M',
        snapshotSource: 'llm',
        snapshotRefId: modelA.id,
        field: 'outputPer1M',
      },
      {
        key: `${keyB}_input_1m`,
        label: `${modelB.name} 输入单价`,
        value: modelB.inputPer1M,
        unit: 'USD/1M',
        snapshotSource: 'llm',
        snapshotRefId: modelB.id,
        field: 'inputPer1M',
      },
      {
        key: `${keyB}_output_1m`,
        label: `${modelB.name} 输出单价`,
        value: modelB.outputPer1M,
        unit: 'USD/1M',
        snapshotSource: 'llm',
        snapshotRefId: modelB.id,
        field: 'outputPer1M',
      },
    ],
    derivedCalculations: {
      dailyRequests,
      scenario: `${dailyRequests.toLocaleString('en-US')} req/day, ${avgInputTokens} in / ${avgOutputTokens} out tokens, ${Math.round(cacheHitRate * 100)}% cache hit`,
      [`${keyA}MonthlyUsd`]: monthlyA,
      [`${keyB}MonthlyUsd`]: monthlyB,
      savingsPercent: savingsPct,
    },
  };
}

function selfHostVsApiOrder({
  slug,
  targetTitleHint,
  gpu,
  apiModel,
  gpuKey,
  apiKey,
  vramRequirementGb,
  gpuCount = 1,
  concurrency = 4,
  modelSizeLabel = null,
  existingSlugs,
  priority = 50,
}) {
  if (!gpu || !apiModel) return null;
  const clusterMonthlyUsd = round2(gpu.monthlyPriceUsd * gpuCount);
  const clusterHourlyUsd = round2(gpu.hourlyPriceUsd * gpuCount);
  const blendedApi = round2(apiModel.inputPer1M * 0.75 + apiModel.outputPer1M * 0.25);
  const breakevenMonthlyMTokens = round2(clusterMonthlyUsd / Math.max(0.01, blendedApi));
  const breakevenDailyMTokens = round2(breakevenMonthlyMTokens / 30);

  const primaryProviders = Array.from(new Set([gpu.provider, apiModel.provider]));
  if (primaryProviders.length < 2) {
    primaryProviders.push('openrouter');
  }

  return {
    slug,
    status: existingSlugs.has(slug) ? 'curated' : 'pending',
    category: 'self-host-vs-api',
    priority,
    targetTitleHint,
    primaryProviders,
    verifiedMetrics: [
      {
        key: `${gpuKey}_monthly`,
        label: `1× ${gpu.gpuModel} 按需月成本`,
        value: gpu.monthlyPriceUsd,
        unit: 'USD/mo',
        snapshotSource: 'gpu',
        snapshotRefId: gpu.id,
        field: 'monthlyPriceUsd',
      },
      {
        key: `${gpuKey}_hourly`,
        label: `1× ${gpu.gpuModel} 按需时租`,
        value: gpu.hourlyPriceUsd,
        unit: 'USD/hr',
        snapshotSource: 'gpu',
        snapshotRefId: gpu.id,
        field: 'hourlyPriceUsd',
      },
      {
        key: `${apiKey}_input_1m`,
        label: `${apiModel.name} 输入单价`,
        value: apiModel.inputPer1M,
        unit: 'USD/1M',
        snapshotSource: 'llm',
        snapshotRefId: apiModel.id,
        field: 'inputPer1M',
      },
      {
        key: `${apiKey}_output_1m`,
        label: `${apiModel.name} 输出单价`,
        value: apiModel.outputPer1M,
        unit: 'USD/1M',
        snapshotSource: 'llm',
        snapshotRefId: apiModel.id,
        field: 'outputPer1M',
      },
    ],
    derivedCalculations: {
      ...(modelSizeLabel ? { modelSizeLabel } : {}),
      concurrency,
      gpuCount,
      clusterHourlyUsd,
      clusterMonthlyUsd,
      vramRequirementGb,
      blendedApiPer1M: blendedApi,
      breakevenMonthlyMillionsTokens: breakevenMonthlyMTokens,
      breakevenDailyMillionsTokens: breakevenDailyMTokens,
    },
  };
}

/**
 * Checks whether an existing curated comparison file is older than `maxAgeDays` (default 14)
 * AND has at least one verified metric whose underlying snapshot baseline drifted by more than
 * `driftThreshold` (default 5%).
 */
export function detectPriceDriftForComparison(
  curatedDoc,
  gpuSnapshot,
  llmSnapshot,
  options = {},
) {
  const nowMs = options.now instanceof Date ? options.now.getTime() : Number(options.now || Date.now());
  const maxAgeDays = options.maxAgeDays ?? PRICE_DRIFT_MAX_AGE_DAYS;
  const driftThreshold = options.driftThreshold ?? PRICE_DRIFT_THRESHOLD;

  const updatedAt = String(curatedDoc?.updatedAt || '').trim();
  const parsedMs = /^\d{4}-\d{2}-\d{2}$/.test(updatedAt) ? Date.parse(`${updatedAt}T00:00:00Z`) : NaN;
  const staleDays = Number.isFinite(parsedMs) ? Math.floor((nowMs - parsedMs) / 86_400_000) : 0;

  if (!Number.isFinite(parsedMs) || staleDays <= maxAgeDays) {
    return {
      needsRefresh: false,
      staleDays,
      maxDriftPercent: 0,
      driftedMetrics: [],
      previousUpdatedAt: updatedAt || null,
    };
  }

  const gpuOffers = gpuSnapshot?.offers || [];
  const llmModels = llmSnapshot?.models || [];
  const gpuById = new Map(gpuOffers.map((o) => [o.id, o]));
  const llmById = new Map(llmModels.map((m) => [m.id, m]));

  const driftedMetrics = [];
  let maxDriftRatio = 0;

  for (const metric of curatedDoc?.verifiedMetrics || []) {
    const oldVal = Number(metric?.value);
    if (!Number.isFinite(oldVal) || oldVal <= 0) continue;

    let currentVal = null;
    if (metric.snapshotSource === 'gpu') {
      const exact = gpuById.get(metric.snapshotRefId);
      if (exact && typeof exact[metric.field] === 'number') {
        currentVal = exact[metric.field];
      } else {
        // Fallback: if exact offer id changed provider, match same GPU model & pricing type from label/id
        const isSpot = /spot/i.test(String(metric.snapshotRefId || metric.key || ''));
        const matched = gpuOffers
          .filter(
            (o) =>
              String(metric.label || '').toLowerCase().includes(String(o.gpuModel || '').toLowerCase()) &&
              (isSpot ? o.pricingType === 'spot' : o.pricingType === 'on-demand'),
          )
          .sort((a, b) => a.hourlyPriceUsd - b.hourlyPriceUsd)[0];
        if (matched && typeof matched[metric.field] === 'number') {
          currentVal = matched[metric.field];
        }
      }
    } else if (metric.snapshotSource === 'llm') {
      const exact = llmById.get(metric.snapshotRefId);
      if (exact && typeof exact[metric.field] === 'number') {
        currentVal = exact[metric.field];
      }
    }

    if (currentVal === null || !Number.isFinite(currentVal)) continue;

    const driftRatio = Math.abs(currentVal - oldVal) / Math.max(1e-9, Math.abs(oldVal));
    if (driftRatio > maxDriftRatio) {
      maxDriftRatio = driftRatio;
    }
    if (driftRatio > driftThreshold) {
      driftedMetrics.push({
        key: metric.key,
        snapshotSource: metric.snapshotSource,
        snapshotRefId: metric.snapshotRefId,
        field: metric.field,
        previousValue: oldVal,
        currentValue: currentVal,
        driftPercent: round2(driftRatio * 100),
      });
    }
  }

  return {
    needsRefresh: driftedMetrics.length > 0,
    staleDays,
    maxDriftPercent: round2(maxDriftRatio * 100),
    driftedMetrics,
    previousUpdatedAt: updatedAt,
  };
}

export function buildComparisonCandidatePool(gpuSnapshot, llmSnapshot, existingSlugs = new Set()) {
  const offers = gpuSnapshot?.offers || [];
  const models = llmSnapshot?.models || [];
  const gpuCatalog = listAvailableGpuCatalog(gpuSnapshot);

  const rtx4000AdaOd = findCheapestGpu(offers, 'RTX 4000 Ada', 'on-demand');
  const rtx3090Od = findCheapestGpu(offers, 'RTX 3090', 'on-demand');
  const rtx3090Spot = findCheapestGpu(offers, 'RTX 3090', 'spot');
  const rtx4090Od = findCheapestGpu(offers, 'RTX 4090', 'on-demand');
  const rtx4090Spot = findCheapestGpu(offers, 'RTX 4090', 'spot');
  const a10040Od = findCheapestGpu(offers, 'A100 40GB', 'on-demand');
  const a10040Spot = findCheapestGpu(offers, 'A100 40GB', 'spot');
  const l40sOd = findCheapestGpu(offers, 'L40S', 'on-demand');
  const l40sSpot = findCheapestGpu(offers, 'L40S', 'spot');
  const a6000Od = findCheapestGpu(offers, 'RTX A6000', 'on-demand');
  const a6000Spot = findCheapestGpu(offers, 'RTX A6000', 'spot');
  const a10080Od = findCheapestGpu(offers, 'A100 80GB', 'on-demand');
  const a10080Spot = findCheapestGpu(offers, 'A100 80GB', 'spot');
  const h100Od = findCheapestGpu(offers, 'H100 80GB', 'on-demand');
  const h100Spot = findCheapestGpu(offers, 'H100 80GB', 'spot');
  const h200Od = findCheapestGpu(offers, 'H200 141GB', 'on-demand');
  const h200Spot = findCheapestGpu(offers, 'H200 141GB', 'spot');

  const deepseekV4Flash = findLlm(models, 'openrouter-deepseek-v4-flash');
  const gpt41Nano = findLlm(models, 'gpt-4.1-nano');
  const deepseekV3 = findLlm(models, 'deepseek-chat');
  const deepseekR1 = findLlm(models, 'deepseek-reasoner');
  const gpt4oMini = findLlm(models, 'gpt-4o-mini');
  const mistralSmall = findLlm(models, 'mistral-small');
  const llama70bFireworks = findLlm(models, 'llama-3-3-70b-fireworks');
  const deepseekV3Fireworks = findLlm(models, 'deepseek-v3-fireworks');
  const gpt41Mini = findLlm(models, 'gpt-4.1-mini');
  const llama70bTogether = findLlm(models, 'llama-3-3-70b-together');
  const qwen72bTogether = findLlm(models, 'qwen-2-5-72b-together');
  const geminiFlash = findLlm(models, 'gemini-2.5-flash');
  const mistralLarge = findLlm(models, 'mistral-large');
  const grok43 = findLlm(models, 'grok-4-3');
  const o4Mini = findLlm(models, 'o4-mini');
  const claudeHaiku = findLlm(models, 'claude-haiku-4-5');
  const gpt41 = findLlm(models, 'gpt-4.1');
  const geminiPro = findLlm(models, 'gemini-2.5-pro');
  const gpt4o = findLlm(models, 'gpt-4o');
  const claudeSonnet = findLlm(models, 'claude-sonnet-4-6');
  const claudeOpus = findLlm(models, 'claude-opus-4-6');

  const candidates = [
    // === 1. Core Stage 1 & Seeded High-Priority Slugs (keep slugs identical) ===
    gpuPairOrder({
      slug: 'rtx-4090-vs-a100-80gb-cloud-pricing',
      targetTitleHint: 'RTX 4090 vs A100 80GB 云算力实时价格与性价比深度对比',
      gpuA: rtx4090Od,
      gpuB: a10080Od,
      spotA: rtx4090Spot,
      spotB: a10080Spot,
      keyA: 'rtx4090',
      keyB: 'a100_80gb',
      existingSlugs,
      priority: 100,
    }),
    llmPairOrder({
      slug: 'deepseek-vs-openai-gpt4o-api-cost',
      targetTitleHint: 'DeepSeek V3 vs OpenAI GPT-4o API 月度账单与缓存成本对比',
      modelA: deepseekV3,
      modelB: gpt4o,
      keyA: 'deepseek',
      keyB: 'gpt4o',
      dailyRequests: 10000,
      avgInputTokens: 1500,
      avgOutputTokens: 500,
      cacheHitRate: 0.3,
      existingSlugs,
      priority: 100,
    }),
    selfHostVsApiOrder({
      slug: 'self-hosted-70b-gpu-vs-llm-api-breakeven',
      targetTitleHint: '70B 大模型自建 GPU 推理 vs 商用 API 回本阈值测算',
      gpu: a10080Od,
      apiModel: llama70bTogether || llama70bFireworks,
      gpuKey: 'a100_80gb',
      apiKey: 'llama70b',
      vramRequirementGb: 46.8,
      modelSizeLabel: '70B',
      concurrency: 4,
      existingSlugs,
      priority: 100,
    }),
    gpuPairOrder({
      slug: 'h100-80gb-vs-h200-141gb-cloud-training-cost',
      targetTitleHint: 'H100 80GB vs H200 141GB 旗舰云算力按需价格与显存单价对比',
      gpuA: h100Od,
      gpuB: h200Od,
      spotA: h100Spot,
      spotB: h200Spot,
      keyA: 'h100',
      keyB: 'h200',
      existingSlugs,
      priority: 95,
    }),
    gpuPairOrder({
      slug: 'rtx-3090-vs-l40s-inference-budget-guide',
      targetTitleHint: 'RTX 3090 24GB vs L40S 48GB 中小模型推理与微调成本对比',
      gpuA: rtx3090Od,
      gpuB: l40sOd,
      spotA: rtx3090Spot,
      spotB: l40sSpot,
      keyA: 'rtx3090',
      keyB: 'l40s',
      existingSlugs,
      priority: 95,
    }),
    gpuPairOrder({
      slug: 'rtx-3090-vs-rtx-4090-cloud-gpu-value',
      targetTitleHint: 'RTX 3090 vs RTX 4090 24GB 云算力时租与微调性价比对比',
      gpuA: rtx3090Od,
      gpuB: rtx4090Od,
      spotA: rtx3090Spot,
      spotB: rtx4090Spot,
      keyA: 'rtx3090',
      keyB: 'rtx4090',
      existingSlugs,
      priority: 95,
    }),
    gpuPairOrder({
      slug: 'rtx-4090-vs-l40s-48gb-inference-cost',
      targetTitleHint: 'RTX 4090 24GB vs L40S 48GB 生产推理与双倍显存溢价评估',
      gpuA: rtx4090Od,
      gpuB: l40sOd,
      spotA: rtx4090Spot,
      spotB: l40sSpot,
      keyA: 'rtx4090',
      keyB: 'l40s',
      existingSlugs,
      priority: 95,
    }),
    gpuPairOrder({
      slug: 'a100-40gb-vs-a100-80gb-cloud-pricing',
      targetTitleHint: 'A100 40GB vs A100 80GB 云端按需与竞价显存性价比全解析',
      gpuA: a10040Od,
      gpuB: a10080Od,
      spotA: a10040Spot,
      spotB: a10080Spot,
      keyA: 'a100_40gb',
      keyB: 'a100_80gb',
      existingSlugs,
      priority: 90,
    }),
    gpuPairOrder({
      slug: 'l40s-48gb-vs-a100-80gb-vram-efficiency',
      targetTitleHint: 'L40S 48GB vs A100 80GB 多模态与 32B 模型云端推理成本对比',
      gpuA: l40sOd,
      gpuB: a10080Od,
      spotA: l40sSpot,
      spotB: a10080Spot,
      keyA: 'l40s',
      keyB: 'a100_80gb',
      existingSlugs,
      priority: 90,
    }),
    gpuPairOrder({
      slug: 'rtx-a6000-vs-l40s-48gb-workstation-cloud',
      targetTitleHint: 'RTX A6000 48GB vs L40S 48GB 同容量显存云端租金与架构对比',
      gpuA: a6000Od,
      gpuB: l40sOd,
      spotA: a6000Spot,
      spotB: l40sSpot,
      keyA: 'a6000',
      keyB: 'l40s',
      existingSlugs,
      priority: 90,
    }),
    gpuPairOrder({
      slug: 'a100-80gb-vs-h100-80gb-training-roi',
      targetTitleHint: 'A100 80GB vs H100 80GB 大模型预训练与 FP8 吞吐回本对比',
      gpuA: a10080Od,
      gpuB: h100Od,
      spotA: a10080Spot,
      spotB: h100Spot,
      keyA: 'a100_80gb',
      keyB: 'h100',
      existingSlugs,
      priority: 92,
    }),
    gpuPairOrder({
      slug: 'rtx-4000-ada-vs-rtx-3090-entry-gpu-cloud',
      targetTitleHint: 'RTX 4000 Ada 20GB vs RTX 3090 24GB 轻量推理与低成本常驻对比',
      gpuA: rtx4000AdaOd,
      gpuB: rtx3090Od,
      spotB: rtx3090Spot,
      keyA: 'rtx4000ada',
      keyB: 'rtx3090',
      existingSlugs,
      priority: 85,
    }),
    gpuPairOrder({
      slug: 'rtx-a6000-vs-a100-40gb-finetune-cost',
      targetTitleHint: 'RTX A6000 48GB vs A100 40GB LoRA 微调显存与 HBM 带宽取舍',
      gpuA: a6000Od,
      gpuB: a10040Od,
      spotA: a6000Spot,
      spotB: a10040Spot,
      keyA: 'a6000',
      keyB: 'a100_40gb',
      existingSlugs,
      priority: 85,
    }),
    llmPairOrder({
      slug: 'claude-sonnet-vs-gemini-flash-production-bill',
      targetTitleHint: `${claudeSonnet?.name || 'Claude Sonnet'} vs ${geminiFlash?.name || 'Gemini Flash'} 高频生产 API 月度账单测算`,
      modelA: claudeSonnet,
      modelB: geminiFlash,
      keyA: 'claude',
      keyB: 'gemini',
      dailyRequests: 50000,
      avgInputTokens: 2000,
      avgOutputTokens: 600,
      cacheHitRate: 0.4,
      existingSlugs,
      priority: 92,
    }),
    llmPairOrder({
      slug: 'deepseek-r1-vs-openai-o4-mini-reasoning-cost',
      targetTitleHint: 'DeepSeek R1 vs OpenAI o4-mini 深度推理模型 Token 账单对比',
      modelA: deepseekR1,
      modelB: o4Mini,
      keyA: 'deepseek_r1',
      keyB: 'o4_mini',
      dailyRequests: 15000,
      avgInputTokens: 1800,
      avgOutputTokens: 1200,
      cacheHitRate: 0.25,
      existingSlugs,
      priority: 95,
    }),
    llmPairOrder({
      slug: 'gpt-4-1-vs-claude-sonnet-4-6-coding-bill',
      targetTitleHint: 'GPT-4.1 vs Claude Sonnet 4.6 百万上下文编程 Agent 账单对比',
      modelA: gpt41,
      modelB: claudeSonnet,
      keyA: 'gpt41',
      keyB: 'claude_sonnet',
      dailyRequests: 20000,
      avgInputTokens: 4000,
      avgOutputTokens: 800,
      cacheHitRate: 0.5,
      existingSlugs,
      priority: 92,
    }),
    llmPairOrder({
      slug: 'gpt-4-1-mini-vs-gemini-2-5-flash-budget-api',
      targetTitleHint: 'GPT-4.1 mini vs Gemini 2.5 Flash 高并发低延迟 API 成本对比',
      modelA: gpt41Mini,
      modelB: geminiFlash,
      keyA: 'gpt41_mini',
      keyB: 'gemini_flash',
      dailyRequests: 80000,
      avgInputTokens: 1200,
      avgOutputTokens: 400,
      cacheHitRate: 0.35,
      existingSlugs,
      priority: 90,
    }),
    llmPairOrder({
      slug: 'claude-haiku-4-5-vs-gpt-4o-mini-high-qps-cost',
      targetTitleHint: 'Claude Haiku 4.5 vs GPT-4o mini 轻量分类与摘要接口成本测算',
      modelA: claudeHaiku,
      modelB: gpt4oMini,
      keyA: 'claude_haiku',
      keyB: 'gpt4o_mini',
      dailyRequests: 100000,
      avgInputTokens: 800,
      avgOutputTokens: 250,
      cacheHitRate: 0.3,
      existingSlugs,
      priority: 90,
    }),
    llmPairOrder({
      slug: 'gemini-2-5-pro-vs-claude-opus-4-6-frontier-api',
      targetTitleHint: 'Gemini 2.5 Pro vs Claude Opus 4.6 旗舰复杂推理 API 成本深度对比',
      modelA: geminiPro,
      modelB: claudeOpus,
      keyA: 'gemini_pro',
      keyB: 'claude_opus',
      dailyRequests: 5000,
      avgInputTokens: 5000,
      avgOutputTokens: 1200,
      cacheHitRate: 0.4,
      existingSlugs,
      priority: 88,
    }),
    llmPairOrder({
      slug: 'deepseek-v4-flash-vs-gpt-4-1-nano-ultra-low-cost',
      targetTitleHint: 'DeepSeek V4 Flash vs GPT-4.1 nano 超低价 API 批量处理成本对比',
      modelA: deepseekV4Flash,
      modelB: gpt41Nano,
      keyA: 'deepseek_v4_flash',
      keyB: 'gpt41_nano',
      dailyRequests: 200000,
      avgInputTokens: 1000,
      avgOutputTokens: 300,
      cacheHitRate: 0.2,
      existingSlugs,
      priority: 88,
    }),
    llmPairOrder({
      slug: 'mistral-large-vs-gpt-4-1-enterprise-api-bill',
      targetTitleHint: 'Mistral Large vs OpenAI GPT-4.1 企业多语言与合规场景账单对比',
      modelA: mistralLarge,
      modelB: gpt41,
      keyA: 'mistral_large',
      keyB: 'gpt41',
      dailyRequests: 25000,
      avgInputTokens: 2500,
      avgOutputTokens: 600,
      cacheHitRate: 0.3,
      existingSlugs,
      priority: 86,
    }),
    llmPairOrder({
      slug: 'grok-4-3-vs-gpt-4o-long-context-cost',
      targetTitleHint: 'Grok 4.3 vs OpenAI GPT-4o 百万上下文与实时推理账单对比',
      modelA: grok43,
      modelB: gpt4o,
      keyA: 'grok43',
      keyB: 'gpt4o',
      dailyRequests: 15000,
      avgInputTokens: 3000,
      avgOutputTokens: 700,
      cacheHitRate: 0.35,
      existingSlugs,
      priority: 86,
    }),
    llmPairOrder({
      slug: 'llama-3-3-70b-fireworks-vs-together-api-cost',
      targetTitleHint: 'Llama 3.3 70B 在 Fireworks AI vs Together AI 托管推理单价对比',
      modelA: llama70bFireworks,
      modelB: llama70bTogether,
      keyA: 'fireworks_70b',
      keyB: 'together_70b',
      dailyRequests: 40000,
      avgInputTokens: 1600,
      avgOutputTokens: 500,
      cacheHitRate: 0,
      existingSlugs,
      priority: 85,
    }),
    llmPairOrder({
      slug: 'deepseek-v3-official-vs-fireworks-hosting-cost',
      targetTitleHint: 'DeepSeek V3 官方 API vs Fireworks AI 托管节点单价与缓存策略对比',
      modelA: deepseekV3,
      modelB: deepseekV3Fireworks,
      keyA: 'deepseek_official',
      keyB: 'deepseek_fireworks',
      dailyRequests: 30000,
      avgInputTokens: 2000,
      avgOutputTokens: 600,
      cacheHitRate: 0.4,
      existingSlugs,
      priority: 85,
    }),
    llmPairOrder({
      slug: 'mistral-small-vs-gpt-4o-mini-budget-routing',
      targetTitleHint: 'Mistral Small vs GPT-4o mini 256K 上下文轻量化 API 性价比对比',
      modelA: mistralSmall,
      modelB: gpt4oMini,
      keyA: 'mistral_small',
      keyB: 'gpt4o_mini',
      dailyRequests: 60000,
      avgInputTokens: 1400,
      avgOutputTokens: 350,
      cacheHitRate: 0.3,
      existingSlugs,
      priority: 85,
    }),
    selfHostVsApiOrder({
      slug: 'self-hosted-rtx-4090-vs-deepseek-v3-api-breakeven',
      targetTitleHint: '单卡 RTX 4090 自建 14B/32B 量化推理 vs DeepSeek V3 API 回本测算',
      gpu: rtx4090Od,
      apiModel: deepseekV3,
      gpuKey: 'rtx4090',
      apiKey: 'deepseek_v3',
      vramRequirementGb: 19.6,
      modelSizeLabel: '14B',
      concurrency: 4,
      existingSlugs,
      priority: 90,
    }),
    selfHostVsApiOrder({
      slug: 'self-hosted-l40s-vs-qwen-72b-api-breakeven',
      targetTitleHint: '单卡 L40S 48GB 自建量化模型 vs Qwen 2.5 72B 商用 API 回本阈值',
      gpu: l40sOd,
      apiModel: qwen72bTogether,
      gpuKey: 'l40s',
      apiKey: 'qwen72b',
      vramRequirementGb: 42.5,
      modelSizeLabel: '32B',
      concurrency: 8,
      existingSlugs,
      priority: 88,
    }),
    selfHostVsApiOrder({
      slug: 'self-hosted-h100-vs-claude-sonnet-api-breakeven',
      targetTitleHint: '单卡 H100 80GB 私有化部署 vs Claude Sonnet 4.6 API 月度回本测算',
      gpu: h100Od,
      apiModel: claudeSonnet,
      gpuKey: 'h100',
      apiKey: 'claude_sonnet',
      vramRequirementGb: 68.0,
      modelSizeLabel: '70B',
      concurrency: 8,
      existingSlugs,
      priority: 88,
    }),
    selfHostVsApiOrder({
      slug: 'self-hosted-a100-40gb-vs-gpt-4-1-mini-breakeven',
      targetTitleHint: '单卡 A100 40GB 自建开源模型 vs GPT-4.1 mini API 盈亏平衡点测算',
      gpu: a10040Od,
      apiModel: gpt41Mini,
      gpuKey: 'a100_40gb',
      apiKey: 'gpt41_mini',
      vramRequirementGb: 32.0,
      modelSizeLabel: '32B',
      concurrency: 4,
      existingSlugs,
      priority: 85,
    }),
    selfHostVsApiOrder({
      slug: 'self-hosted-h200-141gb-vs-deepseek-r1-api-breakeven',
      targetTitleHint: '单卡 H200 141GB 高吞吐私有化 vs DeepSeek R1 推理 API 回本测算',
      gpu: h200Od,
      apiModel: deepseekR1,
      gpuKey: 'h200',
      apiKey: 'deepseek_r1',
      vramRequirementGb: 118.0,
      modelSizeLabel: '70B',
      concurrency: 16,
      existingSlugs,
      priority: 88,
    }),
  ].filter(Boolean);

  // Track covered GPU pairs from core orders so we don't duplicate the same pair unnecessarily
  const coveredGpuPairs = new Set();
  for (const c of candidates) {
    if (c.category === 'gpu-vs-gpu' && c.verifiedMetrics.length >= 2) {
      const refs = Array.from(new Set(c.verifiedMetrics.map((m) => m.snapshotRefId)));
      const pairModels = refs
        .map((id) => offers.find((o) => o.id === id)?.gpuModel)
        .filter(Boolean);
      const uniqueModels = Array.from(new Set(pairModels));
      if (uniqueModels.length >= 2) {
        coveredGpuPairs.add([uniqueModels[0], uniqueModels[1]].sort().join('::'));
      }
    }
  }

  // === 2. Algorithmic GPU × GPU Full Matrix (same-VRAM + cross-gen training/inference) ===
  for (let i = 0; i < gpuCatalog.length; i += 1) {
    for (let j = i + 1; j < gpuCatalog.length; j += 1) {
      const a = gpuCatalog[i];
      const b = gpuCatalog[j];
      const pairKey = [a.gpuModel, b.gpuModel].sort().join('::');
      if (coveredGpuPairs.has(pairKey)) continue;
      coveredGpuPairs.add(pairKey);

      const sameVram = a.vramGb === b.vramGb;
      const slug = sameVram
        ? `${a.slug}-vs-${b.slug}-same-vram-cloud-cost`
        : `${a.slug}-vs-${b.slug}-cloud-gpu-cost`;
      const targetTitleHint = sameVram
        ? `${a.gpuModel} vs ${b.gpuModel} 同 ${a.vramGb}GB 显存云算力时租与性价比深度对比`
        : `${a.gpuModel} (${a.vramGb}GB) vs ${b.gpuModel} (${b.vramGb}GB) 跨代云端训练与推理成本对比`;

      candidates.push(
        gpuPairOrder({
          slug,
          targetTitleHint,
          gpuA: a.onDemand,
          gpuB: b.onDemand,
          spotA: a.spot,
          spotB: b.spot,
          keyA: a.key,
          keyB: b.key,
          existingSlugs,
          priority: sameVram ? 84 : 76,
        }),
      );
    }
  }

  // === 3. Algorithmic LLM × LLM Tiered Monthly Bill Matrix (1k / 10k / 50k / 200k req/day) ===
  const flagshipMatchupIds = [
    ['deepseek-chat', 'gpt-4o'],
    ['deepseek-chat', 'claude-sonnet-4-6'],
    ['deepseek-chat', 'gemini-2.5-flash'],
    ['deepseek-reasoner', 'o4-mini'],
    ['deepseek-reasoner', 'claude-sonnet-4-6'],
    ['gpt-4.1', 'claude-sonnet-4-6'],
    ['gpt-4.1-mini', 'gemini-2.5-flash'],
    ['gpt-4o-mini', 'claude-haiku-4-5'],
    ['gemini-2.5-pro', 'gpt-4.1'],
    ['grok-4-3', 'claude-sonnet-4-6'],
    ['llama-3-3-70b-together', 'deepseek-chat'],
    ['qwen-2-5-72b-together', 'gpt-4.1-mini'],
    ['openrouter-deepseek-v4-flash', 'gpt-4.1-nano'],
    ['claude-opus-4-6', 'gpt-4o'],
  ];

  for (const [idA, idB] of flagshipMatchupIds) {
    const modelA = findLlm(models, idA);
    const modelB = findLlm(models, idB);
    if (!modelA || !modelB) continue;
    const slugA = slugifyToken(modelA.id);
    const slugB = slugifyToken(modelB.id);
    const keyA = metricKeyToken(modelA.id);
    const keyB = metricKeyToken(modelB.id);

    for (const tier of LLM_REQUEST_TIERS) {
      const slug = `${slugA}-vs-${slugB}-${tier.key}-daily-req-bill`;
      candidates.push(
        llmPairOrder({
          slug,
          targetTitleHint: `${modelA.name} vs ${modelB.name} ${tier.label}月度 API 账单与缓存成本对比`,
          modelA,
          modelB,
          keyA,
          keyB,
          dailyRequests: tier.dailyRequests,
          avgInputTokens: tier.avgInputTokens,
          avgOutputTokens: tier.avgOutputTokens,
          cacheHitRate: tier.cacheHitRate,
          existingSlugs,
          priority: 80,
        }),
      );
    }
  }

  // Cross-provider pairwise LLM comparisons covering all 23+ models
  const sortedModels = [...models].sort(
    (a, b) => a.inputPer1M + a.outputPer1M - (b.inputPer1M + b.outputPer1M) || a.id.localeCompare(b.id),
  );
  const coveredCrossLlmPairs = new Set();

  for (let i = 0; i < sortedModels.length; i += 1) {
    for (let j = i + 1; j < sortedModels.length; j += 1) {
      const modelA = sortedModels[i];
      const modelB = sortedModels[j];
      if (!modelA || !modelB) continue;
      if (modelA.provider === modelB.provider) continue;

      const pairKey = [modelA.id, modelB.id].sort().join('::');
      if (coveredCrossLlmPairs.has(pairKey)) continue;

      const blendA = Math.max(0.05, modelA.inputPer1M * 0.75 + modelA.outputPer1M * 0.25);
      const blendB = Math.max(0.05, modelB.inputPer1M * 0.75 + modelB.outputPer1M * 0.25);
      const priceRatio = Math.max(blendA, blendB) / Math.min(blendA, blendB);
      // Keep comparisons within realistic competitive range (up to 25x) so long-tail pages stay relevant
      if (priceRatio > 25) continue;

      coveredCrossLlmPairs.add(pairKey);
      const slugA = slugifyToken(modelA.id);
      const slugB = slugifyToken(modelB.id);
      const tier = LLM_REQUEST_TIERS[(i + j) % LLM_REQUEST_TIERS.length];

      candidates.push(
        llmPairOrder({
          slug: `${slugA}-vs-${slugB}-api-pricing`,
          targetTitleHint: `${modelA.name} vs ${modelB.name} API 单价与${tier.label}月账单对比`,
          modelA,
          modelB,
          keyA: metricKeyToken(modelA.id),
          keyB: metricKeyToken(modelB.id),
          dailyRequests: tier.dailyRequests,
          avgInputTokens: tier.avgInputTokens,
          avgOutputTokens: tier.avgOutputTokens,
          cacheHitRate: tier.cacheHitRate,
          existingSlugs,
          priority: 65,
        }),
      );
    }
  }

  // === 4. Algorithmic Self-Host vs API Matrix (8B / 14B / 32B / 70B / 671B × Concurrency) ===
  const breakevenApiBenchmarks = [
    deepseekV3,
    gpt41Mini,
    claudeSonnet,
    llama70bTogether || llama70bFireworks,
  ].filter(Boolean);

  for (const modelTier of SELF_HOST_MODEL_TIERS) {
    for (const concurrency of SELF_HOST_CONCURRENCIES) {
      const vramReq = estimateInt4VramGb(modelTier.paramsB, modelTier.contextLength, concurrency);
      const cluster = findCheapestClusterForVram(gpuCatalog, vramReq);
      if (!cluster) continue;

      // Pick 2 representative API benchmarks per (size, concurrency): 1 low-cost open/budget + 1 commercial
      const apiChoices =
        modelTier.paramsB <= 14
          ? [breakevenApiBenchmarks[0], breakevenApiBenchmarks[1]].filter(Boolean)
          : modelTier.paramsB <= 70
            ? [breakevenApiBenchmarks[0], breakevenApiBenchmarks[2], breakevenApiBenchmarks[3]].filter(Boolean)
            : [breakevenApiBenchmarks[0], breakevenApiBenchmarks[2]].filter(Boolean);

      for (const apiModel of apiChoices) {
        const slug = `self-host-${modelTier.label.toLowerCase()}-c${concurrency}-${cluster.entry.slug}-vs-${slugifyToken(apiModel.id)}-breakeven`;
        const clusterLabel =
          cluster.gpuCount > 1 ? `${cluster.gpuCount}× ${cluster.gpu.gpuModel}` : `单卡 ${cluster.gpu.gpuModel}`;
        candidates.push(
          selfHostVsApiOrder({
            slug,
            targetTitleHint: `${modelTier.label} 并发 ${concurrency} 自建 ${clusterLabel} vs ${apiModel.name} API 盈亏平衡点测算`,
            gpu: cluster.gpu,
            apiModel,
            gpuKey: cluster.entry.key,
            apiKey: metricKeyToken(apiModel.id),
            vramRequirementGb: vramReq,
            gpuCount: cluster.gpuCount,
            concurrency,
            modelSizeLabel: modelTier.label,
            existingSlugs,
            priority: 74,
          }),
        );
      }
    }
  }

  // Deduplicate strictly by slug while preserving highest priority ordering
  const unique = [];
  const seen = new Set();
  for (const item of candidates) {
    if (!item || !item.slug) continue;
    if (!seen.has(item.slug)) {
      seen.add(item.slug);
      unique.push(item);
    }
  }
  return unique;
}

export function localizeComparisonOrderForEn(order) {
  if (!order) return order;
  const localizeMetricLabel = (metric) => {
    const label = String(metric.label || '');
    const cleaned = label
      .replace(/最低按需时租/g, 'Lowest On-Demand Hourly')
      .replace(/按需月成本\s*\(730h\)/g, 'On-Demand Monthly (730h)')
      .replace(/按需月成本/g, 'On-Demand Monthly (730h)')
      .replace(/按需时租/g, 'On-Demand Hourly')
      .replace(/最低竞价时租/g, 'Lowest Spot Hourly')
      .replace(/输入单价/g, 'Input Rate')
      .replace(/输出单价/g, 'Output Rate')
      .replace(/\s+/g, ' ')
      .trim();
    return { ...metric, label: cleaned };
  };

  const slugWords = String(order.slug || '')
    .split('-')
    .map((w) => {
      if (/^(rtx|a100|h100|h200|l40s|a6000|gpu|llm|api|vram|gpt|o3|o4)$/i.test(w)) {
        return w.toUpperCase();
      }
      if (/^\d+(gb|b|k)$/i.test(w)) return w.toUpperCase();
      if (w === 'vs') return 'vs';
      return w.charAt(0).toUpperCase() + w.slice(1);
    })
    .join(' ');

  return {
    ...order,
    lang: 'en',
    targetTitleHint: `${slugWords}: Snapshot-Verified Cost & Engineering Breakdown`,
    verifiedMetrics: (order.verifiedMetrics || []).map(localizeMetricLabel),
  };
}

export function prepareGrokComparisons(rootDir = ROOT_DIR, options = {}) {
  const lang = options.lang === 'en' ? 'en' : 'zh-CN';
  const curatedSubdir = options.curatedSubdir || (lang === 'en' ? 'comparisons-en' : 'comparisons');
  const defaultOutFile =
    lang === 'en' ? 'pending-comparisons-en.json' : 'pending-comparisons.json';
  const defaultLimit = options.defaultPendingLimit ?? DEFAULT_PENDING_LIMIT;

  const gpuSnapshotPath = path.join(rootDir, 'data', 'snapshots', 'gpu-pricing.json');
  const llmSnapshotPath = path.join(rootDir, 'data', 'snapshots', 'llm-pricing.json');
  const curatedDir = path.join(rootDir, 'data', 'curated', curatedSubdir);
  const outPath = options.outPath || path.join(rootDir, 'data', 'inbox', defaultOutFile);

  const gpuSnapshot = readJson(gpuSnapshotPath);
  const llmSnapshot = readJson(llmSnapshotPath);

  const existingSlugs = new Set();
  const curatedDocsBySlug = new Map();
  if (fs.existsSync(curatedDir)) {
    for (const file of fs.readdirSync(curatedDir).filter((f) => f.endsWith('.json')).sort()) {
      const slug = file.replace(/\.json$/, '');
      existingSlugs.add(slug);
      const doc = readJsonSafe(path.join(curatedDir, file));
      if (doc) curatedDocsBySlug.set(slug, doc);
    }
  }

  const rawCandidates = buildComparisonCandidatePool(gpuSnapshot, llmSnapshot, existingSlugs);
  const allCandidates =
    lang === 'en' ? rawCandidates.map(localizeComparisonOrderForEn) : rawCandidates;

  // Evaluate 14-day + >5% price drift re-review rule on curated entries
  const driftReports = new Map();
  for (const [slug, doc] of curatedDocsBySlug.entries()) {
    const report = detectPriceDriftForComparison(doc, gpuSnapshot, llmSnapshot, {
      now: options.now,
      maxAgeDays: options.maxAgeDays,
      driftThreshold: options.driftThreshold,
    });
    if (report.needsRefresh) {
      driftReports.set(slug, report);
    }
  }

  const enrichedCandidates = allCandidates.map((order) => {
    const drift = driftReports.get(order.slug);
    if (drift && drift.needsRefresh) {
      return {
        ...order,
        status: 'pending',
        priority: 200 + Math.min(50, Math.round(drift.maxDriftPercent)),
        needsRefresh: true,
        refreshReason: `Curated file is ${drift.staleDays} days old (>14d) with ${drift.maxDriftPercent}% snapshot price drift (>5%).`,
        staleDays: drift.staleDays,
        maxDriftPercent: drift.maxDriftPercent,
        previousUpdatedAt: drift.previousUpdatedAt,
        driftedMetrics: drift.driftedMetrics,
      };
    }
    return order;
  });

  const curatedOrders = enrichedCandidates.filter((w) => w.status === 'curated');
  const allPendingOrders = enrichedCandidates
    .filter((w) => w.status === 'pending')
    .sort((a, b) => (b.priority || 0) - (a.priority || 0));

  const staleRefreshCount = allPendingOrders.filter((w) => w.needsRefresh).length;

  let pendingLimit;
  if (options.pendingLimit === null || options.pendingLimit === Infinity) {
    pendingLimit = null;
  } else if (typeof options.pendingLimit === 'number' && options.pendingLimit > 0) {
    pendingLimit = options.pendingLimit;
  } else {
    pendingLimit = defaultLimit;
  }

  const selectedPending = pendingLimit ? allPendingOrders.slice(0, pendingLimit) : allPendingOrders;
  const workOrders = [...curatedOrders, ...selectedPending];

  const categoryCounts = enrichedCandidates.reduce(
    (acc, item) => {
      acc[item.category] = (acc[item.category] || 0) + 1;
      return acc;
    },
    { 'gpu-vs-gpu': 0, 'llm-vs-llm': 0, 'self-host-vs-api': 0 },
  );

  const rulesForGrok =
    lang === 'en'
      ? [
          'Write strictly in authentic, technical developer English. ZERO CJK characters (\\u4e00-\\u9fff) allowed anywhere.',
          'Set "lang": "en", ISO "publishedAt": "YYYY-MM-DD", ISO "updatedAt": "YYYY-MM-DD", and at least 2 concise "takeaways".',
          'NEVER invent or round prices manually. Copy every value, unit, snapshotSource, snapshotRefId, and field in verifiedMetrics verbatim.',
          'Prioritize items marked needsRefresh=true (stale >14 days with >5% snapshot price drift) before new slugs.',
          'Only create or edit files under data/curated/comparisons-en/<slug>.json matching allowedSlugs.',
          'After writing, always run: pnpm run validate && pnpm run check:grok-boundary',
        ]
      : [
          'NEVER calculate or invent prices manually. Copy every value in verifiedMetrics verbatim.',
          'Prioritize items marked needsRefresh=true (stale >14 days with >5% snapshot price drift) before new slugs.',
          'Only create or edit files under data/curated/comparisons/<slug>.json matching allowedSlugs.',
          'After writing, always run: pnpm run validate && pnpm run check:grok-boundary',
        ];

  const output = {
    meta: {
      lang,
      generatedAt: new Date().toISOString(),
      gpuSnapshotFetchedAt: gpuSnapshot.meta.fetchedAt,
      llmSnapshotFetchedAt: llmSnapshot.meta.fetchedAt,
      totalCandidateCount: enrichedCandidates.length,
      totalCandidatePoolSize: enrichedCandidates.length,
      categoryCounts,
      curatedCount: curatedOrders.length,
      staleRefreshCount,
      totalPendingAvailable: allPendingOrders.length,
      pendingInThisBatch: selectedPending.length,
      pendingLimitApplied: pendingLimit,
      allowedSlugs: enrichedCandidates.map((w) => w.slug),
      rulesForGrok,
    },
    workOrders,
  };

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(output, null, 2) + '\n', 'utf8');
  const tag = lang === 'en' ? 'grok:prepare-comparisons-en' : 'grok:prepare-comparisons';
  console.log(
    `[${tag}] Pool=${enrichedCandidates.length} | Curated=${curatedOrders.length} | StaleRefresh=${staleRefreshCount} | Pending in inbox=${selectedPending.length}/${allPendingOrders.length} -> ${path.relative(rootDir, outPath)}`,
  );
  return output;
}

export function parsePendingLimit(argv, fallbackLimit = DEFAULT_PENDING_LIMIT) {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--pending-limit' && argv[i + 1]) {
      if (argv[i + 1] === 'all') return null;
      const n = Number.parseInt(argv[i + 1], 10);
      if (Number.isFinite(n) && n > 0) return n;
    }
    if (argv[i].startsWith('--pending-limit=')) {
      const raw = argv[i].split('=')[1];
      if (raw === 'all') return null;
      const n = Number.parseInt(raw, 10);
      if (Number.isFinite(n) && n > 0) return n;
    }
  }
  return fallbackLimit;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  try {
    const pendingLimit = parsePendingLimit(process.argv.slice(2));
    prepareGrokComparisons(ROOT_DIR, { pendingLimit });
  } catch (err) {
    console.error(`[grok:prepare-comparisons] Fatal error: ${err.message}`);
    process.exit(1);
  }
}
