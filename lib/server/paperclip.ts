import "server-only";
import fs from "node:fs";
import path from "node:path";
import { dataDir, ensureDir } from "./config";
import { writeAtomic } from "./state";
import { approvalsFor, findWpIssue, getWpSite, latestWpAudit, type WpAudit } from "./wordpress";
import { WP_CHECKS, type WpAction, type WpIssue } from "@/lib/wp-checks";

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
  /** What the issue was, kept so the fix history still reads well after the issue is gone. */
  issue?: IssueSnapshot;
  /** The agent's own report of what it changed (its ✅ comment), cached once seen. */
  summary?: { text: string; at: string; agentId: string | null };
  /** Paperclip's status the last time AuditPilot could ask (shown while Paperclip is offline). */
  lastStatus?: string;
  /** Why the agent handed the issue to a person (its latest ✍️ / ⚠️ / ⛔ comment). */
  handBack?: { text: string; at: string };
  /** An admin looked at the fix in AuditPilot. */
  review?: { at: string; verdict: "ok" | "wrong"; note?: string };
  /** When an admin last pressed Try again (the queue timer starts from here). */
  retriedAt?: string;
}

export interface IssueSnapshot {
  check: string;
  title: string;
  tier: string;
  objectType: string;
  objectTitle: string;
  url: string;
  editUrl: string | null;
  todo: string;
  action: string;
  /** What the audit found (the "before"). */
  found?: string;
  /** The exact change the agent was asked to make (the "after"). */
  fix?: WpAction;
}

const snapshot = (i: WpIssue): IssueSnapshot => ({ check: i.check, title: i.title, tier: i.tier, objectType: i.object.type, objectTitle: i.object.title, url: i.object.url, editUrl: i.object.editUrl, todo: i.todo, action: i.fix.action, found: i.found, fix: i.fix });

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

/** Every issue of one blog sent to Paperclip (key without the site prefix), for per-post verification. */
export function sentRecords(siteId: string): Array<{ key: string; sentAt: string; closedAt: string | null; reopenedAt: string | null; action: string | null; writeKind: string | null }> {
  return Object.entries(read().sent)
    .filter(([, s]) => s.siteId === siteId)
    .map(([k, s]) => ({
      key: k.slice(siteId.length + 1),
      sentAt: s.sentAt,
      closedAt: s.closedAt ?? null,
      reopenedAt: s.reopenedAt ?? null,
      action: s.issue?.action ?? null,
      writeKind: (s.issue?.fix as { write?: { kind?: string } } | undefined)?.write?.kind ?? null,
    }));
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
  /** Posts whose Search Console baseline was recorded just before this send */
  baselines?: number;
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
  // Before any post changes: record its Search Console baseline (clicks, CTR, position, queries) when available.
  const editing = pick.filter((i) => !i.advice && (i.object.type === "post" || i.object.type === "page") && !(store.sent[`${siteId}|${i.key}`] && !store.sent[`${siteId}|${i.key}`].closedAt)).map((i) => i.object.id);
  if (editing.length) {
    try {
      const { baselinesBeforeEdit } = await import("./blog-verify");
      out.baselines = await baselinesBeforeEdit(siteId, editing);
    } catch {
      /* never blocks sending fixes */
    }
  }
  for (const issue of pick) {
    const id = `${siteId}|${issue.key}`;
    const prev = store.sent[id];
    if (prev && !prev.closedAt) {
      out.skipped.push({ key: issue.key, reason: `already sent (${prev.identifier ?? prev.paperclipId})` });
      continue;
    }
    if (issue.advice) {
      if (keys) out.skipped.push({ key: issue.key, reason: "advice from the full SEO audit: a person or developer makes this change" });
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
    store.sent[id] = { paperclipId: created.id, identifier: created.identifier, siteId, sentAt: new Date().toISOString(), issue: snapshot(issue) };
    write(store);
    out.created.push({ key: issue.key, identifier: created.identifier, role });
  }
  return out;
}

/** Sent issues for a site with their live Paperclip status. */
export async function sentStatus(siteId: string, deps: PcDeps = {}) {
  const store = read();
  const entries = Object.entries(store.sent).filter(([, s]) => s.siteId === siteId);
  const out: Record<string, { identifier: string | null; paperclipId: string; status: string; closedAt?: string; url: string; reason: string | null }> = {};
  await Promise.all(
    entries.map(async ([id, s]) => {
      let status = "unknown";
      try {
        status = (await pc<{ status: string }>(`/api/issues/${s.paperclipId}`, {}, deps)).status;
        s.lastStatus = status;
        if (status === "in_review" || status === "blocked") s.handBack = (await handBackReason(s.paperclipId, deps)) ?? s.handBack;
        else delete s.handBack;
      } catch {
        status = "unreachable";
      }
      out[id.split("|").slice(1).join("|")] = { identifier: s.identifier, paperclipId: s.paperclipId, status, closedAt: s.closedAt, url: `${store.settings.url}/issues/${s.identifier ?? s.paperclipId}`, reason: s.handBack?.text ?? null };
    }),
  );
  write(store);
  return out;
}


/** The agent's latest hand-back comment on an issue, as plain text (why it needs a person). */
async function handBackReason(paperclipId: string, deps: PcDeps): Promise<{ text: string; at: string } | null> {
  const raw = await pc<unknown>(`/api/issues/${paperclipId}/comments`, {}, deps).catch(() => null);
  const list = (Array.isArray(raw) ? raw : ((raw as { items?: unknown[] })?.items ?? [])) as Array<{ body?: string; authorAgentId?: string | null; createdAt?: string }>;
  const c = list.filter((x) => x.authorAgentId && /^(✍️|⚠️ Could not|⛔)/.test(x.body ?? "")).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0];
  if (!c?.body) return null;
  const text = c.body.replace(/^(✍️|⚠️|⛔)\s*/u, "").replace(/\n\nWhen it is done, click \*\*Done\*\* on the card\.[\s\S]*$/, "").replace(/\n\n\(Could not move it to review:[\s\S]*$/, "").trim();
  return { text: text.slice(0, 1200), at: c.createdAt ?? "" };
}

/**
 * "Try again": give a stuck issue back to its agent, with the fix rebuilt from the latest audit
 * (so a later approval, or a writing job the agents can now do, is included).
 */
export async function retryFix(siteId: string, key: string, deps: PcDeps = {}) {
  const { store, s } = sentFor(siteId, key);
  const site = getWpSite(siteId);
  const issue = latestWpAudit(siteId)?.issues.find((i) => i.key === key);
  if (!site || !issue) throw new PaperclipError(409, "The latest audit no longer finds this problem, so it may already be fixed. Press Audit now to confirm.");
  if (issue.requiresApproval && !approvalsFor(siteId)[key]) throw new PaperclipError(409, "Approve the deletion first.");
  await pc(`/api/issues/${s.paperclipId}`, {
    method: "PATCH",
    body: JSON.stringify({ status: "todo", description: issueMarkdown(issue, site, approvalsFor(siteId)[key]?.approvedAt ?? null), comment: "🔁 An admin asked the agent to try again from AuditPilot." }),
  }, deps);
  // Wake the agent now instead of waiting for its next scheduled run
  const current = await pc<{ assigneeAgentId?: string | null }>(`/api/issues/${s.paperclipId}`, {}, deps).catch(() => null);
  if (current?.assigneeAgentId) {
    await pc(`/api/agents/${current.assigneeAgentId}/wakeup`, { method: "POST", body: JSON.stringify({ source: "on_demand", triggerDetail: "manual", reason: "AuditPilot: an admin pressed Try again" }) }, deps).catch(() => undefined);
  }
  s.issue = snapshot(issue);
  s.lastStatus = "todo";
  s.retriedAt = new Date().toISOString();
  delete s.handBack;
  write(store);
  return { retried: true };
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

/* ------------------------------------------------------------------ live view ------------------------------------------------------------------ */

interface PcRun {
  id: string;
  agentId: string;
  issueId?: string | null;
  status: string;
  startedAt?: string | null;
  finishedAt?: string | null;
  createdAt?: string | null;
  error?: string | null;
}

export interface LiveAgent {
  id: string;
  name: string;
  role: Role | null;
  status: string;
  /** The run in progress, if any. */
  current: { runId: string; issue: string | null; issueKey: string | null; siteId: string | null; startedAt: string | null; log: string[] } | null;
  last: { status: string; issue: string | null; startedAt: string | null; finishedAt: string | null; error: string | null } | null;
  runsToday: number;
}

export interface LiveIssue {
  siteId: string;
  key: string;
  identifier: string | null;
  sentAt: string;
  closedAt: string | null;
  /** First time an agent started working on it, last time it finished, and whether a run is going now. */
  startedAt: string | null;
  finishedAt: string | null;
  working: boolean;
  /** Paperclip's status of the issue (todo, in_progress, in_review, blocked, done, cancelled), when known. */
  status: string | null;
  /** The most recent finished run on it (for its log). */
  lastRunId: string | null;
  /** How long the most recent finished run on it took (ms). */
  lastRunMs: number | null;
  /** A run for it is waiting in Paperclip's queue. */
  queued: boolean;
  /** Waiting since: the last Try again, or when it was sent */
  queuedFrom: string;
  /** When the run that is going now started */
  runStartedAt: string | null;
  runs: number;
}

/** Paperclip run statuses that are not finished (HEARTBEAT_RUN_STATUSES in Paperclip). */
const ACTIVE = new Set(["queued", "running", "scheduled_retry"]);
/** Actually executing (not just waiting in the queue). */
const isRunning = (r: PcRun) => r.status === "running";
const isActive = (r: PcRun) => ACTIVE.has(r.status) || (!r.finishedAt && r.status !== "succeeded" && r.status !== "failed" && r.status !== "cancelled" && r.status !== "timed_out");

/** Readable lines from a run's NDJSON log ({ts, stream, chunk} per line); keeps the last `max`. */
export function logLines(content: string, max = 8): string[] {
  const out: string[] = [];
  for (const raw of content.split("\n")) {
    if (!raw.trim()) continue;
    let chunk = raw;
    try {
      const j = JSON.parse(raw);
      if (typeof j?.chunk === "string") chunk = j.chunk;
    } catch {
      /* plain text line */
    }
    for (const l of chunk.split("\n")) {
      const t = l.replace(/\x1b\[[0-9;]*m/g, "").trim();
      if (t) out.push(t.length > 220 ? `${t.slice(0, 217)}…` : t);
    }
  }
  return out.slice(-max);
}

/** What the Paperclip agents are doing right now, plus per-issue timing for issues AuditPilot sent. */
export async function paperclipLive(deps: PcDeps = {}): Promise<{ configured: boolean; reachable: boolean; agents: LiveAgent[]; issues: LiveIssue[] }> {
  const store = read();
  const { companyId, agents: roleMap } = store.settings;
  const sentList = Object.entries(store.sent).map(([id, s]) => ({ ...s, key: id.split("|").slice(1).join("|") }));
  // A run started by a wake-up (Start now, a timer) has no issue: it belongs to the issue its agent has in progress
  const owner = new Map<string, string>(); // paperclip issue id -> agent id working on it
  const baseIssues = (runs: PcRun[], statuses: Map<string, string> = new Map()): LiveIssue[] =>
    sentList.map((s) => {
      const agent = owner.get(s.paperclipId);
      const since = Date.parse(s.retriedAt ?? s.sentAt);
      const mine = runs.filter((r) => r.issueId === s.paperclipId || (!r.issueId && agent && r.agentId === agent && Date.parse(r.startedAt ?? r.createdAt ?? "") >= since - 60_000));
      const started = mine.map((r) => r.startedAt ?? r.createdAt).filter(Boolean).sort() as string[];
      const finished = mine.map((r) => r.finishedAt).filter(Boolean).sort() as string[];
      const lastDone = mine.filter((r) => r.startedAt && r.finishedAt).sort((a, b) => String(b.finishedAt).localeCompare(String(a.finishedAt)))[0];
      return { siteId: s.siteId, key: s.key, identifier: s.identifier, status: statuses.get(s.paperclipId) ?? null, sentAt: s.sentAt, closedAt: s.closedAt ?? null, startedAt: started.at(-1) ?? null, finishedAt: finished.at(-1) ?? null, lastRunId: lastDone?.id ?? null, lastRunMs: lastDone ? Date.parse(lastDone.finishedAt!) - Date.parse(lastDone.startedAt!) : null, working: mine.some(isRunning), queued: !mine.some(isRunning) && mine.some(isActive), queuedFrom: s.retriedAt ?? s.sentAt, runStartedAt: (() => { const r = mine.filter(isRunning).sort((a, b) => String(b.startedAt ?? b.createdAt).localeCompare(String(a.startedAt ?? a.createdAt)))[0]; return r ? r.startedAt ?? r.createdAt ?? null : null; })(), runs: mine.length };
    });
  if (!companyId) return { configured: false, reachable: false, agents: [], issues: baseIssues([]) };
  let agents: Array<{ id: string; name: string; status: string }>;
  let runs: PcRun[];
  let pcIssues: Array<{ id: string; status: string; assigneeAgentId?: string | null }>;
  try {
    [agents, runs, pcIssues] = await Promise.all([
      pc<Array<{ id: string; name: string; status: string }>>(`/api/companies/${companyId}/agents`, {}, deps),
      pc<PcRun[]>(`/api/companies/${companyId}/heartbeat-runs?limit=100`, {}, deps),
      pc<Array<{ id: string; status: string; assigneeAgentId?: string | null }>>(`/api/companies/${companyId}/issues`, {}, deps).catch(() => []),
    ]);
  } catch {
    return { configured: true, reachable: false, agents: [], issues: baseIssues([]) };
  }
  const byPcId = new Map(sentList.map((s) => [s.paperclipId, s]));
  for (const i of Array.isArray(pcIssues) ? pcIssues : []) if (i.status === "in_progress" && i.assigneeAgentId && byPcId.has(i.id)) owner.set(i.id, i.assigneeAgentId);
  const issueOfAgent = (agentId: string) => [...owner.entries()].find(([, a]) => a === agentId)?.[0];
  const roleOf = (id: string) => (ROLES.find((r) => roleMap[r] === id) ?? null);
  const dayAgo = Date.now() - 86_400_000;
  const live: LiveAgent[] = await Promise.all(
    agents
      .filter((a) => a.status !== "terminated")
      .map(async (a) => {
        const mine = runs.filter((r) => r.agentId === a.id).sort((x, y) => String(y.startedAt ?? y.createdAt).localeCompare(String(x.startedAt ?? x.createdAt)));
        const cur = mine.find(isRunning) ?? mine.find(isActive);
        const done = mine.find((r) => !isActive(r));
        let current: LiveAgent["current"] = null;
        if (cur) {
          let log: string[] = [];
          try {
            log = logLines((await pc<{ content?: string }>(`/api/heartbeat-runs/${cur.id}/log`, {}, deps))?.content ?? "");
          } catch {
            /* log not available yet */
          }
          const iid = cur.issueId ?? issueOfAgent(a.id);
          const s = iid ? byPcId.get(iid) : undefined;
          current = { runId: cur.id, issue: s?.identifier ?? null, issueKey: s?.key ?? null, siteId: s?.siteId ?? null, startedAt: cur.startedAt ?? cur.createdAt ?? null, log };
        }
        const ls = done?.issueId ? byPcId.get(done.issueId) : undefined;
        return {
          id: a.id, name: a.name, role: roleOf(a.id), status: a.status, current,
          last: done ? { status: done.status, issue: ls?.identifier ?? null, startedAt: done.startedAt ?? null, finishedAt: done.finishedAt ?? null, error: done.error ?? null } : null,
          runsToday: mine.filter((r) => Date.parse(r.startedAt ?? r.createdAt ?? "") > dayAgo).length,
        };
      }),
  );
  live.sort((x, y) => (x.role ? ROLES.indexOf(x.role) : 9) - (y.role ? ROLES.indexOf(y.role) : 9));
  const statuses = new Map((Array.isArray(pcIssues) ? pcIssues : []).map((i) => [i.id, i.status]));
  return { configured: true, reachable: true, agents: live, issues: baseIssues(runs, statuses) };
}

/* ------------------------------------------------------------------ answers, history, review ------------------------------------------------------------------ */

function sentFor(siteId: string, key: string) {
  const store = read();
  const s = store.sent[`${siteId}|${key}`];
  if (!s) throw new PaperclipError(404, "This issue was not sent to Paperclip.");
  return { store, s };
}

/**
 * Answer an agent's "needs a person" card from AuditPilot: "done" accepts it (the agent closes the
 * issue as done), "wont" rejects it (closed as won't do). Same as clicking the buttons in Paperclip.
 */
export async function answerHandBack(siteId: string, key: string, answer: "done" | "wont", deps: PcDeps = {}) {
  const { s } = sentFor(siteId, key);
  const raw = await pc<unknown>(`/api/issues/${s.paperclipId}/interactions`, {}, deps);
  const list = (Array.isArray(raw) ? raw : ((raw as { items?: unknown[] })?.items ?? [])) as Array<{ id: string; status: string; createdAt?: string }>;
  const pending = list.filter((x) => x.status === "pending").sort((a, b) => String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")))[0];
  if (!pending) throw new PaperclipError(409, "There is no question waiting on this issue in Paperclip.");
  await pc(`/api/issues/${s.paperclipId}/interactions/${pending.id}/${answer === "done" ? "accept" : "reject"}`, { method: "POST", body: "{}" }, deps);
  return { answered: answer };
}

export interface FixHistoryEntry {
  key: string;
  identifier: string | null;
  url: string;
  issue: IssueSnapshot | null;
  role: Role | null;
  status: string | null;
  sentAt: string;
  /** When the agent reported its change, and what it said. */
  fixedAt: string | null;
  summary: string | null;
  agent: string | null;
  lastRunMs: number | null;
  lastRunId: string | null;
  siteId: string;
  verifiedAt: string | null;
  reopenedAt: string | null;
  review: Sent["review"] | null;
  /** Why it needs a person, in the agent's words. */
  reason: string | null;
  /** Where the issue stands, in one word. */
  state: "verified" | "fixed" | "reopened" | "needs_person" | "wont_do" | "in_progress" | "queued";
}

/** Every issue sent to Paperclip for a blog, with what the agent changed, when, and whether it held. */
export async function fixHistory(siteId: string | null, deps: PcDeps = {}): Promise<{ online: boolean; url: string; entries: FixHistoryEntry[] }> {
  const store = read();
  const { companyId, url } = store.settings;
  const entries = Object.entries(store.sent).filter(([, s]) => siteId === null || s.siteId === siteId);
  let online = false;
  let statuses = new Map<string, string>();
  let agents = new Map<string, string>();
  let liveIssues: LiveIssue[] = [];
  if (companyId) {
    const [iss, ags, lv] = await Promise.all([
      pc<Array<{ id: string; status: string }>>(`/api/companies/${companyId}/issues`, {}, deps).then((r) => ((online = true), r)).catch(() => []),
      pc<Array<{ id: string; name: string }>>(`/api/companies/${companyId}/agents`, {}, deps).catch(() => []),
      paperclipLive(deps).catch(() => null),
    ]);
    statuses = new Map((Array.isArray(iss) ? iss : []).map((i) => [i.id, i.status]));
    agents = new Map((Array.isArray(ags) ? ags : []).map((a) => [a.id, a.name]));
    liveIssues = lv?.issues ?? [];
  }
  let changed = false;
  const out: FixHistoryEntry[] = [];
  for (const [id, s] of entries) {
    const key = id.split("|").slice(1).join("|");
    const live = statuses.get(s.paperclipId);
    if (live && live !== s.lastStatus) {
      s.lastStatus = live;
      changed = true;
    }
    const status = live ?? s.lastStatus ?? null;
    if (!s.issue || !s.issue.fix) {
      const found = findWpIssue(s.siteId, key);
      if (found) {
        s.issue = snapshot(found);
        changed = true;
      }
    }
    // The agent's ✅ report: fetch once the issue is done (or verified), then keep it
    if (!s.summary && companyId && (status === "done" || s.closedAt)) {
      try {
        const raw = await pc<unknown>(`/api/issues/${s.paperclipId}/comments`, {}, deps);
        const list = (Array.isArray(raw) ? raw : ((raw as { items?: unknown[] })?.items ?? [])) as Array<{ body?: string; authorAgentId?: string | null; createdAt?: string }>;
        const c = list.filter((x) => x.authorAgentId && x.body?.startsWith("✅")).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))[0];
        if (c) {
          const byPerson = /^✅ A person marked this done/.test(c.body!);
          s.summary = byPerson
            ? { text: "A person made the change and marked it done.", at: c.createdAt ?? "", agentId: null }
            : { text: c.body!.replace(/^✅\s*/, "").replace(/\n\nAuditPilot will confirm[\s\S]*$/, "").trim(), at: c.createdAt ?? "", agentId: c.authorAgentId ?? null };
          changed = true;
        }
      } catch {
        /* Paperclip offline: try again next time */
      }
    }
    const lv = liveIssues.find((i) => i.siteId === s.siteId && i.key === key);
    const state: FixHistoryEntry["state"] = s.closedAt
      ? "verified"
      : s.reopenedAt && status !== "done" && status !== "in_review" && status !== "blocked"
        ? "reopened"
        : status === "in_review" || status === "blocked"
          ? "needs_person"
          : status === "cancelled"
            ? "wont_do"
            : status === "done"
              ? "fixed"
              : status === "in_progress" || lv?.working
                ? "in_progress"
                : "queued";
    if (state === "needs_person" && !s.handBack && online) {
      const r = await handBackReason(s.paperclipId, deps);
      if (r) {
        s.handBack = r;
        changed = true;
      }
    }
    out.push({
      key, identifier: s.identifier, url: `${url}/issues/${s.identifier ?? s.paperclipId}`, issue: s.issue ?? null,
      role: s.issue ? roleFor({ owner: WP_CHECKS[s.issue.check]?.owner ?? "Content", check: s.issue.check }) : null,
      status, sentAt: s.sentAt, fixedAt: s.summary?.at || null, summary: s.summary?.text ?? null,
      agent: s.summary?.agentId ? agents.get(s.summary.agentId) ?? null : null, lastRunMs: lv?.lastRunMs ?? null, lastRunId: lv?.lastRunId ?? null, siteId: s.siteId,
      verifiedAt: s.closedAt ?? null, reopenedAt: s.reopenedAt ?? null, review: s.review ?? null, reason: state === "needs_person" ? s.handBack?.text ?? null : null, state,
    });
  }
  if (changed) write(store);
  const when = (e: FixHistoryEntry) => e.verifiedAt ?? e.fixedAt ?? e.sentAt;
  return { online, url, entries: out.sort((a, b) => when(b).localeCompare(when(a))) };
}

/** Readable lines of one Paperclip run's log (for the fix detail panel). */
export async function runLog(runId: string, deps: PcDeps = {}): Promise<string[]> {
  if (!/^[0-9a-f-]{36}$/i.test(runId)) throw new PaperclipError(400, "Not a run id.");
  const r = await pc<{ content?: string }>(`/api/heartbeat-runs/${runId}/log`, {}, deps);
  return logLines(r?.content ?? "", 200);
}

/**
 * An admin's check of a fix. "ok" just records it. "wrong" records it and reopens the issue in
 * Paperclip with the admin's note, so the agent (or a person) looks again.
 */
export async function reviewFix(siteId: string, key: string, verdict: "ok" | "wrong", note: string | undefined, deps: PcDeps = {}) {
  const { store, s } = sentFor(siteId, key);
  const at = new Date().toISOString();
  if (verdict === "wrong") {
    const text = `↩️ Reopened by an admin in AuditPilot: the fix is not right.${note ? `\n\n${note}` : ""}`;
    await pc(`/api/issues/${s.paperclipId}`, { method: "PATCH", body: JSON.stringify({ reopen: true, status: "todo", comment: text }) }, deps);
    delete s.closedAt;
    delete s.summary;
    s.reopenedAt = at;
  }
  s.review = { at, verdict, ...(note ? { note: note.slice(0, 1000) } : {}) };
  write(store);
  return s.review;
}
