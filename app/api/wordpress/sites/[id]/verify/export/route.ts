import { handle, problem, type RouteCtx } from "@/lib/server/http";
import { verificationView, VerifyError } from "@/lib/server/blog-verify";
import { toCsv } from "@/lib/blog-verify";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET /api/wordpress/sites/{id}/verify/export -> CSV: one row per post URL with each result and its evidence. */
export const GET = handle(async (_req: Request, ctx: RouteCtx<{ id: string }>) => {
  const { id } = await ctx.params;
  try {
    const v = await verificationView(id);
    const csv = toCsv(v.rows.map((r) => ({ url: r.post.link, title: r.post.title, tracks: r.tracks, v: r.record })));
    const name = `${v.site.name.replace(/[^a-z0-9-]+/gi, "-").toLowerCase() || "blog"}-verification.csv`;
    return new Response(csv, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "no-store" } });
  } catch (e) {
    if (e instanceof VerifyError) return problem(e.status, e.message);
    throw e;
  }
});
