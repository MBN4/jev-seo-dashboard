import { handle, json, problem, type RouteCtx } from "@/lib/server/http";
import { approvalsFor, getWpSite, latestWpAudit, nextWpAuditAt, removeWpSite, updateWpSite, wpAuditHistory } from "@/lib/server/wordpress";
import { paperclipLive, paperclipSettings, sentStatus } from "@/lib/server/paperclip";
import { WP_CHECKS } from "@/lib/wp-checks";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET /api/wordpress/sites/{id} -> latest audit, approvals, Paperclip status per issue, history. */
export const GET = handle(async (_req: Request, ctx: RouteCtx<{ id: string }>) => {
  const { id } = await ctx.params;
  const site = getWpSite(id);
  if (!site) return problem(404, "Blog not found.");
  const pc = paperclipSettings();
  const [sent, live] = pc.companyId ? await Promise.all([sentStatus(id).catch(() => ({})), paperclipLive().catch(() => null)]) : [{}, null];
  const timing = Object.fromEntries((live?.issues ?? []).filter((i) => i.siteId === id).map((i) => [i.key, i]));
  const agents = (live?.agents ?? []).filter((a) => a.current?.siteId === id).map((a) => ({ name: a.name, role: a.role, issueKey: a.current?.issueKey ?? null, startedAt: a.current?.startedAt ?? null, log: a.current?.log ?? [] }));
  const audit = latestWpAudit(id);
  return json({ site: { ...site, autoFix: site.autoFix !== false }, nextAuditAt: nextWpAuditAt(id), audit, approvals: approvalsFor(id), paperclip: { configured: Boolean(pc.companyId), online: Boolean(live?.reachable), url: pc.url, sent, timing, agents }, history: wpAuditHistory(id), checks: { ...(audit?.checkDefs ?? {}), ...WP_CHECKS } });
});

/** PATCH /api/wordpress/sites/{id} {autoFix?, name?} -> change a blog's settings. */
export const PATCH = handle(async (req: Request, ctx: RouteCtx<{ id: string }>) => {
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => null)) as { autoFix?: unknown; name?: unknown } | null;
  if (!body) return problem(400, "Send JSON.");
  if (body.autoFix !== undefined && typeof body.autoFix !== "boolean") return problem(422, "autoFix must be true or false.");
  if (body.name !== undefined && (typeof body.name !== "string" || body.name.length > 120)) return problem(422, "name must be text (up to 120 characters).");
  const site = updateWpSite(id, { autoFix: body.autoFix as boolean | undefined, name: body.name as string | undefined });
  if (!site) return problem(404, "Blog not found.");
  return json({ site: { ...site, autoFix: site.autoFix !== false } });
});

/** DELETE /api/wordpress/sites/{id} -> disconnect (stored audits are kept). */
export const DELETE = handle(async (_req: Request, ctx: RouteCtx<{ id: string }>) => {
  const { id } = await ctx.params;
  if (!getWpSite(id)) return problem(404, "Blog not found.");
  removeWpSite(id);
  return json({ removed: true });
});
