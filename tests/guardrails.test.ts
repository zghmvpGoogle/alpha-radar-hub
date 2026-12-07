import { describe, expect, it } from 'vitest';
import {
  checkGrokBoundaryFromOutput,
  isAllowedGrokPath,
} from '../scripts/check-grok-boundary.mjs';
import {
  findPlaceholders,
  validateComparisonAgainstSnapshots,
} from '../scripts/validate-curated.mjs';

const mockGpuSnapshot = {
  offers: [
    {
      id: 'vastai-a100-80gb-on-demand',
      hourlyPriceUsd: 1.12,
      monthlyPriceUsd: 817.6,
      vramGb: 80,
    },
  ],
};

const mockLlmSnapshot = {
  models: [
    {
      id: 'deepseek-chat',
      inputPer1M: 0.28,
      outputPer1M: 0.42,
      cacheReadPer1M: 0.028,
    },
  ],
};

function makeValidDoc() {
  return {
    slug: 'sample-comparison-guide',
    title: 'A100 80GB 自建推理与 DeepSeek API 成本对比测算指南',
    subtitle: '以真实云算力与模型定价快照为基准，测算企业级推理的盈亏平衡点',
    category: 'self-host-vs-api',
    updatedAt: '2026-12-07',
    summary:
      '本报告对比单卡 A100 80GB 按需月成本 $817.60 与 DeepSeek V3 官方 API 输入 $0.28/1M、输出 $0.42/1M 的真实账单表现，给出清晰选型建议。',
    verdict:
      '在中低吞吐阶段直接调用 DeepSeek API 成本远低于租卡自建；仅当存在强数据隐私不出域或超高持续吞吐时，才需要评估包卡部署方案。',
    primaryProviders: ['vastai', 'deepseek'],
    verifiedMetrics: [
      {
        key: 'a100_monthly',
        label: 'A100 80GB 按需月成本',
        value: 817.6,
        unit: 'USD/mo',
        snapshotSource: 'gpu',
        snapshotRefId: 'vastai-a100-80gb-on-demand',
        field: 'monthlyPriceUsd',
      },
      {
        key: 'deepseek_in',
        label: 'DeepSeek 输入单价',
        value: 0.28,
        unit: 'USD/1M',
        snapshotSource: 'llm',
        snapshotRefId: 'deepseek-chat',
        field: 'inputPer1M',
      },
    ],
    comparisonTable: {
      columns: ['指标', 'A100 80GB', 'DeepSeek API'],
      rows: [
        ['单价', '$1.12/hr', '$0.28/1M'],
        ['月固定成本', '$817.60', '$0 起按量'],
        ['运维复杂度', '需自行部署 vLLM', '零运维按需调用'],
      ],
    },
    costBreakdown: {
      scenario: '按 730 小时满载运行与日均百万级 Token 流量横向对比两套架构的真实账单表现。',
      highlights: [
        '单卡 A100 80GB 按需满载月租金固定为 $817.60，适合持续满载的私有化推理集群。',
        'DeepSeek API 输入仅 $0.28/1M，在业务初期流量不稳定时几乎没有闲置浪费。',
      ],
    },
    recommendations: [
      {
        title: '高隐私要求团队首选自建 A100',
        audience: '金融与医疗研发团队',
        reason: '所有请求与微调权重完全留在私有云环境中，满足严格数据合规审计要求。',
        providerId: 'vastai',
      },
      {
        title: '敏捷产品团队首选 DeepSeek API',
        audience: '独立开发者与创业团队',
        reason: '零运维投入、极低 Token 单价，能够快速验证商业模式而无需预付固定算力成本。',
        providerId: 'deepseek',
      },
    ],
    faqs: [
      {
        question: '这套测算的价格数据来源是什么？',
        answer: '所有价格均来自 BerriAI/litellm 与 dstackai/gpuhunt 官方公开源拉取的确定性快照，并经过脚本自动校验。',
      },
      {
        question: '为什么不建议在低流量阶段直接包月租卡？',
        answer: '包月租卡在夜间或低峰时段仍需按小时计费，当利用率低于 20% 时实际单位 Token 成本反而远高于直接调 API。',
      },
    ],
  };
}

describe('validate-curated guardrails', () => {
  it('accepts a valid curated document matching snapshot numbers', () => {
    const errors = validateComparisonAgainstSnapshots(
      makeValidDoc(),
      'sample-comparison-guide',
      mockGpuSnapshot,
      mockLlmSnapshot,
    );
    expect(errors).toEqual([]);
  });

  it('rejects numeric drift when Grok hallucinates a price', () => {
    const doc = makeValidDoc();
    doc.verifiedMetrics[0].value = 500.0; // drifted from 817.6
    const errors = validateComparisonAgainstSnapshots(
      doc,
      'sample-comparison-guide',
      mockGpuSnapshot,
      mockLlmSnapshot,
    );
    expect(errors.some((e) => e.includes('value drift'))).toBe(true);
  });

  it('rejects forbidden placeholder text anywhere in the document', () => {
    const doc = makeValidDoc();
    doc.faqs[0].answer = '待补充：这里先放一个 TODO 占位文本，后续再填完整内容。';
    const hits = findPlaceholders(doc);
    expect(hits.length).toBeGreaterThan(0);
    const errors = validateComparisonAgainstSnapshots(
      doc,
      'sample-comparison-guide',
      mockGpuSnapshot,
      mockLlmSnapshot,
    );
    expect(errors.some((e) => e.includes('forbidden placeholder'))).toBe(true);
  });

  it('rejects slug mismatch against filename', () => {
    const errors = validateComparisonAgainstSnapshots(
      makeValidDoc(),
      'different-slug',
      mockGpuSnapshot,
      mockLlmSnapshot,
    );
    expect(errors.some((e) => e.includes('Slug mismatch'))).toBe(true);
  });
});

describe('check-grok-boundary guardrails', () => {
  it('allows clean working tree and edits strictly inside data/curated/ and data/inbox/', () => {
    expect(isAllowedGrokPath('data/curated/comparisons/a.json')).toBe(true);
    expect(isAllowedGrokPath('data/inbox/pending-comparisons.json')).toBe(true);
    expect(isAllowedGrokPath('src/pages/index.astro')).toBe(false);

    const okRes = checkGrokBoundaryFromOutput(
      ' M data/inbox/pending-comparisons.json\n?? data/curated/comparisons/new-guide.json\n',
    );
    expect(okRes.ok).toBe(true);
    expect(okRes.violations).toEqual([]);
  });

  it('flags tracked modifications and untracked files outside allowed directories', () => {
    const badRes = checkGrokBoundaryFromOutput(
      ' M src/pages/gpu.astro\n?? scripts/hack.mjs\n?? data/curated/comparisons/ok.json\n',
    );
    expect(badRes.ok).toBe(false);
    expect(badRes.violations).toEqual(['src/pages/gpu.astro', 'scripts/hack.mjs']);
  });

  it('handles renamed files properly', () => {
    const badRename = checkGrokBoundaryFromOutput(
      'R  data/curated/a.json -> src/stolen.json\n',
    );
    expect(badRename.ok).toBe(false);
    expect(badRename.violations).toEqual(['src/stolen.json']);
  });
});
