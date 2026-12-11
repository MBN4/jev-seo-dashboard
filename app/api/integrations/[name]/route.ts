import { z } from "zod";
import { handle, json, problem, readJson, type RouteCtx } from "@/lib/server/http";
import { integrationStatus, saveAdsConfig, saveSemrushKey, testKeywordPlanner, testSemrush } from "@/lib/server/integrations";
import { gscCredentialStatus } from "@/lib/server/gsc";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const status = () => ({ ...integrationStatus(), searchConsole: gscCredentialStatus() });
const Ads = z.object({
  developerToken: z.string().max(200).optional(),
  clientId: z.string().max(300).optional(),
  clientSecret: z.string().max(300).optional(),
  customerId: z.string().max(20).optional(),
  loginCustomerId: z.string().max(20).optional(),
  refreshToken: z.string().max(1000).optional(),
});

/** PUT /api/integrations/{semrush|keyword-planner} -> save keys (stored mode 600; only masked hints come back). */
export const PUT = handle(async (req: Request, ctx: RouteCtx<{ name: string }>) => {
  const { name } = await ctx.params;
  const body = await readJson(req);
  if (name === "semrush") saveSemrushKey(z.object({ apiKey: z.string().min(1).max(200) }).parse(body).apiKey);
  else if (name === "keyword-planner") saveAdsConfig(Ads.parse(body));
  else return problem(404, "Unknown integration.");
  return json(status());
});

/** DELETE /api/integrations/{name} -> forget the keys. */
export const DELETE = handle(async (_req: Request, ctx: RouteCtx<{ name: string }>) => {
  const { name } = await ctx.params;
  if (name === "semrush") saveSemrushKey(null);
  else if (name === "keyword-planner") saveAdsConfig(null);
  else return problem(404, "Unknown integration.");
  return json(status());
});

/** POST /api/integrations/{name} -> test the connection with a real call. */
export const POST = handle(async (_req: Request, ctx: RouteCtx<{ name: string }>) => {
  const { name } = await ctx.params;
  if (name === "semrush") {
    const r = await testSemrush();
    return json({ ok: true, message: `Connected. ${r.units.toLocaleString("en-US")} API units left.` });
  }
  if (name === "keyword-planner") {
    const r = await testKeywordPlanner();
    return json({ ok: true, message: `Connected. Test lookup: "seo" has ${r.sample ? Number(r.sample).toLocaleString("en-US") : "no"} monthly searches.` });
  }
  return problem(404, "Unknown integration.");
});
