# TRACEON

TRACEON is an execution tracing and debugging application for understanding what happens after a user interacts with a website. It connects browser actions with recorded requests, backend functions, database operations, timing, and errors, then presents the evidence as an interactive timeline.

The Electron desktop app records local projects and external websites. A paired web inspector displays the same recordings through a local bridge. Google Gemini analyzes approved, masked evidence and can prepare source changes in a separate local workspace for testing and review.

[Running and deployment guide](TRACEON.md) · [Web inspector](https://traceon-runtime-inspector.softbluff32.chatgpt.site/) · [Third-party notices](docs/THIRD_PARTY_NOTICES.md)

## What you can do

- **Record real execution:** connect existing browser, Node.js, and Python instrumentation to supported projects. Recording works without an AI API key.
- **Follow an interaction:** inspect correlated events, parent relationships, elapsed time, requests, and database activity in the trace timeline.
- **Locate failures:** highlight failing nodes and inspect their recorded errors, source files, line numbers, and possible causes when the evidence includes them.
- **Analyze with Gemini:** ask about a selected trace or a recorded function, review the masked payload, and receive an explanation grounded in the captured events.
- **Prepare tested fixes:** approve masked source excerpts, generate edits in an isolated local copy, run the project's tests, and review the diff before applying it.
- **Manage projects and websites:** switch between workspaces or add a website directly from the sidebar, without returning to the welcome screen.
- **Inspect in a browser:** pair the desktop recorder with the web inspector or import an exported trace for local inspection.

## Quick start on Windows

Install **Node.js 24**, **pnpm 10**, and Git. Clone this repository and install its dependencies:

```powershell
git clone https://github.com/s-pushpahasini27/traceon-app.git traceon
cd traceon
pnpm.cmd install --frozen-lockfile
```

For Gemini analysis, create a `.env` file in the repository root using the settings in [`.env.example`](.env.example):

```dotenv
GEMINI_API_KEY=your_google_ai_studio_key
GEMINI_MODEL=gemini-3.5-flash-lite
TRACEON_WEB_URL=https://traceon-runtime-inspector.softbluff32.chatgpt.site
```

Keep the real key in your local `.env` file. The file is excluded from Git. Model access and quota depend on the Google project associated with the key. Restart TRACEON after changing its environment configuration.

Start the desktop app in development mode:

```powershell
pnpm.cmd dev
```

To build and run the production desktop bundle:

```powershell
pnpm.cmd build
pnpm.cmd --dir apps/desktop start
```

The local project you want to trace also needs its normal runtime dependencies. Python projects need an appropriate interpreter and their own Python packages.

## Trace a local project

1. Choose **Open a folder** from Welcome, or **Add a project** in Workspaces.
2. Select the project and review its startup commands and addresses in **Settings**.
3. Choose **Run** or **Record project** to start the configured processes with instrumentation.
4. Use the application inside TRACEON's preview to reproduce the behavior you want to inspect.
5. Select an interaction in **THREAD**. Inspect its events, timing, and failure locations, or open **Trace analysis**.
6. Use **Ask** to request an explanation. Approve the masked evidence before it is sent to Gemini.

Questions naming a function, such as `challenge()`, select a recording containing that function. If that function has not been captured, TRACEON reports the missing evidence instead of analyzing an unrelated background failure.

## Trace a website link

1. Choose **Add website** at the bottom of the Workspaces sidebar. A globe icon provides the same action when the sidebar is collapsed.
2. Enter the website URL and choose **Open and trace**.
3. Confirm that you own the website or have permission to test it.
4. Interact with the website inside the preview, then select the recorded interaction in the timeline.

A website link provides browser-visible events and network evidence. It does not provide arbitrary access to the remote server's source code, database internals, or function execution. Open and run the local source project to obtain backend instrumentation and prepare code fixes. External websites display an appropriate empty source state rather than showing TRACEON's internal metadata as website files.

## AI-assisted code correction

Ask TRACEON to fix a recorded error or use **Prepare a tested fix** on a failure card:

1. Review and approve the selected masked evidence and source excerpts.
2. TRACEON prepares the proposed changes in a separate local workspace.
3. Approve running the project's existing tests. Tests run before and after the edits.
4. Inspect the proposed diff and verification results.
5. Approve the diff to apply it to the main project, or reject it to leave the source unchanged.

A failing verification prevents application. Source changes made while a proposal is waiting for approval invalidate the proposal. Applied changes use the existing undo checkpoint system.

The isolated workspace is a separate folder, not an operating-system sandbox. Approved tests run as your local user. Projects need a usable test command or supported Python test discovery before a repair can be verified and applied.

## Privacy and AI sharing

- Source repositories and original recordings stay on your computer.
- Gemini requests are made by the desktop backend; the API key is not included in frontend code.
- Analysis sends a bounded selection of structured trace evidence rather than an entire repository.
- Passwords, keys, tokens, and identifiable contact values are masked before external sharing, independently of local display preferences.
- A native approval dialog previews the exact payload and selected model. Choosing **Keep local** prevents the request.
- Source excerpts for code correction require approval. Original source files, test output, and isolated workspace paths remain local.
- Temporary Gemini server failures receive bounded retries with cancellation support. Persistent outages, configuration errors, and quota failures are reported in the interface.

## Web inspector

Use **Open in web** from the desktop timeline to open the paired inspector. Keep TRACEON running on the same computer. The browser connects to the local recorder through the existing authenticated bridge; Gemini credentials remain on the desktop backend.

You can also export a recording and use **Import trace JSON** in the web inspector. Imported recordings stay in the browser. Gemini analysis requires a paired recording in the desktop project.

To deploy the inspector yourself, publish `apps/site/dist` to an HTTPS static host and set `TRACEON_WEB_URL` in the desktop environment to that deployment's URL. See [TRACEON.md](TRACEON.md) for bridge, browser-permission, and hosting details.

## Repository structure

| Location | Purpose |
| --- | --- |
| `apps/desktop` | Electron backend, local project runner, application preview, and desktop UI |
| `apps/site` | Browser inspector and its deployment assets |
| `packages/browser-agent` | Browser instrumentation |
| `packages/node-agent` | Node.js instrumentation |
| `packages/python-agent` | Python instrumentation |
| `packages/correlator` | Event correlation and trace organization |
| `packages/trace-analysis` | Structured evidence, outbound masking, local diagnosis, Gemini requests, and trace selection |
| `packages/schema` | Shared event types and application contracts |
| `fixtures` | Sample applications and test projects |
| `docs` | Technical documentation and third-party notices |

Desktop and web reuse the tracing and analysis backend. Gemini interprets recorded evidence; instrumentation collects the execution events.

## Development checks

```powershell
pnpm.cmd typecheck
node --test packages/trace-analysis/test/analysis.test.ts
```

After building the desktop app, targeted Electron smoke checks include:

```powershell
node --test apps/desktop/e2e/workspace-website.test.ts
node --test apps/desktop/e2e/private-fix.test.ts
```

The website smoke check adds a local test site through the sidebar and records a real request. The repair smoke check verifies sharing approval, isolated testing, and diff approval. Its default mode controls the provider response for repeatable testing; the opt-in live mode uses Gemini and requires an API key.

## Attribution

Copyright and license notices for incorporated upstream code are retained in [third-party notices](docs/THIRD_PARTY_NOTICES.md). Dependencies retain their own license terms.
