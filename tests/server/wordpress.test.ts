import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeSandbox } from "../helpers";
import { draftMeta, normMeta, runWpChecks, type WpData, type WpPost } from "@/lib/wp-checks";
import { addWpSite, approvalsFor, auditWpSite, latestWpAudit, listWpSites, setApprovals } from "@/lib/server/wordpress";
import { answerHandBack, fixHistory, retryFix, sentStatus, reviewFix, logLines, paperclipLive, paperclipSettings, reconcileWithAudit, roleFor, savePaperclipSettings, sendToPaperclip } from "@/lib/server/paperclip";
import { readActivity, runBlogAudit } from "@/lib/server/blog-pipeline";

const SITE = "http://blog.test/clustox/";
const words = (n: number, topic = "DevOps pipelines") =>
  Array.from({ length: Math.ceil(n / 12) }, (_, i) => `Teams that invest in ${topic} see clearer results in sprint ${i} when they measure every step.`).join(" ");

function post(id: number, over: Partial<WpPost> = {}): WpPost {
  return { id, type: "post", link: `${SITE}post-${id}/`, slug: `post-${id}`, title: `DevOps pipelines guide ${id}`, content: `<p>${words(700)}</p>`, status: "publish", meta: { _yoast_wpseo_metadesc: `A practical guide to DevOps pipelines number ${id}: how teams plan, measure and improve every release step by step, with examples.` }, featured_media: 0, ...over };
}

function data(over: Partial<WpData> = {}): WpData {
  return {
    siteUrl: SITE,
    posts: [
      post(1, { title: "Hello world!" }),
      post(2, { meta: {} }),
      post(3, { meta: { _yoast_wpseo_metadesc: "x".repeat(200) } }),
      post(4, { meta: { _yoast_wpseo_metadesc: "The best pizza recipes from Naples, with tips on dough, toppings and wood-fired ovens." } }),
      post(5, { content: `<p>${words(70)}</p>` }),
      post(6, { content: `<p>${words(700)} <a href="${SITE}gone/">old</a></p>` }),
      post(7, { meta: { _yoast_wpseo_metadesc: "Read more." } }),
      post(8, { meta: { _yoast_wpseo_metadesc: "Read more." } }),
    ],
    images: [
      { id: 10, title: "banner", url: `${SITE}wp-content/uploads/banner.png`, alt: "", bytes: 2000, used: false, usage: [] },
      { id: 11, title: "chart", url: `${SITE}wp-content/uploads/chart.png`, alt: "", bytes: 2000, used: true, usage: [{ type: "content", post_id: 2 }] },
      { id: 12, title: "icon", url: `${SITE}wp-content/uploads/icon.png`, alt: "", bytes: 2000, used: true, usage: [{ type: "site_icon" }] },
    ],
    terms: [{ id: 3, taxonomy: "category", name: "Old News", count: 0, link: `${SITE}category/old-news/` }],
    linkStatus: { [`${SITE}gone/`]: 404 },
    yoast: true,
    ...over,
  };
}

describe("WordPress checks", () => {
  const issues = runWpChecks(data());
  const by = (check: string) => issues.filter((i) => i.check === check);

  it("finds every seeded problem", () => {
    expect(by("default_content").map((i) => i.object.id)).toEqual([1]);
    expect(by("meta_missing").map((i) => i.object.id)).toEqual([2]);
    expect(by("meta_too_long").map((i) => i.object.id)).toEqual([3]);
    expect(by("meta_off_topic").map((i) => i.object.id)).toEqual([4]);
    expect(by("thin_content").map((i) => i.object.id)).toEqual([5]);
    expect(by("broken_internal_link")[0].fix).toMatchObject({ action: "replace_link", from: `${SITE}gone/` });
    expect(by("empty_term")[0].object.title).toBe("Old News");
    expect(by("image_unused").map((i) => i.object.id)).toEqual([10]);
    // the site icon counts as used (and needs no alt text); the image shown in a post does
    expect(by("image_alt_missing").map((i) => i.object.id)).toEqual([11]);
  });

  it("gives writing tasks a job the AI writer can do", () => {
    expect(by("thin_content")[0].fix).toMatchObject({ action: "manual", write: { kind: "expand", postId: 5, postType: "post", minWords: 600 } });
  });

  it("requires approval only for deletions", () => {
    for (const i of issues) expect(i.requiresApproval).toBe(["delete_media", "delete_post", "delete_term"].includes(i.fix.action));
  });

  it("drafts descriptions that never duplicate another post or each other", () => {
    const drafts = issues.filter((i) => i.fix.action === "set_meta_description").map((i) => (i.fix as { value: string }).value);
    expect(drafts.length).toBeGreaterThanOrEqual(4);
    expect(new Set(drafts.map(normMeta)).size).toBe(drafts.length);
    const existing = new Set(data().posts.map((p) => normMeta(p.meta._yoast_wpseo_metadesc ?? "")));
    for (const d of drafts) {
      expect(existing.has(normMeta(d))).toBe(false);
      expect(d.length).toBeLessThanOrEqual(160);
    }
  });

  it("draftMeta falls back to a title-led draft when the opening is taken", () => {
    const p = post(20);
    const first = draftMeta(p)!;
    const avoid = new Set([normMeta(first)]);
    const second = draftMeta(p, avoid)!;
    expect(second).not.toBe(first);
    expect(avoid.has(normMeta(second))).toBe(true);
  });

  it("skips unused-image checks without the connector", () => {
    expect(runWpChecks(data({ images: null })).some((i) => i.check === "image_unused")).toBe(false);
  });

  it("routes issues to the right Paperclip role", () => {
    expect(roleFor(by("image_unused")[0])).toBe("Media");
    expect(roleFor(by("broken_internal_link")[0])).toBe("Technical");
    expect(roleFor(by("meta_missing")[0])).toBe("Content");
  });
});

// ---------------------------------------------------------------- server side

let sb: ReturnType<typeof makeSandbox>;
beforeAll(() => {
  sb = makeSandbox();
  process.env.AUDITPILOT_WP_ALLOW_PRIVATE = "1";
});
afterAll(() => {
  delete process.env.AUDITPILOT_WP_ALLOW_PRIVATE;
  sb.cleanup();
});

/** A fake WordPress REST API for the posts in `state`. */
function fakeWp(state: { posts: WpPost[]; auth: string }) {
  return (async (input: string | URL, init?: RequestInit) => {
    const u = new URL(String(input));
    const j = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json", "x-wp-totalpages": "1" } });
    const auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
    if (u.pathname.startsWith("/clustox/wp-json/") && auth !== `Basic ${Buffer.from(state.auth).toString("base64")}`) return j({ code: "rest_not_logged_in" }, 401);
    const p = u.pathname.replace("/clustox/", "/");
    if (p === "/wp-json/wp/v2/users/me") return j({ name: "admin" });
    if (p === "/wp-json/auditpilot/v1/info") return j({ connector: "1.0.0", wordpress: "7.1.5", yoast: "29.0", multisite: true });
    if (p === "/wp-json/wp/v2/posts") return j(state.posts.map((x) => ({ ...x, title: { raw: x.title }, content: { raw: x.content } })));
    if (p === "/wp-json/wp/v2/pages") return j([]);
    if (p === "/wp-json/auditpilot/v1/media-usage") return j({ images: [{ id: 10, title: "banner", url: `${SITE}b.png`, alt: "x", bytes: 1, used: false, usage: [] }] });
    if (p === "/wp-json/wp/v2/categories" || p === "/wp-json/wp/v2/tags") return j([]);
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
}

/** A fake Paperclip that records created issues and lets tests set their status. */
function fakePaperclip() {
  const issues = new Map<string, { status: string; body: Record<string, unknown>; patches: Array<Record<string, unknown>> }>();
  let n = 0;
  const fetcher = (async (input: string | URL, init?: RequestInit) => {
    const u = new URL(String(input));
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const j = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
    if (init?.method === "POST" && u.pathname.endsWith("/issues")) {
      const id = `iss-${++n}`;
      issues.set(id, { status: body.status, body, patches: [] });
      return j({ id, identifier: `BLO-${n}` }, 201);
    }
    const m = u.pathname.match(/^\/api\/issues\/([^/]+)$/);
    if (m && issues.has(m[1])) {
      const it = issues.get(m[1])!;
      if (init?.method === "PATCH") {
        it.patches.push(body);
        if (body.status) it.status = body.status;
        if (body.reopen) it.status = "todo";
      }
      return j({ id: m[1], status: it.status });
    }
    return j({ error: "not found" }, 404);
  }) as typeof fetch;
  return { fetcher, issues };
}

describe("WordPress connection and audit", () => {
  const state = { posts: [post(1, { meta: {} }), post(2)], auth: "admin:abcdabcdabcdabcd" };

  it("tests credentials before saving and never stores a bad password", async () => {
    await expect(addWpSite({ url: SITE, username: "admin", appPassword: "wrongwrongwrong" }, { fetcher: fakeWp(state) })).rejects.toThrow(/refused/);
    expect(listWpSites()).toHaveLength(0);
    const secrets = path.join(sb.data, "wordpress", "secrets.json");
    expect(JSON.parse(fs.readFileSync(secrets, "utf8"))).toEqual({});
  });

  it("connects, keeps the password out of the site record, and audits", async () => {
    const { site, info } = await addWpSite({ url: SITE, username: "admin", appPassword: "abcd abcd abcd abcd" }, { fetcher: fakeWp(state) });
    expect(info.connector).toBe("1.0.0");
    expect(JSON.stringify(site)).not.toContain("abcd");
    expect(fs.statSync(path.join(sb.data, "wordpress", "secrets.json")).mode & 0o777).toBe(0o600);
    const audit = await auditWpSite(site, { fetcher: fakeWp(state) });
    expect(audit.issues.map((i) => i.check).sort()).toEqual(["image_unused", "meta_missing"]);
    expect(latestWpAudit(site.id)?.at).toBe(audit.at);
  });
});

describe("Paperclip hand-off", () => {
  it("sends issues to the right agent, holds unapproved deletions, then verifies and reopens", async () => {
    const pc = fakePaperclip();
    const site = listWpSites()[0];
    await expect(sendToPaperclip(site.id, null, { fetcher: pc.fetcher })).rejects.toThrow(/company/);
    savePaperclipSettings({ url: "http://127.0.0.1:3100", companyId: "co-1", agents: { Content: "a-content", Media: "a-media", Technical: "a-tech" }, apiKey: "secret-key" });
    expect(JSON.stringify(paperclipSettings())).not.toContain("secret-key");

    const first = await sendToPaperclip(site.id, null, { fetcher: pc.fetcher });
    expect(first.created.map((c) => c.key)).toEqual(["meta_missing:post:1"]);
    expect(first.skipped).toEqual([{ key: "image_unused:image:10", reason: expect.stringMatching(/approval/) }]);
    const created = pc.issues.get("iss-1")!;
    expect(created.body.assigneeAgentId).toBe("a-content");
    expect(String(created.body.description)).toContain("```auditpilot-fix");

    // Sending again does not duplicate; approving the deletion lets it through to the Media agent
    expect((await sendToPaperclip(site.id, null, { fetcher: pc.fetcher })).created).toEqual([]);
    setApprovals(site.id, ["image_unused:image:10"], true);
    expect(approvalsFor(site.id)["image_unused:image:10"]).toBeTruthy();
    const second = await sendToPaperclip(site.id, null, { fetcher: pc.fetcher });
    expect(second.created).toEqual([{ key: "image_unused:image:10", identifier: "BLO-2", role: "Media" }]);
    expect(String(pc.issues.get("iss-2")!.body.description)).toContain('"approved": true');

    // The agent says both are done, but only the meta description was really fixed
    pc.issues.get("iss-1")!.status = "done";
    pc.issues.get("iss-2")!.status = "done";
    const audit = { ...latestWpAudit(site.id)!, at: new Date().toISOString() };
    audit.issues = audit.issues.filter((i) => i.check !== "meta_missing");
    const r = await reconcileWithAudit(audit, { fetcher: pc.fetcher });
    expect(r.verified).toEqual(["meta_missing:post:1"]);
    expect(r.reopened).toEqual(["image_unused:image:10"]);
    expect(pc.issues.get("iss-2")!.patches[0]).toMatchObject({ reopen: true });
  });
});

describe("blog pipeline and live view", () => {
  it("audits, auto-sends new issues, logs activity, and respects the auto-fix switch", async () => {
    const pc = fakePaperclip();
    const site = listWpSites()[0];
    const state = { posts: [post(5, { meta: {} })], auth: "admin:abcdabcdabcdabcd" };
    const r = await runBlogAudit({ ...site, autoFix: false }, { fetcher: fakeWp(state), pcFetcher: pc.fetcher });
    expect(r.sent).toBeNull();
    const r2 = await runBlogAudit(site, { fetcher: fakeWp(state), pcFetcher: pc.fetcher });
    expect(r2.sent!.created.length).toBeGreaterThan(0);
    expect(r2.sent!.created.every((c) => !c.key.startsWith("image_unused"))).toBe(true);
    const kinds = readActivity().map((a) => a.kind);
    expect(kinds).toContain("audit");
    expect(kinds).toContain("sent");
  });

  it("reads agent runs and log tails from Paperclip", async () => {
    const line = (chunk: string) => JSON.stringify({ ts: "t", stream: "stdout", chunk });
    expect(logLines(`${line("\u001b[32mfixing post 5\u001b[0m\nsaved")}\n`)).toEqual(["fixing post 5", "saved"]);
    const now = new Date().toISOString();
    const fetcher = (async (input: string | URL) => {
      const u = new URL(String(input));
      const j = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
      if (u.pathname.endsWith("/agents")) return j([{ id: "a-content", name: "Content Agent", status: "running" }, { id: "a-media", name: "Media Agent", status: "idle" }]);
      if (u.pathname.endsWith("/heartbeat-runs")) return j([{ id: "r1", agentId: "a-content", issueId: "iss-1", status: "running", startedAt: now, finishedAt: null }, { id: "r0", agentId: "a-media", issueId: "iss-2", status: "succeeded", startedAt: now, finishedAt: now }]);
      if (u.pathname === "/api/heartbeat-runs/r1/log") return j({ content: `${line("updating meta")}\n` });
      return j({});
    }) as typeof fetch;
    const live = await paperclipLive({ fetcher });
    expect(live.reachable).toBe(true);
    const content = live.agents.find((a) => a.role === "Content")!;
    expect(content.current).toMatchObject({ issue: "BLO-1", log: ["updating meta"] });
    expect(live.agents.find((a) => a.role === "Media")!.current).toBeNull();
    expect(live.issues.find((i) => i.identifier === "BLO-1")).toMatchObject({ working: true, startedAt: now });
  });
});

describe("fix history, answers and admin review", () => {
  it("lists what each agent changed, answers cards, and reopens on 'not right'", async () => {
    const site = listWpSites()[0];
    const key = "meta_missing:post:1";
    const calls: Array<{ method: string; path: string; body: unknown }> = [];
    const fetcher = (async (input: string | URL, init?: RequestInit) => {
      const u = new URL(String(input));
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      calls.push({ method: init?.method ?? "GET", path: u.pathname, body });
      const j = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
      if (u.pathname.endsWith("/co-1/issues")) return j([{ id: "iss-1", status: "done" }]);
      if (u.pathname.endsWith("/co-1/agents")) return j([{ id: "a-content", name: "Content Fixer", status: "idle" }]);
      if (u.pathname.endsWith("/heartbeat-runs")) return j([]);
      if (u.pathname === "/api/issues/iss-1/comments") return j([{ body: "✅ Set the Yoast meta description of post 1 to: “x”\n\nAuditPilot will confirm this on its next audit of the blog.", authorAgentId: "a-content", createdAt: "2026-12-08T10:00:00.000Z" }]);
      if (u.pathname === "/api/issues/iss-1/interactions") return j([{ id: "int-1", status: "pending", createdAt: "2026-12-08T10:00:00.000Z" }]);
      return j({ ok: true });
    }) as typeof fetch;

    const h = (await fixHistory(site.id, { fetcher })).entries;
    const e = h.find((x) => x.key === key)!;
    expect(e).toMatchObject({ state: "verified", agent: "Content Fixer", summary: "Set the Yoast meta description of post 1 to: “x”", fixedAt: "2026-12-08T10:00:00.000Z" });
    expect(e.issue?.objectTitle).toBeTruthy();

    await answerHandBack(site.id, key, "wont", { fetcher });
    expect(calls.some((c) => c.method === "POST" && c.path === "/api/issues/iss-1/interactions/int-1/reject")).toBe(true);

    expect((await reviewFix(site.id, key, "ok", undefined, { fetcher })).verdict).toBe("ok");
    await reviewFix(site.id, key, "wrong", "Too vague", { fetcher });
    const patch = calls.filter((c) => c.method === "PATCH" && c.path === "/api/issues/iss-1").at(-1)!;
    expect(patch.body).toMatchObject({ reopen: true, status: "todo" });
    expect(String((patch.body as { comment: string }).comment)).toMatch(/^↩️ Reopened by an admin[\s\S]*Too vague/);
    const after = (await fixHistory(site.id, { fetcher })).entries.find((x) => x.key === key)!;
    expect(after.verifiedAt).toBeNull();
    expect(after.review).toMatchObject({ verdict: "wrong", note: "Too vague" });
  });
});

describe("unreachable blog", () => {
  it("explains a refused connection instead of failing with a server error", async () => {
    const refused = (async () => {
      throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
    }) as unknown as typeof fetch;
    await expect(addWpSite({ url: "http://localhost:9/blog/", username: "admin", appPassword: "abcdabcdabcd" }, { fetcher: refused })).rejects.toThrow(/Cannot reach localhost:9: nothing is answering/);
  });
});

describe("stuck issues: reason and try again", () => {
  it("shows why the agent stopped and gives the issue back with a fresh fix", async () => {
    const site = listWpSites()[0];
    const all = await sentStatus(site.id, { fetcher: (async () => new Response("{}", { status: 503 })) as unknown as typeof fetch });
    const key = latestWpAudit(site.id)!.issues.find((i) => all[i.key] && !i.requiresApproval)!.key;
    const pcId = all[key].paperclipId;
    const calls: Array<{ method: string; path: string; body: unknown }> = [];
    const fetcher = (async (input: string | URL, init?: RequestInit) => {
      const u = new URL(String(input).replace(`/${pcId}`, "/iss-1"));
      calls.push({ method: init?.method ?? "GET", path: u.pathname, body: init?.body ? JSON.parse(String(init.body)) : null });
      const j = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
      if (u.pathname === "/api/issues/iss-1") return j({ id: "iss-1", status: "in_review" });
      if (u.pathname === "/api/issues/iss-1/comments") return j([{ body: "⚠️ Could not apply the fix: WordPress POST wp-json/wp/v2/posts/1: 401 Sorry, you are not allowed\n\nWhen it is done, click **Done** on the card.", authorAgentId: "a-content", createdAt: "2026-12-08T11:00:00.000Z" }]);
      return j({ ok: true });
    }) as typeof fetch;
    const st = await sentStatus(site.id, { fetcher });
    expect(st[key]).toMatchObject({ status: "in_review", reason: "Could not apply the fix: WordPress POST wp-json/wp/v2/posts/1: 401 Sorry, you are not allowed" });

    await retryFix(site.id, key, { fetcher });
    const patch = calls.filter((c) => c.method === "PATCH" && c.path === "/api/issues/iss-1").at(-1)!;
    expect(patch.body).toMatchObject({ status: "todo" });
    expect(String((patch.body as { description: string }).description)).toContain("```auditpilot-fix");
  });
});
