# Audit Skills — Installed and Rejected

**Audit date:** 2026-11-07 · **Branch:** `dev` @ `71fe7db`

This file records which agent skills were used for the 2026-11-07 security audit, why they were chosen, and why others were rejected. Skills are code and instructions that run with full agent permissions, so each one was vetted before install.

## How skills were installed

The audit host had no Node.js or Docker. A portable, checksum-verified Node LTS build (v26.13.0) was used from a session scratch directory to run the skills CLI; nothing was installed system-wide.

```bash
npx skills add https://github.com/vercel-labs/skills --skill find-skills
npx skills add openai/skills@security-threat-model
npx skills add owasp/secure-agent-playbook@code-review-security
npx skills add microsoft/hve-core@owasp-top-10
```

Install location: `.agents/skills/<name>/` (gitignored), with symlinks in `.claude/skills/` (currently untracked — add to `.gitignore` or delete if you do not want them in the repo).

## Vetting criteria

For each candidate:

1. Source repository owner (organisation vs individual) and GitHub stars.
2. Recent maintenance (last push date, not archived).
3. Files shipped — any executable scripts, or markdown only.
4. Whether the instructions call external endpoints, need extra binaries or credentials, or tell the agent to modify code.
5. Relevance to this stack (Node/Express, Vue, custom PoW chain, MySQL, Docker).

## Installed

| Skill | Source | Stars | Contents | skills.sh risk rating | Why installed | How it was used |
|---|---|---|---|---|---|---|
| `find-skills` | vercel-labs/skills | — (official) | `SKILL.md` only | Gen: Safe · Socket: 0 alerts · Snyk: Med | Required by the audit brief; discovery tool | Searched the registry for 15 audit topics |
| `security-threat-model` | openai/skills | 28.5k | Markdown + YAML, no scripts | Safe · 0 alerts · Low | Repo-grounded threat modelling (trust boundaries, assets, attacker model, abuse paths) | Structure of the system map, assets, attacker model and prioritisation in the process review |
| `code-review-security` | owasp/secure-agent-playbook | 212 (OWASP org) | `SKILL.md` only | Safe · 0 alerts · Med | OWASP Top 10 / ASVS code review procedure, finding format with `file:line` + fix + confidence | Per-class review order (injection → auth → authz → crypto → exposure → misconfig → integrity) and finding format |
| `owasp-top-10` | microsoft/hve-core | 1.6k | Markdown references for OWASP Top 10:2025 | Safe · 0 alerts · Low | Current (2025) category definitions | Category mapping for each finding |

Note: the threat-model skill normally pauses to ask the owner about deployment context. The audit ran unattended, so those assumptions are written down explicitly in the process review instead.

## Rejected

| Skill | Source | Reason |
|---|---|---|
| `threat-model` | anthropics/defending-code-reference-harness | Redundant with the OpenAI threat-model skill; depends on a harness helper (`.claude/skills/_lib/checkpoint.py`) not shipped with the skill; interview mode needs a live owner |
| `owasp-top-10-testing` | usestrix/strix | Needs the Strix binary, Docker and an LLM API key, and runs live exploitation; the audit host had no Docker and the brief was static review |
| `blockchain-security` | transilienceai/communitytools | Covers Solidity/EVM smart contracts only; this project uses a custom Node.js PoW chain |
| `secure-code-review`, `jwt-security-review`, `stride-threat-modeling` | securityskills/skills | Source repository has 0 stars; failed the reputation check |
| `secret-scanning` | github/awesome-copilot | Configures GitHub's hosted secret-scanning feature; it does not audit a codebase. Secret scanning was done manually (tracked files + full git history) |

## Other tools used

- `npm audit` per service, against lockfiles freshly resolved in a scratch directory (the repo's `package-lock.json` files are gitignored).
- `git log -S` and a scan of every file ever added, to look for committed secrets.
- One local reproduction with mock servers bound to `127.0.0.1` (no real services, no external hosts).
