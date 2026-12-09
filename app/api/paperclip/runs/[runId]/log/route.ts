import { handle, json, problem, type RouteCtx } from "@/lib/server/http";
import { PaperclipError, runLog } from "@/lib/server/paperclip";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET /api/paperclip/runs/{runId}/log -> readable lines of an agent run's log (ANSI codes removed). */
export const GET = handle(async (_req: Request, ctx: RouteCtx<{ runId: string }>) => {
  const { runId } = await ctx.params;
  try {
    return json({ lines: await runLog(runId) });
  } catch (e) {
    if (e instanceof PaperclipError) return problem(e.status, e.message);
    throw e;
  }
});
