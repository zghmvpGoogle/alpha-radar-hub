import { describe, expect, it } from 'vitest';
import {
  buildOutboundUrl,
  getMonetizationConfig,
  getSponsors,
  normalizeProviderId,
  type MonetizationConfig,
} from '../src/lib/monetization';
import {
  calculateBreakeven,
  calculateLlmBill,
  estimateVram,
  findCheapestGpuForVram,
  type GpuOffer,
  type LlmModelPrice,
} from '../src/lib/vram';

const mockConfig: MonetizationConfig = {
  utmSource: 'alpha-radar-hub',
  providers: {
    runpod: {
      id: 'runpod',
      name: 'RunPod',
      category: 'gpu',
      officialUrl: 'https://www.runpod.io/console/gpu-cloud',
      affiliateUrl: '',
      referralParam: '',
    },
    vastai: {
      id: 'vastai',
      name: 'Vast.ai',
      category: 'gpu',
      officialUrl: 'https://cloud.vast.ai/',
      affiliateUrl: 'https://cloud.vast.ai/partners/alpha',
      referralParam: '',
    },
    lambdalabs: {
      id: 'lambdalabs',
      name: 'Lambda',
      category: 'gpu',
      officialUrl: 'https://lambdalabs.com/service/gpu-cloud',
      affiliateUrl: '',
      referralParam: 'ref=alpha2026',
    },
    vultr: {
      id: 'vultr',
      name: 'Vultr',
      category: 'gpu',
      officialUrl: 'https://www.vultr.com/products/cloud-gpu/?plan=gpu#pricing',
      affiliateUrl: '',
      referralParam: '?ref=vultr999&campaign=gpu',
    },
    together: {
      id: 'together',
      name: 'Together AI',
      category: 'llm',
      officialUrl: 'https://www.together.ai/pricing',
      affiliateUrl: 'https://www.together.ai/signup?promo=launch#top',
      referralParam: 'ref=radar_together',
    },
    openrouter: {
      id: 'openrouter',
      name: 'OpenRouter',
      category: 'llm',
      officialUrl: 'https://openrouter.ai/models',
      affiliateUrl: 'https://openrouter.ai/?utm_source=custom-source',
      referralParam: 'ref=or1',
    },
  },
  sponsors: [
    {
      id: 'buymeacoffee',
      name: 'Buy Me a Coffee',
      label: 'Coffee',
      url: 'https://buymeacoffee.com/',
      enabled: true,
    },
    {
      id: 'disabled_one',
      name: 'Disabled',
      label: 'Disabled',
      url: 'https://example.com/',
      enabled: false,
    },
  ],
};

describe('monetization buildOutboundUrl', () => {
  it('returns clean fallback official URL when both affiliateUrl and referralParam are empty', () => {
    const url = buildOutboundUrl('runpod', 'https://www.runpod.io/pricing', mockConfig);
    expect(url).toBe('https://www.runpod.io/pricing');
    expect(url).not.toContain('utm_source');
  });

  it('falls back to configured officialUrl when fallbackUrl is empty and affiliate fields are empty', () => {
    const url = buildOutboundUrl('runpod', '', mockConfig);
    expect(url).toBe('https://www.runpod.io/console/gpu-cloud');
  });

  it('returns clean fallback URL for unknown provider', () => {
    const url = buildOutboundUrl('non-existent-cloud', 'https://example.com/gpu', mockConfig);
    expect(url).toBe('https://example.com/gpu');
  });

  it('uses affiliateUrl and appends utm_source when affiliateUrl is set', () => {
    const url = buildOutboundUrl('vast.ai', 'https://cloud.vast.ai/fallback', mockConfig);
    expect(url).toBe('https://cloud.vast.ai/partners/alpha?utm_source=alpha-radar-hub');
  });

  it('appends referralParam and utm_source when only referralParam is set', () => {
    const url = buildOutboundUrl('lambda', 'https://lambdalabs.com/pricing', mockConfig);
    expect(url).toBe('https://lambdalabs.com/pricing?ref=alpha2026&utm_source=alpha-radar-hub');
  });

  it('preserves existing query parameters and hash fragments when appending referralParam and utm_source', () => {
    const url = buildOutboundUrl('vultr', '', mockConfig);
    const parsed = new URL(url);
    expect(parsed.origin + parsed.pathname).toBe('https://www.vultr.com/products/cloud-gpu/');
    expect(parsed.searchParams.get('plan')).toBe('gpu');
    expect(parsed.searchParams.get('ref')).toBe('vultr999');
    expect(parsed.searchParams.get('campaign')).toBe('gpu');
    expect(parsed.searchParams.get('utm_source')).toBe('alpha-radar-hub');
    expect(parsed.hash).toBe('#pricing');
  });

  it('combines affiliateUrl with existing query/hash and referralParam cleanly', () => {
    const url = buildOutboundUrl('together_ai', 'https://fallback.example.com', mockConfig);
    const parsed = new URL(url);
    expect(parsed.searchParams.get('promo')).toBe('launch');
    expect(parsed.searchParams.get('ref')).toBe('radar_together');
    expect(parsed.searchParams.get('utm_source')).toBe('alpha-radar-hub');
    expect(parsed.hash).toBe('#top');
  });

  it('does not overwrite an already-present utm_source on affiliateUrl', () => {
    const url = buildOutboundUrl('openrouter', '', mockConfig);
    const parsed = new URL(url);
    expect(parsed.searchParams.get('utm_source')).toBe('custom-source');
    expect(parsed.searchParams.get('ref')).toBe('or1');
  });

  it('normalizes common provider aliases', () => {
    expect(normalizeProviderId('Vast.ai')).toBe('vastai');
    expect(normalizeProviderId('Lambda Labs')).toBe('lambdalabs');
    expect(normalizeProviderId('fireworks_ai')).toBe('fireworks');
  });

  it('loads production config with all required providers and sponsors', () => {
    const prod = getMonetizationConfig();
    for (const id of [
      'runpod',
      'vastai',
      'lambdalabs',
      'vultr',
      'hetzner',
      'tensordock',
      'digitalocean',
      'openrouter',
      'together',
      'fireworks',
      'appsumo',
    ]) {
      expect(prod.providers[id]).toBeDefined();
      expect(prod.providers[id].officialUrl).toMatch(/^https:\/\//);
    }
    const sponsors = getSponsors(prod);
    expect(sponsors.map((s) => s.id)).toEqual(
      expect.arrayContaining(['buymeacoffee', 'afdian', 'github_sponsors']),
    );
  });
});

describe('VRAM and LLM billing calculations', () => {
  const sampleGpus: GpuOffer[] = [
    {
      id: 'runpod-4090-od',
      gpuModel: 'RTX 4090',
      vramGb: 24,
      provider: 'runpod',
      providerName: 'RunPod',
      pricingType: 'on-demand',
      hourlyPriceUsd: 0.44,
      monthlyPriceUsd: 321.2,
      region: 'US',
      vcpus: 8,
      ramGb: 32,
      instanceName: 'RTX4090',
      dataSource: 'gpuhunt_live',
      providerUrl: 'https://www.runpod.io/console/gpu-cloud',
    },
    {
      id: 'runpod-a100-80-od',
      gpuModel: 'A100 80GB',
      vramGb: 80,
      provider: 'runpod',
      providerName: 'RunPod',
      pricingType: 'on-demand',
      hourlyPriceUsd: 1.64,
      monthlyPriceUsd: 1197.2,
      region: 'US',
      vcpus: 16,
      ramGb: 128,
      instanceName: 'A100-80GB',
      dataSource: 'gpuhunt_live',
      providerUrl: 'https://www.runpod.io/console/gpu-cloud',
    },
  ];

  const sampleLlms: LlmModelPrice[] = [
    {
      id: 'deepseek-chat',
      name: 'DeepSeek Chat (V3)',
      provider: 'deepseek',
      providerName: 'DeepSeek',
      tier: 'open-weights',
      inputPer1M: 0.27,
      outputPer1M: 1.1,
      cacheReadPer1M: 0.07,
      contextWindow: 65536,
      maxOutputTokens: 8192,
      modalities: ['text', 'tools'],
      sourceModelKey: 'deepseek/deepseek-chat',
      providerUrl: 'https://api-docs.deepseek.com/quick_start/pricing',
    },
    {
      id: 'gpt-4o',
      name: 'GPT-4o',
      provider: 'openai',
      providerName: 'OpenAI',
      tier: 'frontier',
      inputPer1M: 2.5,
      outputPer1M: 10.0,
      cacheReadPer1M: 1.25,
      contextWindow: 128000,
      maxOutputTokens: 16384,
      modalities: ['text', 'vision', 'tools'],
      sourceModelKey: 'gpt-4o',
      providerUrl: 'https://openai.com/api/pricing/',
    },
  ];

  it('estimates realistic VRAM for 70B INT4 and grows with concurrency/context', () => {
    const low = estimateVram({
      paramsBillions: 70,
      quantization: 'INT4',
      contextLength: 8192,
      concurrency: 1,
    });
    const high = estimateVram({
      paramsBillions: 70,
      quantization: 'INT4',
      contextLength: 32768,
      concurrency: 8,
    });
    expect(low.totalVramGb).toBeGreaterThan(40);
    expect(low.totalVramGb).toBeLessThan(65);
    expect(high.totalVramGb).toBeGreaterThan(low.totalVramGb);
  });

  it('computes monthly LLM bill with cache hit discount', () => {
    const noCache = calculateLlmBill(sampleLlms[1], {
      dailyRequests: 10000,
      avgInputTokens: 2000,
      avgOutputTokens: 500,
      cacheHitRate: 0,
    });
    const halfCache = calculateLlmBill(sampleLlms[1], {
      dailyRequests: 10000,
      avgInputTokens: 2000,
      avgOutputTokens: 500,
      cacheHitRate: 0.5,
    });
    expect(noCache.monthlyCostUsd).toBe(3000);
    expect(halfCache.monthlyCostUsd).toBeLessThan(noCache.monthlyCostUsd);
  });

  it('picks cheapest matching GPU configuration and computes breakeven threshold', () => {
    const rec = findCheapestGpuForVram(48, sampleGpus, 'on-demand');
    expect(rec).not.toBeNull();
    expect(rec?.gpuCount).toBe(2); // 2x RTX 4090 ($0.88/hr) is cheaper than 1x A100 80GB ($1.64/hr)

    const be = calculateBreakeven(
      { paramsBillions: 70, quantization: 'INT4', contextLength: 8192, concurrency: 2 },
      sampleGpus,
      sampleLlms,
    );
    expect(be.gpuRecommendation).not.toBeNull();
    expect(be.cheapestApi?.id).toBe('deepseek-chat');
    expect(be.breakevenMonthlyMillionsTokens).toBeGreaterThan(0);
    expect(be.breakevenDailyMillionsTokens).toBeGreaterThan(0);
  });
});
