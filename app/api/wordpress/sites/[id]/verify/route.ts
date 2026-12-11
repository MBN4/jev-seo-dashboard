import { handle, json, problem, type RouteCtx } from "@/lib/server/http";
import { verificationView, VerifyError } from "@/lib/server/blog-verify";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET /api/wordpress/sites/{id}/verify -> every post with its four checks and three tracked results. */
export const GET = handle(async (_req: Request, ctx: RouteCtx<{ id: string }>) => {
  const { id } = await ctx.params;
  try {
    return json(await verificationView(id));
  } catch (e) {
    if (e instanceof VerifyError) return problem(e.status, e.message);
    throw e;
  }
});

/** POST /api/wordpress/sites/{id}/verify -> run the automatic checks now (in the background). */
export const POST = handle(async (_req: Request, ctx: RouteCtx<{ id: string }>) => {
  const { id } = await ctx.params;
  const { getWpSite } = await import("@/lib/server/wordpress");
  if (!getWpSite(id)) return problem(404, "Blog not found.");
  const { startAutoVerify } = await import("@/lib/server/blog-verify-auto");
  return json({ started: startAutoVerify(id, { force: true }) }, 202);
});
