import { z } from "zod";
import { handle, json, problem, readJson, type RouteCtx } from "@/lib/server/http";
import { GscError } from "@/lib/server/gsc";
import {
  inspectPost,
  loadQueries,
  measureAfter,
  recordBaseline,
  saveEditorial,
  saveIndexingManual,
  saveIntent,
  savePerformanceMeta,
  VerifyError,
} from "@/lib/server/blog-verify";
import { DEMAND_SOURCES, INTENTS } from "@/lib/blog-verify";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const txt = (max: number) => z.string().max(max).transform((s) => s.trim());
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-10.");

const Body = z.discriminatedUnion("section", [
  z.object({
    section: z.literal("intent"),
    primaryQuery: txt(200),
    intent: z.enum(["", ...INTENTS]),
    serpNote: txt(2000),
    gap: txt(2000),
    demand: z.object({ source: z.enum(DEMAND_SOURCES), volume: txt(100), note: txt(500) }).nullable(),
    by: txt(100),
  }),
  z.object({
    section: z.literal("editorial"),
    reviewer: txt(100),
    reviewDate: z.union([day, z.literal("")]),
    answersMainQuestion: z.boolean(),
    factsVerified: z.boolean(),
    sources: txt(2000),
    examplesAccurate: z.boolean(),
    aiSectionsChecked: z.boolean().nullable(),
    result: z.enum(["", "passed", "changes_requested"]),
    notes: txt(2000),
  }),
  z.object({ section: z.literal("indexing"), coverageState: txt(200).pipe(z.string().min(1, "Enter the coverage state from URL Inspection.")), googleCanonical: txt(500), checkedOn: day }),
  z.object({ section: z.literal("performance"), publishedAt: day.nullable().optional(), reviewedBy: txt(100).optional(), notes: txt(2000).optional() }),
  z.object({ section: z.literal("gsc"), action: z.enum(["queries", "inspect", "baseline", "replace-baseline", "measure"]) }),
]);

/** PATCH /api/wordpress/sites/{id}/verify/{postId} -> save one check, or run a Search Console step for it. */
export const PATCH = handle(async (req: Request, ctx: RouteCtx<{ id: string; postId: string }>) => {
  const { id, postId } = await ctx.params;
  const pid = Number(postId);
  if (!Number.isInteger(pid) || pid <= 0) return problem(400, "Invalid post id.");
  const b = Body.parse(await readJson(req));
  try {
    switch (b.section) {
      case "intent":
        return json({ record: saveIntent(id, pid, { primaryQuery: b.primaryQuery, intent: b.intent, serpNote: b.serpNote, gap: b.gap, demand: b.demand, by: b.by }) });
      case "editorial":
        return json({ record: saveEditorial(id, pid, { reviewer: b.reviewer, reviewDate: b.reviewDate, answersMainQuestion: b.answersMainQuestion, factsVerified: b.factsVerified, sources: b.sources, examplesAccurate: b.examplesAccurate, aiSectionsChecked: b.aiSectionsChecked, result: b.result, notes: b.notes }) });
      case "indexing":
        return json({ record: saveIndexingManual(id, pid, { coverageState: b.coverageState, googleCanonical: b.googleCanonical, checkedOn: b.checkedOn }) });
      case "performance":
        return json({ record: savePerformanceMeta(id, pid, { publishedAt: b.publishedAt, reviewedBy: b.reviewedBy, notes: b.notes }) });
      case "gsc": {
        const record =
          b.action === "queries" ? await loadQueries(id, pid)
          : b.action === "inspect" ? await inspectPost(id, pid)
          : b.action === "measure" ? await measureAfter(id, pid)
          : await recordBaseline(id, pid, { replace: b.action === "replace-baseline" });
        return json({ record });
      }
    }
  } catch (e) {
    if (e instanceof VerifyError || e instanceof GscError) return problem(e.status, e.message);
    throw e;
  }
});
