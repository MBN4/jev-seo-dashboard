import "server-only";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { dataDir, ensureDir, setting } from "./config";
import { writeAtomic } from "./state";
import { validateAuditTarget } from "./url-guard";
import { fullAuditForBlog, hostDomain, type FullAuditDeps } from "./blog-site-audit";
import type { FullAuditSummary } from "@/lib/blog-full-audit";
import { internalLinks, runWpChecks, wordCount, type WpCheckDef, type WpData, type WpImage, type WpIssue, type WpPost, type WpTerm } from "@/lib/wp-checks";

/**
 * WordPress blogs: connections (site URL + user + application password), reading content through
 * the REST API, running the content checks, and storing each audit.
 *
 * Application passwords are stored in data/wordpress/secrets.json (mode 600) and never returned
 * by any API route. Requests go only to the configured site. Private/local addresses are refused
 * unless AUDITPILOT_WP_ALLOW_PRIVATE=1 (for a local test WordPress).
 */

export interface WpSite {
  id: string;
  name: string;
  /** Base URL of the (sub)site, e.g. https://blogs.theclustox.com/clustox/ */
  url: string;
  username: string;
  addedAt: string;
  /** Send issues to Paperclip automatically after each audit (default on). Deletions still need approval. */
  autoFix?: boolean;
}

interface Store {
  sites: WpSite[];
  /** siteId -> issue key -> approval */
  approvals: Record<string, Record<string, { approvedAt: string }>>;
}

const dir = () => path.join(dataDir(), "wordpress");
const storeFile = () => path.join(dir(), "sites.json");
const secretsFile = () => path.join(dir(), "secrets.json");
const auditDir = (id: string) => path.join(dir(), "audits", id.replace(/[^a-z0-9-]/gi, "_"));

export class WpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

function readStore(): Store {
  try {
    const s = JSON.parse(fs.readFileSync(storeFile(), "utf8"));
    return { sites: Array.isArray(s.sites) ? s.sites : [], approvals: s.approvals ?? {} };
  } catch {
    return { sites: [], approvals: {} };
  }
}
function writeStore(s: Store) {
  ensureDir(dir());
  writeAtomic(storeFile(), JSON.stringify(s, null, 2));
}
function readSecrets(): Record<string, string> {
  try {
    return JSON.parse(fs.readFileSync(secretsFile(), "utf8"));
  } catch {
    return {};
  }
}
function writeSecrets(s: Record<string, string>) {
  ensureDir(dir());
  writeAtomic(secretsFile(), JSON.stringify(s));
  fs.chmodSync(secretsFile(), 0o600);
}

export function listWpSites(): WpSite[] {
  return readStore().sites;
}
export function getWpSite(id: string): WpSite | null {
  return readStore().sites.find((s) => s.id === id) ?? null;
}

export function normalizeSiteUrl(input: string): string {
  let u: URL;
  try {
    u = new URL(/^https?:\/\//i.test(input.trim()) ? input.trim() : `https://${input.trim()}`);
  } catch {
    throw new WpError(422, "Enter the blog's address, for example https://blogs.example.com/news/");
  }
  if (!/^https?:$/.test(u.protocol)) throw new WpError(422, "Only http and https addresses are supported.");
  u.hash = "";
  u.search = "";
  return u.origin + (u.pathname.endsWith("/") ? u.pathname : `${u.pathname}/`);
}

async function guard(url: string) {
  if (setting("WP_ALLOW_PRIVATE") === "1") return;
  const t = await validateAuditTarget(url);
  if (!t.ok) throw new WpError(422, `${t.error ?? "Address not allowed."} (Local test sites need AUDITPILOT_WP_ALLOW_PRIVATE=1.)`);
}

export interface WpDeps {
  fetcher?: typeof fetch;
  /** The full SEO crawl lookup (tests inject a fixture) */
  full?: FullAuditDeps;
}

/** Authenticated request to one site. Only paths under the site's own URL. */
async function wpFetch(site: WpSite, rel: string, deps: WpDeps = {}, init: RequestInit = {}): Promise<Response> {
  const pass = readSecrets()[site.id];
  if (!pass) throw new WpError(412, "No application password saved for this site.");
  const url = new URL(rel.replace(/^\//, ""), site.url).toString();
  if (!url.startsWith(site.url)) throw new WpError(400, "Refusing to call outside the site.");
  try {
    return await (deps.fetcher ?? fetch)(url, {
      ...init,
      redirect: "manual",
      signal: init.signal ?? AbortSignal.timeout(60_000),
      headers: { Authorization: `Basic ${Buffer.from(`${site.username}:${pass}`).toString("base64")}`, Accept: "application/json", ...(init.headers ?? {}) },
    });
  } catch (e) {
    const code = (e as { cause?: { code?: string } }).cause?.code;
    const why =
      code === "ECONNREFUSED" ? "nothing is answering at that address (is the site or the test WordPress running?)"
      : code === "ENOTFOUND" ? "the address does not exist (check the spelling)"
      : (e as Error).name === "TimeoutError" ? "it did not answer within 60 seconds"
      : code ?? (e as Error).message;
    throw new WpError(502, `Cannot reach ${new URL(site.url).host}: ${why}.`);
  }
}

async function wpJson<T>(site: WpSite, rel: string, deps: WpDeps = {}): Promise<{ data: T; totalPages: number }> {
  const res = await wpFetch(site, rel, deps);
  if (res.status === 401 || res.status === 403) throw new WpError(401, "WordPress refused the username or application password.");
  if (res.status === 404) throw new WpError(404, `Not found: ${rel.split("?")[0]}`);
  if (res.status >= 300 && res.status < 400) throw new WpError(422, `The site redirected (${res.headers.get("location") ?? res.status}). Check the address, including https and the trailing path.`);
  if (!res.ok) throw new WpError(502, `WordPress answered HTTP ${res.status} for ${rel.split("?")[0]}`);
  const text = await res.text();
  let data: T;
  try {
    data = JSON.parse(text) as T;
  } catch {
    throw new WpError(502, "WordPress did not return JSON. Is the REST API enabled?");
  }
  return { data, totalPages: Number(res.headers.get("x-wp-totalpages") ?? 1) || 1 };
}

async function allPages<T>(site: WpSite, rel: string, deps: WpDeps): Promise<T[]> {
  const out: T[] = [];
  for (let page = 1; page <= 50; page++) {
    const { data, totalPages } = await wpJson<T[]>(site, `${rel}${rel.includes("?") ? "&" : "?"}per_page=100&page=${page}`, deps);
    out.push(...data);
    if (page >= totalPages) break;
  }
  return out;
}

export interface WpInfo {
  connector: string | null;
  wordpress: string | null;
  yoast: string | null;
  multisite: boolean | null;
  user: string;
}

export async function testWpSite(site: WpSite, deps: WpDeps = {}): Promise<WpInfo> {
  await guard(site.url);
  const me = await wpJson<{ name: string; capabilities?: Record<string, boolean> }>(site, "wp-json/wp/v2/users/me?context=edit", deps);
  let info: Partial<WpInfo> = {};
  try {
    info = (await wpJson<WpInfo>(site, "wp-json/auditpilot/v1/info", deps)).data;
  } catch {
    info = { connector: null };
  }
  return { connector: info.connector ?? null, wordpress: info.wordpress ?? null, yoast: info.yoast ?? null, multisite: info.multisite ?? null, user: me.data.name };
}

export async function addWpSite(input: { name?: string; url: string; username: string; appPassword: string }, deps: WpDeps = {}) {
  const url = normalizeSiteUrl(input.url);
  const s = readStore();
  if (s.sites.some((x) => x.url === url)) throw new WpError(409, "This blog is already connected.");
  const site: WpSite = { id: randomUUID(), name: input.name?.trim() || new URL(url).host + new URL(url).pathname.replace(/\/$/, ""), url, username: input.username.trim(), addedAt: new Date().toISOString() };
  const secrets = readSecrets();
  secrets[site.id] = input.appPassword.replace(/\s+/g, "");
  writeSecrets(secrets);
  try {
    const info = await testWpSite(site, deps);
    s.sites.push(site);
    writeStore(s);
    return { site, info };
  } catch (e) {
    delete secrets[site.id];
    writeSecrets(secrets);
    throw e;
  }
}

export function updateWpSite(id: string, patch: Partial<Pick<WpSite, "name" | "autoFix">>): WpSite | null {
  const s = readStore();
  const site = s.sites.find((x) => x.id === id);
  if (!site) return null;
  if (patch.name !== undefined) site.name = patch.name.trim() || site.name;
  if (patch.autoFix !== undefined) site.autoFix = patch.autoFix;
  writeStore(s);
  return site;
}

/** When the next daily audit of a blog is due (ISO), or now when it was never audited. */
export function nextWpAuditAt(siteId: string, everyHours = WP_AUDIT_EVERY_HOURS): string {
  const last = latestWpAudit(siteId);
  return new Date(last ? Date.parse(last.at) + everyHours * 3_600_000 : Date.now()).toISOString();
}

export const WP_AUDIT_EVERY_HOURS = 24;

export function removeWpSite(id: string) {
  const s = readStore();
  s.sites = s.sites.filter((x) => x.id !== id);
  delete s.approvals[id];
  writeStore(s);
  const secrets = readSecrets();
  delete secrets[id];
  writeSecrets(secrets);
}

// ------------------------------------------------------------------ audit

export interface WpAudit {
  version: 1;
  siteId: string;
  siteUrl: string;
  at: string;
  counts: { posts: number; pages: number; images: number | null; terms: number };
  connector: boolean;
  yoast: boolean;
  notes: string[];
  issues: WpIssue[];
  /** The full SEO crawl of the blog's host that was mapped onto this blog (null: none yet) */
  full?: (FullAuditSummary & { running: boolean }) | null;
  /** Titles and explanations of the full-crawl checks used in `issues` */
  checkDefs?: Record<string, WpCheckDef>;
  /** Every published post and page, in short (for per-post verification) */
  posts?: WpPostSummary[];
}

export interface WpPostSummary {
  id: number;
  type: "post" | "page";
  title: string;
  link: string;
  /** Last change in WordPress (UTC, YYYY-MM-DDTHH:MM:SS) */
  modified: string | null;
  words: number;
  focusKeyword: string;
}

interface RawPost {
  id: number;
  type: string;
  link: string;
  slug: string;
  status: string;
  title: { raw?: string; rendered?: string };
  content: { raw?: string; rendered?: string };
  meta?: Record<string, string>;
  featured_media: number;
  modified_gmt?: string;
  yoast_head_json?: { description?: string };
}

export async function auditWpSite(site: WpSite, deps: WpDeps = {}): Promise<WpAudit> {
  await guard(site.url);
  const notes: string[] = [];
  let info: WpInfo | null = null;
  try {
    info = await testWpSite(site, deps);
  } catch (e) {
    throw e instanceof WpError ? e : new WpError(502, (e as Error).message);
  }
  const fields = "id,type,link,slug,status,title,content,meta,featured_media,modified_gmt,yoast_head_json";
  const [rawPosts, rawPages] = await Promise.all([
    allPages<RawPost>(site, `wp-json/wp/v2/posts?context=edit&status=publish&_fields=${fields}`, deps),
    allPages<RawPost>(site, `wp-json/wp/v2/pages?context=edit&status=publish&_fields=${fields}`, deps),
  ]);
  const yoast = Boolean(info.yoast) || rawPosts.some((p) => p.yoast_head_json);
  if (!info.connector) notes.push("The AuditPilot Connector plugin is not active: unused images are not checked, and meta descriptions are read from Yoast's public output.");
  if (!yoast) notes.push("Yoast SEO was not detected, so meta description checks are skipped.");
  const posts: WpPost[] = [...rawPosts, ...rawPages].map((p) => ({
    id: p.id,
    type: p.type === "page" ? "page" : "post",
    link: p.link,
    slug: p.slug,
    status: p.status,
    title: (p.title.raw ?? p.title.rendered ?? "").trim(),
    content: p.content.raw ?? p.content.rendered ?? "",
    meta: { _yoast_wpseo_metadesc: p.meta?._yoast_wpseo_metadesc ?? (info!.connector ? "" : (p.yoast_head_json?.description ?? "")), _yoast_wpseo_title: p.meta?._yoast_wpseo_title ?? "", _yoast_wpseo_focuskw: p.meta?._yoast_wpseo_focuskw ?? "" },
    featured_media: p.featured_media,
  }));

  let images: WpImage[] | null = null;
  if (info.connector) images = (await wpJson<{ images: WpImage[] }>(site, "wp-json/auditpilot/v1/media-usage", deps)).data.images;

  const [cats, tags] = await Promise.all([
    allPages<{ id: number; name: string; count: number; link: string }>(site, "wp-json/wp/v2/categories?_fields=id,name,count,link", deps),
    allPages<{ id: number; name: string; count: number; link: string }>(site, "wp-json/wp/v2/tags?_fields=id,name,count,link", deps),
  ]);
  const terms: WpTerm[] = [...cats.map((t) => ({ ...t, taxonomy: "category" as const })), ...tags.map((t) => ({ ...t, taxonomy: "post_tag" as const }))];

  // Check internal links that are not known posts/pages/terms (HEAD, no auth, same site only)
  const known = new Set([...posts.map((p) => p.link), ...terms.map((t) => t.link)].map((u) => u.replace(/\/$/, "")));
  const targets = [...new Set(posts.flatMap((p) => internalLinks(p, site.url)))].filter((u) => !known.has(u.replace(/\/$/, ""))).slice(0, 200);
  const linkStatus: Record<string, number | null> = {};
  await Promise.all(
    targets.map(async (u) => {
      try {
        const r = await (deps.fetcher ?? fetch)(u, { method: "GET", redirect: "follow", signal: AbortSignal.timeout(15000) });
        linkStatus[u] = r.status;
      } catch {
        linkStatus[u] = null;
      }
    }),
  );

  const data: WpData = { siteUrl: site.url, posts, images, terms, linkStatus, yoast };
  const wpIssues = runWpChecks(data);
  // The full SEO crawl (Google checklist, Site Explorer, technical and extra checks) of the blog's host
  const others = listWpSites().filter((s) => s.id !== site.id && hostDomain(s.url) === hostDomain(site.url)).map((s) => s.url);
  const full = await fullAuditForBlog(site, data, others, wpIssues, deps.full).catch((e) => ({ issues: [], defs: {}, full: null, notes: [`The full SEO crawl could not be read: ${(e as Error).message}`] }));
  notes.push(...full.notes);
  const audit: WpAudit = {
    version: 1,
    siteId: site.id,
    siteUrl: site.url,
    at: new Date().toISOString(),
    counts: { posts: rawPosts.length, pages: rawPages.length, images: images?.length ?? null, terms: terms.length },
    connector: Boolean(info.connector),
    yoast,
    notes,
    issues: [...wpIssues, ...full.issues],
    full: full.full,
    checkDefs: full.defs,
    posts: posts.map((p) => {
      const raw = [...rawPosts, ...rawPages].find((r) => r.id === p.id);
      return { id: p.id, type: p.type, title: p.title, link: p.link, modified: raw?.modified_gmt ?? null, words: wordCount(p.content), focusKeyword: p.meta._yoast_wpseo_focuskw ?? "" };
    }),
  };
  ensureDir(auditDir(site.id));
  writeAtomic(path.join(auditDir(site.id), `${audit.at.replace(/[:.]/g, "-")}.json`), JSON.stringify(audit));
  writeAtomic(path.join(auditDir(site.id), "latest.json"), JSON.stringify(audit));
  return audit;
}

export function latestWpAudit(siteId: string): WpAudit | null {
  try {
    return JSON.parse(fs.readFileSync(path.join(auditDir(siteId), "latest.json"), "utf8"));
  } catch {
    return null;
  }
}

/** All stored audits of a site, oldest first (for history). */
export function wpAuditHistory(siteId: string): Array<{ at: string; issues: number; byTier: Record<string, number> }> {
  let files: string[] = [];
  try {
    files = fs.readdirSync(auditDir(siteId)).filter((f) => f !== "latest.json" && f.endsWith(".json")).sort();
  } catch {
    return [];
  }
  return files.map((f) => {
    const a = JSON.parse(fs.readFileSync(path.join(auditDir(siteId), f), "utf8")) as WpAudit;
    const byTier: Record<string, number> = {};
    const fixable = a.issues.filter((i) => !i.advice);
    for (const i of fixable) byTier[i.tier] = (byTier[i.tier] ?? 0) + 1;
    return { at: a.at, issues: fixable.length, byTier };
  });
}

/** The issue with this key as it was last seen in a stored audit (newest first), or null. */
export function findWpIssue(siteId: string, key: string): (WpAudit["issues"][number] & { seenAt: string }) | null {
  let files: string[] = [];
  try {
    files = fs.readdirSync(auditDir(siteId)).filter((f) => f !== "latest.json" && f.endsWith(".json")).sort().reverse();
  } catch {
    return null;
  }
  for (const f of files) {
    try {
      const a = JSON.parse(fs.readFileSync(path.join(auditDir(siteId), f), "utf8")) as WpAudit;
      const i = a.issues.find((x) => x.key === key);
      if (i) return { ...i, seenAt: a.at };
    } catch {
      /* skip unreadable file */
    }
  }
  return null;
}

// ------------------------------------------------------------------ approvals (deletions)

export function approvalsFor(siteId: string): Record<string, { approvedAt: string }> {
  return readStore().approvals[siteId] ?? {};
}

export function setApprovals(siteId: string, keys: string[], approved: boolean) {
  const s = readStore();
  const a = (s.approvals[siteId] ??= {});
  for (const k of keys) {
    if (approved) a[k] = { approvedAt: new Date().toISOString() };
    else delete a[k];
  }
  writeStore(s);
  return a;
}

// ------------------------------------------------------------------ scheduling

const lastWpAttempt = new Map<string, number>();

/** The blog whose daily audit is most overdue (failed attempts retry after 6 hours), or null. */
export function dueWpSite(now: number, everyHours = WP_AUDIT_EVERY_HOURS): WpSite | null {
  const H = 3_600_000;
  const due = listWpSites()
    .map((s) => ({ s, last: Date.parse(latestWpAudit(s.id)?.at ?? "1970-01-01T00:00:00Z") }))
    .filter(({ s, last }) => now - last >= everyHours * H && now - (lastWpAttempt.get(s.id) ?? 0) >= 6 * H)
    .sort((a, b) => a.last - b.last);
  return due[0]?.s ?? null;
}

export function markWpAttempt(id: string, now: number) {
  lastWpAttempt.set(id, now);
}

/** One post's current title and content (for the automatic editorial review). Read-only. */
export async function fetchWpPost(siteId: string, postId: number, type: "post" | "page", deps: WpDeps = {}): Promise<{ title: string; content: string; link: string; modified: string | null }> {
  const site = getWpSite(siteId);
  if (!site) throw new WpError(404, "Blog not found.");
  await guard(site.url);
  const { data } = await wpJson<RawPost>(site, `wp-json/wp/v2/${type === "page" ? "pages" : "posts"}/${postId}?context=edit&_fields=id,link,title,content,modified_gmt`, deps);
  return {
    title: (data.title.raw ?? data.title.rendered ?? "").trim(),
    content: data.content.raw ?? data.content.rendered ?? "",
    link: data.link,
    modified: data.modified_gmt ?? null,
  };
}
