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
