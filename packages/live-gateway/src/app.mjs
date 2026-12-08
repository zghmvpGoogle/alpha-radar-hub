/**
 * Hono Dynamic SaaS API, Billing Gateway & Remote Streamable HTTP MCP Server
 * (`packages/live-gateway/src/app.mjs`).
 *
 * Routes:
 * - GET  /healthz
 * - GET  /v1/meta
 * - GET  /v1/quota
 * - GET  /v1/prewarmed
 * - POST /v1/audit/seo-geo
 * - POST /v1/audit/github-repo
 * - POST /v1/advisor/compute
 * - POST /v1/billing/redeem
 * - POST /v1/billing/webhook
 * - ALL  /mcp
 */

import crypto from 'node:crypto';
import net from 'node:net';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { z } from 'zod';
import { adviseCompute } from './auditors/compute.mjs';
import { auditGitHubRepo } from './auditors/github-repo.mjs';
import { auditWebsiteSeoGeo } from './auditors/seo-geo.mjs';
import {
  computeDataFingerprint,
  DEFAULT_ENV_FILE,
  DEFAULT_REPO_ROOT,
  loadGatewayEnvFile,
  loadMonetizationConfig,
  loadSnapshots,
} from './config-loader.mjs';
import { GatewayLedger, verifyHmacSha256 } from './db/ledger.mjs';
import {
  buildMcpDiscoveryDocument,
  buildOpenApiDocument,
  DEFAULT_API_BASE_URL,
  DEFAULT_SITE_BASE_URL,
} from './discovery.mjs';
import { runGrokDeepReview } from './grok-sandbox.mjs';
import { handleMcpHttpRequest, MCP_TOOL_NAMES } from './mcp.mjs';
import { assertUrlSyntaxSafe, expandIpv6ToWords, SsrfError } from './security/ssrf.mjs';

const SeoGeoRequestSchema = z.object({
  url: z.string().min(4).max(2048),
  deepAiReview: z.boolean().optional().default(false),
  bypassCache: z.boolean().optional().default(false),
});

const GitHubRepoRequestSchema = z.object({
  repo: z.string().min(3).max(300),
  bypassCache: z.boolean().optional().default(false),
});

const ComputeAdvisorRequestSchema = z.object({
  paramsBillions: z.number().positive().max(2000),
  quantization: z.enum(['FP16', 'INT8', 'INT4']).optional().default('INT4'),
  contextLength: z.number().int().min(512).max(2_000_000).optional().default(8192),
  concurrency: z.number().int().min(1).max(256).optional().default(4),
  dailyTokensMillions: z.number().positive().max(100_000).optional().default(10),
  inputOutputRatio: z.number().min(0.05).max(0.95).optional().default(0.75),
  preferredPricing: z.enum(['all', 'on-demand', 'spot']).optional().default('on-demand'),
});

const RedeemRequestSchema = z.object({
  code: z.string().min(4).max(128),
  label: z.string().min(1).max(80).optional().default('web-redeem'),
  existingApiKey: z.string().optional(),
});

export const DEFAULT_ALLOWED_ORIGINS = [
  'https://alpha.19970128.xyz',
  'https://zghmvpgoogle.github.io',
  'http://localhost:4321',
  'http://127.0.0.1:4321',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  'http://127.0.0.1:18787',
  'http://localhost:18787',
];

function safeTimingEqual(a, b) {
  if (!a || !b) return false;
  const bufA = Buffer.from(String(a), 'utf8');
  const bufB = Buffer.from(String(b), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

const NON_PUBLIC_CLIENT_IPV4_CIDRS = [
  [0x00000000, 8],  // 0.0.0.0/8 unspecified
  [0x0a000000, 8],  // 10.0.0.0/8 RFC1918
  [0x64400000, 10], // 100.64.0.0/10 CGNAT
  [0x7f000000, 8],  // 127.0.0.0/8 loopback
  [0xa9fe0000, 16], // 169.254.0.0/16 link-local
  [0xac100000, 12], // 172.16.0.0/12 RFC1918
  [0xc0a80000, 16], // 192.168.0.0/16 RFC1918
  [0xe0000000, 4],  // 224.0.0.0/4 multicast
  [0xf0000000, 4],  // 240.0.0.0/4 reserved / broadcast
];

function parseIpv4Uint32(ip) {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    value = ((value << 8) | n) >>> 0;
  }
  return value;
}

export function normalizeClientIp(raw) {
  let candidate = String(raw || '').trim().replace(/^"+|"+$/g, '');
  if (!candidate) return '';

  // Bracketed IPv6 with optional :port, e.g. [::1]:8080
  if (candidate.startsWith('[')) {
    const closeIdx = candidate.indexOf(']');
    if (closeIdx === -1) return '';
    candidate = candidate.slice(1, closeIdx);
  } else if (/^\d{1,3}(?:\.\d{1,3}){3}:\d{1,5}$/.test(candidate)) {
    // IPv4:port
    candidate = candidate.slice(0, candidate.lastIndexOf(':'));
  }

  const zoneIdx = candidate.indexOf('%');
  if (zoneIdx !== -1) {
    candidate = candidate.slice(0, zoneIdx);
  }

  candidate = candidate.trim().toLowerCase();
  const kind = net.isIP(candidate);
  if (kind === 4) {
    return candidate;
  }
  if (kind === 6) {
    const words = expandIpv6ToWords(candidate);
    if (!words) return '';
    // Unwrap IPv4-mapped IPv6 (::ffff:a.b.c.d / ::ffff:7f00:1) to canonical IPv4
    const isV4Mapped =
      words[0] === 0 &&
      words[1] === 0 &&
      words[2] === 0 &&
      words[3] === 0 &&
      words[4] === 0 &&
      words[5] === 0xffff;
    if (isV4Mapped) {
      return `${(words[6] >>> 8) & 0xff}.${words[6] & 0xff}.${(words[7] >>> 8) & 0xff}.${words[7] & 0xff}`;
    }
    return candidate;
  }
  return '';
}

export function isLoopbackClientIp(rawIp) {
  const ip = normalizeClientIp(rawIp);
  if (!ip) return false;
  const kind = net.isIP(ip);
  if (kind === 4) {
    const v4 = parseIpv4Uint32(ip);
    return v4 !== null && ((v4 & 0xff000000) >>> 0) === 0x7f000000;
  }
  if (kind === 6) {
    const words = expandIpv6ToWords(ip);
    return Boolean(words && words.slice(0, 7).every((w) => w === 0) && words[7] === 1);
  }
  return false;
}

export function isPublicClientIp(rawIp) {
  const ip = normalizeClientIp(rawIp);
  if (!ip) return false;
  const kind = net.isIP(ip);
  if (kind === 4) {
    const v4 = parseIpv4Uint32(ip);
    if (v4 === null) return false;
    return !NON_PUBLIC_CLIENT_IPV4_CIDRS.some(([base, prefix]) => {
      const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
      return ((v4 & mask) >>> 0) === ((base & mask) >>> 0);
    });
  }
  if (kind === 6) {
    const words = expandIpv6ToWords(ip);
    if (!words) return false;
    if (words.every((w) => w === 0)) return false; // ::
    if (words.slice(0, 7).every((w) => w === 0) && words[7] === 1) return false; // ::1
    if (words.slice(0, 6).every((w) => w === 0)) return false; // IPv4-compatible ::0:0/96
    if ((words[0] & 0xfe00) === 0xfc00) return false; // fc00::/7 ULA
    if ((words[0] & 0xffc0) === 0xfe80) return false; // fe80::/10 link-local
    if ((words[0] & 0xffc0) === 0xfec0) return false; // fec0::/10 site-local
    if ((words[0] & 0xff00) === 0xff00) return false; // ff00::/8 multicast
    return true;
  }
  return false;
}

export function extractCallerIp(c, options = {}) {
  const trustedProxies = options.trustedProxies || new Set();
  const bindings = c?.env?.server ? c.env.server : c?.env;
  const rawSocketIp =
    options.socketRemoteAddress ??
    bindings?.incoming?.socket?.remoteAddress ??
    bindings?.incoming?.connection?.remoteAddress ??
    '';
  const socketIp = normalizeClientIp(rawSocketIp);

  // Only trust forwarded client IP headers when TCP peer is loopback (e.g. Nginx + npc tunnel)
  // or an explicitly configured trusted proxy IP. Never blindly trust spoofed headers from untrusted peers.
  const isTrustedPeer =
    Boolean(socketIp) && (isLoopbackClientIp(socketIp) || trustedProxies.has(socketIp));

  if (!isTrustedPeer) {
    return socketIp || '127.0.0.1';
  }

  const getHeader = (name) => {
    if (typeof c?.req?.header === 'function') return c.req.header(name) || '';
    if (typeof c?.header === 'function') return c.header(name) || '';
    return '';
  };

  const candidates = [];
  const realIp = getHeader('x-real-ip');
  if (realIp) {
    for (const part of realIp.split(',')) {
      candidates.push(part);
    }
  }
  const xff = getHeader('x-forwarded-for');
  if (xff) {
    for (const part of xff.split(',')) {
      candidates.push(part);
    }
  }
  const cfIp = getHeader('cf-connecting-ip');
  if (cfIp) {
    candidates.push(cfIp);
  }

  for (const rawCandidate of candidates) {
    const normalized = normalizeClientIp(rawCandidate);
    if (normalized && isPublicClientIp(normalized)) {
      return normalized;
    }
  }

  return socketIp || '127.0.0.1';
}

function extractApiKeyFromHeaders(getHeader) {
  const authHeader = getHeader('authorization') || '';
  if (/^Bearer\s+/i.test(authHeader)) {
    return authHeader.replace(/^Bearer\s+/i, '').trim();
  }
  const xKey = getHeader('x-api-key') || '';
  return xKey.trim();
}

export function isDirectLoopbackRequest(c, options = {}) {
  const getHeader = (name) => {
    if (typeof c?.req?.header === 'function') return c.req.header(name) || '';
    if (typeof c?.header === 'function') return c.header(name) || '';
    return '';
  };

  // Reject any request carrying reverse-proxy / external forwarding headers
  // (e.g. Nginx + NPS tunnel requests or spoofed X-Forwarded-For headers).
  const proxyHeaders = ['x-forwarded-for', 'x-real-ip', 'cf-connecting-ip', 'forwarded'];
  for (const h of proxyHeaders) {
    if (String(getHeader(h) || '').trim() !== '') {
      return false;
    }
  }

  const bindings = c?.env?.server ? c.env.server : c?.env;
  const rawSocketIp =
    options.socketRemoteAddress ??
    bindings?.incoming?.socket?.remoteAddress ??
    bindings?.incoming?.connection?.remoteAddress ??
    '';

  if (rawSocketIp) {
    return isLoopbackClientIp(rawSocketIp);
  }

  // Synthetic Hono app.request() without TCP socket bindings is only allowed if no incoming socket object exists
  return !bindings?.incoming;
}

export function createGatewayApp(options = {}) {
  const startedAtMs = Date.now();
  const repoRoot = options.repoRoot || DEFAULT_REPO_ROOT;
  if (options.loadEnvFile !== false) {
    loadGatewayEnvFile(options.envFile || DEFAULT_ENV_FILE);
  }

  const host = options.host || process.env.GATEWAY_HOST || '127.0.0.1';
  const port = Number(options.port ?? process.env.GATEWAY_PORT ?? 18787);

  const ledger =
    options.ledger ||
    new GatewayLedger({
      dbPath: options.dbPath,
      freeDailyLimit: options.freeDailyLimit,
      redeemMaxFailuresPerHour: options.redeemMaxFailuresPerHour,
    });

  const hasCustomSnapshots = Boolean(options.snapshots);
  const snapshots = options.snapshots || loadSnapshots(repoRoot);
  const monetizationConfig = options.monetizationConfig || loadMonetizationConfig(repoRoot);

  // Sync Grok Module 6 prewarmed audits into SQLite on startup
  const prewarmedSyncedCount = ledger.syncPrewarmedAudits(snapshots.prewarmedAudits || []);
  let lastReloadedAt = new Date().toISOString();
  let lastFingerprint = hasCustomSnapshots ? '' : computeDataFingerprint(repoRoot);

  function reloadData({ force = false } = {}) {
    if (hasCustomSnapshots && !force) {
      return {
        reloaded: false,
        changed: false,
        reason: 'custom-snapshots',
        prewarmedAuditsCount: ledger.getStats().prewarmedCount,
        lastReloadedAt,
      };
    }

    const nextFingerprint = computeDataFingerprint(repoRoot);
    if (!force && nextFingerprint === lastFingerprint) {
      return {
        reloaded: false,
        changed: false,
        prewarmedAuditsCount: ledger.getStats().prewarmedCount,
        lastReloadedAt,
      };
    }

    const fresh = loadSnapshots(repoRoot);
    snapshots.gpuSnapshot = fresh.gpuSnapshot;
    snapshots.llmSnapshot = fresh.llmSnapshot;
    snapshots.latestRadar = fresh.latestRadar;
    snapshots.prewarmedAudits = fresh.prewarmedAudits;

    if (!options.monetizationConfig) {
      const freshMonetization = loadMonetizationConfig(repoRoot);
      Object.assign(monetizationConfig, freshMonetization);
    }

    const syncedCount = ledger.syncPrewarmedAudits(fresh.prewarmedAudits || []);
    lastFingerprint = nextFingerprint;
    lastReloadedAt = new Date().toISOString();
    const stats = ledger.getStats();

    return {
      reloaded: true,
      changed: true,
      syncedPrewarmedCount: syncedCount,
      prewarmedAuditsCount: stats.prewarmedCount,
      lastReloadedAt,
      snapshots: {
        gpuOffers: snapshots.gpuSnapshot?.meta?.totalOffers || 0,
        llmModels: snapshots.llmSnapshot?.meta?.selectedCount || 0,
        latestRadarDate: snapshots.latestRadar?.date || null,
      },
    };
  }

  const defaultIntervalMs = hasCustomSnapshots ? 0 : 60_000;
  const reloadIntervalMs = Number(
    options.reloadIntervalMs ?? process.env.GATEWAY_RELOAD_INTERVAL_MS ?? defaultIntervalMs,
  );
  let reloadTimer = null;
  if (Number.isFinite(reloadIntervalMs) && reloadIntervalMs > 0) {
    reloadTimer = setInterval(() => {
      try {
        reloadData({ force: false });
      } catch {
        // Never crash background poller on transient partial writes
      }
    }, reloadIntervalMs);
    if (typeof reloadTimer.unref === 'function') {
      reloadTimer.unref();
    }
  }

  function stopHotReload() {
    if (reloadTimer) {
      clearInterval(reloadTimer);
      reloadTimer = null;
    }
  }

  const getSecret = (name, optKey) =>
    options[optKey] !== undefined ? options[optKey] : process.env[name] || '';

  const extraOrigins = String(process.env.GATEWAY_ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const allowedOrigins = new Set([
    ...DEFAULT_ALLOWED_ORIGINS,
    ...extraOrigins,
    ...(options.allowedOrigins || []),
  ]);

  const extraTrustedProxies = String(process.env.GATEWAY_TRUSTED_PROXIES || '')
    .split(',')
    .map((s) => normalizeClientIp(s))
    .filter(Boolean);
  const trustedProxies = new Set([
    ...extraTrustedProxies,
    ...(options.trustedProxies || []).map((s) => normalizeClientIp(s)).filter(Boolean),
  ]);

  const auditOptions = options.auditOptions || {};
  const grokOptions = options.grokOptions || {};

  function resolveAuth(getHeader, callerIp) {
    const rapidSecret = getSecret('RAPIDAPI_PROXY_SECRET', 'rapidApiProxySecret');
    const incomingRapidSecret = getHeader('x-rapidapi-proxy-secret') || '';
    if (rapidSecret && incomingRapidSecret && safeTimingEqual(incomingRapidSecret, rapidSecret)) {
      const rapidUser = (getHeader('x-rapidapi-user') || 'rapidapi-user').trim();
      return {
        tier: 'paid',
        authMode: 'rapidapi',
        subjectId: `rapidapi:${rapidUser}`,
        ip: callerIp,
        rapidUser,
      };
    }

    const rawKey = extractApiKeyFromHeaders(getHeader);
    if (rawKey) {
      const keyRecord = ledger.lookupApiKey(rawKey);
      if (!keyRecord || keyRecord.revoked) {
        return {
          tier: 'free',
          authMode: 'invalid-key',
          subjectId: callerIp,
          ip: callerIp,
          error: {
            status: 401,
            code: 'INVALID_API_KEY',
            message: 'API key is invalid or has been revoked.',
          },
        };
      }
      return {
        tier: 'paid',
        authMode: 'api-key',
        rawKey,
        keyRecord,
        subjectId: keyRecord.keyPrefix,
        ip: callerIp,
      };
    }

    return {
      tier: 'free',
      authMode: 'anonymous-ip',
      subjectId: callerIp,
      ip: callerIp,
    };
  }

  function chargeQuota(auth, { cost = 1, endpoint, channel = 'http', target = '', cacheHit = false }) {
    if (auth.authMode === 'rapidapi') {
      ledger.recordUsage({
        subjectType: 'rapidapi',
        subjectId: auth.subjectId,
        endpoint,
        channel: 'rapidapi',
        creditsCharged: 0,
        statusCode: 200,
        cacheHit,
        target,
      });
      return {
        ok: true,
        quota: {
          mode: 'rapidapi',
          user: auth.rapidUser,
          meteredBy: 'RapidAPI',
        },
      };
    }

    if (auth.authMode === 'api-key') {
      const deducted = ledger.deductApiKeyCredits(auth.rawKey, cost);
      if (!deducted.ok) {
        ledger.recordUsage({
          subjectType: 'api-key',
          subjectId: auth.subjectId,
          endpoint,
          channel,
          creditsCharged: 0,
          statusCode: 402,
          cacheHit,
          target,
        });
        return {
          ok: false,
          status: 402,
          code: 'INSUFFICIENT_CREDITS',
          message: `Insufficient API credits (need ${cost}, remaining ${deducted.key?.credits ?? 0}). Redeem a top-up code at POST /v1/billing/redeem.`,
          quota: {
            mode: 'api-key',
            keyPrefix: auth.subjectId,
            creditsRemaining: deducted.key?.credits ?? 0,
            costRequired: cost,
          },
        };
      }

      ledger.recordUsage({
        subjectType: 'api-key',
        subjectId: auth.subjectId,
        endpoint,
        channel,
        creditsCharged: cost,
        statusCode: 200,
        cacheHit,
        target,
      });
      return {
        ok: true,
        quota: {
          mode: 'api-key',
          keyPrefix: deducted.key.keyPrefix,
          creditsCharged: cost,
          creditsRemaining: deducted.key.credits,
          totalUsed: deducted.key.totalUsed,
        },
      };
    }

    // Anonymous IP daily free quota
    const consumed = ledger.consumeIpQuota(auth.ip, 1);
    if (!consumed.ok) {
      ledger.recordUsage({
        subjectType: 'anonymous-ip',
        subjectId: auth.ip,
        endpoint,
        channel,
        creditsCharged: 0,
        statusCode: 429,
        cacheHit,
        target,
      });
      return {
        ok: false,
        status: 429,
        code: 'FREE_QUOTA_EXCEEDED',
        message: `Daily free limit (${consumed.limit}/day per IP) reached. Provide an ak_live_ API key or subscribe via RapidAPI for unlimited metered audits.`,
        quota: {
          mode: 'free-ip',
          dayUtc: consumed.dayUtc,
          limit: consumed.limit,
          used: consumed.used,
          remaining: 0,
        },
      };
    }

    ledger.recordUsage({
      subjectType: 'anonymous-ip',
      subjectId: auth.ip,
      endpoint,
      channel,
      creditsCharged: 0,
      statusCode: 200,
      cacheHit,
      target,
    });
    return {
      ok: true,
      quota: {
        mode: 'free-ip',
        dayUtc: consumed.dayUtc,
        limit: consumed.limit,
        used: consumed.used,
        remaining: consumed.remaining,
      },
    };
  }

  const app = new Hono();

  // CORS middleware for GitHub Pages frontend, local Astro dev/preview, and MCP clients
  app.use(
    '*',
    cors({
      origin: (origin) => {
        if (!origin) return '*';
        if (allowedOrigins.has(origin)) return origin;
        if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return origin;
        return '';
      },
      allowMethods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
      allowHeaders: [
        'Content-Type',
        'Authorization',
        'X-API-Key',
        'X-RapidAPI-Proxy-Secret',
        'X-RapidAPI-User',
        'X-Signature',
        'X-SkillPay-Signature',
        'X-Gumroad-Signature',
        'Mcp-Session-Id',
        'MCP-Protocol-Version',
      ],
      exposeHeaders: ['Mcp-Session-Id', 'X-Gateway-Cache'],
      maxAge: 600,
    }),
  );

  // 0. Global Machine & Agent Discovery (`/.well-known/mcp.json` & `/openapi.json`)
  const resolvePublicApiBase = () =>
    String(monetizationConfig?.channels?.liveApiBaseUrl || DEFAULT_API_BASE_URL)
      .trim()
      .replace(/\/+$/, '');

  app.get('/.well-known/mcp.json', (c) => {
    c.header('Access-Control-Allow-Origin', '*');
    c.header('Cache-Control', 'public, max-age=300');
    return c.json(
      buildMcpDiscoveryDocument({
        siteBaseUrl: DEFAULT_SITE_BASE_URL,
        apiBaseUrl: resolvePublicApiBase(),
        freeDailyLimit: ledger.freeDailyLimit,
      }),
    );
  });

  app.get('/openapi.json', (c) => {
    c.header('Access-Control-Allow-Origin', '*');
    c.header('Cache-Control', 'public, max-age=300');
    return c.json(
      buildOpenApiDocument({
        siteBaseUrl: DEFAULT_SITE_BASE_URL,
        apiBaseUrl: resolvePublicApiBase(),
      }),
    );
  });

  // 1. Health check
  app.get('/healthz', (c) => {
    const stats = ledger.getStats();
    return c.json({
      ok: true,
      service: 'alpha-live-gateway',
      version: '1.0.0',
      status: 'healthy',
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.round((Date.now() - startedAtMs) / 1000),
      listen: `${host}:${port}`,
      prewarmedAuditsCount: stats.prewarmedCount,
      lastReloadedAt,
      snapshots: {
        gpuOffers: snapshots.gpuSnapshot?.meta?.totalOffers || 0,
        llmModels: snapshots.llmSnapshot?.meta?.selectedCount || 0,
        latestRadarDate: snapshots.latestRadar?.date || null,
      },
    });
  });

  // 2. Meta & capability manifest
  app.get('/v1/meta', (c) => {
    const stats = ledger.getStats();
    const prewarmed = ledger.listPrewarmedAudits().map((item) => ({
      slug: item.slug,
      kind: item.kind,
      target: item.target,
      title: item.title,
      overallScore: item.overallScore,
      grade: item.grade,
      updatedAt: item.updatedAt,
    }));

    return c.json({
      service: 'Alpha Radar Hub Live Gateway',
      version: '1.0.0',
      runtime: {
        nodeVersion: process.version,
        sqliteEngine: 'node:sqlite (DatabaseSync)',
        uptimeSeconds: Math.round((Date.now() - startedAtMs) / 1000),
        reloadIntervalMs,
      },
      prewarmedAuditsCount: stats.prewarmedCount,
      lastReloadedAt,
      snapshots: {
        gpuFetchedAt: snapshots.gpuSnapshot?.meta?.fetchedAt || '',
        gpuOffers: snapshots.gpuSnapshot?.meta?.totalOffers || 0,
        llmFetchedAt: snapshots.llmSnapshot?.meta?.fetchedAt || '',
        llmModels: snapshots.llmSnapshot?.meta?.selectedCount || 0,
        latestRadarDate: snapshots.latestRadar?.date || null,
      },
      prewarmedCache: {
        syncedOnStartup: prewarmedSyncedCount,
        totalCached: stats.prewarmedCount,
        lastReloadedAt,
        entries: prewarmed,
      },
      pricingAndQuotas: {
        freeAnonymousTier: {
          dailyLimitPerIp: ledger.freeDailyLimit,
          includesRemediationTemplates: false,
          includesGrokDeepReview: false,
        },
        paidApiKeyTier: {
          keyPrefix: 'ak_live_',
          standardAuditCredits: 1,
          deepAiReviewCredits: 3,
          includesRemediationTemplates: true,
          includesGrokDeepReview: true,
        },
        rapidApiTier: {
          header: 'X-RapidAPI-Proxy-Secret',
          configured: Boolean(getSecret('RAPIDAPI_PROXY_SECRET', 'rapidApiProxySecret')),
          includesRemediationTemplates: true,
        },
      },
      endpoints: {
        healthz: 'GET /healthz',
        mcpDiscovery: 'GET /.well-known/mcp.json',
        openApiSpec: 'GET /openapi.json',
        meta: 'GET /v1/meta',
        quota: 'GET /v1/quota',
        billingMe: 'GET /v1/billing/me',
        gpuCheapest: 'GET /v1/gpu/cheapest',
        llmCheapest: 'GET /v1/llm/cheapest',
        radarLatest: 'GET /v1/radar/latest',
        prewarmed: 'GET /v1/prewarmed',
        internalReload: 'POST /v1/internal/reload',
        unifiedAudit: 'POST /v1/audit',
        seoGeoAudit: 'POST /v1/audit/seo-geo',
        githubRepoAudit: 'POST /v1/audit/github-repo',
        computeAdvisor: 'POST /v1/advisor/compute',
        billingRedeem: 'POST /v1/billing/redeem',
        billingWebhook: 'POST /v1/billing/webhook',
        remoteMcp: 'ALL /mcp',
      },
      mcpTools: MCP_TOOL_NAMES,
      channels: monetizationConfig?.channels || {},
    });
  });

  // 2a. Internal loopback-only immediate hot-reload endpoint
  app.post('/v1/internal/reload', (c) => {
    if (!isDirectLoopbackRequest(c)) {
      return c.json(
        {
          ok: false,
          error: 'FORBIDDEN_NON_LOOPBACK',
          message:
            'POST /v1/internal/reload is restricted to direct loopback (127.0.0.1 / ::1) requests without proxy forwarding headers.',
        },
        403,
      );
    }

    const result = reloadData({ force: true });
    return c.json({ ok: true, ...result }, 200);
  });

  // 2b. Quota inspection for frontend API Key panel (`GET /v1/quota` & `GET /v1/billing/me`)
  function handleQuotaStatus(c) {
    const ip = extractCallerIp(c, { trustedProxies });
    const auth = resolveAuth((k) => c.req.header(k), ip);
    if (auth.error) {
      return c.json({ ok: false, error: auth.error.code, message: auth.error.message }, auth.error.status);
    }
    if (auth.authMode === 'rapidapi') {
      return c.json({
        ok: true,
        tier: 'paid',
        planTier: 'rapidapi',
        mode: 'rapidapi',
        user: auth.rapidUser,
        meteredBy: 'RapidAPI',
      });
    }
    if (auth.authMode === 'api-key') {
      return c.json({
        ok: true,
        tier: 'paid',
        planTier: auth.keyRecord.tier || 'pro',
        mode: 'api-key',
        keyPrefix: auth.keyRecord.keyPrefix,
        label: auth.keyRecord.label,
        creditsRemaining: auth.keyRecord.credits,
        totalUsed: auth.keyRecord.totalUsed,
        totalAllocated: auth.keyRecord.credits + auth.keyRecord.totalUsed,
        lastUsedAt: auth.keyRecord.lastUsedAt,
      });
    }
    const ipQuota = ledger.getIpQuotaStatus(ip);
    return c.json({
      ok: true,
      tier: 'free',
      planTier: 'free',
      mode: 'free-ip',
      dayUtc: ipQuota.dayUtc,
      limit: ipQuota.limit,
      used: ipQuota.used,
      remaining: ipQuota.remaining,
    });
  }

  app.get('/v1/quota', handleQuotaStatus);
  app.get('/v1/billing/me', handleQuotaStatus);

  // 2d. Snapshot-backed Pricing & Radar REST endpoints (`/v1/gpu/cheapest`, `/v1/llm/cheapest`, `/v1/radar/latest`)
  app.get('/v1/gpu/cheapest', (c) => {
    const gpuModel = String(c.req.query('gpuModel') || '').trim().toLowerCase();
    const pricingType = String(c.req.query('pricingType') || '').trim().toLowerCase();
    const minVram = Math.max(0, Number(c.req.query('minVram') || 0) || 0);
    const limit = Math.min(100, Math.max(1, Number.parseInt(c.req.query('limit') || '15', 10) || 15));

    const offers = [...(snapshots.gpuSnapshot?.offers || [])]
      .filter((o) => {
        if (gpuModel && !String(o.gpuModel || '').toLowerCase().includes(gpuModel)) return false;
        if (pricingType && pricingType !== 'all' && o.pricingType !== pricingType) return false;
        if (Number(o.vramGb || 0) < minVram) return false;
        return true;
      })
      .sort((a, b) => a.hourlyPriceUsd - b.hourlyPriceUsd)
      .slice(0, limit);

    return c.json({
      ok: true,
      fetchedAt: snapshots.gpuSnapshot?.meta?.fetchedAt || '',
      totalOffers: snapshots.gpuSnapshot?.meta?.totalOffers || 0,
      count: offers.length,
      offers,
      summaryByGpu: snapshots.gpuSnapshot?.summaryByGpu || [],
    });
  });

  app.get('/v1/llm/cheapest', (c) => {
    const tier = String(c.req.query('tier') || '').trim().toLowerCase();
    const provider = String(c.req.query('provider') || '').trim().toLowerCase();
    const limit = Math.min(100, Math.max(1, Number.parseInt(c.req.query('limit') || '15', 10) || 15));

    const models = [...(snapshots.llmSnapshot?.models || [])]
      .filter((m) => {
        if (tier && tier !== 'all' && String(m.tier || '').toLowerCase() !== tier) return false;
        if (provider && String(m.provider || '').toLowerCase() !== provider) return false;
        return true;
      })
      .sort(
        (a, b) =>
          a.inputPer1M * 0.75 + a.outputPer1M * 0.25 - (b.inputPer1M * 0.75 + b.outputPer1M * 0.25),
      )
      .slice(0, limit);

    return c.json({
      ok: true,
      fetchedAt: snapshots.llmSnapshot?.meta?.fetchedAt || '',
      totalModels: snapshots.llmSnapshot?.meta?.selectedCount || models.length,
      count: models.length,
      models,
    });
  });

  app.get('/v1/radar/latest', (c) => {
    const limit = Math.min(30, Math.max(1, Number.parseInt(c.req.query('limit') || '10', 10) || 10));
    const radar = snapshots.latestRadar;
    const entries = (radar?.entries || []).slice(0, limit);
    return c.json({
      ok: true,
      date: radar?.date || null,
      dailySummary: radar?.dailySummary || '',
      totalEntries: radar?.entries?.length || 0,
      count: entries.length,
      entries,
    });
  });

  // 2c. Prewarmed showcase list
  app.get('/v1/prewarmed', (c) => {
    const items = ledger.listPrewarmedAudits();
    return c.json({
      ok: true,
      count: items.length,
      items,
    });
  });

  // 3. POST /v1/audit/seo-geo (also dispatched from POST /v1/audit when body.url is present)
  async function handleSeoGeoAudit(c, body) {
    const ip = extractCallerIp(c, { trustedProxies });
    const auth = resolveAuth((k) => c.req.header(k), ip);
    if (auth.error) {
      return c.json({ ok: false, error: auth.error.code, message: auth.error.message }, auth.error.status);
    }

    const parsed = SeoGeoRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        { ok: false, error: 'VALIDATION_ERROR', issues: parsed.error.issues },
        400,
      );
    }

    const { url, deepAiReview, bypassCache } = parsed.data;

    // SSRF syntactic & literal IP barrier FIRST (before quota or cache!)
    try {
      assertUrlSyntaxSafe(url);
    } catch (err) {
      if (err instanceof SsrfError) {
        return c.json(
          { ok: false, error: err.code, message: err.message, details: err.details },
          err.statusCode || 403,
        );
      }
      return c.json({ ok: false, error: 'INVALID_URL', message: err.message }, 400);
    }

    const isPaid = auth.tier === 'paid';
    const wantsDeep = Boolean(deepAiReview && isPaid);
    const cost = wantsDeep ? 3 : 1;

    const prewarmed =
      !bypassCache && !wantsDeep ? ledger.getPrewarmedAudit('seo-geo', url) : null;

    // Enforce quota / billing
    const quotaCheck = chargeQuota(auth, {
      cost,
      endpoint: '/v1/audit/seo-geo',
      channel: 'http',
      target: url,
      cacheHit: Boolean(prewarmed),
    });
    if (!quotaCheck.ok) {
      return c.json(
        {
          ok: false,
          error: quotaCheck.code,
          message: quotaCheck.message,
          quota: quotaCheck.quota,
        },
        quotaCheck.status,
      );
    }

    let report;
    let cacheHit = false;
    try {
      if (prewarmed) {
        cacheHit = true;
        c.header('X-Gateway-Cache', 'PREWARMED-HIT');
        report = {
          ...(prewarmed.auditPayload || {}),
          targetUrl: prewarmed.target,
          finalUrl: prewarmed.target,
          overallScore: prewarmed.overallScore,
          grade: prewarmed.grade,
          summary: prewarmed.summary,
          highlights: prewarmed.highlights,
          remediationTemplates: prewarmed.remediationTemplates,
          prewarmedSlug: prewarmed.slug,
          updatedAt: prewarmed.updatedAt,
          latencyMs: 1,
        };
      } else {
        c.header('X-Gateway-Cache', 'LIVE-MISS');
        report = await auditWebsiteSeoGeo(url, auditOptions);
      }
    } catch (err) {
      if (err instanceof SsrfError) {
        return c.json(
          { ok: false, error: err.code, message: err.message, details: err.details },
          err.statusCode || 403,
        );
      }
      const status = err.statusCode || (err.code === 'FETCH_TIMEOUT' ? 504 : 502);
      return c.json({ ok: false, error: err.code || 'AUDIT_FAILED', message: err.message }, status);
    }

    let grokDeepReview = null;
    if (wantsDeep) {
      grokDeepReview = await runGrokDeepReview(report, grokOptions);
    }

    if (!isPaid) {
      const { remediationTemplates: _locked, ...summaryReport } = report;
      return c.json({
        ok: true,
        tier: 'free',
        cacheHit,
        quota: quotaCheck.quota,
        audit: summaryReport,
        deepAiReviewSkipped: deepAiReview ? 'Deep AI review requires a paid ak_live_ API key or RapidAPI.' : undefined,
        unlockHint: {
          lockedFields: ['remediationTemplates', 'grokDeepReview'],
          message:
            '免费层仅返回评分摘要与问题诊断；升级至付费 API Key（ak_live_）或 RapidAPI 即可解锁完整可复制的 /llms.txt、robots.txt、JSON-LD 修复代码模板及沙箱 Grok 深度点评。',
          redeemEndpoint: '/v1/billing/redeem',
        },
      });
    }

    return c.json({
      ok: true,
      tier: auth.authMode,
      cacheHit,
      quota: quotaCheck.quota,
      audit: report,
      ...(grokDeepReview ? { grokDeepReview } : {}),
    });
  }

  app.post('/v1/audit/seo-geo', async (c) => {
    let body;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ ok: false, error: 'INVALID_JSON', message: 'Request body must be valid JSON.' }, 400);
    }
    return handleSeoGeoAudit(c, body);
  });

  // 4. POST /v1/audit/github-repo (also dispatched from POST /v1/audit when body.repo is present)
  async function handleGitHubRepoAudit(c, body) {
    const ip = extractCallerIp(c, { trustedProxies });
    const auth = resolveAuth((k) => c.req.header(k), ip);
    if (auth.error) {
      return c.json({ ok: false, error: auth.error.code, message: auth.error.message }, auth.error.status);
    }

    const parsed = GitHubRepoRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ ok: false, error: 'VALIDATION_ERROR', issues: parsed.error.issues }, 400);
    }

    const { repo, bypassCache } = parsed.data;
    const prewarmed = !bypassCache ? ledger.getPrewarmedAudit('github-repo', repo) : null;

    const quotaCheck = chargeQuota(auth, {
      cost: 1,
      endpoint: '/v1/audit/github-repo',
      channel: 'http',
      target: repo,
      cacheHit: Boolean(prewarmed),
    });
    if (!quotaCheck.ok) {
      return c.json(
        { ok: false, error: quotaCheck.code, message: quotaCheck.message, quota: quotaCheck.quota },
        quotaCheck.status,
      );
    }

    try {
      if (prewarmed) {
        c.header('X-Gateway-Cache', 'PREWARMED-HIT');
        return c.json({
          ok: true,
          tier: auth.tier,
          cacheHit: true,
          quota: quotaCheck.quota,
          audit: {
            ...(prewarmed.auditPayload || {}),
            repo: prewarmed.target,
            overallScore: prewarmed.overallScore,
            grade: prewarmed.grade,
            summary: prewarmed.summary,
            highlights: prewarmed.highlights,
            prewarmedSlug: prewarmed.slug,
            updatedAt: prewarmed.updatedAt,
            latencyMs: 1,
          },
        });
      }

      c.header('X-Gateway-Cache', 'LIVE-MISS');
      const report = await auditGitHubRepo(repo, {
        ...auditOptions,
        gpuSnapshot: snapshots.gpuSnapshot,
        monetizationConfig,
      });

      return c.json({
        ok: true,
        tier: auth.tier,
        cacheHit: false,
        quota: quotaCheck.quota,
        audit: report,
      });
    } catch (err) {
      const status = err.statusCode || 502;
      return c.json({ ok: false, error: err.code || 'GITHUB_AUDIT_FAILED', message: err.message }, status);
    }
  }

  app.post('/v1/audit/github-repo', async (c) => {
    let body;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ ok: false, error: 'INVALID_JSON', message: 'Request body must be valid JSON.' }, 400);
    }
    return handleGitHubRepoAudit(c, body);
  });

  // 4b. POST /v1/audit — Unified dispatcher accepting `{ url }` or `{ repo }`
  app.post('/v1/audit', async (c) => {
    let body;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ ok: false, error: 'INVALID_JSON', message: 'Request body must be valid JSON.' }, 400);
    }
    if (body && typeof body.url === 'string' && body.url.trim()) {
      return handleSeoGeoAudit(c, body);
    }
    if (body && typeof body.repo === 'string' && body.repo.trim()) {
      return handleGitHubRepoAudit(c, body);
    }
    return c.json(
      {
        ok: false,
        error: 'VALIDATION_ERROR',
        message: 'Provide either "url" (for AI-SEO/GEO audit) or "repo" (for GitHub anti-wrapper audit).',
      },
      400,
    );
  });

  // 5. POST /v1/advisor/compute
  app.post('/v1/advisor/compute', async (c) => {
    const ip = extractCallerIp(c, { trustedProxies });
    const auth = resolveAuth((k) => c.req.header(k), ip);
    if (auth.error) {
      return c.json({ ok: false, error: auth.error.code, message: auth.error.message }, auth.error.status);
    }

    let body;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ ok: false, error: 'INVALID_JSON', message: 'Request body must be valid JSON.' }, 400);
    }

    const parsed = ComputeAdvisorRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ ok: false, error: 'VALIDATION_ERROR', issues: parsed.error.issues }, 400);
    }

    const advice = adviseCompute(parsed.data, {
      gpuSnapshot: snapshots.gpuSnapshot,
      llmSnapshot: snapshots.llmSnapshot,
      monetizationConfig,
    });

    ledger.recordUsage({
      subjectType: auth.authMode,
      subjectId: auth.subjectId,
      endpoint: '/v1/advisor/compute',
      channel: auth.authMode === 'rapidapi' ? 'rapidapi' : 'http',
      creditsCharged: 0,
      statusCode: 200,
      cacheHit: true,
      target: `${parsed.data.paramsBillions}B-${parsed.data.quantization}`,
    });

    return c.json({
      ok: true,
      tier: auth.tier,
      advisor: advice,
    });
  });

  // 6. POST /v1/billing/redeem (One-time Voucher Code + Anti-Bruteforce IP Rate Limit)
  app.post('/v1/billing/redeem', async (c) => {
    const ip = extractCallerIp(c, { trustedProxies });
    const rate = ledger.checkRedeemRateLimit(ip);
    if (!rate.allowed) {
      c.header('Retry-After', String(rate.retryAfterSeconds));
      return c.json(
        {
          ok: false,
          error: 'REDEEM_RATE_LIMITED',
          message: `Too many failed voucher redemption attempts from this IP (max ${rate.limit}/hour). Please retry later.`,
          rateLimit: rate,
        },
        429,
      );
    }

    let body;
    try {
      body = await c.req.json();
    } catch {
      ledger.recordRedeemFailure(ip, 'INVALID_JSON');
      return c.json({ ok: false, error: 'INVALID_JSON', message: 'Request body must be valid JSON.' }, 400);
    }

    const parsed = RedeemRequestSchema.safeParse(body);
    if (!parsed.success) {
      ledger.recordRedeemFailure(ip, 'VALIDATION_ERROR');
      return c.json({ ok: false, error: 'VALIDATION_ERROR', issues: parsed.error.issues }, 400);
    }

    const result = ledger.redeemVoucher(parsed.data);
    if (!result.ok) {
      ledger.recordRedeemFailure(ip, result.error || 'REDEEM_FAILED');
      const status = result.status || (result.error === 'ALREADY_REDEEMED' ? 409 : 400);
      return c.json(result, status);
    }

    const publicBase = String(
      monetizationConfig?.channels?.liveApiBaseUrl || 'https://alpha-api.19970128.xyz',
    )
      .trim()
      .replace(/\/+$/, '');
    const activeKeyForMcp = result.apiKey || parsed.data.existingApiKey || 'ak_live_YOUR_API_KEY';
    const mcpConfig = {
      mcpServers: {
        'alpha-radar-live': {
          type: 'streamable-http',
          url: `${publicBase}/mcp`,
          headers: {
            Authorization: `Bearer ${activeKeyForMcp}`,
          },
        },
      },
    };

    return c.json(
      {
        ...result,
        mcpConfig,
        mcpServers: mcpConfig.mcpServers,
      },
      200,
    );
  });

  // 7. POST /v1/billing/webhook (SkillPay / LemonSqueezy / Gumroad)
  app.post('/v1/billing/webhook', async (c) => {
    const rawBody = await c.req.text();
    let payload;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return c.json({ ok: false, error: 'INVALID_JSON', message: 'Webhook body must be JSON.' }, 400);
    }

    const provider = String(
      c.req.query('provider') ||
        c.req.header('x-billing-provider') ||
        payload.provider ||
        (c.req.header('x-signature') ? 'lemonsqueezy' : 'skillpay'),
    )
      .trim()
      .toLowerCase();

    const secretMap = {
      lemonsqueezy:
        getSecret('LEMONSQUEEZY_WEBHOOK_SECRET', 'lemonSqueezyWebhookSecret') ||
        getSecret('GATEWAY_BILLING_SECRET', 'billingSecret'),
      gumroad:
        getSecret('GUMROAD_WEBHOOK_SECRET', 'gumroadWebhookSecret') ||
        getSecret('GATEWAY_BILLING_SECRET', 'billingSecret'),
      skillpay:
        getSecret('SKILLPAY_WEBHOOK_SECRET', 'skillPayWebhookSecret') ||
        getSecret('GATEWAY_BILLING_SECRET', 'billingSecret'),
    };
    const secret = secretMap[provider] || getSecret('GATEWAY_BILLING_SECRET', 'billingSecret');

    if (!secret) {
      return c.json(
        {
          ok: false,
          error: 'WEBHOOK_SECRET_NOT_CONFIGURED',
          message: `Billing webhook secret for "${provider}" is not configured.`,
        },
        503,
      );
    }

    const signature =
      c.req.header('x-signature') ||
      c.req.header('x-skillpay-signature') ||
      c.req.header('x-gumroad-signature') ||
      '';

    if (!verifyHmacSha256(rawBody, signature, secret)) {
      return c.json(
        { ok: false, error: 'INVALID_SIGNATURE', message: 'Webhook HMAC-SHA256 signature verification failed.' },
        401,
      );
    }

    const orderId = String(
      payload.orderId || payload.order_id || payload.data?.id || payload.sale_id || '',
    ).trim();
    const eventId = String(
      payload.eventId || payload.event_id || `${provider}:${orderId}`,
    ).trim();
    const eventType = String(
      payload.eventType || payload.meta?.event_name || 'order_paid',
    ).trim();
    const credits = Math.max(
      1,
      Math.floor(Number(payload.credits || payload.meta?.custom_data?.credits || 100)),
    );
    const customerLabel = String(
      payload.label ||
        payload.email ||
        payload.data?.attributes?.user_email ||
        `${provider}-${orderId}`,
    ).slice(0, 80);

    if (!orderId) {
      return c.json({ ok: false, error: 'MISSING_ORDER_ID', message: 'Webhook payload missing orderId.' }, 400);
    }

    const grant = ledger.recordWebhookGrant({
      eventId,
      provider,
      eventType,
      orderId,
      credits,
      label: customerLabel,
      payload,
    });

    return c.json(grant, 200);
  });

  // 8. ALL /mcp — Remote Streamable HTTP MCP Server
  app.all('/mcp', async (c) => {
    const ip = extractCallerIp(c, { trustedProxies });
    const auth = resolveAuth((k) => c.req.header(k), ip);
    return handleMcpHttpRequest(c.req.raw, {
      auth,
      ledger,
      snapshots,
      monetizationConfig,
      chargeQuota,
      auditOptions,
      grokOptions,
    });
  });

  return {
    app,
    ledger,
    snapshots,
    monetizationConfig,
    prewarmedSyncedCount,
    reloadData,
    stopHotReload,
    getLastReloadedAt: () => lastReloadedAt,
    host,
    port,
  };
}
