import { handle, json } from "@/lib/server/http";
import { latestWpAudit, listWpSites, nextWpAuditAt } from "@/lib/server/wordpress";
import { paperclipLive } from "@/lib/server/paperclip";
import { auditingNow, readActivity } from "@/lib/server/blog-pipeline";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * GET /api/wordpress/live -> everything the command center shows: blogs with their next audit time,
 * what each Paperclip agent is doing right now (with the tail of its log), per-issue timing, and recent activity.
 */
export const GET = handle(async () => {
  const live = await paperclipLive();
  const sites = listWpSites().map((s) => {
    const a = latestWpAudit(s.id);
    const mine = live.issues.filter((i) => i.siteId === s.id);
    const open = new Set((a?.issues ?? []).map((i) => i.key));
    return {
      id: s.id, name: s.name, url: s.url, autoFix: s.autoFix !== false, auditingSince: auditingNow().find((x) => x.siteId === s.id)?.startedAt ?? null,
      lastAuditAt: a?.at ?? null, nextAuditAt: nextWpAuditAt(s.id),
      open: a?.issues.filter((i) => !i.advice).length ?? 0,
      sent: mine.filter((i) => !i.closedAt && open.has(i.key)).length,
      working: mine.filter((i) => i.working).length,
      verified: mine.filter((i) => i.closedAt).length,
    };
  });
  const auditing = auditingNow();
  return json({ now: new Date().toISOString(), auditing, paperclip: { configured: live.configured, reachable: live.reachable }, agents: live.agents, issues: live.issues, sites, activity: readActivity().slice(0, 40) });
});
