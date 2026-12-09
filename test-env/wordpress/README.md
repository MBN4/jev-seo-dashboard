# Test WordPress multisite

A throwaway WordPress 7.1 multisite with Yoast SEO and the AuditPilot connector, seeded with known SEO problems. It is used to test the Blogs audit and the Paperclip fixers. See [docs/WORDPRESS.md](../../docs/WORDPRESS.md).

```bash
./setup.sh          # http://localhost:8088/<blog>/  admin/admin (or the next free port; it prints the address)
./setup.sh --reset  # wipe and rebuild
./reseed.sh clustox # put every seeded SEO problem back into one blog (for a demo); login and app password stay the same
docker compose down -v   # remove everything (run in this folder)
```

Blogs: `/clustox/`, `/tellbear/`, `/emailverify/`, `/inboxwarm/`, `/mycoldinbox/`, and the main site. The admin application password is written to `cache/app-password.txt`, which Git ignores. Start AuditPilot with `AUDITPILOT_WP_ALLOW_PRIVATE=1` to connect to localhost. Never set it in production.
