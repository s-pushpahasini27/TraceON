import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { launch, waitFor, shot } from "./helpers.ts";

test("Home returns to the bird welcome page and resumes the recorded workspace", { timeout: 120000 }, async () => {
  const server = createServer((req, res) => {
    if (req.url === "/api/home-check") { res.setHeader("Content-Type", "application/json"); res.end('{"ok":true}'); return; }
    res.setHeader("Content-Type", "text/html");
    res.end('<button onclick="fetch(\'/api/home-check\')">Record navigation check</button>');
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = "http://127.0.0.1:" + (server.address() as { port: number }).port;
  const { app, win, cleanup } = await launch();
  try {
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
    });
    await win.getByRole("textbox", { name: "Open a live site", exact: true }).fill(url);
    await win.getByRole("button", { name: "Open a live site", exact: true }).click();
    await win.getByRole("navigation", { name: "Workspaces" }).waitFor();
    const project = (await win.evaluate(() => window.traceon.getProject()))!;
    const guest = await waitFor("recorded website preview", () => app.windows().find(page => page.url().startsWith(url)), 30000);
    await guest.getByRole("button", { name: "Record navigation check" }).click();
    const action = await waitFor("recorded request", async () => (await win.evaluate(() => window.traceon.getActions())).find(a => a.complete && JSON.stringify(a).includes("/api/home-check")), 20000);
    await win.getByRole("button", { name: "Go to home", exact: true }).click();
    await win.getByText("See what your code actually did.", { exact: true }).waitFor();
    await win.getByRole("button", { name: "Open the sample project", exact: true }).waitFor();
    assert.equal((await win.evaluate(() => window.traceon.getProject()))?.root, project.root);
    assert.equal((await win.evaluate(() => window.traceon.getRunStatus())).state, "running");
    assert.ok((await win.evaluate(() => window.traceon.getActions())).some(a => a.id === action.id));
    await shot(app, "welcome-home", "traceon");
    await win.getByRole("button", { name: "Back to workspace", exact: true }).click();
    await win.getByRole("navigation", { name: "Workspaces" }).waitFor();
    assert.ok((await win.evaluate(() => window.traceon.getActions())).some(a => a.id === action.id));
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => !w.getParentWindow())!.setContentSize(1100, 800));
    const home = win.getByRole("button", { name: "Go to home", exact: true });
    await home.focus();
    await win.keyboard.press("Enter");
    await win.getByRole("button", { name: "Back to workspace", exact: true }).waitFor();
    await win.getByRole("textbox", { name: "Open a live site", exact: true }).fill(url + "/another");
    await win.getByRole("button", { name: "Open a live site", exact: true }).click();
    await win.getByRole("button", { name: "Go to home", exact: true }).waitFor();
    assert.equal((await win.evaluate(() => window.traceon.getProject()))?.liveUrl, url + "/another");
  } finally {
    await cleanup();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
