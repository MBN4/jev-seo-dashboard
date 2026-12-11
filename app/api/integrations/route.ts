import { z } from "zod";
import { handle, json, readJson } from "@/lib/server/http";
import { COUNTRIES, integrationStatus, setDemandCountry, type Country } from "@/lib/server/integrations";
import { gscCredentialStatus } from "@/lib/server/gsc";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET /api/integrations -> connection status of Search Console, Semrush and Keyword Planner (never a secret). */
export const GET = handle(async () => json({ ...integrationStatus(), searchConsole: gscCredentialStatus() }));

/** PATCH /api/integrations { country } -> the country used for search volume. */
export const PATCH = handle(async (req: Request) => {
  const { country } = z.object({ country: z.enum(Object.keys(COUNTRIES) as [Country, ...Country[]]) }).parse(await readJson(req));
  setDemandCountry(country);
  return json({ ...integrationStatus(), searchConsole: gscCredentialStatus() });
});
