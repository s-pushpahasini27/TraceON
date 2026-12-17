# Prompts

| Folder | Who reads it | Purpose |
|---|---|---|
| `agent/` | The product, at runtime | System and task prompts for TRACEON's debug agent. `packages/agent` bundles them as raw text at build time (Vite `?raw`), so edits here ship with the next build. |
| `build/` | You, while building TRACEON | Paste-ready prompts for your coding agent, one per roadmap phase. |
| `skills/` | The product, at runtime | Built-in skills TRACEON's agent can load. |
| `connect/` | The user's own Claude Code | `SKILL.md` the user copies from Tools (MCP9) into `~/.claude/skills/traceon/`. Not part of the agent eval. |

Rules for runtime prompts:

- Variables use `{{name}}` and are filled by `packages/agent/src/prompt.ts`. Every variable must be filled or the run fails loudly.
- Anything from the user's app (code, logs, bodies, page text) goes inside an XML-style tag and is described as data.
- Changing a runtime prompt means re-running the agent eval (`docs/09-testing.md`) and noting the result.
