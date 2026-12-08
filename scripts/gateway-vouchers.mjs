#!/usr/bin/env node
/**
 * Self-Service One-Time Voucher Code Management CLI (`pnpm run gateway:vouchers`).
 *
 * Commands:
 *   generate --count <N> --credits <C> --tier <pro|max> --out <filepath> [--note <desc>] [--batch-id <id>] [--db <path>]
 *   stats [--db <path>] [--json]
 *   revoke-batch <batchId> [--db <path>] [--json]
 *
 * Security invariants:
 * - Only SHA-256 hashes are persisted in SQLite (`vouchers.code_hash`); plaintext codes are NEVER stored in DB.
 * - `--out` MUST point outside the Git repository and is written with strict `0600` permissions.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GatewayLedger } from '../packages/live-gateway/src/db/ledger.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_REPO_ROOT = path.resolve(__dirname, '..');

function parseArgs(rawArgv) {
  const argv = rawArgv[0] === '--' ? rawArgv.slice(1) : rawArgv;
  const cmd = argv[0] || 'help';
  const flags = {};
  const positional = [];
  for (let i = 1; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const eqIdx = token.indexOf('=');
      if (eqIdx !== -1) {
        flags[token.slice(2, eqIdx)] = token.slice(eqIdx + 1);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (next && !next.startsWith('--')) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positional.push(token);
    }
  }
  return { cmd, flags, positional };
}

export function assertVoucherOutputOutsideRepo(targetPath, repoRoot = DEFAULT_REPO_ROOT) {
  const resolvedTarget = path.resolve(targetPath);
  const resolvedRoot = path.resolve(repoRoot);
  const rel = path.relative(resolvedRoot, resolvedTarget);
  if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
    throw new Error(
      `Security violation: refusing to write plaintext voucher file inside Git repository (${resolvedTarget}). Choose a path outside ${resolvedRoot}, e.g. ~/.config/alpha-live-gateway/vouchers.txt`,
    );
  }
  return resolvedTarget;
}

export function runGatewayVouchersCli(argv = process.argv.slice(2), options = {}) {
  const { cmd, flags, positional } = parseArgs(argv);
  const repoRoot = options.repoRoot || DEFAULT_REPO_ROOT;

  if (cmd === 'help' || cmd === '--help' || cmd === '-h') {
    console.log(
      [
        'Usage: pnpm run gateway:vouchers -- <command> [options]',
        '',
        'Commands:',
        '  generate --count <N> --credits <C> --tier <pro|max> --out <filepath> [--note <desc>]',
        '      Generate N one-time vouchers (SHA-256 stored in SQLite) and write plaintext codes (mode 0600) to <filepath>',
        '  stats [--json]',
        '      Show overall and per-batch voucher redemption statistics',
        '  revoke-batch <batchId> [--json]',
        '      Revoke all unused vouchers in the specified batch immediately',
        '',
        'Global options:',
        '  --db <path>   Override SQLite database path (default: ~/.local/share/alpha-live-gateway/gateway.sqlite)',
      ].join('\n'),
    );
    return { ok: true, cmd: 'help' };
  }

  const ledger = new GatewayLedger({ dbPath: flags.db });
  try {
    if (cmd === 'generate') {
      const count = Number.parseInt(String(flags.count ?? '1'), 10);
      const credits = Number.parseInt(String(flags.credits ?? '500'), 10);
      const tier = String(flags.tier || 'pro').trim().toLowerCase();
      const note = String(flags.note || '').trim();
      const batchId = flags['batch-id'] ? String(flags['batch-id']).trim() : null;
      const outFile = flags.out ? String(flags.out).trim() : '';

      if (!outFile) {
        throw new Error(
          'Missing required --out <filepath>. Plaintext vouchers must be exported to a secure 0600 file outside the Git repository.',
        );
      }

      const resolvedOut = assertVoucherOutputOutsideRepo(outFile, repoRoot);
      const batch = ledger.generateVoucherBatch({
        count,
        credits,
        tier,
        batchId,
        note,
      });

      fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
      fs.writeFileSync(resolvedOut, `${batch.codes.join('\n')}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      });
      try {
        fs.chmodSync(resolvedOut, 0o600);
      } catch {
        // ignore chmod error on unsupported platforms
      }

      const summary = {
        ok: true,
        cmd: 'generate',
        batchId: batch.batchId,
        tier: batch.tier,
        credits: batch.credits,
        count: batch.count,
        note: batch.note,
        createdAt: batch.createdAt,
        outPath: resolvedOut,
        mode: '0600',
        dbPath: ledger.dbPath,
      };

      if (flags.json) {
        console.log(JSON.stringify(summary, null, 2));
      } else {
        console.log('[gateway:vouchers] Generated one-time voucher batch (hashes only in SQLite):');
        console.log(`  Batch ID : ${batch.batchId}`);
        console.log(`  Tier     : ${batch.tier}`);
        console.log(`  Credits  : ${batch.credits} per voucher`);
        console.log(`  Count    : ${batch.count}`);
        if (batch.note) console.log(`  Note     : ${batch.note}`);
        console.log(`  Out File : ${resolvedOut} (mode 0600, 1 code per line)`);
        console.log(`  DB Path  : ${ledger.dbPath}`);
      }

      return { ...summary, codes: batch.codes };
    }

    if (cmd === 'stats') {
      const stats = ledger.getVoucherStats();
      if (flags.json) {
        console.log(JSON.stringify(stats, null, 2));
      } else {
        console.log(
          `[gateway:vouchers] Stats (db=${ledger.dbPath}): total=${stats.total} | unused=${stats.unused} (${stats.unusedCredits} cr) | redeemed=${stats.redeemed} (${stats.redeemedCredits} cr) | revoked=${stats.revoked}`,
        );
        for (const b of stats.batches) {
          console.log(
            `  - ${b.batchId} | tier=${b.tier} | credits=${b.credits} | total=${b.total} (unused=${b.unused}, redeemed=${b.redeemed}, revoked=${b.revoked})${b.note ? ` | note=${b.note}` : ''}`,
          );
        }
      }
      return { ok: true, cmd: 'stats', result: stats };
    }

    if (cmd === 'revoke-batch') {
      const batchId = String(flags['batch-id'] || positional[0] || '').trim();
      if (!batchId) {
        throw new Error('Missing batchId. Usage: gateway:vouchers -- revoke-batch <batchId>');
      }
      const res = ledger.revokeVoucherBatch(batchId);
      if (flags.json) {
        console.log(JSON.stringify({ ok: true, cmd: 'revoke-batch', ...res }, null, 2));
      } else {
        console.log(
          `[gateway:vouchers] Revoked ${res.revokedCount} unused voucher(s) in batch "${res.batchId}".`,
        );
      }
      return { ok: true, cmd: 'revoke-batch', result: res };
    }

    throw new Error(`Unknown command "${cmd}". Run with --help for usage.`);
  } finally {
    ledger.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  try {
    runGatewayVouchersCli(process.argv.slice(2));
  } catch (err) {
    console.error(`[gateway:vouchers] Error: ${err.message}`);
    process.exit(1);
  }
}
