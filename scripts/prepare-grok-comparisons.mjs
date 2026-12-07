#!/usr/bin/env node
/**
 * Deterministic comparison work-order generator for Grok (`pnpm run grok:prepare-comparisons`).
 *
 * Reads verified snapshots (`data/snapshots/gpu-pricing.json` & `data/snapshots/llm-pricing.json`),
 * computes exact numerical comparison metrics in Node.js (ZERO LLM math) across 25+ unique
 * GPU×GPU, LLM×LLM, and self-host-vs-API combinations, and writes structured tickets to
 * `data/inbox/pending-comparisons.json`.
 *
 * Options:
 *   --pending-limit <N>  Include at most N uncovered `pending` tickets (e.g. 15 for weekend batch)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function round2(n) {
  return Math.round(n * 100) / 100;
}

function readJson(filePath) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Missing required snapshot file: ${filePath}. Run "pnpm run fetch:pricing" first.`);
  }
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function findCheapestGpu(offers, gpuModel, pricingType = null) {
  const matches = offers.filter(
    (o) => o.gpuModel === gpuModel && (pricingType ? o.pricingType === pricingType : true),
  );
  if (matches.length === 0) return null;
  matches.sort((a, b) => a.hourlyPriceUsd - b.hourlyPriceUsd);
  return matches[0];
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
    targetTitleHint,
    primaryProviders,
    verifiedMetrics: metrics,
    derivedCalculations: {
      [`${keyA}MonthlyUsd`]: gpuA.monthlyPriceUsd,
      [`${keyB}MonthlyUsd`]: gpuB.monthlyPriceUsd,
      costRatioBToA: round2(gpuB.hourlyPriceUsd / Math.max(0.01, gpuA.hourlyPriceUsd)),
      [`${keyA}UsdPerGbHour`]: round2(gpuA.hourlyPriceUsd / Math.max(1, gpuA.vramGb)),
      [`${keyB}UsdPerGbHour`]: round2(gpuB.hourlyPriceUsd / Math.max(1, gpuB.vramGb)),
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
  existingSlugs,
}) {
  if (!gpu || !apiModel) return null;
  const blendedApi = round2(apiModel.inputPer1M * 0.75 + apiModel.outputPer1M * 0.25);
  const breakevenMonthlyMTokens = round2(gpu.monthlyPriceUsd / Math.max(0.01, blendedApi));
  const breakevenDailyMTokens = round2(breakevenMonthlyMTokens / 30);

  const primaryProviders = Array.from(new Set([gpu.provider, apiModel.provider]));
  if (primaryProviders.length < 2) {
    primaryProviders.push('openrouter');
  }

  return {
    slug,
    status: existingSlugs.has(slug) ? 'curated' : 'pending',
    category: 'self-host-vs-api',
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
      vramRequirementGb,
      blendedApiPer1M: blendedApi,
      breakevenMonthlyMillionsTokens: breakevenMonthlyMTokens,
      breakevenDailyMillionsTokens: breakevenDailyMTokens,
    },
  };
}

export function buildComparisonCandidatePool(gpuSnapshot, llmSnapshot, existingSlugs = new Set()) {
  const offers = gpuSnapshot?.offers || [];
  const models = llmSnapshot?.models || [];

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
    // === Core Stage 1 Slugs (keep slugs identical) ===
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
    }),
    selfHostVsApiOrder({
      slug: 'self-hosted-70b-gpu-vs-llm-api-breakeven',
      targetTitleHint: '70B 大模型自建 GPU 推理 vs 商用 API 回本阈值测算',
      gpu: a10080Od,
      apiModel: llama70bTogether || llama70bFireworks,
      gpuKey: 'a100_80gb',
      apiKey: 'llama70b',
      vramRequirementGb: 46.8,
      existingSlugs,
    }),

    // === GPU × GPU Long-Tail Pool ===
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
    }),

    // === LLM × LLM Long-Tail Pool ===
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
    }),

    // === Self-Host vs API Breakeven Pool ===
    selfHostVsApiOrder({
      slug: 'self-hosted-rtx-4090-vs-deepseek-v3-api-breakeven',
      targetTitleHint: '单卡 RTX 4090 自建 14B/32B 量化推理 vs DeepSeek V3 API 回本测算',
      gpu: rtx4090Od,
      apiModel: deepseekV3,
      gpuKey: 'rtx4090',
      apiKey: 'deepseek_v3',
      vramRequirementGb: 19.6,
      existingSlugs,
    }),
    selfHostVsApiOrder({
      slug: 'self-hosted-l40s-vs-qwen-72b-api-breakeven',
      targetTitleHint: '单卡 L40S 48GB 自建量化模型 vs Qwen 2.5 72B 商用 API 回本阈值',
      gpu: l40sOd,
      apiModel: qwen72bTogether,
      gpuKey: 'l40s',
      apiKey: 'qwen72b',
      vramRequirementGb: 42.5,
      existingSlugs,
    }),
    selfHostVsApiOrder({
      slug: 'self-hosted-h100-vs-claude-sonnet-api-breakeven',
      targetTitleHint: '单卡 H100 80GB 私有化部署 vs Claude Sonnet 4.6 API 月度回本测算',
      gpu: h100Od,
      apiModel: claudeSonnet,
      gpuKey: 'h100',
      apiKey: 'claude_sonnet',
      vramRequirementGb: 68.0,
      existingSlugs,
    }),
    selfHostVsApiOrder({
      slug: 'self-hosted-a100-40gb-vs-gpt-4-1-mini-breakeven',
      targetTitleHint: '单卡 A100 40GB 自建开源模型 vs GPT-4.1 mini API 盈亏平衡点测算',
      gpu: a10040Od,
      apiModel: gpt41Mini,
      gpuKey: 'a100_40gb',
      apiKey: 'gpt41_mini',
      vramRequirementGb: 32.0,
      existingSlugs,
    }),
    selfHostVsApiOrder({
      slug: 'self-hosted-h200-141gb-vs-deepseek-r1-api-breakeven',
      targetTitleHint: '单卡 H200 141GB 高吞吐私有化 vs DeepSeek R1 推理 API 回本测算',
      gpu: h200Od,
      apiModel: deepseekR1,
      gpuKey: 'h200',
      apiKey: 'deepseek_r1',
      vramRequirementGb: 118.0,
      existingSlugs,
    }),
  ].filter(Boolean);

  // Deduplicate strictly by slug
  const unique = [];
  const seen = new Set();
  for (const item of candidates) {
    if (!seen.has(item.slug)) {
      seen.add(item.slug);
      unique.push(item);
    }
  }
  return unique;
}

export function prepareGrokComparisons(rootDir = ROOT_DIR, options = {}) {
  const gpuSnapshotPath = path.join(rootDir, 'data', 'snapshots', 'gpu-pricing.json');
  const llmSnapshotPath = path.join(rootDir, 'data', 'snapshots', 'llm-pricing.json');
  const curatedDir = path.join(rootDir, 'data', 'curated', 'comparisons');
  const outPath = path.join(rootDir, 'data', 'inbox', 'pending-comparisons.json');

  const gpuSnapshot = readJson(gpuSnapshotPath);
  const llmSnapshot = readJson(llmSnapshotPath);

  const existingSlugs = new Set();
  if (fs.existsSync(curatedDir)) {
    for (const file of fs.readdirSync(curatedDir)) {
      if (file.endsWith('.json')) {
        existingSlugs.add(file.replace(/\.json$/, ''));
      }
    }
  }

  const allCandidates = buildComparisonCandidatePool(gpuSnapshot, llmSnapshot, existingSlugs);
  const curatedOrders = allCandidates.filter((w) => w.status === 'curated');
  const allPendingOrders = allCandidates.filter((w) => w.status === 'pending');

  const pendingLimit =
    typeof options.pendingLimit === 'number' && options.pendingLimit > 0
      ? options.pendingLimit
      : null;

  const selectedPending = pendingLimit ? allPendingOrders.slice(0, pendingLimit) : allPendingOrders;
  const workOrders = [...curatedOrders, ...selectedPending];

  const output = {
    meta: {
      generatedAt: new Date().toISOString(),
      gpuSnapshotFetchedAt: gpuSnapshot.meta.fetchedAt,
      llmSnapshotFetchedAt: llmSnapshot.meta.fetchedAt,
      totalCandidatePoolSize: allCandidates.length,
      curatedCount: curatedOrders.length,
      totalPendingAvailable: allPendingOrders.length,
      pendingInThisBatch: selectedPending.length,
      pendingLimitApplied: pendingLimit,
      allowedSlugs: allCandidates.map((w) => w.slug),
      rulesForGrok: [
        'NEVER calculate or invent prices manually. Copy every value in verifiedMetrics verbatim.',
        'Only create or edit files under data/curated/comparisons/<slug>.json matching allowedSlugs.',
        'After writing, always run: pnpm run validate && pnpm run check:grok-boundary',
      ],
    },
    workOrders,
  };

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(output, null, 2) + '\n', 'utf8');
  console.log(
    `[grok:prepare-comparisons] Pool=${allCandidates.length} | Curated=${curatedOrders.length} | Pending in inbox=${selectedPending.length}/${allPendingOrders.length} -> ${path.relative(rootDir, outPath)}`,
  );
  return output;
}

function parsePendingLimit(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--pending-limit' && argv[i + 1]) {
      const n = Number.parseInt(argv[i + 1], 10);
      if (Number.isFinite(n) && n > 0) return n;
    }
  }
  return null;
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
