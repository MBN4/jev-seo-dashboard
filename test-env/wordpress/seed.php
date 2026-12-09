<?php
/**
 * Seed one test blog with realistic posts and deliberate SEO problems.
 * Run per site:  wp --url=http://localhost:8088/<slug>/ eval-file seed.php <slug>
 * Runs once per site (marker option); `setup.sh --reset` starts from scratch.
 */
if (!defined('ABSPATH')) exit;
require_once ABSPATH . 'wp-admin/includes/image.php';
require_once ABSPATH . 'wp-admin/includes/file.php';
require_once ABSPATH . 'wp-admin/includes/media.php';

$slug = $args[0] ?? 'blog';
if (get_option('auditpilot_seeded')) { WP_CLI::log("$slug: already seeded"); return; }

$topics = [
  'clustox'     => ['AI software development', 'custom software', 'product teams', 'DevOps pipelines'],
  'tellbear'    => ['AI cold email', 'personalized outreach', 'sales prospecting', 'reply rates'],
  'emailverify' => ['email verification', 'bounce rates', 'list cleaning', 'sender reputation'],
  'inboxwarm'   => ['email warm-up', 'inbox placement', 'domain reputation', 'deliverability'],
  'mycoldinbox' => ['cold email infrastructure', 'sending domains', 'mailbox setup', 'outreach at scale'],
];
[$t1, $t2, $t3, $t4] = $topics[$slug] ?? ['blogging', 'content', 'writing', 'audience'];

function ap_words($topic, $n) {
  $s = [
    "Teams that invest in $topic see clearer results when they measure every step.",
    "A practical approach to $topic starts with a small, well defined goal.",
    "Most mistakes with $topic come from skipping the basics and moving too fast.",
    "Good $topic work combines solid data, honest testing and steady iteration.",
    "When you review $topic each month, patterns appear that a single test misses.",
    "The best guides on $topic explain why a step matters, not only how to do it.",
  ];
  $out = []; $i = 0;
  while (str_word_count(implode(' ', $out)) < $n) { $out[] = $s[$i % count($s)]; $i++; }
  $paras = array_chunk($out, 4);
  return implode("\n\n", array_map(fn($p) => '<!-- wp:paragraph --><p>' . implode(' ', $p) . '</p><!-- /wp:paragraph -->', $paras));
}

function ap_image($label, $color) {
  $im = imagecreatetruecolor(800, 450);
  [$r, $g, $b] = $color;
  imagefill($im, 0, 0, imagecolorallocate($im, $r, $g, $b));
  imagestring($im, 5, 30, 210, $label, imagecolorallocate($im, 255, 255, 255));
  $tmp = wp_tempnam($label) . '.png';
  imagepng($im, $tmp);
  imagedestroy($im);
  $file = ['name' => sanitize_title($label) . '.png', 'tmp_name' => $tmp];
  $id = media_handle_sideload($file, 0, $label);
  if (is_wp_error($id)) WP_CLI::error($id->get_error_message());
  return $id;
}

function ap_post($title, $content, $meta = null, $type = 'post', $thumb = 0, $cats = []) {
  $id = wp_insert_post(['post_title' => $title, 'post_content' => $content, 'post_status' => 'publish', 'post_type' => $type, 'post_category' => $cats], true);
  if (is_wp_error($id)) WP_CLI::error($id->get_error_message());
  if ($meta !== null) update_post_meta($id, '_yoast_wpseo_metadesc', $meta);
  if ($thumb) set_post_thumbnail($id, $thumb);
  return $id;
}

// Media: used with alt, used without alt, two unused, one used only as the site icon.
$img_feature = ap_image("$slug featured", [16, 120, 90]);
update_post_meta($img_feature, '_wp_attachment_image_alt', "Diagram of a $t1 workflow");
$img_inline  = ap_image("$slug inline chart", [40, 80, 160]);           // used, but no alt text
$img_unused1 = ap_image("$slug old banner", [160, 60, 40]);              // never used
$img_unused2 = ap_image("$slug draft screenshot", [120, 120, 120]);      // never used
$img_icon    = ap_image("$slug site icon", [200, 150, 20]);              // used only as site icon
update_option('site_icon', $img_icon);

$cat = (int) wp_create_category(ucfirst($t1));
wp_create_category('Old News'); // stays empty

$inline_url = wp_get_attachment_url($img_inline);
$site = home_url('/');

// 1. Good guide (with an image that has no alt text) and a valid internal link
$p2 = ap_post("How to improve $t2", ap_words($t2, 480), "Learn how to improve $t2 step by step: what to measure, what to test first and the mistakes that cost teams the most time.", 'post', 0, [$cat]);
$p1 = ap_post(ucfirst($t1) . ': the complete guide',
  ap_words($t1, 650) . "\n\n<!-- wp:image {\"id\":$img_inline} --><figure class=\"wp-block-image\"><img src=\"$inline_url\" alt=\"\" class=\"wp-image-$img_inline\"/></figure><!-- /wp:image -->\n\n<!-- wp:paragraph --><p>Next, read <a href=\"" . get_permalink($p2) . "\">how to improve $t2</a>.</p><!-- /wp:paragraph -->",
  "A complete guide to $t1: how it works, how to plan it and how to measure results, with examples from real teams.", 'post', $img_feature, [$cat]);
// 2. Broken internal link
ap_post("Checklist for $t3", ap_words($t3, 420) . "\n\n<!-- wp:paragraph --><p>See also our <a href=\"{$site}old-deleted-post/\">older $t3 checklist</a>.</p><!-- /wp:paragraph -->",
  "A practical $t3 checklist you can use every week to catch problems early and keep results steady.", 'post', 0, [$cat]);
// 3. Thin post
ap_post("Quick note on $t4", ap_words($t4, 70), "A short note on $t4 and why it matters this quarter.");
// 4. Missing meta description
ap_post("Why $t4 matters", ap_words($t4, 430), null);
// 5. Meta too long
ap_post("$t2 mistakes to avoid", ap_words($t2, 400), str_repeat("This article explains the most common $t2 mistakes and how to avoid them in detail. ", 3));
// 6 + 7. Duplicate meta descriptions
$dup = "Our monthly update: what changed this month, what we learned from it, and what the team plans to work on next month.";
ap_post("Monthly update: $t1", ap_words($t1, 380), $dup);
ap_post("Monthly update: $t3", ap_words($t3, 380), $dup);
// 8. Off-topic meta description
ap_post("Measuring $t3 results", ap_words($t3, 420), "The best pizza recipes from Naples, with tips on dough, toppings and wood-fired ovens.");
// 9. Duplicate title (same as post 1)
ap_post(ucfirst($t1) . ': the complete guide', ap_words($t1, 360), "Another look at $t1 for teams that are just getting started with it.");
// 10. Meta too short
ap_post("$t4 in practice", ap_words($t4, 410), "Read more here.");
// 11. A good page
ap_post('About us', ap_words($t1, 340), "Who we are, what we do in $t1 and how we help teams get better results.", 'page');

update_option('auditpilot_seeded', 1);
WP_CLI::success("$slug seeded: 10 posts, 1 page, 5 images (2 unused, 1 without alt), 1 empty category");
