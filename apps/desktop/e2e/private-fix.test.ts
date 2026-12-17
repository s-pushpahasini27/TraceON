import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { launch, waitFor } from "./helpers.ts";

test("private Gemini repair requires sharing, test, and apply approvals", { timeout: 180000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "traceon-private-flow-"));
  const socket = createServer();
  await new Promise<void>(resolve => socket.listen(0, "127.0.0.1", resolve));
  const port = (socket.address() as { port: number }).port;
  await new Promise<void>(resolve => socket.close(() => resolve()));
  const before = "module.exports = function sum(a,b) { return a - b; };\n";
  await writeFile(join(root, "sum.cjs"), before);
  await writeFile(join(root, "test.cjs"), 'const test=require("node:test"),assert=require("node:assert/strict");test("sum",()=>assert.equal(require("./sum.cjs")(2,3),5));');
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "private-fix-fixture", scripts: { test: "node --test test.cjs" } }));
  await writeFile(join(root, ".env"), "PASSWORD=synthetic-private-password\n");
  await writeFile(join(root, "server.cjs"), `const http=require("node:http"),sum=require("./sum.cjs");http.createServer((req,res)=>{if(req.url==="/api/sum"){const value=sum(2,3);res.writeHead(value===5?200:500,{"Content-Type":"application/json"});res.end(JSON.stringify({value,error:value===5?null:"Expected sum 5"}));return;}res.setHeader("Content-Type","text/html");res.end('<button id="sum" onclick="fetch(\\'/api/sum\\')">Calculate</button>');}).listen(${port},"127.0.0.1");`);
  await mkdir(join(root, ".traceon"));
  await writeFile(join(root, ".traceon", "config.json"), JSON.stringify({ devCommand: "node server.cjs", appUrl: "http://127.0.0.1:" + port }));
  const live = process.env.TRACEON_LIVE_AI_TEST === "1";
  if (live && !process.env.GEMINI_API_KEY) throw new Error("Live verification requires GEMINI_API_KEY.");
  const { app, win, cleanup } = await launch({ GEMINI_API_KEY: live ? process.env.GEMINI_API_KEY! : "fixture-only-key" });
  try {
    await app.evaluate(({ dialog }, live) => {
      const state = globalThis as unknown as { aiReview: boolean; outbound: number; lastPreview: string };
      state.aiReview = false;
      state.outbound = 0;
      dialog.showMessageBox = (async (...args: unknown[]) => {
        const options = args.at(-1) as { title?: string; detail?: string };
        if (options.title !== "Approve private AI analysis") throw new Error("Unexpected dialog");
        state.lastPreview = options.detail ?? "";
        return { response: state.aiReview ? 1 : 0, checkboxChecked: false };
      }) as typeof dialog.showMessageBox;
      const original = globalThis.fetch;
      globalThis.fetch = async (input, init) => {
        if (!String(input).startsWith("https://generativelanguage.googleapis.com/")) return original(input, init);
        state.outbound++;
        if (!state.aiReview) throw new Error("Egress before consent");
        if (String(init?.body).includes("synthetic-private-password")) throw new Error("Unmasked secret");
        if (live) return original(input, init);
        if (state.outbound === 1) return new Response("Temporarily busy", { status: 503 });
        return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({
          explanation: "The sum function subtracts its inputs. Add them to satisfy the existing test.",
          files: [{ path: "sum.cjs", edits: [{ oldText: "a - b", newText: "a + b" }] }],
        }) }] } }] });
      };
    }, live);
    await win.evaluate(async root => {
      await window.traceon.openProject(root);
      (window as unknown as { approvals: unknown[] }).approvals = [];
      window.traceon.on("approval:request", request => (window as unknown as { approvals: unknown[] }).approvals.push(request));
    }, root);
    await win.evaluate(() => window.traceon.run());
    const guest = await waitFor("fixture preview", () => app.windows().find(p => p.url().startsWith("http://127.0.0.1:" + port)), 40000);
    await guest.getByRole("button", { name: "Calculate" }).click();
    const action = await waitFor("actual failed request", async () => (await win.evaluate(() => window.traceon.getActions())).find(a => a.complete && a.status === "error"), 20000);
    const declined = await win.evaluate(goal => window.traceon.startAgent(goal, "builtin"), "Explain trip " + action.id);
    await waitFor("sharing refusal", async () => (await win.evaluate(id => window.traceon.getRunSteps(id), declined.id)).some(s => s.kind === "error" && /declined/.test(s.text)), 10000);
    assert.equal(await app.evaluate(() => (globalThis as unknown as { outbound: number }).outbound), 0);
    await app.evaluate(() => { (globalThis as unknown as { aiReview: boolean }).aiReview = true; });
    async function repair(accept: boolean) {
      await win.evaluate(() => { (window as unknown as { approvals: unknown[] }).approvals = []; });
      const info = await win.evaluate(goal => window.traceon.startAgent(goal, "builtin"), "Fix sum.cjs in trip " + action.id + ". It must add its arguments. Test in isolation and request approval.");
      const nextApproval = async () => {
        return waitFor("approval or explicit run failure", async () => {
          const error = (await win.evaluate(id => window.traceon.getRunSteps(id), info.id)).find(s => s.kind === "error");
          if (error) throw new Error(error.text);
          return await win.evaluate(() => (window as unknown as { approvals: { id: string; kind: string; title: string; patch?: { files: { path: string }[] } }[] }).approvals.shift());
        }, 60000);
      };
      const tests = await nextApproval();
      assert.equal(tests.kind, "request");
      assert.match(tests.title, /tests/);
      assert.equal(await readFile(join(root, "sum.cjs"), "utf8"), before);
      await win.evaluate(id => window.traceon.answerApproval(id, true), tests.id);
      const patch = await nextApproval();
      assert.equal(patch.kind, "patch");
      assert.ok(patch.patch?.files.some(f => f.path === "sum.cjs"));
      assert.equal(await readFile(join(root, "sum.cjs"), "utf8"), before);
      await win.evaluate(({ id, accept }) => window.traceon.answerApproval(id, accept), { id: patch.id, accept });
      await waitFor("run completion", async () => (await win.evaluate(id => window.traceon.getRunSteps(id), info.id)).some(s => s.kind === "done"), 10000);
      if (!live && !accept) assert.ok((await win.evaluate(id => window.traceon.getRunSteps(id), info.id)).some(s => /Retrying approved correction/.test(s.text)));
    }
    await repair(false);
    assert.equal(await readFile(join(root, "sum.cjs"), "utf8"), before);
    await repair(true);
    assert.match(await readFile(join(root, "sum.cjs"), "utf8"), /a \+ b/);
    const preview = await app.evaluate(() => (globalThis as unknown as { lastPreview: string }).lastPreview);
    assert.match(preview, /sourceExcerpts/);
    assert.ok(!preview.includes("synthetic-private-password"));
  } finally { await cleanup(); }
});
