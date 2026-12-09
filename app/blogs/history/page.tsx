"use client";
import { ShieldCheck } from "lucide-react";
import { PageHeader } from "@/components/common/page-header";
import { FixHistory } from "@/components/blogs/fix-history";

export default function FixHistoryPage() {
  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow={<span className="inline-flex items-center gap-1.5"><ShieldCheck className="size-3.5" /> All blogs</span>}
        title="Fix history"
        description="Every change the agents made to your blogs: before and after, who did it, when, and whether the next audit confirmed it. Check each one and press Looks right or Not right."
      />
      <FixHistory />
    </div>
  );
}
