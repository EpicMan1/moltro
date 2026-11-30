// Voice input: hold space in the input box to talk. Voxtral Mini 3B hears the audio and writes it out cleaned up
// (no filler words, self-corrections applied) in one pass. It runs in LM Studio's bundled llama-server; ffmpeg records the mic.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, execFile } from "node:child_process";

const DIR = path.join(os.homedir(), "models/voxtral-mini-3b");
const MODEL = path.join(DIR, "Voxtral-Mini-3B-2507-Q4_K_M.gguf"), MMPROJ = path.join(DIR, "mmproj-Voxtral-Mini-3B-2507-Q8_0.gguf");
const URL = "http://127.0.0.1:8091";
const PROMPT = `You turn spoken dictation into clean written text.
Rules:
- Remove filler words (um, uh, like, you know, so, okay) and repeated words.
- When the speaker changes their mind ("actually no", "I mean", "wait"), drop what they took back and write only their final version, in the order they finally want.
  Example: "do A first and then B, actually no, do B first and then A" → "Do B first and then A."
- Fix grammar and punctuation. Keep every detail and the speaker's own words; do not summarize, answer, or add anything.
- If there is no speech, output nothing.
- Output only the cleaned text: no quotes, no labels, no markdown.`;

// ponytail: borrows LM Studio's newest llama.cpp backend; if LM Studio moves it, voice says so instead of loading.
function server() {
  const root = path.join(os.homedir(), ".lmstudio/extensions/backends");
  try {
    return fs.readdirSync(root).filter(d => d.startsWith("llama.cpp-mac-arm64") && fs.existsSync(path.join(root, d, "llama-server")))
      .sort((a, b) => a.localeCompare(b, "en", { numeric: true })).map(d => path.join(root, d, "llama-server")).pop();
  } catch {}
}

export const voice = { state: "off", bytes: 0 }; // state: off · loading · ready. bytes: what it takes in memory, for the rail
let proc = null, loading = null;
// Closing the terminal window (SIGHUP) or a kill would otherwise leave the model running after Moltro is gone.
process.on("exit", () => proc?.kill());
// SIGHUP/SIGTERM are handled in moltro.js (quit: saves, unloads this, restores the terminal), then exit fires the kill above.
const up = () => fetch(URL + "/health", { signal: AbortSignal.timeout(1000) }).then(r => r.ok, () => false);
const wait = ms => new Promise(r => setTimeout(r, ms));

// Start the voice model (or find it already up, from another Moltro window). Resolves once it can take audio.
export function loadVoice(onChange = () => {}) {
  if (loading) return loading;
  return loading = (async () => {
    if (await up()) { voice.state = "ready"; return onChange(); }
    const bin = server();
    if (!bin) throw new Error("LM Studio's llama-server wasn't found (~/.lmstudio/extensions/backends)");
    if (!fs.existsSync(MODEL) || !fs.existsSync(MMPROJ)) throw new Error(`Voxtral isn't in ${DIR.replace(os.homedir(), "~")}`);
    voice.bytes = fs.statSync(MODEL).size + fs.statSync(MMPROJ).size;
    voice.state = "loading"; onChange();
    const p = proc = spawn(bin, ["-m", MODEL, "--mmproj", MMPROJ, "--port", "8091", "-ngl", "99", "-c", "16384", "--parallel", "1"], { stdio: "ignore" });
    p.on("exit", () => { if (proc === p) proc = null; voice.state = "off"; loading = null; onChange(); });
    for (let i = 0; i < 240 && proc === p; i++) { if (await up()) { voice.state = "ready"; return onChange(); } await wait(250); }
    p.kill(); throw new Error("the voice model didn't start");
  })().catch(e => { loading = null; voice.state = "off"; onChange(); throw e; });
}

// Free it. Not started by this window (another window, or a Moltro that was closed without quitting): stop it by its model path.
export function unloadVoice() {
  if (proc) proc.kill(); else execFile("pkill", ["-f", MODEL], () => {});
  proc = null; loading = null; voice.state = "off";
}

// Record the default mic to a 16 kHz wav until stop() is called.
export function startRecording(file) {
  const p = spawn("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "avfoundation", "-i", ":default", "-ac", "1", "-ar", "16000", file], { stdio: ["ignore", "ignore", "pipe"] });
  let err = "";
  p.stderr.on("data", d => err += d);
  const done = new Promise(r => { p.on("exit", r); p.on("error", e => { err = e.code === "ENOENT" ? "ffmpeg isn't installed" : e.message; r(); }); });
  return {
    async stop() {
      p.kill("SIGINT"); await done; // SIGINT: ffmpeg finishes the file properly
      if (!fs.existsSync(file) || fs.statSync(file).size <= 44) throw new Error(err.trim() || "no audio was recorded (does the terminal have microphone access?)");
    },
  };
}

// Seconds of audio in a 16 kHz mono 16-bit wav.
export const seconds = file => (fs.statSync(file).size - 44) / 32000;

export async function transcribe(file) {
  const data = fs.readFileSync(file).toString("base64");
  const body = { temperature: 0, messages: [{ role: "system", content: PROMPT }, { role: "user", content: [{ type: "input_audio", input_audio: { data, format: "wav" } }] }] };
  let r;
  try { r = await fetch(URL + "/v1/chat/completions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(120000) }); }
  catch (e) { loading = null; voice.state = "off"; throw new Error("the voice model stopped; hold space to load it again"); }
  if (!r.ok) throw new Error(`the voice model answered ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return ((await r.json()).choices?.[0]?.message?.content || "").replace(/\*\*|__|^#+ /gm, "").trim().replace(/^"(.*)"$/s, "$1"); // it sometimes adds **bold** anyway
}
