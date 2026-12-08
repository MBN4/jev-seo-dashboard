"use client";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { CheckCircle2, Loader2, PlugZap, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SectionCard } from "@/components/common/section-card";
import { LoadingSkeleton } from "@/components/common/loading-skeleton";
import { ErrorState } from "@/components/common/error-state";
import { useApi } from "@/hooks/use-api";
import { api, type PcDirectory } from "@/lib/api";

const ROLES = [
  { key: "Content", label: "Content", help: "Meta descriptions, thin posts, duplicate titles, sample content, empty categories" },
  { key: "Media", label: "Media", help: "Missing alt text, unused images (deleted only after you approve)" },
  { key: "Technical", label: "Technical", help: "Broken internal links" },
] as const;

/** Settings → Paperclip: where Paperclip runs, which company, and which agent handles each role. */
export function PaperclipCard() {
  const { data, error, reload, setData } = useApi(() => api.pcSettings(), []);
  const [url, setUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [dir, setDir] = useState<PcDirectory | null>(null);
  const [dirError, setDirError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadDir = async () => {
    setBusy(true);
    try {
      setDir(await api.pcDirectory());
      setDirError(null);
    } catch (e) {
      setDir(null);
      setDirError(e instanceof Error ? e.message : "Cannot reach Paperclip");
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (data) {
      setUrl(data.url);
      void loadDir();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(data)]);

  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (!data) return <LoadingSkeleton variant="panel" />;

  const save = async (body: Parameters<typeof api.pcSave>[0], msg: string) => {
    try {
      const s = await api.pcSave(body);
      setData(s);
      toast.success(msg);
      if (body.url !== undefined || body.companyId !== undefined || body.apiKey !== undefined) await loadDir();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not save");
    }
  };

  return (
    <div className="space-y-4">
      <SectionCard
        title="Paperclip connection"
        description={
          <>
            AuditPilot sends blog issues to{" "}
            <a className="text-info hover:underline" href="https://github.com/paperclipai/paperclip" target="_blank" rel="noreferrer noopener">Paperclip</a>
            , where an agent for each role fixes them. Paperclip runs on your own machine.
          </>
        }
      >
        <div className="grid gap-4 md:grid-cols-[1fr_1fr_auto] md:items-end">
          <div className="space-y-1.5">
            <Label htmlFor="pc-url">Paperclip address</Label>
            <Input id="pc-url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="http://127.0.0.1:3100" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="pc-key">API key {data.hasApiKey && <span className="text-xs text-success">(saved)</span>}</Label>
            <Input id="pc-key" type="password" autoComplete="off" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder={data.hasApiKey ? "•••••••• (leave empty to keep)" : "Only needed if Paperclip requires login"} />
          </div>
          <Button
            onClick={() => {
              void save({ url, ...(apiKey ? { apiKey } : {}) }, "Paperclip settings saved");
              setApiKey("");
            }}
          >
            <PlugZap className="size-4" /> Save and connect
          </Button>
        </div>
        <div className="mt-3 flex items-center gap-2 text-sm">
          {busy ? (
            <><Loader2 className="size-4 animate-spin text-muted-foreground" /> Checking Paperclip…</>
          ) : dirError ? (
            <><XCircle className="size-4 text-critical" /> <span className="text-critical">{dirError}</span></>
          ) : dir ? (
            <><CheckCircle2 className="size-4 text-success" /> Connected: {dir.companies.length} compan{dir.companies.length === 1 ? "y" : "ies"} found.</>
          ) : null}
          {data.hasApiKey && (
            <Button variant="ghost" size="sm" className="ml-auto" onClick={() => save({ apiKey: null }, "API key removed")}>Remove API key</Button>
          )}
        </div>
      </SectionCard>

      {dir && (
        <SectionCard title="Company and roles" description="Choose the Paperclip company that fixes the blogs, then the agent for each role. Issues go to the agent of their role.">
          <div className="space-y-4">
            <div className="max-w-md space-y-1.5">
              <Label>Company</Label>
              <Select value={data.companyId ?? ""} onValueChange={(v) => save({ companyId: v }, "Company saved")}>
                <SelectTrigger><SelectValue placeholder="Choose a company" /></SelectTrigger>
                <SelectContent>
                  {dir.companies.map((c) => (
                    <SelectItem key={c.id} value={c.id}>{c.name} ({c.prefix})</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {dir.companies.length === 0 && <p className="text-xs text-muted-foreground">No companies yet. Create one in Paperclip first.</p>}
            </div>
            {data.companyId && (
              <div className="grid gap-3 md:grid-cols-3">
                {ROLES.map((r) => (
                  <div key={r.key} className="surface space-y-2 p-3">
                    <p className="text-sm font-semibold">{r.label}</p>
                    <p className="text-xs text-muted-foreground">{r.help}</p>
                    <Select value={data.agents[r.key] ?? ""} onValueChange={(v) => save({ agents: { [r.key]: v } }, `${r.label} agent saved`)}>
                      <SelectTrigger aria-label={`${r.label} agent`}><SelectValue placeholder="Choose an agent" /></SelectTrigger>
                      <SelectContent>
                        {dir.agents.map((a) => (
                          <SelectItem key={a.id} value={a.id}>{a.name}{a.status === "paused" ? " (paused)" : ""}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                ))}
              </div>
            )}
          </div>
        </SectionCard>
      )}
    </div>
  );
}
