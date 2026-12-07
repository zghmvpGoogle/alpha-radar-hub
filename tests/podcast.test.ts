import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ALLOWED_PREFIXES,
  checkGrokBoundaryFromOutput,
  isAllowedGrokPath,
} from '../scripts/check-grok-boundary.mjs';
import { verifyStagedPathsDataOnly } from '../scripts/grok-pipeline.mjs';
import { buildComparisonCandidatePool } from '../scripts/prepare-grok-comparisons.mjs';
import {
  buildReleaseAssetUrl,
  isEpisodeSynthesized,
} from '../scripts/publish-podcast-audio.mjs';
import { validatePodcastEpisode } from '../scripts/validate-curated.mjs';
import { formatDuration, formatFileSize, type EnrichedPodcastEpisode } from '../src/lib/data';
import { buildPodcastRssXml, PODCAST_COVER_URL } from '../src/lib/podcast-feed';

const ROOT_DIR = path.resolve(process.cwd());

const mockMonetization = {
  providers: {
    runpod: { id: 'runpod', name: 'RunPod', officialUrl: 'https://www.runpod.io/console/gpu-cloud' },
    vastai: { id: 'vastai', name: 'Vast.ai', officialUrl: 'https://cloud.vast.ai/' },
    deepseek: { id: 'deepseek', name: 'DeepSeek', officialUrl: 'https://api-docs.deepseek.com/quick_start/pricing' },
    openrouter: { id: 'openrouter', name: 'OpenRouter', officialUrl: 'https://openrouter.ai/models' },
  },
};

const mockRadarIds = new Set([
  'gh-wrong-nebula-forma',
  'gh-openai-mcpfs',
  'gh-okimesem1983-blender-ai-mcp-addon',
]);

function makeValidDialogue() {
  const turns = [];
  for (let i = 0; i < 12; i += 1) {
    const isA = i % 2 === 0;
    turns.push({
      speaker: isA ? 'host_a' : 'host_b',
      speakerName: isA ? '林远' : '苏岚',
      text: isA
        ? `第 ${i + 1} 轮讨论：根据今天最新的多云 GPU 算力报价快照，RTX 4090 按需最低零点三八美元每小时，A100 八十 GB 竞价压到零点五九美元，配合防套壳代码树审计能清晰区分硬核开源引擎与薄壳项目。`
        : `第 ${i + 1} 轮回应：确实如此，我们在代码审计中重点查看了顶层工程目录、包构建清单与测试体系，同时核对了 DeepSeek 官方接口与主流商业模型的每百万 Token 单价差异，方便开发者直接算清成本账。`,
    });
  }
  return turns;
}

function makeValidPodcastEpisode() {
  return {
    slug: 'episode-2026-12-07',
    date: '2026-12-07',
    episodeNumber: 1,
    title: 'Rust 底层重构浪潮与云算力竞价速报：硬核黑马与空壳排雷',
    subtitle: '五分钟掌握当日多云 GPU 租金、大模型 API 成本与防套壳开源雷达精选',
    summary:
      '本期播客基于当日真实云 GPU 与大模型 API 价格快照，对比按需与竞价算力账单，并深入解读纯 Rust 无头引擎 Forma、OpenAI mcpfs 以及高危零源码仓库的防套壳审计细节。',
    featuredRadarIds: ['gh-wrong-nebula-forma', 'gh-openai-mcpfs'],
    monetizationProviderIds: ['runpod', 'deepseek'],
    dialogue: makeValidDialogue(),
    audio: {
      url: 'https://github.com/zghmvpGoogle/alpha-radar-hub/releases/download/podcast-audio/episode-2026-12-07.mp3',
      bytes: 1843200,
      durationSeconds: 307,
      format: 'audio/mpeg',
    },
  };
}

describe('podcast Zod validation and anti-hallucination guardrails', () => {
  it('accepts a valid synthesized podcast episode with clean spoken dialogue', () => {
    const errors = validatePodcastEpisode(
      makeValidPodcastEpisode(),
      '2026-12-07',
      mockRadarIds,
      mockMonetization,
    );
    expect(errors).toEqual([]);
  });

  it('rejects Markdown syntax (#, **, []()) and placeholders in dialogue turns', () => {
    const withHash = makeValidPodcastEpisode();
    withHash.dialogue[1].text = '## 本期重点：这是带井号标题符号的对白内容，不应该通过播客语音脚本校验。';
    const hashErrors = validatePodcastEpisode(withHash, '2026-12-07', mockRadarIds, mockMonetization);
    expect(hashErrors.some((e) => e.includes('Markdown heading/hash'))).toBe(true);

    const withBold = makeValidPodcastEpisode();
    withBold.dialogue[2].text = '这里包含 **加粗语法** 的对白文本，语音合成器会读出星号所以必须被拦截。';
    const boldErrors = validatePodcastEpisode(withBold, '2026-12-07', mockRadarIds, mockMonetization);
    expect(boldErrors.some((e) => e.includes('Markdown bold'))).toBe(true);

    const withLink = makeValidPodcastEpisode();
    withLink.dialogue[3].text = '欢迎访问 [Alpha Radar](https://example.com) 查看今日全部算力报价和代码审计。';
    const linkErrors = validatePodcastEpisode(withLink, '2026-12-07', mockRadarIds, mockMonetization);
    expect(linkErrors.some((e) => e.includes('Markdown link'))).toBe(true);

    const withTodo = makeValidPodcastEpisode();
    withTodo.dialogue[4].text = '这里还有一段 TODO 占位内容，后面记得补充完整的开源项目代码审计细节。';
    const todoErrors = validatePodcastEpisode(withTodo, '2026-12-07', mockRadarIds, mockMonetization);
    expect(todoErrors.some((e) => e.includes('forbidden placeholder'))).toBe(true);
  });

  it('enforces dialogue total character range (1000..2800), turn count, and dual speakers', () => {
    const tooShort = makeValidPodcastEpisode();
    tooShort.dialogue = tooShort.dialogue.map((turn, idx) => ({
      ...turn,
      text: `这是第 ${idx + 1} 轮过短的对白文本，总字数远远不足一千字。`,
    }));
    const shortErrors = validatePodcastEpisode(tooShort, '2026-12-07', mockRadarIds, mockMonetization);
    expect(shortErrors.some((e) => e.includes('outside allowed range 1000..2800'))).toBe(true);

    const tooLong = makeValidPodcastEpisode();
    tooLong.dialogue = tooLong.dialogue.map((turn) => ({
      ...turn,
      text: '这是一段刻意拉长用来测试播客逐字稿上限的口语化中文播报内容，确保单集播客控制在五分钟左右的紧凑节奏。'.repeat(6),
    }));
    const longErrors = validatePodcastEpisode(tooLong, '2026-12-07', mockRadarIds, mockMonetization);
    expect(longErrors.some((e) => e.includes('outside allowed range 1000..2800'))).toBe(true);

    const singleHost = makeValidPodcastEpisode();
    singleHost.dialogue = singleHost.dialogue.map((turn) => ({
      ...turn,
      speaker: 'host_a',
      speakerName: '林远',
    }));
    const hostErrors = validatePodcastEpisode(singleHost, '2026-12-07', mockRadarIds, mockMonetization);
    expect(hostErrors.some((e) => e.includes('both host_a and host_b'))).toBe(true);
  });

  it('rejects unknown featuredRadarIds and unregistered monetizationProviderIds', () => {
    const ep = makeValidPodcastEpisode();
    ep.featuredRadarIds = ['gh-hallucinated-fake-repo'];
    ep.monetizationProviderIds = ['fake-gpu-cloud'];
    const errors = validatePodcastEpisode(ep, '2026-12-07', mockRadarIds, mockMonetization);
    expect(errors.some((e) => e.includes('unknown radar entry id'))).toBe(true);
    expect(errors.some((e) => e.includes('does not exist in config/monetization.json'))).toBe(true);
  });

  it('requires audio metadata by default but permits unsynthesized drafts with --allow-unsynthesized', () => {
    const draft = makeValidPodcastEpisode();
    delete (draft as { audio?: unknown }).audio;

    const strictErrors = validatePodcastEpisode(draft, '2026-12-07', mockRadarIds, mockMonetization);
    expect(strictErrors.length).toBeGreaterThan(0);

    const draftErrors = validatePodcastEpisode(draft, '2026-12-07', mockRadarIds, mockMonetization, {
      allowUnsynthesized: true,
    });
    expect(draftErrors).toEqual([]);
    expect(isEpisodeSynthesized(draft)).toBe(false);
    expect(isEpisodeSynthesized(makeValidPodcastEpisode())).toBe(true);
  });
});

describe('podcast RSS 2.0 + iTunes XML feed compliance', () => {
  it('generates valid RSS 2.0 XML with iTunes tags, PNG cover, and MP3 enclosure', () => {
    const base = makeValidPodcastEpisode();
    const enriched: EnrichedPodcastEpisode = {
      ...base,
      featuredRadarEntries: [
        {
          id: 'gh-wrong-nebula-forma',
          kind: 'github-alpha',
          title: 'wrong-nebula/forma — 纯 Rust 无头 3D 引擎',
          sourceUrl: 'https://github.com/wrong-nebula/forma',
          verifiedStats: {
            primaryValue: 11818,
            primaryUnit: 'stars',
            secondaryValue: 2569.1,
            secondaryUnit: 'stars/day',
            label: '★ 11,818 · 2569.1/day',
          },
          wrapperRiskScore: 1,
          verdictTag: 'hardcore-alpha',
          oneLinePitch: '用纯 Rust 与 WASM 替代重型无头 Blender 并提供 MCP 协议。',
          codeAuditNotes: '顶层包含完整 Cargo.toml、crates/、tests/ 与 CI 工作流。',
          tags: ['Rust', 'MCP'],
        },
      ],
      monetizationLinks: [
        {
          providerId: 'runpod',
          providerName: 'RunPod',
          ctaLabel: '前往 RunPod 租用',
          outboundUrl: 'https://www.runpod.io/console/gpu-cloud',
        },
      ],
      durationFormatted: formatDuration(base.audio.durationSeconds),
      sizeFormatted: formatFileSize(base.audio.bytes),
      dialogueCharCount: 1500,
    };

    const xml = buildPodcastRssXml([enriched]);
    expect(xml).toContain('xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"');
    expect(xml).toContain('<itunes:author>Alpha Radar Hub</itunes:author>');
    expect(xml).toContain('<itunes:explicit>false</itunes:explicit>');
    expect(xml).toContain('<itunes:category text="Technology" />');
    expect(xml).toContain(`<itunes:image href="${PODCAST_COVER_URL}" />`);
    expect(xml).toContain('.png"');
    expect(xml).toContain(
      `<enclosure url="${base.audio.url}" length="${base.audio.bytes}" type="audio/mpeg" />`,
    );
    expect(xml).toContain('<itunes:duration>05:07</itunes:duration>');
    expect(xml).toContain('https://www.runpod.io/console/gpu-cloud');
    expect(buildReleaseAssetUrl('episode-2026-12-07')).toBe(base.audio.url);
  });
});

describe('expanded comparison pool, Grok boundary v3, and pipeline helpers', () => {
  it('builds at least 20 unique real comparison candidates across all 3 categories', () => {
    const gpuSnapshot = JSON.parse(
      fs.readFileSync(path.join(ROOT_DIR, 'data', 'snapshots', 'gpu-pricing.json'), 'utf8'),
    );
    const llmSnapshot = JSON.parse(
      fs.readFileSync(path.join(ROOT_DIR, 'data', 'snapshots', 'llm-pricing.json'), 'utf8'),
    );

    const pool = buildComparisonCandidatePool(gpuSnapshot, llmSnapshot, new Set());
    expect(pool.length).toBeGreaterThanOrEqual(25);

    const slugs = new Set(pool.map((c) => c.slug));
    expect(slugs.size).toBe(pool.length);

    const categories = new Set(pool.map((c) => c.category));
    expect(categories.has('gpu-vs-gpu')).toBe(true);
    expect(categories.has('llm-vs-llm')).toBe(true);
    expect(categories.has('self-host-vs-api')).toBe(true);
  });

  it('allows data/curated/, data/inbox/, data/snapshots/ and blocks all source/config paths', () => {
    expect(ALLOWED_PREFIXES).toEqual(['data/curated/', 'data/inbox/', 'data/snapshots/']);
    expect(isAllowedGrokPath('data/snapshots/gpu-pricing.json')).toBe(true);
    expect(isAllowedGrokPath('data/curated/podcasts/2026-12-07.json')).toBe(true);
    expect(isAllowedGrokPath('data/inbox/pending-podcast.json')).toBe(true);

    expect(isAllowedGrokPath('src/pages/podcast.astro')).toBe(false);
    expect(isAllowedGrokPath('scripts/grok-pipeline.mjs')).toBe(false);
    expect(isAllowedGrokPath('config/monetization.json')).toBe(false);
    expect(isAllowedGrokPath('tests/podcast.test.ts')).toBe(false);
    expect(isAllowedGrokPath('.github/workflows/deploy.yml')).toBe(false);
    expect(isAllowedGrokPath('package.json')).toBe(false);

    const ok = checkGrokBoundaryFromOutput(
      ' M data/snapshots/gpu-pricing.json\n M data/inbox/pending-podcast.json\n?? data/curated/podcasts/2026-12-07.json\n',
    );
    expect(ok.ok).toBe(true);

    const blocked = checkGrokBoundaryFromOutput(
      ' M data/snapshots/gpu-pricing.json\n M package.json\n M config/monetization.json\n',
    );
    expect(blocked.ok).toBe(false);
    expect(blocked.violations).toEqual(['package.json', 'config/monetization.json']);
  });

  it('verifies staged git paths are strictly restricted to data/ before publish commit', () => {
    const clean = verifyStagedPathsDataOnly(
      'data/snapshots/gpu-pricing.json\ndata/curated/podcasts/2026-12-07.json\ndata/inbox/pending-podcast.json\n',
    );
    expect(clean.ok).toBe(true);
    expect(clean.files.length).toBe(3);

    const dirty = verifyStagedPathsDataOnly(
      'data/curated/podcasts/2026-12-07.json\nsrc/pages/index.astro\n',
    );
    expect(dirty.ok).toBe(false);
    expect(dirty.violations).toEqual(['src/pages/index.astro']);
  });
});
