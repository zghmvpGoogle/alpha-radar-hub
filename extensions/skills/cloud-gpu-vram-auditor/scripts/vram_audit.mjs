#!/usr/bin/env node
/**
 * Zero-dependency Cloud GPU & LLM VRAM Auditor CLI.
 * Compatible with Antigravity, Claude Code, Cursor, and SkillPay agent runtimes.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);

export const BYTES_PER_PARAM = {
  FP16: 2.0,
  INT8: 1.05,
  INT4: 0.58,
};

export const REFERENCE_GPU_CATALOG = [
  { id: 'rtx-4090-od', gpuModel: 'RTX 4090', vramGb: 24, pricingType: 'on-demand', hourlyUsd: 0.38, provider: 'TensorDock / RunPod' },
  { id: 'rtx-4090-spot', gpuModel: 'RTX 4090', vramGb: 24, pricingType: 'spot', hourlyUsd: 0.24, provider: 'Vast.ai' },
  { id: 'l40s-od', gpuModel: 'L40S', vramGb: 48, pricingType: 'on-demand', hourlyUsd: 0.86, provider: 'RunPod / Vast.ai' },
  { id: 'a100-80-od', gpuModel: 'A100 80GB', vramGb: 80, pricingType: 'on-demand', hourlyUsd: 0.93, provider: 'Vast.ai / Lambda' },
  { id: 'a100-80-spot', gpuModel: 'A100 80GB', vramGb: 80, pricingType: 'spot', hourlyUsd: 0.55, provider: 'Vast.ai' },
  { id: 'h100-80-od', gpuModel: 'H100 80GB', vramGb: 80, pricingType: 'on-demand', hourlyUsd: 2.69, provider: 'RunPod / Nebius' },
  { id: 'h200-141-od', gpuModel: 'H200 141GB', vramGb: 141, pricingType: 'on-demand', hourlyUsd: 3.59, provider: 'RunPod / Verda' },
];

function round2(n) {
  return Math.round(n * 100) / 100;
}

export function estimateKvBytesPerToken(paramsBillions, quantization) {
  const kvFactor = quantization === 'INT4' ? 0.55 : quantization === 'INT8' ? 0.75 : 1.0;
  let baseFp16;
  if (paramsBillions <= 8) baseFp16 = 131_072;
  else if (paramsBillions <= 16) baseFp16 = 196_608;
  else if (paramsBillions <= 36) baseFp16 = 262_144;
  else if (paramsBillions <= 80) baseFp16 = 327_680;
  else baseFp16 = 143_360;
  return baseFp16 * kvFactor;
}

export function auditVramAndGpus(options = {}) {
  const paramsBillions = Math.max(1, Number(options.paramsBillions ?? options.params ?? 70));
  const quantRaw = String(options.quantization ?? options.quant ?? 'INT4').toUpperCase();
  const quantization = BYTES_PER_PARAM[quantRaw] ? quantRaw : 'INT4';
  const contextLength = Math.max(512, Number(options.contextLength ?? options.context ?? 8192));
  const concurrency = Math.max(1, Number(options.concurrency ?? 2));
  const pricing = ['on-demand', 'spot', 'all'].includes(options.pricing) ? options.pricing : 'on-demand';

  const weightsGb = paramsBillions * BYTES_PER_PARAM[quantization];
  const kvCacheGb = (estimateKvBytesPerToken(paramsBillions, quantization) * contextLength * concurrency) / 1e9;
  const overheadGb = Math.max(1.5, weightsGb * 0.08 + kvCacheGb * 0.12);
  const totalVramGb = weightsGb + kvCacheGb + overheadGb;

  const pool =
    pricing === 'all'
      ? REFERENCE_GPU_CATALOG
      : REFERENCE_GPU_CATALOG.filter((g) => g.pricingType === pricing);

  const allowedCounts = [1, 2, 4, 8, 16];
  const recommendations = [];

  for (const gpu of pool) {
    const gpuCount = allowedCounts.find((c) => c * gpu.vramGb >= totalVramGb);
    if (!gpuCount) continue;
    if (totalVramGb > 160 && gpu.vramGb < 48) continue;
    const hourlyUsd = round2(gpu.hourlyUsd * gpuCount);
    const monthlyUsd = round2(hourlyUsd * 730);
    recommendations.push({
      config: `${gpuCount}x ${gpu.gpuModel}`,
      gpuModel: gpu.gpuModel,
      gpuCount,
      totalVramGb: gpu.vramGb * gpuCount,
      headroomGb: round2(gpu.vramGb * gpuCount - totalVramGb),
      pricingType: gpu.pricingType,
      provider: gpu.provider,
      hourlyUsd,
      monthlyUsd,
    });
  }

  recommendations.sort((a, b) => a.monthlyUsd - b.monthlyUsd);

  const best = recommendations[0] || null;
  const referenceBlendedApiPer1M = paramsBillions >= 400 ? 0.85 : 0.35;
  const breakevenMonthlyMillionsTokens = best ? round2(best.monthlyUsd / referenceBlendedApiPer1M) : null;

  return {
    input: { paramsBillions, quantization, contextLength, concurrency, pricing },
    vram: {
      weightsGb: round2(weightsGb),
      kvCacheGb: round2(kvCacheGb),
      overheadGb: round2(overheadGb),
      totalVramGb: round2(totalVramGb),
    },
    bestRecommendation: best,
    alternatives: recommendations.slice(0, 4),
    breakevenHint: {
      referenceBlendedApiPer1MUsd: referenceBlendedApiPer1M,
      breakevenMonthlyMillionsTokens,
      liveCalculatorUrl: 'https://zghmvpgoogle.github.io/alpha-radar-hub/tools/vram-calculator/',
    },
  };
}

function parseCliArgs(argv) {
  const out = { json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--json') out.json = true;
    else if (a === '--params' && argv[i + 1]) out.params = Number(argv[++i]);
    else if (a === '--quant' && argv[i + 1]) out.quant = argv[++i];
    else if (a === '--context' && argv[i + 1]) out.context = Number(argv[++i]);
    else if (a === '--concurrency' && argv[i + 1]) out.concurrency = Number(argv[++i]);
    else if (a === '--pricing' && argv[i + 1]) out.pricing = argv[++i];
  }
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const args = parseCliArgs(process.argv.slice(2));
  const report = auditVramAndGpus(args);
  if (args.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`=== Cloud GPU & VRAM Audit (${report.input.paramsBillions}B ${report.input.quantization}, ctx=${report.input.contextLength}, conc=${report.input.concurrency}) ===`);
    console.log(`Weights: ${report.vram.weightsGb} GB | KV Cache: ${report.vram.kvCacheGb} GB | Overhead: ${report.vram.overheadGb} GB`);
    console.log(`Total Required VRAM: ${report.vram.totalVramGb} GB`);
    if (report.bestRecommendation) {
      const b = report.bestRecommendation;
      console.log(`Best GPU Match: ${b.config} (${b.totalVramGb} GB total, +${b.headroomGb} GB headroom) @ ~$${b.hourlyUsd}/hr (~$${b.monthlyUsd}/mo, ${b.provider})`);
      console.log(`API Breakeven Hint: ~${report.breakevenHint.breakevenMonthlyMillionsTokens}M tokens/mo vs $${report.breakevenHint.referenceBlendedApiPer1MUsd}/1M blended API`);
    } else {
      console.log('Best GPU Match: Multi-node cluster required (>16 GPUs).');
    }
    console.log(`Live pricing: ${report.breakevenHint.liveCalculatorUrl}`);
  }
}
