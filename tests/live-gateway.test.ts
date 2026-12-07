import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startGatewayServer } from '../packages/live-gateway/src/server.mjs';
import {
  DEFAULT_ALLOWED_ORIGINS,
  extractCallerIp,
  isLoopbackClientIp,
  isPublicClientIp,
  normalizeClientIp,
} from '../packages/live-gateway/src/app.mjs';
import {
  assertSafeUrl,
  isBlockedIp,
  safeFetch,
  SsrfError,
} from '../packages/live-gateway/src/security/ssrf.mjs';
import {
  buildGrokSandboxArgs,
  GROK_SANDBOX_FLAGS,
  runGrokDeepReview,
} from '../packages/live-gateway/src/grok-sandbox.mjs';
import { GatewayLedger } from '../packages/live-gateway/src/db/ledger.mjs';
import { installGatewayLaunchd } from '../scripts/install-gateway-launchd.mjs';
import {
  assertPathOutsideRepo,
  buildNpsEnvContent,
  resolveNpcReleaseSpec,
  setupNpsTunnel,
} from '../scripts/nps-tunnel-ctl.mjs';
import { prepareGrokPrewarmWorkOrder } from '../scripts/prepare-grok-prewarm.mjs';
import { runValidation, validatePrewarmedAudit } from '../scripts/validate-curated.mjs';
import { getDistributionChannels, getMonetizationConfig } from '../src/lib/monetization';
import { buildLlmsTxtContent, buildSitemapXml } from '../src/lib/seo';

const ROOT = process.cwd();
const prodMonetization = getMonetizationConfig();

function makeMockPublicFetch() {
  return async (url) => {
    const str = String(url);
    if (str === 'https://example-public.test/' || str === 'https://example-public.test') {
      return new Response(
        `<!doctype html><html><head>
          <title>Example Public Developer Docs | AI Compute Guide</title>
          <meta name="description" content="Comprehensive cloud GPU and AI API developer documentation with verified pricing tables and architecture guides.">
          <link rel="canonical" href="https://example-public.test/">
          <meta property="og:title" content="Example Public Docs">
          <meta property="og:description" content="Cloud GPU and AI API documentation">
          <meta name="twitter:card" content="summary_large_image">
          <script type="application/ld+json">{"@context":"https://schema.org","@type":"WebSite","name":"Example Public"}</script>
        </head><body><h1>Example Public Developer Documentation</h1><p>${'word '.repeat(160)}</p></body></html>`,
        { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } },
      );
    }
    if (str === 'https://example-public.test/llms.txt') {
      return new Response(
        '# Example Public\n\n> Concise AI summary.\n\n## Docs\n- [Home](https://example-public.test/): Main page\n- [API](https://example-public.test/api): API docs\n\n## Tools\n- [CLI](https://example-public.test/cli): CLI docs\n',
        { status: 200, headers: { 'content-type': 'text/plain' } },
      );
    }
    if (str === 'https://example-public.test/llms-full.txt') {
      return new Response('# Full reference\n' + 'details '.repeat(50), { status: 200 });
    }
    if (str === 'https://example-public.test/robots.txt') {
      return new Response(
        'User-agent: *\nAllow: /\nUser-agent: GPTBot\nAllow: /\nUser-agent: ClaudeBot\nAllow: /\nUser-agent: PerplexityBot\nAllow: /\nUser-agent: OAI-SearchBot\nAllow: /\nSitemap: https://example-public.test/sitemap.xml\n',
        { status: 200 },
      );
    }
    if (str === 'https://api.github.com/repos/demo-org/hardcore-engine') {
      return new Response(
        JSON.stringify({
          full_name: 'demo-org/hardcore-engine',
          name: 'hardcore-engine',
          html_url: 'https://github.com/demo-org/hardcore-engine',
          description: 'High-throughput 70B LLM inference engine in Rust and CUDA',
          stargazers_count: 4200,
          forks_count: 380,
          open_issues_count: 42,
          language: 'Rust',
          size: 8500,
          license: { spdx_id: 'Apache-2.0' },
          topics: ['llm', 'inference', 'vllm', '70b'],
          created_at: new Date(Date.now() - 40 * 86_400_000).toISOString(),
          pushed_at: new Date().toISOString(),
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (str === 'https://api.github.com/repos/demo-org/hardcore-engine/contents') {
      return new Response(
        JSON.stringify([
          { name: 'src', type: 'dir' },
          { name: 'tests', type: 'dir' },
          { name: 'Cargo.toml', type: 'file' },
          { name: '.github', type: 'dir' },
          { name: 'LICENSE', type: 'file' },
          { name: 'README.md', type: 'file' },
        ]),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response('Not Found', { status: 404 });
  };
}

describe('DNS-level SSRF Protection Guard', () => {
  it('blocks loopback, private RFC1918, cloud metadata, CGNAT, IPv6 ULA/link-local, IPv4-mapped IPv6, and non-HTTP protocols', async () => {
    const blockedUrls = [
      'http://127.0.0.1/',
      'http://127.0.0.1:18787/healthz',
      'http://localhost/admin',
      'http://sub.localhost/',
      'http://10.0.0.1/',
      'http://172.16.0.1/',
      'http://192.168.1.1/',
      'http://169.254.169.254/latest/meta-data/',
      'http://0.0.0.0/',
      'http://100.64.0.1/',
      'http://[::1]/',
      'http://[fc00::1]/',
      'http://[fd12:3456::1]/',
      'http://[fe80::1]/',
      'http://[::ffff:127.0.0.1]/',
      'http://[::ffff:169.254.169.254]/',
      'http://metadata.google.internal/',
      'file:///etc/passwd',
      'ftp://example.com/file',
      'https://user:pass@example.com/',
    ];

    for (const url of blockedUrls) {
      await expect(
        assertSafeUrl(url, { dnsLookup: async () => [{ address: '93.184.216.34' }] }),
      ).rejects.toThrow(SsrfError);
    }

    expect(isBlockedIp('93.184.216.34')).toBe(false);
    expect(isBlockedIp('2606:2800:220:1:248:1893:25c8:1946')).toBe(false);
    expect(isBlockedIp('::ffff:127.0.0.1')).toBe(true);
    expect(isBlockedIp('169.254.169.254')).toBe(true);
  });

  it('blocks public hostnames whose DNS records resolve to private/loopback IPs', async () => {
    await expect(
      assertSafeUrl('https://evil-rebind.example.com/', {
        dnsLookup: async () => [{ address: '93.184.216.34' }, { address: '10.0.0.8' }],
      }),
    ).rejects.toThrow(/blocked private\/reserved IP/i);

    await expect(
      assertSafeUrl('https://ipv6-rebind.example.com/', {
        dnsLookup: async () => [{ address: '::ffff:127.0.0.1' }],
      }),
    ).rejects.toThrow(/blocked private\/reserved IP/i);
  });

  it('re-validates every 3xx redirect hop and blocks redirects to internal/metadata IPs', async () => {
    const redirectFetch = async () =>
      new Response(null, {
        status: 302,
        headers: { location: 'http://169.254.169.254/latest/meta-data/' },
      });

    await expect(
      safeFetch('https://public-redirector.example.com/start', {
        dnsLookup: async () => [{ address: '93.184.216.34' }],
        fetchImpl: redirectFetch,
      }),
    ).rejects.toThrow(SsrfError);
  });

  it('rejects responses larger than 2 MB and aborts on timeout', async () => {
    const hugeBodyFetch = async () =>
      new Response('x'.repeat(2 * 1024 * 1024 + 512), { status: 200 });

    await expect(
      safeFetch('https://huge.example.com/', {
        dnsLookup: async () => [{ address: '93.184.216.34' }],
        fetchImpl: hugeBodyFetch,
      }),
    ).rejects.toThrow(/maximum allowed size/i);

    const slowFetch = async (_url, opts) =>
      new Promise((_resolve, reject) => {
        opts.signal.addEventListener('abort', () => {
          const e = new Error('Aborted');
          e.name = 'AbortError';
          reject(e);
        });
      });

    await expect(
      safeFetch('https://slow.example.com/', {
        dnsLookup: async () => [{ address: '93.184.216.34' }],
        fetchImpl: slowFetch,
        timeoutMs: 500,
      }),
    ).rejects.toThrow(/timed out/i);
  });
});

describe('Live Gateway HTTP API, SQLite Quota Ledger, Billing & Streamable HTTP MCP', () => {
  let tmpDir;
  let dbPath;
  let running;
  const rapidSecret = 'test-rapidapi-proxy-secret-2026';
  const billingSecret = 'test-billing-hmac-secret-2026';

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'alpha-live-gw-test-'));
    dbPath = path.join(tmpDir, 'gateway-test.sqlite');

    running = await startGatewayServer({
      host: '127.0.0.1',
      port: 0, // Ephemeral random free port — never conflicts with daemon 18787
      dbPath,
      freeDailyLimit: 3,
      loadEnvFile: false,
      silent: true,
      rapidApiProxySecret: rapidSecret,
      billingSecret,
      auditOptions: {
        dnsLookup: async () => [{ address: '93.184.216.34' }],
        fetchImpl: makeMockPublicFetch(),
      },
      grokOptions: {
        execFileImpl: async (_bin, _args, _opts) => ({
          stdout: JSON.stringify({
            executiveSummary:
              'Site has strong technical SEO and llms.txt compliance; prioritize JSON-LD expansion.',
            aiCitationReadiness: 'high',
            topPriorities: ['Add Organization + FAQPage JSON-LD', 'Maintain llms-full.txt freshness'],
            monetizationImpact: 'Higher citation share in Perplexity & ChatGPT search increases qualified developer traffic.',
            confidence: 0.91,
          }),
        }),
      },
    });
  });

  afterAll(async () => {
    if (running) await running.close();
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('serves /healthz and /v1/meta with synced prewarmed audits and snapshot telemetry', async () => {
    const hRes = await fetch(`${running.baseUrl}/healthz`);
    expect(hRes.status).toBe(200);
    const health = await hRes.json();
    expect(health.ok).toBe(true);
    expect(health.prewarmedAuditsCount).toBeGreaterThanOrEqual(3);
    expect(health.snapshots.gpuOffers).toBeGreaterThan(0);

    const mRes = await fetch(`${running.baseUrl}/v1/meta`);
    expect(mRes.status).toBe(200);
    const meta = await mRes.json();
    expect(meta.mcpTools).toEqual([
      'audit_website_ai_seo',
      'audit_github_repo_authenticity',
      'recommend_cheapest_gpu_or_llm',
      'list_latest_alpha_radar',
    ]);
    expect(meta.prewarmedCache.totalCached).toBeGreaterThanOrEqual(3);
  });

  it('blocks SSRF targets on POST /v1/audit/seo-geo with HTTP 403 before consuming quota', async () => {
    const res = await fetch(`${running.baseUrl}/v1/audit/seo-geo`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': '203.0.113.10',
      },
      body: JSON.stringify({ url: 'http://169.254.169.254/latest/meta-data/' }),
    });
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.ok).toBe(false);
    expect(body.error).toBe('SSRF_BLOCKED');

    // Confirm quota was not deducted
    const qRes = await fetch(`${running.baseUrl}/v1/quota`, {
      headers: { 'X-Forwarded-For': '203.0.113.10' },
    });
    const qData = await qRes.json();
    expect(qData.used).toBe(0);
    expect(qData.remaining).toBe(3);
  });

  it('enforces 3/day free anonymous IP limit, hides remediation templates, and returns 429 on 4th call', async () => {
    const testIp = '198.51.100.42';
    for (let i = 1; i <= 3; i += 1) {
      const res = await fetch(`${running.baseUrl}/v1/audit/seo-geo`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': testIp,
        },
        body: JSON.stringify({ url: 'https://alpha.19970128.xyz/' }),
      });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.ok).toBe(true);
      expect(data.tier).toBe('free');
      expect(data.cacheHit).toBe(true);
      expect(data.audit.overallScore).toBe(100);
      expect(data.audit.remediationTemplates).toBeUndefined();
      expect(data.unlockHint).toBeDefined();
      expect(data.quota.remaining).toBe(3 - i);
    }

    // 4th call hits 429
    const blocked = await fetch(`${running.baseUrl}/v1/audit/seo-geo`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': testIp,
      },
      body: JSON.stringify({ url: 'https://example-public.test/' }),
    });
    expect(blocked.status).toBe(429);
    const blockedJson = await blocked.json();
    expect(blockedJson.error).toBe('FREE_QUOTA_EXCEEDED');
  });

  it('deducts credits on ak_live_ paid API key, unlocks full remediation templates & Grok review, and returns 402 when exhausted', async () => {
    const created = running.ledger.createApiKey({ credits: 4, label: 'unit-test-pro' });
    expect(created.apiKey.startsWith('ak_live_')).toBe(true);

    // 1 credit live audit
    const res1 = await fetch(`${running.baseUrl}/v1/audit/seo-geo`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${created.apiKey}`,
      },
      body: JSON.stringify({ url: 'https://example-public.test/' }),
    });
    expect(res1.status).toBe(200);
    const body1 = await res1.json();
    expect(body1.ok).toBe(true);
    expect(body1.tier).toBe('api-key');
    expect(body1.cacheHit).toBe(false);
    expect(body1.audit.overallScore).toBeGreaterThanOrEqual(80);
    expect(body1.audit.remediationTemplates).toBeDefined();
    expect(body1.quota.creditsRemaining).toBe(3);

    // 3 credits with deepAiReview: true -> remaining = 0
    const res2 = await fetch(`${running.baseUrl}/v1/audit/seo-geo`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${created.apiKey}`,
      },
      body: JSON.stringify({ url: 'https://example-public.test/', deepAiReview: true }),
    });
    expect(res2.status).toBe(200);
    const body2 = await res2.json();
    expect(body2.grokDeepReview.available).toBe(true);
    expect(body2.grokDeepReview.toolsDisabled).toBe(true);
    expect(body2.grokDeepReview.review.aiCitationReadiness).toBe('high');
    expect(body2.quota.creditsRemaining).toBe(0);

    // Next call returns 402 Insufficient Credits
    const res3 = await fetch(`${running.baseUrl}/v1/audit/seo-geo`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${created.apiKey}`,
      },
      body: JSON.stringify({ url: 'https://example-public.test/' }),
    });
    expect(res3.status).toBe(402);
    const body3 = await res3.json();
    expect(body3.error).toBe('INSUFFICIENT_CREDITS');
  });

  it('authorizes RapidAPI proxy secret requests and unlocks full remediation templates', async () => {
    const res = await fetch(`${running.baseUrl}/v1/audit/seo-geo`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-RapidAPI-Proxy-Secret': rapidSecret,
        'X-RapidAPI-User': 'rapid-customer-01',
      },
      body: JSON.stringify({ url: 'https://example-public.test/' }),
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(true);
    expect(data.tier).toBe('rapidapi');
    expect(data.audit.remediationTemplates).toBeDefined();
    expect(data.quota.meteredBy).toBe('RapidAPI');
  });

  it('audits GitHub repos with anti-wrapper score + outbound GPU monetization links and runs /v1/advisor/compute', async () => {
    const ghRes = await fetch(`${running.baseUrl}/v1/audit/github-repo`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-RapidAPI-Proxy-Secret': rapidSecret,
      },
      body: JSON.stringify({ repo: 'demo-org/hardcore-engine' }),
    });
    expect(ghRes.status).toBe(200);
    const ghData = await ghRes.json();
    expect(ghData.ok).toBe(true);
    expect(ghData.audit.wrapperRiskScore).toBeLessThanOrEqual(3);
    expect(ghData.audit.verdictTag).toBe('hardcore-alpha');
    expect(ghData.audit.gpuRecommendations.length).toBeGreaterThan(0);
    expect(ghData.audit.gpuRecommendations[0].outboundUrl).toMatch(/^https:\/\//);

    const advRes = await fetch(`${running.baseUrl}/v1/advisor/compute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        paramsBillions: 70,
        quantization: 'INT4',
        contextLength: 8192,
        concurrency: 4,
        dailyTokensMillions: 25,
      }),
    });
    expect(advRes.status).toBe(200);
    const advData = await advRes.json();
    expect(advData.ok).toBe(true);
    expect(advData.advisor.vram.totalVramGb).toBeGreaterThan(40);
    expect(advData.advisor.cheapestGpu).not.toBeNull();
    expect(advData.advisor.cheapestApi).not.toBeNull();
    expect(advData.advisor.breakeven.breakevenDailyMillionsTokens).toBeGreaterThan(0);
  });

  it('verifies billing webhook HMAC signatures idempotently and redeems one-time codes safely', async () => {
    const payloadStr = JSON.stringify({
      provider: 'skillpay',
      orderId: 'ORD-2026-9991',
      credits: 75,
      email: 'buyer@example.com',
    });

    // Reject invalid signature
    const badRes = await fetch(`${running.baseUrl}/v1/billing/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-SkillPay-Signature': 'deadbeef',
      },
      body: payloadStr,
    });
    expect(badRes.status).toBe(401);

    // Accept valid HMAC-SHA256 signature
    const validSig = crypto.createHmac('sha256', billingSecret).update(payloadStr).digest('hex');
    const okRes = await fetch(`${running.baseUrl}/v1/billing/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-SkillPay-Signature': validSig,
      },
      body: payloadStr,
    });
    expect(okRes.status).toBe(200);
    const grant1 = await okRes.json();
    expect(grant1.ok).toBe(true);
    expect(grant1.duplicate).toBe(false);
    expect(grant1.creditsGranted).toBe(75);
    expect(grant1.apiKey.startsWith('ak_live_')).toBe(true);

    // Duplicate webhook is idempotent
    const dupRes = await fetch(`${running.baseUrl}/v1/billing/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-SkillPay-Signature': validSig,
      },
      body: payloadStr,
    });
    const grant2 = await dupRes.json();
    expect(grant2.duplicate).toBe(true);
    expect(grant2.apiKey).toBeNull();

    // Redemption code flow
    const minted = running.ledger.createRedemptionCode({ credits: 30, provider: 'gumroad' });
    const redeem1 = await fetch(`${running.baseUrl}/v1/billing/redeem`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: minted.code }),
    });
    expect(redeem1.status).toBe(200);
    const rData1 = await redeem1.json();
    expect(rData1.ok).toBe(true);
    expect(rData1.creditsGranted).toBe(30);
    expect(rData1.apiKey.startsWith('ak_live_')).toBe(true);

    // Second redeem fails 409
    const redeem2 = await fetch(`${running.baseUrl}/v1/billing/redeem`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: minted.code }),
    });
    expect(redeem2.status).toBe(409);
  });

  it('handles Streamable HTTP MCP initialize, tools/list (4 tools), and tools/call with shared quota ledger', async () => {
    const mcpHeaders = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };

    const initRes = await fetch(`${running.baseUrl}/mcp`, {
      method: 'POST',
      headers: mcpHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'vitest-mcp-client', version: '1.0.0' },
        },
      }),
    });
    expect(initRes.status).toBe(200);
    const initJson = await initRes.json();
    expect(initJson.result.serverInfo.name).toBe('alpha-radar-live-gateway');

    const listRes = await fetch(`${running.baseUrl}/mcp`, {
      method: 'POST',
      headers: mcpHeaders,
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
    });
    expect(listRes.status).toBe(200);
    const listJson = await listRes.json();
    const toolNames = listJson.result.tools.map((t) => t.name);
    expect(toolNames).toEqual([
      'audit_website_ai_seo',
      'audit_github_repo_authenticity',
      'recommend_cheapest_gpu_or_llm',
      'list_latest_alpha_radar',
    ]);

    // Call recommend_cheapest_gpu_or_llm
    const computeCall = await fetch(`${running.baseUrl}/mcp`, {
      method: 'POST',
      headers: mcpHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'recommend_cheapest_gpu_or_llm',
          arguments: { paramsBillions: 32, quantization: 'INT4', dailyTokensMillions: 15 },
        },
      }),
    });
    expect(computeCall.status).toBe(200);
    const computePayload = JSON.parse((await computeCall.json()).result.content[0].text);
    expect(computePayload.vram.totalVramGb).toBeGreaterThan(15);
    expect(computePayload.cheapestGpu).not.toBeNull();

    // Call list_latest_alpha_radar
    const radarCall = await fetch(`${running.baseUrl}/mcp`, {
      method: 'POST',
      headers: mcpHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'list_latest_alpha_radar', arguments: { limit: 4 } },
      }),
    });
    const radarPayload = JSON.parse((await radarCall.json()).result.content[0].text);
    expect(radarPayload.entries.length).toBeGreaterThan(0);

    // Call audit_website_ai_seo via MCP with paid API key -> verifies credit deduction
    const mcpKey = running.ledger.createApiKey({ credits: 5, label: 'mcp-user' });
    const seoCall = await fetch(`${running.baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        ...mcpHeaders,
        Authorization: `Bearer ${mcpKey.apiKey}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: {
          name: 'audit_website_ai_seo',
          arguments: { url: 'https://alpha.19970128.xyz/' },
        },
      }),
    });
    const seoPayload = JSON.parse((await seoCall.json()).result.content[0].text);
    expect(seoPayload.cacheHit).toBe(true);
    expect(seoPayload.result.overallScore).toBe(100);
    expect(seoPayload.quota.creditsRemaining).toBe(4);
  });
});

describe('Grok Sandbox Isolation, Launchd/NPS Dry-Run & Module 6 Prewarmed Validation', () => {
  it('enforces tool-disabled Grok CLI flags, empty temp cwd outside repo, and strict Zod output', async () => {
    const args = buildGrokSandboxArgs({
      finalUrl: 'https://example.com/',
      overallScore: 72,
      grade: 'C',
      categoryScores: {},
      signals: {},
      issues: [],
    });
    for (const flag of GROK_SANDBOX_FLAGS) {
      expect(args).toContain(flag);
    }

    let observedCwd = '';
    let cwdWasEmpty = false;
    const result = await runGrokDeepReview(
      { finalUrl: 'https://example.com/', overallScore: 80, grade: 'B' },
      {
        execFileImpl: async (_bin, passedArgs, opts) => {
          observedCwd = opts.cwd;
          cwdWasEmpty = fs.readdirSync(opts.cwd).length === 0;
          expect(passedArgs).toContain('--tools');
          expect(passedArgs[passedArgs.indexOf('--tools') + 1]).toBe('');
          expect(passedArgs).toContain('--disable-web-search');
          expect(passedArgs).toContain('--no-memory');
          expect(passedArgs).toContain('--no-subagents');
          return {
            stdout: JSON.stringify({
              executiveSummary: 'Good baseline SEO; deploy llms.txt and explicit AI bot allow rules.',
              aiCitationReadiness: 'medium',
              topPriorities: ['Publish /llms.txt', 'Add Schema.org WebSite JSON-LD'],
              monetizationImpact: 'Improves AI search visibility and organic API signups.',
              confidence: 0.88,
            }),
          };
        },
      },
    );

    expect(result.available).toBe(true);
    expect(result.toolsDisabled).toBe(true);
    expect(cwdWasEmpty).toBe(true);
    expect(fs.existsSync(observedCwd)).toBe(false); // Cleaned up in finally
  });

  it('generates valid launchd & NPS tunnel plists in dry-run mode and forbids writing NPS secrets inside repo', () => {
    const gwDry = installGatewayLaunchd({
      dryRun: true,
      repoDir: '/tmp/example-alpha-repo',
      host: '127.0.0.1',
      port: 18787,
    });
    expect(gwDry.ok).toBe(true);
    expect(gwDry.plistXml).toContain('<string>com.lucky.alpha-live-gateway</string>');
    expect(gwDry.plistXml).toContain('<key>RunAtLoad</key>\n  <true/>');
    expect(gwDry.plistXml).toContain('<key>KeepAlive</key>\n  <true/>');
    expect(gwDry.plistXml).toContain('<string>18787</string>');

    for (const flavor of ['djylb', 'yisier', 'ehang']) {
      const spec = resolveNpcReleaseSpec(flavor, { platform: 'darwin', arch: 'arm64' });
      expect(spec.assetPattern).toBe('darwin_arm64_client');
      expect(spec.apiUrl).toContain('api.github.com/repos/');
    }

    const envText = buildNpsEnvContent({ server: 'us-vps.example.com:8024', vkey: 'secret-vkey-123' });
    expect(envText).toContain('NPS_SERVER=us-vps.example.com:8024');
    expect(envText).toContain('NPS_VKEY=secret-vkey-123');

    const npcDry = setupNpsTunnel({
      dryRun: true,
      server: 'us-vps.example.com:8024',
      vkey: 'super-secret-vkey',
      homeDir: os.tmpdir(),
    });
    expect(npcDry.ok).toBe(true);
    expect(npcDry.plistXml).toContain('com.lucky.alpha-npc-tunnel');
    expect(npcDry.plistXml).not.toContain('super-secret-vkey'); // Never leak vkey in plist XML

    expect(() => assertPathOutsideRepo(path.join(ROOT, 'nps.env'), ROOT)).toThrow(/Security violation/i);
  });

  it('validates Module 6 prewarmed audits with Zod, rejects XSS/placeholders/private targets, and updates SEO & monetization channels', () => {
    const repoCheck = runValidation(ROOT);
    expect(repoCheck.errors).toEqual([]);
    expect(repoCheck.checkedFiles).toBeGreaterThanOrEqual(20);

    const badDoc = {
      slug: 'bad-prewarm',
      kind: 'seo-geo',
      target: 'http://127.0.0.1:8080/',
      title: 'Bad Localhost Audit Target',
      updatedAt: '2026-12-07',
      overallScore: 50,
      grade: 'D',
      summary: 'TODO placeholder summary that should definitely be blocked by validator checks.',
      highlights: ['Contains <script>alert(1)</script> injection', 'Second highlight text here'],
      recommendedProviderId: 'non-existent-cloud',
      auditPayload: {},
      remediationTemplates: {},
    };
    const errs = validatePrewarmedAudit(badDoc, 'bad-prewarm', prodMonetization);
    expect(errs.some((e) => e.includes('https://'))).toBe(true);
    expect(errs.some((e) => e.includes('private or loopback'))).toBe(true);
    expect(errs.some((e) => e.includes('forbidden placeholder'))).toBe(true);
    expect(errs.some((e) => e.includes('<script>'))).toBe(true);
    expect(errs.some((e) => e.includes('config/monetization.json'))).toBe(true);

    const testPrewarmOut = path.join(os.tmpdir(), `alpha-prewarm-test-${Date.now()}.json`);
    try {
      const { payload } = prepareGrokPrewarmWorkOrder(ROOT, { outPath: testPrewarmOut });
      expect(payload.meta.doneCount).toBeGreaterThanOrEqual(3);
    } finally {
      fs.rmSync(testPrewarmOut, { force: true });
    }

    const channels = getDistributionChannels();
    expect(channels).toHaveProperty('liveApiBaseUrl');
    expect(channels.liveApiBaseUrl).toBe('https://alpha-api.19970128.xyz');
    expect(channels).toHaveProperty('rapidApiUrl');

    expect(buildSitemapXml()).toContain('<loc>https://alpha.19970128.xyz/live-audit/</loc>');
    expect(buildLlmsTxtContent()).toContain('https://alpha.19970128.xyz/live-audit/');
    expect(buildSitemapXml()).not.toContain('/alpha-radar-hub/');
    expect(buildLlmsTxtContent()).not.toContain('/alpha-radar-hub/');

    // Verify in-memory ledger stats & key revoke flow directly
    const memLedger = new GatewayLedger({ dbPath: ':memory:' });
    const k = memLedger.createApiKey({ credits: 10, label: 'revoke-test' });
    expect(memLedger.revokeApiKey(k.keyPrefix).revokedCount).toBe(1);
    expect(memLedger.lookupApiKey(k.apiKey)?.revoked).toBe(true);
    memLedger.close();
  });

  it('allows https://alpha.19970128.xyz in CORS and safely extracts real public visitor IP behind loopback tunnel without trusting spoofed headers from untrusted peers', async () => {
    expect(DEFAULT_ALLOWED_ORIGINS).toContain('https://alpha.19970128.xyz');
    expect(DEFAULT_ALLOWED_ORIGINS).toContain('https://zghmvpgoogle.github.io');

    // Helper checks: loopback, IPv4-mapped IPv6, private vs public classification
    expect(normalizeClientIp('::ffff:127.0.0.1')).toBe('127.0.0.1');
    expect(normalizeClientIp('[2606:4700:4700::1111]:443')).toBe('2606:4700:4700::1111');
    expect(isLoopbackClientIp('127.0.0.1')).toBe(true);
    expect(isLoopbackClientIp('::1')).toBe(true);
    expect(isLoopbackClientIp('::ffff:127.0.0.1')).toBe(true);
    expect(isLoopbackClientIp('45.91.81.96')).toBe(false);
    expect(isPublicClientIp('8.8.8.8')).toBe(true);
    expect(isPublicClientIp('2606:4700:4700::1111')).toBe(true);
    expect(isPublicClientIp('127.0.0.1')).toBe(false);
    expect(isPublicClientIp('10.0.0.5')).toBe(false);
    expect(isPublicClientIp('192.168.1.20')).toBe(false);
    expect(isPublicClientIp('172.20.0.1')).toBe(false);
    expect(isPublicClientIp('169.254.169.254')).toBe(false);
    expect(isPublicClientIp('fe80::1')).toBe(false);
    expect(isPublicClientIp('fd00::1')).toBe(false);

    const makeMockCtx = (socketRemoteAddress, headers) => {
      const normalized = new Map(
        Object.entries(headers || {}).map(([k, v]) => [k.toLowerCase(), v]),
      );
      return {
        env: { incoming: { socket: { remoteAddress: socketRemoteAddress } } },
        req: { header: (name) => normalized.get(name.toLowerCase()) || '' },
      };
    };

    // 1. Loopback socket (127.0.0.1 / ::1 / ::ffff:127.0.0.1) behind Nginx + npc tunnel:
    //    Prioritizes valid public X-Real-IP over potentially spoofed X-Forwarded-For
    expect(
      extractCallerIp(
        makeMockCtx('127.0.0.1', {
          'X-Real-IP': '1.1.1.1',
          'X-Forwarded-For': '9.9.9.9, 1.1.1.1',
        }),
      ),
    ).toBe('1.1.1.1');

    //    Skips private/loopback/invalid entries in X-Real-IP / X-Forwarded-For to pick first valid public IP
    expect(
      extractCallerIp(
        makeMockCtx('::ffff:127.0.0.1', {
          'X-Real-IP': '10.0.0.2',
          'X-Forwarded-For': 'not-an-ip, 127.0.0.1, 192.168.0.10, 8.8.4.4, 45.91.81.96',
        }),
      ),
    ).toBe('8.8.4.4');

    //    IPv6 loopback ::1 with IPv6 public visitor
    expect(
      extractCallerIp(
        makeMockCtx('::1', {
          'X-Real-IP': '2606:4700:4700::1111',
        }),
      ),
    ).toBe('2606:4700:4700::1111');

    //    Falls back to loopback socket IP when forwarded headers contain only private/invalid values
    expect(
      extractCallerIp(
        makeMockCtx('127.0.0.1', {
          'X-Real-IP': '10.0.0.1',
          'X-Forwarded-For': '192.168.1.1, 127.0.0.1',
        }),
      ),
    ).toBe('127.0.0.1');

    // 2. Non-loopback untrusted TCP peer: MUST IGNORE spoofed X-Real-IP / X-Forwarded-For headers
    expect(
      extractCallerIp(
        makeMockCtx('198.51.100.77', {
          'X-Real-IP': '8.8.8.8',
          'X-Forwarded-For': '1.1.1.1',
          'CF-Connecting-IP': '9.9.9.9',
        }),
      ),
    ).toBe('198.51.100.77');

    // 3. Non-loopback explicitly trusted proxy IP: accepts valid public forwarded IP
    expect(
      extractCallerIp(
        makeMockCtx('45.91.81.96', { 'X-Real-IP': '8.8.8.8' }),
        { trustedProxies: new Set(['45.91.81.96']) },
      ),
    ).toBe('8.8.8.8');

    // 4. Live HTTP verification: CORS origin + independent per-visitor quota buckets behind 127.0.0.1 tunnel
    const isolated = await startGatewayServer({
      host: '127.0.0.1',
      port: 0,
      dbPath: ':memory:',
      loadEnvFile: false,
      silent: true,
      auditOptions: {
        fetchImpl: makeMockPublicFetch(),
        dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
      },
    });
    try {
      const corsAlpha = await fetch(`${isolated.baseUrl}/healthz`, {
        headers: { Origin: 'https://alpha.19970128.xyz' },
      });
      expect(corsAlpha.headers.get('access-control-allow-origin')).toBe('https://alpha.19970128.xyz');

      const corsLegacy = await fetch(`${isolated.baseUrl}/healthz`, {
        headers: { Origin: 'https://zghmvpgoogle.github.io' },
      });
      expect(corsLegacy.headers.get('access-control-allow-origin')).toBe('https://zghmvpgoogle.github.io');

      const corsEvil = await fetch(`${isolated.baseUrl}/healthz`, {
        headers: { Origin: 'https://evil.example' },
      });
      expect(corsEvil.headers.get('access-control-allow-origin')).toBeFalsy();

      // Visitor A consumes 1 free audit via X-Real-IP -> remaining 2
      const vA = await fetch(`${isolated.baseUrl}/v1/audit/seo-geo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Real-IP': '1.1.1.1' },
        body: JSON.stringify({ url: 'https://alpha.19970128.xyz/' }),
      });
      expect(vA.status).toBe(200);
      expect((await vA.json()).quota.remaining).toBe(2);

      // Visitor B via same 127.0.0.1 socket with different X-Real-IP still has full 3 remaining
      const qB = await fetch(`${isolated.baseUrl}/v1/quota`, {
        headers: { 'X-Real-IP': '8.8.8.8' },
      });
      expect(qB.status).toBe(200);
      expect((await qB.json()).remaining).toBe(3);
    } finally {
      await isolated.close();
    }
  });
});
