"use client";
import Link from "next/link";
import { use, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { AlertTriangle, ArrowRight, CheckCircle2, ExternalLink, Loader2, Pencil, RefreshCw, Send, ShieldAlert, Trash2 } from "lucide-react";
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
import { api, type PcSent } from "@/lib/api";
import { formatDate } from "@/lib/format";
import type { WpIssue } from "@/lib/wp-checks";
import { cn } from "@/lib/utils";

const TIER_CLS: Record<string, string> = { P0: "bg-critical text-white", P1: "bg-critical-soft text-critical", P2: "bg-warning-soft text-warning-ink", Weekly: "bg-muted text-muted-foreground", Manual: "bg-muted text-muted-foreground", Ignore: "bg-muted text-muted-foreground" };
const TIER_ORDER: Record<string, number> = { P0: 0, P1: 1, P2: 2, Weekly: 3, Manual: 4, Ignore: 5 };

const PC_STATUS: Record<string, { label: string; cls: string }> = {
  backlog: { label: "Backlog", cls: "bg-muted text-muted-foreground" },
  todo: { label: "Sent: waiting", cls: "bg-info-soft text-info" },
  in_progress: { label: "Agent working", cls: "bg-info-soft text-info" },
  in_review: { label: "Needs a person", cls: "bg-warning-soft text-warning-ink" },
  blocked: { label: "Needs a person", cls: "bg-warning-soft text-warning-ink" },
  done: { label: "Agent says fixed", cls: "bg-success-soft text-success" },
  cancelled: { label: "Won't do", cls: "bg-muted text-muted-foreground" },
  unreachable: { label: "Paperclip offline", cls: "bg-muted text-muted-foreground" },
};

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

function IssueRow({ i, sent, approved, selected, onSelect, onApprove }: {
  i: WpIssue;
  sent?: PcSent;
  approved: boolean;
  selected: boolean;
  onSelect: (v: boolean) => void;
  onApprove: (v: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const live = sent && !sent.closedAt;
  const st = sent?.closedAt ? { label: "Verified fixed", cls: "bg-success-soft text-success" } : sent ? (PC_STATUS[sent.status] ?? { label: sent.status, cls: "bg-muted" }) : null;
  const sendable = !live && (!i.requiresApproval || approved);
  return (
    <li className="border-b last:border-b-0">
      <div className="flex items-start gap-3 px-4 py-3">
        <Checkbox className="mt-0.5" checked={selected && sendable} disabled={!sendable} onCheckedChange={(v) => onSelect(v === true)} aria-label={`Select ${i.object.title}`} />
        <span className={cn("mt-0.5 shrink-0 rounded px-1.5 py-0.5 font-mono text-[0.65rem] font-semibold", TIER_CLS[i.tier])}>{i.tier === "Weekly" ? "WK" : i.tier}</span>
        <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setOpen(!open)} aria-expanded={open}>
          <p className="truncate text-sm font-medium hover:underline">{i.object.title}</p>
          <p className="text-xs text-muted-foreground">{i.found}</p>
        </button>
        {i.requiresApproval && !live && (
          <label className={cn("flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1 text-xs", approved ? "border-critical/40 bg-critical-soft text-critical" : "text-muted-foreground")}>
            <Checkbox checked={approved} onCheckedChange={(v) => onApprove(v === true)} aria-label={`Approve deleting ${i.object.title}`} />
            <Trash2 className="size-3" /> {approved ? "Deletion approved" : "Approve deletion"}
          </label>
        )}
        {st && (
          <a href={sent!.url} target="_blank" rel="noreferrer noopener" className={cn("inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[0.7rem] font-medium", st.cls)} title="Open in Paperclip">
            {sent!.identifier ?? "Paperclip"} · {st.label}
          </a>
        )}
      </div>
      {open && (
        <div className="space-y-3 border-t bg-muted/20 px-4 py-3 pl-14">
          <p className="text-sm"><b>Do this:</b> {i.todo}</p>
          <FixLine fix={i.fix} />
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

export default function BlogDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const { data, error, reload, setData } = useApi(() => api.wpSite(id), [id]);
  const [check, setCheck] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [busy, setBusy] = useState<"audit" | "send" | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);

  const issues = useMemo(() => [...(data?.audit?.issues ?? [])].sort((a, b) => TIER_ORDER[a.tier] - TIER_ORDER[b.tier] || a.check.localeCompare(b.check)), [data]);
  const byCheck = useMemo(() => {
    const m = new Map<string, WpIssue[]>();
    for (const i of issues) m.set(i.check, [...(m.get(i.check) ?? []), i]);
    return m;
  }, [issues]);

  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return <LoadingSkeleton variant="panel" />;
  const { site, audit, approvals, paperclip, checks } = data;
  const sent = paperclip.sent;
  const isSendable = (i: WpIssue) => !(sent[i.key] && !sent[i.key].closedAt) && (!i.requiresApproval || Boolean(approvals[i.key]));
  const sendable = issues.filter(isSendable);
  const selection = picked ?? new Set(sendable.map((i) => i.key));
  const toSend = sendable.filter((i) => selection.has(i.key));
  const awaiting = issues.filter((i) => i.requiresApproval && !approvals[i.key] && !(sent[i.key] && !sent[i.key].closedAt)).length;
  const shown = check ? byCheck.get(check) ?? [] : issues;

  const runAudit = async () => {
    setBusy("audit");
    try {
      const r = await api.wpAudit(id);
      const extra = [r.paperclip.verified.length && `${r.paperclip.verified.length} verified fixed in Paperclip`, r.paperclip.reopened.length && `${r.paperclip.reopened.length} reopened`].filter(Boolean).join(", ");
      toast.success(`Audit done: ${r.issues} issue${r.issues === 1 ? "" : "s"}${extra ? ` · ${extra}` : ""}`);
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
              {busy === "send" ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />} Send {toSend.length} to Paperclip
            </Button>
          </div>
        }
      />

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
          {audit.notes.map((n) => (
            <p key={n} className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning-soft/50 p-3 text-sm text-warning-ink"><AlertTriangle className="mt-0.5 size-4 shrink-0" /> {n}</p>
          ))}
          {awaiting > 0 && (
            <div className="flex flex-wrap items-center gap-3 rounded-lg border border-critical/30 bg-critical-soft/40 p-3 text-sm">
              <ShieldAlert className="size-4 text-critical" />
              <p className="flex-1">{awaiting} deletion{awaiting === 1 ? "" : "s"} wait for your approval. Nothing is deleted until you tick <b>Approve deletion</b>.</p>
            </div>
          )}

          <SectionCard
            title="What needs fixing"
            description={`Checked ${formatDate(audit.at)}. Click an issue to see the exact fix. Ticked issues are sent to Paperclip.`}
          >
            <div className="mb-3 flex flex-wrap gap-2">
              <FilterChip active={check === null} onClick={() => setCheck(null)}>All {issues.length}</FilterChip>
              {[...byCheck.entries()].map(([k, list]) => (
                <FilterChip key={k} active={check === k} onClick={() => setCheck(check === k ? null : k)}>
                  {checks[k]?.title ?? k} {list.length}
                </FilterChip>
              ))}
            </div>
            {check && checks[check] && <p className="mb-3 text-sm text-muted-foreground"><b className="text-foreground">Why it matters:</b> {checks[check].why}</p>}
            {shown.length === 0 ? (
              <p className="flex items-center gap-2 py-6 text-sm text-success"><CheckCircle2 className="size-4" /> Nothing to fix. Well done.</p>
            ) : (
              <ul className="-mx-4 -mb-4 border-t">
                {shown.map((i) => (
                  <IssueRow
                    key={i.key}
                    i={i}
                    sent={sent[i.key]}
                    approved={Boolean(approvals[i.key])}
                    selected={selection.has(i.key)}
                    onSelect={(v) => select(i.key, v)}
                    onApprove={(v) => approve([i.key], v)}
                  />
                ))}
              </ul>
            )}
          </SectionCard>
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
