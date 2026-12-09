import { handle, json } from "@/lib/server/http";
import { approvalsFor, latestWpAudit, listWpSites, nextWpAuditAt } from "@/lib/server/wordpress";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET /api/wordpress -> connected blogs with a summary of their latest audit. Never returns passwords. */
export const GET = handle(async () => {
  const sites = listWpSites().map((s) => {
    const a = latestWpAudit(s.id);
    const byTier: Record<string, number> = {};
    const fixable = (a?.issues ?? []).filter((i) => !i.advice);
    for (const i of fixable) byTier[i.tier] = (byTier[i.tier] ?? 0) + 1;
    return { ...s, lastAudit: a ? { at: a.at, issues: fixable.length, advice: a.issues.length - fixable.length, byTier, counts: a.counts, connector: a.connector, yoast: a.yoast } : null, approvals: Object.keys(approvalsFor(s.id)).length, autoFix: s.autoFix !== false, nextAuditAt: nextWpAuditAt(s.id) };
  });
  return json({ sites });
});
