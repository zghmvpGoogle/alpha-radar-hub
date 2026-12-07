#!/usr/bin/env node
/**
 * Strict curated data validator (`pnpm run validate`).
 *
 * Uses Zod to verify every JSON file under `data/curated/` for:
 * 1. Schema completeness & strict types
 * 2. Minimum copy lengths (prevents stub/thin SEO pages)
 * 3. Forbidden placeholder patterns (TODO, TBD, Lorem ipsum, XXX, 待补充, etc.)
 * 4. Slug-to-filename consistency
 * 5. Exact numerical reconciliation of `verifiedMetrics` against `data/snapshots/`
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
  const curatedDir = path.join(rootDir, 'data', 'curated');

  if (!fs.existsSync(gpuPath) || !fs.existsSync(llmPath)) {
    throw new Error('Missing pricing snapshots. Run "pnpm run fetch:pricing" first.');
  }

  const gpuSnapshot = JSON.parse(fs.readFileSync(gpuPath, 'utf8'));
  const llmSnapshot = JSON.parse(fs.readFileSync(llmPath, 'utf8'));

  const files = collectJsonFiles(curatedDir);
  if (files.length === 0) {
    throw new Error(`No curated JSON files found under ${curatedDir}`);
  }

  const allErrors = [];
  for (const file of files) {
    const rel = path.relative(rootDir, file);
    let parsedJson;
    try {
      parsedJson = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) {
      allErrors.push(`${rel}: Invalid JSON (${err.message})`);
      continue;
    }
    const expectedSlug = path.basename(file, '.json');
    const errs = validateComparisonAgainstSnapshots(parsedJson, expectedSlug, gpuSnapshot, llmSnapshot);
    for (const e of errs) {
      allErrors.push(`${rel}: ${e}`);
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
