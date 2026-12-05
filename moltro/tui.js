// Shared terminal helpers for moltro and moltromedia: colors, the width of what's on screen (wide characters take two
// columns), cutting/padding styled text to a width, word wrap, and pictures drawn as terminal pixels.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
export const E = "\x1b[";
export const rgb = h => { const n = parseInt(h.slice(1), 16); return `${n >> 16};${n >> 8 & 255};${n & 255}`; };
export const fg = h => s => `${E}38;2;${rgb(h)}m${s}${E}39m`;
export const bgc = h => s => `${E}48;2;${rgb(h)}m${s}${E}49m`;
export const strip = s => s.replace(/\x1b\[[0-9;]*m/g, "");
// Terminal columns a character takes: 2 for emoji (✅) and East Asian text, 0 for accents and joiners, else 1.
// A character followed by U+FE0F (emoji style, like ⚠️) is drawn 2 wide too. ponytail: flags and ZWJ families count wider than drawn.
export const ZW = /^[\p{M}\u200B-\u200D\uFE00-\uFE0F]$/u;
export const WIDE = /^[\p{Emoji_Presentation}\u1100-\u115F\u2E80-\u303E\u3041-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uA000-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6\u{20000}-\u{3FFFD}]$/u;
export const cw = (c, next) => (ZW.test(c) ? 0 : WIDE.test(c) || next === "\uFE0F" ? 2 : 1);
export const width = s => { const a = [...strip(s)]; let n = 0; for (let i = 0; i < a.length; i++) n += cw(a[i], a[i + 1]); return n; };
// Cut or pad a styled string to exactly w visible columns.
export function fit(s, w) {
  let o = "", n = 0, full = false;
  for (let i = 0; i < s.length;) {
    if (s[i] === "\x1b") { const m = /^\x1b\[[0-9;]*m/.exec(s.slice(i, i + 24)); if (m) { o += m[0]; i += m[0].length; continue; } }
    const c = String.fromCodePoint(s.codePointAt(i)), k = cw(c, s[i + c.length]);
    if (!full && n + k <= w) { o += c; n += k; } else full = true; // a wide character that would cross the edge is left off
    i += c.length;
  }
  return o + " ".repeat(Math.max(0, w - n)) + `${E}0m`;
}
export function wrap(text, w) {
  const lines = [];
  for (const para of String(text).replace(/\t/g, "  ").split("\n")) {
    let line = "";
    for (const tok of para.match(/\S+\s*|\s+/g) || [""]) {
      if (width((line + tok).trimEnd()) <= w) { line += tok; continue; }
      if (line.trim()) lines.push(line.trimEnd());
      line = tok;
      while (width(line.trimEnd()) > w) { let k = w; while (k > 1 && width(line.slice(0, k)) > w) k--; lines.push(line.slice(0, k)); line = line.slice(k); }
    }
    lines.push(line.trimEnd());
  }
  return lines;
}
export const clip = (t, n) => { if (width(t) <= n) return t; let k = Math.min(t.length, n); while (k > 0 && width(t.slice(0, k)) > n - 1) k--; return t.slice(0, k) + "…"; };
export const secs = ms => { const s = Math.floor(ms / 1000); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`; };

// What each character of a typed "!command" is, so the input box can color it: "bang" (the !), "cmd" (a command name), "flag",
// "str" (quoted), "var" ($NAME), "op" (| && ; > and friends), "arg" (anything else), null for spaces. Indexed like the string.
const SH_RE = /\s+|'[^']*'?|"(?:\\.|[^"\\])*"?|\$\{[^}]*\}?|\$(?:\w+|[@*#?$!-])?|\d*>>?&?\d*|<<?|\|\||&&|[|;&()]|[^\s'"|;&<>()$]+/g;
export function shellKinds(s) {
  const k = Array(s.length).fill(null), b = s.indexOf("!");
  if (b < 0) return k;
  k[b] = "bang";
  let cmd = true; // the next word is a command: at the start and after | && || ; & (
  for (const m of s.slice(b + 1).matchAll(SH_RE)) {
    const w = m[0];
    let kind = null;
    if (/^[|&;()]/.test(w)) { kind = "op"; cmd = true; }
    else if (/^\d*[<>]/.test(w)) kind = "op"; // a redirect: the next word is a file
    else if (!/^\s/.test(w)) { kind = /^['"]/.test(w) ? "str" : w[0] === "$" ? "var" : cmd ? "cmd" : w[0] === "-" ? "flag" : "arg"; cmd = false; }
    k.fill(kind, b + 1 + m.index, b + 1 + m.index + w.length);
  }
  return k;
}

// A picture as terminal pixels. macOS sips scales it and writes a BMP we can read without libraries.
export function thumbLines(file, cols, maxLines, sharp = true, tmpDir = path.join(process.env.TMPDIR || "/tmp")) { // sharp: 2 pixels a cell with ▄
  try {
    const [W0, H0] = execFileSync("sips", ["-g", "pixelWidth", "-g", "pixelHeight", file], { encoding: "utf8" }).match(/\d+/g).map(Number).slice(-2);
    let w = cols, rows = Math.max(1, Math.round(cols * H0 / W0 / 2));
    if (rows > maxLines) { rows = maxLines; w = Math.max(1, Math.round(rows * 2 * W0 / H0)); }
    const out = path.join(tmpDir, `thumb${Date.now()}.bmp`);
    execFileSync("sips", ["-s", "format", "bmp", "-z", String(sharp ? rows * 2 : rows), String(w), file, "--out", out], { stdio: "ignore" });
    const b = fs.readFileSync(out); fs.rmSync(out, { force: true });
    const off = b.readUInt32LE(10), bw = b.readInt32LE(18), bh = Math.abs(b.readInt32LE(22)), up = b.readInt32LE(22) > 0, bpp = b.readUInt16LE(28) / 8;
    const stride = Math.floor((bpp * 8 * bw + 31) / 32) * 4;
    const px = (x, y) => { const i = off + (up ? bh - 1 - y : y) * stride + x * bpp; return `${b[i + 2]};${b[i + 1]};${b[i]}`; };
    const lines = [];
    for (let y = 0; y < bh; y += sharp ? 2 : 1) {
      let s = "";
      for (let x = 0; x < bw; x++) s += sharp ? `${E}38;2;${px(x, Math.min(y + 1, bh - 1))}m${E}48;2;${px(x, y)}m▄` : `${E}48;2;${px(x, y)}m `; // ▄ not ▀: see toLines in sprites.js
      lines.push(s + `${E}0m`);
    }
    return lines;
  } catch { return null; }
}

// The clipboard's picture (macOS). "file:<path>" when a file was copied in Finder, "data:<path>" when image data was (a
// screenshot, "Copy Image"), written to base + .png/.tiff/.jpg; "" when there's no picture.
const CLIP_JXA = `function run(argv) {
  ObjC.import('AppKit');
  var pb = $.NSPasteboard.generalPasteboard;
  var urls = pb.readObjectsForClassesOptions($([$.NSURL]), $({ NSPasteboardURLReadingFileURLsOnlyKey: true }));
  if (!urls.isNil() && urls.count > 0) return 'file:' + urls.objectAtIndex(0).path.js;
  var types = [['public.png', '.png'], ['public.tiff', '.tiff'], ['public.jpeg', '.jpg']];
  for (var i = 0; i < types.length; i++) {
    var d = pb.dataForType(types[i][0]);
    if (!d.isNil() && d.length > 0) { var p = argv[0] + types[i][1]; d.writeToFileAtomically(p, true); return 'data:' + p; }
  }
  return '';
}`;
export function clipboardImageRaw(base) {
  if (process.platform !== "darwin") return "";
  try { return execFileSync("osascript", ["-l", "JavaScript", "-e", CLIP_JXA, base], { encoding: "utf8" }).trim(); } catch { return ""; }
}

// While Moltro works. Tide: a strip of braille water, calm when nothing streams, choppy when tokens come fast (rate: tok/s).
// waveRow(): braille dots under a moving horizon, for the empty cells after each chat line. Always on.
const rgbOf = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const mixHex = (a, b, t) => { t = Math.max(0, Math.min(1, t)); const A = rgbOf(a), B = rgbOf(b); return "#" + A.map((v, i) => Math.round(v + (B[i] - v) * t).toString(16).padStart(2, "0")).join(""); };
const ink = (a, b, t) => `${E}38;2;${rgb(mixHex(a, b, t))}m`;
const noise = (x, y) => { const s = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453; return s - Math.floor(s); };
const UP_L = [0x40, 0x04, 0x02, 0x01], UP_R = [0x80, 0x20, 0x10, 0x08]; // braille dots in each column, bottom to top
export function tide(t, rate) {
  const amp = 0.35 + Math.min(1, rate / 50) * 1.15, h = k => Math.max(0, Math.min(4, 1.7 + amp * Math.sin(k * 0.6 - t * 0.006) + amp * 0.45 * Math.sin(k * 1.9 + t * 0.011)));
  let s = "";
  for (let c = 0; c < 8; c++) s += ink("#a8895a", "#f8d892", h(c * 2) / 4) + String.fromCharCode(0x2800 + [...UP_L.slice(0, Math.round(h(c * 2))), ...UP_R.slice(0, Math.round(h(c * 2 + 1)))].reduce((n, b) => n | b, 0));
  return s + `${E}39m`;
}
// one chat row of the wave: cells x0 up to x1, row y of a chat area `rows` tall, at time t (ms)
export function waveRow(x0, x1, y, rows, t) {
  const base = rows * 2; // the horizon rides around the middle of the chat
  let s = "", last = "";
  for (let x = x0; x < x1; x++) {
    const h = base + 4.5 * Math.sin(x * 0.085 - t * 0.0012) + 3 * Math.sin(x * 0.037 + t * 0.0007 + 1.3) + 2.5 * Math.sin(x * 0.21 + t * 0.0019);
    let bits = 0, depth = null;
    for (const [cy, b] of [[0, 0x01], [2, 0x04]]) { // a sparse grid: one dot column, every other dot row, a little spray above
      const sy = y * 4 + cy, d = sy - h;
      if (d >= 0 || (d > -4 && noise(x, sy) < 0.25 * (1 + d / 4))) { bits |= b; depth ??= d; }
    }
    if (!bits) { s += " "; continue; }
    const lit = 0.35 + 0.65 * (1 - Math.min(1, Math.max(0, depth) / 12)), shimmer = 0.5 + 0.5 * Math.sin(x * 0.12 - t * 0.004 + y * 0.6);
    const dot = ink("#1c2029", "#a8916a", Math.round(lit * (0.75 + 0.25 * shimmer) * (depth < 0 ? 0.7 : 1) * 16) / 16); // 16 shades: neighbors share a code
    s += (dot === last ? "" : dot) + String.fromCharCode(0x2800 + bits);
    last = dot;
  }
  return s + `${E}39m`;
}
