# SOP-GROK：Alpha Radar Hub 内容填空流水线作业手册

> **给 Grok 的铁律（严禁违背）：**
> 1. **只允许创建/修改 `data/curated/comparisons/<slug>.json`、`data/curated/radar/<YYYY-MM-DD>.json`，以及通过工单脚本更新 `data/inbox/`。**
> 2. **严禁改动任何源码、配置文件、脚本、样式或测试文件**（包括 `src/`、`scripts/`、`config/`、`tests/`、`astro.config.mjs`、`package.json` 等）。违规将被 `pnpm run check:grok-boundary` 直接拦截报错。
> 3. **严禁自己心算或编造任何价格数字、Star 数、增速或项目 URL！** 所有锁死指标必须 100% 原样复制自 `data/inbox/*.json` 与 `data/snapshots/*.json`。
> 4. **严禁出现以下占位符字样**（出现即校验失败）：
>    `TODO`、`TBD`、`FIXME`、`Lorem ipsum`、`XXX`、`placeholder`、`[insert ...]`、`待补充`、`待完善`、`占位文本`、`示例文案`。

---

## 模块一：长尾算力与 API 深度对比填空流程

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

### 第 4 步：跑通双护栏校验
```bash
pnpm run validate && pnpm run check:grok-boundary
```

---

## 模块二：每日开源黑马与限免工具雷达防套壳填空流程

### 第 1 步：生成每日去重雷达审计工单
维护者或 CI 先运行 `pnpm run fetch:radar` 采集最新官方快照，随后 Grok 运行：
```bash
pnpm run grok:prepare-radar
```
脚本会读取 `data/snapshots/radar-candidates.json`，对比 `data/curated/radar/*.json` 中已收录条目完成去重，并输出待审计工单到 `data/inbox/pending-radar.json`。

### 第 2 步：基于真实代码结构执行防套壳审计
阅读 `data/inbox/pending-radar.json` 中的每一条 `workOrders`：
- **不可篡改的锁死字段（`lockedFields`）**：`id`、`kind`、`sourceUrl`、`verifiedStats`（含 `primaryValue`、`primaryUnit`、`secondaryValue`、`secondaryUnit`、`label`）**必须 100% 原样复制**，严禁更改任何一个字符或数字。
- **审计证据（`auditContext`）**：重点检查 `topLevelEntries`（顶层目录与文件树）、`repoSignals`（是否有 `tests/`、`src/`、`pyproject.toml`/`package.json`/`Cargo.toml`、Dockerfile、CI 工作流，还是仅有 README 的列表/空壳仓库）以及 `readmeExcerpt`。
- **防套壳评分标准（`wrapperRiskScore`，1~10 整数）**：
  - `1 ~ 3`（**硬核原创**）：具备扎实底层工程源码（如 Rust/C++/Go/Python 核心引擎目录、完整构建配置与测试目录）、自研算法/协议或明显工程壁垒；通常对应 `hardcore-alpha`。
  - `4 ~ 6`（**实用封装**）：在成熟生态/模型之上提供高价值工作流集成、CLI、可视化或运维工具，工程结构清晰且可开箱即用；通常对应 `practical-tool` 或 `watch-only`。
  - `7 ~ 10`（**套壳预警**）：以纯文档列表、极简 Prompt 拼接、单一脚本薄封装或营销噱头为主，缺乏测试与可维护工程骨架；通常对应 `wrapper-warning` 或 `watch-only`。

### 第 3 步：写入每日雷达归档 JSON
创建 `data/curated/radar/<YYYY-MM-DD>.json`（文件名必须与顶层 `date` 字段完全一致，每期至少 **4 条**，推荐精选 **6~10 条**）：

```json
{
  "date": "YYYY-MM-DD",
  "dailySummary": "<不少于 40 字的当期雷达综述，概括当日开源技术风向、硬核亮点与排雷要点>",
  "entries": [
    {
      "id": "<原样复制 lockedFields.id>",
      "kind": "github-alpha | show-hn-tool | deal-alert",
      "title": "<项目名称或清晰的中文/双语标题>",
      "sourceUrl": "<原样复制 lockedFields.sourceUrl>",
      "verifiedStats": {
        "primaryValue": 0,
        "primaryUnit": "stars | points",
        "secondaryValue": 0,
        "secondaryUnit": "stars/day | comments",
        "label": "<原样复制 lockedFields.verifiedStats.label>"
      },
      "wrapperRiskScore": 2,
      "verdictTag": "hardcore-alpha | practical-tool | watch-only | wrapper-warning",
      "oneLinePitch": "<不少于 18 字的一句话核心价值定位>",
      "codeAuditNotes": "<不少于 45 字的防套壳代码特征评语，必须明确引用顶层文件树/构建清单/测试目录/架构特征>",
      "monetizationHook": {
        "providerId": "<可选；若填写则必须来自 pending-radar.json 的 meta.validProviderIds>",
        "ctaText": "<不少于 4 字的部署/算力/API 行动按钮文案>",
        "reason": "<不少于 12 字的关联说明，解释为何该算力/API 适合运行此项目>"
      },
      "tags": ["2到5个简洁技术标签"]
    }
  ]
}
```

### 第 4 步：跑通双护栏校验直到全绿
每次写完文件后，**必须**执行以下命令并确保退出码为 `0`：

```bash
pnpm run validate && pnpm run check:grok-boundary
```

- 如果 `pnpm run validate` 报错：按提示修复缺失字段、字数不足、占位符、`providerId` 非法或快照数字/URL 漂移问题。
- 如果 `pnpm run check:grok-boundary` 报错：说明误改动了 `data/curated/` 与 `data/inbox/` 以外的文件，立刻用 `git checkout -- <file>`（或删除误建的未追踪文件）还原，直到全部通过！
