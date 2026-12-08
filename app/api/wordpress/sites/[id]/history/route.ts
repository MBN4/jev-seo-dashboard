import { z } from "zod";
import { handle, json, problem, readJson, type RouteCtx } from "@/lib/server/http";
import { getWpSite } from "@/lib/server/wordpress";
import { fixHistory, PaperclipError, reviewFix } from "@/lib/server/paperclip";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET /api/wordpress/sites/{id}/history -> every issue sent to Paperclip: what changed, when, by which agent, verified or not. */
export const GET = handle(async (_req: Request, ctx: RouteCtx<{ id: string }>) => {
  const { id } = await ctx.params;
  if (!getWpSite(id)) return problem(404, "Blog not found.");
  return json({ entries: await fixHistory(id) });
});

/** POST /api/wordpress/sites/{id}/history { key, verdict: "ok" | "wrong", note? } -> record an admin's check; "wrong" reopens the issue in Paperclip. */
export const POST = handle(async (req: Request, ctx: RouteCtx<{ id: string }>) => {
  const { id } = await ctx.params;
  if (!getWpSite(id)) return problem(404, "Blog not found.");
  const { key, verdict, note } = z.object({ key: z.string().max(300), verdict: z.enum(["ok", "wrong"]), note: z.string().max(1000).optional() }).parse(await readJson(req));
  try {
    return json({ review: await reviewFix(id, key, verdict, note?.trim() || undefined) });
  } catch (e) {
    if (e instanceof PaperclipError) return problem(e.status, e.message);
    throw e;
  }
});
