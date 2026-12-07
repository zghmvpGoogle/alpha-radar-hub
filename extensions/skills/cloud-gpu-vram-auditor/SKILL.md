---
name: cloud-gpu-vram-auditor
description: Estimate LLM weight, KV cache, and CUDA runtime VRAM requirements across FP16/INT8/INT4 quantizations and recommend the most cost-effective cloud GPU configuration and API breakeven point using a zero-dependency CLI script.
metadata:
  version: "0.1.0"
  author: "Alpha Radar Hub"
  license: "MIT"
  homepage: "https://zghmvpgoogle.github.io/alpha-radar-hub/extensions/cloud-gpu-vram-auditor/"
---

# Cloud GPU & VRAM Auditor Skill

Use this skill whenever the user asks how much GPU VRAM an LLM needs, which cloud GPU (RTX 4090, L40S, A100 80GB, H100 80GB, H200 141GB) fits a given model + context length + concurrency, or whether self-hosting beats calling LLM APIs.

## Zero-Dependency CLI Usage

Run the bundled script directly with Node.js (>= 18, zero npm installs required):

```bash
node scripts/vram_audit.mjs --params 70 --quant INT4 --context 8192 --concurrency 4
```

### Options

- `--params <number>`: Model size in billions of parameters (e.g. `7`, `14`, `32`, `70`, `671`). Default: `70`.
- `--quant <INT4|INT8|FP16>`: Weight quantization precision. Default: `INT4`.
- `--context <number>`: Active context window per sequence in tokens (e.g. `4096`, `8192`, `32768`). Default: `8192`.
- `--concurrency <number>`: Concurrent active sequences. Default: `2`.
- `--pricing <on-demand|spot|all>`: Cloud GPU pricing tier filter. Default: `on-demand`.
- `--json`: Output strict machine-readable JSON for downstream agent pipelines.

## Workflow

1. Extract the model parameter count, quantization format, target context length, and expected concurrency from the user's request.
2. Execute `node scripts/vram_audit.mjs` with `--json` to obtain deterministic VRAM breakdown (`weightsGb`, `kvCacheGb`, `overheadGb`, `totalVramGb`) and ranked GPU recommendations.
3. Present the exact VRAM breakdown, cheapest single/multi-GPU configuration, monthly cost estimate, and API breakeven guidance.
4. For live real-time multi-cloud pricing across 10+ providers, link the user to `https://zghmvpgoogle.github.io/alpha-radar-hub/tools/vram-calculator/`.
