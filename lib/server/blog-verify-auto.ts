import "server-only";
import fs from "node:fs";
import path from "node:path";
import { dataDir, ensureDir } from "./config";
import { writeAtomic } from "./state";
import type { GscDeps } from "./gsc";
import { fetchWpPost, getWpSite, latestWpAudit, type WpPostSummary } from "./wordpress";
import { sentRecords } from "./paperclip";
import { validateAuditTarget, type Resolver } from "./url-guard";
import { keywordPlannerDemand, semrushDemand, type Demand, type IntegrationDeps } from "./integrations";
import { gscAccess, inspectPost, measureAfter, pageMetrics, patchRecord, postOfKey, readRecord } from "./blog-verify";
import {
  AUTO_REVIEWER,
  afterReadyOn,
  classifyIntent,
  compare,
  daysIn,
  dayMs,
  DEFAULT_WINDOW_DAYS,
  editorialChecks,
  findGaps,
  GSC_LAG_DAYS,
  isoDay,
  plainText,
  type EditorialRecord,
  type IntentRecord,
  type PerformanceRecord,
} from "@/lib/blog-verify";

/**
 * The automatic run: fills in all four per-post checks without a person.
 *  1. Intent and demand: Search Console queries, Semrush and Keyword Planner volume, intent, gaps.
 *  2. Editorial: an automatic review of the post's text (answers the query, depth, repetition, examples, links).
 *  3. Indexing: URL Inspection, again after the update and every 7 days.
 *  4. Performance: baseline before the update, the equal window after it, and the comparison.
 * Runs after every blog audit (once a day) and on demand. Records a person typed are never overwritten.
 */

const DAY = 86_400_000;
const REFRESH_DAYS = 7;

export interface AutoDeps {
  gsc?: GscDeps;
  integrations?: IntegrationDeps;
  wpFetcher?: typeof fetch;
  linkFetcher?: typeof fetch;
  resolve?: Resolver;
  now?: () => number;
}

export interface AutoRun {
  startedAt: string;
  finishedAt: string | null;
  posts: number;
  updated: Record<"intent" | "editorial" | "indexing" | "performance", number>;
  sources: { searchConsole: boolean; semrush: boolean; keywordPlanner: boolean };
  problems: string[];
}

const runFile = (siteId: string) => path.join(dataDir(), "wordpress", "verify", `${siteId.replace(/[^a-z0-9-]/gi, "_")}.auto.json`);
export function lastAutoRun(siteId: string): AutoRun | null {
  try {
    return JSON.parse(fs.readFileSync(runFile(siteId), "utf8")) as AutoRun;
  } catch {
    return null;
  }
}
function saveRun(siteId: string, r: AutoRun) {
  ensureDir(path.dirname(runFile(siteId)));
  writeAtomic(runFile(siteId), JSON.stringify(r, null, 2));
}

const running = new Set<string>();
export const autoRunning = (siteId: string) => running.has(siteId);

const older = (iso: string | null | undefined, days: number, now: number) => !iso || now - Date.parse(iso) > days * DAY;
const wpDate = (s: string | null) => (s ? (s.endsWith("Z") ? s : `${s}Z`) : null);

/** Outside links in the post: each checked once (public addresses only), 3xx counts as working. */
async function checkLinks(html: string, own: string, deps: AutoDeps): Promise<{ checked: number; broken: string[] }> {
  const ownHost = new URL(own).hostname;
  const urls = [...new Set([...html.matchAll(/href="(https?:\/\/[^"#]+)"/gi)].map((m) => m[1]))].filter((u) => {
    try {
      return new URL(u).hostname !== ownHost;
    } catch {
      return false;
    }
  }).slice(0, 15);
  const broken: string[] = [];
  let checked = 0;
  for (const u of urls) {
    const t = await validateAuditTarget(u, deps.resolve);
    if (!t.ok) continue; // private or invalid addresses are never fetched
    checked++;
    try {
      let res = await (deps.linkFetcher ?? fetch)(u, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(15_000) });
      if (res.status === 405 || res.status === 403) res = await (deps.linkFetcher ?? fetch)(u, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(15_000) });
      if (res.status >= 400) broken.push(`${u} (HTTP ${res.status})`);
    } catch {
      broken.push(`${u} (no answer)`);
    }
  }
  return { checked, broken };
}

/** When the update went live: the agents' latest closed fix on the post, else WordPress's last change. */
function publication(siteId: string, post: WpPostSummary): { date: string; from: "agents" | "wordpress" } | null {
  const closed = sentRecords(siteId)
    .filter((s) => postOfKey(s.key)?.id === post.id && s.closedAt)
    .map((s) => s.closedAt as string)
    .sort();
  if (closed.length) return { date: closed[closed.length - 1].slice(0, 10), from: "agents" };
  const m = wpDate(post.modified);
  return m ? { date: m.slice(0, 10), from: "wordpress" } : null;
}

export async function autoVerify(siteId: string, deps: AutoDeps = {}, opts: { force?: boolean } = {}): Promise<AutoRun> {
  const site = getWpSite(siteId);
  if (!site) throw Object.assign(new Error("Blog not found."), { status: 404 });
  if (running.has(siteId)) throw Object.assign(new Error("The automatic checks are already running for this blog."), { status: 409 });
  const now = (deps.now ?? Date.now)();
  const prev = lastAutoRun(siteId);
  if (!opts.force && prev?.finishedAt && now - Date.parse(prev.finishedAt) < 6 * 3600_000) return prev;
  running.add(siteId);
  const gscDeps: GscDeps = { ...deps.gsc, now: deps.gsc?.now ?? deps.now };
  const intDeps: IntegrationDeps = { ...deps.integrations, now: deps.integrations?.now ?? deps.now };
  const run: AutoRun = { startedAt: new Date(now).toISOString(), finishedAt: null, posts: 0, updated: { intent: 0, editorial: 0, indexing: 0, performance: 0 }, sources: { searchConsole: false, semrush: false, keywordPlanner: false }, problems: [] };
  const problem = (p: string) => {
    if (!run.problems.includes(p) && run.problems.length < 20) run.problems.push(p);
  };
  try {
    const posts = latestWpAudit(siteId)?.posts ?? [];
    run.posts = posts.length;
    const gsc = await gscAccess(site.url, gscDeps);
    run.sources.searchConsole = gsc.connected;
    if (!gsc.connected) problem(`Search Console: ${gsc.reason}.`);
    const today = isoDay(now);

    for (const post of posts) {
      const rec = readRecord(siteId, post.id);
      const pub = rec?.performance?.publishedFrom === "manual" && rec.performance.publishedAt ? null : publication(siteId, post);
      let content: { title: string; content: string } | null = null;
      const loadContent = async () => {
        if (content) return content;
        try {
          content = await fetchWpPost(siteId, post.id, post.type === "page" ? "page" : "post", { fetcher: deps.wpFetcher });
        } catch (e) {
          problem(`WordPress: ${(e as Error).message}`);
        }
        return content;
      };

      // 1. Intent and demand
      const intentRec = rec?.intent;
      if ((!intentRec || intentRec.auto) && older(intentRec?.at, REFRESH_DAYS, now)) {
        let queries = intentRec?.gscQueries ?? null;
        if (gsc.connected && gsc.property) {
          try {
            const end = now - GSC_LAG_DAYS * DAY;
            queries = (await pageMetrics(gsc.property, post.link, { start: isoDay(end - (DEFAULT_WINDOW_DAYS - 1) * DAY), end: isoDay(end) }, gscDeps)).topQueries;
          } catch (e) {
            problem(`Search Console: ${(e as Error).message}`);
          }
        }
        const top = [...(queries ?? [])].sort((a, b) => b.impressions - a.impressions)[0]?.query;
        const primary = top || post.focusKeyword || post.title;
        const demands: Demand[] = [];
        for (const [name, fn] of [["Semrush", semrushDemand], ["Google Keyword Planner", keywordPlannerDemand]] as const) {
          try {
            const d = await fn(primary, intDeps);
            if (d) {
              demands.push(d);
              if (name === "Semrush") run.sources.semrush = true;
              else run.sources.keywordPlanner = true;
            }
          } catch (e) {
            problem(`${name}: ${(e as Error).message}`);
          }
        }
        const sem = demands.find((d) => d.source === "Semrush");
        const nothing = !queries && !demands.length; // no source at all: leave it Not verified
        const withVolume = demands.find((d) => d.volume != null);
        const c = await loadContent();
        const gaps = queries?.length && c ? findGaps(queries, `${c.title}\n${plainText(c.content)}`) : [];
        const intent: IntentRecord = {
          primaryQuery: primary,
          intent: sem?.intent ?? classifyIntent(primary),
          serpNote: sem && sem.intents.length ? `Semrush classifies searches for “${primary}” as ${sem.intents.join(" and ")}${sem.competition ? `; competition ${Number(sem.competition).toFixed(2)}` : ""}.` : "",
          gap: queries?.length ? (gaps.length ? gaps.join(" ") : "No gap found: the post ranks on page 1 and covers its top searches.") : queries ? "No Search Console searches for this page in the last 28 days yet." : "",
          demand: withVolume ? { source: withVolume.source, volume: `${withVolume.volume!.toLocaleString("en-US")}/month (${withVolume.country.toUpperCase()})`, note: "" } : null,
          demandAll: demands.map((d) => ({ source: d.source, volume: d.volume, cpc: d.cpc, competition: d.competition })),
          gscQueries: queries,
          gscQueriesAt: queries ? new Date(now).toISOString() : null,
          by: AUTO_REVIEWER,
          at: new Date(now).toISOString(),
          auto: true,
        };
        if (!nothing) {
          patchRecord(siteId, post.id, { intent });
          run.updated.intent++;
        }
      }

      // 2. Editorial review
      const ed = readRecord(siteId, post.id)?.editorial;
      const contentChanged = ed?.auto && wpDate(post.modified) && ed.auto.contentModified !== wpDate(post.modified);
      if (!ed || (ed.auto && (contentChanged || older(`${ed.reviewDate}T00:00:00Z`, 30, now)))) {
        const c = await loadContent();
        if (c) {
          const primary = readRecord(siteId, post.id)?.intent?.primaryQuery || post.focusKeyword || post.title;
          const links = await checkLinks(c.content, post.link, deps);
          const checks = editorialChecks({ title: c.title, html: c.content, primaryQuery: primary, links });
          const failed = checks.filter((x) => !x.ok);
          const ok = (k: string) => checks.find((x) => x.key === k)?.ok ?? false;
          const editorial: EditorialRecord = {
            reviewer: AUTO_REVIEWER,
            reviewDate: today,
            answersMainQuestion: ok("answers") && ok("length"),
            factsVerified: ok("sources"),
            sources: checks.find((x) => x.key === "sources")!.detail,
            examplesAccurate: ok("examples"),
            aiSectionsChecked: ok("repetition"),
            result: failed.length ? "changes_requested" : "passed",
            notes: failed.length ? failed.map((x) => `${x.label}: ${x.detail}`).join(" ") : "",
            auto: { checks, contentModified: wpDate(post.modified) },
          };
          patchRecord(siteId, post.id, { editorial });
          run.updated.editorial++;
        }
      }

      // 4a. Publication date and baseline (before indexing, which compares the crawl with this date)
      let perf: PerformanceRecord = readRecord(siteId, post.id)?.performance ?? { baseline: null, publishedAt: null, after: null, reviewedBy: "", reviewedAt: null, notes: "" };
      let perfChanged = false;
      if (pub && perf.publishedAt !== pub.date) {
        perf = { ...perf, publishedAt: pub.date, publishedFrom: pub.from, after: null, reviewedBy: "", reviewedAt: null };
        perfChanged = true;
      }
      if (gsc.connected && gsc.property) {
        const lastComplete = now - GSC_LAG_DAYS * DAY;
        const endBefore = perf.publishedAt ? Math.min(dayMs(perf.publishedAt) - DAY, lastComplete) : lastComplete;
        const stale = perf.baseline && perf.publishedAt && dayMs(perf.baseline.end) >= dayMs(perf.publishedAt);
        if (!perf.baseline || stale) {
          try {
            perf = { ...perf, baseline: await pageMetrics(gsc.property, post.link, { start: isoDay(endBefore - (DEFAULT_WINDOW_DAYS - 1) * DAY), end: isoDay(endBefore) }, gscDeps), after: null, reviewedBy: "", reviewedAt: null };
            perfChanged = true;
          } catch (e) {
            problem(`Search Console: ${(e as Error).message}`);
          }
        }
      }
      if (perfChanged) {
        patchRecord(siteId, post.id, { performance: perf });
        run.updated.performance++;
      }

      // 3. Indexing
      if (gsc.connected) {
        const ix = readRecord(siteId, post.id)?.indexing;
        const crawledBeforeUpdate = ix?.lastCrawlTime && perf.publishedAt && Date.parse(ix.lastCrawlTime) < dayMs(perf.publishedAt);
        if (!ix || older(ix.checkedAt, REFRESH_DAYS, now) || (crawledBeforeUpdate && older(ix.checkedAt, 1, now))) {
          try {
            await inspectPost(siteId, post.id, gscDeps);
            run.updated.indexing++;
          } catch (e) {
            problem(`URL Inspection: ${(e as Error).message}`);
          }
        }
      }

      // 4b. After-window and the automatic review of the comparison
      perf = readRecord(siteId, post.id)?.performance ?? perf;
      if (gsc.connected && perf.baseline && perf.publishedAt && !perf.after && now >= dayMs(afterReadyOn(perf.publishedAt, daysIn(perf.baseline)))) {
        try {
          await measureAfter(siteId, post.id, gscDeps);
          perf = readRecord(siteId, post.id)!.performance!;
          run.updated.performance++;
        } catch (e) {
          problem(`Search Console: ${(e as Error).message}`);
        }
      }
      if (perf.baseline && perf.after && !perf.reviewedBy) {
        const c = compare(perf.baseline, perf.after);
        patchRecord(siteId, post.id, { performance: { ...perf, reviewedBy: AUTO_REVIEWER, reviewedAt: new Date(now).toISOString(), notes: c.advice } });
        run.updated.performance++;
      }
    }
  } finally {
    run.finishedAt = new Date((deps.now ?? Date.now)()).toISOString();
    saveRun(siteId, run);
    running.delete(siteId);
  }
  return run;
}

/** Start the automatic run without waiting (after an audit, or from the "Run now" button). */
export function startAutoVerify(siteId: string, opts: { force?: boolean } = {}) {
  if (running.has(siteId)) return false;
  void autoVerify(siteId, {}, opts).catch((e) => console.error("[verify]", (e as Error).message));
  return true;
}
