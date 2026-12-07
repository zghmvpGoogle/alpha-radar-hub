export type QuantizationKey = 'FP16' | 'INT8' | 'INT4';

export interface VramEstimateInput {
  paramsBillions: number;
  quantization: QuantizationKey;
  contextLength: number;
  concurrency: number;
}

export interface VramEstimateResult {
  weightsGb: number;
  kvCacheGb: number;
  overheadGb: number;
  totalVramGb: number;
}

export interface GpuOffer {
  id: string;
  gpuModel: string;
  vramGb: number;
  provider: string;
  providerName: string;
  pricingType: 'on-demand' | 'spot';
  hourlyPriceUsd: number;
  monthlyPriceUsd: number;
  region: string;
  vcpus: number;
  ramGb: number;
  instanceName: string;
  dataSource: 'gpuhunt_live' | 'fallback_seed';
  providerUrl: string;
}

export interface LlmModelPrice {
  id: string;
  name: string;
  provider: string;
  providerName: string;
  tier: 'frontier' | 'balanced' | 'budget' | 'open-weights';
  inputPer1M: number;
  outputPer1M: number;
  cacheReadPer1M: number | null;
  contextWindow: number;
  maxOutputTokens: number;
  modalities: string[];
  sourceModelKey: string;
  providerUrl: string;
}

export interface LlmBillInput {
  dailyRequests: number;
  avgInputTokens: number;
  avgOutputTokens: number;
  cacheHitRate: number; // 0..1
}

export interface LlmBillResult {
  dailyCostUsd: number;
  monthlyCostUsd: number;
  costPer1kRequestsUsd: number;
  effectiveInputPer1M: number;
}

export interface GpuDeploymentRecommendation {
  offer: GpuOffer;
  gpuCount: number;
  totalVramGb: number;
  hourlyCostUsd: number;
  monthlyCostUsd: number;
}

export interface BreakevenResult {
  vram: VramEstimateResult;
  gpuRecommendation: GpuDeploymentRecommendation | null;
  cheapestApi: LlmModelPrice | null;
  blendedApiPer1M: number;
  breakevenDailyMillionsTokens: number | null;
  breakevenMonthlyMillionsTokens: number | null;
  breakevenDailyRequests: number | null;
}

const BYTES_PER_PARAM: Record<QuantizationKey, number> = {
  FP16: 2.0,
  INT8: 1.05,
  INT4: 0.58,
};

// Typical GQA KV-cache bytes per token per layer-equivalent for standard LLM sizes
// Based on realistic llama-3/qwen-2.5/deepseek MLA/GQA architectures:
// ~7B: ~131 KB/tok (FP16), 14B: ~196 KB/tok, 32B: ~262 KB/tok, 70B: ~327 KB/tok, 671B (MLA/MoE): ~70 KB/tok compressed / ~420 KB standard
export function estimateKvBytesPerToken(paramsBillions: number, quantization: QuantizationKey): number {
  const kvPrecisionFactor = quantization === 'INT4' ? 0.55 : quantization === 'INT8' ? 0.75 : 1.0;
  let baseFp16BytesPerToken: number;
  if (paramsBillions <= 8) {
    baseFp16BytesPerToken = 131_072; // 128 KiB/token
  } else if (paramsBillions <= 16) {
    baseFp16BytesPerToken = 196_608; // 192 KiB/token
  } else if (paramsBillions <= 36) {
    baseFp16BytesPerToken = 262_144; // 256 KiB/token
  } else if (paramsBillions <= 80) {
    baseFp16BytesPerToken = 327_680; // 320 KiB/token
  } else {
    // 671B DeepSeek-V3/R1 uses MLA (Multi-head Latent Attention) which drastically reduces KV cache vs dense 405B
    baseFp16BytesPerToken = 143_360; // ~140 KiB/token effective with MLA + workspace
  }
  return baseFp16BytesPerToken * kvPrecisionFactor;
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function estimateVram(input: VramEstimateInput): VramEstimateResult {
  const params = Math.max(1, input.paramsBillions);
  const ctx = Math.max(512, input.contextLength);
  const conc = Math.max(1, input.concurrency);

  const bytesPerParam = BYTES_PER_PARAM[input.quantization] ?? 1.0;
  // 1B params * bytes / (1024^3) * 1e9 ≈ params * bytes * 0.9313 GiB -> use decimal GB (params * bytes)
  const weightsGb = params * bytesPerParam;
  const kvBytes = estimateKvBytesPerToken(params, input.quantization) * ctx * conc;
  const kvCacheGb = kvBytes / 1_000_000_000;
  // CUDA context, activation buffers, paged-attention fragmentation (~10% + 1.5GB floor)
  const overheadGb = Math.max(1.5, weightsGb * 0.08 + kvCacheGb * 0.12);
  const totalVramGb = weightsGb + kvCacheGb + overheadGb;

  return {
    weightsGb: round2(weightsGb),
    kvCacheGb: round2(kvCacheGb),
    overheadGb: round2(overheadGb),
    totalVramGb: round2(totalVramGb),
  };
}

export function calculateLlmBill(model: LlmModelPrice, input: LlmBillInput): LlmBillResult {
  const dailyReqs = Math.max(0, input.dailyRequests);
  const avgIn = Math.max(0, input.avgInputTokens);
  const avgOut = Math.max(0, input.avgOutputTokens);
  const hitRate = Math.min(1, Math.max(0, input.cacheHitRate));

  const cachePrice =
    model.cacheReadPer1M !== null && model.cacheReadPer1M !== undefined
      ? model.cacheReadPer1M
      : model.inputPer1M;

  const effectiveInputPer1M = model.inputPer1M * (1 - hitRate) + cachePrice * hitRate;
  const inputCostPerReq = (avgIn / 1_000_000) * effectiveInputPer1M;
  const outputCostPerReq = (avgOut / 1_000_000) * model.outputPer1M;
  const costPerReq = inputCostPerReq + outputCostPerReq;

  const dailyCostUsd = costPerReq * dailyReqs;
  const monthlyCostUsd = dailyCostUsd * 30;
  const costPer1kRequestsUsd = costPerReq * 1000;

  return {
    dailyCostUsd: round2(dailyCostUsd),
    monthlyCostUsd: round2(monthlyCostUsd),
    costPer1kRequestsUsd: Math.round(costPer1kRequestsUsd * 10000) / 10000,
    effectiveInputPer1M: Math.round(effectiveInputPer1M * 10000) / 10000,
  };
}

export function findCheapestGpuForVram(
  requiredVramGb: number,
  offers: GpuOffer[],
  preferredPricing: 'all' | 'on-demand' | 'spot' = 'on-demand',
): GpuDeploymentRecommendation | null {
  const pool = offers.filter((o) =>
    preferredPricing === 'all' ? true : o.pricingType === preferredPricing,
  );
  const usable = pool.length > 0 ? pool : offers;
  if (usable.length === 0) return null;

  let best: GpuDeploymentRecommendation | null = null;
  const allowedCounts = [1, 2, 4, 8, 16];

  for (const offer of usable) {
    if (offer.vramGb <= 0 || offer.hourlyPriceUsd <= 0) continue;
    const neededCount = allowedCounts.find((c) => c * offer.vramGb >= requiredVramGb);
    if (!neededCount) continue;

    // Avoid recommending 8x consumer 24GB cards for 671B when data-center 80GB/141GB GPUs fit cleanly
    if (requiredVramGb > 160 && offer.vramGb < 48) continue;

    const hourlyCostUsd = round2(offer.hourlyPriceUsd * neededCount);
    const monthlyCostUsd = round2(hourlyCostUsd * 730);

    if (!best || monthlyCostUsd < best.monthlyCostUsd) {
      best = {
        offer,
        gpuCount: neededCount,
        totalVramGb: offer.vramGb * neededCount,
        hourlyCostUsd,
        monthlyCostUsd,
      };
    }
  }

  return best;
}

export function calculateBreakeven(
  input: VramEstimateInput,
  offers: GpuOffer[],
  models: LlmModelPrice[],
  options: {
    preferredPricing?: 'all' | 'on-demand' | 'spot';
    inputOutputRatio?: number; // share of input tokens, default 0.75 (3:1 in:out)
    avgTokensPerRequest?: number; // default 2000
  } = {},
): BreakevenResult {
  const vram = estimateVram(input);
  const gpuRecommendation = findCheapestGpuForVram(
    vram.totalVramGb,
    offers,
    options.preferredPricing ?? 'on-demand',
  );

  const inputShare = options.inputOutputRatio ?? 0.75;
  const outputShare = 1 - inputShare;
  const avgTokensPerRequest = options.avgTokensPerRequest ?? 2000;

  // Match comparable tier based on parameter size
  const comparablePool = models.filter((m) => {
    if (input.paramsBillions >= 400) return m.tier === 'frontier' || m.tier === 'open-weights';
    if (input.paramsBillions >= 60) return m.tier === 'open-weights' || m.tier === 'balanced' || m.tier === 'budget';
    return true;
  });
  const candidateModels = comparablePool.length > 0 ? comparablePool : models;

  let cheapestApi: LlmModelPrice | null = null;
  let blendedApiPer1M = Infinity;

  for (const m of candidateModels) {
    const blended = m.inputPer1M * inputShare + m.outputPer1M * outputShare;
    if (blended > 0 && blended < blendedApiPer1M) {
      blendedApiPer1M = blended;
      cheapestApi = m;
    }
  }

  if (!gpuRecommendation || !cheapestApi || !Number.isFinite(blendedApiPer1M)) {
    return {
      vram,
      gpuRecommendation,
      cheapestApi,
      blendedApiPer1M: Number.isFinite(blendedApiPer1M) ? round2(blendedApiPer1M) : 0,
      breakevenDailyMillionsTokens: null,
      breakevenMonthlyMillionsTokens: null,
      breakevenDailyRequests: null,
    };
  }

  const breakevenMonthlyMillionsTokens = round2(gpuRecommendation.monthlyCostUsd / blendedApiPer1M);
  const breakevenDailyMillionsTokens = round2(breakevenMonthlyMillionsTokens / 30);
  const breakevenDailyRequests = Math.round(
    (breakevenDailyMillionsTokens * 1_000_000) / avgTokensPerRequest,
  );

  return {
    vram,
    gpuRecommendation,
    cheapestApi,
    blendedApiPer1M: round2(blendedApiPer1M),
    breakevenDailyMillionsTokens,
    breakevenMonthlyMillionsTokens,
    breakevenDailyRequests,
  };
}
