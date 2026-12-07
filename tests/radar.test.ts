import { describe, expect, it } from 'vitest';
import {
  checkGrokBoundaryFromOutput,
  isAllowedGrokPath,
} from '../scripts/check-grok-boundary.mjs';
import { analyzeRepoTree, computeStarsPerDay } from '../scripts/fetch-radar.mjs';
import {
  runValidation,
  validateRadarIssueAgainstSnapshot,
} from '../scripts/validate-curated.mjs';
import { getTelegramChannelUrl, type MonetizationConfig } from '../src/lib/monetization';

const mockMonetization = {
  utmSource: 'alpha-radar-hub',
  channels: { telegramUrl: '' },
  providers: {
    runpod: {
      id: 'runpod',
      name: 'RunPod',
      category: 'gpu',
      officialUrl: 'https://www.runpod.io/console/gpu-cloud',
      affiliateUrl: '',
      referralParam: '',
    },
    openrouter: {
      id: 'openrouter',
      name: 'OpenRouter',
      category: 'llm',
      officialUrl: 'https://openrouter.ai/models',
      affiliateUrl: '',
      referralParam: '',
    },
    appsumo: {
      id: 'appsumo',
      name: 'AppSumo',
      category: 'deals',
      officialUrl: 'https://appsumo.com/',
      affiliateUrl: '',
      referralParam: '',
    },
  },
  sponsors: [],
};

const mockRadarSnapshot = {
  candidates: [
    {
      id: 'gh-alpha-engine',
      kind: 'github-alpha',
      sourceUrl: 'https://github.com/example/alpha-engine',
      verifiedStats: {
        primaryValue: 640,
        primaryUnit: 'stars',
        secondaryValue: 160,
        secondaryUnit: 'stars/day',
        label: '★ 640 · 160/day',
      },
    },
    {
      id: 'gh-fast-router',
      kind: 'github-alpha',
      sourceUrl: 'https://github.com/example/fast-router',
      verifiedStats: {
        primaryValue: 320,
        primaryUnit: 'stars',
        secondaryValue: 80,
        secondaryUnit: 'stars/day',
        label: '★ 320 · 80/day',
      },
    },
    {
      id: 'hn-1001-cli-tool',
      kind: 'show-hn-tool',
      sourceUrl: 'https://example.dev/cli',
      verifiedStats: {
        primaryValue: 145,
        primaryUnit: 'points',
        secondaryValue: 48,
        secondaryUnit: 'comments',
        label: '▲ 145 pts · 48 comments',
      },
    },
    {
      id: 'gh-empty-wrapper',
      kind: 'github-alpha',
      sourceUrl: 'https://github.com/example/empty-wrapper',
      verifiedStats: {
        primaryValue: 510,
        primaryUnit: 'stars',
        secondaryValue: 255,
        secondaryUnit: 'stars/day',
        label: '★ 510 · 255/day',
      },
    },
  ],
};

function makeValidRadarIssue() {
  return {
    date: '2026-12-07',
    dailySummary:
      '本期雷达共完成 4 个早期高增速项目的代码特征防套壳审计，涵盖底层 Rust 推理引擎、轻量路由网关、Show HN 开发者工具与 1 例零源码空壳预警。',
    entries: [
      {
        id: 'gh-alpha-engine',
        kind: 'github-alpha',
        title: 'example/alpha-engine — 纯 Rust 零拷贝推理引擎',
        sourceUrl: 'https://github.com/example/alpha-engine',
        verifiedStats: {
          primaryValue: 640,
          primaryUnit: 'stars',
          secondaryValue: 160,
          secondaryUnit: 'stars/day',
          label: '★ 640 · 160/day',
        },
        wrapperRiskScore: 1,
        verdictTag: 'hardcore-alpha',
        oneLinePitch: '用纯 Rust 与 SIMD 实现低延迟本地张量算子推理，无 Python 运行时依赖。',
        codeAuditNotes:
          '顶层具备完整 Cargo.toml、crates/ 核心算子目录、tests/ 单元测试集与 bench/ 性能基准脚本，代码结构清晰扎实，属于典型的底层硬核原创项目。',
        monetizationHook: {
          providerId: 'runpod',
          ctaText: '在 RunPod 部署 GPU 推理节点',
          reason: '配合按需 RTX 4090 或 A100 云节点可快速验证高并发推理吞吐表现。',
        },
        tags: ['Rust', 'Inference', 'GPU'],
      },
      {
        id: 'gh-fast-router',
        kind: 'github-alpha',
        title: 'example/fast-router — 多模型 API 故障切换网关',
        sourceUrl: 'https://github.com/example/fast-router',
        verifiedStats: {
          primaryValue: 320,
          primaryUnit: 'stars',
          secondaryValue: 80,
          secondaryUnit: 'stars/day',
          label: '★ 320 · 80/day',
        },
        wrapperRiskScore: 4,
        verdictTag: 'practical-tool',
        oneLinePitch: '轻量 Go 代理网关，支持多厂商 LLM API 限流熔断、自动降级与成本观测。',
        codeAuditNotes:
          '仓库包含 go.mod、cmd/、internal/、Dockerfile 与完备的单元和集成测试，虽属 API 编排层封装但工程规范度高、可直接投入中小团队生产环境。',
        monetizationHook: {
          providerId: 'openrouter',
          ctaText: '接入 OpenRouter 统一模型路由',
          reason: '可将 OpenRouter 作为上游兜底路由，进一步提升多模型可用性与价格弹性。',
        },
        tags: ['Go', 'LLM-Gateway', 'DevOps'],
      },
      {
        id: 'hn-1001-cli-tool',
        kind: 'show-hn-tool',
        title: 'DevTrace CLI — 零配置终端性能剖析工具',
        sourceUrl: 'https://example.dev/cli',
        verifiedStats: {
          primaryValue: 145,
          primaryUnit: 'points',
          secondaryValue: 48,
          secondaryUnit: 'comments',
          label: '▲ 145 pts · 48 comments',
        },
        wrapperRiskScore: 5,
        verdictTag: 'watch-only',
        oneLinePitch: 'Show HN 高赞工具：无需插桩即可在终端实时绘制进程网络与磁盘火焰图。',
        codeAuditNotes:
          '该发布页主要展示预编译 CLI 演示与架构说明，目前尚未公开完整开源仓库的测试覆盖与跨平台兼容性基准，建议保持关注待源码完全公开后评估。',
        tags: ['CLI', 'Show-HN'],
      },
      {
        id: 'gh-empty-wrapper',
        kind: 'github-alpha',
        title: 'example/empty-wrapper — 零源码高 Star 营销仓库预警',
        sourceUrl: 'https://github.com/example/empty-wrapper',
        verifiedStats: {
          primaryValue: 510,
          primaryUnit: 'stars',
          secondaryValue: 255,
          secondaryUnit: 'stars/day',
          label: '★ 510 · 255/day',
        },
        wrapperRiskScore: 9,
        verdictTag: 'wrapper-warning',
        oneLinePitch: '日增 255 Star 但仓库仅含 README 与外链安装包，缺少任何可审计源代码。',
        codeAuditNotes:
          '顶层目录仅存在 README.md 与 LICENSE 两个文件，无 src/、无包构建清单、无 tests/，且直接引导下载未知闭源二进制文件，命中高危空壳与安全风险预警。',
        tags: ['Wrapper-Alert', 'Security'],
      },
    ],
  };
}

describe('radar Zod schema and anti-tampering validation', () => {
  it('accepts a valid curated radar issue matching snapshot stats and URLs', () => {
    const errors = validateRadarIssueAgainstSnapshot(
      makeValidRadarIssue(),
      '2026-12-07',
      mockRadarSnapshot,
      mockMonetization,
    );
    expect(errors).toEqual([]);
  });

  it('rejects tampered sourceUrl when Grok alters a project URL', () => {
    const doc = makeValidRadarIssue();
    doc.entries[0].sourceUrl = 'https://github.com/fake-org/hallucinated-repo';
    const errors = validateRadarIssueAgainstSnapshot(
      doc,
      '2026-12-07',
      mockRadarSnapshot,
      mockMonetization,
    );
    expect(errors.some((e) => e.includes('sourceUrl mismatch'))).toBe(true);
  });

  it('rejects fabricated verifiedStats numbers or labels', () => {
    const doc = makeValidRadarIssue();
    doc.entries[0].verifiedStats.primaryValue = 99999;
    doc.entries[0].verifiedStats.label = '★ 99,999 · 5000/day';
    const errors = validateRadarIssueAgainstSnapshot(
      doc,
      '2026-12-07',
      mockRadarSnapshot,
      mockMonetization,
    );
    expect(errors.some((e) => e.includes('primaryValue drift'))).toBe(true);
    expect(errors.some((e) => e.includes('verifiedStats.label mismatch'))).toBe(true);
  });

  it('rejects unknown entry id absent from snapshot and archive', () => {
    const doc = makeValidRadarIssue();
    doc.entries[0].id = 'gh-invented-nonexistent';
    const errors = validateRadarIssueAgainstSnapshot(
      doc,
      '2026-12-07',
      mockRadarSnapshot,
      mockMonetization,
    );
    expect(errors.some((e) => e.includes('not found in radar snapshot'))).toBe(true);
  });

  it('rejects monetizationHook.providerId not present in config/monetization.json', () => {
    const doc = makeValidRadarIssue();
    doc.entries[0].monetizationHook = {
      providerId: 'unregistered-cloud',
      ctaText: '立即前往未注册云厂商',
      reason: '测试拦截未在 monetization.json 注册的非法 providerId。',
    };
    const errors = validateRadarIssueAgainstSnapshot(
      doc,
      '2026-12-07',
      mockRadarSnapshot,
      mockMonetization,
    );
    expect(errors.some((e) => e.includes('does not exist in config/monetization.json'))).toBe(true);
  });

  it('rejects invalid wrapperRiskScore, short audit notes, placeholders, and date mismatch', () => {
    const badScore = makeValidRadarIssue();
    badScore.entries[0].wrapperRiskScore = 11;
    expect(
      validateRadarIssueAgainstSnapshot(badScore, '2026-12-07', mockRadarSnapshot, mockMonetization)
        .length,
    ).toBeGreaterThan(0);

    const badPlaceholder = makeValidRadarIssue();
    badPlaceholder.entries[1].codeAuditNotes =
      '待补充：这里先放一个 TODO 占位文本，后续再根据实际代码目录补充完整防套壳代码特征评语。';
    const placeholderErrors = validateRadarIssueAgainstSnapshot(
      badPlaceholder,
      '2026-12-07',
      mockRadarSnapshot,
      mockMonetization,
    );
    expect(placeholderErrors.some((e) => e.includes('forbidden placeholder'))).toBe(true);

    const dateMismatchErrors = validateRadarIssueAgainstSnapshot(
      makeValidRadarIssue(),
      '2026-12-08',
      mockRadarSnapshot,
      mockMonetization,
    );
    expect(dateMismatchErrors.some((e) => e.includes('Date mismatch'))).toBe(true);
  });

  it('passes full repository validation across Stage 1 comparisons and Stage 2 radar archives', () => {
    const res = runValidation();
    expect(res.errors).toEqual([]);
    expect(res.checkedFiles).toBeGreaterThanOrEqual(4);
  });
});

describe('radar boundary guardrail, collector helpers, and channel config', () => {
  it('allows radar curated/inbox paths and blocks code/script modifications', () => {
    expect(isAllowedGrokPath('data/curated/radar/2026-12-07.json')).toBe(true);
    expect(isAllowedGrokPath('data/inbox/pending-radar.json')).toBe(true);
    expect(isAllowedGrokPath('src/pages/radar.astro')).toBe(false);
    expect(isAllowedGrokPath('scripts/fetch-radar.mjs')).toBe(false);

    const ok = checkGrokBoundaryFromOutput(
      ' M data/inbox/pending-radar.json\n?? data/curated/radar/2026-12-07.json\n',
    );
    expect(ok.ok).toBe(true);

    const bad = checkGrokBoundaryFromOutput(
      ' M data/curated/radar/2026-12-07.json\n M src/pages/radar.astro\n',
    );
    expect(bad.ok).toBe(false);
    expect(bad.violations).toEqual(['src/pages/radar.astro']);
  });

  it('analyzes top-level repo tree signals and star growth rate accurately', () => {
    const rich = analyzeRepoTree([
      { name: 'src', type: 'dir' },
      { name: 'tests', type: 'dir' },
      { name: 'pyproject.toml', type: 'file' },
      { name: '.github', type: 'dir' },
      { name: 'Dockerfile', type: 'file' },
      { name: 'README.md', type: 'file' },
    ]);
    expect(rich.repoSignals.hasTests).toBe(true);
    expect(rich.repoSignals.hasSrcDir).toBe(true);
    expect(rich.repoSignals.hasPackageManifest).toEqual(['pyproject.toml']);
    expect(rich.repoSignals.hasDockerfile).toBe(true);
    expect(rich.repoSignals.isLikelyDocsOrListOnly).toBe(false);

    const hollow = analyzeRepoTree([
      { name: 'README.md', type: 'file' },
      { name: 'LICENSE', type: 'file' },
    ]);
    expect(hollow.repoSignals.isLikelyDocsOrListOnly).toBe(true);

    const now = Date.parse('2026-12-07T08:00:00Z');
    const vel = computeStarsPerDay(500, '2026-12-05T08:00:00Z', now);
    expect(vel.ageDays).toBe(2);
    expect(vel.starsPerDay).toBe(250);
  });

  it('reads optional telegram channel URL safely from monetization config', () => {
    expect(getTelegramChannelUrl(mockMonetization as MonetizationConfig)).toBe('');
    expect(
      getTelegramChannelUrl({
        ...(mockMonetization as MonetizationConfig),
        channels: { telegramUrl: 'https://t.me/alpha_radar_hub' },
      }),
    ).toBe('https://t.me/alpha_radar_hub');
  });
});
