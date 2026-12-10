import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { actions, flatten, launch, waitFor } from "./helpers.ts";

test("record a sample checkbox click through Express and SQLite without an AI provider", async () => {
  const { app, win, cleanup } = await launch({ SHRIKE_CLAUDE_BIN: "missing-claude-for-test", ANTHROPIC_API_KEY: "" });
  try {
    await win.getByRole("button", { name: "Open the sample project" }).click();
    await win.getByRole("region", { name: "Your app" }).getByRole("button", { name: "Run", exact: true }).click();
    const title = "Fix the signup page on mobile";
    const guest = await waitFor("the sample todo in the live preview", async () => {
      for (const page of app.windows()) {
        if (page.url().startsWith("http://localhost:5173") && await page.getByRole("checkbox", { name: title }).isVisible().catch(() => false)) return page;
      }
    }, 45000);
    const checkbox = guest.getByRole("checkbox", { name: title });
    const checked = await checkbox.isChecked();
    const response = guest.waitForResponse(r => r.request().method() === "PATCH" && r.url().includes("/api/todos/"));
    await checkbox.click();
    const result = await response;
    assert.equal(result.status(), 200);
    assert.equal(Boolean((await result.json()).done), !checked);
    const trip = await waitFor("completed checkbox action with database evidence", async () =>
      (await actions(win)).find(a => a.complete && a.trigger === "click" && flatten(a.tree).some(e => e.kind === "db_query" && /UPDATE/i.test(e.name))), 20000);
    const events = [trip.root, ...flatten(trip.tree)];
    const db = events.find(e => e.kind === "db_query" && /UPDATE/i.test(e.name))!;
    const chain = [db];
    while (chain[0]!.parentId) {
      const parent = events.find(e => e.id === chain[0]!.parentId);
      assert.ok(parent && !chain.includes(parent), "every parent belongs to the recorded action");
      chain.unshift(parent);
    }
    assert.equal(chain[0]?.id, trip.root.id);
    assert.ok(chain.every(e => e.traceId === trip.traceId));
    assert.ok(chain.some(e => e.origin === "browser" && e.kind === "http_request"));
    assert.ok(chain.some(e => e.origin === "server" && e.kind === "http_request"));
    const fn = chain.find(e => e.kind === "function" && e.name.includes("setTodoDone"));
    assert.ok(fn?.args?.length && fn.returned);
    await win.getByRole("button", { name: "Trace analysis", exact: true }).click();
    const inspector = await waitFor("TRACEON workspace", () => app.windows().find(p => p.url().startsWith("http://127.0.0.1:")), 15000);
    await inspector.getByRole("button", { name: trip.label, exact: true }).first().click();
    await inspector.locator("#events").getByText("setTodoDone()", { exact: true }).first().waitFor();
    assert.ok((await inspector.locator("#events").innerText()).includes("UPDATE todos"));
    if (!process.env.GEMINI_API_KEY) {
      await inspector.getByRole("button", { name: "Analyze with Gemini" }).click();
      await inspector.locator("#answer").getByText(/Set GEMINI_API_KEY/).waitFor();
    } else {
      await inspector.getByRole("button", { name: "Analyze with Gemini" }).click();
      await waitFor("Gemini explanation referencing a recorded event", async () => {
        const answer = await inspector.locator("#answer").innerText();
        return events.some(event => answer.includes(event.id));
      }, 55000);
    }
    // Capture the browser handoff without opening the user's default browser.
    await app.evaluate(({ shell }) => {
      shell.openExternal = async url => { process.env.SHRIKE_TEST_WEB_HANDOFF = url; };
    });
    await win.getByRole("button", { name: "Open in web", exact: true }).click();
    const handoff = await waitFor("browser handoff", () => app.evaluate(() => process.env.SHRIKE_TEST_WEB_HANDOFF));
    const site = new URL(handoff);
    const browserReady = app.waitForEvent("window");
    await app.evaluate(({BrowserWindow}) => {
      const viewer = new BrowserWindow({show:false, webPreferences:{sandbox:true, nodeIntegration:false}});
      void viewer.loadURL("about:blank");
    });
    const browser = await browserReady;
    // Serve the production page at its configured HTTPS origin for a real cross-origin bridge request.
    await browser.route(site.origin + "/**", route => route.fulfill({
      contentType: "text/html", path: fileURLToPath(new URL("../../site/dist/index.html", import.meta.url))
    }));
    await browser.goto(handoff);
    await browser.getByRole("button", {name: trip.label, exact: true}).first().click();
    await browser.locator("#events").getByText("setTodoDone()", {exact:true}).first().waitFor();
    await browser.close();
    if (process.env.SHRIKE_TRACE_EVIDENCE) {
      const evidence = chain.map(({id, parentId, traceId, startMs, durationMs, kind, origin, name, status, args, returned, source}) =>
        ({id, parentId, traceId, startMs, durationMs, kind, origin, name, status, args, returned, source}));
      await writeFile(process.env.SHRIKE_TRACE_EVIDENCE, JSON.stringify(evidence, null, 2));
    }
  } finally {
    await cleanup();
  }
});

