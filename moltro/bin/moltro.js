#!/usr/bin/env node
// Moltro: a terminal coding agent for local models. Full-screen "B3 cockpit" layout, no dependencies.
import readline from "node:readline";
import { PassThrough } from "node:stream";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile, execFileSync, spawn } from "node:child_process";
import http from "node:http";
import crypto from "node:crypto";
import { Agent, startPowerLog, powerInfo, loadConfig, saveConfig, listModels, webKey, studioKinds, openInBrowser, splitThink, stopProcesses, readMemory, MEMORY_MAX, PROVIDERS, PROVIDER_NAMES, STUDIO, findLmStudio, isLoaded, loadModel, unloadModel, loadedModels, cleanTerm } from "../agent.js";
import { MASCOT, MASCOT_CELLS } from "../sprites.js";
import { E, rgb, fg, bgc, strip, cw, width, fit, wrap, clip, secs, thumbLines as thumbPixels, clipboardImageRaw, shellKinds, tide, waveRow } from "../tui.js";
import { McpServer, loadMcpConfig, MCP_CONFIG } from "../mcp.js";
import { loadSkills, GLOBAL_SKILLS } from "../skills.js";
import { voice, loadVoice, unloadVoice, startRecording, transcribe, seconds } from "../voice.js";

const out = process.stdout, inp = process.stdin;
if (!out.isTTY || !inp.isTTY) { console.error("moltro needs an interactive terminal."); process.exit(1); }

/* ---------------- colors and text helpers ---------------- */
const THINK = `${E}29m`; // a no-op style code tagging open thinking lines, so a click on one can close it (plain[] has it stripped)
const C = {
  tan: fg("#ebb865"), tanL: fg("#f8d892"), tanD: fg("#a8895a"), dim: fg("#6b7385"), mute: fg("#454c5c"), line: fg("#2f3544"),
  grn: fg("#7ee787"), red: fg("#ff7b72"), blu: fg("#79c0ff"), yel: fg("#f0d35b"), pur: fg("#bc8cff"), w: fg("#ffffff"),
  b: s => `${E}1m${s}${E}22m`, inv: s => `${E}7m${s}${E}27m`, add: bgc("#12261a"), del: bgc("#2b1416"),
};
// Markdown tables become boxed tables (columns shrink and wrap to fit); everything else is wrapped and styled line by line.
const isRow = l => /^\s*\|.*\|\s*$/.test(l || "");
function mdLines(text, w) {
  const st = {}, out = [], src = text.split("\n");
  for (let i = 0; i < src.length;) {
    if (!st.code && isRow(src[i]) && /^\s*\|?\s*:?-{3,}/.test(src[i + 1] || "")) {
      let j = i + 2; while (j < src.length && isRow(src[j])) j++;
      const t = table([src[i], ...src.slice(i + 2, j)].map(l => l.trim().replace(/^\||\|$/g, "").split("|").map(c => c.trim())), w);
      if (t) { out.push(...t); i = j; continue; }
    }
    wrap(src[i], w).forEach(t => out.push(md(t, st))); i++;
  }
  return out;
}
function table(rows, w) { // null if it can't fit (then the raw lines are shown)
  const n = Math.max(...rows.map(r => r.length)); rows = rows.map(r => [...r, ...Array(n - r.length).fill("")]);
  const cols = [...Array(n)].map((_, j) => Math.max(3, ...rows.map(r => width(r[j].replace(/\*\*|`/g, "")))));
  while (cols.reduce((a, b) => a + b, 0) > w - 3 * n - 1) { const j = cols.indexOf(Math.max(...cols)); if (cols[j] <= 6) return null; cols[j]--; }
  const hr = (l, m, r) => C.line(l + cols.map(c => "─".repeat(c + 2)).join(m) + r), out = [hr("┌", "┬", "┐")];
  rows.forEach((r, i) => {
    const cells = r.map((c, j) => wrap(c.replace(/\*\*|`/g, ""), cols[j]));
    const h = Math.max(...cells.map(c => c.length));
    for (let k = 0; k < h; k++) out.push(C.line("│") + cells.map((c, j) => " " + fit(i ? (j ? C.w(c[k] || "") : C.b(C.w(c[k] || ""))) : C.b(C.blu(c[k] || "")), cols[j]) + " ").join(C.line("│")) + C.line("│"));
    out.push(i < rows.length - 1 ? hr("├", "┼", "┤") : hr("└", "┴", "┘"));
  });
  return out;
}
function md(line, st) {
  if (/^\s*```/.test(line)) { st.code = !st.code; return C.mute(line); }
  if (st.code) return C.blu(line);
  if (/^#{1,6}\s/.test(line)) return C.b(C.w(line.replace(/^#+\s/, "")));
  return line.replace(/`([^`]+)`/g, (_, c) => C.blu(c)).replace(/\*\*([^*]+)\*\*/g, (_, c) => C.b(C.w(c)));
}

/* ---------------- state ---------------- */
const cfg = loadConfig();
const agent = new Agent({ cwd: process.cwd(), cfg });
let pasteFrom = 0, palIdx = 0, models = [], input = "", cursor = 0, history = [], hIdx = 0, scroll = 0, pasting = false, asking = null;
const speed = [];

// [command, description, group]. The / menu and /help show them under their group.
const COMMANDS = [
  ["/model", "switch model", "Model"], ["/effort", "off · low · medium · high thinking", "Model"], ["/mode", "Read-only · Ask first · Edit freely · Full access", "Model"],
  ["/temp", "temperature: strict 0.0 → unpredictable 1.0 · /temp auto", "Model"],
  ["/max-tokens", "longest reply allowed, so loops get cut off · /max-tokens auto", "Model"],
  ["/vision-model", "looks at pictures for models that can't see · or none", "Model"],
  ["/speculative-decoding", "a second model reviews changes · or off", "Model"], ["/unload", "free the model from memory · voice: the voice model", "Model"],
  ["/sessions", "open, rename or delete past chats", "Chat"], ["/rename", "the model names this chat · /rename <name> for your own", "Chat"], ["/compact", "summarize the chat to free up context", "Chat"],
  ["/handoff", "new window with a drafted hand-off · [next prompt]", "Chat"], ["/rewind", "undo back to a message · esc esc", "Chat"], ["/btw", "side question that doesn't interrupt · /btw <question>", "Chat"],
  ["/clear", "start a fresh chat", "Chat"], ["/delete", "delete this chat and start fresh", "Chat"],
  ["/notifications", "turn the done alert and status popups on or off", "Chat"],
  ["/skills", "your skills · run one with @name", "Tools"], ["/mcp", "connected MCP servers and tools", "Tools"],
  ["/media", "open Moltro Media (pictures, video, music…) in a new window", "Tools"], ["/memory", "what Moltro remembers about you · open · clear", "Tools"], ["/websearch", "turn on web search (Tavily or Ollama key)", "Tools"], ["/gallery", "everything Moltro has made, in your browser", "Tools"],
  ["/stats", "speed, tokens, busiest days", "Info"], ["/help", "commands and keys", "Info"], ["/exit", "quit", "Info"],
];
const KEYS = [["⏎", "send"], ["⌥⏎  or  ctrl+j", "new line"], ["esc", "stop Moltro"], ["esc esc", "rewind (empty box)"], ["⇧tab · click a mode below", "change mode"], ["click “effort” below", "open /effort"], ["⌥c · click “chat only” below", "chat only, before the first message: no system prompt or tools, so replies start fast"],["click the model name at the top", "open /model"], ["↑ ↓", "earlier messages"], ["↑ (while Moltro works)", "edit a queued message"],
  ["wheel · ⇧↑↓ · fn↑↓", "scroll"], ["drag over text", "copy it"], ["ctrl+v · drag a file in", "attach an image"], ["hold space", "talk; let go and what you said is typed in, cleaned up"], ["@name", "run a skill"], ["ctrl+o · click", "show or hide the model's thinking"], ["← or tab (empty box)", "use the suggested next message"], ["!command", "run a shell command yourself"], ["ctrl+l", "redraw the screen"], ["ctrl+c", "quit"]];
// Modes, safest to freest (shift+tab cycles). The keys are what's saved in config; MODE_INFO is what the user sees.
const MODES = ["plan", "ask", "auto-edit", "full"], EFFORTS = ["off", "low", "medium", "high"];
const MODE_INFO = { plan: ["Read-only", "looks around and plans, changes nothing"], ask: ["Ask first", "asks before every edit and command"],
  "auto-edit": ["Edit freely", "edits files on its own, asks before commands"], full: ["Full access", "does anything without asking (only disk wipes ask)"] };
const modeName = m => MODE_INFO[m]?.[0] || m;
// One color per mode, safest green to freest red: the /mode grid and the ⇧tab bar at the bottom both use it.
const MODE_TINT = { plan: C.grn, ask: C.yel, "auto-edit": fg("#ffa657"), full: C.red };
// A color from red (t = 0) through yellow to green (t = 1), for the /temp and /effort sliders.
const hue = t => { const h = Math.max(0, Math.min(1, t)) * 2, c = 0.75, x = c * (1 - Math.abs((h % 2) - 1)), [r, g] = h < 1 ? [c, x] : [x, c];
  return fg("#" + [r + 0.2, g + 0.2, 0.25].map(n => Math.round(Math.min(1, n) * 255).toString(16).padStart(2, "0")).join("")); };

/* ---------------- Moltro ---------------- */
// "sharp" draws 2 pixels per cell with ▀ ▄. Some terminals (like the Claude app's) draw those from the font with
// gaps, which stripes the sprite, so there "solid" paints whole cells instead: chunkier, but clean.
const sharpOk = () => process.env.TERM_PROGRAM !== "claude-desktop";
let SEQ;
function buildSeq() {
  const S = sharpOk() ? MASCOT : MASCOT_CELLS;
  SEQ = {
    idle: { frames: S.idle.frames, loop: 0 },
    thinking: { frames: [...S.thinking.intro, ...S.thinking.frames], loop: S.thinking.intro.length },
    done: { frames: [...S.done.intro, ...S.done.frames], loop: S.done.intro.length, maxMs: 3200, then: () => "idle" },
    error: { frames: S.error.frames, loop: null, maxMs: 4600, then: () => (agent.busy ? "thinking" : "idle") },
    stopped: { frames: S.stopped.frames, loop: null, maxMs: S.stopped.frames.reduce((a, f) => a + f[1], 0), then: () => (agent.busy ? "thinking" : "idle") },
  };
}
buildSeq();
let M = { name: "idle", i: 0, start: Date.now(), next: Date.now() };
function setMascot(name) {
  if (M.name === name && name !== "error") return;
  if (M.name === "error" && name === "thinking" && Date.now() - M.start < SEQ.error.maxMs) return; // let the shredder finish
  M = { name, i: 0, start: Date.now(), next: Date.now() + SEQ[name].frames[0][1] };
  render();
}
function tickMascot(now) {
  const s = SEQ[M.name];
  if (s.maxMs && now - M.start >= s.maxMs) { setMascot(s.then()); return true; }
  if (now < M.next) return false;
  if (M.i + 1 < s.frames.length) M.i++; else if (s.loop != null) M.i = s.loop; else return false;
  M.next = now + s.frames[M.i][1];
  return true;
}
// A task ended by esc or ctrl+c plays "stopped", whatever state the agent reports as it winds down.
agent.onState = s => setMascot(s !== "thinking" && agent.ctrl?.signal.aborted ? "stopped" : s === "done" && M.name === "error" ? "error" : s);

/* ---------------- chat lines ---------------- */
// Each entry's lines are kept until something they show changes, so a long chat isn't re-wrapped 20 times a second while
// Moltro works. Live thinking (its clock) and permission prompts (the arrow selection) are always redrawn.
const lineCache = new WeakMap();
const entryKey = (e, W) => (e.type === "thinking" && e.live) || e.status === "ask" ? null
  : [W, showThoughts, e.text?.length, e.text?.slice(-48), e.color, e.status, e.summary, e.progress, e.tail?.length, e.media?.length, e.preview?.length, e.secs, e.live, e.arg, e.label, e.pending, e.err].join("|");
function chatLines(W) {
  const L = [];
  for (const e of agent.entries) {
    if (hidden(e)) continue;
    const key = entryKey(e, W), hit = key && lineCache.get(e);
    if (hit?.key === key) { for (const l of hit.lines) L.push(l); continue; }
    const at = L.length;
    if (e.type === "user") wrap(e.text, W - 2).forEach((t, i) => L.push((i ? "  " : C.b(C.tan("❯ "))) + t.split(TOKEN_RE).map((p, k) => (k % 2 ? C.dim(p) : p.split(/(@[a-z0-9-]+)/).map((q, j) => (j % 2 ? C.b(C.tan(q)) : C.tan(q))).join(""))).join("")));
    else if (e.type === "assistant") mdLines(e.text.trim(), W - 2).forEach((t, i) => L.push((i ? "  " : C.w("● ")) + t));
    else if (e.type === "btw") {
      const bw = W - 2, row = t => C.tan("│ ") + fit(t, bw - 4) + C.tan(" │");
      L.push(C.tan("╭" + "─".repeat(bw - 2) + "╮"), row(C.b(C.tan("/btw ")) + C.tanL(e.q)), row(""));
      (e.pending ? [C.dim("thinking about it… (Moltro keeps working)")] : e.err ? [C.red(e.text)] : mdLines(e.text.trim(), bw - 4)).forEach(t => L.push(row(t)));
      L.push(C.tan("╰" + "─".repeat(bw - 2) + "╯"));
    }
    else if (e.type === "thinking") {
      if (!e.live) {
        L.push(C.dim(`✻ thought for ${e.secs}s`) + C.mute(showThoughts ? "  (ctrl+o or click to hide)" : "  (ctrl+o or click to expand)"));
        if (showThoughts) wrap(e.text.trim(), W - 4).forEach(t => L.push(THINK + "  " + C.mute(t)));
      }
      else {
        L.push(C.tanL("✻ thinking") + C.dim(` · ${secs(Date.now() - e.start)}`));
        wrap(e.text.trim().slice(-4000), W - 2).slice(-6).forEach(t => L.push("  " + C.mute(t)));
      }
    } else if (e.type === "tool") {
      const dot = { running: C.tan, ask: C.tan, ok: C.grn, err: C.red, denied: C.mute }[e.status]("●");
      L.push(`${dot} ${C.b(C.w(e.label))}${C.dim("(" + e.arg.replace(/\s+/g, " ") + ")")}`);
      const sum = e.status === "running" ? C.tan(e.progress || "running…") : e.status === "ask" ? C.tan("waiting for you") : (e.status === "err" ? C.red : C.dim)(e.summary || "");
      L.push("  " + C.dim("⎿  ") + sum);
      if (e.preview && (e.status === "ask" || e.status === "ok")) {
        const shown = e.preview.slice(0, 8);
        for (const p of shown) {
          const row = clip(`${String(p.n).padStart(4)} ${p.kind} ${p.text}`, W - 6);
          L.push("     " + (p.kind === "+" ? C.add(C.grn(row.padEnd(W - 6))) : C.del(C.red(row.padEnd(W - 6)))));
        }
        if (e.preview.length > shown.length) L.push("     " + C.mute(`… ${e.preview.length - shown.length} more lines`));
      }
      if (e.tail && e.status !== "ask" && !e.media) e.tail.forEach(t => L.push("     " + C.mute(clip(t, W - 6))));
      for (const m of e.media || []) {
        if (m.type === "image") { m.thumb ??= thumbLines(m.path, Math.min(48, W - 8), 14) || []; m.thumb.forEach(l => L.push("     " + l)); }
        L.push("     " + C.tan({ image: "▣", audio: "♪", video: "▶", "3d": "◆" }[m.type] || "•") + " " + C.w(m.name.slice(0, W - 14)) + C.dim(m.seconds ? ` · ${Math.round(m.seconds)}s` : ""));
      }
      if (e.media?.length) L.push("     " + C.mute("full size in the gallery · /gallery"));
      if (e.status === "ask") {
        if (e.risk) L.push("  " + (e.risk.level === "too_destructive" ? C.red("⚠ Could cause serious damage") : C.tan("Higher risk")) + C.dim(e.risk.reason ? ` · ${e.risk.reason}` : ""));
        L.push("  " + C.tan("Allow this?"));
        const tint = [C.grn, C.yel, C.red];
        ASK.forEach(([k, label], i) => L.push(asking?.e === e && asking.idx === i ? "  " + tint[i](C.b(`▸ ${label}`)) + C.mute(`  ${k}`) : "    " + C.w(label) + C.mute(`  ${k}`)));
      }
    } else if (e.type === "summary") L.push((e.ok ? C.grn("✓ ") : C.red("✗ ")) + C.dim(e.text));
    else if (e.type === "info") wrap(e.text, W - 2).forEach(t => L.push("  " + (C[e.color] || C.dim)(t)));
    L.push("");
    if (key) lineCache.set(e, { key, lines: L.slice(at) });
  }
  const live = agent.entries.some(e => e.live);
  if (agent.busy && agent.queue.length && !asking) { // always visible while Moltro works, thinking and writing included
    if (live) L.push("");
    for (const q of agent.queue) wrap(`⧗ ${q.display}`, W - 4).forEach(t => L.push("  " + C.tanD(t))); // muted prompt color: yours, not sent yet
    L.push(C.mute("  queued · Moltro reads these at its next step · ↑ to edit"), "");
  }
  // Tide: calm while the model loads, the prompt is read or a tool runs, choppy as fast as tokens come in
  const spin = tide(Date.now(), agent.loading || agent.prefill || agent.compacting || agent.current ? 0 : agent.tps || 0), bar = (pct, w = 20) => C.tan("█".repeat(Math.round(pct / 100 * w))) + C.mute("░".repeat(w - Math.round(pct / 100 * w)));
  // A wait we can only estimate (t and expect in seconds): straight to 90% at the expected time, then easing toward 99% if it
  // runs long. Nothing to expect yet (never measured): an easing curve that's 63% of the way at tau seconds.
  const eased = (t, expect, tau) => Math.min(99, Math.floor(expect ? (t < expect ? 90 * t / expect : 90 + 9 * (1 - Math.exp(-(t / expect - 1) * 2))) : 100 * (1 - Math.exp(-t / tau))));
  const ld = agent.loading;
  if (ld && !asking) { // the model going into memory: at the start of a session, or the first message after it was unloaded
    const t = (Date.now() - ld.t0) / 1000, expect = ld.expect / 1000;
    ld.pct = Math.max(ld.pct, eased(t, expect, 15));
    const left = expect > t ? ` · ~${secs(Math.max(1000, (expect - t) * 1000))} left` : "";
    L.push(`${spin} ${C.tanL("Loading model")} ${bar(ld.pct)} ${C.tanL(ld.pct + "%")} ${C.dim(`· ${ld.model}${left} · ${secs(Date.now() - ld.t0)}`)}`);
  } else if (agent.busy && !live && !asking) {
    const k = agent.compacting, pf = agent.prefill;
    if (pf && !agent.current && !agent.streamingTool && Date.now() - pf.t0 > 500) {
      // with a measured speed: time so far vs the expected wait; before the first measurement, an easing curve
      const t = (Date.now() - pf.t0) / 1000, expect = pf.rate ? pf.need / pf.rate : 0;
      pf.pct = Math.max(pf.pct, eased(t, expect, 8));
      const left = expect > t ? ` · ~${secs(Math.max(1000, (expect - t) * 1000))} left` : "";
      L.push(`${spin} ${C.tanL("Processing prompt")} ${bar(pf.pct)} ${C.tanL(pf.pct + "%")} ${C.dim(`· ${num(pf.need)} tokens${left} · ${secs(Date.now() - agent.busyStart)} · esc to stop`)}`);
    } else if (k) { // estimated: the wait before the first word, then words written against a typical summary's length
      const now = Date.now(), f = k.first ? 0.25 + 0.75 * Math.min(1, k.chars / 3000) : 0.25 * (1 - Math.exp(-(now - k.t0) / 6000));
      k.pct = Math.max(k.pct || 0, Math.min(99, Math.floor((k.i + Math.min(0.98, f)) / k.n * 100)));
      L.push(`${spin} ${C.tanL("Compacting")} ${bar(k.pct)} ${C.tanL(k.pct + "%")} ${C.dim(`${k.n > 1 ? `· part ${k.i + 1} of ${k.n} ` : ""}· ${secs(now - agent.busyStart)} · esc to stop`)}`);
    } else
    L.push(`${spin} ${C.tanL(agent.current ? `Moltro is running ${agent.current}` : agent.streamingTool ? `Moltro is writing ${agent.streamingTool.name} · ${(agent.streamingTool.chars / 1000).toFixed(1)}k chars` : "Moltro is working")} ${C.dim(`· ${secs(Date.now() - agent.busyStart)} · esc to stop`)}`);
  }
  return L;
}

// [images] [audio] [tools] [thinking], in that order, for what the model supports
// thinkingOff: the top bar shows [thinking-off] at effort off, once the server has accepted turning it off (it says so with a 400 if it can't)
const CMD_W = Math.max(...COMMANDS.map(([c]) => c.length)) + 2; // command column width in menus
// /model and the reviewer picker: one section per server; each row shows loaded, measured speed, context size and what it can do.
const kctx = n => !n ? "" : n >= 1e6 ? +(n / 1e6).toFixed(1) + "M" : Math.round(n / 1000) + "K";
function modelItems(list, cur) { // cur: the model in use (the reviewer, for that picker), marked "← now"
  const sp = new Map(); // ponytail: reads all of stats.jsonl each time the picker opens; fine until it's tens of MB
  try { for (const l of fs.readFileSync(STATS_FILE, "utf8").split("\n")) if (l.includes('"reply"') && l.includes('"tps"')) { const r = JSON.parse(l); if (r.tps) { const k = r.provider + "|" + r.model; sp.set(k, [...(sp.get(k) || []), r.tps].slice(-30)); } } } catch {}
  const med = a => a ? [...a].sort((x, y) => x - y)[a.length >> 1] : null;
  const fastest = Math.max(1, ...list.map(m => med(sp.get(m.provider + "|" + m.id)) || 0));
  const row = m => { const t = med(sp.get(m.provider + "|" + m.id)), now = cur && m.id === cur.id && m.provider === cur.provider;
    return { label: m.id, value: m, hint: (m.loaded ? C.grn("●") : " ") + " " + (t ? hue(Math.min(1, t / fastest))(String(Math.round(t)).padStart(3) + " tok/s") : C.mute("not tried")) + C.mute(" · ") + C.w(kctx(m.ctx).padStart(5)) + C.dim(" ctx") + (m.caps?.length ? "   " + capTags(m) : "") + (now ? C.tan("  ← now") : "") }; };
  return Object.keys(PROVIDER_NAMES).flatMap(p => { const g = list.filter(m => m.provider === p); return g.length ? [{ header: true, label: p === "llamacpp" ? "llama.cpp · connected" : PROVIDER_NAMES[p] }, ...g.map(row)] : []; });
}
const capTags = (m, thinkingOff = false) => ["images", "audio", "tools", "thinking"].filter(c => m.caps?.includes(c)).map(c => C.mute("[") + (c === "thinking" && thinkingOff ? C.tan("thinking-off") : C.dim(c)) + C.mute("]")).join(" ");

/* ---------------- images ---------------- */
// Pasted or dropped images become [Image #n] in the input and are sent with the message.
const IMG_EXT = /\.(png|jpe?g|gif|webp|bmp|tiff?|heic)$/i;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "moltro-"));
// Pasted things sit in the input as short gray tokens: <image 1>, <197 words>. Their content is kept here.
let pasted = [];
const TOKEN_RE = /(<image \d+>|<\d+ words(?: #\d+)?>)/;
const tokenRanges = s => pasted.flatMap(p => { const r = []; for (let i = s.indexOf(p.label); i >= 0; i = s.indexOf(p.label, i + 1)) r.push([i, i + p.label.length]); return r; });
function pasteText(text) {
  const words = text.trim().split(/\s+/).length;
  let label = `<${words} words>`;
  if (pasted.some(p => p.label === label)) label = `<${words} words #${pasted.length + 1}>`;
  pasted.push({ kind: "text", label, text });
  return label;
}
const isLong = t => t.length > 800 || t.split("\n").length > 12;
function loadImage(file) {
  let src = file, mime = "image/" + (path.extname(file).slice(1).toLowerCase().replace("jpg", "jpeg"));
  try { // macOS: shrink anything over 1568px and convert to PNG, so HEIC etc. work and the image fits in context
    const dims = execFileSync("sips", ["-g", "pixelWidth", "-g", "pixelHeight", file], { encoding: "utf8" }).match(/\d+/g).map(Number).slice(-2);
    const out = path.join(tmpDir, `img${Date.now()}.png`);
    execFileSync("sips", [...(Math.max(...dims) > 1568 ? ["-Z", "1568"] : []), "-s", "format", "png", file, "--out", out], { stdio: "ignore" });
    src = out; mime = "image/png";
  } catch {}
  const buf = fs.readFileSync(src);
  if (buf.length > 20e6) throw new Error("image is over 20 MB");
  pasted = pasted.filter(p => input.includes(p.label)); // forget tokens that were deleted, so numbering follows what's in the box
  let n = 1; while (pasted.some(p => p.label === `<image ${n}>`)) n++;
  const label = `<image ${n}>`;
  pasted.push({ kind: "image", label, path: file, url: `data:${mime};base64,${buf.toString("base64")}` });
  return label;
}
// Reads the macOS clipboard through AppKit: a copied picture file (Finder), or image data as PNG, TIFF or JPEG.
// Terminal apps can only paste text, so ⌘V with an image does nothing there; ctrl+v (or an empty paste) calls this.

function clipboardImage() {
  if (process.platform !== "darwin") return null;
  try {
    const r = clipboardImageRaw(path.join(tmpDir, `clip${Date.now()}`)); // in tui.js
    const p = r.replace(/^(file|data):/, "");
    if (!r || (r.startsWith("file:") && !IMG_EXT.test(p))) return null;
    return loadImage(p);
  } catch { return null; }
}
// Dragging a file into Terminal types its path out like keystrokes, not as a paste, so check shortly after typing stops.
let pathTimer;
function schedulePathCheck() {
  clearTimeout(pathTimer);
  pathTimer = setTimeout(() => {
    const before = input, after = attachPaths(input);
    if (after !== before) { input = after; cursor = Math.max(0, Math.min(after.length, cursor + after.length - before.length)); render(); }
  }, 80);
}
// Image file paths (typed, pasted, or dragged in: quoted or with escaped spaces) turn into attachments.
const attachPaths = text => text.replace(/'([^']+)'|"([^"]+)"|((?:~|\/)(?:\\.|[^\s\\])+)/g, (m, a, b, c) => {
  const p = (a || b || c.replace(/\\(.)/g, "$1")).replace(/^~(?=\/)/, os.homedir());
  if (!IMG_EXT.test(p) || !fs.existsSync(p)) return m;
  try { return loadImage(p); } catch { return m; }
});

// A picture as terminal pixels, for previews in the chat. macOS sips scales it and writes a BMP we can read without libraries.
const thumbLines = (file, cols, maxLines) => thumbPixels(file, cols, maxLines, sharpOk(), tmpDir); // in tui.js

// The gallery: a local page with everything Moltro has made, from every saved chat plus this one, newest first.
// A dropdown narrows it (this session, today, past 7 days, all time); playtest and page screenshots are hidden unless
// ticked. Clicking an image enlarges it on the page (← → to flip, esc to close). Delete moves the file to the Trash
// (Moltro's own temp screenshots are just removed) and hides it from the gallery for good (~/.moltro/gallery-hidden.json).
const gallery = { url: null, opened: false, token: crypto.randomBytes(16).toString("hex"), cache: new Map(), index: new Map() };
const HIDDEN = path.join(os.homedir(), ".moltro/gallery-hidden.json");
const hiddenSet = () => { try { return new Set(JSON.parse(fs.readFileSync(HIDDEN, "utf8"))); } catch { return new Set(); } };
const isShot = m => !String(m.url || "").startsWith(STUDIO); // made by the generate tool = served by Studio; the rest are screenshots
const MIME = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime", mp3: "audio/mpeg", wav: "audio/wav", flac: "audio/flac", ogg: "audio/ogg", m4a: "audio/mp4", glb: "model/gltf-binary", gltf: "model/gltf+json" };
function galleryItems(scope, shots) {
  const groups = [];
  try {
    for (const f of fs.readdirSync(SESS_DIR)) { // saved chats; parsed once per change
      if (!f.endsWith(".json")) continue;
      const p = path.join(SESS_DIR, f), mt = fs.statSync(p).mtimeMs;
      let c = gallery.cache.get(p);
      if (!c || c.mt !== mt) {
        let d = {}; try { d = JSON.parse(fs.readFileSync(p, "utf8")); } catch {}
        c = { mt, s: { id: d.id, name: d.name || d.autoName || d.title || "", t: d.updated || d.created || mt }, media: (d.entries || []).flatMap(e => e.media || []) };
        gallery.cache.set(p, c);
      }
      if (c.s.id !== session.id) groups.push(c);
    }
  } catch {}
  groups.push({ s: { id: session.id, name: session.name || session.autoName || sessionTitle() || "this chat", t: Date.now() }, media: agent.entries.flatMap(e => e.media || []) });
  const from = { today: new Date().setHours(0, 0, 0, 0), week: Date.now() - 7 * 864e5 }[scope] || 0, hid = hiddenSet(), out = new Map();
  for (const g of groups) {
    if (scope === "session" && g.s.id !== session.id) continue;
    for (const m of g.media) {
      if (!shots && isShot(m)) continue;
      const id = crypto.createHash("sha1").update(m.path || String(m.url).slice(0, 300)).digest("hex").slice(0, 16);
      if (hid.has(id) || out.has(id)) continue;
      let t = g.s.t, local = false;
      try { t = fs.statSync(m.path).mtimeMs; local = true; } catch {}
      if (!local && !String(m.url).startsWith("data:")) continue; // the file is gone
      if (t < from) continue;
      const it = { id, type: m.type, prompt: m.prompt || m.name || "", path: m.path || "", seconds: m.seconds, t, sessionName: g.s.name, shot: isShot(m) };
      gallery.index.set(id, { ...it, local, url: m.url });
      out.set(id, it);
    }
  }
  return [...out.values()].sort((a, b) => b.t - a.t);
}
function serveFile(req, res, it) { // a file from disk (with Range, so videos can seek) or a screenshot kept as a data: URL
  if (!it.local) { const [, type, b64] = /^data:([^;]+);base64,(.*)$/s.exec(it.url) || []; if (!b64) { res.writeHead(404); return res.end(); } res.writeHead(200, { "content-type": type }); return res.end(Buffer.from(b64, "base64")); }
  const size = fs.statSync(it.path).size, type = MIME[path.extname(it.path).slice(1).toLowerCase()] || "application/octet-stream";
  const r = /bytes=(\d*)-(\d*)/.exec(req.headers.range || "");
  if (r) { const a = r[1] ? +r[1] : size - +r[2], b = r[1] && r[2] ? Math.min(+r[2], size - 1) : size - 1; res.writeHead(206, { "content-type": type, "content-range": `bytes ${a}-${b}/${size}`, "accept-ranges": "bytes", "content-length": b - a + 1 }); return fs.createReadStream(it.path, { start: a, end: b }).pipe(res); }
  res.writeHead(200, { "content-type": type, "content-length": size, "accept-ranges": "bytes" }); fs.createReadStream(it.path).pipe(res);
}
function trash(it) { // Finder's delete = Move to Trash, so it can be put back. Temp screenshots are only Moltro's scratch copies.
  return new Promise(done => execFile("osascript", ["-e", "on run a", "-e", 'tell application "Finder" to delete (POSIX file (item 1 of a) as alias)', "-e", "end run", it.path], { timeout: 60000 }, err => {
    if (!err) return done(true);
    if (it.path.startsWith(fs.realpathSync(os.tmpdir()))) { fs.rmSync(it.path, { force: true }); return done(true); }
    done(false);
  }));
}
const GALLERY_HTML = token => `<!doctype html><meta charset="utf-8"><title>Moltro gallery</title>
<script type="module" src="https://ajax.googleapis.com/ajax/libs/model-viewer/4.0.0/model-viewer.min.js"></script>
<style>body{margin:0;background:#0c0e13;color:#d6dae3;font:14px/1.45 -apple-system,system-ui,sans-serif;padding:24px 36px}
header{display:flex;align-items:center;gap:14px;flex-wrap:wrap;margin:0 0 22px}h1{font:600 20px Menlo,monospace;color:#fff;margin:0 12px 0 0}h1 span{color:#ebb865}
select{background:#151821;color:#d6dae3;border:1px solid #2f3544;border-radius:8px;padding:6px 10px;font:13px -apple-system,system-ui}
label{color:#8a93a6;font-size:13px;display:flex;align-items:center;gap:6px;cursor:pointer}#count{color:#6b7385;font:12px Menlo,monospace;margin-left:auto}
#g{display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:20px}
.c{position:relative;background:#151821;border:1px solid #262b37;border-radius:12px;overflow:hidden}
.c img,.c video,.c model-viewer{display:block;width:100%;background:#0a0b0f}.c img{cursor:zoom-in;aspect-ratio:auto}.c model-viewer{height:320px}
.c audio{width:calc(100% - 28px);margin:18px 14px 6px}.m{padding:10px 14px 14px}.k{font:12px Menlo,monospace;color:#ebb865}.k i{color:#6b7385;font-style:normal}
.p{color:#aab2c2;margin-top:4px}.n{font:11px Menlo,monospace;color:#454c5c;margin-top:6px;word-break:break-all}
.del{position:absolute;top:8px;right:8px;opacity:0;transition:opacity .15s;background:rgba(12,14,19,.88);color:#ff7b72;border:1px solid #4a2a2c;border-radius:8px;padding:5px 10px;font:12px -apple-system,system-ui;cursor:pointer}
.c:hover .del,.del:focus{opacity:1}.del:hover{background:#2b1416}
.empty{color:#6b7385;font:13px Menlo,monospace}
#lb{position:fixed;inset:0;background:rgba(5,6,9,.95);display:none;flex-direction:column;align-items:center;justify-content:center;z-index:9;cursor:zoom-out}
#lb.on{display:flex}#lb img{max-width:92vw;max-height:84vh;border-radius:8px;box-shadow:0 20px 60px #000;cursor:zoom-out}
#lb .cap{color:#aab2c2;margin-top:14px;max-width:80vw;text-align:center}#lb .cap b{color:#ebb865;font:12px Menlo,monospace;margin-right:8px}
.nav{position:fixed;top:50%;transform:translateY(-50%);font-size:44px;color:#fff;opacity:.45;cursor:pointer;padding:24px;user-select:none}.nav:hover{opacity:1}#prev{left:6px}#next{right:6px}</style>
<header><h1>MOLTRO <span>// gallery</span></h1>
<select id="scope"><option value="session">This session</option><option value="today">Today</option><option value="week">Past 7 days</option><option value="all">All time</option></select>
<label><input type="checkbox" id="shots"> include screenshots</label><span id="count"></span></header>
<div id="g"></div>
<div id="lb"><span class="nav" id="prev">‹</span><img alt=""><div class="cap"></div><span class="nav" id="next">›</span></div>
<script>
const T = "${token}", $ = s => document.querySelector(s), esc = s => String(s || "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
let items = [], sig = null, cur = -1;
$("#scope").value = localStorage.scope || "all"; $("#shots").checked = localStorage.shots === "1";
$("#scope").onchange = () => { localStorage.scope = $("#scope").value; load(); };
$("#shots").onchange = () => { localStorage.shots = $("#shots").checked ? "1" : "0"; load(); };
const src = m => "/file/" + m.id;
const view = m => m.type === "image" ? '<img loading="lazy" src="' + src(m) + '" data-id="' + m.id + '">' : m.type === "video" ? '<video controls loop preload="metadata" src="' + src(m) + '"></video>' : m.type === "audio" ? '<audio controls preload="metadata" src="' + src(m) + '"></audio>' : '<model-viewer src="' + src(m) + '" camera-controls auto-rotate shadow-intensity="1"></model-viewer>';
const when = t => new Date(t).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
function draw() {
  const names = { session: "this session", today: "today", week: "in the past 7 days", all: "" };
  $("#count").textContent = items.length + " item" + (items.length === 1 ? "" : "s");
  $("#g").innerHTML = items.length ? items.map(m => '<div class="c" id="c' + m.id + '"><button class="del" data-del="' + m.id + '">Delete</button>' + view(m) + '<div class="m"><div class="k">' + esc(m.shot ? "screenshot" : m.type) + (m.seconds ? " · " + Math.round(m.seconds) + "s" : "") + ' <i>· ' + when(m.t) + (m.sessionName ? " · " + esc(m.sessionName) : "") + '</i></div><div class="p">' + esc(m.prompt) + '</div><div class="n">' + esc(m.path) + '</div></div></div>').join("")
    : '<p class="empty">Nothing ' + (names[$("#scope").value] || "yet") + '. Ask Moltro for an image, a song, a sound, a voice line or a video.</p>';
}
async function load() {
  try {
    const j = await (await fetch("/feed?scope=" + $("#scope").value + "&shots=" + ($("#shots").checked ? 1 : 0), { cache: "no-store" })).json();
    const s = $("#scope").value + $("#shots").checked + j.map(m => m.id).join();
    if (s !== sig) { sig = s; items = j; draw(); } // redraw only when something changed, so playing videos keep playing
  } catch (e) {}
}
setInterval(load, 2000); load();
const imgs = () => items.filter(m => m.type === "image");
function show(i) { const l = imgs(); if (!l.length) return close(); cur = (i + l.length) % l.length; const m = l[cur]; $("#lb img").src = src(m); $("#lb .cap").innerHTML = "<b>" + (cur + 1) + "/" + l.length + "</b>" + esc(m.prompt); $("#lb").classList.add("on"); }
function close() { $("#lb").classList.remove("on"); cur = -1; }
document.addEventListener("click", async e => {
  const d = e.target.closest("[data-del]");
  if (d) {
    const m = items.find(x => x.id === d.dataset.del);
    if (!m || !confirm("Delete this " + (m.shot ? "screenshot" : m.type) + "?" + (m.path ? "\\n\\nThe file goes to the Trash: " + m.path : ""))) return;
    const r = await (await fetch("/delete/" + m.id, { method: "POST", headers: { "x-token": T } })).json().catch(() => ({}));
    if (!r.ok) return alert("Couldn't delete it.");
    items = items.filter(x => x.id !== m.id); sig = null; draw(); load();
    if (m.path && !r.trashed) alert("Removed from the gallery, but the file couldn't be moved to the Trash (Finder may need permission). It's still at:\\n" + m.path);
    return;
  }
  if (e.target.matches(".c img")) return show(imgs().findIndex(m => m.id === e.target.dataset.id));
  if (e.target.id === "prev") return show(cur - 1);
  if (e.target.id === "next") return show(cur + 1);
  if (e.target.closest("#lb")) close();
});
document.addEventListener("keydown", e => { if (cur < 0) return; if (e.key === "Escape") close(); else if (e.key === "ArrowLeft") show(cur - 1); else if (e.key === "ArrowRight") show(cur + 1); });
</script>`;
http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x");
  if (u.pathname === "/feed") { res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" }); return res.end(JSON.stringify(galleryItems(u.searchParams.get("scope") || "all", u.searchParams.get("shots") === "1"))); }
  if (u.pathname.startsWith("/file/")) { const it = gallery.index.get(u.pathname.slice(6)); if (!it) { res.writeHead(404); return res.end(); } try { return serveFile(req, res, it); } catch { res.writeHead(404); return res.end(); } }
  if (u.pathname.startsWith("/delete/") && req.method === "POST") {
    if (req.headers["x-token"] !== gallery.token) { res.writeHead(403); return res.end(); } // only this page (it has the token) can delete
    const it = gallery.index.get(u.pathname.slice(8));
    if (!it) { res.writeHead(404); return res.end("{}"); }
    const h = hiddenSet(); h.add(it.id); fs.mkdirSync(path.dirname(HIDDEN), { recursive: true }); fs.writeFileSync(HIDDEN, JSON.stringify([...h]));
    const trashed = it.local ? await trash(it) : false;
    res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ ok: true, trashed }));
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }); res.end(GALLERY_HTML(gallery.token));
}).listen(0, "127.0.0.1", function () { gallery.url = `http://127.0.0.1:${this.address().port}/`; });
const openGallery = () => gallery.url && openInBrowser(gallery.url).catch(() => {});
agent.onMedia = list => { // the first thing generated (not a screenshot) opens the gallery once
  if (!gallery.opened && list.some(m => !isShot(m))) { gallery.opened = true; openGallery(); }
};

/* ---------------- right rail ---------------- */
const RAIL = 28;
function railLines() {
  const sec = name => " " + C.mute(`── ${name} ${"─".repeat(Math.max(0, RAIL - 6 - name.length))}`);
  const status = { idle: C.dim("● idle"), thinking: C.tan("● thinking"), done: C.grn("● done"), error: C.red("● error"), stopped: C.yel("● stopped") }[M.name];
  const R = ["", ...SEQ[M.name].frames[M.i][0].map(l => "  " + l), "", " " + C.b(C.w("MOLTRO")) + "  " + status, "", ""];
  if (agent.plan) {
    R.push(sec("plan"));
    for (const it of agent.plan.slice(0, 8)) {
      const t = clip(it.text, RAIL - 4);
      R.push(" " + (it.status === "done" ? C.grn("✓ ") + C.dim(t) : it.status === "in_progress" ? C.tan("◐ ") + C.tanL(t) : C.mute("○ " + t)));
    }
  } else {
    R.push(sec("activity"));
    const acts = agent.entries.filter(e => e.type === "tool").slice(-4);
    if (!acts.length) R.push(" " + C.mute("nothing yet"));
    for (const a of acts) {
      const icon = { running: C.tan("◐"), ask: C.tan("◐"), ok: C.grn("✓"), err: C.red("✗"), denied: C.mute("○") }[a.status];
      R.push(` ${icon} ${C.w(a.label)} ${C.dim(a.arg.replace(/\s+/g, " ").slice(-(RAIL - a.label.length - 5)))}`);
    }
  }
  const win = agent.window || cfg.contextWindow;
  const pct = Math.min(100, Math.round(agent.tokensUsed() / win * 100));
  const fill = Math.round(pct / 10);
  R.push("", sec("context"), " " + C.tan("█".repeat(fill)) + C.mute("░".repeat(10 - fill)) + " " + C.w(pct + "%") + C.dim(` of ${Math.round(win / 1000)}k`));
  if (pct >= 70) R.push(" " + C.tan("↯ /handoff or /compact soon"));
  if (mem) { // unified memory: models █, apps ▓, free ░, then the loaded models (click one to unload it)
    const BW = RAIL - 3, n = b => Math.round(b / MEM_TOTAL * BW), mw = n(mem.models), aw = Math.min(BW - mw, n(mem.apps));
    const f = mem.free / MEM_TOTAL, fc = f < 0.1 ? C.red : f < 0.25 ? C.tan : C.grn;
    R.push("", sec("memory"), " " + C.tan("█".repeat(mw)) + C.dim("▓".repeat(aw)) + C.mute("░".repeat(BW - mw - aw)),
      " " + fc(C.b(gb(mem.free) + " free")) + C.dim(` of ${gb(MEM_TOTAL)}`), " " + C.tan("█") + C.dim(` models ${num1(mem.models)}  `) + C.dim("▓ apps " + num1(mem.apps)));
    railHits = {};
    if (loadedList.length) R.push("", sec("loaded · click to unload"));
    for (const m of loadedList) {
      const busy = inUse(m), cur = m.provider === cfg.provider && m.id === cfg.model, size = gb(m.bytes), ask = unloadAsk?.key === mkey(m) && Date.now() < unloadAsk.until;
      const room = RAIL - 4 - size.length - 1, name = clip(m.name, room);
      if (m.unloading) R.push(" " + C.mute("◌ " + clip(m.name, RAIL - 16) + " unloading…"));
      else if (busy) R.push(" " + C.tan("◐ ") + C.tanL(clip(m.name, RAIL - 12)) + C.mute(" in use"));
      else if (ask) { R.push(" " + C.red(C.b("✕ unload " + clip(m.name, RAIL - 12) + "?"))); railHits[R.length - 1] = m; R.push(" " + C.red("  click again to confirm")); railHits[R.length - 1] = m; }
      else if (m.provider === "media") { R.push(" " + C.tan("▣ ") + C.dim(name) + " ".repeat(Math.max(1, room - width(name) + 1)) + C.mute(size)); railHits[R.length - 1] = m; } // a generator
      else { R.push(" " + (cur ? C.grn("● ") + C.w(name) : C.dim("● ") + C.dim(name)) + " ".repeat(Math.max(1, room - width(name) + 1)) + C.mute(size)); railHits[R.length - 1] = m; }
    }
  }
  const max = Math.max(1, ...speed);
  const spark = speed.map(v => "▁▂▃▄▅▆▇█"[Math.min(7, Math.floor(v / max * 7.99))]).join("");
  R.push("", sec("speed"), " " + C.tan(spark || C.mute("·")) + " " + C.w(String(Math.round(agent.tps || speed.at(-1) || 0))) + C.dim(" tok/s"));
  return R;
}
// Unified memory, polled every 3s, split like Activity Monitor: used = app memory + wired + compressed, free = the rest.
// apps = what every process except the model servers holds; models = the rest of used (weights, context caches, GPU memory).
// ponytail: process sizes double-count shared memory a little, and the system's own wired memory lands under models.
const MEM_TOTAL = os.totalmem();
let mem = null, loadedList = [], railHits = {}, railX = Infinity, unloadAsk = null; // railHits: rail row → model it shows
const num1 = b => { const g = b / 2 ** 30; return String(g < 10 ? g.toFixed(1) : Math.round(g)); }, gb = b => num1(b) + " GB";
const mkey = m => m.provider + " " + m.id;
// a model Moltro is talking to right now can't be unloaded from the rail
const inUse = m => m.provider === "media" ? !m.how || (agent.jobs || []).some(j => j.state === "running" && m.jobs?.includes(j.kind)) // a generator mid-job
  : agent.busy && m.provider === cfg.provider && (m.id === cfg.model || m.id === cfg.reviewer?.id);
const run = (c, a = []) => new Promise(r => execFile(c, a, { maxBuffer: 1 << 22 }, (e, s) => r(e ? "" : s)));
// What each LM Studio model really takes in memory (weights + its context cache), not its file size. LM Studio runs each loaded
// model in its own worker process, and macOS counts that model's GPU memory in the worker's footprint (top's MEM column).
// Workers aren't labeled, so the biggest worker goes with the biggest model file, and so on.
// ponytail: pairing by size; two models of nearly the same size could swap numbers. top costs ~0.5s CPU, so every 15s.
let footprints = new Map(), memTick = 0, measured = new Set();
async function topMem(pids) { // pid → bytes, as top's MEM column counts them (GPU memory included)
  if (!pids.length) return new Map();
  const unit = { B: 1, K: 2 ** 10, M: 2 ** 20, G: 2 ** 30, T: 2 ** 40 };
  return new Map([...(await run("top", ["-l", "1", "-stats", "pid,mem", ...pids.flatMap(p => ["-pid", p])])).matchAll(/^\s*(\d+)\s+([\d.]+)([BKMGT])\+?\s*$/gm)].map(m => [m[1], m[2] * unit[m[3]]]));
}
async function lmsFootprints(lms) {
  const pids = (await run("ps", ["-axo", "pid=,command="])).split("\n").filter(l => /\.lmstudio\/.*connectPort/.test(l)).map(l => l.trim().split(/\s+/)[0]);
  if (!pids.length) return new Map();
  const ws = [...(await topMem(pids)).values()].sort((a, b) => b - a);
  const out = new Map();
  lms.slice().sort((a, b) => b.bytes - a.bytes).forEach((m, i) => { if (ws[i] >= m.bytes * 0.7) out.set(mkey(m), ws[i]); });
  return out;
}
// Ollama's own size (/api/ps) can be far off: it says 2.9 GB for a 74B nemotron whose process holds 28 GB. So measure the
// process that runs each model: Ollama starts one per model with --model <weights file>, and /api/show names that file.
const ollamaBlobs = new Map(); // model → its weight files, asked once
// The voice model's process is measured too (started by another window, it would otherwise show 0 GB).
async function ollamaFootprints(oll, voiceOn) {
  const all = (await run("ps", ["-axo", "pid=,command="])).split("\n"), procs = all.filter(l => /ollama/i.test(l) && l.includes("--model "));
  const pidOf = new Map(), vl = voiceOn && all.find(l => /llama-server/.test(l) && /voxtral/i.test(l));
  if (vl) pidOf.set("voice voxtral", vl.trim().split(/\s+/)[0]);
  for (const m of oll) {
    if (!ollamaBlobs.has(m.id)) {
      const files = await fetch(PROVIDERS.ollama.replace(/\/v1$/, "") + "/api/show", { method: "POST", body: JSON.stringify({ model: m.id }), signal: AbortSignal.timeout(3000) })
        .then(r => r.json()).then(j => [...(j.modelfile || "").matchAll(/^FROM (\/\S+)/gm)].map(x => x[1])).catch(() => null);
      if (files) ollamaBlobs.set(m.id, files);
    }
    const line = procs.find(l => (ollamaBlobs.get(m.id) || []).some(f => l.includes("--model " + f)));
    if (line) pidOf.set(mkey(m), line.trim().split(/\s+/)[0]);
  }
  const mem = await topMem([...pidOf.values()]);
  return new Map([...pidOf].filter(([, p]) => mem.has(p)).map(([k, p]) => [k, mem.get(p)]));
}
// Studio's generators (Mission Control): each runs in a process of its own, recognized by its command line.
// how: unloading it. comfy = ask ComfyUI to drop its models (it keeps running); kill = stop the worker (Studio starts a fresh
// one, loading the model again, on the next job); ace = stop the music server (Studio restarts it on demand); null = can't
// (TRELLIS only runs while it makes a 3D model). jobs: Moltro job kinds that use it, so it shows "in use" during one.
const MEDIA_PROCS = [[/main\.py\b.*--port 8188\b/, "ComfyUI (images)", "comfy", ["image", "remove_background"]], [/tts_worker\.py/, "Speech (Chatterbox)", "kill", ["speech"]],
  [/sfx_worker\.py/, "Sound effects (MOSS)", "kill", ["sound"]], [/video_worker\.py/, "Video (LTX)", "kill", ["video"]], [/acestep-api/, "Music (ACE-Step)", "ace", ["music"]],
  [/trellis-cli/, "3D (TRELLIS)", null, ["3d"]]];
async function unloadMedia(m) {
  if (m.how === "comfy") { const r = await fetch("http://127.0.0.1:8188/free", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ unload_models: true, free_memory: true }), signal: AbortSignal.timeout(5000) }); if (!r.ok) throw new Error(`ComfyUI answered ${r.status}`); }
  else if (m.how === "ace") await run("pkill", ["-f", "acestep-api"]);
  else if (m.how === "kill") process.kill(+m.pid, "SIGTERM");
  else throw new Error("it's making a 3D model right now; it stops by itself when that's done");
  measured.delete(mkey(m)); // measure it again on the next poll, so its row goes once the memory is back
}
async function pollMem() {
  const [vm, ps, list] = await Promise.all([run("vm_stat"), run("ps", ["-axo", "pid=,rss=,command="]), loadedModels().catch(() => [])]);
  if (!vm) return;
  if (voice.state === "ready") list.push({ provider: "voice", id: "voxtral", name: "Voxtral (voice)", bytes: voice.bytes });
  const procs = ps.split("\n").map(l => /^\s*(\d+)\s+(\d+)\s+(.*)/.exec(l)).filter(Boolean), media = new Set();
  for (const [, pid, rss, cmd] of procs) { const hit = MEDIA_PROCS.find(([re]) => re.test(cmd)); if (hit) { media.add(pid); list.push({ provider: "media", id: `${hit[1]} ${pid}`, name: hit[1], bytes: rss * 1024, pid, how: hit[2], jobs: hit[3] }); } }
  for (const m of list) if (m.provider === "llamacpp") m.pid = procs.find(p => p[3].includes(`--alias ${m.id} `))?.[1]; // the router runs each model in a process of its own
  const lms = list.filter(m => m.provider === "lmstudio"), oll = list.filter(m => m.provider === "ollama"), own = list.filter(m => m.pid);
  if (list.length && (memTick++ % 5 === 0 || list.some(m => !measured.has(mkey(m))))) { // every 15s, or a newly loaded model
    const [a, b, c] = await Promise.all([lmsFootprints(lms), ollamaFootprints(oll, list.some(m => m.provider === "voice")), topMem(own.map(m => m.pid))]);
    footprints = new Map([...a, ...b, ...own.filter(m => c.has(m.pid)).map(m => [mkey(m), c.get(m.pid)])]); list.forEach(m => measured.add(mkey(m)));
  }
  for (const m of list) if (footprints.has(mkey(m))) m.bytes = footprints.get(mkey(m));
  for (let i = list.length - 1; i >= 0; i--) if (list[i].provider === "media" && list[i].bytes < 2 ** 30) list.splice(i, 1); // an idle generator (under 1 GB) isn't listed
  const page = +(/page size of (\d+)/.exec(vm)?.[1] || 16384), pages = k => +(new RegExp(`${k}:\\s+(\\d+)`).exec(vm)?.[1] || 0) * page;
  const used = Math.min(MEM_TOTAL, pages("Anonymous pages") - pages("Pages purgeable") + pages("Pages wired down") + pages("Pages occupied by compressor"));
  const apps = Math.min(used, procs.reduce((n, [, pid, rss, cmd]) => !media.has(pid) && !/\.lmstudio\/|LM Studio|ollama|\.moltro\/llama\.cpp\//i.test(cmd) ? n + rss * 1024 : n, 0));
  const models = list.length ? used - apps : 0;
  const gone = new Set(loadedList.filter(m => m.unloading).map(mkey));
  mem = { free: MEM_TOTAL - used, models, apps: used - models };
  loadedList = list.map(m => gone.has(mkey(m)) ? { ...m, unloading: true } : m);
  render();
}
setInterval(pollMem, 3000); pollMem(); startPowerLog(); // power: for the energy numbers in /stats and under each task
// click on a rail row: first click on a model asks, a second click within 5s unloads it
async function railClick(row) {
  const m = railHits[row];
  if (!m || inUse(m) || m.unloading) return;
  if (unloadAsk?.key !== mkey(m) || Date.now() > unloadAsk.until) { unloadAsk = { key: mkey(m), until: Date.now() + 5000 }; setTimeout(render, 5050); return render(); }
  unloadAsk = null; m.unloading = true; render();
  try { await (m.provider === "voice" ? unloadVoice() : m.provider === "media" ? unloadMedia(m) : unloadModel(m.provider, m.id)); if (m.provider === cfg.provider && m.id === cfg.model) modelState = "unloaded"; }
  catch (e) { note(`Couldn't unload ${m.name}: ${e.message}`, "red"); m.unloading = false; }
  pollMem();
}

/* ---------------- media jobs ---------------- */
// A bar per image / speech / music / video / 3D job: what it is, how far along, what it's doing. The chat stays usable meanwhile.
// Click a running job's bar to cancel it: the first click asks, a second within 4s cancels.
const JOB_ICON = { image: "▣", remove_background: "▣", speech: "♪", sound: "♪", music: "♫", video: "▶", "3d": "◆" };
let shownJobs = [], jobRows = {}, jobAsk = null; // jobRows: frame row → the job drawn there
function jobClick(j) {
  if (jobAsk?.id !== j.id || Date.now() > jobAsk.until) { jobAsk = { id: j.id, until: Date.now() + 4000 }; setTimeout(render, 4050); return render(); }
  jobAsk = null; agent.cancelJob(j);
}
function jobLines(W) {
  const now = Date.now();
  shownJobs = (agent.jobs || []).filter(j => j.state === "running" || now - j.end < 6000);
  return shownJobs.map(j => {
    const pct = j.p != null ? Math.round(j.p * 100) : null, bw = 16, fill = j.state === "done" ? bw : pct != null ? Math.round(pct / 100 * bw) : 0;
    const bar = j.state === "error" || j.state === "cancelled" ? C.mute("━".repeat(bw)) : (j.state === "done" ? C.grn : C.tan)("━".repeat(fill)) + C.mute("─".repeat(bw - fill));
    const asked = j.state === "running" && jobAsk?.id === j.id && now < jobAsk.until;
    const right = asked ? C.red(C.b("click again to cancel")) : j.state === "done" ? C.grn("✓ done") + C.dim(` · ${secs(j.end - j.t0)}`) : j.state === "cancelled" ? C.dim("cancelled")
      : j.state === "error" ? C.red("✗ ") + C.dim(j.error || "failed")
      : (pct != null ? C.w(String(pct).padStart(3) + "%") : C.w("  …")) + C.dim(` ${j.stage} · ${secs(now - j.t0)}`);
    const head = C.tan(JOB_ICON[j.kind] || "•") + " " + C.w(j.kind.replace("_", " ")) + C.mute(` #${j.id}`) + " ";
    const room = Math.max(6, Math.floor((W - width(head) - bw - 4) * 0.4));
    return fit(head + C.dim(`“${clip(j.prompt, room)}”`) + "  " + bar + "  " + right, W);
  });
}

/* ---------------- input box ---------------- */
const SH_TINT = { bang: s => C.b(C.pur(s)), cmd: C.grn, flag: C.blu, str: C.yel, var: C.pur, op: C.pur, arg: C.w }; // see shellKinds
function inputBlock(bw) {
  const boxW = bw - 6, hint = voiceHint() || (asking && !input ? "↑↓ ⏎  or  y a n" : answering ? "⏎ answer · esc skip" : renaming ? "⏎ save name · esc cancel" : "⏎ send · ⌥⏎ new line");
  // Lay the input out as visual lines of cells: wrap at the box width, and start a new line at every line break
  // (a raw newline written to the terminal would push the rest of the box out of place).
  const rows = [[]];
  for (let i = 0, used = 0; i <= input.length;) {
    const ch = i < input.length ? String.fromCodePoint(input.codePointAt(i)) : " ", flat = ch === "\n" || ch === "\t", k = flat ? 1 : cw(ch, input[i + ch.length]);
    if (used + k > boxW) { rows.push([]); used = 0; }
    rows[rows.length - 1].push({ i, ch: flat ? " " : ch }); used += k;
    if (ch === "\n") { rows.push([]); used = 0; }
    i += ch.length;
  }
  const row = Math.max(0, rows.findIndex(r => r.some(c => c.i === cursor)));
  const first = Math.max(0, Math.min(row - 2, rows.length - 5));
  const toks = tokenRanges(input), sk = skillRanges(input), inR = (rs, i) => rs.some(([x, y]) => i >= x && i < y);
  const g = !input && ghost && !asking && !answering && !renaming && !picker ? ghost : null;
  if (g) { const h = "← use suggestion"; return [C.line("╭" + "─".repeat(bw - 2) + "╮"), C.line("│ ") + fit(C.tan("❯ ") + C.inv(g[0]) + C.mute(clip(g.slice(1), boxW - h.length - 4)), boxW + 1 - h.length) + " " + C.mute(h) + C.line(" │"), C.line("╰" + "─".repeat(bw - 2) + "╯")]; }
  // a !command (it runs in your shell when sent): the box turns purple and the command is colored like a shell would
  const sh = !answering && !renaming && input.trimStart().startsWith("!") ? shellKinds(input) : null, bd = sh ? C.pur : C.line;
  const showHint = rows.length === 1 && width(input) + 1 + hint.length + 1 <= boxW;
  const lines = rows.slice(first, first + 5).map((cells, k) => {
    const body = cells.map(({ i, ch }) => (i === cursor ? C.inv(ch) : inR(toks, i) ? C.dim(ch) : sh ? (SH_TINT[sh[i]] || C.w)(ch) : inR(sk, i) ? C.tan(ch) : C.w(ch))).join("");
    const pre = k + first === 0 ? (sh ? C.pur : C.tan)("❯ ") : "  ";
    if (showHint) return bd("│ ") + fit(pre + body, boxW + 1 - hint.length) + " " + C.mute(hint) + bd(" │");
    return bd("│ ") + fit(pre + body, boxW + 2) + bd(" │");
  });
  return [bd("╭" + "─".repeat(bw - 2) + "╮"), ...lines, bd("╰" + "─".repeat(bw - 2) + "╯")];
}

// The git branch of the project folder, from .git/HEAD (no git process), checked at most every 5 seconds.
let branch = { at: 0, name: "" };
function gitBranch() {
  if (Date.now() - branch.at < 5000) return branch.name;
  branch = { at: Date.now(), name: "" };
  for (let d = agent.cwd; ; d = path.dirname(d)) {
    try { const h = fs.readFileSync(path.join(d, ".git/HEAD"), "utf8").trim(); branch.name = h.startsWith("ref: refs/heads/") ? h.slice(16) : h.slice(0, 7); break; } catch {}
    if (path.dirname(d) === d) break;
  }
  return branch.name;
}

/* ---------------- frame ---------------- */
// At most 30 frames a second, however fast tokens stream in.
let timer = null, lastDraw = 0, prev = [], lastTotal = 0;
// Mouse selection: drag to highlight, let go to copy. Screen cells, so it's whatever is on screen (chat column only).
let sel = null, plain = [], selW = 0, flash = null; // sel: { a: [row, col], b: [row, col] }; plain: the last frame as text
const selRange = () => { if (!sel) return null; const [a, b] = [sel.a, sel.b].sort((x, y) => x[0] - y[0] || x[1] - y[1]); return a[0] === b[0] && a[1] === b[1] ? null : [a, b]; };
// Paint columns c1..c2 (exclusive) of a styled row with the selection background, keeping its text colors.
// Mouse reports give screen columns; the frame's text (plain[]) is indexed by character. They differ after a wide character.
function idxAt(s, col) {
  let n = 0, i = 0;
  while (i < s.length) { const c = String.fromCodePoint(s.codePointAt(i)), k = cw(c, s[i + c.length]); if (n + k > col) break; n += k; i += c.length; }
  return i;
}
function hilite(s, c1, c2, on = `${E}48;2;58;76;110m`) {
  let o = "", n = 0;
  for (let i = 0; i < s.length;) {
    if (s[i] === "\x1b") { const m = /^\x1b\[[0-9;?]*[A-Za-z]/.exec(s.slice(i, i + 32)); if (m) { o += m[0] + (n > c1 && n < c2 ? on : ""); i += m[0].length; continue; } }
    if (n === c1) o += on; if (n === c2) o += `${E}49m`;
    o += s[i++]; n++;
  }
  return o + (n > c1 && n < c2 ? `${E}49m` : "");
}
// Hover: whatever a click would act on lights up a little (needs any-motion mouse reports, ?1003).
const URL_RE = /https?:\/\/[^\s│)]+/g, HOVER = `${E}48;2;38;44;58m`;
let hover = null, hoverKey = ""; // hover: [row, col] of the mouse on screen
// rows: the frame as text; styled: the same rows with their codes. Returns { m } for a rail model, or { spans: [[row, from, to]] }.
function hoverTarget(rows, styled) {
  if (!hover || selRange()) return null;
  let [r, c] = hover;
  if (c >= railX) { const m = railHits[r - 2]; return m && !inUse(m) && !m.unloading ? { m } : null; }
  c = idxAt(rows[r] || "", c); // from here on, a position in the row's text
  const foot = !picker && !asking && !answering && barHit(r, c);
  if (foot) return { spans: [foot.span] };
  const row = rows[r] || "", url = [...row.matchAll(URL_RE)].find(m => c >= m.index && c < m.index + m[0].length);
  if (url) return { spans: [[r, url.index, url.index + url[0].length]] };
  const tog = y => rows[y].includes("✻ thought for") || (showThoughts && styled[y]?.includes(THINK)); // one click toggles every thinking block, so they all light up
  return tog(r) ? { spans: rows.map((_, y) => y).filter(tog).map(y => [y, 2, idxAt(rows[y], selW - 1)]) } : null;
}
// switch mode; the footer says briefly what the new one does
function setMode(m) { cfg.mode = m; saveConfig(cfg); flash = { text: `${modeName(m)}: ${MODE_INFO[m][1]}`, until: Date.now() + 2500 }; setTimeout(render, 2550); render(); }
// chat only (⌥C, or click it in the footer): no system prompt and no tools. Only before the first message: the system prompt
// can't come or go in the middle of a chat, so once anything is sent (a prompt, or a !command Moltro sees) the switch is gone.
const chatStarted = () => agent.messages.length > 1; // messages[0] is the system prompt
function toggleBare() { if (chatStarted()) return; agent.bare = !agent.bare; flash = { text: agent.bare ? "Chat only on: no system prompt or tools, so replies start fast" : "Chat only off: tools are back from the next message", until: Date.now() + 2500 }; setTimeout(render, 2550); render(); }
const chatOnly = () => (agent.bare ? "◉" : "○") + " chat only";
// The top bar and the footer: click the model name to open /model, a mode to switch to it, or "effort …" to open /effort.
// When the window is too narrow to list every mode, the one shown cycles to the next, like ⇧⇥.
// Returns the clicked span and what the click does.
function barHit(r, c) {
  const row = plain[r] || "";
  const at = (t, go) => { const i = row.indexOf(t); return i >= 0 && c >= i && c < i + t.length ? { span: [r, i, i + t.length], go } : null; };
  if (r === 0 && cfg.model) return at("● " + cfg.model, () => command("/model"));
  const job = jobRows[r];
  if (job?.state === "running" && c < selW) return { span: [r, 2, idxAt(row, selW - 1)], go: () => jobClick(job) };
  if (r !== plain.length - 1 || c >= selW) return null;
  const all = MODES.some(m => m !== cfg.mode && row.includes("○ " + modeName(m))), next = MODES[(MODES.indexOf(cfg.mode) + 1) % MODES.length];
  for (const m of MODES) { const h = at((m === cfg.mode ? "◉ " : "○ ") + modeName(m), () => setMode(all ? m : next)); if (h) return h; }
  return (!chatStarted() && at(chatOnly(), toggleBare)) || at("effort " + cfg.effort, () => command("/effort"));
}
const keyOf = t => !t ? "" : t.m ? mkey(t.m) : JSON.stringify(t.spans);
function copySelection() {
  const r = selRange(); if (!r) return;
  const [[r1, c1], [r2, c2]] = r, lines = [];
  for (let y = r1; y <= r2; y++) lines.push((plain[y] || "").slice(0, idxAt(plain[y] || "", selW)).slice(y === r1 ? c1 : 0, y === r2 ? c2 + 1 : selW).trimEnd());
  const ind = Math.min(...lines.slice(1).filter(l => l.trim()).map(l => l.match(/^ */)[0].length)); // the shared indent of the lines after the first
  const text = [lines[0].trimStart(), ...lines.slice(1).map(l => l.slice(ind))].join("\n").trim();
  if (!text) return;
  try { const p = spawn("pbcopy"); p.on("error", () => {}); p.stdin.end(text); } catch {}
  if (process.platform !== "darwin") out.write(`\x1b]52;c;${Buffer.from(text).toString("base64")}\x07`); // other systems: ask the terminal to copy
  flash = { text: `copied ${text.length} character${text.length === 1 ? "" : "s"}`, until: Date.now() + 2000 }; setTimeout(render, 2050);
}
function render() {
  if (timer) return;
  timer = setTimeout(() => { timer = null; lastDraw = Date.now(); draw(); }, Math.max(0, 33 - (Date.now() - lastDraw)));
}
function draw() {
  const cols = out.columns || 100, rows = out.rows || 30;
  const rail = cols >= 90 ? RAIL : 0, chatW = cols - (rail ? rail + 1 : 0), pad = 2, W = chatW - pad - 2;
  const model = models.find(m => m.id === cfg.model && m.provider === cfg.provider);
  const top = cfg.model ? " " + (!model || modelState === "unloaded" ? C.red("●") : modelState === "loading" ? C.tan("●") : C.grn("●")) + " " + C.b(C.w(cfg.model)) + (modelState === "unloaded" ? C.mute(" unloaded") : modelState === "loading" ? C.tan(" loading…") : "") + (agent.lean ? "  " + C.mute("[") + C.tan("lean") + C.mute("]") : "") + (cfg.reviewer?.id ? C.mute("  ⇄ ") + C.dim(cfg.reviewer.id) : "") + (session.name || session.autoName ? C.mute("  ·  ") + C.dim(session.name || session.autoName) : "") : " " + C.red("●") + " " + C.dim("no model · start Ollama or LM Studio, then /model");
  // the project folder (shortened to its last part if the full path doesn't fit) and its git branch, on the right
  const room = cols - width(top) - 3, br = gitBranch(), tail = br ? " · " + br : "";
  const dir = [agent.cwd.replace(os.homedir(), "~"), "…/" + path.basename(agent.cwd)].find(d => width(d) + width(tail) + 1 <= room);
  const where = dir ? C.dim(dir) + (br ? C.mute(" · ") + C.tanL(br) : "") + " " : "";
  const topLine = where ? top + " ".repeat(Math.max(1, cols - width(top) - width(where))) + where : top;
  const sep = C.line("─".repeat(chatW) + (rail ? "┬" + "─".repeat(rail) : ""));

  const box = inputBlock(W + 1);
  const on = m => (MODE_TINT[m] || C.grn)("◉ " + modeName(m));
  const modes = MODES.map(m => (m === cfg.mode ? on(m) : C.mute("○ " + modeName(m)))).join("  "), mode1 = on(cfg.mode) + C.mute("  ⇧⇥ mode");
  const fl = cfg.popups !== false && flash && Date.now() < flash.until && C.grn("✓ " + flash.text), eff = C.dim("effort ") + (cfg.effort === "off" ? C.dim : C.w)(cfg.effort);
  // the chat only switch, until the chat starts; after that only a plain label, if it's on
  const chat = chatStarted() ? (agent.bare ? C.tan("chat only") : "") : (agent.bare ? C.tan : C.mute)(chatOnly()), dot = C.mute(" · "), chatDot = chat && chat + dot;
  const vh = voiceHint(), right = (vh && (talk ? C.red : C.tan)(vh)) || fl || chatDot + eff + dot + C.dim("worked ") + C.w(secs(agent.workedNow()));
  // narrower windows: just the current mode, then no time worked, then effort (or chat only, when it's on), then the mode alone
  const [ml, rl] = [[modes, right], [mode1, right], [mode1, fl || chatDot + eff], [mode1, fl || (agent.bare ? chat : eff)], [mode1, ""]].find(([a, b]) => width(a) + width(b) + 2 <= W) || [mode1, ""];
  const footer = " " + ml + " ".repeat(Math.max(1, W - width(ml) - width(rl))) + rl;
  const jobs = jobLines(W), bodyH = rows - 2, chatH = Math.max(1, bodyH - box.length - jobs.length - 1);
  jobRows = Object.fromEntries(shownJobs.map((j, i) => [2 + chatH + i, j])); // the bars sit right under the chat

  let lines = chatLines(W);
  if (scroll && lines.length > lastTotal) scroll += lines.length - lastTotal; // scrolled up: new output shouldn't move what you're reading
  lastTotal = lines.length;
  const maxScroll = Math.max(0, lines.length - chatH);
  scroll = Math.min(scroll, maxScroll);
  let view = lines.slice(Math.max(0, lines.length - chatH - scroll)).slice(0, chatH);
  if (scroll) view[view.length - 1] = C.tan(`  ↓ ${scroll} more lines · scroll down or ⇧↓`);
  while (view.length < chatH) view.push("");
  const chatView = [...view]; // the chat's own rows, before any menu lands on them: only these get the wave
  // A slim scrollbar once the chat is taller than the window: the thumb's size is the share on screen, its place where you are.
  // It's drawn on the line between the chat and the rail, or in the last column when the rail is hidden.
  const sb = [];
  if (lines.length > chatH && !help && !stats) {
    const th = Math.max(1, Math.round(chatH * chatH / lines.length)), t0 = Math.round((maxScroll - scroll) / maxScroll * (chatH - th));
    for (let r = 0; r < chatH; r++) sb.push(r >= t0 && r < t0 + th ? C.dim("┃") : C.line("│"));
  }
  // menus sit on top of the bottom of the chat
  if (help) { const hl = helpLines(W); help.scroll = Math.max(0, Math.min(help.scroll, hl.length - chatH)); view = hl.slice(help.scroll, help.scroll + chatH); }
  else if (stats) { readStats(); const sk = [stats.scope, W, statsCache.size, session.id, Math.floor(Date.now() / 1000)].join("|"), sl = statsMemo.key === sk ? statsMemo.sl : (statsMemo = { key: sk, sl: statsLines(W) }).sl; stats.scroll = Math.max(0, Math.min(stats.scroll, sl.length - chatH)); view = sl.slice(stats.scroll, stats.scroll + chatH); }
  // a menu taller than a short window loses its top lines (a slider's title), never the input box
  else if (picker) { const pl = pickerLines(chatH, W).slice(-chatH); while (view.length < chatH) view.push(""); view.splice(chatH - pl.length, pl.length, ...pl); }
  else if (input.startsWith("/") && !input.includes(" ") && !asking) {
    const hits = paletteHits();
    if (palIdx >= hits.length) palIdx = 0;
    const heads = hits.length + new Set(hits.map(h => h[2])).size + 1 <= chatH;
    let pal = hits.flatMap(([c, d, g], i) => [...(heads && g !== hits[i - 1]?.[2] ? [C.mute("  " + g.toUpperCase())] : []), i === palIdx ? C.tan(C.b("▸ " + c.padEnd(CMD_W))) + C.tanL(clip(d, W - CMD_W - 2)) : C.w("  " + c.padEnd(CMD_W)) + C.dim(clip(d, W - CMD_W - 2))]);
    const room = chatH - 1; // more commands than rows: show the ones around the highlight (no group titles then, so rows = commands)
    if (pal.length > room) { const s0 = Math.max(0, Math.min(palIdx - (room >> 1), pal.length - room)); pal = pal.slice(s0, s0 + room); }
    if (pal.length) { while (view.length < chatH) view.push(""); view.splice(Math.max(0, chatH - pal.length - 1), pal.length + 1, ...pal, C.mute("↑↓ choose · tab complete · ⏎ run")); }
  } else if (!asking && skillAtCursor() && !skills().length) {
    while (view.length < chatH) view.push(""); view.splice(chatH - 1, 1, C.mute("No skills yet. Ask Moltro to make one, e.g. \"make a skill called review that checks my code\"."));
  } else if (skillHits().length && !asking) {
    const hits = skillHits().slice(0, Math.max(1, chatH - 2));
    if (palIdx >= hits.length) palIdx = 0;
    const w = Math.max(...hits.map(k => k.name.length)) + 3;
    const pal = hits.map((k, i) => (i === palIdx ? C.tan(C.b("▸ @" + k.name.padEnd(w))) + C.tanL(k.description) : C.w("  @" + k.name.padEnd(w)) + C.dim(k.description)));
    while (view.length < chatH) view.push(""); view.splice(Math.max(0, chatH - pal.length - 1), pal.length + 1, ...pal, C.mute("↑↓ choose · tab or ⏎ to use"));
  }
  while (view.length < chatH) view.push("");
  // The dot wave behind the chat, always on, in the empty cells after each line (menus, /help and /stats cover it)
  const now = Date.now(), vw = (rail ? chatW : cols - 1) - pad;
  const waved = !help && !stats ? view.map((l, r) => { const w = width(l); return l === chatView[r] && vw - w >= 4 ? l + (w ? `${E}0m ` : "") + waveRow(w ? w + 1 : 0, vw, r, chatH, now) : l; }) : view;
  const left = [...waved, ...jobs, ...box, footer].map(l => " ".repeat(pad) + l);
  const bare = waved === view ? left : [...view, ...jobs, ...box, footer].map(l => " ".repeat(pad) + l); // the same without the wave
  const R = rail ? railLines() : [];

  // Each body row is the chat column, then its tail: the scrollbar column (the line by the rail) and the rail.
  const frame = [fit(topLine, cols), sep], tails = [], tailOf = (r, railRow = fit(R[r] || "", rail)) => rail ? (sb[r] || C.line("│")) + railRow : sb[r] || " ";
  for (let r = 0; r < bodyH; r++) frame.push(fit(left[r] || "", rail ? chatW : cols - 1) + (tails[r + 2] = tailOf(r)));
  plain = frame.map((row, i) => strip(i < 2 || bare === left ? row : fit(bare[i - 2] || "", rail ? chatW : cols - 1) + tails[i])); selW = rail ? chatW : cols - 1; railX = rail ? chatW + 1 : Infinity; // selW stops before the scrollbar
  const ht = hoverTarget(plain, frame); hoverKey = keyOf(ht);
  if (ht?.m) R.forEach((_, r) => { if (railHits[r] === ht.m) frame[r + 2] = fit(left[r] || "", chatW) + (tails[r + 2] = tailOf(r, hilite(fit(R[r], rail), 1, rail, HOVER))); });
  else if (ht) for (const [y, a, b] of ht.spans) frame[y] = hilite(frame[y], a, b, HOVER);
  const sr = selRange();
  if (sr) for (let y = sr[0][0]; y <= sr[1][0]; y++) if (frame[y]) { const end = idxAt(plain[y], selW); frame[y] = hilite(frame[y], y === sr[0][0] ? sr[0][1] : 0, Math.min(end, y === sr[1][0] ? sr[1][1] + 1 : end)); }
  // Rewrite only rows that changed, inside a synchronized update (?2026) so the terminal shows the whole frame at once.
  // A row's tail goes to its own column with a cursor move: a character the terminal draws wider or narrower than width()
  // counts (some emoji) would otherwise push the scrollbar and rail sideways on that row, leaving a hole in the scrollbar.
  // (Hover and selection only touch the chat column, so the tail is still the row's ending.)
  let buf = "";
  const tailAt = rail ? chatW + 1 : cols;
  frame.forEach((row, i) => {
    if (prev[i] === row) return;
    const t = tails[i], split = t && row.endsWith(t);
    buf += `${E}${i + 1};1H` + (split ? row.slice(0, -t.length) + `${E}${i + 1};${tailAt}H` + t : row);
  });
  prev = frame;
  if (buf) out.write(`${E}?2026h${buf}${E}?2026l`);
}

/* ---------------- menus ---------------- */
// One arrow-key picker for every list of choices.
let picker = null;
function openPicker(title, items, current, pick, opts = {}) {
  // items with header: true are section titles: drawn dim, skipped by the arrows
  const at = items.findIndex(i => !i.header && i.value === current);
  picker = { title, items, pick, idx: at >= 0 ? at : Math.max(0, items.findIndex(i => !i.header)), ...opts }; // opts: onKey(key) → handled?, footer()
  render();
}
function pickerLines(max, W = 100) {
  if (picker.draw) { const d = picker.draw(W); if (d) return d; } // a picker with its own look (sliders, the /mode grid); null = too narrow, use the list
  const { items, idx } = picker, head = picker.head?.(W) || [], n = Math.max(1, Math.min(items.length, max - 2 - head.length));
  const start = Math.max(0, Math.min(idx - Math.floor(n / 2), items.length - n));
  const rows = items.filter(i => !i.header), hw = Math.max(0, ...rows.map(i => width(i.hint || "")));
  const w = Math.max(10, Math.min(Math.max(...rows.map(i => i.label.length)) + 2, W - 2 - hw)), lab = it => clip(it.label, w - 1).padEnd(w);
  const room = W - 2 - w, hint = it => !it.hint ? "" : width(it.hint) <= room ? it.hint : fit(it.hint, Math.max(0, room - 1)) + C.mute("…");
  return [C.b(C.w(picker.title)) + (items.length > n ? C.mute(`  ${idx + 1}/${items.length}`) : ""), ...head,
    ...items.slice(start, start + n).map((it, k) => it.header ? C.mute("  ── " + it.label + " " + "─".repeat(Math.max(2, w - it.label.length - 2))) : start + k === idx ? (picker.confirm === idx ? C.red(C.b("✗ " + lab(it))) : C.tan(C.b("▸ " + lab(it)))) + C.tanL(hint(it)) : C.w("  " + lab(it)) + C.dim(hint(it))),
    picker.footer ? picker.footer() : C.mute("↑↓ choose · ⏎ select · esc cancel")];
}
// Remove list row i (after a delete), plus any section title left with nothing under it. Keeps the highlight on a real row.
function dropRow(i) {
  const a = picker.items, next = a.slice(i + 1).find(x => !x.header) || a.slice(0, i).reverse().find(x => !x.header);
  a.splice(i, 1);
  picker.items = a.filter((x, k) => !x.header || (a[k + 1] && !a[k + 1].header));
  picker.idx = next ? picker.items.indexOf(next) : 0; picker.confirm = null;
  return !!next; // false: the list is empty now
}
const ASK = [["y", "Yes"], ["a", "Yes, and don't ask again this session"], ["n", "No"]];

/* ---------------- sessions ---------------- */
// Every conversation is saved to ~/.moltro/sessions/<id>.json after each reply, so /sessions can bring it back.
// ponytail: /sessions reads every file to list them; add a small index file if there are ever hundreds.
const SESS_DIR = path.join(os.homedir(), ".moltro/sessions");
const newSession = () => ({ id: new Date().toISOString().replace(/[:.]/g, "-") + "-" + Math.random().toString(36).slice(2, 6), name: null, created: Date.now() });
let showThoughts = false, ghost = null, ghostCtrl = null; // ghost: the suggested next message, shown dim in an empty box
let lastEsc = 0, answering = null; // answering: called with the text typed as an answer to an ask_user question
let session = newSession(), renaming = null; // renaming: id of the session whose new name is being typed
const sessFile = id => path.join(SESS_DIR, path.basename(id) + ".json");
const sessionTitle = (entries = agent.entries) => (entries.find(e => e.type === "user")?.text || "").replace(/\s+/g, " ").slice(0, 60);
function saveSession() {
  if (!agent.entries.some(e => e.type === "user")) return; // nothing said yet, nothing worth keeping
  fs.mkdirSync(SESS_DIR, { recursive: true });
  const entries = agent.entries.filter(e => !e.startup).map(e => (e.media ? { ...e, media: e.media.map(({ thumb, ...m }) => m) } : e));
  const { naming, ...meta } = session;
  fs.writeFileSync(sessFile(session.id), JSON.stringify({ ...meta, title: sessionTitle(), updated: Date.now(), cwd: agent.cwd, model: cfg.model, provider: cfg.provider,
    messages: agent.messages.slice(1), entries, plan: agent.plan, workedMs: agent.workedNow(),
    checkpoints: agent.checkpoints.map(c => ({ ...c, msgLen: c.msgLen == null ? null : c.msgLen - 1, files: [...c.files] })) })); // msgLen without the system prompt // the system prompt is rebuilt on load
}
function readSessions() {
  let files = [];
  try { files = fs.readdirSync(SESS_DIR).filter(f => f.endsWith(".json")); } catch {}
  return files.map(f => { try { return JSON.parse(fs.readFileSync(path.join(SESS_DIR, f), "utf8")); } catch { return null; } })
    .filter(Boolean).sort((a, b) => b.updated - a.updated);
}
const shownName = d => d.name || d.autoName || d.title || "(untitled)"; // your /rename name, else the AI's title, else the first message
// After the first reply, ask the model for a short title in the background. Never replaces a name you gave it.
// asked: /rename with no name. Then the model reads the chat so far (not just the start) and the title becomes the chat's name.
async function autoName(asked = false) {
  if (session.naming || (!asked && (session.name || session.autoName))) return;
  const said = agent.entries.filter(e => (e.type === "user" || e.type === "assistant") && e.text?.trim());
  if (!said.length) return asked && note("Nothing to name yet. Send a message first, or type one: /rename <name>.", "w");
  const line = e => `${e.type === "user" ? "User" : "Assistant"}: ${e.text.trim().slice(0, asked ? 600 : 1500)}`;
  const chat = asked ? [said[0], ...said.slice(1).slice(-6)].map(line).join("\n") : `${line(said[0])}\n${line(said.find(e => e.type === "assistant") || { type: "assistant", text: "" })}`;
  const id = session.id; session.naming = true;
  try {
    const body = { model: cfg.model, stream: false, max_tokens: 200, messages: [
      { role: "system", content: "You name chat sessions. Reply with only a 3 to 5 word title in Title Case that says what the conversation is about. No quotes, no ending punctuation, nothing else." },
      { role: "user", content: chat }] };
    body.reasoning_effort = "none"; // thinking off, for every model: a title needs no reasoning, and some think without saying so
    let r = await agent.post(body);
    if (!r.ok && body.reasoning_effort) { delete body.reasoning_effort; r = await agent.post(body); }
    const title = r.ok ? splitThink((await r.json()).choices?.[0]?.message?.content || "").text.split("\n")[0].replace(/^[\s"'“”*#]+|[\s"'“”*.!]+$/g, "").slice(0, 60) : "";
    if (asked) return title ? renameSession(id, title) : note(`${cfg.model} didn't come up with a name. Type one: /rename <name>.`, "red");
    if (!title) return;
    if (session.id === id) { if (!session.name) { session.autoName = title; saveSession(); render(); } }
    else if (fs.existsSync(sessFile(id))) { const d = JSON.parse(fs.readFileSync(sessFile(id), "utf8")); if (!d.name) { d.autoName = title; fs.writeFileSync(sessFile(id), JSON.stringify(d)); } }
  } catch (e) { if (asked) note(`Couldn't get a name from ${cfg.model}: ${e.message}. Type one: /rename <name>.`, "red"); }
  finally { if (session.id === id) session.naming = false; maybeRename(); }
}
// /rename with no name waits until the model is free (not working on a task, not already naming), then asks it.
let renameAsked = false;
function maybeRename() { if (renameAsked && !agent.busy && !session.naming) { renameAsked = false; autoName(true); } }
const ago = t => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? "just now" : m < 60 ? `${m}m ago` : m < 1440 ? `${Math.round(m / 60)}h ago` : m < 10080 ? `${Math.round(m / 1440)}d ago` : new Date(t).toLocaleDateString(); };
function loadSession(id) {
  if (agent.busy) return note("Moltro is busy. Press esc first.", "red");
  if (shellRun) return note(SHELL_BUSY, "red");
  if (id === session.id) return; // already open
  let d;
  try { d = JSON.parse(fs.readFileSync(sessFile(id), "utf8")); } catch { return note("That chat isn't there any more (deleted in another window?).", "red"); }
  saveSession();
  agent.reset();
  agent.messages.push(...d.messages);
  agent.entries = d.entries.map(e => ({ ...e, live: false }));
  agent.plan = d.plan || null; agent.workedMs = d.workedMs || 0;
  agent.checkpoints = (d.checkpoints || []).map(c => ({ ...c, msgLen: c.msgLen == null ? null : c.msgLen + 1, files: new Map(c.files) }));
  session = { id: d.id, name: d.name, autoName: d.autoName, created: d.created };
  scroll = 0; setMascot("idle");
  if (d.cwd !== agent.cwd) popup(`“${shownName(d)}” was started in ${d.cwd}; files are now read from ${agent.cwd}.`, "tan");
  if (d.model && (d.model !== cfg.model || (d.provider && d.provider !== cfg.provider))) switchTo(d.model, d.provider);
  else warm(true); // same model: make sure it's in memory
}
// Go back to the model a session last used (older sessions saved no provider, so match the name alone).
async function switchTo(id, provider) {
  const find = () => models.find(m => m.id === id && (!provider || m.provider === provider));
  if (!find()) models = await listModels();
  const m = find();
  if (m) useModel(m, true); else popup(`This chat last used ${id}, which isn't available now. Staying on ${cfg.model}.`, "dim");
}
// ask_user: each question is a picker (arrow keys, ⏎). "Type my own answer…" switches the input box to typing an answer.
// Questions marked multiple: space picks several. Esc skips the rest; the model then decides for itself.
const OWN = Symbol("own");
// ask_user: one tab per question plus a Submit tab. ←→ moves between them, ⏎ answers and moves on, and the
// Submit tab shows every answer with "Submit answers" / "Cancel". Esc skips the questions (the model decides itself).
agent.onRename = name => renameSession(session.id, name); // the model's rename_chat tool
agent.askUser = qs => new Promise(resolve => {
  agent.ctrl?.signal.addEventListener("abort", () => { if (picker?.tab != null) picker = null; answering = null; resolve(null); render(); }, { once: true }); // esc / ctrl+c
  if (agent.busy && Date.now() - agent.busyStart > 30000) notify("Moltro has a question for you");
  const answers = qs.map(() => null), chosen = qs.map(() => new Set());
  // tab label: the model's header, or the question's first real word ("What kind of game would you like?" → Game)
  const STOP = /^(what|which|how|who|where|when|why|do|does|did|should|would|could|can|will|is|are|the|a|an|of|kind|type|sort|you|your|it|be|to|in|for|or|and|like|want|prefer|i|we|this|that)$/i;
  const name = q => { const w = q.header?.trim() || q.question.replace(/[^\w\s-]/g, "").split(/\s+/).find(x => x && !STOP.test(x)) || "Question"; return (w[0].toUpperCase() + w.slice(1)).slice(0, 22); };
  const tabs = cur => [...qs.map((q, k) => k === cur ? C.tan(C.b("▸ " + name(q))) : answers[k] != null ? C.grn(name(q) + " ✓") : C.dim(name(q))), cur === qs.length ? C.tan(C.b("▸ Submit")) : C.dim("Submit")].join(C.mute("   "));
  const label = (q, k, o, n) => `${n + 1}. ` + (q.multiple ? (chosen[k].has(o) ? "[✓] " : "[ ] ") : "") + o;
  // the "Type my own answer" row is a text field: with it highlighted, typing goes straight into it and ⏎ answers
  const own = qs.map(() => ""), ownRow = (k, it) => { it.label = `${qs[k].options.length + 1}. ` + (own[k] ? own[k] + "▏" : "Type my own answer…"); it.hint = own[k] ? "  ⏎ answer" : "  just start typing"; return it; };
  const keys = {
    onKey: (key, str) => {
      if (key.name === "escape" || (key.ctrl && key.name === "c")) { picker = null; resolve(null); return true; }
      if (key.name === "left" || key.name === "right") { show(Math.max(0, Math.min(qs.length, picker.tab + (key.name === "left" ? -1 : 1)))); return true; }
      const q = qs[picker.tab], it = picker.items[picker.idx], k = picker.tab;
      if (it?.value === OWN) {
        if (key.name === "backspace") { own[k] = own[k].slice(0, -1); ownRow(k, it); return true; }
        if ((key.name === "return" || key.name === "enter") && own[k].trim()) { answers[k] = [...(q.multiple ? chosen[k] : []), own[k].trim()].join(", "); show(k + 1); return true; }
        if (str && !key.ctrl && !key.meta && !/^paste-/.test(key.name || "") && /^[^\x00-\x1f\x7f]+$/.test(str)) { own[k] += str; ownRow(k, it); return true; }
      }
      if (q?.multiple && key.name === "space" && it.value !== OWN) { const c = chosen[picker.tab]; c.has(it.value) ? c.delete(it.value) : c.add(it.value); it.label = label(q, picker.tab, it.value, picker.idx); return true; }
      return false;
    },
  };
  function show(i) {
    if (i >= qs.length) return openPicker(tabs(qs.length), [{ label: "Submit answers", value: "submit" }, { label: "Cancel", value: "cancel" }], "submit", v => {
      render(); resolve(v === "cancel" ? null : qs.map((q, k) => ({ question: q.question, answer: answers[k] ?? "(no answer)" })));
    }, { ...keys, tab: qs.length, head: () => ["", ...qs.map((q, k) => "  " + C.dim(name(q) + ": ") + (answers[k] != null ? C.tanL(answers[k]) : C.mute("not answered"))), "", C.b(C.w("Ready to submit your answers?"))],
      footer: () => C.mute("↑↓ choose · ⏎ select · ← back to a question · esc skip the questions") });
    const q = qs[i], items = [...q.options.map((o, n) => ({ label: label(q, i, o, n), value: o })), ownRow(i, { value: OWN })];
    openPicker(tabs(i), items, q.options.includes(answers[i]) ? answers[i] : own[i] ? OWN : items[0].value, v => {
      if (v === OWN) { answering = a => { answers[i] = a; show(i + 1); }; input = ""; cursor = 0; note(`Type your answer to: ${q.question}`, "tan"); return render(); }
      answers[i] = q.multiple && chosen[i].size ? [...chosen[i]].join(", ") : v;
      show(i + 1);
    }, { ...keys, tab: i, head: () => ["", C.b(C.w(q.question)) + (q.multiple ? C.mute("  · pick any with space") : ""), ""],
      footer: () => C.mute(`↑↓ choose · ${q.multiple ? "space pick · ⏎ done" : "⏎ answer"} · ←→ switch questions · esc skip the questions`) });
  }
  show(0);
});
// /rewind: pick a message, then restore the code, the chat, or both to how they were right before it.
function openRewind() {
  if (agent.busy) return note("Moltro is busy. Press esc first.", "red");
  const cps = agent.checkpoints;
  if (!cps.length) return note("Nothing to rewind yet.", "dim");
  const items = cps.map((c, i) => ({ label: (c.text || "(message)").split("\n")[0].slice(0, 60), hint: `${ago(c.t)} · ${c.files.size ? `${c.files.size} file${c.files.size > 1 ? "s" : ""} changed after` : "no file changes"}${c.msgLen == null ? " · chat was compacted" : ""}`, value: i })).reverse();
  openPicker("Rewind to before which message?", items, cps.length - 1, i => {
    const c = cps[i], later = new Set(cps.slice(i).flatMap(x => [...x.files.keys()])).size;
    const opts = [...(later && c.msgLen != null ? [{ label: "Restore code and chat", hint: `${later} file${later > 1 ? "s" : ""} + the chat`, value: { code: true, convo: true } }] : []),
      ...(c.msgLen != null ? [{ label: "Restore chat only", hint: "files stay as they are", value: { code: false, convo: true } }] : []),
      ...(later ? [{ label: "Restore code only", hint: "the chat stays", value: { code: true, convo: false } }] : []), { label: "Never mind", value: null }];
    openPicker(`Rewind to before “${items.find(x => x.value === i).label}”`, opts, opts[0].value, how => {
      if (!how) return;
      const r = agent.rewind(i, how);
      if (how.convo) { input = r.text; cursor = input.length; scroll = 0; }
      popup(`Rewound${how.code ? `: restored ${r.files} file${r.files === 1 ? "" : "s"}` : ""}${how.convo ? `${how.code ? " and" : ":"} the chat is back to before that message, which is in the box to edit and resend` : ""}. Changes made by shell commands aren't undone.`, "tan");
      saveSession();
    }, { footer: () => C.mute("↑↓ choose · ⏎ restore · esc cancel") });
  }, { footer: () => C.mute("↑↓ choose · ⏎ pick · esc cancel · files changed by shell commands aren't tracked") });
}
function renameSession(id, name) {
  name = name.trim().slice(0, 80);
  if (id === session.id) { session.name = name; saveSession(); }
  else try { const d = JSON.parse(fs.readFileSync(sessFile(id), "utf8")); d.name = name; fs.writeFileSync(sessFile(id), JSON.stringify(d)); }
  catch { return note("That chat isn't there any more (deleted in another window?).", "red"); }
  popup(`Renamed to “${name}”.`, "tan");
}
function deleteSession(id) { // false: it's the open chat and Moltro is working in it
  if (id === session.id && (agent.busy || shellRun)) { note("Moltro is working in that chat. Press esc first, then delete it.", "red"); return false; }
  fs.rmSync(sessFile(id), { force: true });
  if (id === session.id) { agent.reset(); session = newSession(); setMascot("idle"); }
  return true;
}
function openSessions() {
  saveSession();
  const all = readSessions();
  if (!all.length) return note("No saved sessions yet. Every conversation is saved here after Moltro's first reply.");
  const item = d => ({ label: shownName(d).slice(0, 48), value: d.id,
    hint: `${ago(d.updated)} · ${((n) => `${n} msg${n === 1 ? "" : "s"}`)(d.entries.filter(e => e.type === "user").length)}${d.cwd !== agent.cwd ? " · " + d.cwd.replace(os.homedir(), "~") : ""}` + (d.id === session.id ? C.tan("  ← now") : "") });
  const day = new Date().setHours(0, 0, 0, 0), when = t => t >= day ? "Today" : t >= day - 864e5 ? "Yesterday" : t >= day - 6 * 864e5 ? "Earlier this week" : "Older";
  const byId = new Map(all.map(d => [d.id, d])), items = [];
  for (const d of all) { if (items.findLast(x => x.header)?.label !== when(d.updated)) items.push({ header: true, label: when(d.updated) }); items.push(item(d)); }
  openPicker("Sessions", items, session.id, loadSession, {
    head: W => { const d = byId.get(picker.items[picker.idx]?.value), first = d?.entries.find(e => e.type === "user")?.text.replace(/\s+/g, " ") || "";
      const m = d?.model || "";
      return d ? ["  " + C.dim(`“${clip(first, Math.max(10, W - 10 - m.length))}”`) + C.mute("  " + m), ""] : ["", ""]; },
    footer: () => (picker.confirm != null ? C.red(`⌫ again to delete “${picker.items[picker.confirm].label}” forever`) + C.mute(" · any other key cancels")
      : C.mute("↑↓ choose · ⏎ load · ⌫ delete · r rename · esc close")),
    onKey(key) {
      const it = picker.items[picker.idx];
      if (key.name === "backspace") {
        if (picker.confirm !== picker.idx) { picker.confirm = picker.idx; return true; } // first press: ask
        if (!deleteSession(it.value)) { picker = null; return true; }
        if (!dropRow(picker.idx)) { picker = null; popup("All sessions deleted."); }
        return true;
      }
      picker.confirm = null;
      if (key.name === "r" && !key.ctrl) { // rename: edit the name in the input box
        picker = null; renaming = it.value; input = shownName(readSessions().find(d => d.id === it.value) || { title: it.label }); cursor = input.length;
        note("Type the new name and press ⏎ (esc cancels).");
        return true;
      }
      return false;
    },
  });
}

/* ---------------- commands ---------------- */
const note = (text, color = "dim") => agent.add({ type: "info", text, color });
// A status line Moltro shows on its own or to confirm a change ("Using …", "Effort: high", "Loaded …"). Hidden while popups
// are off (/notifications), unless it turns red: errors always show. Notes that answer a command or ask for input stay notes.
const popup = (text, color = "dim") => agent.add({ type: "info", text, color, popup: true });
function hidden(e) { return e.popup && e.color !== "red" && cfg.popups === false; } // hoisted: chatLines can run before this line
// Small models (14B or less, or 16k context or less) get the lean profile: fewer tools, a shorter prompt, smaller reads.
const setLean = () => { const m = agent.modelInfo; agent.lean = !!((m?.params && m.params <= 14) || (agent.window && agent.window <= 16384)); };
const autoSeeing = () => models.filter(x => x.caps?.includes("images")).sort((a, b) => (b.loaded === true) - (a.loaded === true) || (a.params || a.bytes / 1e9 || 999) - (b.params || b.bytes / 1e9 || 999))[0];
const syncCaps = () => {
  const m = models.find(m => m.id === cfg.model && m.provider === cfg.provider);
  // same model (e.g. after /vision-model): keep the context warm() read from the server; the listed ctx is the model's maximum
  const same = m && agent.modelInfo?.id === m.id && agent.modelInfo.provider === m.provider;
  agent.caps = m?.caps ?? null; if (!same) agent.window = m?.ctx || cfg.contextWindow; agent.modelInfo = m || null; setLean();
  // a model that can't see borrows the eyes of one that can (screenshots, tool images, pictures you attach): the /vision-model
  // pick, "none" for nobody, or (never set) one that can see: already loaded if any, else the smallest
  const iv = cfg.visionModel, pick = iv === "none" ? null : iv ? models.find(x => x.id === iv.id && x.provider === iv.provider) || { ...iv, caps: [] } : autoSeeing();
  const v = m?.caps?.includes("images") ? null : pick;
  agent.vision = v ? { id: v.id, provider: v.provider, thinks: !!v.caps?.includes("thinking") } : null;
};
function useModel(m, load) {
  Object.assign(cfg, { model: m.id, provider: m.provider }); saveConfig(cfg); syncCaps(); render(); warm(load);
  popup(`Using ${m.id} (${PROVIDER_NAMES[m.provider]}).${m.tools === false ? " Heads up: this model can't use tools, so it can only chat." : ""}`, "tan");
}
async function command(line) {
  const [cmd, ...rest] = line.split(/\s+/), arg = rest.join(" ");
  const hit = COMMANDS.find(([c]) => c === cmd) || COMMANDS.find(([c]) => c.startsWith(cmd) && !["/delete", "/clear", "/exit"].includes(c)); // those only in full
  switch (hit?.[0]) {
    case "/model": {
      models = await listModels();
      if (!models.length) return note("No models found. Start Ollama (port 11434) or LM Studio's server (port 1234 or 1235).", "red");
      if (!arg) return openPicker("Pick a model", modelItems(models, { id: cfg.model, provider: cfg.provider }), models.find(m => m.id === cfg.model && m.provider === cfg.provider), useModel,
        { footer: () => C.mute("↑↓ choose · ⏎ select · esc cancel · ") + C.grn("●") + C.mute(" loaded") });
      const m = models[Number(arg) - 1] || models.find(x => x.id === arg) || models.find(x => x.id.includes(arg));
      return m ? useModel(m) : note(`No model matches "${arg}".`, "red");
    }
    case "/speculative-decoding": { // a reviewer model checks each turn's changes (draft and review)
      const set = m => {
        cfg.reviewer = m ? { id: m.id, provider: m.provider } : null; saveConfig(cfg); render();
        if (!m) return popup("Speculative decoding off: no reviewer model.", "tan");
        popup(`Reviewer: ${m.id}. When ${cfg.model} changes files, ${m.id} reviews the diff and ${cfg.model} fixes what it finds (up to 3 rounds).${m.id === cfg.model && m.provider === cfg.provider ? " It's the same model that's doing the work right now, so reviews are skipped until you switch one of them." : ""}`, "tan");
      };
      models = await listModels();
      if (arg === "off") return set(null);
      if (!arg) return openPicker("Pick a reviewer model", [{ label: "off", hint: "  no reviewer" + (cfg.reviewer ? "" : C.tan("  ← now")), value: null }, ...modelItems(models, cfg.reviewer)],
        models.find(m => m.id === cfg.reviewer?.id && m.provider === cfg.reviewer?.provider) || null, set);
      const m = models.find(x => x.id === arg) || models.find(x => x.id.includes(arg));
      return m ? set(m) : note(`No model matches "${arg}".`, "red");
    }
    case "/effort": {
      const set = v => { cfg.effort = v; saveConfig(cfg); agent.refreshPrompt(); popup(`Effort: ${v}`, "tan"); };
      if (EFFORTS.includes(arg)) return set(arg);
      // a slider like /temp: ←→ moves the dot, ⏎ keeps it, esc leaves effort as it was. Green (fast) shades to red (careful).
      const about = { off: "Reasoning off: it answers straight away, no extra checks", low: "Thinks briefly, quick answers, no extra checks", medium: "Thinks normally and checks its work", high: "Plans first, thinks hardest, then checks and reviews" };
      const tint = [C.dim, hue(1), hue(0.5), hue(0)]; // off is gray, then green (fast) to red (careful)
      return openPicker("Effort", EFFORTS.map(v => ({ label: v, value: v })), cfg.effort, set, {
        onKey: key => { if (key.name !== "left" && key.name !== "right") return false; picker.idx = Math.max(0, Math.min(EFFORTS.length - 1, picker.idx + (key.name === "left" ? -1 : 1))); return true; },
        draw: () => {
          const x0 = 4, span = 18, at = k => x0 + 1 + k * span, end = at(EFFORTS.length - 1) + 3, i = picker.idx, v = EFFORTS[i]; // at: the middle of each word
          let track = " ".repeat(x0);
          for (let x = x0; x < end; x++) track += x === at(i) ? tint[i](C.b("●")) : x >= at(i) ? C.mute("─") : x < at(1) ? C.dim("━") : hue(1 - (x - at(1)) / (end - at(1)))("━");
          let words = "", n = 0;
          EFFORTS.forEach((w, k) => { const x = k ? at(k) - Math.floor(w.length / 2) : x0; words += " ".repeat(Math.max(1, x - n)) + (k === i ? C.b(tint[k](w)) : tint[k](w)); n = x + w.length; });
          const mark = " ".repeat(x0) + C.dim("reasoning off") + " ".repeat(at(2) - x0 - 13) + tint[2]("▲") + C.dim(" default");
          const d = about[v] + (v === cfg.effort ? " (current)" : "");
          return [C.b(C.tanL("Effort")) + C.dim(`   now: ${cfg.effort}`) + (agent.caps && !agent.caps.includes("thinking") ? C.dim(` · ${cfg.model} doesn't think, so this only changes how careful it is`) : ""), "",
            " ".repeat(x0) + C.w("Faster") + " ".repeat(end - x0 - 13) + C.w("Smarter"), track, words, mark, "",
            " ".repeat(x0) + C.dim(d), "", C.mute("←→ choose · ⏎ keep · esc cancel")];
        },
      });
    }
    case "/vision-model": { // the model that describes pictures to a model that can't see them
      models = await listModels();
      const seeing = models.filter(m => m.caps?.includes("images")), cur = cfg.visionModel;
      const set = v => {
        cfg.visionModel = v; saveConfig(cfg); syncCaps(); render();
        popup(v === "none" ? "Vision model: none. Models that can't see won't get pictures described." : v ? `Vision model: ${v.id}. It describes pictures for models that can't see them.`
          : `Vision model: auto (${autoSeeing()?.id || "none found"}).`, "tan");
      };
      if (/^(none|off)$/i.test(arg)) return set("none");
      if (arg === "auto") return set(null);
      if (arg) { const m = seeing.find(x => x.id === arg) || seeing.find(x => x.id.includes(arg)); return m ? set({ id: m.id, provider: m.provider }) : note(`No model that can see matches "${arg}". /vision-model shows them.`, "red"); }
      if (!seeing.length) return note("None of your models can see images (none are tagged [images] in /model).", "red");
      const now = cur === "none" ? "none" : cur ? cur.id : `auto (${autoSeeing()?.id})`;
      return openPicker(`Vision model   now: ${now}`, [{ label: "None", hint: "  models that can't see just get told there's a picture" + (cur === "none" ? C.tan("  ← now") : ""), value: "none" },
        ...modelItems(seeing, cur && cur !== "none" ? cur : null)], cur === "none" ? "none" : seeing.find(m => cur && m.id === cur.id && m.provider === cur.provider) || "none",
        v => set(v === "none" ? "none" : { id: v.id, provider: v.provider }), { footer: () => C.mute("↑↓ choose · ⏎ select · esc cancel · used only when the chat model can't see") });
    }
    case "/max-tokens": {
      // the longest reply (thinking + answer + tool calls) before Moltro cuts it off and asks for smaller steps
      const stops = [2048, 4096, 8192, 16384, 32768, 65536], K = n => `${Math.round(n / 1024)}K`, sug = agent.suggestedMax();
      const set = v => { cfg.maxTokens = v; saveConfig(cfg); popup(v == null ? `Max tokens: auto, ${K(sug)} for ${cfg.model}.` : `Max tokens: ${K(v)} per reply${v === sug ? " (suggested for this model)" : ""}.`, "tan"); };
      if (arg === "auto") return set(null);
      const n = /^(\d+(?:\.\d+)?)\s*k$/i.test(arg) ? parseFloat(arg) * 1024 : +arg; // /max-tokens 8k or /max-tokens 8192
      if (n >= 1024 && n <= 131072) return set(Math.round(n));
      const about = { 2048: "Very short. Thinking models may run out before they answer.", 4096: "Short. Loops stop fast, but big files get written in pieces.",
        8192: "Medium. Fits most single steps.", 16384: "Long. Room for a whole small app in one write.",
        32768: "Very long. Moltro's usual limit.", 65536: "Longest. A loop can run for a long time before it's cut off." };
      const slot = v => stops.reduce((b, s, k) => (Math.abs(s - v) < Math.abs(stops[b] - v) ? k : b), 0), tint = stops.map((_, k) => hue(k / 5));
      return openPicker("Max tokens", stops.map(v => ({ label: K(v), value: v })), stops[slot(cfg.maxTokens ?? sug)], set, {
        onKey: key => {
          if (key.name === "a") { picker = null; set(null); return true; }
          if (key.name !== "left" && key.name !== "right") return false;
          picker.idx = Math.max(0, Math.min(5, picker.idx + (key.name === "left" ? -1 : 1))); return true;
        },
        draw: () => {
          const x0 = 4, span = 9, at = k => x0 + k * span + 1, end = at(5) + 2, i = picker.idx, v = stops[i]; // at: the middle of "2K"
          let track = " ".repeat(x0);
          for (let x = x0; x < end; x++) { const k = Math.round((x - x0 - 1) / span); track += x === at(i) ? tint[i](C.b("●")) : x < at(i) ? tint[Math.max(0, Math.min(5, k))]("━") : C.mute("─"); }
          let nums = "", c = 0;
          stops.forEach((s, k) => { const w = K(s), x = at(k) - (w.length > 2 ? 1 : 0); nums += " ".repeat(Math.max(1, x - c)) + (k === i ? C.b(tint[k](w)) : tint[k](w)); c = x + w.length; });
          const r = slot(sug), lab = `suggested ${K(sug)} `, mark = r >= 3 ? " ".repeat(at(r) - lab.length) + C.dim(lab) + tint[r]("▲") : " ".repeat(at(r)) + tint[r]("▲") + C.dim(` suggested ${K(sug)}`);
          const d = about[v] + (v === cfg.maxTokens ? " (current)" : cfg.maxTokens == null && v === sug ? " (current, auto)" : "");
          return [C.b(C.tanL("Max tokens per reply")) + C.dim(`   ${cfg.model || "no model"} · now ${cfg.maxTokens != null ? K(cfg.maxTokens) : `auto (${K(sug)})`}`), "",
            " ".repeat(x0) + C.w("Shorter") + " ".repeat(end - x0 - 13) + C.w("Longer"), track, nums, mark, "",
            " ".repeat(x0) + C.dim(d), "", C.mute("←→ choose · ⏎ keep · a auto (suggested) · esc cancel")];
        },
      });
    }
    case "/temp": {
      const rec = agent.recommendedTemp(), f = n => n.toFixed(1);
      const set = v => { cfg.temperature = v; saveConfig(cfg); popup(v == null ? `Temperature: auto, the model's recommended ${rec != null ? f(rec) : "server default"}.` : `Temperature: ${f(v)}${v === rec ? " (recommended for this model)" : ""}.`, "tan"); };
      if (arg === "auto") return set(null);
      if (arg !== "" && +arg >= 0 && +arg <= 1) return set(Math.round(+arg * 10) / 10);
      // a slider of 11 stops, 0.0 to 1.0: ←→ moves, ⏎ keeps, a = auto, esc leaves it. Red (strict) shades to green (unpredictable).
      const N = 10, stops = Array.from({ length: N + 1 }, (_, k) => k / 10), slot = v => Math.max(0, Math.min(N, Math.round(v * 10)));
      const tint = stops.map((_, k) => hue(k / N));
      const about = v => v === 0 ? "Always the most likely word · the same answer every run" : v <= 0.2 ? "Nearly the same answer every run · best for benchmarks" : v <= 0.4 ? "Steady, with a little variety" : v <= 0.6 ? "Balanced between steady and creative"
        : v <= 0.8 ? "More creative, more variety between runs" : "Loose and surprising · more mistakes";
      return openPicker("Temperature", stops.map(v => ({ label: f(v), value: v })), stops[slot(cfg.temperature ?? rec ?? 0.7)], set, {
        onKey: key => {
          if (key.name === "a") { picker = null; set(null); return true; }
          if (key.name !== "left" && key.name !== "right") return false;
          picker.idx = Math.max(0, Math.min(N, picker.idx + (key.name === "left" ? -1 : 1))); return true;
        },
        draw: () => {
          const x0 = 4, span = 5, at = k => x0 + k * span + 1, end = at(N) + 2, i = picker.idx, v = stops[i]; // at: the middle of "0.1"
          let track = " ".repeat(x0);
          for (let x = x0; x < end; x++) { const k = Math.round((x - x0 - 1) / span); track += x === at(i) ? tint[i](C.b("●")) : x < at(i) ? tint[Math.max(0, Math.min(N, k))]("━") : C.mute("─"); }
          const nums = " ".repeat(x0) + stops.map((s, k) => (k === i ? C.b(tint[k](f(s))) : tint[k](f(s)))).join("  ");
          const src = { "its Modelfile": "Modelfile", "the model's own settings": "model's own", "Moltro's list": "Moltro's list" }[agent.samplingSource()], why = src ? ` (${src})` : "";
          const r = rec == null ? null : slot(rec), lab = r != null && r >= 7 ? `recommended ${f(rec)}${why} ` : null; // label on whichever side has room
          const mark = r == null ? C.dim(" ".repeat(x0) + "no official recommendation for this model")
            : lab ? " ".repeat(at(r) - lab.length) + C.dim(lab) + tint[r]("▲") : " ".repeat(at(r)) + tint[r]("▲") + C.dim(` recommended ${f(rec)}${why}`);
          const d = about(v) + (v === cfg.temperature ? " (current)" : cfg.temperature == null && v === rec ? " (current, auto)" : "");
          return [C.b(C.tanL("Temperature")) + C.dim(`   ${cfg.model || "no model"} · now ${cfg.temperature != null ? f(cfg.temperature) : `auto (${rec != null ? f(rec) : "server default"})`}`), "",
            " ".repeat(x0) + C.w("Strict") + " ".repeat(end - x0 - 19) + C.w("Unpredictable"), track, nums, mark, "",
            " ".repeat(x0) + C.dim(d), "", C.mute("←→ choose · ⏎ keep · a auto (model's pick) · esc cancel")];
        },
      });
    }
    case "/mode": {
      const set = v => { cfg.mode = v; saveConfig(cfg); popup(`Mode: ${modeName(v)}, ${MODE_INFO[v][1]}.`, "tan"); };
      const want = arg.toLowerCase().replace(/[^a-z]/g, ""); // /mode full, /mode read-only, /mode askfirst, or the old names
      const hit = want && MODES.find(m => m.replace(/[^a-z]/g, "") === want || modeName(m).toLowerCase().replace(/[^a-z]/g, "").startsWith(want));
      if (hit) return set(hit);
      // a grid of what each mode lets Moltro do: ←→ picks a column. Green (safest) to red (most freedom).
      // These match the permission check in agent.js: Edit freely's reviewer lets obviously safe commands run, risky ones ask.
      const ROWS = [["Look at files", ["yes", "yes", "yes", "yes"]], ["Change files", ["no", "asks", "yes", "yes"]], ["Run commands", ["no", "asks", "asks", "yes"]]];
      const about = { plan: "Only looks around and makes a plan. Changes nothing.", ask: "Asks you before every change and every command.",
        "auto-edit": "Changes files on its own. Asks before commands that could do harm.", full: "Does everything without asking. Only wiping a whole disk still asks." };
      const tint = MODES.map(m => MODE_TINT[m]);
      return openPicker("Mode", MODES.map(v => ({ label: modeName(v), hint: MODE_INFO[v][1], value: v })), cfg.mode, set, {
        onKey: key => { if (key.name !== "left" && key.name !== "right") return false; picker.idx = Math.max(0, Math.min(3, picker.idx + (key.name === "left" ? -1 : 1))); return true; },
        draw: W => {
          const LW = 16, CW = 13, i = picker.idx; // label column, then 4 columns wide enough for "Edit freely" with room on both sides
          if (W < 2 + LW + 4 * CW) return null;
          // each column is CW wide with its text centered; the picked column is bold and in its color, the rest dim
          const put = (s, paint) => { const l = Math.floor((CW - s.length) / 2); return " ".repeat(l) + paint(s) + " ".repeat(CW - l - s.length); };
          const line = (label, f) => "  " + C.w(label) + " ".repeat(LW - label.length) + MODES.map((_, k) => f(k, k === i)).join("");
          const d = about[MODES[i]];
          return [C.b(C.tanL("Mode")) + C.dim(`   now: ${modeName(cfg.mode)}`), "",
            "  " + " ".repeat(LW) + " " + C.mute("Safest") + " ".repeat(4 * CW - 20) + C.mute("Most freedom"),
            line("", (k, on) => put(modeName(MODES[k]), s => (on ? C.b(tint[k](s)) : tint[k](s)))),
            line("", (k, on) => put("─".repeat(CW - 2), s => (on ? tint[k]("━".repeat(CW - 2)) : C.mute(s)))),
            ...ROWS.map(([label, vals]) => line(label, (k, on) => put(vals[k], s => (on ? C.b(tint[k](s)) : C.dim(s))))), "",
            "  " + C.w(d), "", C.mute("←→ choose · ⏎ keep · esc cancel · ⇧tab also switches modes")];
        },
      });
    }
    case "/gallery": {
      gallery.opened = true; openGallery();
      const n = galleryItems("all", false).length;
      return popup(`Gallery opened in your browser: ${n ? `${n} thing${n > 1 ? "s" : ""} Moltro has made, newest first` : "nothing made yet"}. Pick This session, Today or All time at the top.`, "tan");
    }
    case "/websearch": {
      if (arg) {
        history = history.filter(h => !h.startsWith("/websearch")); // keep the key out of ↑ history
        cfg.searchKey = arg.trim(); saveConfig(cfg); agent.refreshPrompt();
        return popup(`Web search is on (${cfg.searchKey.startsWith("tvly-") ? "Tavily" : "Ollama"}). The key is saved in ~/.moltro/config.json, readable only by you.`, "tan");
      }
      const k = webKey(cfg);
      if (k) return popup(`Web search is on (${k.startsWith("tvly-") ? "Tavily" : "Ollama"}). To change the key: /websearch <new key>`, "tan");
      note("Web search needs a free key. Moltro can already read pages you give it a link to.", "w");
      note("Best for local models: Tavily. Sign up at https://app.tavily.com , copy your key (starts with tvly-), then type /websearch tvly-…");
      note("Or Ollama: create a key at https://ollama.com/settings/keys , then type /websearch <key>");
      return note("Click a link to open it in your browser.", "dim");
    }
    case "/compact":
      if (agent.busy) return note("Moltro is busy. Press esc first.", "red");
      try { popup((await agent.compact()) ? "Conversation compacted. Moltro kept a summary." : "Nothing to compact yet.", "tan"); saveSession(); }
      catch (e) { note("Compact failed: " + e.message, "red"); setMascot("error"); }
      return;
    case "/memory": { // what Moltro remembers about you (MEMORY_FILE in agent.js): show it, open it in a text editor, or clear it
      const f = agent.memoryFile, m = readMemory(f), where = f.replace(os.homedir(), "~");
      if (arg === "open") {
        if (process.platform !== "darwin") return note(`Moltro's memory is the file ${where}.`, "dim");
        if (!fs.existsSync(f)) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, ""); }
        execFile("open", ["-t", f], () => {});
        return note(`Opened ${where} in your text editor. Moltro reads it when a chat starts.`, "tan");
      }
      if (arg === "clear") {
        if (!m) return note("Moltro's memory is already empty.", "dim");
        fs.copyFileSync(f, f + ".bak"); fs.writeFileSync(f, "");
        return note(`Cleared Moltro's memory of you (the old notes are in ${where}.bak). This applies from the next chat.`, "tan");
      }
      if (!m) return note(`Moltro's memory of you is empty. As you work, it saves lasting things about you here (${where}), like the tools you use or things to always do.`, "dim");
      note(`Moltro's memory of you · ${where} · ${m.length} of ${MEMORY_MAX} characters · read when a chat starts · /memory open to edit · /memory clear to empty`, "dim");
      return note(m, "w");
    }
    case "/notifications": { // two switches: ⏎ flips the highlighted one and the menu stays open
      const state = k => (cfg[k] === false ? C.red("off") : C.grn("on ")) + "  ";
      const items = () => [{ label: "Notifications", hint: state("notifications") + "macOS alert and bell when a task finishes or needs you", value: "notifications" },
        { label: "Popups", hint: state("popups") + "“Using …”, ✓ mode changes, “Loaded …” and other status lines (errors always show)", value: "popups" }];
      const open = at => openPicker("Notifications", items(), at, k => { cfg[k] = cfg[k] === false; saveConfig(cfg); open(k); }, { footer: () => C.mute("↑↓ choose · ⏎ turn on/off · esc done") });
      return open("notifications");
    }
    case "/stats": stats = { scope: 0, scroll: 0 }; return render();
    case "/unload": {
      if (arg === "voice") { unloadVoice(); pollMem(); return popup("Unloaded the voice model. Holding space loads it again.", "tan"); }
      if (!cfg.model) return note("No model selected.");
      if (agent.busy) return note("Moltro is working. Press esc to stop it first, then /unload.");
      try { await unloadModel(cfg.provider, cfg.model); modelState = "unloaded"; popup(`Unloaded ${cfg.model} from memory. It loads again when you send a message.`, "tan"); }
      catch (e) { note(`Couldn't unload ${cfg.model}: ${e.message}`, "red"); }
      return render();
    }
    case "/delete": if (shellRun) return note(SHELL_BUSY, "red"); await whenIdle(); deleteSession(session.id); scroll = 0; return popup("Deleted that conversation. Fresh start.", "tan");
    case "/rewind": return openRewind();
    case "/handoff": {
      if (agent.busy) return note("Moltro is busy. Press esc first.", "red");
      if (!agent.messages.some(m => m.role === "assistant")) return note("Nothing to hand off yet.", "dim");
      const e = note("Moltro is writing a hand-off for a fresh chat…", "tan");
      let out;
      try { out = await agent.handoff(arg); } catch (err) { e.text = err.message; e.color = "red"; return render(); }
      const { draft, name } = out;
      if (!draft) { e.text = "The model didn't write a hand-off. Try again, or use /compact."; e.color = "red"; return render(); }
      e.text = "Moltro wrote the hand-off. Name this chat, then the fresh one opens.";
      // Name the chat being left (the model's suggestion, your own, or the old name), then open the fresh chat with the draft.
      const old = session.name || session.autoName || sessionTitle(), KEEP = Symbol("keep");
      const go = n => {
        if (n) session.name = n.trim().slice(0, 80);
        saveSession();
        // the fresh chat opens in a new terminal window, so this one stays as it is; with a goal (/handoff <goal>) it starts right away
        const text = arg && !draft.includes(arg) ? `${draft}\n\nWhat I want now: ${arg}` : draft;
        if (openWindow(text, !!arg)) { popup(`Opened the fresh chat in a new terminal window${arg ? " and sent the hand-off there" : " with the hand-off ready to edit and send"}. This chat stays here${n ? ` as “${session.name}”` : ""}.`, "tan"); return render(); }
        agent.reset(); session = newSession(); scroll = 0; setMascot("idle"); // no new window (not a Mac, or it failed): switch this one over
        input = text; cursor = input.length;
        note(`Fresh chat. Moltro drafted this hand-off from ${n ? `“${session.name || n}”` : "your last chat"} (it's in /sessions). Edit it if you like, then press ⏎ to send.`, "tan");
        render();
      };
      const items = [...(name ? [{ label: name, hint: "  suggested", value: name }] : []), { label: "Type my own name…", value: OWN }, { label: `Keep “${old.slice(0, 50)}”`, value: KEEP }];
      return openPicker("Name the chat you're leaving", items, items[0].value, v => {
        if (v !== OWN) return go(v === KEEP ? null : v);
        answering = a => go(/^\((skipped|no answer)\)$/.test(a) ? null : a); input = name || ""; cursor = input.length;
        note("Type a name and press ⏎ (esc keeps the old one).", "tan"); render();
      }, {
        footer: () => C.mute("↑↓ choose · ⏎ select · esc keep the old name"),
        onKey: key => { if (key.name === "escape" || (key.ctrl && key.name === "c")) { picker = null; go(null); return true; } return false; },
      });
    }
    case "/btw": { // answered beside the current work: it isn't added to the conversation, and nothing stops
      if (!arg) return note("Ask a side question while Moltro works: /btw <question>. It doesn't interrupt or change the task.", "dim");
      const e = agent.add({ type: "btw", q: arg, text: "", pending: true }); render();
      try { e.text = await agent.btw(arg); } catch (err) { e.text = err.message; e.err = true; }
      e.pending = false; saveSession(); return render();
    }
    case "/clear": if (shellRun) return note(SHELL_BUSY, "red"); await whenIdle(); saveSession(); agent.reset(); session = newSession(); scroll = 0; setMascot("idle"); return popup("Fresh start. The last conversation is in /sessions.", "tan");
    case "/sessions": return openSessions();
    case "/skills": {
      const all = loadSkills(agent.cwd);
      if (!all.length) { note("No skills yet. Just ask Moltro, e.g. “make a skill called code-review that checks my changes for bugs”, and it writes and saves it.", "w"); return note(`Then run it with @code-review. Skills are text files in ${GLOBAL_SKILLS.replace(os.homedir(), "~")} (or .moltro/skills in a project).`); }
      const groups = [["project", "This project"], ["global", "Yours"], ["builtin", "Built in"]].map(([sc, name]) => [name, all.filter(k => k.scope === sc)]).filter(g => g[1].length);
      return openPicker("Skills", groups.flatMap(([name, ks]) => [{ header: true, label: name }, ...ks.map(k => ({ label: "@" + k.name, hint: k.description, value: k }))]), null, k => { insert(`@${k.name} `); render(); }, {
        footer: () => (picker.confirm != null ? C.red(`⌫ again to delete ${picker.items[picker.confirm].label} forever`) + C.mute(" · any other key cancels") : C.mute("↑↓ choose · ⏎ use · ⌫ delete · esc close")),
        onKey(key) {
          if (key.name !== "backspace") { picker.confirm = null; return false; }
          if (picker.items[picker.idx].value.scope === "builtin") { note("Built-in skills can't be deleted. To change one, ask Moltro to edit it; that saves your own copy, which replaces it.", "w"); picker = null; return true; }
          if (picker.confirm !== picker.idx) { picker.confirm = picker.idx; return true; }
          fs.rmSync(picker.items[picker.idx].value.path, { force: true }); agent.refreshPrompt();
          if (!dropRow(picker.idx)) picker = null;
          return true;
        },
      });
    }
    case "/mcp": {
      if (arg === "reload") { stopMcp(); startMcp(); return popup("Restarting MCP servers…", "tan"); }
      if (!agent.mcp.length) note("No MCP servers set up.", "w");
      for (const m of agent.mcp) note(`${m.status === "ready" ? "●" : m.status === "error" ? "✗" : "◐"} ${m.name}  ${m.status === "ready" ? `${m.tools.length} tools: ${m.tools.map(t => t.name).join(", ")}` : m.status === "error" ? m.error : "starting…"}`, m.status === "ready" ? "grn" : m.status === "error" ? "red" : "tan");
      return note(`Servers live in ${MCP_CONFIG.replace(os.homedir(), "~")} (same format as Claude and LM Studio). Ask Moltro to add one, then /mcp reload.`);
    }
    case "/rename":
      if (arg) return renameSession(session.id, arg);
      if (!cfg.model) return note("No model to ask. Type a name: /rename <name>.", "red");
      renameAsked = true; popup(agent.busy ? `${cfg.model} will name this chat when it finishes what it's doing.` : `Asking ${cfg.model} for a name…`, "dim");
      return maybeRename();
    case "/media": { // moltromedia sits next to this file
      const app = decodeURIComponent(new URL("./moltromedia.js", import.meta.url).pathname), q = s => "'" + String(s).replace(/'/g, "'\\''") + "'";
      const ok = newWindow(`cd ${q(agent.cwd)} && ${q(process.execPath)} ${q(app)}`);
      return note(ok ? "Opened Moltro Media in a new terminal window." : `Couldn't open a new window. Run it yourself: node ${app}`, ok ? "tan" : "red");
    }
    case "/help":
      help = { scroll: 0 }; return render();
    case "/exit": return quit("/exit");
    default: return note(`Unknown command ${cmd}. Type / to see them all.`, "red");
  }
}

// /handoff: start Moltro in a new terminal window (iTerm if that's what this runs in, else Terminal) in the same folder,
// with the hand-off in a temp file it reads and deletes at startup. Returns false when it couldn't.
function openWindow(draft, send) {
  if (process.platform !== "darwin") return false;
  const file = path.join(os.tmpdir(), `moltro-handoff-${Date.now()}.json`), q = s => "'" + String(s).replace(/'/g, "'\\''") + "'";
  const cmd = `cd ${q(agent.cwd)} && ${q(process.execPath)} ${q(process.argv[1])} --handoff ${q(file)}`;
  try { fs.writeFileSync(file, JSON.stringify({ draft, send }), { mode: 0o600 }); } catch { return false; }
  return newWindow(cmd) || (fs.rmSync(file, { force: true }), false);
}
// Run a shell command in a new terminal window: iTerm if that's what this runs in, else Terminal. (/handoff, /media)
function newWindow(cmd) {
  if (process.platform !== "darwin") return false;
  const script = process.env.TERM_PROGRAM === "iTerm.app"
    ? ['tell application "iTerm"', "set w to (create window with default profile)", "tell current session of w to write text (item 1 of argv)", "activate", "end tell"]
    : ['tell application "Terminal"', "do script (item 1 of argv)", "activate", "end tell"];
  try { execFileSync("osascript", ["-e", "on run argv", ...script.flatMap(l => ["-e", l]), "-e", "end run", cmd], { timeout: 15000, stdio: "ignore" }); return true; }
  catch { return false; }
}
async function submit() {
  const raw = input.trim();
  if (!raw) return;
  history.push(raw); hIdx = history.length; input = ""; cursor = 0; scroll = 0; ghost = null; if (!raw.startsWith("/btw")) ghostCtrl?.abort();
  if (raw.startsWith("/")) return command(raw);
  if (raw.startsWith("!")) return shell(raw.slice(1).trim());
  const keep = msg => { input = raw; cursor = raw.length; return note(msg, "red"); };
  if (shellRun) return keep(SHELL_BUSY);
  if (!cfg.model) return keep("No model selected yet. Start Ollama or LM Studio, then type /model.");
  const shown = attachPaths(raw), used = pasted.filter(p => shown.includes(p.label));
  const imgs = used.filter(p => p.kind === "image");
  const model = models.find(m => m.id === cfg.model && m.provider === cfg.provider);
  if (imgs.length && model?.caps && !model.caps.includes("images")) { // it can't see: the vision model describes the picture, or say how to set one
    if (!agent.vision) return keep(`${cfg.model} can't see images. Set a model to look at pictures for it with /vision-model, or pick a model tagged [images] with /model.`);
    if (agent.busy) return keep(`Send the picture once Moltro is done: ${cfg.model} can't see it, so ${agent.vision.id} describes it first.`);
  }
  // the model gets pasted text in full, and where each attached image lives on disk (so it can edit or reuse it)
  let text = used.filter(p => p.kind === "text").reduce((t, p) => t.split(p.label).join(p.text), shown);
  const all = loadSkills(agent.cwd), called = [...new Set([...shown.matchAll(/(?:^|\s)@([a-z0-9-]+)/gi)].map(m => m[1].toLowerCase()))].map(n => all.find(k => k.name === n)).filter(Boolean);
  if (called.length) text = called.map(k => `Skill: ${k.name}\n${k.body}`).join("\n\n") + `\n\n---\nApply the skill${called.length > 1 ? "s" : ""} above to this request:\n${text}`;
  if (imgs.length) text += "\n\n" + imgs.map(p => `${p.label} is the file ${p.path}`).join("\n");
  pasted = [];
  if (agent.busy) { agent.queue.push({ text, images: imgs, display: shown, pasted: used }); return render(); } // read between steps
  const kinds = await studioKinds();
  if (String(kinds) !== String(agent.studio)) { agent.studio = kinds; agent.refreshPrompt(); }
  const t0 = Date.now(), ent0 = agent.entries.length;
  const ask = e => new Promise(resolve => { asking = { resolve, e, idx: 0, t0: Date.now() }; if (Date.now() - t0 > 30000) notify(`Moltro needs your OK: ${e.label} ${e.arg}`.slice(0, 120)); render(); });
  await agent.run(text, ask, imgs, shown);
  saveSession();
  // Sent too late for Moltro to read mid-task: they become the next message. If you stopped it (esc), they go back in the box instead.
  while (agent.queue.length && !agent.ctrl.signal.aborted) {
    const q = agent.queue.splice(0);
    await agent.run(q.map(x => x.text).join("\n\n"), ask, q.flatMap(x => x.images), q.map(x => x.display).join("\n"));
    saveSession();
  }
  if (agent.queue.length) { input = agent.queue.splice(0).map(q => q.display).join("\n"); cursor = input.length; render(); }
  turnDone(t0, ent0);
  if (!agent.ctrl.signal.aborted && !agent.entries.slice(ent0).some(e => e.type === "info" && e.color === "red")) suggestNext();
  autoName(); // background; the title shows up in the top bar and /sessions when it's ready
  maybeRename(); // a /rename asked for while it was working
}

// The line under a finished task: how long it took, what it did, and the speed. Over 30s, also a notification and the bell.
// Energy: mWh below 1 Wh; and what share of a full battery it is (the battery's capacity as it is now, from its controller)
const fwh = x => (x >= 10 ? x.toFixed(0) + " Wh" : x >= 1 ? x.toFixed(1) + " Wh" : Math.round(x * 1000) + " mWh");
const fbat = (x, bat) => { const p = x / bat * 100; return !bat ? "" : p < 0.1 ? "<0.1%" : (p < 10 ? p.toFixed(1) : Math.round(p)) + "%"; };
function turnDone(t0, ent0) {
  const ms = Date.now() - t0, ents = agent.entries.slice(ent0), tools = ents.filter(e => e.type === "tool").length;
  const stopped = agent.ctrl.signal.aborted, failed = !stopped && ents.some(e => e.type === "info" && e.color === "red");
  const files = new Map();
  for (const c of agent.checkpoints) if (c.t >= t0) for (const [f, o] of c.files) if (!files.has(f)) files.set(f, o);
  const changes = [...files].map(([f, o]) => { // lines added and removed, counted as a multiset (cheap, close to what a diff says)
    const now = fs.existsSync(f) ? fs.readFileSync(f, "utf8").split("\n") : [], left = new Map();
    for (const l of o == null ? [] : o.split("\n")) left.set(l, (left.get(l) || 0) + 1);
    let add = 0; for (const l of now) { const k = left.get(l); if (k) left.set(l, k - 1); else add++; }
    return { f: path.relative(agent.cwd, f), add, del: [...left.values()].reduce((a, b) => a + b, 0) };
  });
  if (!tools && ms < 10000 && !stopped && !failed) return; // a quick chat reply needs no summary
  const n = (k, w) => `${k} ${w}${k === 1 ? "" : "s"}`, pm = c => `+${c.add}${c.del ? ` −${c.del}` : ""}`;
  const ch = !changes.length ? [] : changes.length <= 2 ? changes.map(c => `${c.f} ${pm(c)}`) : [`${n(changes.length, "file")} changed (${pm(changes.reduce((a, c) => ({ add: a.add + c.add, del: a.del + c.del }), { add: 0, del: 0 }))})`];
  const what = stopped ? "stopped" : failed ? "stopped on an error" : "done";
  agent.add({ type: "summary", ok: !stopped && !failed, text: [`${what} in ${secs(ms)}`, ...(tools ? [n(tools, "tool")] : []), ...ch, ...(agent.tps ? [`${Math.round(agent.tps)} tok/s`] : []), ...(agent.turnWh ? [`${fwh(agent.turnWh)}${powerInfo().batteryWh ? ` (${fbat(agent.turnWh, powerInfo().batteryWh)} of battery)` : ""}`] : [])].join(" · ") });
  if (ms > 30000 && !stopped) notify(`${failed ? "Stopped on an error" : "Done"} in ${secs(ms)}: ${(session.name || session.autoName || sessionTitle()).slice(0, 60)}`);
  saveSession(); render();
}
// The suggested next message: one small background request after a task. It shows dim in the empty box (← or tab takes it);
// sending anything else cancels it.
async function suggestNext() {
  const c = ghostCtrl = new AbortController();
  try { const t = await agent.suggest(c.signal); if (c === ghostCtrl && !c.signal.aborted && !agent.busy && t) { ghost = t; render(); } } catch {}
}
// Rings the terminal bell and shows a macOS notification (for long tasks, when you've likely switched windows).
function notify(msg) { // done, a question or an approval after 30s+ of work: the terminal bell and a macOS notification
  if (cfg.notifications === false) return; // off in /notifications
  out.write("\x07");
  if (process.platform === "darwin") try { spawn("osascript", ["-e", "on run argv", "-e", 'display notification (item 1 of argv) with title "Moltro"', "-e", "end run", msg], { stdio: "ignore" }).on("error", () => {}); } catch {}
}
// !command: runs it in the project folder right away (no model, no approval: you typed it). The output goes in the chat, and the model sees it next turn.
let shellRun = false; // a !command you ran is still going: chats can't be switched, cleared or sent to until it ends
// Stop Moltro and wait until its run has fully ended (its last lines and save land in the chat it belonged to).
async function whenIdle() { agent.abort(); while (agent.busy) await new Promise(r => setTimeout(r, 50)); }
const SHELL_BUSY = "A shell command you ran is still going (it stops after 2 minutes).";
async function shell(cmd) {
  if (!cmd) return note("Type a command after the !, like !npm test", "dim");
  if (agent.busy) return note("Moltro is busy. Press esc first.", "red");
  if (shellRun) return note(SHELL_BUSY, "red");
  shellRun = true;
  try { await runShell(cmd); } finally { shellRun = false; }
}
async function runShell(cmd) {
  const e = agent.add({ type: "tool", label: "Shell", arg: cmd, status: "running", progress: "running…" }); render();
  const r = await new Promise(res => execFile(process.env.SHELL || "/bin/zsh", ["-c", cmd], { cwd: agent.cwd, timeout: 120000, maxBuffer: 8e6 }, (err, so, se) => res({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0, out: cleanTerm(`${so}${se}`).trimEnd(), killed: !!err?.killed })));
  Object.assign(e, { status: r.code === 0 ? "ok" : "err", summary: `${r.killed ? "stopped after 2 minutes" : `exit ${r.code}`} · you ran this · Moltro sees the output`, tail: r.out ? r.out.split("\n").slice(-12) : [] });
  agent.messages.push({ role: "user", content: `(I ran this shell command myself: \`${cmd}\` → exit ${r.code}. Output:\n${r.out.slice(-4000) || "(none)"})` });
  saveSession(); render();
}

/* ---------------- /stats ---------------- */
// One JSON line per message, reply, tool call and turn in ~/.moltro/stats.jsonl. /stats adds them up for this session, today or all time.
const STATS_FILE = path.join(os.homedir(), ".moltro/stats.jsonl");
agent.record = r => { try { fs.mkdirSync(path.dirname(STATS_FILE), { recursive: true }); fs.appendFileSync(STATS_FILE, JSON.stringify({ t: Date.now(), s: session.id, ...r }) + "\n"); } catch {} };
// First run: count what saved sessions already hold (messages, tool calls, time worked; they kept no token or speed numbers).
if (!fs.existsSync(STATS_FILE)) try {
  const rows = [];
  for (const d of readSessions()) {
    const t = d.updated || d.created, s = d.id;
    for (const e of d.entries || []) { if (e.type === "user") rows.push({ t, s, k: "msg" }); if (e.type === "tool") rows.push({ t, s, k: "tool", name: e.name, ok: e.status !== "err" }); }
    if (d.workedMs) rows.push({ t, s, k: "turn", ms: d.workedMs, model: d.model });
  }
  fs.mkdirSync(path.dirname(STATS_FILE), { recursive: true }); fs.writeFileSync(STATS_FILE, rows.map(r => JSON.stringify(r) + "\n").join(""));
} catch {}
let statsCache = { size: -1, rows: [] };
let statsMemo = {}; // the last /stats screen and what it was drawn from
function readStats() { // re-read only when the file grew
  try {
    const size = fs.statSync(STATS_FILE).size;
    if (size !== statsCache.size) statsCache = { size, rows: fs.readFileSync(STATS_FILE, "utf8").split("\n").filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) };
  } catch {}
  return statsCache.rows;
}
const SCOPES = ["Session", "This week", "This month", "All time"];
// Days: everything is grouped by local calendar day. A day's "usage" is time worked, with messages breaking ties.
const dayKey = t => new Date(t).toLocaleDateString("en-CA"), DAY = 864e5;
const dayAt = (base, n) => { const d = new Date(base); d.setDate(d.getDate() + n); return d; };
const use = d => d ? d.ms + d.msgs : 0;
const SHADES = [bgc("#262a33"), bgc("#3d3320"), bgc("#6b5428"), bgc("#a87f35"), bgc("#ebb865")]; // calendar: none → most
function byDay(rs) {
  const m = new Map();
  for (const r of rs) {
    const k = dayKey(r.t); let d = m.get(k);
    if (!d) m.set(k, d = { msgs: 0, replies: 0, tok: 0, ms: 0, tools: 0, sp: [], models: {} });
    if (r.k === "msg") d.msgs++;
    else if (r.k === "tool") d.tools++;
    else if (r.k === "turn") d.ms += r.ms || 0;
    else if (r.k === "reply") { d.replies++; d.tok += (r.inTok || 0) + (r.outTok || 0); if (r.tps) d.sp.push(r.tps); if (r.model) d.models[r.model] = (d.models[r.model] || 0) + 1; }
  }
  return m;
}
const topModel = d => Object.entries(d?.models || {}).sort((a, b) => b[1] - a[1])[0]?.[0] || "";
const dayName = (k, o = { weekday: "short", month: "short", day: "numeric" }) => new Date(k + "T12:00").toLocaleDateString("en-US", o);
// Highlights (busiest day, fastest day, active days, streak) and the activity view: one bar row per day for the week,
// a calendar shaded by use next to weekday bars for the month and all time.
function daysBlock(L, rs, scope, start, W, sec, tileRows) {
  const days = byDay(rs), all = byDay(readStats()), today = dayKey(Date.now());
  const span = scope === 3 ? Math.max(1, Math.round((new Date().setHours(0, 0, 0, 0) - new Date(dayKey(rs.reduce((m, r) => Math.min(m, r.t), Date.now())) + "T00:00")) / DAY) + 1) : Math.round((new Date().setHours(0, 0, 0, 0) - start) / DAY) + 1;
  const ranked = [...days].filter(([, d]) => use(d)).sort((a, b) => use(b[1]) - use(a[1]));
  const fastest = [...days].filter(([, d]) => d.sp.length).sort((a, b) => avg(b[1].sp) - avg(a[1].sp))[0];
  let streak = 0; for (let i = all.has(today) ? 0 : 1; all.has(dayKey(dayAt(Date.now(), -i))); i++) streak++;
  let best = 0, run = 0, prev = null; // longest streak ever
  for (const k of [...all.keys()].sort()) { run = prev && Math.round((new Date(k + "T12:00") - new Date(prev + "T12:00")) / DAY) === 1 ? run + 1 : 1; best = Math.max(best, run); prev = k; }
  const act = ranked.length, short = k => dayName(k, { weekday: "short" }) + " " + dayName(k, { day: "numeric" });
  const max = Math.max(1, ...[...days.values()].map(use)), bw = Math.max(8, Math.min(30, W - 62));
  if (scope === 1) { // the week, one row per day, Monday first
    L.push(sec("ACTIVITY", "time working each day"), "");
    for (let i = 0; i < 7; i++) {
      const k = dayKey(dayAt(start, i)), d = days.get(k), future = k > today, star = ranked[0]?.[0] === k;
      const label = "  " + (k === today ? C.tan("› ") : "  ") + (future ? C.mute : k === today ? s => C.b(C.w(s)) : C.w)((dayName(k, { weekday: "short" }) + " " + dayName(k, { day: "numeric" })).padEnd(7));
      if (future) { L.push(label); continue; }
      if (!d) { L.push(label + " " + C.mute("·".padEnd(bw)) + C.mute("   –")); continue; }
      L.push(label + " " + hbar(use(d), max, bw, star ? C.tanL : C.tan) + C.w(hms(d.ms).padStart(8)) + C.dim(`  ${String(d.msgs).padStart(3)} msgs  ${num(d.tok).padStart(5)} tok`) + (W >= 96 ? C.mute("  " + topModel(d).slice(0, 24)) : "") + (star ? C.tan("  ★") : ""));
    }
  } else { // a calendar: each day shaded by how much you used it, next to which weekdays you use most
    const cal = [];
    const first = scope === 2 ? new Date(start) : (() => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - 27 - (d.getDay() + 6) % 7); return d; })(); // all time: the last 5 weeks
    const lastDay = scope === 2 ? new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate() : 35;
    const top = Math.max(1, ...[...(scope === 3 ? all : days).values()].map(use));
    cal.push(C.dim("   " + ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map(x => x.padEnd(5)).join("")));
    let row = "   " + "     ".repeat((first.getDay() + 6) % 7);
    for (let i = 0; i < lastDay; i++) {
      const dt = dayAt(first, i), k = dayKey(dt), d = days.get(k) || (scope === 3 && all.get(k)), lvl = d && use(d) ? 1 + Math.min(3, Math.floor(use(d) / top * 3.999)) : 0;
      const n = ` ${String(dt.getDate()).padStart(2)} `;
      row += (k > today ? C.mute(n) : SHADES[lvl](lvl === 4 ? `${E}38;2;20;20;20m${n}${E}39m` : k === today ? C.b(C.w(n)) : lvl ? C.tanL(n) : C.dim(n))) + " ";
      if ((dt.getDay() + 6) % 7 === 6) { cal.push(row); row = "   "; }
    }
    if (row.trim()) cal.push(row);
    cal.push(C.mute("   less ") + SHADES.map(f => f("  ")).join(" ") + C.mute(" more"));
    const wd = Array.from({ length: 7 }, () => []);
    for (const [k, d] of days) wd[(new Date(k + "T12:00").getDay() + 6) % 7].push(use(d));
    const wv = wd.map(a => a.length ? avg(a) : 0), wmax = Math.max(1, ...wv);
    const week = [C.dim("busiest weekdays")].concat(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((n, i) => C.w(n + " ") + hbar(wv[i], wmax, 14, wv[i] === wmax && wv[i] > 1 ? C.tanL : C.tan)));
    L.push(sec("ACTIVITY", scope === 2 ? dayName(dayKey(start), { month: "long", year: "numeric" }) : "the last 5 weeks"), "");
    if (W >= 66) for (let i = 0; i < Math.max(cal.length, week.length); i++) L.push(fit(cal[i] || "", 42) + "  " + (week[i] || ""));
    else L.push(...cal, "", ...week.map(x => "   " + x));
  }
  L.push("");
  tileRows([
    [ranked[0] ? short(ranked[0][0]) : "–", "busiest day", ranked[0] ? C.dim(hms(ranked[0][1].ms)) : ""],
    [fastest ? short(fastest[0]) : "–", "fastest day", fastest ? C.dim(`${num(avg(fastest[1].sp))} t/s writing`) : ""],
    [`${act} of ${span}`, "days active", act ? C.dim(`${Math.round(act / span * 100)}%`) : ""],
    [`${streak} day${streak === 1 ? "" : "s"}`, "streak", C.dim(`best ${best}`)],
  ], C.w);
}
let stats = null; // { scope, scroll } while /stats is open
let help = null; // { scroll } while /help is open
function helpLines(W) {
  const kw = Math.max(...KEYS.map(k => k[0].length)) + 3, L = [C.b(C.w("  Help")) + " ".repeat(Math.max(2, W - 18)) + C.mute("↑↓ · esc"), ""];
  for (const g of [...new Set(COMMANDS.map(c => c[2]))]) {
    L.push(C.mute("  " + g.toUpperCase()));
    for (const [c, d, gg] of COMMANDS) if (gg === g) wrap(d, Math.max(10, W - 4 - CMD_W)).forEach((t, i) => L.push("    " + (i ? " ".repeat(CMD_W) : C.w(c.padEnd(CMD_W))) + C.dim(t)));
    L.push("");
  }
  L.push(C.mute("  KEYS"));
  for (const [k, d] of KEYS) wrap(d, Math.max(10, W - 4 - kw)).forEach((t, i) => L.push("    " + (i ? " ".repeat(kw) : C.tan(k.padEnd(kw))) + C.dim(t)));
  return L;
}
const num = n => n == null ? "–" : n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1e4 ? Math.round(n / 1e3) + "k" : n >= 1e3 ? (n / 1e3).toFixed(1) + "k" : String(Math.round(n));
const avg = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
const hms = ms => { const m = Math.round(ms / 60000); return ms < 60000 ? Math.round(ms / 1000) + "s" : m < 60 ? m + "m" : `${Math.floor(m / 60)}h ${m % 60}m`; };
// Vertical bars, one column group per value, h rows tall, with ⅛-block tops.
function vbars(vals, h, width, color, top) { // top: fixed value for the top row (e.g. the context window); otherwise the biggest value
  const max = top || Math.max(1, ...vals), bw = Math.max(1, Math.min(3, Math.floor(width / Math.max(1, vals.length))));
  const rows = [];
  for (let r = h - 1; r >= 0; r--) rows.push(vals.map(v => { const f = v / max * h - r; const c = f >= 1 ? "█" : f > 0 ? "▁▂▃▄▅▆▇█"[Math.min(7, Math.floor(f * 8))] : r === 0 ? C.mute("▁") : " "; return (c.length > 1 ? c : color(c)).repeat(Math.max(1, bw - (bw > 1 ? 1 : 0))) + (bw > 1 ? " " : ""); }).join(""));
  return { rows, max, cols: vals.length * bw };
}
const hbar = (v, max, w, color) => { const f = v / Math.max(1, max) * w, full = Math.floor(f); return color("█".repeat(full) + (f - full > 0.5 ? "▌" : "")) + " ".repeat(Math.max(0, w - full - (f - full > 0.5 ? 1 : 0))); };
const TOOL_NAMES = { web_search: "Web search", web_fetch: "Read web page", bash: "Shell", playtest: "Play-test", edit_file: "Edit file", edit_lines: "Edit lines", write_file: "Write file",
  read_file: "Read file", list_files: "List files", grep: "Search code", open_in_browser: "Open in browser", generate: "Make media", screenshot_page: "Screenshot", update_plan: "Plan",
  ask_user: "Questions", delegate: "Helper", reviewer: "Reviewer", processes: "Processes", save_skill: "Save skill", rename_chat: "Rename chat", loop: "Loop stopped" };
// /stats: a headline row (with ▲▼ against the same point of the last week or month), then Activity, Speed, Context
// (session only), Models and Tools. ←→ switches Session / This week / This month / All time.
function statsLines(W) {
  const day0 = new Date().setHours(0, 0, 0, 0), scope = stats.scope, now0 = new Date(day0), all = readStats();
  const start = scope === 1 ? +dayAt(day0, -((now0.getDay() + 6) % 7)) : scope === 2 ? +new Date(now0.getFullYear(), now0.getMonth(), 1) : 0;
  const rs = scope === 0 ? all.filter(r => r.s === session.id) : all.filter(r => r.t >= start);
  // the period before, up to the same point (Wednesday 3pm vs last Wednesday 3pm), so the comparison is fair
  const pStart = scope === 1 ? +dayAt(start, -7) : scope === 2 ? +new Date(now0.getFullYear(), now0.getMonth() - 1, 1) : 0;
  const prev = scope === 1 || scope === 2 ? all.filter(r => r.t >= pStart && r.t < pStart + (Date.now() - start)) : null;
  const sum = rows => {
    const rep = rows.filter(r => r.k === "reply"), timed = rep.filter(r => r.tps && r.ms), tms = timed.reduce((n, r) => n + r.ms, 0);
    return { rep, timed, msgs: rows.filter(r => r.k === "msg").length, tok: rep.reduce((n, r) => n + (r.inTok || 0) + (r.outTok || 0), 0),
      worked: rows.filter(r => r.k === "turn").reduce((n, r) => n + (r.ms || 0), 0), write: avg(rep.map(r => r.tps).filter(Boolean)),
      real: tms ? timed.reduce((n, r) => n + (r.outTok || 0), 0) / (tms / 1000) : null, wait: tms ? timed.reduce((n, r) => n + (r.firstMs || 0), 0) / tms : null,
      tools: rows.filter(r => r.k === "tool" && r.name !== "review"), chats: new Set(rows.map(r => r.s)).size };
  };
  const S = sum(rs), P = prev && sum(prev);
  if (agent.busy) S.worked += Date.now() - agent.busyStart; // the task running right now counts too
  const L = [], pad = "  ";
  const sec = (name, note = "") => { const h = pad + C.b(C.w(name)) + (note ? C.dim("  " + note) : "") + " "; return h + C.line("─".repeat(Math.max(2, W - width(h)))); };
  // tiles: big value, label, optional third line; as many per row as fit
  const tileRows = (tiles, color = C.tanL) => {
    const most = Math.max(1, Math.min(tiles.length, Math.floor((W - 2) / 17))), per = Math.ceil(tiles.length / Math.ceil(tiles.length / most)), tw = Math.floor((W - 2) / per);
    for (let i = 0; i < tiles.length; i += per) {
      const t = tiles.slice(i, i + per), cell = s => fit(s, tw - 2) + "  ";
      L.push(pad + t.map(([v]) => cell(C.b(color(v)))).join(""), pad + t.map(([, k]) => cell(C.dim(k))).join(""));
      if (t.some(x => x[2])) L.push(pad + t.map(([, , x]) => cell(x || "")).join(""));
      L.push("");
    }
  };
  const tabs = SCOPES.map((n, i) => (i === scope ? C.inv(C.b(C.tan(` ${n} `))) : C.dim(` ${n} `))).join(" ");
  const hint = C.mute(W >= 96 ? "←→ switch · ↑↓ scroll · esc close" : "←→ ↑↓ esc"), title = pad + C.b(C.w("Stats")) + "    " + tabs;
  L.push(W - width(title) - width(hint) >= 2 ? title + " ".repeat(W - width(title) - width(hint)) + hint : title, "", "");
  // headline numbers
  const delta = (a, b) => { if (!P || a == null || !b) return ""; const d = (a - b) / b * 100; return Math.abs(d) < 1 ? C.mute("= same") : (d > 0 ? C.grn("▲ ") : C.red("▼ ")) + C.dim(`${Math.round(Math.abs(d))}%`); };
  tileRows([[num(S.msgs), "messages", delta(S.msgs, P?.msgs)], [num(S.tok), "tokens", delta(S.tok, P?.tok)], [hms(S.worked), "time working", delta(S.worked, P?.worked)],
    [S.real ? num(S.real) + " t/s" : "–", "real speed", delta(S.real, P?.real)], scope ? [num(S.chats), "chats", delta(S.chats, P?.chats)] : [num(S.tools.length), "tool calls", ""]]);
  if (P && (P.msgs || P.tok)) L.splice(L.length - 1, 0, pad + C.mute(`▲▼ compared with the same point ${scope === 1 ? "last week" : "last month"}`));
  if (scope) { daysBlock(L, rs, scope, start, W, sec, tileRows); }
  // speed: writing speed per reply (this session) or per day; then writing vs real, and how much of the time is waiting
  const cols = Math.max(8, W - 10), squeeze = (a, f = avg) => (a.length > cols ? Array.from({ length: cols }, (_, i) => f(a.slice(Math.floor(i * a.length / cols), Math.floor((i + 1) * a.length / cols)))) : a);
  let sp, lab;
  if (!scope) { sp = squeeze(S.rep.map(r => r.tps).filter(Boolean)); const t0 = S.timed[0]?.t; lab = t0 ? [new Date(t0).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }), "now"] : null; }
  else { const d = [...byDay(rs)].sort((a, b) => (a[0] < b[0] ? -1 : 1)).filter(([, x]) => x.sp.length).slice(-Math.floor(cols / 3)); sp = d.map(([, x]) => avg(x.sp)); lab = d.length ? [dayName(d[0][0], { month: "short", day: "numeric" }), dayName(d.at(-1)[0], { month: "short", day: "numeric" })] : null; }
  L.push(sec("SPEED", scope ? "writing speed by day" : "writing speed, each reply"), "");
  if (sp.length) {
    const g = vbars(sp, 6, cols, C.tan);
    g.rows.forEach((row, i) => L.push(C.dim((i === 0 ? num(g.max) : i === g.rows.length - 1 ? "0" : "").padStart(6)) + "  " + row));
    if (lab) L.push(C.dim("        " + lab[0] + " ".repeat(Math.max(1, g.cols - lab[0].length - lab[1].length)) + lab[1]));
    const top = Math.max(S.write || 0, S.real || 0), bw = Math.max(10, Math.min(36, W - 46));
    L.push("", pad + C.dim("writing  ") + hbar(S.write || 0, top, bw, C.tan) + "  " + C.w(num(S.write) + " t/s") + C.dim("  once it starts"));
    if (S.real) L.push(pad + C.dim("real     ") + hbar(S.real, top, bw, C.w) + "  " + C.b(C.w(num(S.real) + " t/s")) + C.dim("  counting the wait"));
    if (S.wait != null) L.push("", ...wrap(`${Math.round(S.wait * 100)}% of reply time is spent waiting for the prompt to be read · ${Math.round(avg(S.timed.map(r => r.firstMs || 0)) / 1000)}s on average`, W - 4).map(l => pad + C.dim(l)));
  } else L.push(pad + C.mute("no replies with speed numbers yet"));
  L.push("");
  // context: how full the model's memory was at each reply (drops are /compact)
  if (!scope) {
    const win = agent.window || cfg.contextWindow, used = S.rep.filter(r => r.inTok != null).map(r => r.inTok + (r.outTok || 0));
    L.push(sec("CONTEXT", "how full the model's memory was, each reply"), "");
    if (used.length) {
      const peak = Math.max(...used), g = vbars(squeeze(used, a => Math.max(...a)), 4, cols, peak / win >= 0.85 ? C.red : peak / win >= 0.6 ? C.tan : C.grn, Math.max(win, peak));
      g.rows.forEach((row, i) => L.push(C.dim((i === 0 ? num(g.max) : i === g.rows.length - 1 ? "0" : "").padStart(6)) + "  " + row));
      L.push("", pad + C.dim(`now ${num(used.at(-1))} of ${num(win)} (${Math.round(used.at(-1) / win * 100)}%)  ·  peak ${Math.round(peak / win * 100)}%${peak / win >= 0.6 ? "  ·  auto-compact at 85%" : ""}`));
    } else L.push(pad + C.mute("no context numbers yet"));
    L.push("");
  }
  // models: which one is actually fastest for you
  const byM = new Map();
  for (const r of S.rep) {
    const x = byM.get(r.model) || { n: 0, tok: 0, sp: [], out: 0, ms: 0, wait: [] }; byM.set(r.model, x);
    x.n++; x.tok += (r.inTok || 0) + (r.outTok || 0); if (r.tps) { x.sp.push(r.tps); if (r.ms) { x.out += r.outTok || 0; x.ms += r.ms; } } if (r.firstMs != null) x.wait.push(r.firstMs);
  }
  const rowsM = [...byM].sort((a, b) => b[1].n - a[1].n).slice(0, 8), nw = Math.max(14, Math.min(48, W - (W >= 76 ? 56 : 46)));
  const mname = m => String(m || "?").replace(/^hf\.co\//, "").replace(/^[^/:]+\/(?=[^/])/, ""); // drop hf.co/ and the publisher: qwen/qwen3.6 → qwen3.6
  L.push(sec("MODELS", "fastest for you, by real speed ★"), "");
  if (rowsM.length) {
    const fastestM = rowsM.filter(([, x]) => x.ms).sort((a, b) => b[1].out / b[1].ms - a[1].out / a[1].ms)[0]?.[0];
    const wideT = W >= 76; L.push(pad + C.mute(fit("model", nw) + "   replies" + (wideT ? "    tokens" : "") + "   writing      real     wait"));
    for (const [m, x] of rowsM) {
      const real = x.ms ? x.out / (x.ms / 1000) : null, cur = m === cfg.model;
      L.push(pad + (cur ? C.tanL : C.w)(fit(mname(m), nw)) + C.dim(String(x.n).padStart(10) + (wideT ? num(x.tok).padStart(10) : "") + (x.sp.length ? num(avg(x.sp)) + " t/s" : "–").padStart(10))
        + (real ? (m === fastestM && rowsM.length > 1 ? t => C.b(C.tanL(t)) : C.w)((num(real) + " t/s").padStart(10)) : C.dim("–".padStart(10))) + C.dim((x.wait.length ? (avg(x.wait) / 1000).toFixed(1) + "s" : "–").padStart(9)) + (m === fastestM && rowsM.length > 1 ? C.tan(" ★") : ""));
    }
  } else L.push(pad + C.mute("none yet"));
  L.push("");
  // energy: what the whole Mac drew while models replied; per model, how far a full battery goes
  const eRep = S.rep.filter(r => r.wh != null), bat = powerInfo().batteryWh || eRep.at(-1)?.bat;
  L.push(sec("ENERGY", "the whole Mac while models replied"), "");
  if (eRep.length) {
    const tot = eRep.reduce((n, r) => n + r.wh, 0), last = eRep.at(-1), msT = eRep.reduce((n, r) => n + (r.ms || 0), 0);
    tileRows([[fwh(last.wh), "last reply", C.dim(`${last.w} W${bat ? ` · ${fbat(last.wh, bat)} of battery` : ""}`)],
      [fwh(tot), scope === 0 ? "this chat" : scope === 3 ? "all time" : "this period", C.dim(bat ? `${fbat(tot, bat)} of a battery` : "")],
      [msT ? Math.round(tot / (msT / 3.6e6)) + " W" : "–", "average draw", C.dim("while replying")]]);
    const byE = new Map();
    for (const r of eRep) { const x = byE.get(r.model) || { n: 0, wh: 0, out: 0, ms: 0 }; byE.set(r.model, x); x.n++; x.wh += r.wh; x.out += r.outTok || 0; x.ms += r.ms || 0; }
    const rowsE = [...byE].sort((a, b) => b[1].n - a[1].n).slice(0, 8), best = rowsE.filter(([, x]) => x.wh > 0).sort((a, b) => b[1].out / b[1].wh - a[1].out / a[1].wh)[0]?.[0];
    const ew = Math.max(12, Math.min(40, W - (bat ? 63 : 49) - 4)); // the numbers take 47 columns (+14 for per charge) and a ★
    L.push(pad + C.mute(fit("model", ew) + "   replies   avg draw   per reply   tokens/Wh" + (bat ? "    per charge" : "")));
    for (const [m, x] of rowsE) {
      const tpw = x.wh ? x.out / x.wh : 0, star = m === best && rowsE.length > 1;
      L.push(pad + (m === cfg.model ? C.tanL : C.w)(fit(mname(m), ew)) + C.dim(String(x.n).padStart(10) + ((x.ms ? Math.round(x.wh / (x.ms / 3.6e6)) : 0) + " W").padStart(11) + fwh(x.wh / x.n).padStart(12))
        + (star ? t => C.b(C.grn(t)) : C.w)(num(tpw).padStart(12)) + (bat ? C.dim((num(Math.floor(bat / (x.wh / x.n))) + " replies").padStart(14).slice(-14)) : "") + (star ? C.grn(" ★") : ""));
    }
    L.push("", ...wrap("Measured from the battery controller: the whole Mac (screen and other apps included), in stretches of 20-60s, so one short reply is an estimate and totals are close. ★ most tokens per Wh: the best for working on battery. Per charge: about how many replies like these a full battery lasts.", W - 4).map(l => pad + C.mute(l)));
  } else L.push(pad + C.mute(powerInfo().batteryWh || powerInfo().ready ? "no replies measured yet (power numbers start about a minute after Moltro opens)" : "no power numbers: this Mac has no battery controller to read, or it hasn't reported yet"));
  L.push("");
  // tools
  const tl = S.tools, fails = tl.filter(r => !r.ok).length, byT = Object.entries(tl.reduce((m, r) => ((m[r.name] ??= [0, 0])[0]++, r.ok || m[r.name][1]++, m), {})).sort((a, b) => b[1][0] - a[1][0]).slice(0, 8);
  L.push(sec("TOOLS", tl.length ? `${tl.length} calls · ${Math.round((1 - fails / tl.length) * 100)}% worked` : ""), "");
  if (byT.length) for (const [n, [c, e]] of byT) L.push(pad + C.w(fit(TOOL_NAMES[n] || n, 16)) + "  " + hbar(c, byT[0][1][0], Math.max(10, Math.min(30, W - 40)), C.tan) + C.w(String(c).padStart(5)) + (e ? C.red(`   ${e} failed`) : ""));
  else L.push(pad + C.mute("none yet"));
  L.push("");
  return L;
}

/* ---------------- keys ---------------- */
// The / menu is open while the input is a lone partial command.
// @skills: the menu opens while the word at the cursor starts with @ and matches a skill.
let skillCache = { t: 0, list: [] };
const skills = () => (Date.now() - skillCache.t > 1000 ? (skillCache = { t: Date.now(), list: loadSkills(agent.cwd) }).list : skillCache.list); // re-read the folder at most once a second
const skillAtCursor = () => /(?:^|\s)@([a-z0-9-]*)$/i.exec(input.slice(0, cursor));
const skillHits = () => { const m = !renaming && skillAtCursor(); return m ? skills().filter(k => k.name.startsWith(m[1].toLowerCase())) : []; };
const skillRanges = s => { const names = new Set(skills().map(k => k.name)), r = []; for (const m of s.matchAll(/(?:^|\s)(@([a-z0-9-]+))/gi)) if (names.has(m[2].toLowerCase())) { const x = m.index + m[0].length - m[1].length; r.push([x, x + m[1].length]); } return r; };
function useSkill(k) { const m = skillAtCursor(), from = cursor - m[1].length - 1; input = input.slice(0, from) + "@" + k.name + " " + input.slice(cursor); cursor = from + k.name.length + 2; palIdx = 0; }
const paletteHits = () => (input.startsWith("/") && !input.includes(" ") && !asking ? COMMANDS.filter(([c]) => c.startsWith(input)).sort((a, b) => (b[0] === input) - (a[0] === input)) : []); // an exact match comes first, so /mode ⏎ runs /mode, not /model
// the input position one character back / forward: an emoji is two UTF-16 units, and splitting it leaves half a character
const back = i => (i >= 2 && /[\uDC00-\uDFFF]/.test(input[i - 1]) && /[\uD800-\uDBFF]/.test(input[i - 2]) ? i - 2 : Math.max(0, i - 1));
const fwd = i => Math.min(input.length, i + (/[\uD800-\uDBFF]/.test(input[i] || "") ? 2 : 1));
function insert(s) { input = input.slice(0, cursor) + s + input.slice(cursor); cursor += s.length; }
// Mouse wheel / trackpad arrive as SGR mouse reports (enabled at startup). Pull them out here; everything else goes on to readline.
// ponytail: a report split across two reads is dropped; harmless, the next wheel tick works.
const keys = new PassThrough();
const scrollBy = n => { scroll = Math.max(0, scroll + n); render(); };
inp.on("data", d => {
  const rest = d.toString("utf8").replace(/\x1b\[<(\d+);(\d+);(\d+)([Mm])/g, (m, b, x, y, up) => {
    const at = [y - 1, idxAt(plain[y - 1] || "", Math.min(x - 1, selW - 1))]; // [row, character position]
    if (+b === 35) { hover = [y - 1, x - 1]; if (keyOf(hoverTarget(plain, prev)) !== hoverKey) render(); return ""; } // mouse moved, no button
    // clicks on the right rail go to it (frame rows 0-1 are the top bar and the line under it); the wheel still scrolls the chat
    if (x - 1 >= railX && !sel && (+b === 0 || +b === 32)) { if (+b === 0 && up === "M") railClick(y - 3); return ""; }
    if (+b === 64) { sel = null; scrollBy(3); } else if (+b === 65) { sel = null; scrollBy(-3); }
    else if (+b === 0 && up === "M") { sel = { a: at, b: at }; render(); } // press: start a selection
    else if (+b === 32 && sel) { sel.b = at; render(); }                     // drag
    else if (+b === 0 && up === "m" && sel) { sel.b = at; if (selRange()) copySelection(); else { sel = null; const row = plain[at[0]] || "", url = [...row.matchAll(URL_RE)].find(m => at[1] >= m.index && at[1] < m.index + m[0].length)?.[0], foot = !picker && !asking && !answering && barHit(...at); if (foot) foot.go(); else if (url) openInBrowser(url).catch(() => {}); else if (row.includes("✻ thought for") || (showThoughts && prev[at[0]]?.includes(THINK))) showThoughts = !showThoughts; } render(); } // let go: copy (a plain click on "thought for" expands thinking, one anywhere in open thinking hides it)
    return "";
  });
  if (rest) keys.write(rest);
});
keys.on("keypress", (str, key = {}) => {
  if (sel) { sel = null; render(); } // typing clears the highlight
  if (help) {
    if (key.name === "up" || key.name === "down") help.scroll += key.name === "up" ? -1 : 1;
    else if (key.name === "escape" || key.name === "return" || key.name === "enter" || str === "q" || (key.ctrl && key.name === "c")) help = null;
    return render();
  }
  if (stats) {
    if (key.name === "left" || key.name === "right") { stats.scope = (stats.scope + (key.name === "left" ? 3 : 1)) % 4; stats.scroll = 0; }
    else if (key.name === "up" || key.name === "down") stats.scroll += key.name === "up" ? -1 : 1;
    else if (key.name === "escape" || key.name === "return" || key.name === "enter" || str === "q" || (key.ctrl && key.name === "c")) stats = null;
    return render();
  }
  if (picker) {
    if (picker.onKey?.(key, str)) return render();
    const n = picker.items.length;
    if (key.name === "up" || key.name === "down") do picker.idx = (picker.idx + (key.name === "up" ? n - 1 : 1)) % n; while (picker.items[picker.idx].header);
    else if (key.name === "return" || key.name === "enter") { const { pick, items, idx } = picker; picker = null; pick(items[idx].value); }
    else if (key.name === "escape" || (key.ctrl && key.name === "c")) picker = null;
    return render();
  }
  if (asking) { // "Allow this?"
    if (key.ctrl && key.name === "c") { asking.resolve("n"); asking = null; agent.abort(); return render(); }
    if (key.name === "escape") { asking.resolve("n"); asking = null; return render(); }
    // Only an empty box answers. While you're typing or pasting a message, keys go to the box, so a stray "a" or ⏎ can't
    // approve anything (⏎ then queues your message). The first 0.4s are ignored too: a key already on its way doesn't count.
    if (!input && !pasting) {
      if (Date.now() - asking.t0 < 400) return;
      if (key.name === "up" || key.name === "down") { asking.idx = (asking.idx + (key.name === "up" ? 2 : 1)) % 3; return render(); }
      const a = { y: "y", a: "a", n: "n", return: ASK[asking.idx][0], enter: ASK[asking.idx][0] }[key.name];
      if (a) { asking.resolve(a); asking = null; return render(); }
    }
  }
  if (answering && (key.name === "return" || key.name === "enter") && !pasting) { const a = input.trim() || "(no answer)", f = answering; input = ""; cursor = 0; answering = null; f(a); return render(); }
  if (answering && key.name === "escape") { const f = answering; input = ""; cursor = 0; answering = null; f("(skipped)"); return render(); }
  if (renaming && (key.name === "return" || key.name === "enter") && !pasting) { const name = input.trim(); input = ""; cursor = 0; if (name) renameSession(renaming, name); renaming = null; return render(); }
  if (renaming && key.name === "escape") { renaming = null; input = ""; cursor = 0; return render(); }
  if (key.name === "paste-start") { pasting = true; pasteFrom = cursor; return; }
  if (key.name === "paste-end") {
    pasting = false;
    if (cursor === pasteFrom) { const tok = clipboardImage(); if (tok) insert(tok); } // ⌘V with an image: the terminal pastes nothing, so read the clipboard
    else {
      const seg = input.slice(pasteFrom, cursor);
      let rep = attachPaths(seg);                      // dropped/pasted image files → <image n>
      if (rep === seg && isLong(seg)) rep = pasteText(seg); // long text → <197 words>
      if (rep !== seg) { input = input.slice(0, pasteFrom) + rep + input.slice(cursor); cursor = pasteFrom + rep.length; }
    }
    return render();
  }
  if (key.name === "space" && !key.ctrl && !key.meta && !pasting) { if (holdSpace()) return render(); } else burst = quick = 0;
  if (key.ctrl && key.name === "v") { const tok = clipboardImage(); if (tok) insert(tok); else note("No image on the clipboard. Copy an image (or an image file in Finder), then press ctrl+v. You can also drag an image file into the terminal."); return render(); }
  if (key.ctrl && key.name === "o") { showThoughts = !showThoughts; return render(); }
  if ((key.meta && key.name === "c") || str === "ç") return toggleBare(); // ⌥C: esc+c with Option as Meta, else macOS types ç
  if (key.ctrl && key.name === "l") { out.write(`${E}2J`); prev = []; return render(); } // redraw the whole screen
  if (!input && ghost && !pasting && !answering && !renaming && !asking && ["tab", "left", "right"].includes(key.name) && !key.shift) { input = ghost; cursor = input.length; return render(); } // take the suggestion
  if (key.ctrl && key.name === "c") { if (agent.busy) agent.abort(); else if (input) { input = ""; cursor = 0; } else return quit("ctrl+c"); }
  else if (key.name === "escape") {
    if (agent.busy) agent.abort();
    else if (!input && (key.sequence === "\x1b\x1b" || Date.now() - lastEsc < 600)) { lastEsc = 0; openRewind(); } // two quick presses (sometimes one "\x1b\x1b")
    else { input = ""; cursor = 0; lastEsc = Date.now(); }
  }
  else if (skillHits().length && ["up", "down"].includes(key.name)) { const n = skillHits().length; palIdx = (palIdx + (key.name === "up" ? n - 1 : 1)) % n; return render(); }
  else if (skillHits().length && !pasting && ["tab", "return", "enter"].includes(key.name) && !key.shift) { useSkill(skillHits()[palIdx]); }
  else if (paletteHits().length && ["up", "down"].includes(key.name)) { const n = paletteHits().length; palIdx = (palIdx + (key.name === "up" ? n - 1 : 1)) % n; return render(); }
  else if ((key.name === "return" || key.name === "enter") && !pasting && paletteHits().length) { input = paletteHits()[palIdx][0]; cursor = input.length; palIdx = 0; submit(); }
  else if (key.name === "return" || key.name === "enter") { if (pasting || key.meta || key.sequence === "\n") insert("\n"); else submit(); } // ⌥⏎ (\x1b\r) or ctrl+j (\n): new line
  else if (key.name === "tab" && key.shift) setMode(MODES[(MODES.indexOf(cfg.mode) + 1) % MODES.length]); // next mode
  else if (key.name === "tab") { const hit = paletteHits()[palIdx]; if (hit) { input = hit[0] + " "; cursor = input.length; palIdx = 0; } }
  // a token is one unit: backspace/delete remove all of it, arrows jump over it. An emoji is one character (back/fwd).
  else if (key.name === "backspace") { const t = tokenRanges(input).find(([, y]) => y === cursor), from = t ? t[0] : back(cursor); input = input.slice(0, from) + input.slice(cursor); cursor = from; palIdx = 0; }
  else if (key.name === "delete") { const t = tokenRanges(input).find(([x]) => x === cursor); input = input.slice(0, cursor) + input.slice(t ? t[1] : fwd(cursor)); }
  else if (key.name === "left") cursor = tokenRanges(input).find(([, y]) => y === cursor)?.[0] ?? back(cursor);
  else if (key.name === "right") cursor = tokenRanges(input).find(([x]) => x === cursor)?.[1] ?? fwd(cursor);
  else if (key.name === "home" || (key.ctrl && key.name === "a")) cursor = 0;
  else if (key.name === "end" || (key.ctrl && key.name === "e")) cursor = input.length;
  else if (key.ctrl && key.name === "u") { input = input.slice(cursor); cursor = 0; }
  else if (key.name === "up" && !key.shift && !input && agent.busy && agent.queue.length) { const q = agent.queue.pop(); input = q.display; cursor = input.length; pasted.push(...(q.pasted || [])); } // edit a queued message (⏎ queues it again)
  else if (key.name === "up" && !key.shift) { if (hIdx > 0) { input = history[--hIdx]; cursor = input.length; } }
  else if (key.name === "down" && !key.shift) { if (hIdx < history.length) { input = history[++hIdx] || ""; cursor = input.length; } }
  else if (key.shift && key.name === "up") scroll += 3;
  else if (key.shift && key.name === "down") scroll = Math.max(0, scroll - 3);
  else if (key.name === "pageup") scroll += Math.max(1, (out.rows || 30) - 12);
  else if (key.name === "pagedown") scroll = Math.max(0, scroll - Math.max(1, (out.rows || 30) - 12));
  else if (str && !key.ctrl && !key.meta && !/[\x00-\x08\x0b-\x1f\x7f]/.test(str)) { insert(str.replace(/\r/g, "\n")); palIdx = 0; schedulePathCheck(); }
  render();
});

/* ---------------- voice: hold space to talk ---------------- */
// Terminals send no key-up, only repeats while a key is held. So holding space = spaces arriving at key-repeat speed, and
// letting go = they stop. The first few spaces land in the box as usual and are taken back out once it's clearly a hold.
let REPEAT = 90; try { REPEAT = (+execFileSync("defaults", ["read", "-g", "KeyRepeat"], { encoding: "utf8" }) || 6) * 15; } catch {} // ms between repeats
const GAP = REPEAT * 2 + 40, LET_GO = GAP + 200; // ponytail: timing heuristic; if a laggy terminal ends talks early, raise LET_GO
let burst = 0, quick = 0, lastSpace = 0, talk = null, hearing = 0;
const voiceHint = () => talk ? (voice.state === "ready" ? "● listening · let go of space to stop" : "● listening · loading the voice model…") : hearing ? "✎ writing down what you said…" : "";
function holdSpace() { // true: this space was taken for talking
  const now = Date.now(), gap = now - lastSpace; lastSpace = now;
  if (talk) { talk.last = now; return true; }
  burst = gap < 1500 ? burst + 1 : 1; quick = gap < GAP ? quick + 1 : 0;
  if (quick < 2) return false; // two repeat-speed gaps in a row: space is being held
  const k = Math.min(burst - 1, /( *)$/.exec(input.slice(0, cursor))[1].length); // take back the spaces this hold typed
  input = input.slice(0, cursor - k) + input.slice(cursor); cursor -= k; burst = quick = 0;
  const file = path.join(tmpDir, `voice-${now}.wav`);
  talk = { last: now, file, rec: startRecording(file) };
  if (voice.state !== "ready") loadVoice(render).catch(e => note(`The voice model couldn't load: ${e.message}`, "red")); // unloaded: load it while you talk
  const tick = setInterval(() => { if (Date.now() - talk.last > LET_GO) { clearInterval(tick); endTalk(); } }, 50);
  return true;
}
async function endTalk() {
  const { file, rec } = talk; talk = null; hearing++; render();
  try {
    await rec.stop();
    if (seconds(file) < 0.5) return; // a tap that only just counted as a hold
    await loadVoice(render); // still loading: wait for it
    const text = await transcribe(file);
    if (text) insert((cursor && !/\s/.test(input[cursor - 1]) ? " " : "") + text);
  } catch (e) { note(`Voice: ${e.message}`, "red"); }
  finally { hearing--; fs.rmSync(file, { force: true }); render(); }
}

/* ---------------- services ---------------- */
const up = url => fetch(url, { signal: AbortSignal.timeout(1500) }).then(() => true, () => false);
async function waitUp(url, secsMax) { for (let i = 0; i < secsMax; i++) { if (await up(url)) return true; await new Promise(r => setTimeout(r, 1000)); } return false; }
// ponytail: the launcher and lms paths match this Mac's setup; if they move, Moltro just won't auto-start that piece.
const LAUNCHER = path.join(os.homedir(), "Desktop/3D and AI/ComfyUI/Start ComfyUI.command"); // starts ComfyUI + Studio (+ Ollama), same as Mission Control
const LMS = path.join(os.homedir(), ".lmstudio/bin/lms");
// Prism's llama.cpp build (runs Bonsai's ternary GGUFs, which Ollama can't read). In router mode it serves every GGUF in models/
// (a folder per model, with its mmproj beside it) and loads one only when it's first used.
// --sleep-idle-seconds: a model unused for 30 minutes leaves memory, like Ollama's keep_alive.
const LLAMA = path.join(os.homedir(), ".moltro/llama.cpp");
function detach(cmd, args, env = {}) {
  fs.mkdirSync(path.join(os.homedir(), ".moltro"), { recursive: true });
  const log = fs.openSync(path.join(os.homedir(), ".moltro/services.log"), "a");
  spawn(cmd, args, { detached: true, stdio: ["ignore", log, log], env: { ...process.env, ...env } }).unref(); // keeps running after Moltro quits, for your other apps too
}
async function startServices() {
  const [ollama, comfy, studio, lms, llama] = await Promise.all([up(PROVIDERS.ollama + "/models"), up("http://127.0.0.1:8188/"), up(STUDIO + "/api/tools"), findLmStudio(), up(PROVIDERS.llamacpp + "/models")]);
  const started = [];
  if ((!comfy || !studio) && fs.existsSync(LAUNCHER)) { detach("/bin/zsh", [LAUNCHER], { MC_OPEN_TARGET: "none" }); started.push("ComfyUI + Studio"); }
  if (!ollama) { // the launcher would start it too, but not until ComfyUI is up; start it now
    if (fs.existsSync("/Applications/Ollama.app")) detach("open", ["-g", "-a", "Ollama"]); else detach("ollama", ["serve"]);
    started.push("Ollama");
  }
  if (!lms && fs.existsSync(LMS)) { detach(LMS, ["server", "start"]); started.push("LM Studio"); }
  if (!llama && fs.existsSync(path.join(LLAMA, "llama-server"))) {
    detach(path.join(LLAMA, "llama-server"), ["--host", "127.0.0.1", "--port", new URL(PROVIDERS.llamacpp).port, "--models-dir", path.join(LLAMA, "models"), "--models-max", "1", "-ngl", "99", "-c", "131072", "--min-p", "0", "--sleep-idle-seconds", "1800"]);
    started.push("llama.cpp");
  }
  return started;
}
// Is the current model in memory? Polled, so the top-left dot turns red when it's unloaded (/unload, an idle timeout, or the server itself).
let modelState = "unknown"; // loaded · unloaded · loading · unknown (the server can't tell)
async function checkLoaded() {
  if (!cfg.model || modelState === "loading") return;
  const m = cfg.model, now = await isLoaded(cfg.provider, m);
  if (modelState === "loading" || m !== cfg.model) return;
  const s = now === null ? "unknown" : now ? "loaded" : "unloaded";
  if (s !== modelState) { modelState = s; render(); }
}
setInterval(checkLoaded, 3000);
// Sending a message to an unloaded model loads it first, so the reply doesn't look stuck.
// The context Moltro asks LM Studio for: 128k, or the model's maximum if that's smaller. If that load fails (not enough memory), 32k.
const lmsCtx = () => cfg.provider === "lmstudio" ? Math.min(131072, agent.modelInfo?.ctx || Infinity) : undefined;
const loadIn = async (p, m) => { try { await loadModel(p, m, lmsCtx()); } catch (err) { if (p !== "lmstudio" || lmsCtx() <= 32768) throw err; await loadModel(p, m, 32768); } };
// The "Loading model" bar. None of the servers report load progress over their APIs, so it's timed against how long this model
// took last time (a "load" row in stats.jsonl). ponytail: an estimate; LM Studio's SDK websocket has a real %, if that's ever worth it.
const lastLoad = (p, m) => { try { return fs.readFileSync(STATS_FILE, "utf8").split("\n").filter(l => l.includes('"k":"load"')).map(l => JSON.parse(l)).findLast(r => r.provider === p && r.model === m)?.ms || 0; } catch { return 0; } };
const load = async (p, m) => {
  if (await isLoaded(p, m)) return loadIn(p, m); // already in: no bar, and no 0-second time to throw off the next estimate (Ollama: renews keep_alive)
  agent.loading = { model: m, t0: Date.now(), expect: lastLoad(p, m), pct: 0 }; render();
  try { await loadIn(p, m); agent.record({ k: "load", provider: p, model: m, ms: Date.now() - agent.loading.t0 }); }
  finally { agent.loading = null; render(); }
};
agent.ensureLoaded = async force => {
  // not checked yet (a message sent right after start): ask, so LM Studio doesn't load it on its own with a tiny context
  if (modelState === "unknown" && await isLoaded(cfg.provider, cfg.model) === false) modelState = "unloaded";
  if (modelState !== "unloaded" && !(force && modelState !== "loading")) return;
  modelState = "loading"; const e = popup(`Loading ${cfg.model} into memory…`, "tan"); render();
  const t0 = Date.now();
  try { await load(cfg.provider, cfg.model); e.text = `Loaded ${cfg.model} (${secs(Date.now() - t0)}).`; }
  catch (err) { e.text = `Couldn't load ${cfg.model} up front (${err.message}); asking the server anyway.`; e.color = "red"; }
  modelState = "unknown"; checkLoaded(); render();
};
// Load the current Ollama model into memory now, so the first answer doesn't wait for it. LM Studio loads on first use,
// unless all is set (opening a saved chat): then whichever model it used is loaded right away, LM Studio too.
async function warm(all) {
  modelState = "unknown"; checkLoaded();
  if (!cfg.model || cfg.provider === "llamacpp") return; // llama.cpp loads it with the first message (ensureLoaded)
  if (cfg.provider === "lmstudio") {
    const m = cfg.model, info = async () => { try { return (await (await fetch(PROVIDERS.lmstudio.replace(/\/v1$/, "/api/v0/models"), { signal: AbortSignal.timeout(3000) })).json()).data?.find(x => x.id === m); } catch { return null; } };
    let x = await info();
    if (x?.state !== "loaded" && all && m === cfg.model) { await agent.ensureLoaded(true); x = await info(); }
    // Loaded with a tiny context (LM Studio's default is often 4-8k): Moltro's prompt and tools alone take ~4k, so reload it bigger.
    if (x?.state === "loaded" && x.loaded_context_length < 16384 && lmsCtx() > x.loaded_context_length && m === cfg.model) {
      modelState = "loading"; const e = popup(`${m} is loaded with only ${x.loaded_context_length} tokens of context, too small for Moltro's tools. Reloading it bigger…`, "tan"); render();
      try { await unloadModel("lmstudio", m); await load("lmstudio", m); x = await info(); e.text = `Reloaded ${m} with ${x?.loaded_context_length || lmsCtx()} tokens of context.`; }
      catch (err) { e.text = `Couldn't reload ${m} with a bigger context (${err.message}). In LM Studio, load it with a context length of 16k or more.`; e.color = "red"; }
      modelState = "unknown"; checkLoaded();
    }
    if (x?.loaded_context_length) { agent.window = x.loaded_context_length; setLean(); render(); } // the context it was loaded with
    return;
  }
  modelState = "loading"; render();
  try {
    await load("ollama", cfg.model);
    // the context Ollama actually gave the model (often smaller than its maximum); the gauge and auto-compact use this
    const ps = await (await fetch(PROVIDERS.ollama.replace("/v1", "/api/ps"), { signal: AbortSignal.timeout(3000) })).json();
    const ctx = ps.models?.find(m => m.name === cfg.model || m.model === cfg.model)?.context_length;
    if (ctx) { agent.window = ctx; setLean(); render(); }
  } catch {}
  modelState = "unknown"; checkLoaded();
}

/* ---------------- MCP servers ---------------- */
// First run: set up ~/.moltro/mcp.json with Blender (the same command Claude Code uses for it).
if (!fs.existsSync(MCP_CONFIG)) {
  const uvx = [path.join(os.homedir(), ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin", ...(process.env.PATH || "").split(":")].map(d => path.join(d, "uvx")).find(p => fs.existsSync(p)) || "";
  fs.mkdirSync(path.dirname(MCP_CONFIG), { recursive: true });
  fs.writeFileSync(MCP_CONFIG, JSON.stringify({ mcpServers: uvx ? { blender: { command: uvx, args: ["blender-mcp"], env: { DISABLE_TELEMETRY: "true" } } } : {} }, null, 2));
}
let mcpReady = () => {}; // becomes the status-line refresh once startup has drawn it
function startMcp() {
  agent.mcp = Object.entries(loadMcpConfig()).filter(([, spec]) => !spec.disabled).map(([name, spec]) => new McpServer(name, spec));
  for (const m of agent.mcp) m.start().then(() => { agent.refreshPrompt(); mcpReady(); render(); });
}
function stopMcp() { for (const m of agent.mcp) m.stop(); agent.mcp = []; agent.refreshPrompt(); }
startMcp();

/* ---------------- start / stop ---------------- */
function restore() { out.write(`${E}?1006l${E}?1003l${E}?1002l${E}?1000l${E}?2004l${E}?25h${E}?1049l`); try { inp.setRawMode(false); } catch {} }
// Leaving: a big MOLTRO, then why it ended, and the error if something broke. Printed after the full-screen view is gone, so it
// stays in the terminal's history.
const LETTERS = {
  M: ["███╗   ███╗", "████╗ ████║", "██╔████╔██║", "██║╚██╔╝██║", "██║ ╚═╝ ██║", "╚═╝     ╚═╝"],
  O: [" ██████╗ ", "██╔═══██╗", "██║   ██║", "██║   ██║", "╚██████╔╝", " ╚═════╝ "],
  L: ["██╗     ", "██║     ", "██║     ", "██║     ", "███████╗", "╚══════╝"],
  T: ["████████╗", "╚══██╔══╝", "   ██║   ", "   ██║   ", "   ██║   ", "   ╚═╝   "],
  R: ["██████╗ ", "██╔══██╗", "██████╔╝", "██╔══██╗", "██║  ██║", "╚═╝  ╚═╝"],
};
const WHY = { "/exit": "You typed /exit", "ctrl+c": "You pressed ctrl+c", SIGHUP: "The terminal window closed", SIGTERM: "Something asked Moltro to stop (SIGTERM)" };
function goodbye(why, err) {
  const tint = [C.tanL, C.tanL, C.tan, C.tan, C.tanD, C.tanD]; // light at the top to dark at the bottom, the shadow lines dimmer
  const logo = (out.columns || 80) >= 56 ? LETTERS.M.map((_, r) => "  " + [..."MOLTRO"].map(c => LETTERS[c][r]).join("").replace(/█+/g, tint[r]).replace(/[╗╔╝╚═║]+/g, C.mute)) : ["  " + C.b(C.tan("M O L T R O"))];
  console.log(["", ...logo, ""].join("\n"));
  if (!err) return console.log(`  ${C.grn("✓")} ${C.w(WHY[why] || why)}${C.dim(" · no errors")}\n  ${C.dim(`Moltro filed everything away. Worked ${secs(agent.workedNow())} this session.`)}\n`);
  console.error(`  ${C.red("✗")} ${C.w("Moltro crashed:")} ${C.red(err?.message || String(err))}`);
  if (err?.stack) console.error(C.mute(err.stack.split("\n").slice(1).join("\n")));
  console.error(`  ${C.dim("The chat is saved up to the last reply · exit code 1")}\n`);
}
function quit(why) {
  agent.abort(); saveSession(); stopMcp(); stopProcesses(); unloadVoice(); restore(); fs.rmSync(tmpDir, { recursive: true, force: true });
  goodbye(why);
  process.exit(0);
}
process.on("uncaughtException", e => { unloadVoice(); restore(); goodbye(null, e); process.exit(1); });
for (const sig of ["SIGHUP", "SIGTERM"]) process.on(sig, quit); // closing the window or a kill: save the chat, stop helpers, restore the terminal

readline.emitKeypressEvents(keys, { escapeCodeTimeout: 50 }); // esc reacts in 50ms instead of 500ms
inp.setRawMode(true);
out.write(`${E}?1049h${E}?25l${E}?2004h${E}?1003h${E}?1006h${E}2J`); // alt screen, no cursor, bracketed paste, mouse (wheel, drag to select, hover)
out.on("resize", () => { out.write(`${E}2J`); prev = []; render(); });
agent.onChange = render;

setInterval(() => {
  const now = Date.now();
  if (tickMascot(now) || agent.busy || agent.loading || now - lastDraw >= 100) render(); // 20 frames a second while working, 10 while the wave just drifts
}, 50);
setInterval(maybeRename, 1000); // a waiting /rename also runs after /compact, /handoff and other busy stretches
setInterval(() => { if (agent.busy && agent.tps > 0) { speed.push(agent.tps); if (speed.length > 12) speed.shift(); } }, 1000);

// Everything Moltro uses gets started if it isn't running, in the background, so you can type right away.
loadVoice(render).catch(e => note(`Voice input is off: ${e.message}`, "red")); // hold space to talk
const status = popup("Getting ready…");
status.startup = true; // not saved with the session
const setStatus = (t, color = "dim") => { status.text = t; status.color = color; render(); };
const started = await startServices();
if (started.length) setStatus(`Starting ${started.join(", ")} in the background…`);
if (started.includes("Ollama")) await waitUp(PROVIDERS.ollama + "/models", 25);
if (started.includes("llama.cpp")) await waitUp(PROVIDERS.llamacpp + "/models", 10);
if (started.includes("LM Studio")) { for (let i = 0; i < 15 && !(await findLmStudio()); i++) await new Promise(r => setTimeout(r, 1000)); }
models = await listModels();
const saved = models.find(m => m.id === cfg.model && m.provider === cfg.provider);
if (!saved && models.length) { Object.assign(cfg, { model: (models.find(m => m.tools !== false) || models[0]).id, provider: (models.find(m => m.tools !== false) || models[0]).provider }); saveConfig(cfg); }
syncCaps();
agent.studio = await studioKinds(); agent.refreshPrompt();
const ready = () => setStatus(`Ready${cfg.model ? ` · ${cfg.model}${loaded ? " loaded" : " loading…"}` : ""}${agent.studio?.length ? " · media tools ✓" : studioStarting ? " · media tools starting…" : ""}${agent.mcp.map(m => ` · ${m.name} ${m.status === "ready" ? "✓" : m.status === "error" ? "✗" : "…"}`).join("")}.  / commands · ! shell · /help`, "w");
let loaded = false, studioStarting = started.includes("ComfyUI + Studio");
mcpReady = ready;
if (!models.length) setStatus("No models found. Start Ollama (port 11434) or LM Studio's server (port 1234 or 1235), then type /model.", "red");
else { ready(); warm().then(() => { loaded = true; ready(); }); }
const hf = process.argv[process.argv.indexOf("--handoff") + 1]; // opened by /handoff in another window
if (process.argv.includes("--handoff") && hf) try {
  const h = JSON.parse(fs.readFileSync(hf, "utf8")); fs.rmSync(hf, { force: true });
  input = h.draft; cursor = input.length;
  if (h.send && models.length) submit(); else note("Fresh chat from /handoff. Edit the hand-off if you like, then press ⏎ to send.", "tan");
} catch {}
if (studioStarting) waitUp(STUDIO + "/api/tools", 240).then(async ok => { studioStarting = false; if (ok) { agent.studio = await studioKinds(); agent.refreshPrompt(); } ready(); });
render();
