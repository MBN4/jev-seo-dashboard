import { z } from "zod";
import { handle, json, readJson } from "@/lib/server/http";
import { addWpSite, WpError } from "@/lib/server/wordpress";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const body = z.object({ name: z.string().max(80).optional(), url: z.string().min(3).max(500), username: z.string().min(1).max(100), appPassword: z.string().min(8).max(200) });

/** POST /api/wordpress/sites -> connect a blog (tests the credentials first; the password is never returned). */
export const POST = handle(async (req: Request) => {
  try {
    const { site, info } = await addWpSite(body.parse(await readJson(req)));
    return json({ site, info }, 201);
  } catch (e) {
    if (e instanceof WpError) throw Object.assign(new Error(e.message), { status: e.status });
    throw e;
  }
});
