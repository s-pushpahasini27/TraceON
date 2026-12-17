# Run TRACEON

TRACEON records a local project with browser, Node.js and Python instrumentation. The Electron process owns the recorder and the Gemini client. The hosted website connects to that same recorder on the user's computer.

## Start the desktop app on Windows

Install Node.js 24 and pnpm 10, then run these commands from the traceon project folder.

```powershell
pnpm.cmd install --frozen-lockfile
pnpm.cmd build
$env:GEMINI_API_KEY = [System.Net.NetworkCredential]::new('', (Read-Host 'Gemini API key' -AsSecureString)).Password
pnpm.cmd --dir apps/desktop start
```

The key is optional for recording. Put GEMINI_API_KEY in the project's root .env file or set it before starting Electron to enable analysis. The desktop backend calls Google's generateContent endpoint over HTTPS. GEMINI_MODEL overrides the default gemini-3.5-flash-lite model. Use a Google AI Studio key from a project on the free tier. Choose a model available to the key. Gemini analyzes recorded traces. Run starts the configured local commands directly. The backend times out after 45 seconds and reports service and configuration errors in the inspector.

## Record and analyze a project

To add a website while another project is open, choose **Add website** at the bottom of the Workspaces sidebar (the globe icon when collapsed). Enter its URL and choose **Open and trace**. Confirm permission to test the website, then interact with it in the preview. The site appears as its own workspace and previous projects remain in the sidebar.

Ask uses the selected trace. When a question names a function such as `challenge()`, TRACEON looks for a recording containing that function and reports missing evidence instead of substituting an unrelated background failure. Retry keeps the same selected trace. Temporary Gemini server errors retry up to three attempts within one 45-second deadline, using the same approved payload. Stop cancels pending retries. Persistent provider outages still require trying again later; no other model is selected automatically.

1. For a first recording, choose **Open the sample project** and **Run**. Toggle the checkbox for “Fix the signup page on mobile” in the preview.
2. For your own project, open its folder, install its normal runtime dependencies and review its configured development commands. Use **Record project** to launch those commands with the existing instrumentation. The runner reads the project settings, including multi-process setups like the included todo sample. Python projects require the project's interpreter and dependencies.
3. Exercise the project in the preview. Choose **Trace analysis** and select an action. The timeline displays recorded events with duration, source location and errors where available. Hover over an event to inspect its ID and parent ID.
4. Choose **Analyze with Gemini** or use **Ask**. Review the native sharing approval before sending anything. The preview contains the exact masked payload, with up to 120 events and error events prioritized. Analysis excludes source contents, arguments and return values. Passwords, keys, tokens and identifiable contact values are masked independently of local display settings.
5. A failing event shows its file, line, recorded error and possible cause. Use **Prepare a tested fix** on the failure card, or ask Gemini to fix a specific recorded failure and file.
6. Review the sharing approval for the selected masked source excerpts. Up to four 100-line excerpts may be sent with your permission. Original source files and recordings stay on this computer.
7. Approve running the project's existing tests in the isolated workspace. TRACEON copies the project and local dependencies, excluding environment files, private data, databases and virtual environments. Tests run before and after the proposed source changes. A failing verification prevents application.
8. Review the tested diff in the existing approval panel. Accept to apply it to the main project, or reject to leave the main source as it is. Changes made while approval is pending invalidate the proposal. Applied patches have the existing undo checkpoint.

The isolated workspace is a separate local folder, not an operating-system sandbox. Approved tests execute as your user and can access local resources. Test output and workspace paths stay local. Test suites, environment files and dependency configuration cannot be changed by the proposed repair. Projects need a real package.json test script or Python unittest or pytest tests before a repair can be applied. A passing suite verifies that suite's behavior, and may need additional coverage for the recorded failure. Workspaces are retained at the displayed temporary path so you can inspect the modified code and test results.

## Use the deployed website

Open the site from **Open in web** in the desktop timeline. Keep Electron open on the same computer. If the site requests sign-in, sign in first and choose **Open in web** again. Allow local-network access if the browser requests it. Reopen from the desktop after refreshing the page or switching projects to obtain a new session. The live site uses the same timeline and Gemini backend as Electron.

Use **Export trace** to save a recording and **Import trace JSON** to inspect it in a browser without a running desktop app. Imported files stay in the browser. Gemini analysis is available for recordings in the paired project.

## Deploy the web inspector

Publish the contents of apps/site/dist at the root of an HTTPS static site. The directory contains the production HTML, CSS and JavaScript. Keep the HTML script and allow connections to http://127.0.0.1 on ephemeral ports in any host content-security policy. Set TRACEON_WEB_URL to the full HTTPS site URL in the desktop environment before launching Electron. Its default is https://traceon-runtime-inspector.softbluff32.chatgpt.site. Configure Gemini credentials only on the desktop backend. Changing the web page also requires rebuilding Electron to update its embedded copy.

## Verify the recording

With the desktop build complete and sample ports 3001 and 5173 free, run the targeted smoke test from the repository root.

```powershell
node --test apps/desktop/e2e/record-sample.test.ts
```

The test follows an actual browser interaction through Express and SQLite, checks parent IDs and opens the inspector. With GEMINI_API_KEY configured it also requests an explanation and checks for a recorded event ID.

## Source explorer

External websites show an empty source state. Open the website's local project folder to inspect source. TRACEON configuration, agent metadata and version-control directories are hidden from the default source explorer. A local project with a configured live URL retains its local source view.

### Existing projects

New projects use `.traceon/` for local settings. If an existing project has only the previous metadata folder, TRACEON continues to use it in place so that saved flows and Git worktrees stay accessible. Regenerate any external instrumentation or MCP setup commands from the app to pick up the new identifiers.
