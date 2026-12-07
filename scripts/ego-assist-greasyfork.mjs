#!/usr/bin/env node
/**
 * Ego Lite GreasyFork Semi-Automated Sync Helper (`pnpm run extensions:ego-greasyfork`).
 *
 * Modes:
 *   --check  (default, read-only): Opens https://greasyfork.org/zh-CN/import inside an
 *            isolated Ego Lite taskSpace("greasyfork-sync-helper"), inspects login state
 *            and CAPTCHA/human-verification presence, prints structured status, closes
 *            the space via `task.finish({ keep: [] })`, and exits 0.
 *   --assist (interactive): Opens the import page in taskSpace("greasyfork-sync-helper").
 *            - If CAPTCHA/Turnstile/anti-bot challenge or not logged in: IMMEDIATELY calls
 *              `await task.handOff()` and instructs the user in Chinese to complete login
 *              or human verification manually (NEVER attempts to bypass or solve CAPTCHAs).
 *            - If logged in with no CAPTCHA: fills the 3 public GitHub Pages `.user.js`
 *              sync URLs into the import box, then calls `await task.handOff()` so the
 *              user can review and click the final import button themselves.
 *
 * Safety rules:
 *   - NEVER reads, switches to, or closes the user's own `id: 0` space or tabs.
 *   - NEVER launches Playwright/Puppeteer.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

export const GREASYFORK_IMPORT_URL = 'https://greasyfork.org/zh-CN/import';
export const TASK_SPACE_NAME = 'greasyfork-sync-helper';

export function getPublicUserscriptUrls(rootDir = ROOT_DIR) {
  const snapPath = path.join(rootDir, 'data', 'snapshots', 'extension-artifacts.json');
  if (fs.existsSync(snapPath)) {
    try {
      const snap = JSON.parse(fs.readFileSync(snapPath, 'utf8'));
      const urls = (snap.artifacts || [])
        .filter((a) => a.kind === 'userscript' && typeof a.downloadUrl === 'string')
        .map((a) => a.downloadUrl);
      if (urls.length > 0) return urls;
    } catch {
      // Fallback below
    }
  }
  return [
    'https://zghmvpgoogle.github.io/alpha-radar-hub/userscripts/llm-cost-inline-estimator.user.js',
    'https://zghmvpgoogle.github.io/alpha-radar-hub/userscripts/github-anti-wrapper-badge.user.js',
    'https://zghmvpgoogle.github.io/alpha-radar-hub/userscripts/web-table-clean-exporter.user.js',
  ];
}

export function classifyGreasyForkState(snapshot) {
  const url = String(snapshot?.url || '');
  const title = String(snapshot?.title || '');
  const bodySnippet = String(snapshot?.bodySnippet || '');
  const hasCaptchaDom = Boolean(snapshot?.hasCaptchaDom);
  const hasSyncTextarea = Boolean(snapshot?.hasSyncTextarea);
  const hasSignInForm = Boolean(snapshot?.hasSignInForm);

  const challengeRe =
    /just a moment|verify you are human|attention required|checking your browser|cloudflare|turnstile|hcaptcha|recaptcha|人机验证|安全验证/i;
  const hasCaptcha = hasCaptchaDom || challengeRe.test(title) || challengeRe.test(bodySnippet);

  const isSignInPage = /\/users\/sign_in/i.test(url) || hasSignInForm;
  const isLoggedIn = !hasCaptcha && !isSignInPage && hasSyncTextarea;

  return {
    url,
    title,
    hasCaptcha,
    isLoggedIn,
    hasSyncTextarea,
  };
}

export function buildEgoRunnerScript({ mode, userscriptUrls }) {
  const configLiteral = JSON.stringify({
    mode,
    importUrl: GREASYFORK_IMPORT_URL,
    spaceName: TASK_SPACE_NAME,
    userscriptUrls,
  });

  return `
const CFG = ${configLiteral};
const task = await taskSpace(CFG.spaceName);
const page = task.page("p1");
let handedOff = false;

try {
  await page.goto(CFG.importUrl, { timeout: 30000 });
  await page.waitForLoadState("domcontentloaded").catch(() => {});

  const rawState = await page.evaluate(() => {
    const title = document.title || "";
    const url = window.location.href || "";
    const bodyText = (document.body?.innerText || "").slice(0, 1800);
    const hasCaptchaDom = Boolean(
      document.querySelector(
        'iframe[src*="challenges.cloudflare.com"], iframe[src*="turnstile"], iframe[src*="hcaptcha"], iframe[src*="recaptcha"], .cf-turnstile, #challenge-form, #challenge-stage'
      )
    );
    const syncInput = document.querySelector('#sync-urls, textarea[name="sync_urls"], textarea[name*="url"]');
    const signInForm = document.querySelector('form[action*="/users/sign_in"], input#user_email, input[name="user[email]"]');
    return {
      url,
      title,
      bodySnippet: bodyText,
      hasCaptchaDom,
      hasSyncTextarea: Boolean(syncInput),
      syncSelector: syncInput ? (syncInput.id ? '#' + syncInput.id : 'textarea[name="' + syncInput.getAttribute('name') + '"]') : null,
      hasSignInForm: Boolean(signInForm),
    };
  });

  const challengeRe = /just a moment|verify you are human|attention required|checking your browser|cloudflare|turnstile|hcaptcha|recaptcha|人机验证|安全验证/i;
  const hasCaptcha = Boolean(rawState.hasCaptchaDom || challengeRe.test(rawState.title) || challengeRe.test(rawState.bodySnippet));
  const isSignInPage = /\\/users\\/sign_in/i.test(rawState.url) || rawState.hasSignInForm;
  const isLoggedIn = !hasCaptcha && !isSignInPage && rawState.hasSyncTextarea;

  const result = {
    mode: CFG.mode,
    taskSpaceId: task.spaceId,
    url: rawState.url,
    title: rawState.title,
    hasCaptcha,
    isLoggedIn,
    hasSyncTextarea: rawState.hasSyncTextarea,
    userscriptUrls: CFG.userscriptUrls,
    action: "checked",
  };

  if (CFG.mode === "assist") {
    if (hasCaptcha || !isLoggedIn) {
      result.action = "handed_off_for_login_or_captcha";
      console.log(JSON.stringify(result));
      await task.handOff();
      handedOff = true;
    } else if (rawState.syncSelector) {
      await page.fill(rawState.syncSelector, CFG.userscriptUrls.join("\\n"));
      result.action = "filled_and_handed_off";
      console.log(JSON.stringify(result));
      await task.handOff();
      handedOff = true;
    } else {
      result.action = "handed_off_selector_not_found";
      console.log(JSON.stringify(result));
      await task.handOff();
      handedOff = true;
    }
  } else {
    console.log(JSON.stringify(result));
  }
} finally {
  if (!handedOff) {
    await task.finish({ keep: [] });
  }
}
`;
}

function parseCliMode(argv) {
  if (argv.includes('--assist')) return 'assist';
  return 'check';
}

function main() {
  const mode = parseCliMode(process.argv.slice(2));
  const userscriptUrls = getPublicUserscriptUrls(ROOT_DIR);
  const scriptSource = buildEgoRunnerScript({ mode, userscriptUrls });

  console.log(
    `[ego-greasyfork] Launching Ego Lite taskSpace("${TASK_SPACE_NAME}") in --${mode} mode...`,
  );

  const proc = spawnSync('ego-browser', ['nodejs'], {
    input: scriptSource,
    encoding: 'utf8',
    timeout: 60000,
  });

  if (proc.error) {
    console.error(`[ego-greasyfork] Failed to execute ego-browser: ${proc.error.message}`);
    process.exit(1);
  }

  const combinedStdout = (proc.stdout || '').trim();
  const combinedStderr = (proc.stderr || '').trim();

  if (proc.status !== 0) {
    console.error(`[ego-greasyfork] ego-browser exited with code ${proc.status}`);
    if (combinedStdout) console.error(combinedStdout);
    if (combinedStderr) console.error(combinedStderr);
    process.exit(proc.status || 1);
  }

  const combinedOutput = [combinedStdout, combinedStderr].filter(Boolean).join('\n');

  const jsonLine = combinedOutput
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('{') && l.endsWith('}'))
    .pop();

  if (!jsonLine) {
    if (combinedOutput) console.log(combinedOutput);
    return;
  }

  const state = JSON.parse(jsonLine);
  console.log(
    `[ego-greasyfork] 页面状态：URL=${state.url} | 标题="${state.title}" | 已登录=${state.isLoggedIn} | 验证码/人机挑战=${state.hasCaptcha}`,
  );
  console.log(`[ego-greasyfork] 待同步油猴脚本 (${userscriptUrls.length} 个)：`);
  for (const u of userscriptUrls) {
    console.log(`  - ${u}`);
  }

  if (mode === 'check') {
    if (state.hasCaptcha) {
      console.log(
        '[ego-greasyfork] [只读检查] 检测到 Cloudflare/人机验证挑战，脚本未做任何绕过操作，已干净关闭测试空间。',
      );
    } else if (!state.isLoggedIn) {
      console.log(
        '[ego-greasyfork] [只读检查] 当前 Ego Lite 尚未登录 GreasyFork，已干净关闭测试空间。如需半自动同步，请运行 `pnpm run extensions:ego-greasyfork -- --assist`。',
      );
    } else {
      console.log(
        '[ego-greasyfork] [只读检查] GreasyFork 已登录且导入框可用，已干净关闭测试空间。运行 `pnpm run extensions:ego-greasyfork -- --assist` 可自动预填 3 个同步 URL。',
      );
    }
  } else if (state.action === 'handed_off_for_login_or_captcha') {
    console.log(
      '[ego-greasyfork] 已将 Ego Lite 控制权交还给你（task.handOff）。请在 Ego Lite 窗口手动完成 GreasyFork 登录或人机验证，切勿自动破解验证；完成后可再次运行 `--assist` 自动预填 3 个同步 URL。',
    );
  } else if (state.action === 'filled_and_handed_off') {
    console.log(
      '[ego-greasyfork] 已自动填入全部 3 个公开 .user.js 同步 URL 并将控制权交还给你（task.handOff）。请在 Ego Lite 窗口核对无误后亲自点击最终导入按钮！',
    );
  } else {
    console.log(
      '[ego-greasyfork] 已将控制权交还给你（task.handOff），请在 Ego Lite 窗口查看当前页面状态。',
    );
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main();
}
