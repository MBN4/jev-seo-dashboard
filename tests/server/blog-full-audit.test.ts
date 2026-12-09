import { describe, expect, it } from "vitest";
import { belongsTo, mapFullAudit, urlKey, type FullFinding } from "@/lib/blog-full-audit";
import { fullAuditForBlog } from "@/lib/server/blog-site-audit";
import type { WpData, WpPost } from "@/lib/wp-checks";
import type { EngineAudit } from "@/types/engine";

const SITE = "https://blogs.example.com/clustox/";
const OTHER = "https://blogs.example.com/tellbear/";

const post = (id: number, slug: string, content: string, extra: Partial<WpPost> = {}): WpPost => ({
  id, type: "post", link: `${SITE}${slug}/`, slug, title: `Post ${id}`, content, status: "publish", meta: { _yoast_wpseo_metadesc: "x" }, featured_media: 0, ...extra,
});

const data = (posts: WpPost[]): WpData => ({ siteUrl: SITE, posts, images: [], terms: [], linkStatus: {}, yoast: true });

/** A small made-up crawl of blogs.example.com: two clustox posts, one tellbear post, one redirect. */
function engine(): EngineAudit {
  return {
    schema_version: "1", tool: { name: "jev-seo", version: "1" }, run: { started_at: "2026-12-08T00:00:00Z", finished_at: "2026-12-08T01:00:00Z" },
    site: { origin: "https://blogs.example.com", external_status: { "https://gone.example.org/page": 404, "https://blocked.example.org/": 403 } } as unknown as EngineAudit["site"],
    pages: [
      { url: `${SITE}long-title`, kind: "page", title: "A very long SEO title that goes on and on well past sixty characters | Clustox", links_internal: [{ url: `${SITE}old-slug`, anchor: "old post" }], links_external: [{ url: "https://gone.example.org/page", anchor: "source" }, { url: "https://blocked.example.org/", anchor: "x" }] },
      { url: `${SITE}fine`, kind: "page", title: "Fine title", links_internal: [{ url: `${SITE}old-slug`, anchor: "in the menu" }] },
      { url: `${SITE}old-slug`, kind: "redirect", final_url: `${SITE}fine/`, final_status: 200 },
      { url: `${OTHER}hello`, kind: "page", title: "Tellbear" },
    ],
    findings: [
      { id: "title_length", origin: "rule", category: "on-page", severity: "low", title: "Title length", fix: "Keep titles 30–60 chars.", effort: 1, urls: [`${SITE}long-title`], count: 1, evidence: "88 chars" },
      { id: "h1_missing", origin: "rule", category: "on-page", severity: "high", title: "Missing H1", fix: "Add one H1 per page.", effort: 1, urls: [`${SITE}fine`, `${OTHER}hello`], count: 2, evidence: "" },
      { id: "heading_skips", origin: "rule", category: "on-page", severity: "low", title: "Heading levels skipped", fix: "Use H2 before H3.", effort: 1, urls: [`${OTHER}hello`], count: 1, evidence: "" },
      { id: "hsts_missing", origin: "rule", category: "security", severity: "medium", title: "HSTS missing", fix: "Send a Strict-Transport-Security header.", effort: 1, urls: [], count: 1, evidence: "" },
      { id: "meta_missing", origin: "rule", category: "on-page", severity: "medium", title: "Meta missing", fix: "Add.", effort: 1, urls: [`${SITE}fine`], count: 1, evidence: "" },
      { id: "faq_rich_result_limited", origin: "rule", category: "schema", severity: "info", title: "FAQ", fix: "-", effort: 1, urls: [`${SITE}fine`], count: 1, evidence: "" },
    ],
    passed_rules: [], ai: {} as EngineAudit["ai"], performance: null, dataforseo: null, scores: { overall: 72, grade: "C" } as EngineAudit["scores"], actions: [],
  };
}
const findings = (e: EngineAudit): FullFinding[] => e.findings.map((f) => ({ ...f, group: "engine" }));

describe("full SEO crawl mapped onto a blog", () => {
  const posts = [
    post(1, "long-title", `<p>See <a href="${SITE}old-slug">old post</a> and <a href="https://gone.example.org/page">source</a> and <a href="https://blocked.example.org/">x</a>.</p>`),
    post(2, "fine", "<p>No links in the content; the redirect link is in the theme menu.</p>"),
  ];

  it("matches crawl URLs to posts and to the right blog", () => {
    expect(urlKey("https://www.Blogs.example.com/clustox/Fine/")).toBe("blogs.example.com/clustox/fine");
    expect(belongsTo(`${SITE}fine`, SITE, [OTHER])).toBe(true);
    expect(belongsTo(`${OTHER}hello`, SITE, [OTHER])).toBe(false);
    // The root blog does not claim the sub-blogs' pages
    expect(belongsTo(`${OTHER}hello`, "https://blogs.example.com/", [SITE, OTHER])).toBe(false);
    expect(belongsTo("https://blogs.example.com/about/", "https://blogs.example.com/", [SITE, OTHER])).toBe(true);
  });

  it("turns post-level problems into agent fixes and the rest into advice", () => {
    const e = engine();
    const m = mapFullAudit(e, findings(e), data(posts), { url: SITE, others: [OTHER], hostRoot: false });
    expect(m.matched).toBe(2);
    const by = new Map(m.issues.map((i) => [i.key, i]));

    const title = by.get("full_seo_title:post:1")!;
    expect(title.fix).toMatchObject({ action: "manual", write: { kind: "seo_title", postId: 1, postType: "post" } });
    expect(title.found).toMatch(/too long \(78 characters/);
    expect(title.advice).toBeFalsy();

    // Redirect link inside the post content: pointed at the final address. The one in the menu is not touched.
    expect(by.get(`full_redirect_link:post:1:${SITE}old-slug`)!.fix).toEqual({ action: "replace_link", postId: 1, postType: "post", from: `${SITE}old-slug`, to: `${SITE}fine/` });
    expect([...by.keys()].some((k) => k.startsWith("full_redirect_link:post:2"))).toBe(false);
    // Only definite 404/410 external links are removed (403 is often just a bot block)
    expect(by.get("full_broken_external:post:1:https://gone.example.org/page")!.fix).toMatchObject({ action: "replace_link", to: null });
    expect([...by.keys()].some((k) => k.includes("blocked.example.org"))).toBe(false);

    // Advice: only this blog's pages, never sent; WordPress-covered and info findings are skipped
    const h1 = by.get("full:h1_missing")!;
    expect(h1.advice).toBe(true);
    expect(h1.object).toMatchObject({ type: "post", id: 2 });
    expect(h1.tier).toBeTruthy();
    expect(m.defs["full:h1_missing"].title).toBe("Missing H1");
    expect(by.has("full:heading_skips")).toBe(false); // only on the other blog
    expect(by.has("full:meta_missing")).toBe(false);
    expect(by.has("full:faq_rich_result_limited")).toBe(false);
    expect(by.has("full:hsts_missing")).toBe(false); // site-wide: shown on the host's root blog only
    expect(mapFullAudit(e, findings(e), data(posts), { url: SITE, others: [OTHER], hostRoot: true }).issues.some((i) => i.key === "full:hsts_missing")).toBe(true);
  });

  it("drops fixes that were made since the crawl", () => {
    const e = engine();
    const fixed = [
      post(1, "long-title", `<p>See <a href="${SITE}fine/">old post</a> and source.</p>`, { meta: { _yoast_wpseo_metadesc: "x", _yoast_wpseo_title: "Clear title about the topic of post one" } }),
      posts[1],
    ];
    const m = mapFullAudit(e, findings(e), data(fixed), { url: SITE, others: [OTHER], hostRoot: false });
    expect(m.issues.filter((i) => !i.advice)).toEqual([]);
  });

  it("uses the newest crawl of the host, and starts one when it is old", async () => {
    const e = engine();
    const started: string[] = [];
    const deps = { latest: () => ({ id: "blogs.example.com-2026-12-08-0000", at: "2026-12-08T01:00:00Z", score: 72, grade: "C", audit: e }), running: () => false, start: async (u: string) => void started.push(u) };
    const r = await fullAuditForBlog({ url: SITE }, data(posts), [OTHER], [], { ...deps, now: Date.parse("2026-12-08T10:00:00Z") });
    expect(started).toEqual([]);
    expect(r.full).toMatchObject({ auditId: "blogs.example.com-2026-12-08-0000", score: 72, matched: 2, posts: 2 });
    expect(r.issues.length).toBeGreaterThan(0);
    await fullAuditForBlog({ url: SITE }, data(posts), [OTHER], [], { ...deps, now: Date.parse("2026-12-09T10:00:00Z") });
    expect(started).toEqual(["https://blogs.example.com/"]);

    // A private address cannot be crawled: say so instead of failing the blog audit
    const refused = await fullAuditForBlog({ url: "http://localhost:8088/clustox/" }, data([]), [], [], { latest: () => null, running: () => false, start: async () => { throw new Error("This address is private, local or reserved."); } });
    expect(refused.full).toBeNull();
    expect(refused.notes[0]).toMatch(/only works on a public website/);
  });
});
