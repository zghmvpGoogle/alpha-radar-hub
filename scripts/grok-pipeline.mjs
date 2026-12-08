#!/usr/bin/env node
/**
 * Fixed automated Grok pipeline runner (`scripts/grok-pipeline.mjs`).
 *
 * Modes:
 *   1. `daily-init`    (`pnpm run grok:daily-init`):
 *      fetch:pricing -> fetch:radar -> grok:prepare-comparisons -> grok:prepare-comparisons-en -> grok:prepare-radar -> grok:prepare-podcast -> grok:prepare-extensions -> grok:prepare-cards -> grok:prepare-prewarm
 *   2. `batch-init`    (`pnpm run grok:batch-init`):
 *      fetch:pricing -> grok:prepare-comparisons --pending-limit 15 -> grok:prepare-comparisons-en --pending-limit 12 -> grok:prepare-extensions -> grok:prepare-cards -> grok:prepare-prewarm
 *   3. `en-batch-init` (`pnpm run grok:en-batch-init`):
 *      fetch:pricing -> grok:prepare-comparisons-en --pending-limit 12 -> grok:prepare-prewarm
 *   4. `publish`       (`pnpm run grok:publish [-- --dry-run] [-- --indexnow]`):
 *      - Auto-detects any unsynthesized podcast JSON under `data/curated/podcasts/` and runs
 *        `podcast:publish-audio` (in `--dry-run`, reports status without uploading/pushing).
 *      - Strictly runs `validate` -> `check:grok-boundary` -> `test` -> `build`.
 *      - In live mode: stages ONLY `data/` (`git add data/`), verifies `git diff --cached --name-only`
 *        contains zero files outside `data/`, commits if changes exist, and runs `git push origin HEAD:main`.
 */

import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findUnsynthesizedPodcastFiles } from './publish-podcast-audio.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function runCmd(cmd, args, cwd = ROOT_DIR) {
  const printable = [cmd, ...args].join(' ');
  console.log(`\n[grok-pipeline] >>> ${printable}`);
  execFileSync(cmd, args, {
    cwd,
    stdio: 'inherit',
  });
}

function runPnpm(scriptName, extraArgs = [], cwd = ROOT_DIR) {
  const args = ['run', scriptName];
  if (extraArgs.length > 0) {
    args.push('--', ...extraArgs);
  }
  runCmd('pnpm', args, cwd);
}

export function verifyStagedPathsDataOnly(stagedOutput) {
  const files = String(stagedOutput || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const violations = files.filter((f) => !f.replace(/\\/g, '/').startsWith('data/'));
  return {
    ok: violations.length === 0,
    files,
    violations,
  };
}

export function runDailyInit(cwd = ROOT_DIR) {
  console.log('[grok:daily-init] Starting full daily snapshot & work-order initialization...');
  runPnpm('fetch:pricing', [], cwd);
  runPnpm('fetch:radar', [], cwd);
  runPnpm('grok:prepare-comparisons', [], cwd);
  runPnpm('grok:prepare-comparisons-en', [], cwd);
  runPnpm('grok:prepare-radar', [], cwd);
  runPnpm('grok:prepare-podcast', [], cwd);
  runPnpm('grok:prepare-extensions', [], cwd);
  runPnpm('grok:prepare-cards', [], cwd);
  runPnpm('grok:prepare-prewarm', [], cwd);
  console.log('\n[grok:daily-init] DONE: All daily snapshots and inbox work orders (Modules 1-7) are ready.');
}

export function runBatchInit(cwd = ROOT_DIR, pendingLimit = 15) {
  console.log(
    `[grok:batch-init] Refreshing pricing snapshots and preparing up to ${pendingLimit} pending comparison (ZH+EN), extension, card & prewarm work orders...`,
  );
  runPnpm('fetch:pricing', [], cwd);
  runCmd(
    'node',
    [path.join(cwd, 'scripts', 'prepare-grok-comparisons.mjs'), '--pending-limit', String(pendingLimit)],
    cwd,
  );
  runCmd(
    'node',
    [
      path.join(cwd, 'scripts', 'prepare-grok-comparisons-en.mjs'),
      '--pending-limit',
      String(Math.min(pendingLimit, 12)),
    ],
    cwd,
  );
  runPnpm('grok:prepare-extensions', [], cwd);
  runPnpm('grok:prepare-cards', [], cwd);
  runPnpm('grok:prepare-prewarm', [], cwd);
  console.log('\n[grok:batch-init] DONE: Weekend batch comparison (ZH+EN), extension, card & prewarm work orders are ready in data/inbox/.');
}

export function runEnBatchInit(cwd = ROOT_DIR, pendingLimit = 12) {
  console.log(
    `[grok:en-batch-init] Refreshing pricing snapshots and preparing up to ${pendingLimit} pending English comparison & prewarm work orders...`,
  );
  runPnpm('fetch:pricing', [], cwd);
  runCmd(
    'node',
    [
      path.join(cwd, 'scripts', 'prepare-grok-comparisons-en.mjs'),
      '--pending-limit',
      String(pendingLimit),
    ],
    cwd,
  );
  runPnpm('grok:prepare-prewarm', [], cwd);
  console.log('\n[grok:en-batch-init] DONE: English global comparison & prewarm work orders are ready in data/inbox/.');
}

export async function triggerLocalGatewayReload(options = {}) {
  const host = options.host || process.env.GATEWAY_HOST || '127.0.0.1';
  const port = Number(options.port || process.env.GATEWAY_PORT || 18787);
  const timeoutMs = Number(options.timeoutMs || 3000);
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const url = `http://${host}:${port}/v1/internal/reload`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      signal: controller.signal,
    });
    if (!res.ok) {
      return { ok: false, status: res.status, skipped: false };
    }
    const data = await res.json().catch(() => ({}));
    console.log(
      `[grok:publish] Triggered local gateway hot-reload (${url}): prewarmedAuditsCount=${data.prewarmedAuditsCount ?? 'unknown'}.`,
    );
    return { ok: true, status: res.status, data };
  } catch (err) {
    console.log(
      `[grok:publish] Local gateway hot-reload skipped (gateway not running or unreachable at ${url}: ${err.message}).`,
    );
    return { ok: false, skipped: true, error: err.message };
  } finally {
    clearTimeout(timer);
  }
}

export async function runPublish(cwd = ROOT_DIR, options = {}) {
  const dryRun = Boolean(options.dryRun);
  console.log(`[grok:publish] Starting publish pipeline (mode=${dryRun ? 'DRY-RUN' : 'LIVE'})...`);

  // Step 1: Detect unsynthesized podcast JSON files
  const unsynthesized = findUnsynthesizedPodcastFiles(cwd);
  if (unsynthesized.length > 0) {
    console.log(
      `[grok:publish] Found ${unsynthesized.length} unsynthesized podcast file(s): ${unsynthesized
        .map((p) => path.relative(cwd, p))
        .join(', ')}`,
    );
    if (dryRun) {
      console.log(
        '[grok:publish] Dry-run mode: validating unsynthesized draft(s) without uploading to GitHub Releases...',
      );
      runCmd(
        'node',
        [path.join(cwd, 'scripts', 'validate-curated.mjs'), '--allow-unsynthesized'],
        cwd,
      );
    } else {
      for (const file of unsynthesized) {
        runCmd(
          'node',
          [path.join(cwd, 'scripts', 'publish-podcast-audio.mjs'), '--file', file],
          cwd,
        );
      }
    }
  } else {
    console.log('[grok:publish] All curated podcast episodes already have valid audio metadata.');
  }

  // Step 2: Mandatory validation, boundary guardrail, unit tests, and static build
  if (!dryRun || unsynthesized.length === 0) {
    runPnpm('validate', [], cwd);
  }
  runPnpm('check:grok-boundary', [], cwd);
  runPnpm('test', [], cwd);
  runPnpm('build', [], cwd);

  if (dryRun) {
    console.log(
      '\n[grok:publish] DRY-RUN PASSED: Validation, boundary check, unit tests, and build all succeeded. Skipping git add/commit/push.',
    );
    if (options.indexnow) {
      runCmd('node', [path.join(cwd, 'scripts', 'ping-indexnow.mjs'), '--dry-run'], cwd);
    } else {
      console.log('[grok:publish] Tip: GitHub Pages deploy.yml auto-pings IndexNow after push, or pass --indexnow to preview locally.');
    }
    return { dryRun: true, pushed: false };
  }

  // Step 3: Stage ONLY `data/` and strictly double-check staged file paths
  runCmd('git', ['add', 'data/'], cwd);
  const stagedRaw = execFileSync('git', ['diff', '--cached', '--name-only'], {
    cwd,
    encoding: 'utf8',
  });
  const stagedCheck = verifyStagedPathsDataOnly(stagedRaw);
  if (!stagedCheck.ok) {
    console.error('[grok:publish] ABORT: Staged index contains files outside data/:');
    for (const v of stagedCheck.violations) {
      console.error(`  - ${v}`);
    }
    process.exit(1);
  }

  if (stagedCheck.files.length === 0) {
    console.log('\n[grok:publish] No changes under data/ to commit. Working tree already up to date.');
    return { dryRun: false, pushed: false, stagedCount: 0 };
  }

  const today = new Date().toISOString().slice(0, 10);
  const commitMsg = `chore(data): automated Grok content & snapshot update (${today})`;
  runCmd('git', ['commit', '-m', commitMsg], cwd);
  runCmd('git', ['push', 'origin', 'HEAD:main'], cwd);
  console.log(
    `\n[grok:publish] SUCCESS: Committed ${stagedCheck.files.length} data file(s) and pushed to origin/main.`,
  );

  const reloadResult = await triggerLocalGatewayReload(options.reloadOptions || {});
  if (options.indexnow) {
    try {
      runCmd('node', [path.join(cwd, 'scripts', 'ping-indexnow.mjs')], cwd);
    } catch (err) {
      console.log(`[grok:publish] Optional local IndexNow ping warning (deploy.yml will retry post-deploy): ${err.message}`);
    }
  } else {
    console.log('[grok:publish] Post-deploy IndexNow ping will run automatically via .github/workflows/deploy.yml (or run `pnpm run seo:indexnow`).');
  }
  return {
    dryRun: false,
    pushed: true,
    stagedCount: stagedCheck.files.length,
    gatewayReload: reloadResult,
  };
}

async function main() {
  const argv = process.argv.slice(2);
  const command = argv[0];
  const dryRun = argv.includes('--dry-run');
  const indexnow = argv.includes('--indexnow');

  let pendingLimit = command === 'en-batch-init' ? 12 : 15;
  const limitIdx = argv.indexOf('--pending-limit');
  if (limitIdx !== -1 && argv[limitIdx + 1]) {
    const parsed = Number.parseInt(argv[limitIdx + 1], 10);
    if (Number.isFinite(parsed) && parsed > 0) pendingLimit = parsed;
  }

  if (command === 'daily-init') {
    runDailyInit(ROOT_DIR);
  } else if (command === 'batch-init') {
    runBatchInit(ROOT_DIR, pendingLimit);
  } else if (command === 'en-batch-init') {
    runEnBatchInit(ROOT_DIR, pendingLimit);
  } else if (command === 'publish') {
    await runPublish(ROOT_DIR, { dryRun, indexnow });
  } else {
    console.error('Usage: node scripts/grok-pipeline.mjs <daily-init|batch-init|en-batch-init|publish> [--dry-run] [--indexnow] [--pending-limit N]');
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main().catch((err) => {
    console.error(`[grok-pipeline] Fatal error: ${err.message}`);
    process.exit(1);
  });
}
