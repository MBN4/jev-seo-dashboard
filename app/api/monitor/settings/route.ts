import { z } from "zod";
import { handle, json, readJson } from "@/lib/server/http";
import { readMonitor, setRetention, setSiteAudits } from "@/lib/server/monitor";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * PATCH /api/monitor/settings { keepAuditDays?: null | 14 | 30 | 90 | 180 | 365, siteAudits?: boolean }
 * keepAuditDays: how long to keep the full files of scheduled audits (daily history records are always kept).
 * siteAudits: start the full daily audits of the monitored websites (off by default; blogs run daily instead).
 */
export const PATCH = handle(async (req: Request) => {
  const body = z
    .object({ keepAuditDays: z.union([z.null(), z.literal(14), z.literal(30), z.literal(90), z.literal(180), z.literal(365)]).optional(), siteAudits: z.boolean().optional() })
    .parse(await readJson(req));
  if (body.keepAuditDays !== undefined) await setRetention(body.keepAuditDays);
  if (body.siteAudits !== undefined) await setSiteAudits(body.siteAudits);
  const m = readMonitor();
  return json({ keepAuditDays: m.keepAuditDays, siteAudits: m.siteAudits });
});
