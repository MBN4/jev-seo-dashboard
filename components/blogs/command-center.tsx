"use client";
import Link from "next/link";
import { AnimatePresence, motion } from "motion/react";
import { AlertTriangle, ArrowRight, Bot, CheckCircle2, Clock, Newspaper, Radar, RotateCcw, Send, ShieldCheck, Sparkles, Wrench, Zap } from "lucide-react";
import type { WpLive } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { CountUp, EASE, Stagger, StaggerItem } from "@/components/motion/primitives";
import { formatRelative } from "@/lib/format";
import { cn } from "@/lib/utils";
import { AgentAvatar, Countdown, Elapsed, LogStream, Ring, span, StatusOrb, useWpLive } from "./live";

/**
 * Overview "command center" for the WordPress blogs: when the next audit runs, what each Paperclip
 * agent is doing right now (with a ticking timer and its log), how far each blog is, and what happened.
 * Every number comes from AuditPilot's audits and Paperclip's own run records.
 */
export function CommandCenter() {
  const { data, error } = useWpLive();

  if (!data) {
    return (
      <div className="relative h-64 overflow-hidden rounded-2xl border bg-card">
        <div className="shimmer absolute inset-0" />
        {error && <p className="absolute inset-0 grid place-items-center text-sm text-muted-foreground">Live view unavailable: {error.message}</p>}
      </div>
    );
  }

  if (data.sites.length === 0) {
    return (
      <Hero data={data}>
        <div className="mt-6 flex flex-wrap items-center gap-3">
          <Button asChild>
            <Link href="/blogs"><Newspaper className="size-4" /> Connect your first blog</Link>
          </Button>
          <p className="text-sm text-muted-foreground">Blogs are audited every day and their issues go straight to your Paperclip agents.</p>
        </div>
      </Hero>
    );
  }

  return (
    <div className="space-y-4">
      <Hero data={data} />
      <Pipeline data={data} />
      <div className="grid gap-4 xl:grid-cols-5">
        <div className="space-y-4 xl:col-span-3">
          <Agents data={data} />
          <Blogs data={data} />
        </div>
        <Activity data={data} className="xl:col-span-2" />
      </div>
    </div>
  );
}

/* ----------------------------------------------------------- hero ----------------------------------------------------------- */

function Hero({ data, children }: { data: WpLive; children?: React.ReactNode }) {
  const working = data.agents.filter((a) => a.current);
  const needPerson = data.issues.filter((i) => !i.closedAt && NEEDS_PERSON.has(i.status ?? "")).length;
  const auditingSite = data.auditing.length ? data.sites.find((s) => s.id === data.auditing[0].siteId) : undefined;
  const next = data.sites.map((s) => s).sort((a, b) => a.nextAuditAt.localeCompare(b.nextAuditAt))[0];
  const state = auditingSite || working.length ? "working" : !data.paperclip.reachable && data.paperclip.configured ? "offline" : "idle";
  const headline = auditingSite
    ? `Auditing ${auditingSite.name}…`
    : working.length
      ? `${working.length} agent${working.length === 1 ? "" : "s"} fixing your blogs`
      : state === "offline"
        ? "Paperclip is not answering"
        : !data.paperclip.configured
          ? "Blogs are watched; fixing is off"
          : "All quiet. Agents are standing by";
  return (
    <motion.section
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.6, ease: EASE }}
      className="relative overflow-hidden rounded-2xl border bg-card px-6 py-6 sm:px-8"
    >
      {/* moving aurora + grid */}
      <div aria-hidden className="pointer-events-none absolute inset-0">
        <div className="bg-grid-faint absolute inset-0 [mask-image:radial-gradient(ellipse_at_top_right,black,transparent_70%)]" />
        <div className="animate-aurora absolute -top-1/2 right-[-10%] h-[160%] w-[55%] rounded-full bg-brand/20 blur-3xl" />
        <div className="animate-aurora absolute -bottom-1/2 right-[25%] h-[120%] w-[35%] rounded-full bg-info/15 blur-3xl [animation-delay:-6s]" />
        <div className="animate-aurora absolute -top-1/3 left-[-10%] h-[100%] w-[30%] rounded-full bg-success/10 blur-3xl [animation-delay:-11s]" />
      </div>

      <div className="relative flex flex-wrap items-center gap-5">
        <StatusOrb state={state} size={64} />
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-widest text-muted-foreground">
            <Sparkles className="size-3.5" /> Blog command center
          </p>
          <AnimatePresence mode="wait">
            <motion.h2
              key={headline}
              initial={{ opacity: 0, y: 8, filter: "blur(4px)" }}
              animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
              exit={{ opacity: 0, y: -8, filter: "blur(4px)" }}
              transition={{ duration: 0.4, ease: EASE }}
              className="text-gradient-brand mt-1 text-2xl font-semibold tracking-tight sm:text-3xl"
            >
              {headline}
            </motion.h2>
          </AnimatePresence>
          <p className="mt-1 text-sm text-muted-foreground">
            Every blog is audited once a day. New issues go to the Paperclip agents straight away; deletions wait for your approval.
          </p>
        </div>
        {next && (
          <div className="rounded-xl border bg-background/60 px-4 py-3 text-right backdrop-blur">
            <p className="flex items-center justify-end gap-1 text-xs text-muted-foreground"><Clock className="size-3.5" /> Next blog audit</p>
            <p className="text-xl font-semibold"><Countdown to={next.nextAuditAt} /></p>
            <p className="text-xs text-muted-foreground">{next.name}</p>
          </div>
        )}
      </div>
      {needPerson > 0 && (
        <Link href="/blogs" className="relative mt-4 inline-flex items-center gap-2 rounded-full border border-warning/40 bg-warning-soft px-3 py-1 text-xs font-medium text-warning-ink hover:underline">
          <AlertTriangle className="size-3.5" /> {needPerson} issue{needPerson === 1 ? " needs" : "s need"} a person: open it in Paperclip and click Done or Won&apos;t do
        </Link>
      )}
      {children}
    </motion.section>
  );
}

/* ----------------------------------------------------------- pipeline ----------------------------------------------------------- */

const NEEDS_PERSON = new Set(["in_review", "blocked"]);
const SET_ASIDE = new Set(["cancelled"]);

function Pipeline({ data }: { data: WpLive }) {
  // Issues a person must act on, or decided not to do, are not counted as moving through the agents
  const live = data.issues.filter((i) => i.closedAt || !(NEEDS_PERSON.has(i.status ?? "") || SET_ASIDE.has(i.status ?? "")));
  const stages = [
    { label: "Found", hint: "open in the latest audits", value: data.sites.reduce((n, s) => n + s.open, 0), icon: Radar, tone: "text-warning" },
    { label: "Sent", hint: "queued for a Paperclip agent", value: live.filter((i) => !i.closedAt && !i.working && !i.finishedAt).length, icon: Send, tone: "text-info" },
    { label: "Working", hint: "an agent is on it now", value: live.filter((i) => i.working).length, icon: Wrench, tone: "text-brand", pulse: true },
    { label: "Fixed", hint: "agent finished; next audit checks", value: live.filter((i) => !i.closedAt && !i.working && i.finishedAt).length, icon: Zap, tone: "text-success" },
    { label: "Verified", hint: "gone in a later audit", value: live.filter((i) => i.closedAt).length, icon: ShieldCheck, tone: "text-success" },
  ];
  return (
    <Stagger className="grid grid-cols-2 gap-2 rounded-2xl border bg-card p-3 sm:grid-cols-5 sm:gap-0 sm:p-2" gap={0.07}>
      {stages.map((s, i) => (
        <StaggerItem key={s.label} className="relative flex items-center gap-3 rounded-xl px-3 py-3 sm:px-4">
          <span className={cn("relative grid size-10 shrink-0 place-items-center rounded-xl bg-muted", s.tone)}>
            {s.pulse && s.value > 0 && <span className="animate-ping-soft absolute inset-0 rounded-xl bg-brand/30" />}
            <s.icon className="relative size-5" />
          </span>
          <div className="min-w-0">
            <p className="text-2xl font-semibold leading-none"><CountUp value={s.value} /></p>
            <p className="mt-1 text-xs font-medium">{s.label}</p>
            <p className="truncate text-[11px] text-muted-foreground">{s.hint}</p>
          </div>
          {i < stages.length - 1 && (
            <svg aria-hidden className="absolute -right-3 top-1/2 z-10 hidden h-3 w-6 -translate-y-1/2 sm:block" viewBox="0 0 24 12">
              <path d="M0 6 H20" stroke="currentColor" strokeWidth="2" strokeDasharray="4 4" className={cn("text-muted-foreground/40", stages[i + 1].value > 0 && "animate-flow text-brand")} />
              <path d="M17 2 L22 6 L17 10" fill="none" stroke="currentColor" strokeWidth="2" className={stages[i + 1].value > 0 ? "text-brand" : "text-muted-foreground/40"} />
            </svg>
          )}
        </StaggerItem>
      ))}
    </Stagger>
  );
}

/* ----------------------------------------------------------- agents ----------------------------------------------------------- */

function Agents({ data }: { data: WpLive }) {
  if (!data.paperclip.configured) {
    return (
      <Panel title="Agents" icon={Bot}>
        <p className="text-sm text-muted-foreground">
          Connect Paperclip in <Link className="underline" href="/settings#paperclip">Settings → Paperclip</Link> so issues are fixed automatically after each audit.
        </p>
      </Panel>
    );
  }
  if (!data.paperclip.reachable) {
    return (
      <Panel title="Agents" icon={Bot}>
        <p className="flex items-center gap-2 text-sm text-warning-ink"><AlertTriangle className="size-4" /> Cannot reach Paperclip. Start it, and this view comes back on its own.</p>
      </Panel>
    );
  }
  const siteName = (id: string | null) => data.sites.find((s) => s.id === id)?.name;
  return (
    <Panel title="Agents" icon={Bot} aside={<span className="text-xs text-muted-foreground">updates live</span>}>
      <div className="grid gap-3 md:grid-cols-3">
        {data.agents.map((a, i) => {
          const cur = a.current;
          return (
            <motion.div
              key={a.id}
              layout
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.45, ease: EASE, delay: i * 0.06 }}
              className={cn(
                "relative overflow-hidden rounded-xl border p-3 transition-colors",
                cur ? "border-brand/40 bg-brand-soft/40 shadow-[0_0_0_1px_var(--brand),0_8px_30px_-12px_var(--brand)]" : "bg-background",
              )}
            >
              <div className="flex items-center gap-3">
                <AgentAvatar name={a.name} working={Boolean(cur)} />
                <div className="min-w-0">
                  <p className="truncate font-medium">{a.name}</p>
                  <p className="text-xs text-muted-foreground">{a.role ? `${a.role} fixes` : "not assigned a role"} · {a.runsToday} run{a.runsToday === 1 ? "" : "s"} today</p>
                </div>
              </div>
              <AnimatePresence mode="wait">
                {cur ? (
                  <motion.div key="cur" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="mt-3 space-y-2">
                    <div className="flex items-baseline justify-between gap-2 text-sm">
                      <span className="truncate">
                        Working on <b>{cur.issue ?? "a task"}</b>
                        {cur.siteId && <span className="text-muted-foreground"> · {siteName(cur.siteId)}</span>}
                      </span>
                      <Elapsed from={cur.startedAt} className="font-semibold text-brand" />
                    </div>
                    <LogStream lines={cur.log} active />
                  </motion.div>
                ) : (
                  <motion.div key="idle" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="mt-3 text-xs text-muted-foreground">
                    {a.last ? (
                      <p>
                        Idle. Last: {a.last.issue ?? "a task"}{" "}
                        {a.last.status === "succeeded" ? "finished" : a.last.status}
                        {a.last.startedAt && a.last.finishedAt ? ` in ${span(Date.parse(a.last.finishedAt) - Date.parse(a.last.startedAt), true)}` : ""}
                        {a.last.finishedAt ? `, ${formatRelative(a.last.finishedAt)}` : ""}.
                      </p>
                    ) : (
                      <p>Idle. No runs yet.</p>
                    )}
                  </motion.div>
                )}
              </AnimatePresence>
            </motion.div>
          );
        })}
      </div>
    </Panel>
  );
}

/* ----------------------------------------------------------- blogs ----------------------------------------------------------- */

function Blogs({ data }: { data: WpLive }) {
  return (
    <Panel title="Blogs" icon={Newspaper} aside={<Link href="/blogs" className="text-xs text-muted-foreground hover:underline">Manage</Link>}>
      <Stagger className="grid gap-3 sm:grid-cols-2" gap={0.05}>
        {data.sites.map((s) => {
          const total = s.verified + s.open;
          const pct = total ? s.verified / total : s.lastAuditAt ? 1 : 0;
          return (
            <StaggerItem key={s.id}>
              <Link href={`/blogs/${encodeURIComponent(s.id)}`} className="group flex items-center gap-4 rounded-xl border bg-background p-3 transition-all hover:-translate-y-0.5 hover:border-brand/40 hover:shadow-lg">
                <Ring value={pct} label={total ? `${Math.round(pct * 100)}%` : s.lastAuditAt ? "✓" : "–"} tone={s.working ? "var(--brand)" : "var(--success)"} />
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-1 font-medium">
                    {s.name}
                    {s.working > 0 && <span className="rounded-full bg-brand px-1.5 py-0.5 text-[10px] font-semibold text-white">{s.working} fixing</span>}
                    {s.auditingSince && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-info-soft px-1.5 py-0.5 text-[10px] font-semibold text-info">
                        <Radar className="size-3 animate-spin [animation-duration:2s]" /> auditing <Elapsed from={s.auditingSince} />
                      </span>
                    )}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {s.lastAuditAt ? `${s.open} open · ${s.verified} verified fixed` : "not audited yet"}
                  </p>
                  <p className="mt-0.5 flex items-center gap-1 text-[11px] text-muted-foreground">
                    <Clock className="size-3" /> next audit in <Countdown to={s.nextAuditAt} />
                    {!s.autoFix && <span className="ml-1 rounded bg-muted px-1">auto-fix off</span>}
                  </p>
                </div>
                <ArrowRight className="size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
              </Link>
            </StaggerItem>
          );
        })}
      </Stagger>
    </Panel>
  );
}

/* ----------------------------------------------------------- activity ----------------------------------------------------------- */

const KIND = {
  audit: { icon: Radar, tone: "bg-info-soft text-info" },
  sent: { icon: Send, tone: "bg-brand-soft text-brand" },
  verified: { icon: CheckCircle2, tone: "bg-success-soft text-success" },
  reopened: { icon: RotateCcw, tone: "bg-warning-soft text-warning-ink" },
  error: { icon: AlertTriangle, tone: "bg-critical-soft text-critical" },
} as const;

function Activity({ data, className }: { data: WpLive; className?: string }) {
  const running = data.agents.filter((a) => a.current);
  return (
    <Panel title="Activity" icon={Zap} className={className}>
      <ol className="relative space-y-3 before:absolute before:bottom-2 before:left-[15px] before:top-2 before:w-px before:bg-border">
        <AnimatePresence initial={false}>
          {running.map((a) => (
            <motion.li key={`run-${a.id}`} layout initial={{ opacity: 0, x: -10 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0 }} className="relative flex gap-3">
              <span className="relative grid size-8 shrink-0 place-items-center rounded-full bg-brand text-white">
                <span className="animate-ping-soft absolute inset-0 rounded-full bg-brand/50" />
                <Wrench className="relative size-4" />
              </span>
              <div className="min-w-0 pt-1 text-sm">
                <p><b>{a.name}</b> is working on {a.current?.issue ?? "a task"}</p>
                <p className="text-xs text-muted-foreground">for <Elapsed from={a.current?.startedAt ?? null} /></p>
              </div>
            </motion.li>
          ))}
          {data.activity.map((e) => {
            const k = KIND[e.kind] ?? KIND.audit;
            return (
              <motion.li key={`${e.at}-${e.kind}-${e.siteId}`} layout initial={{ opacity: 0, x: -10 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.35, ease: EASE }} className="relative flex gap-3">
                <span className={cn("relative grid size-8 shrink-0 place-items-center rounded-full ring-4 ring-card", k.tone)}>
                  <k.icon className="size-4" />
                </span>
                <div className="min-w-0 pt-1 text-sm">
                  <p><b>{e.site}</b>: {e.text}</p>
                  <p className="text-xs text-muted-foreground" title={e.at}>{formatRelative(e.at)}{e.keys?.length ? ` · ${e.keys.length} item${e.keys.length === 1 ? "" : "s"}` : ""}</p>
                </div>
              </motion.li>
            );
          })}
        </AnimatePresence>
        {data.activity.length === 0 && running.length === 0 && <li className="pl-11 text-sm text-muted-foreground">Nothing yet. The first blog audit will show up here.</li>}
      </ol>
    </Panel>
  );
}

/* ----------------------------------------------------------- shell ----------------------------------------------------------- */

function Panel({ title, icon: Icon, aside, className, children }: { title: string; icon: React.ComponentType<{ className?: string }>; aside?: React.ReactNode; className?: string; children: React.ReactNode }) {
  return (
    <section className={cn("rounded-2xl border bg-card p-4", className)}>
      <header className="mb-3 flex items-center justify-between">
        <h2 className="flex items-center gap-2 text-sm font-semibold"><Icon className="size-4 text-muted-foreground" /> {title}</h2>
        {aside}
      </header>
      {children}
    </section>
  );
}
