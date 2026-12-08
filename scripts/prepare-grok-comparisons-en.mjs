#!/usr/bin/env node
/**
 * Grok Module 7: Deterministic English Comparison Work-Order Generator
 * (`pnpm run grok:prepare-comparisons-en`).
 *
 * Reuses the exact 370+ candidate pool, verifiedMetrics builder, and 14-day / >5%
 * snapshot price-drift detection from `scripts/prepare-grok-comparisons.mjs`,
 * targeting `data/curated/comparisons-en/*.json` and outputting work orders to
 * `data/inbox/pending-comparisons-en.json`.
 *
 * Options:
 *   --pending-limit <N|all>  Max pending tickets in inbox (default: 12)
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildComparisonCandidatePool,
  detectPriceDriftForComparison,
  localizeComparisonOrderForEn,
  parsePendingLimit,
  prepareGrokComparisons,
} from './prepare-grok-comparisons.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

export const DEFAULT_EN_PENDING_LIMIT = 12;

export {
  buildComparisonCandidatePool,
  detectPriceDriftForComparison,
  localizeComparisonOrderForEn,
};

export function prepareGrokComparisonsEn(rootDir = ROOT_DIR, options = {}) {
  return prepareGrokComparisons(rootDir, {
    ...options,
    lang: 'en',
    curatedSubdir: 'comparisons-en',
    defaultPendingLimit: DEFAULT_EN_PENDING_LIMIT,
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  try {
    const pendingLimit = parsePendingLimit(process.argv.slice(2), DEFAULT_EN_PENDING_LIMIT);
    prepareGrokComparisonsEn(ROOT_DIR, { pendingLimit });
  } catch (err) {
    console.error(`[grok:prepare-comparisons-en] Fatal error: ${err.message}`);
    process.exit(1);
  }
}
