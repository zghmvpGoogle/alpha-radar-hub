import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildComparisonCandidatePool,
  detectPriceDriftForComparison,
  prepareGrokComparisons,
} from '../scripts/prepare-grok-comparisons.mjs';
import { prepareGrokPrewarmWorkOrder } from '../scripts/prepare-grok-prewarm.mjs';
import { prepareGrokCardsWorkOrder } from '../scripts/prepare-grok-cards.mjs';
import {
  assertVoucherOutputOutsideRepo,
  runGatewayVouchersCli,
} from '../scripts/gateway-vouchers.mjs';
import { triggerLocalGatewayReload } from '../scripts/grok-pipeline.mjs';
import { isDirectLoopbackRequest } from '../packages/live-gateway/src/app.mjs';
import { startGatewayServer } from '../packages/live-gateway/src/server.mjs';
import { getDistributionChannels } from '../src/lib/monetization';
import { buildLlmsTxtContent, buildSitemapXml } from '../src/lib/seo';

const ROOT = process.cwd();

describe('M1 Dynamic Work-Order Engines (200+ Comparisons, Price Drift, Prewarm & Cards)', () => {
  it('derives 200+ deduplicated high-intent comparisons across GPU, LLM tiers (1k/10k/50k/200k), and 8B..671B self-host breakeven, respecting --pending-limit', () => {
    const gpuSnapshot = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'data', 'snapshots', 'gpu-pricing.json'), 'utf8'),
    );
    const llmSnapshot = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'data', 'snapshots', 'llm-pricing.json'), 'utf8'),
    );

    const pool = buildComparisonCandidatePool(gpuSnapshot, llmSnapshot, new Set());
    expect(pool.length).toBeGreaterThanOrEqual(200);

    const slugs = new Set(pool.map((c) => c.slug));
    expect(slugs.size).toBe(pool.length);

    // Check all 4 LLM daily request tiers exist
    const dailyReqs = new Set(
      pool
        .filter((c) => c.category === 'llm-vs-llm')
        .map((c) => c.derivedCalculations?.dailyRequests)
        .filter(Boolean),
    );
    expect(dailyReqs.has(1000)).toBe(true);
    expect(dailyReqs.has(10000)).toBe(true);
    expect(dailyReqs.has(50000)).toBe(true);
    expect(dailyReqs.has(200000)).toBe(true);

    // Check 8B / 14B / 32B / 70B / 671B self-host breakeven coverage
    const modelSizes = new Set(
      pool
        .filter((c) => c.category === 'self-host-vs-api')
        .map((c) => c.derivedCalculations?.modelSizeLabel)
        .filter(Boolean),
    );
    for (const size of ['8B', '14B', '32B', '70B', '671B']) {
      expect(modelSizes.has(size)).toBe(true);
    }

    // Check default pendingLimit=15 and custom pendingLimit=7
    const tmpOutDefault = path.join(os.tmpdir(), `m1-cmp-default-${Date.now()}.json`);
    const tmpOutSeven = path.join(os.tmpdir(), `m1-cmp-seven-${Date.now()}.json`);
    try {
      const resDefault = prepareGrokComparisons(ROOT, { outPath: tmpOutDefault });
      expect(resDefault.meta.totalCandidateCount).toBeGreaterThanOrEqual(200);
      expect(resDefault.meta.pendingInThisBatch).toBe(15);
      expect(resDefault.meta.pendingLimitApplied).toBe(15);

      const resSeven = prepareGrokComparisons(ROOT, { outPath: tmpOutSeven, pendingLimit: 7 });
      expect(resSeven.meta.pendingInThisBatch).toBe(7);
      expect(resSeven.meta.totalCandidateCount).toBe(resDefault.meta.totalCandidateCount);
    } finally {
      fs.rmSync(tmpOutDefault, { force: true });
      fs.rmSync(tmpOutSeven, { force: true });
    }
  });

  it('re-queues curated comparisons older than 14 days whose underlying snapshot price drifted by >5%', () => {
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'm1-drift-repo-'));
    try {
      const snapDir = path.join(tmpRepo, 'data', 'snapshots');
      const curatedDir = path.join(tmpRepo, 'data', 'curated', 'comparisons');
      const inboxDir = path.join(tmpRepo, 'data', 'inbox');
      fs.mkdirSync(snapDir, { recursive: true });
      fs.mkdirSync(curatedDir, { recursive: true });
      fs.mkdirSync(inboxDir, { recursive: true });

      const gpuSnap = JSON.parse(
        fs.readFileSync(path.join(ROOT, 'data', 'snapshots', 'gpu-pricing.json'), 'utf8'),
      );
      const llmSnap = JSON.parse(
        fs.readFileSync(path.join(ROOT, 'data', 'snapshots', 'llm-pricing.json'), 'utf8'),
      );
      fs.writeFileSync(path.join(snapDir, 'gpu-pricing.json'), JSON.stringify(gpuSnap));
      fs.writeFileSync(path.join(snapDir, 'llm-pricing.json'), JSON.stringify(llmSnap));

      // Copy an existing curated comparison and simulate 20-day age + 20% price drift
      const sampleFile = 'rtx-4090-vs-a100-80gb-cloud-pricing.json';
      const curatedDoc = JSON.parse(
        fs.readFileSync(path.join(ROOT, 'data', 'curated', 'comparisons', sampleFile), 'utf8'),
      );
      // Sync curatedDoc's verifiedMetrics to exact current snapshot baseline first
      const gpuById = new Map(gpuSnap.offers.map((o) => [o.id, o]));
      const llmById = new Map(llmSnap.models.map((m) => [m.id, m]));
      const syncedDoc = structuredClone(curatedDoc);
      for (const m of syncedDoc.verifiedMetrics) {
        const ref = m.snapshotSource === 'gpu' ? gpuById.get(m.snapshotRefId) : llmById.get(m.snapshotRefId);
        if (ref && typeof ref[m.field] === 'number') {
          m.value = ref[m.field];
        }
      }

      const staleDoc = structuredClone(syncedDoc);
      staleDoc.updatedAt = '2026-11-10';
      staleDoc.verifiedMetrics[0].value = Number((staleDoc.verifiedMetrics[0].value * 0.75).toFixed(4));
      fs.writeFileSync(path.join(curatedDir, sampleFile), JSON.stringify(staleDoc, null, 2));

      // Direct detector check
      const now = new Date('2026-12-08T00:00:00Z');
      const driftRes = detectPriceDriftForComparison(staleDoc, gpuSnap, llmSnap, { now });
      expect(driftRes.needsRefresh).toBe(true);
      expect(driftRes.staleDays).toBeGreaterThan(14);
      expect(driftRes.maxDriftPercent).toBeGreaterThan(5);

      // Fresh doc (5 days old, even with drift) must NOT trigger refresh
      const freshDoc = structuredClone(staleDoc);
      freshDoc.updatedAt = '2026-12-05';
      expect(detectPriceDriftForComparison(freshDoc, gpuSnap, llmSnap, { now }).needsRefresh).toBe(false);

      // Old doc with <=5% drift (e.g. 2%) must NOT trigger refresh
      const minorDriftOldDoc = structuredClone(syncedDoc);
      minorDriftOldDoc.updatedAt = '2026-11-10';
      minorDriftOldDoc.verifiedMetrics[0].value = Number(
        (minorDriftOldDoc.verifiedMetrics[0].value * 0.98).toFixed(4),
      );
      expect(
        detectPriceDriftForComparison(minorDriftOldDoc, gpuSnap, llmSnap, { now }).needsRefresh,
      ).toBe(false);

      // End-to-end prepareGrokComparisons puts the drifted slug at the very top of pending queue
      const out = prepareGrokComparisons(tmpRepo, { now, pendingLimit: 5 });
      expect(out.meta.staleRefreshCount).toBe(1);
      const firstPending = out.workOrders.find((w) => w.status === 'pending');
      expect(firstPending?.slug).toBe('rtx-4090-vs-a100-80gb-cloud-pricing');
      expect(firstPending?.needsRefresh).toBe(true);
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  });

  it('auto-extracts high-star GitHub repos and official URLs from radar-candidates.json for prewarm and scans all comparisons/radar for cards without duplicates', () => {
    const tmpPrewarm = path.join(os.tmpdir(), `m1-prewarm-${Date.now()}.json`);
    const tmpCards = path.join(os.tmpdir(), `m1-cards-${Date.now()}.json`);
    try {
      const { payload: prewarmPayload } = prepareGrokPrewarmWorkOrder(ROOT, { outPath: tmpPrewarm });
      expect(prewarmPayload.meta.doneCount).toBeGreaterThanOrEqual(4);
      expect(prewarmPayload.meta.pendingCount).toBeGreaterThan(10);
      // Already prewarmed slugs must be filtered out of pending items
      for (const existingSlug of prewarmPayload.meta.existingSlugs) {
        expect(prewarmPayload.items.some((i) => i.slug === existingSlug)).toBe(false);
      }
      // Must include newly discovered radar-candidates repos & official websites
      expect(prewarmPayload.items.some((i) => i.source === 'radar-candidates' && i.kind === 'github-repo')).toBe(true);
      expect(prewarmPayload.items.some((i) => i.source === 'radar-candidates' && i.kind === 'seo-geo')).toBe(true);

      const cardsOut = prepareGrokCardsWorkOrder(ROOT, { outPath: tmpCards });
      const cardSlugs = new Set(cardsOut.items.map((i) => i.slug));
      expect(cardSlugs.size).toBe(cardsOut.items.length);
      expect(cardsOut.meta.pendingCount).toBeGreaterThan(0);
    } finally {
      fs.rmSync(tmpPrewarm, { force: true });
      fs.rmSync(tmpCards, { force: true });
    }
  });
});

describe('M1 Gateway 60s Hot-Reload, Loopback-Only /v1/internal/reload & Self-Service Vouchers', () => {
  let tmpRoot;
  let dbPath;
  let running;

  beforeAll(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'm1-gw-hotreload-'));
    // Copy snapshots, monetization, and prewarmed audits into isolated tmpRoot
    fs.cpSync(path.join(ROOT, 'data', 'snapshots'), path.join(tmpRoot, 'data', 'snapshots'), {
      recursive: true,
    });
    fs.cpSync(
      path.join(ROOT, 'data', 'curated', 'prewarmed-audits'),
      path.join(tmpRoot, 'data', 'curated', 'prewarmed-audits'),
      { recursive: true },
    );
    fs.cpSync(path.join(ROOT, 'data', 'curated', 'radar'), path.join(tmpRoot, 'data', 'curated', 'radar'), {
      recursive: true,
    });
    fs.cpSync(path.join(ROOT, 'config'), path.join(tmpRoot, 'config'), { recursive: true });

    dbPath = path.join(tmpRoot, 'gateway-m1.sqlite');
    running = await startGatewayServer({
      repoRoot: tmpRoot,
      host: '127.0.0.1',
      port: 0,
      dbPath,
      reloadIntervalMs: 120, // Fast polling in unit test to verify timer-driven hot reload within 1s
      loadEnvFile: false,
      silent: true,
    });
  });

  afterAll(async () => {
    if (running) await running.close();
    if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('hot-reloads new prewarmed audit files via automatic poller and /v1/internal/reload, and blocks non-loopback/proxied calls with 403', async () => {
    const hBefore = await (await fetch(`${running.baseUrl}/healthz`)).json();
    const initialCount = hBefore.prewarmedAuditsCount;
    expect(initialCount).toBeGreaterThanOrEqual(4);
    expect(typeof hBefore.lastReloadedAt).toBe('string');

    // Public/proxied requests to /v1/internal/reload MUST return 403
    const proxiedXff = await fetch(`${running.baseUrl}/v1/internal/reload`, {
      method: 'POST',
      headers: { 'X-Forwarded-For': '203.0.113.45' },
    });
    expect(proxiedXff.status).toBe(403);

    const proxiedRealIp = await fetch(`${running.baseUrl}/v1/internal/reload`, {
      method: 'POST',
      headers: { 'X-Real-IP': '8.8.8.8' },
    });
    expect(proxiedRealIp.status).toBe(403);

    // Direct helper test: non-loopback TCP socket is always blocked
    expect(
      isDirectLoopbackRequest(
        {
          env: { incoming: { socket: { remoteAddress: '198.51.100.20' } } },
          req: { header: () => '' },
        },
      ),
    ).toBe(false);

    // Drop a brand-new prewarmed audit file onto disk while gateway is running
    const newAuditPath = path.join(
      tmpRoot,
      'data',
      'curated',
      'prewarmed-audits',
      'm1-hot-reload-demo-repo.json',
    );
    fs.writeFileSync(
      newAuditPath,
      JSON.stringify({
        slug: 'm1-hot-reload-demo-repo',
        kind: 'github-repo',
        target: 'alpha-test/hot-reload-engine',
        title: 'Hot Reload Engine Demo Prewarmed Audit',
        updatedAt: '2026-12-08',
        overallScore: 94,
        grade: 'A',
        summary: 'Verified hot-reload prewarmed audit synced without restarting the gateway process.',
        highlights: ['Zero downtime reload', 'Instant SQLite sync'],
        recommendedProviderId: 'runpod',
        auditPayload: { wrapperRiskScore: 1, verdictTag: 'hardcore-alpha', stats: { stars: 999 } },
        remediationTemplates: {},
      }),
      'utf8',
    );

    // Wait up to 600ms for background poller to auto-sync
    await new Promise((r) => setTimeout(r, 300));
    const hAfterTimer = await (await fetch(`${running.baseUrl}/healthz`)).json();
    expect(hAfterTimer.prewarmedAuditsCount).toBe(initialCount + 1);
    expect(hAfterTimer.lastReloadedAt).not.toBe(hBefore.lastReloadedAt);

    // Also add a second file and trigger immediate loopback POST /v1/internal/reload
    fs.writeFileSync(
      path.join(tmpRoot, 'data', 'curated', 'prewarmed-audits', 'm1-immediate-reload-repo.json'),
      JSON.stringify({
        slug: 'm1-immediate-reload-repo',
        kind: 'github-repo',
        target: 'alpha-test/immediate-reload',
        title: 'Immediate Reload Demo',
        updatedAt: '2026-12-08',
        overallScore: 91,
        grade: 'A',
        summary: 'Immediate loopback reload endpoint verification entry.',
        highlights: ['Loopback only'],
        recommendedProviderId: 'vastai',
        auditPayload: { wrapperRiskScore: 2, verdictTag: 'hardcore-alpha', stats: { stars: 500 } },
        remediationTemplates: {},
      }),
      'utf8',
    );

    const reloadRes = await fetch(`${running.baseUrl}/v1/internal/reload`, { method: 'POST' });
    expect(reloadRes.status).toBe(200);
    const reloadJson = await reloadRes.json();
    expect(reloadJson.ok).toBe(true);
    expect(reloadJson.prewarmedAuditsCount).toBe(initialCount + 2);

    const metaAfter = await (await fetch(`${running.baseUrl}/v1/meta`)).json();
    expect(metaAfter.prewarmedAuditsCount).toBe(initialCount + 2);
    expect(metaAfter.lastReloadedAt).toBe(reloadJson.lastReloadedAt);

    // Pipeline trigger helper succeeds against live loopback server and gracefully skips when unreachable
    const okTrigger = await triggerLocalGatewayReload({ host: '127.0.0.1', port: running.port });
    expect(okTrigger.ok).toBe(true);

    const skipTrigger = await triggerLocalGatewayReload({
      host: '127.0.0.1',
      port: 1,
      timeoutMs: 300,
    });
    expect(skipTrigger.ok).toBe(false);
    expect(skipTrigger.skipped).toBe(true);
  });

  it('mints SHA-256 hash-only vouchers via CLI (mode 0600), redeems atomically once, returns 409 on reuse, 410 on revoked, and 429 on brute-force', async () => {
    const voucherOut = path.join(os.tmpdir(), `m1-vouchers-${Date.now()}.txt`);
    try {
      // Guardrail: must refuse writing plaintext vouchers inside repo root
      expect(() => assertVoucherOutputOutsideRepo(path.join(ROOT, 'vouchers.txt'), ROOT)).toThrow(
        /Security violation/i,
      );

      // Generate 3 Pro vouchers (500 credits each)
      const gen = runGatewayVouchersCli([
        'generate',
        '--count',
        '3',
        '--credits',
        '500',
        '--tier',
        'pro',
        '--note',
        'unit-test-batch',
        '--out',
        voucherOut,
        '--db',
        dbPath,
      ]);
      expect(gen.ok).toBe(true);
      expect(gen.codes.length).toBe(3);

      // Verify file permissions are strictly 0600
      const mode = fs.statSync(voucherOut).mode & 0o777;
      expect(mode).toBe(0o600);

      const fileLines = fs
        .readFileSync(voucherOut, 'utf8')
        .trim()
        .split('\n');
      expect(fileLines).toEqual(gen.codes);

      // Verify SQLite NEVER stores plaintext voucher codes (only 64-char SHA-256 hex)
      const roDb = new DatabaseSync(dbPath);
      const rows = roDb.prepare('SELECT code_hash, batch_id, tier, credits, status FROM vouchers').all();
      roDb.close();
      expect(rows.length).toBe(3);
      for (const row of rows) {
        expect(row.code_hash).toMatch(/^[a-f0-9]{64}$/);
        expect(gen.codes.includes(row.code_hash)).toBe(false);
      }
      const expectedHash0 = crypto
        .createHash('sha256')
        .update(gen.codes[0].trim().toUpperCase())
        .digest('hex');
      expect(rows.some((r) => r.code_hash === expectedHash0)).toBe(true);

      // Atomic redemption #1 -> 200 OK with ak_live_ key & mcpServers JSON
      const r1 = await fetch(`${running.baseUrl}/v1/billing/redeem`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Real-IP': '198.51.100.51',
        },
        body: JSON.stringify({ code: gen.codes[0], label: 'buyer-mac' }),
      });
      expect(r1.status).toBe(200);
      const data1 = await r1.json();
      expect(data1.ok).toBe(true);
      expect(data1.tier).toBe('pro');
      expect(data1.creditsGranted).toBe(500);
      expect(data1.apiKey.startsWith('ak_live_')).toBe(true);
      expect(data1.mcpServers['alpha-radar-live'].headers.Authorization).toBe(
        `Bearer ${data1.apiKey}`,
      );

      // Verify GET /v1/quota reports 500/500 & planTier='pro'
      const qRes = await fetch(`${running.baseUrl}/v1/quota`, {
        headers: { Authorization: `Bearer ${data1.apiKey}` },
      });
      expect(qRes.status).toBe(200);
      const qJson = await qRes.json();
      expect(qJson.ok).toBe(true);
      expect(qJson.creditsRemaining).toBe(500);
      expect(qJson.totalUsed).toBe(0);
      expect(qJson.totalAllocated).toBe(500);
      expect(qJson.planTier).toBe('pro');

      // Duplicate redemption of same voucher -> 409 Conflict
      const rDup = await fetch(`${running.baseUrl}/v1/billing/redeem`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Real-IP': '198.51.100.52',
        },
        body: JSON.stringify({ code: gen.codes[0] }),
      });
      expect(rDup.status).toBe(409);
      expect((await rDup.json()).error).toBe('ALREADY_REDEEMED');

      // Revoke remaining unused vouchers in the batch via CLI
      const rev = runGatewayVouchersCli(['revoke-batch', gen.batchId, '--db', dbPath]);
      expect(rev.result.revokedCount).toBe(2);

      // Stats CLI reflects 1 redeemed, 2 revoked, 0 unused
      const statsRes = runGatewayVouchersCli(['stats', '--db', dbPath]);
      expect(statsRes.result.redeemed).toBe(1);
      expect(statsRes.result.revoked).toBe(2);
      expect(statsRes.result.unused).toBe(0);

      // Attempting to redeem a revoked voucher -> 410 Gone
      const rRevoked = await fetch(`${running.baseUrl}/v1/billing/redeem`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Real-IP': '198.51.100.53',
        },
        body: JSON.stringify({ code: gen.codes[1] }),
      });
      expect(rRevoked.status).toBe(410);
      expect((await rRevoked.json()).error).toBe('VOUCHER_REVOKED');

      // Anti-bruteforce IP rate limiting: 5 failures allowed -> 6th returns 429
      const attackerIp = '198.51.100.99';
      for (let i = 1; i <= 5; i += 1) {
        const failRes = await fetch(`${running.baseUrl}/v1/billing/redeem`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Real-IP': attackerIp,
          },
          body: JSON.stringify({ code: `ARH-PRO-FAKE-0000-0000-0000-000${i}` }),
        });
        expect(failRes.status).toBe(400);
      }

      const blockedRes = await fetch(`${running.baseUrl}/v1/billing/redeem`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Real-IP': attackerIp,
        },
        body: JSON.stringify({ code: 'ARH-PRO-FAKE-0000-0000-0000-9999' }),
      });
      expect(blockedRes.status).toBe(429);
      expect(blockedRes.headers.get('retry-after')).toBeTruthy();
      expect((await blockedRes.json()).error).toBe('REDEEM_RATE_LIMITED');
    } finally {
      fs.rmSync(voucherOut, { force: true });
    }
  });
});

describe('M1 /pricing/ Page, Navigation, Monetization & SEO Compliance', () => {
  it('registers /pricing/ in sitemap, llms.txt, BaseLayout nav, and exposes optional afdianUrl channel', () => {
    const channels = getDistributionChannels();
    expect(channels).toHaveProperty('afdianUrl');
    expect(buildSitemapXml()).toContain('<loc>https://alpha.19970128.xyz/pricing/</loc>');
    expect(buildLlmsTxtContent()).toContain('https://alpha.19970128.xyz/pricing/');

    const pricingSrc = fs.readFileSync(path.join(ROOT, 'src', 'pages', 'pricing.astro'), 'utf8');
    expect(pricingSrc).toContain('/v1/billing/redeem');
    expect(pricingSrc).toContain('/v1/quota');
    expect(pricingSrc).toContain('arh_live_api_key');

    const liveAuditSrc = fs.readFileSync(path.join(ROOT, 'src', 'pages', 'live-audit.astro'), 'utf8');
    expect(liveAuditSrc).toContain('arh_live_api_key');
    expect(liveAuditSrc).toContain('/pricing/');

    const layoutSrc = fs.readFileSync(path.join(ROOT, 'src', 'layouts', 'BaseLayout.astro'), 'utf8');
    expect(layoutSrc).toContain("'/pricing/'");
  });
});
