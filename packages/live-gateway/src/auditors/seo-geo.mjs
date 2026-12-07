/**
 * Self-contained Pure ESM AI-SEO & GEO Website Auditor (`packages/live-gateway/src/auditors/seo-geo.mjs`).
 *
 * Audits any public URL for:
 * - `/llms.txt` & `/llms-full.txt` presence and structure (H1, blockquote, H2 sections, described links)
 * - `/robots.txt` AI crawler permissions (GPTBot, OAI-SearchBot, ClaudeBot, PerplexityBot, Google-Extended, CCBot)
 * - Schema.org JSON-LD blocks & entity types (Organization, WebSite, SoftwareApplication, Article, FAQPage)
 * - Technical SEO & Citability signals (title length 30..65, meta description 70..160, canonical, H1, OpenGraph, Twitter cards, word count, HTTPS)
 * - Copyable remediation templates (unlocked for paid API Key / RapidAPI tier)
 *
 * Zero external repo references; uses `safeFetch` with DNS SSRF guard, 2MB cap, and 10s timeout.
 */

import { safeFetch } from '../security/ssrf.mjs';

export const AI_CRAWLERS = [
  'GPTBot',
  'OAI-SearchBot',
  'ClaudeBot',
  'PerplexityBot',
  'Google-Extended',
  'CCBot',
];

function stripHtmlTags(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractFirstMatch(html, regex) {
  const m = String(html || '').match(regex);
  return m && m[1] ? stripHtmlTags(m[1]).trim() : '';
}

function extractMetaContent(html, attrName, attrValue) {
  const escapedVal = attrValue.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const tagRegex = /<meta\b[^>]*>/gi;
  const tags = String(html || '').match(tagRegex) || [];
  const nameRe = new RegExp(`${attrName}\\s*=\\s*["']${escapedVal}["']`, 'i');
  const contentRe = /content\s*=\s*(?:"([^"]*)"|'([^']*)')/i;
  for (const tag of tags) {
    if (nameRe.test(tag)) {
      const cm = tag.match(contentRe);
      if (cm) return (cm[1] ?? cm[2] ?? '').trim();
    }
  }
  return '';
}

function extractCanonical(html) {
  const tags = String(html || '').match(/<link\b[^>]*>/gi) || [];
  for (const tag of tags) {
    if (/rel\s*=\s*["'][^"']*\bcanonical\b[^"']*["']/i.test(tag)) {
      const hm = tag.match(/href\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
      if (hm) return (hm[1] ?? hm[2] ?? '').trim();
    }
  }
  return '';
}

function extractJsonLdBlocks(html) {
  const blocks = [];
  const types = new Set();
  const regex = /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match;
  let validCount = 0;
  let invalidCount = 0;

  function collectTypes(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) collectTypes(item);
      return;
    }
    if (node['@type']) {
      if (Array.isArray(node['@type'])) {
        for (const t of node['@type']) types.add(String(t));
      } else {
        types.add(String(node['@type']));
      }
    }
    if (Array.isArray(node['@graph'])) {
      for (const item of node['@graph']) collectTypes(item);
    }
  }

  while ((match = regex.exec(String(html || ''))) !== null) {
    const raw = (match[1] || '').trim();
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw);
      validCount += 1;
      collectTypes(parsed);
      blocks.push(parsed);
    } catch {
      invalidCount += 1;
    }
  }

  return {
    validCount,
    invalidCount,
    types: Array.from(types),
    blocks,
  };
}

/**
 * Parse robots.txt directives for major AI crawlers.
 */
export function analyzeRobotsTxt(robotsText) {
  const text = String(robotsText || '');
  if (!text.trim()) {
    return {
      present: false,
      hasSitemap: false,
      crawlerStatus: Object.fromEntries(AI_CRAWLERS.map((c) => [c, 'unspecified'])),
      allowedCount: 0,
      blockedCount: 0,
    };
  }

  const lines = text
    .split(/\r?\n/)
    .map((line) => line.replace(/#.*$/, '').trim())
    .filter(Boolean);

  const groups = [];
  let currentAgents = [];
  let currentRules = [];

  for (const line of lines) {
    const colon = line.indexOf(':');
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();

    if (key === 'user-agent') {
      if (currentRules.length > 0 && currentAgents.length > 0) {
        groups.push({ agents: currentAgents, rules: currentRules });
        currentAgents = [];
        currentRules = [];
      }
      currentAgents.push(val.toLowerCase());
    } else if (key === 'allow' || key === 'disallow') {
      currentRules.push({ type: key, path: val });
    }
  }
  if (currentAgents.length > 0) {
    groups.push({ agents: currentAgents, rules: currentRules });
  }

  function evaluateBot(botName) {
    const lower = botName.toLowerCase();
    const specific = groups.filter((g) => g.agents.includes(lower));
    const wildcard = groups.filter((g) => g.agents.includes('*'));
    const activeGroups = specific.length > 0 ? specific : wildcard;
    if (activeGroups.length === 0) return 'unspecified';

    const rules = activeGroups.flatMap((g) => g.rules);
    const hasRootAllow = rules.some((r) => r.type === 'allow' && (r.path === '/' || r.path === '/*'));
    const hasRootDisallow = rules.some(
      (r) => r.type === 'disallow' && (r.path === '/' || r.path === '/*'),
    );

    if (hasRootDisallow && !hasRootAllow) return 'blocked';
    if (hasRootAllow) return 'allowed';
    if (rules.some((r) => r.type === 'disallow' && r.path === '')) return 'allowed';
    return specific.length > 0 ? 'allowed' : 'unspecified';
  }

  const crawlerStatus = {};
  let allowedCount = 0;
  let blockedCount = 0;
  for (const bot of AI_CRAWLERS) {
    const status = evaluateBot(bot);
    crawlerStatus[bot] = status;
    if (status === 'allowed') allowedCount += 1;
    if (status === 'blocked') blockedCount += 1;
  }

  const hasSitemap = /^sitemap\s*:\s*https?:\/\//im.test(text);

  return {
    present: true,
    hasSitemap,
    crawlerStatus,
    allowedCount,
    blockedCount,
  };
}

/**
 * Analyze `/llms.txt` markdown structure per llmstxt.org specification.
 */
export function analyzeLlmsTxt(llmsText) {
  const text = String(llmsText || '').trim();
  if (!text) {
    return {
      present: false,
      bytes: 0,
      hasH1: false,
      hasBlockquote: false,
      h2Count: 0,
      describedLinkCount: 0,
    };
  }
  const hasH1 = /^#\s+\S+/m.test(text);
  const hasBlockquote = /^>\s+\S+/m.test(text);
  const h2Count = (text.match(/^##\s+\S+/gm) || []).length;
  const describedLinkCount = (text.match(/^-\s+\[[^\]]+\]\(https?:\/\/[^)]+\)\s*:\s*\S+/gm) || []).length;
  return {
    present: true,
    bytes: Buffer.byteLength(text, 'utf8'),
    hasH1,
    hasBlockquote,
    h2Count,
    describedLinkCount,
  };
}

export function scoreToGrade(score) {
  if (score >= 95) return 'A+';
  if (score >= 85) return 'A';
  if (score >= 75) return 'B';
  if (score >= 60) return 'C';
  if (score >= 45) return 'D';
  return 'F';
}

function buildRemediationTemplates({ finalUrl, title, description, robotsInfo, llmsInfo, jsonLdInfo }) {
  const parsed = new URL(finalUrl);
  const origin = parsed.origin;
  const siteName = title ? title.split(/[|\-—]/)[0].trim() : parsed.hostname;
  const cleanDesc =
    description ||
    `${siteName} official documentation, core tools, pricing benchmarks, and machine-readable reference.`;

  const llmsTxt = [
    `# ${siteName}`,
    '',
    `> ${cleanDesc}`,
    '',
    '## Core Pages',
    `- [Homepage](${finalUrl}): Primary product overview and entry point.`,
    `- [Documentation & Pricing](${origin}/): Key features, API specs, and verified facts.`,
    '',
    '## Machine-Readable Resources',
    `- [Sitemap](${origin}/sitemap.xml): Canonical index of all public URLs.`,
    `- [Robots Policy](${origin}/robots.txt): Explicit crawler permissions for AI search engines.`,
  ].join('\n');

  const robotsTxt = [
    'User-agent: *',
    'Allow: /',
    '',
    ...AI_CRAWLERS.flatMap((bot) => [`User-agent: ${bot}`, 'Allow: /', '']),
    `Sitemap: ${origin}/sitemap.xml`,
  ].join('\n');

  const jsonLdObject = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Organization',
        name: siteName,
        url: origin,
        description: cleanDesc,
      },
      {
        '@type': 'WebSite',
        name: siteName,
        url: finalUrl,
        description: cleanDesc,
      },
    ],
  };

  const metaTagsPatch = [
    `title: ${siteName} — Verified AI Reference & Developer Guide`,
    `meta[name="description"]: ${cleanDesc.slice(0, 155)}`,
    `link[rel="canonical"]: ${finalUrl}`,
    `meta[property="og:title"]: ${siteName}`,
    `meta[property="og:url"]: ${finalUrl}`,
  ].join('\n');

  return {
    llmsTxt: llmsInfo.present && llmsInfo.hasH1 && llmsInfo.h2Count >= 2 ? 'Already compliant — keep links synchronized with new releases.' : llmsTxt,
    robotsTxt: robotsInfo.present && robotsInfo.blockedCount === 0 && robotsInfo.allowedCount >= 4 ? 'Already AI-crawler friendly.' : robotsTxt,
    jsonLdObject,
    metaTagsPatch,
  };
}

/**
 * Resolve candidate paths for auxiliary files (supports GitHub Pages subpaths like `/alpha-radar-hub/`).
 */
function buildCandidateAssetUrls(finalUrl, filename) {
  const parsed = new URL(finalUrl);
  const candidates = [];
  const pathParts = parsed.pathname.split('/').filter(Boolean);
  if (pathParts.length >= 1) {
    candidates.push(`${parsed.origin}/${pathParts[0]}/${filename}`);
  }
  const rootUrl = `${parsed.origin}/${filename}`;
  if (!candidates.includes(rootUrl)) {
    candidates.push(rootUrl);
  }
  return candidates;
}

async function fetchFirstOkText(urls, fetchOptions) {
  for (const candidateUrl of urls) {
    try {
      const res = await safeFetch(candidateUrl, {
        ...fetchOptions,
        timeoutMs: Math.min(fetchOptions.timeoutMs ?? 6000, 6000),
      });
      if (res.ok && res.bodyText.trim().length > 0) {
        return { url: res.finalUrl, status: res.status, text: res.bodyText };
      }
    } catch {
      // ignore auxiliary probe errors
    }
  }
  return { url: urls[0], status: 404, text: '' };
}

/**
 * Run a full deterministic AI-SEO & GEO audit on a public URL.
 */
export async function auditWebsiteSeoGeo(rawUrl, options = {}) {
  const startedAt = Date.now();
  const fetchOptions = {
    dnsLookup: options.dnsLookup,
    fetchImpl: options.fetchImpl,
    timeoutMs: options.timeoutMs ?? 10_000,
    maxBytes: options.maxBytes ?? 2 * 1024 * 1024,
  };

  // 1. Fetch primary page via SSRF-protected safeFetch
  const pageRes = await safeFetch(rawUrl, fetchOptions);
  const finalUrl = pageRes.finalUrl;
  const html = pageRes.bodyText || '';

  // 2. Probe /llms.txt, /llms-full.txt, /robots.txt in parallel (still through safeFetch!)
  const [llmsRes, llmsFullRes, robotsRes] = await Promise.all([
    fetchFirstOkText(buildCandidateAssetUrls(finalUrl, 'llms.txt'), fetchOptions),
    fetchFirstOkText(buildCandidateAssetUrls(finalUrl, 'llms-full.txt'), fetchOptions),
    fetchFirstOkText(buildCandidateAssetUrls(finalUrl, 'robots.txt'), fetchOptions),
  ]);

  const title = extractFirstMatch(html, /<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const description = extractMetaContent(html, 'name', 'description');
  const ogTitle = extractMetaContent(html, 'property', 'og:title');
  const ogDescription = extractMetaContent(html, 'property', 'og:description');
  const ogImage = extractMetaContent(html, 'property', 'og:image');
  const twitterCard = extractMetaContent(html, 'name', 'twitter:card');
  const canonical = extractCanonical(html);
  const h1Matches = html.match(/<h1\b[^>]*>[\s\S]*?<\/h1>/gi) || [];
  const h1Text = h1Matches[0] ? stripHtmlTags(h1Matches[0]) : '';
  const visibleText = stripHtmlTags(html);
  const wordCount = visibleText
    ? visibleText.split(/\s+/).filter(Boolean).length
    : 0;
  const isHttps = finalUrl.startsWith('https://');

  const jsonLdInfo = extractJsonLdBlocks(html);
  const robotsInfo = analyzeRobotsTxt(robotsRes.text);
  const llmsInfo = analyzeLlmsTxt(llmsRes.text);
  const hasLlmsFull = llmsFullRes.status >= 200 && llmsFullRes.status < 300 && llmsFullRes.text.length > 100;

  // Score breakdown (100 points total):
  // - AI Manifests (/llms.txt & /llms-full.txt): 30 pts
  // - AI Crawler Policy (/robots.txt): 20 pts
  // - Structured Data (Schema.org JSON-LD): 20 pts
  // - Technical SEO & Citability: 30 pts
  let llmsScore = 0;
  if (llmsInfo.present) {
    llmsScore += 12;
    if (llmsInfo.hasH1) llmsScore += 4;
    if (llmsInfo.hasBlockquote) llmsScore += 4;
    if (llmsInfo.h2Count >= 2) llmsScore += 4;
    if (llmsInfo.describedLinkCount >= 2) llmsScore += 3;
  }
  if (hasLlmsFull) llmsScore += 3;
  llmsScore = Math.min(30, llmsScore);

  let robotsScore = 0;
  if (robotsInfo.present) {
    robotsScore += 6;
    if (robotsInfo.blockedCount === 0) robotsScore += 6;
    else robotsScore += Math.max(0, 6 - robotsInfo.blockedCount * 2);
    if (robotsInfo.allowedCount >= 4) robotsScore += 5;
    else if (robotsInfo.allowedCount >= 1) robotsScore += 2;
    if (robotsInfo.hasSitemap) robotsScore += 3;
  }
  robotsScore = Math.min(20, robotsScore);

  let jsonLdScore = 0;
  if (jsonLdInfo.validCount >= 1) {
    jsonLdScore += 10;
    const richTypes = ['Organization', 'WebSite', 'SoftwareApplication', 'Article', 'FAQPage', 'Product'];
    const matchedRich = richTypes.filter((t) => jsonLdInfo.types.includes(t)).length;
    jsonLdScore += Math.min(8, matchedRich * 3);
    if (jsonLdInfo.invalidCount === 0) jsonLdScore += 2;
  }
  jsonLdScore = Math.min(20, jsonLdScore);

  let technicalScore = 0;
  if (isHttps) technicalScore += 4;
  if (title.length >= 20 && title.length <= 70) technicalScore += 5;
  else if (title.length > 0) technicalScore += 2;
  if (description.length >= 60 && description.length <= 170) technicalScore += 5;
  else if (description.length > 0) technicalScore += 2;
  if (canonical) technicalScore += 4;
  if (h1Matches.length === 1 && h1Text.length >= 4) technicalScore += 4;
  else if (h1Matches.length > 0) technicalScore += 2;
  if (ogTitle && ogDescription) technicalScore += 4;
  else if (ogTitle || ogDescription) technicalScore += 2;
  if (ogImage || twitterCard) technicalScore += 2;
  if (wordCount >= 120) technicalScore += 2;
  technicalScore = Math.min(30, technicalScore);

  const overallScore = Math.min(100, llmsScore + robotsScore + jsonLdScore + technicalScore);
  const grade = scoreToGrade(overallScore);

  const issues = [];
  if (!llmsInfo.present) {
    issues.push({
      severity: 'high',
      area: 'llms.txt',
      message: 'Missing /llms.txt manifest — AI search engines lack a curated citation index.',
    });
  } else if (!llmsInfo.hasH1 || llmsInfo.h2Count < 2) {
    issues.push({
      severity: 'medium',
      area: 'llms.txt',
      message: '/llms.txt exists but lacks recommended H1 + blockquote + multiple H2 sections.',
    });
  }
  if (!robotsInfo.present) {
    issues.push({
      severity: 'medium',
      area: 'robots.txt',
      message: 'Missing /robots.txt or Sitemap declaration.',
    });
  } else if (robotsInfo.blockedCount > 0) {
    issues.push({
      severity: 'high',
      area: 'robots.txt',
      message: `${robotsInfo.blockedCount} major AI crawler(s) are explicitly blocked in robots.txt.`,
    });
  }
  if (jsonLdInfo.validCount === 0) {
    issues.push({
      severity: 'high',
      area: 'json-ld',
      message: 'No valid Schema.org JSON-LD structured data found on landing page.',
    });
  }
  if (!canonical) {
    issues.push({
      severity: 'medium',
      area: 'technical-seo',
      message: 'Missing <link rel="canonical"> tag.',
    });
  }
  if (!description || description.length < 60) {
    issues.push({
      severity: 'medium',
      area: 'technical-seo',
      message: 'Meta description is missing or shorter than 60 characters.',
    });
  }

  const remediationTemplates = buildRemediationTemplates({
    finalUrl,
    title,
    description,
    robotsInfo,
    llmsInfo,
    jsonLdInfo,
  });

  return {
    targetUrl: rawUrl,
    finalUrl,
    httpStatus: pageRes.status,
    auditedAt: new Date().toISOString(),
    latencyMs: Date.now() - startedAt,
    overallScore,
    grade,
    categoryScores: {
      llmsManifest: { score: llmsScore, max: 30 },
      aiCrawlers: { score: robotsScore, max: 20 },
      structuredData: { score: jsonLdScore, max: 20 },
      technicalSeo: { score: technicalScore, max: 30 },
    },
    signals: {
      isHttps,
      title,
      titleLength: title.length,
      description,
      descriptionLength: description.length,
      canonical,
      h1Count: h1Matches.length,
      h1Text,
      hasOpenGraph: Boolean(ogTitle && ogDescription),
      hasOgImage: Boolean(ogImage),
      hasTwitterCard: Boolean(twitterCard),
      wordCount,
      llmsTxt: { ...llmsInfo, url: llmsRes.url },
      hasLlmsFull,
      robotsTxt: { ...robotsInfo, url: robotsRes.url },
      jsonLd: {
        validCount: jsonLdInfo.validCount,
        invalidCount: jsonLdInfo.invalidCount,
        types: jsonLdInfo.types,
      },
    },
    issues,
    remediationTemplates,
  };
}
