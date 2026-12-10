"use client";
import Link from "next/link";
import { use, useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { AlertTriangle, ArrowRight, Bot, Globe, Lightbulb, CheckCircle2, Clock, ExternalLink, Hand, ListTodo, Loader2, Pencil, RefreshCw, Send, ShieldAlert, ShieldCheck, Trash2, XCircle, Zap } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { FixHistory, OfflineBanner } from "@/components/blogs/fix-history";
import { BlogVerification } from "@/components/blogs/verification";
import { AgentAvatar, Countdown, Elapsed, LogStream, span, useNow } from "@/components/blogs/live";
import { EASE } from "@/components/motion/primitives";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { PageHeader } from "@/components/common/page-header";
import { SectionCard } from "@/components/common/section-card";
import { ErrorState } from "@/components/common/error-state";
import { EmptyState } from "@/components/common/empty-state";
import { LoadingSkeleton } from "@/components/common/loading-skeleton";
import { FilterChip } from "@/components/common/filter-chip";
import { ConfirmationDialog } from "@/components/common/confirmation-dialog";
import { CopyButton } from "@/components/audit/finding-breakdown-view";
import { useApi } from "@/hooks/use-api";
import { api, type PcSent, type WpSiteView } from "@/lib/api";
import { formatDate } from "@/lib/format";
import type { WpIssue } from "@/lib/wp-checks";
import { cn } from "@/lib/utils";

const TIER_CLS: Record<string, string> = { P0: "bg-critical text-white", P1: "bg-critical-soft text-critical", P2: "bg-warning-soft text-warning-ink", Weekly: "bg-muted text-muted-foreground", Manual: "bg-muted text-muted-foreground", Ignore: "bg-muted text-muted-foreground" };
const TIER_ORDER: Record<string, number> = { P0: 0, P1: 1, P2: 2, Weekly: 3, Manual: 4, Ignore: 5 };


function FixLine({ fix }: { fix: WpIssue["fix"] }) {
  switch (fix.action) {
    case "set_meta_description":
      return (
        <div className="space-y-1">
          <p className="text-xs font-medium text-muted-foreground">New meta description ({fix.value.length} characters)</p>
          <div className="flex items-start gap-2 rounded-md border bg-muted/30 p-2 text-sm">
            <p className="flex-1">{fix.value}</p>
            <CopyButton value={fix.value} />
          </div>
        </div>
      );
    case "set_alt_text":
      return (
        <div className="space-y-1">
          <p className="text-xs font-medium text-muted-foreground">Alt text</p>
          <div className="flex items-start gap-2 rounded-md border bg-muted/30 p-2 text-sm">
            <p className="flex-1">{fix.value}</p>
            <CopyButton value={fix.value} />
          </div>
        </div>
      );
    case "replace_link":
      return (
        <p className="flex flex-wrap items-center gap-1.5 text-sm">
          <code className="rounded bg-critical-soft px-1 text-critical">{fix.from}</code>
          <ArrowRight className="size-3.5 text-muted-foreground" />
          {fix.to ? <code className="rounded bg-success-soft px-1 text-success">{fix.to}</code> : <span className="text-muted-foreground">remove the link, keep the text</span>}
        </p>
      );
    case "delete_media":
      return <p className="text-sm">Delete this image from the Media Library permanently.</p>;
    case "delete_post":
      return <p className="text-sm">Move this {fix.postType} to the Trash (it can be restored for 30 days).</p>;
    case "delete_term":
      return <p className="text-sm">Delete this empty {fix.taxonomy === "category" ? "category" : "tag"}.</p>;
    case "manual":
      return <p className="text-sm">{fix.task}</p>;
  }
}

type Timing = WpSiteView["paperclip"]["timing"][string];

/** Status chip that shows time: queued for, fixing for (ticking), fixed in, verified. */
function LiveChip({ sent, t }: { sent: PcSent; t?: Timing }) {
  const base = "inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-[0.7rem] font-medium";
  const id = sent.identifier ?? "Paperclip";
  let body: React.ReactNode;
  let cls: string;
  if (sent.closedAt) {
    cls = "bg-success-soft text-success";
    body = <><CheckCircle2 className="size-3" /> {id} · Verified fixed{t?.sentAt ? ` in ${span(Date.parse(sent.closedAt) - Date.parse(t.sentAt))}` : ""}</>;
  } else if (t?.working) {
    cls = "bg-brand text-white shadow-[0_0_14px_-2px_var(--brand)]";
    body = (
      <>
        <span className="relative flex size-2"><span className="animate-ping-soft absolute inset-0 rounded-full bg-white" /><span className="relative size-2 rounded-full bg-white" /></span>
        {id} · Fixing · <Elapsed from={t.runStartedAt ?? t.queuedFrom ?? t.sentAt} />
      </>
    );
  } else if (sent.status === "in_review" || sent.status === "blocked") {
    cls = "bg-warning-soft text-warning-ink";
    body = <>{id} · Needs a person</>;
  } else if (sent.status === "cancelled") {
    cls = "bg-muted text-muted-foreground";
    body = <>{id} · Won&apos;t do</>;
  } else if (sent.status === "unreachable") {
    cls = "bg-muted text-muted-foreground";
    body = <>{id} · Paperclip offline</>;
  } else if (sent.status === "done") {
    cls = "bg-success-soft text-success";
    body = <><Zap className="size-3" /> {id} · Fixed{t?.lastRunMs != null ? ` in ${span(t.lastRunMs, true)}` : ""} · verifying next audit</>;
  } else if (sent.status === "in_progress") {
    cls = "bg-brand-soft text-brand";
    body = <><Bot className="size-3" /> {id} · With the agent · <Elapsed from={t?.queuedFrom ?? t?.sentAt ?? null} /></>;
  } else {
    cls = "bg-info-soft text-info";
    body = <><Clock className="size-3" /> {id} · {t?.queued ? "Agent starting" : "Queued"} · <Elapsed from={t?.queuedFrom ?? t?.sentAt ?? null} /></>;
  }
  return (
    <AnimatePresence mode="wait">
      <motion.a
        key={cls}
        href={sent.url}
        target="_blank"
        rel="noreferrer noopener"
        title="Open in Paperclip"
        initial={{ opacity: 0, scale: 0.9 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 0.9 }}
        transition={{ duration: 0.25, ease: EASE }}
        className={cn(base, cls)}
      >
        {body}
      </motion.a>
    </AnimatePresence>
  );
}

/** A progress bar for an issue that is with the agents: waiting → working (estimated) → fixed → verified. */
function FixProgress({ i, sent, t }: { i: WpIssue; sent: PcSent; t?: Timing }) {
  const now = useNow(1000);
  const writing = i.fix.action === "manual" && Boolean(i.fix.write);
  const expected = (writing ? 240 : 30) * 1000;
  let pct: number;
  let label: string;
  let moving = false;
  if (sent.status === "done") {
    pct = 92;
    label = "Fixed. Press Check fixes (or wait for the next audit) to confirm it.";
  } else if (t?.working) {
    const ran = Math.max(0, now - Date.parse(t.runStartedAt ?? t.queuedFrom ?? t.sentAt));
    // Estimated: fills towards 90% over the expected time, then creeps on slowly (never claims to be done)
    pct = ran <= expected ? 20 + (60 * ran) / expected : 80 + 15 * (1 - Math.exp(-(ran - expected) / (expected * 2)));
    const left = expected - ran;
    label = `${writing ? "Writing with the AI writer" : "Applying the fix"} · ${span(ran)} so far · ${left > 15_000 ? `usually about ${span(left)} more` : writing ? "a local model on a laptop can take 10–15 minutes; the log below shows it is still working" : "taking longer than usual"}`;
    moving = true;
  } else if (sent.status === "in_progress" && t?.finishedAt && Date.parse(t.finishedAt) > Date.parse(t.queuedFrom ?? t.sentAt) && now - Date.parse(t.finishedAt) > 60_000) {
    pct = 15;
    label = "The agent's run stopped before it finished (Paperclip may have stopped it for taking too long). Press Start now to try again.";
  } else if (sent.status === "in_progress") {
    pct = 15;
    label = "The agent has it and is starting…";
    moving = true;
  } else {
    pct = 6;
    label = t?.queued ? "Agent starting…" : "Waiting for the agent. Press Start now if it does not start in a minute.";
    moving = Boolean(t?.queued);
  }
  return (
    <div className="mt-2 max-w-xl space-y-1">
      <div className="relative h-1.5 overflow-hidden rounded-full bg-muted">
        <motion.div className="h-full rounded-full bg-brand" initial={false} animate={{ width: `${pct}%` }} transition={{ duration: 0.8, ease: EASE }} />
        {moving && <motion.div className="absolute inset-y-0 w-1/4 rounded-full bg-gradient-to-r from-transparent via-white/40 to-transparent" animate={{ x: ["-100%", "400%"] }} transition={{ duration: 1.6, repeat: Infinity, ease: "linear" }} />}
      </div>
      <p className="flex justify-between gap-3 text-[0.7rem] text-muted-foreground"><span>{label}</span><span className="tabular-nums">{Math.round(pct)}%</span></p>
    </div>
  );
}

/** Time only for today, date and time otherwise (runs can span days). */
const stamp = (iso: string) => {
  const d = new Date(iso);
  return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString() : d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
};

/** Found → Sent → Agent started → Agent finished → Verified, with real timestamps. */
function Journey({ sent, t, log }: { sent: PcSent; t?: Timing; log?: string[] }) {
  const steps: Array<{ label: string; at: string | null; active?: boolean; note?: string }> = [
    { label: "Found", at: null, note: "by audit" },
    { label: "Sent to Paperclip", at: t?.sentAt ?? null },
    { label: "Agent started", at: t?.startedAt ?? null, active: t?.working },
    { label: "Agent finished", at: t?.working ? null : t?.finishedAt ?? null },
    { label: "Verified by audit", at: sent.closedAt ?? null },
  ];
  const done = (x: (typeof steps)[number]) => Boolean(x.at || x.note);
  const reached = steps.filter(done).length;
  return (
    <div className="space-y-2">
      <ol className="flex flex-wrap items-start gap-y-2">
        {steps.map((x, n) => (
          <li key={x.label} className="flex items-start">
            <div className="flex w-24 flex-col items-center text-center">
              <motion.span
                initial={{ scale: 0.6, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                transition={{ delay: n * 0.08, duration: 0.3, ease: EASE }}
                className={cn("relative grid size-5 place-items-center rounded-full border-2", done(x) ? "border-success bg-success" : x.active ? "border-brand bg-brand" : "border-muted-foreground/30 bg-card")}
              >
                {x.active && <span className="animate-ping-soft absolute inset-0 rounded-full bg-brand/50" />}
                {done(x) && <CheckCircle2 className="size-3 text-white" />}
              </motion.span>
              <span className="mt-1 text-[11px] font-medium">{x.label}</span>
              <span className="text-[10px] text-muted-foreground">{x.active ? <Elapsed from={x.at} /> : x.at ? stamp(x.at) : x.note ?? "—"}</span>
            </div>
            {n < steps.length - 1 && (
              <span className="mt-2.5 h-0.5 w-6 overflow-hidden rounded bg-muted">
                <motion.span className="block h-full bg-success" initial={{ width: 0 }} animate={{ width: n < reached - 1 ? "100%" : 0 }} transition={{ delay: n * 0.08 + 0.1, duration: 0.4, ease: EASE }} />
              </span>
            )}
          </li>
        ))}
      </ol>
      {t?.working && log && <LogStream lines={log} active className="max-w-xl" />}
    </div>
  );
}

function IssueRow({ i, sent, timing, log, approved, selected, onSelect, onApprove, onAnswer, onRetry }: {
  i: WpIssue;
  sent?: PcSent;
  timing?: Timing;
  log?: string[];
  approved: boolean;
  selected: boolean;
  onSelect: (v: boolean) => void;
  onApprove: (v: boolean) => void;
  onAnswer: (answer: "done" | "wont") => Promise<void>;
  onRetry: () => Promise<void>;
}) {
  const [answering, setAnswering] = useState<"done" | "wont" | "retry" | null>(null);
  const needsPerson = Boolean(sent && !sent.closedAt && (sent.status === "in_review" || sent.status === "blocked"));
  // Sent but no agent has picked it up: let the admin wake the agent
  const waiting = Boolean(sent && !sent.closedAt && !timing?.working && (sent.status === "todo" || sent.status === "backlog" || sent.status === "in_progress"));
  const answer = async (a: "done" | "wont" | "retry") => {
    setAnswering(a);
    try {
      await (a === "retry" ? onRetry() : onAnswer(a));
    } finally {
      setAnswering(null);
    }
  };
  const [open, setOpen] = useState(false);
  const live = sent && !sent.closedAt;
  const sendable = !i.advice && !live && (!i.requiresApproval || approved);
  return (
    <li className="border-b last:border-b-0">
      <div className="flex items-start gap-3 px-4 py-3">
        {i.advice ? <Lightbulb className="mt-0.5 size-4 shrink-0 text-muted-foreground" /> : <Checkbox className="mt-0.5" checked={selected && sendable} disabled={!sendable} onCheckedChange={(v) => onSelect(v === true)} aria-label={`Select ${i.object.title}`} />}
        <span className={cn("mt-0.5 shrink-0 rounded px-1.5 py-0.5 font-mono text-[0.65rem] font-semibold", TIER_CLS[i.tier])}>{i.tier === "Weekly" ? "WK" : i.tier}</span>
        <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setOpen(!open)} aria-expanded={open}>
          <p className="truncate text-sm font-medium hover:underline">{i.advice ? <>{i.title} <span className="font-normal text-muted-foreground">· {i.object.title}</span></> : i.object.title}</p>
          <p className="text-xs text-muted-foreground">{i.found}</p>
          {live && sent && !needsPerson && sent.status !== "cancelled" && sent.status !== "unreachable" && <FixProgress i={i} sent={sent} t={timing} />}
          {needsPerson && sent?.reason && (
            <p className="mt-1.5 flex items-start gap-1.5 rounded-md border border-warning/30 bg-warning-soft/40 px-2 py-1 text-xs text-warning-ink">
              <AlertTriangle className="mt-0.5 size-3 shrink-0" /> <span><b>Agent:</b> {sent.reason}</span>
            </p>
          )}
        </button>
        {i.requiresApproval && !live && (
          <label className={cn("flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1 text-xs", approved ? "border-critical/40 bg-critical-soft text-critical" : "text-muted-foreground")}>
            <Checkbox checked={approved} onCheckedChange={(v) => onApprove(v === true)} aria-label={`Approve deleting ${i.object.title}`} />
            <Trash2 className="size-3" /> {approved ? "Deletion approved" : "Approve deletion"}
          </label>
        )}
        {needsPerson && (
          <span className="flex shrink-0 gap-1">
            <Button size="sm" variant="outline" className="h-6 gap-1 px-2 text-[0.7rem] text-brand" disabled={answering !== null} onClick={() => void answer("retry")} title="Give it back to the agent (for example after turning on the AI writer or fixing a setting).">
              {answering === "retry" ? <Loader2 className="size-3 animate-spin" /> : <RefreshCw className="size-3" />} Try again
            </Button>
            <Button size="sm" variant="outline" className="h-6 gap-1 px-2 text-[0.7rem] text-success" disabled={answering !== null} onClick={() => void answer("done")} title="You made the change in WordPress. The next audit checks it.">
              {answering === "done" ? <Loader2 className="size-3 animate-spin" /> : <CheckCircle2 className="size-3" />} Done
            </Button>
            <Button size="sm" variant="outline" className="h-6 px-2 text-[0.7rem] text-muted-foreground" disabled={answering !== null} onClick={() => void answer("wont")}>
              {answering === "wont" ? <Loader2 className="size-3 animate-spin" /> : null} Won&apos;t do
            </Button>
          </span>
        )}
        {waiting && (
          <Button size="sm" variant="outline" className="h-6 shrink-0 gap-1 px-2 text-[0.7rem] text-brand" disabled={answering !== null} onClick={() => void answer("retry")} title="Wake the agent so it starts on this now.">
            {answering === "retry" ? <Loader2 className="size-3 animate-spin" /> : <Zap className="size-3" />} Start now
          </Button>
        )}
        {sent && <LiveChip sent={sent} t={timing} />}
      </div>
      {open && (
        <div className="space-y-3 border-t bg-muted/20 px-4 py-3 pl-14">
          {needsPerson && <p className="rounded-md border border-warning/30 bg-warning-soft/50 p-2 text-sm text-warning-ink">The agent stopped on this one{sent?.reason ? <> and said: <b>{sent.reason}</b></> : null}. Fix the cause and press <b>Try again</b>, or make the change in WordPress yourself (<b>Edit in WordPress</b> below) and press <b>Done</b>. Press <b>Won&apos;t do</b> to close it.</p>}
          {sent && <Journey sent={sent} t={timing} log={log} />}
          <p className="text-sm"><b>Do this:</b> {i.todo}</p>
          <FixLine fix={i.fix} />
          {i.advice && <p className="flex items-start gap-1.5 text-xs text-muted-foreground"><Lightbulb className="mt-0.5 size-3.5 shrink-0" /> Advice from the full SEO crawl. This is in the theme, the server or the content plan, not in one post&apos;s fields, so a person or developer makes the change. The next crawl checks it.</p>}
          {i.draft && <p className="flex items-center gap-1.5 text-xs text-warning-ink"><AlertTriangle className="size-3.5" /> Drafted from the post&apos;s own text. Read it before publishing.</p>}
          <div className="flex flex-wrap gap-3 text-xs">
            <a className="inline-flex items-center gap-1 text-info hover:underline" href={i.object.url} target="_blank" rel="noreferrer noopener"><ExternalLink className="size-3" /> Open {i.object.type === "image" ? "image" : "page"}</a>
            {i.object.editUrl && <a className="inline-flex items-center gap-1 text-info hover:underline" href={i.object.editUrl} target="_blank" rel="noreferrer noopener"><Pencil className="size-3" /> Edit in WordPress</a>}
          </div>
        </div>
      )}
    </li>
  );
}

/** The full SEO crawl of the blog's host, and links into its Google checklist, Site Explorer and checks. */
function FullAuditCard({ full, adviceCount, fixCount }: { full: NonNullable<WpSiteView["audit"]>["full"] | null; adviceCount: number; fixCount: number }) {
  if (!full) return null;
  const links: Array<[string, string]> = [["checklist", "Google checklist"], ["explorer", "Site Explorer"], ["technical", "Technical SEO"], ["extra", "Extra checks"]];
  return (
    <div className="surface flex flex-wrap items-center gap-x-6 gap-y-3 p-4">
      <span className="grid size-10 place-items-center rounded-full bg-brand-soft text-brand"><Globe className="size-5" /></span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold">Full SEO audit {full.score != null && <span className="ml-1 rounded-full bg-muted px-2 py-0.5 text-xs tabular-nums">{Math.round(full.score)}{full.grade ? ` · ${full.grade}` : ""}</span>}{full.running && <span className="ml-2 inline-flex items-center gap-1 text-xs font-normal text-muted-foreground"><Loader2 className="size-3 animate-spin" /> new crawl running</span>}</p>
        <p className="text-xs text-muted-foreground">Crawled {formatDate(full.at)} · found {full.matched} of this blog&apos;s {full.posts} posts and pages · {fixCount} fix{fixCount === 1 ? "" : "es"} for the agents · {adviceCount} piece{adviceCount === 1 ? "" : "s"} of advice</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {links.map(([tab, label]) => (
          <Button key={tab} asChild size="sm" variant="outline" className="h-8"><Link href={`/audits/${full.auditId}/${tab}`}>{label}</Link></Button>
        ))}
      </div>
    </div>
  );
}

export default function BlogDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const { data, error, reload, setData } = useApi(() => api.wpSite(id), [id]);
  const [check, setCheck] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [busy, setBusy] = useState<"audit" | "send" | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [tab, setTab] = useState("fix");
  useEffect(() => {
    if (window.location.hash === "#history") setTab("history");
    if (window.location.hash === "#verify") setTab("verify");
  }, []);

  const issues = useMemo(() => [...(data?.audit?.issues ?? [])].sort((a, b) => TIER_ORDER[a.tier] - TIER_ORDER[b.tier] || a.check.localeCompare(b.check)), [data]);
  const byCheck = useMemo(() => {
    const m = new Map<string, WpIssue[]>();
    for (const i of issues) m.set(i.check, [...(m.get(i.check) ?? []), i]);
    return m;
  }, [issues]);

  // Live: refresh every 2 s while an agent is on one of this blog's issues or one is queued, else every 15 s
  const moving = Boolean(data && Object.entries(data.paperclip.sent).some(([k, s]) => !s.closedAt && (data.paperclip.timing[k]?.working || s.status === "todo" || s.status === "in_progress")));
  useEffect(() => {
    const t = setInterval(reload, moving ? 2000 : 15_000);
    return () => clearInterval(t);
  }, [moving, reload]);

  if (error && !data) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return <LoadingSkeleton variant="panel" />;
  const { site, audit, approvals, paperclip, checks } = data;
  const logFor = (key: string) => paperclip.agents.find((a) => a.issueKey === key)?.log;
  const answerCard = async (key: string, a: "done" | "wont") => {
    try {
      await api.wpAnswer(id, key, a);
      toast.success(a === "done" ? "Marked done. The agent closes it; the next audit checks the change." : "Closed as won't do.");
      setTimeout(reload, 1500);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not answer");
    }
  };
  const retry = async (key: string) => {
    try {
      await api.wpRetry(id, key);
      toast.success("The agent was woken up. It should start in a few seconds.");
      setTimeout(reload, 1500);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not try again");
    }
  };
  const toggleAutoFix = async (v: boolean) => {
    try {
      const r = await api.wpUpdate(id, { autoFix: v });
      setData({ ...data, site: r.site });
      toast.success(v ? "Auto-fix on: new issues go to Paperclip after each audit." : "Auto-fix off: you send issues yourself.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not change auto-fix");
    }
  };
  const sent = paperclip.sent;
  const isSendable = (i: WpIssue) => !i.advice && !(sent[i.key] && !sent[i.key].closedAt) && (!i.requiresApproval || Boolean(approvals[i.key]));
  const sendable = issues.filter(isSendable);
  const selection = picked ?? new Set(sendable.map((i) => i.key));
  const toSend = sendable.filter((i) => selection.has(i.key));
  const shown = check ? byCheck.get(check) ?? [] : issues;

  const runAudit = async () => {
    setBusy("audit");
    try {
      const r = await api.wpAudit(id);
      const extra = [r.paperclip.verified.length && `${r.paperclip.verified.length} verified fixed in Paperclip`, r.paperclip.reopened.length && `${r.paperclip.reopened.length} reopened`].filter(Boolean).join(", ");
      toast.success(`Audit done: ${r.issues} issue${r.issues === 1 ? "" : "s"}${extra ? ` · ${extra}` : ""}${r.sent ? ` · ${r.sent} sent to Paperclip` : ""}`);
      if (r.sendError) toast.warning(`Not sent to Paperclip: ${r.sendError}`);
      setPicked(null);
      reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Audit failed");
    } finally {
      setBusy(null);
    }
  };
  const approve = async (keys: string[], v: boolean) => {
    try {
      const r = await api.wpApprove(id, keys, v);
      setData({ ...data, approvals: r.approvals });
      if (r.sent) {
        toast.success(`Approved and sent to Paperclip. Watch it being fixed here.`);
        reload();
      } else if (r.sendError) toast.warning(`Approved, but not sent: ${r.sendError}`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not save approval");
    }
  };
  const send = async () => {
    setBusy("send");
    try {
      const r = await api.wpSend(id, toSend.map((i) => i.key));
      if (r.created.length) toast.success(`Sent ${r.created.length} issue${r.created.length === 1 ? "" : "s"} to Paperclip`);
      if (r.skipped.length) toast.warning(`${r.skipped.length} not sent: ${r.skipped[0].reason}`);
      setPicked(null);
      reload();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not send");
    } finally {
      setBusy(null);
    }
  };
  const select = (key: string, v: boolean) => {
    const s = new Set(selection);
    if (v) s.add(key);
    else s.delete(key);
    setPicked(s);
  };

  const liveSent = (i: WpIssue) => Boolean(sent[i.key] && !sent[i.key].closedAt);
  const personNeeded = (i: WpIssue) => liveSent(i) && (sent[i.key].status === "in_review" || sent[i.key].status === "blocked");
  const closedWont = (i: WpIssue) => liveSent(i) && sent[i.key].status === "cancelled";
  const toApprove = shown.filter((i) => i.requiresApproval && !approvals[i.key] && !liveSent(i));
  const groups: Array<{ key: string; title: string; hint: string; icon: React.ComponentType<{ className?: string }>; tone: string; items: WpIssue[]; action?: React.ReactNode }> = [
    {
      key: "approve", title: "Waiting for your approval", icon: ShieldAlert, tone: "bg-critical-soft/50 text-critical",
      hint: site.autoFix ? "Deletions. Tick Approve deletion and the agent deletes it right away. Nothing is deleted without your tick." : "Deletions. Tick Approve deletion, then send. Nothing is deleted without your tick.",
      items: toApprove,
      action: toApprove.length > 1 ? <Button size="sm" variant="outline" className="h-8 border-critical/40 bg-background text-critical" onClick={() => void approve(toApprove.map((i) => i.key), true)}><Trash2 className="size-3.5" /> Approve all {toApprove.length}</Button> : undefined,
    },
    { key: "you", title: "Needs you", icon: Hand, tone: "bg-warning-soft/60 text-warning-ink", hint: "The agent stopped on these. Its reason is shown on each one. Fix the cause and press Try again, or make the change yourself and press Done.", items: shown.filter(personNeeded) },
    {
      key: "ready", title: "Ready to send", icon: Send, tone: "bg-info-soft/60 text-info",
      hint: site.autoFix ? "These go to the agents at the next audit, or now with the Send button." : "Auto-fix is off: tick what you want fixed and press Send.",
      items: shown.filter((i) => !i.advice && !liveSent(i) && (!i.requiresApproval || Boolean(approvals[i.key]))),
    },
    { key: "agents", title: "With the agents", icon: Bot, tone: "bg-brand-soft/50 text-brand", hint: "Being fixed, or fixed and waiting for the next audit to confirm. Details are in Fix history.", items: shown.filter((i) => liveSent(i) && !personNeeded(i) && !closedWont(i)) },
    { key: "closed", title: "Closed as won't do", icon: XCircle, tone: "bg-muted/60 text-muted-foreground", hint: "You chose not to fix these.", items: shown.filter(closedWont) },
    { key: "advice", title: "Advice from the full SEO audit", icon: Lightbulb, tone: "bg-muted/40 text-foreground", hint: "Found by the full crawl (Google checklist, Site Explorer, technical and extra checks). These live in the theme, server or content plan, so a person or developer makes them. Agents are not sent these.", items: shown.filter((i) => i.advice) },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow={<Link href="/blogs" className="hover:underline">Blogs</Link>}
        title={site.name}
        description={<a className="text-info hover:underline" href={site.url} target="_blank" rel="noreferrer noopener">{site.url}</a>}
        actions={
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={runAudit} disabled={busy !== null}>
              {busy === "audit" ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />} Audit now
            </Button>
            <Button onClick={send} disabled={busy !== null || !paperclip.configured || toSend.length === 0} title={paperclip.configured ? undefined : "Set up Paperclip in Settings first"}>
              {busy === "send" ? <Loader2 className="size-4 animate-spin" /> : <Zap className="size-4" />} {toSend.length ? `Fix ${toSend.length} now` : "Nothing new to fix"}
            </Button>
          </div>
        }
      />

      <div className="flex flex-wrap items-center gap-x-6 gap-y-3 rounded-xl border bg-card px-4 py-3 text-sm">
        <label className="flex items-center gap-2.5">
          <Switch checked={site.autoFix} onCheckedChange={(v) => void toggleAutoFix(v)} aria-label="Auto-fix" />
          <span><b>Auto-fix</b> <span className="text-muted-foreground">send new issues to Paperclip after every audit (deletions still wait for you)</span></span>
        </label>
        <span className="ml-auto flex items-center gap-1.5 text-muted-foreground"><Clock className="size-4" /> Next audit in <b className="text-foreground"><Countdown to={data.nextAuditAt} /></b></span>
      </div>

      <AnimatePresence>
        {paperclip.agents.length > 0 && (
          <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} transition={{ duration: 0.35, ease: EASE }} className="overflow-hidden">
            <div className="grid gap-3 rounded-xl border border-brand/40 bg-brand-soft/30 p-3 md:grid-cols-2">
              {paperclip.agents.map((a) => (
                <div key={a.name} className="flex gap-3">
                  <AgentAvatar name={a.name} working />
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <p className="flex items-baseline justify-between gap-2 text-sm">
                      <span className="truncate"><Bot className="mr-1 inline size-3.5" /><b>{a.name}</b> is fixing {issues.find((i) => i.key === a.issueKey)?.object.title ?? "an issue"}</span>
                      <Elapsed from={a.startedAt} className="font-semibold text-brand" />
                    </p>
                    <LogStream lines={a.log} active />
                  </div>
                </div>
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {paperclip.configured && !paperclip.online && <OfflineBanner url={paperclip.url} />}

      {!paperclip.configured && (
        <div className="flex items-center gap-3 rounded-lg border bg-info-soft/50 p-3 text-sm">
          <Send className="size-4 text-info" />
          <p className="flex-1 text-muted-foreground">To have these fixed automatically, connect Paperclip and choose an agent for each role.</p>
          <Button asChild size="sm" variant="outline"><Link href="/settings#paperclip">Set up Paperclip</Link></Button>
        </div>
      )}

      {!audit ? (
        <EmptyState icon={RefreshCw} title="Not audited yet" description="Run the first audit to see what needs fixing." action={<Button onClick={runAudit} disabled={busy !== null}>Audit now</Button>} />
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-4">
            {[
              ["Issues", issues.length],
              ["Posts checked", audit.counts.posts],
              ["Pages checked", audit.counts.pages],
              ["Images checked", audit.counts.images ?? "—"],
            ].map(([l, v]) => (
              <div key={String(l)} className="surface p-4">
                <p className="text-xs font-medium text-muted-foreground">{l}</p>
                <p className="mt-1 text-2xl font-semibold tabular-nums">{v}</p>
              </div>
            ))}
          </div>
          {(() => {
            const waitingCheck = issues.filter((i) => liveSent(i) && sent[i.key].status === "done").length;
            const toApproveAll = issues.filter((i) => i.requiresApproval && !approvals[i.key] && !liveSent(i)).length;
            if (!waitingCheck && !toSend.length && !toApproveAll) return null;
            return (
              <div className="flex flex-wrap items-center gap-3 rounded-xl border border-brand/40 bg-brand-soft/30 p-4">
                <Zap className="size-5 shrink-0 text-brand" />
                <div className="min-w-0 flex-1 text-sm">
                  <p className="font-semibold">
                    {toSend.length ? `${toSend.length} issue${toSend.length === 1 ? "" : "s"} can be fixed now.` : waitingCheck ? `The agents fixed ${waitingCheck} issue${waitingCheck === 1 ? "" : "s"}.` : "Deletions are waiting for your approval."}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {toSend.length ? "Press Fix to hand them to the agents. " : ""}
                    {waitingCheck ? "Press Check fixes so AuditPilot re-audits the blog and confirms them (otherwise it checks at the next daily audit). " : ""}
                    {toApproveAll ? `${toApproveAll} deletion${toApproveAll === 1 ? "" : "s"} need your tick first (Waiting for your approval below).` : ""}
                  </p>
                </div>
                {toSend.length > 0 && (
                  <Button onClick={send} disabled={busy !== null || !paperclip.configured}>
                    {busy === "send" ? <Loader2 className="size-4 animate-spin" /> : <Zap className="size-4" />} Fix {toSend.length} now
                  </Button>
                )}
                {waitingCheck > 0 && (
                  <Button variant={toSend.length ? "outline" : "default"} onClick={runAudit} disabled={busy !== null}>
                    {busy === "audit" ? <Loader2 className="size-4 animate-spin" /> : <ShieldCheck className="size-4" />} Check fixes
                  </Button>
                )}
              </div>
            );
          })()}
          <FullAuditCard full={audit.full ?? null} adviceCount={issues.filter((i) => i.advice).length} fixCount={issues.filter((i) => !i.advice && i.check.startsWith("full_")).length} />
          {audit.notes.map((n) => (
            <p key={n} className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning-soft/50 p-3 text-sm text-warning-ink"><AlertTriangle className="mt-0.5 size-4 shrink-0" /> {n}</p>
          ))}

          <Tabs value={tab} onValueChange={(v) => { setTab(v); window.history.replaceState(null, "", v === "fix" ? window.location.pathname : `#${v}`); }}>
            <TabsList className="grid h-auto w-full grid-cols-1 gap-2 bg-transparent p-0 group-data-[orientation=horizontal]/tabs:h-auto sm:grid-cols-3">
              {[
                { value: "fix", icon: ListTodo, title: "What needs fixing", hint: "Problems found by the last audit", count: issues.length as number | null },
                { value: "history", icon: ShieldCheck, title: "Fix history", hint: "What the agents changed", count: Object.keys(sent).length as number | null },
                { value: "verify", icon: CheckCircle2, title: "Verification", hint: "Four checks once a fix is live", count: null },
              ].map((t) => (
                <TabsTrigger
                  key={t.value}
                  value={t.value}
                  className="group h-auto flex-none justify-start gap-3 whitespace-normal rounded-xl border border-border bg-card p-3 text-left text-foreground shadow-none hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none data-[state=active]:border-primary data-[state=active]:bg-primary/10 data-[state=active]:shadow-none dark:border-border dark:data-[state=active]:border-primary dark:data-[state=active]:bg-primary/10"
                >
                  <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground group-data-[state=active]:bg-primary group-data-[state=active]:text-primary-foreground">
                    <t.icon className="size-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold">{t.title}</span>
                    <span className="block text-xs font-normal text-muted-foreground">{t.hint}</span>
                  </span>
                  {t.count !== null && <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-semibold group-data-[state=active]:bg-primary group-data-[state=active]:text-primary-foreground">{t.count}</span>}
                </TabsTrigger>
              ))}
            </TabsList>
            <TabsContent value="fix" className="mt-4">
          <SectionCard
            title="What needs fixing"
            description={`Checked ${formatDate(audit.at)}. Grouped by what happens next. Click any issue to see the exact fix.`}
          >
            {issues.length > 0 && <div className="mb-3 flex flex-wrap gap-2">
              <FilterChip active={check === null} onClick={() => setCheck(null)}>All {issues.length}</FilterChip>
              {[...byCheck.entries()].map(([k, list]) => (
                <FilterChip key={k} active={check === k} onClick={() => setCheck(check === k ? null : k)}>
                  {checks[k]?.title ?? k} {list.length}
                </FilterChip>
              ))}
            </div>}
            {check && checks[check] && <p className="mb-3 text-sm text-muted-foreground"><b className="text-foreground">Why it matters:</b> {checks[check].why}</p>}
            {shown.length === 0 ? (
              <div className="flex flex-col items-center gap-2 py-10 text-center">
                <span className="grid size-14 place-items-center rounded-full bg-success-soft text-success"><CheckCircle2 className="size-7" /></span>
                <p className="text-base font-semibold">Nothing to fix</p>
                <p className="max-w-md text-sm text-muted-foreground">The last audit found no problems on this blog. AuditPilot checks it again automatically; new problems will show up here.</p>
                {Object.keys(sent).length > 0 && <Button size="sm" variant="outline" className="mt-2" onClick={() => setTab("history")}><ShieldCheck className="size-4" /> See what the agents fixed</Button>}
              </div>
            ) : (
              <div className="-mx-4 -mb-4 border-t">
                {groups.map((g) =>
                  g.items.length === 0 ? null : (
                    <section key={g.key} className="border-b last:border-b-0">
                      <header className={cn("flex flex-wrap items-center gap-3 px-4 py-3", g.tone)}>
                        <span className="grid size-8 place-items-center rounded-full bg-background/70"><g.icon className="size-4" /></span>
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-semibold">{g.title} <span className="ml-1 rounded-full bg-background/70 px-2 py-0.5 text-xs">{g.items.length}</span></p>
                          <p className="text-xs opacity-80">{g.hint}</p>
                        </div>
                        {g.action}
                      </header>
                      <ul>
                        {g.items.map((i) => (
                          <IssueRow
                            key={i.key}
                            i={i}
                            sent={sent[i.key]}
                            timing={paperclip.timing[i.key]}
                            log={logFor(i.key)}
                            approved={Boolean(approvals[i.key])}
                            selected={selection.has(i.key)}
                            onSelect={(v) => select(i.key, v)}
                            onApprove={(v) => approve([i.key], v)}
                            onAnswer={(a) => answerCard(i.key, a)}
                            onRetry={() => retry(i.key)}
                          />
                        ))}
                      </ul>
                    </section>
                  ),
                )}
              </div>
            )}
          </SectionCard>
            </TabsContent>
            <TabsContent value="history" className="mt-4">
              <FixHistory siteId={id} />
            </TabsContent>
            <TabsContent value="verify" className="mt-4">
              <BlogVerification siteId={id} />
            </TabsContent>
          </Tabs>
        </>
      )}

      <div className="flex justify-end">
        <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => setConfirmRemove(true)}>Disconnect this blog</Button>
      </div>
      <ConfirmationDialog
        open={confirmRemove}
        onOpenChange={setConfirmRemove}
        title="Disconnect this blog?"
        description="AuditPilot forgets the application password and stops auditing this blog. Past audits stay on disk. Nothing changes on the blog itself."
        confirmLabel="Disconnect"
        destructive
        onConfirm={async () => {
          await api.wpRemove(id);
          router.push("/blogs");
        }}
      />
    </div>
  );
}
