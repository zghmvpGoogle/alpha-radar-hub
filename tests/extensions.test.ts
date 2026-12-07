import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import {
  buildExtensions,
  parseSkillFrontmatter,
  validateUserScriptHeader,
} from '../scripts/build-extensions.mjs';
import {
  classifyGreasyForkState,
  getPublicUserscriptUrls,
} from '../scripts/ego-assist-greasyfork.mjs';
import {
  findForbiddenCodeSnippets,
  validateExtensionAgainstSnapshot,
} from '../scripts/validate-curated.mjs';
import { getDistributionChannels, getMonetizationConfig } from '../src/lib/monetization';
import { auditVramAndGpus } from '../extensions/skills/cloud-gpu-vram-auditor/scripts/vram_audit.mjs';
import {
  auditEntryList,
  auditLocalRepo,
} from '../extensions/skills/open-source-wrapper-auditor/scripts/wrapper_audit.mjs';

const ROOT = process.cwd();

function loadUserscriptApi(relPath) {
  const code = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
  const mod = { exports: {} };
  const sandbox = {
    module: mod,
    exports: mod.exports,
    URL,
    console,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox, { filename: relPath });
  return { code, api: mod.exports };
}

describe('Product Line A: Userscripts metadata & pure functions', () => {
  it('validates UserScript metadata blocks on all 3 built public userscripts', () => {
    const slugs = [
      'llm-cost-inline-estimator',
      'github-anti-wrapper-badge',
      'web-table-clean-exporter',
    ];
    for (const slug of slugs) {
      const filePath = path.join(ROOT, 'public', 'userscripts', `${slug}.user.js`);
      expect(fs.existsSync(filePath)).toBe(true);
      const code = fs.readFileSync(filePath, 'utf8');
      const check = validateUserScriptHeader(code, slug);
      expect(check.errors).toEqual([]);
      expect(check.ok).toBe(true);
      expect(check.meta?.grants).toContain('none');
      expect(check.meta?.fields.downloadURL).toBe(
        `https://zghmvpgoogle.github.io/alpha-radar-hub/userscripts/${slug}.user.js`,
      );
      expect(check.meta?.fields.updateURL).toBe(
        `https://zghmvpgoogle.github.io/alpha-radar-hub/userscripts/${slug}.user.js`,
      );
    }
  });

  it('llm-cost-inline-estimator gates pages properly and estimates VRAM & API cost accurately', () => {
    const { api } = loadUserscriptApi('public/userscripts/llm-cost-inline-estimator.user.js');
    expect(api.isAiRelatedPage('https://huggingface.co/meta-llama/Llama-3.3-70B-Instruct', '', '')).toBe(true);
    expect(api.isAiRelatedPage('https://openrouter.ai/models', 'Models', '')).toBe(true);
    expect(api.isAiRelatedPage('https://github.com/vllm-project/vllm', 'vLLM inference engine', '')).toBe(true);
    expect(api.isAiRelatedPage('https://github.com/octocat/hello-world', 'My recipes list', '')).toBe(false);
    expect(api.isAiRelatedPage('https://github.com/settings/profile', 'Settings', '')).toBe(false);

    expect(api.detectParamsBillions('Qwen/Qwen2.5-32B-Instruct')).toBe(32);
    expect(api.detectParamsBillions('deepseek-ai/DeepSeek-V3-671B')).toBe(671);

    const vram70 = api.estimateVramGb(70, 'INT4', 8192, 2);
    expect(vram70.totalVramGb).toBeGreaterThan(44);
    expect(vram70.totalVramGb).toBeLessThan(55);
    const gpu = api.recommendGpuTier(vram70.totalVramGb);
    expect(gpu).not.toBeNull();
    expect(gpu.totalVramGb).toBeGreaterThanOrEqual(vram70.totalVramGb);

    const apiCost = api.estimateMonthlyApiCost(10000, 2000, 500, 0.28, 0.42);
    expect(apiCost.monthlyUsd).toBeCloseTo(231, 0);
  });

  it('github-anti-wrapper-badge distinguishes hardcore repos from docs-only wrappers', () => {
    const { api } = loadUserscriptApi('public/userscripts/github-anti-wrapper-badge.user.js');
    expect(api.isGithubRepoRootPath('/vllm-project/vllm')).toBe(true);
    expect(api.isGithubRepoRootPath('/vllm-project/vllm/issues')).toBe(false);
    expect(api.isGithubRepoRootPath('/settings/tokens')).toBe(false);

    const hardcore = api.auditRepoFileEntries([
      'src',
      'tests',
      '.github',
      'pyproject.toml',
      'CMakeLists.txt',
      'LICENSE',
      'README.md',
    ]);
    expect(hardcore.skeletonScore).toBeGreaterThanOrEqual(80);
    expect(hardcore.wrapperRiskScore).toBeLessThanOrEqual(3);
    expect(hardcore.verdictCode).toBe('hardcore-alpha');

    const wrapper = api.auditRepoFileEntries(['README.md', 'docs', 'assets'], {
      description: 'Curated awesome list of prompt templates',
    });
    expect(wrapper.skeletonScore).toBeLessThanOrEqual(25);
    expect(wrapper.wrapperRiskScore).toBeGreaterThanOrEqual(8);
    expect(wrapper.verdictCode).toBe('wrapper-warning');
  });

  it('web-table-clean-exporter cleans currency/whitespace and exports CSV, Markdown, and JSON', () => {
    const { api } = loadUserscriptApi('public/userscripts/web-table-clean-exporter.user.js');
    expect(api.cleanCellValue('  $1,280.50 \n ', { normalizeWhitespace: true, stripCurrency: true })).toBe('1280.50');
    expect(api.cleanCellValue('¥99.00', { normalizeWhitespace: true, stripCurrency: true })).toBe('99.00');
    expect(api.cleanCellValue('RTX 4090, 24GB', { normalizeWhitespace: true, stripCurrency: true })).toBe('RTX 4090, 24GB');

    const headers = ['GPU', 'Monthly'];
    const rows = [
      ['RTX 4090, 24GB', '277.4'],
      ['A100 | 80GB', '678.9'],
    ];
    const csv = api.tableMatrixToCsv(headers, rows);
    expect(csv).toContain('"RTX 4090, 24GB",277.4');

    const md = api.tableMatrixToMarkdown(headers, rows);
    expect(md).toContain('| GPU | Monthly |');
    expect(md).toContain('| A100 \\| 80GB | 678.9 |');

    const parsedJson = JSON.parse(api.tableMatrixToJson(headers, rows));
    expect(parsedJson).toHaveLength(2);
    expect(parsedJson[0].Monthly).toBe('277.4');
  });
});

describe('Product Line B: VS Code Extension (.vsix) & Chrome MV3 Offline Package', () => {
  it('validates VS Code manifest, pure calculations, and produces a valid .vsix archive', () => {
    const vscodeDir = path.join(ROOT, 'extensions', 'vscode-alpha-compute');
    const pkg = JSON.parse(fs.readFileSync(path.join(vscodeDir, 'package.json'), 'utf8'));
    expect(pkg.name).toBe('alpha-compute-vscode');
    expect(pkg.engines?.vscode).toMatch(/^\^1\./);
    expect(pkg.contributes?.commands?.length).toBeGreaterThanOrEqual(3);

    // Build into an isolated temp directory to verify real .vsix creation without polluting git
    const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'alpha-ext-test-'));
    try {
      const manifest = buildExtensions({ rootDir: ROOT, outDir: tmpOut, skipPublicWrite: true });
      const vsixArtifact = manifest.artifacts.find((a) => a.kind === 'vscode-extension');
      expect(vsixArtifact).toBeDefined();
      const vsixPath = path.join(tmpOut, vsixArtifact.filename);
      expect(fs.existsSync(vsixPath)).toBe(true);
      expect(vsixArtifact.bytes).toBeGreaterThan(2000);

      const zipListing = execFileSync('unzip', ['-l', vsixPath], { encoding: 'utf8' });
      expect(zipListing).toContain('extension/package.json');
      expect(zipListing).toContain('extension/extension.js');
      expect(zipListing).toContain('extension.vsixmanifest');
    } finally {
      fs.rmSync(tmpOut, { recursive: true, force: true });
    }
  });

  it('validates Chrome MV3 manifest compliance and real PNG icons', () => {
    const mv3Dir = path.join(ROOT, 'extensions', 'chrome-mv3-alpha-compute');
    const manifest = JSON.parse(fs.readFileSync(path.join(mv3Dir, 'manifest.json'), 'utf8'));
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.permissions).toEqual([]);
    expect(fs.existsSync(path.join(mv3Dir, manifest.action.default_popup))).toBe(true);

    for (const size of ['16', '48', '128']) {
      const iconPath = path.join(mv3Dir, manifest.icons[size]);
      expect(fs.existsSync(iconPath)).toBe(true);
      const header = fs.readFileSync(iconPath).subarray(0, 4);
      expect(header.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBe(true);
    }
  });
});

describe('Product Line C: Agent Skills frontmatter & zero-dependency CLIs', () => {
  it('validates SKILL.md frontmatter for both Agent Skills', () => {
    for (const skillName of ['cloud-gpu-vram-auditor', 'open-source-wrapper-auditor']) {
      const mdPath = path.join(ROOT, 'extensions', 'skills', skillName, 'SKILL.md');
      expect(fs.existsSync(mdPath)).toBe(true);
      const fm = parseSkillFrontmatter(fs.readFileSync(mdPath, 'utf8'));
      expect(fm?.name).toBe(skillName);
      expect(fm?.description.length).toBeGreaterThan(30);
      expect(fm?.version).toMatch(/^\d+\.\d+\.\d+$/);
    }
  });

  it('runs cloud-gpu-vram-auditor and open-source-wrapper-auditor pure audit engines', () => {
    const vramReport = auditVramAndGpus({
      paramsBillions: 70,
      quantization: 'INT4',
      contextLength: 8192,
      concurrency: 2,
    });
    expect(vramReport.vram.totalVramGb).toBeGreaterThan(44);
    expect(vramReport.bestRecommendation).not.toBeNull();
    expect(vramReport.bestRecommendation.monthlyUsd).toBeGreaterThan(0);

    const localAudit = auditLocalRepo(ROOT);
    expect(localAudit.skeletonScore).toBeGreaterThanOrEqual(75);
    expect(localAudit.verdictTag).toBe('hardcore-alpha');

    const docsOnly = auditEntryList(['README.md', 'LICENSE']);
    expect(docsOnly.signals.isLikelyDocsOrListOnly).toBe(true);
    expect(docsOnly.verdictTag).toBe('wrapper-warning');
  });
});

describe('Grok Module 4 Zod guardrails & declarative safety rules', () => {
  const snapshot = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'data', 'snapshots', 'extension-artifacts.json'), 'utf8'),
  );
  const monetization = getMonetizationConfig();

  function loadFirstCuratedExtension() {
    return JSON.parse(
      fs.readFileSync(
        path.join(ROOT, 'data', 'curated', 'extensions', 'llm-cost-inline-estimator.json'),
        'utf8',
      ),
    );
  }

  it('accepts all real curated extension JSON files against snapshot', () => {
    const extDir = path.join(ROOT, 'data', 'curated', 'extensions');
    const files = fs.readdirSync(extDir).filter((f) => f.endsWith('.json'));
    expect(files.length).toBeGreaterThanOrEqual(6);
    for (const file of files) {
      const doc = JSON.parse(fs.readFileSync(path.join(extDir, file), 'utf8'));
      const errs = validateExtensionAgainstSnapshot(
        doc,
        path.basename(file, '.json'),
        snapshot,
        monetization,
      );
      expect(errs).toEqual([]);
    }
  });

  it('rejects executable code injection patterns in presetConfig or copy', () => {
    const payloads = [
      '<script>alert(1)</script>',
      'javascript:alert(1)',
      'eval("rm -rf")',
      'new Function("return 1")()',
      'img onerror=alert(1)',
    ];
    for (const bad of payloads) {
      const doc = loadFirstCuratedExtension();
      doc.presetConfig = { sampleCommand: bad };
      const hits = findForbiddenCodeSnippets(doc);
      expect(hits.length).toBeGreaterThan(0);
      const errs = validateExtensionAgainstSnapshot(
        doc,
        doc.slug,
        snapshot,
        monetization,
      );
      expect(errs.some((e) => e.includes('forbidden executable code pattern'))).toBe(true);
    }
  });

  it('rejects TODO/placeholder text and SHA256 drift', () => {
    const doc = loadFirstCuratedExtension();
    doc.summary =
      'TODO 待补充：这是一个专门用于验证守卫拦截机制的超长测试占位文本，总长度严格超过五十个字符，应该直接被 Zod 与占位符守卫拒绝拦截。';
    doc.sha256 = '0'.repeat(64);
    const errs = validateExtensionAgainstSnapshot(doc, doc.slug, snapshot, monetization);
    expect(errs.some((e) => e.includes('forbidden placeholder'))).toBe(true);
    expect(errs.some((e) => e.includes('sha256 mismatch'))).toBe(true);
  });

  it('exposes optional distribution channels and GreasyFork state classifier', () => {
    const channels = getDistributionChannels(monetization);
    expect(channels).toHaveProperty('greasyForkUrl');
    expect(channels).toHaveProperty('openVsxUrl');
    expect(channels).toHaveProperty('skillPayUrl');
    expect(channels).toHaveProperty('gumroadUrl');

    const urls = getPublicUserscriptUrls(ROOT);
    expect(urls).toHaveLength(3);
    expect(urls.every((u) => u.endsWith('.user.js'))).toBe(true);

    const cfState = classifyGreasyForkState({
      url: 'https://greasyfork.org/zh-CN/import',
      title: 'Just a moment...',
      hasCaptchaDom: true,
      hasSyncTextarea: false,
      hasSignInForm: false,
    });
    expect(cfState.hasCaptcha).toBe(true);
    expect(cfState.isLoggedIn).toBe(false);

    const okState = classifyGreasyForkState({
      url: 'https://greasyfork.org/zh-CN/import',
      title: '导入脚本 - Greasy Fork',
      hasCaptchaDom: false,
      hasSyncTextarea: true,
      hasSignInForm: false,
    });
    expect(okState.hasCaptcha).toBe(false);
    expect(okState.isLoggedIn).toBe(true);
  });
});
