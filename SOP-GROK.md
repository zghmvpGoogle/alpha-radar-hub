# SOP-GROK：Alpha Radar Hub 七模块内容填空与定时自动化流水线手册

> **给 Grok（如 `Grok 4.7 Fast (xhigh)`）的铁律（严禁违背）：**
> 1. **写权限严格限定在 `data/curated/`、`data/inbox/` 与 `data/snapshots/` 三个目录内。**
> 2. **严禁改动任何源码、配置文件、脚本、样式、工作流或测试文件**（包括 `src/`、`scripts/`、`config/`、`tests/`、`extensions/`、`public/`、`.github/`、`astro.config.mjs`、`package.json` 等）。任何越界修改都会被 `pnpm run check:grok-boundary` 直接阻断。
> 3. **严禁心算或编造任何价格数字、Star 数、增速、雷达 ID、SHA256、下载地址或项目 URL！** 所有锁死指标必须 100% 原样复制自 `data/inbox/*.json` 与 `data/snapshots/*.json`。
> 4. **严禁出现占位符字样**（出现即校验失败）：
>    `TODO`、`TBD`、`FIXME`、`Lorem ipsum`、`XXX`、`placeholder`、`[insert ...]`、`待补充`、`待完善`、`占位文本`、`示例文案`。
> 5. **播客口语对白严禁包含 Markdown 符号**（`#`、`**`、`[text](url)`），确保 `edge-tts` 朗读自然干净。
> 6. **微插件落地页 `presetConfig` 与视觉套卡 `cards/*.json` 均仅允许纯静态声明式 JSON 数据**，严禁包含 `<script>`、`javascript:`、`eval(`、`Function(`、`onerror=`、`onload=`、`document.write(`、`innerHTML` 等任何可执行代码片段。

---

## 两条标准自动化调度流水线（一键调用）

### 流水线 A：每日巡航（Daily Cruise — 雷达 + 播客 + 增量对比）
每日定时唤醒 Grok 后，按以下三步零失误跑通：

```bash
# 1. 一次性刷新价格与开源快照，并生成当日全部六类待填工单
pnpm run grok:daily-init
```

```text
# 2. Grok 阅读 data/inbox/ 下的工单，按下方六大模块 Schema 填空：
#    - data/inbox/pending-radar.json       -> 写入 data/curated/radar/<YYYY-MM-DD>.json
#    - data/inbox/pending-podcast.json     -> 写入 data/curated/podcasts/<YYYY-MM-DD>.json
#    - data/inbox/pending-comparisons.json -> 择优挑 1~2 篇 pending 写入 data/curated/comparisons/<slug>.json
#    - data/inbox/pending-extensions.json  -> 如有 pending / needs-refresh 条目，写入 data/curated/extensions/<slug>.json
#    - data/inbox/pending-cards.json       -> 择优挑 1 套 pending 写入 data/curated/cards/<slug>.json
#    - data/inbox/pending-prewarm.json     -> 择优挑 1~2 个热门目标写入 data/curated/prewarmed-audits/<slug>.json
```

```bash
# 3. 自动合成未发布播客 MP3 并上传 GitHub Release -> 全量校验/边界/单测/构建 -> 仅提交 data/ 并推送上线
pnpm run grok:publish
# （如需演练不提交推送，可先运行：pnpm run grok:publish -- --dry-run）
```

### 流水线 B：周末批量清零额度（Weekend Batch Quota Burn — 长尾对比指南）
用于集中消耗每周剩余 Grok 额度，持续扩充 25+ 篇高 SEO 价值算力/API 长尾对比页：

```bash
# 1. 刷新实时价格快照，并生成至多 15 个未覆盖的 pending 对比、微插件与视觉套卡工单
pnpm run grok:batch-init
```

```text
# 2. Grok 读取 data/inbox/pending-comparisons.json 与 data/inbox/pending-cards.json 中
#    status === "pending" 的条目，分别写入 data/curated/comparisons/<slug>.json 与 data/curated/cards/<slug>.json
```

```bash
# 3. 统一执行校验、边界拦截、单测、构建与仅 data/ 自动推送部署
pnpm run grok:publish
```

---

## 模块一：长尾算力与 API 深度对比填空规范

- **工单来源**：`data/inbox/pending-comparisons.json`（由 `pnpm run grok:prepare-comparisons` 或 `grok:batch-init` 生成，候选池覆盖 25+ 组真实 GPU×GPU、LLM×LLM、自建显存回本组合）。
- **输出路径**：`data/curated/comparisons/<slug>.json`（文件名必须与 `slug` 及 `meta.allowedSlugs` 完全一致）。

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

---

## 模块二：每日开源黑马与限免工具雷达防套壳规范

- **工单来源**：`data/inbox/pending-radar.json`（由 `pnpm run grok:prepare-radar` 生成）。
- **输出路径**：`data/curated/radar/<YYYY-MM-DD>.json`（每期至少 **4 条**，推荐精选 **6~10 条**）。
- **锁死字段（`lockedFields`）**：`id`、`kind`、`sourceUrl`、`verifiedStats` **必须 100% 原样复制**。
- **防套壳评分标准（`wrapperRiskScore`，1~10 整数）**：
  - `1 ~ 3`（**硬核原创**）：具备扎实底层工程源码、构建清单与测试目录；通常对应 `hardcore-alpha`。
  - `4 ~ 6`（**实用封装**）：在成熟生态之上提供高价值工作流或工程工具；通常对应 `practical-tool` 或 `watch-only`。
  - `7 ~ 10`（**套壳预警**）：纯文档列表、空壳仓库或零源码诱导下载；通常对应 `wrapper-warning` 或 `watch-only`。

```json
{
  "date": "YYYY-MM-DD",
  "dailySummary": "<不少于 40 字的当期雷达综述>",
  "entries": [
    {
      "id": "<原样复制 lockedFields.id>",
      "kind": "github-alpha | show-hn-tool | deal-alert",
      "title": "<项目名称或清晰双语标题>",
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
      "codeAuditNotes": "<不少于 45 字的防套壳代码特征评语，必须明确引用顶层文件树/构建清单/测试目录>",
      "monetizationHook": {
        "providerId": "<可选；若填写则必须来自 meta.validProviderIds>",
        "ctaText": "<不少于 4 字的行动按钮文案>",
        "reason": "<不少于 12 字的关联说明>"
      },
      "tags": ["2到5个简洁技术标签"]
    }
  ]
}
```

---

## 模块三：双人对谈技术微播客脚本规范

- **工单来源**：`data/inbox/pending-podcast.json`（由 `pnpm run grok:prepare-podcast` 生成）。
- **输出路径**：`data/curated/podcasts/<YYYY-MM-DD>.json`。
- **关键校验红线**：
  1. `slug`（`episode-YYYY-MM-DD`）、`date`、`episodeNumber`、`featuredRadarIds` 必须原样来自工单 `lockedFields`；
  2. `monetizationProviderIds` 中的每个 ID 必须存在于 `config/monetization.json`；
  3. `dialogue` 必须包含 **不少于 10 轮**、`host_a`（林远）与 `host_b`（苏岚）交替对谈，每轮 `text` **不少于 20 字**，全部对白总字数严格控制在 **1000 ~ 2800 字** 之间；
  4. `dialogue[].text` 必须为自然口语中文，**严禁出现 `#`、`**`、`[text](url)` 等 Markdown 符号**或任何占位符；
  5. 写完草稿后暂不手动伪造 `audio` 字段，直接运行 `pnpm run validate -- --allow-unsynthesized` 校验草稿，然后交由 `pnpm run podcast:publish-audio`（或 `pnpm run grok:publish`）通过本地 `uv + edge-tts + mutagen` 自动合成 MP3、上传至 GitHub Release `podcast-audio` 并回写 `audio` 元数据。

```json
{
  "slug": "episode-YYYY-MM-DD",
  "date": "YYYY-MM-DD",
  "episodeNumber": 1,
  "title": "<不少于 12 字的播客单集标题>",
  "subtitle": "<不少于 16 字的副标题>",
  "summary": "<不少于 60 字的单集简介，引用真实价格与雷达项目>",
  "featuredRadarIds": ["<原样复制 lockedFields.featuredRadarIds>"],
  "monetizationProviderIds": ["runpod", "openrouter", "deepseek"],
  "dialogue": [
    {
      "speaker": "host_a",
      "speakerName": "林远",
      "text": "<不少于 20 字的自然中文口语，严禁 Markdown 符号>"
    },
    {
      "speaker": "host_b",
      "speakerName": "苏岚",
      "text": "<不少于 20 字的自然中文口语，严禁 Markdown 符号>"
    }
  ]
}
```

---

## 模块四：微插件与技能落地页填空规范

- **工单来源**：`data/inbox/pending-extensions.json`（由 `pnpm run grok:prepare-extensions` 生成，自动接入 `grok:daily-init` 与 `grok:batch-init`）。
- **输出路径**：`data/curated/extensions/<slug>.json`（文件名必须与 `slug` 及 `artifactId` 一致）。
- **锁死字段（`lockedFields`）**：`slug`、`artifactId`、`kind`、`version`、`downloadUrl`、`sha256` **必须 100% 原样复制自工单与 `data/snapshots/extension-artifacts.json`**。
- **声明式安全红线（`presetConfig`）**：
  - 仅允许静态白名单字段：`supportedHosts`（字符串数组）、`selectors`（字符串数组）、`sampleCommand`（字符串）、`defaultPreset`（仅字符串/数字/布尔键值对象）；
  - **严禁出现任何可执行代码或脚本注入片段**（`<script>`、`javascript:`、`eval(`、`Function(`、`onerror=`、`onload=`、`document.write(`、`innerHTML`），确保 Grok 绝无可能写坏油猴脚本或扩展核心代码。

```json
{
  "slug": "<原样复制 lockedFields.slug>",
  "artifactId": "<原样复制 lockedFields.artifactId>",
  "kind": "userscript | vscode-extension | chrome-mv3-zip | agent-skill",
  "title": "<不少于 10 字的清晰中文产品标题>",
  "tagline": "<不少于 16 字的一句话卖点>",
  "summary": "<不少于 50 字的功能亮点与适用说明>",
  "version": "<原样复制 lockedFields.version>",
  "downloadUrl": "<原样复制 lockedFields.downloadUrl>",
  "sha256": "<原样复制 lockedFields.sha256>",
  "installSteps": [
    "<至少 3 步，每步不少于 8 字的清晰安装指引>"
  ],
  "useCases": [
    "<至少 3 条，每条不少于 12 字的真实使用场景>"
  ],
  "monetizationProviderId": "<必须来自 meta.allowedProviderIds>",
  "faqs": [
    {
      "question": "<不少于 8 字的高频疑问>",
      "answer": "<不少于 25 字的准确回答>"
    }
  ],
  "presetConfig": {
    "supportedHosts": ["github.com"],
    "selectors": ["table"],
    "sampleCommand": "code --install-extension alpha-compute-vscode-0.1.0.vsix",
    "defaultPreset": {
      "offlineCapable": true
    }
  }
}
```

---

## 模块五：3:4 视觉情报套卡与多平台文案包填空规范

- **工单来源**：`data/inbox/pending-cards.json`（由 `pnpm run grok:prepare-cards` 生成，已自动接入 `grok:daily-init` 与 `grok:batch-init`）。
- **输出路径**：`data/curated/cards/<slug>.json`（文件名必须与 `slug` 一致）。
- **事实锁死红线**：所有对比数值、Star 数、防套壳评分、关联 `sourceRefs`（`comparisonSlugs` / `radarIds`）与来源 URL **必须 100% 取自工单 `lockedFacts`**，严禁心算或编造外部链接。
- **关键校验红线**：
  1. `theme` 必须为 `cyber-emerald` | `midnight-amber` | `editorial-slate`；
  2. `slides` 必须为 **4~6 张**顺序编号（`slideNumber: 1..N`）的 3:4 视觉卡片，每张包含 `kind`（`cover | metric-battle | audit-breakdown | verdict-cta`）、`kicker`、`headline`、`footerNote`，以及 `bullets`（>= 2 条）或 `metricRows`（>= 2 行）；
  3. `monetizationProviderId` 必须存在于 `config/monetization.json`；
  4. `socialCopy` 多平台分发文案包硬指标：`xiaohongshuTitle` 不超过 **20 字**、`xiaohongshuBody` **>= 60 字**、`wechatMarkdown` **>= 100 字**、`xThread` **3~6 条且单条 <= 270 字符**、`devtoMarkdown` **>= 120 字**；
  5. 全文严禁出现 `<script>`、`javascript:`、`eval(`、`innerHTML` 等可执行代码及任何 TODO/占位符；
  6. 写完校验通过并构建后，可在本地运行 `pnpm run cards:render-png -- --upload-release` 通过 Ego Lite 自动导出高清 3:4 PNG 套图包上传至公开 Release `social-card-decks`。

```json
{
  "slug": "<与文件名一致的 kebab-case slug>",
  "date": "YYYY-MM-DD",
  "title": "<不少于 10 字的套卡主标题>",
  "subtitle": "<不少于 14 字的套卡副标题>",
  "theme": "cyber-emerald | midnight-amber | editorial-slate",
  "sourceRefs": {
    "comparisonSlugs": ["<来自 lockedFacts 的真实 comparison slug>"],
    "radarIds": ["<来自 lockedFacts 的真实 radar entry id>"]
  },
  "slides": [
    {
      "slideNumber": 1,
      "kind": "cover",
      "kicker": "ALPHA RADAR HUB · BRIEFING",
      "headline": "<不少于 6 字的卡片大标题>",
      "bullets": ["<至少 2 条提炼要点，引用真实快照数字>"],
      "footerNote": "数据源：公开快照"
    },
    {
      "slideNumber": 2,
      "kind": "metric-battle",
      "kicker": "SLIDE 02 · 硬核数值对比",
      "headline": "<核心指标对撞标题>",
      "metricRows": [
        {
          "label": "对比指标",
          "leftValue": "$0.28",
          "rightValue": "$2.50",
          "highlight": "便宜 88.8%"
        },
        {
          "label": "月度账单",
          "leftValue": "$154.98",
          "rightValue": "$2,456.25",
          "highlight": "省 93.69%"
        }
      ],
      "footerNote": "alpha.19970128.xyz/"
    }
  ],
  "monetizationProviderId": "<必须来自 meta.allowedProviderIds>",
  "socialCopy": {
    "xiaohongshuTitle": "<6~20 字小红书爆款标题>",
    "xiaohongshuBody": "<不少于 60 字的小红书正文与标签>",
    "wechatMarkdown": "<不少于 100 字的微信公众号深度 Markdown>",
    "xThread": [
      "<第 1 条推文，20~270 字符>",
      "<第 2 条推文，20~270 字符>",
      "<第 3 条推文，20~270 字符>"
    ],
    "devtoMarkdown": "<不少于 120 字的 Dev.to 英文/双语深度拆解 Markdown>"
  }
}
```

---

## 模块六：高频热门目标离线预热缓存库规范（Live Gateway 毫秒级命中）

- **工单来源**：`data/inbox/pending-prewarm.json`（由 `pnpm run grok:prepare-prewarm` 生成，已自动接入 `grok:daily-init` 与 `grok:batch-init`）。
- **输出路径**：`data/curated/prewarmed-audits/<slug>.json`（文件名必须与 `slug` 及工单 `lockedFields.slug` 一致）。
- **核心用途**：`packages/live-gateway/` 启动时自动将所有预热档案同步至本地 `node:sqlite` `prewarmed_audits` 表，公网 API 与远程 MCP 命中即毫秒级返回，同时作为主站 `/live-audit/` 在公网穿透未配置时的真实演示数据。
- **关键校验红线**：
  1. `kind` 仅允许 `seo-geo`（`target` 必须为公网 `https://` URL，严禁指向私网/回环）或 `github-repo`（`target` 必须为 `owner/repo`）；
  2. `overallScore` 为 `0..100` 整数，`grade` 为 `A+ | A | B | C | D | F`，`summary` 不少于 40 字，`highlights` 为 `2..6` 条；
  3. `recommendedProviderId` 必须存在于 `config/monetization.json`；
  4. `remediationTemplates` 必须为纯声明式文本/JSON 对象（JSON-LD 必须以纯对象放入 `jsonLdObject`，**严禁包含 `<script>`、`javascript:`、`eval(`、`innerHTML` 或任何占位符**）。

```json
{
  "slug": "<与文件名一致的 kebab-case slug>",
  "kind": "seo-geo | github-repo",
  "target": "https://example.com/ 或 owner/repo",
  "title": "<不少于 8 字的预热体检档案标题>",
  "updatedAt": "YYYY-MM-DD",
  "overallScore": 88,
  "grade": "A",
  "summary": "<不少于 40 字的真实审计结论摘要>",
  "highlights": [
    "<至少 2 条核心发现，每条不少于 10 字>"
  ],
  "recommendedProviderId": "<必须来自 config/monetization.json>",
  "auditPayload": {
    "categoryScores": {},
    "signals": {}
  },
  "remediationTemplates": {
    "llmsTxt": "# Site Name...",
    "robotsTxt": "User-agent: GPTBot\nAllow: /"
  }
}
```

---

### 流水线 C：英文全球长尾矩阵批处理（Mon–Thu Night English Export — Module 7）
用于持续扩充 `/en/compare/*` 全球开发者英文深度对比页，并与中文版共享同一套 370+ 候选池与 14 天 + >5% 价格漂移重审规则：

```bash
# 1. 刷新实时价格快照，并生成至多 12 篇待填英文深度对比（data/inbox/pending-comparisons-en.json）与预热工单
pnpm run grok:en-batch-init
```

```text
# 2. Grok 读取 data/inbox/pending-comparisons-en.json 中 status === "pending" 的工单，
#    严格用自然工程英文写入 data/curated/comparisons-en/<slug>.json（严禁任何中文 CJK 字符）
```

```bash
# 3. 统一校验、边界检查、单测、构建并仅提交 data/ 推送上线（deploy.yml 会自动触发 IndexNow 提交）
pnpm run grok:publish
```

---

## 模块七：英文全球长尾对比矩阵（`/en/compare/<slug>/`）

- **工单来源**：`data/inbox/pending-comparisons-en.json`（由 `pnpm run grok:prepare-comparisons-en`、`grok:daily-init`、`grok:batch-init` 或 `grok:en-batch-init` 生成）。
- **输出路径**：`data/curated/comparisons-en/<slug>.json`（文件名必须与 `slug` 及 `meta.allowedSlugs` 完全一致）。
- **英文模块硬性红线（Zod + CJK 守卫）**：
  1. 必须包含 `"lang": "en"`、ISO `"publishedAt": "YYYY-MM-DD"`、ISO `"updatedAt": "YYYY-MM-DD"`，以及至少 **2 条** `"takeaways"`（每条 ≥ 16 字符）；
  2. 全文（标题、副标题、摘要、结论、表格、建议、FAQ、指标标签）**严禁出现任何中文 CJK 字符（`\u4e00-\u9fff`）**，且严禁占位符（`TODO`、`TBD`、`lorem ipsum`、`[insert...]`）；
  3. `verifiedMetrics` 必须 100% 原样复制自工单，严格通过 `data/snapshots/gpu-pricing.json` 与 `data/snapshots/llm-pricing.json` 数值核对；
  4. `comparisonTable.rows` ≥ 3 行、`recommendations` ≥ 2 条、`faqs` ≥ 2 条。

---

## 故障自愈速查表

| 报错来源 | 典型原因 | 修复方法 |
| --- | --- | --- |
| `pnpm run validate` | 数值漂移、字数不达标、出现 Markdown 符号或占位符、缺少 `audio` | 按错误路径逐项修正；若播客草稿尚未合成，先运行 `pnpm run podcast:publish-audio` |
| `pnpm run check:grok-boundary` | 误改动了 `data/` 以外的源码或配置文件 | 执行 `git checkout -- <file>` 或删除误建的未追踪文件，直到通过 |
| `pnpm run grok:publish` | 单测、构建失败或暂存区混入非 `data/` 文件 | 先修复数据错误并执行 `git reset HEAD` 清空异常暂存，再重新运行 `pnpm run grok:publish` |
