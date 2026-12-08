#!/usr/bin/env node
/**
 * AuditPilot WordPress fixer: a Paperclip "process" agent.
 *
 * Paperclip runs this script when an issue is assigned to the agent. It reads the agent's inbox,
 * takes each open issue that carries an ```auditpilot-fix block, applies that one fix through the
 * WordPress REST API, and reports back on the issue. Safety rules:
 *   - only blogs listed in WP_ALLOWED_SITES are touched;
 *   - each role may only run its own actions (FIXER_ROLE);
 *   - deletions run only when AuditPilot marked them approved, and images are re-checked as unused
 *     immediately before deletion; posts go to the trash (recoverable), not deleted outright;
 *   - "manual" tasks (e.g. expanding thin content) are handed to a person with a Done / Won't do
 *     card in Paperclip, never faked.
 *
 * Environment (Paperclip injects PAPERCLIP_*; set the rest in the agent's adapter env / secrets):
 *   PAPERCLIP_API_URL, PAPERCLIP_API_KEY, PAPERCLIP_AGENT_ID, PAPERCLIP_RUN_ID
 *   FIXER_ROLE=Content|Media|Technical
 *   WP_USERNAME, WP_APP_PASSWORD   WordPress user + application password
 *   WP_ALLOWED_SITES               comma-separated blog base URLs this agent may change
 */

const env = process.env;
const API = env.PAPERCLIP_API_URL;
const ROLE = env.FIXER_ROLE || "Content";
const ALLOWED = (env.WP_ALLOWED_SITES || "").split(",").map((s) => s.trim()).filter(Boolean).map((s) => (s.endsWith("/") ? s : `${s}/`));
const ACTIONS = {
  Content: ["set_meta_description", "delete_post", "delete_term", "manual"],
  Media: ["set_alt_text", "delete_media", "manual"],
  Technical: ["replace_link", "manual"],
};

function log(...a) {
  console.log(`[wp-fixer ${ROLE}]`, ...a);
}


/** This issue's hand-back cards, newest first. */
async function handBackCards(issueId) {
  const list = await pc(`/api/issues/${issueId}/interactions`);
  return (Array.isArray(list) ? list : list.items || [])
    .filter((i) => String(i.idempotencyKey || "").startsWith("auditpilot-handback:"))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

/**
 * Hand an issue to a person. Paperclip (2026.12+) does not let agents name the board as the unblock
 * owner, so the supported path is a human-only confirmation card on the issue plus status "in_review".
 * The person does the task and clicks "Done" (or "Won't do"); Paperclip then wakes this agent, which
 * closes the issue (see settleHandBack). AuditPilot still verifies the result on its next audit.
 * Issues in "in_review" are not picked up again, so a hand-back never loops.
 */
async function handBack(issueId, comment) {
  const task = comment.replace(/^\S+\s*/, "");
  let card = false;
  try {
    // One card per round: after AuditPilot reopens an issue, the person is asked again.
    const round = (await handBackCards(issueId)).filter((c) => c.status !== "pending").length + 1;
    await pc(`/api/issues/${issueId}/interactions`, {
      method: "POST",
      body: JSON.stringify({
        kind: "request_confirmation",
        idempotencyKey: `auditpilot-handback:${issueId}:${round}`,
        title: "Needs a person",
        resolverPolicy: "human_only",
        continuationPolicy: "wake_assignee",
        payload: {
          version: 1,
          prompt: task.slice(0, 1000),
          detailsMarkdown: "Do this in WordPress, then click **Done**. AuditPilot checks the blog on its next audit and reopens this issue if the problem is still there.",
          acceptLabel: "Done",
          rejectLabel: "Won't do",
          rejectRequiresReason: false,
        },
      }),
    });
    card = true;
  } catch (e) {
    log(`could not add the confirmation card: ${e.message}`);
  }
  const note = card ? `${comment}\n\nWhen it is done, click **Done** on the card.` : comment;
  try {
    await pc(`/api/issues/${issueId}`, { method: "PATCH", body: JSON.stringify({ status: "in_review", comment: note }) });
  } catch (e) {
    await pc(`/api/issues/${issueId}`, { method: "PATCH", body: JSON.stringify({ comment: `${note}\n\n(Could not move it to review: ${e.message})` }) });
  }
}

/**
 * If a person already answered this issue's hand-back card, close the issue ("Done" -> done,
 * "Won't do" -> cancelled) and return true. Paperclip moves an answered issue back to in_progress
 * and wakes the agent, so this runs before anything else for every issue.
 */
async function settleHandBack(item) {
  let card;
  try {
    [card] = await handBackCards(item.id);
  } catch {
    return false;
  }
  if (!card) return false;
  const outcome = String(card.result?.outcome || card.status || "");
  if (outcome !== "accepted" && outcome !== "rejected") return false;
  // An answer given before AuditPilot reopened the issue no longer counts: ask again.
  const comments = await pc(`/api/issues/${item.id}/comments`).catch(() => []);
  const reopenedAt = Math.max(0, ...(Array.isArray(comments) ? comments : []).filter((c) => /^(⚠️ AuditPilot still finds|↩️ Reopened by an admin)/.test(String(c.body || ""))).map((c) => Date.parse(c.createdAt)));
  if (Date.parse(card.resolvedAt || card.updatedAt) < reopenedAt) return false;
  const accepted = outcome === "accepted";
  const by = accepted ? "✅ A person marked this done. AuditPilot will confirm it on its next audit of the blog." : "➖ A person chose not to do this.";
  try {
    await pc(`/api/issues/${item.id}`, { method: "PATCH", body: JSON.stringify({ status: accepted ? "done" : "cancelled", comment: by }) });
    log(`${item.identifier}: ${accepted ? "done (confirmed by a person)" : "won't do"}`);
  } catch (e) {
    log(`${item.identifier}: could not close: ${e.message}`);
  }
  return true;
}

async function pc(path, init = {}) {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.PAPERCLIP_API_KEY}`, "X-Paperclip-Run-Id": env.PAPERCLIP_RUN_ID || "", ...(init.headers || {}) },
  });
  const text = await res.text();
  const body = text ? JSON.parse(text) : null;
  if (!res.ok) throw new Error(`Paperclip ${init.method || "GET"} ${path}: ${res.status} ${body?.error || text.slice(0, 200)}`);
  return body;
}

async function wp(site, path, init = {}) {
  const auth = Buffer.from(`${env.WP_USERNAME}:${env.WP_APP_PASSWORD}`).toString("base64");
  const res = await fetch(new URL(path, site), { ...init, headers: { "Content-Type": "application/json", Authorization: `Basic ${auth}`, ...(init.headers || {}) } });
  const text = await res.text();
  const body = text ? JSON.parse(text) : null;
  if (!res.ok) throw new Error(`WordPress ${init.method || "GET"} ${path}: ${res.status} ${body?.message || text.slice(0, 200)}`);
  return body;
}

function parseFix(description) {
  const m = /```auditpilot-fix\s*\n([\s\S]*?)\n```/.exec(description || "");
  if (!m) return null;
  return JSON.parse(m[1]);
}

const kind = (t) => (t === "page" ? "pages" : "posts");

async function apply(fix) {
  const site = fix.site;
  switch (fix.action) {
    case "set_meta_description": {
      await wp(site, `wp-json/wp/v2/${kind(fix.postType)}/${fix.postId}`, { method: "POST", body: JSON.stringify({ meta: { _yoast_wpseo_metadesc: fix.value } }) });
      const after = await wp(site, `wp-json/wp/v2/${kind(fix.postType)}/${fix.postId}?context=edit&_fields=meta`);
      if (after.meta?._yoast_wpseo_metadesc !== fix.value) throw new Error("The meta description did not save (is the AuditPilot Connector plugin active?).");
      return `Set the Yoast meta description of ${fix.postType} ${fix.postId} to: “${fix.value}”`;
    }
    case "set_alt_text": {
      await wp(site, `wp-json/wp/v2/media/${fix.mediaId}`, { method: "POST", body: JSON.stringify({ alt_text: fix.value }) });
      return `Set the alt text of image ${fix.mediaId} to “${fix.value}”.`;
    }
    case "delete_media": {
      if (fix.approved !== true) throw new Error("Deletion was not approved in AuditPilot. Not deleting.");
      const usage = await wp(site, "wp-json/auditpilot/v1/media-usage");
      const img = usage.images.find((i) => i.id === fix.mediaId);
      if (!img) return `Image ${fix.mediaId} is already gone.`;
      if (img.used) throw new Error(`Image ${fix.mediaId} is now in use (${img.usage.map((u) => u.type).join(", ")}). Not deleting.`);
      await wp(site, `wp-json/wp/v2/media/${fix.mediaId}?force=true`, { method: "DELETE" });
      return `Deleted unused image ${fix.mediaId} (${img.url}) after re-checking it is not used anywhere.`;
    }
    case "delete_post": {
      if (fix.approved !== true) throw new Error("Deletion was not approved in AuditPilot. Not deleting.");
      await wp(site, `wp-json/wp/v2/${kind(fix.postType)}/${fix.postId}`, { method: "DELETE" }); // to the trash
      return `Moved ${fix.postType} ${fix.postId} to the trash (restorable from WordPress → Trash).`;
    }
    case "delete_term": {
      if (fix.approved !== true) throw new Error("Deletion was not approved in AuditPilot. Not deleting.");
      const tax = fix.taxonomy === "category" ? "categories" : "tags";
      const term = await wp(site, `wp-json/wp/v2/${tax}/${fix.termId}`);
      if (term.count > 0) throw new Error(`“${term.name}” now has ${term.count} post(s). Not deleting.`);
      await wp(site, `wp-json/wp/v2/${tax}/${fix.termId}?force=true`, { method: "DELETE" });
      return `Deleted the empty ${fix.taxonomy === "category" ? "category" : "tag"} “${term.name}”.`;
    }
    case "replace_link": {
      const post = await wp(site, `wp-json/wp/v2/${kind(fix.postType)}/${fix.postId}?context=edit&_fields=content`);
      const raw = post.content.raw;
      const from = fix.from.replace(/\/$/, "");
      const variants = [...new Set([from, `${from}/`, new URL(from).pathname, `${new URL(from).pathname.replace(/\/$/, "")}/`])];
      const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(`<a\\s([^>]*?)href=(["'])(?:${variants.map(esc).join("|")})\\2([^>]*)>([\\s\\S]*?)</a>`, "gi");
      let n = 0;
      const next = raw.replace(re, (_m, pre, q, post2, text) => {
        n++;
        return fix.to ? `<a ${pre}href=${q}${fix.to}${q}${post2}>${text}</a>` : text;
      });
      if (!n) return `The link to ${fix.from} is no longer in ${fix.postType} ${fix.postId}.`;
      await wp(site, `wp-json/wp/v2/${kind(fix.postType)}/${fix.postId}`, { method: "POST", body: JSON.stringify({ content: next }) });
      return fix.to ? `Pointed ${n} link(s) from ${fix.from} to ${fix.to}.` : `Removed ${n} link(s) to ${fix.from} (kept the link text).`;
    }
    default:
      throw new Error(`Unknown action ${fix.action}`);
  }
}

async function main() {
  if (!API || !env.PAPERCLIP_API_KEY) throw new Error("Run this from Paperclip (PAPERCLIP_API_URL and PAPERCLIP_API_KEY are missing).");
  const inbox = await pc("/api/agents/me/inbox-lite");
  const all = Array.isArray(inbox) ? inbox : inbox.items || [];
  const open = all.filter((i) => ["todo", "backlog", "in_progress", "in_review"].includes(i.status));
  log(`${open.length} open issue(s)`);
  for (const item of open) {
    if (await settleHandBack(item)) continue;
    if (item.status === "in_review") continue; // waiting for a person
    const issue = await pc(`/api/issues/${item.id}`);
    let fix;
    try {
      fix = parseFix(issue.description);
    } catch {
      fix = null;
    }
    if (!fix) continue; // not an AuditPilot issue; leave it alone
    try {
      await pc(`/api/issues/${item.id}/checkout`, { method: "POST", body: JSON.stringify({ agentId: env.PAPERCLIP_AGENT_ID, expectedStatuses: ["todo", "backlog", "in_progress", "blocked"] }) });
    } catch (e) {
      log(`skip ${issue.identifier}: ${e.message}`);
      continue;
    }
    if (!ALLOWED.includes(fix.site)) {
      await handBack(item.id, `⛔ ${fix.site} is not in this agent's WP_ALLOWED_SITES. Not touching it.`);
      continue;
    }
    if (!ACTIONS[ROLE]?.includes(fix.action)) {
      await handBack(item.id, `⛔ The ${ROLE} role does not perform “${fix.action}”. Reassign to the right role.`);
      continue;
    }
    // An admin said the last fix was not right: doing the same change again would not help, so ask a person.
    const comments = await pc(`/api/issues/${item.id}/comments`).catch(() => []);
    const list = Array.isArray(comments) ? comments : [];
    const lastAt = (re) => Math.max(0, ...list.filter((c) => re.test(String(c.body || ""))).map((c) => Date.parse(c.createdAt)));
    const rejectedAt = lastAt(/^↩️ Reopened by an admin/);
    if (rejectedAt && rejectedAt > lastAt(/^✅/) && rejectedAt > lastAt(/^✍️|^⚠️ Could not|^⛔/)) {
      const note = list.filter((c) => String(c.body || "").startsWith("↩️ Reopened by an admin")).sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
      await handBack(item.id, `✍️ An admin said the previous fix was not right, so this needs a person. Make the change in WordPress, then click Done.\n\n${String(note?.body || "").split("\n\n").slice(1).join("\n\n")}`.trim());
      log(`${issue.identifier}: admin rejected the last fix; handed to a person`);
      continue;
    }
    if (fix.action === "manual") {
      await handBack(item.id, `✍️ This needs a person (or an AI writer agent): ${fix.task}`);
      log(`${issue.identifier}: handed to a person`);
      continue;
    }
    try {
      const summary = await apply(fix);
      await pc(`/api/issues/${item.id}`, { method: "PATCH", body: JSON.stringify({ status: "done", comment: `✅ ${summary}\n\nAuditPilot will confirm this on its next audit of the blog.` }) });
      log(`${issue.identifier}: ${summary}`);
    } catch (e) {
      await handBack(item.id, `⚠️ Could not apply the fix: ${e.message}`);
      log(`${issue.identifier}: ${e.message}`);
    }
  }
}

main().catch((e) => {
  console.error(`[wp-fixer] ${e.message}`);
  process.exit(1);
});
