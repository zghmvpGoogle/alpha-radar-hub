# Open-Source Wrapper Auditor (Agent Skill)

Compatible with Antigravity, Claude Code, Cursor, and SkillPay. Audits any local directory or public GitHub repository for engineering skeleton completeness and wrapper risk without installing external packages.

```bash
node scripts/wrapper_audit.mjs --path . --json
# or
node scripts/wrapper_audit.mjs --repo vllm-project/vllm --json
```
