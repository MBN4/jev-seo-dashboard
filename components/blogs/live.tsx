"use client";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type WpLive } from "@/lib/api";
import { EASE } from "@/components/motion/primitives";
import { cn } from "@/lib/utils";

/* ----------------------------------------------------------- time helpers ----------------------------------------------------------- */

/** A clock that ticks every `ms` (default 1 s) so timers move on screen. */
export function useNow(ms = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

/** 4.2 s · 2 m 05 s · 13 h 22 m · 2 d 4 h */
export function span(ms: number, precise = false): string {
  const s = Math.max(0, ms / 1000);
  if (s < 10 && precise) return `${s.toFixed(1)} s`;
  if (s < 60) return `${Math.floor(s)} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} m ${String(Math.floor(s % 60)).padStart(2, "0")} s`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} h ${String(m % 60).padStart(2, "0")} m`;
  return `${Math.floor(h / 24)} d ${h % 24} h`;
}

/** Ticking time since `from`. */
export function Elapsed({ from, className }: { from: string | null; className?: string }) {
  const now = useNow(250);
  if (!from) return null;
  return <span className={cn("tabular whitespace-nowrap", className)}>{span(now - Date.parse(from))}</span>;
}

/** Ticking time until `to` ("due now" once passed). */
export function Countdown({ to, className }: { to: string; className?: string }) {
  const now = useNow(1000);
  const left = Date.parse(to) - now;
  return <span className={cn("tabular whitespace-nowrap", className)}>{left <= 0 ? "due now" : span(left)}</span>;
}

/* ----------------------------------------------------------- data ----------------------------------------------------------- */

/** Live blog + agent state. Polls fast (1.5 s) while anything is moving, slowly (12 s) otherwise. */
export function useWpLive() {
  const [data, setData] = useState<WpLive | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const busy = useRef(false);
  const load = useCallback(async () => {
    try {
      const d = await api.wpLive();
      busy.current = d.auditing.length > 0 || d.agents.some((a) => a.current) || d.issues.some((i) => i.working);
      setData(d);
      setError(null);
    } catch (e) {
      setError(e as Error);
    }
  }, []);
  useEffect(() => {
    let stop = false;
    let t: ReturnType<typeof setTimeout>;
    const loop = async () => {
      await load();
      if (!stop) t = setTimeout(loop, document.hidden ? 30_000 : busy.current ? 1500 : 5000);
    };
    loop();
    return () => {
      stop = true;
      clearTimeout(t);
    };
  }, [load]);
  return { data, error, reload: load };
}

/* ----------------------------------------------------------- visuals ----------------------------------------------------------- */

/** Glowing orb with expanding rings. Fast and warm while working, slow and green when quiet. */
export function StatusOrb({ state, size = 56 }: { state: "working" | "idle" | "offline"; size?: number }) {
  const color = state === "working" ? "var(--brand)" : state === "idle" ? "var(--success)" : "var(--muted-foreground)";
  return (
    <span className="relative inline-grid shrink-0 place-items-center" style={{ width: size, height: size }} aria-hidden>
      {state !== "offline" &&
        [0, 0.7, 1.4].map((d) => (
          <span
            key={d}
            className="animate-ping-soft absolute inset-[22%] rounded-full"
            style={{ background: color, opacity: 0.35, animationDelay: `${d}s`, animationDuration: state === "working" ? "1.6s" : "3.2s" }}
          />
        ))}
      <span
        className="relative rounded-full"
        style={{
          width: size * 0.5,
          height: size * 0.5,
          background: `radial-gradient(circle at 35% 30%, color-mix(in oklch, ${color} 30%, white), ${color} 60%, color-mix(in oklch, ${color} 70%, black))`,
          boxShadow: `0 0 ${size * 0.4}px color-mix(in oklch, ${color} 70%, transparent)`,
        }}
      />
    </span>
  );
}

/** Circular progress (0–1) that sweeps into place. */
export function Ring({ value, size = 64, stroke = 6, label, tone = "var(--success)" }: { value: number; size?: number; stroke?: number; label?: React.ReactNode; tone?: string }) {
  const reduce = useReducedMotion();
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const v = Math.max(0, Math.min(1, value));
  return (
    <span className="relative inline-grid place-items-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="currentColor" strokeWidth={stroke} className="text-muted" />
        <motion.circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={tone}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={c}
          initial={reduce ? false : { strokeDashoffset: c }}
          animate={{ strokeDashoffset: c * (1 - v) }}
          transition={{ duration: 1.2, ease: EASE }}
          style={{ filter: `drop-shadow(0 0 4px color-mix(in oklch, ${tone} 60%, transparent))` }}
        />
      </svg>
      <span className="absolute text-xs font-semibold tabular">{label}</span>
    </span>
  );
}

/** Agent avatar: initials in a disc with a spinning comet ring while it works. */
export function AgentAvatar({ name, working, size = 48 }: { name: string; working: boolean; size?: number }) {
  const initials = name
    .split(/\s+/)
    .filter((w) => !/^agent$/i.test(w))
    .map((w) => w[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
  return (
    <span className="relative inline-grid shrink-0 place-items-center" style={{ width: size, height: size }}>
      <span
        className={cn("absolute inset-0 rounded-full", working ? "animate-orbit" : "animate-orbit-slow opacity-40")}
        style={{ background: `conic-gradient(from 0deg, transparent 0deg, ${working ? "var(--brand)" : "var(--muted-foreground)"} 300deg, transparent 360deg)` }}
      />
      <span className="absolute inset-[3px] rounded-full bg-card" />
      <span
        className={cn("relative grid place-items-center rounded-full text-sm font-semibold", working ? "bg-brand text-white" : "bg-muted text-muted-foreground")}
        style={{ width: size - 12, height: size - 12 }}
      >
        {initials || "A"}
      </span>
    </span>
  );
}

/** Terminal-style tail of an agent's log; new lines slide in, caret blinks. */
export function LogStream({ lines, active, className }: { lines: string[]; active: boolean; className?: string }) {
  const shown = lines.slice(-5);
  return (
    <div className={cn("relative overflow-hidden rounded-md border bg-zinc-950 px-3 py-2 font-mono text-[11px] leading-relaxed text-zinc-300", className)}>
      {active && <span className="animate-scan pointer-events-none absolute inset-x-0 top-0 h-6 bg-gradient-to-b from-transparent via-emerald-400/10 to-transparent" />}
      <AnimatePresence initial={false}>
        {shown.map((l, i) => (
          <motion.div
            key={`${lines.length - shown.length + i}:${l}`}
            layout
            initial={{ opacity: 0, x: -8 }}
            animate={{ opacity: i === shown.length - 1 ? 1 : 0.55 + (i / shown.length) * 0.35, x: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.3, ease: EASE }}
            className="truncate"
            title={l}
          >
            <span className="text-emerald-400/70">›</span> {l}
          </motion.div>
        ))}
      </AnimatePresence>
      {shown.length === 0 && <div className="text-zinc-500">{active ? "starting…" : "no output yet"}</div>}
      {active && <span className="animate-caret inline-block h-3 w-1.5 translate-y-0.5 bg-emerald-400" />}
    </div>
  );
}
