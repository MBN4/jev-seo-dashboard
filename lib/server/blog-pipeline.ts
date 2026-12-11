import "server-only";
import fs from "node:fs";
import path from "node:path";
import { dataDir, ensureDir } from "./config";
import { writeAtomic } from "./state";
import { auditWpSite, type WpAudit, type WpSite } from "./wordpress";
import { paperclipSettings, reconcileWithAudit, sendToPaperclip, type SendResult } from "./paperclip";

/**
 * One blog run: audit -> verify Paperclip's earlier work (close / reopen) -> send new issues to
 * Paperclip when auto-fix is on. Every step is written to the activity log shown on the Overview.
 */

export interface BlogActivity {
  at: string;
  siteId: string;
  site: string;
  kind: "audit" | "sent" | "verified" | "reopened" | "error";
  text: string;
  count?: number;
  keys?: string[];
}

const file = () => path.join(dataDir(), "wordpress", "activity.json");
const MAX = 300;

export function readActivity(): BlogActivity[] {
  try {
    const a = JSON.parse(fs.readFileSync(file(), "utf8"));
    return Array.isArray(a) ? a : [];
  } catch {
    return [];
  }
}

export function logActivity(e: Omit<BlogActivity, "at"> & { at?: string }) {
  const list = readActivity();
  list.unshift({ at: e.at ?? new Date().toISOString(), ...e } as BlogActivity);
  ensureDir(path.dirname(file()));
  writeAtomic(file(), JSON.stringify(list.slice(0, MAX)));
}

export interface BlogRunResult {
  audit: WpAudit;
  paperclip: { verified: string[]; reopened: string[] };
  sent: SendResult | null;
  sendError: string | null;
}

/** Blogs being audited right now (in this process), with when the audit started. */
const g = globalThis as unknown as { __apBlogAuditing?: Map<string, string> };
const auditing = (g.__apBlogAuditing ??= new Map<string, string>());
export function auditingNow(): Array<{ siteId: string; startedAt: string }> {
  return [...auditing.entries()].map(([siteId, startedAt]) => ({ siteId, startedAt }));
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : /(s|x|ch|sh)$/.test(w) ? "es" : "s"}`;

export async function runBlogAudit(site: WpSite, deps: { fetcher?: typeof fetch; pcFetcher?: typeof fetch } = {}): Promise<BlogRunResult> {
  const pcDeps = { fetcher: deps.pcFetcher };
  let audit: WpAudit;
  auditing.set(site.id, new Date().toISOString());
  try {
    audit = await auditWpSite(site, { fetcher: deps.fetcher });
  } catch (e) {
    logActivity({ siteId: site.id, site: site.name, kind: "error", text: `Audit failed: ${(e as Error).message}` });
    throw e;
  } finally {
    auditing.delete(site.id);
  }
  const fixable = audit.issues.filter((i) => !i.advice);
  const advice = audit.issues.length - fixable.length;
  const byTier = fixable.reduce<Record<string, number>>((m, i) => ((m[i.tier] = (m[i.tier] ?? 0) + 1), m), {});
  logActivity({
    at: audit.at, siteId: site.id, site: site.name, kind: "audit", count: fixable.length,
    text: `Audited ${plural(audit.counts.posts, "post")}, ${plural(audit.counts.pages, "page")}${audit.counts.images != null ? ` and ${plural(audit.counts.images, "image")}` : ""}: ${plural(fixable.length, "issue")}${fixable.length ? ` (${Object.entries(byTier).map(([t, n]) => `${n} ${t}`).join(", ")})` : ""}${audit.full ? `, plus ${plural(advice, "piece")} of advice from the full SEO crawl` : ""}`,
  });

  const paperclip = await reconcileWithAudit(audit, pcDeps).catch(() => ({ verified: [] as string[], reopened: [] as string[] }));
  if (paperclip.verified.length) logActivity({ siteId: site.id, site: site.name, kind: "verified", count: paperclip.verified.length, keys: paperclip.verified, text: `Verified ${plural(paperclip.verified.length, "fix")} and closed ${paperclip.verified.length === 1 ? "it" : "them"} in Paperclip` });
  if (paperclip.reopened.length) logActivity({ siteId: site.id, site: site.name, kind: "reopened", count: paperclip.reopened.length, keys: paperclip.reopened, text: `${plural(paperclip.reopened.length, "fix")} did not hold: reopened in Paperclip` });

  let sent: SendResult | null = null;
  let sendError: string | null = null;
  if (site.autoFix !== false && paperclipSettings().companyId && fixable.length) {
    try {
      sent = await sendToPaperclip(site.id, null, pcDeps);
      if (sent.created.length) logActivity({ siteId: site.id, site: site.name, kind: "sent", count: sent.created.length, keys: sent.created.map((c) => c.key), text: `Sent ${plural(sent.created.length, "issue")} to Paperclip automatically` });
    } catch (e) {
      sendError = (e as Error).message;
      logActivity({ siteId: site.id, site: site.name, kind: "error", text: `Could not send to Paperclip: ${sendError}` });
    }
  }
  // Fill in the per-post verification checks automatically (in the background; real runs only)
  if (!deps.fetcher) await import("./blog-verify-auto").then((m) => m.startAutoVerify(site.id, { force: true })).catch(() => undefined);
  return { audit, paperclip, sent, sendError };
}
