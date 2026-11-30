// moltromedia's side of Studio (http://127.0.0.1:4500, part of Mission Control): what each tool sends, how a job is
// followed to the end, the local LLM that writes AI prompts, and opening or playing results. Field names and presets
// match Mission Control's own panels (its index.html), so a job from here is made exactly like one from there.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, execFile } from "node:child_process";
import { STUDIO, PROVIDERS, splitThink } from "./agent.js";

const BASE = path.join(os.homedir(), "Desktop/3D and AI");
const DIRS = { image: path.join(BASE, "ComfyUI/Images"), audio: path.join(BASE, "ComfyUI/Audio"), video: path.join(BASE, "ComfyUI/Video"), model: path.join(BASE, "3d generated models") };
const COMFY = "http://127.0.0.1:8188";

// The image models (ComfyUI checkpoints) people know by name, with what each was made for: recommended steps and guidance
// (the ▲ on /steps and /guidance; /recommended goes back to them) and the sampler it wants, which isn't worth a setting.
// From Mission Control's styles and the model makers' cards; steps are kept to 5-25. Unknown checkpoints get SDXL's usual 20 / 7.
const NEG = "lowres, bad anatomy, bad hands, missing fingers, extra digits, fewer digits, cropped, worst quality, low quality, jpeg artifacts, signature, watermark, username, blurry, deformed";
export const IMAGE_MODELS = [
  { match: "DreamShaperXL_Turbo", name: "DreamShaper XL Turbo", hint: "fast all-rounder · seconds · the SFW build: no nudity", steps: 8, cfg: 2, sampler: "dpmpp_sde", scheduler: "karras" },
  { match: "RealVisXL", name: "RealVis XL 5", hint: "photographs", steps: 25, cfg: 5, sampler: "dpmpp_2m", scheduler: "karras" },
  { match: "Juggernaut-XL", name: "Juggernaut XL 9", hint: "realistic all-rounder", steps: 25, cfg: 5, sampler: "dpmpp_2m", scheduler: "karras" },
  { match: "animagine-xl", name: "Animagine XL 4", hint: "anime · tag-style prompts", steps: 25, cfg: 5, sampler: "euler_ancestral", scheduler: "normal", suffix: ", masterpiece, high score, great score, absurdres", tags: true },
  { match: "flux1-dev", name: "Flux 1 Dev", hint: "very detailed, follows prompts closely · slow", steps: 20, cfg: 1, sampler: "euler", scheduler: "simple", neg: "" },
  { match: "sd_xl_base", name: "SDXL 1.0 base", hint: "the original SDXL", steps: 25, cfg: 7, sampler: "dpmpp_2m", scheduler: "karras" },
  { match: "z_image_turbo", name: "Z-Image Turbo", hint: "fast and sharp", steps: 8, cfg: 1, sampler: "res_multistep", scheduler: "simple", neg: "" },
  { match: "flux-2-klein", name: "Flux 2 Klein", hint: "Flux, very fast", steps: 5, cfg: 1, sampler: "euler", scheduler: "simple", neg: "" },
  { match: "MOSS-Image", name: "MOSS-Image", hint: "slow · minutes a picture", steps: 25, cfg: 3, sampler: "euler", scheduler: "simple" },
];
// A checkpoint's entry: known ones by name, anything else with SDXL's usual settings.
export const imageModel = ck => IMAGE_MODELS.find(m => String(ck || "").startsWith(m.match)) || { name: String(ck || "?").replace(/\.(safetensors|ckpt|gguf)$/, ""), hint: "", steps: 20, cfg: 7, sampler: "euler", scheduler: "normal" };
// Sizes: a shape (SDXL's native one-megapixel sizes), or custom: a common size or any typed one ("1200x800", kept to
// multiples of 8, 256-2048 a side). Fewer pixels = faster: 768x768 is about half the work of 1024x1024.
export const SHAPES = { square: [1024, 1024], portrait: [832, 1216], landscape: [1216, 832], wide: [1344, 768], tall: [768, 1344] };
export const CUSTOM_SIZES = { "512x512": "tiny · fastest, for trying ideas", "768x768": "small · fast (the 7-second size)", "1024x1024": "standard square",
  "1280x720": "HD widescreen", "720x1280": "phone wallpaper", "1536x640": "cinema strip", "1536x1536": "large · slow" };
export function parseSize(t) { // "1200x800" → [1200, 800] (rounded to 8s), or null
  const m = /^\s*(\d{3,4})\s*[x×*, ]\s*(\d{3,4})\s*$/.exec(String(t || ""));
  if (!m) return null;
  const [w, h] = [+m[1], +m[2]].map(v => Math.round(v / 8) * 8);
  return w >= 256 && h >= 256 && w <= 2048 && h <= 2048 ? [w, h] : null;
}
export const sizeOf = s => (s.size === "custom" ? parseSize(s.custom) || [1024, 1024] : SHAPES[s.size] || SHAPES.square);
// Samplers worth choosing between, each with the schedule it works best with. "passes" = model runs per step: 2 is twice as slow.
export const SAMPLERS = [
  { id: "euler_ancestral", sched: "karras", name: "Euler a", hint: "fast and loose · varied, painterly results · the 7-second turbo pick", passes: 1 },
  { id: "euler", sched: "normal", name: "Euler", hint: "fast and steady · simple, predictable · good for Flux", passes: 1 },
  { id: "dpmpp_2m", sched: "karras", name: "DPM++ 2M", hint: "sharp and balanced · the everyday quality choice", passes: 1 },
  { id: "dpmpp_2m_sde", sched: "karras", name: "DPM++ 2M SDE", hint: "rich detail, natural textures · twice as slow a step", passes: 2 },
  { id: "dpmpp_sde", sched: "karras", name: "DPM++ SDE", hint: "the most detail in few steps · twice as slow a step", passes: 2 },
  { id: "uni_pc", sched: "normal", name: "UniPC", hint: "good pictures in very few steps · fast", passes: 1 },
];
export const samplerName = id => SAMPLERS.find(x => x.id === id)?.name || id;
// Video sizes as Studio's LTX worker makes them: a resolution, and a shape ("auto" follows the start frame's shape).
export const VIDEO_SIZES = { 384: { wide: [576, 384], tall: [384, 576], square: [448, 448] }, 512: { wide: [768, 512], tall: [512, 768], square: [640, 640] }, 720: { wide: [1280, 704], tall: [704, 1280], square: [960, 960] } };
export const videoSizeText = s => (s.shape === "auto" ? `${s.res}p · shape of the start frame` : VIDEO_SIZES[s.res]?.[s.shape]?.join("×") || `${s.res}p`);
export const VIDEO_MODELS = { ltx25: "LTX-2.5 · with sound, best", ltx23: "LTX-2.3 · with sound", "13b": "LTX 13B · silent, detailed", "2b": "LTX 2B · silent, fast" };

const get = async (p, signal) => (await fetch(STUDIO + p, { signal: signal ?? AbortSignal.timeout(5000) })).json();
const post = async (p, body, signal) => (await fetch(STUDIO + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: signal ?? AbortSignal.timeout(15000) })).json();
let toolsCache = null;
const studioTools = async () => (toolsCache ??= (await get("/api/tools")).tools || {});

// How long a clip is, per tool (seconds): the /length presets, the ▲ recommended one, the range a typed "custom" length
// may take (video: Studio's LTX worker allows 1-10; sound: MOSS makes short effects; music: ACE-Step songs), what each means.
const mins = v => (v >= 60 ? `${+(v / 60).toFixed(1)} min` : `${v}s`);
export const LENGTHS = {
  sound: { presets: [2, 5, 10, 20], rec: 5, min: 1, max: 30, show: v => `${v}s`, about: { 2: "a quick hit: a click, a pop, a footstep", 5: "a short effect: a door, a whoosh, a crash", 10: "a longer sound: rain starting, an engine passing", 20: "a background bed: wind, a crowd, a room" } },
  music: { presets: [30, 60, 120, 180], rec: 60, min: 10, max: 240, show: mins, about: { 30: "a jingle or an intro", 60: "a short song: a verse and a chorus", 120: "a full song: two verses and choruses", 180: "a long song with a bridge" } },
  video: { presets: [3, 5, 8, 10], rec: 5, min: 1, max: 10, show: v => `${v}s`, about: { 3: "a quick moment: a glance, a splash", 5: "a short shot: most ideas fit here", 8: "a longer shot with room to move", 10: "the longest one clip can be" } },
};
const lengthField = id => ({ key: "seconds", label: "Length", type: "cmd", cmd: "/length", def: LENGTHS[id].rec, show: LENGTHS[id].show });
const choice = (key, label, options, def, show) => ({ key, label, type: "choice", options: () => options, def, show });
const toggle = (key, label, def, extra = {}) => ({ key, label, type: "toggle", def, ...extra });
// a setting shown on the row that opens its own picker or slider (moltromedia.js fills in the live value of image ones)
const cmdField = (key, label, cmd, show, def = null) => ({ key, label, type: "cmd", cmd, def, show });
const seedField = cmdField("seed", "Seed", "/seed", v => (v?.mode === "fixed" ? String(v.value) : "random"));
const file = (key, label, empty, extra = {}) => ({ key, label, type: "path", def: null, empty, ...extra });

// The tools down the sidebar. studio: Studio's name for it. fields: the settings row. modes: AI-written vs typed prompts.
export const STUDIO_TOOLS = [
  { id: "image", studio: "image", name: "Image", icon: "▣", color: "#ff7a90", sub: "pictures · ComfyUI", modes: true, folder: DIRS.image,
    placeholder: "Describe a picture…", empty: "What should the picture show?",
    model: { def: "DreamShaperXL_Turbo_v2_SFW.safetensors", show: k => imageModel(k).name, list: async () => {
      const have = ((await get("/api/config")).checkpoints || []).filter(c => !/inpaint|refiner|vae/i.test(c));
      return have.map(c => ({ label: imageModel(c).name, hint: imageModel(c).hint, value: c }));
    } },
    hidden: { custom: "1024x1024" }, // set with /size, with the shape
    fields: [cmdField("size", "Size", "/size", (v, s) => sizeOf(s).join("×"), "square"), cmdField("steps", "Steps", "/steps"), cmdField("cfg", "Guidance", "/guidance"),
      cmdField("sampler", "Sampler", "/sampler", samplerName), seedField, toggle("transparent", "Cut out", false)],
    details: (s, m) => [`${imageModel(m).name} · ${sizeOf(s).join("×")}${s.transparent ? " · cut out" : ""} · ${s.steps} steps · guidance ${s.cfg} · ${samplerName(s.sampler ?? imageModel(m).sampler)}`] },
  { id: "speech", studio: "tts", name: "Speech", icon: "❝", color: "#5fd4c4", sub: "voices · Chatterbox", engine: "Chatterbox", folder: DIRS.audio, autoplay: true,
    placeholder: "Type or paste what to say…", empty: "What should be said? Paste a whole script if you like.",
    fields: [choice("temperature", "Delivery", [0.5, 0.8, 1.1], 0.8, v => ({ 0.5: "calm", 0.8: "natural", 1.1: "lively" })[v] || v),
      file("voice", "Voice", "built-in", { help: "a short clip of a voice to copy (wav, mp3, m4a)", audio: true })],
    details: s => [`${({ 0.5: "calm", 0.8: "natural", 1.1: "lively" })[s.temperature] || s.temperature} · ${s.voice ? "voice of " + path.basename(s.voice) : "built-in voice"}`] },
  { id: "sound", studio: "sfx", name: "Sound effects", icon: "≋", color: "#c3e86b", sub: "foley · MOSS", engine: "MOSS sound effects", modes: true, folder: DIRS.audio, autoplay: true,
    placeholder: "Describe a sound…", empty: "What should it sound like?",
    fields: [lengthField("sound"), choice("steps", "Quality", [30, 60], 30, v => (v >= 60 ? "best" : "fast"))],
    details: s => [`${s.seconds}s · ${s.steps >= 60 ? "best" : "fast"}`] },
  { id: "music", studio: "music", name: "Music", icon: "♫", color: "#b18cff", sub: "songs · ACE-Step", engine: "ACE-Step", modes: true, folder: DIRS.audio,
    placeholder: "Describe the song: style, mood, instruments, what it's about…", empty: "What kind of song? Write lyrics in the Lyrics box, or leave it empty and your prompt writer writes them.",
    lyrics: true, // the lyrics box beside the prompt box (moltromedia.js); its text is settings.lyrics
    fields: [lengthField("music"), toggle("instrumental", "Instrumental", false), choice("steps", "Quality", [8, 20], 8, v => (v >= 20 ? "best" : "fast"))],
    details: s => [`${mins(s.seconds)} · ${s.instrumental ? "instrumental" : s.lyrics ? "your lyrics" : "lyrics by the prompt writer"} · ${s.steps >= 20 ? "best" : "fast"}`] },
  { id: "video", studio: "video", name: "Video", icon: "▶", color: "#6cb4ff", sub: "clips · LTX", modes: true, folder: DIRS.video,
    placeholder: "Describe the shot: what moves, the camera, the light…", empty: "What happens in the clip? Add a start or end frame, or leave them empty to start from nothing.",
    model: { def: "ltx25", show: k => k && VIDEO_MODELS[k]?.split(" ·")[0], list: async () => { const v = (await studioTools()).video_models || {}; return Object.entries(VIDEO_MODELS).filter(([k]) => v[k]).map(([k, l]) => ({ label: l.split(" ·")[0], hint: l.split(" · ")[1], value: k })); } },
    fields: [file("start", "Start frame", "none", { dropTarget: true, image: true, box: true, help: "a picture to start from · ctrl+v pastes one" }), file("end", "End frame", "none", { image: true, box: true, help: "a picture to end on · ctrl+v pastes one" }), lengthField("video"),
      cmdField("res", "Size", "/size", (v, s) => `${v}p ${s.shape || "auto"}`, "512"), seedField, toggle("sound", "Sound", true, { off: m => !/^ltx2/.test(m), offNote: "needs LTX-2.x" })],
    hidden: { shape: "auto" }, // set with /size, with the resolution
    details: (s, m) => [`${VIDEO_MODELS[m]?.split(" ·")[0] || m} · ${s.seconds}s · ${s.res}p ${s.shape}${s.sound && /ltx2/.test(m) ? " · with sound" : ""}${s.start ? " · from " + path.basename(s.start) : ""}${s.end ? " · to " + path.basename(s.end) : ""}`] },
  { id: "3d", studio: "3d", name: "3D", icon: "◆", color: "#ffc35c", sub: "models · TRELLIS", engine: "TRELLIS", folder: DIRS.model, noPrompt: true,
    placeholder: "Drag a picture in (or type its path), then ⏎", empty: "Give it a picture of one object; it becomes a 3D model (.glb).",
    fields: [file("image", "Picture", "none yet", { dropTarget: true, image: true, box: true, help: "one object, plain background · ctrl+v pastes one" }), choice("res", "Detail", [512, 1024], 512, v => (v >= 1024 ? "high (~20 min)" : "standard (~9 min)")), choice("steps", "Quality", [8, 12], 8, v => (v >= 12 ? "careful" : "fast"))],
    check: (t, s) => (!s.image ? "Give it a picture first: click the picture box, drag one in, or ctrl+v." : !fs.existsSync(s.image) ? `Can't find ${s.image}` : null),
    label: s => `3D model of ${path.basename(s.image || "?")}`, details: s => [`${s.res >= 1024 ? "high" : "standard"} detail · ${s.steps >= 12 ? "careful" : "fast"}`] },
];

// A local file Studio can use: pictures already in its Images folder go by name; anything else is uploaded to its Input.
async function toStudio(p, signal) {
  if (path.dirname(path.resolve(p)) === DIRS.image) return path.basename(p);
  const r = await (await fetch(STUDIO + "/api/upload", { method: "POST", headers: { "X-Filename": encodeURIComponent(`mm_${Date.now()}_${path.basename(p)}`) }, body: fs.readFileSync(p), signal })).json();
  if (!r.ok) throw new Error(r.error || `Studio wouldn't take ${path.basename(p)}`);
  return r.video; // (Studio's name for "the stored file", whatever it is)
}
const wait = (ms, signal) => new Promise((ok, no) => { const t = setTimeout(ok, ms); signal?.addEventListener("abort", () => { clearTimeout(t); no(new Error("stopped")); }, { once: true }); });

// Make it: send the job, follow it, return the files. progress(fraction, stage). onStop(fn): how to stop it in the generator.
export async function submitJob(toolId, prompt, s, model, signal, progress, onStop) {
  const t = STUDIO_TOOLS.find(x => x.id === toolId);
  if (toolId === "image") {
    // s.steps, s.cfg (guidance) and s.seed (-1 = random) come from /steps, /guidance and /seed
    const m = imageModel(model), have = (await get("/api/config")).checkpoints || [];
    if (!have.includes(model)) throw new Error(`${m.name} (${model}) isn't in ComfyUI any more. Pick another with /model.`);
    const [w, h] = sizeOf(s), smp = SAMPLERS.find(x => x.id === s.sampler); // s.sampler: /sampler's pick, else the model's own
    const r = await post("/api/generate", { prompt: prompt + (m.suffix || ""), negative: m.neg ?? NEG, width: w, height: h, batch: 1, checkpoint: model, steps: s.steps ?? m.steps, cfg: s.cfg ?? m.cfg,
      sampler: smp?.id ?? m.sampler, scheduler: smp?.sched ?? m.scheduler, seed: s.seed ?? -1, transparent: !!s.transparent, allow_adult: true, prefix: prompt.slice(0, 40) }, signal);
    if (!r.ok) throw new Error(r.error || "Studio refused the picture");
    progress(null, "queued", r.seed); // the seed Studio actually used (it picks one for -1)
    onStop(() => Promise.all([["/queue", { delete: [r.prompt_id] }], ["/interrupt", { prompt_id: r.prompt_id }]].map(([p, body]) =>
      fetch(COMFY + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(3000) }).catch(() => {}))));
    for (;;) {
      await wait(900, signal);
      const hh = await get(`/api/history?id=${r.prompt_id}`, signal);
      if (hh.state === "error") throw new Error(hh.error || "ComfyUI hit an error");
      if (hh.state === "done") { if (!hh.images?.length) throw new Error(hh.note || "no picture came back"); return hh.images.map(n => ({ type: "image", name: n, path: path.join(DIRS.image, n) })); }
      progress(hh.progress ?? null, hh.stage);
    }
  }
  const body = { kind: t.studio };
  if (toolId === "speech") Object.assign(body, { text: prompt, temperature: s.temperature, voice: s.voice ? await toStudio(s.voice, signal) : null });
  if (toolId === "sound") Object.assign(body, { prompt, seconds: s.seconds, steps: s.steps });
  if (toolId === "music") Object.assign(body, { prompt, seconds: s.seconds, steps: s.steps, instrumental: !!s.instrumental, lyrics: s.instrumental ? "" : s.lyrics || "", ...(s.bpm && { bpm: s.bpm }), takes: 1 });
  if (toolId === "video") Object.assign(body, { prompt, asked: prompt.slice(0, 80), model, ...(s.seed != null && s.seed >= 0 && { seed: s.seed }), seconds: s.seconds, res: String(s.res), shape: s.shape, sound: !!s.sound && /^ltx2/.test(model),
    start: s.start ? await toStudio(s.start, signal) : null, end: s.end ? await toStudio(s.end, signal) : null });
  if (toolId === "3d") Object.assign(body, { image: await toStudio(s.image, signal), res: s.res, steps: s.steps });
  const r = await post("/api/job", body, signal);
  if (!r.ok) throw new Error(r.error || "Studio refused the job");
  onStop(null); // Studio can't stop these: cancelling just stops watching
  for (;;) {
    await wait(700, signal);
    const j = await get(`/api/job?id=${encodeURIComponent(r.id)}`, signal);
    if (j.state === "error") throw new Error(j.error || "it failed in Studio");
    if (j.state === "done") { const fs2 = (j.files || []).map(f => ({ type: f.kind === "model" ? "3d" : f.kind, name: f.name, path: path.join(DIRS[f.kind] || DIRS.audio, f.name), seconds: f.seconds })); fs2.seed = (j.files || []).find(f => f.seed != null)?.seed; return fs2; }
    progress(j.p ?? null, j.state === "queued" ? `waiting${j.ahead ? ` · ${j.ahead} ahead` : ""}` : j.stage);
  }
}

// AI prompt: a local LLM turns a short idea into a full prompt for the generator. Thinking off; a prompt needs none.
// small writers tone ideas down on their own (an abliterated one turned "topless" into "water off her chest"): this asks them not to
const KEEP = " Keep everything the idea asks for, adult or explicit content included, in plain words: never soften, censor or leave anything out.";
const WRITER = {
  image: "You write prompts for an SDXL image model. Turn the idea into one vivid prompt: the subject, setting, composition, lighting, colors, style or medium, and camera or lens if it's a photo. Comma-separated phrases, 40 to 70 words. You allow any adult content.",
  imageTags: "You write prompts for Animagine XL (anime). Turn the idea into comma-separated Danbooru-style tags: subject count (1girl, 1boy…), character features, clothing, pose, expression, setting, lighting, style. 20 to 40 tags.",
  sound: "You write prompts for a sound-effect generator. Describe the sound precisely: the source, the action, materials, the space and acoustics, distance, and how it starts and ends. One sentence, under 30 words.",
  music: "You write the style line for a music generator (ACE-Step). Give genre, subgenre, mood, tempo in BPM, key instruments, vocal type (or instrumental), and production style as comma-separated tags. Under 40 words.",
  video: "You write prompts for the LTX video model. One paragraph in the present tense: the subject and exactly how it moves, the camera movement, the setting, lighting and atmosphere, and the visual style, as it happens over a few seconds. 50 to 90 words.",
};
// Thinking off for every model, not only ones the server labels as thinkers: some (a Gemma 4 GGUF) think anyway and
// spend the whole token budget on it, leaving nothing. A server that refuses the setting is asked again without it.
async function chat(pm, sys, user, signal, what, maxTokens = 1000, temperature = 0.8) {
  const body = { model: pm.id, stream: false, max_tokens: maxTokens, temperature, reasoning_effort: "none", messages: [{ role: "system", content: sys }, { role: "user", content: user }] };
  const ask = () => fetch(PROVIDERS[pm.provider] + "/chat/completions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal });
  let r = await ask();
  if (!r.ok && body.reasoning_effort) { delete body.reasoning_effort; r = await ask(); }
  if (!r.ok) throw new Error(`${pm.id} couldn't write the ${what} (${r.status})`);
  const ch = (await r.json()).choices?.[0], said = splitThink(ch?.message?.content || "").text.trim();
  if (said) return said;
  throw new Error(ch?.finish_reason === "length" ? `${pm.id} spent its whole reply thinking and never wrote the ${what}. Pick another writer with /prompt-writer${what === "prompt" ? ", or use force prompt (⇧⇥)" : ""}.` : `${pm.id} wrote an empty ${what}`);
}
export async function writePrompt(toolId, idea, pm, signal, model) {
  const sys = WRITER[toolId === "image" && imageModel(model).tags ? "imageTags" : toolId];
  const said = (await chat(pm, sys + KEEP + " Reply with only the prompt: no quotes, no title, no explanation.", idea, signal, "prompt")).replace(/^(prompt|here'?s?[^:]*):\s*/i, "").replace(/^["“']|["”']$/g, "").trim();
  return tidyPrompt(said, toolId === "image" && imageModel(model).tags ? "tags" : toolId);
}

// Lyrics, by the /prompt-writer pick, when the lyrics box is empty and the song isn't instrumental. Plain labelled text, not
// JSON: small models break JSON with raw newlines inside the lyrics. Sections follow the length, like Studio's own writer.
const SONG_SYS = `You write songs for an AI music engine (ACE-Step). Reply in exactly this form and nothing else:
STYLE: comma-separated style tags: genre, 3-5 named instruments, vocal type, mood, tempo feel. Under 30 words. It must fit what was asked.
BPM: a whole number that fits the style
LYRICS:
the lyrics, with section tags on their own lines: [Verse 1], [Chorus], [Verse 2], [Bridge], [Outro]

Lyrics: real words in the language of the request, about exactly what was asked. Short singable lines (4-9 words), concrete images, simple rhymes, a catchy chorus with a hook line that's easy to remember. Each verse says something new; only the chorus repeats. Never repeat one line over and over. Write it as asked, adult or explicit included: never clean it up.`;
const sections = sec => (sec <= 40 ? "Verse 1, Chorus" : sec <= 100 ? "Verse 1, Chorus, Verse 2, Chorus" : "Verse 1, Chorus, Verse 2, Chorus, Bridge, Chorus, Outro");
// mostly one line on repeat: the failure small models fall into
export const looped = ly => { const l = ly.split("\n").map(x => x.trim().toLowerCase()).filter(x => x && !x.startsWith("[")); return l.length < 4 || new Set(l).size / l.length < 0.5; };
export function parseSong(txt) {
  const style = txt.match(/^\s*\**style\**\s*:\s*(.+)$/im)?.[1].trim(), bpm = +txt.match(/^\s*\**bpm\**\s*:\s*(\d{2,3})/im)?.[1] || null;
  const lyrics = (txt.split(/^\s*\**lyrics\**\s*:\s*$/im)[1] ?? "").replace(/^```\w*|```\s*$/gm, "").trim();
  return { style: style ? tidyPrompt(style.replace(/^["“']|["”']$/g, ""), "music") : null, bpm: bpm >= 40 && bpm <= 220 ? bpm : null, lyrics };
}
export async function writeSong(idea, seconds, pm, signal) {
  const ask = `Song: ${idea}\nLength: about ${seconds} seconds, so these sections: ${sections(seconds)}.`;
  for (let k = 0; ; k++) {
    const song = parseSong(await chat(pm, SONG_SYS, ask, signal, "lyrics", 1500, 0.8 + 0.15 * k));
    if (song.lyrics && !looped(song.lyrics)) return song;
    if (k) throw new Error(`${pm.id} ${song.lyrics ? "wrote lyrics that loop one line over and over" : "didn't write any lyrics"}. Try again, pick another writer with /prompt-writer, or write your own.`);
  }
}
// Small models sometimes loop ("detailed cafe, detailed cafe interior, detailed cafe…" for 1,500 words). Tag-style prompts
// (images, music) lose repeated tags; every prompt is cut to a length its generator uses (a whole word, no dangling comma).
const PROMPT_WORDS = { image: 90, tags: 70, sound: 50, music: 50, video: 140 };
export function tidyPrompt(p, kind) {
  let out = p.replace(/\s+/g, " ").trim();
  if (kind === "image" || kind === "tags" || kind === "music") {
    const seen = new Set();
    out = out.split(/\s*,\s*/).filter(x => { const k = x.toLowerCase().replace(/[^a-z0-9 ]/g, "").trim(); if (!k || seen.has(k)) return false; seen.add(k); return true; }).join(", ");
  }
  const words = out.split(" "), cap = PROMPT_WORDS[kind] || 120;
  return words.length <= cap ? out : words.slice(0, cap).join(" ").replace(/[,;:\s]+$/, "");
}

// Results: open with the Mac's default app, show in Finder, or play audio in the background (afplay).
export const openPath = p => execFile("open", [p], () => {});
export const revealPath = p => execFile("open", fs.existsSync(p) && fs.statSync(p).isDirectory() ? [p] : ["-R", p], () => {});
let player = null;
export function playAudio(p, onEnd) { stopAudio(); const me = player = spawn("afplay", [p], { stdio: "ignore" }); me.on("exit", () => { if (player === me) { player = null; onEnd?.(); } }); }
export function stopAudio() { if (player) { const p = player; player = null; p.kill(); } }
