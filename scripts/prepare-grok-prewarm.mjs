#!/usr/bin/env node
/**
 * Deterministic Grok Module 6 work-order generator (`pnpm run grok:prepare-prewarm`).
 *
 * Builds `data/inbox/pending-prewarm.json` with high-traffic AI developer websites and
 * trending GitHub repositories so Grok can populate `data/curated/prewarmed-audits/<slug>.json`
 * for sub-millisecond SQLite cache hits in `packages/live-gateway/`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const HIGH_TRAFFIC_SEO_TARGETS = [
  {
    slug: 'alpha-radar-hub-seo-geo',
    kind: 'seo-geo',
    target: 'https://zghmvpgoogle.github.io/alpha-radar-hub/',
    suggestedTitle: 'Alpha Radar Hub 官网 AI-SEO 与 GEO 预热体检',
    recommendedProviderId: 'runpod',
  },
  {
    slug: 'docs-anthropic-com-seo-geo',
    kind: 'seo-geo',
    target: 'https://docs.anthropic.com/',
    suggestedTitle: 'Anthropic Claude 开发者文档站 AI-SEO 与 GEO 预热体检',
    recommendedProviderId: 'anthropic',
  },
  {
    slug: 'openrouter-ai-seo-geo',
    kind: 'seo-geo',
    target: 'https://openrouter.ai/',
    suggestedTitle: 'OpenRouter 模型聚合网关 AI-SEO 与 GEO 预热体检',
    recommendedProviderId: 'openrouter',
  },
  {
    slug: 'runpod-io-seo-geo',
    kind: 'seo-geo',
    target: 'https://www.runpod.io/',
    suggestedTitle: 'RunPod 云 GPU 平台官网 AI-SEO 与 GEO 预热体检',
    recommendedProviderId: 'runpod',
  },
  {
    slug: 'deepseek-com-seo-geo',
    kind: 'seo-geo',
    target: 'https://www.deepseek.com/',
    suggestedTitle: 'DeepSeek 官网 AI-SEO 与 GEO 预热体检',
    recommendedProviderId: 'deepseek',
  },
];

const HIGH_TRAFFIC_REPO_TARGETS = [
  {
    slug: 'vllm-project-vllm-repo',
    kind: 'github-repo',
    target: 'vllm-project/vllm',
    suggestedTitle: 'vLLM 推理引擎仓库防套壳审计与云 GPU 部署预热档案',
    recommendedProviderId: 'vastai',
  },
  {
    slug: 'sgl-project-sglang-repo',
    kind: 'github-repo',
    target: 'sgl-project/sglang',
    suggestedTitle: 'SGLang 高性能推理框架仓库防套壳审计预热档案',
    recommendedProviderId: 'runpod',
  },
  {
    slug: 'ggml-org-llama-cpp-repo',
    kind: 'github-repo',
    target: 'ggml-org/llama.cpp',
    suggestedTitle: 'llama.cpp 端侧与边缘推理引擎防套壳审计预热档案',
    recommendedProviderId: 'hetzner',
  },
];

function readJsonSafe(filePath) {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

export function slugifyRepo(repoFullName) {
  return (
    String(repoFullName || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') + '-repo'
  );
}

export function loadExistingPrewarmedAudits(prewarmDir) {
  const map = new Map();
  if (!fs.existsSync(prewarmDir)) return map;
  for (const file of fs.readdirSync(prewarmDir).filter((f) => f.endsWith('.json')).sort()) {
    const parsed = readJsonSafe(path.join(prewarmDir, file));
    if (!parsed) continue;
    const slug = parsed.slug || file.replace(/\.json$/, '');
    map.set(slug, {
      slug,
      kind: parsed.kind,
      target: parsed.target,
      updatedAt: parsed.updatedAt || '',
      overallScore: parsed.overallScore ?? null,
    });
  }
  return map;
}

export function prepareGrokPrewarmWorkOrder(rootDir = ROOT_DIR, options = {}) {
  const prewarmDir = path.join(rootDir, 'data', 'curated', 'prewarmed-audits');
  const radarDir = path.join(rootDir, 'data', 'curated', 'radar');
  const monetizationPath = path.join(rootDir, 'config', 'monetization.json');
  const outPath = options.outPath || path.join(rootDir, 'data', 'inbox', 'pending-prewarm.json');

  const monetization = readJsonSafe(monetizationPath) || { providers: {} };
  const allowedProviderIds = Object.keys(monetization.providers || {}).sort();
  const existing = loadExistingPrewarmedAudits(prewarmDir);

  const candidates = [...HIGH_TRAFFIC_SEO_TARGETS, ...HIGH_TRAFFIC_REPO_TARGETS];

  // Append top GitHub repos from latest curated radar issue
  if (fs.existsSync(radarDir)) {
    const radarFiles = fs
      .readdirSync(radarDir)
      .filter((f) => f.endsWith('.json'))
      .sort()
      .reverse();
    if (radarFiles.length > 0) {
      const latestRadar = readJsonSafe(path.join(radarDir, radarFiles[0]));
      for (const entry of latestRadar?.entries || []) {
        if (entry?.kind !== 'github-alpha') continue;
        const m = String(entry.sourceUrl || '').match(/^https?:\/\/github\.com\/([^/]+\/[^/]+)/i);
        if (!m) continue;
        const fullName = m[1].replace(/\.git$/, '');
        const slug = slugifyRepo(fullName);
        if (candidates.some((c) => c.slug === slug)) continue;
        candidates.push({
          slug,
          kind: 'github-repo',
          target: fullName,
          suggestedTitle: `${fullName} 开源黑马仓库防套壳预热审计档案`,
          recommendedProviderId: entry.monetizationHook?.providerId || 'runpod',
          radarAnchor: {
            id: entry.id,
            wrapperRiskScore: entry.wrapperRiskScore,
            verdictTag: entry.verdictTag,
            verifiedStats: entry.verifiedStats,
          },
        });
      }
    }
  }

  const today = new Date().toISOString().slice(0, 10);
  const items = candidates.map((c) => {
    const existingItem = existing.get(c.slug);
    return {
      ...c,
      status: existingItem ? 'done' : 'pending',
      existingUpdatedAt: existingItem?.updatedAt || null,
      outputPath: `data/curated/prewarmed-audits/${c.slug}.json`,
      lockedFields: {
        slug: c.slug,
        kind: c.kind,
        target: c.target,
      },
    };
  });

  const payload = {
    meta: {
      module: 'module-6-prewarmed-audits',
      generatedAt: new Date().toISOString(),
      date: today,
      totalCandidates: items.length,
      pendingCount: items.filter((i) => i.status === 'pending').length,
      doneCount: items.filter((i) => i.status === 'done').length,
      allowedProviderIds,
      outputDirectory: 'data/curated/prewarmed-audits/',
      safetyNotes: [
        'Every file MUST match CuratedPrewarmedAuditSchema and pass `pnpm run validate`.',
        'Strictly forbid <script>, javascript:, eval(, innerHTML, and TODO/TBD placeholders.',
        'Store JSON-LD remediation inside `remediationTemplates.jsonLdObject` as pure JSON.',
      ],
    },
    items,
  };

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  return { outPath, payload };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  try {
    const { outPath, payload } = prepareGrokPrewarmWorkOrder(ROOT_DIR);
    console.log(
      `[grok:prepare-prewarm] Wrote ${path.relative(ROOT_DIR, outPath)} (${payload.meta.pendingCount} pending, ${payload.meta.doneCount} done).`,
    );
  } catch (err) {
    console.error(`[grok:prepare-prewarm] Error: ${err.message}`);
    process.exit(1);
  }
}
