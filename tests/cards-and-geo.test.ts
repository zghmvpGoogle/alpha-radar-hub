import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildCardDeckCandidates,
  loadExistingCardDecks,
} from '../scripts/prepare-grok-cards.mjs';
import {
  buildDevtoArticlePayload,
  publishToDevto,
  validateDevtoMarkdown,
} from '../scripts/publish-devto.mjs';
import { classifySocialPlatformState } from '../scripts/ego-stage-social.mjs';
import {
  runValidation,
  validateCardDeck,
} from '../scripts/validate-curated.mjs';
import { getApifyActorUrl, getDistributionChannels, getMonetizationConfig } from '../src/lib/monetization';
import {
  buildCanonicalUrl,
  buildGlobalJsonLd,
  buildLlmsFullTxtContent,
  buildLlmsTxtContent,
  buildSitemapXml,
  normalizeSeoDescription,
  normalizeSeoTitle,
} from '../src/lib/seo';

const ROOT = process.cwd();
const prodMonetization = getMonetizationConfig();

function makeValidCardDeck() {
  return {
    slug: 'sample-visual-card-deck',
    date: '2026-12-07',
    title: 'DeepSeek V3 与 GPT-4o API 月账单 3:4 视觉对比套卡',
    subtitle: '基于公开定价快照，5 张 3:4 卡片拆解日均 1 万次请求的真实月账单与分层路由方案。',
    theme: 'cyber-emerald',
    sourceRefs: {
      comparisonSlugs: ['deepseek-vs-openai-gpt4o-api-cost'],
      radarIds: [],
    },
    slides: [
      {
        slideNumber: 1,
        kind: 'cover',
        kicker: 'ALPHA RADAR · API BILL',
        headline: '日均 1 万次请求月账单相差 93.69%',
        bullets: [
          'DeepSeek V3 月账单约 $154.98，GPT-4o 同流量高达 $2,456.25',
          '输出单价相差 23.8 倍，是拉开账单差距的核心杠杆',
        ],
        footerNote: 'BerriAI/litellm 官方快照',
      },
      {
        slideNumber: 2,
        kind: 'metric-battle',
        kicker: 'SLIDE 02 · 定价对撞',
        headline: '输入输出与缓存读取官方单价对比',
        metricRows: [
          {
            label: '输入单价',
            leftValue: '$0.28 / 1M',
            rightValue: '$2.50 / 1M',
            highlight: '便宜 88.8%',
          },
          {
            label: '输出单价',
            leftValue: '$0.42 / 1M',
            rightValue: '$10.00 / 1M',
            highlight: '便宜 95.8%',
          },
        ],
        footerNote: 'zghmvpgoogle.github.io/alpha-radar-hub/llm/',
      },
      {
        slideNumber: 3,
        kind: 'audit-breakdown',
        kicker: 'SLIDE 03 · 架构建议',
        headline: '80/20 混合路由同时保住毛利与多模态能力',
        bullets: [
          '80% 常规文本、RAG 与代码流量默认走 DeepSeek V3 稳住毛利率',
          '20% 原生视觉与企业级 SLA 任务回退 GPT-4o 保证稳定性',
        ],
        footerNote: '生产路由清单',
      },
      {
        slideNumber: 4,
        kind: 'verdict-cta',
        kicker: 'SLIDE 04 · 立即复算',
        headline: '打开交互计算器输入真实流量立刻测算',
        bullets: [
          '支持自定义日请求量、输入输出比例与 Prompt Cache 命中率',
          '所有公式开源透明，100% 锁定官方快照数字',
        ],
        footerNote: 'Alpha Radar Hub',
      },
    ],
    monetizationProviderId: 'deepseek',
    socialCopy: {
      xiaohongshuTitle: 'API月账单差93%实测拆解',
      xiaohongshuBody:
        '根据 BerriAI/litellm 最新公开快照实测：同样日均 1 万次请求（1500 入 / 500 出，30% 缓存命中），DeepSeek V3 月账单仅 $154.98，而 GPT-4o 高达 $2,456.25，单月净省 $2,301.27！推荐收藏这套 3:4 卡片。',
      wechatMarkdown:
        '## DeepSeek V3 vs GPT-4o 月账单实测拆解\n\n基于 BerriAI/litellm 官方公开定价快照，在日均 10,000 次请求（1500 输入 / 500 输出 Token、30% Prompt Cache 命中）下，DeepSeek V3 月花费约 $154.98，较 GPT-4o 的 $2,456.25 节省 93.69%。',
      xThread: [
        '1/ Same 10,000 daily LLM requests: DeepSeek V3 costs $154.98/mo vs GPT-4o at $2,456.25/mo (93.69% gap).',
        '2/ Output token pricing ($0.42 vs $10.00 per 1M tokens) is a 23.8x multiplier that dominates production bills.',
        '3/ Use 80/20 hybrid routing: text & RAG on DeepSeek V3, multimodal fallbacks on GPT-4o. Live tool: https://zghmvpgoogle.github.io/alpha-radar-hub/llm/',
      ],
      devtoMarkdown:
        '## DeepSeek V3 vs OpenAI GPT-4o: Verified Monthly API Bill Breakdown\n\nUsing deterministic pricing snapshots from BerriAI/litellm, we modeled 10,000 daily requests (1,500 input / 500 output tokens with 30% prompt cache hit rate). DeepSeek V3 totals $154.98/mo versus $2,456.25/mo on GPT-4o—a $2,301.27 monthly savings (93.69%).',
    },
  };
}

describe('3:4 Visual Card Deck Zod validation & anti-injection guardrails', () => {
  it('accepts a valid 3:4 card deck and validates all production decks cleanly', () => {
    const errors = validateCardDeck(
      makeValidCardDeck(),
      'sample-visual-card-deck',
      prodMonetization,
    );
    expect(errors).toEqual([]);

    const repoCheck = runValidation(ROOT);
    expect(repoCheck.errors).toEqual([]);
    expect(repoCheck.checkedFiles).toBeGreaterThanOrEqual(17);
  });

  it('rejects xiaohongshuTitle > 20 chars, xThread > 270 chars, and invalid providerId', () => {
    const doc = makeValidCardDeck();
    doc.socialCopy.xiaohongshuTitle = '这是一个故意超过二十个字符上限的小红书超长标题测试文案';
    doc.socialCopy.xThread[0] = 'x'.repeat(275);
    doc.monetizationProviderId = 'non-existent-provider';

    const errors = validateCardDeck(doc, 'sample-visual-card-deck', prodMonetization);
    expect(errors.some((e) => e.includes('xiaohongshuTitle'))).toBe(true);
    expect(errors.some((e) => e.includes('xThread'))).toBe(true);
  });

  it('rejects unknown monetizationProviderId when schema otherwise passes', () => {
    const doc = makeValidCardDeck();
    doc.monetizationProviderId = 'fake-cloud-provider';
    const errors = validateCardDeck(doc, 'sample-visual-card-deck', prodMonetization);
    expect(errors.some((e) => e.includes('does not exist in config/monetization.json'))).toBe(true);
  });

  it('rejects <script>, javascript:, and TODO/placeholder text anywhere in card decks', () => {
    const xssDoc = makeValidCardDeck();
    xssDoc.slides[0].bullets[0] = '正常文案但混入 <script>alert(1)</script> 注入测试';
    xssDoc.socialCopy.devtoMarkdown += '\n\n[click](javascript:alert(1))';
    const xssErrors = validateCardDeck(xssDoc, 'sample-visual-card-deck', prodMonetization);
    expect(xssErrors.some((e) => e.includes('<script>'))).toBe(true);
    expect(xssErrors.some((e) => e.includes('javascript:'))).toBe(true);

    const todoDoc = makeValidCardDeck();
    todoDoc.slides[2].footerNote = 'TODO 待补充数据源';
    const todoErrors = validateCardDeck(todoDoc, 'sample-visual-card-deck', prodMonetization);
    expect(todoErrors.some((e) => e.includes('forbidden placeholder'))).toBe(true);
  });

  it('rejects non-sequential slide numbers and slides lacking both bullets and metricRows', () => {
    const badSeq = makeValidCardDeck();
    badSeq.slides[1].slideNumber = 4;
    const seqErrors = validateCardDeck(badSeq, 'sample-visual-card-deck', prodMonetization);
    expect(seqErrors.some((e) => e.includes('must be sequential'))).toBe(true);

    const emptySlide = makeValidCardDeck();
    delete emptySlide.slides[0].bullets;
    const emptyErrors = validateCardDeck(emptySlide, 'sample-visual-card-deck', prodMonetization);
    expect(emptyErrors.some((e) => e.includes('bullets') || e.includes('metricRows'))).toBe(true);
  });

  it('loads existing card decks and builds deduplicated work-order candidates', () => {
    const existing = loadExistingCardDecks(path.join(ROOT, 'data', 'curated', 'cards'));
    expect(existing.size).toBeGreaterThanOrEqual(2);
    expect(existing.has('deepseek-v3-vs-gpt4o-api-bill-cards')).toBe(true);
    expect(existing.has('rtx4090-vs-a100-and-rust-alpha-cards')).toBe(true);

    const candidates = buildCardDeckCandidates({
      comparisons: [
        {
          slug: 'demo-cmp',
          title: 'Demo Comparison Guide Title',
          updatedAt: '2026-12-07',
          verifiedMetrics: [],
          primaryProviders: ['runpod'],
          comparisonTable: { rows: [] },
        },
      ],
      latestRadar: { date: '2026-12-07', entries: [] },
      gpuSnapshot: { summaryByGpu: [] },
      llmSnapshot: { models: [] },
    });
    expect(candidates.some((c) => c.deckSlug === 'demo-cmp-cards')).toBe(true);
  });
});

describe('Dev.to publisher & Ego Lite social stager safety', () => {
  it('validates Dev.to markdown and builds canonical payload in --dry-run mode', async () => {
    const deck = makeValidCardDeck();
    const mdCheck = validateDevtoMarkdown(deck.socialCopy.devtoMarkdown);
    expect(mdCheck.ok).toBe(true);

    const payload = buildDevtoArticlePayload(deck, { published: false });
    expect(payload.article.canonical_url).toBe(
      'https://zghmvpgoogle.github.io/alpha-radar-hub/cards/sample-visual-card-deck/',
    );
    expect(payload.article.body_markdown).toContain('https://zghmvpgoogle.github.io/alpha-radar-hub');
    expect(payload.article.tags.length).toBeGreaterThanOrEqual(2);
    expect(payload.article.tags.length).toBeLessThanOrEqual(4);

    const dryResult = await publishToDevto(deck, { dryRun: true, apiKey: '' });
    expect(dryResult.status).toBe('dry-run');
    expect(dryResult.skipped).toBe(false);
  });

  it('gracefully skips Dev.to remote publish without throwing when DEVTO_API_KEY is missing', async () => {
    const deck = makeValidCardDeck();
    const skipResult = await publishToDevto(deck, { dryRun: false, apiKey: '' });
    expect(skipResult.status).toBe('skipped-no-api-key');
    expect(skipResult.skipped).toBe(true);
  });

  it('classifies social creator login gates and CAPTCHA challenges safely', () => {
    const captchaState = classifySocialPlatformState('xiaohongshu', {
      url: 'https://creator.xiaohongshu.com/login',
      title: '小红书创作服务平台 - 安全验证',
      bodySnippet: '请完成滑块安全验证后继续登录',
      hasCaptchaDom: true,
      hasLoginForm: true,
      hasEditorDom: false,
    });
    expect(captchaState.hasCaptcha).toBe(true);
    expect(captchaState.isLoggedIn).toBe(false);

    const readyState = classifySocialPlatformState('xiaohongshu', {
      url: 'https://creator.xiaohongshu.com/publish/publish',
      title: '发布笔记 - 小红书创作服务平台',
      bodySnippet: '上传图文 发布笔记',
      hasCaptchaDom: false,
      hasLoginForm: false,
      hasEditorDom: true,
    });
    expect(readyState.hasCaptcha).toBe(false);
    expect(readyState.isLoggedIn).toBe(true);
  });

  it('exposes Stage 5 Apify AI-SEO Auditor cross-link channel in monetization config', () => {
    const channels = getDistributionChannels();
    expect(channels.apifyActorUrl).toBe('https://github.com/zghmvpGoogle/alpha-seo-audit-actor');
    expect(getApifyActorUrl()).toBe('https://github.com/zghmvpGoogle/alpha-seo-audit-actor');
  });
});

describe('AI-SEO & GEO manifests: llms.txt, llms-full.txt, sitemap.xml, robots.txt & JSON-LD', () => {
  it('generates structured /llms.txt and /llms-full.txt with H1, blockquote, H2 sections, and described links', () => {
    const llms = buildLlmsTxtContent();
    expect(llms).toMatch(/^# Alpha Radar Hub/m);
    expect(llms).toMatch(/^> .+/m);
    expect((llms.match(/^## /gm) || []).length).toBeGreaterThanOrEqual(4);
    expect(llms).toContain('https://zghmvpgoogle.github.io/alpha-radar-hub/cards/');
    expect(llms).toContain('https://zghmvpgoogle.github.io/alpha-radar-hub/llms-full.txt');
    expect(llms).toContain('https://github.com/zghmvpGoogle/alpha-seo-audit-actor');

    const llmsFull = buildLlmsFullTxtContent();
    expect(Buffer.byteLength(llmsFull, 'utf8')).toBeGreaterThan(1500);
    expect(llmsFull).toContain('## Live Cloud GPU Summary');
    expect(llmsFull).toContain('## Official LLM API Pricing Sample');
    expect(llmsFull).toContain('## 3:4 Visual Intelligence Card Decks');
  });

  it('generates valid /sitemap.xml including static routes, comparisons, extensions, and card decks', () => {
    const xml = buildSitemapXml();
    expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    expect(xml).toContain('<loc>https://zghmvpgoogle.github.io/alpha-radar-hub/</loc>');
    expect(xml).toContain('<loc>https://zghmvpgoogle.github.io/alpha-radar-hub/gpu/</loc>');
    expect(xml).toContain('<loc>https://zghmvpgoogle.github.io/alpha-radar-hub/cards/</loc>');
    expect(xml).toContain(
      '<loc>https://zghmvpgoogle.github.io/alpha-radar-hub/cards/deepseek-v3-vs-gpt4o-api-bill-cards/</loc>',
    );
    expect(xml).toContain(
      '<loc>https://zghmvpgoogle.github.io/alpha-radar-hub/compare/deepseek-vs-openai-gpt4o-api-cost/</loc>',
    );
    expect(xml).toContain(
      '<loc>https://zghmvpgoogle.github.io/alpha-radar-hub/extensions/llm-cost-inline-estimator/</loc>',
    );
  });

  it('ships public/robots.txt allowing all major AI crawlers and declaring sitemap', () => {
    const robotsPath = path.join(ROOT, 'public', 'robots.txt');
    expect(fs.existsSync(robotsPath)).toBe(true);
    const robots = fs.readFileSync(robotsPath, 'utf8');
    for (const bot of ['GPTBot', 'OAI-SearchBot', 'ClaudeBot', 'PerplexityBot', 'Google-Extended']) {
      expect(robots).toContain(`User-agent: ${bot}`);
    }
    expect(robots).toContain('Sitemap: https://zghmvpgoogle.github.io/alpha-radar-hub/sitemap.xml');
  });

  it('normalizes SEO title/description lengths and emits valid WebSite + SoftwareApplication + Organization JSON-LD', () => {
    const shortTitle = normalizeSeoTitle('GPU 榜');
    expect(shortTitle.length).toBeGreaterThanOrEqual(30);
    expect(shortTitle.length).toBeLessThanOrEqual(65);

    const longTitle = normalizeSeoTitle(
      '这是一个特别特别特别长的对比页面标题用于验证超过六十五个字符时会自动优雅截断保持可读性与品牌标识',
    );
    expect(longTitle.length).toBeGreaterThanOrEqual(30);
    expect(longTitle.length).toBeLessThanOrEqual(65);

    const shortDesc = normalizeSeoDescription('云 GPU 实时价格表。');
    expect(shortDesc.length).toBeGreaterThanOrEqual(70);
    expect(shortDesc.length).toBeLessThanOrEqual(160);

    const canonical = buildCanonicalUrl('/cards/');
    expect(canonical).toBe('https://zghmvpgoogle.github.io/alpha-radar-hub/cards/');

    const jsonLd = buildGlobalJsonLd({
      pageTitle: shortTitle,
      pageDescription: shortDesc,
      canonicalUrl: canonical,
    });
    const serialized = JSON.stringify(jsonLd);
    const parsed = JSON.parse(serialized);
    expect(parsed['@context']).toBe('https://schema.org');
    const types = parsed['@graph'].map((n: Record<string, unknown>) => n['@type']);
    expect(types).toEqual(expect.arrayContaining(['Organization', 'WebSite', 'SoftwareApplication']));
  });
});
