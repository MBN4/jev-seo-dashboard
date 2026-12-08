"use client";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { ChevronRight, Loader2, Newspaper, Plus, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PageHeader } from "@/components/common/page-header";
import { SectionCard } from "@/components/common/section-card";
import { EmptyState } from "@/components/common/empty-state";
import { ErrorState } from "@/components/common/error-state";
import { LoadingSkeleton } from "@/components/common/loading-skeleton";
import { useApi } from "@/hooks/use-api";
import { api } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Countdown } from "@/components/blogs/live";

function ConnectForm({ onDone }: { onDone: () => void }) {
  const [v, setV] = useState({ name: "", url: "", username: "", appPassword: "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const { site } = await api.wpAdd({ ...v, name: v.name || undefined });
      toast.success(`${site.name} connected`);
      setV({ name: "", url: "", username: "", appPassword: "" });
      onDone();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not connect");
    } finally {
      setBusy(false);
    }
  };
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement>) => setV({ ...v, [k]: e.target.value });
  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="grid gap-3 md:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="wp-url">Blog address</Label>
          <Input id="wp-url" required value={v.url} onChange={set("url")} placeholder="https://blogs.theclustox.com/clustox/" />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="wp-name">Name (optional)</Label>
          <Input id="wp-name" value={v.name} onChange={set("name")} placeholder="Clustox blog" />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="wp-user">WordPress username</Label>
          <Input id="wp-user" required autoComplete="off" value={v.username} onChange={set("username")} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="wp-pass">Application password</Label>
          <Input id="wp-pass" required type="password" autoComplete="off" value={v.appPassword} onChange={set("appPassword")} placeholder="xxxx xxxx xxxx xxxx xxxx xxxx" />
        </div>
      </div>
      <div className="flex gap-3 rounded-lg border bg-info-soft/50 p-3 text-xs text-muted-foreground">
        <ShieldCheck className="size-4 shrink-0 text-info" aria-hidden />
        <p>
          Create the application password in WordPress under <b>Users → Profile → Application Passwords</b>. It is not your login password and you can revoke it at any time.
          AuditPilot tests it before saving, keeps it on this machine only (file mode 600) and never shows it again.
        </p>
      </div>
      {err && <p className="text-sm text-critical">{err}</p>}
      <Button type="submit" disabled={busy}>
        {busy ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />} Test and connect
      </Button>
    </form>
  );
}

const TIERS = ["P0", "P1", "P2", "Weekly"] as const;
const TIER_CLS: Record<string, string> = { P0: "bg-critical text-white", P1: "bg-critical-soft text-critical", P2: "bg-warning-soft text-warning-ink", Weekly: "bg-muted text-muted-foreground" };

export default function BlogsPage() {
  const { data, error, reload } = useApi(() => api.wpSites(), []);
  const [adding, setAdding] = useState(false);
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return <LoadingSkeleton variant="panel" />;
  const showForm = adding || data.sites.length === 0;
  return (
    <div className="space-y-6">
      <PageHeader
        title="Blogs"
        description="WordPress blogs checked post by post: thin content, meta descriptions, images, broken links. Send what needs fixing to your Paperclip team."
        actions={!showForm && <Button onClick={() => setAdding(true)}><Plus className="size-4" /> Connect a blog</Button>}
      />
      {showForm && (
        <SectionCard title="Connect a WordPress blog" description="For a multisite, connect each blog separately (for example /clustox/, /tellbear/).">
          <ConnectForm onDone={() => { setAdding(false); reload(); }} />
        </SectionCard>
      )}
      {data.sites.length === 0 ? (
        <EmptyState icon={Newspaper} title="No blogs connected yet" description="Connect a blog above to audit it." />
      ) : (
        <ul className="surface divide-y overflow-hidden">
          {data.sites.map((s) => (
            <li key={s.id}>
              <Link href={`/blogs/${encodeURIComponent(s.id)}`} className="flex flex-wrap items-center gap-4 px-4 py-3 hover:bg-muted/40 sm:flex-nowrap">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold">{s.name}</p>
                  <p className="truncate text-xs text-muted-foreground">{s.url}</p>
                  <p className="text-[11px] text-muted-foreground">Next audit in <Countdown to={s.nextAuditAt} /> · auto-fix {s.autoFix ? "on" : "off"}</p>
                </div>
                {s.lastAudit ? (
                  <>
                    <div className="flex gap-1">
                      {TIERS.filter((t) => s.lastAudit!.byTier[t]).map((t) => (
                        <span key={t} className={cn("rounded px-1.5 py-0.5 font-mono text-[0.65rem] font-semibold", TIER_CLS[t])}>{t === "Weekly" ? "WK" : t} {s.lastAudit!.byTier[t]}</span>
                      ))}
                    </div>
                    <div className="w-40 text-right text-xs text-muted-foreground">
                      <p className="text-sm font-semibold text-foreground tabular-nums">{s.lastAudit.issues} issue{s.lastAudit.issues === 1 ? "" : "s"}</p>
                      {s.lastAudit.counts.posts} posts · {formatDate(s.lastAudit.at)}
                    </div>
                  </>
                ) : (
                  <span className="text-xs text-muted-foreground">Not audited yet</span>
                )}
                <ChevronRight className="size-4 text-muted-foreground" />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
