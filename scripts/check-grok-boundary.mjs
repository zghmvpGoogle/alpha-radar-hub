#!/usr/bin/env node
/**
 * Grok write-boundary guardrail (`pnpm run check:grok-boundary`).
 *
 * Inspects `git status --porcelain -uall` (covering tracked modifications, staged changes,
 * renames, deletions, and untracked files). If ANY changed path lies outside
 * `data/curated/`, `data/inbox/`, or `data/snapshots/`, prints the offending file list
 * and exits non-zero.
 */

import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

export const ALLOWED_PREFIXES = ['data/curated/', 'data/inbox/', 'data/snapshots/'];

export function isAllowedGrokPath(filePath) {
  const normalized = String(filePath || '').replace(/\\/g, '/').replace(/^\.\//, '');
  return ALLOWED_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

export function parsePorcelainPaths(porcelainOutput) {
  const paths = [];
  for (const rawLine of String(porcelainOutput || '').split(/\r?\n/)) {
    if (!rawLine || rawLine.length < 4) continue;
    // Standard porcelain v1 format: XY <path> or XY <orig> -> <new>
    let body = rawLine.slice(3).trim();
    if (body.includes(' -> ')) {
      const parts = body.split(' -> ');
      for (const p of parts) {
        paths.push(p.replace(/^"|"$/g, ''));
      }
    } else {
      paths.push(body.replace(/^"|"$/g, ''));
    }
  }
  return Array.from(new Set(paths));
}

export function checkGrokBoundaryFromOutput(porcelainOutput) {
  const changedPaths = parsePorcelainPaths(porcelainOutput);
  const violations = changedPaths.filter((p) => !isAllowedGrokPath(p));
  return {
    ok: violations.length === 0,
    changedPaths,
    violations,
  };
}

export function runBoundaryCheck(cwd = ROOT_DIR) {
  const output = execFileSync('git', ['status', '--porcelain', '-uall'], {
    cwd,
    encoding: 'utf8',
  });
  return checkGrokBoundaryFromOutput(output);
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  try {
    const result = runBoundaryCheck(ROOT_DIR);
    if (!result.ok) {
      console.error('[check:grok-boundary] VIOLATION DETECTED!');
      console.error('Grok is ONLY allowed to modify files under data/curated/, data/inbox/, and data/snapshots/.');
      console.error('Forbidden changed/untracked files:');
      for (const file of result.violations) {
        console.error(`  - ${file}`);
      }
      process.exit(1);
    }
    console.log(
      `[check:grok-boundary] PASSED (${result.changedPaths.length} changed file(s), all within allowed boundary).`,
    );
  } catch (err) {
    console.error(`[check:grok-boundary] Error executing git status: ${err.message}`);
    process.exit(1);
  }
}
