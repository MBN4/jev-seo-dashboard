import "server-only";
import fs from "node:fs";
import path from "node:path";
import { dataDir, ensureDir } from "./config";
import { writeAtomic } from "./state";
import { approvalsFor, getWpSite, latestWpAudit, type WpAudit } from "./wordpress";
import type { WpIssue } from "@/lib/wp-checks";

/**
 * Paperclip (https://github.com/paperclipai/paperclip): turn blog issues into Paperclip issues
 * assigned to the agent that holds the matching role, and close them once a later audit no longer
 * finds the problem.
 *
 * Each Paperclip issue carries the fix as a fenced ```auditpilot-fix JSON block that agents parse.
 * Deletions are only sent after they were approved in AuditPilot.
 */

export type Role = "Content" | "Media" | "Technical";
export const ROLES: Role[] = ["Content", "Media", "Technical"];

export interface PaperclipSettings {
  url: string;
  companyId: string | null;
  agents: Partial<Record<Role, string>>;
}

interface Sent {
  paperclipId: string;
  identifier: string | null;
  siteId: string;
  sentAt: string;
  closedAt?: string;
  reopenedAt?: string;
}

interface Store {
  settings: PaperclipSettings;
  /** issue key (siteId|key) -> sent record */
  sent: Record<string, Sent>;
}

const file = () => path.join(dataDir(), "paperclip", "paperclip.json");
const keyFile = () => path.join(dataDir(), "paperclip", "api-key");

export class PaperclipError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

function read(): Store {
  try {
    const s = JSON.parse(fs.readFileSync(file(), "utf8"));
    return { settings: { url: "http://127.0.0.1:3100", companyId: null, agents: {}, ...(s.settings ?? {}) }, sent: s.sent ?? {} };
  } catch {
    return { settings: { url: "http://127.0.0.1:3100", companyId: null, agents: {} }, sent: {} };
  }
}
function write(s: Store) {
  ensureDir(path.dirname(file()));
  writeAtomic(file(), JSON.stringify(s, null, 2));
}

export function paperclipSettings() {
  const s = read().settings;
  return { ...s, hasApiKey: fs.existsSync(keyFile()) };
}

export function savePaperclipSettings(patch: Partial<PaperclipSettings> & { apiKey?: string | null }) {
  const s = read();
  if (patch.url !== undefined) {
    let u: URL;
    try {
      u = new URL(patch.url);
    } catch {
      throw new PaperclipError(422, "Enter Paperclip's address, e.g. http://127.0.0.1:3100");
    }
    if (!/^https?:$/.test(u.protocol)) throw new PaperclipError(422, "Paperclip's address must start with http:// or https://");
    s.settings.url = u.origin;
  }
  if (patch.companyId !== undefined) s.settings.companyId = patch.companyId;
  if (patch.agents) s.settings.agents = { ...s.settings.agents, ...patch.agents };
  write(s);
  if (patch.apiKey !== undefined) {
    ensureDir(path.dirname(keyFile()));
    if (patch.apiKey) {
      writeAtomic(keyFile(), patch.apiKey.trim());
      fs.chmodSync(keyFile(), 0o600);
    } else fs.rmSync(keyFile(), { force: true });
  }
  return paperclipSettings();
}

export interface PcDeps {
  fetcher?: typeof fetch;
}

async function pc<T>(rel: string, init: RequestInit = {}, deps: PcDeps = {}): Promise<T> {
  const { url } = read().settings;
  const key = fs.existsSync(keyFile()) ? fs.readFileSync(keyFile(), "utf8").trim() : null;
  let res: Response;
  try {
    res = await (deps.fetcher ?? fetch)(`${url}${rel}`, { ...init, headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}), ...(init.headers ?? {}) } });
  } catch {
    throw new PaperclipError(502, `Cannot reach Paperclip at ${url}. Is it running?`);
  }
  const text = await res.text();
  const body = text ? JSON.parse(text) : null;
  if (!res.ok) throw new PaperclipError(res.status === 401 || res.status === 403 ? 401 : 502, `Paperclip: ${body?.error ?? body?.message ?? `HTTP ${res.status}`}`);
  return body as T;
}

export async function paperclipDirectory(deps: PcDeps = {}) {
  const companies = await pc<Array<{ id: string; name: string; issuePrefix: string }>>("/api/companies", {}, deps);
  const { companyId } = read().settings;
  const agents = companyId ? await pc<Array<{ id: string; name: string; role: string; title: string | null; status: string; adapterType: string }>>(`/api/companies/${companyId}/agents`, {}, deps) : [];
  return { companies: companies.map((c) => ({ id: c.id, name: c.name, prefix: c.issuePrefix })), agents: agents.filter((a) => a.status !== "terminated").map((a) => ({ id: a.id, name: a.name, role: a.role, title: a.title, status: a.status, adapter: a.adapterType })) };
}

/** Which Paperclip role handles an issue. */
export function roleFor(issue: Pick<WpIssue, "owner" | "check">): Role {
  if (issue.check === "broken_internal_link") return "Technical";
  if (issue.owner === "Media") return "Media";
  if (issue.owner === "Dev" || issue.owner === "Dev + Content") return "Technical";
  return "Content";
}

const PRIORITY: Record<string, "critical" | "high" | "medium" | "low"> = { P0: "critical", P1: "high", P2: "medium", Weekly: "low" };

export function issueMarkdown(issue: WpIssue, site: { url: string; name: string }, approvedAt: string | null): string {
  const L: string[] = [];
  L.push(`**Blog:** ${site.name} (${site.url})`);
  L.push(`**What:** ${issue.object.type} “${issue.object.title}” — ${issue.object.url}`);
  if (issue.object.editUrl) L.push(`**Edit in WordPress:** ${issue.object.editUrl}`);
  L.push("");
  L.push(`**Problem:** ${issue.found}`);
  L.push(`**Do this:** ${issue.todo}`);
  if (issue.draft) L.push(`**Note:** the suggested value below is a draft taken from the post's own text. Improve it if you can.`);
  if (issue.requiresApproval) L.push(`**Approved for deletion in AuditPilot:** ${approvedAt ?? "no"}. Re-check that it is still unused right before deleting.`);
  L.push("");
  L.push("Machine-readable fix (used by AuditPilot fixer agents):");
  L.push("```auditpilot-fix");
  L.push(JSON.stringify({ version: 1, key: issue.key, site: site.url, approved: issue.requiresApproval ? Boolean(approvedAt) : undefined, ...issue.fix }, null, 2));
  L.push("```");
  L.push("");
  L.push("AuditPilot re-checks the blog after each audit and closes this issue when the problem is gone.");
  return L.join("\n");
}

export interface SendResult {
  created: Array<{ key: string; identifier: string | null; role: Role }>;
  skipped: Array<{ key: string; reason: string }>;
}

/** Create Paperclip issues for the given issue keys (default: every open issue not yet sent). */
export async function sendToPaperclip(siteId: string, keys: string[] | null, deps: PcDeps = {}): Promise<SendResult> {
  const store = read();
  const { companyId, agents } = store.settings;
  if (!companyId) throw new PaperclipError(412, "Choose the Paperclip company first (Settings → Paperclip).");
  const site = getWpSite(siteId);
  const audit = latestWpAudit(siteId);
  if (!site || !audit) throw new PaperclipError(404, "Run an audit of this blog first.");
  const approvals = approvalsFor(siteId);
  const pick = keys ? audit.issues.filter((i) => keys.includes(i.key)) : audit.issues;
  const out: SendResult = { created: [], skipped: [] };
  for (const issue of pick) {
    const id = `${siteId}|${issue.key}`;
    const prev = store.sent[id];
    if (prev && !prev.closedAt) {
      out.skipped.push({ key: issue.key, reason: `already sent (${prev.identifier ?? prev.paperclipId})` });
      continue;
    }
    if (issue.requiresApproval && !approvals[issue.key]) {
      out.skipped.push({ key: issue.key, reason: "needs approval in AuditPilot before it can be sent" });
      continue;
    }
    const role = roleFor(issue);
    const agentId = agents[role];
    if (!agentId) {
      out.skipped.push({ key: issue.key, reason: `no Paperclip agent chosen for the ${role} role` });
      continue;
    }
    const created = await pc<{ id: string; identifier: string | null }>(`/api/companies/${companyId}/issues`, {
      method: "POST",
      body: JSON.stringify({
        title: `[${site.name}] ${issue.title}: ${issue.object.title}`.slice(0, 240),
        description: issueMarkdown(issue, site, approvals[issue.key]?.approvedAt ?? null),
        status: "todo",
        priority: PRIORITY[issue.tier] ?? "medium",
        assigneeAgentId: agentId,
      }),
    }, deps);
    store.sent[id] = { paperclipId: created.id, identifier: created.identifier, siteId, sentAt: new Date().toISOString() };
    write(store);
    out.created.push({ key: issue.key, identifier: created.identifier, role });
  }
  return out;
}

/** Sent issues for a site with their live Paperclip status. */
export async function sentStatus(siteId: string, deps: PcDeps = {}) {
  const store = read();
  const entries = Object.entries(store.sent).filter(([, s]) => s.siteId === siteId);
  const out: Record<string, { identifier: string | null; paperclipId: string; status: string; closedAt?: string; url: string }> = {};
  await Promise.all(
    entries.map(async ([id, s]) => {
      let status = "unknown";
      try {
        status = (await pc<{ status: string }>(`/api/issues/${s.paperclipId}`, {}, deps)).status;
      } catch {
        status = "unreachable";
      }
      out[id.split("|").slice(1).join("|")] = { identifier: s.identifier, paperclipId: s.paperclipId, status, closedAt: s.closedAt, url: `${store.settings.url}/issues/${s.identifier ?? s.paperclipId}` };
    }),
  );
  return out;
}

/**
 * After a new audit: close Paperclip issues whose problem is gone ("verified"), and reopen issues an
 * agent marked done while the problem is still there. Returns what changed.
 */
export async function reconcileWithAudit(audit: WpAudit, deps: PcDeps = {}) {
  const store = read();
  if (!store.settings.companyId) return { verified: [], reopened: [] };
  const open = new Set(audit.issues.map((i) => i.key));
  const verified: string[] = [];
  const reopened: string[] = [];
  for (const [id, s] of Object.entries(store.sent)) {
    if (s.siteId !== audit.siteId) continue;
    const key = id.split("|").slice(1).join("|");
    let current: { status: string } | null = null;
    try {
      current = await pc<{ status: string }>(`/api/issues/${s.paperclipId}`, {}, deps);
    } catch {
      continue;
    }
    if (!open.has(key) && !s.closedAt) {
      const body: Record<string, unknown> = { comment: `✅ Verified by AuditPilot: the problem is gone in the audit of ${audit.at}.` };
      if (current.status !== "done" && current.status !== "cancelled") body.status = "done";
      await pc(`/api/issues/${s.paperclipId}`, { method: "PATCH", body: JSON.stringify(body) }, deps).catch(() => undefined);
      s.closedAt = audit.at;
      verified.push(key);
    } else if (open.has(key) && current.status === "done") {
      await pc(`/api/issues/${s.paperclipId}`, { method: "PATCH", body: JSON.stringify({ reopen: true, comment: `⚠️ AuditPilot still finds this problem in the audit of ${audit.at}. Reopening.` }) }, deps).catch(() => undefined);
      s.reopenedAt = audit.at;
      reopened.push(key);
    }
  }
  write(store);
  return { verified, reopened };
}
