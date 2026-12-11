"use client";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { Check as CheckIcon, CheckCircle2, ChevronDown, ChevronRight, CircleDashed, Download, ExternalLink, Loader2, Play, Sparkles, TrendingDown, TrendingUp, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { SectionCard } from "@/components/common/section-card";
import { ErrorState } from "@/components/common/error-state";
import { LoadingSkeleton } from "@/components/common/loading-skeleton";
import { useApi } from "@/hooks/use-api";
import { api, type VerifyPatch, type WpVerifyRow, type WpVerifyView } from "@/lib/api";
import { AUTO_REVIEWER, compare, DEMAND_SOURCES, isoDay, STATUS_LABEL, type CheckResult, type Intent, type Metrics, type VStatus } from "@/lib/blog-verify";
import { cn } from "@/lib/utils";

/* ------------------------------------------------------------ shared bits ------------------------------------------------------------ */

const TONE: Record<VStatus, string> = {
  verified: "bg-success-soft text-success",
  pending: "bg-warning-soft text-warning-ink",
  not_verified: "bg-muted text-muted-foreground",
  failed: "bg-destructive/10 text-destructive",
};
const ICON: Record<VStatus, React.ComponentType<{ className?: string }>> = { verified: CheckCircle2, pending: CircleDashed, not_verified: XCircle, failed: XCircle };
const MEANING: Record<VStatus, string> = {
  verified: "done, with evidence",
  pending: "a review or new data is still due",
  not_verified: "the evidence or access is missing",
  failed: "Google says the page is not indexed",
};

type TrackKey = "seoFixes" | "intent" | "editorial" | "indexing" | "performance";
const CHECKS: Array<{ key: TrackKey; short: string; next: string }> = [
  { key: "seoFixes", short: "SEO fixes", next: "Fix SEO issues" },
  { key: "intent", short: "Topic", next: "Step 1 · Topic" },
  { key: "editorial", short: "Editor", next: "Step 2 · Editor" },
  { key: "indexing", short: "Google", next: "Step 3 · Google" },
  { key: "performance", short: "Traffic", next: "Step 4 · Traffic" },
];

function Pill({ r, className }: { r: CheckResult; className?: string }) {
  const Icon = ICON[r.status];
  return (
    <span title={r.summary} className={cn("inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium", TONE[r.status], className)}>
      <Icon className="size-3" /> {STATUS_LABEL[r.status]}
    </span>
  );
}

/** Buttons instead of a dropdown: readable in light and dark mode, one click to choose. */
function Choice<T extends string>({ value, options, onChange }: { value: T | ""; options: Array<{ value: T; label: string; hint?: string }>; onChange: (v: T) => void }) {
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      {options.map((o) => {
        const on = value === o.value;
        return (
          <button
            key={o.value}
            type="button"
            onClick={() => onChange(o.value)}
            className={cn("flex items-start gap-2 rounded-lg border p-2.5 text-left text-sm transition-colors", on ? "border-primary bg-primary/10" : "hover:bg-muted/50")}
          >
            <span className={cn("mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border", on && "border-primary bg-primary text-primary-foreground")}>{on && <CheckIcon className="size-3" />}</span>
            <span>
              <span className="font-medium">{o.label}</span>
              {o.hint && <span className="block text-xs text-muted-foreground">{o.hint}</span>}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <label className="block space-y-1.5">
      <span className="text-sm font-medium">{label}</span>
      {children}
      {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
    </label>
  );
}

function Tick({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: React.ReactNode }) {
  return (
    <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border p-2.5 text-sm hover:bg-muted/40">
      <Checkbox checked={checked} onCheckedChange={(v) => onChange(v === true)} className="mt-0.5" />
      <span>{children}</span>
    </label>
  );
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

function Numbers({ m, title }: { m: Metrics; title: string }) {
  return (
    <div className="rounded-lg border p-3">
      <p className="text-xs text-muted-foreground">{title} · {m.start} to {m.end}</p>
      <div className="mt-2 grid grid-cols-4 gap-2 text-center">
        {[["Clicks", String(m.clicks)], ["Impressions", String(m.impressions)], ["CTR", pct(m.ctr)], ["Position", m.position ? m.position.toFixed(1) : "—"]].map(([k, v]) => (
          <div key={k}><p className="text-base font-semibold">{v}</p><p className="text-[11px] text-muted-foreground">{k}</p></div>
        ))}
      </div>
      {m.topQueries.length > 0 && <p className="mt-2 text-xs text-muted-foreground">Top searches: {m.topQueries.slice(0, 5).map((q) => q.query).join(", ")}</p>}
    </div>
  );
}

/** One numbered step that opens and closes. */
function Step({ n, title, question, r, open, onToggle, children }: { n: number; title: string; question: string; r: CheckResult; open: boolean; onToggle: () => void; children: React.ReactNode }) {
  const done = r.status === "verified";
  return (
    <div className={cn("rounded-xl border", open && "border-primary/40 shadow-sm")}>
      <button type="button" onClick={onToggle} className="flex w-full items-center gap-3 p-4 text-left">
        <span className={cn("flex size-8 shrink-0 items-center justify-center rounded-full text-sm font-semibold", done ? "bg-success text-white" : "bg-muted text-foreground")}>{done ? <CheckIcon className="size-4" /> : n}</span>
        <span className="min-w-0 flex-1">
          <span className="block font-medium">{title}</span>
          <span className="block text-xs text-muted-foreground">{question}</span>
        </span>
        <Pill r={r} />
        {open ? <ChevronDown className="size-4 shrink-0 text-muted-foreground" /> : <ChevronRight className="size-4 shrink-0 text-muted-foreground" />}
      </button>
      {open && (
        <div className="space-y-4 border-t p-4">
          <p className={cn("rounded-lg p-2.5 text-xs", TONE[r.status])}>{r.summary}</p>
          {children}
        </div>
      )}
    </div>
  );
}

/** Small "done by AuditPilot" label. */
function AutoBadge({ children = "Automatic" }: { children?: React.ReactNode }) {
  return <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary"><Sparkles className="size-3" /> {children}</span>;
}

/** The manual form, folded away: the automatic run normally fills each step. */
function ByHand({ children, openByDefault = false }: { children: React.ReactNode; openByDefault?: boolean }) {
  return (
    <details className="group rounded-lg border" open={openByDefault}>
      <summary className="cursor-pointer select-none p-3 text-sm font-medium text-muted-foreground hover:text-foreground">Change by hand (optional)</summary>
      <div className="space-y-4 border-t p-3">{children}</div>
    </details>
  );
}

const INTENT_LABEL: Record<string, string> = { informational: "Learn something (informational)", commercial: "Compare options (commercial)", transactional: "Buy or sign up (transactional)", navigational: "Find a specific site (navigational)" };
const num = (n: number | null) => (n === null ? "—" : n.toLocaleString());
const when = (iso: string) => new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });

/* ------------------------------------------------------------ the per-post panel ------------------------------------------------------------ */

function PostPanel({ siteId, row, view, onSaved }: { siteId: string; row: WpVerifyRow; view: WpVerifyView; onSaved: () => void }) {
  const rec = row.record;
  const gsc = view.gsc;
  const today = isoDay(Date.now());
  const [busy, setBusy] = useState<string | null>(null);
  const firstOpen = (["intent", "editorial", "indexing", "performance"] as const).findIndex((k) => row.tracks[k].status !== "verified");
  const [open, setOpen] = useState<number>(firstOpen === -1 ? 0 : firstOpen + 1);
  const toggle = (n: number) => setOpen(open === n ? 0 : n);

  const [it, setIt] = useState<{ primaryQuery: string; intent: Intent | ""; serpNote: string; gap: string; demandSource: string; demandVolume: string; by: string }>({
    primaryQuery: rec?.intent?.primaryQuery ?? row.post.focusKeyword ?? "",
    intent: rec?.intent?.intent ?? "",
    serpNote: rec?.intent?.serpNote ?? "",
    gap: rec?.intent?.gap ?? "",
    demandSource: rec?.intent?.demand?.source ?? "",
    demandVolume: rec?.intent?.demand?.volume ?? "",
    by: rec?.intent?.by ?? "",
  });
  const [ed, setEd] = useState({
    reviewer: rec?.editorial?.reviewer ?? "",
    reviewDate: rec?.editorial?.reviewDate || today,
    answersMainQuestion: rec?.editorial?.answersMainQuestion ?? false,
    factsVerified: rec?.editorial?.factsVerified ?? false,
    sources: rec?.editorial?.sources ?? "",
    examplesAccurate: rec?.editorial?.examplesAccurate ?? false,
    aiSectionsChecked: rec?.editorial?.aiSectionsChecked ?? (row.aiSections ? false : null),
    notes: rec?.editorial?.notes ?? "",
  });
  const [ix, setIx] = useState<{ indexed: "yes" | "no" | ""; googleCanonical: string; checkedOn: string }>({
    indexed: rec?.indexing?.source === "manual" ? (/not indexed/i.test(rec.indexing.coverageState) ? "no" : "yes") : "",
    googleCanonical: rec?.indexing?.source === "manual" ? (rec.indexing.googleCanonical ?? "") : "",
    checkedOn: today,
  });
  const [pf, setPf] = useState({ publishedAt: rec?.performance?.publishedAt ?? "", reviewedBy: rec?.performance?.reviewedBy ?? "" });

  const send = async (name: string, body: VerifyPatch, ok: string) => {
    setBusy(name);
    try {
      await api.wpVerifySave(siteId, row.post.id, body);
      toast.success(ok);
      onSaved();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const spin = (name: string) => (busy === name ? <Loader2 className="size-4 animate-spin" /> : null);
  const perf = rec?.performance;
  const cmp = perf?.baseline && perf.after ? compare(perf.baseline, perf.after) : null;
  const noGsc = !gsc.connected;
  const google = `https://www.google.com/search?q=${encodeURIComponent(it.primaryQuery)}`;
  const saveEditorial = (result: "passed" | "changes_requested" | "", msg: string) => send(`ed-${result || "draft"}`, { section: "editorial", ...ed, result }, msg);
  const allTicked = ed.answersMainQuestion && ed.factsVerified && ed.examplesAccurate && ed.aiSectionsChecked !== false;

  return (
    <div className="space-y-3 pb-10">
      <div className="flex items-center gap-2 rounded-lg border p-3 text-sm">
        <Pill r={row.tracks.seoFixes} />
        <span className="text-muted-foreground">SEO fixes (AuditPilot): {row.tracks.seoFixes.summary}</span>
      </div>
      {noGsc && (
        <p className="rounded-lg bg-muted/50 p-3 text-xs text-muted-foreground">
          Google Search Console is not available for this blog ({gsc.reason}), so the Google parts can&apos;t be checked automatically. You can still fill them in by hand.
        </p>
      )}

      {/* 1. Intent and demand */}
      <Step n={1} title="Search intent and demand" question="Does the post match what people search for?" r={row.tracks.intent} open={open === 1} onToggle={() => toggle(1)}>
        {rec?.intent?.auto && (
          <div className="space-y-2 rounded-lg border p-3 text-sm">
            <div className="flex items-center justify-between gap-2"><p className="font-medium">What AuditPilot found</p><AutoBadge /></div>
            <p><b>Main search phrase:</b> {rec.intent.primaryQuery || "—"}</p>
            <p><b>What the reader wants:</b> {rec.intent.intent ? INTENT_LABEL[rec.intent.intent] : "not known yet"}</p>
            {rec.intent.demandAll && rec.intent.demandAll.length > 0 && (
              <table className="w-full text-xs">
                <thead className="text-left text-muted-foreground"><tr><th className="p-1">Source</th><th className="p-1 text-right">Searches / month</th><th className="p-1 text-right">Cost per click</th><th className="p-1 text-right">Competition</th></tr></thead>
                <tbody>{rec.intent.demandAll.map((d) => <tr key={d.source} className="border-t"><td className="p-1">{d.source}</td><td className="p-1 text-right">{num(d.volume)}</td><td className="p-1 text-right">{d.cpc === null ? "—" : `$${d.cpc.toFixed(2)}`}</td><td className="p-1 text-right">{d.competition ?? "—"}</td></tr>)}</tbody>
              </table>
            )}
            {rec.intent.gap && <p><b>What may be missing:</b> {rec.intent.gap}</p>}
            {rec.intent.at && <p className="text-xs text-muted-foreground">Checked {when(rec.intent.at)}</p>}
          </div>
        )}
        <ByHand openByDefault={!rec?.intent}>
        <Field label="Main search phrase" hint={row.post.focusKeyword ? `Yoast focus keyword: ${row.post.focusKeyword}` : "The phrase people type into Google to find this post."}>
          <Input value={it.primaryQuery} placeholder="e.g. devops pipeline best practices" onChange={(e) => setIt({ ...it, primaryQuery: e.target.value })} />
        </Field>
        <div className="flex flex-wrap gap-2">
          {it.primaryQuery.trim() && (
            <Button asChild size="sm" variant="outline">
              <a href={google} target="_blank" rel="noreferrer"><ExternalLink className="size-4" /> Search it on Google</a>
            </Button>
          )}
          {!noGsc && <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => send("queries", { section: "gsc", action: "queries" }, "Loaded the post's searches from Search Console.")}>{spin("queries")} Load searches from Search Console</Button>}
        </div>
        {rec?.intent?.gscQueries && rec.intent.gscQueries.length > 0 && (
          <div className="max-h-40 overflow-auto rounded-lg border text-xs">
            <table className="w-full">
              <thead className="bg-muted/50 text-left"><tr><th className="p-1.5">Search</th><th className="p-1.5 text-right">Clicks</th><th className="p-1.5 text-right">Shown</th><th className="p-1.5 text-right">Position</th></tr></thead>
              <tbody>{rec.intent.gscQueries.map((q) => <tr key={q.query} className="border-t"><td className="p-1.5">{q.query}</td><td className="p-1.5 text-right">{q.clicks}</td><td className="p-1.5 text-right">{q.impressions}</td><td className="p-1.5 text-right">{q.position.toFixed(1)}</td></tr>)}</tbody>
            </table>
          </div>
        )}
        <Field label="What does the reader want?">
          <Choice<Intent>
            value={it.intent}
            onChange={(v) => setIt({ ...it, intent: v })}
            options={[
              { value: "informational", label: "Learn something", hint: "Informational: how-to, guide, explanation" },
              { value: "commercial", label: "Compare options", hint: "Commercial: best X, X vs Y, reviews" },
              { value: "transactional", label: "Buy or sign up", hint: "Transactional: pricing, hire, get a quote" },
              { value: "navigational", label: "Find a specific site", hint: "Navigational: a brand or product name" },
            ]}
          />
        </Field>
        <Field label="What does Google show for this phrase?" hint="Look at the top results: guides, lists, tools, product pages?">
          <Textarea rows={2} value={it.serpNote} placeholder="e.g. Step-by-step guides with checklists" onChange={(e) => setIt({ ...it, serpNote: e.target.value })} />
        </Field>
        <Field label="What is missing from our post?">
          <Textarea rows={2} value={it.gap} placeholder="e.g. No real example and no checklist" onChange={(e) => setIt({ ...it, gap: e.target.value })} />
        </Field>
        <details className="rounded-lg border p-3 text-sm">
          <summary className="cursor-pointer font-medium">Add monthly searches (optional, from Semrush or Keyword Planner)</summary>
          <div className="mt-3 space-y-3">
            <div className="flex flex-wrap gap-2">
              {DEMAND_SOURCES.map((s) => (
                <Button key={s} type="button" size="sm" variant={it.demandSource === s ? "default" : "outline"} onClick={() => setIt({ ...it, demandSource: it.demandSource === s ? "" : s })}>{s}</Button>
              ))}
            </div>
            <Input value={it.demandVolume} disabled={!it.demandSource} placeholder={it.demandSource ? "Monthly searches, e.g. 1,300" : "Choose a source first"} onChange={(e) => setIt({ ...it, demandVolume: e.target.value })} />
          </div>
        </details>
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-40 flex-1"><Field label="Your name"><Input value={it.by} onChange={(e) => setIt({ ...it, by: e.target.value })} /></Field></div>
          <Button
            disabled={busy !== null}
            onClick={() =>
              send("intent", { section: "intent", primaryQuery: it.primaryQuery, intent: it.intent, serpNote: it.serpNote, gap: it.gap, demand: it.demandSource ? { source: it.demandSource as (typeof DEMAND_SOURCES)[number], volume: it.demandVolume, note: "" } : null, by: it.by }, "Saved step 1.")
            }
          >
            {spin("intent")} Save
          </Button>
        </div>
        </ByHand>
      </Step>

      {/* 2. Editorial */}
      <Step n={2} title="Editorial sign-off" question="Has an editor checked and approved the post?" r={row.tracks.editorial} open={open === 2} onToggle={() => toggle(2)}>
        {rec?.editorial?.auto && rec.editorial.reviewer === AUTO_REVIEWER && (
          <div className="space-y-2 rounded-lg border p-3 text-sm">
            <div className="flex items-center justify-between gap-2"><p className="font-medium">Automatic review</p><AutoBadge /></div>
            <ul className="space-y-1.5">
              {rec.editorial.auto.checks.map((c) => (
                <li key={c.key} className="flex items-start gap-2">
                  {c.ok ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" /> : <XCircle className="mt-0.5 size-4 shrink-0 text-warning-ink" />}
                  <span><span className="font-medium">{c.label}</span><span className="block text-xs text-muted-foreground">{c.detail}</span></span>
                </li>
              ))}
            </ul>
            <p className="text-xs text-muted-foreground">Reviewed {rec.editorial.reviewDate}. The app checks structure, repetition, examples and that linked sources open. It cannot judge if every fact is true, so a person can still review below.</p>
          </div>
        )}
        <ByHand openByDefault={!rec?.editorial}>
        <div className="space-y-2">
          <Tick checked={ed.answersMainQuestion} onChange={(v) => setEd({ ...ed, answersMainQuestion: v })}>It answers the main question</Tick>
          <Tick checked={ed.factsVerified} onChange={(v) => setEd({ ...ed, factsVerified: v })}>Facts and technical steps checked against reliable sources</Tick>
          <Tick checked={ed.examplesAccurate} onChange={(v) => setEd({ ...ed, examplesAccurate: v })}>Examples are correct and useful</Tick>
          {row.aiSections && <Tick checked={ed.aiSectionsChecked === true} onChange={(v) => setEd({ ...ed, aiSectionsChecked: v })}>AI-added sections don&apos;t repeat, and each one answers a question or adds an example</Tick>}
        </div>
        <Field label="Sources you checked"><Textarea rows={2} value={ed.sources} placeholder="Links or names, e.g. Google Search Central docs" onChange={(e) => setEd({ ...ed, sources: e.target.value })} /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Editor's name"><Input value={ed.reviewer} onChange={(e) => setEd({ ...ed, reviewer: e.target.value })} /></Field>
          <Field label="Review date"><Input type="date" value={ed.reviewDate} onChange={(e) => setEd({ ...ed, reviewDate: e.target.value })} /></Field>
        </div>
        <Field label="Notes (optional)"><Input value={ed.notes} placeholder="What needs changing, if anything" onChange={(e) => setEd({ ...ed, notes: e.target.value })} /></Field>
        <div className="flex flex-wrap gap-2">
          <Button disabled={busy !== null || !ed.reviewer.trim() || !allTicked} title={!allTicked ? "Tick every box first" : !ed.reviewer.trim() ? "Enter the editor's name" : undefined} onClick={() => saveEditorial("passed", "Approved.")}>{spin("ed-passed") ?? <CheckCircle2 className="size-4" />} Approve</Button>
          <Button variant="outline" disabled={busy !== null || !ed.reviewer.trim()} onClick={() => saveEditorial("changes_requested", "Saved: changes requested.")}>{spin("ed-changes_requested")} Needs changes</Button>
          <Button variant="ghost" disabled={busy !== null} onClick={() => saveEditorial("", "Saved for later.")}>{spin("ed-draft")} Save for later</Button>
        </div>
        {(!ed.reviewer.trim() || !allTicked) && <p className="text-xs text-muted-foreground">To approve, tick every box and enter the editor&apos;s name.</p>}
        </ByHand>
      </Step>

      {/* 3. Indexing */}
      <Step n={3} title="Google indexing" question="Is the updated page on Google?" r={row.tracks.indexing} open={open === 3} onToggle={() => toggle(3)}>
        <p className="text-xs text-muted-foreground">This is Google&apos;s own view, separate from AuditPilot&apos;s re-audit. Check it after the update is live.</p>
        {rec?.indexing && (
          <div className="rounded-lg border p-3 text-sm">
            <p><b>Status:</b> {rec.indexing.coverageState || rec.indexing.verdict || "—"}</p>
            <p className="break-all"><b>Google-selected canonical:</b> {rec.indexing.googleCanonical ?? "not recorded"}</p>
            {rec.indexing.lastCrawlTime && <p><b>Last crawled:</b> {rec.indexing.lastCrawlTime.slice(0, 10)}</p>}
            <p className="flex items-center gap-2 text-xs text-muted-foreground">{rec.indexing.source === "gsc" ? <><AutoBadge>Google URL Inspection</AutoBadge> checked</> : "Recorded by hand"} on {rec.indexing.checkedAt.slice(0, 10)}</p>
          </div>
        )}
        {!noGsc ? (
          <Button variant="outline" size="sm" disabled={busy !== null} onClick={() => send("inspect", { section: "gsc", action: "inspect" }, "Checked with Google.")}>{spin("inspect")} Check with Google again now</Button>
        ) : (
          <ByHand openByDefault={!rec?.indexing}>
            <ol className="list-decimal space-y-1 pl-5 text-sm">
              <li>Open <a className="underline" href="https://search.google.com/search-console" target="_blank" rel="noreferrer">Search Console</a> and paste the post&apos;s URL in the search bar at the top.</li>
              <li>Read what it says, then record it here.</li>
            </ol>
            <Field label="What does Search Console say?">
              <Choice<"yes" | "no"> value={ix.indexed} onChange={(v) => setIx({ ...ix, indexed: v })} options={[{ value: "yes", label: "URL is on Google", hint: "Indexed" }, { value: "no", label: "URL is not on Google", hint: "Not indexed" }]} />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Google-selected canonical (optional)" hint="Under 'Page indexing' in the inspection result."><Input value={ix.googleCanonical} placeholder={row.post.link} onChange={(e) => setIx({ ...ix, googleCanonical: e.target.value })} /></Field>
              <Field label="Checked on"><Input type="date" value={ix.checkedOn} onChange={(e) => setIx({ ...ix, checkedOn: e.target.value })} /></Field>
            </div>
            <Button disabled={busy !== null || !ix.indexed} onClick={() => send("indexing", { section: "indexing", coverageState: ix.indexed === "yes" ? "Submitted and indexed" : "Not indexed", googleCanonical: ix.googleCanonical, checkedOn: ix.checkedOn }, "Saved step 3.")}>{spin("indexing")} Save</Button>
          </ByHand>
        )}
      </Step>

      {/* 4. Performance */}
      <Step n={4} title="Performance after the update" question="Did clicks and CTR improve after the update?" r={row.tracks.performance} open={open === 4} onToggle={() => toggle(4)}>
        <ol className="space-y-4">
          <li className="space-y-2">
            <p className="text-sm font-medium">a. Numbers before the edit</p>
            {perf?.baseline ? <Numbers m={perf.baseline} title="Before" /> : noGsc ? (
              <p className="text-xs text-muted-foreground">Needs Search Console. When it is connected, this is saved automatically before the agents edit the post.</p>
            ) : (
              <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => send("baseline", { section: "gsc", action: "baseline" }, "Saved the 'before' numbers.")}>{spin("baseline")} Save the last 28 days now</Button>
            )}
          </li>
          <li className="space-y-2">
            <p className="text-sm font-medium">b. Date the update went live</p>
            <div className="flex gap-2">
              <Input type="date" className="max-w-48" value={pf.publishedAt} onChange={(e) => setPf({ ...pf, publishedAt: e.target.value })} />
              <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => send("published", { section: "performance", publishedAt: pf.publishedAt || null }, "Saved the date.")}>{spin("published")} Save date</Button>
            </div>
            {perf?.publishedFrom && perf.publishedFrom !== "manual" && perf.publishedAt && (
              <p className="flex items-center gap-2 text-xs text-muted-foreground"><AutoBadge /> Taken from {perf.publishedFrom === "agents" ? "the date the agents' fix went live" : "the post's last change in WordPress"}.</p>
            )}
            {row.post.modified && <p className="text-xs text-muted-foreground">Last changed in WordPress on {row.post.modified.slice(0, 10)}.</p>}
          </li>
          <li className="space-y-2">
            <p className="text-sm font-medium">c. Numbers after the update</p>
            {perf?.after ? <Numbers m={perf.after} title="After" /> : row.afterReadyOn ? (
              row.afterReadyOn > today ? <p className="text-xs text-muted-foreground">Ready on {row.afterReadyOn}, once Google has the same number of days after the update.</p>
              : noGsc ? <p className="text-xs text-muted-foreground">Ready, but it needs Search Console to measure.</p>
              : <Button size="sm" disabled={busy !== null} onClick={() => send("measure", { section: "gsc", action: "measure" }, "Measured the 'after' numbers.")}>{spin("measure")} Measure now</Button>
            ) : <p className="text-xs text-muted-foreground">Available after a and b are done.</p>}
          </li>
        </ol>
        {cmp && (
          <div className="space-y-2 rounded-lg border p-3 text-sm">
            <p className={cn("flex items-start gap-2 font-medium", cmp.ctrFell ? "text-warning-ink" : "text-success")}>{cmp.ctrFell ? <TrendingDown className="mt-0.5 size-4 shrink-0" /> : <TrendingUp className="mt-0.5 size-4 shrink-0" />} {cmp.advice}</p>
            <table className="w-full text-xs">
              <thead className="text-left text-muted-foreground"><tr><th className="p-1">Search</th><th className="p-1 text-right">Position</th><th className="p-1 text-right">CTR</th></tr></thead>
              <tbody>
                {cmp.queryChanges.map((q) => (
                  <tr key={q.query} className="border-t">
                    <td className="p-1">{q.query}</td>
                    <td className="p-1 text-right">{q.before ? q.before.position.toFixed(1) : "new"} → {q.after ? q.after.position.toFixed(1) : "gone"}</td>
                    <td className="p-1 text-right">{q.before ? pct(q.before.ctr) : "—"} → {q.after ? pct(q.after.ctr) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {perf?.reviewedBy === AUTO_REVIEWER && <p className="flex items-center gap-2 text-xs text-muted-foreground"><AutoBadge /> Reviewed automatically on {perf.reviewedAt?.slice(0, 10)}.</p>}
            <div className="flex flex-wrap items-end gap-2 pt-2">
              <div className="min-w-40 flex-1"><Field label="Reviewed by"><Input value={pf.reviewedBy} onChange={(e) => setPf({ ...pf, reviewedBy: e.target.value })} /></Field></div>
              <Button disabled={busy !== null || !pf.reviewedBy.trim()} onClick={() => send("reviewed", { section: "performance", reviewedBy: pf.reviewedBy }, "Marked as reviewed.")}>{spin("reviewed")} Mark reviewed</Button>
            </div>
          </div>
        )}
      </Step>
    </div>
  );
}

/* ------------------------------------------------------------ automatic run status ------------------------------------------------------------ */

function AutoRunBar({ last, running, starting, onRun }: { last: WpVerifyView["auto"]["last"]; running: boolean; starting: boolean; onRun: () => void }) {
  const src = last?.sources;
  const sources = src ? [["Search Console", src.searchConsole], ["Semrush", src.semrush], ["Keyword Planner", src.keywordPlanner]] as const : null;
  const missing = sources?.filter(([, on]) => !on).map(([n]) => n) ?? [];
  return (
    <div className="mb-4 space-y-2 rounded-xl border p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="flex items-center gap-2 font-medium"><Sparkles className="size-4 text-primary" /> Automatic checks</p>
          <p className="text-sm text-muted-foreground">
            {running ? "Running now…" : last?.finishedAt ? `Last run ${when(last.finishedAt)} · ${last.posts} posts checked` : "Not run yet. They run by themselves after every audit."}
          </p>
        </div>
        <Button size="sm" disabled={running || starting} onClick={onRun}>
          {running || starting ? <Loader2 className="size-4 animate-spin" /> : <Play className="size-4" />} {running ? "Running…" : "Run automatic checks now"}
        </Button>
      </div>
      {sources && (
        <div className="flex flex-wrap gap-1.5 text-xs">
          {sources.map(([name, on]) => (
            <span key={name} className={cn("inline-flex items-center gap-1 rounded-md px-1.5 py-0.5", on ? "bg-success-soft text-success" : "bg-muted text-muted-foreground")}>
              {on ? <CheckCircle2 className="size-3" /> : <XCircle className="size-3" />} {name}
            </span>
          ))}
        </div>
      )}
      {missing.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Not connected: {missing.join(", ")}. <Link href="/settings#integrations" className="underline">Connect in Settings → Keyword data</Link> to fill in more checks automatically.
        </p>
      )}
      {last && last.problems.length > 0 && (
        <details className="text-xs">
          <summary className="cursor-pointer text-warning-ink">{last.problems.length} problem{last.problems.length === 1 ? "" : "s"} during the last run</summary>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted-foreground">{last.problems.slice(0, 20).map((p, i) => <li key={i}>{p}</li>)}</ul>
        </details>
      )}
    </div>
  );
}

/* ------------------------------------------------------------ the tab ------------------------------------------------------------ */

const nextStep = (r: WpVerifyRow) => CHECKS.find((c) => r.tracks[c.key].status !== "verified")?.next ?? null;

export function BlogVerification({ siteId }: { siteId: string }) {
  const { data, error, loading, reload } = useApi(() => api.wpVerify(siteId), [siteId]);
  const [open, setOpen] = useState<number | null>(null);
  const [onlyOpen, setOnlyOpen] = useState(false);
  const [starting, setStarting] = useState(false);
  const running = data?.auto.running ?? false;
  // While an automatic run is going, refresh every few seconds so results appear as they come in.
  useEffect(() => {
    if (!running) return;
    const t = setInterval(reload, 4000);
    return () => clearInterval(t);
  }, [running, reload]);
  const runNow = async () => {
    setStarting(true);
    try {
      await api.wpVerifyRun(siteId);
      toast.success("Automatic checks started. Results appear here as they finish.");
      reload();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setStarting(false);
    }
  };
  const done = useMemo(() => {
    const rows = data?.rows ?? [];
    const n = (k: TrackKey) => rows.filter((r) => r.tracks[k].status === "verified").length;
    return [
      { label: "SEO fixes verified", value: n("seoFixes") },
      { label: "Editorial review passed", value: n("editorial") },
      { label: "Search performance reviewed", value: n("performance") },
    ];
  }, [data]);

  if (loading && !data) return <LoadingSkeleton variant="table" />;
  if (error) return <ErrorState title="Could not load verification" error={error} onRetry={reload} />;
  if (!data) return null;
  const row = data.rows.find((r) => r.post.id === open) ?? null;
  const total = data.rows.length;
  const rows = onlyOpen ? data.rows.filter((r) => nextStep(r) !== null) : data.rows;

  return (
    <SectionCard
      title="Verification"
      description="After a post is fixed, four more checks confirm it is right for readers and for Google. AuditPilot runs them automatically after every audit. Click a post to see the details."
      actions={<Button asChild size="sm" variant="outline"><a href={`/api/wordpress/sites/${encodeURIComponent(siteId)}/verify/export`}><Download className="size-4" /> Download CSV</a></Button>}
    >
      <AutoRunBar last={data.auto.last} running={running} starting={starting} onRun={runNow} />

      {data.needsAudit && <p className="mb-4 rounded-lg bg-warning-soft p-3 text-sm text-warning-ink">Click <b>Audit now</b> at the top of the page to list this blog&apos;s posts here.</p>}

      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        {done.map((d) => (
          <div key={d.label} className="rounded-xl border p-4">
            <p className="text-2xl font-semibold">{d.value}<span className="text-base font-normal text-muted-foreground"> / {total}</span></p>
            <p className="text-sm text-muted-foreground">{d.label}</p>
          </div>
        ))}
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted-foreground">
        {(["verified", "pending", "not_verified"] as VStatus[]).map((s) => (
          <span key={s} className="flex items-center gap-1.5"><Pill r={{ status: s, summary: MEANING[s] }} /> {MEANING[s]}</span>
        ))}
      </div>

      {!data.gsc.connected && (
        <p className="mb-4 rounded-lg bg-muted/50 p-3 text-xs text-muted-foreground">
          Google Search Console is not available for this blog ({data.gsc.reason}), so Google data shows as Not verified.{" "}
          <Link href="/settings#integrations" className="underline">Connect it in Settings → Keyword data</Link>
        </p>
      )}

      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium">{rows.length} {onlyOpen ? "posts with work left" : "posts"}</p>
        <Button size="sm" variant="ghost" onClick={() => setOnlyOpen(!onlyOpen)}>{onlyOpen ? "Show all posts" : "Show only posts with work left"}</Button>
      </div>

      <ul className="divide-y rounded-xl border">
        {rows.map((r) => {
          const next = nextStep(r);
          return (
            <li key={r.post.id}>
              <button type="button" onClick={() => setOpen(r.post.id)} className="flex w-full flex-col gap-3 p-4 text-left hover:bg-muted/30 md:flex-row md:items-center">
                <span className="min-w-0 md:w-[34%]">
                  <span className="block truncate font-medium">{r.post.title}</span>
                  <span className="block truncate text-xs text-muted-foreground">{r.post.link}</span>
                </span>
                <span className="flex flex-wrap gap-1.5 md:flex-1">
                  {CHECKS.map((c) => {
                    const t = r.tracks[c.key];
                    const Icon = ICON[t.status];
                    return (
                      <span key={c.key} title={`${c.short}: ${STATUS_LABEL[t.status]}. ${t.summary}`} className={cn("inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs", TONE[t.status])}>
                        <Icon className="size-3" /> {c.short}
                      </span>
                    );
                  })}
                </span>
                <span className="flex items-center gap-2 text-sm md:w-[20%] md:justify-end">
                  <span className={cn(next ? "text-foreground" : "text-success")}>{next ? `Next: ${next}` : "All checks done"}</span>
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                </span>
              </button>
            </li>
          );
        })}
      </ul>

      <Sheet open={row !== null} onOpenChange={(v) => !v && setOpen(null)}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-xl">
          {row && (
            <>
              <SheetHeader>
                <SheetTitle>{row.post.title}</SheetTitle>
                <SheetDescription>
                  <a href={row.post.link} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline">Open the post <ExternalLink className="size-3" /></a> · {row.post.words} words
                </SheetDescription>
              </SheetHeader>
              <div className="px-4">
                <PostPanel key={`${row.post.id}-${row.record?.updatedAt ?? ""}`} siteId={siteId} row={row} view={data} onSaved={reload} />
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>
    </SectionCard>
  );
}
