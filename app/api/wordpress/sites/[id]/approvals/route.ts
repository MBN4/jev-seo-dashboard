import { z } from "zod";
import { handle, json, problem, readJson, type RouteCtx } from "@/lib/server/http";
import { getWpSite, latestWpAudit, setApprovals } from "@/lib/server/wordpress";
import { paperclipSettings, sendToPaperclip } from "@/lib/server/paperclip";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * POST /api/wordpress/sites/{id}/approvals { keys, approved } -> approve (or withdraw) deletions.
 * With auto-fix on, approved deletions go to Paperclip straight away.
 */
export const POST = handle(async (req: Request, ctx: RouteCtx<{ id: string }>) => {
  const { id } = await ctx.params;
  if (!getWpSite(id)) return problem(404, "Blog not found.");
  const { keys, approved } = z.object({ keys: z.array(z.string().max(300)).min(1).max(500), approved: z.boolean() }).parse(await readJson(req));
  const deletable = new Set((latestWpAudit(id)?.issues ?? []).filter((i) => i.requiresApproval).map((i) => i.key));
  const bad = keys.filter((k) => !deletable.has(k));
  if (bad.length) return problem(422, "Only deletions from the latest audit can be approved.", bad);
  const approvals = setApprovals(id, keys, approved);
  const site = getWpSite(id)!;
  let sent = 0;
  let sendError: string | null = null;
  if (approved && site.autoFix !== false && paperclipSettings().companyId) {
    try {
      sent = (await sendToPaperclip(id, keys)).created.length;
    } catch (e) {
      sendError = (e as Error).message;
    }
  }
  return json({ approvals, sent, sendError });
});
