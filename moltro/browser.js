// Drives a hidden Chrome through its DevTools protocol so Moltro can use a page like a person: click, press and hold keys,
// type, drag, scroll, run JavaScript, take screenshots, and see every console message, error and failed request.
// No dependencies: Chrome is already installed and Node 22 has WebSocket built in.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

export const findChrome = () => ["Google Chrome", "Chromium", "Brave Browser", "Microsoft Edge"].map(a => `/Applications/${a}.app/Contents/MacOS/${a}`).find(p => fs.existsSync(p));
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Keys by name: what a page's keydown handler sees (key, code, keyCode).
const NAMED = {
  ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Enter: 13, Escape: 27, Tab: 9, Backspace: 8, Delete: 46,
  Shift: 16, Control: 17, Alt: 18, Meta: 91, Home: 36, End: 35, PageUp: 33, PageDown: 34, " ": 32,
};
function keyInfo(k) {
  const key = { Space: " ", Esc: "Escape", Left: "ArrowLeft", Right: "ArrowRight", Up: "ArrowUp", Down: "ArrowDown", Return: "Enter" }[k] || k;
  if (NAMED[key]) return { key, code: key === " " ? "Space" : key, keyCode: NAMED[key], text: key === " " ? " " : key === "Enter" ? "\r" : undefined };
  if (key.length === 1) {
    const up = key.toUpperCase(), isDigit = /\d/.test(key);
    return { key, code: isDigit ? "Digit" + key : /[a-z]/i.test(key) ? "Key" + up : key, keyCode: up.charCodeAt(0), text: key };
  }
  return { key, code: key, keyCode: 0 };
}

// steps: [{ action: "click", x, y | selector }, { action: "key", key, hold_ms }, { action: "type", text }, { action: "drag", from: [x,y], to: [x,y] },
//         { action: "scroll", dy }, { action: "wait", ms }, { action: "screenshot" }, { action: "eval", js }]
export async function playtest({ url, steps = [], width = 1280, height = 800, signal }) {
  const chrome = findChrome();
  if (!chrome) throw new Error("play-testing needs Google Chrome, Chromium, Brave or Edge installed");
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "moltro-chrome-"));
  const proc = spawn(chrome, ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--hide-scrollbars", "--mute-audio",
    `--user-data-dir=${profile}`, "--remote-debugging-port=0", `--window-size=${width},${height}`, "about:blank"], { stdio: "ignore" });
  const log = [], consoleLines = [], shots = [];
  let ws;
  try {
    // Chrome writes its debugging port to a file in the profile once it's ready
    const portFile = path.join(profile, "DevToolsActivePort");
    for (let i = 0; i < 100 && !(fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").includes("\n")); i++) await sleep(100);
    const port = fs.readFileSync(portFile, "utf8").split("\n")[0];
    const page = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t => t.type === "page");
    ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = () => no(new Error("couldn't connect to the browser")); });
    let seq = 0;
    const pending = new Map(), waiters = [];
    ws.onmessage = ev => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.no(new Error(m.error.message)) : p.ok(m.result); return; }
      if (m.method === "Runtime.consoleAPICalled") {
        const text = m.params.args.map(a => a.value !== undefined ? (typeof a.value === "string" ? a.value : JSON.stringify(a.value)) : a.description || a.type).join(" ");
        consoleLines.push(`[console.${m.params.type}] ${text}`.slice(0, 500));
      } else if (m.method === "Runtime.exceptionThrown") {
        const d = m.params.exceptionDetails;
        consoleLines.push(`[uncaught error] ${(d.exception?.description || d.text).split("\n").slice(0, 3).join(" | ")}${d.url ? ` (${path.basename(d.url)}:${d.lineNumber + 1})` : ""}`.slice(0, 600));
      } else if (m.method === "Log.entryAdded" && ["error", "warning"].includes(m.params.entry.level)) {
        const e = m.params.entry;
        consoleLines.push(`[${e.level}] ${e.text}${e.url ? ` (${e.url.split("/").pop()})` : ""}`.slice(0, 500));
      }
      for (const w of waiters.splice(0)) w(m);
    };
    const send = (method, params = {}) => new Promise((ok, no) => {
      const id = ++seq, t = setTimeout(() => { pending.delete(id); no(new Error(`${method} timed out`)); }, 30000);
      pending.set(id, { ok: v => { clearTimeout(t); ok(v); }, no: e => { clearTimeout(t); no(e); } });
      ws.send(JSON.stringify({ id, method, params }));
    });
    const waitEvent = (name, ms) => new Promise(ok => {
      const t = setTimeout(() => ok(false), ms);
      const w = m => (m.method === name ? (clearTimeout(t), ok(true)) : waiters.push(w));
      waiters.push(w);
    });
    const shot = async label => {
      const { data } = await send("Page.captureScreenshot", { format: "png" });
      const file = path.join(os.tmpdir(), `moltro-play-${Date.now()}-${shots.length}.png`);
      fs.writeFileSync(file, Buffer.from(data, "base64"));
      shots.push({ type: "image", name: `playtest ${label}`, path: file, url: "data:image/png;base64," + data, prompt: `${url} · ${label}` });
    };
    const mouse = (type, x, y, extra = {}) => send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1, ...extra });

    await Promise.all(["Page.enable", "Runtime.enable", "Log.enable"].map(m => send(m)));
    await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    const loaded = waitEvent("Page.loadEventFired", 15000);
    await send("Page.navigate", { url });
    log.push((await loaded) ? `loaded ${url}` : `${url} was still loading after 15s`);
    await sleep(600); // let first frames / scripts run

    for (const [n, s] of steps.slice(0, 40).entries()) {
      if (signal?.aborted) throw new Error("stopped");
      const tag = `${n + 1}. ${s.action}`;
      try {
        if (s.action === "click") {
          let { x, y } = s;
          if (s.selector) {
            const r = await send("Runtime.evaluate", { expression: `(() => { const el = document.querySelector(${JSON.stringify(s.selector)}); if (!el) return null; el.scrollIntoView({ block: "center" }); const b = el.getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; })()`, returnByValue: true });
            if (!r.result.value) { log.push(`${tag} ${s.selector}: no element matches`); continue; }
            [x, y] = r.result.value;
          }
          await mouse("mouseMoved", x, y, { button: "none" }); await mouse("mousePressed", x, y); await mouse("mouseReleased", x, y);
          log.push(`${tag} ${s.selector || ""} (${Math.round(x)}, ${Math.round(y)})`);
        } else if (s.action === "key") {
          const k = keyInfo(String(s.key || "")), down = { type: "keyDown", key: k.key, code: k.code, windowsVirtualKeyCode: k.keyCode, text: k.text };
          await send("Input.dispatchKeyEvent", down);
          // Holding a real key repeats it (~30/s after a short delay). Games that move once per keydown need that to move at all.
          const until = Date.now() + Math.min(10000, s.hold_ms || 60);
          if (s.hold_ms > 250) { await sleep(250); while (Date.now() < until) { await send("Input.dispatchKeyEvent", { ...down, autoRepeat: true }); await sleep(33); } }
          await sleep(Math.max(0, until - Date.now()));
          await send("Input.dispatchKeyEvent", { type: "keyUp", key: k.key, code: k.code, windowsVirtualKeyCode: k.keyCode });
          log.push(`${tag} ${k.key === " " ? "Space" : k.key}${s.hold_ms ? ` held ${s.hold_ms}ms` : ""}`);
        } else if (s.action === "type") {
          await send("Input.insertText", { text: String(s.text || "") });
          log.push(`${tag} "${String(s.text || "").slice(0, 40)}"`);
        } else if (s.action === "drag") {
          const [[x1, y1], [x2, y2]] = [s.from, s.to];
          await mouse("mouseMoved", x1, y1, { button: "none" }); await mouse("mousePressed", x1, y1);
          for (let i = 1; i <= 10; i++) { await mouse("mouseMoved", x1 + (x2 - x1) * i / 10, y1 + (y2 - y1) * i / 10, { buttons: 1 }); await sleep(16); }
          await mouse("mouseReleased", x2, y2);
          log.push(`${tag} (${x1}, ${y1}) → (${x2}, ${y2})`);
        } else if (s.action === "scroll") {
          await send("Input.dispatchMouseEvent", { type: "mouseWheel", x: width / 2, y: height / 2, deltaX: 0, deltaY: s.dy || 400 });
          log.push(`${tag} ${s.dy || 400}px`);
        } else if (s.action === "wait") {
          await sleep(Math.min(10000, s.ms || 500)); log.push(`${tag} ${Math.min(10000, s.ms || 500)}ms`);
        } else if (s.action === "screenshot") {
          await shot(`step ${n + 1}`); log.push(`${tag} (#${shots.length})`);
        } else if (s.action === "eval") {
          const r = await send("Runtime.evaluate", { expression: String(s.js || ""), returnByValue: true, awaitPromise: true });
          const v = r.exceptionDetails ? `threw ${r.exceptionDetails.exception?.description?.split("\n")[0] || r.exceptionDetails.text}` : JSON.stringify(r.result.value) ?? String(r.result.description);
          log.push(`${tag} ${String(s.js).slice(0, 60)} → ${String(v).slice(0, 400)}`);
        } else log.push(`${tag}: unknown action (use click, key, type, drag, scroll, wait, screenshot, eval)`);
      } catch (e) { log.push(`${tag} failed: ${e.message}`); }
      await sleep(80);
    }
    if (!shots.length || steps[steps.length - 1]?.action !== "screenshot") await shot("end");
  } finally {
    try { ws?.close(); } catch {}
    proc.kill();
    setTimeout(() => fs.rmSync(profile, { recursive: true, force: true }), 1000);
  }
  const errors = consoleLines.filter(l => /^\[(uncaught error|error|console\.error)\]/.test(l));
  const uniq = [...new Set(consoleLines)];
  return { log, console: uniq.slice(-40), errors: [...new Set(errors)], shots: shots.slice(-4) };
}
