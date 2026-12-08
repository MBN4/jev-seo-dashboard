import { handle, json, problem, type RouteCtx } from "@/lib/server/http";
import { auditWpSite, getWpSite, WpError } from "@/lib/server/wordpress";
import { reconcileWithAudit } from "@/lib/server/paperclip";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** POST /api/wordpress/sites/{id}/audit -> audit the blog now, then verify/close Paperclip issues. */
export const POST = handle(async (_req: Request, ctx: RouteCtx<{ id: string }>) => {
  const { id } = await ctx.params;
  const site = getWpSite(id);
  if (!site) return problem(404, "Blog not found.");
  try {
    const audit = await auditWpSite(site);
    const paperclip = await reconcileWithAudit(audit).catch(() => ({ verified: [], reopened: [] }));
    return json({ at: audit.at, issues: audit.issues.length, paperclip });
  } catch (e) {
    if (e instanceof WpError) return problem(e.status, e.message);
    throw e;
  }
});
