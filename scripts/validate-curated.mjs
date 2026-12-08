#!/usr/bin/env node
/**
 * Strict curated data validator (`pnpm run validate`).
 *
 * Uses Zod to verify every JSON file under `data/curated/`:
 * - `data/curated/comparisons/<slug>.json`:
 *   1. Schema completeness & strict types
 *   2. Minimum copy lengths (prevents stub/thin SEO pages)
 *   3. Forbidden placeholder patterns (TODO, TBD, Lorem ipsum, XXX, 待补充, etc.)
 *   4. Slug-to-filename consistency
 *   5. Exact numerical reconciliation of `verifiedMetrics` against `data/snapshots/`
 * - `data/curated/radar/<YYYY-MM-DD>.json`:
 *   1. Schema completeness & strict types (date, dailySummary >= 40, entries >= 4)
 *   2. Anti-wrapper fields: wrapperRiskScore (int 1..10), verdictTag, oneLinePitch (>=18),
 *      codeAuditNotes (>=45), tags (2..5)
 *   3. Exact cross-check of `id`, `kind`, `sourceUrl`, and `verifiedStats` against
 *      `data/snapshots/radar-candidates.json` (or known historical archive)
 *   4. Optional `monetizationHook.providerId` verified against `config/monetization.json`
 *   5. Forbidden placeholder scan & filename-to-date consistency
 * - `data/curated/podcasts/<YYYY-MM-DD>.json`:
 *   1. Strict Zod schema (slug, date, episodeNumber, title>=12, subtitle>=16, summary>=60)
 *   2. featuredRadarIds cross-checked against real radar entries / snapshot / archive
 *   3. monetizationProviderIds cross-checked against `config/monetization.json`
 *   4. Dual-host dialogue (>=10 turns, total 1000..2800 chars, each turn >=20 chars,
 *      NO Markdown symbols #, **, [](), and NO forbidden placeholders)
 *   5. Complete `audio` metadata (https url, positive int bytes & durationSeconds, audio/mpeg)
 *      unless `--allow-unsynthesized` is passed for pre-synthesis draft checks.
 * - `data/curated/extensions/<slug>.json`:
 *   1. Strict Zod schema (slug, artifactId, kind, title, tagline, summary, version, downloadUrl,
 *      sha256, installSteps>=3, useCases>=3, monetizationProviderId, faqs>=2, presetConfig)
 *   2. Exact cross-check of artifactId, kind, version, downloadUrl, and sha256 against
 *      `data/snapshots/extension-artifacts.json`
 *   3. `monetizationProviderId` verified against `config/monetization.json`
 *   4. Declarative safety check on `presetConfig` & entire document: strictly forbids
 *      `<script>`, `javascript:`, `eval(`, `Function(`, `onerror=`, `onload=`, `document.write(`, `innerHTML`
 *   5. Forbidden placeholder scan & slug-to-filename consistency
 * - `data/curated/cards/<slug>.json`:
 *   1. Strict Zod schema (slug, date, title>=10, subtitle>=14, theme, slides 4..6, monetizationProviderId,
 *      socialCopy: xiaohongshuTitle<=20, xiaohongshuBody>=60, wechatMarkdown>=100, xThread 3..6 each <=270,
 *      devtoMarkdown>=120)
 *   2. Sequential slide numbers (1..N) and non-empty bullets or metricRows per slide
 *   3. `monetizationProviderId` verified against `config/monetization.json`
 *   4. Optional `sourceRefs` cross-checked against real comparisons & radar IDs
 *   5. Strictly forbids `<script>`, `javascript:`, executable code patterns, and TODO/placeholders
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

export const FORBIDDEN_PLACEHOLDER_PATTERNS = [
  /\bTODO\b/i,
  /\bTBD\b/i,
  /\bFIXME\b/i,
  /lorem\s+ipsum/i,
  /\bXXX+\b/,
  /placeholder/i,
  /\[insert[^\]]*\]/i,
  /待补充|待完善|占位文本|示例文案/,
];

export const VerifiedMetricSchema = z.object({
  key: z.string().min(2),
  label: z.string().min(3),
  value: z.number().finite().positive(),
  unit: z.string().min(1),
  snapshotSource: z.enum(['gpu', 'llm']),
  snapshotRefId: z.string().min(2),
  field: z.enum([
    'hourlyPriceUsd',
    'monthlyPriceUsd',
    'vramGb',
    'inputPer1M',
    'outputPer1M',
    'cacheReadPer1M',
  ]),
});

export const CuratedComparisonSchema = z.object({
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug must be lowercase kebab-case'),
  title: z.string().min(12, 'Title too short (min 12 chars)'),
  subtitle: z.string().min(16, 'Subtitle too short (min 16 chars)'),
  category: z.enum(['gpu-vs-gpu', 'llm-vs-llm', 'self-host-vs-api']),
  updatedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'updatedAt must be YYYY-MM-DD'),
  summary: z.string().min(60, 'Summary too short (min 60 chars)'),
  verdict: z.string().min(60, 'Verdict too short (min 60 chars)'),
  primaryProviders: z.array(z.string().min(2)).min(2, 'At least 2 primaryProviders required'),
  verifiedMetrics: z.array(VerifiedMetricSchema).min(2, 'At least 2 verifiedMetrics required'),
  comparisonTable: z.object({
    columns: z.array(z.string().min(1)).min(3),
    rows: z.array(z.array(z.string().min(1)).min(3)).min(3),
  }),
  costBreakdown: z.object({
    scenario: z.string().min(20),
    highlights: z.array(z.string().min(20)).min(2),
  }),
  recommendations: z
    .array(
      z.object({
        title: z.string().min(8),
        audience: z.string().min(4),
        reason: z.string().min(30),
        providerId: z.string().min(2),
      }),
    )
    .min(2),
  faqs: z
    .array(
      z.object({
        question: z.string().min(8),
        answer: z.string().min(30),
      }),
    )
    .min(2),
});

export const CJK_CHAR_REGEX = /[\u4e00-\u9fff]/;

export const CuratedComparisonEnSchema = CuratedComparisonSchema.extend({
  lang: z.literal('en'),
  publishedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'publishedAt must be YYYY-MM-DD'),
  takeaways: z
    .array(z.string().min(16, 'Each takeaway must be at least 16 chars'))
    .min(2, 'At least 2 takeaways required'),
});

export const RadarVerifiedStatsSchema = z.object({
  primaryValue: z.number().finite().nonnegative(),
  primaryUnit: z.string().min(1),
  secondaryValue: z.number().finite().nonnegative().nullable().optional(),
  secondaryUnit: z.string().min(1).nullable().optional(),
  label: z.string().min(3),
});

export const RadarMonetizationHookSchema = z.object({
  providerId: z.string().min(2),
  ctaText: z.string().min(4),
  reason: z.string().min(12),
});

export const CuratedRadarEntrySchema = z.object({
  id: z.string().min(2),
  kind: z.enum(['github-alpha', 'show-hn-tool', 'deal-alert']),
  title: z.string().min(2),
  sourceUrl: z.string().url('sourceUrl must be a valid URL'),
  verifiedStats: RadarVerifiedStatsSchema,
  wrapperRiskScore: z
    .number()
    .int('wrapperRiskScore must be an integer')
    .min(1, 'wrapperRiskScore must be between 1 and 10')
    .max(10, 'wrapperRiskScore must be between 1 and 10'),
  verdictTag: z.enum(['hardcore-alpha', 'practical-tool', 'watch-only', 'wrapper-warning']),
  oneLinePitch: z.string().min(18, 'oneLinePitch too short (min 18 chars)'),
  codeAuditNotes: z.string().min(45, 'codeAuditNotes too short (min 45 chars)'),
  monetizationHook: RadarMonetizationHookSchema.optional(),
  tags: z.array(z.string().min(1)).min(2, 'At least 2 tags required').max(5, 'At most 5 tags allowed'),
});

export const CuratedRadarIssueSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD'),
  dailySummary: z.string().min(40, 'dailySummary too short (min 40 chars)'),
  entries: z.array(CuratedRadarEntrySchema).min(4, 'At least 4 radar entries required'),
});

export const FORBIDDEN_PODCAST_MARKDOWN_PATTERNS = [
  { name: 'Markdown heading/hash (#)', regex: /#/ },
  { name: 'Markdown bold (**)', regex: /\*\*/ },
  { name: 'Markdown link ([text](url))', regex: /\[[^\]]*\]\([^)]*\)/ },
];

export const PodcastAudioSchema = z.object({
  url: z
    .string()
    .url('audio.url must be a valid URL')
    .refine((u) => u.startsWith('https://'), 'audio.url must be an HTTPS URL'),
  bytes: z.number().int('audio.bytes must be an integer').positive('audio.bytes must be positive'),
  durationSeconds: z
    .number()
    .int('audio.durationSeconds must be an integer')
    .positive('audio.durationSeconds must be positive'),
  format: z.literal('audio/mpeg'),
});

export const PodcastDialogueTurnSchema = z.object({
  speaker: z.enum(['host_a', 'host_b']),
  speakerName: z.string().min(1, 'speakerName is required'),
  text: z.string().min(20, 'Dialogue turn text too short (min 20 chars)'),
});

export const CuratedPodcastEpisodeBaseSchema = z.object({
  slug: z.string().regex(/^episode-\d{4}-\d{2}-\d{2}$/, 'slug must match episode-YYYY-MM-DD'),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD'),
  episodeNumber: z
    .number()
    .int('episodeNumber must be an integer')
    .positive('episodeNumber must be a positive integer'),
  title: z.string().min(12, 'Title too short (min 12 chars)'),
  subtitle: z.string().min(16, 'Subtitle too short (min 16 chars)'),
  summary: z.string().min(60, 'Summary too short (min 60 chars)'),
  featuredRadarIds: z.array(z.string().min(2)).min(1, 'At least 1 featuredRadarId required'),
  monetizationProviderIds: z
    .array(z.string().min(2))
    .min(1, 'At least 1 monetizationProviderId required'),
  dialogue: z.array(PodcastDialogueTurnSchema).min(10, 'At least 10 dialogue turns required'),
});

export const CuratedPodcastEpisodeSchema = CuratedPodcastEpisodeBaseSchema.extend({
  audio: PodcastAudioSchema,
});

export const CuratedPodcastDraftSchema = CuratedPodcastEpisodeBaseSchema.extend({
  audio: PodcastAudioSchema.nullable().optional(),
});

export const FORBIDDEN_CODE_PATTERNS = [
  { name: '<script> tag', regex: /<\s*\/?\s*script\b/i },
  { name: 'javascript: URI', regex: /javascript\s*:/i },
  { name: 'eval() call', regex: /\beval\s*\(/i },
  { name: 'Function() constructor', regex: /\bFunction\s*\(/ },
  { name: 'inline event handler (onerror=/onload=)', regex: /\bon(?:error|load|click)\s*=/i },
  { name: 'document.write()', regex: /\bdocument\.write\s*\(/i },
  { name: 'innerHTML assignment', regex: /\binnerHTML\b/i },
];

export const ExtensionPresetConfigSchema = z
  .object({
    supportedHosts: z.array(z.string().min(1)).optional(),
    selectors: z.array(z.string().min(1)).optional(),
    sampleCommand: z.string().min(4).optional(),
    defaultPreset: z.record(z.union([z.string(), z.number(), z.boolean()])).optional(),
  })
  .strict();

export const CuratedExtensionSchema = z.object({
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug must be lowercase kebab-case'),
  artifactId: z.string().min(2, 'artifactId is required'),
  kind: z.enum(['userscript', 'vscode-extension', 'chrome-mv3-zip', 'agent-skill']),
  title: z.string().min(10, 'Title too short (min 10 chars)'),
  tagline: z.string().min(16, 'Tagline too short (min 16 chars)'),
  summary: z.string().min(50, 'Summary too short (min 50 chars)'),
  version: z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/, 'version must be valid semver'),
  downloadUrl: z
    .string()
    .url('downloadUrl must be a valid URL')
    .refine((u) => u.startsWith('https://'), 'downloadUrl must be an HTTPS URL'),
  sha256: z.string().regex(/^[a-f0-9]{64}$/, 'sha256 must be a 64-character lowercase hex digest'),
  installSteps: z
    .array(z.string().min(8, 'Each installStep must be at least 8 chars'))
    .min(3, 'At least 3 installSteps required'),
  useCases: z
    .array(z.string().min(12, 'Each useCase must be at least 12 chars'))
    .min(3, 'At least 3 useCases required'),
  monetizationProviderId: z.string().min(2, 'monetizationProviderId is required'),
  faqs: z
    .array(
      z.object({
        question: z.string().min(8, 'FAQ question too short (min 8 chars)'),
        answer: z.string().min(25, 'FAQ answer too short (min 25 chars)'),
      }),
    )
    .min(2, 'At least 2 FAQs required'),
  presetConfig: ExtensionPresetConfigSchema,
});

export const CardMetricRowSchema = z.object({
  label: z.string().min(2, 'metricRow label too short'),
  leftValue: z.string().min(1, 'metricRow leftValue is required'),
  rightValue: z.string().min(1, 'metricRow rightValue is required'),
  highlight: z.string().min(2).optional(),
});

export const CardSlideSchema = z
  .object({
    slideNumber: z.number().int().min(1).max(6),
    kind: z.enum(['cover', 'metric-battle', 'audit-breakdown', 'verdict-cta']),
    kicker: z.string().min(2, 'slide kicker too short (min 2 chars)'),
    headline: z.string().min(6, 'slide headline too short (min 6 chars)'),
    subheadline: z.string().min(4).optional(),
    bullets: z.array(z.string().min(6, 'Each bullet must be at least 6 chars')).min(2).max(6).optional(),
    metricRows: z.array(CardMetricRowSchema).min(2).max(6).optional(),
    footerNote: z.string().min(4, 'slide footerNote too short (min 4 chars)'),
  })
  .refine(
    (slide) =>
      (Array.isArray(slide.bullets) && slide.bullets.length >= 2) ||
      (Array.isArray(slide.metricRows) && slide.metricRows.length >= 2),
    {
      message: 'Each slide must provide either bullets (>=2) or metricRows (>=2)',
    },
  );

export const CardSocialCopySchema = z.object({
  xiaohongshuTitle: z
    .string()
    .min(6, 'xiaohongshuTitle too short (min 6 chars)')
    .max(20, 'xiaohongshuTitle must be <= 20 chars'),
  xiaohongshuBody: z.string().min(60, 'xiaohongshuBody too short (min 60 chars)'),
  wechatMarkdown: z.string().min(100, 'wechatMarkdown too short (min 100 chars)'),
  xThread: z
    .array(
      z
        .string()
        .min(20, 'Each xThread tweet must be at least 20 chars')
        .max(270, 'Each xThread tweet must be <= 270 chars'),
    )
    .min(3, 'xThread must have 3..6 tweets')
    .max(6, 'xThread must have 3..6 tweets'),
  devtoMarkdown: z.string().min(120, 'devtoMarkdown too short (min 120 chars)'),
});

export const CuratedCardDeckSchema = z.object({
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug must be lowercase kebab-case'),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD'),
  title: z.string().min(10, 'Title too short (min 10 chars)'),
  subtitle: z.string().min(14, 'Subtitle too short (min 14 chars)'),
  theme: z.enum(['cyber-emerald', 'midnight-amber', 'editorial-slate']),
  sourceRefs: z
    .object({
      comparisonSlugs: z.array(z.string().min(2)).optional(),
      radarIds: z.array(z.string().min(2)).optional(),
    })
    .optional(),
  slides: z
    .array(CardSlideSchema)
    .min(4, 'At least 4 slides required')
    .max(6, 'At most 6 slides allowed'),
  monetizationProviderId: z.string().min(2, 'monetizationProviderId is required'),
  socialCopy: CardSocialCopySchema,
});

export const CuratedPrewarmedAuditSchema = z.object({
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug must be lowercase kebab-case'),
  kind: z.enum(['seo-geo', 'github-repo']),
  target: z.string().min(3, 'target must be a valid public URL or owner/repo'),
  title: z.string().min(8, 'Title too short (min 8 chars)'),
  updatedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'updatedAt must be YYYY-MM-DD'),
  overallScore: z.number().int('overallScore must be an integer').min(0).max(100),
  grade: z.enum(['A+', 'A', 'B', 'C', 'D', 'F']),
  summary: z.string().min(40, 'Summary too short (min 40 chars)'),
  highlights: z
    .array(z.string().min(10, 'Each highlight must be at least 10 chars'))
    .min(2, 'At least 2 highlights required')
    .max(6, 'At most 6 highlights allowed'),
  recommendedProviderId: z.string().min(2, 'recommendedProviderId is required'),
  auditPayload: z.record(z.unknown()),
  remediationTemplates: z.record(z.unknown()),
});

export function findForbiddenCodeSnippets(obj, pathPrefix = '') {
  const hits = [];
  if (typeof obj === 'string') {
    for (const rule of FORBIDDEN_CODE_PATTERNS) {
      if (rule.regex.test(obj)) {
        hits.push(`${pathPrefix || '<root>'} matched forbidden executable code pattern (${rule.name})`);
      }
    }
    return hits;
  }
  if (Array.isArray(obj)) {
    obj.forEach((item, idx) => {
      hits.push(...findForbiddenCodeSnippets(item, `${pathPrefix}[${idx}]`));
    });
    return hits;
  }
  if (obj && typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      hits.push(...findForbiddenCodeSnippets(v, pathPrefix ? `${pathPrefix}.${k}` : k));
    }
  }
  return hits;
}

export function findPlaceholders(obj, pathPrefix = '') {
  const hits = [];
  if (typeof obj === 'string') {
    for (const pattern of FORBIDDEN_PLACEHOLDER_PATTERNS) {
      if (pattern.test(obj)) {
        hits.push(`${pathPrefix || '<root>'} matched forbidden placeholder ${pattern}`);
      }
    }
    return hits;
  }
  if (Array.isArray(obj)) {
    obj.forEach((item, idx) => {
      hits.push(...findPlaceholders(item, `${pathPrefix}[${idx}]`));
    });
    return hits;
  }
  if (obj && typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      hits.push(...findPlaceholders(v, pathPrefix ? `${pathPrefix}.${k}` : k));
    }
  }
  return hits;
}

export function validateComparisonAgainstSnapshots(
  data,
  expectedSlug,
  gpuSnapshot,
  llmSnapshot,
  options = {},
) {
  const errors = [];
  const parsed = CuratedComparisonSchema.safeParse(data);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      errors.push(`Schema error at ${issue.path.join('.') || '<root>'}: ${issue.message}`);
    }
    return errors;
  }

  const doc = parsed.data;

  if (expectedSlug && doc.slug !== expectedSlug) {
    errors.push(`Slug mismatch: file expects "${expectedSlug}" but JSON has "${doc.slug}"`);
  }

  // Table row width consistency
  const colLen = doc.comparisonTable.columns.length;
  doc.comparisonTable.rows.forEach((row, idx) => {
    if (row.length !== colLen) {
      errors.push(`comparisonTable.rows[${idx}] has ${row.length} cells, expected ${colLen}`);
    }
  });

  // Placeholder scan
  errors.push(...findPlaceholders(doc));

  // Snapshot numerical cross-verification (live snapshot OR append-only historical real snapshot archive)
  const gpuById = new Map((gpuSnapshot?.offers || []).map((o) => [o.id, o]));
  const llmById = new Map((llmSnapshot?.models || []).map((m) => [m.id, m]));
  const pricingArchive = options.pricingArchive || null;

  const matchesValue = (actualValue, curatedValue) => {
    if (typeof actualValue !== 'number') return false;
    const diff = Math.abs(actualValue - curatedValue);
    const tolerance = Math.max(0.01, Math.abs(actualValue) * 0.005);
    return diff <= tolerance;
  };

  for (const metric of doc.verifiedMetrics) {
    const sourceMap = metric.snapshotSource === 'gpu' ? gpuById : llmById;
    const record = sourceMap.get(metric.snapshotRefId);
    const archivedRecords =
      (metric.snapshotSource === 'gpu'
        ? pricingArchive?.gpu?.[metric.snapshotRefId]
        : pricingArchive?.llm?.[metric.snapshotRefId]) || [];

    if (!record && archivedRecords.length === 0) {
      errors.push(
        `Metric "${metric.key}" references missing ${metric.snapshotSource} snapshot id "${metric.snapshotRefId}"`,
      );
      continue;
    }

    if (record && matchesValue(record[metric.field], metric.value)) {
      continue;
    }

    if (archivedRecords.some((arch) => matchesValue(arch[metric.field], metric.value))) {
      continue;
    }

    const actualValue = record ? record[metric.field] : archivedRecords[0]?.[metric.field];
    if (typeof actualValue !== 'number') {
      errors.push(
        `Metric "${metric.key}" field "${metric.field}" on "${metric.snapshotRefId}" is not a number (got ${actualValue})`,
      );
      continue;
    }
    errors.push(
      `Metric "${metric.key}" value drift: curated=${metric.value}, snapshot(${metric.snapshotRefId}.${metric.field})=${actualValue}`,
    );
  }

  return errors;
}

export function findCjkCharacters(obj, pathPrefix = '') {
  const hits = [];
  if (typeof obj === 'string') {
    if (CJK_CHAR_REGEX.test(obj)) {
      hits.push(`${pathPrefix || '<root>'} contains CJK characters (English-only comparison required)`);
    }
    return hits;
  }
  if (Array.isArray(obj)) {
    obj.forEach((item, idx) => {
      hits.push(...findCjkCharacters(item, `${pathPrefix}[${idx}]`));
    });
    return hits;
  }
  if (obj && typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      hits.push(...findCjkCharacters(v, pathPrefix ? `${pathPrefix}.${k}` : k));
    }
  }
  return hits;
}

export function validateComparisonEnAgainstSnapshots(
  data,
  expectedSlug,
  gpuSnapshot,
  llmSnapshot,
  options = {},
) {
  const errors = [];
  const parsed = CuratedComparisonEnSchema.safeParse(data);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      errors.push(`Schema error at ${issue.path.join('.') || '<root>'}: ${issue.message}`);
    }
    return errors;
  }

  const doc = parsed.data;
  errors.push(...findCjkCharacters(doc));
  errors.push(...findForbiddenCodeSnippets(doc));
  errors.push(
    ...validateComparisonAgainstSnapshots(doc, expectedSlug, gpuSnapshot, llmSnapshot, options),
  );
  return errors;
}

export function validateRadarIssueAgainstSnapshot(
  data,
  expectedDate,
  radarSnapshot,
  monetizationConfig,
  options = {},
) {
  const errors = [];
  const parsed = CuratedRadarIssueSchema.safeParse(data);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      errors.push(`Schema error at ${issue.path.join('.') || '<root>'}: ${issue.message}`);
    }
    return errors;
  }

  const doc = parsed.data;

  if (expectedDate && doc.date !== expectedDate) {
    errors.push(`Date mismatch: file expects "${expectedDate}" but JSON has "${doc.date}"`);
  }

  errors.push(...findPlaceholders(doc));

  const snapshotById = new Map((radarSnapshot?.candidates || []).map((c) => [c.id, c]));
  const archiveById = new Map(
    (options.knownArchiveCandidates || []).map((c) => [c.id, c]),
  );
  const validProviders = new Set(Object.keys(monetizationConfig?.providers || {}));
  const seenIds = new Set();

  for (const entry of doc.entries) {
    if (seenIds.has(entry.id)) {
      errors.push(`Duplicate radar entry id "${entry.id}" within issue ${doc.date}`);
      continue;
    }
    seenIds.add(entry.id);

    const candidatesToMatch = [snapshotById.get(entry.id), archiveById.get(entry.id)].filter(Boolean);
    if (candidatesToMatch.length === 0) {
      errors.push(`Entry "${entry.id}" not found in radar snapshot or known archive`);
    } else {
      const checkAgainstRecord = (record) => {
        const recErrors = [];
        if (record.kind && entry.kind !== record.kind) {
          recErrors.push(
            `Entry "${entry.id}" kind mismatch: curated="${entry.kind}", snapshot="${record.kind}"`,
          );
        }
        if (record.sourceUrl && entry.sourceUrl !== record.sourceUrl) {
          recErrors.push(
            `Entry "${entry.id}" sourceUrl mismatch: curated="${entry.sourceUrl}", snapshot="${record.sourceUrl}"`,
          );
        }
        if (record.verifiedStats) {
          const expected = record.verifiedStats;
          const actual = entry.verifiedStats;
          if (Math.abs(actual.primaryValue - expected.primaryValue) > 0.01) {
            recErrors.push(
              `Entry "${entry.id}" verifiedStats.primaryValue drift: curated=${actual.primaryValue}, snapshot=${expected.primaryValue}`,
            );
          }
          if (actual.primaryUnit !== expected.primaryUnit) {
            recErrors.push(
              `Entry "${entry.id}" verifiedStats.primaryUnit mismatch: curated="${actual.primaryUnit}", snapshot="${expected.primaryUnit}"`,
            );
          }
          if (
            typeof expected.secondaryValue === 'number' &&
            (typeof actual.secondaryValue !== 'number' ||
              Math.abs(actual.secondaryValue - expected.secondaryValue) > 0.05)
          ) {
            recErrors.push(
              `Entry "${entry.id}" verifiedStats.secondaryValue drift: curated=${actual.secondaryValue}, snapshot=${expected.secondaryValue}`,
            );
          }
          if (expected.secondaryUnit && actual.secondaryUnit !== expected.secondaryUnit) {
            recErrors.push(
              `Entry "${entry.id}" verifiedStats.secondaryUnit mismatch: curated="${actual.secondaryUnit}", snapshot="${expected.secondaryUnit}"`,
            );
          }
          if (actual.label !== expected.label) {
            recErrors.push(
              `Entry "${entry.id}" verifiedStats.label mismatch: curated="${actual.label}", snapshot="${expected.label}"`,
            );
          }
        }
        return recErrors;
      };

      const attemptResults = candidatesToMatch.map((rec) => checkAgainstRecord(rec));
      const matchedAny = attemptResults.some((errs) => errs.length === 0);
      if (!matchedAny) {
        errors.push(...attemptResults[0]);
      }
    }

    if (entry.monetizationHook) {
      const pid = entry.monetizationHook.providerId;
      if (!validProviders.has(pid)) {
        errors.push(
          `Entry "${entry.id}" monetizationHook.providerId "${pid}" does not exist in config/monetization.json`,
        );
      }
    }
  }

  return errors;
}

export function validatePodcastEpisode(
  data,
  expectedDate,
  knownRadarIds,
  monetizationConfig,
  options = {},
) {
  const errors = [];
  const allowUnsynthesized = Boolean(options.allowUnsynthesized);
  const schema = allowUnsynthesized ? CuratedPodcastDraftSchema : CuratedPodcastEpisodeSchema;

  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      errors.push(`Schema error at ${issue.path.join('.') || '<root>'}: ${issue.message}`);
    }
    return errors;
  }

  const doc = parsed.data;

  if (expectedDate && doc.date !== expectedDate) {
    errors.push(`Date mismatch: file expects "${expectedDate}" but JSON has "${doc.date}"`);
  }

  const expectedSlug = `episode-${doc.date}`;
  if (doc.slug !== expectedSlug) {
    errors.push(`Slug mismatch: expected "${expectedSlug}" for date "${doc.date}", got "${doc.slug}"`);
  }

  errors.push(...findPlaceholders(doc));

  // Verify dual-host presence, total char count (1000..2800), and zero Markdown syntax
  const speakersSeen = new Set();
  let totalDialogueChars = 0;
  doc.dialogue.forEach((turn, idx) => {
    speakersSeen.add(turn.speaker);
    const trimmed = turn.text.trim();
    totalDialogueChars += trimmed.length;
    if (trimmed.length < 20) {
      errors.push(`dialogue[${idx}].text trimmed length is ${trimmed.length} (min 20 chars)`);
    }
    for (const rule of FORBIDDEN_PODCAST_MARKDOWN_PATTERNS) {
      if (rule.regex.test(trimmed)) {
        errors.push(`dialogue[${idx}].text contains forbidden ${rule.name}`);
      }
    }
  });

  if (!speakersSeen.has('host_a') || !speakersSeen.has('host_b')) {
    errors.push('dialogue must include both host_a and host_b speakers');
  }

  if (totalDialogueChars < 1000 || totalDialogueChars > 2800) {
    errors.push(
      `dialogue total length ${totalDialogueChars} chars is outside allowed range 1000..2800 chars`,
    );
  }

  // Verify featuredRadarIds exist in known curated radar / snapshot / archive
  const radarIdSet = knownRadarIds instanceof Set ? knownRadarIds : new Set(knownRadarIds || []);
  for (const radarId of doc.featuredRadarIds) {
    if (!radarIdSet.has(radarId)) {
      errors.push(`featuredRadarIds contains unknown radar entry id "${radarId}"`);
    }
  }

  // Verify monetizationProviderIds exist in config/monetization.json
  const validProviders = new Set(Object.keys(monetizationConfig?.providers || {}));
  for (const pid of doc.monetizationProviderIds) {
    if (!validProviders.has(pid)) {
      errors.push(`monetizationProviderIds "${pid}" does not exist in config/monetization.json`);
    }
  }

  return errors;
}

export function validateExtensionAgainstSnapshot(
  data,
  expectedSlug,
  artifactsSnapshot,
  monetizationConfig,
) {
  const errors = [];
  const parsed = CuratedExtensionSchema.safeParse(data);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      errors.push(`Schema error at ${issue.path.join('.') || '<root>'}: ${issue.message}`);
    }
    return errors;
  }

  const doc = parsed.data;

  if (expectedSlug && doc.slug !== expectedSlug) {
    errors.push(`Slug mismatch: file expects "${expectedSlug}" but JSON has "${doc.slug}"`);
  }

  errors.push(...findPlaceholders(doc));
  errors.push(...findForbiddenCodeSnippets(doc));

  const artifactMap = new Map(
    (artifactsSnapshot?.artifacts || []).map((art) => [art.artifactId, art]),
  );
  const artifact = artifactMap.get(doc.artifactId);
  if (!artifact) {
    errors.push(
      `artifactId "${doc.artifactId}" does not exist in data/snapshots/extension-artifacts.json`,
    );
  } else {
    if (doc.kind !== artifact.kind) {
      errors.push(
        `kind mismatch for "${doc.artifactId}": curated="${doc.kind}", snapshot="${artifact.kind}"`,
      );
    }
    if (doc.version !== artifact.version) {
      errors.push(
        `version mismatch for "${doc.artifactId}": curated="${doc.version}", snapshot="${artifact.version}"`,
      );
    }
    if (doc.downloadUrl !== artifact.downloadUrl) {
      errors.push(
        `downloadUrl mismatch for "${doc.artifactId}": curated="${doc.downloadUrl}", snapshot="${artifact.downloadUrl}"`,
      );
    }
    if (doc.sha256 !== artifact.sha256) {
      errors.push(
        `sha256 mismatch for "${doc.artifactId}": curated="${doc.sha256}", snapshot="${artifact.sha256}"`,
      );
    }
  }

  const validProviders = new Set(Object.keys(monetizationConfig?.providers || {}));
  if (!validProviders.has(doc.monetizationProviderId)) {
    errors.push(
      `monetizationProviderId "${doc.monetizationProviderId}" does not exist in config/monetization.json`,
    );
  }

  return errors;
}

export function validateCardDeck(
  data,
  expectedSlug,
  monetizationConfig,
  options = {},
) {
  const errors = [];
  const parsed = CuratedCardDeckSchema.safeParse(data);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      errors.push(`Schema error at ${issue.path.join('.') || '<root>'}: ${issue.message}`);
    }
    return errors;
  }

  const doc = parsed.data;

  if (expectedSlug && doc.slug !== expectedSlug) {
    errors.push(`Slug mismatch: file expects "${expectedSlug}" but JSON has "${doc.slug}"`);
  }

  // Verify sequential slide numbering 1..N
  doc.slides.forEach((slide, idx) => {
    const expectedNum = idx + 1;
    if (slide.slideNumber !== expectedNum) {
      errors.push(
        `slides[${idx}].slideNumber must be sequential (${expectedNum}), got ${slide.slideNumber}`,
      );
    }
  });

  // Strict placeholder & executable code injection scan across entire document
  errors.push(...findPlaceholders(doc));
  errors.push(...findForbiddenCodeSnippets(doc));

  // Verify monetizationProviderId exists in config/monetization.json
  const validProviders = new Set(Object.keys(monetizationConfig?.providers || {}));
  if (!validProviders.has(doc.monetizationProviderId)) {
    errors.push(
      `monetizationProviderId "${doc.monetizationProviderId}" does not exist in config/monetization.json`,
    );
  }

  // Optional source fact cross-check
  const knownComparisonSlugs = options.knownComparisonSlugs
    ? new Set(options.knownComparisonSlugs)
    : null;
  const knownRadarIds = options.knownRadarIds ? new Set(options.knownRadarIds) : null;

  if (knownComparisonSlugs && doc.sourceRefs?.comparisonSlugs) {
    for (const cmpSlug of doc.sourceRefs.comparisonSlugs) {
      if (!knownComparisonSlugs.has(cmpSlug)) {
        errors.push(`sourceRefs.comparisonSlugs contains unknown comparison slug "${cmpSlug}"`);
      }
    }
  }

  if (knownRadarIds && doc.sourceRefs?.radarIds) {
    for (const radarId of doc.sourceRefs.radarIds) {
      if (!knownRadarIds.has(radarId)) {
        errors.push(`sourceRefs.radarIds contains unknown radar entry id "${radarId}"`);
      }
    }
  }

  return errors;
}

export function validatePrewarmedAudit(doc, expectedSlug, monetizationConfig) {
  const errors = [];
  const parsed = CuratedPrewarmedAuditSchema.safeParse(doc);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      errors.push(`Schema error at "${issue.path.join('.')}": ${issue.message}`);
    }
    return errors;
  }

  if (expectedSlug && doc.slug !== expectedSlug) {
    errors.push(`Slug "${doc.slug}" does not match filename "${expectedSlug}.json"`);
  }

  // Validate target format & reject private/local targets
  if (doc.kind === 'seo-geo') {
    let parsedUrl;
    try {
      parsedUrl = new URL(doc.target);
    } catch {
      errors.push(`target "${doc.target}" is not a valid URL for seo-geo prewarmed audit`);
    }
    if (parsedUrl) {
      if (parsedUrl.protocol !== 'https:') {
        errors.push(`target "${doc.target}" must use https:// protocol`);
      }
      const host = parsedUrl.hostname.toLowerCase();
      if (
        host === 'localhost' ||
        host.endsWith('.local') ||
        host.startsWith('127.') ||
        host.startsWith('10.') ||
        host.startsWith('192.168.') ||
        host.startsWith('169.254.') ||
        host === '[::1]'
      ) {
        errors.push(`target "${doc.target}" points to a private or loopback host`);
      }
    }
    if (!doc.auditPayload?.categoryScores || !doc.auditPayload?.signals) {
      errors.push('seo-geo auditPayload must include categoryScores and signals');
    }
  } else if (doc.kind === 'github-repo') {
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(doc.target)) {
      errors.push(`target "${doc.target}" must be in "owner/repo" format for github-repo audit`);
    }
    const risk = doc.auditPayload?.wrapperRiskScore;
    if (typeof risk !== 'number' || !Number.isInteger(risk) || risk < 1 || risk > 10) {
      errors.push('github-repo auditPayload.wrapperRiskScore must be an integer between 1 and 10');
    }
    if (!doc.auditPayload?.signals) {
      errors.push('github-repo auditPayload must include signals');
    }
  }

  if (Object.keys(doc.remediationTemplates || {}).length === 0) {
    errors.push('remediationTemplates must contain at least one template entry');
  }

  const validProviders = new Set(Object.keys(monetizationConfig?.providers || {}));
  if (validProviders.size > 0 && !validProviders.has(doc.recommendedProviderId)) {
    errors.push(
      `recommendedProviderId "${doc.recommendedProviderId}" does not exist in config/monetization.json`,
    );
  }

  errors.push(...findPlaceholders(doc));
  errors.push(...findForbiddenCodeSnippets(doc));

  return errors;
}

function collectJsonFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectJsonFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.json')) {
      out.push(full);
    }
  }
  return out.sort();
}

export function runValidation(rootDir = ROOT_DIR, options = {}) {
  const allowUnsynthesized = Boolean(options.allowUnsynthesized);
  const gpuPath = path.join(rootDir, 'data', 'snapshots', 'gpu-pricing.json');
  const llmPath = path.join(rootDir, 'data', 'snapshots', 'llm-pricing.json');
  const pricingArchivePath = path.join(rootDir, 'data', 'snapshots', 'pricing-archive-index.json');
  const radarSnapPath = path.join(rootDir, 'data', 'snapshots', 'radar-candidates.json');
  const radarArchiveIndexPath = path.join(rootDir, 'data', 'snapshots', 'radar-archive-index.json');
  const extensionsSnapPath = path.join(rootDir, 'data', 'snapshots', 'extension-artifacts.json');
  const monetizationPath = path.join(rootDir, 'config', 'monetization.json');
  const curatedDir = path.join(rootDir, 'data', 'curated');
  const comparisonsDir = path.join(curatedDir, 'comparisons');
  const comparisonsEnDir = path.join(curatedDir, 'comparisons-en');
  const radarDir = path.join(curatedDir, 'radar');
  const podcastsDir = path.join(curatedDir, 'podcasts');
  const extensionsDir = path.join(curatedDir, 'extensions');
  const cardsDir = path.join(curatedDir, 'cards');
  const prewarmedDir = path.join(curatedDir, 'prewarmed-audits');

  if (!fs.existsSync(gpuPath) || !fs.existsSync(llmPath)) {
    throw new Error('Missing pricing snapshots. Run "pnpm run fetch:pricing" first.');
  }

  const gpuSnapshot = JSON.parse(fs.readFileSync(gpuPath, 'utf8'));
  const llmSnapshot = JSON.parse(fs.readFileSync(llmPath, 'utf8'));
  const pricingArchive = fs.existsSync(pricingArchivePath)
    ? JSON.parse(fs.readFileSync(pricingArchivePath, 'utf8'))
    : null;
  const monetizationConfig = fs.existsSync(monetizationPath)
    ? JSON.parse(fs.readFileSync(monetizationPath, 'utf8'))
    : { providers: {} };
  const radarSnapshot = fs.existsSync(radarSnapPath)
    ? JSON.parse(fs.readFileSync(radarSnapPath, 'utf8'))
    : null;
  const knownArchiveCandidates = fs.existsSync(radarArchiveIndexPath)
    ? JSON.parse(fs.readFileSync(radarArchiveIndexPath, 'utf8')).candidates || []
    : [];
  const extensionsSnapshot = fs.existsSync(extensionsSnapPath)
    ? JSON.parse(fs.readFileSync(extensionsSnapPath, 'utf8'))
    : null;

  // Collect all known real radar entry IDs across curated radar issues, live snapshot, and archive index
  const knownRadarIds = new Set();
  for (const c of radarSnapshot?.candidates || []) {
    if (c?.id) knownRadarIds.add(c.id);
  }
  for (const c of knownArchiveCandidates) {
    if (c?.id) knownRadarIds.add(c.id);
  }
  for (const radarFile of collectJsonFiles(radarDir)) {
    try {
      const parsedRadar = JSON.parse(fs.readFileSync(radarFile, 'utf8'));
      for (const entry of parsedRadar?.entries || []) {
        if (entry?.id) knownRadarIds.add(entry.id);
      }
    } catch {
      // Malformed radar files will be reported below during validation
    }
  }

  // Collect known curated comparison slugs for card-deck fact cross-checking
  const knownComparisonSlugs = new Set(
    collectJsonFiles(comparisonsDir).map((f) => path.basename(f, '.json')),
  );

  const files = collectJsonFiles(curatedDir);
  if (files.length === 0) {
    throw new Error(`No curated JSON files found under ${curatedDir}`);
  }

  const allErrors = [];
  for (const file of files) {
    const rel = path.relative(rootDir, file).replace(/\\/g, '/');
    let parsedJson;
    try {
      parsedJson = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) {
      allErrors.push(`${rel}: Invalid JSON (${err.message})`);
      continue;
    }

    if (file.startsWith(comparisonsDir + path.sep)) {
      const expectedSlug = path.basename(file, '.json');
      const errs = validateComparisonAgainstSnapshots(
        parsedJson,
        expectedSlug,
        gpuSnapshot,
        llmSnapshot,
        { pricingArchive },
      );
      for (const e of errs) {
        allErrors.push(`${rel}: ${e}`);
      }
    } else if (file.startsWith(comparisonsEnDir + path.sep)) {
      const expectedSlug = path.basename(file, '.json');
      const errs = validateComparisonEnAgainstSnapshots(
        parsedJson,
        expectedSlug,
        gpuSnapshot,
        llmSnapshot,
        { pricingArchive },
      );
      for (const e of errs) {
        allErrors.push(`${rel}: ${e}`);
      }
    } else if (file.startsWith(radarDir + path.sep)) {
      if (!radarSnapshot && knownArchiveCandidates.length === 0) {
        allErrors.push(`${rel}: Missing radar snapshot (data/snapshots/radar-candidates.json). Run "pnpm run fetch:radar" first.`);
        continue;
      }
      const expectedDate = path.basename(file, '.json');
      const errs = validateRadarIssueAgainstSnapshot(
        parsedJson,
        expectedDate,
        radarSnapshot,
        monetizationConfig,
        { knownArchiveCandidates },
      );
      for (const e of errs) {
        allErrors.push(`${rel}: ${e}`);
      }
    } else if (file.startsWith(podcastsDir + path.sep)) {
      const expectedDate = path.basename(file, '.json');
      const errs = validatePodcastEpisode(
        parsedJson,
        expectedDate,
        knownRadarIds,
        monetizationConfig,
        { allowUnsynthesized },
      );
      for (const e of errs) {
        allErrors.push(`${rel}: ${e}`);
      }
    } else if (file.startsWith(extensionsDir + path.sep)) {
      if (!extensionsSnapshot) {
        allErrors.push(
          `${rel}: Missing extension artifacts snapshot (data/snapshots/extension-artifacts.json). Run "pnpm run extensions:publish-release" first.`,
        );
        continue;
      }
      const expectedSlug = path.basename(file, '.json');
      const errs = validateExtensionAgainstSnapshot(
        parsedJson,
        expectedSlug,
        extensionsSnapshot,
        monetizationConfig,
      );
      for (const e of errs) {
        allErrors.push(`${rel}: ${e}`);
      }
    } else if (file.startsWith(cardsDir + path.sep)) {
      const expectedSlug = path.basename(file, '.json');
      const errs = validateCardDeck(parsedJson, expectedSlug, monetizationConfig, {
        knownComparisonSlugs,
        knownRadarIds,
      });
      for (const e of errs) {
        allErrors.push(`${rel}: ${e}`);
      }
    } else if (file.startsWith(prewarmedDir + path.sep)) {
      const expectedSlug = path.basename(file, '.json');
      const errs = validatePrewarmedAudit(parsedJson, expectedSlug, monetizationConfig);
      for (const e of errs) {
        allErrors.push(`${rel}: ${e}`);
      }
    } else {
      allErrors.push(
        `${rel}: Unexpected curated JSON outside data/curated/comparisons/, data/curated/comparisons-en/, data/curated/radar/, data/curated/podcasts/, data/curated/extensions/, data/curated/cards/, or data/curated/prewarmed-audits/`,
      );
    }
  }

  return { checkedFiles: files.length, errors: allErrors };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  try {
    const allowUnsynthesized = process.argv.includes('--allow-unsynthesized');
    const result = runValidation(ROOT_DIR, { allowUnsynthesized });
    if (result.errors.length > 0) {
      console.error(`[validate] FAILED with ${result.errors.length} error(s):`);
      for (const err of result.errors) {
        console.error(`  - ${err}`);
      }
      process.exit(1);
    }
    console.log(
      `[validate] PASSED: Verified ${result.checkedFiles} curated JSON file(s) against live snapshots${allowUnsynthesized ? ' (unsynthesized podcast drafts allowed)' : ''}.`,
    );
  } catch (err) {
    console.error(`[validate] Fatal error: ${err.message}`);
    process.exit(1);
  }
}
