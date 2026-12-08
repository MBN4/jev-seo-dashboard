#!/usr/bin/env bash
# Build the test WordPress multisite: http://localhost:8088 (admin / admin).
#   ./setup.sh          create (or reuse) and seed
#   ./setup.sh --reset  delete everything and start again
set -euo pipefail
cd "$(dirname "$0")"
URL="http://localhost:8088"
SITES="clustox tellbear emailverify inboxwarm mycoldinbox"

if [ "${1:-}" = "--reset" ]; then docker compose down -v --remove-orphans; fi

mkdir -p cache
[ -s cache/wordpress-seo.zip ] || curl -fsSL -o cache/wordpress-seo.zip https://downloads.wordpress.org/plugin/wordpress-seo.latest-stable.zip

docker compose up -d
wp() { docker compose exec -T cli wp "$@"; }
echo "Waiting for WordPress files…"
for i in $(seq 1 60); do docker compose exec -T cli test -f /var/www/html/wp-config.php && break; sleep 2; done

if ! wp core is-installed --network 2>/dev/null; then
  echo "Installing multisite…"
  wp core multisite-install --url="$URL" --title="Test Blogs" --admin_user=admin --admin_password=admin --admin_email=admin@example.test --skip-email --skip-config
  # Multisite constants live in a small file wp-config.php already includes (see docker-compose.yml).
  docker compose exec -T -u 0 wordpress sh -c "cat > /var/www/html/wp-multisite.php <<'PHP'
<?php
define('MULTISITE', true);
define('SUBDOMAIN_INSTALL', false);
define('DOMAIN_CURRENT_SITE', 'localhost:8088');
define('PATH_CURRENT_SITE', '/');
define('SITE_ID_CURRENT_SITE', 1);
define('BLOG_ID_CURRENT_SITE', 1);
PHP
chown www-data:www-data /var/www/html/wp-multisite.php"
  docker compose exec -T -u 0 wordpress sh -c "cat > /var/www/html/.htaccess <<'HT'
RewriteEngine On
RewriteRule .* - [E=HTTP_AUTHORIZATION:%{HTTP:Authorization}]
RewriteBase /
RewriteRule ^index\.php$ - [L]
RewriteRule ^([_0-9a-zA-Z-]+/)?wp-admin$ \$1wp-admin/ [R=301,L]
RewriteCond %{REQUEST_FILENAME} -f [OR]
RewriteCond %{REQUEST_FILENAME} -d
RewriteRule ^ - [L]
RewriteRule ^([_0-9a-zA-Z-]+/)?(wp-(content|admin|includes).*) \$2 [L]
RewriteRule ^([_0-9a-zA-Z-]+/)?(.*\.php)$ \$2 [L]
RewriteRule . index.php [L]
HT
chown www-data:www-data /var/www/html/.htaccess"
fi

echo "Plugins…"
docker compose cp cache/wordpress-seo.zip cli:/tmp/wordpress-seo.zip
wp plugin is-installed wordpress-seo || wp plugin install /tmp/wordpress-seo.zip
wp plugin activate wordpress-seo --network || true
wp plugin activate auditpilot-connector --network || true
wp rewrite structure '/%postname%/' >/dev/null

for s in $SITES; do
  if ! wp site list --field=url | grep -q "/$s/"; then
    wp site create --slug="$s" --title="$s blog" --email=admin@example.test >/dev/null
  fi
  wp --url="$URL/$s/" rewrite structure '/%postname%/' >/dev/null
  wp --url="$URL/$s/" eval-file /seed/seed.php "$s"
done

if [ ! -s cache/app-password.txt ]; then
  wp user application-password create admin auditpilot --porcelain > cache/app-password.txt
fi
echo
echo "Ready:  $URL/<blog>/   (blogs: $SITES)"
echo "Admin:  $URL/wp-admin/network/   user admin / password admin"
echo "Application password for AuditPilot (user admin): $(cat cache/app-password.txt)"
