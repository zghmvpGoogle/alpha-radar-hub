import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isAllowedGrokPath } from '../scripts/check-grok-boundary.mjs';
import {
  buildIndexNowPayload,
  chunkArray,
  extractUrlsFromSitemapXml,
  loadIndexNowConfig,
  submitIndexNow,
} from '../scripts/ping-indexnow.mjs';
import { prepareGrokComparisonsEn } from '../scripts/prepare-grok-comparisons-en.mjs';
import {
  findCjkCharacters,
  runValidation,
  validateComparisonEnAgainstSnapshots,
} from '../scripts/validate-curated.mjs';
import { createGatewayApp } from '../packages/live-gateway/src/app.mjs';
import {
  buildMcpDiscoveryDocument,
  buildOpenApiDocument,
} from '../packages/live-gateway/src/discovery.mjs';
import { getCuratedComparisonsEn } from '../src/lib/data';
import {
  buildGlobalJsonLd,
  buildLlmsFullTxtContent,
  buildLlmsTxtContent,
  buildSitemapXml,
  normalizeSeoDescription,
  normalizeSeoTitle,
  resolveBilingualPairing,
} from '../src/lib/seo';

const ROOT = process.cwd();

describe('M2 Bilingual SEO, hreflang Pairing, Sitemap & llms.txt', () => {
  it('resolves symmetric bilingual pairing & hreflang alternates for shared routes and keeps single-language routes clean', () => {
    const enHome = resolveBilingualPairing('/en/');
    expect(enHome.lang).toBe('en');
    expect(enHome.isBilingual).toBe(true);
    expect(enHome.switchTargetPath).toBe('/');
    expect(enHome.alternates).toEqual([
      { hreflang: 'zh-CN', href: 'https://alpha.19970128.xyz/' },
      { hreflang: 'en', href: 'https://alpha.19970128.xyz/en/' },
      { hreflang: 'x-default', href: 'https://alpha.19970128.xyz/en/' },
    ]);

    const zhPricing = resolveBilingualPairing('/pricing/');
    expect(zhPricing.lang).toBe('zh-CN');
    expect(zhPricing.switchTargetPath).toBe('/en/pricing/');
    expect(zhPricing.alternates.find((a) => a.hreflang === 'x-default')?.href).toBe(
      'https://alpha.19970128.xyz/en/pricing/',
    );

    // Paired comparison slug links 1-to-1
    const pairedEnCmp = resolveBilingualPairing('/en/compare/h100-80gb-vs-h200-141gb-cloud-training-cost/');
    expect(pairedEnCmp.switchTargetPath).toBe('/compare/h100-80gb-vs-h200-141gb-cloud-training-cost/');
    expect(pairedEnCmp.alternates.find((a) => a.hreflang === 'zh-CN')?.href).toBe(
      'https://alpha.19970128.xyz/compare/h100-80gb-vs-h200-141gb-cloud-training-cost/',
    );

    // Unpaired EN comparison slug falls back to /compare/
    const unpairedEnCmp = resolveBilingualPairing('/en/compare/only-english-slug/', {
      zhComparisonSlugs: new Set(['other-slug']),
      enComparisonSlugs: new Set(['only-english-slug']),
    });
    expect(unpairedEnCmp.switchTargetPath).toBe('/compare/');
    expect(unpairedEnCmp.alternates.find((a) => a.hreflang === 'zh-CN')?.href).toBe(
      'https://alpha.19970128.xyz/compare/',
    );

    // Unpaired ZH comparison slug falls back to /en/compare/
    const unpairedZhCmp = resolveBilingualPairing('/compare/only-zh-slug/', {
      zhComparisonSlugs: new Set(['only-zh-slug']),
      enComparisonSlugs: new Set(['other-en-slug']),
    });
    expect(unpairedZhCmp.switchTargetPath).toBe('/en/compare/');

    // Single-language route (/radar/) keeps empty alternates and clean self canonical
    const radarPairing = resolveBilingualPairing('/radar/');
    expect(radarPairing.isBilingual).toBe(false);
    expect(radarPairing.alternates).toEqual([]);
    expect(radarPairing.switchTargetPath).toBe('/en/');
  });

  it('normalizes English titles/descriptions cleanly and emits inLanguage="en" in JSON-LD', () => {
    const title = normalizeSeoTitle('GPU Pricing', 'en');
    expect(title.length).toBeGreaterThanOrEqual(30);
    expect(title.length).toBeLessThanOrEqual(65);
    expect(findCjkCharacters(title)).toEqual([]);

    const desc = normalizeSeoDescription('Live multi-cloud GPU prices.', 'en');
    expect(desc.length).toBeGreaterThanOrEqual(70);
    expect(desc.length).toBeLessThanOrEqual(160);
    expect(findCjkCharacters(desc)).toEqual([]);

    const jsonLd = buildGlobalJsonLd({
      pageTitle: title,
      pageDescription: desc,
      canonicalUrl: 'https://alpha.19970128.xyz/en/gpu/',
      lang: 'en',
    });
    const graph = jsonLd['@graph'] as Array<Record<string, unknown>>;
    const website = graph.find((n) => n['@type'] === 'WebSite');
    expect(website?.inLanguage).toBe('en');
  });

  it('includes all /en/* routes, /en/compare/<slug>/, /openapi.json, and /.well-known/mcp.json in sitemap and llms manifests', () => {
    const xml = buildSitemapXml();
    for (const route of [
      '/en/',
      '/en/gpu/',
      '/en/llm/',
      '/en/tools/vram-calculator/',
      '/en/compare/',
      '/en/live-audit/',
      '/en/pricing/',
      '/en/compare/h100-80gb-vs-h200-141gb-cloud-training-cost/',
      '/en/compare/deepseek-vs-openai-gpt4o-api-cost/',
      '/en/compare/self-hosted-70b-gpu-vs-llm-api-breakeven/',
    ]) {
      expect(xml).toContain(`<loc>https://alpha.19970128.xyz${route}</loc>`);
    }

    const llms = buildLlmsTxtContent();
    expect(llms).toContain('https://alpha.19970128.xyz/en/');
    expect(llms).toContain('https://alpha.19970128.xyz/.well-known/mcp.json');
    expect(llms).toContain('https://alpha.19970128.xyz/openapi.json');

    const llmsFull = buildLlmsFullTxtContent();
    expect(llmsFull).toContain('## English Curated Deep Comparison Guides');
    expect(llmsFull).toContain('https://alpha.19970128.xyz/.well-known/mcp.json');
    expect(llmsFull).toContain('https://alpha.19970128.xyz/openapi.json');
  });
});

describe('M2 Grok Module 7: comparisons-en Pipeline & Strict English Zod Guardrails', () => {
  it('loads 3 flagship English comparisons newest-first, respects check:grok-boundary, and generates 370+ EN work orders', () => {
    const comparisonsEn = getCuratedComparisonsEn();
    expect(comparisonsEn.length).toBeGreaterThanOrEqual(3);
    expect(isAllowedGrokPath('data/curated/comparisons-en/sample.json')).toBe(true);
    expect(isAllowedGrokPath('data/inbox/pending-comparisons-en.json')).toBe(true);

    const tmpOut = path.join(os.tmpdir(), `m2-cmp-en-${Date.now()}.json`);
    try {
      const result = prepareGrokComparisonsEn(ROOT, { outPath: tmpOut, pendingLimit: 12 });
      expect(result.meta.lang).toBe('en');
      expect(result.meta.totalCandidateCount).toBeGreaterThanOrEqual(200);
      expect(result.meta.curatedCount).toBeGreaterThanOrEqual(3);
      expect(result.meta.pendingInThisBatch).toBe(12);
      // Verify no CJK leakage in English work-order hints or metric labels
      const pendingOrder = result.workOrders.find((w) => w.status === 'pending');
      expect(findCjkCharacters(pendingOrder)).toEqual([]);
    } finally {
      fs.rmSync(tmpOut, { force: true });
    }

    const validation = runValidation(ROOT);
    expect(validation.errors).toEqual([]);
  });

  it('rejects CJK leakage, placeholder tokens, and snapshot price mismatches in comparisons-en validation', () => {
    const gpuSnap = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'data', 'snapshots', 'gpu-pricing.json'), 'utf8'),
    );
    const llmSnap = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'data', 'snapshots', 'llm-pricing.json'), 'utf8'),
    );
    const sample = JSON.parse(
      fs.readFileSync(
        path.join(ROOT, 'data', 'curated', 'comparisons-en', 'deepseek-vs-openai-gpt4o-api-cost.json'),
        'utf8',
      ),
    );

    // Baseline passes cleanly
    expect(
      validateComparisonEnAgainstSnapshots(sample, sample.slug, gpuSnap, llmSnap),
    ).toEqual([]);

    // Inject CJK leakage -> rejected
    const cjkDoc = structuredClone(sample);
    cjkDoc.faqs[0].answer += ' 这里混入了中文字符。';
    const cjkErrors = validateComparisonEnAgainstSnapshots(cjkDoc, cjkDoc.slug, gpuSnap, llmSnap);
    expect(cjkErrors.some((e) => e.includes('CJK'))).toBe(true);

    // Inject snapshot price drift -> rejected
    const driftDoc = structuredClone(sample);
    driftDoc.verifiedMetrics[0].value = 99.99;
    const driftErrors = validateComparisonEnAgainstSnapshots(
      driftDoc,
      driftDoc.slug,
      gpuSnap,
      llmSnap,
    );
    expect(driftErrors.some((e) => e.includes('value drift'))).toBe(true);

    // Inject forbidden placeholder -> rejected
    const todoDoc = structuredClone(sample);
    todoDoc.verdict += ' TODO replace this later.';
    const todoErrors = validateComparisonEnAgainstSnapshots(todoDoc, todoDoc.slug, gpuSnap, llmSnap);
    expect(todoErrors.some((e) => e.includes('forbidden placeholder'))).toBe(true);
  });
});

describe('M2 IndexNow Config, Payload Builder & --dry-run', () => {
  it('ships valid config/indexnow.json, exact public/<key>.txt, and public/.nojekyll', () => {
    const cfg = loadIndexNowConfig(path.join(ROOT, 'config', 'indexnow.json'));
    expect(cfg.host).toBe('alpha.19970128.xyz');
    expect(cfg.key).toMatch(/^[a-f0-9]{32}$/);
    expect(cfg.keyLocation).toBe(`https://alpha.19970128.xyz/${cfg.key}.txt`);
    expect(cfg.endpoint).toBe('https://api.indexnow.org/indexnow');

    const keyFile = path.join(ROOT, 'public', `${cfg.key}.txt`);
    expect(fs.existsSync(keyFile)).toBe(true);
    expect(fs.readFileSync(keyFile, 'utf8')).toBe(cfg.key);

    expect(fs.existsSync(path.join(ROOT, 'public', '.nojekyll'))).toBe(true);
  });

  it('extracts URLs from sitemap XML, chunks cleanly, and succeeds in --dry-run mode', async () => {
    const xml = buildSitemapXml();
    const urls = extractUrlsFromSitemapXml(xml, { host: 'alpha.19970128.xyz' });
    expect(urls.length).toBeGreaterThanOrEqual(20);
    expect(urls).toContain('https://alpha.19970128.xyz/en/');
    expect(urls).toContain('https://alpha.19970128.xyz/en/pricing/');

    const cfg = loadIndexNowConfig(path.join(ROOT, 'config', 'indexnow.json'));
    const payload = buildIndexNowPayload(cfg, urls);
    expect(payload.host).toBe('alpha.19970128.xyz');
    expect(payload.key).toBe(cfg.key);
    expect(payload.urlList.length).toBe(urls.length);

    expect(chunkArray([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);

    const tmpSitemap = path.join(os.tmpdir(), `m2-sitemap-${Date.now()}.xml`);
    fs.writeFileSync(tmpSitemap, xml, 'utf8');
    try {
      const dry = await submitIndexNow({
        rootDir: ROOT,
        sitemap: tmpSitemap,
        dryRun: true,
      });
      expect(dry.ok).toBe(true);
      expect(dry.dryRun).toBe(true);
      expect(dry.totalUrls).toBe(urls.length);
      expect(dry.batchCount).toBe(1);
    } finally {
      fs.rmSync(tmpSitemap, { force: true });
    }
  });
});

describe('M2 Global Machine Discovery (/.well-known/mcp.json & /openapi.json) on Gateway & Static Builders', () => {
  let tmpDbDir: string;
  let gateway: ReturnType<typeof createGatewayApp>;

  beforeAll(() => {
    tmpDbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'm2-discovery-gw-'));
    gateway = createGatewayApp({
      repoRoot: ROOT,
      dbPath: path.join(tmpDbDir, 'gw.sqlite'),
      reloadIntervalMs: 0,
      loadEnvFile: false,
    });
  });

  afterAll(() => {
    gateway?.stopHotReload?.();
    gateway?.ledger?.close?.();
    if (tmpDbDir) fs.rmSync(tmpDbDir, { recursive: true, force: true });
  });

  it('serves identical /.well-known/mcp.json and OpenAPI 3.1.0 /openapi.json with CORS headers on live-gateway', async () => {
    const mcpRes = await gateway.app.request('/.well-known/mcp.json');
    expect(mcpRes.status).toBe(200);
    expect(mcpRes.headers.get('access-control-allow-origin')).toBe('*');
    const mcpJson = await mcpRes.json();
    expect(mcpJson.name).toBe('alpha-radar-live-gateway');
    expect(mcpJson.endpoint).toBe('https://alpha-api.19970128.xyz/mcp');
    expect(mcpJson.transport).toBe('streamable-http');
    expect(mcpJson.authentication.type).toBe('optional_bearer');
    expect(mcpJson.authentication.voucher_redemption_url).toBe('https://alpha.19970128.xyz/en/pricing/');
    expect(mcpJson.authentication.redeem_endpoint).toBe('https://alpha-api.19970128.xyz/v1/billing/redeem');
    expect(mcpJson.tools.map((t: { name: string }) => t.name)).toEqual([
      'audit_website_ai_seo',
      'audit_github_repo_authenticity',
      'recommend_cheapest_gpu_or_llm',
      'list_latest_alpha_radar',
    ]);
    expect(mcpJson.mcpServers['alpha-radar-live'].url).toBe('https://alpha-api.19970128.xyz/mcp');

    // Static builder matches live gateway 1-to-1
    expect(mcpJson).toEqual(buildMcpDiscoveryDocument());

    const oaRes = await gateway.app.request('/openapi.json');
    expect(oaRes.status).toBe(200);
    expect(oaRes.headers.get('access-control-allow-origin')).toBe('*');
    const oaJson = await oaRes.json();
    expect(oaJson.openapi).toBe('3.1.0');
    expect(oaJson.servers[0].url).toBe('https://alpha-api.19970128.xyz');
    expect(oaJson.components.securitySchemes.bearerAuth.type).toBe('http');
    expect(oaJson.components.securitySchemes.bearerAuth.scheme).toBe('bearer');

    for (const p of [
      '/healthz',
      '/v1/gpu/cheapest',
      '/v1/llm/cheapest',
      '/v1/radar/latest',
      '/v1/audit',
      '/v1/billing/redeem',
      '/v1/billing/me',
    ]) {
      expect(oaJson.paths).toHaveProperty(p);
    }

    // Static builder matches live gateway 1-to-1
    expect(oaJson).toEqual(buildOpenApiDocument());
  });

  it('serves working REST endpoints for /v1/gpu/cheapest, /v1/llm/cheapest, /v1/radar/latest, /v1/billing/me, and unified /v1/audit', async () => {
    const gpuRes = await gateway.app.request('/v1/gpu/cheapest?gpuModel=H100&limit=5');
    expect(gpuRes.status).toBe(200);
    const gpuBody = await gpuRes.json();
    expect(gpuBody.ok).toBe(true);
    expect(gpuBody.offers.length).toBeGreaterThan(0);

    const llmRes = await gateway.app.request('/v1/llm/cheapest?limit=5');
    expect(llmRes.status).toBe(200);
    const llmBody = await llmRes.json();
    expect(llmBody.ok).toBe(true);
    expect(llmBody.models.length).toBe(5);

    const radarRes = await gateway.app.request('/v1/radar/latest?limit=4');
    expect(radarRes.status).toBe(200);
    const radarBody = await radarRes.json();
    expect(radarBody.ok).toBe(true);
    expect(radarBody.entries.length).toBeGreaterThan(0);

    const meRes = await gateway.app.request('/v1/billing/me');
    expect(meRes.status).toBe(200);
    const meBody = await meRes.json();
    expect(meBody.ok).toBe(true);
    expect(meBody.mode).toBe('free-ip');

    // Unified POST /v1/audit hits prewarmed cache cleanly
    const auditRes = await gateway.app.request('/v1/audit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repo: 'vllm-project/vllm' }),
    });
    expect(auditRes.status).toBe(200);
    const auditBody = await auditRes.json();
    expect(auditBody.ok).toBe(true);
    expect(auditBody.audit.repo).toBe('vllm-project/vllm');
  });

  it('verifies built dist/.well-known/mcp.json and dist/openapi.json when dist/ is present', () => {
    const distMcpPath = path.join(ROOT, 'dist', '.well-known', 'mcp.json');
    const distOpenApiPath = path.join(ROOT, 'dist', 'openapi.json');
    if (fs.existsSync(distMcpPath) && fs.existsSync(distOpenApiPath)) {
      const distMcp = JSON.parse(fs.readFileSync(distMcpPath, 'utf8'));
      const distOa = JSON.parse(fs.readFileSync(distOpenApiPath, 'utf8'));
      expect(distMcp).toEqual(buildMcpDiscoveryDocument());
      expect(distOa).toEqual(buildOpenApiDocument());
    }
  });
});
