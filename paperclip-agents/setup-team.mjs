#!/usr/bin/env node
/**
 * Create the AuditPilot blog-fixing team in Paperclip: one company (or an existing one) and three
 * process agents (Content, Media, Technical) that run wp-fixer.mjs.
 *
 * The WordPress application password is stored as a Paperclip company secret and referenced by the
 * agents (secret_ref), so it is not kept in plain text in the agent settings.
 *
 * Usage (values come from the environment so they never appear in your shell history):
 *   PAPERCLIP_URL=http://127.0.0.1:3100 \
 *   WP_USERNAME=seo-bot WP_APP_PASSWORD='xxxx xxxx xxxx xxxx xxxx xxxx' \
 *   WP_ALLOWED_SITES=https://blogs.theclustox.com/clustox/,https://blogs.theclustox.com/tellbear/ \
 *   node paperclip-agents/setup-team.mjs [--company <id>] [--name "Blog SEO Team"]
 *
 * Optional: PAPERCLIP_API_KEY (board key) when Paperclip requires login.
 * Prints the company and agent ids to paste into AuditPilot → Settings → Paperclip (or pick them there).
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

const env = process.env;
const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const BASE = (env.PAPERCLIP_URL || "http://127.0.0.1:3100").replace(/\/$/, "");
const need = (k) => {
  if (!env[k]) {
    console.error(`Missing ${k}. See the usage at the top of this file.`);
    process.exit(1);
  }
  return env[k];
};
const username = need("WP_USERNAME");
const appPassword = need("WP_APP_PASSWORD").replace(/\s+/g, "");
const allowed = need("WP_ALLOWED_SITES");
const here = path.dirname(fileURLToPath(import.meta.url));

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

const ROLES = [
  { role: "Content", name: "Content Fixer", title: "Content editor (meta descriptions, thin content, cleanup)" },
  { role: "Media", name: "Media Fixer", title: "Media librarian (unused images, alt text)" },
  { role: "Technical", name: "Technical Fixer", title: "Technical SEO (links)" },
];

let companyId = opt("company");
if (!companyId) {
  const c = await pc("/api/companies", { method: "POST", body: JSON.stringify({ name: opt("name") || "Blog SEO Team", description: "Fixes WordPress blog issues found by AuditPilot." }) });
  companyId = c.id;
  console.log(`Company: ${c.name} (${c.issuePrefix ?? ""}) ${companyId}`);
}

const secret = await pc(`/api/companies/${companyId}/secrets`, {
  method: "POST",
  body: JSON.stringify({ name: `WordPress application password (${username})`, value: appPassword, description: "Used by the AuditPilot fixer agents." }),
});

const existing = await pc(`/api/companies/${companyId}/agents`);
for (const r of ROLES) {
  const adapterConfig = {
    command: process.execPath,
    args: [path.join(here, "wp-fixer.mjs")],
    cwd: here,
    timeoutSec: 3600, // a local AI writer on a laptop can take well over 10 minutes per post
    env: {
      FIXER_ROLE: r.role,
      WP_USERNAME: username,
      WP_APP_PASSWORD: { type: "secret_ref", secretId: secret.id },
      WP_ALLOWED_SITES: allowed,
    },
  };
  const found = existing.find((a) => a.name === r.name && a.status !== "terminated");
  const agent = found
    ? await pc(`/api/agents/${found.id}`, { method: "PATCH", body: JSON.stringify({ title: r.title, adapterType: "process", adapterConfig }) })
    : await pc(`/api/companies/${companyId}/agents`, { method: "POST", body: JSON.stringify({ name: r.name, role: "general", title: r.title, adapterType: "process", adapterConfig }) });
  console.log(`${r.role.padEnd(9)} agent: ${agent.name} ${agent.id}${found ? " (updated)" : ""}`);
}
console.log("\nNext: AuditPilot → Settings → Paperclip → choose this company and one agent per role.");
