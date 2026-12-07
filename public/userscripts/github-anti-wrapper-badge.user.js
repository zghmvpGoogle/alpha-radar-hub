// ==UserScript==
// @name         Alpha Radar — GitHub Anti-Wrapper Skeleton Badge
// @namespace    https://zghmvpgoogle.github.io/alpha-radar-hub/
// @version      0.1.0
// @description  在 GitHub 仓库页纯前端读取页面可见文件目录与结构信号，即时显示工程骨架完整度 / 防套壳参考评分徽章，并直达 Alpha Radar 雷达与云端 GPU 试跑。
// @author       Alpha Radar Hub
// @license      MIT
// @homepageURL  https://zghmvpgoogle.github.io/alpha-radar-hub/extensions/github-anti-wrapper-badge/
// @supportURL   https://github.com/zghmvpGoogle/alpha-radar-hub/issues
// @downloadURL  https://zghmvpgoogle.github.io/alpha-radar-hub/userscripts/github-anti-wrapper-badge.user.js
// @updateURL    https://zghmvpgoogle.github.io/alpha-radar-hub/userscripts/github-anti-wrapper-badge.user.js
// @match        https://github.com/*/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function (root) {
  'use strict';

  const HUB_BASE = 'https://zghmvpgoogle.github.io/alpha-radar-hub';
  const MONETIZATION = /*__MONETIZATION_CONFIG__*/ {
    "runpodUrl": "https://www.runpod.io/console/gpu-cloud",
    "vastaiUrl": "https://cloud.vast.ai/"
  } /*__END_MONETIZATION_CONFIG__*/;

  const SYSTEM_SEGMENTS = new Set([
    'settings',
    'notifications',
    'explore',
    'marketplace',
    'topics',
    'orgs',
    'users',
    'sponsors',
    'features',
    'pricing',
    'login',
    'signup',
    'organizations',
    'collections',
    'events',
    'trending',
    'search',
  ]);

  const SOURCE_DIR_NAMES = new Set([
    'src',
    'lib',
    'pkg',
    'cmd',
    'crates',
    'internal',
    'core',
    'app',
    'apps',
    'packages',
    'include',
    'kernel',
    'server',
    'client',
    'cli',
    'engine',
    'runtime',
    'python',
    'csrc',
  ]);

  const BUILD_MANIFEST_NAMES = new Set([
    'package.json',
    'cargo.toml',
    'pyproject.toml',
    'setup.py',
    'go.mod',
    'cmakelists.txt',
    'makefile',
    'dockerfile',
    'docker-compose.yml',
    'docker-compose.yaml',
    'pom.xml',
    'build.gradle',
    'build.gradle.kts',
    'composer.json',
    'gemfile',
    'mix.exs',
    'flake.nix',
    'meson.build',
    'bazel.build',
    'build.bazel',
    'justfile',
  ]);

  const TEST_NAMES = new Set([
    'test',
    'tests',
    '__tests__',
    'spec',
    'specs',
    'e2e',
    'pytest.ini',
    'vitest.config.ts',
    'vitest.config.js',
    'jest.config.js',
    'jest.config.ts',
  ]);

  const CI_NAMES = new Set(['.github', '.gitlab-ci.yml', '.circleci', '.travis.yml']);

  function isGithubRepoRootPath(pathname) {
    const segs = String(pathname || '')
      .split('/')
      .filter(Boolean);
    if (segs.length !== 2) return false;
    if (SYSTEM_SEGMENTS.has(segs[0].toLowerCase())) return false;
    return true;
  }

  function auditRepoFileEntries(entries, meta) {
    const cleanEntries = Array.from(
      new Set(
        (entries || [])
          .map((e) => String(e || '').trim().replace(/\/+$/, ''))
          .filter(Boolean),
      ),
    );
    const lower = cleanEntries.map((e) => e.toLowerCase());
    const lowerSet = new Set(lower);

    const hasSourceDir = lower.some((n) => SOURCE_DIR_NAMES.has(n));
    const hasBuildManifest = lower.some((n) => BUILD_MANIFEST_NAMES.has(n));
    const hasTests = lower.some((n) => TEST_NAMES.has(n) || n.includes('test'));
    const hasCi = lower.some((n) => CI_NAMES.has(n));
    const hasLicense = lower.some((n) => n.startsWith('license') || n.startsWith('copying'));
    const hasCodeFiles = lower.some((n) =>
      /\.(ts|tsx|js|mjs|cjs|py|rs|go|cpp|cc|c|h|hpp|java|kt|swift|rb|php|cs|zig|cu)$/.test(n),
    );
    const nonDocEntries = lower.filter(
      (n) =>
        !/\.(md|txt|png|jpg|jpeg|gif|svg|webp|pdf)$/.test(n) &&
        !n.startsWith('readme') &&
        !n.startsWith('license') &&
        n !== '.gitignore' &&
        n !== 'assets' &&
        n !== 'docs' &&
        n !== 'images',
    );
    const isLikelyDocsOrListOnly =
      cleanEntries.length > 0 && !hasSourceDir && !hasBuildManifest && !hasCodeFiles && nonDocEntries.length === 0;

    let skeletonScore = 15;
    if (hasSourceDir) skeletonScore += 28;
    if (hasBuildManifest) skeletonScore += 22;
    if (hasTests) skeletonScore += 15;
    if (hasCi) skeletonScore += 10;
    if (hasLicense) skeletonScore += 5;
    if (hasCodeFiles) skeletonScore += 5;
    if (isLikelyDocsOrListOnly) skeletonScore = Math.min(skeletonScore, 20);

    const description = String(meta?.description || '');
    if (/\b(awesome list|curated list|collection of prompts|prompt templates?)\b/i.test(description) && !hasSourceDir) {
      skeletonScore = Math.min(skeletonScore, 22);
    }

    skeletonScore = Math.max(0, Math.min(100, skeletonScore));
    const wrapperRiskScore = Math.max(1, Math.min(10, Math.round(11 - skeletonScore / 10)));

    let verdict = '标准应用项目';
    let verdictCode = 'practical-tool';
    if (skeletonScore >= 75) {
      verdict = '硬核工程骨架';
      verdictCode = 'hardcore-alpha';
    } else if (skeletonScore < 40 || isLikelyDocsOrListOnly) {
      verdict = '疑似文档/套壳预警';
      verdictCode = 'wrapper-warning';
    } else if (skeletonScore < 60) {
      verdict = '轻量工具/需人工复核';
      verdictCode = 'watch-only';
    }

    return {
      entryCount: cleanEntries.length,
      skeletonScore,
      wrapperRiskScore,
      verdict,
      verdictCode,
      signals: {
        hasSourceDir,
        hasBuildManifest,
        hasTests,
        hasCi,
        hasLicense,
        hasCodeFiles,
        isLikelyDocsOrListOnly,
      },
    };
  }

  function extractVisibleFileEntries() {
    const selectors = [
      'table[aria-labelledby="folders-and-files"] a.Link--primary',
      '[data-testid="file-name-id-wide"] a',
      '.react-directory-truncate a.Link--primary',
      'div[role="rowheader"] a',
    ];
    const names = [];
    for (const sel of selectors) {
      const nodes = document.querySelectorAll(sel);
      if (nodes.length > 0) {
        nodes.forEach((n) => {
          const t = (n.textContent || '').trim();
          if (t && t !== '..') names.push(t);
        });
        break;
      }
    }
    return Array.from(new Set(names));
  }

  function renderBadge() {
    if (!isGithubRepoRootPath(window.location.pathname)) {
      const existing = document.getElementById('alpha-anti-wrapper-host');
      if (existing) existing.remove();
      return;
    }

    const entries = extractVisibleFileEntries();
    if (entries.length === 0) return;

    const existing = document.getElementById('alpha-anti-wrapper-host');
    if (existing) existing.remove();

    const metaDesc = document.querySelector('meta[name="description"]')?.getAttribute('content') || '';
    const audit = auditRepoFileEntries(entries, { description: metaDesc });

    const colorMap = {
      'hardcore-alpha': '#34d399',
      'practical-tool': '#38bdf8',
      'watch-only': '#fbbf24',
      'wrapper-warning': '#fb7185',
    };
    const accent = colorMap[audit.verdictCode] || '#38bdf8';

    const host = document.createElement('div');
    host.id = 'alpha-anti-wrapper-host';
    host.style.cssText = 'position:fixed;left:16px;bottom:16px;z-index:2147483639;font-family:-apple-system,BlinkMacSystemFont,Inter,Segoe UI,sans-serif;';
    const shadow = host.attachShadow({ mode: 'open' });

    const checkIcon = (ok) => (ok ? '✓' : '✗');
    const repoPath = window.location.pathname.replace(/^\/|\/$/g, '');

    shadow.innerHTML = `
      <style>
        .pill {
          display:inline-flex;align-items:center;gap:8px;padding:8px 13px;border-radius:999px;
          background:#0e1526;color:#f1f5f9;border:1px solid ${accent};
          box-shadow:0 10px 26px rgba(2,6,23,.45);cursor:pointer;font-size:12px;font-weight:600;
        }
        .score { font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:${accent};font-weight:700; }
        .card {
          display:none;width:300px;max-width:calc(100vw - 24px);background:#0e1526;color:#f1f5f9;
          border:1px solid ${accent};border-radius:14px;padding:13px;
          box-shadow:0 14px 34px rgba(2,6,23,.58);font-size:12px;line-height:1.5;
        }
        .card.open { display:block; }
        .head { display:flex;justify-content:space-between;align-items:center;margin-bottom:8px; }
        .close { background:none;border:none;color:#94a3b8;font-size:16px;cursor:pointer; }
        .sig-grid { display:grid;grid-template-columns:1fr 1fr;gap:5px;margin:8px 0 10px; }
        .sig { background:#111a2e;border:1px solid rgba(148,163,184,.18);border-radius:7px;padding:4px 7px;font-size:11px; }
        .actions { display:flex;flex-wrap:wrap;gap:6px;margin-top:8px; }
        .btn {
          display:inline-block;padding:5px 9px;border-radius:7px;text-decoration:none;
          font-size:11px;font-weight:600;border:1px solid rgba(56,189,248,.35);
          color:#f1f5f9;background:#111a2e;
        }
        .btn-primary { background:#38bdf8;color:#04101d;border-color:#38bdf8; }
      </style>
      <button class="pill" id="badge-pill" type="button">
        <span>α 防套壳骨架</span>
        <span class="score">${audit.skeletonScore}/100 · ${audit.verdict}</span>
      </button>
      <div class="card" id="audit-card" role="dialog" aria-label="Alpha Radar 防套壳代码骨架体检">
        <div class="head">
          <strong style="color:${accent};">${audit.verdict} (风险 ${audit.wrapperRiskScore}/10)</strong>
          <button class="close" id="close-btn" type="button" aria-label="关闭">×</button>
        </div>
        <div style="color:#94a3b8;font-size:11px;">仓库：${repoPath} · 已扫描 ${audit.entryCount} 个顶层条目</div>
        <div class="sig-grid">
          <div class="sig">${checkIcon(audit.signals.hasSourceDir)} 源码目录</div>
          <div class="sig">${checkIcon(audit.signals.hasBuildManifest)} 构建清单</div>
          <div class="sig">${checkIcon(audit.signals.hasTests)} 测试套件</div>
          <div class="sig">${checkIcon(audit.signals.hasCi)} CI 工作流</div>
          <div class="sig">${checkIcon(audit.signals.hasLicense)} 开源协议</div>
          <div class="sig">${audit.signals.isLikelyDocsOrListOnly ? '⚠ 疑似纯文档' : '✓ 含工程文件'}</div>
        </div>
        <div class="actions">
          <a class="btn btn-primary" href="${HUB_BASE}/radar/" target="_blank" rel="noopener noreferrer">Alpha 开源雷达</a>
          <a class="btn" href="${MONETIZATION.runpodUrl}" target="_blank" rel="noopener noreferrer">云端 GPU 试跑</a>
        </div>
      </div>
    `;

    const pill = shadow.getElementById('badge-pill');
    const card = shadow.getElementById('audit-card');
    const close = shadow.getElementById('close-btn');

    pill.addEventListener('click', () => {
      card.classList.add('open');
      pill.style.display = 'none';
    });
    close.addEventListener('click', () => {
      card.classList.remove('open');
      pill.style.display = 'inline-flex';
    });

    document.body.appendChild(host);
  }

  const exportedApi = {
    isGithubRepoRootPath,
    auditRepoFileEntries,
    MONETIZATION,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exportedApi;
  }
  if (root) {
    root.__ALPHA_RADAR_ANTI_WRAPPER__ = exportedApi;
  }

  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    renderBadge();
    document.addEventListener('turbo:load', renderBadge);
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
