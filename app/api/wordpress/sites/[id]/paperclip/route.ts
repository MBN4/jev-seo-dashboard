import { z } from "zod";
import { handle, json, problem, readJson, type RouteCtx } from "@/lib/server/http";
import { getWpSite } from "@/lib/server/wordpress";
import { PaperclipError, sendToPaperclip } from "@/lib/server/paperclip";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** POST /api/wordpress/sites/{id}/paperclip { keys? } -> create Paperclip issues (unapproved deletions are skipped). */
export const POST = handle(async (req: Request, ctx: RouteCtx<{ id: string }>) => {
  const { id } = await ctx.params;
  if (!getWpSite(id)) return problem(404, "Blog not found.");
  const { keys } = z.object({ keys: z.array(z.string().max(300)).max(500).optional() }).parse(await readJson(req));
  try {
    return json(await sendToPaperclip(id, keys ?? null));
  } catch (e) {
    if (e instanceof PaperclipError) return problem(e.status, e.message);
    throw e;
  }
});
