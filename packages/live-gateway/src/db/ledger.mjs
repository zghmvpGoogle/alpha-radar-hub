/**
 * Native `node:sqlite` (`DatabaseSync`) Quota Ledger, Billing & Prewarmed Cache Store.
 *
 * - Zero C++ native addon compilation; runs natively on Node 22.13+ & Node 26+.
 * - Default DB file: `~/.local/share/alpha-live-gateway/gateway.sqlite` (overridable via `GATEWAY_DB_PATH`).
 * - NEVER writes inside the Git repository unless explicitly overridden in isolated temp tests.
 * - Manages:
 *   1. Anonymous IP daily free quota (default 3 real-time audits/day)
 *   2. Paid `ak_live_` API Keys with atomic credit balances, usage stats, and revocation
 *   3. RapidAPI proxy secret metering
 *   4. SkillPay / LemonSqueezy / Gumroad redemption codes & HMAC-verified webhooks (idempotent)
 *   5. Grok Module 6 prewarmed audit cache synced on startup for sub-millisecond hits
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DEFAULT_DB_PATH, normalizeTargetKey } from '../config-loader.mjs';

export const DEFAULT_FREE_DAILY_LIMIT = 3;
export const DEFAULT_REDEEM_MAX_FAILURES_PER_HOUR = 5;
export const ALLOWED_VOUCHER_TIERS = new Set(['pro', 'max']);

function hashSecret(raw) {
  return crypto.createHash('sha256').update(String(raw || '')).digest('hex');
}

export function normalizeVoucherCode(raw) {
  return String(raw || '').trim().toUpperCase();
}

export function generateVoucherCode(tier = 'pro') {
  const tierTag = String(tier || 'pro').toUpperCase() === 'MAX' ? 'MAX' : 'PRO';
  const token = crypto.randomBytes(10).toString('hex').toUpperCase();
  return `ARH-${tierTag}-${token.slice(0, 4)}-${token.slice(4, 8)}-${token.slice(8, 12)}-${token.slice(12, 16)}-${token.slice(16, 20)}`;
}

function todayUtc() {
  return new Date().toISOString().slice(0, 10);
}

export function generateApiKey() {
  return `ak_live_${crypto.randomBytes(24).toString('hex')}`;
}

export function generateRedemptionCode(prefix = 'ALPH') {
  const token = crypto.randomBytes(8).toString('hex').toUpperCase();
  return `${prefix}-${token.slice(0, 4)}-${token.slice(4, 8)}-${token.slice(8, 12)}-${token.slice(12, 16)}`;
}

export function verifyHmacSha256(rawBody, providedSig, secret) {
  if (!secret || !providedSig) return false;
  const cleanedSig = String(providedSig)
    .trim()
    .replace(/^sha256=/i, '')
    .toLowerCase();
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex').toLowerCase();
  const a = Buffer.from(cleanedSig, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export class GatewayLedger {
  constructor(options = {}) {
    this.dbPath = options.dbPath || process.env.GATEWAY_DB_PATH || DEFAULT_DB_PATH;
    this.freeDailyLimit = Math.max(
      1,
      Number(options.freeDailyLimit ?? process.env.GATEWAY_FREE_DAILY_LIMIT ?? DEFAULT_FREE_DAILY_LIMIT),
    );
    this.redeemMaxFailuresPerHour = Math.max(
      1,
      Number(
        options.redeemMaxFailuresPerHour ??
          process.env.GATEWAY_REDEEM_MAX_FAILURES_PER_HOUR ??
          DEFAULT_REDEEM_MAX_FAILURES_PER_HOUR,
      ),
    );

    if (this.dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    }

    this.db = new DatabaseSync(this.dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.initSchema();
  }

  initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS api_keys (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        key_hash TEXT NOT NULL UNIQUE,
        key_prefix TEXT NOT NULL,
        label TEXT NOT NULL,
        tier TEXT NOT NULL DEFAULT 'pro',
        credits INTEGER NOT NULL DEFAULT 0,
        total_used INTEGER NOT NULL DEFAULT 0,
        revoked INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_used_at TEXT
      );

      CREATE TABLE IF NOT EXISTS ip_daily_usage (
        ip TEXT NOT NULL,
        day_utc TEXT NOT NULL,
        used_count INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (ip, day_utc)
      );

      CREATE TABLE IF NOT EXISTS usage_ledger (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        subject_type TEXT NOT NULL,
        subject_id TEXT NOT NULL,
        endpoint TEXT NOT NULL,
        channel TEXT NOT NULL,
        credits_charged INTEGER NOT NULL DEFAULT 0,
        status_code INTEGER NOT NULL DEFAULT 200,
        cache_hit INTEGER NOT NULL DEFAULT 0,
        target TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS redemption_codes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        code_hash TEXT NOT NULL UNIQUE,
        code_prefix TEXT NOT NULL,
        provider TEXT NOT NULL,
        credits INTEGER NOT NULL,
        order_id TEXT,
        redeemed_by_prefix TEXT,
        redeemed_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS webhook_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id TEXT NOT NULL UNIQUE,
        provider TEXT NOT NULL,
        event_type TEXT NOT NULL,
        order_id TEXT NOT NULL,
        credits_granted INTEGER NOT NULL,
        issued_key_prefix TEXT,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS prewarmed_audits (
        slug TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        target TEXT NOT NULL,
        normalized_target TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        loaded_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_prewarmed_lookup
        ON prewarmed_audits (kind, normalized_target);

      CREATE TABLE IF NOT EXISTS vouchers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        code_hash TEXT NOT NULL UNIQUE,
        batch_id TEXT NOT NULL,
        tier TEXT NOT NULL DEFAULT 'pro',
        credits INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'unused',
        note TEXT,
        redeemed_key_prefix TEXT,
        created_at TEXT NOT NULL,
        redeemed_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_vouchers_batch
        ON vouchers (batch_id, status);

      CREATE TABLE IF NOT EXISTS redeem_failures (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ip TEXT NOT NULL,
        reason TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_redeem_failures_ip_time
        ON redeem_failures (ip, created_at_ms);
    `);
  }

  close() {
    this.db.close();
  }

  // --- API Keys ---

  createApiKey({ credits = 100, label = 'default', tier = 'pro', rawKey = null } = {}) {
    const apiKey = rawKey || generateApiKey();
    const keyHash = hashSecret(apiKey);
    const keyPrefix = apiKey.slice(0, 16);
    const now = new Date().toISOString();
    const safeCredits = Math.max(0, Math.floor(Number(credits) || 0));

    this.db
      .prepare(
        `INSERT INTO api_keys (key_hash, key_prefix, label, tier, credits, total_used, revoked, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?)`,
      )
      .run(keyHash, keyPrefix, String(label || 'default'), String(tier || 'pro'), safeCredits, now, now);

    return {
      apiKey,
      keyPrefix,
      label: String(label || 'default'),
      tier: String(tier || 'pro'),
      credits: safeCredits,
      createdAt: now,
    };
  }

  lookupApiKey(rawKey) {
    if (!rawKey || !String(rawKey).startsWith('ak_live_')) return null;
    const keyHash = hashSecret(rawKey);
    const row = this.db
      .prepare(
        `SELECT id, key_prefix, label, tier, credits, total_used, revoked, created_at, updated_at, last_used_at
         FROM api_keys WHERE key_hash = ?`,
      )
      .get(keyHash);
    if (!row) return null;
    return {
      id: row.id,
      keyPrefix: row.key_prefix,
      label: row.label,
      tier: row.tier,
      credits: Number(row.credits),
      totalUsed: Number(row.total_used),
      revoked: Boolean(row.revoked),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      lastUsedAt: row.last_used_at,
    };
  }

  addCreditsToApiKey(rawKey, deltaCredits) {
    const keyHash = hashSecret(rawKey);
    const amount = Math.max(0, Math.floor(Number(deltaCredits) || 0));
    const now = new Date().toISOString();
    const result = this.db
      .prepare(
        `UPDATE api_keys
         SET credits = credits + ?, updated_at = ?
         WHERE key_hash = ? AND revoked = 0`,
      )
      .run(amount, now, keyHash);
    if (result.changes === 0) return null;
    return this.lookupApiKey(rawKey);
  }

  deductApiKeyCredits(rawKey, cost = 1) {
    const keyHash = hashSecret(rawKey);
    const amount = Math.max(1, Math.floor(Number(cost) || 1));
    const now = new Date().toISOString();
    const result = this.db
      .prepare(
        `UPDATE api_keys
         SET credits = credits - ?, total_used = total_used + ?, updated_at = ?, last_used_at = ?
         WHERE key_hash = ? AND revoked = 0 AND credits >= ?`,
      )
      .run(amount, amount, now, now, keyHash, amount);
    if (result.changes === 0) {
      return { ok: false, key: this.lookupApiKey(rawKey) };
    }
    return { ok: true, key: this.lookupApiKey(rawKey) };
  }

  listApiKeys() {
    const rows = this.db
      .prepare(
        `SELECT id, key_prefix, label, tier, credits, total_used, revoked, created_at, updated_at, last_used_at
         FROM api_keys ORDER BY id DESC`,
      )
      .all();
    return rows.map((r) => ({
      id: r.id,
      keyPrefix: r.key_prefix,
      label: r.label,
      tier: r.tier,
      credits: Number(r.credits),
      totalUsed: Number(r.total_used),
      revoked: Boolean(r.revoked),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      lastUsedAt: r.last_used_at,
    }));
  }

  revokeApiKey(keyOrPrefix) {
    const target = String(keyOrPrefix || '').trim();
    if (!target) return { revokedCount: 0 };
    const now = new Date().toISOString();
    if (target.length >= 40 && target.startsWith('ak_live_')) {
      const res = this.db
        .prepare(`UPDATE api_keys SET revoked = 1, updated_at = ? WHERE key_hash = ?`)
        .run(now, hashSecret(target));
      return { revokedCount: Number(res.changes) };
    }
    const res = this.db
      .prepare(`UPDATE api_keys SET revoked = 1, updated_at = ? WHERE key_prefix = ?`)
      .run(now, target);
    return { revokedCount: Number(res.changes) };
  }

  // --- Anonymous IP Daily Quota ---

  getIpQuotaStatus(ip, dayUtc = todayUtc()) {
    const cleanIp = String(ip || '127.0.0.1').trim();
    const row = this.db
      .prepare(`SELECT used_count FROM ip_daily_usage WHERE ip = ? AND day_utc = ?`)
      .get(cleanIp, dayUtc);
    const used = row ? Number(row.used_count) : 0;
    return {
      ip: cleanIp,
      dayUtc,
      limit: this.freeDailyLimit,
      used,
      remaining: Math.max(0, this.freeDailyLimit - used),
    };
  }

  consumeIpQuota(ip, cost = 1, dayUtc = todayUtc()) {
    const cleanIp = String(ip || '127.0.0.1').trim();
    const amount = Math.max(1, Math.floor(Number(cost) || 1));
    const status = this.getIpQuotaStatus(cleanIp, dayUtc);
    if (status.used + amount > this.freeDailyLimit) {
      return { ok: false, ...status };
    }
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO ip_daily_usage (ip, day_utc, used_count, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(ip, day_utc) DO UPDATE SET
           used_count = used_count + excluded.used_count,
           updated_at = excluded.updated_at`,
      )
      .run(cleanIp, dayUtc, amount, now);
    const updated = this.getIpQuotaStatus(cleanIp, dayUtc);
    return { ok: true, ...updated };
  }

  // --- Usage Audit Log ---

  recordUsage({
    subjectType,
    subjectId,
    endpoint,
    channel,
    creditsCharged = 0,
    statusCode = 200,
    cacheHit = false,
    target = '',
  }) {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO usage_ledger (subject_type, subject_id, endpoint, channel, credits_charged, status_code, cache_hit, target, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        subjectType,
        subjectId,
        endpoint,
        channel,
        Math.max(0, Number(creditsCharged) || 0),
        Number(statusCode) || 200,
        cacheHit ? 1 : 0,
        String(target || '').slice(0, 240),
        now,
      );
  }

  // --- Redemption Codes & Webhooks ---

  createRedemptionCode({ credits = 50, provider = 'manual', orderId = null, rawCode = null } = {}) {
    const code = rawCode || generateRedemptionCode();
    const codeHash = hashSecret(code);
    const codePrefix = code.slice(0, 10);
    const now = new Date().toISOString();
    const safeCredits = Math.max(1, Math.floor(Number(credits) || 50));

    this.db
      .prepare(
        `INSERT INTO redemption_codes (code_hash, code_prefix, provider, credits, order_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(codeHash, codePrefix, String(provider || 'manual'), safeCredits, orderId, now);

    return {
      code,
      codePrefix,
      provider: String(provider || 'manual'),
      credits: safeCredits,
      orderId,
      createdAt: now,
    };
  }

  redeemCode({ code, existingApiKey = null, label = 'redeemed-key' }) {
    const codeHash = hashSecret(String(code || '').trim());
    const row = this.db
      .prepare(
        `SELECT id, code_prefix, provider, credits, order_id, redeemed_at
         FROM redemption_codes WHERE code_hash = ?`,
      )
      .get(codeHash);

    if (!row) {
      return { ok: false, error: 'INVALID_CODE', message: 'Redemption code not found.' };
    }
    if (row.redeemed_at) {
      return { ok: false, error: 'ALREADY_REDEEMED', message: 'Redemption code has already been used.' };
    }

    const now = new Date().toISOString();
    const credits = Number(row.credits);
    let keyResult;
    let mintedNewKey = false;

    if (existingApiKey) {
      const toppedUp = this.addCreditsToApiKey(existingApiKey, credits);
      if (!toppedUp) {
        return {
          ok: false,
          error: 'INVALID_API_KEY',
          message: 'Provided existingApiKey does not exist or is revoked.',
        };
      }
      keyResult = {
        apiKey: null,
        keyPrefix: toppedUp.keyPrefix,
        credits: toppedUp.credits,
        label: toppedUp.label,
      };
    } else {
      const created = this.createApiKey({
        credits,
        label: `${row.provider}:${label}`,
        tier: 'pro',
      });
      keyResult = {
        apiKey: created.apiKey,
        keyPrefix: created.keyPrefix,
        credits: created.credits,
        label: created.label,
      };
      mintedNewKey = true;
    }

    this.db
      .prepare(
        `UPDATE redemption_codes SET redeemed_by_prefix = ?, redeemed_at = ? WHERE id = ?`,
      )
      .run(keyResult.keyPrefix, now, row.id);

    return {
      ok: true,
      source: 'redemption_code',
      provider: row.provider,
      tier: 'pro',
      creditsGranted: credits,
      mintedNewKey,
      ...keyResult,
    };
  }

  // --- Self-Service One-Time Vouchers (SHA-256 hash-only storage, atomic redemption) ---

  generateVoucherBatch({ count = 1, credits = 500, tier = 'pro', batchId = null, note = '' } = {}) {
    const safeCount = Math.floor(Number(count));
    const safeCredits = Math.floor(Number(credits));
    const safeTier = String(tier || 'pro').trim().toLowerCase();
    if (!Number.isFinite(safeCount) || safeCount < 1 || safeCount > 10000) {
      throw new Error('Voucher count must be an integer between 1 and 10000.');
    }
    if (!Number.isFinite(safeCredits) || safeCredits < 1) {
      throw new Error('Voucher credits must be a positive integer.');
    }
    if (!ALLOWED_VOUCHER_TIERS.has(safeTier)) {
      throw new Error(`Invalid voucher tier "${tier}". Must be "pro" or "max".`);
    }

    const now = new Date().toISOString();
    const resolvedBatchId =
      String(batchId || '').trim() ||
      `batch-${now.slice(0, 10).replace(/-/g, '')}-${crypto.randomBytes(3).toString('hex')}`;
    const safeNote = String(note || '').trim().slice(0, 200);
    const codes = [];

    const insertStmt = this.db.prepare(
      `INSERT INTO vouchers (code_hash, batch_id, tier, credits, status, note, created_at)
       VALUES (?, ?, ?, ?, 'unused', ?, ?)`,
    );

    this.db.exec('BEGIN IMMEDIATE;');
    try {
      for (let i = 0; i < safeCount; i += 1) {
        const plainCode = generateVoucherCode(safeTier);
        const codeHash = hashSecret(normalizeVoucherCode(plainCode));
        insertStmt.run(codeHash, resolvedBatchId, safeTier, safeCredits, safeNote || null, now);
        codes.push(plainCode);
      }
      this.db.exec('COMMIT;');
    } catch (err) {
      try {
        this.db.exec('ROLLBACK;');
      } catch {
        // ignore rollback error
      }
      throw err;
    }

    return {
      batchId: resolvedBatchId,
      tier: safeTier,
      credits: safeCredits,
      note: safeNote,
      count: codes.length,
      createdAt: now,
      codes,
    };
  }

  getVoucherStats() {
    const summaryRow = this.db
      .prepare(
        `SELECT COUNT(*) AS total,
                SUM(CASE WHEN status = 'unused' THEN 1 ELSE 0 END) AS unused,
                SUM(CASE WHEN status = 'redeemed' THEN 1 ELSE 0 END) AS redeemed,
                SUM(CASE WHEN status = 'revoked' THEN 1 ELSE 0 END) AS revoked,
                COALESCE(SUM(CASE WHEN status = 'unused' THEN credits ELSE 0 END), 0) AS unusedCredits,
                COALESCE(SUM(CASE WHEN status = 'redeemed' THEN credits ELSE 0 END), 0) AS redeemedCredits
         FROM vouchers`,
      )
      .get();

    const batchRows = this.db
      .prepare(
        `SELECT batch_id AS batchId,
                tier,
                credits,
                MAX(note) AS note,
                MIN(created_at) AS createdAt,
                COUNT(*) AS total,
                SUM(CASE WHEN status = 'unused' THEN 1 ELSE 0 END) AS unused,
                SUM(CASE WHEN status = 'redeemed' THEN 1 ELSE 0 END) AS redeemed,
                SUM(CASE WHEN status = 'revoked' THEN 1 ELSE 0 END) AS revoked
         FROM vouchers
         GROUP BY batch_id, tier, credits
         ORDER BY createdAt DESC`,
      )
      .all();

    return {
      total: Number(summaryRow?.total || 0),
      unused: Number(summaryRow?.unused || 0),
      redeemed: Number(summaryRow?.redeemed || 0),
      revoked: Number(summaryRow?.revoked || 0),
      unusedCredits: Number(summaryRow?.unusedCredits || 0),
      redeemedCredits: Number(summaryRow?.redeemedCredits || 0),
      batches: batchRows.map((b) => ({
        batchId: b.batchId,
        tier: b.tier,
        credits: Number(b.credits),
        note: b.note || '',
        createdAt: b.createdAt,
        total: Number(b.total || 0),
        unused: Number(b.unused || 0),
        redeemed: Number(b.redeemed || 0),
        revoked: Number(b.revoked || 0),
      })),
    };
  }

  revokeVoucherBatch(batchId) {
    const target = String(batchId || '').trim();
    if (!target) {
      return { batchId: '', revokedCount: 0 };
    }
    const res = this.db
      .prepare(`UPDATE vouchers SET status = 'revoked' WHERE batch_id = ? AND status = 'unused'`)
      .run(target);
    return {
      batchId: target,
      revokedCount: Number(res.changes || 0),
    };
  }

  checkRedeemRateLimit(ip, options = {}) {
    const cleanIp = String(ip || '127.0.0.1').trim();
    const nowMs = Number(options.nowMs ?? Date.now());
    const windowMs = Number(options.windowMs ?? 3600_000);
    const maxFailures = Number(options.maxFailures ?? this.redeemMaxFailuresPerHour);
    const cutoffMs = nowMs - windowMs;

    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt, MIN(created_at_ms) AS oldestMs
         FROM redeem_failures
         WHERE ip = ? AND created_at_ms > ?`,
      )
      .get(cleanIp, cutoffMs);

    const failures = Number(row?.cnt || 0);
    const oldestMs = row?.oldestMs ? Number(row.oldestMs) : nowMs;
    const retryAfterSeconds =
      failures >= maxFailures ? Math.max(1, Math.ceil((oldestMs + windowMs - nowMs) / 1000)) : 0;

    return {
      allowed: failures < maxFailures,
      failures,
      limit: maxFailures,
      remaining: Math.max(0, maxFailures - failures),
      retryAfterSeconds,
    };
  }

  recordRedeemFailure(ip, reason = 'INVALID_CODE', nowMs = Date.now()) {
    const cleanIp = String(ip || '127.0.0.1').trim();
    const cutoffMs = nowMs - 24 * 3600_000;
    this.db.prepare(`DELETE FROM redeem_failures WHERE created_at_ms < ?`).run(cutoffMs);
    this.db
      .prepare(`INSERT INTO redeem_failures (ip, reason, created_at_ms) VALUES (?, ?, ?)`)
      .run(cleanIp, String(reason || 'INVALID_CODE').slice(0, 64), nowMs);
  }

  redeemVoucher({ code, existingApiKey = null, label = 'voucher-redeem' }) {
    const normalizedCode = normalizeVoucherCode(code);
    if (!normalizedCode) {
      return { ok: false, status: 400, error: 'INVALID_CODE', message: 'Voucher code is required.' };
    }
    const codeHash = hashSecret(normalizedCode);
    const now = new Date().toISOString();

    this.db.exec('BEGIN IMMEDIATE;');
    let committed = false;
    try {
      const row = this.db
        .prepare(
          `SELECT id, batch_id, tier, credits, status, redeemed_key_prefix, redeemed_at
           FROM vouchers WHERE code_hash = ?`,
        )
        .get(codeHash);

      if (!row) {
        this.db.exec('ROLLBACK;');
        // Backward compatibility: fall back to legacy redemption_codes table
        const legacy = this.redeemCode({ code, existingApiKey, label });
        if (!legacy.ok) {
          return {
            ...legacy,
            status: legacy.error === 'ALREADY_REDEEMED' ? 409 : 400,
          };
        }
        return legacy;
      }

      if (row.status === 'redeemed') {
        this.db.exec('ROLLBACK;');
        return {
          ok: false,
          status: 409,
          error: 'ALREADY_REDEEMED',
          message: 'This voucher code has already been redeemed.',
        };
      }

      if (row.status === 'revoked') {
        this.db.exec('ROLLBACK;');
        return {
          ok: false,
          status: 410,
          error: 'VOUCHER_REVOKED',
          message: 'This voucher code has been revoked.',
        };
      }

      if (row.status !== 'unused') {
        this.db.exec('ROLLBACK;');
        return {
          ok: false,
          status: 400,
          error: 'INVALID_CODE',
          message: 'Voucher code is not valid for redemption.',
        };
      }

      const credits = Number(row.credits);
      const tier = String(row.tier || 'pro');
      let keyResult;
      let mintedNewKey = false;

      if (existingApiKey) {
        const toppedUp = this.addCreditsToApiKey(existingApiKey, credits);
        if (!toppedUp) {
          this.db.exec('ROLLBACK;');
          return {
            ok: false,
            status: 400,
            error: 'INVALID_API_KEY',
            message: 'Provided existingApiKey does not exist or is revoked.',
          };
        }
        keyResult = {
          apiKey: null,
          keyPrefix: toppedUp.keyPrefix,
          credits: toppedUp.credits,
          label: toppedUp.label,
          tier: toppedUp.tier,
        };
      } else {
        const created = this.createApiKey({
          credits,
          label: `voucher:${row.batch_id}:${String(label || 'web').slice(0, 32)}`,
          tier,
        });
        keyResult = {
          apiKey: created.apiKey,
          keyPrefix: created.keyPrefix,
          credits: created.credits,
          label: created.label,
          tier: created.tier,
        };
        mintedNewKey = true;
      }

      const updateRes = this.db
        .prepare(
          `UPDATE vouchers
           SET status = 'redeemed', redeemed_key_prefix = ?, redeemed_at = ?
           WHERE id = ? AND status = 'unused'`,
        )
        .run(keyResult.keyPrefix, now, row.id);

      if (Number(updateRes.changes) !== 1) {
        this.db.exec('ROLLBACK;');
        return {
          ok: false,
          status: 409,
          error: 'ALREADY_REDEEMED',
          message: 'This voucher code has already been redeemed.',
        };
      }

      this.db.exec('COMMIT;');
      committed = true;

      return {
        ok: true,
        source: 'voucher',
        batchId: row.batch_id,
        tier: keyResult.tier,
        creditsGranted: credits,
        credits: keyResult.credits,
        apiKey: keyResult.apiKey,
        keyPrefix: keyResult.keyPrefix,
        label: keyResult.label,
        mintedNewKey,
        redeemedAt: now,
      };
    } catch (err) {
      if (!committed) {
        try {
          this.db.exec('ROLLBACK;');
        } catch {
          // ignore
        }
      }
      throw err;
    }
  }

  recordWebhookGrant({ eventId, provider, eventType, orderId, credits, label, payload }) {
    const existing = this.db
      .prepare(`SELECT id, credits_granted, issued_key_prefix FROM webhook_events WHERE event_id = ?`)
      .get(eventId);
    if (existing) {
      return {
        ok: true,
        duplicate: true,
        eventId,
        provider,
        orderId,
        creditsGranted: Number(existing.credits_granted),
        keyPrefix: existing.issued_key_prefix,
        apiKey: null,
      };
    }

    const created = this.createApiKey({
      credits,
      label: label || `${provider}-order-${orderId}`,
      tier: 'pro',
    });

    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO webhook_events (event_id, provider, event_type, order_id, credits_granted, issued_key_prefix, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        eventId,
        provider,
        eventType,
        orderId,
        created.credits,
        created.keyPrefix,
        JSON.stringify(payload || {}).slice(0, 8000),
        now,
      );

    return {
      ok: true,
      duplicate: false,
      eventId,
      provider,
      orderId,
      creditsGranted: created.credits,
      keyPrefix: created.keyPrefix,
      apiKey: created.apiKey,
    };
  }

  // --- Grok Module 6 Prewarmed Audits Cache ---

  syncPrewarmedAudits(audits = []) {
    const now = new Date().toISOString();
    const stmt = this.db.prepare(
      `INSERT INTO prewarmed_audits (slug, kind, target, normalized_target, updated_at, payload_json, loaded_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(slug) DO UPDATE SET
         kind = excluded.kind,
         target = excluded.target,
         normalized_target = excluded.normalized_target,
         updated_at = excluded.updated_at,
         payload_json = excluded.payload_json,
         loaded_at = excluded.loaded_at`,
    );

    let synced = 0;
    for (const item of audits) {
      if (!item || !item.slug || !item.kind || !item.target) continue;
      const norm = normalizeTargetKey(item.kind, item.target);
      stmt.run(
        item.slug,
        item.kind,
        item.target,
        norm,
        item.updatedAt || now.slice(0, 10),
        JSON.stringify(item),
        now,
      );
      synced += 1;
    }
    return synced;
  }

  getPrewarmedAudit(kind, rawTarget) {
    const norm = normalizeTargetKey(kind, rawTarget);
    const row = this.db
      .prepare(
        `SELECT slug, kind, target, updated_at, payload_json
         FROM prewarmed_audits
         WHERE kind = ? AND normalized_target = ?
         LIMIT 1`,
      )
      .get(kind, norm);
    if (!row) return null;
    try {
      return JSON.parse(row.payload_json);
    } catch {
      return null;
    }
  }

  listPrewarmedAudits() {
    const rows = this.db
      .prepare(
        `SELECT slug, kind, target, updated_at, payload_json
         FROM prewarmed_audits ORDER BY slug ASC`,
      )
      .all();
    return rows
      .map((r) => {
        try {
          return JSON.parse(r.payload_json);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  }

  // --- Aggregate Stats ---

  getStats() {
    const keyRow = this.db
      .prepare(
        `SELECT COUNT(*) as totalKeys,
                SUM(CASE WHEN revoked = 0 THEN 1 ELSE 0 END) as activeKeys,
                COALESCE(SUM(CASE WHEN revoked = 0 THEN credits ELSE 0 END), 0) as remainingCredits,
                COALESCE(SUM(total_used), 0) as totalCreditsUsed
         FROM api_keys`,
      )
      .get();
    const usageRow = this.db
      .prepare(
        `SELECT COUNT(*) as totalRequests,
                SUM(CASE WHEN cache_hit = 1 THEN 1 ELSE 0 END) as cacheHits,
                SUM(CASE WHEN channel = 'rapidapi' THEN 1 ELSE 0 END) as rapidApiRequests,
                SUM(CASE WHEN channel = 'mcp' THEN 1 ELSE 0 END) as mcpRequests
         FROM usage_ledger`,
      )
      .get();
    const prewarmRow = this.db
      .prepare(`SELECT COUNT(*) as prewarmedCount FROM prewarmed_audits`)
      .get();

    return {
      totalKeys: Number(keyRow?.totalKeys || 0),
      activeKeys: Number(keyRow?.activeKeys || 0),
      remainingCredits: Number(keyRow?.remainingCredits || 0),
      totalCreditsUsed: Number(keyRow?.totalCreditsUsed || 0),
      totalRequests: Number(usageRow?.totalRequests || 0),
      cacheHits: Number(usageRow?.cacheHits || 0),
      rapidApiRequests: Number(usageRow?.rapidApiRequests || 0),
      mcpRequests: Number(usageRow?.mcpRequests || 0),
      prewarmedCount: Number(prewarmRow?.prewarmedCount || 0),
      freeDailyLimit: this.freeDailyLimit,
      dbPath: this.dbPath,
    };
  }
}
