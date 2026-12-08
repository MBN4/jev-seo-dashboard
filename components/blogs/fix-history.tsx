"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { toast } from "sonner";
import { CheckCircle2, Clock, ExternalLink, Hand, Loader2, Pencil, RotateCcw, ShieldCheck, ThumbsDown, ThumbsUp, Wrench, XCircle, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { FilterChip } from "@/components/common/filter-chip";
import { CountUp, EASE } from "@/components/motion/primitives";
import { api, type FixHistoryEntry } from "@/lib/api";
import { cn } from "@/lib/utils";
import { span } from "./live";

const STATE: Record<FixHistoryEntry["state"], { label: string; icon: React.ComponentType<{ className?: string }>; cls: string }> = {
  verified: { label: "Verified by audit", icon: ShieldCheck, cls: "bg-success-soft text-success" },
  fixed: { label: "Fixed, next audit checks", icon: Zap, cls: "bg-success-soft text-success" },
  reopened: { label: "Reopened", icon: RotateCcw, cls: "bg-warning-soft text-warning-ink" },
  needs_person: { label: "Needs a person", icon: Hand, cls: "bg-warning-soft text-warning-ink" },
  wont_do: { label: "Won't do", icon: XCircle, cls: "bg-muted text-muted-foreground" },
  in_progress: { label: "Agent working", icon: Wrench, cls: "bg-brand-soft text-brand" },
  queued: { label: "Queued", icon: Clock, cls: "bg-info-soft text-info" },
};

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—");
const done = (e: FixHistoryEntry) => e.state === "verified" || e.state === "fixed";

type Filter = "all" | "check" | "checked" | "attention";

/**
 * Fix history of one blog: every issue sent to Paperclip, what the agent changed and when, whether
 * the next audit confirmed it, and the admin's own check ("Looks right" / "Not right" → reopens).
 */
export function FixHistory({ siteId }: { siteId: string }) {
  const [entries, setEntries] = useState<FixHistoryEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const load = useCallback(() => {
    api
      .wpHistory(siteId)
      .then((r) => {
        setEntries(r.entries);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  }, [siteId]);
  useEffect(() => {
    load();
    const t = setInterval(load, 10_000);
    return () => clearInterval(t);
  }, [load]);

  const counts = useMemo(() => {
    const e = entries ?? [];
    return {
      fixed: e.filter(done).length,
      verified: e.filter((x) => x.state === "verified").length,
      checked: e.filter((x) => x.review).length,
      toCheck: e.filter((x) => done(x) && !x.review).length,
      attention: e.filter((x) => x.state === "needs_person" || x.state === "reopened").length,
    };
  }, [entries]);

  if (!entries) return <div className="shimmer h-40 rounded-xl border bg-card">{error && <p className="p-4 text-sm text-muted-foreground">{error}</p>}</div>;
  if (entries.length === 0) return <p className="py-8 text-center text-sm text-muted-foreground">Nothing has been sent to Paperclip for this blog yet. Fixes show up here with date, time and exactly what changed.</p>;

  const shown = entries.filter((e) =>
    filter === "check" ? done(e) && !e.review : filter === "checked" ? Boolean(e.review) : filter === "attention" ? e.state === "needs_person" || e.state === "reopened" : true,
  );

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          ["Fixed by agents", counts.fixed, "text-success"],
          ["Verified by audit", counts.verified, "text-success"],
          ["Waiting for your check", counts.toCheck, "text-info"],
          ["Checked by you", counts.checked, "text-foreground"],
        ].map(([l, v, c]) => (
          <div key={l as string} className="rounded-xl border bg-background p-3">
            <p className="text-xs text-muted-foreground">{l}</p>
            <p className={cn("text-2xl font-semibold", c as string)}><CountUp value={v as number} /></p>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <FilterChip active={filter === "all"} onClick={() => setFilter("all")}>All {entries.length}</FilterChip>
        <FilterChip active={filter === "check"} onClick={() => setFilter("check")}>To check {counts.toCheck}</FilterChip>
        <FilterChip active={filter === "checked"} onClick={() => setFilter("checked")}>Checked {counts.checked}</FilterChip>
        <FilterChip active={filter === "attention"} onClick={() => setFilter("attention")}>Needs attention {counts.attention}</FilterChip>
      </div>
      <ol className="space-y-3">
        <AnimatePresence initial={false}>
          {shown.map((e, n) => (
            <motion.li key={e.key} layout initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.3, ease: EASE, delay: Math.min(n, 10) * 0.03 }}>
              <Entry e={e} siteId={siteId} onChanged={load} />
            </motion.li>
          ))}
        </AnimatePresence>
        {shown.length === 0 && <li className="py-6 text-center text-sm text-muted-foreground">Nothing here.</li>}
      </ol>
    </div>
  );
}

function Entry({ e, siteId, onChanged }: { e: FixHistoryEntry; siteId: string; onChanged: () => void }) {
  const st = STATE[e.state];
  const [wrong, setWrong] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<"ok" | "wrong" | "done" | "wont" | null>(null);
  const answer = async (a: "done" | "wont") => {
    setBusy(a);
    try {
      await api.wpAnswer(siteId, e.key, a);
      toast.success(a === "done" ? "Marked done. The next audit checks the change." : "Closed as won't do.");
      setTimeout(onChanged, 1500);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not answer");
    } finally {
      setBusy(null);
    }
  };
  const review = async (verdict: "ok" | "wrong") => {
    setBusy(verdict);
    try {
      await api.wpReview(siteId, e.key, verdict, note || undefined);
      toast.success(verdict === "ok" ? "Marked as checked." : `Reopened ${e.identifier ?? "the issue"} in Paperclip with your note.`);
      setWrong(false);
      setNote("");
      onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save");
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className={cn("rounded-xl border bg-card p-4", e.review?.verdict === "ok" && "border-success/30")}>
      <div className="flex flex-wrap items-start gap-3">
        <span className={cn("grid size-9 shrink-0 place-items-center rounded-full", st.cls)}><st.icon className="size-4" /></span>
        <div className="min-w-0 flex-1">
          <p className="font-medium">
            {e.issue ? <>{e.issue.objectTitle} <span className="font-normal text-muted-foreground">· {e.issue.title}</span></> : e.key}
          </p>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <span className={cn("rounded-full px-2 py-0.5 font-medium", st.cls)}>{st.label}</span>
            <a href={e.url} target="_blank" rel="noreferrer noopener" className="hover:underline">{e.identifier ?? "Paperclip"}</a>
            {e.role && <span>· {e.role}</span>}
          </p>
        </div>
        {!(e.issue?.action.startsWith("delete_") && done(e)) && <div className="flex shrink-0 gap-3 text-xs">
          {e.issue && e.issue.objectType !== "category" && e.issue.objectType !== "post_tag" && (
            <a className="inline-flex items-center gap-1 text-info hover:underline" href={e.issue.url} target="_blank" rel="noreferrer noopener"><ExternalLink className="size-3" /> Open</a>
          )}
          {e.issue?.editUrl && <a className="inline-flex items-center gap-1 text-info hover:underline" href={e.issue.editUrl} target="_blank" rel="noreferrer noopener"><Pencil className="size-3" /> Edit in WordPress</a>}
        </div>}
      </div>

      {e.summary && (
        <div className="mt-3 rounded-lg border-l-2 border-success bg-success-soft/40 px-3 py-2 text-sm">
          <p className="text-xs font-medium text-muted-foreground">What {e.agent ?? "the agent"} changed</p>
          <p className="mt-0.5 break-words">{e.summary}</p>
        </div>
      )}

      <dl className="mt-3 grid gap-x-6 gap-y-1 text-xs sm:grid-cols-3">
        <div><dt className="text-muted-foreground">Sent to Paperclip</dt><dd className="tabular">{when(e.sentAt)}</dd></div>
        <div>
          <dt className="text-muted-foreground">Fixed{e.agent ? ` by ${e.agent}` : ""}</dt>
          <dd className="tabular">{when(e.fixedAt)}{e.fixedAt && e.lastRunMs != null ? ` · took ${span(e.lastRunMs, true)}` : ""}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">{e.state === "reopened" ? "Reopened" : "Verified by audit"}</dt>
          <dd className="tabular">{e.state === "reopened" ? when(e.reopenedAt) : when(e.verifiedAt)}</dd>
        </div>
      </dl>

      <div className="mt-3 flex flex-wrap items-center gap-2 border-t pt-3">
        {e.review ? (
          <p className={cn("flex items-center gap-1.5 text-xs font-medium", e.review.verdict === "ok" ? "text-success" : "text-warning-ink")}>
            {e.review.verdict === "ok" ? <CheckCircle2 className="size-3.5" /> : <RotateCcw className="size-3.5" />}
            {e.review.verdict === "ok" ? "Checked by you" : "You reopened it"} · {when(e.review.at)}
            {e.review.note && <span className="font-normal text-muted-foreground">· “{e.review.note}”</span>}
          </p>
        ) : done(e) ? (
          <p className="text-xs text-muted-foreground">Open the page or WordPress, look at the change, then:</p>
        ) : e.state === "needs_person" ? (
          <p className="text-xs text-warning-ink">Make the change in WordPress, then press Done. The next audit checks it.</p>
        ) : null}
        {e.state === "needs_person" && (
          <div className="ml-auto flex gap-2">
            <Button size="sm" variant="outline" className="h-7 gap-1 text-success" disabled={busy !== null} onClick={() => void answer("done")}>
              {busy === "done" ? <Loader2 className="size-3.5 animate-spin" /> : <CheckCircle2 className="size-3.5" />} Done
            </Button>
            <Button size="sm" variant="outline" className="h-7" disabled={busy !== null} onClick={() => void answer("wont")}>
              {busy === "wont" && <Loader2 className="size-3.5 animate-spin" />} Won&apos;t do
            </Button>
          </div>
        )}
        {done(e) && (
          <div className="ml-auto flex gap-2">
            {e.review?.verdict !== "ok" && (
              <Button size="sm" variant="outline" className="h-7 gap-1 text-success" disabled={busy !== null} onClick={() => void review("ok")}>
                {busy === "ok" ? <Loader2 className="size-3.5 animate-spin" /> : <ThumbsUp className="size-3.5" />} Looks right
              </Button>
            )}
            <Button size="sm" variant="outline" className="h-7 gap-1 text-warning-ink" disabled={busy !== null} onClick={() => setWrong(!wrong)}>
              <ThumbsDown className="size-3.5" /> Not right
            </Button>
          </div>
        )}
      </div>
      <AnimatePresence>
        {wrong && (
          <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} className="overflow-hidden">
            <div className="mt-3 space-y-2">
              <Textarea value={note} onChange={(ev) => setNote(ev.target.value)} placeholder="What is wrong? (optional, sent to the agent's issue in Paperclip)" className="min-h-16 text-sm" maxLength={1000} />
              <div className="flex justify-end gap-2">
                <Button size="sm" variant="ghost" onClick={() => setWrong(false)}>Cancel</Button>
                <Button size="sm" disabled={busy !== null} onClick={() => void review("wrong")}>
                  {busy === "wrong" ? <Loader2 className="size-3.5 animate-spin" /> : <RotateCcw className="size-3.5" />} Reopen for another fix
                </Button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
