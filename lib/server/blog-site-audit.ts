import "server-only";
import { listAudits, loadAudit } from "./audits";
import { createAudit } from "./audit-service";
import { runningJobs } from "./jobs";
import { maxConcurrentAudits } from "./config";
import { readState } from "./state";
import { runExtraChecks } from "./extra-checks";
import { mapFullAudit, urlKey, type FullAuditSummary, type FullFinding } from "@/lib/blog-full-audit";
import type { WpCheckDef, WpData, WpIssue } from "@/lib/wp-checks";
import type { AuditSummary } from "@/types/api";
import type { EngineAudit } from "@/types/engine";

/**
 * Connects a blog to the full SEO crawl of its host. One crawl of blogs.example.com covers every
 * blog on it; a fresh crawl starts when the newest one is older than FULL_CRAWL_EVERY_H.
 */
export const FULL_CRAWL_EVERY_H = 20;
const H = 3_600_000;

export interface FullAuditDeps {
  /** Newest finished crawl of this host (default: from the reports folder) */
  latest?: (domain: string) => { id: string; at: string; score: number | null; grade: string | null; audit: EngineAudit } | null;
  /** Is a crawl of this host running? */
  running?: (domain: string) => boolean;
  /** Start a crawl of this URL (default: a normal audit, like New audit in the app). false = never start */
  start?: ((url: string) => Promise<void>) | false;
  now?: number;
}

export const hostDomain = (url: string) => new URL(url).hostname.toLowerCase().replace(/^www\./, "");
const when = (a: AuditSummary) => a.finishedAt ?? a.startedAt ?? a.createdAt;

function defaultLatest(domain: string) {
  const a = listAudits({ includeHidden: true }).filter((x) => x.domain === domain && x.hasResults && x.status === "completed").sort((x, y) => when(y).localeCompare(when(x)))[0];
  if (!a) return null;
  const audit = loadAudit(a.id);
  return audit ? { id: a.id, at: when(a), score: a.score, grade: a.grade, audit } : null;
}
const defaultRunning = (domain: string) => runningJobs().some((j) => j.domain === domain);
async function defaultStart(url: string) {
  if (runningJobs().length >= maxConcurrentAudits()) return;
  await createAudit({ url, options: { full: false } });
}

export interface FullAuditResult {
  issues: WpIssue[];
  defs: Record<string, WpCheckDef>;
  full: (FullAuditSummary & { running: boolean }) | null;
  notes: string[];
}

/** Map the newest crawl of the blog's host onto the blog, and start a new crawl when it is due. */
export async function fullAuditForBlog(site: { url: string }, data: WpData, others: string[], existing: WpIssue[], deps: FullAuditDeps = {}): Promise<FullAuditResult> {
  const domain = hostDomain(site.url);
  const now = deps.now ?? Date.now();
  const notes: string[] = [];
  let latest: ReturnType<typeof defaultLatest> = null;
  try {
    latest = (deps.latest ?? defaultLatest)(domain);
  } catch {
    latest = null;
  }
  let running = (deps.running ?? defaultRunning)(domain);
  const start = deps.start === undefined ? (process.env.VITEST ? false : defaultStart) : deps.start;
  if (!running && start && (!latest || now - Date.parse(latest.at) >= FULL_CRAWL_EVERY_H * H)) {
    const origin = new URL(site.url).origin;
    try {
      await start(`${origin}/`);
      running = (deps.running ?? defaultRunning)(domain);
    } catch (e) {
      const msg = (e as Error).message;
      notes.push(/private|local|loopback|internal|resolve|not allowed|port/i.test(msg) ? `The full SEO crawl (Google checklist, Site Explorer, technical checks) only runs on a public website, so it is skipped for this test blog at ${new URL(site.url).host}. The WordPress checks below still run.` : `Could not start the full SEO crawl of ${new URL(site.url).host}: ${msg}`);
    }
  }
  if (!latest) {
    if (running) notes.push(`The full SEO crawl of ${domain} is running. Its results are added at the next audit of this blog.`);
    return { issues: [], defs: {}, full: null, notes };
  }
  const mine = urlKey(site.url);
  const hostRoot = !others.some((o) => mine.startsWith(`${urlKey(o)}/`));
  const keywords = readState().keywords[latest.id] ?? [];
  const engineFindings: FullFinding[] = latest.audit.findings.map((f) => ({ id: f.id, severity: f.severity, title: f.title, fix: f.fix, urls: (f.urls ?? []).filter((u): u is string => typeof u === "string"), count: f.count, evidence: f.evidence ?? "", group: "engine" }));
  let extra: FullFinding[] = [];
  try {
    extra = runExtraChecks(latest.audit, keywords).findings.map((f) => ({ id: f.id, severity: f.severity, title: f.title, fix: f.fix, urls: (f.urls ?? []).filter((u): u is string => typeof u === "string"), count: f.count, evidence: f.evidence ?? "", group: f.group }));
  } catch {
    extra = [];
  }
  const m = mapFullAudit(latest.audit, [...engineFindings, ...extra], data, { url: site.url, others, hostRoot }, existing);
  const posts = data.posts.filter((p) => p.status === "publish").length;
  if (posts && m.matched === 0) notes.push(`The full SEO crawl of ${domain} (${latest.at.slice(0, 10)}) did not reach this blog's posts, so only its site-wide findings apply.`);
  return { issues: m.issues, defs: m.defs, full: { auditId: latest.id, at: latest.at, score: latest.score, grade: latest.grade, matched: m.matched, posts, running }, notes };
}
