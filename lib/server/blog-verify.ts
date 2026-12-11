import "server-only";
import fs from "node:fs";
import path from "node:path";
import { dataDir, ensureDir } from "./config";
import { writeAtomic } from "./state";
import { inspectUrl, listProperties, matchProperty, query, readServiceAccount, type GscDeps } from "./gsc";
import { getWpSite, latestWpAudit, type WpPostSummary } from "./wordpress";
import { sentRecords } from "./paperclip";
import { hostDomain } from "./blog-site-audit";
import {
  afterReadyOn,
  afterWindow,
  baselineWindow,
  daysIn,
  dayMs,
  tracksFor,
  type EditorialRecord,
  type GscAccess,
  type IndexingRecord,
  type IntentRecord,
  type Metrics,
  type PerformanceRecord,
  type PostTracks,
  type PostVerification,
  type QueryRow,
  type SeoFixState,
} from "@/lib/blog-verify";

export class VerifyError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

type Store = Record<string, PostVerification>; // postId -> record

const file = (siteId: string) => path.join(dataDir(), "wordpress", "verify", `${siteId.replace(/[^a-z0-9-]/gi, "_")}.json`);

function read(siteId: string): Store {
  try {
    return JSON.parse(fs.readFileSync(file(siteId), "utf8")) as Store;
  } catch {
    return {};
  }
}
function write(siteId: string, s: Store) {
  ensureDir(path.dirname(file(siteId)));
  writeAtomic(file(siteId), JSON.stringify(s, null, 2));
}

// ------------------------------------------------------------------ Search Console access

const isLocal = (url: string) => {
  try {
    const h = new URL(url).hostname;
    return h === "localhost" || h.endsWith(".local") || h.endsWith(".test") || /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h);
  } catch {
    return true;
  }
};

export async function gscAccess(siteUrl: string, deps: GscDeps = {}): Promise<GscAccess> {
  const sa = deps.sa === undefined ? readServiceAccount() : deps.sa;
  if (!sa) return { connected: false, property: null, reason: "not set up in Settings yet" };
  if (isLocal(siteUrl)) return { connected: false, property: null, reason: "a local test blog is not in Search Console" };
  try {
    const props = await listProperties({ ...deps, sa });
    const property = matchProperty(hostDomain(siteUrl), props);
    if (!property) return { connected: false, property: null, reason: `the service account has no Search Console property for ${new URL(siteUrl).hostname}` };
    return { connected: true, property, reason: null };
  } catch (e) {
    return { connected: false, property: null, reason: (e as Error).message };
  }
}

/** Clicks, impressions, CTR, position and top queries of one URL over a date range. */
export async function pageMetrics(property: string, url: string, range: { start: string; end: string }, deps: GscDeps = {}): Promise<Metrics> {
  const filter = { dimensionFilterGroups: [{ filters: [{ dimension: "page", operator: "equals", expression: url }] }] };
  const [totals, queries] = await Promise.all([
    query(property, { startDate: range.start, endDate: range.end, ...filter }, deps),
    query(property, { startDate: range.start, endDate: range.end, dimensions: ["query"], rowLimit: 25, ...filter }, deps),
  ]);
  const t = totals[0];
  return {
    start: range.start,
    end: range.end,
    clicks: t?.clicks ?? 0,
    impressions: t?.impressions ?? 0,
    ctr: t?.ctr ?? 0,
    position: t?.position ?? 0,
    topQueries: queries.map((r): QueryRow => ({ query: r.keys?.[0] ?? "", clicks: r.clicks, impressions: r.impressions, ctr: r.ctr, position: r.position })),
    capturedAt: new Date((deps.now ?? Date.now)()).toISOString(),
  };
}

// ------------------------------------------------------------------ per-post state

const postOfKey = (key: string): { type: string; id: number } | null => {
  const m = /^[^:]+:(post|page):(\d+)(?::|$)/.exec(key);
  return m ? { type: m[1], id: Number(m[2]) } : null;
};

function seoState(siteId: string, postId: number, auditIssues: Array<{ key: string; advice?: boolean }> | null) {
  const sent = sentRecords(siteId).filter((s) => postOfKey(s.key)?.id === postId);
  const open = auditIssues ? auditIssues.filter((i) => !i.advice && postOfKey(i.key)?.id === postId) : [];
  const openKeys = new Set(open.map((i) => i.key));
  const state: SeoFixState = {
    audited: auditIssues !== null,
    open: open.length,
    fixed: sent.filter((s) => s.closedAt && !openKeys.has(s.key)).length,
    waiting: sent.filter((s) => !s.closedAt && openKeys.has(s.key)).length,
  };
  const aiSections = sent.some((s) => s.writeKind === "expand" && s.closedAt);
  return { state, aiSections };
}

export interface PostRow {
  post: WpPostSummary;
  seo: SeoFixState;
  aiSections: boolean;
  record: PostVerification | null;
  tracks: PostTracks;
  /** When the post-update window has complete data (null: no baseline / no publication date) */
  afterReadyOn: string | null;
}

export async function verificationView(siteId: string, deps: GscDeps = {}) {
  const site = getWpSite(siteId);
  if (!site) throw new VerifyError(404, "Blog not found.");
  const audit = latestWpAudit(siteId);
  const gsc = await gscAccess(site.url, deps);
  const store = read(siteId);
  const now = (deps.now ?? Date.now)();
  const posts = audit?.posts ?? [];
  const rows: PostRow[] = posts.map((post) => {
    const { state, aiSections } = seoState(siteId, post.id, audit ? audit.issues : null);
    const record = store[post.id] ?? null;
    const perf = record?.performance;
    return {
      post,
      seo: state,
      aiSections,
      record,
      tracks: tracksFor(record, state, gsc, aiSections, now),
      afterReadyOn: perf?.baseline && perf.publishedAt ? afterReadyOn(perf.publishedAt, daysIn(perf.baseline)) : null,
    };
  });
  return {
    site: { id: site.id, name: site.name, url: site.url },
    auditedAt: audit?.at ?? null,
    needsAudit: !audit || !audit.posts,
    gsc,
    rows,
    auto: await import("./blog-verify-auto").then((m) => ({ last: m.lastAutoRun(siteId), running: m.autoRunning(siteId) })),
  };
}

function postOf(siteId: string, postId: number): WpPostSummary {
  const post = latestWpAudit(siteId)?.posts?.find((p) => p.id === postId);
  if (!post) throw new VerifyError(404, "Post not found in the latest audit. Run an audit of the blog first.");
  return post;
}

function save(siteId: string, postId: number, patch: Partial<Pick<PostVerification, "intent" | "editorial" | "indexing" | "performance">>) {
  const post = postOf(siteId, postId);
  const store = read(siteId);
  const cur: PostVerification = store[postId] ?? { postId, url: post.link, title: post.title, intent: null, editorial: null, indexing: null, performance: null, updatedAt: "" };
  store[postId] = { ...cur, ...patch, url: post.link, title: post.title, updatedAt: new Date().toISOString() };
  write(siteId, store);
  return store[postId];
}

export function readRecord(siteId: string, postId: number): PostVerification | null {
  return read(siteId)[postId] ?? null;
}

// ------------------------------------------------------------------ edits by a person

export function saveIntent(siteId: string, postId: number, r: Omit<IntentRecord, "gscQueries" | "gscQueriesAt" | "at">) {
  const prev = readRecord(siteId, postId)?.intent;
  return save(siteId, postId, { intent: { ...r, gscQueries: prev?.gscQueries ?? null, gscQueriesAt: prev?.gscQueriesAt ?? null, at: new Date().toISOString() } });
}

export function saveEditorial(siteId: string, postId: number, r: EditorialRecord) {
  return save(siteId, postId, { editorial: r });
}

export function saveIndexingManual(siteId: string, postId: number, r: { coverageState: string; googleCanonical: string; checkedOn: string }) {
  const rec: IndexingRecord = {
    source: "manual",
    coverageState: r.coverageState,
    verdict: null,
    googleCanonical: r.googleCanonical.trim() || null,
    userCanonical: null,
    lastCrawlTime: null,
    link: null,
    checkedAt: new Date(`${r.checkedOn}T12:00:00Z`).toISOString(),
  };
  return save(siteId, postId, { indexing: rec });
}

const emptyPerf = (): PerformanceRecord => ({ baseline: null, publishedAt: null, after: null, reviewedBy: "", reviewedAt: null, notes: "" });

export function savePerformanceMeta(siteId: string, postId: number, r: { publishedAt?: string | null; reviewedBy?: string; notes?: string }) {
  const prev = readRecord(siteId, postId)?.performance ?? emptyPerf();
  const next: PerformanceRecord = { ...prev };
  if (r.publishedAt !== undefined) {
    if (r.publishedAt !== prev.publishedAt) next.after = null; // a new date means a new comparison window
    next.publishedAt = r.publishedAt;
  }
  if (r.notes !== undefined) next.notes = r.notes;
  if (r.reviewedBy !== undefined) {
    if (r.reviewedBy.trim() && !next.after) throw new VerifyError(409, "There is no before/after comparison to review yet.");
    next.reviewedBy = r.reviewedBy.trim();
    next.reviewedAt = r.reviewedBy.trim() ? new Date().toISOString() : null;
  }
  return save(siteId, postId, { performance: next });
}

// ------------------------------------------------------------------ Search Console actions

async function needGsc(siteId: string, deps: GscDeps) {
  const site = getWpSite(siteId);
  if (!site) throw new VerifyError(404, "Blog not found.");
  const gsc = await gscAccess(site.url, deps);
  if (!gsc.connected || !gsc.property) throw new VerifyError(412, `Search Console is not available for this blog: ${gsc.reason}. Record the result by hand, or mark it Not verified.`);
  return gsc.property;
}

/** Load the URL's top queries (last 28 complete days) into check 1. */
export async function loadQueries(siteId: string, postId: number, deps: GscDeps = {}) {
  const property = await needGsc(siteId, deps);
  const post = postOf(siteId, postId);
  const m = await pageMetrics(property, post.link, baselineWindow((deps.now ?? Date.now)()), deps);
  const prev = readRecord(siteId, postId)?.intent;
  const intent: IntentRecord = prev
    ? { ...prev, gscQueries: m.topQueries, gscQueriesAt: m.capturedAt }
    : { primaryQuery: m.topQueries[0]?.query ?? post.focusKeyword, intent: "", serpNote: "", gap: "", demand: null, gscQueries: m.topQueries, gscQueriesAt: m.capturedAt, by: "", at: null };
  return save(siteId, postId, { intent });
}

/** Run URL Inspection for the post (check 3). */
export async function inspectPost(siteId: string, postId: number, deps: GscDeps = {}) {
  const property = await needGsc(siteId, deps);
  const post = postOf(siteId, postId);
  const i = await inspectUrl(property, post.link, deps);
  const rec: IndexingRecord = {
    source: "gsc",
    coverageState: i.coverageState ?? "",
    verdict: i.verdict,
    googleCanonical: i.googleCanonical,
    userCanonical: i.userCanonical,
    lastCrawlTime: i.lastCrawlTime,
    link: i.link,
    checkedAt: i.inspectedAt,
  };
  return save(siteId, postId, { indexing: rec });
}

/** Record the before-edit baseline (check 4). Refused once a baseline exists, so it cannot be overwritten by mistake. */
export async function recordBaseline(siteId: string, postId: number, opts: { days?: number; replace?: boolean } = {}, deps: GscDeps = {}) {
  const prev = readRecord(siteId, postId)?.performance ?? emptyPerf();
  if (prev.baseline && !opts.replace) throw new VerifyError(409, "A baseline is already recorded for this post.");
  const property = await needGsc(siteId, deps);
  const post = postOf(siteId, postId);
  const baseline = await pageMetrics(property, post.link, baselineWindow((deps.now ?? Date.now)(), opts.days), deps);
  return save(siteId, postId, { performance: { ...prev, baseline, after: null, reviewedBy: "", reviewedAt: null } });
}

/** Measure the equal post-update window once its data is complete (check 4). */
export async function measureAfter(siteId: string, postId: number, deps: GscDeps = {}) {
  const prev = readRecord(siteId, postId)?.performance;
  if (!prev?.baseline) throw new VerifyError(409, "Record a baseline before the edit first.");
  if (!prev.publishedAt) throw new VerifyError(409, "Log the date the update went live first.");
  const days = daysIn(prev.baseline);
  const ready = afterReadyOn(prev.publishedAt, days);
  if ((deps.now ?? Date.now)() < dayMs(ready)) throw new VerifyError(409, `Not enough data yet: the ${days}-day window after ${prev.publishedAt} is complete on ${ready}.`);
  const property = await needGsc(siteId, deps);
  const post = postOf(siteId, postId);
  const after = await pageMetrics(property, post.link, afterWindow(prev.publishedAt, days), deps);
  return save(siteId, postId, { performance: { ...prev, after, reviewedBy: "", reviewedAt: null } });
}

/**
 * Before the agents edit posts: record a baseline for each post that has none yet, when Search
 * Console is available. Best effort; never blocks sending fixes.
 */
export async function baselinesBeforeEdit(siteId: string, postIds: number[], deps: GscDeps = {}): Promise<number> {
  const site = getWpSite(siteId);
  if (!site || !postIds.length) return 0;
  const gsc = await gscAccess(site.url, deps);
  if (!gsc.connected) return 0;
  let n = 0;
  for (const id of [...new Set(postIds)]) {
    if (readRecord(siteId, id)?.performance?.baseline) continue;
    try {
      await recordBaseline(siteId, id, {}, deps);
      n++;
    } catch {
      /* one post failing does not stop the others */
    }
  }
  return n;
}

export { postOfKey };

/** Write part of a post's record (used by the automatic run). */
export function patchRecord(siteId: string, postId: number, patch: Partial<Pick<PostVerification, "intent" | "editorial" | "indexing" | "performance">>) {
  return save(siteId, postId, patch);
}
