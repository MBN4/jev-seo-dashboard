"use client";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { toast } from "sonner";
import {
  ArrowDown, CheckCircle2, ChevronRight, Clock, ExternalLink, Hand, Loader2, Pencil, PlugZap, RotateCcw, ShieldCheck, Sparkles, ThumbsDown, ThumbsUp, Timer, Trash2, Wrench, XCircle, Zap,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { CountUp, EASE } from "@/components/motion/primitives";
import { api, type FixHistoryData, type FixHistoryEntry } from "@/lib/api";
import { cn } from "@/lib/utils";
import { LogStream, Ring, span } from "./live";

const initials = (n: string) => n.split(/\s+/).filter((w) => !/^agent$/i.test(w)).map((w) => w[0]).join("").slice(0, 2).toUpperCase();

/* ----------------------------------------------------------- vocabulary ----------------------------------------------------------- */

type State = FixHistoryEntry["state"];
const STATE: Record<State, { label: string; icon: React.ComponentType<{ className?: string }>; chip: string; node: string; glow: string }> = {
  verified: { label: "Verified by audit", icon: ShieldCheck, chip: "bg-success-soft text-success", node: "bg-success text-white", glow: "var(--success)" },
  fixed: { label: "Fixed · next audit confirms", icon: Zap, chip: "bg-success-soft text-success", node: "bg-success/80 text-white", glow: "var(--success)" },
  reopened: { label: "Reopened", icon: RotateCcw, chip: "bg-warning-soft text-warning-ink", node: "bg-warning text-white", glow: "var(--warning)" },
  needs_person: { label: "Needs you", icon: Hand, chip: "bg-warning-soft text-warning-ink", node: "bg-warning text-white", glow: "var(--warning)" },
  wont_do: { label: "Won't do", icon: XCircle, chip: "bg-muted text-muted-foreground", node: "bg-muted-foreground/60 text-white", glow: "transparent" },
  in_progress: { label: "Agent working", icon: Wrench, chip: "bg-brand-soft text-brand", node: "bg-brand text-white", glow: "var(--brand)" },
  queued: { label: "Queued", icon: Clock, chip: "bg-info-soft text-info", node: "bg-info text-white", glow: "var(--info)" },
};

const isDone = (e: FixHistoryEntry) => e.state === "verified" || e.state === "fixed";
const fmtTime = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }) : "—");
const fmtFull = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "—");
const lastEvent = (e: FixHistoryEntry) => e.review?.at ?? e.verifiedAt ?? e.reopenedAt ?? e.fixedAt ?? e.sentAt;

function dayLabel(iso: string) {
  const d = new Date(iso);
  const today = new Date();
  const y = new Date(today);
  y.setDate(today.getDate() - 1);
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  if (same(d, today)) return "Today";
  if (same(d, y)) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
}

/** The change in plain words: what it was before, what it is now. */
function beforeAfter(e: FixHistoryEntry): { before: string | null; after: string | null; kind: "text" | "delete" | "link" | "manual" } {
  const fix = e.issue?.fix;
  const found = e.issue?.found ?? null;
  if (!fix) return { before: found, after: e.summary, kind: "text" };
  switch (fix.action) {
    case "set_meta_description":
      return { before: found, after: fix.value, kind: "text" };
    case "set_alt_text":
      return { before: found, after: `Alt text: “${fix.value}”`, kind: "text" };
    case "replace_link":
      return { before: `Link to ${fix.from}`, after: fix.to ? `Link to ${fix.to}` : "Link removed, text kept", kind: "link" };
    case "delete_media":
    case "delete_post":
    case "delete_term":
      return { before: found, after: fix.action === "delete_post" ? "Moved to the Trash (restorable for 30 days)" : "Deleted", kind: "delete" };
    case "manual":
      return { before: found, after: e.summary ?? fix.task, kind: "manual" };
  }
}

type Filter = "all" | "check" | "checked" | "attention" | "working";

/* ----------------------------------------------------------- main ----------------------------------------------------------- */

/**
 * Fix history: every issue the agents were given, newest first and grouped by day. Each card shows the
 * change as before → after, who made it and when, and lets an admin confirm it ("Looks right") or
 * reopen it ("Not right"). Click a card for the full timeline and the agent's log.
 * With `siteId` it shows one blog; without, all blogs.
 */
export function FixHistory({ siteId }: { siteId?: string }) {
  const [data, setData] = useState<(FixHistoryData & { sites?: Record<string, { name: string; url: string }> }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [open, setOpen] = useState<string | null>(null);
  const load = useCallback(() => {
    (siteId ? api.wpHistory(siteId) : api.wpHistoryAll())
      .then((r) => {
        setData(r);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  }, [siteId]);
  useEffect(() => {
    load();
    const t = setInterval(load, 8000);
    return () => clearInterval(t);
  }, [load]);

  const entries = useMemo(() => data?.entries ?? [], [data]);
  const counts = useMemo(
    () => ({
      done: entries.filter(isDone).length,
      verified: entries.filter((x) => x.state === "verified").length,
      toCheck: entries.filter((x) => isDone(x) && !x.review).length,
      checked: entries.filter((x) => x.review?.verdict === "ok").length,
      attention: entries.filter((x) => x.state === "needs_person" || x.state === "reopened").length,
      working: entries.filter((x) => x.state === "in_progress" || x.state === "queued").length,
    }),
    [entries],
  );
  const shown = entries.filter((e) =>
    filter === "check" ? isDone(e) && !e.review : filter === "checked" ? e.review?.verdict === "ok" : filter === "attention" ? e.state === "needs_person" || e.state === "reopened" : filter === "working" ? e.state === "in_progress" || e.state === "queued" : true,
  );
  const groups = useMemo(() => {
    const m = new Map<string, FixHistoryEntry[]>();
    for (const e of shown) {
      const k = dayLabel(lastEvent(e));
      m.set(k, [...(m.get(k) ?? []), e]);
    }
    return [...m.entries()];
  }, [shown]);
  const current = entries.find((e) => `${e.siteId}|${e.key}` === open) ?? null;
  const siteName = (id: string) => data?.sites?.[id]?.name;

  if (!data) {
    return (
      <div className="space-y-3">
        {[0, 1, 2].map((i) => <div key={i} className="shimmer h-32 rounded-2xl border bg-card" />)}
        {error && <p className="text-sm text-muted-foreground">{error}</p>}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {!data.online && !siteId && <OfflineBanner url={data.url} />}

      {/* score strip */}
      <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5, ease: EASE }} className="relative overflow-hidden rounded-2xl border bg-card p-5">
        <div aria-hidden className="pointer-events-none absolute inset-0">
          <div className="animate-aurora absolute -right-20 -top-24 h-64 w-64 rounded-full bg-success/15 blur-3xl" />
          <div className="animate-aurora absolute -bottom-24 right-1/3 h-56 w-56 rounded-full bg-brand/10 blur-3xl [animation-delay:-7s]" />
        </div>
        <div className="relative flex flex-wrap items-center gap-6">
          <Ring value={counts.done ? counts.checked / counts.done : 0} size={88} stroke={8} label={<span className="text-base">{counts.done ? Math.round((counts.checked / counts.done) * 100) : 0}%</span>} />
          <div className="min-w-0 flex-1">
            <p className="text-xs font-medium uppercase tracking-widest text-muted-foreground">Checked by you</p>
            <p className="mt-1 text-lg font-semibold">
              {counts.toCheck ? `${counts.toCheck} fix${counts.toCheck === 1 ? "" : "es"} waiting for your check` : counts.done ? "Every fix has been checked" : "No fixes yet"}
            </p>
            <p className="text-sm text-muted-foreground">Open a fix, look at the change on the blog, then press <b>Looks right</b> or <b>Not right</b>.</p>
          </div>
          <div className="grid grid-cols-2 gap-x-8 gap-y-2 sm:grid-cols-4">
            {[
              ["Fixed by agents", counts.done, "text-success"],
              ["Verified by audit", counts.verified, "text-success"],
              ["Need you", counts.attention, "text-warning-ink"],
              ["In progress", counts.working, "text-brand"],
            ].map(([l, v, c]) => (
              <div key={l as string}>
                <p className={cn("text-2xl font-semibold leading-none", c as string)}><CountUp value={v as number} /></p>
                <p className="mt-1 text-xs text-muted-foreground">{l}</p>
              </div>
            ))}
          </div>
        </div>
      </motion.div>

      {/* filters */}
      <div className="flex flex-wrap gap-2">
        {(
          [
            ["all", `All · ${entries.length}`],
            ["check", `To check · ${counts.toCheck}`],
            ["attention", `Need you · ${counts.attention}`],
            ["working", `In progress · ${counts.working}`],
            ["checked", `Checked · ${counts.checked}`],
          ] as Array<[Filter, string]>
        ).map(([k, l]) => (
          <button
            key={k}
            type="button"
            onClick={() => setFilter(k)}
            className={cn("relative rounded-full border px-3.5 py-1.5 text-sm transition-colors", filter === k ? "border-transparent text-white" : "bg-card text-muted-foreground hover:text-foreground")}
          >
            {filter === k && <motion.span layoutId={`hist-filter-${siteId ?? "all"}`} className="absolute inset-0 rounded-full bg-brand" transition={{ type: "spring", stiffness: 500, damping: 40 }} />}
            <span className="relative">{l}</span>
          </button>
        ))}
      </div>

      {entries.length === 0 ? (
        <EmptyHistory />
      ) : shown.length === 0 ? (
        <p className="rounded-2xl border border-dashed py-10 text-center text-sm text-muted-foreground">Nothing here.</p>
      ) : (
        <div className="space-y-8">
          {groups.map(([day, list]) => (
            <section key={day}>
              <h3 className="sticky top-16 z-10 mb-3 inline-flex items-center gap-2 rounded-full border bg-background/80 px-3 py-1 text-xs font-semibold backdrop-blur">
                <Sparkles className="size-3.5 text-brand" /> {day} <span className="font-normal text-muted-foreground">· {list.length}</span>
              </h3>
              <ol className="relative space-y-4 pl-8 before:absolute before:bottom-2 before:left-[13px] before:top-2 before:w-0.5 before:rounded before:bg-gradient-to-b before:from-brand/60 before:via-border before:to-transparent">
                <AnimatePresence initial={false}>
                  {list.map((e, n) => (
                    <motion.li
                      key={`${e.siteId}|${e.key}`}
                      layout
                      initial={{ opacity: 0, x: -12 }}
                      animate={{ opacity: 1, x: 0 }}
                      exit={{ opacity: 0 }}
                      transition={{ duration: 0.4, ease: EASE, delay: Math.min(n, 8) * 0.04 }}
                      className="relative"
                    >
                      <Node state={e.state} />
                      <Card e={e} site={siteId ? undefined : siteName(e.siteId)} onOpen={() => setOpen(`${e.siteId}|${e.key}`)} onChanged={load} />
                    </motion.li>
                  ))}
                </AnimatePresence>
              </ol>
            </section>
          ))}
        </div>
      )}

      <Sheet open={Boolean(current)} onOpenChange={(v) => !v && setOpen(null)}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-xl">{current && <Detail e={current} site={siteName(current.siteId)} online={data.online} onChanged={load} />}</SheetContent>
      </Sheet>
    </div>
  );
}

/* ----------------------------------------------------------- pieces ----------------------------------------------------------- */

function Node({ state }: { state: State }) {
  const s = STATE[state];
  const live = state === "in_progress" || state === "queued";
  return (
    <span className="absolute -left-8 top-4 grid size-7 place-items-center">
      {live && <span className="animate-ping-soft absolute inset-0 rounded-full" style={{ background: s.glow }} />}
      <span className={cn("relative grid size-7 place-items-center rounded-full ring-4 ring-background", s.node)} style={{ boxShadow: `0 0 14px -2px ${s.glow}` }}>
        <s.icon className="size-3.5" />
      </span>
    </span>
  );
}

function BeforeAfter({ e, compact = false }: { e: FixHistoryEntry; compact?: boolean }) {
  const { before, after, kind } = beforeAfter(e);
  if (!before && !after) return null;
  return (
    <div className={cn("grid gap-2", compact ? "sm:grid-cols-[1fr_auto_1fr] sm:items-stretch" : "")}>
      {before && (
        <div className="rounded-xl border border-critical/20 bg-critical-soft/40 p-3">
          <p className="mb-1 text-[10px] font-semibold uppercase tracking-widest text-critical">Before</p>
          <p className={cn("text-sm text-foreground/80", compact && "line-clamp-3")}>{before}</p>
        </div>
      )}
      {before && after && (
        <span className="grid place-items-center text-muted-foreground">
          <ArrowDown className={cn("size-4", compact && "sm:-rotate-90")} />
        </span>
      )}
      {after && (
        <div className={cn("rounded-xl border p-3", kind === "delete" ? "border-muted-foreground/20 bg-muted/50" : "border-success/25 bg-success-soft/50")}>
          <p className={cn("mb-1 flex items-center gap-1 text-[10px] font-semibold uppercase tracking-widest", kind === "delete" ? "text-muted-foreground" : "text-success")}>
            {kind === "delete" && <Trash2 className="size-3" />} After
          </p>
          <p className={cn("text-sm font-medium", compact && "line-clamp-3")}>{after}</p>
        </div>
      )}
    </div>
  );
}

function Card({ e, site, onOpen, onChanged }: { e: FixHistoryEntry; site?: string; onOpen: () => void; onChanged: () => void }) {
  const s = STATE[e.state];
  return (
    <motion.div
      whileHover={{ y: -2 }}
      transition={{ duration: 0.2 }}
      className={cn(
        "group cursor-pointer rounded-2xl border bg-card p-4 shadow-sm transition-shadow hover:shadow-xl",
        e.review?.verdict === "ok" && "border-success/30",
        e.state === "needs_person" && "border-warning/40",
      )}
      onClick={onOpen}
      role="button"
      tabIndex={0}
      onKeyDown={(ev) => (ev.key === "Enter" || ev.key === " ") && onOpen()}
    >
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-2 text-xs">
            <span className={cn("rounded-full px-2 py-0.5 font-semibold", s.chip)}>{s.label}</span>
            {site && <span className="rounded-full bg-muted px-2 py-0.5 font-medium">{site}</span>}
            <span className="text-muted-foreground">{e.issue?.title ?? e.key}</span>
          </p>
          <p className="mt-1.5 truncate text-base font-semibold">{e.issue?.objectTitle ?? e.key}</p>
        </div>
        <span className="flex items-center gap-1 text-xs text-muted-foreground">
          {fmtTime(lastEvent(e))} <ChevronRight className="size-4 transition-transform group-hover:translate-x-0.5" />
        </span>
      </div>

      <div className="mt-3">
        <BeforeAfter e={e} compact />
      </div>
      {e.reason && <Reason text={e.reason} />}

      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted-foreground">
        {e.agent ? (
          <span className="flex items-center gap-1.5"><span className="grid size-5 place-items-center rounded-full bg-brand text-[9px] font-bold text-white">{initials(e.agent)}</span> {e.agent}</span>
        ) : e.fixedAt ? (
          <span className="flex items-center gap-1.5"><Hand className="size-3.5" /> A person</span>
        ) : null}
        {e.lastRunMs != null && e.fixedAt && <span className="flex items-center gap-1"><Timer className="size-3.5" /> took {span(e.lastRunMs, true)}</span>}
        <span className="flex items-center gap-1"><Clock className="size-3.5" /> sent {fmtTime(e.sentAt)}</span>
        {e.identifier && <span className="font-mono">{e.identifier}</span>}
        <span className="ml-auto" onClick={(ev) => ev.stopPropagation()}>
          <Actions e={e} onChanged={onChanged} />
        </span>
      </div>
    </motion.div>
  );
}

function Reason({ text }: { text: string }) {
  return (
    <p className="mt-3 flex items-start gap-2 rounded-xl border border-warning/30 bg-warning-soft/40 p-2.5 text-xs text-warning-ink">
      <Hand className="mt-0.5 size-3.5 shrink-0" />
      <span><b>Why the agent stopped:</b> {text}</span>
    </p>
  );
}

function Actions({ e, onChanged, big = false }: { e: FixHistoryEntry; onChanged: () => void; big?: boolean }) {
  const [busy, setBusy] = useState<"ok" | "wrong" | "done" | "wont" | "retry" | null>(null);
  const [wrong, setWrong] = useState(false);
  const [note, setNote] = useState("");
  const size = big ? "default" : "sm";
  const run = async (kind: "ok" | "wrong" | "done" | "wont" | "retry") => {
    setBusy(kind);
    try {
      if (kind === "ok" || kind === "wrong") await api.wpReview(e.siteId, e.key, kind, note || undefined);
      else if (kind === "retry") await api.wpRetry(e.siteId, e.key);
      else await api.wpAnswer(e.siteId, e.key, kind);
      toast.success(
        kind === "ok" ? "Checked. Marked as looks right." : kind === "wrong" ? `Reopened ${e.identifier ?? "the issue"}: a person will fix it.` : kind === "retry" ? "Given back to the agent." : kind === "done" ? "Marked done. The next audit checks it." : "Closed as won't do.",
      );
      setWrong(false);
      setNote("");
      setTimeout(onChanged, kind === "done" || kind === "wont" || kind === "retry" ? 1500 : 0);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save");
    } finally {
      setBusy(null);
    }
  };
  const spin = (k: typeof busy) => busy === k && <Loader2 className="size-3.5 animate-spin" />;

  if (e.state === "needs_person") {
    return (
      <span className="flex flex-wrap justify-end gap-2">
        <Button size={size} variant="outline" className="gap-1 border-brand/40 text-brand" disabled={busy !== null} onClick={() => void run("retry")}>{spin("retry") || <RotateCcw className="size-3.5" />} Try again</Button>
        <Button size={size} className="gap-1 bg-success text-white hover:bg-success/90" disabled={busy !== null} onClick={() => void run("done")}>{spin("done") || <CheckCircle2 className="size-3.5" />} I fixed it</Button>
        <Button size={size} variant="outline" disabled={busy !== null} onClick={() => void run("wont")}>{spin("wont")} Won&apos;t do</Button>
      </span>
    );
  }
  if (!isDone(e)) return null;
  return (
    <span className="flex flex-col items-end gap-2">
      <span className="flex items-center gap-2">
        {e.review?.verdict === "ok" ? (
          <span className="flex items-center gap-1 rounded-full bg-success-soft px-2.5 py-1 text-xs font-semibold text-success"><CheckCircle2 className="size-3.5" /> Checked {fmtTime(e.review.at)}</span>
        ) : (
          <Button size={size} variant="outline" className="gap-1 border-success/40 text-success hover:bg-success-soft" disabled={busy !== null} onClick={() => void run("ok")}>{spin("ok") || <ThumbsUp className="size-3.5" />} Looks right</Button>
        )}
        <Button size={size} variant="outline" className="gap-1 text-warning-ink" disabled={busy !== null} onClick={() => setWrong(!wrong)}><ThumbsDown className="size-3.5" /> Not right</Button>
      </span>
      <AnimatePresence>
        {wrong && (
          <motion.span initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} className="flex w-full min-w-72 flex-col gap-2 overflow-hidden">
            <Textarea value={note} onChange={(ev) => setNote(ev.target.value)} placeholder="What is wrong? Sent with the issue to Paperclip (optional)" className="min-h-16 text-sm" maxLength={1000} />
            <span className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setWrong(false)}>Cancel</Button>
              <Button size="sm" disabled={busy !== null} onClick={() => void run("wrong")}>{spin("wrong") || <RotateCcw className="size-3.5" />} Reopen</Button>
            </span>
          </motion.span>
        )}
      </AnimatePresence>
    </span>
  );
}

function Detail({ e, site, online, onChanged }: { e: FixHistoryEntry; site?: string; online: boolean; onChanged: () => void }) {
  const s = STATE[e.state];
  const [log, setLog] = useState<string[] | null>(null);
  useEffect(() => {
    setLog(null);
    if (e.lastRunId && online) api.pcRunLog(e.lastRunId).then((r) => setLog(r.lines)).catch(() => setLog([]));
  }, [e.lastRunId, online]);
  const steps: Array<{ label: string; at: string | null; icon: React.ComponentType<{ className?: string }>; note?: string; tone?: string }> = [
    { label: "Found by the audit", at: null, icon: Sparkles, note: e.issue?.found ?? undefined },
    { label: "Sent to Paperclip", at: e.sentAt, icon: ArrowDown, note: e.role ? `Given to the ${e.role} agent` : undefined },
    { label: e.agent ? `Fixed by ${e.agent}` : e.fixedAt ? "Fixed by a person" : "Fixed", at: e.fixedAt, icon: Zap, note: e.lastRunMs != null && e.fixedAt ? `The run took ${span(e.lastRunMs, true)}` : undefined },
    ...(e.reopenedAt ? [{ label: "Reopened", at: e.reopenedAt, icon: RotateCcw, tone: "text-warning-ink" }] : []),
    { label: "Verified by the next audit", at: e.verifiedAt, icon: ShieldCheck, note: e.verifiedAt ? "The problem was gone" : "Waiting for the next daily audit (or press Audit now)" },
    ...(e.review ? [{ label: e.review.verdict === "ok" ? "Checked by you: looks right" : "You marked it not right", at: e.review.at, icon: e.review.verdict === "ok" ? CheckCircle2 : ThumbsDown, note: e.review.note, tone: e.review.verdict === "ok" ? "text-success" : "text-warning-ink" }] : []),
  ];
  return (
    <>
      <SheetHeader className="border-b">
        <p className="flex flex-wrap items-center gap-2 text-xs">
          <span className={cn("rounded-full px-2 py-0.5 font-semibold", s.chip)}>{s.label}</span>
          {site && <span className="rounded-full bg-muted px-2 py-0.5 font-medium">{site}</span>}
          {e.identifier && <a href={e.url} target="_blank" rel="noreferrer noopener" className="font-mono text-muted-foreground hover:underline">{e.identifier} ↗</a>}
        </p>
        <SheetTitle className="text-xl">{e.issue?.objectTitle ?? e.key}</SheetTitle>
        <SheetDescription>{e.issue?.title}</SheetDescription>
      </SheetHeader>
      <div className="space-y-6 p-4">
        <BeforeAfter e={e} />

        {e.reason && <Reason text={e.reason} />}

        {e.summary && (
          <div className="rounded-xl border bg-muted/30 p-3">
            <p className="mb-1 text-xs font-medium text-muted-foreground">{e.agent ? `${e.agent} reported` : "Report"}</p>
            <p className="text-sm">{e.summary}</p>
          </div>
        )}

        <div>
          <p className="mb-3 text-xs font-semibold uppercase tracking-widest text-muted-foreground">Timeline</p>
          <ol className="relative space-y-4 pl-7 before:absolute before:bottom-1 before:left-[11px] before:top-1 before:w-px before:bg-border">
            {steps.map((st, i) => (
              <motion.li key={st.label} initial={{ opacity: 0, x: -6 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: i * 0.06, duration: 0.3, ease: EASE }} className="relative">
                <span className={cn("absolute -left-7 grid size-6 place-items-center rounded-full ring-4 ring-background", st.at || i === 0 ? "bg-success text-white" : "bg-muted text-muted-foreground")}>
                  <st.icon className="size-3" />
                </span>
                <p className={cn("text-sm font-medium", st.tone)}>{st.label}</p>
                <p className="text-xs text-muted-foreground">{i === 0 ? "" : fmtFull(st.at)}</p>
                {st.note && <p className="mt-0.5 text-xs text-muted-foreground">{st.note}</p>}
              </motion.li>
            ))}
          </ol>
        </div>

        {e.lastRunId && (
          <div>
            <p className="mb-2 text-xs font-semibold uppercase tracking-widest text-muted-foreground">Agent log</p>
            {log === null ? <div className="shimmer h-24 rounded-md border bg-zinc-950" /> : <LogStream lines={log.length ? log : ["(no log available)"]} active={false} className="max-h-72 overflow-y-auto [&>div]:whitespace-normal" />}
          </div>
        )}

        <div className="flex flex-wrap gap-3 text-sm">
          {e.issue && !(e.issue.action.startsWith("delete_") && isDone(e)) && (
            <a className="inline-flex items-center gap-1 text-info hover:underline" href={e.issue.url} target="_blank" rel="noreferrer noopener"><ExternalLink className="size-4" /> Open on the blog</a>
          )}
          {e.issue?.editUrl && !(e.issue.action.startsWith("delete_") && isDone(e)) && (
            <a className="inline-flex items-center gap-1 text-info hover:underline" href={e.issue.editUrl} target="_blank" rel="noreferrer noopener"><Pencil className="size-4" /> Edit in WordPress</a>
          )}
          <Link className="inline-flex items-center gap-1 text-info hover:underline" href={`/blogs/${encodeURIComponent(e.siteId)}`}>Open this blog in AuditPilot</Link>
        </div>

        <div className="rounded-xl border p-3">
          <p className="mb-2 text-sm font-medium">{isDone(e) ? "Is this fix right?" : e.state === "needs_person" ? "This one needs you" : "Nothing to do yet"}</p>
          <div className="flex justify-end"><Actions e={e} onChanged={onChanged} big /></div>
        </div>
      </div>
    </>
  );
}

function EmptyHistory() {
  return (
    <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed py-14 text-center">
      <ShieldCheck className="size-10 text-muted-foreground" />
      <p className="font-medium">No fixes yet</p>
      <p className="max-w-md text-sm text-muted-foreground">When agents fix something, it appears here with the exact change, the date and time, and buttons to confirm it.</p>
    </div>
  );
}

export function OfflineBanner({ url }: { url: string }) {
  return (
    <div className="flex flex-wrap items-start gap-3 rounded-2xl border border-warning/40 bg-warning-soft/60 p-4 text-sm">
      <PlugZap className="mt-0.5 size-5 shrink-0 text-warning-ink" />
      <div className="min-w-0 flex-1">
        <p className="font-semibold text-warning-ink">Paperclip is not running ({url})</p>
        <p className="mt-0.5 text-muted-foreground">
          Nothing can be sent or fixed until it runs. The statuses below are the last ones AuditPilot saw. Start it in a terminal with <code className="rounded bg-background px-1.5 py-0.5 font-mono text-xs">npx paperclipai run</code>; this page updates by itself.
        </p>
      </div>
    </div>
  );
}
