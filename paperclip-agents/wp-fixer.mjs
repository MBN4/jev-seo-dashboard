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
 *   - "manual" tasks (e.g. expanding thin content) are handed back to a person, never faked.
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


/**
 * Hand an issue back to a person: status "blocked" with the board as the unblock owner (Paperclip
 * requires an unblockDescriptor for this). If Paperclip still refuses, leave a comment so the run ends cleanly.
 */
async function handBack(issueId, comment) {
  const action = comment.replace(/^\S+\s*/, "").slice(0, 2000);
  try {
    await pc(`/api/issues/${issueId}`, { method: "PATCH", body: JSON.stringify({ status: "blocked", unblockDescriptor: { owner: "board", action }, comment }) });
  } catch (e) {
    await pc(`/api/issues/${issueId}`, { method: "PATCH", body: JSON.stringify({ comment: `${comment}\n\n(Could not mark it blocked: ${e.message})` }) });
  }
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
  const open = (Array.isArray(inbox) ? inbox : inbox.items || []).filter((i) => ["todo", "backlog", "in_progress"].includes(i.status));
  log(`${open.length} open issue(s)`);
  for (const item of open) {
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
