/**
 * Canonical Machine & Agent Discovery Builders (`packages/live-gateway/src/discovery.mjs`).
 *
 * Shared by BOTH:
 * - Static Astro endpoints (`src/pages/.well-known/mcp.json.ts` & `src/pages/openapi.json.ts` -> alpha.19970128.xyz)
 * - Live Hono Gateway (`packages/live-gateway/src/app.mjs` -> alpha-api.19970128.xyz)
 *
 * Guarantees 100% parity between static discovery files and live API responses.
 */

export const DISCOVERY_VERSION = '1.1.0';
export const DEFAULT_SITE_BASE_URL = 'https://alpha.19970128.xyz';
export const DEFAULT_API_BASE_URL = 'https://alpha-api.19970128.xyz';

export const CANONICAL_MCP_TOOLS = [
  {
    name: 'audit_website_ai_seo',
    description:
      'Audit any public website URL for AI-SEO & GEO readiness (/llms.txt, robots.txt AI crawlers, Schema.org JSON-LD, technical SEO) with DNS-level SSRF protection.',
    credits: { standard: 1, deepAiReview: 3 },
    inputSchema: {
      type: 'object',
      required: ['url'],
      properties: {
        url: {
          type: 'string',
          format: 'uri',
          description: 'Public HTTP or HTTPS URL to audit',
        },
        deepAiReview: {
          type: 'boolean',
          default: false,
          description: 'Paid API key / RapidAPI only: run sandboxed tool-disabled Grok deep executive review',
        },
        bypassCache: {
          type: 'boolean',
          default: false,
          description: 'Bypass prewarmed SQLite cache and run a fresh fetch',
        },
      },
    },
  },
  {
    name: 'audit_github_repo_authenticity',
    description:
      'Inspect a public GitHub repository (owner/repo) for code authenticity, anti-wrapper risk score (1-10), star velocity, and cheapest cloud GPU deployment recommendations.',
    credits: { standard: 1 },
    inputSchema: {
      type: 'object',
      required: ['repo'],
      properties: {
        repo: {
          type: 'string',
          minLength: 3,
          description: 'GitHub repository in "owner/repo" format or GitHub URL',
        },
        bypassCache: {
          type: 'boolean',
          default: false,
          description: 'Bypass prewarmed SQLite cache',
        },
      },
    },
  },
  {
    name: 'recommend_cheapest_gpu_or_llm',
    description:
      'Estimate LLM VRAM requirements and compute cheapest multi-cloud GPU self-hosting vs LLM API costs and breakeven token volume using live Alpha Radar Hub snapshots.',
    credits: { standard: 0 },
    inputSchema: {
      type: 'object',
      required: ['paramsBillions'],
      properties: {
        paramsBillions: {
          type: 'number',
          exclusiveMinimum: 0,
          maximum: 2000,
          description: 'Model size in billions of parameters (e.g. 7, 32, 70, 671)',
        },
        quantization: {
          type: 'string',
          enum: ['FP16', 'INT8', 'INT4'],
          default: 'INT4',
          description: 'Weight quantization precision',
        },
        contextLength: {
          type: 'integer',
          minimum: 512,
          maximum: 2000000,
          default: 8192,
          description: 'Context window length in tokens',
        },
        concurrency: {
          type: 'integer',
          minimum: 1,
          maximum: 256,
          default: 4,
          description: 'Concurrent inference requests',
        },
        dailyTokensMillions: {
          type: 'number',
          exclusiveMinimum: 0,
          maximum: 100000,
          default: 10,
          description: 'Expected daily token volume in millions',
        },
        preferredPricing: {
          type: 'string',
          enum: ['all', 'on-demand', 'spot'],
          default: 'on-demand',
          description: 'GPU pricing type preference',
        },
      },
    },
  },
  {
    name: 'list_latest_alpha_radar',
    description:
      'List the latest curated anti-wrapper open-source alpha radar discoveries and top cloud GPU / LLM pricing benchmarks from Alpha Radar Hub.',
    credits: { standard: 0 },
    inputSchema: {
      type: 'object',
      properties: {
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 20,
          default: 8,
          description: 'Maximum radar entries to return',
        },
      },
    },
  },
];

export function buildMcpDiscoveryDocument(options = {}) {
  const siteBase = String(options.siteBaseUrl || DEFAULT_SITE_BASE_URL).replace(/\/+$/, '');
  const apiBase = String(options.apiBaseUrl || DEFAULT_API_BASE_URL).replace(/\/+$/, '');
  const freeDailyLimit = Number(options.freeDailyLimit || 3);

  const mcpServers = {
    'alpha-radar-live': {
      type: 'streamable-http',
      url: `${apiBase}/mcp`,
      headers: {
        Authorization: 'Bearer ak_live_OPTIONAL_FOR_PRO_TIER',
      },
    },
  };

  return {
    schema_version: '1.0',
    name: 'alpha-radar-live-gateway',
    display_name: 'Alpha Radar Hub Live Gateway & MCP Server',
    version: DISCOVERY_VERSION,
    description:
      'Deterministic cloud GPU & LLM API pricing intelligence, real-time website AI-SEO/GEO auditor, and GitHub anti-wrapper repository inspector over Streamable HTTP MCP.',
    homepage: `${siteBase}/en/`,
    documentation_url: `${siteBase}/en/live-audit/`,
    openapi_url: `${apiBase}/openapi.json`,
    endpoint: `${apiBase}/mcp`,
    transport: 'streamable-http',
    authentication: {
      type: 'optional_bearer',
      scheme: 'Bearer',
      header: 'Authorization',
      alternative_header: 'X-API-Key',
      key_prefix: 'ak_live_',
      voucher_redemption_url: `${siteBase}/en/pricing/`,
      redeem_endpoint: `${apiBase}/v1/billing/redeem`,
      quota_endpoint: `${apiBase}/v1/billing/me`,
    },
    tiers: {
      free_anonymous: {
        daily_audit_limit_per_ip: freeDailyLimit,
        snapshot_tools_unlimited: true,
        remediation_templates_included: false,
        grok_deep_review_included: false,
        note: `Anonymous callers receive ${freeDailyLimit} live website/repo audits per day per IP plus unlimited compute advisor and radar snapshot calls.`,
      },
      pro_pass: {
        credits_per_standard_audit: 1,
        credits_per_grok_deep_review: 3,
        credits_expire: false,
        remediation_templates_included: true,
        grok_deep_review_included: true,
        note: 'Redeem a one-time voucher at /en/pricing/ or POST /v1/billing/redeem to mint an ak_live_ bearer key with non-expiring credits.',
      },
    },
    tools: CANONICAL_MCP_TOOLS,
    mcpServers,
  };
}

export function buildOpenApiDocument(options = {}) {
  const siteBase = String(options.siteBaseUrl || DEFAULT_SITE_BASE_URL).replace(/\/+$/, '');
  const apiBase = String(options.apiBaseUrl || DEFAULT_API_BASE_URL).replace(/\/+$/, '');

  return {
    openapi: '3.1.0',
    info: {
      title: 'Alpha Radar Hub Live Gateway API',
      version: DISCOVERY_VERSION,
      summary:
        'Live cloud GPU & LLM API pricing feeds, AI-SEO/GEO website auditing, GitHub anti-wrapper scoring, and self-service voucher billing.',
      description:
        'Deterministic REST API and Streamable HTTP MCP gateway powering Alpha Radar Hub. Anonymous callers get 3 live audits/day/IP; Pro bearer keys (ak_live_*) unlock copy-paste remediation templates and sandboxed Grok deep architecture reviews.',
      contact: {
        name: 'Alpha Radar Hub',
        url: `${siteBase}/en/`,
      },
      license: {
        name: 'MIT',
        url: 'https://github.com/zghmvpGoogle/alpha-radar-hub',
      },
    },
    servers: [
      {
        url: apiBase,
        description: 'Production Live Gateway & MCP Server',
      },
    ],
    tags: [
      { name: 'System', description: 'Health, metadata, and discovery endpoints' },
      { name: 'Pricing & Radar', description: 'Live snapshot-backed GPU, LLM, and open-source radar endpoints' },
      { name: 'Audits', description: 'Real-time AI-SEO/GEO website and GitHub repo authenticity audits' },
      { name: 'Billing', description: 'Self-service voucher redemption and bearer key quota inspection' },
    ],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'ak_live_*',
          description:
            'Optional Pro/Max bearer API key minted via POST /v1/billing/redeem (also accepted via X-API-Key header).',
        },
      },
      schemas: {
        ErrorResponse: {
          type: 'object',
          required: ['ok', 'error', 'message'],
          properties: {
            ok: { type: 'boolean', const: false },
            error: { type: 'string' },
            message: { type: 'string' },
          },
        },
        UnifiedAuditRequest: {
          type: 'object',
          description: 'Provide either `url` for a website AI-SEO/GEO audit or `repo` for a GitHub anti-wrapper audit.',
          properties: {
            url: { type: 'string', format: 'uri', example: 'https://alpha.19970128.xyz/' },
            repo: { type: 'string', example: 'vllm-project/vllm' },
            deepAiReview: { type: 'boolean', default: false },
            bypassCache: { type: 'boolean', default: false },
          },
        },
        SeoGeoAuditRequest: {
          type: 'object',
          required: ['url'],
          properties: {
            url: { type: 'string', format: 'uri', example: 'https://alpha.19970128.xyz/' },
            deepAiReview: { type: 'boolean', default: false },
            bypassCache: { type: 'boolean', default: false },
          },
        },
        GitHubRepoAuditRequest: {
          type: 'object',
          required: ['repo'],
          properties: {
            repo: { type: 'string', example: 'vllm-project/vllm' },
            bypassCache: { type: 'boolean', default: false },
          },
        },
        ComputeAdvisorRequest: {
          type: 'object',
          required: ['paramsBillions'],
          properties: {
            paramsBillions: { type: 'number', example: 70 },
            quantization: { type: 'string', enum: ['FP16', 'INT8', 'INT4'], default: 'INT4' },
            contextLength: { type: 'integer', default: 8192 },
            concurrency: { type: 'integer', default: 4 },
            dailyTokensMillions: { type: 'number', default: 10 },
            inputOutputRatio: { type: 'number', default: 0.75 },
            preferredPricing: { type: 'string', enum: ['all', 'on-demand', 'spot'], default: 'on-demand' },
          },
        },
        RedeemVoucherRequest: {
          type: 'object',
          required: ['code'],
          properties: {
            code: { type: 'string', minLength: 4, maxLength: 128, example: 'ARH-PRO-XXXX-XXXX-XXXX-XXXX' },
            label: { type: 'string', maxLength: 80, default: 'web-redeem' },
            existingApiKey: { type: 'string', description: 'Optional existing ak_live_ key to top up' },
          },
        },
      },
    },
    paths: {
      '/healthz': {
        get: {
          tags: ['System'],
          operationId: 'getHealthz',
          summary: 'Health check and live snapshot summary',
          responses: {
            '200': {
              description: 'Gateway health status, uptime, and snapshot counts',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      ok: { type: 'boolean' },
                      service: { type: 'string' },
                      version: { type: 'string' },
                      status: { type: 'string' },
                      uptimeSeconds: { type: 'integer' },
                      prewarmedAuditsCount: { type: 'integer' },
                    },
                  },
                },
              },
            },
          },
        },
      },
      '/v1/meta': {
        get: {
          tags: ['System'],
          operationId: 'getGatewayMeta',
          summary: 'Gateway capability manifest, snapshot timestamps, and endpoint directory',
          responses: {
            '200': {
              description: 'Gateway metadata manifest',
              content: { 'application/json': { schema: { type: 'object' } } },
            },
          },
        },
      },
      '/v1/gpu/cheapest': {
        get: {
          tags: ['Pricing & Radar'],
          operationId: 'getCheapestGpus',
          summary: 'List cheapest live cloud GPU offers from dstackai/gpuhunt snapshot',
          parameters: [
            { name: 'gpuModel', in: 'query', schema: { type: 'string' }, description: 'Filter by GPU model (e.g. H100 80GB, RTX 4090)' },
            { name: 'pricingType', in: 'query', schema: { type: 'string', enum: ['on-demand', 'spot'] } },
            { name: 'minVram', in: 'query', schema: { type: 'integer', minimum: 0 } },
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 15 } },
          ],
          responses: {
            '200': {
              description: 'Sorted cheapest cloud GPU offers and per-model summary',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      ok: { type: 'boolean' },
                      fetchedAt: { type: 'string' },
                      totalOffers: { type: 'integer' },
                      offers: { type: 'array', items: { type: 'object' } },
                      summaryByGpu: { type: 'array', items: { type: 'object' } },
                    },
                  },
                },
              },
            },
          },
        },
      },
      '/v1/llm/cheapest': {
        get: {
          tags: ['Pricing & Radar'],
          operationId: 'getCheapestLlms',
          summary: 'List cheapest LLM API models from BerriAI/litellm snapshot',
          parameters: [
            { name: 'tier', in: 'query', schema: { type: 'string', enum: ['frontier', 'balanced', 'budget', 'open-weights'] } },
            { name: 'provider', in: 'query', schema: { type: 'string' } },
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100, default: 15 } },
          ],
          responses: {
            '200': {
              description: 'Sorted cheapest LLM API models by blended 3:1 token rate',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      ok: { type: 'boolean' },
                      fetchedAt: { type: 'string' },
                      totalModels: { type: 'integer' },
                      models: { type: 'array', items: { type: 'object' } },
                    },
                  },
                },
              },
            },
          },
        },
      },
      '/v1/radar/latest': {
        get: {
          tags: ['Pricing & Radar'],
          operationId: 'getLatestRadar',
          summary: 'Fetch the latest audited anti-wrapper open-source alpha radar issue',
          parameters: [
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 30, default: 10 } },
          ],
          responses: {
            '200': {
              description: 'Latest curated anti-wrapper radar issue and entries',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      ok: { type: 'boolean' },
                      date: { type: ['string', 'null'] },
                      dailySummary: { type: 'string' },
                      count: { type: 'integer' },
                      entries: { type: 'array', items: { type: 'object' } },
                    },
                  },
                },
              },
            },
          },
        },
      },
      '/v1/audit': {
        post: {
          tags: ['Audits'],
          operationId: 'runUnifiedAudit',
          summary: 'Run a live AI-SEO/GEO website audit (via `url`) or GitHub anti-wrapper audit (via `repo`)',
          security: [{}, { bearerAuth: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/UnifiedAuditRequest' },
              },
            },
          },
          responses: {
            '200': {
              description: 'Audit report with score, signals, and optional remediation templates (Pro tier)',
              content: { 'application/json': { schema: { type: 'object' } } },
            },
            '400': { description: 'Validation error', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
            '403': { description: 'Blocked by DNS SSRF protection', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
            '429': { description: 'Anonymous daily free quota exceeded', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
          },
        },
      },
      '/v1/audit/seo-geo': {
        post: {
          tags: ['Audits'],
          operationId: 'auditWebsiteSeoGeo',
          summary: 'Audit a public URL for AI-SEO & GEO citation readiness',
          security: [{}, { bearerAuth: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/SeoGeoAuditRequest' },
              },
            },
          },
          responses: {
            '200': { description: 'Website AI-SEO & GEO report', content: { 'application/json': { schema: { type: 'object' } } } },
            '403': { description: 'SSRF blocked', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
            '429': { description: 'Quota exceeded', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
          },
        },
      },
      '/v1/audit/github-repo': {
        post: {
          tags: ['Audits'],
          operationId: 'auditGitHubRepo',
          summary: 'Audit a public GitHub repository for anti-wrapper authenticity & GPU sizing',
          security: [{}, { bearerAuth: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/GitHubRepoAuditRequest' },
              },
            },
          },
          responses: {
            '200': { description: 'GitHub authenticity & GPU deployment report', content: { 'application/json': { schema: { type: 'object' } } } },
            '429': { description: 'Quota exceeded', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
          },
        },
      },
      '/v1/advisor/compute': {
        post: {
          tags: ['Pricing & Radar'],
          operationId: 'adviseCompute',
          summary: 'Estimate LLM VRAM requirements and GPU self-hosting vs LLM API payback',
          security: [{}, { bearerAuth: [] }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/ComputeAdvisorRequest' },
              },
            },
          },
          responses: {
            '200': { description: 'VRAM and payback recommendation', content: { 'application/json': { schema: { type: 'object' } } } },
          },
        },
      },
      '/v1/billing/redeem': {
        post: {
          tags: ['Billing'],
          operationId: 'redeemVoucher',
          summary: 'Atomically redeem a one-time voucher code for an ak_live_ bearer API key and MCP config',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/RedeemVoucherRequest' },
              },
            },
          },
          responses: {
            '200': {
              description: 'Minted or topped-up API key with ready-to-paste mcpServers JSON',
              content: { 'application/json': { schema: { type: 'object' } } },
            },
            '400': { description: 'Invalid voucher code', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
            '409': { description: 'Voucher already redeemed', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
            '410': { description: 'Voucher batch revoked', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
            '429': { description: 'Anti-bruteforce IP rate limit triggered', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
          },
        },
      },
      '/v1/billing/me': {
        get: {
          tags: ['Billing'],
          operationId: 'getBillingAccount',
          summary: 'Inspect active bearer key credits, plan tier, or anonymous daily IP quota',
          security: [{}, { bearerAuth: [] }],
          responses: {
            '200': {
              description: 'Active account tier and remaining quota/credits',
              content: { 'application/json': { schema: { type: 'object' } } },
            },
            '401': { description: 'Invalid or revoked API key', content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } } },
          },
        },
      },
      '/v1/quota': {
        get: {
          tags: ['Billing'],
          operationId: 'getQuota',
          summary: 'Legacy alias of GET /v1/billing/me for quota inspection',
          security: [{}, { bearerAuth: [] }],
          responses: {
            '200': { description: 'Active quota and credit balance', content: { 'application/json': { schema: { type: 'object' } } } },
          },
        },
      },
    },
  };
}
