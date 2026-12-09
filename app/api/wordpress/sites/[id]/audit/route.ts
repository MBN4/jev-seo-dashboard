import { handle, json, problem, type RouteCtx } from "@/lib/server/http";
import { getWpSite, WpError } from "@/lib/server/wordpress";
import { runBlogAudit } from "@/lib/server/blog-pipeline";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** POST /api/wordpress/sites/{id}/audit -> audit the blog now, verify/close Paperclip issues, auto-send new ones. */
export const POST = handle(async (_req: Request, ctx: RouteCtx<{ id: string }>) => {
  const { id } = await ctx.params;
  const site = getWpSite(id);
  if (!site) return problem(404, "Blog not found.");
  try {
    const r = await runBlogAudit(site);
    return json({ at: r.audit.at, issues: r.audit.issues.filter((i) => !i.advice).length, advice: r.audit.issues.filter((i) => i.advice).length, paperclip: r.paperclip, sent: r.sent?.created.length ?? 0, sendError: r.sendError });
  } catch (e) {
    if (e instanceof WpError) return problem(e.status, e.message);
    throw e;
  }
});
