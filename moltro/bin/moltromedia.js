#!/usr/bin/env node
// moltromedia: a full-screen media studio in the terminal. Images, speech, sound effects, music, video and 3D, made by the
// user's own local generators through Studio (Mission Control, http://127.0.0.1:4500). A sidebar of tools with Moltro on
// top, a feed of what you've made, one input. No dependencies.
import readline from "node:readline";
import { PassThrough } from "node:stream";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile, execFileSync, spawn } from "node:child_process";
import { E, rgb, fg, strip, width, fit, wrap, clip, secs, thumbLines, clipboardImageRaw } from "../tui.js";
import { MASCOT, MASCOT_CELLS } from "../sprites.js";
import { listModels, findLmStudio, PROVIDERS, splitThink, STUDIO } from "../agent.js";
import { STUDIO_TOOLS, LENGTHS, VIDEO_SIZES, videoSizeText, imageModel, SHAPES, CUSTOM_SIZES, parseSize, sizeOf, SAMPLERS, samplerName, submitJob, writePrompt, writeSong, openPath, revealPath, playAudio, stopAudio } from "../media.js";

const out = process.stdout, inp = process.stdin;
if (!out.isTTY || !inp.isTTY) { console.error("moltromedia needs an interactive terminal."); process.exit(1); }

/* ---------------- look ---------------- */
// One deep ink-plum background, a darker sidebar, and a color per tool: the selected tool tints the whole screen.
const T = { bg: "#15121f", side: "#0e0c16", card: "#1d192c", cardHi: "#25203a", line: "#2e2845", text: "#ece8f7", dim: "#9089ad", mute: "#575073", ok: "#7ee0a0", bad: "#ff7b7b" };
const bgOf = h => `${E}48;2;${rgb(h)}m`;
const c = Object.fromEntries(Object.entries(T).map(([k, v]) => [k, fg(v)]));
const b = s => `${E}1m${s}${E}22m`, it = s => `${E}3m${s}${E}23m`;
// a segment of a row on its own background: every reset inside it (fit() ends with one, sprites use 49m) goes back to it
const paint = (s, w, bgHex) => { const bg = bgOf(bgHex); return bg + fit(s, w).replace(/\x1b\[0m/g, `${E}0m${bg}`).replace(/\x1b\[49m/g, bg); };
// a model's name as people say it: no hf.co/publisher/ prefix, no -GGUF / quant tag ("Huihui-gemma-4-26B-A4B-it-abliterated")
const short = id => clip(String(id || "").replace(/^hf\.co\/[^/]+\//, "").replace(/^[^/]+\//, "").replace(/(-i1)?-GGUF.*$|:[\w.-]*Q\d[\w.-]*$/i, ""), 30);
const mix = (a, b2, t) => "#" + [0, 2, 4].map(i => Math.round(parseInt(a.slice(1 + i, 3 + i), 16) * (1 - t) + parseInt(b2.slice(1 + i, 3 + i), 16) * t).toString(16).padStart(2, "0")).join("");

/* ---------------- state ---------------- */
const CFG_FILE = path.join(os.homedir(), ".moltro/media.json");
const cfg = (() => { try { return JSON.parse(fs.readFileSync(CFG_FILE, "utf8")); } catch { return {}; } })();
cfg.tool ??= "image"; cfg.mode ??= {}; cfg.settings ??= {}; cfg.models ??= {}; cfg.imageTune ??= {}; cfg.history ??= {};
cfg.seeds ??= { image: cfg.seed || { mode: "random", value: null, pending: null } }; delete cfg.seed; // one seed setting per tool that has seeds
const SEEDED = ["image", "video"], seedOf = id => (cfg.seeds[id] ??= { mode: "random", value: null, pending: null });
if (cfg.models.image && !cfg.models.image.includes(".")) delete cfg.models.image; // an old preset name ("quick"), not a model
const save = () => { try { fs.mkdirSync(path.dirname(CFG_FILE), { recursive: true }); fs.writeFileSync(CFG_FILE, JSON.stringify(cfg, null, 2)); } catch {} };
const tool = () => STUDIO_TOOLS.find(t => t.id === cfg.tool) || STUDIO_TOOLS[0];
const set = (t = tool()) => { const s = (cfg.settings[t.id] ??= Object.fromEntries(t.fields.map(f => [f.key, f.def]))); for (const [k, v] of Object.entries(t.hidden || {})) s[k] ??= v; return s; };
const modeOf = (t = tool()) => (t.modes ? cfg.mode[t.id] ?? "ai" : null);

let installed = null, offline = false;  // which tools Studio has (null until it answers); offline: Studio didn't answer
let jobs = [];                          // everything made this run, newest last
let input = "", cursor = 0, focus = -1; // focus: -1 = the prompt box, -2 = the lyrics box (music), else a field index of the current tool
let lcur = 0;                           // the cursor in the lyrics box
let hist = null;                        // { i, shown } while ↑↓ walks back through this tool's earlier prompts (cfg.history)
let picker = null, slider = null, lastSeed = null, help = null, toast = null, hover = null, scroll = 0, pasting = false;
const hits = [];                        // clickable areas of the last frame: { y, x0, x1, go, key }

/* ---------------- Moltro, top left ---------------- */
const SPR = process.env.TERM_PROGRAM === "claude-desktop" ? MASCOT_CELLS : MASCOT;
const SEQ = { idle: { frames: SPR.idle.frames, loop: 0 }, thinking: { frames: [...SPR.thinking.intro, ...SPR.thinking.frames], loop: SPR.thinking.intro.length },
  done: { frames: [...SPR.done.intro, ...SPR.done.frames], loop: SPR.done.intro.length, max: 3200 }, error: { frames: SPR.error.frames, loop: null, max: 4600 } };
let M = { name: "idle", i: 0, start: Date.now(), next: Date.now() };
const mascot = name => { if (M.name === name) return; M = { name, i: 0, start: Date.now(), next: Date.now() + SEQ[name].frames[0][1] }; render(); };
const busy = () => jobs.some(j => j.state === "running" || j.state === "writing");
setInterval(() => {
  const s = SEQ[M.name], now = Date.now();
  if (s.max && now - M.start > s.max) return mascot(busy() ? "thinking" : "idle");
  if (now < M.next) return;
  if (M.i + 1 < s.frames.length) M.i++; else if (s.loop != null) M.i = s.loop; else return;
  M.next = now + s.frames[M.i][1]; render();
}, 60).unref();

/* ---------------- frame ---------------- */
let SW = 30; // sidebar width: under 100 columns it shrinks to a strip of icons (set in draw)
let timer = null, prev = [];
function render() { if (!timer) timer = setTimeout(() => { timer = null; draw(); }, 16); }

function sidebar(H) {
  const L = [], t = tool();
  // Moltro, centered, then the wordmark in the tool's color
  // short windows: Moltro steps aside below 38 rows, and the buttons lose their top padding below 26
  const frame = SEQ[M.name].frames[M.i][0], roomy = H >= 26, rail = SW < 30;
  L.push("");
  if (H >= 38 && !rail) for (const l of frame) L.push(" ".repeat(Math.floor((SW - 24) / 2)) + l);
  if (!rail) L.push("", "  " + b(c.text("moltro")) + fg(t.color)(b(" media")), "  " + c.mute("make things, locally"), "");
  // the tool buttons: the selected one is filled with its color
  for (const x of STUDIO_TOOLS) {
    const rows = roomy ? 3 : 2, sel = x.id === t.id, off = installed && !installed[x.studio], y = L.length, hov = hover && hover[0] >= y && hover[0] < y + rows && hover[1] < SW;
    const fill = sel ? x.color : hov && !off ? T.cardHi : T.side, ink = sel ? fg("#16121f") : off ? c.mute : fg(x.color);
    const top = rail ? "  " + ink(x.icon) : " " + ink(x.icon) + "  " + (sel ? b(fg("#16121f")(x.name)) : off ? c.mute(x.name) : c.text(x.name));
    const sub = rail ? "" : "    " + (sel ? fg(mix(x.color, "#16121f", 0.55))(x.sub) : off ? c.mute("not installed") : c.mute(x.sub));
    if (roomy) L.push({ fill, s: "" });
    L.push({ fill, s: top }, { fill, s: sub });
    hits.push({ y, h: rows, x0: 0, x1: SW, go: () => pickTool(x.id) });
  }
  // what's running, any tool
  const run = jobs.filter(j => j.state === "running" || j.state === "writing");
  if (run.length) {
    L.push("", rail ? "" : "  " + c.dim(b("working")));
    for (const j of run.slice(-4)) {
      const tt = STUDIO_TOOLS.find(x => x.id === j.tool), p = j.p ?? 0, bw = SW - 12;
      if (rail) { L.push(" " + fg(tt.color)(tt.icon) + c.dim(j.state === "writing" ? " ✍" : String(Math.round(p * 100)).padStart(3))); continue; }
      L.push("  " + fg(tt.color)(tt.icon) + " " + fg(tt.color)("━".repeat(Math.round(p * bw))) + c.line("─".repeat(bw - Math.round(p * bw))) + " " + c.dim(j.state === "writing" ? " ✍" : String(Math.round(p * 100)).padStart(3) + "%"));
    }
  }
  while (L.length < H - 2) L.push("");
  L.length = H - 2;
  L.push(rail ? "" : "  " + c.mute("/help · ctrl+c quit"), "");
  return L.map(l => (typeof l === "string" ? { fill: T.side, s: l } : l));
}

// The header: the tool's name, its model, and the prompt mode, as chips.
function header(W) {
  const t = tool(), chip = (label, value, go, color = T.dim) => { const s = c.mute(label + " ") + fg(color)(value); return { s, go }; };
  const chips = [t.model ? chip("model", modelName(t), () => command("/model"), t.color) : chip("engine", t.engine, null)]; // one engine: nothing to pick
  if (t.modes) chips.push(chip("prompt writer", modeOf(t) === "ai" ? (cfg.promptModel ? short(cfg.promptModel.id) : "auto") : "off · force prompt", () => command("/prompt-writer")));
  return { title: fg(t.color)(b(t.name.toUpperCase().split("").join(" "))), chips };
}

function draw() {
  const W = out.columns || 100, H = out.rows || 30; SW = W < 100 ? 6 : 30;
  const MW = W - SW, pad = 3, IW = MW - pad * 2;
  hits.length = 0;
  const side = sidebar(H), t = tool(), main = [];
  // header
  const hd = header(IW);
  main.push("", hd.title);
  let x = SW + pad, chipLine = "";
  for (const ch of hd.chips) { const w = width(strip(ch.s)) + 2; chipLine += fg(T.line)("▕") + ch.s + fg(T.line)("▏") + " "; if (ch.go) hits.push({ y: 2, h: 1, x0: x, x1: x + w, go: ch.go }); x += w + 1; }
  // Studio offline: said once, in red, until it answers (checkStudio tries again every few seconds)
  main.push(chipLine, offline ? c.bad(clip("● Studio isn't running: start it in Mission Control (this clears on its own).", IW)) : "");
  // the tool's settings, as a row of fields (click or tab to focus; ←→ to change)
  const fl = fieldLines(t, IW); main.push(...fl, "");
  // the input box at the bottom, the feed fills the middle
  const ib = inputBox(t, IW), box = ib.lines, foot = footer(t, IW);
  if (foot.area) hits.push({ y: H - 1 - foot.length, h: 1, x0: SW + pad + foot.area.x0, x1: SW + pad + foot.area.x1, go: toggleMode });
  for (const a of ib.areas) hits.push({ y: H - box.length - foot.length - 1 + a.dy, h: a.h, x0: SW + pad + a.x0, x1: SW + pad + a.x1, key: a.key, go: a.go || (() => { if (a.focus === -2 && focus !== -2) lcur = (set().lyrics || "").length; focus = a.focus; render(); }) });
  const feedH = Math.max(3, H - main.length - box.length - foot.length - 1);
  feedTop = main.length;
  let feed = help ? helpLines(IW, feedH) : feedLines(t, IW, feedH);
  if (help) { help.scroll = Math.max(0, Math.min(help.scroll, feed.length - feedH)); feed = feed.slice(help.scroll); } // ↑↓ scrolls it
  const over = help ? [] : slider ? sliderLines(IW, feedH) : picker ? pickerLines(IW, feedH) : paletteLines(IW, feedH); // { s, go }: the menu, bottom-anchored
  if (over.length) {
    const at = feedH - over.length;
    while (feed.length < feedH) feed.push("");
    for (let i = hits.length - 1; i >= 0; i--) if (hits[i].feed && hits[i].line >= at) hits.splice(i, 1); // what the menu covers can't be clicked
    feed = [...feed.slice(-feedH).slice(0, Math.max(0, at)), ...over.slice(-feedH).map((o, i) => { if (o.go) hits.push({ feed: true, line: Math.max(0, at) + i, x0: SW + 3, x1: SW + 3 + IW, go: o.go }); return o.s; })];
  }
  main.push(...feed.slice(0, feedH)); while (main.length < H - box.length - foot.length - 1) main.push("");
  main.push(...box, ...foot, "");
  const frame = [];
  for (let y = 0; y < H; y++) {
    const s = side[y] || { fill: T.side, s: "" };
    frame.push(paint(s.s, SW, s.fill) + paint(" ".repeat(pad) + (main[y] || ""), MW, T.bg));
  }
  let buf = "";
  frame.forEach((row, i) => { if (prev[i] !== row) buf += `${E}${i + 1};1H` + row; });
  prev = frame;
  if (buf) out.write(`${E}?2026h${buf}${E}0m${E}?2026l`);
}

/* ---------------- fields ---------------- */
// Each tool's settings sit under the header as chips: label, then the value. The focused one is boxed in the tool's color.
// Image settings that live outside settings (each model keeps its own steps and guidance; the seed has its own store).
const live = t => (t.id === "image" ? { steps: stepsNow(), cfg: cfgNow(), sampler: tune().sampler ?? imageModel(curModel()).sampler, seed: seedOf("image") } : t.id === "video" ? { seed: seedOf("video") } : {});
const fieldOff = (t, f) => !!f.off?.(cfg.models[t.id] ?? t.model?.def); // e.g. video's Sound with a silent model
function fieldLines(t, W) {
  const s = { ...set(t), ...live(t) }, L = [];
  let line = "", lx = SW + 3, y = 4;
  t.fields.forEach((f, i) => {
    if (f.box || f.hidden) return; // a box at the bottom (3D's Picture), or set only by a command (video's /length, /size)
    const v = s[f.key], foc = focus === i, label = c.mute(f.label + " ");
    let val = fieldOff(t, f) ? c.mute(f.offNote) : f.type === "cmd" ? c.text(f.show ? f.show(v, s) : String(v)) : f.type === "toggle" ? (v ? fg(t.color)("● on") : c.dim("○ off")) : f.type === "path" ? (v ? c.text(clip(path.basename(String(v)), 22)) : c.mute(f.empty || "none"))
      : f.type === "text" ? (v ? c.text(clip(String(v).replace(/\s+/g, " "), 24)) : c.mute(f.empty || "none")) : c.text(f.show ? f.show(v) : String(v));
    if (foc && (f.type === "path" || f.type === "text")) val = c.text(clip(String(v ?? ""), 30)) + fg(t.color)("▏");
    const cell = (foc ? fg(t.color)("[") : " ") + label + val + (foc ? fg(t.color)("]") : " ");
    const w = width(strip(cell));
    if (width(strip(line)) + w + 2 > W && line) { L.push(line); line = ""; lx = SW + 3; y++; }
    hits.push({ y, h: 1, x0: lx, x1: lx + w, go: () => { if (f.type === "cmd") { focus = -1; return command(f.cmd); } focus = i; if (f.type === "choice" || f.type === "toggle") change(f, 1); render(); } });
    line += cell + "  "; lx += w + 2;
  });
  if (line) L.push(line);
  if (focus >= 0) { const f = t.fields[focus]; L.push(c.mute(fieldOff(t, f) ? "  tab next · esc back" : f.type === "path" ? `  type or drag in a file path${f.image ? " · ctrl+v pastes a picture" : ""} · ⏎ done · esc ${f.image && set(t)[f.key] ? "clears it" : "back"}` : f.type === "text" ? "  type · ⏎ done · esc back" : f.type === "cmd" ? `  ⏎ opens ${f.cmd} · tab next · esc back` : "  ←→ change · tab next · esc back") + (f.help ? c.mute(" · ") + c.dim(f.help) : "")); }
  return L;
}
function change(f, d) {
  if (fieldOff(tool(), f)) return note(`${f.label} ${f.offNote}: pick one with /model.`, c.bad);
  const s = set(), v = s[f.key];
  if (f.type === "toggle") s[f.key] = !v;
  else if (f.type === "choice") { const o = f.options(), i = o.indexOf(v); s[f.key] = o[(Math.max(0, i) + d + o.length) % o.length]; }
  save(); render();
}

/* ---------------- the feed: what you've made with this tool ---------------- */
function feedLines(t, W, H) {
  const mine = jobs.filter(j => j.tool === t.id), L = [];
  if (!mine.length) {
    const empty = t.lyrics && set(t).instrumental ? "What kind of music? Instrumental is on, so there's no singing." : t.empty;
    const say = [[c.dim, empty], [null, ""],
      [c.mute, t.noPrompt ? "Add a picture below, then press ⏎ (or Generate). The model shows up here." : "Type it in the box below and press ⏎. What you make shows up here."],
      [c.mute, "tab: settings  ·  /: every command"]];
    if (t.modes) say.push([null, ""], [c.mute, "AI prompt: a local LLM turns your idea into a full prompt first. Force prompt: sent exactly as typed. Switch with ⇧⇥ or click it below."]);
    if (t.id === "image") say.push([c.mute, "Need more control? /comfy opens ComfyUI."]);
    const lines = say.flatMap(([col, txt]) => (txt ? wrap(txt, Math.min(W - 4, 76)).map(l => col(l)) : [""]));
    return [...Array(Math.max(0, Math.floor((H - lines.length) / 2) - 2)).fill(""), ...lines.map(l => " ".repeat(Math.max(0, Math.floor((W - width(strip(l))) / 2))) + l)];
  }
  const mark = [];
  for (const j of mine) { const base = L.length, hs = []; L.push(...card(j, t, W, hs)); for (const h of hs) mark.push({ ...h, line: h.line + base }); }
  scroll = Math.min(scroll, Math.max(0, L.length - H));
  const top = Math.max(0, L.length - H - scroll);
  for (const h of mark) if (h.line >= top && h.line < top + H) hits.push({ ...h, feed: true, line: h.line - top });
  return L.slice(top, top + H);
}
// One job as a card: the prompt, what the writer made of it, progress, then the result (a picture, or play / open).
function card(j, t, W, hs) {
  const bar = fg(t.color)("▌"), L = [], cw2 = W - 3;
  const when = new Date(j.t0).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  const head = c.text(clip(j.idea ? `“${j.idea.replace(/\s+/g, " ")}”` : j.label, cw2 - 10));
  L.push(bar + " " + head + " ".repeat(Math.max(1, cw2 - width(strip(head)) - when.length)) + c.mute(when));
  if (j.written) wrap(j.written, cw2 - 4).slice(0, 4).forEach((l, i) => L.push(bar + "   " + (i ? "  " : c.mute("✍ ")) + it(c.dim(l))));
  if (j.lyrics) { // the lyrics the prompt writer wrote: the first few lines, and a button to take them into the lyrics box
    const ls = j.lyrics.split("\n").filter(l => l.trim() && !/^\s*\[.*\]\s*$/.test(l)), show = ls.slice(0, 4);
    show.forEach((l, i) => L.push(bar + "   " + (i ? "  " : c.mute("♪ ")) + it(c.dim(clip(l, cw2 - 6)))));
    const more = ls.length > show.length ? `… ${ls.length - show.length} more lines · ` : "", eb = button("✎  Edit lyrics", T.cardHi, T.text, hoverKey === j.t0 + ":lyrics");
    L.push(bar + "     " + c.mute(more + `by ${j.writer}  `) + eb);
    const x0 = SW + 3 + 5 + width(more + `by ${j.writer}  `);
    hs.push({ line: L.length - 1, x0, x1: x0 + width(strip(eb)), key: j.t0 + ":lyrics", go: () => { const s0 = set(); s0.lyrics = j.lyrics; s0.instrumental = false; save(); focus = -2; lcur = 0; note("The lyrics are in the box: change what you like, then ⏎ in the Song box.", fg(t.color)); } });
  }
  for (const d of j.details || []) L.push(bar + "   " + c.mute(d));
  if (j.state === "writing") L.push(bar + "   " + fg(t.color)("✍ ") + c.dim(`${j.writer} is writing the ${j.writing || "prompt"}… ${secs(Date.now() - j.t0)}`));
  else if (j.state === "running") {
    const bw = Math.min(30, cw2 - 30), p = j.p ?? 0, f = Math.round(p * bw);
    const s = bar + "   " + fg(t.color)("━".repeat(f)) + c.line("─".repeat(bw - f)) + " " + c.text(j.p != null ? `${Math.round(p * 100)}%` : "…") + c.dim(clip(` ${j.stage || "starting"} · ${secs(Date.now() - (j.t1 || j.t0))}`, Math.max(8, cw2 - bw - 17))); // room left for ✕ cancel
    L.push(s + "  " + c.mute("✕ cancel"));
    hs.push({ line: L.length - 1, x0: SW + 3 + width(strip(s)) + 2, x1: SW + 3 + width(strip(s)) + 10, go: () => j.cancel?.() });
  } else if (j.state === "error") wrap(j.error, cw2 - 6).slice(0, 3).forEach((l, i) => L.push(bar + "   " + (i ? "  " : c.bad("✗ ")) + c.dim(l)));
  else if (j.state === "cancelled") L.push(bar + "   " + c.mute("cancelled"));
  else if (j.state === "done") {
    for (const f of j.files) {
      if (f.type === "image" && fs.existsSync(f.path)) { f.thumb ??= thumbLines(f.path, Math.min(56, cw2 - 4), 16, SPR === MASCOT) || []; f.thumb.forEach(l => L.push(bar + "   " + l)); }
      L.push(bar + "   " + c.ok("✓ ") + c.text(clip(f.name, cw2 - 30)) + c.dim(f.seconds ? ` · ${Math.round(f.seconds)}s` : "") + c.dim(` · made in ${secs(j.t2 - j.t1)}`));
      // two buttons on their own row: the main action filled with the tool's color, Finder a quieter dark one; both light up on hover
      const verb = f.type === "audio" ? (f.playing ? "■  Stop" : "▶  Play") : f.type === "video" ? "▶  Watch" : f.type === "3d" ? "◆  Open" : "↗  Open", id = `${j.t0}:${f.name}`;
      const b1 = button(verb, t.color, "#16121f", hoverKey === id + ":open"), b2 = button("⌕  Show in Finder", T.cardHi, T.text, hoverKey === id + ":finder");
      const b3 = (f.type === "image" || f.type === "video") && j.seed != null ? button(`#  Use seed ${j.seed}`, T.cardHi, T.text, hoverKey === id + ":seed") : ""; // the seed it used; a click fixes it
      L.push(bar + "   " + b1 + "  " + b2 + (b3 ? "  " + b3 : ""));
      const x0 = SW + 3 + 4, w1 = width(strip(b1)), w2 = width(strip(b2));
      hs.push({ line: L.length - 1, x0, x1: x0 + w1, key: id + ":open", go: () => (f.type === "audio" ? toggleAudio(f) : openPath(f.path)) });
      hs.push({ line: L.length - 1, x0: x0 + w1 + 2, x1: x0 + w1 + 2 + w2, key: id + ":finder", go: () => revealPath(f.path) });
      if (b3) hs.push({ line: L.length - 1, x0: x0 + w1 + w2 + 4, x1: x0 + w1 + w2 + 4 + width(strip(b3)), key: id + ":seed", go: () => useSeed(t.id, j.seed) });
    }
  }
  L.push("");
  return L;
}
// A button: a filled pill (half-block caps make the rounded ends), a little brighter while the mouse is on it.
function button(label, fill, ink, hot) {
  const f2 = hot ? mix(fill, "#ffffff", 0.18) : fill;
  return fg(f2)("▐") + bgOf(f2) + fg(ink)(b(" " + label + " ")) + `${E}49m` + fg(f2)("▌");
}
let hoverKey = null; // the button under the mouse
function useSeed(id, v) { Object.assign(seedOf(id), { mode: "fixed", value: v, pending: null }); save(); note(`Seed fixed at ${v}: the same prompt makes the same ${id === "video" ? "clip" : "picture"}, so you can change one word at a time. /seed goes back to random.`, fg(tool().color), 7000); }
function toggleAudio(f) {
  if (f.playing) { stopAudio(); f.playing = false; return render(); }
  for (const j of jobs) for (const g of j.files || []) g.playing = false;
  f.playing = true; playAudio(f.path, () => { f.playing = false; render(); }); render();
}

/* ---------------- input box and footer ---------------- */
// The text wrapped to the box: rows of { i (index in text), ch }, a row per line or overflow.
function boxRows(text, iw) {
  const rows = [[]];
  for (let i = 0, used = 0; i <= text.length;) {
    const ch = i < text.length ? String.fromCodePoint(text.codePointAt(i)) : " ";
    if (ch === "\n") { rows[rows.length - 1].push({ i, ch: " " }); rows.push([]); used = 0; i++; continue; }
    if (used + width(ch) > iw) { rows.push([]); used = 0; }
    rows[rows.length - 1].push({ i, ch }); used += width(ch); i += ch.length;
  }
  return rows;
}
// A rounded box of text: o.title in the top edge, o.note in the bottom one, n rows (scrolled to keep the cursor in view).
function textBox(o) {
  const iw = o.w - 4, rows = boxRows(o.text, iw), n = o.n ?? Math.min(6, rows.length), edge = fg(o.active ? o.color : T.line);
  const at = Math.max(0, rows.findIndex(r => r.some(x => x.i === o.cur))), first = o.active ? Math.max(0, Math.min(at - (n >> 1), rows.length - n)) : 0;
  const ph = [].concat(o.ph), lead = o.lead ?? "";
  const lines = Array.from({ length: n }, (_, k) => {
    const r = rows[first + k];
    const body = !o.text ? (k === 0 && o.active ? `${E}7m${E}27m` : "") + (o.dimText ? c.dim : c.mute)(ph[k] || "") : !r ? "" : r.map(x => (o.active && x.i === o.cur ? `${E}7m${x.ch}${E}27m` : c.text(x.ch))).join("");
    return edge("│ ") + fit((lead && k + first === 0 ? fg(o.color)(lead) : " ".repeat(width(lead))) + body, iw) + edge(" │");
  });
  const top = o.title ? edge("╭─ ") + (o.active ? fg(o.color)(b(o.title)) : c.dim(o.title)) + edge(" " + "─".repeat(Math.max(0, o.w - 5 - width(o.title))) + "╮") : edge("╭" + "─".repeat(o.w - 2) + "╮");
  const bot = o.note ? edge("╰" + "─".repeat(Math.max(1, o.w - 5 - width(strip(o.note)))) + " ") + o.note + edge(" ─╯") : edge("╰" + "─".repeat(o.w - 2) + "╯");
  return [top, ...lines, bot];
}
// The prompt box, and for music the lyrics box beside it (or above it on a narrow screen). Returns the lines and where each
// box is (rows from the top, columns from the left), so a click focuses it.
// Picture settings (f.box) are boxes too: 3D's Picture instead of the prompt, video's Start and End frames side by side above it.
function inputBox(t, W) {
  const pfs = t.fields.filter(f => f.box);
  if (!pfs.length) return promptBoxes(t, W);
  if (t.noPrompt) return pictureBox(t, pfs[0], W);
  const bw = Math.floor((W - (pfs.length - 1)) / pfs.length), bs = pfs.map(f => picBox(t, f, bw, 5, "or ctrl+v pastes one")), n = Math.max(4, ...bs.map(B => B.rows.length));
  const fr = bs.map((B, i) => boxFrame(t, pfs[i].label, hoverKey === "box:" + pfs[i].key, B.rows, n, bw)), rest = promptBoxes(t, W);
  const areas = bs.flatMap((B, i) => { const x = i * (bw + 1); return [...(B.rm ? [{ ...B.rm, x0: x + B.rm.x0, x1: x + B.rm.x1 }] : []), { dy: 0, h: n + 2, x0: x, x1: x + bw, key: "box:" + pfs[i].key, go: () => choosePicture(pfs[i]) }]; });
  return { lines: [...fr[0].map((l, k) => fr.map(F => F[k]).join(" ")), ...rest.lines], areas: [...areas, ...rest.areas.map(a => ({ ...a, dy: a.dy + n + 2 }))] };
}
function promptBoxes(t, W) {
  const open = !picker && !help && !slider, pActive = focus === -1 && open;
  const prompt = (w, n) => textBox({ text: input, cur: cursor, ph: t.placeholder, w, n, active: pActive, color: t.color, lead: "❯ ", title: t.lyrics ? "Song" : null });
  if (!t.lyrics) { const L = prompt(W); return { lines: L, areas: [{ dy: 0, h: L.length, x0: 0, x1: W, focus: -1 }] }; }
  const s = set(), ly = s.lyrics || "", lActive = focus === -2 && open, side = W >= 84;
  const pw = side ? Math.floor(W * 0.5) : W, lw = side ? W - pw - 1 : W;
  const pn = Math.min(6, boxRows(input, pw - 4).length), ln = Math.min(lActive ? 10 : 6, boxRows(ly, lw - 4).length);
  const who = cfg.promptModel ? short(cfg.promptModel.id) : "your prompt writer";
  const lyrics = n => textBox({ text: s.instrumental && !ly ? "" : ly, cur: lcur, w: lw, n, active: lActive, color: t.color, title: "Lyrics", dimText: s.instrumental,
    ph: s.instrumental ? ["♪ Instrumental: no singing.", "Type here, or /instrumental, to sing again."] : ["Write your lyrics here, or leave it empty", `and ${who} writes them.`, "[Verse 1], [Chorus]… on their own lines."],
    note: c.mute(lActive ? "⏎ new line · esc done" : s.instrumental ? "instrumental" : ly ? `${ly.split("\n").filter(l => l.trim() && !/^\s*\[/.test(l)).length} lines` : `empty → ${who} writes them`) });
  if (side) {
    const n = Math.max(3, pn, ln), P = prompt(pw, n), Ly = lyrics(n);
    return { lines: P.map((l, i) => l + " " + Ly[i]), areas: [{ dy: 0, h: P.length, x0: 0, x1: pw, focus: -1 }, { dy: 0, h: P.length, x0: pw + 1, x1: W, focus: -2 }] };
  }
  const Ly = lyrics(Math.max(lActive ? 3 : 2, ln)), P = prompt(W, Math.max(1, pn));
  return { lines: [...Ly, ...P], areas: [{ dy: 0, h: Ly.length, x0: 0, x1: W, focus: -2 }, { dy: Ly.length, h: P.length, x0: 0, x1: W, focus: -1 }] };
}
// One picture setting's box: the thumbnail and name (with "✕ remove"), or "Click to add…". rm: where ✕ remove is, in the box.
const thumbs = new Map(); // path|cols|rows → thumbnail lines, made once
function picBox(t, f, w, thumbH, hint) {
  const p = set(t)[f.key], iw = w - 4, mid = s => " ".repeat(Math.max(0, (iw - width(strip(s))) >> 1)) + s;
  if (!p) return { p, rows: ["", mid(fg(t.color)("＋  ") + c.text(b("Click to add a picture"))), mid(c.mute(hint)), ""] };
  const k = `${p}|${iw}|${thumbH}`; if (!thumbs.has(k)) thumbs.set(k, (fs.existsSync(p) && thumbLines(p, Math.min(36, iw), thumbH, SPR === MASCOT)) || []);
  const tail = (iw >= 52 ? "  ·  click to change" : "") + "  ·  ", gone = !fs.existsSync(p);
  const nm = (gone ? c.bad("can't find ") : "") + c.text(clip(path.basename(p), Math.max(6, iw - width(tail) - 8 - (gone ? 11 : 0)))) + c.mute(tail) + c.bad("✕ remove"), nw = width(strip(nm));
  const rows = [...thumbs.get(k).map(mid), mid(nm)], x1 = 2 + ((iw - nw) >> 1) + nw;
  return { p, rows, rm: { dy: rows.length, h: 1, x0: x1 - 8, x1, go: () => { set(t)[f.key] = null; save(); note(`${f.label} removed`, fg(t.color)); } } };
}
function boxFrame(t, label, lit, rows, n, w) { // lit: under the mouse (where ctrl+v goes), or being typed in
  const edge = fg(lit ? t.color : T.line), iw = w - 4;
  return [edge("╭─ ") + (lit ? fg(t.color)(b(label)) : c.dim(label)) + edge(" " + "─".repeat(Math.max(0, w - 5 - width(label))) + "╮"),
    ...Array.from({ length: n }, (_, i) => edge("│ ") + fit(rows[i] || "", iw) + edge(" │")), edge("╰" + "─".repeat(w - 2) + "╯")];
}
// 3D: no prompt, just the picture in a box (click it to pick one) and a Generate button. Typing (a / command, a path) shows in the box.
function pictureBox(t, f, W) {
  const B = picBox(t, f, W, 7, "or drag one in · ctrl+v pastes one · one object, plain background");
  if (input) Object.assign(B, { rm: null, rows: [fg(t.color)("❯ ") + c.text(input.slice(0, cursor)) + `${E}7m${input[cursor] || " "}${E}27m` + c.text(input.slice(cursor + 1))] });
  const rm = B.rm, L = boxFrame(t, f.label, input || hoverKey === "box:" + f.key, B.rows, B.rows.length, W);
  const gb = button("◆  Generate  (or press ⏎)", t.color, "#16121f", hoverKey === "3d:gen"), gx = (W - width(strip(gb))) >> 1;
  L.push(" ".repeat(gx) + gb);
  const areas = [...(rm && !input ? [rm] : []), { dy: 0, h: L.length - 1, x0: 0, x1: W, key: "box:" + f.key, go: () => choosePicture(f) },
    { dy: L.length - 1, h: 1, x0: gx, x1: gx + width(strip(gb)), key: "3d:gen", go: () => make() }];
  return { lines: L, areas };
}
// macOS's own file picker (no Apple Events needed: osascript shows it itself)
function choosePicture(f) {
  const p = spawn("osascript", ["-e", `POSIX path of (choose file with prompt "Pick a picture for ${tool().name}" of type {"public.image"})`]);
  let o = ""; p.stdout.on("data", d => (o += d)); p.on("error", () => note("Couldn't open the file picker. Drag the picture in instead.", c.bad));
  p.on("close", code => { const v = o.trim(); if (code === 0 && v) { set()[f.key] = v; save(); note(`${f.label}: ${path.basename(v)}`, fg(tool().color)); } });
}
// The footer: the prompt mode (click it, or ⇧⇥) and the keys; a message takes the whole footer, up to two lines.
// .area: where the mode toggle is, so draw() can make it clickable.
function footer(t, W) {
  if (toast && Date.now() < toast.until) return wrap(toast.text, W - 2).slice(0, 2).map(l => " " + toast.color(l));
  const ai = modeOf(t) === "ai", toggle = t.modes ? (ai ? fg(t.color)("◉ AI prompt") + c.mute("  ○ force prompt") : c.mute("○ AI prompt  ") + fg(t.color)("◉ force prompt")) : "";
  const lefts = t.modes ? [toggle + c.mute("   ⇧⇥"), toggle] : [c.mute(t.id === "speech" ? "the words are spoken exactly as typed" : t.id === "3d" ? "the picture becomes a 3D model" : ""), ""];
  const rights = [`tab settings · / commands · ⏎ ${t.noPrompt ? "generate" : "make"}`, `tab settings · ⏎ ${t.noPrompt ? "generate" : "make"}`, "⏎ make"];
  // the keys stay: the left side shortens first, then the keys
  let left = lefts.at(-1), right = rights.at(-1);
  find: for (const r of rights) for (const l of lefts) if (width(strip(l)) + width(strip(r)) + 4 <= W) { left = l; right = r; break find; }
  const L = [" " + left + " ".repeat(Math.max(2, W - width(strip(left)) - width(strip(right)) - 1)) + right];
  if (t.modes) L.area = { x0: 1, x1: 1 + width(strip(toggle)) };
  return L;
}
const note = (text, color = c.dim, ms = 4000) => { toast = { text, color, until: Date.now() + ms }; setTimeout(render, ms + 50); render(); };

/* ---------------- the / menu, pickers (/model, /prompt-writer) and help: laid out like Moltro's ---------------- */
// [command, what it does, group, the tools it works in (none: all)]. The / menu and /help show the current tool's, by group.
// The tool commands come last: the sidebar already switches tools. (/mode, /cfg and /prompt-model still work, unlisted.)
const COMMANDS = [
  ["/model", "this tool's model", "Make", ["image", "video"]], ["/prompt-writer", "the local LLM that turns your idea into a full prompt (and lyrics)", "Make", ["image", "sound", "music", "video"]],
  ["/length", "how long: a preset, or your own", "Make", ["sound", "music", "video"]],
  ["/lyrics", "write in the lyrics box (empty: the prompt writer writes them)", "Settings", ["music"]], ["/instrumental", "no singing ⇄ a song with words", "Settings", ["music"]],
  ["/size", "shape and size, or type your own", "Settings", ["image"]], ["/size ", "shape and resolution", "Settings", ["video"]],
  ["/sampler", "how each step cleans up the picture: fast or detailed", "Settings", ["image"]],
  ["/steps", "how long a picture works on itself: faster ⇄ more detail", "Settings", ["image"]], ["/guidance", "how closely it follows your prompt (CFG)", "Settings", ["image"]],
  ["/seed", "random or fixed: the same seed and prompt, the same result", "Settings", ["image", "video"]], ["/recommended", "steps, guidance and sampler back to this model's best", "Settings", ["image"]],
  ["/folder", "show this tool's files in Finder", "Files"], ["/comfy", "open ComfyUI, for every image setting there is", "Files", ["image"]], ["/clear", "clear this tool's feed", "Files"],
  ["/image", "pictures, made in ComfyUI", "Tools"], ["/speech", "words spoken in a voice", "Tools"], ["/sound", "sound effects", "Tools"],
  ["/music", "songs, with or without lyrics", "Tools"], ["/video", "clips, from nothing or from frames", "Tools"], ["/3d", "a 3D model from a picture", "Tools"],
  ["/help", "commands and keys", "Info"], ["/exit", "quit", "Info"],
].map(([cm, d, g, only]) => [cm.trim(), d, g, only]);
const cmdsHere = () => COMMANDS.filter(x => !x[3] || x[3].includes(tool().id));
const groupName = g => (g === "Settings" ? tool().name + " settings" : g).toUpperCase();
const KEYS = [["click · ctrl+↑↓", "switch tool"], ["tab · shift+tab", "move through the settings"], ["←→ · ⏎", "change the setting you're on"],
  ["⇧⇥ · click it", "AI prompt ⇄ force prompt"], ["⏎", "make it"], ["⌥⏎", "new line in the prompt box"], ["click · tab · /lyrics", "the lyrics box (music): ⏎ new line, esc done"], ["drag a file in", "a picture or voice clip goes to its setting"],
  ["↑↓ (box empty)", "your earlier prompts for this tool"], ["wheel", "scroll the feed"], ["click a card's buttons", "play, watch, open, reuse its seed, or ✕ cancel"], ["ctrl+c", "quit (twice while something's being made)"]];
const CMD_W = 16;
let palIdx = 0;
// The / menu is open while the box holds a lone partial command; an exact match comes first, so /model ⏎ runs /model.
const palHits = () => (input.startsWith("/") && !input.includes(" ") && !picker && !help ? cmdsHere().filter(([cm]) => cm.startsWith(input)).sort((a, b2) => (b2[0] === input) - (a[0] === input)) : []);
const lite = () => fg(mix(tool().color, "#ffffff", 0.45));
function paletteLines(W, H) {
  const hs = palHits(), t = tool();
  if (!hs.length) return [];
  if (palIdx >= hs.length) palIdx = 0;
  let sel = 0;
  let L = hs.flatMap(([cm, d, g], i) => [...(g !== hs[i - 1]?.[2] ? [{ s: c.mute("  " + groupName(g)) }] : []),
    { sel: i === palIdx, s: i === palIdx ? fg(t.color)(b("▸ " + cm.padEnd(CMD_W))) + lite()(clip(d, W - CMD_W - 2)) : c.text("  " + cm.padEnd(CMD_W)) + c.dim(clip(d, W - CMD_W - 2)), go: () => runCmd(cm) }]);
  sel = L.findIndex(l => l.sel);
  if (L.length > H - 1) { const s0 = Math.max(0, Math.min(sel - ((H - 1) >> 1), L.length - (H - 1))); L = L.slice(s0, s0 + H - 1); }
  return [...L, { s: c.mute("↑↓ choose · tab complete · ⏎ run") }];
}
function runCmd(cm) { input = ""; cursor = 0; palIdx = 0; render(); return command(cm); }
// items: { label, hint, value, now } or { header: true, label } (a section title, skipped by the arrows)
function openPicker(title, items, current, pick) {
  const k = JSON.stringify(current ?? null), at = items.findIndex(i => !i.header && JSON.stringify(i.value ?? null) === k);
  for (const i of items) if (!i.header) i.now = JSON.stringify(i.value ?? null) === k;
  picker = { title, items, idx: at >= 0 ? at : items.findIndex(i => !i.header), pick }; render();
}
function movePicker(d) { const it = picker.items; let i = picker.idx; do i += d; while (it[i]?.header); if (it[i]) picker.idx = i; render(); }
function pickerLines(W, H) {
  const t = tool(), { items, idx } = picker, rows = items.filter(i => !i.header), n = Math.max(1, Math.min(items.length, H - 2));
  const start = Math.max(0, Math.min(idx - (n >> 1), items.length - n));
  const w = Math.max(10, Math.min(Math.max(...rows.map(i => width(i.label))) + 2, Math.floor(W * 0.45))), lab = l => { const x = clip(l, w - 1); return x + " ".repeat(Math.max(0, w - width(x))); };
  const L = [{ s: b(c.text(picker.title)) + (items.length > n ? c.mute(`  ${rows.indexOf(items[idx]) + 1}/${rows.length}`) : "") }];
  items.slice(start, start + n).forEach((it, k) => {
    const i = start + k, now = it.now ? fg(t.color)("  ← now") : "", hint = clip(it.hint || "", Math.max(0, W - 2 - w - (it.now ? 7 : 0)));
    if (it.header) return L.push({ s: c.mute("  ── " + it.label + " " + "─".repeat(Math.max(2, w - width(it.label) - 2))) });
    L.push({ s: i === idx ? fg(t.color)(b("▸ " + lab(it.label))) + lite()(hint) + now : c.text("  " + lab(it.label)) + c.dim(hint) + now, go: () => { picker.idx = i; choose(); } });
  });
  L.push({ s: c.mute("↑↓ choose · ⏎ select · esc cancel") });
  return L;
}
function choose() { const p = picker; picker = null; p.pick(p.items[p.idx].value); render(); }
// A slider like Moltro's /effort and /temp: ←→ moves the dot, ▲ marks the recommended value, a line says what the choice does.
// One row: { title, sub(), left, right, stops, idx, rec, label(v), tick(v), about(v), extra(), keys, onType(ch | null), done(v) }.
// Several: { title, sub(), rows: [{ name, ...one row, off() }], at, keys, done() }; ↑↓ moves between rows, an off() row is dim.
function openSlider(o) { picker = null; slider = o.rows ? { at: 0, ...o } : { ...o, rows: [o], at: 0, done: () => o.done(o.stops[o.idx]) }; render(); }
function sliderRow(o, W, active) {
  const t = tool(), n = o.stops.length, x0 = 4, span = Math.max(2, Math.min(n <= 3 ? 20 : o.span || 6, Math.floor((W - x0 - 6) / n))); // few stops: wide apart
  const at = k => x0 + k * span + Math.floor((span - 1) / 2), end = at(n - 1) + 1, i = o.idx, on = active ? fg(t.color) : c.mute, off = o.off?.();
  let track = " ".repeat(x0);
  for (let x = x0; x < end; x++) track += x === at(i) ? (off ? c.mute("○") : on(b("●"))) : x < at(i) ? (off ? c.line : on)("━") : c.line("─");
  let nums = "", col = 0; // every stop's label when there's room, else the ones tick() picks (and the chosen one)
  for (let k = 0; k < n; k++) {
    const l = o.label(o.stops[k]), x = at(k) - Math.floor((width(l) - 1) / 2);
    if ((span > width(l) || o.tick?.(o.stops[k]) || k === i) && x > col) { nums += " ".repeat(x - col) + (k === i && !off ? on(b(l)) : off ? c.mute(l) : c.dim(l)); col = x + width(l); }
  }
  const r = o.rec == null ? -1 : o.stops.indexOf(o.rec), rt = r >= 0 ? `recommended ${o.label(o.rec)}` : "";
  const mark = r < 0 || off ? "" : at(r) + rt.length + 4 <= W ? " ".repeat(at(r)) + on("▲") + c.dim(" " + rt) : " ".repeat(Math.max(0, at(r) - rt.length - 1)) + c.dim(rt + " ") + on("▲");
  const ends = o.left ? " ".repeat(x0) + (off ? c.mute : c.text)(o.left) + " ".repeat(Math.max(2, end - x0 - width(o.left) - width(o.right))) + (off ? c.mute : c.text)(o.right) : null;
  const pick = x => { if (off) return; let best = 0; for (let k = 0; k < n; k++) if (Math.abs(at(k) - x) < Math.abs(at(best) - x)) best = k; o.idx = best; slider.at = slider.rows.indexOf(o); o.onMove?.(); render(); }; // click
  return [...(ends ? [{ s: ends }] : []), { s: track, go: pick }, { s: nums, go: pick }, { s: mark }];
}
function sliderLines(W, H = Infinity) {
  const p = slider, row = p.rows[p.at], L = [{ s: b(c.text(p.title)) + c.dim("   " + p.sub()) }, { s: "" }];
  for (const [k, o] of p.rows.entries()) {
    if (p.rows.length > 1) L.push({ s: (k === p.at ? fg(tool().color)("▸ ") : "  ") + (o.off?.() ? c.mute(o.name + "  " + (o.offNote || "")) : k === p.at ? b(c.text(o.name)) : c.dim(o.name)) });
    L.push(...sliderRow(o, W, k === p.at), { s: "" });
  }
  L.push(...wrap(row.about(row.stops[row.idx]), W - 4).map(l => ({ s: "    " + c.dim(l) })), ...(row.extra?.(W) || []).map(l => ({ s: l })), { s: "" },
    ...wrap(p.keys || row.keys || "←→ choose · ⏎ keep · esc cancel", W).map(l => ({ s: c.mute(l) })));
  return L.length > H ? L.filter(l => l.s) : L; // a short window: drop the spacer lines before the top gets cut off
}
// /steps, /guidance, /seed and /recommended work on image models: each model keeps its own steps and guidance.
const imgOnly = () => tool().id === "image" ? null : note(tool().id === "video" ? "Video's steps, guidance and sampler are fixed by its LTX model. /size, /length and /seed work for video." : "/size, /sampler, /steps, /guidance and /recommended are for image models: switch to Image first.", c.bad);
const curModel = () => cfg.models.image ?? STUDIO_TOOLS[0].model.def;
const tune = () => (cfg.imageTune[curModel()] ??= {});
const stepsNow = () => tune().steps ?? clampSteps(imageModel(curModel()).steps), cfgNow = () => tune().cfg ?? imageModel(curModel()).cfg;
const clampSteps = v => Math.max(5, Math.min(25, v));
// the seed for the next picture: fixed = always the same; random = the typed one once, then a new one every time (-1)
function nextSeed(id = tool().id) {
  const sd = seedOf(id);
  if (sd.mode === "fixed") { if (sd.value == null) { sd.value = Math.floor(Math.random() * 4294967295); save(); } return sd.value; }
  if (sd.pending != null) { const v = sd.pending; sd.pending = null; save(); return v; }
  return -1;
}
function helpLines(W) {
  const t = tool(), L = ["", b(c.text("Help")) + " ".repeat(Math.max(2, W - 4 - 8)) + c.mute("↑↓ · esc"), ""];
  let g0 = null;
  L.push(c.mute(`Commands for ${t.name}. Each tool has its own; switch tools to see theirs.`), "");
  for (const [cm, d, g] of cmdsHere()) { if (g !== g0) { if (g0) L.push(""); L.push(c.mute(groupName(g))); g0 = g; } L.push("  " + fg(t.color)(cm.padEnd(CMD_W + 1)) + c.dim(clip(d, W - CMD_W - 4))); }
  L.push("", c.mute("KEYS"));
  const kw = Math.max(...KEYS.map(k => width(k[0]))) + 2;
  for (const [k2, d] of KEYS) L.push("  " + c.text(k2.padEnd(kw)) + c.dim(clip(d, W - kw - 4)));
  return L;
}

/* ---------------- tools, modes, models ---------------- */
function pickTool(id) { if (cfg.tool === id) return; cfg.tool = id; focus = -1; hist = null; scroll = 0; picker = null; slider = null; toast = null; save(); render(); }
function toggleMode() { const t = tool(); if (!t.modes) return; cfg.mode[t.id] = modeOf(t) === "ai" ? "force" : "ai"; save(); note(modeOf(t) === "ai" ? "AI prompt: your idea is turned into a full prompt first" : "Force prompt: sent exactly as you type it", fg(t.color)); }
const modelName = t => { const m = cfg.models[t.id] ?? t.model?.def; return t.model ? (t.model.show?.(m) ?? m ?? "default") : t.engine; };
let lms = null;
const lmsPort = findLmStudio().catch(() => {}); // LM Studio serves on 1234 or 1235: find which before the first prompt
async function promptModel() { // the /prompt-writer pick, else a loaded LLM, else the first one there is
  await lmsPort;
  if (cfg.promptModel) return cfg.promptModel;
  lms ??= await listModels().catch(() => []);
  const m = lms.find(x => x.loaded && x.tools !== false) || lms.find(x => /groot/i.test(x.id)) || lms[0];
  return m ? { id: m.id, provider: m.provider, thinks: !!m.caps?.includes("thinking") } : null;
}

async function command(line) {
  const [cmd, ...rest] = line.trim().split(/\s+/), arg = rest.join(" "), t = tool();
  const byName = STUDIO_TOOLS.find(x => "/" + x.id === cmd || "/" + x.name.toLowerCase().split(" ")[0] === cmd);
  if (byName) return pickTool(byName.id);
  switch (cmd) {
    case "/model": {
      if (!t.model) return note(`${t.name} has one engine: ${t.engine}.`);
      const opts = await t.model.list().catch(() => []);
      if (!opts.length) return note(`Studio didn't list any ${t.name.toLowerCase()} models. Is it running?`, c.bad);
      return openPicker(`${t.name} model`, opts, cfg.models[t.id] ?? t.model.def, v => { cfg.models[t.id] = v; save(); note(`${t.name} model: ${t.model.show?.(v) ?? v}${t.id === "image" ? ` · ${stepsNow()} steps, guidance ${cfgNow()}` : ""}`, fg(t.color)); });
    }
    case "/prompt-writer": case "/prompt-model": {
      lms = await listModels().catch(() => []);
      if (!lms.length) return note("No local LLMs found. Start Ollama or LM Studio.", c.bad);
      const row = m => ({ label: short(m.id), hint: [m.loaded && "● loaded", m.params && `${m.params}B`, m.caps?.includes("thinking") && "thinks"].filter(Boolean).join(" · "), value: { id: m.id, provider: m.provider, thinks: !!m.caps?.includes("thinking") } });
      const group = (p, name) => { const g = lms.filter(m => m.provider === p); return g.length ? [{ header: true, label: name }, ...g.map(row)] : []; };
      return openPicker("Prompt writer", [{ label: "auto", hint: "a loaded model, else groot", value: null }, ...group("ollama", "Ollama"), ...group("lmstudio", "LM Studio")],
        cfg.promptModel ? { id: cfg.promptModel.id, provider: cfg.promptModel.provider, thinks: cfg.promptModel.thinks } : null, v => { cfg.promptModel = v; save(); note(`Prompt writer: ${v?.id || "auto"}`, fg(t.color)); });
    }
    case "/comfy": openPath("http://127.0.0.1:8188"); return note("Opened ComfyUI in your browser.");
    case "/folder": return revealPath(t.folder);
    case "/clear": jobs = jobs.filter(j => j.tool !== t.id || j.state === "running" || j.state === "writing"); scroll = 0; return render();
    case "/help": help = { scroll: 0 }; return render();
    case "/steps": {
      if (imgOnly()) return;
      const m = imageModel(curModel()), rec = clampSteps(m.steps), stops = Array.from({ length: 21 }, (_, k) => k + 5);
      return openSlider({ title: "Steps", sub: () => `${m.name} · now ${stepsNow()}${tune().steps == null ? " (recommended)" : ""}`, left: "Faster", right: "More detail", stops, idx: stops.indexOf(stepsNow()), rec,
        label: String, tick: v => v % 5 === 0, about: v => (v <= 8 ? "Few steps: quick. Turbo models are made for this; others look rough." : v <= 14 ? "A balance of speed and detail." : v <= 20 ? "More detail, slower." : "The most detail, and the slowest."),
        done: v => { tune().steps = v === rec ? null : v; save(); note(`Steps: ${v} for ${m.name}${v === rec ? " (recommended)" : ""}`, fg(tool().color)); } });
    }
    case "/guidance": case "/cfg": {
      if (imgOnly()) return;
      const m = imageModel(curModel()), stops = Array.from({ length: 15 }, (_, k) => k + 1), rec = Math.max(1, Math.min(15, Math.round(m.cfg)));
      return openSlider({ title: "Guidance (CFG)", sub: () => `${m.name} · now ${cfgNow()}${tune().cfg == null ? " (recommended)" : ""}`, left: "Free", right: "Follows the prompt",
        stops, idx: stops.indexOf(Math.round(cfgNow())), rec, label: String, tick: () => true,
        about: v => (v <= 2 ? "Very loose. Turbo and Flux models want 1 or 2; others drift from the prompt." : v <= 4 ? "Loose and natural-looking." : v <= 8 ? "Balanced: follows the prompt, still looks natural." : v <= 11 ? "Sticks closely to the prompt." : "Very strict: colors and contrast can get harsh."),
        done: v => { tune().cfg = v === rec ? null : v; save(); note(`Guidance: ${v} for ${m.name}${v === rec ? " (recommended)" : ""}`, fg(tool().color)); } });
    }
    case "/seed": {
      if (!SEEDED.includes(t.id)) return note("/seed is for images and video: switch to one of them first.", c.bad);
      const sd = seedOf(t.id), MAXS = Number.MAX_SAFE_INTEGER; let typed = sd.value != null ? String(sd.value) : "";
      return openSlider({ title: "Seed", sub: () => `now ${sd.mode === "fixed" ? `fixed at ${sd.value}` : sd.pending != null ? `random, starting at ${sd.pending}` : "random"}`,
        stops: ["random", "fixed"], idx: sd.mode === "fixed" ? 1 : 0, rec: "random", label: v => (v === "random" ? "Random" : "Fixed"), tick: () => true,
        about: v => { const w = t.id === "video" ? "clip" : "picture"; return v === "random" ? (typed ? `Starts at ${typed}, then a new random seed for every ${w}.` : `A new random seed for every ${w}, so each one is different.`) : typed ? `Always ${typed}: the same prompt gives the same ${w}.` : `Fixed at the last ${w}'s seed${lastSeed != null ? ` (${lastSeed})` : ""}, or type one.`; },
        extra: W => ["", "    " + c.mute("seed number  ") + c.text(typed) + fg(tool().color)("▏") + (typed ? "" : c.mute("  type one, or leave it empty")),
          ...wrap(t.id === "video" ? "The seed is the clip's starting noise: the same seed, prompt and frames make the same clip." : "The seed is the picture's starting noise: the same seed and prompt make the same picture.", W - 4).map(l => "    " + c.mute(l))],
        keys: "←→ random or fixed · type a number · ⌫ delete · ⏎ keep · esc cancel",
        onType: ch => { if (ch != null && !/^\d$/.test(ch)) return; typed = ch == null ? typed.slice(0, -1) : (typed + ch).replace(/^0+(?=\d)/, ""); if (+typed > MAXS) typed = String(MAXS); },
        done: v => {
          const n2 = typed === "" ? null : +typed; sd.mode = v;
          if (v === "fixed") { sd.value = n2 ?? lastSeed ?? Math.floor(Math.random() * MAXS); sd.pending = null; } else { sd.value = n2; sd.pending = n2; }
          save(); note(v === "fixed" ? `Seed fixed at ${sd.value}` : n2 != null ? `Seed: starts at ${n2}, then random` : "Seed: random", fg(tool().color));
        } });
    }
    case "/recommended": {
      if (imgOnly()) return;
      const m = imageModel(curModel()); cfg.imageTune[curModel()] = {}; save();
      return note(`${m.name}: ${clampSteps(m.steps)} steps, guidance ${m.cfg}, ${samplerName(m.sampler)}: its recommended settings`, fg(tool().color));
    }
    case "/length": { // presets on a slider, and "custom" at the far left: type your own number of seconds
      const L0 = LENGTHS[t.id];
      if (!L0) return note(t.id === "speech" ? "Speech is as long as the words you give it." : `${t.name} has no length to set.`);
      const s0 = set(), stops = ["custom", ...L0.presets], ok = n => n >= L0.min && n <= L0.max;
      let typed = L0.presets.includes(s0.seconds) ? "" : String(s0.seconds ?? "");
      const o = { title: "Length", sub: () => `${t.name} · now ${L0.show(s0.seconds)}`, left: "Shorter", right: "Longer", stops, idx: typed ? 0 : Math.max(1, stops.indexOf(s0.seconds)),
        rec: L0.rec, span: 11, tick: () => true, label: v => (v === "custom" ? (typed ? L0.show(+typed) + "▏" : "custom…") : L0.show(v)),
        about: v => (v === "custom" ? (typed ? (ok(+typed) ? `${L0.show(+typed)}: your own length.` : `Type ${L0.min}-${L0.max} seconds.`) : `Type your own length in seconds (${L0.min}-${L0.max}).`) : `${L0.show(v)}: ${L0.about[v]}.`),
        keys: "←→ choose · type seconds for your own · ⌫ delete · ⏎ keep · esc cancel",
        onType: ch => { if (ch == null) typed = typed.slice(0, -1); else if (/^\d$/.test(ch) && typed.length < 3) typed += ch; o.idx = 0; },
        done: v => { const n = v === "custom" ? +typed : v; if (!ok(n)) return note(`${t.name} length must be ${L0.min}-${L0.max} seconds.`, c.bad); s0.seconds = n; save(); note(`Length: ${L0.show(n)}`, fg(t.color)); } };
      return openSlider(o);
    }
    case "/sampler": {
      if (imgOnly()) return;
      const m = imageModel(curModel()), have = await fetch(STUDIO + "/api/config", { signal: AbortSignal.timeout(3000) }).then(r => r.json()).then(j => j.samplers || []).catch(() => null);
      const list = SAMPLERS.filter(x => !have || have.includes(x.id));
      return openPicker("Sampler   how each step cleans up the picture", [{ label: "Model's own", hint: `${samplerName(m.sampler)} · what ${m.name} was made for (recommended)`, value: null },
        ...list.map(x => ({ label: x.name, hint: x.hint, value: x.id }))], tune().sampler ?? null,
        v => { tune().sampler = v === m.sampler ? null : v; save(); note(`Sampler: ${v ? samplerName(v) : `${samplerName(m.sampler)} (${m.name}'s own)`}`, fg(tool().color)); });
    }
    case "/size": {
      if (t.id === "video") { // video: a shape and a resolution (the LTX worker makes these sizes only, so no typed size)
        const s0 = set(), shapes = ["auto", "wide", "tall", "square"], resos = ["384", "512", "720"];
        const shape = { name: "Shape", stops: shapes, idx: Math.max(0, shapes.indexOf(s0.shape)), rec: "auto", span: 12, tick: () => true, label: v => v[0].toUpperCase() + v.slice(1),
          about: v => ({ auto: "Follows the start frame's shape (wide when there isn't one).", wide: "Wider than tall: scenes, landscapes, cinema.", tall: "Taller than wide: phone screens, people.", square: "Even on every side: social posts." })[v] };
        const res = { name: "Resolution", stops: resos, idx: Math.max(0, resos.indexOf(String(s0.res))), rec: "512", span: 14, tick: () => true, label: v => v + "p",
          about: v => `${v}p · ${{ 384: "quick drafts, fastest", 512: "the everyday size", 720: "HD, sharpest, slowest" }[v]}${shape.stops[shape.idx] === "auto" ? "" : ` · ${VIDEO_SIZES[v][shape.stops[shape.idx]].join("×")} pixels`}` };
        return openSlider({ title: "Size", sub: () => videoSizeText({ res: res.stops[res.idx], shape: shape.stops[shape.idx] }), rows: [shape, res], keys: "←→ choose · ↑↓ shape or resolution · ⏎ keep · esc cancel",
          done: () => { s0.shape = shape.stops[shape.idx]; s0.res = res.stops[res.idx]; save(); note(`Size: ${videoSizeText(s0)}`, fg(t.color)); } });
      }
      if (imgOnly()) return;
      const s0 = set(), shapes = [...Object.keys(SHAPES), "custom"], customs = ["type", ...Object.keys(CUSTOM_SIZES)];
      let typed = customs.includes(s0.custom) ? "" : s0.custom || "";
      const dims = v => (v === "custom" ? "pick below" : SHAPES[v].join("×"));
      const shape = { name: "Shape", stops: shapes, idx: Math.max(0, shapes.indexOf(s0.size)), rec: "square", span: 12, tick: () => true,
        label: v => v[0].toUpperCase() + v.slice(1), about: v => (v === "custom" ? "Your own size: ↓ to pick one, or type it at the left end." : `${dims(v)} · ${{ square: "even, works for anything", portrait: "taller than wide: people, posters", landscape: "wider than tall: scenes", wide: "widescreen", tall: "phone-screen tall" }[v]}`) };
      const custom = { name: "Custom size", offNote: "pick Custom above to use it", stops: customs, idx: Math.max(0, customs.indexOf(customs.includes(s0.custom) ? s0.custom : "type")), rec: "1024x1024", span: 11, tick: () => true,
        off: () => shape.stops[shape.idx] !== "custom", label: v => (v === "type" ? (typed ? typed.replace("x", "×") + "▏" : "type…") : v.replace("x", "×")),
        about: v => (v === "type" ? (typed ? (parseSize(typed) ? `${parseSize(typed).join("×")} · your own size` : "type it as width x height, like 1200x800 (256-2048 a side)") : "Type a size like 1200x800 (256-2048 a side).") : `${v.replace("x", "×")} · ${CUSTOM_SIZES[v]}`),
        onType: ch => { if (ch == null) typed = typed.slice(0, -1); else if (/[0-9x×*]/i.test(ch) && typed.length < 9) typed += /[x×*]/i.test(ch) ? "x" : ch; custom.idx = 0; } };
      shape.onType = ch => { if (ch == null) return; shape.idx = shapes.indexOf("custom"); slider.at = 1; custom.onType(ch); }; // typing a size from the shape row goes to custom
      return openSlider({ title: "Size", sub: () => { const s1 = { size: shape.stops[shape.idx], custom: custom.stops[custom.idx] === "type" ? typed : custom.stops[custom.idx] }; return `${sizeOf(s1).join("×")} pixels`; },
        rows: [shape, custom], keys: "←→ choose · ↑↓ shape or custom size · type a size at the left end · ⏎ keep · esc cancel",
        done: () => {
          const v = shape.stops[shape.idx], cv = custom.stops[custom.idx] === "type" ? typed : custom.stops[custom.idx];
          if (v === "custom" && !parseSize(cv)) return note("That size doesn't work: type it as width x height, like 1200x800 (256-2048 a side).", c.bad);
          s0.size = v; if (v === "custom") s0.custom = parseSize(cv).join("x"); save(); note(`Size: ${sizeOf(s0).join("×")}`, fg(tool().color));
        } });
    }
    case "/lyrics": if (!t.lyrics) return note("Lyrics are for music: switch to Music first.", c.bad); focus = -2; lcur = (set().lyrics || "").length; return render();
    case "/instrumental": { if (!t.lyrics) return note("Instrumental is for music: switch to Music first.", c.bad); const s0 = set(); s0.instrumental = !s0.instrumental; save();
      return note(s0.instrumental ? "Instrumental: no singing" : "With singing: your lyrics, or the prompt writer's", fg(t.color)); }
    case "/mode": if (!t.modes) return note(`${t.name} has no prompt modes: ${t.id === "speech" ? "the words are spoken as typed" : "it works from a picture"}.`); return toggleMode();
    case "/exit": case "/quit": return quit();
    default: return note(`Unknown command ${cmd}. /help lists them.`, c.bad);
  }
}

/* ---------------- making something ---------------- */
async function make() {
  const t = tool(), text = input.trim(), s = { ...set(t) };
  if (t.id === "image") Object.assign(s, { steps: stepsNow(), cfg: cfgNow(), seed: nextSeed(), sampler: tune().sampler ?? null });
  if (t.id === "video") s.seed = nextSeed();
  if (offline) return note("Studio isn't running: start it from Mission Control, then press ⏎ again.", c.bad);
  if (installed && !installed[t.studio]) return note(`${t.name} isn't installed in Studio.`, c.bad);
  const need = t.check?.(text, s);
  if (need) return note(need, c.bad);
  // music with no lyrics: instrumental if the idea says so, else the prompt writer writes them (below)
  let wantLyrics = t.lyrics && !s.instrumental && !String(s.lyrics || "").trim();
  if (wantLyrics && /\b(instrumental|no (lyrics|vocals?|singing|words)|without (lyrics|vocals?|singing|words))\b/i.test(text)) { s.instrumental = true; wantLyrics = false; }
  const h = (cfg.history[t.id] ??= []); if (text && h.at(-1) !== text) { h.push(text); h.splice(0, h.length - 50); save(); } // the last 50, kept between runs
  input = ""; cursor = 0; scroll = 0; hist = null;
  const j = { tool: t.id, idea: text, t0: Date.now(), state: "running", label: t.label?.(s) || t.name, details: t.details?.(s, cfg.models[t.id] ?? t.model?.def) || [] };
  jobs.push(j); mascot("thinking"); render();
  const ctrl = new AbortController(); j.cancel = () => { j.cancelled = true; ctrl.abort(); j.stopStudio?.(); };
  try {
    let prompt = text;
    if (wantLyrics) { // one call writes the words, the bpm and (AI prompt) the style line; with no LLM at all, Studio writes them
      const pm = await promptModel();
      if (pm) {
        j.state = "writing"; j.writer = short(pm.id); j.writing = "lyrics"; render();
        const song = await writeSong(text, s.seconds, pm, ctrl.signal);
        Object.assign(s, { lyrics: song.lyrics, bpm: song.bpm }); j.lyrics = song.lyrics;
        if (modeOf(t) === "ai" && song.style) j.written = prompt = song.style;
        j.state = "running";
      }
    }
    if (t.modes && modeOf(t) === "ai" && text && !j.written) { // the writer model turns the idea into a full prompt first
      const pm = await promptModel();
      if (!pm) throw new Error("no local LLM to write the prompt (start Ollama or LM Studio, or switch to force prompt with ⇧⇥)");
      j.state = "writing"; j.writer = short(pm.id); render();
      prompt = await writePrompt(t.id, text, pm, ctrl.signal, cfg.models[t.id] ?? t.model?.def);
      j.written = prompt; j.state = "running";
    }
    j.t1 = Date.now(); render();
    const files = await submitJob(t.id, prompt, s, cfg.models[t.id] ?? t.model?.def, ctrl.signal, (p, stage, seed) => { if (p != null && isFinite(p)) j.p = Math.max(0, Math.min(1, p)); if (stage) j.stage = stage; if (seed != null) j.seed = lastSeed = seed; render(); }, stop => { j.stopStudio = stop; });
    Object.assign(j, { state: "done", files, t2: Date.now() }); if (files.seed != null) j.seed = lastSeed = files.seed; mascot("done");
    if (files[0]?.type === "audio" && t.autoplay) toggleAudio(files[0]);
  } catch (e) {
    Object.assign(j, j.cancelled ? { state: "cancelled" } : { state: "error", error: e.message }); if (!j.cancelled) mascot("error");
  }
  if (!busy() && M.name === "thinking") mascot("idle");
  render();
}

/* ---------------- keys and mouse ---------------- */
const keys = new PassThrough();
readline.emitKeypressEvents(keys, { escapeCodeTimeout: 50 }); // esc reacts at once (without it, esc waits for the next key and eats it)
inp.setRawMode(true); inp.resume();
inp.on("data", d => {
  let s = d.toString("utf8");
  s = s.replace(/\x1b\[<(\d+);(\d+);(\d+)([Mm])/g, (m0, bb, x, y, up) => { mouse(+bb, +x - 1, +y - 1, up === "M"); return ""; });
  if (s.includes("\x1b[200~")) pasting = true;
  if (s) keys.write(s);
  if (s.includes("\x1b[201~")) { pasting = false; if (focus === -1 && dropped(input)) { input = ""; cursor = 0; render(); } } // a paste arrives a key at a time
});
function mouse(btn, x, y, down) {
  if (btn === 64 || btn === 65) { if (help) help.scroll += btn === 64 ? -3 : 3; else scroll = Math.max(0, scroll + (btn === 64 ? 3 : -3)); return render(); } // the wheel scrolls help too
  if (btn === 35) {
    const h = hover; hover = [y, x];
    const k = hits.find(h2 => h2.key && (h2.feed ? y === feedTop + h2.line : y >= h2.y && y < h2.y + (h2.h || 1)) && x >= h2.x0 && x < h2.x1)?.key || null;
    if (k !== hoverKey || !h || h[0] !== y || (h[1] < SW) !== (x < SW)) { hoverKey = k; render(); }
    return;
  }
  if (btn !== 0 || down) return;
  const hit = hits.find(h => (h.feed ? y === feedTop + h.line : y >= h.y && y < h.y + (h.h || 1)) && x >= h.x0 && x < h.x1);
  if (hit) hit.go(x - SW - 3); else if (x >= SW && y >= (out.rows || 30) - 10) { focus = -1; render(); }
}
let feedTop = 0; // the screen row where the feed starts (set while drawing)

keys.on("keypress", (str, key = {}) => {
  const t = tool();
  if (key.ctrl && key.name === "c") { if (busy() && !quitArmed) { quitArmed = true; setTimeout(() => (quitArmed = false), 2000); return note("Something's still being made. ctrl+c again to quit anyway.", c.bad); } return quit(); }
  if (key.name === "paste-start" || key.name === "paste-end") return;
  if (key.ctrl && key.name === "v" && !picker && !slider && !help) return pasteImage();
  if (help) {
    if (key.name === "up" || key.name === "down") help.scroll += key.name === "up" ? -1 : 1;
    else if (key.name === "escape" || key.name === "return" || str === "q") help = null;
    return render();
  }
  if (slider) {
    const p = slider, row = p.rows[p.at];
    if (key.name === "up" || key.name === "down") { let k = p.at; do k += key.name === "up" ? -1 : 1; while (p.rows[k]?.off?.()); if (p.rows[k]) p.at = k; return render(); }
    if (key.name === "left" || key.name === "right") { if (!row.off?.()) row.idx = Math.max(0, Math.min(row.stops.length - 1, row.idx + (key.name === "left" ? -1 : 1))); return render(); }
    if (key.name === "return") { slider = null; p.done(); return render(); }
    if (key.name === "escape") { slider = null; return render(); }
    if (row.onType && (key.name === "backspace" || /^[0-9xX×*]$/.test(str || ""))) { row.onType(key.name === "backspace" ? null : str); return render(); }
    return;
  }
  if (picker) {
    if (key.name === "up" || key.name === "down") return movePicker(key.name === "up" ? -1 : 1);
    else if (key.name === "return") return choose();
    else if (key.name === "escape") picker = null;
    return render();
  }
  const ph = focus === -1 ? palHits() : [];
  if (ph.length && (key.name === "up" || key.name === "down")) { palIdx = (palIdx + (key.name === "up" ? ph.length - 1 : 1)) % ph.length; return render(); }
  if (ph.length && key.name === "tab" && !key.shift) { input = ph[palIdx][0]; cursor = input.length; return render(); }
  if (ph.length && key.name === "return" && !pasting) return runCmd(ph[palIdx][0]);
  if (key.name === "tab" && key.shift && focus === -1) return toggleMode();
  if (key.name === "tab") { // the prompt box, the lyrics box (music), then each setting
    const order = [-1, ...(t.lyrics ? [-2] : []), ...t.fields.flatMap((f, i) => (f.box || f.hidden ? [] : [i]))], k = order.indexOf(focus);
    focus = order[(k + (key.shift ? -1 : 1) + order.length) % order.length]; if (focus === -2) lcur = (set().lyrics || "").length; return render();
  }
  if (focus === -2) { // the lyrics box: ⏎ is a new line here; esc goes back to the Song box
    const s = set(), v = s.lyrics || ""; lcur = Math.min(lcur, v.length);
    const put = (v2, c2) => { s.lyrics = v2 || null; lcur = c2; if (v2) s.instrumental = false; save(); render(); };
    if (key.name === "escape") { focus = -1; return render(); }
    if (key.name === "return" || key.name === "enter") return put(v.slice(0, lcur) + "\n" + v.slice(lcur), lcur + 1);
    if (key.name === "backspace") { if (lcur) { const k = /[\uDC00-\uDFFF]/.test(v[lcur - 1]) ? 2 : 1; put(v.slice(0, lcur - k) + v.slice(lcur), lcur - k); } return; }
    if (key.name === "left" || key.name === "right") { lcur = Math.max(0, Math.min(v.length, lcur + (key.name === "left" ? -1 : 1))); return render(); }
    if (key.name === "up" || key.name === "down") { // the same column on the line above or below
      const ls = v.lastIndexOf("\n", lcur - 1) + 1, col = lcur - ls;
      if (key.name === "up") lcur = ls === 0 ? 0 : Math.min(v.lastIndexOf("\n", ls - 2) + 1 + col, ls - 1);
      else { const le = v.indexOf("\n", lcur); if (le < 0) lcur = v.length; else { const ne = v.indexOf("\n", le + 1); lcur = Math.min(le + 1 + col, ne < 0 ? v.length : ne); } }
      return render();
    }
    if (key.ctrl && key.name === "u") return put("", 0);
    if (str && !key.ctrl && !key.meta && !/[\x00-\x08\x0b-\x1f\x7f]/.test(str)) { const ins2 = str.replace(/\r/g, "\n"); return put(v.slice(0, lcur) + ins2 + v.slice(lcur), lcur + ins2.length); }
    return;
  }
  const f0 = focus >= 0 ? t.fields[focus] : null; // typing on a toggle or choice goes to the prompt box (space still flips it)
  if (f0 && f0.type !== "path" && f0.type !== "text" && !key.ctrl && !key.meta && /^[^\s\x00-\x1f\x7f]$/.test(str || "")) focus = -1;
  if (focus >= 0) { // a field has the keys
    const f = t.fields[focus], s = set();
    if (f.type === "cmd" && ["return", "left", "right", "space"].includes(key.name)) { focus = -1; return command(f.cmd); }
    if (key.name === "escape" && f.image && s[f.key]) { s[f.key] = null; save(); return note(`${f.label} cleared`, fg(t.color)); } // a picture setting: esc clears it, a second esc leaves
    if (key.name === "escape" || (key.name === "return" && f.type !== "text")) { focus = -1; return render(); }
    if (f.type === "choice" || f.type === "toggle") { if (key.name === "left" || key.name === "right" || key.name === "space") change(f, key.name === "left" ? -1 : 1); return; }
    let v = String(s[f.key] ?? "");
    if (key.name === "backspace") v = v.slice(0, -1);
    else if (key.name === "return") { focus = -1; }
    else if (str && !key.ctrl && !key.meta && !/[\x00-\x1f]/.test(str)) v += str;
    s[f.key] = f.type === "path" ? v.replace(/\\ /g, " ").replace(/^'|'$/g, "").trimStart() || null : v || null; save(); return render();
  }
  if (key.name === "return" && !pasting && !(key.meta || key.shift)) {
    if (input.startsWith("/")) { const l = input; input = ""; cursor = 0; render(); return command(l); }
    if (!input.trim() && !t.noPrompt) return;
    if (t.noPrompt && input.trim()) { const ok = dropped(input); input = ""; cursor = 0; if (!ok) note("That isn't a picture file. Click the box to pick one.", c.bad); return render(); }
    return make();
  }
  if (key.name === "return" || key.name === "enter" || (pasting && str === "\r")) return ins("\n");
  if (key.name === "escape") { if (input) { input = ""; cursor = 0; } return render(); }
  if (key.name === "backspace") { palIdx = 0; if (cursor > 0) { const k = /[\uDC00-\uDFFF]/.test(input[cursor - 1]) ? 2 : 1; input = input.slice(0, cursor - k) + input.slice(cursor); cursor -= k; } return render(); }
  if (key.name === "left") { cursor = Math.max(0, cursor - 1); return render(); }
  if (key.name === "right") { cursor = Math.min(input.length, cursor + 1); return render(); }
  if (key.name === "up" && key.ctrl) { const i = STUDIO_TOOLS.findIndex(x => x.id === t.id); return pickTool(STUDIO_TOOLS[(i + STUDIO_TOOLS.length - 1) % STUDIO_TOOLS.length].id); }
  if (key.name === "down" && key.ctrl) { const i = STUDIO_TOOLS.findIndex(x => x.id === t.id); return pickTool(STUDIO_TOOLS[(i + 1) % STUDIO_TOOLS.length].id); }
  if (key.name === "up" || key.name === "down") { // in an empty box (or one still showing a recalled prompt): this tool's earlier prompts; else scroll
    const h = cfg.history[t.id] || [], walking = hist && input === hist.shown;
    if (walking || (!input && key.name === "up" && h.length)) {
      const i = Math.max(0, (walking ? hist.i : h.length) + (key.name === "up" ? -1 : 1));
      if (i >= h.length) { hist = null; input = ""; } else { hist = { i, shown: h[i] }; input = h[i]; }
      cursor = input.length; return render();
    }
    scroll = Math.max(0, scroll + (key.name === "up" ? 3 : -3)); return render();
  }
  if (key.ctrl && key.name === "u") { input = ""; cursor = 0; return render(); }
  if (str && !key.ctrl && !key.meta && !/[\x00-\x08\x0b-\x1f\x7f]/.test(str)) ins(str.replace(/\r/g, "\n"));
});
let quitArmed = false;
// ctrl+v pastes the clipboard's picture into a picture setting: the focused one (Start frame, End frame, Picture), else the
// tool's main one. ⌘V can't: the terminal only pastes text. Pasted image data is kept in ~/.moltro/media-clips.
function pasteImage() {
  // the focused picture setting, else the box under the mouse, else the first empty box, else the main one
  const t = tool(), f = (focus >= 0 && t.fields[focus]?.image ? t.fields[focus] : null) || t.fields.find(x => x.box && hoverKey === "box:" + x.key)
    || t.fields.find(x => x.box && !set(t)[x.key]) || t.fields.find(x => x.image && x.dropTarget);
  if (!f) return note(`${t.name} doesn't take pictures. Text pastes with ⌘V.`);
  const dir = path.join(os.homedir(), ".moltro/media-clips"); fs.mkdirSync(dir, { recursive: true });
  const r = clipboardImageRaw(path.join(dir, `clip-${Date.now()}`)); let p = r.replace(/^(file|data):/, "");
  if (!r || !/\.(png|jpe?g|webp|heic|bmp|gif|tiff?)$/i.test(p) || !fs.existsSync(p)) return note("There's no picture on the clipboard. Copy one (⌘C on a picture, or ⌃⇧⌘4 for a screenshot), then ctrl+v.", c.bad, 6000);
  if (/\.tiff?$/i.test(p) && r.startsWith("data:")) { const png = p.replace(/\.tiff?$/i, ".png"); try { execFileSync("sips", ["-s", "format", "png", p, "--out", png], { stdio: "ignore" }); fs.rmSync(p, { force: true }); p = png; } catch {} }
  set()[f.key] = p; save(); focus = -1; note(`${f.label}: ${r.startsWith("file:") ? path.basename(p) : "pasted picture"}`, fg(t.color));
}
function ins(s) {
  if (!input && dropped(s)) return;
  input = input.slice(0, cursor) + s + input.slice(cursor); cursor += s.length; render();
}
// a dragged-in file path (the whole box) for a tool that takes a picture or a sound goes to that setting
function dropped(s) {
  const p = s.trim().replace(/\\ /g, " ").replace(/^'|'$/g, ""), pic = /\.(png|jpe?g|webp|heic|bmp|gif|tiff?)$/i.test(p), snd = /\.(wav|mp3|m4a|flac|ogg|aiff?)$/i.test(p);
  const f = tool().fields.find(x => x.type === "path" && ((pic && x.dropTarget) || (snd && x.audio)));
  if (!f || !fs.existsSync(p)) return false;
  set()[f.key] = p; save(); note(`${f.label}: ${path.basename(p)}`, fg(tool().color)); return true;
}

/* ---------------- start and stop ---------------- */
function restore() { out.write(`${E}?1006l${E}?1003l${E}?2004l${E}?25h${E}0m${E}?1049l`); try { inp.setRawMode(false); } catch {} }
function quit() { stopAudio(); for (const j of jobs) if (j.state === "running" || j.state === "writing") j.cancel?.(); restore(); process.exit(0); }
process.on("uncaughtException", e => { restore(); console.error(e); process.exit(1); });
for (const sig of ["SIGHUP", "SIGTERM"]) process.on(sig, quit);
out.on("resize", () => { prev = []; out.write(`${E}2J`); render(); });
out.write(`${E}?1049h${E}?25l${E}?2004h${E}?1003h${E}?1006h${E}2J`);
render();
function checkStudio() {
  fetch(STUDIO + "/api/tools", { signal: AbortSignal.timeout(2500) }).then(r => r.json()).then(j => { installed = j.tools || {}; if (offline) note("Studio is running again.", c.ok); offline = false; render(); })
    .catch(() => { if (!offline) { offline = true; render(); } setTimeout(checkStudio, 4000).unref(); });
}
checkStudio();
setInterval(() => { if (busy()) render(); }, 500).unref(); // elapsed times tick
