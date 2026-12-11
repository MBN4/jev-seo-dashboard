import fs from "node:fs";
import path from "node:path";
import { generateKeyPairSync } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { jsonReq, makeSandbox } from "../helpers";
import { classifyIntent, editorialChecks, findGaps } from "@/lib/blog-verify";

let sb: ReturnType<typeof makeSandbox>;
const SITE = "22222222-2222-3333-4444-555555555555";
const GOOD = "https://example.com/blog/ai-cold-email/";
const BAD = "https://example.com/blog/devops-notes/";
const NOW = Date.parse("2026-12-11T12:00:00Z");
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const SA = { type: "service_account", client_email: "ap@demo.iam.gserviceaccount.com", private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString() };
const SEMRUSH_KEY = "semrushkey0123456789abcdef";

const para = (s: string) => `<p>${s}</p>`;
const WORDS = "alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar papa quebec romeo sierra tango".split(" ");
/** n distinct filler sentences (no two alike, so the repetition check stays quiet) */
const filler = (seed: number, n: number) => Array.from({ length: n }, (_, i) => `Note ${WORDS[(seed + i) % 20]} ${WORDS[(seed * 3 + i * 7) % 20]} explains step ${seed * 10 + i} of the outreach plan in plain words.`).join(" ");
const GOOD_HTML = [
  para("AI cold email tools write first drafts so your team can send more personal outreach. This guide shows how to use them well, with real examples and a checklist you can copy today."),
  "<h2>How AI cold email works</h2>",
  para("For example, a sales team can feed a prospect's website into the tool and get three opening lines. A person then picks one and edits it. " + filler(1, 8)),
  "<h2>Checklist</h2><ul><li>Pick one prospect list</li><li>Write one clear offer</li><li>Test two subject lines</li></ul>",
  para("Research from <a href=\"https://www.example.org/study\">an outreach study</a> shows personal first lines double reply rates. " + filler(2, 10)),
  para("Measure replies, not opens, because opens are no longer reliable after privacy changes in mail apps. " + filler(3, 6)),
].join("\n");
const REPEAT = "DevOps pipelines help teams ship faster because every change is built, tested and deployed the same way each time without manual steps.";
const BAD_HTML = ["<h2>Why it matters</h2>", para(`${REPEAT} ${REPEAT}`), "<h2>Why it matters</h2>", para(`${REPEAT} More words here to pad it out a little bit.`), para("<a href=\"https://broken.example.net/x\">source</a>")].join("\n");

function fakes() {
  const calls: string[] = [];
  const ok = (j: unknown) => new Response(JSON.stringify(j), { status: 200, headers: { "content-type": "application/json" } });
  const google = (async (url: string, init?: RequestInit) => {
    calls.push(url);
    if (url === "https://oauth2.googleapis.com/token") return ok({ access_token: "tok", expires_in: 3600 });
    if (url.endsWith("/webmasters/v3/sites")) return ok({ siteEntry: [{ siteUrl: "sc-domain:example.com", permissionLevel: "siteOwner" }] });
    if (url.includes("urlInspection")) {
      const { inspectionUrl } = JSON.parse(String(init?.body));
      return ok({ inspectionResult: { inspectionResultLink: "https://search.google.com/x", indexStatusResult: { verdict: "PASS", coverageState: "Submitted and indexed", googleCanonical: inspectionUrl, userCanonical: inspectionUrl, lastCrawlTime: "2026-12-01T00:00:00Z" } } });
    }
    if (url.includes("/searchAnalytics/query")) {
      const b = JSON.parse(String(init?.body));
      const after = b.startDate >= "2026-10-02" && b.endDate <= "2026-11-30";
      if (b.dimensions?.[0] === "query")
        return ok({ rows: after ? [{ keys: ["ai cold email"], clicks: 40, impressions: 1000, ctr: 0.04, position: 5 }, { keys: ["cold email templates"], clicks: 1, impressions: 300, ctr: 0.003, position: 14 }] : [{ keys: ["ai cold email"], clicks: 20, impressions: 900, ctr: 0.022, position: 8 }] });
      return ok({ rows: [after ? { clicks: 41, impressions: 1300, ctr: 0.0315, position: 6.1 } : { clicks: 20, impressions: 900, ctr: 0.022, position: 8 }] });
    }
    return new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;
  const integ = (async (url: string) => {
    calls.push(url);
    if (url === "https://oauth2.googleapis.com/token") return ok({ access_token: "adstok", expires_in: 3600 });
    if (url.startsWith("https://api.semrush.com/")) {
      expect(url).toContain("database=us");
      return new Response("Keyword;Search Volume;CPC;Competition;Intent\r\nai cold email;1900;3.12;0.41;1\r\n", { status: 200 });
    }
    if (url.startsWith("https://googleads.googleapis.com/")) {
      if (/\/v2[56]\//.test(url)) return new Response("not found", { status: 404 });
      return ok({ results: [{ text: "ai cold email", keywordMetrics: { avgMonthlySearches: "1600", competition: "MEDIUM" } }] });
    }
    return new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;
  const wp = (async (url: string) => {
    const id = /\/posts\/(\d+)/.exec(url)?.[1];
    return ok({ id: Number(id), link: id === "7" ? GOOD : BAD, title: { raw: id === "7" ? "AI cold email: a practical guide" : "DevOps notes" }, content: { raw: id === "7" ? GOOD_HTML : BAD_HTML }, modified_gmt: "2026-10-01T10:00:00" });
  }) as unknown as typeof fetch;
  const links = (async (url: string) => new Response("", { status: url.includes("broken") ? 404 : 200 })) as unknown as typeof fetch;
  return { calls, google, integ, wp, links };
}

function seed() {
  const wp = path.join(sb.data, "wordpress");
  fs.mkdirSync(path.join(wp, "audits", SITE), { recursive: true });
  fs.writeFileSync(path.join(wp, "sites.json"), JSON.stringify({ sites: [{ id: SITE, name: "Example", url: "https://example.com/blog/", username: "admin", addedAt: "2026-09-01T00:00:00Z" }], approvals: {} }));
  fs.writeFileSync(path.join(wp, "secrets.json"), JSON.stringify({ [SITE]: "abcd abcd abcd abcd" }));
  const p = (id: number, link: string, title: string) => ({ id, type: "post", title, link, modified: "2026-10-01T10:00:00", words: 400, focusKeyword: "" });
  fs.writeFileSync(path.join(wp, "audits", SITE, "latest.json"), JSON.stringify({ at: "2026-12-10T00:00:00Z", siteId: SITE, issues: [], posts: [p(7, GOOD, "AI cold email: a practical guide"), p(8, BAD, "DevOps notes")] }));
}

beforeAll(() => {
  sb = makeSandbox();
  process.env.AUDITPILOT_WP_ALLOW_PRIVATE = "1";
  seed();
});
afterAll(() => {
  delete process.env.AUDITPILOT_WP_ALLOW_PRIVATE;
  sb.cleanup();
});

describe("automatic checks (pure)", () => {
  it("guesses intent from the words of a query", () => {
    expect(classifyIntent("how to write a cold email")).toBe("informational");
    expect(classifyIntent("best cold email tools")).toBe("commercial");
    expect(classifyIntent("cold email agency pricing")).toBe("transactional");
  });
  it("finds low rankings and searches the text does not cover", () => {
    const g = findGaps([{ query: "ai cold email", clicks: 5, impressions: 500, ctr: 0.01, position: 4 }, { query: "kubernetes helm charts", clicks: 0, impressions: 200, ctr: 0, position: 18 }], "A guide to AI cold email.");
    expect(g.join(" ")).toMatch(/page 2 or lower for: “kubernetes helm charts” \(position 18\)/);
    expect(g.join(" ")).toMatch(/Not covered in the text: “kubernetes helm charts”/);
  });
  it("reviews a post: a good one passes, a repetitive one does not", () => {
    const good = editorialChecks({ title: "AI cold email: a practical guide", html: GOOD_HTML, primaryQuery: "ai cold email", links: { checked: 1, broken: [] } });
    expect(good.every((c) => c.ok)).toBe(true);
    const bad = editorialChecks({ title: "DevOps notes", html: BAD_HTML, primaryQuery: "devops pipeline best practices", links: { checked: 1, broken: ["https://broken.example.net/x (HTTP 404)"] } });
    const failed = bad.filter((c) => !c.ok).map((c) => c.key);
    expect(failed).toEqual(expect.arrayContaining(["repetition", "sources", "length", "examples"]));
    expect(bad.find((c) => c.key === "repetition")!.detail).toMatch(/1 repeated heading/);
  });
});

describe("integrations: keys and status", () => {
  it("stores keys privately and never returns them", async () => {
    const route = await import("@/app/api/integrations/[name]/route");
    const ctx = (name: string) => ({ params: Promise.resolve({ name }) });
    expect((await route.PUT(jsonReq("/x", "PUT", { apiKey: "has space" }), ctx("semrush"))).status).toBe(422);
    expect((await route.PUT(jsonReq("/x", "PUT", { apiKey: SEMRUSH_KEY }), ctx("semrush"))).status).toBe(200);
    expect((await route.PUT(jsonReq("/x", "PUT", { customerId: "123" }), ctx("keyword-planner"))).status).toBe(422);
    expect((await route.PUT(jsonReq("/x", "PUT", { clientId: "nope" }), ctx("keyword-planner"))).status).toBe(422);
    const ads = await route.PUT(jsonReq("/x", "PUT", { developerToken: "devtoken123456789", clientId: "123-abc.apps.googleusercontent.com", clientSecret: "GOCSPX-secret123", customerId: "123-456-7890", refreshToken: "1//refresh-token-value" }), ctx("keyword-planner"));
    const text = await ads.text();
    expect(ads.status).toBe(200);
    for (const secret of [SEMRUSH_KEY, "devtoken123456789", "GOCSPX-secret123", "1//refresh-token-value"]) expect(text).not.toContain(secret);
    expect(JSON.parse(text)).toMatchObject({ semrush: { configured: true }, keywordPlanner: { configured: true, connected: true, customerId: "1234567890" } });
    const file = path.join(sb.data, "integrations", "keys.json");
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });

  it("refuses a Google sign-in that AuditPilot did not start", async () => {
    const { adsFinishConsent, adsConsentUrl } = await import("@/lib/server/integrations");
    await expect(adsFinishConsent("http://localhost:3000", "code", "forged")).rejects.toMatchObject({ status: 400 });
    const url = new URL(adsConsentUrl("http://localhost:3000"));
    expect(url.searchParams.get("redirect_uri")).toBe("http://localhost:3000/api/integrations/google-ads/callback");
    expect(url.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/adwords");
  });
});

describe("automatic verification run", () => {
  it("fills in all four checks without a person", async () => {
    const f = fakes();
    const { autoVerify } = await import("@/lib/server/blog-verify-auto");
    const { verificationView } = await import("@/lib/server/blog-verify");
    const deps = { gsc: { sa: SA as never, fetcher: f.google }, integrations: { fetcher: f.integ }, wpFetcher: f.wp, linkFetcher: f.links, resolve: async () => ["93.184.216.34"], now: () => NOW };
    const run = await autoVerify(SITE, deps, { force: true });
    expect(run.sources).toEqual({ searchConsole: true, semrush: true, keywordPlanner: true });
    expect(run.problems).toEqual([]);

    const view = await verificationView(SITE, { sa: SA as never, fetcher: f.google, now: () => NOW });
    const good = view.rows.find((r) => r.post.id === 7)!;
    expect([good.tracks.intent.status, good.tracks.editorial.status, good.tracks.indexing.status, good.tracks.performance.status]).toEqual(["verified", "verified", "verified", "verified"]);
    const rec = good.record!;
    expect(rec.intent).toMatchObject({ primaryQuery: "ai cold email", intent: "informational", auto: true, demand: { source: "Semrush", volume: "1,900/month (US)" } });
    expect(rec.intent!.demandAll).toEqual(expect.arrayContaining([expect.objectContaining({ source: "Google Keyword Planner", volume: 1600 })]));
    expect(rec.performance).toMatchObject({ publishedAt: "2026-10-01", publishedFrom: "wordpress", reviewedBy: "AuditPilot (automatic)" });
    expect(rec.performance!.baseline).toMatchObject({ start: "2026-09-03", end: "2026-09-30", clicks: 20 });
    expect(rec.performance!.after).toMatchObject({ start: "2026-10-02", end: "2026-10-29", clicks: 41 });
    expect(rec.editorial).toMatchObject({ reviewer: "AuditPilot (automatic)", result: "passed" });

    const bad = view.rows.find((r) => r.post.id === 8)!;
    expect(bad.tracks.editorial.status).toBe("pending");
    expect(bad.record!.editorial!.notes).toMatch(/No repetition/);

    // The Keyword Planner call found the newest API version that answers, and remembered it
    expect(f.calls.filter((u) => u.includes("googleads.googleapis.com/v24/")).length).toBeGreaterThan(0);
    const { integrationStatus } = await import("@/lib/server/integrations");
    expect(integrationStatus().keywordPlanner.version).toBe("v24");
  });

  it("never overwrites what a person recorded, and skips a recent run", async () => {
    const f = fakes();
    const v = await import("@/lib/server/blog-verify");
    const { autoVerify } = await import("@/lib/server/blog-verify-auto");
    v.saveEditorial(SITE, 8, { reviewer: "Sara", reviewDate: "2026-12-11", answersMainQuestion: true, factsVerified: true, sources: "docs", examplesAccurate: true, aiSectionsChecked: null, result: "passed", notes: "" });
    const deps = { gsc: { sa: SA as never, fetcher: f.google }, integrations: { fetcher: f.integ }, wpFetcher: f.wp, linkFetcher: f.links, resolve: async () => ["93.184.216.34"], now: () => NOW + 3600_000 };
    const skipped = await autoVerify(SITE, deps);
    expect(skipped.startedAt).toBe(new Date(NOW).toISOString()); // the earlier run, returned as is
    await autoVerify(SITE, { ...deps, now: () => NOW + 40 * 86_400_000 }, { force: true });
    expect(v.readRecord(SITE, 8)!.editorial!.reviewer).toBe("Sara");
  });

  it("without Search Console, Semrush or Keyword Planner the Google checks stay Not verified", async () => {
    const { saveSemrushKey, saveAdsConfig } = await import("@/lib/server/integrations");
    saveSemrushKey(null);
    saveAdsConfig(null);
    fs.rmSync(path.join(sb.data, "wordpress", "verify"), { recursive: true, force: true });
    const f = fakes();
    const { autoVerify } = await import("@/lib/server/blog-verify-auto");
    const { verificationView } = await import("@/lib/server/blog-verify");
    const run = await autoVerify(SITE, { gsc: { sa: null }, wpFetcher: f.wp, linkFetcher: f.links, resolve: async () => ["93.184.216.34"], now: () => NOW }, { force: true });
    expect(run.sources).toEqual({ searchConsole: false, semrush: false, keywordPlanner: false });
    const t = (await verificationView(SITE, { sa: null, now: () => NOW })).rows.find((r) => r.post.id === 7)!.tracks;
    expect([t.intent.status, t.editorial.status, t.indexing.status, t.performance.status]).toEqual(["not_verified", "verified", "not_verified", "not_verified"]);
    expect(f.calls.some((u) => u.includes("semrush") || u.includes("googleads"))).toBe(false);
  });
});
