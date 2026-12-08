import { z } from "zod";
import { handle, json, readJson } from "@/lib/server/http";
import { PaperclipError, paperclipSettings, savePaperclipSettings } from "@/lib/server/paperclip";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET /api/paperclip/settings -> { url, companyId, agents{Content,Media,Technical}, hasApiKey } (never the key). */
export const GET = handle(async () => json(paperclipSettings()));

/** PUT /api/paperclip/settings { url?, companyId?, agents?, apiKey? (null removes) } */
export const PUT = handle(async (req: Request) => {
  const body = z
    .object({
      url: z.string().max(300).optional(),
      companyId: z.string().max(100).nullable().optional(),
      agents: z.object({ Content: z.string().max(100).optional(), Media: z.string().max(100).optional(), Technical: z.string().max(100).optional() }).optional(),
      apiKey: z.string().max(500).nullable().optional(),
    })
    .parse(await readJson(req));
  try {
    return json(savePaperclipSettings(body));
  } catch (e) {
    if (e instanceof PaperclipError) throw Object.assign(new Error(e.message), { status: e.status });
    throw e;
  }
});
