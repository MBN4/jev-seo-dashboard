#!/usr/bin/env bash
# Put all the seeded SEO problems back into ONE test blog, for a fresh demo.
#   ./reseed.sh            the clustox blog
#   ./reseed.sh tellbear   another blog
# Deletes that test blog's posts, pages, images and categories, then seeds it again.
# The admin login and the application password AuditPilot uses stay the same.
# Only touches this throwaway docker WordPress, never a real site.
set -euo pipefail
cd "$(dirname "$0")"
BLOG="${1:-clustox}"
[ -s cache/port ] || { echo "The test WordPress was never set up here. Run ./setup.sh first."; exit 1; }
export WP_TEST_PORT="$(cat cache/port)"
URL="http://localhost:$WP_TEST_PORT/$BLOG/"
docker compose up -d >/dev/null
wp() { docker compose exec -T cli wp --url="$URL" "$@"; }
for i in $(seq 1 30); do wp core is-installed --network 2>/dev/null && break; sleep 2; done
SITES="$(wp site list --field=url)"
grep -q "/$BLOG/" <<<"$SITES" || { echo "There is no test blog called $BLOG."; exit 1; }

echo "Clearing $URL …"
ids="$(wp post list --post_type=post,page,attachment,revision,wp_block --post_status=any,inherit,trash --format=ids)"
[ -n "$ids" ] && wp post delete $ids --force >/dev/null
for t in $(wp term list category --field=term_id); do [ "$t" = 1 ] || wp term delete category "$t" >/dev/null; done
for t in $(wp term list post_tag --field=term_id); do wp term delete post_tag "$t" >/dev/null; done
wp option delete auditpilot_seeded site_icon >/dev/null 2>&1 || true

# WordPress's own sample content (AuditPilot flags it as "default content")
wp post create --post_type=post --post_status=publish --post_title='Hello world!' --post_content='<!-- wp:paragraph --><p>Welcome to WordPress. This is your first post. Edit or delete it, then start writing!</p><!-- /wp:paragraph -->' >/dev/null
wp post create --post_type=page --post_status=publish --post_title='Sample Page' --post_name=sample-page --post_content='<!-- wp:paragraph --><p>This is an example page. It is different from a blog post because it will stay in one place.</p><!-- /wp:paragraph -->' >/dev/null

wp eval-file /seed/seed.php "$BLOG"
echo
echo "Done. In AuditPilot open Blogs → $BLOG and press Run audit."
