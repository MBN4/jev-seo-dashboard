# API

All routes are served by the dashboard at `http://localhost:3000/api`. Responses are JSON with `Cache-Control: no-store`, except SSE and file downloads.

**Errors** use one shape:

```json
{ "error": { "status": 422, "message": "…", "details": [] } }
```

| Status | Meaning |
| --- | --- |
| 400 | Invalid input (Zod issues in `details`) |
| 403 | Host not allowed or cross-site write |
| 404 | Not found |
| 409 | Conflict (already running, still generating) |
| 413 / 415 | Body too large / not JSON |
| 422 | Rejected URL or unreadable `audit.json` |
| 429 | Concurrency limit |
| 500 | Unexpected error (details only in the server log) |

**Security.** Requests must use an allowed `Host` (localhost by default). `POST`/`PUT`/`PATCH`/`DELETE` are refused when `Origin` is another site or `Sec-Fetch-Site: cross-site`.

## Audits

### `POST /api/audits`

```json
{ "url": "https://example.com", "keywords": ["seo audit tool"], "options": { "maxPages": 30, "ai": true, "psi": true, "psiPages": 3, "full": false, "render": "auto", "formats": ["pdf","xlsx","md"] }, "confirmPaid": false }
```

→ `202 {"id":"example.com-2026-11-18-1058","status":"running","url":"https://example.com/","domain":"example.com","warnings":["PAGESPEED_API_KEY is not set: …"]}`

Option keys and bounds (each maps to a CLI flag):

| Key | Range | Flag |
| --- | --- | --- |
| `maxPages` | 1–5000 by default (`AUDITPILOT_MAX_PAGES`, up to 20000) | `--max-pages` |
| `maxDepth` | 1–10 | `--max-depth` |
| `timeBudget` | 30–14400 | `--time-budget` |
| `render` | auto, always, never | `--render` |
| `ai` / `aiPages` / `aiBudget` | | AI judgments on/off, pages sent, spend cap. Switched off automatically when no `TYPESAFE_API_KEY` is set. |
| `psi` / `psiPages` | | `--no-psi` / `--psi-pages` |
| `full` / `dfsBudget` / `locationCode` / `language` | `full` needs `confirmPaid: true` and DataForSEO keys | `--full` and related |
| `formats` | | `--formats` |

Missing keys use the saved defaults.

### `GET /api/audits`

Query parameters: `q`, `status` (repeatable), `from`, `to` (YYYY-MM-DD), `sort=date|score|domain|findings`, `dir=asc|desc`, `page`, `pageSize` (max 100).

```json
{ "items": [ { "id": "iana.org-2026-11-18-0812", "domain": "iana.org", "status": "completed", "origin": "dashboard",
  "score": 60, "grade": "C", "partial": ["AI judgments unavailable, …"], "pagesCrawled": 4, "findingsTotal": 12,
  "severity": {"critical":0,"high":1,"medium":4,"low":6,"info":1}, "rulesEvaluated": 52, "reports": ["pdf","xlsx","md","json","digest"], "hasResults": true, … } ],
  "total": 3, "page": 1, "pageSize": 20 }
```

### Single audit

| Route | Description |
| --- | --- |
| `GET /api/audits/{id}` | Summary (as above) |
| `DELETE /api/audits/{id}` | Remove from history only. Response: `{"hidden":true,"filesDeleted":false}`. |
| `GET /api/audits/{id}/progress` | Snapshot: `{ status, error, note, startedAt, finishedAt, progress: { stages[7]: {state, detail, counter}, completedStages, currentStage, pagesCrawled, warnings, errors }, events: [...last 300], eventCount }` |
| `GET /api/audits/{id}/events` | SSE: `event: snapshot` (same body as `/progress`) on change, `: ping` every 15 s, `event: end` on a terminal status, `retry: 3000` |
| `POST /api/audits/{id}/cancel` | Stops only this audit's process group |
| `GET /api/audits/{id}/results` | Overview: scores, counts, by-severity, by-category, status buckets, top actions (up to 5 sample URLs each), AI/PageSpeed availability |
| `GET /api/audits/{id}/findings` | Query: `severity`, `category`, `origin` (repeatable), `q`, `sort=severity\|count\|title\|category`, `dir`, `page`, `pageSize`. Returns items, total, facets and `passedRules`. |
| `GET /api/audits/{id}/findings/{findingId}` | Full finding (all URLs, detail, linked action) plus `breakdown: { fix{summary, changes[{page, text, find, replace}], code[{title, note, variants[{label, lang, code}]}], devTask} \| null, verdict{tone: good\|info\|warn\|bad, title, text}, headline, meaning, steps[], notes[{tone,title,text}], groups[{key,title,badge,explain,suggestion,itemsLabel,items[{url,note}],total}] \| null, table{columns,rows,total} \| null }`: a plain-language explanation rebuilt from the crawl data. For example, broken links are grouped by target, with every page that links there, the link text and the address to use instead. |
| `GET /api/audits/{id}/pages` | Query: `q`, `status=2xx\|3xx\|4xx\|5xx\|error`, `indexable=yes\|no`, `issues=with\|without`, `sort`, `dir`, `page`, `pageSize` |
| `GET /api/audits/{id}/pages/detail?url=` | One page: meta, headings, content, links (with status), structured data, findings, AI answers |
| `GET /api/audits/{id}/ai` | `{ available, skipped, site[], dimensions[], pages[{url, answers, findings}], notJudged, findings }`. Empty when Jev did not run. |
| `GET /api/audits/{id}/performance` | `{ skipped, keyed, runs[{strategy, outcome: ok\|rate_limited\|failed, scores?, lab?, field_url?, field_origin?}], ttfb[], perfFindings[] }` |
| `GET /api/audits/{id}/recommendations` | Engine actions merged with the user's status and notes |
| `PATCH /api/audits/{id}/recommendations/{key}` | Body `{ "status": "pending\|in_progress\|completed", "notes": "…" }` |
| `GET /api/audits/{id}/checklist` | Google guidelines checklist graded from this audit: `{ score, totals{pass,fail,note,not_checked,manual,checked,total}, topFailures[], sections[{key,title,summary,doc,score,counts,items[{id,rule,why,source,doc,status,severity,reason,evidence,fix,urls,urlCount,link}]}] }` |
| `GET /api/audits/{id}/explorer` | Site Explorer overview: `{ totalUrls, tabs[{key,label,count,filters[{key,label,kind,help,count}]}], issues[{tab,filter,label,kind,help,count,share}] }` |
| `GET /api/audits/{id}/explorer/{tab}` | Query: `filter`, `q`, `sort`, `dir`, `page`, `pageSize` (max 500). Returns `{ columns, rows, total, filter }`. Add `format=csv` for a CSV of every matching row (formula injection neutralised). Tabs: `internal`, `response`, `titles`, `meta`, `h1`, `h2`, `images`, `canonicals`, `directives`, `links`, `structured`, `content`, `security`, `hreflang`, `social`. |
| `GET /api/audits/{id}/extra` | Extra checks layer: `{ findings[{id, group, severity, title, fix, source, heuristic, urls, count, evidence}], passed[], skipped[], keywords[], keywordReport[{keyword, targetUrl, checks{title,h1,url,meta,intro}, densityPct, wordCount}], readability[], notCheckable[], checksTotal }`. Computed from the saved audit.json; does not change the engine score. |
| `GET/PUT /api/audits/{id}/keywords` | Focus keywords for the extra checks. PUT body `{ "keywords": ["…"] }` (max 10, each ≤ 80 chars); an empty list clears them. Works for imported audits too. |
| `GET /api/audits/{id}/reports` | `{ items: [{ type, label, filename, size, modifiedAt }], branded: { ready, building } }`. Starts building branded copies if needed. |
| `GET /api/audits/{id}/reports/{pdf\|xlsx\|md\|json\|digest}[?inline=1]` | Branded copy of the report (built on first request if needed; the engine original is never served). `json` is AuditPilot's own export. `inline` is allowed for pdf and md. |

### Import and history

| Route | Description |
| --- | --- |
| `POST /api/audits/import` | Body `{ "restoreAll": true }` or `{ "restore": ["id"] }`. Rescans the reports folder (read only) and returns `{ discovered, visible, restored, hidden }`. |
| `GET /api/audits/import` | `{ discovered, hidden: [{id, hiddenAt}] }` |
| `POST /api/site-size` | Body `{ "url": "…" }`. Counts pages from robots.txt and XML sitemaps without crawling: `{ finalUrl, sitemapUrlCount, sitemapFiles[{url, type, urls, children, error}], homepageLinks, estimate, basis: sitemap\|homepage-links, truncated, notes }`. Every request and redirect passes the private-network guard. Limits: 100 sitemap files, 200,000 URLs, 60 s. Rate limited to 10 per minute. |
| `GET /api/history?domain=` | `{ domains, points: [{id, date, score, grade}] }`. Completed audits only. |

## Monitoring

| Route | Description |
| --- | --- |
| `GET /api/monitor` | `{ enabled, sites[{url, domain, enabled, intervalHours, builtIn, pagesCounted, lastCheckAt, lastAttemptError, running, lastAudit{id,score,grade,finishedAt,pagesCrawled,findingsTotal}, nextRunAt, history[{id,score,at}]}], events[{id, at, domain, kind: baseline\|audit\|change\|error, title, auditId, prevAuditId, score, grade, diff, change, seen}], unseen }`. `diff` holds score, newIssues, worse, resolved, better, pageChanges and todo. `change` holds homepage field changes and sitemap URLs added or removed. |
| `POST /api/monitor/sites` | `{ "url": "…" }`: start monitoring a site (daily). 409 if already monitored; at most 25 sites. |
| `PATCH /api/monitor/sites/{domain}` | `{ "enabled"?: bool, "intervalHours"?: 6\|12\|24\|48\|168 }` |
| `DELETE /api/monitor/sites/{domain}` | Stop monitoring (audits are kept). The four built-in sites can only be paused (422). |
| `POST /api/monitor/sites/{domain}/run` | Audit now. It is queued behind any running audit. Response `202`. |
| `POST /api/monitor/seen` | `{ "ids"?: [] }`: mark events read (all when omitted). |

## Progress

| Route | Description |
| --- | --- |
| `GET /api/progress` | Per monitored site: `{domain, reports, latest, previous, open, openByTier{P0,P1,P2,Weekly}, fixedSinceLast, newSinceLast, fixedEver}` |
| `GET /api/progress/{domain}` | `{ latest, previous, first, sinceLast{fixed[], newIssues[], worse[], better[], pagesFixed, pagesNew}, open[{id, title, tier, owner, count, prevCount, since, daysOpen, reportsOpen, reopened, series, pagesFixed, pagesNew}], intended[], fixLog[], timeline[], totals, search{latest, previous, history}, storage{audits, auditBytes, historyBytes, keepAuditDays} }` |
| `GET /api/progress/{domain}/report` | Markdown progress report (download) |
| `PATCH /api/monitor/settings` | `{ "keepAuditDays"?: null \| 14 \| 30 \| 90 \| 180 \| 365, "siteAudits"?: boolean }`: clean up the full files of old scheduled audits (history records are always kept); switch daily website audits on or off (off by default; blogs are audited daily either way). Returns `{ keepAuditDays, siteAudits }`. |

## Search Console

All Search Console routes are read-only towards Google. The service account key is never returned.

| Route | Description |
| --- | --- |
| `GET /api/gsc` | `{ connection: {configured, clientEmail, projectId, source}, sites: [{domain, url, property, fetchedAt, error, alerts, kpis}] }` |
| `PUT /api/gsc/credentials` | `{ "json": "<service account key file contents>" }`. The key is validated, stored with mode 600, and the response is the connection status. 422 for an invalid key. |
| `DELETE /api/gsc/credentials` | Remove the stored key (synced data is kept) |
| `POST /api/gsc/test` | Live check: `{ ok, clientEmail, properties[{siteUrl, permissionLevel}], sites[{domain, property}] }` |
| `POST /api/gsc/sync` | `{ "domain"?: "…" }`. With a domain it waits and returns `{ ok, fetchedAt, newAlerts }`. Without one, it syncs every site in the background (`202`). |
| `GET /api/gsc/sites/{domain}?days=7\|28\|90` | `{ kpis{current, prev, change}, series, history (16 months), queries, pages, countries, devices, appearance, searchTypes, opportunities{striking, lowCtr, losingQueries, losingPages, risingQueries, newQueries, cannibal}, indexing{indexed, notIndexed, states, canonicalMismatch, dropped, recovered, richIssues, list}, sitemaps, alerts }` |

Monitoring events have `kind: "search"` for Search Console alerts. Each one carries `search: {id, priority, owner, title, detail, urls}`. `GET /api/audits/{id}/pages/detail` includes `search: {metrics, inspection, queries}` when the site is synced.

## WordPress blogs and Paperclip

Application passwords and the Paperclip API key are never returned.

| Route | Description |
| --- | --- |
| `GET /api/wordpress` | `{ sites: [{id, name, url, username, addedAt, lastAudit{at, issues, byTier, counts, connector, yoast} \| null, approvals, autoFix, nextAuditAt}] }` |
| `GET /api/wordpress/live` | Live view: `{ now, auditing[{siteId, startedAt}], paperclip{configured, reachable}, agents[{id, name, role, status, current{runId, issue, issueKey, siteId, startedAt, log[]} \| null, last, runsToday}], issues[{siteId, key, identifier, sentAt, closedAt, startedAt, finishedAt, working, queued, runs}], sites[{id, name, url, autoFix, auditingSince, lastAuditAt, nextAuditAt, open, sent, working, verified}], activity[] }` |
| `PATCH /api/wordpress/sites/{id}` | `{ autoFix?, name? }`: change a blog's settings. |
| `GET /api/wordpress/sites/{id}/history` | Fix history: `{ online, url, entries: [{key, identifier, url, issue{check, title, tier, objectType, objectTitle, url, editUrl, todo, action}, role, status, state, sentAt, fixedAt, summary, agent, lastRunMs, verifiedAt, reopenedAt, review{at, verdict, note} \| null, reason}] }`. `reason` is why the agent stopped (needs_person only). `state` is verified, fixed, reopened, needs_person, wont_do, in_progress or queued. |
| `GET /api/wordpress/history` | Fix history for all blogs: `{ online, url, entries[...same as above plus siteId, lastRunId], sites{id: {name, url}} }`. `online` is false when Paperclip cannot be reached; statuses then fall back to the last known ones. |
| `GET /api/paperclip/runs/{runId}/log` | The last 200 log lines of one agent run: `{ lines[] }`. `runId` must be a UUID. |
| `POST /api/wordpress/sites/{id}/retry` | `{ key }`: give an issue the agent stopped on back to it, with the fix rebuilt from the latest audit. 409 when the problem is gone from the latest audit or a deletion is not approved. |
| `POST /api/wordpress/sites/{id}/history` | `{ key, verdict: "ok" \| "wrong", note? }`: an admin's check of a fix. `wrong` reopens the Paperclip issue with the note; the agent then hands it to a person. |
| `POST /api/wordpress/sites/{id}/answer` | `{ key, answer: "done" \| "wont" }`: answer an agent's "needs a person" card (same as Done / Won't do in Paperclip). 409 when no card is waiting. |
| `POST /api/wordpress/sites` | `{ url, username, appPassword, name? }`. Tests the credentials, then saves (`201 {site, info}`). 401 for a wrong password, 409 if already connected. |
| `GET /api/wordpress/sites/{id}` | `{ site, audit{at, counts, connector, yoast, notes, issues[], full{auditId, at, score, grade, matched, posts, running} \| null, checkDefs}, approvals, nextAuditAt, paperclip{configured, online, url, sent{key: {identifier, status, closedAt, url, reason}}, timing{key: live issue}, agents[{name, role, issueKey, startedAt, log[]}]}, history, checks }`. Issues with `advice: true` come from the full SEO crawl and are never sent to Paperclip. |
| `DELETE /api/wordpress/sites/{id}` | Disconnect and forget the password (audits are kept) |
| `POST /api/wordpress/sites/{id}/audit` | Audit now, verify/reopen Paperclip issues, and (with auto-fix on) send new ones: `{ at, issues, paperclip{verified[], reopened[]}, sent, sendError }` |
| `POST /api/wordpress/sites/{id}/approvals` | `{ keys[], approved }`. Only deletion issues of the latest audit (422 otherwise). With auto-fix on, approved deletions are sent to Paperclip at once: `{ approvals, sent, sendError }`. |
| `POST /api/wordpress/sites/{id}/paperclip` | `{ keys? }`. Creates Paperclip issues: `{ created[{key, identifier, role}], skipped[{key, reason}] }`. Unapproved deletions and already-open issues are skipped. |
| `GET /api/wordpress/sites/{id}/verify` | Per-post verification: `{ site, auditedAt, needsAudit, gsc{connected, property, reason}, rows[{post, seo{audited, open, fixed, waiting}, aiSections, record, tracks{seoFixes, intent, editorial, indexing, performance: {status, summary}}, afterReadyOn}] }`. Status is `verified`, `pending`, `not_verified` or `failed`. |
| `POST /api/wordpress/sites/{id}/verify` | Start the automatic verification run in the background: `202 { started }`. The GET above also returns `auto{ last{startedAt, finishedAt, posts, updated, sources, problems}, running }` |
| `GET /api/integrations` | Keyword data status (masked hints only): `{ country, countries, semrush{configured, hint}, keywordPlanner{configured, connected, customerId, ...}, searchConsole }`. `PATCH { country }` sets the country |
| `PUT\|DELETE\|POST /api/integrations/{semrush\|keyword-planner}` | Save keys (`{key}` or `{developerToken, clientId, clientSecret, customerId, loginCustomerId}`), remove them, or test the connection |
| `GET /api/integrations/google-ads/connect` · `/callback` | Google sign-in for Keyword Planner; returns to Settings → Keyword data |
| `GET /api/wordpress/sites/{id}/verify/export` | CSV, one row per post URL with each check's status and evidence |
| `PATCH /api/wordpress/sites/{id}/verify/{postId}` | Save one check: `{section:"intent"\|"editorial"\|"indexing"\|"performance", ...}`, or run a Search Console step: `{section:"gsc", action:"queries"\|"inspect"\|"baseline"\|"replace-baseline"\|"measure"}`. 412 when Search Console is not available for the blog; 409 when a baseline exists, the after-window is not complete yet, or there is nothing to review. |
| `GET /api/paperclip/settings` | `{ url, companyId, agents{Content, Media, Technical}, hasApiKey }` |
| `PUT /api/paperclip/settings` | `{ url?, companyId?, agents?, apiKey? }` (`apiKey: null` removes it) |
| `GET /api/paperclip/directory` | Live from Paperclip: `{ companies[{id, name, prefix}], agents[{id, name, role, title, status, adapter}] }` |

Each issue has `{key, check, title, tier, owner, object{type, id, title, url, editUrl}, found, todo, fix, requiresApproval, draft}`. `fix` is one of `set_meta_description`, `set_alt_text`, `delete_media`, `replace_link`, `delete_term`, `delete_post` or `manual`. The same `fix` is embedded in the Paperclip issue as an `auditpilot-fix` JSON block.

## Settings and system

| Route | Description |
| --- | --- |
| `GET /api/settings` | `{ secrets: [{ key, configured, source: dashboard\|environment\|engine-env-file\|user-keys-file\|null, hint: "••••abcd"\|null, usedFor }], defaults }` |
| `PUT /api/settings` | Body `{ "secrets": { "PAGESPEED_API_KEY": "…" \| null }, "defaults": { "maxPages": 40 } }`. `null` removes a key from the dashboard store. Values are validated, and invalid keys return `400` with per-key messages. |
| `POST /api/settings/verify` | Body `{ "service": "pagespeed" \| "dataforseo" }`. Makes one live request with the configured key and returns `{ ok, status: valid\|missing\|invalid\|api_disabled\|rate_limited\|unreachable\|error, message }`. PageSpeed uses one call of the key's quota; the DataForSEO account endpoint is free. The key is never echoed. |
| `GET /api/system/health` | `{ status, engineFound, reportsDirExists, running: [{id, domain, startedAt}] }` |
| `GET /api/system/diagnostics[?refresh=1]` | `{ versions: {engine, python, node}, rendering: {playwright, chromium}, checks: [{key, label, state: ok\|warning\|error, detail, action}] }`. Cached for 30 s. |

### Example

```bash
curl -s -X POST localhost:3000/api/audits -H 'content-type: application/json' \
  -d '{"url":"https://example.com","options":{"maxPages":10,"psi":false}}'
curl -N localhost:3000/api/audits/example.com-2026-11-18-1100/events
```
