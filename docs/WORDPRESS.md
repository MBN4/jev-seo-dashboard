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
| Thin content (posts under 300 words, pages under 150) | P2 | Content | No. It goes to a person (a **Done / Won't do** card in Paperclip with the exact task) |
| Duplicate post title | P2 | Content | No. It goes to a person |
| Image without alt text, shown in a post | P2 | Media | Writes alt text from the image name |
| Unused image (not in any post, page, featured image, gallery, site icon, logo or setting) | Weekly | Media | Deletes it permanently, **only after you approve** |
| Empty category or tag | Weekly | Content | Deletes it, **only after you approve** |

Drafted descriptions are built from the post's own text and never copy another post's description. They are marked "Drafted from the post's own text" in AuditPilot. Read them before relying on them.

## Safety rules

- **Deletions need your approval.** Tick **Approve deletion** on the blog page. Unapproved deletions are never sent.
- The Media agent re-checks that an image is still unused just before deleting it.
- Posts go to the Trash (restorable for 30 days), not deleted outright.
- Each agent may only run its own role's actions and only on the blogs in its `WP_ALLOWED_SITES`.
- Content that needs writing (thin posts, duplicate titles) is never invented. It is handed to a person in Paperclip: the issue moves to review with a card that names the exact task. Do the task, then click **Done** (or **Won't do**) on the card. If you click Done but the problem is still there, the next audit reopens the issue and asks again.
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

### Scripted or AI agents

The fixer agents in `paperclip-agents/wp-fixer.mjs` are plain scripts. They apply the exact fix AuditPilot wrote, with no AI and no cost. Tasks that need writing are handed back to a person.

To have an AI write those, add a Claude Code agent in Paperclip (adapter `claude_local`, with an Anthropic API key stored as a Paperclip secret) to the Content role in AuditPilot. Each issue carries the full task and an `auditpilot-fix` JSON block. AuditPilot still verifies the result on the next audit.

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
