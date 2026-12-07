# SOP-GROK：Alpha Radar Hub 长尾对比内容填空流水线作业手册

> **给 Grok 的铁律（严禁违背）：**
> 1. **只允许创建/修改 `data/curated/comparisons/<slug>.json` 和运行 `pnpm run grok:prepare-comparisons` 更新 `data/inbox/`。**
> 2. **严禁改动任何源码、配置文件、脚本、样式或测试文件**（包括 `src/`、`scripts/`、`config/`、`tests/`、`astro.config.mjs`、`package.json` 等）。违规将被 `pnpm run check:grok-boundary` 直接拦截报错。
> 3. **严禁自己心算或编造任何价格数字！** 所有单价、月租、回本指标必须 100% 原样复制自 `data/inbox/pending-comparisons.json` 与 `data/snapshots/*.json`。

---

## 标准 4 步作业流程

### 第 1 步：生成待填工单（确定性数学预计算）
在仓库根目录运行：
```bash
pnpm run grok:prepare-comparisons
```
脚本会基于 `data/snapshots/gpu-pricing.json` 与 `data/snapshots/llm-pricing.json` 自动算出所有精确数字，并输出到 `data/inbox/pending-comparisons.json`。

### 第 2 步：读取工单与快照
打开并阅读：
- `data/inbox/pending-comparisons.json`：找到 `"status": "pending"` 的工单条目，记录其 `slug`、`category`、`primaryProviders`、`verifiedMetrics` 和 `derivedCalculations`。
- 如需补充上下文（如显存大小、上下文窗口、厂商名），只可读取 `data/snapshots/gpu-pricing.json` 与 `data/snapshots/llm-pricing.json`。

### 第 3 步：按 Zod Schema 填空写入 JSON
针对每个 `pending` 工单，创建文件 `data/curated/comparisons/<slug>.json`（文件名必须与 `slug` 完全一致，且在 `allowedSlugs` 列表中）：

```json
{
  "slug": "<必须与文件名及 allowedSlugs 完全一致>",
  "title": "<不少于 12 字的清晰中文 SEO 标题>",
  "subtitle": "<不少于 16 字的副标题>",
  "category": "gpu-vs-gpu | llm-vs-llm | self-host-vs-api",
  "updatedAt": "YYYY-MM-DD",
  "summary": "<不少于 60 字的摘要，必须准确引用 verifiedMetrics 中的真实数字>",
  "verdict": "<不少于 60 字的核心结论与选型分界线>",
  "primaryProviders": ["<至少 2 个 providerId，来自工单>"],
  "verifiedMetrics": [
    "<<< 原样逐字复制工单中的 verifiedMetrics 数组，严禁修改 value / snapshotRefId / field >>>"
  ],
  "comparisonTable": {
    "columns": ["对比维度", "方案 A", "方案 B", "差异与结论"],
    "rows": [
      ["至少 3 行，每行列数与 columns 一致，引用真实快照数字"]
    ]
  },
  "costBreakdown": {
    "scenario": "<不少于 20 字的测算场景说明>",
    "highlights": [
      "<至少 2 条，每条不少于 20 字，基于 derivedCalculations 拆解成本>"
    ]
  },
  "recommendations": [
    {
      "title": "<不少于 8 字的建议标题>",
      "audience": "<不少于 4 字的目标人群>",
      "reason": "<不少于 30 字的推荐理由>",
      "providerId": "<与 config/monetization.json 一致的 providerId>"
    }
  ],
  "faqs": [
    {
      "question": "<不少于 8 字的真实用户高频问题>",
      "answer": "<不少于 30 字的干货回答>"
    }
  ]
}
```

**严禁出现以下占位符字样**（出现即校验失败）：
`TODO`、`TBD`、`FIXME`、`Lorem ipsum`、`XXX`、`placeholder`、`[insert ...]`、`待补充`、`待完善`、`占位文本`、`示例文案`。

### 第 4 步：跑通双护栏校验直到全绿
每次写完文件后，**必须**执行以下命令并确保退出码为 `0`：

```bash
pnpm run validate && pnpm run check:grok-boundary
```

- 如果 `pnpm run validate` 报错：按提示修复缺失字段、字数不足、占位符或数字漂移问题。
- 如果 `pnpm run check:grok-boundary` 报错：说明误改动了 `data/curated/` 与 `data/inbox/` 以外的文件，立刻用 `git checkout -- <file>`（或删除误建的未追踪文件）还原，直到全部通过！
