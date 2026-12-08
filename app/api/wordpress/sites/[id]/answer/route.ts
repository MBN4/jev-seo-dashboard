import { z } from "zod";
import { handle, json, problem, readJson, type RouteCtx } from "@/lib/server/http";
import { getWpSite } from "@/lib/server/wordpress";
import { answerHandBack, PaperclipError } from "@/lib/server/paperclip";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** POST /api/wordpress/sites/{id}/answer { key, answer: "done" | "wont" } -> answer an agent's "needs a person" card from AuditPilot. */
export const POST = handle(async (req: Request, ctx: RouteCtx<{ id: string }>) => {
  const { id } = await ctx.params;
  if (!getWpSite(id)) return problem(404, "Blog not found.");
  const { key, answer } = z.object({ key: z.string().max(300), answer: z.enum(["done", "wont"]) }).parse(await readJson(req));
  try {
    return json(await answerHandBack(id, key, answer));
  } catch (e) {
    if (e instanceof PaperclipError) return problem(e.status, e.message);
    throw e;
  }
});
