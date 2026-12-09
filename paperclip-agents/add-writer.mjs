#!/usr/bin/env node
/**
 * Turn on the AI writer for the AuditPilot fixer agents: stores an Anthropic API key as a Paperclip
 * company secret and adds it (as a secret reference, never plain text) to each fixer agent.
 * With it, the agents also do the writing jobs: expanding thin posts, new titles for duplicates,
 * meta descriptions they could not draft from the post.
 *
 * Usage (the key comes from the environment, so it never appears in your shell history if you type
 * `read -rs ANTHROPIC_API_KEY` first and paste it there):
 *   read -rs ANTHROPIC_API_KEY && export ANTHROPIC_API_KEY
 *   PAPERCLIP_URL=http://127.0.0.1:3100 node paperclip-agents/add-writer.mjs [--company <id>]
 *
 * Without --company it uses the only company in Paperclip, or asks you to name one.
 * To turn the writer off again: --off (removes it from the agents; the secret stays in Paperclip).
 */
const env = process.env;
const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const off = args.includes("--off");
const BASE = (env.PAPERCLIP_URL || "http://127.0.0.1:3100").replace(/\/$/, "");
const FIXERS = ["Content Fixer", "Media Fixer", "Technical Fixer"];

async function pc(rel, init = {}) {
  const res = await fetch(`${BASE}${rel}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...(env.PAPERCLIP_API_KEY ? { Authorization: `Bearer ${env.PAPERCLIP_API_KEY}` } : {}) },
  });
  const text = await res.text();
  const body = text ? JSON.parse(text) : null;
  if (!res.ok) throw new Error(`${init.method ?? "GET"} ${rel}: ${body?.error ?? res.status}`);
  return body;
}

try {
  if (!off && !env.ANTHROPIC_API_KEY) throw new Error("Set ANTHROPIC_API_KEY first (see the usage at the top of this file).");
  let companyId = opt("company");
  if (!companyId) {
    const list = await pc("/api/companies");
    if (list.length !== 1) throw new Error(`Paperclip has ${list.length} companies. Add --company <id>:\n${list.map((c) => `  ${c.id}  ${c.name}`).join("\n")}`);
    companyId = list[0].id;
  }
  const agents = (await pc(`/api/companies/${companyId}/agents`)).filter((a) => FIXERS.includes(a.name) && a.status !== "terminated");
  if (!agents.length) throw new Error("No AuditPilot fixer agents in this company. Run setup-team.mjs first.");
  let secretId = null;
  if (!off) {
    const secret = await pc(`/api/companies/${companyId}/secrets`, {
      method: "POST",
      body: JSON.stringify({ name: `Anthropic API key (AI writer) ${new Date().toISOString().slice(0, 10)}`, value: env.ANTHROPIC_API_KEY.trim(), description: "Used by the AuditPilot fixer agents to write content." }),
    });
    secretId = secret.id;
  }
  for (const a of agents) {
    const full = await pc(`/api/agents/${a.id}`);
    const cfg = full.adapterConfig ?? {};
    const nextEnv = { ...(cfg.env ?? {}) };
    if (off) delete nextEnv.ANTHROPIC_API_KEY;
    else nextEnv.ANTHROPIC_API_KEY = { type: "secret_ref", secretId };
    await pc(`/api/agents/${a.id}`, { method: "PATCH", body: JSON.stringify({ adapterConfig: { ...cfg, env: nextEnv } }) });
    console.log(`${off ? "Removed the AI writer from" : "AI writer on for"} ${a.name}`);
  }
  console.log(off ? "\nDone. Writing jobs go to a person again." : "\nDone. In AuditPilot, press Try again on the items in Needs you.");
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
