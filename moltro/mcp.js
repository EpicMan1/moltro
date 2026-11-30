// Minimal MCP client: starts each server in ~/.moltro/mcp.json and talks JSON-RPC 2.0 over its stdin/stdout,
// one message per line. Same config format as Claude, LM Studio and Cursor: { "mcpServers": { name: { command, args, env } } }.
// ponytail: stdio servers only; add the HTTP transport if a server you want only offers a URL.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

export const MCP_CONFIG = path.join(os.homedir(), ".moltro/mcp.json");
export function loadMcpConfig() {
  try { return JSON.parse(fs.readFileSync(MCP_CONFIG, "utf8")).mcpServers || {}; } catch { return {}; }
}
// Tool names the model sees: server__tool, limited to what OpenAI-style function names allow.
export const mcpFnName = (server, tool) => `${server}__${tool}`.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);

export class McpServer {
  constructor(name, spec) {
    Object.assign(this, { name, spec, tools: [], status: "starting", error: null, stderr: "", pending: new Map(), nextId: 1 });
  }
  async start() {
    if (!this.spec.command) return this.fail("only command-based (stdio) servers are supported");
    this.proc = spawn(this.spec.command, this.spec.args || [], { env: { ...process.env, ...(this.spec.env || {}) }, cwd: this.spec.cwd, stdio: ["pipe", "pipe", "pipe"] });
    this.proc.on("error", e => this.fail(e.message));
    this.proc.on("exit", code => this.status !== "stopped" && this.fail(`stopped (exit ${code})`));
    this.proc.stderr.on("data", d => { this.stderr = (this.stderr + d).slice(-2000); });
    let buf = "";
    this.proc.stdout.setEncoding("utf8"); // a character split across two chunks stays whole
    this.proc.stdout.on("data", d => {
      buf += d;
      for (let i; (i = buf.indexOf("\n")) >= 0;) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        let m; try { m = JSON.parse(line); } catch { continue; }
        if (m.id != null && this.pending.has(m.id) && !m.method) {
          const p = this.pending.get(m.id); this.pending.delete(m.id);
          m.error ? p.no(new Error(m.error.message || "MCP error")) : p.ok(m.result);
        } else if (m.method && m.id != null) this.send({ jsonrpc: "2.0", id: m.id, result: {} }); // server asked us something (ping etc.)
      }
    });
    try {
      // first run of `uvx some-server` downloads it, so allow time
      await this.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "moltro", version: "0.1" } }, 180000);
      this.notify("notifications/initialized");
      for (let cursor; ;) {
        const r = await this.request("tools/list", cursor ? { cursor } : {}, 60000);
        this.tools.push(...(r.tools || []));
        if (!(cursor = r.nextCursor)) break;
      }
      this.status = "ready";
    } catch (e) { this.fail(e.message); }
  }
  send(m) { try { this.proc?.stdin.write(JSON.stringify(m) + "\n"); } catch {} }
  notify(method, params) { this.send({ jsonrpc: "2.0", method, ...(params && { params }) }); }
  request(method, params, timeout = 120000, signal) {
    if (this.status === "error") return Promise.reject(new Error(this.error));
    const id = this.nextId++;
    return new Promise((ok, no) => {
      const t = setTimeout(() => { this.pending.delete(id); no(new Error(`${this.name}: ${method} took too long`)); }, timeout);
      this.pending.set(id, { ok: v => { clearTimeout(t); ok(v); }, no: e => { clearTimeout(t); no(e); } });
      signal?.addEventListener("abort", () => { if (this.pending.delete(id)) { clearTimeout(t); this.notify("notifications/cancelled", { requestId: id }); no(new Error("stopped")); } }, { once: true });
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }
  fail(msg) {
    if (this.status === "error") return;
    this.status = "error";
    const last = this.stderr.trim().split("\n").pop();
    this.error = msg + (last ? ` (${last.slice(0, 200)})` : "");
    for (const p of this.pending.values()) p.no(new Error(this.error));
    this.pending.clear();
  }
  call(name, args, signal) { return this.request("tools/call", { name, arguments: args }, 600000, signal); }
  stop() { this.status = "stopped"; this.proc?.kill(); }
}
