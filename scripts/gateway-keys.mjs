#!/usr/bin/env node
/**
 * Local API Key & Credit Ledger CLI (`pnpm run gateway:keys`).
 *
 * Commands:
 *   create --credits 100 --label <name> [--tier pro] [--db <path>]
 *   list [--db <path>]
 *   revoke <key-or-prefix> [--db <path>]
 *   stats [--db <path>]
 *   mint-code --credits 50 [--provider skillpay] [--db <path>]
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GatewayLedger } from '../packages/live-gateway/src/db/ledger.mjs';

const __filename = fileURLToPath(import.meta.url);

function parseArgs(rawArgv) {
  const argv = rawArgv[0] === '--' ? rawArgv.slice(1) : rawArgv;
  const cmd = argv[0] || 'help';
  const flags = {};
  const positional = [];
  for (let i = 1; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(token);
    }
  }
  return { cmd, flags, positional };
}

export function runGatewayKeysCli(argv = process.argv.slice(2)) {
  const { cmd, flags, positional } = parseArgs(argv);
  if (cmd === 'help' || cmd === '--help' || cmd === '-h') {
    console.log(
      [
        'Usage: pnpm run gateway:keys -- <command> [options]',
        '',
        'Commands:',
        '  create --credits 100 --label <name> [--tier pro]   Mint a new ak_live_ API key',
        '  list                                               List API key prefixes & balances',
        '  revoke <key-or-prefix>                             Revoke an API key immediately',
        '  stats                                              Show SQLite ledger & cache stats',
        '  mint-code --credits 50 [--provider skillpay]       Create a one-time redemption code',
      ].join('\n'),
    );
    return { ok: true, cmd: 'help' };
  }

  const ledger = new GatewayLedger({ dbPath: flags.db });
  try {
    if (cmd === 'create') {
      const credits = Number.parseInt(String(flags.credits ?? '100'), 10);
      const label = String(flags.label || positional[0] || 'cli-key').trim();
      const tier = String(flags.tier || 'pro').trim();
      const created = ledger.createApiKey({ credits, label, tier });
      if (flags.json) {
        console.log(JSON.stringify(created, null, 2));
      } else {
        console.log('[gateway:keys] Created new paid API key (save now, shown once):');
        console.log(`  API Key : ${created.apiKey}`);
        console.log(`  Prefix  : ${created.keyPrefix}`);
        console.log(`  Label   : ${created.label}`);
        console.log(`  Credits : ${created.credits}`);
        console.log(`  DB Path : ${ledger.dbPath}`);
      }
      return { ok: true, cmd, result: created };
    }

    if (cmd === 'list') {
      const keys = ledger.listApiKeys();
      if (flags.json) {
        console.log(JSON.stringify(keys, null, 2));
      } else if (keys.length === 0) {
        console.log(`[gateway:keys] No API keys found in ${ledger.dbPath}.`);
      } else {
        console.log(`[gateway:keys] ${keys.length} API key(s) in ${ledger.dbPath}:`);
        for (const k of keys) {
          const status = k.revoked ? 'REVOKED' : 'ACTIVE';
          console.log(
            `  - ${k.keyPrefix}... | ${status.padEnd(7)} | credits=${String(k.credits).padStart(5)} | used=${String(k.totalUsed).padStart(5)} | label=${k.label}`,
          );
        }
      }
      return { ok: true, cmd, result: keys };
    }

    if (cmd === 'revoke') {
      const target = String(flags.key || positional[0] || '').trim();
      if (!target) {
        throw new Error('Missing key or key prefix. Usage: gateway:keys -- revoke <key-or-prefix>');
      }
      const res = ledger.revokeApiKey(target);
      console.log(
        `[gateway:keys] Revoked ${res.revokedCount} key(s) matching "${target.slice(0, 16)}".`,
      );
      return { ok: true, cmd, result: res };
    }

    if (cmd === 'stats') {
      const stats = ledger.getStats();
      console.log(JSON.stringify(stats, null, 2));
      return { ok: true, cmd, result: stats };
    }

    if (cmd === 'mint-code') {
      const credits = Number.parseInt(String(flags.credits ?? '50'), 10);
      const provider = String(flags.provider || 'skillpay').trim();
      const minted = ledger.createRedemptionCode({ credits, provider });
      if (flags.json) {
        console.log(JSON.stringify(minted, null, 2));
      } else {
        console.log('[gateway:keys] Minted one-time redemption code:');
        console.log(`  Code     : ${minted.code}`);
        console.log(`  Credits  : ${minted.credits}`);
        console.log(`  Provider : ${minted.provider}`);
      }
      return { ok: true, cmd, result: minted };
    }

    throw new Error(`Unknown command "${cmd}". Run with --help for usage.`);
  } finally {
    ledger.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  try {
    runGatewayKeysCli(process.argv.slice(2));
  } catch (err) {
    console.error(`[gateway:keys] Error: ${err.message}`);
    process.exit(1);
  }
}
