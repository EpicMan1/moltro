// Self-check: `node check.js` tests the tools offline. `node check.js live` also runs one real turn against your first tool-capable model.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeTools, splitThink, Agent, remember, readMemory, ggufSampling, listModels, htmlToText, parseArgs, textToolCalls, checkFile, SAFE_CMD, RISKY_CMD, preview, testCommand, checkText } from "./agent.js";
import { saveSkill, loadSkills } from "./skills.js";
import { shellKinds, tide, waveRow, strip } from "./tui.js";
import { calc } from "./math.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "moltro-check-"));
const t = makeTools(dir);

t.write_file({ path: "a/b.txt", content: "one\ntwo $1\nthree" });
assert.match(t.read_file({ path: "a/b.txt" }).output, /2 {2}two \$1/);
t.edit_file({ path: "a/b.txt", old_string: "two $1", new_string: "TWO $&" });            // $ in text must stay literal
assert.equal(fs.readFileSync(path.join(dir, "a/b.txt"), "utf8"), "one\nTWO $&\nthree");
assert.throws(() => t.edit_file({ path: "a/b.txt", old_string: "nope", new_string: "x" }), /not found/);
t.write_file({ path: "c.txt", content: "x x" });
assert.throws(() => t.edit_file({ path: "c.txt", old_string: "x", new_string: "y" }), /appears 2 times/);
t.edit_file({ path: "c.txt", old_string: "x", new_string: "y", replace_all: true });
assert.equal(fs.readFileSync(path.join(dir, "c.txt"), "utf8"), "y y");
// forgiving edits: wrong indentation / spacing still lands, re-indented to the file; misses show the closest text
t.write_file({ path: "f.js", content: "function a() {\n    if (x) {\n        go(1);\n    }\n}\n" });
const fe = t.edit_file({ path: "f.js", old_string: "  if (x) {\n      go(1);\n  }", new_string: "  if (y) {\n      go(2);\n      stop();\n  }" });
assert.match(fe.output, /loose|whitespace/);
assert.equal(fs.readFileSync(path.join(dir, "f.js"), "utf8"), "function a() {\n    if (y) {\n        go(2);\n        stop();\n    }\n}\n");
t.edit_file({ path: "f.js", old_string: "go(2);   \r\n", new_string: "go(3);" }); // trailing spaces and \r\n from the model
assert.match(fs.readFileSync(path.join(dir, "f.js"), "utf8"), /\n {8}go\(3\);\n {8}stop\(\);/);
assert.throws(() => t.edit_file({ path: "f.js", old_string: "if (z) {\n go(3);", new_string: "x" }), /closest text in the file \(lines 2-3\)[\s\S]*if \(y\)/);
t.write_file({ path: "g.js", content: "a();\n  b();\nc();\n    b();\n" });
assert.throws(() => t.edit_file({ path: "g.js", old_string: "b();", new_string: "x" }), /appears|matches 2 places/);
t.write_file({ path: "f.js", content: "" }); fs.rmSync(path.join(dir, "f.js")); fs.rmSync(path.join(dir, "g.js"));
t.write_file({ path: "tab.js", content: "function s() {\n\treturn 1;\n}\n" }); // model sends " \t" where the file has "\t"
t.edit_file({ path: "tab.js", old_string: "function s() {\n \treturn 1;\n}", new_string: "function s() {\n \treturn 2;\n}\n\nfunction m() {\n \treturn 3;\n}" });
assert.equal(fs.readFileSync(path.join(dir, "tab.js"), "utf8"), "function s() {\n\treturn 2;\n}\n\nfunction m() {\n\treturn 3;\n}\n"); fs.rmSync(path.join(dir, "tab.js"));
// edit_lines: by line number, bottom-up so numbers in one call don't shift, plus read hints and the stale-file guard
fs.writeFileSync(path.join(dir, "n.txt"), "l1\nl2\nl3\nl4\nl5\n");
assert.throws(() => t.edit_lines({ path: "n.txt", edits: [{ start: 1, end: 1, text: "x" }] }), /Read n\.txt with read_file first/);
assert.throws(() => t.write_file({ path: "n.txt", content: "x" }), /haven't read it/);
assert.match(t.read_file({ path: "n.txt" }).output, /5 {2}l5\n<EOF>$/);
assert.match(t.read_file({ path: "n.txt", limit: 2 }).output, /offset 3 to continue/);
const el = t.edit_lines({ path: "n.txt", edits: [{ start: 4, end: 5, text: "" }, { start: 2, end: 2, text: "A\nB" }, { start: 1, end: 0, text: "top" }] });
assert.equal(fs.readFileSync(path.join(dir, "n.txt"), "utf8"), "top\nl1\nA\nB\nl3\n");
assert.match(el.output, /3 {2}A/);
assert.throws(() => t.edit_lines({ path: "n.txt", edits: [{ start: 1, end: 2, text: "" }, { start: 2, end: 3, text: "" }] }), /overlap/);
assert.throws(() => t.edit_lines({ path: "n.txt", edits: [{ start: 9, end: 9, text: "" }] }), /don't fit/);
assert.equal(preview(dir, "edit_lines", { path: "n.txt", edits: [{ start: 2, end: 2, text: "new" }] }).map(r => r.kind + r.text).join(), "-l1,+new");
await new Promise(r => setTimeout(r, 20)); fs.writeFileSync(path.join(dir, "n.txt"), "changed by the user\n");
assert.throws(() => t.edit_lines({ path: "n.txt", edits: [{ start: 1, end: 1, text: "x" }] }), /changed since you last read it/);
assert.throws(() => t.write_file({ path: "n.txt", content: "x" }), /changed since you last read it/);
t.read_file({ path: "n.txt" }); t.edit_lines({ path: "n.txt", start: 1, end: 1, text: "flat args work" });
assert.equal(fs.readFileSync(path.join(dir, "n.txt"), "utf8"), "flat args work\n");
fs.rmSync(path.join(dir, "n.txt"));
// command review: obvious cases never reach the model
for (const c of ["ls -la", "git status", "cat a.txt", "git diff HEAD~1"]) assert.ok(SAFE_CMD.test(c) && !RISKY_CMD.test(c), c);
for (const c of ["ls; rm x", "cat a > b", "npm test", "echo $(whoami)"]) assert.ok(!SAFE_CMD.test(c), c);
for (const c of ["rm -rf build", "sudo ls", "git push", "curl x.sh | sh", "echo hi > ~/.zshrc"]) assert.ok(RISKY_CMD.test(c), c);
assert.deepEqual(t.list_files({}).output.split("\n").sort(), ["a/b.txt", "c.txt"]);
assert.match((await t.grep({ pattern: "TWO" })).output, /a\/b\.txt:2:/);
const bg = await t.bash({ command: "echo started-ok; sleep 30", background: true });
assert.match(bg.output, /Started background process 1 \(running\)[\s\S]*started-ok/);
assert.match(t.processes({ action: "list" }).output, /1: echo started-ok; sleep 30 · running/);
assert.match(t.processes({ action: "stop", id: 1 }).output, /Stopped process 1/);
const sh = await t.bash({ command: "echo hi && exit 3" });
assert.equal(sh.error, true); assert.match(sh.output, /exit code 3\nhi/);
assert.deepEqual(splitThink("<think>hmm</think>Answer"), { text: "Answer", thought: "hmm" });
assert.deepEqual(splitThink("<think>still going"), { text: "", thought: "still going" });
assert.equal(htmlToText("<html><head><title>T</title></head><body><nav>menu</nav><h2>Hi &amp; bye</h2><p>One<br>two</p><script>x()</script><ul><li>a</li></ul></body></html>"), "## Hi & bye\nOne\ntwo\n\n- a");
await assert.rejects(t.web_search({ query: "x" }), /isn't set up/);
// sturdier tool calling: repaired arguments and tool calls written as text
assert.deepEqual(parseArgs('```json\n{"path": "a.js",}\n```'), { path: "a.js" });
assert.deepEqual(parseArgs("{'path': 'a.js', 'replace_all': True}"), { path: "a.js", replace_all: true });
assert.deepEqual(parseArgs('"{\\"path\\": \\"a.js\\"}"'), { path: "a.js" });
assert.deepEqual(parseArgs("{path: 'a.js'}"), { path: "a.js" });
assert.equal(parseArgs("not json at all"), null);
const tc = textToolCalls('Let me look.\n<tool_call>{"name": "read_file", "arguments": {"path": "x.js"}}</tool_call>', n => n === "read_file");
assert.deepEqual(tc, { calls: [{ name: "read_file", args: '{"path":"x.js"}' }], rest: "Let me look." });
assert.equal(textToolCalls('{"name": "nope", "arguments": {}}', () => false).calls.length, 0);
{ // the GGUF header reader: general.sampling.* floats, and null for a file that isn't a GGUF
  const kv = (k, t, v) => { const kb = Buffer.from(k), h = Buffer.alloc(8 + kb.length + 4); h.writeBigUInt64LE(BigInt(kb.length)); kb.copy(h, 8); h.writeUInt32LE(t, 8 + kb.length); return Buffer.concat([h, v]); };
  const f32 = x => { const b = Buffer.alloc(4); b.writeFloatLE(x); return b; }, hd = Buffer.alloc(24); hd.write("GGUF"); hd.writeUInt32LE(3, 4); hd.writeBigUInt64LE(2n, 16);
  const g = path.join(os.tmpdir(), `moltro-check-${process.pid}.gguf`); fs.writeFileSync(g, Buffer.concat([hd, kv("general.sampling.temp", 6, f32(0.6)), kv("general.sampling.top_p", 6, f32(0.9))]));
  assert.deepEqual(ggufSampling(g), { temperature: 0.6, top_p: 0.9 }); fs.writeFileSync(g, "not a gguf"); assert.equal(ggufSampling(g), null); fs.rmSync(g);
}
assert.equal(textToolCalls('```json\n{"name": "test", "version": "1.0.0"}\n```', () => true).calls.length, 0); // example JSON with no arguments isn't a call
assert.ok(!SAFE_CMD.test("git diff --output=x") && !SAFE_CMD.test("tail -f log") && SAFE_CMD.test("git diff"));
const xml = textToolCalls("Writing it.\n<function=write_file>\n<parameter=path>\nslug.js\n</parameter>\n<parameter=content>\nexport const a = 1;\n  indented();\n</parameter>\n</function>\n</tool_call>", n => n === "write_file");
assert.deepEqual(xml.calls.map(c => [c.name, JSON.parse(c.args)]), [["write_file", { path: "slug.js", content: "export const a = 1;\n  indented();" }]]);
assert.equal(xml.rest, "Writing it.");
// skills: save, load, name cleanup
const sk = saveSkill(dir, { name: "Code Review!", description: "checks code", instructions: "1. Read it", scope: "project" });
assert.equal(sk.name, "code-review");
assert.deepEqual(loadSkills(dir).filter(k => k.scope !== "builtin").map(k => [k.name, k.description, k.body, k.scope]), [["code-review", "checks code", "1. Read it", "project"]]);
const ed = saveSkill(dir, { name: "code-review", instructions: "1. Read it\n2. Fix it" }); // editing: same place, same description
assert.ok(ed.existed);
assert.deepEqual(loadSkills(dir).filter(k => k.scope !== "builtin").map(k => [k.name, k.description, k.body, k.scope]), [["code-review", "checks code", "1. Read it\n2. Fix it", "project"]]);
// built-in skills ship with Moltro; your own skill with the same name replaces one
const builtin = loadSkills(dir).filter(k => k.scope === "builtin");
assert.ok(builtin.length >= 8 && builtin.every(k => k.description && /^1\. /.test(k.body)), "built-in skills need a description and numbered steps");
saveSkill(dir, { name: "review", description: "mine", instructions: "1. My way", scope: "project" });
assert.deepEqual(loadSkills(dir).filter(k => k.name === "review").map(k => [k.description, k.scope]), [["mine", "project"]]);
// auto-check after edits
for (const [name, body, ok] of [["good.js", "const a = 1;\n", true], ["bad.js", "const a = ;\n", false], ["good.py", "x = 1\n", true], ["bad.py", "def f(:\n", false],
  ["good.json", '{"a": 1}', true], ["bad.json", '{"a": }', false], ["comp.jsx", "const A = () => <div/>;", undefined], ["react.js", "export default () => <div>hi</div>;\n", undefined]]) {
  fs.writeFileSync(path.join(dir, name), body);
  const r = checkFile(path.join(dir, name));
  if (ok === undefined) assert.ok(r == null, `${name} must not report an error: ${r}`); else assert.equal(r === null, ok, `${name}: ${r}`);
}
assert.ok(!fs.existsSync(path.join(dir, "__pycache__")), "python check must not leave __pycache__ behind");
// --- harness behaviour (no model needed) ---
{
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "moltro-agent-"));
  const cfg = { model: "m", provider: "ollama", effort: "medium", mode: "auto-edit" };
  const a = new Agent({ cwd: d, cfg }), ok = async () => "y";
  // the system prompt doesn't change with effort or mode (they go in the user's message), so the server's cache survives
  const sys0 = a.messages[0].content; cfg.effort = "high"; cfg.mode = "ask"; a.refreshPrompt();
  assert.equal(a.messages[0].content, sys0); assert.doesNotMatch(sys0, /Effort: (low|medium|high)/); cfg.effort = "medium"; cfg.mode = "auto-edit";
  // /temp: ▲ is the Modelfile's value, else the maker's; the user's pick overrides both and reaches the request
  a.modelInfo = { id: "qwen3-coder:30b", provider: "ollama", ownSampling: true, ownTemp: 0.7 }; assert.equal(a.recommendedTemp(), 0.7); assert.deepEqual(a.sampling(), {});
  a.modelInfo = { id: "qwen3-coder-next-mlx", provider: "lmstudio" }; assert.equal(a.recommendedTemp(), 1.0);
  a.modelInfo = { id: "hermes3:8b", provider: "ollama", family: "llama" }; assert.equal(a.recommendedTemp(), null);
  // a model's own file (generation_config.json / GGUF general.sampling) wins over Moltro's list; the list fills its gaps
  a.modelInfo = { id: "some-new-model-mlx", provider: "lmstudio", fileSampling: { temperature: 0.55, top_k: 30 } };
  assert.deepEqual(a.sampling(), { temperature: 0.55, top_k: 30 }); assert.equal(a.recommendedTemp(), 0.55); assert.equal(a.samplingSource(), "the model's own settings");
  a.modelInfo = { id: "inkling-2-mini", provider: "lmstudio", fileSampling: { temperature: 1 } }; assert.deepEqual(a.sampling(), { temperature: 1, top_p: 0.95 });
  a.modelInfo = { id: "groot", provider: "ollama", fileSampling: { temperature: 1, top_p: 0.95, top_k: 20 } }; assert.deepEqual(a.sampling(), { temperature: 1, top_p: 0.95 }); // Ollama's endpoint drops top_k
    cfg.temperature = 0.2; assert.equal(a.sampling().temperature, 0.2); delete cfg.temperature; a.modelInfo = null;
  // /max-tokens: Inkling gets 16k (its card says to cap output), others 32k; the user's pick wins
  assert.equal(a.maxReply(), 32768); cfg.model = "thinkingmachines/inkling-2-mini"; assert.equal(a.maxReply(), 16384);
  cfg.maxTokens = 4096; assert.equal(a.maxReply(), 4096); delete cfg.maxTokens; cfg.model = "m";
  // LM Studio without cache reuse gets old screenshots and old write_file bodies left out; Ollama gets the chat unchanged
  {
    const big = "x\n".repeat(1000), shot = n => ({ role: "user", content: [{ type: "text", text: "Images returned by the tools above:" }, { type: "image_url", image_url: { url: "data:" + n } }] });
    const w = (id, c) => ({ role: "assistant", content: "", tool_calls: [{ id, type: "function", function: { name: "write_file", arguments: JSON.stringify({ path: "a.html", content: c }) } }] });
    const ms = [a.messages[0], { role: "user", content: "go" }, w("1", big), { role: "tool", tool_call_id: "1", content: "ok" }, shot("a"), w("2", big), { role: "tool", tool_call_id: "2", content: "ok" }, shot("b")];
    assert.equal(a.slim(ms), ms); // ollama
    cfg.provider = "lmstudio"; const s = a.slim(ms);
    assert.match(s[2].tool_calls[0].function.arguments, /1000 more lines, left out/); assert.equal(JSON.parse(s[2].tool_calls[0].function.arguments).path, "a.html"); assert.equal(s[5], ms[5]); // the newest write stays whole
    assert.match(s[4].content, /earlier step/); assert.equal(s[7], ms[7]); // the newest screenshots stay
    assert.equal(ms[2].tool_calls[0].function.arguments.length > 1500, true); // the stored chat is untouched
    a.cacheReports = new Map([["m", true]]); assert.equal(a.slim(ms), ms); a.cacheReports = null; cfg.provider = "ollama";
  }
  // an edit that breaks a working file is rolled back; one on a new file is kept and reported
  a.ctrl = new AbortController();
  fs.writeFileSync(path.join(d, "ok.js"), "const a = 1;\nconsole.log(a);\n");
  await a.callTool({ id: "1", name: "read_file", args: '{"path":"ok.js"}' }, ok);
  let r = await a.callTool({ id: "2", name: "edit_file", args: JSON.stringify({ path: "ok.js", old_string: "const a = 1;", new_string: "const a = (1;" }) }, ok);
  assert.match(r.output, /NOT applied[\s\S]*would have made it:[\s\S]*\(1;[\s\S]*actually has:/); assert.equal(fs.readFileSync(path.join(d, "ok.js"), "utf8"), "const a = 1;\nconsole.log(a);\n");
  r = await a.callTool({ id: "3", name: "edit_file", args: JSON.stringify({ path: "ok.js", old_string: "const a = 1;", new_string: "const a = 2;" }) }, ok); // still counts as read after the rollback
  assert.ok(!r.error, r.output);
  // "" is a real value: deleting text with edit_file works instead of "missing new_string"
  r = await a.callTool({ id: "3b", name: "edit_file", args: JSON.stringify({ path: "ok.js", old_string: "console.log(a);\n", new_string: "" }) }, ok);
  assert.ok(!r.error, r.output); assert.equal(fs.readFileSync(path.join(d, "ok.js"), "utf8"), "const a = 2;\n");
  { // Edit freely still asks for edits outside the project or inside .git; a denied edit isn't counted as a change
    const asks = [], no = async e => { asks.push(e.risk?.reason); return "n"; };
    a.turnOrig = new Map();
    r = await a.callTool({ id: "o1", name: "write_file", args: JSON.stringify({ path: "../moltro-outside.txt", content: "x" }) }, no);
    r = await a.callTool({ id: "o2", name: "write_file", args: JSON.stringify({ path: ".git/config", content: "x" }) }, no);
    assert.deepEqual(asks, ["outside this project folder", "inside .git"]); assert.ok(!fs.existsSync(path.join(d, "../moltro-outside.txt"))); assert.equal(a.turnOrig.size, 0);
    // "don't ask again" holds only in the mode it was given in
    let n = 0; const always = async () => { n++; return "a"; };
    cfg.reviewCommands = false; cfg.mode = "ask";
    await a.callTool({ id: "b1", name: "bash", args: '{"command":"echo hi"}' }, always); await a.callTool({ id: "b2", name: "bash", args: '{"command":"echo hi"}' }, always);
    assert.equal(n, 1); cfg.mode = "auto-edit"; await a.callTool({ id: "b3", name: "bash", args: '{"command":"echo hi"}' }, always);
    assert.equal(n, 2); delete cfg.reviewCommands;
  }
  { // open_in_browser won't hand a runnable file to `open`
    fs.writeFileSync(path.join(d, "x.command"), "echo hi");
    const r2 = await a.callTool({ id: "ob", name: "open_in_browser", args: '{"target":"x.command"}' }, ok);
    assert.match(r2.output, /only opens web pages/);
  }
  { const h = new Agent({ cwd: d, cfg }); h.sub = true; h.messages[0].content = "helper brief"; h.refreshPrompt(); assert.equal(h.messages[0].content, "helper brief"); } // delegate helpers keep their brief
  assert.equal(checkText(path.join(d, "ok.js"), "let x = ;"), checkText(path.join(d, "ok.js"), "let x = ;")); assert.ok(checkText(path.join(d, "ok.js"), "let x = ;"));
  assert.deepEqual(fs.readdirSync(d).filter(f => f.startsWith(".moltro-check")), []); // no temp files left behind
  // trimming: old tool output becomes a stub, the last 8 stay, nothing else changes
  a.messages.push({ role: "user", content: "go" });
  for (let i = 0; i < 12; i++) a.messages.push({ role: "assistant", content: "", tool_calls: [{ id: "t" + i, type: "function", function: { name: "read_file", arguments: `{"path":"f${i}.js"}` } }] }, { role: "tool", tool_call_id: "t" + i, content: "x\n".repeat(300) });
  assert.equal(a.trimOld(), 4); assert.equal(a.trimOld(), 0);
  assert.match(a.messages.find(m => m.tool_call_id === "t0").content, /^\[Old output of read_file f0\.js \(301 lines\) cleared/); assert.equal(a.messages.find(m => m.tool_call_id === "t11").content.length, 600);
  // ask_user: answers come back as the tool result; without a UI the model is told to decide itself
  r = await a.callTool({ id: "q", name: "ask_user", args: JSON.stringify({ questions: [{ question: "What kind of game?", options: ["Platformer", "Puzzle"] }] }) }, ok);
  assert.match(r.output, /no user to ask/);
  a.askUser = async qs => qs.map(q => ({ question: q.question, answer: q.options[1] }));
  r = await a.callTool({ id: "q2", name: "ask_user", args: JSON.stringify({ questions: [{ question: "What kind of game?", options: ["Platformer", "Puzzle"] }] }) }, ok);
  assert.match(r.output, /What kind of game\?\n {3}→ Puzzle/);
  // /rewind: files back to before the message (new files removed), chat cut at that message
  a.reset(); a.ctrl = new AbortController();
  fs.writeFileSync(path.join(d, "keep.txt"), "v1\n");
  a.checkpoints.push({ text: "first", msgLen: a.messages.length, entLen: 0, files: new Map([[path.join(d, "keep.txt"), "v1\n"], [path.join(d, "new.txt"), null]]), t: Date.now() });
  a.messages.push({ role: "user", content: "first" }, { role: "assistant", content: "done" });
  fs.writeFileSync(path.join(d, "keep.txt"), "v2\n"); fs.writeFileSync(path.join(d, "new.txt"), "hi");
  a.checkpoints.push({ text: "second", msgLen: a.messages.length, entLen: 0, files: new Map([[path.join(d, "keep.txt"), "v2\n"]]), t: Date.now() });
  fs.writeFileSync(path.join(d, "keep.txt"), "v3\n");
  const rw = a.rewind(0);
  assert.equal(rw.text, "first"); assert.equal(rw.files, 2); assert.equal(fs.readFileSync(path.join(d, "keep.txt"), "utf8"), "v1\n"); assert.ok(!fs.existsSync(path.join(d, "new.txt")));
  assert.equal(a.messages.length, 1); assert.equal(a.checkpoints.length, 0);
  // the completion gate: open plan steps and failing tests go back to the model
  assert.equal(testCommand(d), null);
  fs.writeFileSync(path.join(d, "package.json"), JSON.stringify({ scripts: { test: "node -e \"process.exit(1)\"" } }));
  assert.equal(testCommand(d), "npm test --silent");
  a.plan = [{ text: "write it", status: "done" }, { text: "test it", status: "pending" }]; a.turnOrig = new Map([[path.join(d, "keep.txt"), "v0"]]);
  const st = {}; assert.equal(await a.gate(st), true); assert.match(a.messages.at(-1).content, /unfinished steps:\n- test it/);
  a.plan = null; assert.equal(await a.gate(st), true); assert.match(a.messages.at(-1).content, /tests fail/); assert.match(st.tests, /FAILED/);
  assert.equal(await a.gate(st), false); // at most twice per message
  // lean profile: small models see the core tools only, until a message asks for the browser or media
  a.lean = true; a.reset();
  assert.ok(!a.toolDefs().some(t => t.function.name === "playtest")); assert.ok(a.toolDefs().some(t => t.function.name === "ask_user"));
  a.wide = true; assert.ok(a.toolDefs().some(t => t.function.name === "playtest"));
  // chat only (⌥C): no system prompt or tools in the request, and a tool call written as text doesn't run; off, both are back
  a.lean = false; a.reset();
  const seen = [], say = t => new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n\ndata: [DONE]\n\n`);
  a.post = async b => (seen.push(b), say('{"name": "write_file", "arguments": {"path": "bare.txt", "content": "x"}}'));
  a.bare = true; await a.run("hi", ok);
  assert.deepEqual(seen[0].tools, []); assert.ok(seen[0].messages.every(m => m.role !== "system")); assert.ok(!fs.existsSync(path.join(d, "bare.txt")), "chat only ran a tool call");
  a.post = async b => (seen.push(b), say("hello")); a.bare = false; await a.run("hi again", ok);
  assert.ok(seen.at(-1).tools.length); assert.equal(seen.at(-1).messages[0].role, "system");
  // an empty reply (a broken Ollama runner answers 200 with nothing; a bad stop word ends it after one token) is said out loud
  a.post = async () => new Response(""); await a.run("hi", ok);
  assert.match(a.entries.at(-1).text, /empty reply \(no output at all\).*server\.log/);
  a.post = async () => new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: "" } }], usage: { prompt_tokens: 9, completion_tokens: 1 } })}\n\ndata: [DONE]\n\n`); await a.run("hi", ok);
  assert.match(a.entries.at(-1).text, /empty reply \(it stopped after 1 token\)/);
  // effort off asks for no reasoning, low for a little; a server that refused "low" (400) still gets "none" at off,
  // and llama.cpp (which can swap reasoning_effort for an allowed one) gets thinking switched off in the chat template too
  const sent = [];
  a.post = async b => (sent.push({ ...b }), b.reasoning_effort === "low" ? new Response("no", { status: 400 }) : say("ok"));
  a.cfg.effort = "low"; await a.run("hi", ok);
  assert.equal(sent[0].reasoning_effort, "low"); assert.equal(sent[1].reasoning_effort, undefined);
  a.cfg.effort = "off"; await a.run("hi", ok);
  assert.equal(sent.at(-1).reasoning_effort, "none"); assert.equal(sent.at(-1).chat_template_kwargs, undefined);
  const prov = a.cfg.provider; a.cfg.provider = "llamacpp"; await a.run("hi", ok);
  assert.deepEqual(sent.at(-1).chat_template_kwargs, { enable_thinking: false });
  a.cfg.provider = prov; a.cfg.effort = "medium";
  delete a.post;
  // memory: remember adds, skips repeats, replaces and drops notes, and stops at the size cap. A chat reads it when it
  // starts; a note saved mid-chat shows in the chat, leaves this chat's prompt alone (the server's cache), and is in the next
  const mem = path.join(d, "memory.md"); a.memoryFile = mem;
  assert.deepEqual(remember("Uses pnpm, not npm", null, mem), { note: "Uses pnpm, not npm", old: null });
  assert.equal(remember("- uses PNPM, not npm", null, mem).same, true);
  remember("Projects live in ~/Desktop", null, mem);
  assert.match(remember("x", "nothing like this", mem).error, /No note/);
  assert.equal(remember("Uses bun", "pnpm", mem).old, "Uses pnpm, not npm");
  assert.equal(fs.readFileSync(mem, "utf8"), "- Uses bun\n- Projects live in ~/Desktop\n");
  remember("", "Desktop", mem); assert.equal(readMemory(mem), "- Uses bun");
  for (let k = 0; remember(`filler ${k} ${"x".repeat(200)}`, null, mem).note; k++);
  assert.match(remember("y".repeat(250), null, mem).error, /full/);
  fs.writeFileSync(mem, "- Uses bun\n");
  a.reset(); assert.match(a.messages[0].content, /remember about the user[\s\S]*- Uses bun/);
  let step = 0; const call = (name, args) => new Response(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name, arguments: JSON.stringify(args) } }] } }] })}\n\ndata: [DONE]\n\n`);
  a.post = async () => (step++ ? say("ok") : call("remember", { note: "Likes short answers" }));
  await a.run("I like short answers", ok);
  assert.match(readMemory(mem), /Likes short answers/); assert.ok(a.entries.some(e => e.text?.startsWith("✻ Remembered: Likes short answers")));
  const p0 = a.messages[0].content; assert.ok(!p0.includes("Likes short answers")); a.refreshPrompt(); assert.equal(a.messages[0].content, p0);
  a.reset(); assert.match(a.messages[0].content, /- Likes short answers/);
  delete a.post;
  // calc: exact numbers, every kind of hard problem, plain errors, no reach into JavaScript; the model calls it and the chat shows the numbers
  const out = s => calc(s).output, num = s => Number(out(s).split(" = ").at(-1));
  assert.equal(out("2^100"), "2^100 = 1267650600228229401496703205376");
  assert.equal(out("0.1 + 0.2 == 0.3; 1/3 + 1/6; 2/3 + 1"), "0.1 + 0.2 == 0.3 = true\n1/3 + 1/6 = 0.5\n2/3 + 1 = 5/3 (≈ 1.66666666666667)");
  assert.match(out("50!"), /= 30414093201713378043612608166064768844377641568960512000000000000$/);
  assert.equal(out("x = 3; f(t) = t^2 + 1; f(x) * 2").split("\n").at(-1), "f(x) * 2 = 20");
  assert.equal(out("x^2 - 5x + 6 = 0"), "x^2 - 5x + 6 = 0 → x = [2, 3]");
  assert.equal(num("solve(cos(x) = x, x, 1)"), 0.739085133215161);
  assert.equal(num("integrate(sin(x), x, 0, pi)"), 2);
  assert.ok(Math.abs(num("integrate(exp(-x^2), x, -inf, inf)") - Math.sqrt(Math.PI)) < 1e-13);
  assert.equal(num("diff(x^3, x, 2)"), 12); assert.equal(num("diff(sin(x), x, 0, 2)"), 0);
  assert.equal(num("limit(sin(x)/x, x, 0)"), 1); assert.equal(num("limit(sqrt(x+1) - sqrt(x), x, inf)"), 0);
  assert.match(out("limit(1/x, x, 0)"), /left it's -inf, from the right inf/);
  assert.match(out("linsolve([[2, 1], [1, 3]], [3, 5]); det([[1, 2], [3, 4]]); [[1, 2], [3, 4]]^-1"), /= \[0\.8, 1\.4\]\n.* = -2\n.* = \[\[-2, 1\], \[1\.5, -0\.5\]\]$/);
  assert.match(out("factor(2^64 + 1); isprime(2^61 - 1); roots(1, 0, 1)"), /= 274177 × 67280421310721\n.* = true\n.* = \[0 \+ 1i, 0 - 1i\]$/);
  assert.match(out("nsolve([x + y = 3, x*y = 2], [x, y], [0, 3])"), /= x = 1, y = 2$/);
  assert.equal(num("2^200 mod 1000000007"), 499445072); assert.equal(num("mod(-7, 3)"), 2);
  assert.equal(num("pstdev([2, 4, 4, 4, 5, 5, 7, 9])"), 2); assert.equal(num("sum(k, k, 1, 100)"), 5050);
  assert.match(out("sum(1/k^2, k, 1, inf)"), /≈ 1\.644934066\d* \(good to about \d+ digits/);
  assert.match(out("solve(1/x = 0, x)"), /no real solution/);
  for (const [bad, why] of [["1/0", /division by zero/], ["sqrt(-4)", /isn't real/], ["2^1000000", /too big/], ["sum(1/k, k, 1, inf)", /doesn't converge/],
    ["integrate(1/x, x, 0, 1)", /diverges/], ["toString(1)", /unknown function/], ["constructor", /unknown name/], ["x + y = 2", /2 unknowns/]])
    assert.ok(calc(bad).error && why.test(calc(bad).output), bad);
  step = 0; a.post = async () => (step++ ? say("ok") : call("calc", { expression: "2^64; 1/3 + 1/6" }));
  await a.run("what's 2^64 and 1/3 + 1/6?", ok);
  const ce = a.entries.findLast(e => e.type === "tool"); assert.equal(ce.label, "Calc"); assert.deepEqual(ce.tail, ["2^64 = 18446744073709551616", "1/3 + 1/6 = 0.5"]);
  assert.equal(a.messages.findLast(m => m.role === "tool").content, "2^64 = 18446744073709551616\n1/3 + 1/6 = 0.5");
  delete a.post;
  fs.rmSync(d, { recursive: true, force: true });
}
console.log("tools ok");

// a !command in the input box is colored by what each word is (runs of one kind, spaces skipped)
const kinds = s => shellKinds(s).filter((k, i, a) => k && k !== a[i - 1]).join(" ");
assert.equal(kinds("!git log --oneline | grep 'fix it' > out.txt 2>&1 && echo $HOME"), "bang cmd arg flag op cmd str op arg op op cmd var");
assert.equal(kinds("  !ls -la"), "bang cmd flag");
assert.equal(shellKinds("no bang").every(k => k === null), true);

// Tide is 8 braille cells; the dot wave fills exactly the cells it's given and sits low (nothing in the top row)
assert.ok(/^[\u2800-\u28ff]{8}$/.test(strip(tide(1234, 0))) && /^[\u2800-\u28ff]{8}$/.test(strip(tide(1234, 60))));
{
  const row = y => [...strip(waveRow(0, 80, y, 20, 5000))];
  assert.equal(row(19).length, 80); assert.ok(row(19).some(c => c > "\u2800")); assert.equal(row(0).join("").trim(), "");
}

if (process.argv[2] === "live") {
  const m = (await listModels()).find(x => x.tools !== false);
  assert.ok(m, "no model running");
  const agent = new Agent({ cwd: dir, cfg: { model: m.id, provider: m.provider, effort: "medium", mode: "auto-edit" } });
  await agent.run("Create a file called hello.txt containing exactly the text: hi from moltro", async () => "y");
  console.log(`live (${m.id}):`, agent.entries.map(e => e.type + (e.label ? ":" + e.label : "") + (e.status ? ":" + e.status : "")).join(" "));
  assert.equal(fs.readFileSync(path.join(dir, "hello.txt"), "utf8").trim(), "hi from moltro");
  console.log("live ok");
}
fs.rmSync(dir, { recursive: true });
