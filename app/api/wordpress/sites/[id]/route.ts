import { handle, json, problem, type RouteCtx } from "@/lib/server/http";
import { approvalsFor, getWpSite, latestWpAudit, removeWpSite, wpAuditHistory } from "@/lib/server/wordpress";
import { paperclipSettings, sentStatus } from "@/lib/server/paperclip";
import { WP_CHECKS } from "@/lib/wp-checks";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET /api/wordpress/sites/{id} -> latest audit, approvals, Paperclip status per issue, history. */
export const GET = handle(async (_req: Request, ctx: RouteCtx<{ id: string }>) => {
  const { id } = await ctx.params;
  const site = getWpSite(id);
  if (!site) return problem(404, "Blog not found.");
  const pc = paperclipSettings();
  const sent = pc.companyId ? await sentStatus(id).catch(() => ({})) : {};
  return json({ site, audit: latestWpAudit(id), approvals: approvalsFor(id), paperclip: { configured: Boolean(pc.companyId), sent }, history: wpAuditHistory(id), checks: WP_CHECKS });
});

/** DELETE /api/wordpress/sites/{id} -> disconnect (stored audits are kept). */
export const DELETE = handle(async (_req: Request, ctx: RouteCtx<{ id: string }>) => {
  const { id } = await ctx.params;
  if (!getWpSite(id)) return problem(404, "Blog not found.");
  removeWpSite(id);
  return json({ removed: true });
});
