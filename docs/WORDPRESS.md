# WordPress blogs and Paperclip

AuditPilot audits WordPress blogs post by post and can hand what it finds to a [Paperclip](https://github.com/paperclipai/paperclip) team. Each agent on that team has a role and fixes only its own kind of problem. AuditPilot then re-checks the blog and closes each Paperclip issue only when the problem is really gone.

```
AuditPilot ──audit (REST API)──▶ WordPress blog
    │  issues + exact fix
    ▼
Paperclip ── Content Fixer ──▶ meta descriptions, sample content, empty categories
          ── Media Fixer   ──▶ alt text, unused images (after your approval)
          ── Technical     ──▶ broken internal links
    ▲
    └── next audit: problem gone → issue closed "Verified by AuditPilot"; still there → reopened
```

Every blog is audited once a day. After each audit (scheduled or **Audit now**), AuditPilot:

1. verifies earlier fixes (closes them in Paperclip) and reopens fixes that did not hold;
2. sends new issues to Paperclip when the blog's **Auto-fix** switch is on (default). Deletions are only sent after you approve them;
3. writes each step to the activity log (`data/wordpress/activity.json`) shown on the Overview.

The Overview and blog pages read Paperclip's run records (`heartbeat-runs` and their logs), so they show which agent is working on which issue, for how long, and its latest log lines.

## What is checked

| Check | Priority | Who fixes it | Automatic fix |
|---|---|---|---|
| Sample content still published ("Hello world!", "Sample Page") | P1 | Content | Moves it to the Trash, **only after you approve** |
| Broken internal link (target returns 404/410/5xx) | P1 | Technical | Points the link at the closest live post, or removes the link and keeps its text |
| Meta description missing | P2 | Content | Writes one from the post's opening sentences |
| Meta description too long (over 160 characters) | P2 | Content | Shortens it at a sentence or word boundary |
| Meta description too short (under 70 characters) | P2 | Content | Writes a fuller one from the post |
| Meta description duplicated on several posts | P2 | Content | Writes a unique one for each post |
| Meta description doesn't match the post (shares no key words with the title) | P2 | Content | Writes one from the post |
| Thin content (posts under 300 words, pages under 150) | P2 | Content | With the AI writer: expands the post to 600 words (300 for pages), keeping every existing sentence, link and image. Without it: goes to a person |
| Duplicate post title | P2 | Content | With the AI writer: gives the post a new, distinct title. Without it: goes to a person |
| Image without alt text, shown in a post | P2 | Media | Writes alt text from the image name |
| Unused image (not in any post, page, featured image, gallery, site icon, logo or setting) | Weekly | Media | Deletes it permanently, **only after you approve** |
| Empty category or tag | Weekly | Content | Deletes it, **only after you approve** |

Drafted descriptions are built from the post's own text and never copy another post's description. They are marked "Drafted from the post's own text" in AuditPilot. Read them before relying on them.

## The full SEO audit of each blog

The same full audit used for websites (Google checklist, Site Explorer, Technical SEO and Extra checks) also runs for the blogs:

- AuditPilot crawls the blogs' host (for example `https://blogs.theclustox.com/`) like a normal **New audit**. One crawl covers every blog on that host. A new crawl starts by itself when the last one is older than 20 hours, during a blog audit, if there is room for another audit.
- At every blog audit, the newest finished crawl is matched to the blog's posts and pages by their address. The blog page shows a **Full SEO audit** card with the score and buttons that open the crawl's Google checklist, Site Explorer, Technical SEO and Extra checks.
- Findings an agent can fix inside a post become normal issues and go to the agents:

| Found by the crawl | Priority | Who fixes it | Automatic fix |
|---|---|---|---|
| SEO title missing, too long, too short, duplicated, or without the focus keyword | P2 | Content | With the AI writer: sets a 30–60 character Yoast SEO title. Without it: goes to a person |
| Link in a post that goes through a redirect | Weekly | Technical | Points the link straight at the final address |
| Link in a post to another site's page that is gone (404 or 410) | P2 | Technical | Removes the link and keeps its text |

- Everything else the crawl found on the blog's pages (headings, canonical tags, noindex, structured data, speed, Open Graph, E-E-A-T, readability, internal linking, security headers and so on) is listed under **Advice from the full SEO audit**, one entry per check, with the fix. These live in the theme, the server or the content plan rather than in a post's fields, so they are never sent to the agents. Site-wide findings (for example HSTS or robots.txt) are shown on the host's root blog only.
- Checks the blog audit already does from WordPress itself (meta descriptions, thin content, broken internal links, alt text) are not repeated.
- A fix made since the crawl (a new SEO title, a corrected link) counts as fixed straight away; the next crawl confirms it.
- The crawl only works on public sites. For the local test WordPress, the blog page says so and only the WordPress checks run.

## Per-blog verification

The **Verification** tab of each blog records four checks per post URL, next to AuditPilot's own checks. Each has a status: **Verified**, **Pending** (a review or new data is still due), **Not verified** (the evidence or access is not available) or **Failed** (indexing only: Google reports the URL as not indexed).

1. **Search intent and keyword demand.** Load the post's top Search Console queries (last 28 complete days), look at the search results, and optionally note demand from Semrush or Google Keyword Planner. Record the primary query, the reader's intent (informational, commercial, transactional, navigational) and the gap the update should address. Verified only when there is evidence: Search Console queries, a demand figure or a search-results note.
2. **Editorial sign-off.** A reviewer ticks: answers the main question, facts and steps checked against sources, examples accurate, and (when the agents added sections) AI-added sections checked for repetition. Records reviewer and review date. Verified only when everything is ticked and the result is "Passed".
3. **Google indexing.** URL Inspection in Search Console: coverage state, verdict, Google-selected canonical, last crawl. Kept separate from AuditPilot's re-audit. Pending when Google last crawled the post before the update went live. Without Search Console the result can be recorded by hand from URL Inspection.
4. **Performance after the update.** A baseline (clicks, impressions, CTR, average position, top 25 queries) is recorded before editing: automatically when fixes are sent to the agents (if Search Console is connected), or with "Record baseline". Log the date the update went live; an equal window after it can be measured once its data is complete (Search Console lags about 3 days). If CTR falls, the comparison lists which queries lost position or CTR before another edit is recommended. Verified once someone reviews the comparison.

The three tracks (**SEO fixes verified**, **Editorial review passed**, **Search performance reviewed**) are counted separately. Records are stored in `data/wordpress/verify/<siteId>.json`. "CSV" downloads one row per URL with every status and its evidence.

A local test blog (localhost) is never a Search Console property, so its Search Console checks show Not verified.

### Automatic verification

All four checks run by themselves after every blog audit (in the background), and on demand with **Run automatic checks now** on the Verification tab (`POST /api/wordpress/sites/{id}/verify`). A run is skipped if one finished less than 6 hours ago, unless it was started by an audit or the button. A record a person entered is never overwritten.

- **Intent and demand:** the primary query is the post's Search Console query with the most impressions (otherwise the Yoast focus keyword, otherwise the title). Semrush (`phrase_this`) and Google Keyword Planner (Google Ads API `generateKeywordHistoricalMetrics`) add monthly searches, cost per click, competition and intent; results are cached 30 days in `data/integrations/demand-cache.json`. The gap lists searches whose words do not appear in the post. Refreshed every 7 days. With no source connected, nothing is saved and the check stays Not verified.
- **Editorial:** the reviewer is "AuditPilot (automatic)". Passes when: the title or opening contains the main query's words and the post has headings; at least 300 words; no repeated headings, sentences or near-duplicate paragraphs; at least one example, list, table or code block; every outside link opens (each link goes through the same private-address guard as audits). It re-runs when the post changes or after 30 days. It cannot check that facts are true; a person can still review by hand.
- **Indexing:** URL Inspection when there is no result, the result is older than 7 days, or Google last crawled before the update.
- **Performance:** the publication date is the date the agents' fix was closed, otherwise the post's last change in WordPress. The baseline is the 28 days before it; the after-window is measured when complete and reviewed automatically with the comparison advice as the note.

Each run is logged to `data/wordpress/verify/<siteId>.auto.json` (sources used, counts updated, problems).

### Connect Semrush and Google Keyword Planner

Settings → **Keyword data**. Keys are stored in `data/integrations/keys.json` (file mode 0600, never in the settings table, never returned by the API; only a masked hint is shown).

- **Semrush:** paste the API key (Semrush → Subscription info → API units). Needs the Business plan or bought API units; about 10 units per new phrase.
- **Google Keyword Planner:** needs a Google Ads manager account developer token with Basic access (test tokens return no volumes), a Google Cloud OAuth client of type *Web application* with the redirect URI shown on the page, and the Google Ads customer ID. Click **Connect Google Ads** to sign in; AuditPilot stores only the refresh token. The newest Google Ads API version that answers is detected and remembered.
- **Country** sets which Semrush database and Keyword Planner location are used.

## Safety rules

- **Deletions need your approval.** Tick **Approve deletion** on the blog page. Unapproved deletions are never sent.
- The Media agent re-checks that an image is still unused just before deleting it.
- Posts go to the Trash (restorable for 30 days), not deleted outright.
- Each agent may only run its own role's actions and only on the blogs in its `WP_ALLOWED_SITES`.
- Writing (thin posts, duplicate titles, descriptions that could not be drafted) is done by the **AI writer** when it is turned on (see below). The writer only reworks what the post already says and must not invent numbers, studies, quotes, names, prices or stories. Before anything is saved, the agent checks the result: every existing link and image is still there, no new links, no scripts or embeds, and enough words. Anything that fails a check is not saved and goes to a person with the reason. WordPress keeps the previous version under **Revisions**, so every change can be undone.
- Without the AI writer, writing tasks go to a person: the issue moves to review with a card that names the exact task. Do the task, then click **Done** (or **Won't do**). If you click Done but the problem is still there, the next audit reopens the issue and asks again.
- When an agent stops on an issue, the blog page shows its reason in **Needs you** (for example a refused WordPress password, or a blog missing from `WP_ALLOWED_SITES`). Fix the cause and press **Try again**: the issue goes back to the agent with the fix rebuilt from the latest audit.
- AuditPilot, not the agent, decides when an issue is fixed. If an agent says "done" but the next audit still finds the problem, the issue is reopened.
- WordPress application passwords are stored on the AuditPilot machine in `data/wordpress/secrets.json` (mode 600). The API never returns them. In Paperclip, the setup script stores the password as a company secret.

## Set up the real blogs (blogs.theclustox.com)

AuditPilot must run on a computer that can reach the blogs, such as your laptop or office server.

1. **Install the connector plugin.** Zip `wordpress-plugin/auditpilot-connector/` and, in **Network Admin → Plugins → Add New → Upload**, upload it and click **Network Activate**. It is read-only. It lets AuditPilot read and write Yoast meta descriptions through the REST API and reports which images are used where. Without it, the audit still runs but skips unused-image detection.
2. **Create a WordPress user for the bot.** An Editor is enough for content, but deleting media and categories needs a role with `delete_posts`, `upload_files` and `manage_categories`. Add the user to each blog of the network.
3. **Create an application password.** Log in as that user and go to **Users → Profile → Application Passwords**. Name it "AuditPilot" and copy the password.
4. **Connect each blog in AuditPilot.** Go to **Blogs → Connect a blog** and enter the address (for example `https://blogs.theclustox.com/clustox/`), the username and the application password. AuditPilot tests the connection before saving. Repeat for `/tellbear/`, `/emailverify/`, `/inboxwarm/`, `/mycoldinbox/` and the main site `https://blogs.theclustox.com/`.
5. **Audit.** Press **Audit now** on a blog. After that, AuditPilot re-audits each blog once a day and verifies Paperclip's work.

## Set up Paperclip

1. Install and start Paperclip on the same machine. You need Node 20 or newer.
   ```bash
   npx paperclipai onboard --yes
   ```
2. Create the team. This creates a company, a WordPress secret and the three fixer agents.
   ```bash
   PAPERCLIP_URL=http://127.0.0.1:3100 WP_USERNAME=seo-bot WP_APP_PASSWORD='xxxx xxxx xxxx xxxx xxxx xxxx' WP_ALLOWED_SITES=https://blogs.theclustox.com/clustox/,https://blogs.theclustox.com/tellbear/,https://blogs.theclustox.com/emailverify/,https://blogs.theclustox.com/inboxwarm/,https://blogs.theclustox.com/mycoldinbox/,https://blogs.theclustox.com/ node paperclip-agents/setup-team.mjs
   ```
3. In **AuditPilot → Settings → Paperclip**, enter Paperclip's address. Then choose the company and one agent per role.
4. On a blog page, approve any deletions you agree with, then press **Send to Paperclip**. Each issue shows its Paperclip number and live status. When the next audit confirms a fix, the status shows **Verified fixed**.

### The AI writer

The fixer agents in `paperclip-agents/wp-fixer.mjs` apply the exact fix AuditPilot wrote, with no AI and no cost. For writing jobs they need a writer. Options:

- **Free: Ollama**, a model that runs on your own computer. No key, no account, nothing to pay. It needs about 8 GB of RAM and is slower (a few minutes per post on a laptop) and simpler in style than Claude, so check its changes in Fix History.
  ```bash
  curl -fsSL https://ollama.com/install.sh | sh
  ```
  ```bash
  ollama pull qwen2.5:3b
  ```
  Ollama starts by itself after installing. The agents find it at `http://127.0.0.1:11434` and pick `qwen2.5:3b` if it is installed, then `qwen2.5:7b`, then the first installed model. Set `OLLAMA_MODEL` on the agents to choose another (`qwen2.5:7b` writes better but needs about 5 GB of free memory and is slower).

  To make the agents use **only** Ollama (never Claude Code or a paid key), run this once while Paperclip is running:
  ```bash
  node paperclip-agents/add-writer.mjs --ollama
  ```
  Add `--model qwen2.5:7b` to choose the model. It also lets each agent run take up to an hour (instead of 10 minutes), because a local model on a laptop can need 10–20 minutes for a long post.

Without that, the agents use the first writer they find: an API key, then Claude Code, then Ollama. Set `AI_WRITER=ollama` (or `claude`, `api`, `off`) on the agents to choose one.

1. **Claude Code with your claude.ai account (no API key).** Install it once on the computer that runs Paperclip and sign in:
   ```bash
   npm install -g @anthropic-ai/claude-code
   ```
   ```bash
   claude
   ```
   Choose to sign in with your Claude account, then type `/exit`. The agents find the `claude` program on their own (set `CLAUDE_BIN=/full/path/to/claude` on the agents if it is somewhere unusual). Writing then counts toward your Claude plan's usage limits; there is no extra bill. The agent runs it with no tools and no saved session: it only receives the post text and returns new text.
2. **An Anthropic API key**, billed per use on console.anthropic.com. Store it on the agents as a Paperclip secret:
   ```bash
   read -rs ANTHROPIC_API_KEY && export ANTHROPIC_API_KEY
   PAPERCLIP_URL=http://127.0.0.1:3100 node paperclip-agents/add-writer.mjs --company <company id>
   ```
   (`read -rs` waits for you to paste the key and shows nothing; press Enter after pasting.) Remove it again with `--off`.
3. **`ant auth login`** (an Anthropic Console sign-in) on that computer.

`AI_WRITER=off` on the agents turns writing off; `WRITER_MODEL` picks the model (default `claude-opus-5-5` with a key).

Then press **Audit now** on the blog and **Try again** on the writing items in **Needs you**. AuditPilot still verifies every result on the next audit, and you can check each change in **Fix History** (before and after).

## Local test environment

`test-env/wordpress/` builds a throwaway WordPress multisite in Docker. It uses WordPress 7.1 with Yoast SEO 29 and the connector, and has the same five blogs. Every blog is seeded with known problems: missing, long, short, duplicate and off-topic meta descriptions, a thin post, a duplicate title, unused images, an image without alt text, a broken link, an empty category and the sample content.

```bash
test-env/wordpress/setup.sh          # build and seed (http://localhost:8088 or the next free port, admin/admin)
test-env/wordpress/setup.sh --reset  # wipe and start over
```

AuditPilot refuses private addresses by default. Start it with `AUDITPILOT_WP_ALLOW_PRIVATE=1` **only** for this local test. The application password for the test is written to `test-env/wordpress/cache/app-password.txt`, which Git ignores.

In the end-to-end test on the clustox test blog:

- the audit found 16 issues;
- 14 were sent, and the 2 unapproved deletions were held back;
- the agents fixed 12 automatically;
- 2 writing tasks were handed to a person;
- the re-audit verified and closed all 12 fixes in Paperclip.
