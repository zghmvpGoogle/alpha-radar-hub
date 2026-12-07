# Alpha Compute — LLM Cost & GPU VRAM Estimator

Zero-dependency VS Code / Cursor / Windsurf extension for instant LLM API monthly billing estimation, model GPU VRAM sizing (Weights + KV Cache + Overhead), and one-click navigation to Alpha Radar Hub live pricing calculators.

## Commands

Open the Command Palette (`Cmd+Shift+P` / `Ctrl+Shift+P`) and run:

- **Alpha Compute: Estimate LLM Monthly API Cost** — Calculate daily and monthly spend across DeepSeek V3, GPT-4o mini, Gemini 2.5 Flash, GPT-4o, and Claude Sonnet.
- **Alpha Compute: Estimate Model GPU VRAM & Cloud Cost** — Size VRAM for any parameter count (7B–671B) across INT4 / INT8 / FP16 and match the cheapest cloud GPU tier.
- **Alpha Compute: Open Alpha Radar Hub Calculators** — Jump straight to live cloud GPU pricing, LLM API calculator, or open-source radar.

## Install from `.vsix`

```bash
code --install-extension alpha-compute-vscode-0.1.0.vsix
# Or for Cursor:
cursor --install-extension alpha-compute-vscode-0.1.0.vsix
```
