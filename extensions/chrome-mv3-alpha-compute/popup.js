(function () {
  'use strict';

  const BYTES_PER_PARAM = { FP16: 2.0, INT8: 1.05, INT4: 0.58 };
  const GPU_TIERS = [
    { name: 'RTX 4090 (24GB)', vramGb: 24, hourlyUsd: 0.38 },
    { name: 'L40S (48GB)', vramGb: 48, hourlyUsd: 0.86 },
    { name: 'A100 80GB', vramGb: 80, hourlyUsd: 0.93 },
    { name: 'H100 80GB', vramGb: 80, hourlyUsd: 2.69 },
    { name: 'H200 141GB', vramGb: 141, hourlyUsd: 3.59 },
  ];
  const LLM_MODELS = [
    { name: 'DeepSeek V3', input: 0.28, output: 0.42, cache: 0.028 },
    { name: 'GPT-4o mini', input: 0.15, output: 0.6, cache: 0.075 },
    { name: 'Gemini 2.5 Flash', input: 0.3, output: 2.5, cache: 0.075 },
    { name: 'GPT-4o', input: 2.5, output: 10.0, cache: 1.25 },
    { name: 'Claude Sonnet', input: 3.0, output: 15.0, cache: 0.3 },
  ];

  function round2(n) {
    return Math.round(n * 100) / 100;
  }

  function calcVram(params, quant, ctx, conc) {
    const kvFactor = quant === 'INT4' ? 0.55 : quant === 'INT8' ? 0.75 : 1.0;
    const baseKv =
      params <= 8 ? 131072 : params <= 16 ? 196608 : params <= 36 ? 262144 : params <= 80 ? 327680 : 143360;
    const weights = params * (BYTES_PER_PARAM[quant] || 0.58);
    const kv = (baseKv * kvFactor * ctx * conc) / 1e9;
    const overhead = Math.max(1.5, weights * 0.08 + kv * 0.12);
    const total = weights + kv + overhead;
    let best = null;
    for (const gpu of GPU_TIERS) {
      const cnt = [1, 2, 4, 8].find((c) => c * gpu.vramGb >= total);
      if (!cnt) continue;
      if (total > 160 && gpu.vramGb < 48) continue;
      const hr = round2(gpu.hourlyUsd * cnt);
      const mo = round2(hr * 730);
      if (!best || mo < best.mo) {
        best = { label: `${cnt}x ${gpu.name}`, hr, mo };
      }
    }
    return {
      weights: round2(weights),
      kv: round2(kv),
      overhead: round2(overhead),
      total: round2(total),
      best,
    };
  }

  function renderVram() {
    const params = Math.max(1, Number.parseFloat(document.getElementById('vram-params').value) || 70);
    const quant = document.getElementById('vram-quant').value;
    const ctx = Math.max(512, Number.parseInt(document.getElementById('vram-ctx').value, 10) || 8192);
    const conc = Math.max(1, Number.parseInt(document.getElementById('vram-conc').value, 10) || 2);
    const r = calcVram(params, quant, ctx, conc);
    document.getElementById('vram-result').innerHTML = `
      <div class="row"><span>预估总显存需求</span><span class="mono">${r.total} GB</span></div>
      <div class="row"><span>权重 / KV / 开销</span><span>${r.weights}G / ${r.kv}G / ${r.overhead}G</span></div>
      <div class="row"><span>推荐最低云 GPU</span><span class="mono">${r.best ? r.best.label : '多机集群'}</span></div>
      <div class="row"><span>参考按需月成本</span><span class="mono">${r.best ? `$${r.best.hr}/h (~$${r.best.mo}/月)` : '—'}</span></div>
    `;
  }

  function renderLlm() {
    const reqs = Math.max(0, Number.parseInt(document.getElementById('llm-reqs').value, 10) || 0);
    const cacheRate = Math.min(1, Math.max(0, (Number.parseFloat(document.getElementById('llm-cache').value) || 0) / 100));
    const avgIn = Math.max(0, Number.parseInt(document.getElementById('llm-in').value, 10) || 0);
    const avgOut = Math.max(0, Number.parseInt(document.getElementById('llm-out').value, 10) || 0);

    const html = LLM_MODELS.map((m) => {
      const effIn = m.input * (1 - cacheRate) + m.cache * cacheRate;
      const monthly = round2(((avgIn / 1e6) * effIn + (avgOut / 1e6) * m.output) * reqs * 30);
      return `<div class="row"><span>${m.name}</span><span class="mono">$${monthly}/月</span></div>`;
    }).join('');
    document.getElementById('llm-result').innerHTML = html;
  }

  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.getAttribute('data-tab');
      document.querySelectorAll('.tab').forEach((b) => {
        const active = b === btn;
        b.classList.toggle('active', active);
        b.setAttribute('aria-selected', String(active));
      });
      document.getElementById('panel-vram').classList.toggle('active', target === 'vram');
      document.getElementById('panel-llm').classList.toggle('active', target === 'llm');
    });
  });

  ['vram-params', 'vram-quant', 'vram-ctx', 'vram-conc'].forEach((id) => {
    const el = document.getElementById(id);
    el.addEventListener('input', renderVram);
    el.addEventListener('change', renderVram);
  });

  ['llm-reqs', 'llm-cache', 'llm-in', 'llm-out'].forEach((id) => {
    const el = document.getElementById(id);
    el.addEventListener('input', renderLlm);
    el.addEventListener('change', renderLlm);
  });

  renderVram();
  renderLlm();
})();
