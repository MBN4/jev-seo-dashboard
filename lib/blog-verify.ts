/**
 * Per-blog-post verification: four checks recorded beside AuditPilot's own checks.
 *
 *  1. Search intent and keyword demand   (Search Console queries + Semrush / Keyword Planner, entered by a person)
 *  2. Editorial sign-off                 (a named reviewer and a date)
 *  3. Google indexing                    (Search Console URL Inspection, kept apart from AuditPilot's re-audit)
 *  4. Performance after the update       (equal date ranges before and after the publication date)
 *
 * Three results are tracked separately: SEO fixes verified (AuditPilot), editorial review passed,
 * search performance reviewed. "pending" = a review or new data is still due; "not_verified" = the
 * evidence or the access needed is not available. Nothing here invents data: a missing value stays missing.
 *
 * Pure functions, shared by the server and the browser.
 */

export type VStatus = "verified" | "pending" | "not_verified" | "failed";

export const STATUS_LABEL: Record<VStatus, string> = {
  verified: "Verified",
  pending: "Pending",
  not_verified: "Not verified",
  failed: "Failed",
};

export const INTENTS = ["informational", "commercial", "transactional", "navigational"] as const;
export type Intent = (typeof INTENTS)[number];
export const DEMAND_SOURCES = ["Semrush", "Google Keyword Planner", "Other"] as const;

export interface QueryRow {
  query: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
}

export interface Metrics {
  start: string; // YYYY-MM-DD
  end: string;
  clicks: number;
  impressions: number;
  ctr: number; // 0..1
  position: number; // average, 0 when no impressions
  topQueries: QueryRow[];
  capturedAt: string;
}

export interface IntentRecord {
  primaryQuery: string;
  intent: Intent | "";
  /** What searchers expect, from looking at the search results (the SERP) */
  serpNote: string;
  gap: string;
  demand: { source: (typeof DEMAND_SOURCES)[number]; volume: string; note: string } | null;
  /** Top queries for the URL from Search Console, when connected */
  gscQueries: QueryRow[] | null;
  gscQueriesAt: string | null;
  by: string;
  at: string | null;
  /** Filled in by AuditPilot's automatic run (not typed by a person) */
  auto?: boolean;
  /** Every demand figure found (Semrush, Google Keyword Planner) */
  demandAll?: Array<{ source: string; volume: number | null; cpc: number | null; competition: string | null }>;
}

export interface EditorialRecord {
  reviewer: string;
  reviewDate: string; // YYYY-MM-DD
  answersMainQuestion: boolean;
  factsVerified: boolean;
  sources: string;
  examplesAccurate: boolean;
  /** null = the post has no AI-added sections */
  aiSectionsChecked: boolean | null;
  result: "passed" | "changes_requested" | "";
  notes: string;
  /** Present when AuditPilot reviewed the post automatically: each check and what it found */
  auto?: { checks: EditorialCheck[]; contentModified: string | null } | null;
}

export interface EditorialCheck {
  key: "answers" | "repetition" | "examples" | "sources" | "length";
  label: string;
  ok: boolean;
  detail: string;
}

export interface IndexingRecord {
  source: "gsc" | "manual";
  /** e.g. "Submitted and indexed", "Crawled - currently not indexed" */
  coverageState: string;
  verdict: string | null; // PASS / NEUTRAL / FAIL (Search Console)
  googleCanonical: string | null;
  userCanonical: string | null;
  lastCrawlTime: string | null;
  link: string | null;
  checkedAt: string;
}

export interface PerformanceRecord {
  baseline: Metrics | null;
  /** The date the updated post went live (YYYY-MM-DD) */
  publishedAt: string | null;
  after: Metrics | null;
  reviewedBy: string;
  reviewedAt: string | null;
  notes: string;
  /** Where the publication date came from: the agents' fix, WordPress's last change, or a person */
  publishedFrom?: "agents" | "wordpress" | "manual";
}

export interface PostVerification {
  postId: number;
  url: string;
  title: string;
  intent: IntentRecord | null;
  editorial: EditorialRecord | null;
  indexing: IndexingRecord | null;
  performance: PerformanceRecord | null;
  updatedAt: string;
}

export interface SeoFixState {
  audited: boolean;
  open: number; // AuditPilot issues still open on this post
  fixed: number; // issues sent to the agents and confirmed by a re-audit
  waiting: number; // issues sent, not yet confirmed
}

export interface GscAccess {
  connected: boolean;
  property: string | null;
  reason: string | null;
}

export interface CheckResult {
  status: VStatus;
  summary: string;
}

/** Search Console data lags about 2–3 days; post-update windows only count once they are complete. */
export const GSC_LAG_DAYS = 3;
export const DEFAULT_WINDOW_DAYS = 28;
const DAY = 86_400_000;

export const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);
export const dayMs = (d: string) => Date.parse(`${d}T00:00:00Z`);
export const daysIn = (m: Pick<Metrics, "start" | "end">) => Math.round((dayMs(m.end) - dayMs(m.start)) / DAY) + 1;

/** Window of `days` days ending GSC_LAG_DAYS before `now` (used for the baseline before an edit). */
export function baselineWindow(now: number, days = DEFAULT_WINDOW_DAYS) {
  const end = now - GSC_LAG_DAYS * DAY;
  return { start: isoDay(end - (days - 1) * DAY), end: isoDay(end) };
}

/** The post-update window: same length as the baseline, starting the day after publication. */
export function afterWindow(publishedAt: string, days: number) {
  const start = dayMs(publishedAt) + DAY;
  return { start: isoDay(start), end: isoDay(start + (days - 1) * DAY) };
}

/** When the post-update window has complete Search Console data. */
export function afterReadyOn(publishedAt: string, days: number): string {
  return isoDay(dayMs(afterWindow(publishedAt, days).end) + GSC_LAG_DAYS * DAY);
}

// ------------------------------------------------------------------ check 1: intent and demand

export function intentStatus(r: IntentRecord | null, gsc: GscAccess): CheckResult {
  if (!r || (!r.primaryQuery.trim() && !r.intent && !r.gap.trim())) {
    if (!gsc.connected) return { status: "not_verified", summary: `No Search Console access${gsc.reason ? ` (${gsc.reason})` : ""}, and no intent recorded yet.` };
    return { status: "pending", summary: "Not reviewed yet: load the post's Search Console queries and record the primary query, intent and gap." };
  }
  const missing = [!r.primaryQuery.trim() && "primary query", !r.intent && "intent", !r.gap.trim() && "gap"].filter(Boolean);
  if (missing.length) return { status: "pending", summary: `Still to record: ${missing.join(", ")}.` };
  const evidence = [r.gscQueries?.length ? `${r.gscQueries.length} Search Console queries` : null, r.demand?.volume.trim() ? `${r.demand.source}: ${r.demand.volume.trim()}` : null, r.serpNote.trim() ? "search results reviewed" : null].filter(Boolean);
  if (!evidence.length) return { status: "not_verified", summary: `“${r.primaryQuery}” (${r.intent}) recorded, but there is no evidence: no Search Console queries, demand figure or search-results note.` };
  return { status: "verified", summary: `“${r.primaryQuery}”, ${r.intent} intent. Evidence: ${evidence.join("; ")}.` };
}

// ------------------------------------------------------------------ check 2: editorial sign-off

export function editorialStatus(r: EditorialRecord | null, hasAiSections: boolean): CheckResult {
  if (!r || !r.reviewer.trim()) return { status: "pending", summary: hasAiSections ? "Waiting for an editor. This post has AI-added sections to check for repetition." : "Waiting for an editor." };
  if (r.result === "changes_requested") return { status: "pending", summary: `${r.reviewer} asked for changes on ${r.reviewDate || "an unrecorded date"}${r.notes.trim() ? `: ${r.notes.trim().replace(/[.\s]+$/, "")}` : ""}.` };
  const todo = [
    !r.reviewDate && "review date",
    !r.answersMainQuestion && "answers the main question",
    !r.factsVerified && "facts and steps checked against sources",
    !r.examplesAccurate && "examples accurate and useful",
    hasAiSections && r.aiSectionsChecked !== true && "AI-added sections checked",
    r.result !== "passed" && "sign-off",
  ].filter(Boolean);
  if (todo.length) return { status: "pending", summary: `${r.reviewer} started the review. Still open: ${todo.join(", ")}.` };
  return { status: "verified", summary: `Passed: ${r.reviewer}, ${r.reviewDate}.${r.sources.trim() ? ` Sources: ${r.sources.trim()}` : ""}` };
}

// ------------------------------------------------------------------ check 3: indexing

export function indexingStatus(r: IndexingRecord | null, gsc: GscAccess, publishedAt: string | null): CheckResult {
  if (!r) {
    if (!gsc.connected) return { status: "not_verified", summary: `No Search Console access${gsc.reason ? ` (${gsc.reason})` : ""}. Check it in Search Console → URL Inspection and record it by hand.` };
    return { status: "pending", summary: "Not inspected yet. Run URL Inspection once the update is live." };
  }
  const canon = r.googleCanonical ? ` Google-selected canonical: ${r.googleCanonical}.` : "";
  const indexed = r.verdict === "PASS" || (/indexed/i.test(r.coverageState) && !/not indexed/i.test(r.coverageState));
  if (publishedAt && r.lastCrawlTime && Date.parse(r.lastCrawlTime) < dayMs(publishedAt)) return { status: "pending", summary: `Google last crawled it on ${r.lastCrawlTime.slice(0, 10)}, before the update (${publishedAt}). Inspect again later.${canon}` };
  if (indexed) return { status: "verified", summary: `${r.coverageState || "Indexed"} (${r.source === "gsc" ? "URL Inspection" : "recorded by hand"}, ${r.checkedAt.slice(0, 10)}).${canon}` };
  return { status: "failed", summary: `${r.coverageState || r.verdict || "Not indexed"} (${r.checkedAt.slice(0, 10)}).${canon}` };
}

// ------------------------------------------------------------------ check 4: performance

export interface QueryChange {
  query: string;
  before: QueryRow | null;
  after: QueryRow | null;
  positionChange: number | null; // positive = moved down (worse)
  ctrChange: number | null;
}

export interface Comparison {
  days: number;
  clicks: [number, number];
  impressions: [number, number];
  ctr: [number, number];
  position: [number, number];
  ctrFell: boolean;
  /** Queries whose position or CTR changed most, worst first (shown before recommending another edit) */
  queryChanges: QueryChange[];
  advice: string;
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

export function compare(before: Metrics, after: Metrics): Comparison {
  const map = new Map<string, QueryChange>();
  for (const q of before.topQueries) map.set(q.query, { query: q.query, before: q, after: null, positionChange: null, ctrChange: null });
  for (const q of after.topQueries) {
    const c = map.get(q.query) ?? { query: q.query, before: null, after: null, positionChange: null, ctrChange: null };
    c.after = q;
    map.set(q.query, c);
  }
  const changes = [...map.values()].map((c) => ({
    ...c,
    positionChange: c.before && c.after ? Math.round((c.after.position - c.before.position) * 10) / 10 : null,
    ctrChange: c.before && c.after ? c.after.ctr - c.before.ctr : null,
  }));
  const weight = (c: QueryChange) => (c.before?.impressions ?? 0) + (c.after?.impressions ?? 0);
  changes.sort((a, b) => (b.positionChange ?? (b.after ? 0 : 99)) - (a.positionChange ?? (a.after ? 0 : 99)) || weight(b) - weight(a));
  const ctrFell = after.impressions > 0 && before.impressions > 0 && after.ctr < before.ctr;
  const worse = changes.filter((c) => (c.positionChange ?? 0) > 0 || (c.ctrChange ?? 0) < 0 || (c.before && !c.after));
  const advice = ctrFell
    ? `CTR fell from ${pct(before.ctr)} to ${pct(after.ctr)}. Before recommending another edit, check the queries below: ${worse.length ? `${worse.length} lost position, CTR or visibility` : "none lost position, so look at new queries with low CTR"}. A lower CTR can come from new, broader queries rather than a worse snippet.`
    : after.clicks >= before.clicks
      ? "Clicks and CTR held or improved after the update."
      : "CTR held, but clicks fell; check whether impressions (demand or rankings) dropped.";
  return {
    days: daysIn(after),
    clicks: [before.clicks, after.clicks],
    impressions: [before.impressions, after.impressions],
    ctr: [before.ctr, after.ctr],
    position: [before.position, after.position],
    ctrFell,
    queryChanges: changes.slice(0, 15),
    advice,
  };
}

export function performanceStatus(r: PerformanceRecord | null, gsc: GscAccess, now: number): CheckResult {
  if (!gsc.connected && !r?.baseline) return { status: "not_verified", summary: `No Search Console access${gsc.reason ? ` (${gsc.reason})` : ""}, so clicks, impressions, CTR and position cannot be measured.` };
  if (!r?.baseline) return { status: "pending", summary: "Record the baseline before editing the post." };
  if (r.baseline.capturedAt && r.publishedAt && Date.parse(r.baseline.capturedAt) > dayMs(r.publishedAt) + DAY && dayMs(r.baseline.end) > dayMs(r.publishedAt))
    return { status: "not_verified", summary: "The baseline was recorded after the update went live, so it is not a clean before-period." };
  if (!r.publishedAt) return { status: "pending", summary: `Baseline recorded (${r.baseline.start} to ${r.baseline.end}). Log the date the update went live.` };
  const days = daysIn(r.baseline);
  const ready = afterReadyOn(r.publishedAt, days);
  if (!r.after) {
    if (now < dayMs(ready)) return { status: "pending", summary: `Waiting for data: an equal ${days}-day window after ${r.publishedAt} is complete on ${ready}.` };
    if (!gsc.connected) return { status: "not_verified", summary: `The after-window is complete, but there is no Search Console access to measure it${gsc.reason ? ` (${gsc.reason})` : ""}.` };
    return { status: "pending", summary: "The after-window is complete. Measure it to compare." };
  }
  const c = compare(r.baseline, r.after);
  const line = `Clicks ${c.clicks[0]} → ${c.clicks[1]}, CTR ${pct(c.ctr[0])} → ${pct(c.ctr[1])}, position ${c.position[0].toFixed(1)} → ${c.position[1].toFixed(1)}.`;
  if (!r.reviewedBy.trim()) return { status: "pending", summary: `${line} Waiting for someone to review the comparison.` };
  return { status: "verified", summary: `${line} Reviewed by ${r.reviewedBy}${r.reviewedAt ? ` on ${r.reviewedAt.slice(0, 10)}` : ""}.` };
}

// ------------------------------------------------------------------ the three tracks

export function seoFixStatus(s: SeoFixState): CheckResult {
  if (!s.audited) return { status: "not_verified", summary: "The blog has not been audited yet." };
  if (s.open > 0) return { status: "pending", summary: `${s.open} AuditPilot issue${s.open === 1 ? "" : "s"} still open${s.waiting ? ` (${s.waiting} with the agents)` : ""}.` };
  return { status: "verified", summary: s.fixed ? `${s.fixed} fix${s.fixed === 1 ? "" : "es"} confirmed by AuditPilot's re-audit; no open issues.` : "No AuditPilot issues on this post." };
}

export interface PostTracks {
  seoFixes: CheckResult;
  intent: CheckResult;
  editorial: CheckResult;
  indexing: CheckResult;
  performance: CheckResult;
}

export function tracksFor(v: PostVerification | null, seo: SeoFixState, gsc: GscAccess, hasAiSections: boolean, now: number): PostTracks {
  return {
    seoFixes: seoFixStatus(seo),
    intent: intentStatus(v?.intent ?? null, gsc),
    editorial: editorialStatus(v?.editorial ?? null, hasAiSections),
    indexing: indexingStatus(v?.indexing ?? null, gsc, v?.performance?.publishedAt ?? null),
    performance: performanceStatus(v?.performance ?? null, gsc, now),
  };
}

/** One CSV row per post URL: result and evidence of every check. */
export function toCsv(rows: Array<{ url: string; title: string; tracks: PostTracks; v: PostVerification | null }>): string {
  const cell = (x: unknown) => {
    const s = x == null ? "" : String(x);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = ["URL", "Title", "SEO fixes", "SEO fixes evidence", "Intent and demand", "Primary query", "Intent", "Gap", "Demand", "Editorial review", "Reviewer", "Review date", "Indexing", "Coverage", "Google canonical", "Search performance", "Published", "Baseline", "After", "Performance evidence"];
  const lines = rows.map(({ url, title, tracks: t, v }) => {
    const b = v?.performance?.baseline;
    const a = v?.performance?.after;
    const m = (x: Metrics | null | undefined) => (x ? `${x.start}..${x.end}: ${x.clicks} clicks, ${x.impressions} impr., CTR ${pct(x.ctr)}, pos ${x.position.toFixed(1)}` : "");
    return [
      url, title,
      STATUS_LABEL[t.seoFixes.status], t.seoFixes.summary,
      STATUS_LABEL[t.intent.status], v?.intent?.primaryQuery, v?.intent?.intent, v?.intent?.gap, v?.intent?.demand ? `${v.intent.demand.source}: ${v.intent.demand.volume}` : "",
      STATUS_LABEL[t.editorial.status], v?.editorial?.reviewer, v?.editorial?.reviewDate,
      STATUS_LABEL[t.indexing.status], v?.indexing?.coverageState, v?.indexing?.googleCanonical,
      STATUS_LABEL[t.performance.status], v?.performance?.publishedAt, m(b), m(a), t.performance.summary,
    ].map(cell).join(",");
  });
  return [head.join(","), ...lines].join("\n") + "\n";
}

// ------------------------------------------------------------------ automatic checks (pure)

export const AUTO_REVIEWER = "AuditPilot (automatic)";

const STOP = new Set("a an and are as at be by can do for from how i in is it its of on or our the this to vs what when where which who why will with you your".split(" "));
export const keyTerms = (q: string) => q.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !STOP.has(w));

/** Rough intent from the words of a query, used when Semrush has no intent for it. */
export function classifyIntent(q: string): Intent {
  const s = ` ${q.toLowerCase()} `;
  if (/ (buy|price|prices|pricing|cost|costs|hire|quote|order|discount|coupon|cheap|for sale|near me|services?|company|agency) /.test(s)) return "transactional";
  if (/ (best|top|vs|versus|review|reviews|compare|comparison|alternatives?) /.test(s)) return "commercial";
  if (/ (login|log in|sign in|website|official|contact|careers) /.test(s)) return "navigational";
  return "informational";
}

/** Visible text of WordPress content (blocks and tags removed). */
export function plainText(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/(p|h[1-6]|li|div|tr|blockquote)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#8217;|&rsquo;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*/g, "\n")
    .trim();
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
const shingles = (s: string) => {
  const w = norm(s).split(" ");
  const out = new Set<string>();
  for (let i = 0; i + 5 <= w.length; i++) out.add(w.slice(i, i + 5).join(" "));
  return out;
};

/** Searches the post ranks badly for, or does not cover in its text. */
export function findGaps(queries: QueryRow[], text: string): string[] {
  const t = ` ${norm(text)} `;
  const totalImpr = queries.reduce((n, q) => n + q.impressions, 0);
  const min = Math.max(5, totalImpr * 0.02);
  const gaps: string[] = [];
  const low = queries.filter((q) => q.impressions >= min && q.position > 10).slice(0, 5);
  if (low.length) gaps.push(`Ranks on page 2 or lower for: ${low.map((q) => `“${q.query}” (position ${q.position.toFixed(0)})`).join(", ")}.`);
  const missing = queries
    .filter((q) => q.impressions >= min)
    .filter((q) => {
      const terms = keyTerms(q.query);
      return terms.length > 0 && terms.filter((w) => t.includes(` ${w}`)).length / terms.length < 0.6;
    })
    .slice(0, 5);
  if (missing.length) gaps.push(`Not covered in the text: ${missing.map((q) => `“${q.query}”`).join(", ")}.`);
  return gaps;
}

/** Automatic editorial review of one post. The link check result comes from the server. */
export function editorialChecks(input: { title: string; html: string; primaryQuery: string; links: { checked: number; broken: string[] } }): EditorialCheck[] {
  const text = plainText(input.html);
  const words = text.split(/\s+/).filter(Boolean);
  const terms = keyTerms(input.primaryQuery);
  const opening = ` ${norm(`${input.title} ${words.slice(0, 150).join(" ")}`)} `;
  const found = terms.filter((w) => opening.includes(` ${w}`));
  const headings = [...input.html.matchAll(/<h[2-4][^>]*>([\s\S]*?)<\/h[2-4]>/gi)].map((m) => norm(m[1].replace(/<[^>]+>/g, "")));
  const dupHeadings = headings.filter((h, i) => h && headings.indexOf(h) !== i);
  const sentences = text.split(/(?<=[.!?])\s+/).map(norm).filter((x) => x.length >= 40);
  const dupSentences = sentences.filter((x, i) => sentences.indexOf(x) !== i);
  const paras = text.split("\n").filter((p) => p.split(" ").length >= 25);
  let nearDup = 0;
  for (let i = 0; i < paras.length; i++)
    for (let j = i + 1; j < paras.length; j++) {
      const a = shingles(paras[i]);
      const b = shingles(paras[j]);
      const inter = [...a].filter((x) => b.has(x)).length;
      if (a.size && b.size && inter / Math.min(a.size, b.size) >= 0.5) nearDup++;
    }
  const exampleCue = /\b(for example|for instance|e\.g\.|such as|example|case study|step \d)\b/i.test(text) || /<(ol|ul|table|pre|code)\b/i.test(input.html);
  const repeated = dupHeadings.length + dupSentences.length + nearDup;
  return [
    {
      key: "answers",
      label: "Answers the main question",
      ok: terms.length === 0 ? true : found.length / terms.length >= 0.6 && headings.length > 0,
      detail: terms.length === 0
        ? "No search phrase to compare with."
        : `${found.length} of ${terms.length} words of “${input.primaryQuery}” appear in the title or opening; ${headings.length} section heading${headings.length === 1 ? "" : "s"}.`,
    },
    { key: "length", label: "Enough depth", ok: words.length >= 300, detail: `${words.length} words.` },
    {
      key: "repetition",
      label: "No repetition (including AI-added sections)",
      ok: repeated === 0,
      detail: repeated === 0 ? "No repeated headings, sentences or paragraphs." : [dupHeadings.length && `${dupHeadings.length} repeated heading${dupHeadings.length === 1 ? "" : "s"}`, dupSentences.length && `${dupSentences.length} repeated sentence${dupSentences.length === 1 ? "" : "s"}`, nearDup && `${nearDup} near-duplicate paragraph pair${nearDup === 1 ? "" : "s"}`].filter(Boolean).join(", ") + ".",
    },
    { key: "examples", label: "Has examples or steps", ok: exampleCue, detail: exampleCue ? "Contains examples, a list, a table or code." : "No example, list, table or code found." },
    {
      key: "sources",
      label: "Linked sources work",
      ok: input.links.broken.length === 0,
      detail: input.links.checked === 0 ? "No outside sources are linked, so facts cannot be traced to a source." : input.links.broken.length ? `Broken: ${input.links.broken.slice(0, 3).join(", ")}${input.links.broken.length > 3 ? "…" : ""}` : `${input.links.checked} outside link${input.links.checked === 1 ? "" : "s"} checked; all work.`,
    },
  ];
}
