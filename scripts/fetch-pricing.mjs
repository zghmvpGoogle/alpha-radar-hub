#!/usr/bin/env node
/**
 * Deterministic pricing ingestion pipeline (no LLM calls):
 * 1. Fetches official BerriAI/litellm `model_prices_and_context_window.json`
 *    and outputs normalized `data/snapshots/llm-pricing.json`.
 * 2. Executes `uv run --with gpuhunt python3 scripts/fetch_gpuhunt.py` with timeout
 *    protection to output `data/snapshots/gpu-pricing.json`.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const LITELLM_URL =
  'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';
const LLM_OUT_PATH = path.join(ROOT_DIR, 'data', 'snapshots', 'llm-pricing.json');
const GPU_OUT_PATH = path.join(ROOT_DIR, 'data', 'snapshots', 'gpu-pricing.json');
const PRICING_ARCHIVE_PATH = path.join(ROOT_DIR, 'data', 'snapshots', 'pricing-archive-index.json');
const MONETIZATION_PATH = path.join(ROOT_DIR, 'config', 'monetization.json');

const monetization = JSON.parse(fs.readFileSync(MONETIZATION_PATH, 'utf8'));

/**
 * Curated shortlist of mainstream commercial & open-weights LLM APIs.
 * Each entry specifies candidate LiteLLM keys in priority order so deterministic
 * extraction always picks the canonical model record from the live LiteLLM catalog.
 */
const CURATED_LLM_SPECS = [
  {
    id: 'gpt-4o',
    name: 'GPT-4o',
    provider: 'openai',
    tier: 'frontier',
    candidates: ['gpt-4o', 'openai/gpt-4o'],
  },
  {
    id: 'gpt-4o-mini',
    name: 'GPT-4o mini',
    provider: 'openai',
    tier: 'budget',
    candidates: ['gpt-4o-mini', 'openai/gpt-4o-mini'],
  },
  {
    id: 'gpt-4.1',
    name: 'GPT-4.1',
    provider: 'openai',
    tier: 'frontier',
    candidates: ['gpt-4.1', 'openai/gpt-4.1'],
  },
  {
    id: 'gpt-4.1-mini',
    name: 'GPT-4.1 mini',
    provider: 'openai',
    tier: 'balanced',
    candidates: ['gpt-4.1-mini', 'openai/gpt-4.1-mini'],
  },
  {
    id: 'gpt-4.1-nano',
    name: 'GPT-4.1 nano',
    provider: 'openai',
    tier: 'budget',
    candidates: ['gpt-4.1-nano', 'openai/gpt-4.1-nano'],
  },
  {
    id: 'o3-mini',
    name: 'OpenAI o3-mini',
    provider: 'openai',
    tier: 'balanced',
    candidates: ['o3-mini', 'openai/o3-mini'],
  },
  {
    id: 'o4-mini',
    name: 'OpenAI o4-mini',
    provider: 'openai',
    tier: 'balanced',
    candidates: ['o4-mini', 'openai/o4-mini'],
  },
  {
    id: 'claude-sonnet-4-6',
    name: 'Claude Sonnet 4.6',
    provider: 'anthropic',
    tier: 'frontier',
    candidates: [
      'claude-sonnet-4-6',
      'claude-sonnet-4-5',
      'claude-sonnet-latest',
      'claude-3-7-sonnet-20250219',
    ],
  },
  {
    id: 'claude-opus-4-6',
    name: 'Claude Opus 4.6',
    provider: 'anthropic',
    tier: 'frontier',
    candidates: ['claude-opus-4-6', 'claude-opus-4-5', 'claude-3-7-sonnet-20250219'],
  },
  {
    id: 'claude-haiku-4-5',
    name: 'Claude Haiku 4.5',
    provider: 'anthropic',
    tier: 'balanced',
    candidates: ['claude-haiku-4-5', 'claude-haiku-4-5-20251001', 'claude-3-5-haiku-20241022'],
  },
  {
    id: 'gemini-2.5-pro',
    name: 'Gemini 2.5 Pro',
    provider: 'google',
    tier: 'frontier',
    candidates: ['gemini/gemini-2.5-pro', 'gemini/gemini-2.5-pro-preview-05-06', 'gemini-2.5-pro'],
  },
  {
    id: 'gemini-2.5-flash',
    name: 'Gemini 2.5 Flash',
    provider: 'google',
    tier: 'budget',
    candidates: ['gemini/gemini-2.5-flash', 'gemini/gemini-2.5-flash-preview-04-17', 'gemini-2.5-flash'],
  },
  {
    id: 'gemini-2.0-flash',
    name: 'Gemini 2.0 Flash',
    provider: 'google',
    tier: 'budget',
    candidates: ['gemini/gemini-2.0-flash', 'gemini-2.0-flash'],
  },
  {
    id: 'deepseek-chat',
    name: 'DeepSeek V3 (Chat)',
    provider: 'deepseek',
    tier: 'open-weights',
    candidates: ['deepseek/deepseek-chat', 'deepseek-chat'],
  },
  {
    id: 'deepseek-reasoner',
    name: 'DeepSeek R1 (Reasoner)',
    provider: 'deepseek',
    tier: 'open-weights',
    candidates: ['deepseek/deepseek-reasoner', 'deepseek-reasoner'],
  },
  {
    id: 'llama-3-3-70b-together',
    name: 'Llama 3.3 70B (Together)',
    provider: 'together',
    tier: 'open-weights',
    candidates: [
      'together_ai/meta-llama/Llama-3.3-70B-Instruct-Turbo',
      'together_ai/meta-llama/Meta-Llama-3.1-70B-Instruct-Turbo',
    ],
  },
  {
    id: 'deepseek-r1-together',
    name: 'DeepSeek R1 (Together)',
    provider: 'together',
    tier: 'open-weights',
    candidates: ['together_ai/deepseek-ai/DeepSeek-R1', 'together_ai/deepseek-ai/DeepSeek-V3'],
  },
  {
    id: 'qwen-2-5-72b-together',
    name: 'Qwen 2.5 72B (Together)',
    provider: 'together',
    tier: 'open-weights',
    candidates: ['together_ai/Qwen/Qwen2.5-72B-Instruct-Turbo', 'together_ai/Qwen/Qwen2.5-72B-Instruct'],
  },
  {
    id: 'llama-3-3-70b-fireworks',
    name: 'Llama 3.3 70B (Fireworks)',
    provider: 'fireworks',
    tier: 'open-weights',
    candidates: [
      'fireworks_ai/accounts/fireworks/models/llama-v3p3-70b-instruct',
      'fireworks_ai/accounts/fireworks/models/llama-v3p1-70b-instruct',
    ],
  },
  {
    id: 'deepseek-v3-fireworks',
    name: 'DeepSeek V3 (Fireworks)',
    provider: 'fireworks',
    tier: 'open-weights',
    candidates: [
      'fireworks_ai/accounts/fireworks/models/deepseek-v3',
      'fireworks_ai/accounts/fireworks/models/deepseek-r1',
    ],
  },
  {
    id: 'llama-3-3-70b-groq',
    name: 'Llama 3.3 70B (Groq)',
    provider: 'groq',
    tier: 'open-weights',
    candidates: ['groq/llama-3.3-70b-versatile', 'groq/llama-3.1-70b-versatile'],
  },
  {
    id: 'mistral-large',
    name: 'Mistral Large',
    provider: 'mistral',
    tier: 'balanced',
    candidates: ['mistral/mistral-large-latest', 'mistral/mistral-large-2411'],
  },
  {
    id: 'mistral-small',
    name: 'Mistral Small',
    provider: 'mistral',
    tier: 'budget',
    candidates: ['mistral/mistral-small-latest', 'mistral/mistral-small-2501'],
  },
  {
    id: 'grok-4-3',
    name: 'Grok 4.3',
    provider: 'xai',
    tier: 'frontier',
    candidates: ['xai/grok-4.3-latest', 'xai/grok-4.3', 'xai/grok-3-mini'],
  },
  {
    id: 'openrouter-deepseek-v4-flash',
    name: 'DeepSeek V4 Flash (OpenRouter)',
    provider: 'openrouter',
    tier: 'open-weights',
    candidates: [
      'openrouter/deepseek/deepseek-v4-flash',
      'openrouter/deepseek/deepseek-v4-pro',
      'openrouter/deepseek/deepseek-chat',
    ],
  },
];

function round4(n) {
  return Math.round(n * 10000) / 10000;
}

function extractModalities(raw, modelId) {
  const modes = ['text'];
  if (raw.supports_vision) modes.push('vision');
  if (raw.supports_audio_input || raw.supports_audio_output) modes.push('audio');
  if (raw.supports_function_calling) modes.push('tools');
  if (
    raw.supports_reasoning ||
    /reasoner|r1|o3|o4|thinking/i.test(modelId)
  ) {
    modes.push('reasoning');
  }
  return modes;
}

async function fetchLitellmPricing() {
  console.log(`[fetch-pricing] Fetching LiteLLM catalog from ${LITELLM_URL} ...`);
  const response = await fetch(LITELLM_URL, {
    signal: AbortSignal.timeout(20000),
    headers: { 'User-Agent': 'alpha-radar-hub-pricing-fetcher/1.0' },
  });
  if (!response.ok) {
    throw new Error(`LiteLLM fetch failed with HTTP ${response.status}`);
  }
  const etag = response.headers.get('etag') || '';
  const rawCatalog = await response.json();
  const allKeys = Object.keys(rawCatalog);

  const models = [];
  const usedSourceKeys = new Set();

  for (const spec of CURATED_LLM_SPECS) {
    let matchedKey = null;
    for (const candidate of spec.candidates) {
      if (rawCatalog[candidate] && typeof rawCatalog[candidate].input_cost_per_token === 'number') {
        matchedKey = candidate;
        break;
      }
    }
    if (!matchedKey || usedSourceKeys.has(matchedKey)) {
      continue;
    }
    usedSourceKeys.add(matchedKey);

    const raw = rawCatalog[matchedKey];
    const inputPer1M = round4(Number(raw.input_cost_per_token) * 1_000_000);
    const outputPer1M = round4(Number(raw.output_cost_per_token ?? 0) * 1_000_000);
    const cacheReadPer1M =
      typeof raw.cache_read_input_token_cost === 'number'
        ? round4(Number(raw.cache_read_input_token_cost) * 1_000_000)
        : null;

    if (inputPer1M <= 0 && outputPer1M <= 0) continue;

    const pInfo = monetization.providers[spec.provider] || {
      name: spec.provider,
      officialUrl: '',
    };

    const contextWindow = Number(
      raw.max_input_tokens || raw.max_tokens || 128000,
    );
    const maxOutputTokens = Number(
      raw.max_output_tokens || Math.min(contextWindow, 16384),
    );

    models.push({
      id: spec.id,
      name: spec.name,
      provider: spec.provider,
      providerName: pInfo.name,
      tier: spec.tier,
      inputPer1M,
      outputPer1M,
      cacheReadPer1M,
      contextWindow,
      maxOutputTokens,
      modalities: extractModalities(raw, spec.id),
      sourceModelKey: matchedKey,
      providerUrl: pInfo.officialUrl || '',
    });
  }

  models.sort((a, b) => a.inputPer1M + a.outputPer1M - (b.inputPer1M + b.outputPer1M));

  const snapshot = {
    meta: {
      schemaVersion: '1.0.0',
      fetchedAt: new Date().toISOString(),
      source: 'BerriAI/litellm',
      sourceUrl: LITELLM_URL,
      sourceEtag: etag.replaceAll('"', ''),
      totalRawModels: allKeys.length,
      selectedCount: models.length,
    },
    models,
  };

  fs.mkdirSync(path.dirname(LLM_OUT_PATH), { recursive: true });
  fs.writeFileSync(LLM_OUT_PATH, JSON.stringify(snapshot, null, 2) + '\n', 'utf8');
  console.log(
    `[fetch-pricing] Wrote ${models.length} LLM models (from ${allKeys.length} raw entries) -> ${path.relative(ROOT_DIR, LLM_OUT_PATH)}`,
  );
  return snapshot;
}

function fetchGpuPricingViaUv() {
  console.log('[fetch-pricing] Running uv run --with gpuhunt python3 scripts/fetch_gpuhunt.py ...');
  const scriptPath = path.join(ROOT_DIR, 'scripts', 'fetch_gpuhunt.py');
  const result = spawnSync(
    'uv',
    ['run', '--with', 'gpuhunt', 'python3', scriptPath, '--output', GPU_OUT_PATH, '--timeout', '18'],
    {
      cwd: ROOT_DIR,
      encoding: 'utf8',
      timeout: 60000,
    },
  );

  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);

  if (result.error || result.status !== 0) {
    throw new Error(
      `gpuhunt fetch failed (status=${result.status}, error=${result.error?.message || 'unknown'})`,
    );
  }
}

function loadPricingArchive() {
  if (!fs.existsSync(PRICING_ARCHIVE_PATH)) {
    return {
      meta: { updatedAt: '', totalGpuRecords: 0, totalLlmRecords: 0 },
      gpu: {},
      llm: {},
    };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(PRICING_ARCHIVE_PATH, 'utf8'));
    return {
      meta: parsed.meta || { updatedAt: '', totalGpuRecords: 0, totalLlmRecords: 0 },
      gpu: parsed.gpu && typeof parsed.gpu === 'object' ? parsed.gpu : {},
      llm: parsed.llm && typeof parsed.llm === 'object' ? parsed.llm : {},
    };
  } catch {
    return {
      meta: { updatedAt: '', totalGpuRecords: 0, totalLlmRecords: 0 },
      gpu: {},
      llm: {},
    };
  }
}

function mergePricingSnapshotIntoArchive(archive, gpuSnapshot, llmSnapshot) {
  const gpuFetchedAt = gpuSnapshot?.meta?.fetchedAt || new Date().toISOString();
  for (const offer of gpuSnapshot?.offers || []) {
    if (!offer?.id) continue;
    const list = Array.isArray(archive.gpu[offer.id]) ? archive.gpu[offer.id] : [];
    const entry = {
      hourlyPriceUsd: offer.hourlyPriceUsd,
      monthlyPriceUsd: offer.monthlyPriceUsd,
      vramGb: offer.vramGb,
      capturedAt: gpuFetchedAt,
    };
    const exists = list.some(
      (r) =>
        r.hourlyPriceUsd === entry.hourlyPriceUsd &&
        r.monthlyPriceUsd === entry.monthlyPriceUsd &&
        r.vramGb === entry.vramGb,
    );
    if (!exists) {
      list.push(entry);
      if (list.length > 30) list.shift();
      archive.gpu[offer.id] = list;
    }
  }

  const llmFetchedAt = llmSnapshot?.meta?.fetchedAt || new Date().toISOString();
  for (const model of llmSnapshot?.models || []) {
    if (!model?.id) continue;
    const list = Array.isArray(archive.llm[model.id]) ? archive.llm[model.id] : [];
    const entry = {
      inputPer1M: model.inputPer1M,
      outputPer1M: model.outputPer1M,
      cacheReadPer1M: model.cacheReadPer1M ?? null,
      capturedAt: llmFetchedAt,
    };
    const exists = list.some(
      (r) =>
        r.inputPer1M === entry.inputPer1M &&
        r.outputPer1M === entry.outputPer1M &&
        (r.cacheReadPer1M ?? null) === (entry.cacheReadPer1M ?? null),
    );
    if (!exists) {
      list.push(entry);
      if (list.length > 30) list.shift();
      archive.llm[model.id] = list;
    }
  }

  archive.meta = {
    updatedAt: new Date().toISOString(),
    totalGpuRecords: Object.keys(archive.gpu).length,
    totalLlmRecords: Object.keys(archive.llm).length,
  };
}

function readJsonIfExists(filePath) {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

async function main() {
  // Preserve prior real snapshot values in append-only archive before refreshing live snapshots
  const archive = loadPricingArchive();
  const prevGpu = readJsonIfExists(GPU_OUT_PATH);
  const prevLlm = readJsonIfExists(LLM_OUT_PATH);
  if (prevGpu || prevLlm) {
    mergePricingSnapshotIntoArchive(archive, prevGpu, prevLlm);
  }

  const nextLlm = await fetchLitellmPricing();
  fetchGpuPricingViaUv();
  const nextGpu = readJsonIfExists(GPU_OUT_PATH);

  mergePricingSnapshotIntoArchive(archive, nextGpu, nextLlm);
  fs.mkdirSync(path.dirname(PRICING_ARCHIVE_PATH), { recursive: true });
  fs.writeFileSync(PRICING_ARCHIVE_PATH, JSON.stringify(archive, null, 2) + '\n', 'utf8');
  console.log(
    `[fetch-pricing] Updated pricing archive (${archive.meta.totalGpuRecords} GPU IDs, ${archive.meta.totalLlmRecords} LLM IDs) -> ${path.relative(ROOT_DIR, PRICING_ARCHIVE_PATH)}`,
  );
  console.log('[fetch-pricing] All pricing snapshots updated successfully.');
}

main().catch((err) => {
  console.error('[fetch-pricing] Fatal error:', err);
  process.exit(1);
});
