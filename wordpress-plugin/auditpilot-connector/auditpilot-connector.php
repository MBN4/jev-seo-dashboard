<?php
/**
 * Plugin Name:       AuditPilot Connector
 * Description:       Lets AuditPilot read SEO data (Yoast fields, where each image is used) and lets approved fixes update Yoast fields through the WordPress REST API. Adds no front-end output.
 * Version:           1.0.0
 * Requires at least: 6.0
 * Requires PHP:      8.0
 * Network:           true
 * License:           GPL-2.0-or-later
 */

if (!defined('ABSPATH')) exit;

const AUDITPILOT_CONNECTOR_VERSION = '1.0.0';

/**
 * Yoast stores the SEO title, meta description and focus keyphrase as protected post meta, which the
 * REST API hides by default. Register them so an authenticated user who can edit the post can read
 * and update them (e.g. POST /wp/v2/posts/12 {"meta":{"_yoast_wpseo_metadesc":"…"}}).
 */
add_action('init', function () {
    $keys = ['_yoast_wpseo_metadesc', '_yoast_wpseo_title', '_yoast_wpseo_focuskw'];
    foreach (['post', 'page'] as $type) {
        foreach ($keys as $key) {
            register_post_meta($type, $key, [
                'type'          => 'string',
                'single'        => true,
                'show_in_rest'  => true,
                'auth_callback' => fn($allowed, $meta_key, $post_id) => current_user_can('edit_post', $post_id),
                'sanitize_callback' => 'sanitize_text_field',
            ]);
        }
    }
});

add_action('rest_api_init', function () {
    register_rest_route('auditpilot/v1', '/info', [
        'methods'             => 'GET',
        'permission_callback' => fn() => current_user_can('edit_posts'),
        'callback'            => fn() => [
            'connector'  => AUDITPILOT_CONNECTOR_VERSION,
            'wordpress'  => get_bloginfo('version'),
            'yoast'      => defined('WPSEO_VERSION') ? WPSEO_VERSION : null,
            'multisite'  => is_multisite(),
            'site'       => home_url('/'),
        ],
    ]);

    // Where every image in the media library is used. Read-only.
    register_rest_route('auditpilot/v1', '/media-usage', [
        'methods'             => 'GET',
        'permission_callback' => fn() => current_user_can('upload_files'),
        'callback'            => 'auditpilot_media_usage',
    ]);
});

/**
 * Find every reference to each attachment: featured images, Yoast social images, content (by URL,
 * file name, wp-image-ID class or block/gallery IDs), site icon and logo, theme mods and any option
 * or post meta value that contains the file name. An image with no reference at all is "unused".
 */
function auditpilot_media_usage() {
    global $wpdb;
    $attachments = get_posts(['post_type' => 'attachment', 'post_status' => 'inherit', 'numberposts' => -1, 'post_mime_type' => 'image']);
    $usage = [];
    foreach ($attachments as $a) $usage[$a->ID] = [];

    // Featured images and Yoast social images
    $rows = $wpdb->get_results("SELECT post_id, meta_key, meta_value FROM {$wpdb->postmeta} WHERE meta_key IN ('_thumbnail_id','_yoast_wpseo_opengraph-image-id','_yoast_wpseo_twitter-image-id')");
    foreach ($rows as $r) {
        $id = (int) $r->meta_value;
        if (isset($usage[$id]) && get_post_status($r->post_id) && get_post_type($r->post_id) !== 'revision') {
            $usage[$id][] = ['type' => $r->meta_key === '_thumbnail_id' ? 'featured_image' : 'social_image', 'post_id' => (int) $r->post_id, 'url' => get_permalink($r->post_id)];
        }
    }

    // Content of every non-revision post
    $posts = $wpdb->get_results("SELECT ID, post_content, post_status, post_type FROM {$wpdb->posts} WHERE post_type NOT IN ('revision','attachment','nav_menu_item') AND post_status IN ('publish','draft','pending','private','future')");
    foreach ($attachments as $a) {
        $file = basename(get_attached_file($a->ID) ?: '');
        $stem = preg_replace('/\.[^.]+$/', '', $file);
        foreach ($posts as $p) {
            $c = $p->post_content;
            if ($c === '') continue;
            $hit = ($stem !== '' && strpos($c, $stem) !== false)
                || strpos($c, 'wp-image-' . $a->ID . '"') !== false || strpos($c, 'wp-image-' . $a->ID . ' ') !== false
                || preg_match('/"id":' . $a->ID . '[,}]/', $c)
                || preg_match('/ids="[^"]*\b' . $a->ID . '\b/', $c);
            if ($hit) $usage[$a->ID][] = ['type' => 'content', 'post_id' => (int) $p->ID, 'status' => $p->post_status, 'url' => get_permalink($p->ID)];
        }
    }

    // Site icon, logo, header and any option/theme mod mentioning the file
    $site_icon = (int) get_option('site_icon');
    $logo = (int) get_theme_mod('custom_logo');
    foreach ($attachments as $a) {
        if ($a->ID === $site_icon) $usage[$a->ID][] = ['type' => 'site_icon'];
        if ($a->ID === $logo) $usage[$a->ID][] = ['type' => 'site_logo'];
        $stem = preg_replace('/\.[^.]+$/', '', basename(get_attached_file($a->ID) ?: ''));
        if ($stem === '') continue;
        $like = '%' . $wpdb->esc_like($stem) . '%';
        $opt = $wpdb->get_col($wpdb->prepare("SELECT option_name FROM {$wpdb->options} WHERE option_value LIKE %s AND option_name NOT LIKE %s LIMIT 5", $like, '\_transient%'));
        foreach ($opt as $name) $usage[$a->ID][] = ['type' => 'option', 'name' => $name];
        $meta = $wpdb->get_results($wpdb->prepare("SELECT post_id, meta_key FROM {$wpdb->postmeta} WHERE meta_value LIKE %s AND meta_key NOT IN ('_wp_attached_file','_wp_attachment_metadata') LIMIT 5", $like));
        foreach ($meta as $m) if ((int) $m->post_id !== $a->ID) $usage[$a->ID][] = ['type' => 'post_meta', 'post_id' => (int) $m->post_id, 'key' => $m->meta_key];
    }

    $out = [];
    foreach ($attachments as $a) {
        $out[] = [
            'id'       => $a->ID,
            'title'    => $a->post_title,
            'url'      => wp_get_attachment_url($a->ID),
            'alt'      => (string) get_post_meta($a->ID, '_wp_attachment_image_alt', true),
            'uploaded' => $a->post_date_gmt,
            'bytes'    => (int) @filesize(get_attached_file($a->ID)),
            'used'     => count($usage[$a->ID]) > 0,
            'usage'    => $usage[$a->ID],
        ];
    }
    return ['site' => home_url('/'), 'images' => $out];
}
