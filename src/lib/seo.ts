import {
  getCuratedCardDecks,
  getCuratedComparisons,
  getCuratedExtensions,
  getGpuSnapshot,
  getLatestPodcastEpisode,
  getLatestRadarIssue,
  getLlmSnapshot,
} from './data';
import { getApifyActorUrl } from './monetization';

export const SITE_ORIGIN = 'https://alpha.19970128.xyz';
export const BASE_PATH = '';
export const SITE_URL = `${SITE_ORIGIN}${BASE_PATH}/`;
export const DEFAULT_OG_IMAGE = `${SITE_ORIGIN}${BASE_PATH}/podcast-cover.png`;

const SITE_SUFFIX = ' | Alpha Radar Hub';

/**
 * Guarantees a crisp, readable <title> within the SEO ideal 30..65 char window.
 */
export function normalizeSeoTitle(rawTitle: string): string {
  const clean = String(rawTitle || '').replace(/\s+/g, ' ').trim();
  if (!clean) {
    return 'Alpha Radar Hub — 云算力 GPU 与 AI API 性价比情报站';
  }

  const withBrand = clean.includes('Alpha Radar Hub') ? clean : `${clean}${SITE_SUFFIX}`;

  if (withBrand.length >= 30 && withBrand.length <= 65) {
    return withBrand;
  }

  if (withBrand.length < 30) {
    const padded = `${withBrand} — AI 算力与开源情报站`;
    return padded.length <= 65 ? padded : padded.slice(0, 65).trim();
  }

  // withBrand.length > 65: prefer clean title if itself fits 30..65
  if (clean.length >= 30 && clean.length <= 65) {
    return clean;
  }

  // Otherwise concisely shorten title + short brand suffix to stay <= 65
  const shortSuffix = ' | Alpha Radar';
  const maxCore = 65 - shortSuffix.length;
  const trimmedCore = clean.slice(0, maxCore - 1).trim().replace(/[，。、；：|\-—]+$/, '');
  return `${trimmedCore}…${shortSuffix}`;
}

/**
 * Guarantees a factual <meta name="description"> within the SEO ideal 70..160 char window.
 */
export function normalizeSeoDescription(rawDescription: string): string {
  const fallback =
    'Alpha Radar Hub 提供多云 GPU 按需与竞价实时比价、LLM API 月度账单测算、大模型显存与自建回本计算器、防套壳开源雷达、微播客、微插件及 3:4 视觉情报套卡。';
  let clean = String(rawDescription || '').replace(/\s+/g, ' ').trim();
  if (!clean) return fallback;

  if (clean.length < 70) {
    const suffix =
      ' —— Alpha Radar Hub 100% 基于 gpuhunt 与 litellm 官方公开快照构建，提供开源雷达、微插件与 3:4 视觉套卡。';
    clean = `${clean}${suffix}`;
  }

  if (clean.length > 160) {
    clean = clean.slice(0, 159).trim().replace(/[，、；：,\s]+$/, '') + '。';
  }

  return clean;
}

/**
 * Builds a clean absolute canonical URL for any route path.
 */
export function buildCanonicalUrl(currentPath = '/'): string {
  const raw = String(currentPath || '/').trim();
  if (/^https?:\/\//i.test(raw)) return raw;
  let normalized = (raw.startsWith('/') ? raw : `/${raw}`).replace(/^\/+/, '/');
  if (BASE_PATH && (normalized.startsWith(BASE_PATH + '/') || normalized === BASE_PATH)) {
    normalized = normalized.slice(BASE_PATH.length) || '/';
  }
  if (!normalized.endsWith('/') && !/\.[a-z0-9]+$/i.test(normalized)) {
    normalized += '/';
  }
  return `${SITE_ORIGIN}${BASE_PATH}${normalized}`;
}

export interface GlobalJsonLdInput {
  pageTitle: string;
  pageDescription: string;
  canonicalUrl: string;
}

/**
 * Emits a valid Schema.org @graph containing WebSite, SoftwareApplication, and Organization
 * entities so AI answer engines and search crawlers always have rich structured context.
 */
export function buildGlobalJsonLd({
  pageTitle,
  pageDescription,
  canonicalUrl,
}: GlobalJsonLdInput): Record<string, unknown> {
  const apifyUrl = getApifyActorUrl() || 'https://github.com/zghmvpGoogle/alpha-seo-audit-actor';
  const orgId = `${SITE_URL}#organization`;
  const websiteId = `${SITE_URL}#website`;
  const appId = `${SITE_URL}#software`;

  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Organization',
        '@id': orgId,
        name: 'Alpha Radar Hub',
        url: SITE_URL,
        logo: DEFAULT_OG_IMAGE,
        description:
          'Deterministic cloud GPU pricing hub, LLM API cost calculator, anti-wrapper open-source radar, micro-podcast, developer extensions, and 3:4 visual card gallery.',
        sameAs: [
          'https://github.com/zghmvpGoogle/alpha-radar-hub',
          apifyUrl,
        ],
      },
      {
        '@type': 'WebSite',
        '@id': websiteId,
        name: 'Alpha Radar Hub',
        url: SITE_URL,
        inLanguage: 'zh-CN',
        description: pageDescription,
        publisher: { '@id': orgId },
        potentialAction: {
          '@type': 'SearchAction',
          target: `${SITE_URL}?q={search_term_string}`,
          'query-input': 'required name=search_term_string',
        },
      },
      {
        '@type': 'SoftwareApplication',
        '@id': appId,
        name: pageTitle,
        url: canonicalUrl,
        applicationCategory: 'DeveloperApplication',
        operatingSystem: 'Web',
        description: pageDescription,
        offers: {
          '@type': 'Offer',
          price: '0',
          priceCurrency: 'USD',
        },
        featureList: [
          'Multi-cloud GPU on-demand and spot pricing comparison (gpuhunt snapshots)',
          'LLM API monthly bill and prompt cache calculator (BerriAI/litellm snapshots)',
          'LLM VRAM & self-hosted GPU vs API breakeven estimator',
          'Anti-wrapper open-source alpha radar with RSS 2.0 feed',
          'Automated dual-host AI micro-podcast with iTunes RSS feed',
          'Zero-fee userscripts, VS Code VSIX, Chrome MV3, and Agent Skills',
          '3:4 visual intelligence card gallery with multi-platform social copy',
        ],
        publisher: { '@id': orgId },
      },
    ],
  };
}

/**
 * Generates the concise `/llms.txt` manifest for AI search & citation engines.
 */
export function buildLlmsTxtContent(): string {
  const gpuSnap = getGpuSnapshot();
  const llmSnap = getLlmSnapshot();
  const comparisons = getCuratedComparisons();
  const latestRadar = getLatestRadarIssue();
  const latestPodcast = getLatestPodcastEpisode();
  const extensions = getCuratedExtensions();
  const cardDecks = getCuratedCardDecks();
  const apifyUrl = getApifyActorUrl() || 'https://github.com/zghmvpGoogle/alpha-seo-audit-actor';

  const lines: string[] = [
    '# Alpha Radar Hub',
    '',
    '> Deterministic cloud GPU real-time pricing comparison, LLM API monthly billing & prompt-cache calculator, self-hosted VRAM breakeven estimator, anti-wrapper open-source radar, AI technical micro-podcast, zero-fee developer micro-extensions, and 3:4 visual intelligence card decks.',
    '',
    '## Core Interactive Tools',
    `- [Overview Dashboard](${SITE_URL}): Live multi-cloud GPU benchmarks (${gpuSnap.meta.totalOffers} offers), ${llmSnap.meta.selectedCount} LLM API prices, Pagefind instant search, and cross-module highlights.`,
    `- [Multi-Cloud GPU Real-Time Filter](${SITE_URL}gpu/): Filter RTX 4090, L40S, A100 80GB, H100, and H200 on-demand and spot hourly/monthly cloud rates from dstackai/gpuhunt snapshots.`,
    `- [LLM API Monthly Bill Calculator](${SITE_URL}llm/): Estimate monthly API spend across OpenAI, Anthropic, DeepSeek, Google Gemini, Groq, and OpenRouter with custom token ratios and prompt cache hit rates.`,
    `- [LLM VRAM & Self-Host vs API Breakeven Calculator](${SITE_URL}tools/vram-calculator/): Calculate 7B-671B model weights plus KV cache VRAM and compare self-hosted GPU rental vs direct API break-even thresholds.`,
    `- [Live AI-SEO & Anti-Wrapper API / Remote MCP Console](${SITE_URL}live-audit/): Real-time website AI-SEO & GEO auditing, GitHub repo anti-wrapper verification, compute advisor API, and remote Streamable HTTP MCP endpoint (/mcp).`,
    `- [API Pricing & Self-Service Voucher Redemption](${SITE_URL}pricing/): Compare Free vs Pro/Max API & Remote MCP tiers, redeem one-time voucher codes for instant ak_live_ API keys, copy Claude/Cursor mcpServers JSON, and inspect remaining credits.`,
    '',
    '## 3:4 Visual Intelligence Card Decks',
    `- [Visual Card Gallery](${SITE_URL}cards/): Browse ${cardDecks.length} curated 3:4 visual card decks with interactive slide preview, one-click Xiaohongshu/WeChat/X/Dev.to copy, and high-res PNG zip downloads.`,
    ...cardDecks.map(
      (d) => `- [${d.title}](${SITE_URL}cards/${d.slug}/): ${d.slides.length}-slide ${d.theme} deck (${d.date}) — ${d.subtitle}`,
    ),
    '',
    '## Deep Comparison Guides',
    `- [All Comparisons Index](${SITE_URL}compare/): ${comparisons.length} snapshot-verified GPU-vs-GPU, LLM-vs-LLM, and self-host-vs-API cost guides.`,
    ...comparisons.map(
      (c) => `- [${c.title}](${SITE_URL}compare/${c.slug}/): ${c.subtitle}`,
    ),
    '',
    '## Open-Source Alpha Radar & AI Micro-Podcast',
    `- [Anti-Wrapper Open-Source Radar](${SITE_URL}radar/): Daily GitHub & Show HN telemetry audited against top-level source trees (${latestRadar ? `latest issue ${latestRadar.date}, ${latestRadar.entries.length} audited projects` : 'curated archive'}).`,
    `- [Radar RSS 2.0 Feed](${SITE_URL}radar/rss.xml): Machine-readable RSS feed of audited open-source projects and wrapper alerts.`,
    `- [AI Compute & Open-Source Micro-Podcast](${SITE_URL}podcast/): Dual-host 5-minute audio episodes with full searchable transcripts (${latestPodcast ? `latest EP ${String(latestPodcast.episodeNumber).padStart(2, '0')} (${latestPodcast.date})` : 'audio archive'}).`,
    `- [Podcast iTunes RSS Feed](${SITE_URL}podcast.xml): Standard RSS 2.0 podcast feed compatible with Apple Podcasts, Spotify, and Xiaoyuzhou.`,
    '',
    '## Micro-Extensions, Agent Skills & AI-SEO Auditor',
    `- [Micro-Extensions & Agent Skills Marketplace](${SITE_URL}extensions/): ${extensions.length} zero-fee developer tools (userscripts, VS Code VSIX, Chrome MV3 zip, Agent Skills) with SHA256 verification.`,
    ...extensions.map(
      (e) => `- [${e.title}](${SITE_URL}extensions/${e.slug}/): [${e.kind} v${e.version}] ${e.tagline}`,
    ),
    `- [Alpha AI-SEO & GEO Auditor Actor](${apifyUrl}): Open-source Apify Actor that audits /llms.txt, robots.txt AI crawler rules, Schema.org JSON-LD, and technical SEO with copyable remediation templates.`,
    '',
    '## Machine-Readable Manifests',
    `- [Full Markdown Reference](${SITE_URL}llms-full.txt): Extended plain-markdown digest containing live GPU & LLM pricing tables, radar audits, extensions, and card decks.`,
    `- [XML Sitemap](${SITE_URL}sitemap.xml): Complete canonical URL index of all static and dynamic routes.`,
    `- [Robots Policy](${SITE_URL}robots.txt): Explicit allow directives for GPTBot, OAI-SearchBot, ClaudeBot, PerplexityBot, and Google-Extended.`,
    '',
  ];

  return lines.join('\n');
}

/**
 * Generates the extended `/llms-full.txt` markdown reference for AI assistants.
 */
export function buildLlmsFullTxtContent(): string {
  const gpuSnap = getGpuSnapshot();
  const llmSnap = getLlmSnapshot();
  const comparisons = getCuratedComparisons();
  const latestRadar = getLatestRadarIssue();
  const latestPodcast = getLatestPodcastEpisode();
  const extensions = getCuratedExtensions();
  const cardDecks = getCuratedCardDecks();
  const apifyUrl = getApifyActorUrl() || 'https://github.com/zghmvpGoogle/alpha-seo-audit-actor';

  const topGpus = gpuSnap.summaryByGpu.slice(0, 8);
  const topLlms = [...llmSnap.models]
    .sort((a, b) => a.inputPer1M + a.outputPer1M - (b.inputPer1M + b.outputPer1M))
    .slice(0, 12);

  const lines: string[] = [
    '# Alpha Radar Hub — Complete Machine-Readable Reference',
    '',
    '> Comprehensive plain-markdown knowledge snapshot of Alpha Radar Hub: live multi-cloud GPU pricing, official LLM API pricing, verified comparison guides, anti-wrapper open-source radar, micro-podcast transcripts, developer extensions, 3:4 visual card decks, and the Alpha AI-SEO & GEO Auditor Actor.',
    '',
    `- Canonical Base URL: ${SITE_URL}`,
    `- Concise Manifest: ${SITE_URL}llms.txt`,
    `- XML Sitemap: ${SITE_URL}sitemap.xml`,
    `- GPU Snapshot Updated: ${gpuSnap.meta.fetchedAt} (${gpuSnap.meta.totalOffers} offers from ${gpuSnap.meta.liveProvidersSucceeded.length} live providers)`,
    `- LLM Snapshot Updated: ${llmSnap.meta.fetchedAt} (${llmSnap.meta.selectedCount} models from BerriAI/litellm)`,
    '',
    '## Live Cloud GPU Summary (dstackai/gpuhunt)',
    '| GPU Model | VRAM | Lowest On-Demand | Provider | Lowest Spot | Spot Provider | Offers |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...topGpus.map(
      (g) =>
        `| ${g.gpuModel} | ${g.vramGb} GB | ${g.cheapestOnDemandUsd !== null ? `$${g.cheapestOnDemandUsd.toFixed(2)}/hr` : 'N/A'} | ${g.cheapestOnDemandProvider || 'N/A'} | ${g.cheapestSpotUsd !== null ? `$${g.cheapestSpotUsd.toFixed(2)}/hr` : 'N/A'} | ${g.cheapestSpotProvider || 'N/A'} | ${g.offerCount} |`,
    ),
    '',
    '## Official LLM API Pricing Sample (BerriAI/litellm, USD / 1M Tokens)',
    '| Model | Provider | Input | Output | Cache Read | Context |',
    '| --- | --- | --- | --- | --- | --- |',
    ...topLlms.map(
      (m) =>
        `| ${m.name} | ${m.providerName} | $${m.inputPer1M} | $${m.outputPer1M} | ${m.cacheReadPer1M !== null && m.cacheReadPer1M !== undefined ? `$${m.cacheReadPer1M}` : 'Same as input'} | ${Math.round(m.contextWindow / 1000)}K |`,
    ),
    '',
    '## Curated Deep Comparison Guides',
    ...comparisons.flatMap((c) => [
      `### ${c.title}`,
      `- URL: ${SITE_URL}compare/${c.slug}/`,
      `- Category: ${c.category} | Updated: ${c.updatedAt}`,
      `- Summary: ${c.summary}`,
      `- Verdict: ${c.verdict}`,
      '',
    ]),
    '## 3:4 Visual Intelligence Card Decks',
    ...cardDecks.flatMap((d) => [
      `### ${d.title}`,
      `- URL: ${SITE_URL}cards/${d.slug}/`,
      `- Date: ${d.date} | Theme: ${d.theme} | Slides: ${d.slides.length}`,
      `- Subtitle: ${d.subtitle}`,
      `- Xiaohongshu Title: ${d.socialCopy.xiaohongshuTitle}`,
      ...(d.releaseAsset ? [`- High-Res PNG ZIP: ${d.releaseAsset.downloadUrl}`] : []),
      '',
    ]),
  ];

  if (latestRadar) {
    lines.push(`## Latest Anti-Wrapper Open-Source Radar (${latestRadar.date})`);
    lines.push(latestRadar.dailySummary);
    lines.push('');
    for (const e of latestRadar.entries) {
      lines.push(
        `- **${e.title}** (${e.verdictTag}, wrapperRiskScore=${e.wrapperRiskScore}/10, ${e.verifiedStats.label}) — ${e.oneLinePitch} [Source](${e.sourceUrl})`,
      );
    }
    lines.push('');
  }

  if (latestPodcast) {
    lines.push(`## Latest AI Compute & Open-Source Micro-Podcast (EP ${String(latestPodcast.episodeNumber).padStart(2, '0')})`);
    lines.push(`- Title: ${latestPodcast.title}`);
    lines.push(`- Date: ${latestPodcast.date} | Duration: ${latestPodcast.durationFormatted}`);
    lines.push(`- Web Archive: ${SITE_URL}podcast/ | RSS: ${SITE_URL}podcast.xml`);
    lines.push(`- Summary: ${latestPodcast.summary}`);
    lines.push('');
  }

  lines.push('## Zero-Fee Micro-Extensions, Agent Skills & AI-SEO Auditor');
  for (const ext of extensions) {
    lines.push(
      `- [${ext.title}](${SITE_URL}extensions/${ext.slug}/) (${ext.kind} v${ext.version}): ${ext.tagline} | Download: ${ext.downloadUrl}`,
    );
  }
  lines.push(
    `- [Alpha AI-SEO & GEO Auditor Actor](${apifyUrl}): Automated AI-SEO, GEO, /llms.txt, robots.txt AI-bot, and Schema.org JSON-LD auditor built by Alpha Radar Hub.`,
  );
  lines.push('');

  return lines.join('\n');
}

function escapeXml(value: string): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export interface SitemapEntry {
  loc: string;
  lastmod: string;
  changefreq: 'daily' | 'weekly' | 'monthly';
  priority: string;
}

export function collectSitemapEntries(): SitemapEntry[] {
  const gpuSnap = getGpuSnapshot();
  const latestDate = (gpuSnap.meta?.fetchedAt || new Date().toISOString()).slice(0, 10);
  const comparisons = getCuratedComparisons();
  const extensions = getCuratedExtensions();
  const cardDecks = getCuratedCardDecks();

  const entries: SitemapEntry[] = [
    { loc: `${SITE_URL}`, lastmod: latestDate, changefreq: 'daily', priority: '1.0' },
    { loc: `${SITE_URL}gpu/`, lastmod: latestDate, changefreq: 'daily', priority: '0.9' },
    { loc: `${SITE_URL}llm/`, lastmod: latestDate, changefreq: 'daily', priority: '0.9' },
    { loc: `${SITE_URL}tools/vram-calculator/`, lastmod: latestDate, changefreq: 'weekly', priority: '0.9' },
    { loc: `${SITE_URL}compare/`, lastmod: latestDate, changefreq: 'weekly', priority: '0.8' },
    { loc: `${SITE_URL}radar/`, lastmod: latestDate, changefreq: 'daily', priority: '0.9' },
    { loc: `${SITE_URL}podcast/`, lastmod: latestDate, changefreq: 'daily', priority: '0.8' },
    { loc: `${SITE_URL}extensions/`, lastmod: latestDate, changefreq: 'weekly', priority: '0.8' },
    { loc: `${SITE_URL}cards/`, lastmod: latestDate, changefreq: 'daily', priority: '0.9' },
    { loc: `${SITE_URL}live-audit/`, lastmod: latestDate, changefreq: 'daily', priority: '0.9' },
    { loc: `${SITE_URL}pricing/`, lastmod: latestDate, changefreq: 'weekly', priority: '0.9' },
  ];

  for (const cmp of comparisons) {
    entries.push({
      loc: `${SITE_URL}compare/${cmp.slug}/`,
      lastmod: cmp.updatedAt || latestDate,
      changefreq: 'weekly',
      priority: '0.8',
    });
  }

  for (const ext of extensions) {
    entries.push({
      loc: `${SITE_URL}extensions/${ext.slug}/`,
      lastmod: latestDate,
      changefreq: 'monthly',
      priority: '0.7',
    });
  }

  for (const deck of cardDecks) {
    entries.push({
      loc: `${SITE_URL}cards/${deck.slug}/`,
      lastmod: deck.date || latestDate,
      changefreq: 'weekly',
      priority: '0.8',
    });
  }

  return entries;
}

export function buildSitemapXml(): string {
  const entries = collectSitemapEntries();
  const urlNodes = entries.map((e) =>
    [
      '  <url>',
      `    <loc>${escapeXml(e.loc)}</loc>`,
      `    <lastmod>${escapeXml(e.lastmod)}</lastmod>`,
      `    <changefreq>${e.changefreq}</changefreq>`,
      `    <priority>${e.priority}</priority>`,
      '  </url>',
    ].join('\n'),
  );

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urlNodes,
    '</urlset>',
    '',
  ].join('\n');
}
