#!/usr/bin/env node
/**
 * Deterministic comparison work-order generator for Grok (`pnpm run grok:prepare-comparisons`).
 *
 * Reads verified snapshots (`data/snapshots/gpu-pricing.json` & `data/snapshots/llm-pricing.json`),
 * computes exact numerical comparison metrics in Node.js (ZERO LLM math), and writes structured
 * tickets to `data/inbox/pending-comparisons.json`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const GPU_SNAPSHOT_PATH = path.join(ROOT_DIR, 'data', 'snapshots', 'gpu-pricing.json');
const LLM_SNAPSHOT_PATH = path.join(ROOT_DIR, 'data', 'snapshots', 'llm-pricing.json');
const CURATED_DIR = path.join(ROOT_DIR, 'data', 'curated', 'comparisons');
const OUT_PATH = path.join(ROOT_DIR, 'data', 'inbox', 'pending-comparisons.json');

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

function main() {
  const gpuSnapshot = readJson(GPU_SNAPSHOT_PATH);
  const llmSnapshot = readJson(LLM_SNAPSHOT_PATH);

  const existingSlugs = new Set();
  if (fs.existsSync(CURATED_DIR)) {
    for (const file of fs.readdirSync(CURATED_DIR)) {
      if (file.endsWith('.json')) {
        existingSlugs.add(file.replace(/\.json$/, ''));
      }
    }
  }

  const offers = gpuSnapshot.offers;
  const models = llmSnapshot.models;

  const rtx4090Od = findCheapestGpu(offers, 'RTX 4090', 'on-demand');
  const rtx4090Spot = findCheapestGpu(offers, 'RTX 4090', 'spot');
  const rtx3090Od = findCheapestGpu(offers, 'RTX 3090', 'on-demand');
  const l40sOd = findCheapestGpu(offers, 'L40S', 'on-demand');
  const a10080Od = findCheapestGpu(offers, 'A100 80GB', 'on-demand');
  const a10080Spot = findCheapestGpu(offers, 'A100 80GB', 'spot');
  const h100Od = findCheapestGpu(offers, 'H100 80GB', 'on-demand');
  const h100Spot = findCheapestGpu(offers, 'H100 80GB', 'spot');
  const h200Od = findCheapestGpu(offers, 'H200 141GB', 'on-demand');

  const gpt4o = findLlm(models, 'gpt-4o') || models[models.length - 1];
  const gpt4oMini = findLlm(models, 'gpt-4o-mini') || models[0];
  const claudeSonnet =
    findLlm(models, 'claude-sonnet-4-6') ||
    findLlm(models, 'claude-sonnet-4') ||
    findLlm(models, 'claude-3-7-sonnet') ||
    gpt4o;
  const deepseekV3 = findLlm(models, 'deepseek-chat') || models[0];
  const deepseekR1 = findLlm(models, 'deepseek-reasoner') || deepseekV3;
  const geminiFlash = findLlm(models, 'gemini-2.5-flash') || findLlm(models, 'gemini-2.0-flash') || gpt4oMini;
  const llama70b = findLlm(models, 'llama-3-3-70b-together') || findLlm(models, 'llama-3-3-70b-groq') || deepseekV3;

  const workOrders = [];

  if (rtx4090Od && a10080Od) {
    const monthlyRatio = round2(a10080Od.monthlyPriceUsd / rtx4090Od.monthlyPriceUsd);
    const vramCost4090 = round2(rtx4090Od.hourlyPriceUsd / rtx4090Od.vramGb);
    const vramCostA100 = round2(a10080Od.hourlyPriceUsd / a10080Od.vramGb);
    const spotSavings4090Pct = rtx4090Spot
      ? round2(((rtx4090Od.hourlyPriceUsd - rtx4090Spot.hourlyPriceUsd) / rtx4090Od.hourlyPriceUsd) * 100)
      : 0;
    workOrders.push({
      slug: 'rtx-4090-vs-a100-80gb-cloud-pricing',
      status: existingSlugs.has('rtx-4090-vs-a100-80gb-cloud-pricing') ? 'curated' : 'pending',
      category: 'gpu-vs-gpu',
      targetTitleHint: 'RTX 4090 vs A100 80GB 云算力实时价格与性价比深度对比',
      primaryProviders: [rtx4090Od.provider, a10080Od.provider],
      verifiedMetrics: [
        {
          key: 'rtx4090_ondemand_hourly',
          label: 'RTX 4090 最低按需时租',
          value: rtx4090Od.hourlyPriceUsd,
          unit: 'USD/hr',
          snapshotSource: 'gpu',
          snapshotRefId: rtx4090Od.id,
          field: 'hourlyPriceUsd',
        },
        {
          key: 'rtx4090_ondemand_monthly',
          label: 'RTX 4090 按需月成本 (730h)',
          value: rtx4090Od.monthlyPriceUsd,
          unit: 'USD/mo',
          snapshotSource: 'gpu',
          snapshotRefId: rtx4090Od.id,
          field: 'monthlyPriceUsd',
        },
        {
          key: 'a100_80gb_ondemand_hourly',
          label: 'A100 80GB 最低按需时租',
          value: a10080Od.hourlyPriceUsd,
          unit: 'USD/hr',
          snapshotSource: 'gpu',
          snapshotRefId: a10080Od.id,
          field: 'hourlyPriceUsd',
        },
        {
          key: 'a100_80gb_ondemand_monthly',
          label: 'A100 80GB 按需月成本 (730h)',
          value: a10080Od.monthlyPriceUsd,
          unit: 'USD/mo',
          snapshotSource: 'gpu',
          snapshotRefId: a10080Od.id,
          field: 'monthlyPriceUsd',
        },
        ...(rtx4090Spot
          ? [
              {
                key: 'rtx4090_spot_hourly',
                label: 'RTX 4090 最低竞价时租',
                value: rtx4090Spot.hourlyPriceUsd,
                unit: 'USD/hr',
                snapshotSource: 'gpu',
                snapshotRefId: rtx4090Spot.id,
                field: 'hourlyPriceUsd',
              },
            ]
          : []),
        ...(a10080Spot
          ? [
              {
                key: 'a100_80gb_spot_hourly',
                label: 'A100 80GB 最低竞价时租',
                value: a10080Spot.hourlyPriceUsd,
                unit: 'USD/hr',
                snapshotSource: 'gpu',
                snapshotRefId: a10080Spot.id,
                field: 'hourlyPriceUsd',
              },
            ]
          : []),
      ],
      derivedCalculations: {
        a100To4090CostRatio: monthlyRatio,
        rtx4090UsdPerGbHour: vramCost4090,
        a10080GbUsdPerGbHour: vramCostA100,
        rtx4090SpotSavingsPercent: spotSavings4090Pct,
      },
    });
  }

  if (deepseekV3 && gpt4o) {
    const deepseekMonthly10k = monthlyLlmCost(deepseekV3, 10000, 1500, 500, 0.3);
    const gpt4oMonthly10k = monthlyLlmCost(gpt4o, 10000, 1500, 500, 0.3);
    const savingsPct = round2(((gpt4oMonthly10k - deepseekMonthly10k) / gpt4oMonthly10k) * 100);
    workOrders.push({
      slug: 'deepseek-vs-openai-gpt4o-api-cost',
      status: existingSlugs.has('deepseek-vs-openai-gpt4o-api-cost') ? 'curated' : 'pending',
      category: 'llm-vs-llm',
      targetTitleHint: 'DeepSeek V3 vs OpenAI GPT-4o API 月度账单与缓存成本对比',
      primaryProviders: [deepseekV3.provider, gpt4o.provider],
      verifiedMetrics: [
        {
          key: 'deepseek_input_1m',
          label: 'DeepSeek V3 输入单价',
          value: deepseekV3.inputPer1M,
          unit: 'USD/1M',
          snapshotSource: 'llm',
          snapshotRefId: deepseekV3.id,
          field: 'inputPer1M',
        },
        {
          key: 'deepseek_output_1m',
          label: 'DeepSeek V3 输出单价',
          value: deepseekV3.outputPer1M,
          unit: 'USD/1M',
          snapshotSource: 'llm',
          snapshotRefId: deepseekV3.id,
          field: 'outputPer1M',
        },
        {
          key: 'gpt4o_input_1m',
          label: 'GPT-4o 输入单价',
          value: gpt4o.inputPer1M,
          unit: 'USD/1M',
          snapshotSource: 'llm',
          snapshotRefId: gpt4o.id,
          field: 'inputPer1M',
        },
        {
          key: 'gpt4o_output_1m',
          label: 'GPT-4o 输出单价',
          value: gpt4o.outputPer1M,
          unit: 'USD/1M',
          snapshotSource: 'llm',
          snapshotRefId: gpt4o.id,
          field: 'outputPer1M',
        },
      ],
      derivedCalculations: {
        scenario: '10,000 req/day, 1500 in / 500 out tokens, 30% cache hit',
        deepseekMonthlyUsd: deepseekMonthly10k,
        gpt4oMonthlyUsd: gpt4oMonthly10k,
        savingsPercent: savingsPct,
      },
    });
  }

  if (a10080Od && llama70b && deepseekV3) {
    const blendedLlama = round2(llama70b.inputPer1M * 0.75 + llama70b.outputPer1M * 0.25);
    const breakevenMonthlyMTokens = round2(a10080Od.monthlyPriceUsd / blendedLlama);
    const breakevenDailyMTokens = round2(breakevenMonthlyMTokens / 30);
    workOrders.push({
      slug: 'self-hosted-70b-gpu-vs-llm-api-breakeven',
      status: existingSlugs.has('self-hosted-70b-gpu-vs-llm-api-breakeven') ? 'curated' : 'pending',
      category: 'self-host-vs-api',
      targetTitleHint: '70B 大模型自建 GPU 推理 vs 商用 API 回本阈值测算',
      primaryProviders: [a10080Od.provider, llama70b.provider],
      verifiedMetrics: [
        {
          key: 'a100_80gb_monthly',
          label: '1× A100 80GB 按需月成本',
          value: a10080Od.monthlyPriceUsd,
          unit: 'USD/mo',
          snapshotSource: 'gpu',
          snapshotRefId: a10080Od.id,
          field: 'monthlyPriceUsd',
        },
        {
          key: 'a100_80gb_hourly',
          label: '1× A100 80GB 按需时租',
          value: a10080Od.hourlyPriceUsd,
          unit: 'USD/hr',
          snapshotSource: 'gpu',
          snapshotRefId: a10080Od.id,
          field: 'hourlyPriceUsd',
        },
        {
          key: 'llama70b_input_1m',
          label: `${llama70b.name} 输入单价`,
          value: llama70b.inputPer1M,
          unit: 'USD/1M',
          snapshotSource: 'llm',
          snapshotRefId: llama70b.id,
          field: 'inputPer1M',
        },
        {
          key: 'llama70b_output_1m',
          label: `${llama70b.name} 输出单价`,
          value: llama70b.outputPer1M,
          unit: 'USD/1M',
          snapshotSource: 'llm',
          snapshotRefId: llama70b.id,
          field: 'outputPer1M',
        },
      ],
      derivedCalculations: {
        vram70bInt4Gb: 46.8,
        blendedApiPer1M: blendedLlama,
        breakevenMonthlyMillionsTokens: breakevenMonthlyMTokens,
        breakevenDailyMillionsTokens: breakevenDailyMTokens,
      },
    });
  }

  // Additional long-tail pending tickets for Grok batch production
  if (h100Od && h200Od) {
    workOrders.push({
      slug: 'h100-80gb-vs-h200-141gb-cloud-training-cost',
      status: existingSlugs.has('h100-80gb-vs-h200-141gb-cloud-training-cost') ? 'curated' : 'pending',
      category: 'gpu-vs-gpu',
      targetTitleHint: 'H100 80GB vs H200 141GB 旗舰云算力按需价格与显存单价对比',
      primaryProviders: [h100Od.provider, h200Od.provider],
      verifiedMetrics: [
        {
          key: 'h100_ondemand_hourly',
          label: 'H100 80GB 最低按需时租',
          value: h100Od.hourlyPriceUsd,
          unit: 'USD/hr',
          snapshotSource: 'gpu',
          snapshotRefId: h100Od.id,
          field: 'hourlyPriceUsd',
        },
        {
          key: 'h200_ondemand_hourly',
          label: 'H200 141GB 最低按需时租',
          value: h200Od.hourlyPriceUsd,
          unit: 'USD/hr',
          snapshotSource: 'gpu',
          snapshotRefId: h200Od.id,
          field: 'hourlyPriceUsd',
        },
        ...(h100Spot
          ? [
              {
                key: 'h100_spot_hourly',
                label: 'H100 80GB 最低竞价时租',
                value: h100Spot.hourlyPriceUsd,
                unit: 'USD/hr',
                snapshotSource: 'gpu',
                snapshotRefId: h100Spot.id,
                field: 'hourlyPriceUsd',
              },
            ]
          : []),
      ],
      derivedCalculations: {
        h100UsdPerGbHour: round2(h100Od.hourlyPriceUsd / h100Od.vramGb),
        h200UsdPerGbHour: round2(h200Od.hourlyPriceUsd / h200Od.vramGb),
        h200PremiumPercent: round2(
          ((h200Od.hourlyPriceUsd - h100Od.hourlyPriceUsd) / h100Od.hourlyPriceUsd) * 100,
        ),
      },
    });
  }

  if (claudeSonnet && geminiFlash) {
    const claudeMonthly50k = monthlyLlmCost(claudeSonnet, 50000, 2000, 600, 0.4);
    const geminiMonthly50k = monthlyLlmCost(geminiFlash, 50000, 2000, 600, 0.4);
    workOrders.push({
      slug: 'claude-sonnet-vs-gemini-flash-production-bill',
      status: existingSlugs.has('claude-sonnet-vs-gemini-flash-production-bill') ? 'curated' : 'pending',
      category: 'llm-vs-llm',
      targetTitleHint: `${claudeSonnet.name} vs ${geminiFlash.name} 高频生产 API 月度账单测算`,
      primaryProviders: [claudeSonnet.provider, geminiFlash.provider],
      verifiedMetrics: [
        {
          key: 'claude_input_1m',
          label: `${claudeSonnet.name} 输入单价`,
          value: claudeSonnet.inputPer1M,
          unit: 'USD/1M',
          snapshotSource: 'llm',
          snapshotRefId: claudeSonnet.id,
          field: 'inputPer1M',
        },
        {
          key: 'claude_output_1m',
          label: `${claudeSonnet.name} 输出单价`,
          value: claudeSonnet.outputPer1M,
          unit: 'USD/1M',
          snapshotSource: 'llm',
          snapshotRefId: claudeSonnet.id,
          field: 'outputPer1M',
        },
        {
          key: 'gemini_input_1m',
          label: `${geminiFlash.name} 输入单价`,
          value: geminiFlash.inputPer1M,
          unit: 'USD/1M',
          snapshotSource: 'llm',
          snapshotRefId: geminiFlash.id,
          field: 'inputPer1M',
        },
        {
          key: 'gemini_output_1m',
          label: `${geminiFlash.name} 输出单价`,
          value: geminiFlash.outputPer1M,
          unit: 'USD/1M',
          snapshotSource: 'llm',
          snapshotRefId: geminiFlash.id,
          field: 'outputPer1M',
        },
      ],
      derivedCalculations: {
        scenario: '50,000 req/day, 2000 in / 600 out tokens, 40% cache hit',
        claudeMonthlyUsd: claudeMonthly50k,
        geminiMonthlyUsd: geminiMonthly50k,
        savingsPercent: round2(((claudeMonthly50k - geminiMonthly50k) / claudeMonthly50k) * 100),
      },
    });
  }

  if (rtx3090Od && l40sOd) {
    workOrders.push({
      slug: 'rtx-3090-vs-l40s-inference-budget-guide',
      status: existingSlugs.has('rtx-3090-vs-l40s-inference-budget-guide') ? 'curated' : 'pending',
      category: 'gpu-vs-gpu',
      targetTitleHint: 'RTX 3090 24GB vs L40S 48GB 中小模型推理与微调成本对比',
      primaryProviders: [rtx3090Od.provider, l40sOd.provider],
      verifiedMetrics: [
        {
          key: 'rtx3090_ondemand_hourly',
          label: 'RTX 3090 最低按需时租',
          value: rtx3090Od.hourlyPriceUsd,
          unit: 'USD/hr',
          snapshotSource: 'gpu',
          snapshotRefId: rtx3090Od.id,
          field: 'hourlyPriceUsd',
        },
        {
          key: 'l40s_ondemand_hourly',
          label: 'L40S 48GB 最低按需时租',
          value: l40sOd.hourlyPriceUsd,
          unit: 'USD/hr',
          snapshotSource: 'gpu',
          snapshotRefId: l40sOd.id,
          field: 'hourlyPriceUsd',
        },
      ],
      derivedCalculations: {
        rtx3090MonthlyUsd: rtx3090Od.monthlyPriceUsd,
        l40sMonthlyUsd: l40sOd.monthlyPriceUsd,
        l40sTo3090Ratio: round2(l40sOd.hourlyPriceUsd / rtx3090Od.hourlyPriceUsd),
      },
    });
  }

  const output = {
    meta: {
      generatedAt: new Date().toISOString(),
      gpuSnapshotFetchedAt: gpuSnapshot.meta.fetchedAt,
      llmSnapshotFetchedAt: llmSnapshot.meta.fetchedAt,
      allowedSlugs: workOrders.map((w) => w.slug),
      rulesForGrok: [
        'NEVER calculate or invent prices manually. Copy every value in verifiedMetrics verbatim.',
        'Only create or edit files under data/curated/comparisons/<slug>.json matching allowedSlugs.',
        'After writing, always run: pnpm run validate && pnpm run check:grok-boundary',
      ],
    },
    workOrders,
  };

  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, JSON.stringify(output, null, 2) + '\n', 'utf8');
  console.log(
    `[grok:prepare-comparisons] Generated ${workOrders.length} comparison work orders (${workOrders.filter((w) => w.status === 'pending').length} pending) -> ${path.relative(ROOT_DIR, OUT_PATH)}`,
  );
}

main();
