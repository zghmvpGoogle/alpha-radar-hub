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

export function validateComparisonAgainstSnapshots(data, expectedSlug, gpuSnapshot, llmSnapshot) {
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

  // Snapshot numerical cross-verification
  const gpuById = new Map((gpuSnapshot?.offers || []).map((o) => [o.id, o]));
  const llmById = new Map((llmSnapshot?.models || []).map((m) => [m.id, m]));

  for (const metric of doc.verifiedMetrics) {
    const sourceMap = metric.snapshotSource === 'gpu' ? gpuById : llmById;
    const record = sourceMap.get(metric.snapshotRefId);
    if (!record) {
      errors.push(
        `Metric "${metric.key}" references missing ${metric.snapshotSource} snapshot id "${metric.snapshotRefId}"`,
      );
      continue;
    }
    const actualValue = record[metric.field];
    if (typeof actualValue !== 'number') {
      errors.push(
        `Metric "${metric.key}" field "${metric.field}" on "${metric.snapshotRefId}" is not a number (got ${actualValue})`,
      );
      continue;
    }
    const diff = Math.abs(actualValue - metric.value);
    const tolerance = Math.max(0.01, Math.abs(actualValue) * 0.005);
    if (diff > tolerance) {
      errors.push(
        `Metric "${metric.key}" value drift: curated=${metric.value}, snapshot(${metric.snapshotRefId}.${metric.field})=${actualValue}`,
      );
    }
  }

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

    const record = snapshotById.get(entry.id) || archiveById.get(entry.id);
    if (!record) {
      errors.push(`Entry "${entry.id}" not found in radar snapshot or known archive`);
    } else {
      if (record.kind && entry.kind !== record.kind) {
        errors.push(
          `Entry "${entry.id}" kind mismatch: curated="${entry.kind}", snapshot="${record.kind}"`,
        );
      }
      if (record.sourceUrl && entry.sourceUrl !== record.sourceUrl) {
        errors.push(
          `Entry "${entry.id}" sourceUrl mismatch: curated="${entry.sourceUrl}", snapshot="${record.sourceUrl}"`,
        );
      }
      if (record.verifiedStats) {
        const expected = record.verifiedStats;
        const actual = entry.verifiedStats;
        if (Math.abs(actual.primaryValue - expected.primaryValue) > 0.01) {
          errors.push(
            `Entry "${entry.id}" verifiedStats.primaryValue drift: curated=${actual.primaryValue}, snapshot=${expected.primaryValue}`,
          );
        }
        if (actual.primaryUnit !== expected.primaryUnit) {
          errors.push(
            `Entry "${entry.id}" verifiedStats.primaryUnit mismatch: curated="${actual.primaryUnit}", snapshot="${expected.primaryUnit}"`,
          );
        }
        if (
          typeof expected.secondaryValue === 'number' &&
          (typeof actual.secondaryValue !== 'number' ||
            Math.abs(actual.secondaryValue - expected.secondaryValue) > 0.05)
        ) {
          errors.push(
            `Entry "${entry.id}" verifiedStats.secondaryValue drift: curated=${actual.secondaryValue}, snapshot=${expected.secondaryValue}`,
          );
        }
        if (expected.secondaryUnit && actual.secondaryUnit !== expected.secondaryUnit) {
          errors.push(
            `Entry "${entry.id}" verifiedStats.secondaryUnit mismatch: curated="${actual.secondaryUnit}", snapshot="${expected.secondaryUnit}"`,
          );
        }
        if (actual.label !== expected.label) {
          errors.push(
            `Entry "${entry.id}" verifiedStats.label mismatch: curated="${actual.label}", snapshot="${expected.label}"`,
          );
        }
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

export function runValidation(rootDir = ROOT_DIR) {
  const gpuPath = path.join(rootDir, 'data', 'snapshots', 'gpu-pricing.json');
  const llmPath = path.join(rootDir, 'data', 'snapshots', 'llm-pricing.json');
  const radarSnapPath = path.join(rootDir, 'data', 'snapshots', 'radar-candidates.json');
  const radarArchiveIndexPath = path.join(rootDir, 'data', 'snapshots', 'radar-archive-index.json');
  const monetizationPath = path.join(rootDir, 'config', 'monetization.json');
  const curatedDir = path.join(rootDir, 'data', 'curated');
  const comparisonsDir = path.join(curatedDir, 'comparisons');
  const radarDir = path.join(curatedDir, 'radar');

  if (!fs.existsSync(gpuPath) || !fs.existsSync(llmPath)) {
    throw new Error('Missing pricing snapshots. Run "pnpm run fetch:pricing" first.');
  }

  const gpuSnapshot = JSON.parse(fs.readFileSync(gpuPath, 'utf8'));
  const llmSnapshot = JSON.parse(fs.readFileSync(llmPath, 'utf8'));
  const monetizationConfig = fs.existsSync(monetizationPath)
    ? JSON.parse(fs.readFileSync(monetizationPath, 'utf8'))
    : { providers: {} };
  const radarSnapshot = fs.existsSync(radarSnapPath)
    ? JSON.parse(fs.readFileSync(radarSnapPath, 'utf8'))
    : null;
  const knownArchiveCandidates = fs.existsSync(radarArchiveIndexPath)
    ? JSON.parse(fs.readFileSync(radarArchiveIndexPath, 'utf8')).candidates || []
    : [];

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
    } else {
      allErrors.push(`${rel}: Unexpected curated JSON outside data/curated/comparisons/ or data/curated/radar/`);
    }
  }

  return { checkedFiles: files.length, errors: allErrors };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  try {
    const result = runValidation(ROOT_DIR);
    if (result.errors.length > 0) {
      console.error(`[validate] FAILED with ${result.errors.length} error(s):`);
      for (const err of result.errors) {
        console.error(`  - ${err}`);
      }
      process.exit(1);
    }
    console.log(`[validate] PASSED: Verified ${result.checkedFiles} curated JSON file(s) against live snapshots.`);
  } catch (err) {
    console.error(`[validate] Fatal error: ${err.message}`);
    process.exit(1);
  }
}
