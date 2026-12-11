import { NextResponse } from "next/server";
import { adsFinishConsent } from "@/lib/server/integrations";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET /api/integrations/google-ads/callback -> Google sends the user back here after consent. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const back = new URL("/settings", url.origin);
  back.hash = "integrations";
  const err = url.searchParams.get("error");
  try {
    if (err) throw new Error(err === "access_denied" ? "You cancelled the Google sign-in." : `Google: ${err}`);
    await adsFinishConsent(url.origin, url.searchParams.get("code") ?? "", url.searchParams.get("state") ?? "");
    back.searchParams.set("ads", "connected");
  } catch (e) {
    back.searchParams.set("ads_error", (e as Error).message.slice(0, 300));
  }
  return NextResponse.redirect(back);
}
