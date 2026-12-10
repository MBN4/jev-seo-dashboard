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
 *   - writing tasks (thin content, duplicate titles, missing meta descriptions) are done by the AI
 *     writer when one is set up (Claude, through the Anthropic SDK). It only reworks what the post
 *     already says: it must not invent facts, numbers, quotes or names, and its output is checked
 *     (all existing links and images kept, no scripts, enough words) before it is saved. WordPress
 *     keeps the old version under Revisions. Without a writer, the task goes to a person with a
 *     Done / Won't do card in Paperclip, never faked.
 *
 * Environment (Paperclip injects PAPERCLIP_*; set the rest in the agent's adapter env / secrets):
 *   PAPERCLIP_API_URL, PAPERCLIP_API_KEY, PAPERCLIP_AGENT_ID, PAPERCLIP_RUN_ID
 *   FIXER_ROLE=Content|Media|Technical
 *   WP_USERNAME, WP_APP_PASSWORD   WordPress user + application password
 *   WP_ALLOWED_SITES               comma-separated blog base URLs this agent may change
 *   AI writer (optional), first one found:
 *     ANTHROPIC_API_KEY            an Anthropic API key (Anthropic SDK)
 *     the `claude` program         Claude Code, signed in with a claude.ai account: no API key needed
 *                                  (CLAUDE_BIN=/path/to/claude if it is not on PATH)
 *     Ollama                       a free model running on this computer (no key, no account):
 *                                  OLLAMA_URL (default http://127.0.0.1:11434), OLLAMA_MODEL (default: qwen2.5:3b,
 *                                  else qwen2.5:7b, else the first installed model)
 *     `ant auth login`             an Anthropic Console sign-in on this computer
 *   AI_WRITER (optional)           auto (default), ollama, claude, api, or off (always ask a person)
 *   WRITER_MODEL (optional)        default claude-opus-5-5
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

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const WRITER_MODEL = env.WRITER_MODEL || "claude-opus-5-5";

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
  let res;
  try {
    res = await fetch(new URL(path, site), { ...init, headers: { "Content-Type": "application/json", Authorization: `Basic ${auth}`, ...(init.headers || {}) } });
  } catch (e) {
    const code = e?.cause?.code || e?.code || "";
    const why = code === "ECONNREFUSED" ? "nothing is answering there" : code === "ENOTFOUND" ? "that address does not exist" : /TIMEDOUT/.test(code) ? "it did not answer in time" : e?.cause?.message || e.message;
    throw new Error(`Cannot reach WordPress at ${site} (${why}). Is the blog running and the address right? Then press Try again.`);
  }
  const text = await res.text();
  const body = text ? JSON.parse(text) : null;
  if (!res.ok) throw Object.assign(new Error(`WordPress ${init.method || "GET"} ${path}: ${res.status} ${body?.message || text.slice(0, 200)}`), { status: res.status, code: body?.code });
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
      try {
        await wp(site, `wp-json/wp/v2/${kind(fix.postType)}/${fix.postId}`, { method: "DELETE" }); // to the trash
      } catch (e) {
        // Already done (for example by an earlier run): not an error
        if (e.status === 410 || e.code === "rest_already_trashed") return `${fix.postType} ${fix.postId} was already in the Trash.`;
        if (e.status === 404) return `${fix.postType} ${fix.postId} is already gone.`;
        throw e;
      }
      return `Moved ${fix.postType} ${fix.postId} to the trash (restorable from WordPress → Trash).`;
    }
    case "delete_term": {
      if (fix.approved !== true) throw new Error("Deletion was not approved in AuditPilot. Not deleting.");
      const tax = fix.taxonomy === "category" ? "categories" : "tags";
      let term;
      try {
        term = await wp(site, `wp-json/wp/v2/${tax}/${fix.termId}`);
      } catch (e) {
        if (e.status === 404) return `The ${fix.taxonomy === "category" ? "category" : "tag"} ${fix.termId} is already gone.`;
        throw e;
      }
      if (term.count > 0) throw new Error(`“${term.name}” now has ${term.count} post(s). Not deleting.`);
      await wp(site, `wp-json/wp/v2/${tax}/${fix.termId}?force=true`, { method: "DELETE" });
      return `Deleted the empty ${fix.taxonomy === "category" ? "category" : "tag"} “${term.name}”.`;
    }
    case "replace_link": {
      const post = await wp(site, `wp-json/wp/v2/${kind(fix.postType)}/${fix.postId}?context=edit&_fields=content`);
      const raw = post.content.raw;
      const from = fix.from.replace(/\/$/, "");
      // Relative hrefs ("/path") only count for links on the blog's own host
      const sameHost = new URL(from).host === new URL(site).host;
      const variants = [...new Set([from, `${from}/`, ...(sameHost ? [new URL(from).pathname, `${new URL(from).pathname.replace(/\/$/, "")}/`] : [])])];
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


/* ------------------------------------------------------------------ AI writer ------------------------------------------------------------------ */

class NoWriter extends Error {}

let writer;
/** { client, Anthropic } for the AI writer, or NoWriter when none is set up. */
async function writerClient() {
  if (env.AI_WRITER === "off") throw new NoWriter("The AI writer is switched off (AI_WRITER=off).");
  if (writer) return writer;
  let Anthropic;
  try {
    ({ default: Anthropic } = await import("@anthropic-ai/sdk"));
  } catch {
    throw new NoWriter("The Anthropic SDK is not installed next to this script (run npm install in the AuditPilot folder).");
  }
  try {
    writer = { client: new Anthropic(), Anthropic };
  } catch (e) {
    throw new NoWriter(`No AI writer is set up (${e.message}). Add ANTHROPIC_API_KEY to the agents, or run \`ant auth login\` on this computer.`);
  }
  return writer;
}

/** The Claude Code program, if installed (it uses the claude.ai sign-in, no API key). */
function claudeBin() {
  if (env.CLAUDE_BIN) return existsSync(env.CLAUDE_BIN) ? env.CLAUDE_BIN : null;
  for (const dir of (env.PATH || "").split(":").filter(Boolean)) if (existsSync(join(dir, "claude"))) return join(dir, "claude");
  for (const p of [join(homedir(), ".claude/local/claude"), join(homedir(), ".local/bin/claude"), join(homedir(), ".npm-global/bin/claude"), "/usr/local/bin/claude"]) if (existsSync(p)) return p;
  return null;
}

/** Ask through Claude Code: no tools, no saved session, prompt on stdin, JSON result. */
function askCli(bin, system, prompt) {
  const args = ["-p", "--output-format", "json", "--tools", "", "--system-prompt", system, "--no-session-persistence", "--strict-mcp-config", "--setting-sources", ""];
  if (env.WRITER_MODEL) args.push("--model", env.WRITER_MODEL);
  return new Promise((resolve, reject) => {
    const child = execFile(bin, args, { timeout: 300_000, maxBuffer: 20 * 1024 * 1024, env: { ...env, ANTHROPIC_API_KEY: "" } }, (err, stdout, stderr) => {
      let out = null;
      try {
        out = JSON.parse(String(stdout).trim().split("\n").filter(Boolean).at(-1) || "null");
      } catch {
        /* not JSON */
      }
      const msg = String(out?.result || stderr || err?.message || "").trim();
      if (out && !out.is_error && typeof out.result === "string") return resolve(out.result.trim());
      if (/log ?in|logged|auth|api key|credential|subscription/i.test(msg)) return reject(new NoWriter(`Claude Code is installed but not signed in. Run \`claude\` once in a terminal and sign in with your claude.ai account (${msg.slice(0, 120)}).`));
      if (/usage limit|rate limit|limit reached/i.test(msg)) return reject(new Error(`The AI writer hit your Claude usage limit; try again later (${msg.slice(0, 120)}).`));
      reject(new Error(`The AI writer (Claude Code) failed: ${msg.slice(0, 200) || "no answer"}`));
    });
    child.stdin.end(prompt);
  });
}

const writerName = () => (ollamaModel ? ` (local model ${ollamaModel})` : "");
const OLLAMA = (env.OLLAMA_URL || "http://127.0.0.1:11434").replace(/\/$/, "");
let ollamaModel;
/** The Ollama model to use, or null when Ollama is not running here. */
async function ollama() {
  if (ollamaModel !== undefined) return ollamaModel;
  try {
    const r = await fetch(`${OLLAMA}/api/tags`, { signal: AbortSignal.timeout(3000) });
    const names = ((await r.json()).models ?? []).map((m) => m.name);
    if (!names.length) throw new NoWriter("Ollama is running but has no model. Run: ollama pull qwen2.5:3b");
    if (env.OLLAMA_MODEL && !names.includes(env.OLLAMA_MODEL)) throw new NoWriter(`Ollama has no model ${env.OLLAMA_MODEL}. Run: ollama pull ${env.OLLAMA_MODEL}`);
    // Prefer small, instruction-following models that run on a laptop
    const prefer = [/^qwen2\.5:3b/, /^qwen2\.5:7b/, /^qwen3/, /^qwen2\.5/, /^llama3\.[1-3]/, /^gemma/];
    ollamaModel = env.OLLAMA_MODEL || prefer.map((re) => names.find((n) => re.test(n))).find(Boolean) || names[0];
  } catch (e) {
    if (e instanceof NoWriter) throw e;
    ollamaModel = null;
  }
  return ollamaModel;
}

/** Ask the local Ollama model (free, runs on this computer; slower and simpler than Claude). */
async function askOllama(model, system, prompt) {
  // Stream the answer: a long post on a laptop can take over 5 minutes, and a non-streamed request
  // would be cut off by Node's fetch (it waits at most 5 minutes for the first byte).
  const ctl = new AbortController();
  let idle = setTimeout(() => ctl.abort(), 900_000); // up to 15 minutes before the first word
  const t0 = Date.now();
  let got = 0;
  log(`asking the local model ${model} to write (on a laptop this can take several minutes)…`);
  // A heartbeat in the log, also while the model is still reading the post before it writes anything
  const beat = setInterval(() => log(got ? `the local model has written about ${got} words so far (${Math.round((Date.now() - t0) / 1000)} s)…` : `the local model is reading the post and thinking (${Math.round((Date.now() - t0) / 1000)} s)…`), 30_000);
  const r = await fetch(`${OLLAMA}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model, stream: true, options: { temperature: 0.4, num_ctx: 16384 }, messages: [{ role: "system", content: system }, { role: "user", content: prompt }] }),
    signal: ctl.signal,
  }).catch((e) => {
    clearTimeout(idle);
    const code = e?.cause?.code || "";
    throw new Error(code === "ECONNREFUSED" ? `The local AI writer (Ollama) is not running at ${OLLAMA}. Start it (ollama serve) and press Try again.` : `The local AI writer (Ollama) did not answer: ${e?.cause?.message || e.message}`);
  });
  if (!r.ok) {
    clearTimeout(idle);
    const j = await r.json().catch(() => null);
    throw new Error(`The local AI writer (Ollama) failed: ${j?.error || r.status}`);
  }
  let text = "";
  let buf = "";
  const decoder = new TextDecoder();
  try {
    for await (const chunk of r.body) {
      clearTimeout(idle);
      idle = setTimeout(() => ctl.abort(), 300_000); // give up only if it goes silent for 5 minutes
      buf += decoder.decode(chunk, { stream: true });
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const j = JSON.parse(line);
        if (j.error) throw new Error(`The local AI writer (Ollama) failed: ${j.error}`);
        text += j.message?.content || "";
      }
      got = text.split(/\s+/).filter(Boolean).length;
    }
  } catch (e) {
    throw e.name === "AbortError" ? new Error("The local AI writer (Ollama) stopped answering for 5 minutes.") : e;
  } finally {
    clearTimeout(idle);
    clearInterval(beat);
  }
  log(`the local model finished: about ${got} words in ${Math.round((Date.now() - t0) / 1000)} s`);
  return text.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
}

/** One request to the AI writer; returns the text of the reply. */
async function ask(system, prompt, effort) {
  if (env.AI_WRITER === "off") throw new NoWriter("The AI writer is switched off (AI_WRITER=off).");
  const pick = env.AI_WRITER || "auto"; // auto | ollama | claude | api | off
  if (pick === "ollama") {
    const model = await ollama();
    if (!model) throw new NoWriter(`Ollama is not running at ${OLLAMA}. Start it (ollama serve) or install it from ollama.com.`);
    return askOllama(model, system, prompt);
  }
  if (pick === "claude") {
    const bin = claudeBin();
    if (!bin) throw new NoWriter("Claude Code (the claude program) is not installed on this computer.");
    return askCli(bin, system, prompt);
  }
  if (pick === "auto" && !env.ANTHROPIC_API_KEY && !env.ANTHROPIC_AUTH_TOKEN) {
    const bin = claudeBin();
    if (bin) return askCli(bin, system, prompt);
    const model = await ollama();
    if (model) return askOllama(model, system, prompt);
  }
  const { client: c, Anthropic } = await writerClient();
  let res;
  try {
    res = await c.beta.messages.create({
      model: WRITER_MODEL,
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort },
      system,
      messages: [{ role: "user", content: prompt }],
    });
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw new NoWriter("The AI writer's API key was refused. Check ANTHROPIC_API_KEY.");
    if (e instanceof Anthropic.PermissionDeniedError) throw new NoWriter(`The AI writer is not allowed to use ${WRITER_MODEL}.`);
    if (/credentials|api key|apiKey|authToken/i.test(String(e?.message))) throw new NoWriter("No AI writer is set up. Free option: install Ollama and a model (ollama pull qwen2.5:3b). Or Claude Code signed in with a claude.ai account, or an ANTHROPIC_API_KEY.");
    throw e;
  }
  if (res.stop_reason === "refusal") throw new Error("The AI writer declined this one.");
  if (res.stop_reason === "max_tokens") throw new Error("The AI writer's answer was cut off.");
  return res.content.filter((b) => b.type === "text").map((b) => b.text).join("").trim();
}

const RULES = `Rules you must follow:
- Only use facts that are already in the post, or general, widely known background on its topic.
- Never invent statistics, numbers, percentages, studies, quotes, names of people, companies or customers, prices, dates, or first-hand stories.
- Keep the post's voice and audience. Plain, helpful English. No filler, no hype.`;

const words = (html) => html.replace(/<!--[\s\S]*?-->/g, " ").replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/gi, " ").split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
const attrs = (html, tag, attr) => [...html.matchAll(new RegExp(`<${tag}\\b[^>]*\\s${attr}=(["'])(.*?)\\1`, "gi"))].map((m) => m[2]);

async function writeJob(fix) {
  const job = fix.write;
  const site = fix.site;
  const base = `wp-json/wp/v2/${kind(job.postType)}/${job.postId}`;
  const post = await wp(site, `${base}?context=edit&_fields=title,content,excerpt,link`);
  const title = post.title?.raw ?? "";
  const html = post.content?.raw ?? "";
  if (job.kind === "expand") {
    const before = words(html);
    if (before >= job.minWords) return `“${title}” already has ${before} words. Nothing to add.`;
    // The original post is kept exactly as it is; the writer only adds new sections at the end.
    // (Small local models are bad at rewriting a whole post without breaking or inventing links.)
    const blocks = /<!--\s*wp:/.test(html);
    const fence = (t) => t.replace(/^```(?:html)?\s*/i, "").replace(/\s*```$/, "").trim();
    const clean = (t) =>
      fence(t)
        .replace(/<(script|style|iframe|object|embed|form|noscript)\b[\s\S]*?<\/\1>/gi, "") // drop code entirely
        .replace(/<a\b[^>]*>([\s\S]*?)<\/a>/gi, "$1") // invented links: keep the words, drop the link
        .replace(/<img\b[^>]*>/gi, "") // no invented images
        .replace(/<(?!\/?(h2|h3|p|ul|ol|li|strong|em)\b)[^>]*>/gi, "") // only simple text tags
        .replace(/<(h2|h3|p|ul|ol|li|strong|em)\b[^>]*>/gi, "<$1>") // no attributes (no on…= handlers)
        .trim();
    const asBlocks = (t) =>
      t
        .replace(/<(h[23])>([\s\S]*?)<\/\1>/gi, (_m, h, x) => `<!-- wp:heading${h === "h3" ? ' {"level":3}' : ""} --><${h} class="wp-block-heading">${x}</${h}><!-- /wp:heading -->`)
        .replace(/<p>([\s\S]*?)<\/p>/gi, "<!-- wp:paragraph --><p>$1</p><!-- /wp:paragraph -->")
        .replace(/<(ul|ol)>([\s\S]*?)<\/\1>/gi, (_m, l, x) => `<!-- wp:list${l === "ol" ? ' {"ordered":true}' : ""} --><${l}>${x}</${l}><!-- /wp:list -->`);
    const plainOf = (t) => t.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    // Each round covers different angles, so a small model does not write the same sections again.
    const ANGLES = [
      "why it matters, practical steps, how to apply it",
      "common mistakes and how to avoid them, a short checklist",
      "a worked example, the tools or roles involved, how to measure results",
      "questions readers often ask, with short answers",
      "how to get started this week, what to do next",
    ];
    let added = "";
    for (let round = 0; round < 5 && words(html) + words(added) < job.minWords; round++) {
      const have = words(html) + words(added);
      const need = job.minWords - have + 80;
      log(`${round ? `the post has ${have} words; ` : ""}asking the AI writer for about ${need} words of new sections`);
      const raw = await ask(
        `You are a careful blog editor improving thin WordPress posts for SEO.\n${RULES}`,
        `This blog ${job.postType} is too short: it has ${have} words and needs at least ${job.minWords}.\n\nTitle: ${title}\n\nThe ${job.postType} so far (plain text):\n${plainOf(html + added).slice(0, 6000)}\n\nWrite about ${need} words of NEW sections to add at the end. Each section has an <h2> or <h3> heading and paragraphs or a list. Cover these angles: ${ANGLES.at(round % ANGLES.length)}. Do not repeat what is already there. Do not reuse these headings: ${[...(html + added).matchAll(/<h[23][^>]*>([\s\S]*?)<\/h[23]>/gi)].map((m) => plainOf(m[1])).join("; ") || "(none yet)"}. Stay on the topic of the title.\nUse only these tags: h2, h3, p, ul, ol, li, strong, em. No links. No images.\n\nReply with the new HTML sections only, no explanation, no code fences.`,
        "medium",
      );
      // Small models repeat themselves: drop any new section whose heading the post already has.
      const seen = new Set([...(html + added).matchAll(/<h[23][^>]*>([\s\S]*?)<\/h[23]>/gi)].map((m) => plainOf(m[1]).toLowerCase()));
      const more = clean(raw)
        .split(/(?=<h[23]>)/i)
        .filter((sec) => {
          const h = /^<h[23]>([\s\S]*?)<\/h[23]>/i.exec(sec);
          if (!h) return true;
          const k = plainOf(h[1]).toLowerCase();
          if (seen.has(k)) return false;
          seen.add(k);
          return true;
        })
        .join("")
        .trim();
      if (words(more) < 20) continue;
      added += `\n${blocks ? asBlocks(more) : more}`;
    }
    const out = `${html}${added}`;
    const after = words(out);
    if (after < job.minWords * 0.9) throw new Error(`The AI writer only reached ${after} words (target ${job.minWords}). Not saving it.`);
    // Belt and braces: the original is untouched, so every link and image is still there and none were added
    if (!out.startsWith(html) || attrs(added, "a", "href").length || attrs(added, "img", "src").length || /<\s*script\b|javascript:/i.test(added)) throw new Error("The new text did not pass the safety checks. Not saving it.");
    await wp(site, base, { method: "POST", body: JSON.stringify({ content: out }) });
    return `Expanded “${title}” from ${before} to ${after} words with the AI writer${writerName()}: the original text was kept and new sections were added at the end. The previous version is kept in WordPress → Revisions.`;
  }
  if (job.kind === "retitle") {
    const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 4000);
    let next = "";
    for (let i = 0; i < 2 && !next; i++) {
      const t = (await ask(`You write clear, specific blog titles.\n${RULES}`, `This ${job.postType} has the same title as another post (“${job.otherTitle}”). Write a new title for it that is clearly different, describes what this post covers, and is at most 60 characters.\n\nCurrent title: ${title}\n\nPost text:\n${text}\n\nReply with the title only.`, "low")).split("\n")[0].replace(/^["“”']+|["“”']+$/g, "").trim();
      if (t && t.length <= 70 && t.toLowerCase() !== job.otherTitle.trim().toLowerCase() && t.toLowerCase() !== title.trim().toLowerCase()) next = t;
    }
    if (!next) throw new Error("The AI writer did not come up with a usable title.");
    await wp(site, base, { method: "POST", body: JSON.stringify({ title: next }) });
    return `Renamed “${title}” to “${next}” with the AI writer${writerName()} (the other post keeps “${job.otherTitle}”).`;
  }
  if (job.kind === "meta") {
    const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 4000);
    let value = "";
    for (let i = 0; i < 2 && !value; i++) {
      const t = (await ask(`You write Yoast SEO meta descriptions.\n${RULES}`, `Write a meta description for this ${job.postType}: 120 to 155 characters, one or two sentences, saying what the reader gets. No quotes around it.\n\nTitle: ${title}\n\nPost text:\n${text}\n\nReply with the description only.`, "low")).split("\n")[0].replace(/^["“”']+|["“”']+$/g, "").trim();
      if (t.length >= 100 && t.length <= 160) value = t;
    }
    if (!value) throw new Error("The AI writer did not produce a description of the right length.");
    await wp(site, base, { method: "POST", body: JSON.stringify({ meta: { _yoast_wpseo_metadesc: value } }) });
    const check = await wp(site, `${base}?context=edit&_fields=meta`);
    if (check.meta?._yoast_wpseo_metadesc !== value) throw new Error("The meta description did not save (is the AuditPilot Connector plugin active?).");
    return `Set the Yoast meta description of “${title}” (written by the AI writer${writerName()}) to: “${value}”`;
  }
  if (job.kind === "seo_title") {
    const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 4000);
    let value = "";
    for (let i = 0; i < 3 && !value; i++) {
      const t = (await ask(`You write SEO titles (the headline shown in Google results).\n${RULES}`, `Write the SEO title for this ${job.postType}: 30 to 60 characters, says clearly what the reader gets, main topic first. No quotes, no emoji, no site name.\nWhat was wrong with the current one: ${(job.reasons || []).join("; ") || "unclear"}.\n\nPost title: ${title}\n\nPost text:\n${text}\n\nReply with the title only.`, "low")).split("\n")[0].replace(/^["“”']+|["“”']+$/g, "").trim();
      if (t.length >= 30 && t.length <= 60) value = t;
    }
    if (!value) throw new Error("The AI writer did not produce a title of 30–60 characters.");
    await wp(site, base, { method: "POST", body: JSON.stringify({ meta: { _yoast_wpseo_title: value } }) });
    const check = await wp(site, `${base}?context=edit&_fields=meta`);
    if (check.meta?._yoast_wpseo_title !== value) throw new Error("The SEO title did not save (is the AuditPilot Connector plugin active?).");
    return `Set the Yoast SEO title of “${title}” (written by the AI writer${writerName()}) to: “${value}”`;
  }
  throw new Error(`Unknown writing job ${job.kind}`);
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
      if (!fix.write) {
        await handBack(item.id, `✍️ This needs a person: ${fix.task}`);
        log(`${issue.identifier}: handed to a person`);
        continue;
      }
      try {
        const summary = await writeJob(fix);
        await pc(`/api/issues/${item.id}`, { method: "PATCH", body: JSON.stringify({ status: "done", comment: `✅ ${summary}\n\nAuditPilot will confirm this on its next audit of the blog.` }) });
        log(`${issue.identifier}: ${summary}`);
      } catch (e) {
        if (e instanceof NoWriter) await handBack(item.id, `✍️ This needs a person, or turn on the AI writer (${e.message}): ${fix.task}`);
        else await handBack(item.id, `⚠️ Could not apply the fix: ${e.message}`);
        log(`${issue.identifier}: ${e.message}`);
      }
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
