"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { CheckCircle2, Copy, ExternalLink, Loader2, PlugZap, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SectionCard } from "@/components/common/section-card";
import { ErrorState } from "@/components/common/error-state";
import { LoadingSkeleton } from "@/components/common/loading-skeleton";
import { useApi } from "@/hooks/use-api";
import { api, type IntegrationStatus } from "@/lib/api";
import { cn } from "@/lib/utils";

function Status({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium", ok ? "bg-success-soft text-success" : "bg-muted text-muted-foreground")}>
      {ok ? <CheckCircle2 className="size-3" /> : <XCircle className="size-3" />} {label}
    </span>
  );
}

function Field({ label, hint, children }: { label: string; hint?: React.ReactNode; children: React.ReactNode }) {
  return (
    <label className="block space-y-1.5">
      <span className="text-sm font-medium">{label}</span>
      {children}
      {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
    </label>
  );
}

function useAction() {
  const [busy, setBusy] = useState<string | null>(null);
  const run = async <T,>(name: string, fn: () => Promise<T>, ok?: (r: T) => string) => {
    setBusy(name);
    try {
      const r = await fn();
      if (ok) toast.success(ok(r));
      return r;
    } catch (e) {
      toast.error((e as Error).message);
      return null;
    } finally {
      setBusy(null);
    }
  };
  const spin = (name: string) => (busy === name ? <Loader2 className="size-4 animate-spin" /> : null);
  return { busy, run, spin };
}

function SemrushCard({ s, onChange }: { s: IntegrationStatus; onChange: (s: IntegrationStatus) => void }) {
  const [key, setKey] = useState("");
  const { busy, run, spin } = useAction();
  return (
    <SectionCard title="Semrush" description="Monthly searches and search intent for each post's main search phrase." actions={<Status ok={s.semrush.configured} label={s.semrush.configured ? `Key saved ${s.semrush.hint ?? ""}` : "Not connected"} />}>
      <ol className="mb-4 list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
        <li>Sign in to <a className="underline" href="https://www.semrush.com/accounts/subscription-info/api-units" target="_blank" rel="noreferrer">Semrush → Subscription info → API units</a>.</li>
        <li>Copy the API key and paste it below. The API needs the Semrush Business plan or bought API units.</li>
        <li>Each new phrase costs about 10 API units. AuditPilot remembers results for 30 days, so the same phrase is not paid for twice.</li>
      </ol>
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-64 flex-1"><Field label="API key"><Input type="password" autoComplete="off" value={key} placeholder={s.semrush.configured ? "Paste a new key to replace the saved one" : "Paste your Semrush API key"} onChange={(e) => setKey(e.target.value)} /></Field></div>
        <Button disabled={!key.trim() || busy !== null} onClick={async () => { const r = await run("save", () => api.integrationSave("semrush", { apiKey: key }), () => "Semrush key saved."); if (r) { onChange(r); setKey(""); } }}>{spin("save")} Save</Button>
        <Button variant="outline" disabled={!s.semrush.configured || busy !== null} onClick={() => run("test", () => api.integrationTest("semrush"), (r) => r.message)}>{spin("test")} Test connection</Button>
        {s.semrush.configured && <Button variant="ghost" disabled={busy !== null} onClick={async () => { const r = await run("rm", () => api.integrationRemove("semrush"), () => "Semrush key removed."); if (r) onChange(r); }}>Remove</Button>}
      </div>
    </SectionCard>
  );
}

function KeywordPlannerCard({ s, onChange }: { s: IntegrationStatus; onChange: (s: IntegrationStatus) => void }) {
  const kp = s.keywordPlanner;
  const [f, setF] = useState({ developerToken: "", clientId: "", clientSecret: "", customerId: kp.customerId ?? "", loginCustomerId: kp.loginCustomerId ?? "" });
  const { busy, run, spin } = useAction();
  const [origin, setOrigin] = useState("http://localhost:3000");
  useEffect(() => setOrigin(window.location.origin), []);
  const redirect = `${origin}/api/integrations/google-ads/callback`;
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  const save = async () => {
    const body = Object.fromEntries(Object.entries(f).filter(([k, v]) => v.trim() || k === "loginCustomerId"));
    const r = await run("save", () => api.integrationSave("keyword-planner", body), () => "Saved. Now click Connect Google Ads.");
    if (r) {
      onChange(r);
      setF({ ...f, developerToken: "", clientId: "", clientSecret: "" });
    }
  };
  return (
    <SectionCard
      title="Google Keyword Planner"
      description="Google's own monthly search numbers, through the Google Ads API (free; needs a Google Ads account)."
      actions={<Status ok={kp.connected} label={kp.connected ? "Connected" : kp.configured ? "Keys saved, not signed in" : "Not connected"} />}
    >
      <details className="mb-4 rounded-lg border p-3 text-sm" open={!kp.configured}>
        <summary className="cursor-pointer font-medium">How to set it up (one time, about 15 minutes)</summary>
        <ol className="mt-3 list-decimal space-y-2 pl-5 text-muted-foreground">
          <li><b className="text-foreground">Developer token.</b> In a Google Ads <i>manager</i> account, open <a className="underline" href="https://ads.google.com/aw/apicenter" target="_blank" rel="noreferrer">Tools → API Center</a>, accept the terms and copy the developer token. Apply for <b>Basic access</b>: a new token only works with test accounts, and test accounts have no search volumes.</li>
          <li><b className="text-foreground">Google Cloud.</b> In <a className="underline" href="https://console.cloud.google.com/apis/library/googleads.googleapis.com" target="_blank" rel="noreferrer">Google Cloud</a>, enable the <b>Google Ads API</b>. Set up the OAuth consent screen and add your Google account as a test user.</li>
          <li>
            <b className="text-foreground">OAuth client.</b> In <a className="underline" href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noreferrer">Credentials</a>, create an OAuth client ID of type <b>Web application</b>, with this authorised redirect URI:
            <span className="mt-1 flex items-center gap-2"><code className="break-all rounded bg-muted px-1.5 py-0.5 text-xs text-foreground">{redirect}</code><Button size="sm" variant="ghost" className="h-7" onClick={() => { void navigator.clipboard?.writeText(redirect); toast.success("Copied."); }}><Copy className="size-3.5" /></Button></span>
          </li>
          <li><b className="text-foreground">Customer ID.</b> The 10-digit ID at the top of the Google Ads account you use Keyword Planner in. If you reach it through a manager account, also enter the manager&apos;s ID.</li>
          <li>Fill in the form below, click <b>Save</b>, then <b>Connect Google Ads</b> and allow access.</li>
        </ol>
      </details>
      <div className="grid gap-3 md:grid-cols-2">
        <Field label="Developer token" hint={kp.developerTokenHint ? `Saved: ${kp.developerTokenHint}` : undefined}><Input type="password" autoComplete="off" value={f.developerToken} onChange={set("developerToken")} placeholder={kp.developerTokenHint ? "Leave empty to keep" : ""} /></Field>
        <Field label="Customer ID" hint="e.g. 123-456-7890"><Input value={f.customerId} onChange={set("customerId")} /></Field>
        <Field label="OAuth client ID" hint={kp.clientIdHint ? `Saved: ${kp.clientIdHint}` : "Ends in .apps.googleusercontent.com"}><Input autoComplete="off" value={f.clientId} onChange={set("clientId")} placeholder={kp.clientIdHint ? "Leave empty to keep" : ""} /></Field>
        <Field label="OAuth client secret"><Input type="password" autoComplete="off" value={f.clientSecret} onChange={set("clientSecret")} placeholder={kp.configured ? "Leave empty to keep" : ""} /></Field>
        <Field label="Manager account ID (optional)" hint="Only if you sign in through a manager account."><Input value={f.loginCustomerId} onChange={set("loginCustomerId")} /></Field>
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button disabled={busy !== null} onClick={save}>{spin("save")} Save</Button>
        <Button asChild variant={kp.configured && !kp.connected ? "default" : "outline"} disabled={!kp.configured}>
          <a href={kp.configured ? "/api/integrations/google-ads/connect" : undefined} aria-disabled={!kp.configured}><PlugZap className="size-4" /> {kp.connected ? "Connect again" : "Connect Google Ads"}</a>
        </Button>
        <Button variant="outline" disabled={!kp.connected || busy !== null} onClick={() => run("test", () => api.integrationTest("keyword-planner"), (r) => r.message)}>{spin("test")} Test connection</Button>
        {kp.configured && <Button variant="ghost" disabled={busy !== null} onClick={async () => { const r = await run("rm", () => api.integrationRemove("keyword-planner"), () => "Keyword Planner removed."); if (r) onChange(r); }}>Remove</Button>}
      </div>
    </SectionCard>
  );
}

export function IntegrationsCard() {
  const { data, error, reload, setData } = useApi(() => api.integrations(), []);
  const { run } = useAction();
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (q.get("ads") === "connected") toast.success("Google Ads connected. Click Test connection to check it.");
    if (q.get("ads_error")) toast.error(q.get("ads_error"));
    if (q.has("ads") || q.has("ads_error")) window.history.replaceState(null, "", `${window.location.pathname}#integrations`);
  }, []);
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return <LoadingSkeleton variant="panel" />;
  return (
    <div className="space-y-4">
      <SectionCard title="Keyword data for automatic verification" description="AuditPilot checks every blog post by itself after each daily audit. These connections give it the data it needs.">
        <div className="grid gap-3 md:grid-cols-3">
          {[
            { name: "Google Search Console", ok: data.searchConsole.configured, what: "Searches, clicks, CTR, position and URL Inspection", link: "/settings#gsc" },
            { name: "Semrush", ok: data.semrush.configured, what: "Monthly searches and search intent", link: null },
            { name: "Google Keyword Planner", ok: data.keywordPlanner.connected, what: "Google's monthly search numbers", link: null },
          ].map((c) => (
            <div key={c.name} className="rounded-xl border p-3">
              <div className="flex items-center justify-between gap-2"><p className="font-medium">{c.name}</p><Status ok={c.ok} label={c.ok ? "Connected" : "Not connected"} /></div>
              <p className="mt-1 text-xs text-muted-foreground">{c.what}</p>
              {c.link && !c.ok && <Link href={c.link} className="mt-2 inline-flex items-center gap-1 text-xs underline">Set it up <ExternalLink className="size-3" /></Link>}
            </div>
          ))}
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-3 text-sm">
          <span className="font-medium">Country for search volume</span>
          <Select value={data.country} onValueChange={async (v) => { const r = await run("country", () => api.integrationsCountry(v), () => "Country saved."); if (r) setData(r); }}>
            <SelectTrigger className="w-56"><SelectValue /></SelectTrigger>
            <SelectContent>{data.countries.map((c) => <SelectItem key={c.code} value={c.code}>{c.name}</SelectItem>)}</SelectContent>
          </Select>
        </div>
      </SectionCard>
      <SemrushCard s={data} onChange={setData} />
      <KeywordPlannerCard s={data} onChange={setData} />
      <p className="text-xs text-muted-foreground">Keys are stored on this computer in <code>data/integrations/keys.json</code> (only this app can read it, ignored by Git) and are never shown again.</p>
    </div>
  );
}
