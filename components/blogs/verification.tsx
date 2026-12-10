"use client";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { CheckCircle2, CircleDashed, Download, ExternalLink, FileSearch, Loader2, PenLine, Search, ShieldCheck, TrendingDown, TrendingUp, XCircle } from "lucide-react";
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
import { compare, DEMAND_SOURCES, INTENTS, isoDay, STATUS_LABEL, type CheckResult, type Metrics, type VStatus } from "@/lib/blog-verify";
import { cn } from "@/lib/utils";

const TONE: Record<VStatus, string> = {
  verified: "bg-success-soft text-success",
  pending: "bg-warning-soft text-warning-ink",
  not_verified: "bg-muted text-muted-foreground",
  failed: "bg-destructive/10 text-destructive",
};
const ICON: Record<VStatus, React.ComponentType<{ className?: string }>> = { verified: CheckCircle2, pending: CircleDashed, not_verified: XCircle, failed: XCircle };

const TRACKS = [
  { key: "seoFixes", label: "SEO fixes verified", passed: "Verified" },
  { key: "editorial", label: "Editorial review passed", passed: "Passed" },
  { key: "performance", label: "Search performance reviewed", passed: "Reviewed" },
] as const;

function Pill({ r, passed, className }: { r: CheckResult; passed?: string; className?: string }) {
  const Icon = ICON[r.status];
  return (
    <span title={r.summary} className={cn("inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium", TONE[r.status], className)}>
      <Icon className="size-3" /> {r.status === "verified" && passed ? passed : STATUS_LABEL[r.status]}
    </span>
  );
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const select = "h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm shadow-xs";

function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <label className="block space-y-1">
      <span className="text-xs font-medium">{label}</span>
      {children}
      {hint && <span className="block text-[11px] text-muted-foreground">{hint}</span>}
    </label>
  );
}

function Check({ checked, onChange, children, disabled }: { checked: boolean; onChange: (v: boolean) => void; children: React.ReactNode; disabled?: boolean }) {
  return (
    <label className={cn("flex items-start gap-2 text-sm", disabled && "opacity-50")}>
      <Checkbox checked={checked} disabled={disabled} onCheckedChange={(v) => onChange(v === true)} className="mt-0.5" />
      <span>{children}</span>
    </label>
  );
}

function MetricsTable({ m, title }: { m: Metrics; title: string }) {
  return (
    <div className="rounded-lg border p-3 text-sm">
      <p className="font-medium">{title} <span className="font-normal text-muted-foreground">{m.start} to {m.end}</span></p>
      <p className="mt-1 text-muted-foreground">{m.clicks} clicks · {m.impressions} impressions · CTR {pct(m.ctr)} · position {m.position ? m.position.toFixed(1) : "—"}</p>
      {m.topQueries.length > 0 && <p className="mt-1 text-xs text-muted-foreground">Top queries: {m.topQueries.slice(0, 5).map((q) => q.query).join(", ")}</p>}
    </div>
  );
}

/* ------------------------------------------------------------ the per-post panel ------------------------------------------------------------ */

function PostPanel({ siteId, row, view, onSaved }: { siteId: string; row: WpVerifyRow; view: WpVerifyView; onSaved: () => void }) {
  const rec = row.record;
  const gsc = view.gsc;
  const today = isoDay(Date.now());
  const [busy, setBusy] = useState<string | null>(null);

  const [it, setIt] = useState<{ primaryQuery: string; intent: string; serpNote: string; gap: string; demandSource: string; demandVolume: string; demandNote: string; by: string }>({
    primaryQuery: rec?.intent?.primaryQuery ?? row.post.focusKeyword ?? "",
    intent: rec?.intent?.intent ?? "",
    serpNote: rec?.intent?.serpNote ?? "",
    gap: rec?.intent?.gap ?? "",
    demandSource: rec?.intent?.demand?.source ?? "",
    demandVolume: rec?.intent?.demand?.volume ?? "",
    demandNote: rec?.intent?.demand?.note ?? "",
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
    result: rec?.editorial?.result ?? "",
    notes: rec?.editorial?.notes ?? "",
  });
  const [ix, setIx] = useState({ coverageState: rec?.indexing?.source === "manual" ? rec.indexing.coverageState : "", googleCanonical: rec?.indexing?.source === "manual" ? (rec.indexing.googleCanonical ?? "") : "", checkedOn: today });
  const [pf, setPf] = useState({ publishedAt: rec?.performance?.publishedAt ?? "", reviewedBy: rec?.performance?.reviewedBy ?? "", notes: rec?.performance?.notes ?? "" });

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

  return (
    <div className="space-y-6 pb-10">
      <div className="flex flex-wrap gap-2">
        {TRACKS.map((t) => (
          <span key={t.key} className="flex items-center gap-1.5 text-xs"><span className="text-muted-foreground">{t.label}:</span> <Pill r={row.tracks[t.key]} passed={t.passed} /></span>
        ))}
      </div>
      <p className="rounded-lg border bg-muted/30 p-3 text-xs text-muted-foreground"><b className="text-foreground">SEO fixes:</b> {row.tracks.seoFixes.summary}</p>
      {noGsc && <p className="rounded-lg border border-warning/30 bg-warning-soft/40 p-3 text-xs text-warning-ink">Search Console is not available for this blog: {gsc.reason}. The Search Console steps are off; record results by hand from Search Console, or leave them as Not verified.</p>}

      {/* 1. Intent and demand */}
      <section className="space-y-3">
        <header className="flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-sm font-semibold"><Search className="size-4" /> 1. Search intent and keyword demand</h3>
          <Pill r={row.tracks.intent} />
        </header>
        <p className="text-xs text-muted-foreground">{row.tracks.intent.summary}</p>
        <Button size="sm" variant="outline" disabled={noGsc || busy !== null} onClick={() => send("queries", { section: "gsc", action: "queries" }, "Loaded the post's Search Console queries.")}>{spin("queries")} Load Search Console queries</Button>
        {rec?.intent?.gscQueries && (
          <div className="max-h-48 overflow-auto rounded-lg border text-xs">
            <table className="w-full">
              <thead className="bg-muted/50 text-left"><tr><th className="p-1.5">Query</th><th className="p-1.5 text-right">Clicks</th><th className="p-1.5 text-right">Impr.</th><th className="p-1.5 text-right">CTR</th><th className="p-1.5 text-right">Pos.</th></tr></thead>
              <tbody>
                {rec.intent.gscQueries.length === 0 && <tr><td colSpan={5} className="p-2 text-muted-foreground">No queries in the last 28 days.</td></tr>}
                {rec.intent.gscQueries.map((q) => <tr key={q.query} className="border-t"><td className="p-1.5">{q.query}</td><td className="p-1.5 text-right">{q.clicks}</td><td className="p-1.5 text-right">{q.impressions}</td><td className="p-1.5 text-right">{pct(q.ctr)}</td><td className="p-1.5 text-right">{q.position.toFixed(1)}</td></tr>)}
              </tbody>
            </table>
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Primary query" hint={row.post.focusKeyword ? `Yoast focus keyword: ${row.post.focusKeyword}` : undefined}><Input value={it.primaryQuery} onChange={(e) => setIt({ ...it, primaryQuery: e.target.value })} /></Field>
          <Field label="Reader's intent">
            <select className={select} value={it.intent} onChange={(e) => setIt({ ...it, intent: e.target.value })}>
              <option value="">Choose…</option>
              {INTENTS.map((x) => <option key={x} value={x}>{x[0].toUpperCase() + x.slice(1)}</option>)}
            </select>
          </Field>
        </div>
        <Field label="What the search results show readers expect" hint="Search the primary query in Google: what type of answer ranks (guide, list, tool, product page)?"><Textarea rows={2} value={it.serpNote} onChange={(e) => setIt({ ...it, serpNote: e.target.value })} /></Field>
        <Field label="Gap the update should address"><Textarea rows={2} value={it.gap} onChange={(e) => setIt({ ...it, gap: e.target.value })} /></Field>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Demand source">
            <select className={select} value={it.demandSource} onChange={(e) => setIt({ ...it, demandSource: e.target.value })}>
              <option value="">Not available</option>
              {DEMAND_SOURCES.map((x) => <option key={x} value={x}>{x}</option>)}
            </select>
          </Field>
          <Field label="Monthly searches"><Input value={it.demandVolume} disabled={!it.demandSource} placeholder="e.g. 1,300" onChange={(e) => setIt({ ...it, demandVolume: e.target.value })} /></Field>
          <Field label="Recorded by"><Input value={it.by} onChange={(e) => setIt({ ...it, by: e.target.value })} /></Field>
        </div>
        <Button size="sm" disabled={busy !== null} onClick={() => send("intent", { section: "intent", primaryQuery: it.primaryQuery, intent: it.intent, serpNote: it.serpNote, gap: it.gap, demand: it.demandSource ? { source: it.demandSource, volume: it.demandVolume, note: it.demandNote } : null, by: it.by }, "Saved search intent.")}>{spin("intent")} Save intent</Button>
      </section>

      {/* 2. Editorial */}
      <section className="space-y-3 border-t pt-5">
        <header className="flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-sm font-semibold"><PenLine className="size-4" /> 2. Editorial sign-off</h3>
          <Pill r={row.tracks.editorial} passed="Passed" />
        </header>
        <p className="text-xs text-muted-foreground">{row.tracks.editorial.summary}</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Reviewer"><Input value={ed.reviewer} onChange={(e) => setEd({ ...ed, reviewer: e.target.value })} /></Field>
          <Field label="Review date"><Input type="date" value={ed.reviewDate} onChange={(e) => setEd({ ...ed, reviewDate: e.target.value })} /></Field>
        </div>
        <div className="space-y-2">
          <Check checked={ed.answersMainQuestion} onChange={(v) => setEd({ ...ed, answersMainQuestion: v })}>The post answers the main question</Check>
          <Check checked={ed.factsVerified} onChange={(v) => setEd({ ...ed, factsVerified: v })}>Key facts and technical steps checked against reliable sources</Check>
          <Check checked={ed.examplesAccurate} onChange={(v) => setEd({ ...ed, examplesAccurate: v })}>Examples are accurate and useful</Check>
          {row.aiSections ? (
            <Check checked={ed.aiSectionsChecked === true} onChange={(v) => setEd({ ...ed, aiSectionsChecked: v })}>AI-added sections checked: no repetition, each answers a question or adds a useful example</Check>
          ) : (
            <p className="text-xs text-muted-foreground">No AI-added sections on this post.</p>
          )}
        </div>
        <Field label="Sources checked"><Textarea rows={2} value={ed.sources} placeholder="Links or names of the sources used to verify facts" onChange={(e) => setEd({ ...ed, sources: e.target.value })} /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Result">
            <select className={select} value={ed.result} onChange={(e) => setEd({ ...ed, result: e.target.value as typeof ed.result })}>
              <option value="">In review</option>
              <option value="passed">Passed</option>
              <option value="changes_requested">Changes requested</option>
            </select>
          </Field>
          <Field label="Notes"><Input value={ed.notes} onChange={(e) => setEd({ ...ed, notes: e.target.value })} /></Field>
        </div>
        <Button size="sm" disabled={busy !== null} onClick={() => send("editorial", { section: "editorial", ...ed }, "Saved the editorial review.")}>{spin("editorial")} Save review</Button>
      </section>

      {/* 3. Indexing */}
      <section className="space-y-3 border-t pt-5">
        <header className="flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-sm font-semibold"><FileSearch className="size-4" /> 3. Google indexing</h3>
          <Pill r={row.tracks.indexing} />
        </header>
        <p className="text-xs text-muted-foreground">{row.tracks.indexing.summary} This is Google&apos;s view of the URL; AuditPilot&apos;s re-audit (SEO fixes) only confirms its own checks passed.</p>
        {rec?.indexing && (
          <div className="rounded-lg border p-3 text-xs">
            <p><b>Coverage:</b> {rec.indexing.coverageState || "—"} {rec.indexing.verdict && `(${rec.indexing.verdict})`}</p>
            <p><b>Google-selected canonical:</b> {rec.indexing.googleCanonical ?? "not available"}</p>
            {rec.indexing.userCanonical && <p><b>Declared canonical:</b> {rec.indexing.userCanonical}</p>}
            {rec.indexing.lastCrawlTime && <p><b>Last crawl:</b> {rec.indexing.lastCrawlTime.slice(0, 10)}</p>}
            <p className="text-muted-foreground">{rec.indexing.source === "gsc" ? "URL Inspection" : "Recorded by hand"}, {rec.indexing.checkedAt.slice(0, 10)}{rec.indexing.link && <> · <a className="underline" href={rec.indexing.link} target="_blank" rel="noreferrer">open in Search Console</a></>}</p>
          </div>
        )}
        <Button size="sm" variant="outline" disabled={noGsc || busy !== null} onClick={() => send("inspect", { section: "gsc", action: "inspect" }, "URL Inspection recorded.")}>{spin("inspect")} Run URL Inspection</Button>
        <details className="text-sm">
          <summary className="cursor-pointer text-xs text-muted-foreground">Record it by hand (from Search Console → URL Inspection)</summary>
          <div className="mt-3 grid gap-3 sm:grid-cols-3">
            <Field label="Coverage state"><Input value={ix.coverageState} placeholder="Submitted and indexed" onChange={(e) => setIx({ ...ix, coverageState: e.target.value })} /></Field>
            <Field label="Google-selected canonical"><Input value={ix.googleCanonical} onChange={(e) => setIx({ ...ix, googleCanonical: e.target.value })} /></Field>
            <Field label="Checked on"><Input type="date" value={ix.checkedOn} onChange={(e) => setIx({ ...ix, checkedOn: e.target.value })} /></Field>
          </div>
          <Button size="sm" className="mt-3" disabled={busy !== null || !ix.coverageState.trim()} onClick={() => send("indexing", { section: "indexing", ...ix }, "Saved the indexing result.")}>{spin("indexing")} Save indexing result</Button>
        </details>
      </section>

      {/* 4. Performance */}
      <section className="space-y-3 border-t pt-5">
        <header className="flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-sm font-semibold"><TrendingUp className="size-4" /> 4. Performance after the update</h3>
          <Pill r={row.tracks.performance} passed="Reviewed" />
        </header>
        <p className="text-xs text-muted-foreground">{row.tracks.performance.summary}</p>
        {perf?.baseline ? <MetricsTable m={perf.baseline} title="Before (baseline)" /> : (
          <Button size="sm" variant="outline" disabled={noGsc || busy !== null} onClick={() => send("baseline", { section: "gsc", action: "baseline" }, "Baseline recorded.")}>{spin("baseline")} Record baseline (last 28 days)</Button>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Update went live on" hint={row.post.modified ? `Last change in WordPress: ${row.post.modified.slice(0, 10)}` : undefined}>
            <div className="flex gap-2">
              <Input type="date" value={pf.publishedAt} onChange={(e) => setPf({ ...pf, publishedAt: e.target.value })} />
              <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => send("published", { section: "performance", publishedAt: pf.publishedAt || null }, "Saved the publication date.")}>{spin("published")} Save</Button>
            </div>
          </Field>
          {row.afterReadyOn && <Field label="Equal after-window complete on"><p className="pt-2 text-sm">{row.afterReadyOn}</p></Field>}
        </div>
        {perf?.baseline && perf.publishedAt && !perf.after && (
          <Button size="sm" variant="outline" disabled={noGsc || busy !== null || (row.afterReadyOn ? row.afterReadyOn > today : true)} onClick={() => send("measure", { section: "gsc", action: "measure" }, "Measured the period after the update.")}>{spin("measure")} Measure after the update</Button>
        )}
        {perf?.after && <MetricsTable m={perf.after} title="After" />}
        {cmp && (
          <div className="space-y-2 rounded-lg border p-3 text-sm">
            <p className={cn("flex items-center gap-2 font-medium", cmp.ctrFell ? "text-warning-ink" : "text-success")}>{cmp.ctrFell ? <TrendingDown className="size-4" /> : <TrendingUp className="size-4" />} {cmp.advice}</p>
            <table className="w-full text-xs">
              <thead className="text-left text-muted-foreground"><tr><th className="p-1">Query</th><th className="p-1 text-right">Position before → after</th><th className="p-1 text-right">CTR before → after</th></tr></thead>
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
            <div className="flex flex-wrap items-end gap-2 pt-2">
              <Field label="Reviewed by"><Input value={pf.reviewedBy} onChange={(e) => setPf({ ...pf, reviewedBy: e.target.value })} /></Field>
              <Button size="sm" disabled={busy !== null || !pf.reviewedBy.trim()} onClick={() => send("reviewed", { section: "performance", reviewedBy: pf.reviewedBy, notes: pf.notes }, "Marked the comparison as reviewed.")}>{spin("reviewed")} Mark reviewed</Button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

/* ------------------------------------------------------------ the tab ------------------------------------------------------------ */

export function BlogVerification({ siteId }: { siteId: string }) {
  const { data, error, loading, reload } = useApi(() => api.wpVerify(siteId), [siteId]);
  const [open, setOpen] = useState<number | null>(null);
  const [filter, setFilter] = useState<string | null>(null);
  const counts = useMemo(() => {
    const c: Record<string, Record<VStatus, number>> = {};
    for (const t of TRACKS) c[t.key] = { verified: 0, pending: 0, not_verified: 0, failed: 0 };
    for (const r of data?.rows ?? []) for (const t of TRACKS) c[t.key][r.tracks[t.key].status]++;
    return c;
  }, [data]);

  if (loading && !data) return <LoadingSkeleton variant="table" />;
  if (error) return <ErrorState title="Could not load verification" error={error} onRetry={reload} />;
  if (!data) return null;
  const row = data.rows.find((r) => r.post.id === open) ?? null;
  const rows = filter ? data.rows.filter((r) => TRACKS.some((t) => `${t.key}:${r.tracks[t.key].status}` === filter)) : data.rows;

  return (
    <SectionCard
      title="Per-post verification"
      description="Four checks beside AuditPilot's own: search intent and demand, editorial sign-off, Google indexing, and performance after the update. Pending = a review or new data is still due; Not verified = the evidence or access is not available."
      actions={<Button asChild size="sm" variant="outline"><a href={`/api/wordpress/sites/${encodeURIComponent(siteId)}/verify/export`}><Download className="size-4" /> CSV</a></Button>}
    >
      {data.needsAudit && <p className="mb-3 text-sm text-warning-ink">Run an audit of this blog to list its posts here.</p>}
      <p className={cn("mb-4 flex items-center gap-2 text-xs", data.gsc.connected ? "text-success" : "text-muted-foreground")}>
        <ShieldCheck className="size-4" /> {data.gsc.connected ? `Search Console connected (${data.gsc.property}).` : `Search Console not available: ${data.gsc.reason}.`}
      </p>
      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        {TRACKS.map((t) => (
          <div key={t.key} className="rounded-xl border p-3">
            <p className="text-xs font-medium text-muted-foreground">{t.label}</p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {(["verified", "pending", "not_verified", "failed"] as VStatus[]).filter((s) => counts[t.key][s] > 0).map((s) => (
                <button key={s} onClick={() => setFilter(filter === `${t.key}:${s}` ? null : `${t.key}:${s}`)} className={cn("rounded-full px-2 py-0.5 text-xs font-medium", TONE[s], filter === `${t.key}:${s}` && "ring-2 ring-ring")}>
                  {counts[t.key][s]} {s === "verified" ? t.passed : STATUS_LABEL[s]}
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
      <div className="-mx-4 -mb-4 overflow-x-auto border-t">
        <table className="w-full text-sm">
          <thead className="bg-muted/40 text-left text-xs text-muted-foreground">
            <tr><th className="p-3">Post</th><th className="p-3">SEO fixes</th><th className="p-3">Intent</th><th className="p-3">Editorial</th><th className="p-3">Indexing</th><th className="p-3">Performance</th></tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.post.id} className="cursor-pointer border-t hover:bg-muted/30" onClick={() => setOpen(r.post.id)}>
                <td className="max-w-[18rem] p-3">
                  <p className="truncate font-medium">{r.post.title}</p>
                  <a href={r.post.link} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} className="flex items-center gap-1 truncate text-xs text-muted-foreground hover:underline">{r.post.link} <ExternalLink className="size-3 shrink-0" /></a>
                </td>
                <td className="p-3"><Pill r={r.tracks.seoFixes} /></td>
                <td className="p-3"><Pill r={r.tracks.intent} /></td>
                <td className="p-3"><Pill r={r.tracks.editorial} passed="Passed" /></td>
                <td className="p-3"><Pill r={r.tracks.indexing} /></td>
                <td className="p-3"><Pill r={r.tracks.performance} passed="Reviewed" /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Sheet open={row !== null} onOpenChange={(v) => !v && setOpen(null)}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-2xl">
          {row && (
            <>
              <SheetHeader>
                <SheetTitle>{row.post.title}</SheetTitle>
                <SheetDescription><a href={row.post.link} target="_blank" rel="noreferrer" className="underline">{row.post.link}</a> · {row.post.words} words</SheetDescription>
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
