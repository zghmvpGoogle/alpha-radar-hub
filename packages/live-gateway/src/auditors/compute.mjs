/**
 * Compute Advisor (`packages/live-gateway/src/auditors/compute.mjs`).
 *
 * Deterministic VRAM estimation, multi-cloud GPU matching, LLM API monthly spend
 * calculation, and self-host vs API breakeven analysis driven directly by
 * `data/snapshots/gpu-pricing.json`, `data/snapshots/llm-pricing.json`, and
 * `config/monetization.json`.
 */

import { buildOutboundUrl } from '../config-loader.mjs';

const BYTES_PER_PARAM = {
  FP16: 2.0,
  INT8: 1.05,
  INT4: 0.58,
};

function round2(n) {
  return Math.round(n * 100) / 100;
}

export function estimateKvBytesPerToken(paramsBillions, quantization) {
  const kvPrecisionFactor = quantization === 'INT4' ? 0.55 : quantization === 'INT8' ? 0.75 : 1.0;
  let baseFp16BytesPerToken;
  if (paramsBillions <= 8) baseFp16BytesPerToken = 131_072;
  else if (paramsBillions <= 16) baseFp16BytesPerToken = 196_608;
  else if (paramsBillions <= 36) baseFp16BytesPerToken = 262_144;
  else if (paramsBillions <= 80) baseFp16BytesPerToken = 327_680;
  else baseFp16BytesPerToken = 143_360;
  return baseFp16BytesPerToken * kvPrecisionFactor;
}

export function estimateVram({ paramsBillions, quantization = 'INT4', contextLength = 8192, concurrency = 4 }) {
  const params = Math.max(1, Number(paramsBillions) || 7);
  const ctx = Math.max(512, Number(contextLength) || 8192);
  const conc = Math.max(1, Number(concurrency) || 1);
  const quant = BYTES_PER_PARAM[quantization] ? quantization : 'INT4';

  const weightsGb = params * BYTES_PER_PARAM[quant];
  const kvBytes = estimateKvBytesPerToken(params, quant) * ctx * conc;
  const kvCacheGb = kvBytes / 1_000_000_000;
  const overheadGb = Math.max(1.5, weightsGb * 0.08 + kvCacheGb * 0.12);
  const totalVramGb = weightsGb + kvCacheGb + overheadGb;

  return {
    weightsGb: round2(weightsGb),
    kvCacheGb: round2(kvCacheGb),
    overheadGb: round2(overheadGb),
    totalVramGb: round2(totalVramGb),
  };
}

export function adviseCompute(input, { gpuSnapshot, llmSnapshot, monetizationConfig }) {
  const paramsBillions = Math.max(1, Number(input.paramsBillions));
  const quantization = ['FP16', 'INT8', 'INT4'].includes(input.quantization)
    ? input.quantization
    : 'INT4';
  const contextLength = Math.max(512, Number(input.contextLength ?? 8192));
  const concurrency = Math.max(1, Number(input.concurrency ?? 4));
  const dailyTokensMillions = Math.max(0.1, Number(input.dailyTokensMillions ?? 10));
  const inputShare = Math.min(0.95, Math.max(0.05, Number(input.inputOutputRatio ?? 0.75)));
  const outputShare = 1 - inputShare;
  const preferredPricing = ['all', 'on-demand', 'spot'].includes(input.preferredPricing)
    ? input.preferredPricing
    : 'on-demand';

  const vram = estimateVram({ paramsBillions, quantization, contextLength, concurrency });

  const allOffers = gpuSnapshot?.offers || [];
  const filteredOffers =
    preferredPricing === 'all'
      ? allOffers
      : allOffers.filter((o) => o.pricingType === preferredPricing);
  const usableOffers = filteredOffers.length > 0 ? filteredOffers : allOffers;

  const allowedCounts = [1, 2, 4, 8, 16];
  const gpuMatches = [];
  for (const offer of usableOffers) {
    if (!offer.vramGb || !offer.hourlyPriceUsd) continue;
    const gpuCount = allowedCounts.find((c) => c * offer.vramGb >= vram.totalVramGb);
    if (!gpuCount) continue;
    if (vram.totalVramGb > 160 && offer.vramGb < 48) continue;

    const hourlyCostUsd = round2(offer.hourlyPriceUsd * gpuCount);
    const monthlyCostUsd = round2(hourlyCostUsd * 730);
    gpuMatches.push({
      id: offer.id,
      gpuModel: offer.gpuModel,
      gpuCount,
      totalVramGb: offer.vramGb * gpuCount,
      provider: offer.provider,
      providerName: offer.providerName,
      pricingType: offer.pricingType,
      region: offer.region,
      hourlyCostUsd,
      monthlyCostUsd,
      outboundUrl: buildOutboundUrl(offer.provider, offer.providerUrl, monetizationConfig),
    });
  }

  gpuMatches.sort((a, b) => a.monthlyCostUsd - b.monthlyCostUsd);
  const dedupGpuOptions = [];
  const seenGpuKey = new Set();
  for (const item of gpuMatches) {
    const key = `${item.provider}:${item.gpuModel}:${item.gpuCount}:${item.pricingType}`;
    if (seenGpuKey.has(key)) continue;
    seenGpuKey.add(key);
    dedupGpuOptions.push(item);
    if (dedupGpuOptions.length >= 5) break;
  }

  const allModels = llmSnapshot?.models || [];
  const comparableModels = allModels.filter((m) => {
    if (paramsBillions >= 400) return m.tier === 'frontier' || m.tier === 'open-weights';
    if (paramsBillions >= 60) return m.tier === 'open-weights' || m.tier === 'balanced' || m.tier === 'budget';
    return true;
  });
  const candidateModels = comparableModels.length > 0 ? comparableModels : allModels;

  const monthlyTokensMillions = round2(dailyTokensMillions * 30);
  const llmOptions = candidateModels
    .map((m) => {
      const blendedPer1M = m.inputPer1M * inputShare + m.outputPer1M * outputShare;
      const monthlyCostUsd = round2(blendedPer1M * monthlyTokensMillions);
      return {
        id: m.id,
        name: m.name,
        provider: m.provider,
        providerName: m.providerName,
        tier: m.tier,
        inputPer1M: m.inputPer1M,
        outputPer1M: m.outputPer1M,
        blendedPer1M: round2(blendedPer1M),
        estimatedMonthlyCostUsd: monthlyCostUsd,
        outboundUrl: buildOutboundUrl(m.provider, m.providerUrl, monetizationConfig),
      };
    })
    .filter((m) => m.blendedPer1M > 0)
    .sort((a, b) => a.estimatedMonthlyCostUsd - b.estimatedMonthlyCostUsd)
    .slice(0, 5);

  const cheapestGpu = dedupGpuOptions[0] || null;
  const cheapestApi = llmOptions[0] || null;

  let breakevenMonthlyMillionsTokens = null;
  let breakevenDailyMillionsTokens = null;
  let recommendation = 'insufficient-data';
  let savingsMonthlyUsd = 0;

  if (cheapestGpu && cheapestApi && cheapestApi.blendedPer1M > 0) {
    breakevenMonthlyMillionsTokens = round2(cheapestGpu.monthlyCostUsd / cheapestApi.blendedPer1M);
    breakevenDailyMillionsTokens = round2(breakevenMonthlyMillionsTokens / 30);
    if (cheapestGpu.monthlyCostUsd < cheapestApi.estimatedMonthlyCostUsd) {
      recommendation = 'self-host-gpu';
      savingsMonthlyUsd = round2(cheapestApi.estimatedMonthlyCostUsd - cheapestGpu.monthlyCostUsd);
    } else {
      recommendation = 'use-llm-api';
      savingsMonthlyUsd = round2(cheapestGpu.monthlyCostUsd - cheapestApi.estimatedMonthlyCostUsd);
    }
  }

  return {
    input: {
      paramsBillions,
      quantization,
      contextLength,
      concurrency,
      dailyTokensMillions,
      monthlyTokensMillions,
      inputOutputRatio: inputShare,
      preferredPricing,
    },
    vram,
    cheapestGpu,
    cheapestApi,
    breakeven: {
      breakevenDailyMillionsTokens,
      breakevenMonthlyMillionsTokens,
      recommendation,
      estimatedMonthlySavingsUsd: savingsMonthlyUsd,
    },
    topGpuOptions: dedupGpuOptions,
    topLlmOptions: llmOptions,
    snapshotMeta: {
      gpuFetchedAt: gpuSnapshot?.meta?.fetchedAt || '',
      llmFetchedAt: llmSnapshot?.meta?.fetchedAt || '',
    },
  };
}
