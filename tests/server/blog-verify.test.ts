import fs from "node:fs";
import path from "node:path";
import { generateKeyPairSync } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { jsonReq, makeSandbox } from "../helpers";
import {
  compare,
  editorialStatus,
  indexingStatus,
  intentStatus,
  performanceStatus,
  seoFixStatus,
  type EditorialRecord,
  type GscAccess,
  type Metrics,
} from "@/lib/blog-verify";

let sb: ReturnType<typeof makeSandbox>;
const NOW = Date.parse("2026-12-10T12:00:00Z");
const SITE = "11111111-2222-3333-4444-555555555555";
const LOCAL = "99999999-2222-3333-4444-555555555555";
const ON: GscAccess = { connected: true, property: "sc-domain:example.com", reason: null };
const OFF: GscAccess = { connected: false, property: null, reason: "a local test blog is not in Search Console" };

const m = (start: string, end: string, clicks: number, impressions: number, position: number, q: Array<[string, number, number, number]>): Metrics => ({
  start, end, clicks, impressions, ctr: impressions ? clicks / impressions : 0, position,
  topQueries: q.map(([query, c, i, p]) => ({ query, clicks: c, impressions: i, ctr: c / i, position: p })),
  capturedAt: `${end}T12:00:00Z`,
});

const editorial = (over: Partial<EditorialRecord> = {}): EditorialRecord => ({
  reviewer: "Sara", reviewDate: "2026-12-09", answersMainQuestion: true, factsVerified: true, sources: "Google docs",
  examplesAccurate: true, aiSectionsChecked: true, result: "passed", notes: "", ...over,
});

describe("status rules (pure)", () => {
  it("intent: not verified without access or record, verified only with evidence", () => {
    expect(intentStatus(null, OFF).status).toBe("not_verified");
    expect(intentStatus(null, ON).status).toBe("pending");
    const base = { primaryQuery: "ai cold email", intent: "informational" as const, serpNote: "", gap: "no examples", demand: null, gscQueries: null, gscQueriesAt: null, by: "Ali", at: null };
    expect(intentStatus({ ...base, gap: "" }, ON).status).toBe("pending");
    expect(intentStatus(base, ON).status).toBe("not_verified");
    expect(intentStatus({ ...base, demand: { source: "Semrush", volume: "1.9K/mo", note: "" } }, OFF)).toMatchObject({ status: "verified" });
    expect(intentStatus({ ...base, serpNote: "listicles" }, OFF).status).toBe("verified");
  });

  it("editorial: needs reviewer, date, every check and the AI box only when AI sections exist", () => {
    expect(editorialStatus(null, true).summary).toMatch(/AI-added/);
    expect(editorialStatus(editorial(), true).status).toBe("verified");
    expect(editorialStatus(editorial({ aiSectionsChecked: null }), true).status).toBe("pending");
    expect(editorialStatus(editorial({ aiSectionsChecked: null }), false).status).toBe("verified");
    expect(editorialStatus(editorial({ factsVerified: false }), false).summary).toMatch(/facts/);
    expect(editorialStatus(editorial({ result: "changes_requested", notes: "fix step 3" }), false)).toMatchObject({ status: "pending" });
    expect(editorialStatus(editorial({ reviewDate: "" }), false).status).toBe("pending");
  });

  it("indexing: separate from the re-audit; pending when crawled before the update", () => {
    expect(indexingStatus(null, OFF, null).status).toBe("not_verified");
    expect(indexingStatus(null, ON, null).status).toBe("pending");
    const rec = { source: "gsc" as const, coverageState: "Submitted and indexed", verdict: "PASS", googleCanonical: "https://example.com/a/", userCanonical: null, lastCrawlTime: "2026-12-05T00:00:00Z", link: null, checkedAt: "2026-12-08T00:00:00Z" };
    expect(indexingStatus(rec, ON, "2026-12-01")).toMatchObject({ status: "verified" });
    expect(indexingStatus(rec, ON, "2026-12-01").summary).toContain("https://example.com/a/");
    expect(indexingStatus(rec, ON, "2026-12-07").status).toBe("pending");
    expect(indexingStatus({ ...rec, verdict: "NEUTRAL", coverageState: "Crawled - currently not indexed" }, ON, null).status).toBe("failed");
    expect(indexingStatus({ ...rec, source: "manual", verdict: null }, OFF, null).status).toBe("verified");
  });

  it("performance: baseline first, equal window, review before verified; CTR drop lists query changes", () => {
    const before = m("2026-10-01", "2026-10-28", 40, 2000, 8, [["a", 30, 1000, 5], ["b", 10, 1000, 9]]);
    const after = m("2026-11-01", "2026-11-28", 36, 2600, 8.5, [["a", 25, 1000, 7], ["c", 11, 1600, 14]]);
    expect(performanceStatus(null, OFF, NOW).status).toBe("not_verified");
    expect(performanceStatus(null, ON, NOW).status).toBe("pending");
    const p = { baseline: before, publishedAt: null, after: null, reviewedBy: "", reviewedAt: null, notes: "" };
    expect(performanceStatus(p, ON, NOW).summary).toMatch(/Log the date/);
    expect(performanceStatus({ ...p, publishedAt: "2026-12-01" }, ON, NOW).summary).toMatch(/complete on 2027-01-0/);
    expect(performanceStatus({ ...p, publishedAt: "2026-10-31" }, OFF, NOW).status).toBe("not_verified");
    expect(performanceStatus({ ...p, publishedAt: "2026-10-31", after }, ON, NOW).status).toBe("pending");
    expect(performanceStatus({ ...p, publishedAt: "2026-10-31", after, reviewedBy: "Ali" }, ON, NOW).status).toBe("verified");
    const c = compare(before, after);
    expect(c.ctrFell).toBe(true);
    expect(c.queryChanges[0].query).toBe("b"); // lost entirely: shown first
    expect(c.queryChanges.find((q) => q.query === "a")?.positionChange).toBe(2);
    expect(c.advice).toMatch(/Before recommending another edit/);
  });

  it("SEO fixes track comes from AuditPilot's own audit", () => {
    expect(seoFixStatus({ audited: false, open: 0, fixed: 0, waiting: 0 }).status).toBe("not_verified");
    expect(seoFixStatus({ audited: true, open: 2, fixed: 1, waiting: 2 }).status).toBe("pending");
    expect(seoFixStatus({ audited: true, open: 0, fixed: 3, waiting: 0 }).summary).toMatch(/3 fixes confirmed/);
  });
});

// ------------------------------------------------------------------ server flow with a fake Search Console

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const SA = { type: "service_account", project_id: "demo", client_email: "ap@demo.iam.gserviceaccount.com", private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString() };
const POST = "https://example.com/blog/ai-cold-email/";

function google(verdict = "PASS") {
  const ok = (j: unknown) => new Response(JSON.stringify(j), { status: 200, headers: { "content-type": "application/json" } });
  const bodies: Array<Record<string, unknown>> = [];
  const f = async (url: string, init?: RequestInit) => {
    if (url === "https://oauth2.googleapis.com/token") return ok({ access_token: "tok", expires_in: 3600 });
    if (url.endsWith("/webmasters/v3/sites")) return ok({ siteEntry: [{ siteUrl: "sc-domain:example.com", permissionLevel: "siteOwner" }] });
    if (url.includes("urlInspection")) return ok({ inspectionResult: { inspectionResultLink: "https://search.google.com/x", indexStatusResult: { verdict, coverageState: verdict === "PASS" ? "Submitted and indexed" : "Discovered - currently not indexed", googleCanonical: POST, userCanonical: POST, lastCrawlTime: "2026-12-09T00:00:00Z" } } });
    if (url.includes("/searchAnalytics/query")) {
      const b = JSON.parse(String(init?.body));
      bodies.push(b);
      const late = b.startDate >= "2026-12-02";
      if (b.dimensions?.[0] === "query") return ok({ rows: late ? [{ keys: ["ai cold email"], clicks: 30, impressions: 900, ctr: 0.033, position: 6 }] : [{ keys: ["ai cold email"], clicks: 20, impressions: 800, ctr: 0.025, position: 9 }] });
      return ok({ rows: [late ? { clicks: 45, impressions: 1500, ctr: 0.03, position: 6.5 } : { clicks: 30, impressions: 1400, ctr: 0.0214, position: 9.1 }] });
    }
    return new Response("{}", { status: 404 });
  };
  return { fetcher: f as unknown as typeof fetch, bodies };
}

function seed() {
  const wp = path.join(sb.data, "wordpress");
  fs.mkdirSync(path.join(wp, "audits", SITE), { recursive: true });
  fs.mkdirSync(path.join(wp, "audits", LOCAL), { recursive: true });
  fs.writeFileSync(path.join(wp, "sites.json"), JSON.stringify({ sites: [
    { id: SITE, name: "Example", url: "https://example.com/blog/", username: "admin", addedAt: "2026-11-01T00:00:00Z" },
    { id: LOCAL, name: "Test", url: "http://localhost:8088/", username: "admin", addedAt: "2026-11-01T00:00:00Z" },
  ], approvals: {} }));
  const post = { id: 7, type: "post", title: "AI cold email", link: POST, modified: "2026-11-20T00:00:00Z", words: 900, focusKeyword: "ai cold email" };
  for (const [id, link] of [[SITE, POST], [LOCAL, "http://localhost:8088/?p=7"]])
    fs.writeFileSync(path.join(wp, "audits", id, "latest.json"), JSON.stringify({ at: "2026-11-20T00:00:00Z", siteId: id, issues: [], posts: [{ ...post, link }] }));
}

beforeAll(() => {
  sb = makeSandbox();
  seed();
});
afterAll(() => sb.cleanup());

describe("per-blog verification (server)", () => {
  it("a local blog honestly shows Not verified for the Search Console checks", async () => {
    const v = await import("@/lib/server/blog-verify");
    const view = await v.verificationView(LOCAL, { sa: SA as never, now: () => NOW });
    expect(view.gsc).toMatchObject({ connected: false });
    const t = view.rows[0].tracks;
    expect([t.seoFixes.status, t.intent.status, t.editorial.status, t.indexing.status, t.performance.status]).toEqual(["verified", "not_verified", "pending", "not_verified", "not_verified"]);
    await expect(v.inspectPost(LOCAL, 7, { sa: SA as never })).rejects.toMatchObject({ status: 412 });
  });

  it("runs the full Search Console flow: queries, inspection, baseline, measure, review", async () => {
    const v = await import("@/lib/server/blog-verify");
    const g = google();
    const deps = { sa: SA as never, fetcher: g.fetcher, now: () => Date.parse("2026-11-25T12:00:00Z") };

    const q = await v.loadQueries(SITE, 7, deps);
    expect(q.intent?.primaryQuery).toBe("ai cold email");
    expect(g.bodies[0]).toMatchObject({ dimensionFilterGroups: [{ filters: [{ dimension: "page", operator: "equals", expression: POST }] }] });

    const b = await v.recordBaseline(SITE, 7, {}, deps);
    expect(b.performance?.baseline).toMatchObject({ start: "2026-10-26", end: "2026-11-22", clicks: 30 });
    await expect(v.recordBaseline(SITE, 7, {}, deps)).rejects.toMatchObject({ status: 409 });

    v.savePerformanceMeta(SITE, 7, { publishedAt: "2026-12-01" });
    await expect(v.measureAfter(SITE, 7, deps)).rejects.toThrow(/complete on/);
    expect(() => v.savePerformanceMeta(SITE, 7, { reviewedBy: "Ali" })).toThrow(/no before\/after/);

    const later = { ...deps, now: () => Date.parse("2027-01-05T12:00:00Z") };
    const a = await v.measureAfter(SITE, 7, later);
    expect(a.performance?.after).toMatchObject({ start: "2026-12-02", end: "2026-12-29", clicks: 45 });

    const i = await v.inspectPost(SITE, 7, later);
    expect(i.indexing).toMatchObject({ source: "gsc", verdict: "PASS", googleCanonical: POST });

    let view = await v.verificationView(SITE, later);
    expect(view.rows[0].tracks.performance.status).toBe("pending");
    expect(view.rows[0].tracks.indexing.status).toBe("verified");

    v.savePerformanceMeta(SITE, 7, { reviewedBy: "Ali" });
    v.saveEditorial(SITE, 7, editorial({ aiSectionsChecked: null }));
    v.saveIntent(SITE, 7, { primaryQuery: "ai cold email", intent: "informational", serpNote: "Guides with templates", gap: "Add templates", demand: { source: "Semrush", volume: "1.9K/mo", note: "" }, by: "Ali" });
    view = await v.verificationView(SITE, later);
    const t = view.rows[0].tracks;
    expect([t.intent.status, t.editorial.status, t.indexing.status, t.performance.status]).toEqual(["verified", "verified", "verified", "verified"]);
    expect(view.rows[0].record?.intent?.gscQueries).toHaveLength(1); // kept when the form is saved
  });

  it("the API validates input and maps errors", async () => {
    const route = await import("@/app/api/wordpress/sites/[id]/verify/[postId]/route");
    const ctx = (postId: string, id = LOCAL) => ({ params: Promise.resolve({ id, postId }) });
    const bad = await route.PATCH(jsonReq(`/x`, "PATCH", { section: "indexing", coverageState: "", googleCanonical: "", checkedOn: "2026-12-10" }), ctx("7"));
    expect(bad.status).toBe(400);
    expect((await route.PATCH(jsonReq(`/x`, "PATCH", { section: "gsc", action: "inspect" }), ctx("abc"))).status).toBe(400);
    expect((await route.PATCH(jsonReq(`/x`, "PATCH", { section: "gsc", action: "inspect" }), ctx("7"))).status).toBe(412);
    expect((await route.PATCH(jsonReq(`/x`, "PATCH", { section: "indexing", coverageState: "x", googleCanonical: "", checkedOn: "2026-12-10" }), ctx("8"))).status).toBe(404);
    const ok = await route.PATCH(jsonReq(`/x`, "PATCH", { section: "indexing", coverageState: "Submitted and indexed", googleCanonical: "http://localhost:8088/?p=7", checkedOn: "2026-12-10" }), ctx("7"));
    expect(ok.status).toBe(200);
    const csv = await import("@/app/api/wordpress/sites/[id]/verify/export/route");
    const res = await csv.GET(new Request("http://localhost:3000/x"), { params: Promise.resolve({ id: LOCAL }) });
    const text = await res.text();
    expect(res.headers.get("content-type")).toMatch(/csv/);
    expect(text).toContain("http://localhost:8088/?p=7");
    expect(text).toMatch(/Verified/);
  });
});
