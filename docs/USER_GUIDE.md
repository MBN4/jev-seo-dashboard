# User guide

## After an audit: start with the Google checklist

Each audit opens with **Google guidelines**, which shows how the site measures up against Google's own Search guidance:

- an overall score (rules met out of rules checked);
- a tile per area, such as crawling, indexing, titles, content and E-E-A-T, structured data, page experience, spam policies and AI features;
- the five fixes to make first.

**Open Google checklist** lists every rule in plain language. Each one is marked:

- **Passed**;
- **Needs work** (with what was found, how to fix it, the affected URLs and Google's own page);
- **Not checked** (with the reason, for example "needs a PageSpeed key");
- **Manual check** (for things no crawler can detect, such as cloaking or manual actions).

## Site Explorer: find what is missing

**Site Explorer** shows every crawled URL, in the style of a desktop crawler:

- **Issues** ranks everything missing across all tabs. Click one to see the URLs.
- **Tabs** (Page titles, Meta description, H1, Canonicals, Links and more) have filters such as *Missing*, *Duplicate*, *Over 60 characters* or *Non-indexable*.
- **Rows** open the full page analysis when clicked.
- **CSV** exports the current tab and filter.


## Creating an audit

1. Open **New Audit**.
2. Enter the homepage URL. A bare domain works. Local, private and cloud-metadata addresses are refused.
3. Adjust the options:
   - **Maximum pages, depth and time budget** cap the crawl. The engine default is 60 pages.
   - **JavaScript rendering**: *Auto* renders only pages that need it. It requires Playwright and Chromium, and the form shows whether they are available.
   - **AI content evaluation** needs `TYPESAFE_API_KEY` and costs about one cent per site, with a hard spend cap.
   - **PageSpeed Insights** works without a key, but Google often rate limits unkeyed requests (HTTP 429).
   - **Advanced analysis (DataForSEO)** is paid per call, needs credentials, and always asks for confirmation.
4. The **Audit summary** panel lists what will run and what is missing. Press **Start audit**.

## Monitoring progress

The progress page shows the engine's seven stages: crawl, rules, DataForSEO, AI judgments, PageSpeed, scoring and report generation.

- **Stage states**:
  - *done*: the stage finished.
  - *in progress*: the stage is running now.
  - *skipped*: turned off, or a key is missing.
  - *stopped*: the audit failed or was cancelled during this stage.
- **The bar** counts finished stages out of 7. It is not an estimate.
- **Counters** show live numbers logged by the engine: URLs crawled (out of *up to* the page cap), pages judged and PageSpeed runs.
- **Warnings and errors** include rate limits, missing keys and engine errors. The full engine log is at the bottom.

You can close the tab. The audit keeps running, and the header shows *Auditing <domain>*. **Cancel audit** stops only that audit.

## Understanding scores

The score (0–100) and grade (A ≥ 90, B ≥ 75, C ≥ 60, D ≥ 40, F) are the engine's own.

- **Completeness** shows how many of the nine weighted categories could be scored.
- **Partial audit** appears when AI judgments or PageSpeed were unavailable, so some categories could not be assessed.
- **Caps** (for example "Capped at 60: not reliably served over HTTPS") are engine rules that limit the score.
- **Category scores** list each category's weight and the engine's note, such as "Rules only".

## Understanding findings

**Technical SEO** lists every finding with its severity, category, affected URLs, evidence and fix. Click a finding to open its explanation:

- **What we found:** one plain sentence, and why it matters to Google.
- **Notes:** common causes recognised automatically. Examples: Cloudflare's email protection creating a "broken" link on every page, Markdown pasted into a link, a stray `\"` at the end of an href, tracking pixels without alt text, and paginated pages sharing a title.
- **How to fix it:** numbered steps.
- **Exactly where:** for broken links, each broken address, its status, the pages that link to it with the link text, and the correct address when the data shows it. Other findings show a table, for example redirect hops, where a noindex comes from, word counts, or missing schema properties.
- Every address opens in a new tab. **Inspect** opens that crawled page's details on top. **All affected pages** has search, copy and CSV.

The same explanation opens from **Show exactly where and how to fix** in the Google Checklist and on each Recommendation.

- Filter by severity, category or source (rules, AI judgments, DataForSEO), search, and sort.
- Click a finding to open the detail drawer, which lists all URLs, links to Google's guidance and shows impact and effort.
- **No issue detected** lists the rules that passed.

**Pages** lists every crawled URL with its status, indexability, H1, word count, depth and links. Click a row to see its metadata, heading outline, content, links (with their HTTP status), structured data, findings and AI answers.

**AI Content** appears only when AI judgments ran. It shows the AI model's typed answers per page, such as intent, helpfulness, specificity, trust and title/meta fit, with a confidence band:

- *Confident*: the answer is reliable.
- *Needs review*: the model was undecided; check it yourself.

The model returns probabilities, not prose, so each answer is explained by the engine's criterion text that it matched.

**Performance** separates mobile and desktop. Each run shows either Lighthouse lab metrics plus real-user Core Web Vitals, or the reason it has no data (rate limited, failed or skipped). Missing values are shown as unavailable, never as 0.

## Using recommendations

Recommendations are the engine's ranked actions:

- **Priority:** P1, P2 or P3.
- **Impact:** 0–100.
- **Effort:** 1–4.
- **Quick win:** high impact, low effort.

Set a status (*Pending*, *In progress* or *Completed*) and add notes. Both are saved in the dashboard (`data/state.json`), never in the audit data. Filter by status, priority or quick wins.

## Managing history

**Audit History** lists every audit: those launched here and any audit already in your reports folder, including ones made with the CLI. It supports searching by domain, filtering by status and date, sorting and paging.

- **Remove from history** hides the entry but **does not delete files**. Use *Restore all* to bring entries back.
- **Rescan reports folder** picks up folders added outside the dashboard.

## Downloading reports

Use an audit's **Reports** tab or the **Reports** page. The files are the engine's originals:

- PDF, with an in-browser preview;
- Excel action tracker;
- Markdown report;
- raw `audit.json`;
- the evidence digest.

## Configuring APIs

In **Settings → API keys**, paste a key and press **Save**.

- Keys are write-only. The page shows only *Configured*, the source and a masked hint.
- **Remove** deletes a key from the dashboard store. Keys from your environment or the engine's `.env` stay in effect.

| Key | Needed for |
| --- | --- |
| `TYPESAFE_API_KEY` | AI judgments; without it they are off and the audit is marked partial |
| `PAGESPEED_API_KEY` | Higher PageSpeed quota. It is free from Google Cloud: enable the *PageSpeed Insights API*, then create an API key. |
| `DATAFORSEO_USERNAME` / `DATAFORSEO_PASSWORD` | Full mode only (paid) |

**Settings → Audit defaults** pre-fills the New Audit form. **Settings → Diagnostics** checks the engine, Python, its packages, Playwright and Chromium, the directories and the keys, with a suggested fix for each problem.

## Monitoring

Open **Monitoring** in the sidebar. The bell in the header shows how many changes you have not seen.

- **Site cards:** each card shows the latest score and trend, when the next audit runs, and the sitemap page count. Use them to change the schedule, **Run now**, **Pause**, or open the latest results. You can add your own sites below the cards.
- **What changed:** newest first.
  - **First audit:** what needs fixing.
  - **Daily audit:** score change, new problems, what got worse, what was fixed, and page changes such as broken pages, title or description edits, new noindex and new pages.
  - **Change detected:** found between audits from the homepage and sitemaps, for example "3 new pages in the sitemap" or "homepage title changed", with before and after.
- **Explanations:** click any issue to open its full explanation.

Audits run while AuditPilot is running. Leave `./start.sh` running, for example on an always-on machine, for true daily monitoring.

**Daily website audits** (top of the page) is **off** by default: the main websites are then only audited when you start an audit yourself. Switch it on to audit them on their schedule again. WordPress blogs are audited every day either way.

## New Audit: your sites and page counting

Pick a site from **Your sites**, or the chips under the URL field, or type any address. AuditPilot counts the site's pages from its sitemaps and sets **Maximum pages** and the time budget to match automatically. The maximum is 5,000 pages by default. You can still change the numbers before starting.

## Search Console

1. **Connect.** Open **Settings → Search Console** and follow the five steps. You create a Google Cloud project, enable the Search Console API, create a service account with a JSON key, and paste the key. Then add the service account email as a user on each property. Press **Test connection** to see which property each site uses.
2. **Read the data.** Open **Search Console** in the sidebar.
   - Pick a site and a period (7, 28 or 90 days). Every number is compared with the period before.
   - **Opportunities** lists where more traffic is most likely, each with what to do.
   - **Index status** shows Google's own answer for your top pages. **Open in Search Console** goes straight to the URL Inspection report.
3. **Get alerts.** Drops in clicks or impressions, pages that drop out of the index, and sitemap errors appear in **Monitoring** and on the bell.

Data syncs daily on its own. **Sync now** refreshes a single site.

## Progress

Open **Progress** and pick a site. Each day's audit is a report:

- **Fixed since last report / New since last report:** the change since yesterday's report.
- **Still to fix:** everything open, most important first and longest open first. It shows the owner and whether the issue is getting better or worse. Use the arrow to see exactly which pages were fixed or newly affected since the last report. Click an issue for its full explanation.
- **Fix log:** every issue that disappeared, and when.
- **Download report:** the same information as a Markdown file, for sharing with the team.

The first day shows only what is open. Comparisons start from the second report.

## Blogs (WordPress)

1. Go to **Blogs → Connect a blog**. Enter the blog address, a WordPress username and an application password (from **Users → Profile → Application Passwords**). Connect each blog of a multisite separately.
2. Press **Audit now**. Issues are listed by priority. Click one to see exactly what to change: the new meta description, the alt text, or the link to replace. You can copy them or open the post in WordPress.
3. Deletions (unused images, sample content, empty categories) show **Approve deletion**. Nothing is deleted until you tick it. With Auto-fix on, ticking it sends the deletion to Paperclip straight away, and you can watch it being done.
4. With **Auto-fix** on (the default), every audit sends new issues to Paperclip by itself; deletions still wait for your approval. With it off, tick the issues you want fixed and press **Send to Paperclip**. Each issue then shows its Paperclip number and a live status with time:
   - **Queued · 0 m 12 s**: sent, waiting for an agent; **Agent starting** means Paperclip has queued a run;
   - **Fixing · 8 s** (pulsing, ticking): an agent is working on it right now. The agent's name, timer and its live log appear above the list, and the issue's details show each step: found, sent, agent started, agent finished, verified;
   - **Fixed in 8.1 s · verifying next audit**: the agent finished; the next audit confirms it;
   - **Needs a person**: the issue needs writing, for example a thin post. Make the change in WordPress, then press **Done** right on the issue in AuditPilot (or **Won't do**). The same buttons are on the agent's card in Paperclip;
   - **Won't do**: someone clicked Won't do;
   - **Verified fixed**: AuditPilot's next audit confirmed the fix.
5. Blogs are re-audited every day (the page shows **Next audit in …**). Fixes that did not stick are reopened in Paperclip.
6. The **Full SEO audit** card shows the full crawl of the blog's host (Google checklist, Site Explorer, Technical SEO, Extra checks), with buttons to open each. SEO titles and links inside posts that it finds are sent to the agents like other issues. Everything else is listed under **Advice from the full SEO audit** for a person or developer. See [WORDPRESS.md](WORDPRESS.md#the-full-seo-audit-of-each-blog).

### Verification: four checks per post

Open a blog and choose the **Verification** tab. Every post has five statuses: SEO fixes (from AuditPilot), Intent, Editorial, Indexing and Performance.

**You don't need to fill these in.** AuditPilot runs all four checks by itself after every audit. The box at the top shows when it last ran and which data sources it used. Click **Run automatic checks now** to run them straight away. To get the most out of it, connect Search Console, Semrush and Google Keyword Planner in **Settings → Keyword data**. Anything marked **Automatic** was done by the app.

To change a result yourself, click a post, open a step and use **Change by hand**. The app never overwrites what a person entered. By hand, the steps are:

1. **Intent:** click "Load Search Console queries", search the main query in Google, and write the primary query, the reader's intent and the gap to fix. Add Semrush or Keyword Planner volume if you have it.
2. **Editorial:** the reviewer ticks the boxes, writes the sources they checked, picks "Passed" and saves.
3. **Indexing:** after the update is live, click "Inspect URL" (or copy the result from Search Console's URL Inspection by hand).
4. **Performance:** record the baseline before editing (done automatically when fixes are sent and Search Console is connected), enter the date the update went live, and click "Measure" when the app says the data is ready. Then review the comparison.

**Pending** means a review or new data is still due. **Not verified** means the evidence or access is missing. Download everything with **CSV**.

### Fix history: check what the agents changed

Choose **Fix History** in the sidebar to see the fixes for every blog in one place, or open a blog and choose its **Fix history** tab. Every issue sent to Paperclip is listed, newest first, grouped by day, with:

- **what changed**, in the agent's own words (for example the new meta description, or which image was deleted);
- **when**: sent to Paperclip, fixed (and by which agent, and how long it took), and verified by the next audit;
- **your check**: press **Looks right** after looking at the change, or **Not right** to reopen it. You can add a note saying what is wrong. A fix you mark *not right* goes to a person rather than back to the agent, because the agent would only repeat the same change.

- **before → after**: what the audit found and what the agent changed it to.

Click a card to open the full detail: before and after, the agent's report, a timeline with exact dates and times, and the agent's own log.

If Paperclip is not running, a yellow banner says so. History still shows the last known status, but approvals wait until Paperclip is started again (`npx paperclipai run` in its own terminal).

**Needs you** shows why the agent stopped on each item. Fix the cause (for example turn on the AI writer, see [WORDPRESS.md](WORDPRESS.md#the-ai-writer)) and press **Try again**, or make the change yourself and press **Done**.

On a blog's **What needs fixing** tab, issues are grouped by what happens next: **Waiting for your approval** (deletions, with *Approve all*), **Needs you**, **Ready to send**, **With the agents**, **Closed as won't do** and **Advice from the full SEO audit**.

The filters show **To check** (fixed but not yet checked by you), **Checked**, and **Needs attention** (reopened, or waiting for a person). Issues that need a person also have **Done** / **Won't do** buttons here.

### The Overview command center

The top of **Overview** shows the blogs live:

- **Status orb and headline**: what is happening now (auditing a blog, agents fixing, or all quiet) and a countdown to the next blog audit.
- **Pipeline**: Found → Sent → Working → Fixed → Verified, counted from the latest audits and Paperclip's own run records.
- **Agents**: one card per Paperclip agent. While it works you see the issue, a ticking timer and the last lines of its log; when idle, how long its last fix took.
- **Blogs**: each blog's share of issues verified fixed, open issues and its next audit.
- **Activity**: audits, issues sent, fixes verified, fixes reopened and errors, newest first.

The view refreshes every 1.5 seconds while something is moving and every 5 seconds otherwise.

See [WORDPRESS.md](WORDPRESS.md) for setup.

## Fixing an issue

Open any issue, in the Google Checklist, Technical SEO, Recommendations or Progress:

1. **Do this** is the fix in one sentence. **Copy for developer** copies a ready task with the exact changes and code.
2. **Exact changes** lists each page with **Find** → **Replace with** values. Each has a copy button.
3. **Ready-to-paste code** has a tab for each kind of server (Next.js, Express, nginx, Apache, Cloudflare). Pick the one your site uses.
4. **Where it happens** and **More detail** hold every affected page and the full explanation.

AuditPilot does not change your sites itself yet. Your developer applies the change, and the next daily audit marks the issue fixed in **Progress**.
