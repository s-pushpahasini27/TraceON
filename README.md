# TraceON

**Trace an interaction. Find the failing code. Review a tested fix.**

TraceON is a desktop debugging tool with a companion web inspector. It connects a browser action to the requests, backend functions, database operations, and errors recorded during that interaction. You can follow the timeline to see where execution failed, then use Gemini to explain the evidence or prepare a fix for review.

## Quick start

Install Git, **Node.js 24**, and **pnpm 10**. Run these commands in Windows PowerShell.

```powershell
git clone https://github.com/s-pushpahasini27/TraceON.git traceon
cd traceon
pnpm.cmd install --frozen-lockfile
pnpm.cmd dev
```

On macOS or Linux, use `pnpm` in place of `pnpm.cmd`.

In the desktop app, choose **Open the sample project** and press **Run**. In the preview, toggle **Fix the signup page on mobile**, then select the recorded interaction in **THREAD**. The timeline follows the click through the browser request, Express handler, and SQLite query. Recording works without an API key.

## Record your own project

- **Local project.** Install its normal dependencies and choose **Open a folder**. Review the startup commands in **Settings**, then choose **Run** or **Record project**. Reproduce the issue in the preview and select the interaction in **THREAD**. Supported Node.js and Python backends can provide function calls and source locations. Python instrumentation requires Python 3.12 or newer.
- **Website URL.** Choose **Add website** in the Workspaces sidebar, enter a URL you have permission to test, and choose **Open and trace**. URL recording captures browser-visible activity and network requests. Backend code and database operations require instrumentation in the source project.

## Analyze a trace with Gemini

Copy [`.env.example`](.env.example) to `.env` in the repository root and set the Gemini key and model.

```dotenv
GEMINI_API_KEY=your_google_ai_studio_key
GEMINI_MODEL=gemini-3.5-flash-lite
```

Restart TraceON after changing the file. Choose a model available to your API key. With a trace selected, use **Ask** or open **Trace analysis** and choose **Analyze with Gemini**. Review the masked evidence before sharing it. Try asking “Which event failed first, and what source location should I inspect?”

The Gemini key stays in the desktop backend. Analysis shares a bounded set of structured events after approval. TraceON masks sensitive values independently of local display settings. Original recordings stay local.

### Prepare a tested fix

1. On a failure card, choose **Prepare a tested fix**.
2. Review and approve the masked trace evidence and selected source excerpts.
3. Approve running the project’s tests. TraceON runs them before and after the proposed edits in a separate local workspace.
4. Review the diff and test results, then approve applying the fix to the main project.

A failed verification blocks application. A project needs a supported test command to verify a repair. The separate workspace isolates file edits, and approved tests execute with your local user permissions.

## Use the web inspector

Choose **Open in web** from the desktop timeline and keep TraceON running on the same computer. The browser pairs with the local recorder and uses the desktop backend for approved Gemini requests. You can also export a trace and open it with **Import trace JSON** for inspection directly in the browser.

For configuration, browser permissions, and HTTPS hosting, see the [running and deployment guide](TRACEON.md).

## How it works

```text
Browser / Node.js / Python recorders
                  |
                  v
       TraceON timeline builder
                  |
                  v
      Electron and web inspector
                  |
                  v
      Select and mask relevant evidence
                  |
            User approval
                  |
                  v
       Gemini analysis or repair proposal
```

The timeline builder connects related events, preserves parent links, and keeps failures visible when duplicate database spans are folded. The AI layer uses those events to explain what happened and can propose a patch for local verification.

| Location | Purpose |
| --- | --- |
| `apps/desktop` | Electron UI, project runner, local recorder, and approval workflow |
| `apps/site` | Browser inspector |
| `packages/browser-agent`, `packages/node-agent`, `packages/python-agent` | Runtime instrumentation |
| `packages/correlator` | Timeline construction, source mapping, and trace summaries |
| `packages/trace-analysis` | Evidence selection, diagnosis, masking, and Gemini requests |
| `fixtures` | Sample applications and test projects |

## Development checks

Run these checks from the repository root.

```powershell
pnpm.cmd typecheck
node --test packages/correlator/test/*.test.ts packages/trace-analysis/test/*.test.ts
pnpm.cmd build
node --test apps/desktop/e2e/record-sample.test.ts
node --test apps/desktop/e2e/private-fix.test.ts
```

The recording test uses ports 3001 and 5173. The repair test exercises sharing, verification, and patch approval with a controlled provider response. It can also run against live Gemini when `TRACEON_LIVE_AI_TEST=1` and `GEMINI_API_KEY` are set in the test process environment.

## License and attribution

See the [license notice](docs/licenses/tracing-foundation.txt) for the tracing foundation and the [implementation inventory](docs/implementation-inventory.md) for the source comparison and TraceON replacements.
