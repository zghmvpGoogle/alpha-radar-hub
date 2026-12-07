/**
 * Remote Streamable HTTP MCP Server (`packages/live-gateway/src/mcp.mjs`).
 *
 * Exposes 4 tools over standard MCP Streamable HTTP (`ALL /mcp`):
 * 1. `audit_website_ai_seo`
 * 2. `audit_github_repo_authenticity`
 * 3. `recommend_cheapest_gpu_or_llm`
 * 4. `list_latest_alpha_radar`
 *
 * Uses the exact same SQLite quota ledger & auth tiers (Bearer API key, RapidAPI,
 * or free anonymous daily IP quota) as the REST API.
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';
import { adviseCompute } from './auditors/compute.mjs';
import { auditGitHubRepo } from './auditors/github-repo.mjs';
import { auditWebsiteSeoGeo } from './auditors/seo-geo.mjs';
import { runGrokDeepReview } from './grok-sandbox.mjs';
import { assertUrlSyntaxSafe } from './security/ssrf.mjs';

export const MCP_TOOL_NAMES = [
  'audit_website_ai_seo',
  'audit_github_repo_authenticity',
  'recommend_cheapest_gpu_or_llm',
  'list_latest_alpha_radar',
];

function formatToolJsonResult(data, isError = false) {
  return {
    isError,
    content: [
      {
        type: 'text',
        text: JSON.stringify(data, null, 2),
      },
    ],
  };
}

export function createMcpServerInstance({
  auth,
  ledger,
  snapshots,
  monetizationConfig,
  chargeQuota,
  auditOptions = {},
  grokOptions = {},
}) {
  const server = new McpServer({
    name: 'alpha-radar-live-gateway',
    version: '1.0.0',
  });

  // Tool 1: audit_website_ai_seo
  server.tool(
    'audit_website_ai_seo',
    'Audit any public website URL for AI-SEO & GEO readiness (/llms.txt, robots.txt AI crawlers, Schema.org JSON-LD, technical SEO) with DNS-level SSRF protection.',
    {
      url: z.string().url().describe('Public HTTP or HTTPS URL to audit'),
      deepAiReview: z
        .boolean()
        .optional()
        .describe('Paid API key / RapidAPI only: run sandboxed tool-disabled Grok deep executive review'),
      bypassCache: z.boolean().optional().describe('Bypass prewarmed SQLite cache and run a fresh fetch'),
    },
    async ({ url, deepAiReview = false, bypassCache = false }) => {
      try {
        assertUrlSyntaxSafe(url);

        const isPaid = auth.tier === 'paid';
        const wantsDeep = Boolean(deepAiReview && isPaid);
        const cost = wantsDeep ? 3 : 1;

        const prewarmed =
          !bypassCache && !wantsDeep ? ledger.getPrewarmedAudit('seo-geo', url) : null;

        const quotaCheck = chargeQuota(auth, {
          cost,
          endpoint: '/mcp:audit_website_ai_seo',
          channel: auth.authMode === 'rapidapi' ? 'rapidapi' : 'mcp',
          target: url,
          cacheHit: Boolean(prewarmed),
        });
        if (!quotaCheck.ok) {
          return formatToolJsonResult(
            {
              error: quotaCheck.code,
              message: quotaCheck.message,
              quota: quotaCheck.quota,
            },
            true,
          );
        }

        let report;
        let cacheHit = false;
        if (prewarmed) {
          cacheHit = true;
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
          };
        } else {
          report = await auditWebsiteSeoGeo(url, auditOptions);
        }

        let grokDeepReview = null;
        if (wantsDeep) {
          grokDeepReview = await runGrokDeepReview(report, grokOptions);
        }

        if (!isPaid) {
          const { remediationTemplates: _hidden, ...summaryOnly } = report;
          return formatToolJsonResult({
            tier: 'free',
            cacheHit,
            quota: quotaCheck.quota,
            result: summaryOnly,
            unlockHint:
              'Provide an Authorization: Bearer ak_live_... API key or RapidAPI header to unlock full copyable llms.txt / robots.txt / JSON-LD remediation templates and optional Grok deep review.',
          });
        }

        return formatToolJsonResult({
          tier: auth.authMode,
          cacheHit,
          quota: quotaCheck.quota,
          result: report,
          ...(grokDeepReview ? { grokDeepReview } : {}),
        });
      } catch (err) {
        return formatToolJsonResult(
          {
            error: err.code || 'AUDIT_FAILED',
            message: err.message,
          },
          true,
        );
      }
    },
  );

  // Tool 2: audit_github_repo_authenticity
  server.tool(
    'audit_github_repo_authenticity',
    'Inspect a public GitHub repository (owner/repo) for code authenticity, anti-wrapper risk score (1-10), star velocity, and cheapest cloud GPU deployment recommendations.',
    {
      repo: z.string().min(3).describe('GitHub repository in "owner/repo" format or GitHub URL'),
      bypassCache: z.boolean().optional().describe('Bypass prewarmed SQLite cache'),
    },
    async ({ repo, bypassCache = false }) => {
      try {
        const prewarmed = !bypassCache ? ledger.getPrewarmedAudit('github-repo', repo) : null;
        const quotaCheck = chargeQuota(auth, {
          cost: 1,
          endpoint: '/mcp:audit_github_repo_authenticity',
          channel: auth.authMode === 'rapidapi' ? 'rapidapi' : 'mcp',
          target: repo,
          cacheHit: Boolean(prewarmed),
        });
        if (!quotaCheck.ok) {
          return formatToolJsonResult(
            {
              error: quotaCheck.code,
              message: quotaCheck.message,
              quota: quotaCheck.quota,
            },
            true,
          );
        }

        if (prewarmed) {
          return formatToolJsonResult({
            tier: auth.tier,
            cacheHit: true,
            quota: quotaCheck.quota,
            result: {
              ...(prewarmed.auditPayload || {}),
              repo: prewarmed.target,
              overallScore: prewarmed.overallScore,
              grade: prewarmed.grade,
              summary: prewarmed.summary,
              highlights: prewarmed.highlights,
              prewarmedSlug: prewarmed.slug,
              updatedAt: prewarmed.updatedAt,
            },
          });
        }

        const report = await auditGitHubRepo(repo, {
          ...auditOptions,
          gpuSnapshot: snapshots.gpuSnapshot,
          monetizationConfig,
        });

        return formatToolJsonResult({
          tier: auth.tier,
          cacheHit: false,
          quota: quotaCheck.quota,
          result: report,
        });
      } catch (err) {
        return formatToolJsonResult(
          {
            error: err.code || 'GITHUB_AUDIT_FAILED',
            message: err.message,
          },
          true,
        );
      }
    },
  );

  // Tool 3: recommend_cheapest_gpu_or_llm
  server.tool(
    'recommend_cheapest_gpu_or_llm',
    'Estimate LLM VRAM requirements and compute cheapest multi-cloud GPU self-hosting vs LLM API costs and breakeven token volume using live Alpha Radar Hub snapshots.',
    {
      paramsBillions: z.number().positive().max(2000).describe('Model size in billions of parameters (e.g. 7, 32, 70, 671)'),
      quantization: z.enum(['FP16', 'INT8', 'INT4']).optional().describe('Weight quantization precision (default INT4)'),
      contextLength: z.number().int().min(512).max(2_000_000).optional().describe('Context window length in tokens (default 8192)'),
      concurrency: z.number().int().min(1).max(256).optional().describe('Concurrent requests (default 4)'),
      dailyTokensMillions: z.number().positive().max(100_000).optional().describe('Expected daily token volume in millions (default 10)'),
      preferredPricing: z.enum(['all', 'on-demand', 'spot']).optional().describe('GPU pricing type preference'),
    },
    async (params) => {
      const result = adviseCompute(params, {
        gpuSnapshot: snapshots.gpuSnapshot,
        llmSnapshot: snapshots.llmSnapshot,
        monetizationConfig,
      });
      ledger.recordUsage({
        subjectType: auth.authMode,
        subjectId: auth.subjectId,
        endpoint: '/mcp:recommend_cheapest_gpu_or_llm',
        channel: auth.authMode === 'rapidapi' ? 'rapidapi' : 'mcp',
        creditsCharged: 0,
        statusCode: 200,
        cacheHit: true,
        target: `${params.paramsBillions}B-${params.quantization || 'INT4'}`,
      });
      return formatToolJsonResult(result);
    },
  );

  // Tool 4: list_latest_alpha_radar
  server.tool(
    'list_latest_alpha_radar',
    'List the latest curated anti-wrapper open-source alpha radar discoveries and top cloud GPU / LLM pricing benchmarks from Alpha Radar Hub.',
    {
      limit: z.number().int().min(1).max(20).optional().describe('Maximum radar entries to return (default 8)'),
    },
    async ({ limit = 8 }) => {
      const radar = snapshots.latestRadar;
      const entries = (radar?.entries || []).slice(0, limit).map((e) => ({
        id: e.id,
        kind: e.kind,
        title: e.title,
        sourceUrl: e.sourceUrl,
        wrapperRiskScore: e.wrapperRiskScore,
        verdictTag: e.verdictTag,
        oneLinePitch: e.oneLinePitch,
        verifiedStats: e.verifiedStats,
        tags: e.tags,
      }));
      const topGpus = (snapshots.gpuSnapshot?.summaryByGpu || []).slice(0, 6);
      const topLlms = [...(snapshots.llmSnapshot?.models || [])]
        .sort((a, b) => a.inputPer1M + a.outputPer1M - (b.inputPer1M + b.outputPer1M))
        .slice(0, 6)
        .map((m) => ({
          id: m.id,
          name: m.name,
          provider: m.provider,
          inputPer1M: m.inputPer1M,
          outputPer1M: m.outputPer1M,
          cacheReadPer1M: m.cacheReadPer1M,
        }));

      ledger.recordUsage({
        subjectType: auth.authMode,
        subjectId: auth.subjectId,
        endpoint: '/mcp:list_latest_alpha_radar',
        channel: auth.authMode === 'rapidapi' ? 'rapidapi' : 'mcp',
        creditsCharged: 0,
        statusCode: 200,
        cacheHit: true,
        target: radar?.date || 'latest',
      });

      return formatToolJsonResult({
        radarDate: radar?.date || null,
        dailySummary: radar?.dailySummary || '',
        totalEntries: radar?.entries?.length || 0,
        entries,
        benchmarks: {
          gpuFetchedAt: snapshots.gpuSnapshot?.meta?.fetchedAt || '',
          llmFetchedAt: snapshots.llmSnapshot?.meta?.fetchedAt || '',
          topGpus,
          cheapestLlms: topLlms,
        },
        siteUrl: 'https://zghmvpgoogle.github.io/alpha-radar-hub/',
      });
    },
  );

  return server;
}

export async function handleMcpHttpRequest(rawReq, context) {
  const { auth } = context;
  if (auth.error) {
    return new Response(
      JSON.stringify({
        jsonrpc: '2.0',
        error: {
          code: -32001,
          message: auth.error.message,
        },
        id: null,
      }),
      {
        status: auth.error.status || 401,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      },
    );
  }

  // Normalize missing or wildcard Accept header on POST so simple curl callers work smoothly
  // while remaining 100% compatible with standard MCP Streamable HTTP clients.
  let req = rawReq;
  if (rawReq.method === 'POST') {
    const accept = rawReq.headers.get('accept') || '';
    if (!accept.includes('application/json') || !accept.includes('text/event-stream')) {
      const headers = new Headers(rawReq.headers);
      headers.set('accept', 'application/json, text/event-stream');
      const bodyBuf = await rawReq.arrayBuffer();
      req = new Request(rawReq.url, {
        method: rawReq.method,
        headers,
        body: bodyBuf,
      });
    }
  }

  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  const server = createMcpServerInstance(context);
  await server.connect(transport);

  try {
    return await transport.handleRequest(req);
  } finally {
    try {
      await transport.close();
      await server.close();
    } catch {
      // ignore cleanup error
    }
  }
}
