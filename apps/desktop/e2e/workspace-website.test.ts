import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { launch, waitFor, shot } from "./helpers.ts";

test("workspace Add website validates, opens, and records a real interaction", { timeout: 120000 }, async () => {
  const server = createServer((req, res) => {
    if (req.url === "/api/check") { res.setHeader("Content-Type", "application/json"); res.end('{"ok":true}'); return; }
    res.setHeader("Content-Type", "text/html");
    res.end('<button onclick="fetch(\'/api/check\')">Check website</button>');
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = "http://127.0.0.1:" + (server.address() as { port: number }).port;
  const { app, win, cleanup } = await launch();
  try {
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox;
    });
    await win.evaluate(() => window.traceon.openLiveSite("https://previous.example.invalid"));
    await win.reload();
    const original = (await win.evaluate(() => window.traceon.getProject()))!;
    const rail = win.getByRole("navigation", { name: "Workspaces" });
    await rail.getByRole("button", { name: "Add website", exact: true }).click();
    const dialog = win.getByRole("dialog", { name: "Add website", exact: true });
    await dialog.getByLabel("Website URL", { exact: true }).fill("ftp://example.com");
    await dialog.getByRole("button", { name: "Open and trace" }).click();
    await dialog.getByRole("alert").filter({ hasText: "valid website address" }).waitFor();
    assert.equal((await win.evaluate(() => window.traceon.getProject()))?.root, original.root);
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await rail.getByRole("button", { name: "Add website", exact: true }).click();
    await dialog.getByLabel("Website URL", { exact: true }).fill(url);
    await dialog.getByRole("button", { name: "Open and trace" }).click();
    await dialog.waitFor({ state: "detached", timeout: 30000 });
    const project = (await win.evaluate(() => window.traceon.getProject()))!;
    assert.equal(new URL(project.liveUrl!).origin, url);
    const workspaces = await win.evaluate(() => window.traceon.listWorkspaces());
    assert.ok(workspaces.some(w => w.projectRoot === original.root));
    assert.ok(workspaces.some(w => w.projectRoot === project.root));
    const guest = await waitFor("website preview", () => app.windows().find(page => page.url().startsWith(url)), 30000);
    await guest.getByRole("button", { name: "Check website" }).click();
    await waitFor("real recorded website request", async () => (await win.evaluate(() => window.traceon.getActions())).find(a => JSON.stringify(a).includes("/api/check")), 20000);
    assert.deepEqual(await win.evaluate(() => window.traceon.listFiles()), []);
    await rail.getByRole("button", { name: /^Hide workspaces/ }).click();
    await rail.getByRole("button", { name: "Add website", exact: true }).click();
    await dialog.waitFor();
    await win.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await rail.getByRole("button", { name: /^Show workspaces/ }).click();
    await shot(app, "workspace-website", "traceon");
  } finally {
    await cleanup();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
