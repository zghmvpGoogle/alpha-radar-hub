#!/usr/bin/env node
/**
 * Official zero-risk Telegram Bot API publisher (`pnpm run publish:telegram`).
 *
 * - Calls official `https://api.telegram.org/bot<TOKEN>/sendMessage` (`parse_mode: 'HTML'`).
 * - Strictly escapes HTML special characters (`&`, `<`, `>`).
 * - Automatically splits long messages along entry boundaries (<= 4000 chars per chunk)
 *   so no HTML tag or entry is ever torn mid-message.
 * - Routes monetization links through the exact `config/monetization.json` outbound URL rules.
 * - Supports `--dry-run`, `--date YYYY-MM-DD`, and `--state-file <path>` (same-day dedup).
 * - Gracefully skips with exit code 0 when `TELEGRAM_BOT_TOKEN` or `TELEGRAM_CHAT_ID` is unset.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

export const TELEGRAM_MAX_MESSAGE_LENGTH = 4000;
export const DEFAULT_ARCHIVE_URL = 'https://zghmvpgoogle.github.io/alpha-radar-hub/radar/';
export const DEFAULT_RSS_URL = 'https://zghmvpgoogle.github.io/alpha-radar-hub/radar/rss.xml';

const VERDICT_DISPLAY = {
  'hardcore-alpha': '🔥 硬核黑马',
  'practical-tool': '🛠 实用利器',
  'watch-only': '👀 观望观察',
  'wrapper-warning': '⚠️ 套壳排雷',
};

const KIND_DISPLAY = {
  'github-alpha': 'GitHub 早期黑马',
  'show-hn-tool': 'Show HN 新工具',
  'deal-alert': '限免优惠',
};

const PROVIDER_ALIASES = {
  lambda: 'lambdalabs',
  'lambda-labs': 'lambdalabs',
  'lambda labs': 'lambdalabs',
  vast: 'vastai',
  'vast.ai': 'vastai',
  'vast-ai': 'vastai',
  'runpod.io': 'runpod',
  together_ai: 'together',
  'together-ai': 'together',
  togetherai: 'together',
  fireworks_ai: 'fireworks',
  'fireworks-ai': 'fireworks',
  fireworksai: 'fireworks',
  gemini: 'google',
  vertex_ai: 'google',
  'google-cloud': 'gcp',
  datacrunch: 'verda',
  'digital-ocean': 'digitalocean',
  'tensor-dock': 'tensordock',
};

export function escapeTelegramHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function escapeHtmlAttr(url) {
  return escapeTelegramHtml(url).replace(/"/g, '&quot;');
}

export function buildOutboundUrl(providerId, fallbackUrl, config) {
  const key = String(providerId || '').trim().toLowerCase();
  const normalized = PROVIDER_ALIASES[key] ?? key;
  const provider = config?.providers?.[normalized];
  const cleanFallback = String(fallbackUrl || '').trim();
  const officialBase = cleanFallback || provider?.officialUrl?.trim() || '';

  if (!provider) {
    return officialBase;
  }

  const affiliateUrl = String(provider.affiliateUrl || '').trim();
  const referralParam = String(provider.referralParam || '').trim();

  if (!affiliateUrl && !referralParam) {
    return cleanFallback || provider.officialUrl?.trim() || '';
  }

  const baseTarget = affiliateUrl || cleanFallback || provider.officialUrl?.trim() || '';
  if (!baseTarget) return '';

  let parsed;
  try {
    parsed = new URL(baseTarget);
  } catch {
    return baseTarget;
  }

  if (referralParam) {
    const cleanedParam = referralParam.replace(/^[?&]+/, '');
    const extraParams = new URLSearchParams(cleanedParam);
    for (const [k, v] of extraParams.entries()) {
      if (k && !parsed.searchParams.has(k)) {
        parsed.searchParams.set(k, v);
      }
    }
  }

  const utmSource = String(config?.utmSource || 'alpha-radar-hub').trim();
  if (utmSource && !parsed.searchParams.has('utm_source')) {
    parsed.searchParams.set('utm_source', utmSource);
  }

  return parsed.toString();
}

export function formatRadarEntryHtml(entry, index, monetizationConfig, truncateBudget = null) {
  const verdictText = VERDICT_DISPLAY[entry.verdictTag] || entry.verdictTag;
  const kindText = KIND_DISPLAY[entry.kind] || entry.kind;

  let pitch = String(entry.oneLinePitch || '');
  let audit = String(entry.codeAuditNotes || '');
  if (truncateBudget && truncateBudget > 0) {
    pitch = pitch.length > Math.floor(truncateBudget * 0.4)
      ? `${pitch.slice(0, Math.max(40, Math.floor(truncateBudget * 0.4) - 1))}…`
      : pitch;
    audit = audit.length > Math.floor(truncateBudget * 0.5)
      ? `${audit.slice(0, Math.max(60, Math.floor(truncateBudget * 0.5) - 1))}…`
      : audit;
  }

  const lines = [
    `<b>${index + 1}. <a href="${escapeHtmlAttr(entry.sourceUrl)}">${escapeTelegramHtml(entry.title)}</a></b>`,
    `${escapeTelegramHtml(verdictText)} · ${escapeTelegramHtml(kindText)} · 防套壳指数 <code>${entry.wrapperRiskScore}/10</code> · <code>${escapeTelegramHtml(entry.verifiedStats?.label || '')}</code>`,
    `💡 ${escapeTelegramHtml(pitch)}`,
    `🔍 <i>代码审计：</i>${escapeTelegramHtml(audit)}`,
  ];

  if (entry.monetizationHook?.providerId) {
    const providerCfg = monetizationConfig?.providers?.[entry.monetizationHook.providerId];
    const outbound = buildOutboundUrl(
      entry.monetizationHook.providerId,
      providerCfg?.officialUrl || '',
      monetizationConfig,
    );
    if (outbound) {
      lines.push(
        `⚡ <a href="${escapeHtmlAttr(outbound)}">${escapeTelegramHtml(entry.monetizationHook.ctaText)}</a>`,
      );
    }
  }

  return lines.join('\n');
}

export function formatRadarTelegramMessages(issue, monetizationConfig, options = {}) {
  const maxLength = options.maxLength ?? TELEGRAM_MAX_MESSAGE_LENGTH;
  const archiveUrl = options.archiveUrl ?? DEFAULT_ARCHIVE_URL;
  const rssUrl = options.rssUrl ?? DEFAULT_RSS_URL;

  const firstHeader = [
    `📡 <b>Alpha Radar Hub · 开源黑马与限免工具雷达（${escapeTelegramHtml(issue.date)}）</b>`,
    `${escapeTelegramHtml(issue.dailySummary)}`,
  ].join('\n\n');

  const footer = [
    `🌐 <a href="${escapeHtmlAttr(archiveUrl)}">打开完整交互归档与筛选页</a> · 📰 <a href="${escapeHtmlAttr(rssUrl)}">RSS 2.0 订阅</a>`,
  ].join('\n');

  const continuationHeader = (partNum) =>
    `📡 <b>Alpha Radar Hub · 开源雷达（${escapeTelegramHtml(issue.date)} · 续 ${partNum}）</b>`;

  const entries = Array.isArray(issue.entries) ? issue.entries : [];
  if (entries.length === 0) {
    return [`${firstHeader}\n\n${footer}`.slice(0, maxLength)];
  }

  const entryBlocks = entries.map((entry, idx) => {
    let block = formatRadarEntryHtml(entry, idx, monetizationConfig);
    const maxSingleEntryBudget = Math.max(200, maxLength - continuationHeader(99).length - footer.length - 16);
    if (block.length > maxSingleEntryBudget) {
      block = formatRadarEntryHtml(entry, idx, monetizationConfig, maxSingleEntryBudget - 260);
    }
    return block;
  });

  const chunks = [];
  let partNum = 1;
  let current = firstHeader;

  for (let i = 0; i < entryBlocks.length; i++) {
    const block = entryBlocks[i];
    const isLast = i === entryBlocks.length - 1;
    const footerReserve = isLast ? footer.length + 2 : 0;
    const candidate = `${current}\n\n${block}`;

    if (candidate.length + footerReserve <= maxLength) {
      current = candidate;
    } else {
      // Flush current chunk only if it already contains at least one entry (or header alone is too tight)
      if (current !== firstHeader && current !== continuationHeader(partNum)) {
        chunks.push(current);
        partNum += 1;
        current = `${continuationHeader(partNum)}\n\n${block}`;
      } else {
        // First header + first entry + footer exceeded maxLength -> keep entry on part 1 and let footer spill if needed
        current = candidate;
      }
    }
  }

  if (current.length + footer.length + 2 <= maxLength) {
    chunks.push(`${current}\n\n${footer}`);
  } else {
    chunks.push(current);
    chunks.push(`${continuationHeader(partNum + 1)}\n\n${footer}`);
  }

  return chunks;
}

export function loadRadarIssueByDate(rootDir = ROOT_DIR, requestedDate = null) {
  const radarDir = path.join(rootDir, 'data', 'curated', 'radar');
  if (!fs.existsSync(radarDir)) {
    throw new Error(`Missing radar archive directory: ${radarDir}`);
  }
  const files = fs
    .readdirSync(radarDir)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
    .sort()
    .reverse();

  if (files.length === 0) {
    throw new Error(`No curated radar JSON issues found under ${radarDir}`);
  }

  let targetFile = files[0];
  if (requestedDate) {
    const expected = `${requestedDate}.json`;
    if (!files.includes(expected)) {
      throw new Error(`Requested radar date "${requestedDate}" not found in ${radarDir}`);
    }
    targetFile = expected;
  }

  const issue = JSON.parse(fs.readFileSync(path.join(radarDir, targetFile), 'utf8'));
  return issue;
}

export function parseCliArgs(argv = process.argv.slice(2)) {
  const opts = {
    dryRun: false,
    date: null,
    stateFile: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--date' && argv[i + 1]) {
      opts.date = argv[++i];
    } else if (arg.startsWith('--date=')) {
      opts.date = arg.slice('--date='.length);
    } else if (arg === '--state-file' && argv[i + 1]) {
      opts.stateFile = argv[++i];
    } else if (arg.startsWith('--state-file=')) {
      opts.stateFile = arg.slice('--state-file='.length);
    }
  }
  return opts;
}

export async function publishRadarToTelegram(options = {}) {
  const rootDir = options.rootDir ?? ROOT_DIR;
  const dryRun = Boolean(options.dryRun);
  const requestedDate = options.date ?? null;
  const stateFile = options.stateFile ?? null;
  const botToken = String(options.botToken ?? process.env.TELEGRAM_BOT_TOKEN ?? '').trim();
  const chatId = String(options.chatId ?? process.env.TELEGRAM_CHAT_ID ?? '').trim();
  const fetchImpl = options.fetchImpl ?? fetch;
  const maxLength = options.maxLength ?? TELEGRAM_MAX_MESSAGE_LENGTH;
  const logger = options.logger ?? console;

  const monetizationPath = path.join(rootDir, 'config', 'monetization.json');
  const monetizationConfig = fs.existsSync(monetizationPath)
    ? JSON.parse(fs.readFileSync(monetizationPath, 'utf8'))
    : { utmSource: 'alpha-radar-hub', providers: {} };

  const issue = options.issue ?? loadRadarIssueByDate(rootDir, requestedDate);
  const messages = formatRadarTelegramMessages(issue, monetizationConfig, {
    maxLength,
    archiveUrl: options.archiveUrl ?? DEFAULT_ARCHIVE_URL,
    rssUrl: options.rssUrl ?? DEFAULT_RSS_URL,
  });

  for (let i = 0; i < messages.length; i++) {
    if (messages[i].length > maxLength) {
      throw new Error(
        `Rendered Telegram chunk #${i + 1} length ${messages[i].length} exceeds limit ${maxLength}`,
      );
    }
  }

  if (dryRun) {
    logger.log(
      `[publish:telegram] DRY-RUN 成功：期号 ${issue.date} 共渲染 ${messages.length} 条 HTML 报文（未发起任何网络请求）。`,
    );
    messages.forEach((msg, idx) => {
      logger.log(
        `\n--- Telegram Chunk ${idx + 1}/${messages.length} (${msg.length}/${maxLength} chars) ---\n${msg}\n`,
      );
    });
    return { status: 'dry-run', date: issue.date, messages, sentCount: 0 };
  }

  if (!botToken || !chatId) {
    logger.log(
      '[publish:telegram] 未检测到 TELEGRAM_BOT_TOKEN 或 TELEGRAM_CHAT_ID 环境变量，已安全跳过 Telegram 推送（退出码 0，不影响构建部署）。',
    );
    return {
      status: 'skipped',
      reason: 'missing_credentials',
      date: issue.date,
      messages,
      sentCount: 0,
    };
  }

  if (stateFile && fs.existsSync(stateFile)) {
    try {
      const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      if (state?.lastPublishedDate === issue.date) {
        logger.log(
          `[publish:telegram] 期号 ${issue.date} 已于 ${state.publishedAt || '此前'} 推送过，已触发去重保护跳过重复发送。`,
        );
        return {
          status: 'skipped',
          reason: 'already_published',
          date: issue.date,
          messages,
          sentCount: 0,
        };
      }
    } catch {
      // Malformed state file should not block legitimate publishing
    }
  }

  const endpoint = `https://api.telegram.org/bot${botToken}/sendMessage`;
  let sentCount = 0;

  for (let i = 0; i < messages.length; i++) {
    const res = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text: messages[i],
        parse_mode: 'HTML',
        disable_web_page_preview: true,
      }),
      signal: AbortSignal.timeout(15000),
    });

    const payload = await res.json().catch(() => ({}));
    if (!res.ok || payload?.ok === false) {
      throw new Error(
        `Telegram API error on chunk ${i + 1}/${messages.length}: HTTP ${res.status} ${payload?.description || ''}`.trim(),
      );
    }
    sentCount += 1;
  }

  if (stateFile) {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(
      stateFile,
      JSON.stringify(
        {
          lastPublishedDate: issue.date,
          publishedAt: new Date().toISOString(),
          chunksSent: sentCount,
        },
        null,
        2,
      ) + '\n',
      'utf8',
    );
  }

  logger.log(
    `[publish:telegram] 推送成功：期号 ${issue.date} 已通过 Telegram 官方 Bot API 发送 ${sentCount} 条消息。`,
  );
  return { status: 'sent', date: issue.date, messages, sentCount };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const cli = parseCliArgs(process.argv.slice(2));
  publishRadarToTelegram(cli).catch((err) => {
    console.error(`[publish:telegram] Fatal error: ${err.message}`);
    process.exit(1);
  });
}
