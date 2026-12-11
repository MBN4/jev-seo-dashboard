import { NextResponse } from "next/server";
import { handle } from "@/lib/server/http";
import { adsConsentUrl } from "@/lib/server/integrations";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET /api/integrations/google-ads/connect -> Google's consent screen for Keyword Planner (read-only use). */
export const GET = handle(async (req: Request) => NextResponse.redirect(adsConsentUrl(new URL(req.url).origin)));
