import { handle, json } from "@/lib/server/http";
import { listWpSites } from "@/lib/server/wordpress";
import { fixHistory } from "@/lib/server/paperclip";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET /api/wordpress/history -> fix history of every blog, newest first, with blog names. */
export const GET = handle(async () => {
  const h = await fixHistory(null);
  const sites = Object.fromEntries(listWpSites().map((s) => [s.id, { name: s.name, url: s.url }]));
  return json({ ...h, sites });
});
