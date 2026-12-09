/**
 * WordPress content checks: pure functions over data read from a blog's REST API.
 *
 * Each issue carries a machine-readable fix ("action" + params) that a Paperclip agent can apply
 * through the WordPress REST API. Deleting anything always requires approval in AuditPilot first.
 * Drafted values (meta descriptions, alt text) are built from the post's own text and are marked
 * as drafts; nothing is invented.
 */
import { priorityOf, type Owner, type Tier } from "@/lib/priorities";

export interface WpPost {
  id: number;
  type: "post" | "page";
  link: string;
  slug: string;
  title: string;
  content: string; // raw HTML
  status: string;
  meta: { _yoast_wpseo_metadesc?: string; _yoast_wpseo_title?: string; _yoast_wpseo_focuskw?: string };
  featured_media: number;
}

export interface WpImage {
  id: number;
  title: string;
  url: string;
  alt: string;
  bytes: number;
  used: boolean;
  usage: Array<{ type: string; post_id?: number; url?: string; name?: string }>;
}

export interface WpTerm {
  id: number;
  taxonomy: "category" | "post_tag";
  name: string;
  count: number;
  link: string;
}

export interface WpData {
  siteUrl: string;
  posts: WpPost[];
  /** null when the connector plugin is missing (unused-image detection is then skipped) */
  images: WpImage[] | null;
  terms: WpTerm[];
  /** Status of internal link targets that are not known posts/pages/terms (url -> HTTP status, null = unreachable) */
  linkStatus: Record<string, number | null>;
  yoast: boolean;
}

export type WpAction =
  | { action: "set_meta_description"; postId: number; postType: "post" | "page"; value: string }
  | { action: "set_alt_text"; mediaId: number; value: string }
  | { action: "delete_media"; mediaId: number }
  | { action: "replace_link"; postId: number; postType: "post" | "page"; from: string; to: string | null }
  | { action: "delete_term"; taxonomy: "category" | "post_tag"; termId: number }
  | { action: "delete_post"; postId: number; postType: "post" | "page" }
  | { action: "manual"; task: string; write?: WpWriteJob };

/**
 * A writing job an AI writer agent can do (when the agents have one); without a writer the task
 * goes to a person. Never invent facts: the writer only reworks what the post already says.
 */
export type WpWriteJob =
  | { kind: "expand"; postId: number; postType: "post" | "page"; minWords: number }
  | { kind: "retitle"; postId: number; postType: "post" | "page"; otherTitle: string }
  | { kind: "meta"; postId: number; postType: "post" | "page" }
  /** The search-result title (Yoast SEO title), 30–60 characters */
  | { kind: "seo_title"; postId: number; postType: "post" | "page"; reasons: string[] };

export interface WpIssue {
  /** Stable across audits: check + object */
  key: string;
  check: string;
  title: string;
  severity: "high" | "medium" | "low" | "info";
  tier: Tier;
  owner: Owner;
  object: { type: "post" | "page" | "image" | "category" | "post_tag" | "site"; id: number; title: string; url: string; editUrl: string | null };
  /** What is wrong, in one or two plain sentences */
  found: string;
  /** What to do, in one sentence */
  todo: string;
  fix: WpAction;
  /** Deleting content: must be approved in AuditPilot before it can be sent */
  requiresApproval: boolean;
  /** The suggested value is drafted from the page's own text: check before publishing */
  draft: boolean;
  /** From the full SEO crawl, and not something an agent can change in a post: shown as advice, never sent */
  advice?: boolean;
}

export type WpCheckDef = { title: string; severity: WpIssue["severity"]; owner: Owner; tier: Tier; why: string };

export const WP_CHECKS: Record<string, WpCheckDef> = {
  default_content: { title: "Default WordPress sample content is published", severity: "high", owner: "Content", tier: "P1", why: "“Hello world!” and the sample page look abandoned to visitors and Google." },
  thin_content: { title: "Thin content", severity: "medium", owner: "Content", tier: "P2", why: "Pages with very little text rarely rank and can lower how Google rates the whole blog." },
  meta_missing: { title: "Meta description missing", severity: "medium", owner: "Content", tier: "P2", why: "Without one, Google picks random text from the page for the search snippet." },
  meta_too_long: { title: "Meta description too long", severity: "low", owner: "Content", tier: "P2", why: "Google cuts descriptions at about 155–160 characters, so the end is lost." },
  meta_too_short: { title: "Meta description too short", severity: "low", owner: "Content", tier: "P2", why: "A very short description wastes the snippet space that persuades people to click." },
  meta_duplicate: { title: "Duplicate meta description", severity: "medium", owner: "Content", tier: "P2", why: "Several posts with the same description look identical in search results." },
  meta_off_topic: { title: "Meta description doesn't match the post", severity: "medium", owner: "Content", tier: "P2", why: "A description about something else misleads searchers and Google ignores it." },
  title_duplicate: { title: "Duplicate post title", severity: "medium", owner: "Content", tier: "P2", why: "Two posts with the same title compete for the same searches." },
  image_unused: { title: "Unused image", severity: "low", owner: "Media", tier: "Weekly", why: "Images nobody uses waste storage and backups, and clutter the media library." },
  image_alt_missing: { title: "Image without alt text", severity: "medium", owner: "Media", tier: "P2", why: "Alt text is how Google Images and screen readers understand an image." },
  broken_internal_link: { title: "Broken internal link", severity: "high", owner: "Dev + Content", tier: "P1", why: "Links to missing pages frustrate readers and waste crawl budget." },
  empty_term: { title: "Empty category or tag", severity: "info", owner: "Content", tier: "Weekly", why: "Empty archive pages are thin pages Google may still crawl." },
};

const STOP = new Set("a an and are as at be by for from has have how in is it its of on or our that the this to was we what when where which who why will with you your about into more most not than then them they their these those can all any also just only very every each step steps guide learn read".split(" "));

export function textOf(html: string): string {
  return html.replace(/<!--[\s\S]*?-->/g, " ").replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#8217;|&rsquo;/g, "’").replace(/\s+/g, " ").trim();
}
export const wordCount = (html: string) => (textOf(html).match(/[\p{L}\p{N}’'-]+/gu) ?? []).length;
const stem = (w: string) => w.replace(/(ing|ed|es|s)$/i, "");
const keywords = (s: string) => new Set((s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length > 2 && !STOP.has(w)).map(stem));

/** Draft a meta description from the post's opening sentences (≤ 155 characters). */
export function draftMeta(post: Pick<WpPost, "content" | "title">, avoid?: Set<string>): string | null {
  const sentences = textOf(post.content).split(/(?<=[.!?])\s+/).filter((s) => s.split(" ").length >= 6);
  if (!sentences.length) return null;
  const fill = (start: string, from: number) => {
    let d = start;
    for (const s of sentences.slice(from)) {
      if ((d + " " + s).trim().length > 155) break;
      d = (d + " " + s).trim();
    }
    return d || sentences[from].slice(0, 152).replace(/\s+\S*$/, "") + "…";
  };
  const title = post.title.trim().replace(/[.:!?]+$/, "");
  // Opening sentences first; if another post already uses that text, start later in the post, then lead with the title.
  const candidates = [fill("", 0), ...sentences.slice(1, 4).map((_, i) => fill("", i + 1)), ...(title ? [shortenMeta(`${title}: ${fill("", 0)}`), shortenMeta(`${title}. ${fill("", 1 % sentences.length)}`)] : [])];
  const pick = candidates.find((c) => !avoid?.has(normMeta(c))) ?? null;
  if (pick) avoid?.add(normMeta(pick));
  return pick;
}

export const normMeta = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

/** Shorten a description to ≤ 155 characters at a sentence or word boundary. */
export function shortenMeta(s: string): string {
  if (s.length <= 155) return s;
  const cut = s.slice(0, 156);
  const dot = cut.lastIndexOf(". ");
  return dot > 90 ? cut.slice(0, dot + 1) : cut.replace(/\s+\S*$/, "").replace(/[,;:]$/, "") + "…";
}

/** Draft alt text from the image title / file name ("blog-inline-chart.png" -> "Blog inline chart"). */
export function draftAlt(img: Pick<WpImage, "title" | "url">): string {
  const base = (img.title || img.url.split("/").pop() || "").replace(/\.[a-z0-9]{2,4}$/i, "").replace(/[-_]+/g, " ").replace(/\s+\d+$/, "").trim();
  return base ? base[0].toUpperCase() + base.slice(1) : "Image";
}

export function editUrl(siteUrl: string, type: string, id: number): string {
  const base = siteUrl.replace(/\/$/, "");
  if (type === "image") return `${base}/wp-admin/upload.php?item=${id}`;
  if (type === "category" || type === "post_tag") return `${base}/wp-admin/term.php?taxonomy=${type}&tag_ID=${id}`;
  return `${base}/wp-admin/post.php?post=${id}&action=edit`;
}

const norm = (u: string) => u.split("#")[0].replace(/\/$/, "").toLowerCase();

/** Internal links in a post that point to an address that is not a known post, page or term. */
export function internalLinks(post: WpPost, siteUrl: string): string[] {
  const host = new URL(siteUrl).host;
  const base = new URL(siteUrl).pathname.replace(/\/$/, "");
  const out: string[] = [];
  for (const m of post.content.matchAll(/<a\s[^>]*href\s*=\s*["']([^"']+)["']/gi)) {
    try {
      const u = new URL(m[1], post.link);
      if (u.host !== host || !u.pathname.startsWith(base + "/") || /\/(wp-content|wp-admin|wp-json|feed)\b/.test(u.pathname)) continue;
      out.push(u.origin + u.pathname);
    } catch {
      /* not a URL */
    }
  }
  return [...new Set(out)];
}

function closestPermalink(target: string, posts: WpPost[]): string | null {
  const t = keywords(decodeURIComponent(target.split("/").filter(Boolean).at(-1) ?? "").replace(/-/g, " "));
  let best: { link: string; score: number } | null = null;
  for (const p of posts) {
    const k = keywords(p.slug.replace(/-/g, " ") + " " + p.title);
    const inter = [...t].filter((w) => k.has(w)).length;
    const score = inter / Math.max(1, t.size);
    if (!best || score > best.score) best = { link: p.link, score };
  }
  return best && best.score >= 0.6 ? best.link : null;
}

export function runWpChecks(d: WpData): WpIssue[] {
  const out: WpIssue[] = [];
  const add = (check: string, object: WpIssue["object"], found: string, todo: string, fix: WpAction, opts: { requiresApproval?: boolean; draft?: boolean } = {}) => {
    const def = WP_CHECKS[check];
    const p = priorityOf(check, def.severity);
    out.push({ key: `${check}:${object.type}:${object.id}${fix.action === "replace_link" ? `:${fix.from}` : ""}`, check, title: def.title, severity: def.severity, tier: def.tier ?? p.tier, owner: def.owner ?? p.owner, object, found, todo, fix, requiresApproval: Boolean(opts.requiresApproval), draft: Boolean(opts.draft) });
  };
  const live = d.posts.filter((p) => p.status === "publish");
  // Every description in use, so drafted ones never duplicate another post (or each other)
  const usedMeta = new Set(live.map((p) => normMeta(p.meta._yoast_wpseo_metadesc ?? "")).filter(Boolean));
  const obj = (p: WpPost): WpIssue["object"] => ({ type: p.type, id: p.id, title: p.title || "(no title)", url: p.link, editUrl: editUrl(d.siteUrl, p.type, p.id) });

  // Default sample content
  for (const p of live) {
    if ((p.type === "post" && p.title.trim().toLowerCase() === "hello world!") || (p.type === "page" && p.slug === "sample-page")) {
      add("default_content", obj(p), `The WordPress sample ${p.type} “${p.title}” is still published.`, `Delete the sample ${p.type} (after approval).`, { action: "delete_post", postId: p.id, postType: p.type }, { requiresApproval: true });
    }
  }
  const sample = new Set(out.map((i) => i.object.id));

  for (const p of live) {
    if (sample.has(p.id)) continue;
    const words = wordCount(p.content);
    const min = p.type === "post" ? 300 : 150;
    if (words < min) add("thin_content", obj(p), `Only ${words} words of text (aim for at least ${min === 300 ? "600" : "300"}).`, "Expand it with useful, specific detail, or merge it into a related post.", { action: "manual", task: `Expand “${p.title}” from ${words} to at least ${min === 300 ? 600 : 300} words of useful content, or merge it into a related post and redirect.`, write: { kind: "expand", postId: p.id, postType: p.type, minWords: min === 300 ? 600 : 300 } });

    if (!d.yoast) continue;
    const meta = (p.meta._yoast_wpseo_metadesc ?? "").trim();
    const draft = draftMeta(p, usedMeta);
    if (!meta) {
      add("meta_missing", obj(p), "No meta description is set in Yoast.", "Add a 120–155 character description of what the post offers.", draft ? { action: "set_meta_description", postId: p.id, postType: p.type, value: draft } : { action: "manual", task: `Write a meta description for “${p.title}”.`, write: { kind: "meta", postId: p.id, postType: p.type } }, { draft: Boolean(draft) });
    } else if (meta.length > 160) {
      add("meta_too_long", obj(p), `The description is ${meta.length} characters; Google shows about 155.`, "Shorten it so the key message fits.", { action: "set_meta_description", postId: p.id, postType: p.type, value: shortenMeta(meta) }, { draft: true });
    } else if (meta.length < 70) {
      add("meta_too_short", obj(p), `The description is only ${meta.length} characters: “${meta}”.`, "Write a fuller 120–155 character description.", draft ? { action: "set_meta_description", postId: p.id, postType: p.type, value: draft } : { action: "manual", task: `Rewrite the meta description of “${p.title}”.`, write: { kind: "meta", postId: p.id, postType: p.type } }, { draft: Boolean(draft) });
    } else {
      // Off-topic: shares no meaningful word with the title or the opening text
      // Off-topic: no key word in common with the title, and few with the opening text
      const k = keywords(meta);
      const titleK = keywords(p.title);
      const ctx = keywords(p.title + " " + textOf(p.content).slice(0, 800));
      const shared = [...k].filter((w) => ctx.has(w)).length;
      if (k.size >= 3 && ![...k].some((w) => titleK.has(w)) && shared / k.size < 0.34) add("meta_off_topic", obj(p), `The description (“${meta.slice(0, 90)}${meta.length > 90 ? "…" : ""}”) shares no key words with the post.`, "Rewrite it to describe this post.", draft ? { action: "set_meta_description", postId: p.id, postType: p.type, value: draft } : { action: "manual", task: `Rewrite the meta description of “${p.title}” to match the post.`, write: { kind: "meta", postId: p.id, postType: p.type } }, { draft: Boolean(draft) });
    }
  }

  // Duplicate meta descriptions and titles
  const group = <T,>(items: T[], key: (t: T) => string) => {
    const m = new Map<string, T[]>();
    for (const i of items) {
      const k = key(i);
      if (k) (m.get(k) ?? m.set(k, []).get(k)!).push(i);
    }
    return [...m.values()].filter((g) => g.length > 1);
  };
  if (d.yoast)
    for (const g of group(live.filter((p) => !sample.has(p.id)), (p) => (p.meta._yoast_wpseo_metadesc ?? "").trim().toLowerCase())) {
      for (const p of g.slice(1)) {
        const existing = out.find((i) => i.object.id === p.id && i.check.startsWith("meta_"));
        if (existing) {
          existing.found += ` It is also identical to the description of “${g[0].title}”.`;
          continue;
        }
        const draft = draftMeta(p, usedMeta);
        add("meta_duplicate", obj(p), `Same description as “${g[0].title}”${g.length > 2 ? ` and ${g.length - 2} other(s)` : ""}.`, "Give this post its own description.", draft ? { action: "set_meta_description", postId: p.id, postType: p.type, value: draft } : { action: "manual", task: `Write a unique meta description for “${p.title}”.`, write: { kind: "meta", postId: p.id, postType: p.type } }, { draft: Boolean(draft) });
      }
    }
  for (const g of group(live.filter((p) => !sample.has(p.id)), (p) => p.title.trim().toLowerCase()))
    for (const p of g.slice(1)) add("title_duplicate", obj(p), `Same title as ${g[0].link}.`, "Give it a distinct title (or merge the two posts).", { action: "manual", task: `Rename “${p.title}” (post ${p.id}) so it differs from ${g[0].link}, or merge them and redirect.`, write: { kind: "retitle", postId: p.id, postType: p.type, otherTitle: g[0].title } });

  // Broken internal links
  const known = new Set([...d.posts.map((p) => norm(p.link)), ...d.terms.map((t) => norm(t.link)), norm(d.siteUrl)]);
  for (const p of live)
    for (const target of internalLinks(p, d.siteUrl)) {
      if (known.has(norm(target))) continue;
      const st = d.linkStatus[target];
      if (st !== undefined && st !== null && st < 400) continue;
      const to = closestPermalink(target, live.filter((x) => x.id !== p.id));
      add("broken_internal_link", obj(p), `Links to ${target}, which ${st == null ? "could not be reached" : `returns ${st}`}.`, to ? `Point the link at ${to}.` : "Remove the link or point it at a live post.", { action: "replace_link", postId: p.id, postType: p.type, from: target, to });
    }

  // Images
  if (d.images)
    for (const img of d.images) {
      const o = { type: "image" as const, id: img.id, title: img.title || img.url.split("/").pop() || `Image ${img.id}`, url: img.url, editUrl: editUrl(d.siteUrl, "image", img.id) };
      if (!img.used) add("image_unused", o, `Not used in any post, page, featured image, site icon, logo or setting${img.bytes ? ` (${Math.round(img.bytes / 1024)} KB)` : ""}.`, "Delete it from the media library (after approval).", { action: "delete_media", mediaId: img.id }, { requiresApproval: true });
      else if (!img.alt.trim() && img.usage.some((u) => u.type === "content" || u.type === "featured_image")) add("image_alt_missing", o, `Used ${img.usage.filter((u) => u.type === "content" || u.type === "featured_image").length} time(s) without alt text.`, "Add a short description of what the image shows.", { action: "set_alt_text", mediaId: img.id, value: draftAlt(img) }, { draft: true });
    }

  // Empty categories and tags (never the default "Uncategorized")
  for (const t of d.terms)
    if (t.count === 0 && !(t.taxonomy === "category" && t.id === 1)) add("empty_term", { type: t.taxonomy, id: t.id, title: t.name, url: t.link, editUrl: editUrl(d.siteUrl, t.taxonomy, t.id) }, `The ${t.taxonomy === "category" ? "category" : "tag"} “${t.name}” has no posts.`, "Delete it, or add posts to it (after approval).", { action: "delete_term", taxonomy: t.taxonomy, termId: t.id }, { requiresApproval: true });

  const order: Record<Tier, number> = { P0: 0, P1: 1, P2: 2, Weekly: 3, Ignore: 4, Manual: 5 };
  return out.sort((a, b) => order[a.tier] - order[b.tier] || a.check.localeCompare(b.check) || a.object.id - b.object.id);
}
