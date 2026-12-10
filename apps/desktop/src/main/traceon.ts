import { BrowserWindow, shell } from "electron";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { beforeProjectSwitch, getProject, requireProject, store } from "./host.ts";
import { extractTrace } from "../../../../packages/trace-analysis/src/index.ts";
import page from "../../../site/dist/index.html?raw";

import { analyzePrivateTrace } from "./private-ai.ts";
let closeBridge: (() => void) | undefined;
beforeProjectSwitch.push(async () => closeBridge?.());

export async function openTraceon(web: boolean): Promise<void> {
  const project = requireProject();
  const remote = new URL(process.env.TRACEON_WEB_URL || "https://traceon-runtime-inspector.softbluff32.chatgpt.site");
  if (remote.protocol !== "https:" || remote.username || remote.password) throw new Error("TRACEON_WEB_URL must use HTTPS.");
  closeBridge?.();
  const token = randomBytes(32).toString("hex");
  let origin = "";
  let busy = false;
  const lifetime = new AbortController();
  const server = createServer(async (req, res) => {
    const reply = (status: number, data: unknown) => { if(res.destroyed) return; res.writeHead(status, {"Content-Type":"application/json"}); res.end(JSON.stringify(data)); };
    res.setHeader("Cache-Control","no-store");
    if (!origin || req.headers.host !== new URL(origin).host) return reply(403, {});
    if (req.method === "GET" && req.url === "/") {
      res.writeHead(200, {"Content-Type":"text/html;charset=utf-8","Referrer-Policy":"no-referrer","X-Frame-Options":"DENY"}); res.end(page); return;
    }
    const allowed = web ? remote.origin : origin;
    if (req.headers.origin && req.headers.origin !== allowed) return reply(403, {});
    res.setHeader("Access-Control-Allow-Origin",allowed);
    res.setHeader("Access-Control-Allow-Headers","authorization");
    res.setHeader("Access-Control-Allow-Methods","GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Private-Network","true");
    if (req.method === "OPTIONS") { res.writeHead(204); res.end(); return; }
    if (req.headers.authorization !== "Bearer "+token) return reply(401,{error:"Reconnect this workspace from the desktop timeline."});
    try {
      if (requireProject().root !== project.root) return reply(409,{error:"Project changed. Reconnect from the desktop."});
      if (req.url === "/actions" && req.method === "GET") return reply(200,{project:project.name,actions:store.listActions().map(({id,label,status,startMs})=>({id,label,status,startMs}))});
      const match = /^\/(trace|analysis)\/([a-f0-9]{16})$/.exec(req.url ?? "");
      const action = match && store.getAction(match[2]!);
      if (!match || !action) return reply(404,{error:"Recording unavailable."});
      const trace = extractTrace(action);
      if (req.method === "GET" && match[1] === "trace") return reply(200,trace);
      if (req.method !== "POST" || match[1] !== "analysis") return reply(405,{});
      if (busy) return reply(409,{error:"An analysis is already running."});
      busy = true;
      const disconnected = new AbortController();
      const onClose = () => { if(!res.writableEnded) disconnected.abort(); };
      res.once("close", onClose);
      try {
        const signal = AbortSignal.any([lifetime.signal, disconnected.signal]);
        return reply(200,{answer:await analyzePrivateTrace(project, action, "", signal, () => getProject()?.root)});
      } finally { busy = false; res.removeListener("close", onClose); }
    } catch(e) { return reply(400,{error:e instanceof Error ? e.message : "Trace request failed."}); }
  });
  await new Promise<void>((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Cannot start local bridge.");
  origin = "http://127.0.0.1:"+address.port;
  const close = () => {lifetime.abort();server.close();server.closeAllConnections(); if(closeBridge === close) closeBridge=undefined;};
  closeBridge = close;
  const url = new URL(web ? remote : origin);
  url.hash = new URLSearchParams({port:String(address.port),token}).toString();
  try {
    if (web) await shell.openExternal(url.href);
    else {
      const win = new BrowserWindow({title:"TRACEON",width:1080,height:760,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}});
      win.webContents.setWindowOpenHandler(()=>({action:"deny"}));
      win.webContents.on("will-navigate",e=>e.preventDefault());
      win.once("closed",close);
      await win.loadURL(url.href);
    }
  } catch(e) {close();throw e;}
}


