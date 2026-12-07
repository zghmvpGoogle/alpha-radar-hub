// ==UserScript==
// @name         Alpha Compute — LLM Cost & GPU VRAM Inline Estimator
// @namespace    https://zghmvpgoogle.github.io/alpha-radar-hub/
// @version      0.1.0
// @description  在 Hugging Face、OpenRouter 与 GitHub AI 项目页展示可折叠的 Token 成本速查与自建 GPU 显存估算悬浮胶囊，一键直达 Alpha Radar Hub 实时比价。
// @author       Alpha Radar Hub
// @license      MIT
// @homepageURL  https://zghmvpgoogle.github.io/alpha-radar-hub/extensions/llm-cost-inline-estimator/
// @supportURL   https://github.com/zghmvpGoogle/alpha-radar-hub/issues
// @downloadURL  https://zghmvpgoogle.github.io/alpha-radar-hub/userscripts/llm-cost-inline-estimator.user.js
// @updateURL    https://zghmvpgoogle.github.io/alpha-radar-hub/userscripts/llm-cost-inline-estimator.user.js
// @match        https://huggingface.co/*
// @match        https://openrouter.ai/*
// @match        https://github.com/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function (root) {
  'use strict';

  const HUB_BASE = 'https://zghmvpgoogle.github.io/alpha-radar-hub';
  const MONETIZATION = /*__MONETIZATION_CONFIG__*/ {
    "runpodUrl": "https://www.runpod.io/console/gpu-cloud",
    "openrouterUrl": "https://openrouter.ai/models",
    "deepseekUrl": "https://api-docs.deepseek.com/quick_start/pricing",
    "vastaiUrl": "https://cloud.vast.ai/"
  } /*__END_MONETIZATION_CONFIG__*/;

  const AI_KEYWORDS_RE =
    /\b(llm|llama|qwen|deepseek|mistral|mixtral|gemma|phi-?\d|vllm|sglang|ollama|gguf|transformers|diffusers|openai|anthropic|claude|gpt-?4|gpt-?5|gemini|openrouter|huggingface|agent|mcp|rag|lora|qlora|inference|token|cuda|vram|moe|7b|8b|14b|32b|70b|72b|671b)\b/i;

  const BYTES_PER_PARAM = {
    FP16: 2.0,
    INT8: 1.05,
    INT4: 0.58,
  };

  const GPU_TIERS = [
    { name: 'RTX 4090 (24GB)', vramGb: 24, hourlyUsd: 0.38 },
    { name: 'L40S (48GB)', vramGb: 48, hourlyUsd: 0.86 },
    { name: 'A100 80GB', vramGb: 80, hourlyUsd: 0.93 },
    { name: 'H100 80GB', vramGb: 80, hourlyUsd: 2.69 },
    { name: 'H200 141GB', vramGb: 141, hourlyUsd: 3.59 },
  ];

  const API_BENCHMARKS = [
    { id: 'deepseek-v3', name: 'DeepSeek V3', inputPer1M: 0.28, outputPer1M: 0.42 },
    { id: 'gpt-4o-mini', name: 'GPT-4o mini', inputPer1M: 0.15, outputPer1M: 0.6 },
    { id: 'claude-sonnet', name: 'Claude Sonnet', inputPer1M: 3.0, outputPer1M: 15.0 },
  ];

  function round2(n) {
    return Math.round(n * 100) / 100;
  }

  function isAiRelatedPage(urlStr, titleText, metaText) {
    let parsed;
    try {
      parsed = new URL(urlStr);
    } catch {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    const pathname = parsed.pathname;

    if (host === 'openrouter.ai') {
      return pathname === '/' || pathname.startsWith('/models') || pathname.split('/').filter(Boolean).length >= 2;
    }

    if (host === 'huggingface.co') {
      const excluded = ['/login', '/join', '/settings', '/pricing', '/enterprise', '/docs'];
      if (excluded.some((p) => pathname.startsWith(p))) return false;
      return pathname.split('/').filter(Boolean).length >= 1;
    }

    if (host === 'github.com') {
      const segs = pathname.split('/').filter(Boolean);
      if (segs.length < 2) return false;
      const systemTop = new Set([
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
        'issues',
        'pulls',
      ]);
      if (systemTop.has(segs[0].toLowerCase())) return false;
      const combined = `${pathname} ${titleText || ''} ${metaText || ''}`;
      return AI_KEYWORDS_RE.test(combined);
    }

    return false;
  }

  function detectParamsBillions(text) {
    const str = String(text || '');
    const matches = [...str.matchAll(/(?:^|[^a-z0-9])(\d{1,3}(?:\.\d+)?)\s*b(?:illion)?(?![a-z0-9])/gi)];
    for (const m of matches) {
      const val = Number.parseFloat(m[1]);
      if (Number.isFinite(val) && val >= 0.5 && val <= 1000) {
        return val;
      }
    }
    return 70;
  }

  function estimateKvBytesPerToken(paramsBillions, quant) {
    const kvFactor = quant === 'INT4' ? 0.55 : quant === 'INT8' ? 0.75 : 1.0;
    let base;
    if (paramsBillions <= 8) base = 131072;
    else if (paramsBillions <= 16) base = 196608;
    else if (paramsBillions <= 36) base = 262144;
    else if (paramsBillions <= 80) base = 327680;
    else base = 143360;
    return base * kvFactor;
  }

  function estimateVramGb(paramsBillions, quant, contextLength, concurrency) {
    const params = Math.max(1, Number(paramsBillions) || 7);
    const q = BYTES_PER_PARAM[quant] ? quant : 'INT4';
    const ctx = Math.max(512, Number(contextLength) || 8192);
    const conc = Math.max(1, Number(concurrency) || 1);

    const weightsGb = params * BYTES_PER_PARAM[q];
    const kvCacheGb = (estimateKvBytesPerToken(params, q) * ctx * conc) / 1e9;
    const overheadGb = Math.max(1.5, weightsGb * 0.08 + kvCacheGb * 0.12);
    const totalVramGb = weightsGb + kvCacheGb + overheadGb;

    return {
      weightsGb: round2(weightsGb),
      kvCacheGb: round2(kvCacheGb),
      overheadGb: round2(overheadGb),
      totalVramGb: round2(totalVramGb),
    };
  }

  function recommendGpuTier(totalVramGb) {
    const counts = [1, 2, 4, 8];
    let best = null;
    for (const gpu of GPU_TIERS) {
      const needed = counts.find((c) => c * gpu.vramGb >= totalVramGb);
      if (!needed) continue;
      if (totalVramGb > 160 && gpu.vramGb < 48) continue;
      const hourlyUsd = round2(gpu.hourlyUsd * needed);
      const monthlyUsd = round2(hourlyUsd * 730);
      if (!best || monthlyUsd < best.monthlyUsd) {
        best = {
          label: `${needed}x ${gpu.name}`,
          gpuCount: needed,
          totalVramGb: needed * gpu.vramGb,
          hourlyUsd,
          monthlyUsd,
        };
      }
    }
    return best;
  }

  function estimateMonthlyApiCost(dailyRequests, avgInTokens, avgOutTokens, inputPer1M, outputPer1M) {
    const reqs = Math.max(0, Number(dailyRequests) || 0);
    const avgIn = Math.max(0, Number(avgInTokens) || 0);
    const avgOut = Math.max(0, Number(avgOutTokens) || 0);
    const perReq = (avgIn / 1e6) * inputPer1M + (avgOut / 1e6) * outputPer1M;
    const dailyUsd = perReq * reqs;
    return {
      dailyUsd: round2(dailyUsd),
      monthlyUsd: round2(dailyUsd * 30),
    };
  }

  function mountWidget() {
    if (document.getElementById('alpha-compute-inline-host')) return;
    const metaDesc = document.querySelector('meta[name="description"]')?.getAttribute('content') || '';
    const h1Text = document.querySelector('h1')?.textContent || '';
    if (!isAiRelatedPage(window.location.href, document.title, `${metaDesc} ${h1Text}`)) {
      return;
    }

    const detectedB = detectParamsBillions(`${window.location.pathname} ${document.title} ${h1Text}`);

    const host = document.createElement('div');
    host.id = 'alpha-compute-inline-host';
    host.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:2147483640;font-family:-apple-system,BlinkMacSystemFont,Inter,Segoe UI,sans-serif;';
    const shadow = host.attachShadow({ mode: 'open' });

    shadow.innerHTML = `
      <style>
        .pill {
          display:inline-flex;align-items:center;gap:8px;padding:9px 14px;border-radius:999px;
          background:#0e1526;color:#f1f5f9;border:1px solid rgba(56,189,248,.45);
          box-shadow:0 10px 26px rgba(2,6,23,.45);cursor:pointer;font-size:13px;font-weight:600;
        }
        .pill:hover { background:#16223c; }
        .dot { width:8px;height:8px;border-radius:50%;background:#38bdf8; }
        .panel {
          width:320px;max-width:calc(100vw - 24px);background:#0e1526;color:#f1f5f9;
          border:1px solid rgba(56,189,248,.4);border-radius:14px;padding:14px;
          box-shadow:0 14px 36px rgba(2,6,23,.6);font-size:12px;line-height:1.5;display:none;
        }
        .panel.open { display:block; }
        .head { display:flex;justify-content:space-between;align-items:center;margin-bottom:10px; }
        .title { font-size:13px;font-weight:700;color:#38bdf8; }
        .close { background:none;border:none;color:#94a3b8;cursor:pointer;font-size:16px;padding:0 4px; }
        .grid { display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:10px; }
        label { display:flex;flex-direction:column;gap:3px;color:#94a3b8;font-size:11px; }
        input, select {
          background:#070b14;color:#f1f5f9;border:1px solid rgba(148,163,184,.25);
          border-radius:7px;padding:5px 7px;font-size:12px;width:100%;box-sizing:border-box;
        }
        .box {
          background:#111a2e;border:1px solid rgba(148,163,184,.18);border-radius:9px;
          padding:9px 10px;margin-bottom:9px;
        }
        .metric { font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-weight:700;color:#34d399; }
        .row { display:flex;justify-content:space-between;gap:8px;margin:2px 0; }
        .links { display:flex;flex-wrap:wrap;gap:6px;margin-top:8px; }
        .btn {
          display:inline-block;padding:5px 9px;border-radius:7px;text-decoration:none;
          font-size:11px;font-weight:600;border:1px solid rgba(56,189,248,.35);
          color:#f1f5f9;background:#111a2e;
        }
        .btn-primary { background:#38bdf8;color:#04101d;border-color:#38bdf8; }
      </style>
      <button class="pill" id="toggle-btn" type="button">
        <span class="dot"></span>
        <span>α 算力/显存速查 (${detectedB}B)</span>
      </button>
      <div class="panel" id="calc-panel" role="dialog" aria-label="Alpha Compute 显存与成本估算器">
        <div class="head">
          <span class="title">α Alpha Compute 速查胶囊</span>
          <button class="close" id="close-btn" type="button" aria-label="折叠">×</button>
        </div>
        <div class="grid">
          <label>参数量 (B)
            <input id="in-params" type="number" min="1" max="1000" step="1" value="${detectedB}" />
          </label>
          <label>量化精度
            <select id="in-quant">
              <option value="INT4" selected>INT4 (AWQ/GPTQ)</option>
              <option value="INT8">INT8 / FP8</option>
              <option value="FP16">FP16 / BF16</option>
            </select>
          </label>
          <label>上下文长度
            <select id="in-ctx">
              <option value="4096">4K</option>
              <option value="8192" selected>8K</option>
              <option value="32768">32K</option>
              <option value="65536">64K</option>
            </select>
          </label>
          <label>日请求量 (API对比)
            <input id="in-reqs" type="number" min="100" step="500" value="3000" />
          </label>
        </div>
        <div class="box" id="vram-out"></div>
        <div class="box" id="api-out"></div>
        <div class="links">
          <a class="btn btn-primary" href="${HUB_BASE}/tools/vram-calculator/" target="_blank" rel="noopener noreferrer">完整显存计算器</a>
          <a class="btn" href="${HUB_BASE}/llm/" target="_blank" rel="noopener noreferrer">LLM 价格榜</a>
          <a class="btn" href="${MONETIZATION.runpodUrl}" target="_blank" rel="noopener noreferrer">RunPod 租卡</a>
          <a class="btn" href="${MONETIZATION.openrouterUrl}" target="_blank" rel="noopener noreferrer">OpenRouter API</a>
        </div>
      </div>
    `;

    const toggleBtn = shadow.getElementById('toggle-btn');
    const closeBtn = shadow.getElementById('close-btn');
    const panel = shadow.getElementById('calc-panel');
    const paramsEl = shadow.getElementById('in-params');
    const quantEl = shadow.getElementById('in-quant');
    const ctxEl = shadow.getElementById('in-ctx');
    const reqsEl = shadow.getElementById('in-reqs');
    const vramOut = shadow.getElementById('vram-out');
    const apiOut = shadow.getElementById('api-out');

    function render() {
      const p = Number.parseFloat(paramsEl.value) || 7;
      const q = quantEl.value;
      const ctx = Number.parseInt(ctxEl.value, 10) || 8192;
      const reqs = Number.parseInt(reqsEl.value, 10) || 3000;

      const vram = estimateVramGb(p, q, ctx, 2);
      const gpu = recommendGpuTier(vram.totalVramGb);
      vramOut.innerHTML = `
        <div class="row"><span>预估总显存 (2并发)</span><span class="metric">${vram.totalVramGb} GB</span></div>
        <div class="row"><span>权重 / KV / 开销</span><span>${vram.weightsGb}G / ${vram.kvCacheGb}G / ${vram.overheadGb}G</span></div>
        <div class="row"><span>建议最低云 GPU</span><span class="metric">${gpu ? `${gpu.label} (~$${gpu.hourlyUsd}/h)` : '需多机集群'}</span></div>
      `;

      const apiRows = API_BENCHMARKS.map((m) => {
        const res = estimateMonthlyApiCost(reqs, 1800, 600, m.inputPer1M, m.outputPer1M);
        return `<div class="row"><span>${m.name}</span><span class="metric">$${res.monthlyUsd}/月</span></div>`;
      }).join('');
      apiOut.innerHTML = `<div style="color:#94a3b8;margin-bottom:4px;">API 月度估算 (${reqs} 次/天 · 1.8K入/600出)</div>${apiRows}`;
    }

    toggleBtn.addEventListener('click', () => {
      panel.classList.add('open');
      toggleBtn.style.display = 'none';
      render();
    });
    closeBtn.addEventListener('click', () => {
      panel.classList.remove('open');
      toggleBtn.style.display = 'inline-flex';
    });

    for (const el of [paramsEl, quantEl, ctxEl, reqsEl]) {
      el.addEventListener('input', render);
      el.addEventListener('change', render);
    }

    document.body.appendChild(host);
  }

  const exportedApi = {
    isAiRelatedPage,
    detectParamsBillions,
    estimateVramGb,
    recommendGpuTier,
    estimateMonthlyApiCost,
    MONETIZATION,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exportedApi;
  }
  if (root) {
    root.__ALPHA_RADAR_LLM_ESTIMATOR__ = exportedApi;
  }

  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    mountWidget();
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
