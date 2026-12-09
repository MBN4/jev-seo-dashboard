/**
 * The full SEO crawl (Google checklist, Site Explorer, technical and extra checks) applied to one
 * WordPress blog. Pure: takes the engine audit of the blog's host plus the blog's own data and
 * returns blog issues.
 *
 * - Things an agent can change inside a post become fixes: the SEO title (AI writer), internal
 *   links that go through a redirect (pointed at the final address), and links to external pages
 *   that are gone (404/410: the link is removed, its text kept).
 * - Everything else the crawl found on this blog's pages (headings, schema, speed, canonical, E-E-A-T…)
 *   becomes advice: shown with the fix, never sent to an agent, because it lives in the theme,
 *   the server or the content strategy rather than in one post's fields.
 * Nothing is invented: every issue comes from a finding in the crawl.
 */
import { priorityOf } from "@/lib/priorities";
import { editUrl, type WpCheckDef, type WpData, type WpIssue, type WpPost } from "@/lib/wp-checks";
import type { EngineAudit, EnginePage, Severity } from "@/types/engine";

export interface FullFinding {
  id: string;
  severity: Severity;
  title: string;
  fix: string;
  urls: string[];
  count: number;
  evidence: string;
  /** "engine" (Google checklist / Site Explorer / technical) or an extra-checks group */
  group: string;
}

export interface FullAuditSummary {
  auditId: string;
  at: string;
  score: number | null;
  grade: string | null;
  /** Blog posts/pages found in the crawl, of all published ones */
  matched: number;
  posts: number;
}

/** Already checked from the WordPress data itself (more precisely), so not repeated. */
const COVERED = new Set(["meta_missing", "meta_duplicate", "thin_content", "broken_internal_links", "images_alt"]);
/** Turned into per-post SEO title fixes. */
const TITLE_IDS = new Set(["title_missing", "title_length", "title_duplicate", "kw_title"]);
/** Turned into link fixes inside post content. */
const LINK_IDS = new Set(["links_to_redirects", "broken_external_links"]);

export const FULL_CHECKS: Record<string, WpCheckDef> = {
  full_seo_title: { title: "SEO title needs work", severity: "medium", owner: "Content", tier: "P2", why: "The title is the headline of the search result. Google rewrites or cuts titles that are missing, too long, too short or shared with another page." },
  full_redirect_link: { title: "Link goes through a redirect", severity: "low", owner: "Dev", tier: "Weekly", why: "Each redirect slows the reader down and wastes crawl budget. Linking to the final address is faster." },
  full_broken_external: { title: "Link to a page that no longer exists", severity: "medium", owner: "Dev", tier: "P2", why: "A link to a missing page on another site frustrates readers and makes the post look neglected." },
};

/** host + path, lower case, no www, no trailing slash, no query/hash. */
export function urlKey(u: string): string {
  try {
    const x = new URL(u);
    return `${x.hostname.toLowerCase().replace(/^www\./, "")}${decodeURI(x.pathname).replace(/\/+$/, "").toLowerCase()}`;
  } catch {
    return u.toLowerCase();
  }
}

const SEV: Record<Severity, WpIssue["severity"]> = { critical: "high", high: "high", medium: "medium", low: "low", info: "info" };

/** Does this URL belong to `siteUrl` rather than to one of the other blogs on the same host? */
export function belongsTo(u: string, siteUrl: string, others: string[]): boolean {
  const k = urlKey(u);
  const mine = urlKey(siteUrl);
  if (k !== mine && !k.startsWith(`${mine}/`)) return false;
  return !others.some((o) => {
    const ok = urlKey(o);
    return ok.length > mine.length && (k === ok || k.startsWith(`${ok}/`));
  });
}

const inContent = (p: WpPost, url: string) => {
  const bare = url.replace(/\/$/, "");
  return p.content.includes(`"${bare}"`) || p.content.includes(`"${bare}/"`) || p.content.includes(`'${bare}'`) || p.content.includes(`'${bare}/'`);
};

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

export function mapFullAudit(
  engine: EngineAudit,
  findings: FullFinding[],
  d: WpData,
  site: { url: string; others: string[]; hostRoot: boolean },
  existing: WpIssue[] = [],
): { issues: WpIssue[]; defs: Record<string, WpCheckDef>; matched: number } {
  const live = d.posts.filter((p) => p.status === "publish");
  const byUrl = new Map(live.map((p) => [urlKey(p.link), p]));
  const pageOf = new Map<WpPost, EnginePage>();
  for (const pg of engine.pages) {
    if (pg.kind === "redirect") continue;
    const post = byUrl.get(urlKey(pg.url)) ?? (pg.final_url ? byUrl.get(urlKey(pg.final_url)) : undefined);
    if (post && !pageOf.has(post)) pageOf.set(post, pg);
  }
  const postAt = (u: string) => byUrl.get(urlKey(u));
  const obj = (p: WpPost): WpIssue["object"] => ({ type: p.type, id: p.id, title: p.title || "(no title)", url: p.link, editUrl: editUrl(d.siteUrl, p.type, p.id) });
  const issues: WpIssue[] = [];
  const defs: Record<string, WpCheckDef> = { ...FULL_CHECKS };
  const fixDef = (check: keyof typeof FULL_CHECKS) => FULL_CHECKS[check];

  // 1. SEO titles: one issue per post, with every reason the crawl gave
  const titleReasons = new Map<WpPost, string[]>();
  for (const f of findings.filter((x) => TITLE_IDS.has(x.id))) {
    for (const u of f.urls) {
      const p = postAt(u);
      if (!p) continue;
      const pg = pageOf.get(p);
      const t = (pg?.title ?? "").trim();
      const reason =
        f.id === "title_missing" ? "it has no title tag"
        : f.id === "title_length" ? (t.length > 60 ? `it is too long (${t.length} characters; Google shows about 60)` : `it is too short (${t.length} characters)`)
        : f.id === "title_duplicate" ? "another page uses the same title"
        : "it does not contain the focus keyword";
      // The WordPress check already renames posts whose own title is duplicated: do not do both
      if (f.id === "title_duplicate" && existing.some((i) => i.check === "title_duplicate" && i.object.id === p.id && i.object.type === p.type)) continue;
      titleReasons.set(p, [...(titleReasons.get(p) ?? []), reason]);
    }
  }
  // A Yoast SEO title set since the crawl (by the agent or a person) settles it until the next crawl
  const seoTitles = live.map((p) => (p.meta._yoast_wpseo_title ?? "").trim().toLowerCase()).filter(Boolean);
  const titleFixed = (p: WpPost) => {
    const t = (p.meta._yoast_wpseo_title ?? "").trim();
    return t.length >= 30 && t.length <= 60 && !t.includes("%%") && seoTitles.filter((x) => x === t.toLowerCase()).length === 1;
  };
  for (const [p, reasons] of titleReasons) {
    if (titleFixed(p)) continue;
    const def = fixDef("full_seo_title");
    const t = (pageOf.get(p)?.title ?? "").trim();
    issues.push({
      key: `full_seo_title:${p.type}:${p.id}`, check: "full_seo_title", title: def.title, severity: def.severity, tier: def.tier, owner: def.owner, object: obj(p),
      found: `The title in search results${t ? ` (“${t}”)` : ""}: ${reasons.join("; ")}.`,
      todo: "Write a clear SEO title of 30–60 characters about what this post covers and set it in Yoast SEO.",
      fix: { action: "manual", task: `Set the Yoast SEO title of “${p.title}” to a clear 30–60 character title (${reasons.join("; ")}).`, write: { kind: "seo_title", postId: p.id, postType: p.type, reasons } },
      requiresApproval: false, draft: false,
    });
  }

  // 2. Links inside post content that go through a redirect, or to an external page that is gone
  const redirects = new Map<string, string>();
  for (const pg of engine.pages) {
    const fs = typeof pg.final_status === "number" ? pg.final_status : 200;
    if (pg.kind === "redirect" && pg.final_url && fs < 400 && urlKey(pg.final_url) !== urlKey(pg.url)) redirects.set(urlKey(pg.url), pg.final_url);
  }
  const ext = engine.site.external_status ?? {};
  for (const [p, pg] of pageOf) {
    for (const l of pg.links_internal ?? []) {
      const to = redirects.get(urlKey(l.url));
      if (!to || !inContent(p, l.url) || issues.some((i) => i.key === `full_redirect_link:${p.type}:${p.id}:${l.url}`)) continue;
      const def = fixDef("full_redirect_link");
      const pr = priorityOf("links_to_redirects", "low");
      issues.push({
        key: `full_redirect_link:${p.type}:${p.id}:${l.url}`, check: "full_redirect_link", title: def.title, severity: def.severity, tier: pr.tier, owner: def.owner, object: obj(p),
        found: `The post links to ${l.url}${l.anchor ? ` (“${l.anchor}”)` : ""}, which redirects to ${to}.`,
        todo: `Point the link straight at ${to}.`,
        fix: { action: "replace_link", postId: p.id, postType: p.type, from: l.url, to },
        requiresApproval: false, draft: false,
      });
    }
    for (const l of pg.links_external ?? []) {
      const st = ext[l.url];
      if ((st !== 404 && st !== 410) || !inContent(p, l.url) || issues.some((i) => i.key === `full_broken_external:${p.type}:${p.id}:${l.url}`)) continue;
      const def = fixDef("full_broken_external");
      issues.push({
        key: `full_broken_external:${p.type}:${p.id}:${l.url}`, check: "full_broken_external", title: def.title, severity: def.severity, tier: def.tier, owner: def.owner, object: obj(p),
        found: `The post links to ${l.url}${l.anchor ? ` (“${l.anchor}”)` : ""}, which answers ${st} (the page is gone).`,
        todo: "Remove the link but keep its text, or link to a working page that says the same thing.",
        fix: { action: "replace_link", postId: p.id, postType: p.type, from: l.url, to: null },
        requiresApproval: false, draft: false,
      });
    }
  }

  // 3. Everything else the crawl found on this blog: advice, one entry per check
  for (const f of findings) {
    if (COVERED.has(f.id) || TITLE_IDS.has(f.id) || LINK_IDS.has(f.id) || f.severity === "info") continue;
    const urls = f.urls.length ? f.urls.filter((u) => belongsTo(u, d.siteUrl, site.others)) : [];
    if (f.urls.length ? urls.length === 0 : !site.hostRoot) continue;
    const check = `full:${f.id}`;
    const pr = priorityOf(f.id, f.severity);
    defs[check] = { title: f.title, severity: SEV[f.severity], owner: pr.owner, tier: pr.tier, why: `Found by the full SEO crawl (${f.group === "engine" ? "Google checklist and technical checks" : `extra checks: ${f.group}`}).` };
    const one = urls.length === 1 ? postAt(urls[0]) : undefined;
    const sample = urls.slice(0, 5).map((u) => postAt(u)?.title || u);
    const evidence = f.evidence.length > 300 ? `${f.evidence.slice(0, 297)}…` : f.evidence;
    issues.push({
      key: check, check, title: f.title, severity: SEV[f.severity], tier: pr.tier, owner: pr.owner,
      object: one ? obj(one) : { type: "site", id: 0, title: urls.length ? plural(urls.length, "page") : "Whole site", url: urls[0] ?? d.siteUrl, editUrl: null },
      found: `${urls.length ? `${plural(urls.length, "page")} on this blog${urls.length > 1 ? ` (e.g. ${sample.join(", ")})` : ""}` : "The whole site"}${evidence ? `: ${evidence}` : "."}`,
      todo: f.fix,
      fix: { action: "manual", task: f.fix },
      requiresApproval: false, draft: false, advice: true,
    });
  }
  return { issues, defs, matched: pageOf.size };
}
