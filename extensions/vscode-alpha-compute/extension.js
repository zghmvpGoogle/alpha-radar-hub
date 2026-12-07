'use strict';

let vscode = null;
try {
  // Loaded when running inside VS Code / Cursor / Windsurf extension host
  vscode = require('vscode');
} catch {
  // Running in standalone Node/Vitest unit-test context
}

const HUB_BASE = 'https://zghmvpgoogle.github.io/alpha-radar-hub';

const LLM_BENCHMARKS = [
  { id: 'deepseek-chat', label: 'DeepSeek V3 ($0.28 / $0.42 per 1M)', inputPer1M: 0.28, outputPer1M: 0.42 },
  { id: 'gpt-4o-mini', label: 'GPT-4o mini ($0.15 / $0.60 per 1M)', inputPer1M: 0.15, outputPer1M: 0.6 },
  { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash ($0.30 / $2.50 per 1M)', inputPer1M: 0.3, outputPer1M: 2.5 },
  { id: 'gpt-4o', label: 'GPT-4o ($2.50 / $10.00 per 1M)', inputPer1M: 2.5, outputPer1M: 10.0 },
  { id: 'claude-sonnet', label: 'Claude Sonnet ($3.00 / $15.00 per 1M)', inputPer1M: 3.0, outputPer1M: 15.0 },
];

const GPU_REFERENCE_TIERS = [
  { name: 'RTX 4090 (24GB)', vramGb: 24, hourlyUsd: 0.38 },
  { name: 'L40S (48GB)', vramGb: 48, hourlyUsd: 0.86 },
  { name: 'A100 80GB', vramGb: 80, hourlyUsd: 0.93 },
  { name: 'H100 80GB', vramGb: 80, hourlyUsd: 2.69 },
  { name: 'H200 141GB', vramGb: 141, hourlyUsd: 3.59 },
];

const BYTES_PER_PARAM = {
  FP16: 2.0,
  INT8: 1.05,
  INT4: 0.58,
};

function round2(n) {
  return Math.round(n * 100) / 100;
}

function estimateVram(paramsBillions, quantization, contextLength, concurrency) {
  const params = Math.max(1, Number(paramsBillions) || 7);
  const quant = BYTES_PER_PARAM[quantization] ? quantization : 'INT4';
  const ctx = Math.max(512, Number(contextLength) || 8192);
  const conc = Math.max(1, Number(concurrency) || 1);

  const kvFactor = quant === 'INT4' ? 0.55 : quant === 'INT8' ? 0.75 : 1.0;
  let baseKv = 327680;
  if (params <= 8) baseKv = 131072;
  else if (params <= 16) baseKv = 196608;
  else if (params <= 36) baseKv = 262144;
  else if (params > 80) baseKv = 143360;

  const weightsGb = params * BYTES_PER_PARAM[quant];
  const kvCacheGb = (baseKv * kvFactor * ctx * conc) / 1e9;
  const overheadGb = Math.max(1.5, weightsGb * 0.08 + kvCacheGb * 0.12);
  const totalVramGb = weightsGb + kvCacheGb + overheadGb;

  const counts = [1, 2, 4, 8];
  let recommendation = null;
  for (const gpu of GPU_REFERENCE_TIERS) {
    const needed = counts.find((c) => c * gpu.vramGb >= totalVramGb);
    if (!needed) continue;
    if (totalVramGb > 160 && gpu.vramGb < 48) continue;
    const hourlyUsd = round2(gpu.hourlyUsd * needed);
    const monthlyUsd = round2(hourlyUsd * 730);
    if (!recommendation || monthlyUsd < recommendation.monthlyUsd) {
      recommendation = {
        label: `${needed}x ${gpu.name}`,
        gpuCount: needed,
        totalVramGb: needed * gpu.vramGb,
        hourlyUsd,
        monthlyUsd,
      };
    }
  }

  return {
    weightsGb: round2(weightsGb),
    kvCacheGb: round2(kvCacheGb),
    overheadGb: round2(overheadGb),
    totalVramGb: round2(totalVramGb),
    recommendation,
  };
}

function estimateLlmMonthlyCost(model, dailyRequests, avgInputTokens, avgOutputTokens) {
  const reqs = Math.max(0, Number(dailyRequests) || 0);
  const inTok = Math.max(0, Number(avgInputTokens) || 0);
  const outTok = Math.max(0, Number(avgOutputTokens) || 0);
  const perReq = (inTok / 1e6) * model.inputPer1M + (outTok / 1e6) * model.outputPer1M;
  const dailyUsd = perReq * reqs;
  return {
    modelId: model.id,
    dailyUsd: round2(dailyUsd),
    monthlyUsd: round2(dailyUsd * 30),
  };
}

function activate(context) {
  if (!vscode) return;
  const output = vscode.window.createOutputChannel('Alpha Compute');

  const llmCmd = vscode.commands.registerCommand('alphaCompute.estimateLlmCost', async () => {
    const picked = await vscode.window.showQuickPick(
      LLM_BENCHMARKS.map((m) => ({ label: m.label, model: m })),
      { placeHolder: 'Select an LLM API tier to estimate monthly cost' },
    );
    if (!picked) return;

    const reqStr = await vscode.window.showInputBox({
      prompt: 'Daily API requests',
      value: '5000',
    });
    if (!reqStr) return;

    const tokensStr = await vscode.window.showInputBox({
      prompt: 'Average input/output tokens per request (format: input,output)',
      value: '2000,600',
    });
    if (!tokensStr) return;

    const [inStr, outStr] = tokensStr.split(',').map((s) => s.trim());
    const result = estimateLlmMonthlyCost(
      picked.model,
      Number.parseInt(reqStr, 10) || 5000,
      Number.parseInt(inStr, 10) || 2000,
      Number.parseInt(outStr, 10) || 600,
    );

    const summary = `${picked.model.id}: ~$${result.dailyUsd}/day · ~$${result.monthlyUsd}/month`;
    output.appendLine(`[LLM Cost] ${summary}`);
    output.show(true);

    const action = await vscode.window.showInformationMessage(summary, 'Open Live LLM Calculator');
    if (action === 'Open Live LLM Calculator') {
      vscode.env.openExternal(vscode.Uri.parse(`${HUB_BASE}/llm/`));
    }
  });

  const vramCmd = vscode.commands.registerCommand('alphaCompute.estimateVram', async () => {
    const paramsStr = await vscode.window.showInputBox({
      prompt: 'Model parameter count in Billions (e.g., 7, 14, 32, 70, 671)',
      value: '70',
    });
    if (!paramsStr) return;

    const quant = await vscode.window.showQuickPick(['INT4', 'INT8', 'FP16'], {
      placeHolder: 'Select quantization precision',
    });
    if (!quant) return;

    const ctxStr = await vscode.window.showQuickPick(['4096', '8192', '32768', '65536'], {
      placeHolder: 'Select context length (tokens)',
    });
    if (!ctxStr) return;

    const res = estimateVram(
      Number.parseFloat(paramsStr) || 70,
      quant,
      Number.parseInt(ctxStr, 10) || 8192,
      2,
    );
    const recText = res.recommendation
      ? `${res.recommendation.label} (~$${res.recommendation.hourlyUsd}/hr, $${res.recommendation.monthlyUsd}/mo)`
      : 'Multi-node cluster required';
    const summary = `Total VRAM: ${res.totalVramGb} GB (Weights ${res.weightsGb}G + KV ${res.kvCacheGb}G + Overhead ${res.overheadGb}G) | Suggested: ${recText}`;
    output.appendLine(`[VRAM] ${summary}`);
    output.show(true);

    const action = await vscode.window.showInformationMessage(summary, 'Open Full VRAM & Breakeven Tool');
    if (action === 'Open Full VRAM & Breakeven Tool') {
      vscode.env.openExternal(vscode.Uri.parse(`${HUB_BASE}/tools/vram-calculator/`));
    }
  });

  const openCmd = vscode.commands.registerCommand('alphaCompute.openHub', async () => {
    const dest = await vscode.window.showQuickPick(
      [
        { label: 'LLM API Monthly Cost Calculator', url: `${HUB_BASE}/llm/` },
        { label: 'Model VRAM & Self-Host Breakeven Calculator', url: `${HUB_BASE}/tools/vram-calculator/` },
        { label: 'Cloud GPU Live Pricing Matrix', url: `${HUB_BASE}/gpu/` },
        { label: 'Alpha Open-Source Radar', url: `${HUB_BASE}/radar/` },
      ],
      { placeHolder: 'Open Alpha Radar Hub tool in your browser' },
    );
    if (dest) {
      vscode.env.openExternal(vscode.Uri.parse(dest.url));
    }
  });

  context.subscriptions.push(output, llmCmd, vramCmd, openCmd);
}

function deactivate() {}

module.exports = {
  activate,
  deactivate,
  estimateVram,
  estimateLlmMonthlyCost,
  LLM_BENCHMARKS,
  GPU_REFERENCE_TIERS,
};
