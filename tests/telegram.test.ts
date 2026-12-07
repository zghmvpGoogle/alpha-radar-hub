import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  escapeHtmlAttr,
  escapeTelegramHtml,
  formatRadarTelegramMessages,
  publishRadarToTelegram,
} from '../scripts/publish-telegram.mjs';

const mockMonetization = {
  utmSource: 'alpha-radar-hub',
  providers: {
    runpod: {
      id: 'runpod',
      name: 'RunPod',
      category: 'gpu',
      officialUrl: 'https://www.runpod.io/console/gpu-cloud',
      affiliateUrl: 'https://runpod.io/partner/alpha',
      referralParam: 'ref=radar88',
    },
    openrouter: {
      id: 'openrouter',
      name: 'OpenRouter',
      category: 'llm',
      officialUrl: 'https://openrouter.ai/models',
      affiliateUrl: '',
      referralParam: '',
    },
  },
};

function makeSampleIssue(entryCount = 4) {
  const entries = Array.from({ length: entryCount }, (_, i) => ({
    id: `gh-sample-${i + 1}`,
    kind: i % 2 === 0 ? 'github-alpha' : 'show-hn-tool',
    title: `org/repo-${i + 1} <Fast & Safe> Engine #${i + 1}`,
    sourceUrl: `https://github.com/org/repo-${i + 1}?tab=readme&ref=1`,
    verifiedStats: {
      primaryValue: 500 + i * 100,
      primaryUnit: 'stars',
      secondaryValue: 120.5,
      secondaryUnit: 'stars/day',
      label: `★ ${500 + i * 100} · 120.5/day`,
    },
    wrapperRiskScore: i === entryCount - 1 ? 9 : 2,
    verdictTag: i === entryCount - 1 ? 'wrapper-warning' : 'hardcore-alpha',
    oneLinePitch: `项目 #${i + 1} 使用 Rust & C++ 实现低延迟推理，对比 A < B > C 表现显著提升。`,
    codeAuditNotes: `审计记录 #${i + 1}：顶层包含 Cargo.toml、src/、tests/ 与 .github/ CI，无空壳特征；同时验证了 <script> & "quote" 转义安全性，确保推送 HTML 绝对合法。`.repeat(
      2,
    ),
    monetizationHook:
      i % 2 === 0
        ? {
            providerId: 'runpod',
            ctaText: '在 RunPod 部署测试 <GPU>',
            reason: '按小时按需验证性能表现。',
          }
        : {
            providerId: 'openrouter',
            ctaText: '通过 OpenRouter 接入模型',
            reason: '免多平台鉴权统一路由。',
          },
    tags: ['Rust', 'AI-Infra'],
  }));

  return {
    date: '2026-12-07',
    dailySummary: '今日精选 A & B < C 多个早期开源硬核项目，附带完整顶层代码目录审计结果。',
    entries,
  };
}

function assertBalancedHtmlTags(html: string) {
  for (const tag of ['b', 'i', 'code', 'a']) {
    const opens = (html.match(new RegExp(`<${tag}(?:\\s|>)`, 'g')) || []).length;
    const closes = (html.match(new RegExp(`</${tag}>`, 'g')) || []).length;
    expect(opens).toBe(closes);
  }
}

describe('Telegram HTML escaping and chunk splitting', () => {
  it('strictly escapes &, <, > in text and quotes in attributes', () => {
    expect(escapeTelegramHtml('A & B <script>alert(1)</script> > 0')).toBe(
      'A &amp; B &lt;script&gt;alert(1)&lt;/script&gt; &gt; 0',
    );
    expect(escapeHtmlAttr('https://example.com/?a=1&b="2"')).toBe(
      'https://example.com/?a=1&amp;b=&quot;2&quot;',
    );
  });

  it('escapes special characters and applies buildOutboundUrl monetization links in rendered chunks', () => {
    const issue = makeSampleIssue(2);
    const chunks = formatRadarTelegramMessages(issue, mockMonetization, { maxLength: 4000 });
    expect(chunks.length).toBe(1);
    const msg = chunks[0];
    expect(msg).not.toContain('<script>');
    expect(msg).toContain('&lt;Fast &amp; Safe&gt;');
    expect(msg).toContain('&lt;GPU&gt;');
    // RunPod has affiliateUrl + referralParam -> utm_source appended and & escaped in href
    expect(msg).toContain(
      'href="https://runpod.io/partner/alpha?ref=radar88&amp;utm_source=alpha-radar-hub"',
    );
    // OpenRouter has empty affiliateUrl/referralParam -> clean official URL
    expect(msg).toContain('href="https://openrouter.ai/models"');
    // Archive & RSS backlinks present
    expect(msg).toContain('https://zghmvpgoogle.github.io/alpha-radar-hub/radar/');
    expect(msg).toContain('https://zghmvpgoogle.github.io/alpha-radar-hub/radar/rss.xml');
    assertBalancedHtmlTags(msg);
  });

  it('splits long multi-entry radar issues cleanly along entry boundaries under 4000 chars', () => {
    const largeIssue = makeSampleIssue(16);
    const chunks = formatRadarTelegramMessages(largeIssue, mockMonetization, { maxLength: 4000 });
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(4000);
      assertBalancedHtmlTags(chunk);
    }
    const combined = chunks.join('\n');
    expect(combined).toContain('org/repo-1 ');
    expect(combined).toContain('org/repo-16 ');
  });
});

describe('Telegram publisher dry-run, graceful skip, and dedup send', () => {
  it('supports --dry-run without making any HTTP request', async () => {
    const fetchMock = vi.fn();
    const logs: string[] = [];
    const res = await publishRadarToTelegram({
      dryRun: true,
      issue: makeSampleIssue(3),
      botToken: 'dummy-token',
      chatId: '@dummy_channel',
      fetchImpl: fetchMock,
      logger: { log: (m: string) => logs.push(m) },
    });
    expect(res.status).toBe('dry-run');
    expect(res.messages.length).toBeGreaterThanOrEqual(1);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(logs.some((l) => l.includes('DRY-RUN'))).toBe(true);
  });

  it('gracefully skips without error when TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID is missing', async () => {
    const fetchMock = vi.fn();
    const logs: string[] = [];
    const res = await publishRadarToTelegram({
      dryRun: false,
      issue: makeSampleIssue(2),
      botToken: '',
      chatId: '',
      fetchImpl: fetchMock,
      logger: { log: (m: string) => logs.push(m) },
    });
    expect(res.status).toBe('skipped');
    expect(res.reason).toBe('missing_credentials');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(logs.some((l) => l.includes('TELEGRAM_BOT_TOKEN'))).toBe(true);
  });

  it('posts to official Bot API when configured and deduplicates same-day retries via stateFile', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arh-tg-test-'));
    const stateFile = path.join(tmpDir, 'telegram-state.json');
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, result: { message_id: 42 } }),
    });

    try {
      const first = await publishRadarToTelegram({
        dryRun: false,
        issue: makeSampleIssue(2),
        botToken: '12345:ABC-TEST-TOKEN',
        chatId: '-1001234567890',
        stateFile,
        fetchImpl: fetchMock,
        logger: { log: () => {} },
      });
      expect(first.status).toBe('sent');
      expect(first.sentCount).toBe(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [calledUrl, calledInit] = fetchMock.mock.calls[0];
      expect(calledUrl).toBe('https://api.telegram.org/bot12345:ABC-TEST-TOKEN/sendMessage');
      const sentBody = JSON.parse(calledInit.body);
      expect(sentBody.chat_id).toBe('-1001234567890');
      expect(sentBody.parse_mode).toBe('HTML');

      // Second run on the same date must skip cleanly
      const second = await publishRadarToTelegram({
        dryRun: false,
        issue: makeSampleIssue(2),
        botToken: '12345:ABC-TEST-TOKEN',
        chatId: '-1001234567890',
        stateFile,
        fetchImpl: fetchMock,
        logger: { log: () => {} },
      });
      expect(second.status).toBe('skipped');
      expect(second.reason).toBe('already_published');
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
