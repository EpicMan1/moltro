// Skills: reusable instructions you call with @name. One markdown file each:
//   <moltro>/skills/<name>.md             built in, ships with Moltro
//   ~/.moltro/skills/<name>.md            available everywhere
//   <project>/.moltro/skills/<name>.md    only in that project (wins over a global one with the same name)
// Later ones win, so your own skill with a built-in's name replaces it.
// File format: optional front matter with a description, then the instructions.
//   ---
//   description: Review code for bugs
//   ---
//   1. Read the files the user names...
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const GLOBAL_SKILLS = path.join(os.homedir(), ".moltro/skills");
export const BUILTIN_SKILLS = path.join(path.dirname(fileURLToPath(import.meta.url)), "skills");
const projectDir = cwd => path.join(cwd, ".moltro/skills");
export const skillName = s => String(s || "").toLowerCase().trim().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);

function parse(file, scope) {
  const raw = fs.readFileSync(file, "utf8");
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(raw);
  const description = m ? (/^description:\s*(.*)$/m.exec(m[1])?.[1] || "").trim() : "";
  return { name: path.basename(file, ".md"), description, body: (m ? m[2] : raw).trim(), path: file, scope };
}
export function loadSkills(cwd) {
  const out = new Map();
  for (const [dir, scope] of [[BUILTIN_SKILLS, "builtin"], [GLOBAL_SKILLS, "global"], [projectDir(cwd), "project"]]) {
    let files = [];
    try { files = fs.readdirSync(dir).filter(f => f.endsWith(".md")); } catch {}
    for (const f of files) try { out.set(path.basename(f, ".md"), parse(path.join(dir, f), scope)); } catch {}
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}
export function saveSkill(cwd, { name, description, instructions, scope }) {
  const n = skillName(name);
  const old = loadSkills(cwd).find(k => k.name === n); // editing keeps the skill where it is, and its description unless a new one is given
  scope ||= old?.scope === "project" ? "project" : "global"; // changing a built-in saves your own copy, which replaces it
  description ||= old?.description || "";
  if (!n) throw new Error("the skill needs a name (letters, numbers, dashes)");
  if (!String(instructions || "").trim()) throw new Error("the skill needs instructions");
  const dir = scope === "project" ? projectDir(cwd) : GLOBAL_SKILLS;
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, n + ".md");
  const existed = fs.existsSync(file);
  fs.writeFileSync(file, `---\ndescription: ${String(description).replace(/\n/g, " ").trim()}\n---\n${String(instructions).trim()}\n`);
  return { name: n, file, existed };
}
