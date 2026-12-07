#!/usr/bin/env node
/**
 * Ego Lite Zero-Risk Social Creator Staging Helper (`pnpm run cards:ego-stage`).
 *
 * Modes:
 *   --check  (default, read-only): Opens the target creator platform (Xiaohongshu Creator or
 *            WeChat MP) in an isolated Ego Lite `taskSpace("stage6-social-stage")`, inspects
 *            login state and CAPTCHA / human-verification state, prints structured status,
 *            closes the space via `await task.finish({ keep: [] })`, and exits 0.
 *   --assist (interactive): Opens the platform in `taskSpace("stage6-social-stage")`.
 *            - If NOT logged in OR ANY CAPTCHA/verification/slider/QR challenge is detected:
 *              IMMEDIATELY calls `await task.handOff()` so the user handles it manually
 *              (NEVER attempts to solve, click, wait out, or bypass verification).
 *            - Even if logged in: prints the ready-to-paste copy & local PNG directory and
 *              hands off cleanly to the user for human review and final publish.
 *
 * STRICT SAFETY RULES:
 *   - Uses `ego-browser nodejs` ONLY (never Playwright/Puppeteer).
 *   - NEVER reads, switches to, or closes the user's own `id: 0` space or tabs.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

export const TASK_SPACE_NAME = 'stage6-social-stage';
export const SOCIAL_PLATFORMS = {
  xiaohongshu: {
    id: 'xiaohongshu',
    name: '小红书创作服务平台',
    url: 'https://creator.xiaohongshu.com/publish/publish',
  },
  wechat: {
    id: 'wechat',
    name: '微信公众号平台',
    url: 'https://mp.weixin.qq.com/',
  },
};

export function classifySocialPlatformState(platformId, snapshot) {
  const url = String(snapshot?.url || '');
  const title = String(snapshot?.title || '');
  const bodySnippet = String(snapshot?.bodySnippet || '');
  const hasCaptchaDom = Boolean(snapshot?.hasCaptchaDom);
  const hasLoginForm = Boolean(snapshot?.hasLoginForm);
  const hasEditorDom = Boolean(snapshot?.hasEditorDom);

  const challengeRe =
    /verify you are human|captcha|turnstile|hcaptcha|recaptcha|滑块|安全验证|人机验证|行为验证|请完成验证|扫码验证/i;
  const loginRe = /login|signin|sign_in|登录|扫码登录|账号登录|手机号登录/i;

  const hasCaptcha =
    hasCaptchaDom || challengeRe.test(title) || challengeRe.test(bodySnippet);
  const isLoginGate =
    hasLoginForm ||
    /\/login\b|\/signin\b/i.test(url) ||
    (!hasEditorDom && loginRe.test(bodySnippet.slice(0, 600)));
  const isLoggedIn = !hasCaptcha && !isLoginGate && hasEditorDom;

  return {
    platformId,
    url,
    title,
    hasCaptcha,
    isLoginGate,
    isLoggedIn,
    hasEditorDom,
  };
}

export function buildEgoStageScript({ mode, platform }) {
  const cfgLiteral = JSON.stringify({
    mode,
    spaceName: TASK_SPACE_NAME,
    platform,
  });

  return `
const CFG = ${cfgLiteral};
const task = await taskSpace(CFG.spaceName);
const page = task.page("p1");
let handedOff = false;

try {
  await page.goto(CFG.platform.url, { timeout: 30000 }).catch(() => {});
  await page.waitForLoadState("domcontentloaded").catch(() => {});
  await page.waitForTimeout(1200);

  const rawState = await page.evaluate(() => {
    const title = document.title || "";
    const url = window.location.href || "";
    const bodySnippet = (document.body?.innerText || "").slice(0, 1800);
    const hasCaptchaDom = Boolean(
      document.querySelector(
        'iframe[src*="captcha"], iframe[src*="turnstile"], iframe[src*="geetest"], .captcha, #captcha, .red-captcha, .nc-container, .cf-turnstile'
      )
    );
    const hasLoginForm = Boolean(
      document.querySelector(
        'input[type="password"], input[placeholder*="手机号"], input[placeholder*="验证码"], .login-container, .qrcode-img, [class*="login"]'
      )
    );
    const hasEditorDom = Boolean(
      document.querySelector(
        '[contenteditable="true"], textarea[placeholder*="标题"], input[placeholder*="标题"], .publish-container, .upload-input, #js_editor_area'
      )
    );
    return { url, title, bodySnippet, hasCaptchaDom, hasLoginForm, hasEditorDom };
  });

  const challengeRe = /verify you are human|captcha|turnstile|hcaptcha|recaptcha|滑块|安全验证|人机验证|行为验证|请完成验证|扫码验证/i;
  const loginRe = /login|signin|sign_in|登录|扫码登录|账号登录|手机号登录/i;
  const hasCaptcha = Boolean(rawState.hasCaptchaDom || challengeRe.test(rawState.title) || challengeRe.test(rawState.bodySnippet));
  const isLoginGate = Boolean(rawState.hasLoginForm || /\\/login\\b|\\/signin\\b/i.test(rawState.url) || (!rawState.hasEditorDom && loginRe.test(rawState.bodySnippet.slice(0, 600))));
  const isLoggedIn = !hasCaptcha && !isLoginGate && rawState.hasEditorDom;

  const result = {
    mode: CFG.mode,
    platformId: CFG.platform.id,
    platformName: CFG.platform.name,
    taskSpaceId: task.spaceId,
    url: rawState.url,
    title: rawState.title,
    hasCaptcha,
    isLoginGate,
    isLoggedIn,
    action: "checked",
  };

  if (CFG.mode === "assist") {
    result.action = (hasCaptcha || !isLoggedIn) ? "handed_off_for_login_or_captcha" : "handed_off_ready_for_manual_publish";
    console.log(JSON.stringify(result));
    await task.handOff();
    handedOff = true;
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

function parseArgs(argv) {
  let mode = 'check';
  let platformKey = 'xiaohongshu';
  let slug = '';
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--assist') mode = 'assist';
    else if (token === '--check') mode = 'check';
    else if (token === '--platform' && argv[i + 1]) platformKey = argv[++i];
    else if (token === '--slug' && argv[i + 1]) slug = argv[++i];
  }
  return { mode, platformKey, slug };
}

function getDeckSummary(rootDir, slug = '') {
  const cardsDir = path.join(rootDir, 'data', 'curated', 'cards');
  if (!fs.existsSync(cardsDir)) return null;
  const files = fs
    .readdirSync(cardsDir)
    .filter((f) => f.endsWith('.json'))
    .sort();
  if (files.length === 0) return null;
  const chosen = slug && files.includes(`${slug}.json`) ? `${slug}.json` : files[0];
  try {
    return JSON.parse(fs.readFileSync(path.join(cardsDir, chosen), 'utf8'));
  } catch {
    return null;
  }
}

function main() {
  const { mode, platformKey, slug } = parseArgs(process.argv.slice(2));
  const platform = SOCIAL_PLATFORMS[platformKey] || SOCIAL_PLATFORMS.xiaohongshu;
  const deck = getDeckSummary(ROOT_DIR, slug);

  console.log(
    `[cards:ego-stage] Launching Ego Lite taskSpace("${TASK_SPACE_NAME}") for ${platform.name} (${platform.url}) in --${mode} mode...`,
  );

  const scriptSource = buildEgoStageScript({ mode, platform });
  const proc = spawnSync('ego-browser', ['nodejs'], {
    input: scriptSource,
    encoding: 'utf8',
    timeout: 60000,
  });

  if (proc.error) {
    console.error(`[cards:ego-stage] Failed to execute ego-browser: ${proc.error.message}`);
    process.exit(1);
  }
  if (proc.status !== 0) {
    console.error(`[cards:ego-stage] ego-browser exited with code ${proc.status}`);
    if (proc.stdout) console.error(proc.stdout);
    if (proc.stderr) console.error(proc.stderr);
    process.exit(proc.status || 1);
  }

  const combined = [proc.stdout || '', proc.stderr || ''].filter(Boolean).join('\n');
  const jsonLine = combined
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('{') && l.endsWith('}'))
    .pop();

  if (!jsonLine) {
    console.log(combined);
    return;
  }

  const state = JSON.parse(jsonLine);
  console.log(
    `[cards:ego-stage] 平台状态：${state.platformName} | URL=${state.url} | 标题="${state.title}" | 已登录=${state.isLoggedIn} | 登录门禁=${state.isLoginGate} | 验证码/人机挑战=${state.hasCaptcha}`,
  );
  if (deck) {
    console.log(
      `[cards:ego-stage] 当前就绪套卡：${deck.slug}（${deck.slides.length} 张 3:4 PNG）| 小红书标题：“${deck.socialCopy.xiaohongshuTitle}”`,
    );
  }

  if (mode === 'check') {
    console.log(
      '[cards:ego-stage] [只读检测完成] 未做任何绕过验证码或自动提交操作，已通过 task.finish({ keep: [] }) 干净关闭独立任务空间。',
    );
  } else if (state.action === 'handed_off_for_login_or_captcha') {
    console.log(
      '[cards:ego-stage] 检测到未登录或人机验证，已立即通过 task.handOff() 将 Ego Lite 控制权交还给你，请手动完成登录或验证。',
    );
  } else {
    console.log(
      '[cards:ego-stage] 平台已处于可编辑状态，已通过 task.handOff() 交由你核对 3:4 图片与文案并亲自点击发布。',
    );
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main();
}
