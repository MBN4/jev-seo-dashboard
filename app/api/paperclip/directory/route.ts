import { handle, json, problem } from "@/lib/server/http";
import { PaperclipError, paperclipDirectory } from "@/lib/server/paperclip";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET /api/paperclip/directory -> companies and (for the chosen company) agents, read live from Paperclip. */
export const GET = handle(async () => {
  try {
    return json(await paperclipDirectory());
  } catch (e) {
    if (e instanceof PaperclipError) return problem(e.status, e.message);
    throw e;
  }
});
