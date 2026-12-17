import { test } from "node:test";
import assert from "node:assert/strict";
import { launch } from "./helpers.ts";

test("an external website exposes no metadata as source and shows the Files empty state", async () => {
  const { win, cleanup } = await launch();
  win.on("pageerror", error => console.log("RENDERER", error.message));
  try {
    await win.evaluate(() => window.traceon.openLiveSite("https://example.invalid"));
    await win.reload();
    await win.waitForTimeout(1500);
    assert.deepEqual(await win.evaluate(() => window.traceon.listFiles()), []);
    assert.deepEqual(await win.evaluate(() => window.traceon.mapTree([".traceon/config.json", "assets/site.js"])), { total: 0, nodes: [] });
    const message = await win.evaluate(async () => {
      try { await window.traceon.readFile(".traceon/config.json"); return "unexpected source"; }
      catch (error) { return String(error); }
    });
    assert.match(message, /Source code is unavailable/);

    await win.getByRole("button", { name: /^files$/i }).click();
    await win.getByText(/Source code is unavailable for this external website/).waitFor();
    assert.equal(await win.getByText(".traceon", { exact: true }).count(), 0);
  } finally { await cleanup(); }
});
