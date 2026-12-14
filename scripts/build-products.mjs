// Static product-page generator.
//
// Why: mapleterroir.com is a Cloudflare Worker serving static assets, so Pages
// Functions do NOT run and there is no edge renderer. To give Google a unique,
// fully-formed page per product (instead of one client-rendered shell that caused
// the "Crawled, currently not indexed" drop), we pre-render one static HTML file
// per product from the product.html template, with unique <title>, meta, canonical,
// OG/Twitter, JSON-LD, and the product name + description baked into the body. The
// client JS still hydrates the gallery/variants/cart with live Shopify data on load.
//
// Run:  node scripts/build-products.mjs
// Output: products/<handle>.html  (served at /products/<handle>)
// Re-run whenever the catalog changes (new products, renamed handles, copy edits).
// A product page that already exists is UPDATED IN PLACE: only what comes from
// Shopify is rewritten (title, meta, canonical, OG, JSON-LD, the H1, the description,
// the price, the Origin row). Everything else on the page stays as it is: the Loox
// reviews (build-reviews.mjs), the PROOF and CTA blocks (build-blocks.mjs), the
// PDP-ABOUT and ANATOMY blocks, the badges, the breadcrumb (build-chrome.mjs) and any
// hand edit to the page's script. Until November 9, 2026 every page was rewritten
// whole from product.html, which had drifted from the live pages, so one re-run wiped
// all of that on 38 pages. Only a NEW product is rendered from product.html.
// A page that sets window.__PRODUCT_TITLE__ keeps that title in <title>, OG and the H1.

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const STOREFRONT_URL = 'https://maple-terroir.myshopify.com/api/2026-01/graphql.json';
const STOREFRONT_TOKEN = '59618e3b6f5e626df6c5f527b4972d3d';
const SITE = 'https://mapleterroir.com';

const ALL_PRODUCTS_QUERY = `{
  products(first: 250) {
    edges { node {
      id title handle description descriptionHtml productType vendor
      images(first: 1) { edges { node { url altText } } }
      variants(first: 1) { edges { node { sku barcode priceV2 { amount currencyCode } availableForSale } } }
    } }
  }
}`;

const escAttr = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const escText = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const widthUrl = (u, w) => (!u ? '' : u + (u.indexOf('?') === -1 ? '?' : '&') + 'width=' + w);

// Make the root-relative template work one directory deep (/products/<handle>).
// The ' exclusion keeps this away from JS string concatenations in inline scripts
// (e.g. '<img src="' + images[0].url + ...), which it used to mangle into src="/https://...
function absolutize(html) {
  return html.replace(
    /(href|src)="(?!https?:\/\/|\/\/|\/|#|mailto:|tel:|data:|javascript:|')([^"]+)"/g,
    (_, attr, path) => `${attr}="/${path}"`
  );
}

// Hand-written meta summaries for products whose Shopify copy reads badly once cut.
// Keyed by handle, each a complete thought under 160 characters.
const META_OVERRIDES = {
  // Shawn's notes on the running sheet, October 23, 2026 (his email of that day).
  'maple-syrup-medium-dark-roast-ground-coffee':
    'Medium-dark roast Arabica ground coffee from South America, blended with pure Maple Terroir maple syrup.',
  'maple-syrup-stroopwafel':
    'Canadian-style Dutch stroopwafels from Maple Terroir, filled with pure maple syrup and no artificial maple flavour.',
  'maple-leaf-mini-shortbread-cookies':
    'Bite-size maple leaf shortbread cookies made with flour, butter and eggs, sweetened with pure Maple Terroir maple syrup.',
  // The count, weight and price lead, for "mini stroopwafels" (content map item 29, November 15, 2026).
  'maple-syrup-mini-stroopwafel':
    'Mini stroopwafels sweetened with pure maple syrup: 15 bite-size pieces in a 128 g box for $8.99, about 60 cents each. Made in Ontario.',
  // The caddy's count and price each lead, for the brand searches that reach it (content map item 27, November 13, 2026).
  'pure-maple-syrup-stroopwafels-caddy':
    'A caddy of 35 individually wrapped 34 g maple syrup stroopwafels for $39.99, about $1.14 each. Made in Ontario. Kosher and non-GMO.',
  // Count, cocoa and price lead, for "chocolate stroopwafel" (STRENGTHEN SELLING, December 14, 2026).
  'cocoa-chocolate-maple-stroopwafels-caddy':
    'Chocolate Maple Stroopwafels: a caddy of 35 individually wrapped 34 g stroopwafels made with cocoa and a maple syrup filling, for $39.99, about $1.14 each.',
  // "Maple tea" leads, for the search (840 a month, Mangools, November 6, 2026); the rest is Shawn's.
  'maple-ceylon-tea':
    'Maple tea: premium Ceylon dried non-GMO black tea leaves from Sri Lanka, blended with Maple Terroir pure maple syrup and pure maple extract packed in Canada.',
  // "Maple butter" leads, for the search (3,800 a month, Mangools, November 6, 2026); the facts are the Shopify description's.
  'organic-maple-cream-butter-jar':
    'Maple butter made from pure maple syrup alone, boiled to 112°C and whipped into a smooth cream, with no butter or dairy in it. A 160 g jar for $11.99.',
  'maple-sugar-sea-salt-cookies':
    'Maple Terroir’s Maple Sugar & Sea Salt Cookies are made with Maple Terroir pure maple sugar, a touch of sea salt and non-GMO flour.',
  'maple-syrup-blueberry-cookies':
    'Maple Terroir’s Maple Syrup & Blueberry Cookies are made with Maple Terroir pure maple syrup, dried blueberries and non-GMO flour.',
  'maple-syrup-milk-chocolate-covered-almonds':
    'Maple syrup milk chocolate dipped roasted almonds are so popular, but we decided to make them even more mouth-watering.',
  'organic-first-tap-nouveau-limited-edition-pure-maple-syrup-limited-edition':
    'First Tap Organic Maple Syrup Nouveau is made on the first day of maple season, from the first tap of the tree. Each bottle is given a distinct serial number.',
  // "Maple popcorn" leads, with the bag size and case price (content map item 33, November 17, 2026).
  'handcrafted-pure-maple-syrup-butter-popcorn':
    'Maple butter popcorn in 100 g bags, made in Vancouver with non-GMO corn and pure maple syrup. $4.99 a bag, or $3.25 a bag in a case of 44.',
  // The size, grade and pack price lead, for "maple syrup 100ml" (content map item 31, November 16, 2026).
  'pure-maple-syrup-maple-leaf-bottle-100ml':
    'Pure maple syrup, 100 mL, in a glass maple leaf bottle. Canada Grade A, Dark Robust Taste. $11.99 a bottle, or $8.99 each in a pack of 48.',
  'pure-maple-syrup-maple-leaf-bottle-250ml':
    'Our iconic 250ml maple leaf jar of pure maple syrup, Canada Grade A Dark with a robust, rich taste. An ideal souvenir gift from Canada for friends and family.',
  // The size, the small-bottle cue and the pack price lead (STRENGTHEN SELLING, December 9, 2026).
  'pure-maple-syrup-maple-leaf-bottle-50ml':
    'A mini maple leaf bottle of pure maple syrup, 50 mL (1.7 fl oz), Canada Grade A Dark. $7.99 a bottle, or $5.99 each in a pack of 48.',
};

// The claims a product page may make, by handle (October 2, 2026). A claim goes on
// a page only where a source says it is true for that product; a handle missing
// from this map gets none of them.
// - organic: the "Certified Organic" badge. Only the organic maple syrups, which
//   Ecocert, Canada Organic and USDA Organic certify (site facts files; both
//   Shopify listings say "Certified Organic by EcoCert"). Not the maple sugar or
//   the maple cream, whatever their Shopify names say, until Shawn confirms them.
// - canada: the "Made in Canada" badge. The maple syrups (from one Quebec farm)
//   only. Never the tea,
//   grown in Sri Lanka, or the coffee, grown in South America (Shawn, October 23, 2026), and never a product no
//   source covers.
// - vancouver: the "Made in Vancouver" badge. The popcorn, made in Vancouver
//   (legal-risk cleanup, December 6, 2026: no unqualified "Made in Canada" on it).
// - quebec: the "Origin: Quebec, Canada" row under Product Details. The maple
//   syrups only.
// No page says Non-GMO: no source supports it for the range.
const SYRUP = ['canada', 'quebec'];
const CLAIMS = {
  'organic-pure-maple-syrup-250ml': ['organic', ...SYRUP],
  'organic-first-tap-nouveau-limited-edition-pure-maple-syrup-limited-edition': ['organic', ...SYRUP],
  'pure-maple-syrup-maple-leaf-bottle-50ml': SYRUP,
  'pure-maple-syrup-maple-leaf-bottle-100ml': SYRUP,
  'pure-maple-syrup-maple-leaf-bottle-250ml': SYRUP,
  'pure-maple-syrup-jug-100ml': SYRUP,
  'handcrafted-pure-maple-syrup-butter-popcorn': ['vancouver'],
};
const BADGES = {
  organic: `<div class="trust-badge">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>
              <span>Certified Organic</span>
            </div>`,
  canada: `<div class="trust-badge">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M12 2C7 2 3 6 3 11c0 5 9 11 9 11s9-6 9-11c0-5-4-9-9-9z"/><circle cx="12" cy="11" r="3"/></svg>
              <span>Made in Canada</span>
            </div>`,
  vancouver: `<div class="trust-badge">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M12 2C7 2 3 6 3 11c0 5 9 11 9 11s9-6 9-11c0-5-4-9-9-9z"/><circle cx="12" cy="11" r="3"/></svg>
              <span>Made in Vancouver</span>
            </div>`,
};
const ORIGIN = { quebec: 'Quebec, Canada' };

// The "Available in packs of ..." line in Shopify's copy is wrong on most products
// (October 4, 2026); the size buttons list the real packs, so only the unit size is
// kept, in the body and the schema alike. The page script makes the same edit.
const fixPacks = (t) => String(t)
  .replace(/Available in\s+packs?\s+of[^.<]*?units of\s+([^.<]+?)\.\s*/gi, 'Sold in $1. ')
  .replace(/Available in\s+packs?\s+of[^.<]*\.\s*/gi, '');

// Cut at a sentence, or failing that a word, so no summary ends mid-word.
function trimSummary(text, limit = 155) {
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit);
  const sentenceEnd = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  if (sentenceEnd > limit * 0.5) return cut.slice(0, sentenceEnd + 1).trim();
  const wordEnd = cut.lastIndexOf(' ');
  return (wordEnd > 0 ? cut.slice(0, wordEnd) : cut).replace(/[,;:]$/, '').trim();
}

// What Google's product results need to know about delivery (Liam, November 4,
// 2026). Terms are the ones on /answers/: packed in 1 to 3 business days, Standard
// takes 3 to 9 for $19.99 and is free on orders of $99 or more, to the ten provinces.
const PROVINCES = ['AB', 'BC', 'MB', 'NB', 'NL', 'NS', 'ON', 'PE', 'QC', 'SK'];
function shippingDetails(price) {
  return {
    '@type': 'OfferShippingDetails',
    shippingRate: { '@type': 'MonetaryAmount', value: Number(price) >= 99 ? '0.00' : '19.99', currency: 'CAD' },
    shippingDestination: { '@type': 'DefinedRegion', addressCountry: 'CA', addressRegion: PROVINCES },
    deliveryTime: {
      '@type': 'ShippingDeliveryTime',
      handlingTime: { '@type': 'QuantitativeValue', minValue: 1, maxValue: 3, unitCode: 'DAY' },
      transitTime: { '@type': 'QuantitativeValue', minValue: 3, maxValue: 9, unitCode: 'DAY' },
    },
  };
}

function renderProduct(template, p, existing = null) {
  const handle = p.handle;
  const canonical = `${SITE}/products/${handle}`;
  // A page that leads with its search term keeps its baked display title (the page
  // script reads the same window.__PRODUCT_TITLE__).
  const bakedTitle = existing ? ((existing.match(/window\.__PRODUCT_TITLE__=("(?:[^"\\]|\\.)*")/) || [])[1] || '') : '';
  const shown = bakedTitle ? JSON.parse(bakedTitle) : p.title;
  const title = `${shown} | Maple Terroir`;
  let desc = META_OVERRIDES[handle] || trimSummary((p.description || '').replace(/\s+/g, ' ').trim());
  if (!desc) desc = `${p.title} from Maple Terroir, a family business since 1978.`;

  const imgNode = p.images.edges[0] && p.images.edges[0].node;
  const image = imgNode ? widthUrl(imgNode.url, 1200) : '';
  const variant = p.variants.edges[0] && p.variants.edges[0].node;
  const price = variant && variant.priceV2 ? variant.priceV2.amount : null;
  const currency = variant && variant.priceV2 ? variant.priceV2.currencyCode : 'CAD';
  const availability = variant && variant.availableForSale
    ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock';
  const sku = variant && variant.sku ? String(variant.sku).trim() : '';
  const barcode = variant && variant.barcode ? String(variant.barcode).trim() : '';
  // priceValidUntil one year out keeps the Offer eligible for product rich results.
  const priceValidUntil = new Date(Date.now() + 365 * 86400000).toISOString().slice(0, 10);
  // Full, clean description for schema; meta/OG stay capped at 155 chars (desc, above).
  const ldDesc = fixPacks((p.description || '').replace(/\s+/g, ' ').trim() || desc).slice(0, 5000);

  const ld = {
    '@context': 'https://schema.org', '@type': 'Product',
    name: p.title, description: ldDesc,
    brand: { '@type': 'Brand', name: 'Maple Terroir' }, url: canonical,
  };
  if (image) ld.image = image;
  if (p.productType) ld.category = p.productType;
  if (sku) { ld.sku = sku; ld.mpn = sku; }
  // Only emit a GTIN when the barcode is a real numeric code. Shopify's "barcode"
  // is sometimes filler like "custom product", which is invalid structured data.
  const gtinDigits = barcode.replace(/[^0-9]/g, '');
  if (barcode && gtinDigits === barcode && [8, 12, 13, 14].includes(gtinDigits.length)) {
    ld['gtin' + gtinDigits.length] = gtinDigits;
  }
  const oldLd = existing ? (() => {
    for (const m of existing.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)) {
      try { const j = JSON.parse(m[1]); if (j['@type'] === 'Product') return j; } catch {}
    }
    return null;
  })() : null;
  const ownImage = oldLd && typeof oldLd.image === 'string' && oldLd.image.startsWith(SITE + '/') ? oldLd.image : '';
  if (ownImage) ld.image = ownImage;
  if (price) ld.offers = {
    '@type': 'Offer', price, priceCurrency: currency, availability, url: canonical,
    itemCondition: 'https://schema.org/NewCondition', priceValidUntil,
    shippingDetails: shippingDetails(price),
  };

  if (oldLd) for (const k of Object.keys(oldLd)) if (!(k in ld) && k !== 'gtin8' && !/^gtin/.test(k)) ld[k] = oldLd[k];

  // Mirrors the visible Home / Products / <name> breadcrumb already in the template.
  // Every other page type ships BreadcrumbList; PDPs were the one gap.
  const breadcrumbLd = {
    '@context': 'https://schema.org', '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Home', item: `${SITE}/` },
      { '@type': 'ListItem', position: 2, name: 'Products', item: `${SITE}/products` },
      { '@type': 'ListItem', position: 3, name: p.title, item: canonical },
    ],
  };

  const headInject =
    `<link rel="canonical" href="${escAttr(canonical)}">` +
    `<meta property="og:type" content="product">` +
    `<meta property="og:url" content="${escAttr(canonical)}">` +
    `<meta property="og:title" content="${escAttr(title)}">` +
    `<meta property="og:description" content="${escAttr(desc)}">` +
    ((ownImage || image) ? `<meta property="og:image" content="${escAttr(ownImage || image)}">` : '') +
    `<meta name="twitter:card" content="summary_large_image">` +
    `<meta name="twitter:title" content="${escAttr(title)}">` +
    `<meta name="twitter:description" content="${escAttr(desc)}">` +
    ((ownImage || image) ? `<meta name="twitter:image" content="${escAttr(ownImage || image)}">` : '') +
    `<script type="application/ld+json">${JSON.stringify(ld)}</script>` +
    `<script type="application/ld+json">${JSON.stringify(breadcrumbLd)}</script>` +
    `<script>window.__PRODUCT_HANDLE__=${JSON.stringify(handle)};${bakedTitle ? `window.__PRODUCT_TITLE__=${JSON.stringify(shown)};` : ''}</script>\n`;

  // The CSP frames nothing from YouTube, so an embed in a Shopify description
  // renders as a blocked box. Bake it as a link to the video instead (the page
  // script does the same when it re-renders the description from Shopify).
  const descHtml = (p.descriptionHtml || `<p>${escText(p.description || '')}</p>`).replace(
    /<iframe[^>]*src="https:\/\/www\.youtube(?:-nocookie)?\.com\/embed\/([\w-]+)[^"]*"[^>]*><\/iframe>/g,
    '<a href="https://www.youtube.com/watch?v=$1" target="_blank" rel="noopener" class="text-amber-warm underline">Watch the video on YouTube</a>'
  );
  const descBody = fixPacks(descHtml);

  if (existing) return updateInPlace(existing, { p, shown, bakedTitle, title, desc, headInject, descHtml: descBody, price, handle });
  let html = absolutize(template);
  // Badges and the Origin row from CLAIMS. The page script never adds badges, and
  // it shows Origin only from this baked data-origin, so hydration cannot add a
  // claim back.
  const claims = CLAIMS[handle] || [];
  html = html.replace(
    /<!-- CLAIM BADGES:[^>]*-->\n\s*/,
    claims.filter((c) => BADGES[c]).map((c) => BADGES[c] + '\n            ').join('')
  );
  const origin = claims.map((c) => ORIGIN[c]).find(Boolean) || '';
  html = html.replace('id="product-details" data-origin=""', `id="product-details" data-origin="${escAttr(origin)}"`);
  html = html.replace(/<title>[\s\S]*?<\/title>/, () => `<title>${escText(title)}</title>`);
  html = html.replace(/(<meta name="description" content=")[^"]*(">)/, (_, a, b) => a + escAttr(desc) + b);
  html = html.replace('</head>', () => headInject + '</head>');
  html = html.replace(
    /(<li [^>]*id="breadcrumb-title"[^>]*>)[\s\S]*?(<\/li>)/,
    `$1${escText(p.title)}$2`
  );
  html = html.replace(
    /(<h1 id="product-title"[^>]*>)[\s\S]*?(<\/h1>)/,
    `$1${escText(shown)}$2`
  );
  html = html.replace(
    /(<div class="pdp-acc-inner" id="product-desc">)\s*<div class="skeleton"[^>]*><\/div>\s*(<\/div>)/,
    (_, a, b) => a + descBody + b
  );
  // Bake the card photo into the gallery. It used to arrive only after the page
  // script had asked Shopify for the product, so the largest image waited on that
  // round trip (PostHog, October 3, 2026: LCP p75 3.8 s on the First Tap Nouveau
  // page). The script later writes the same URL, which the browser has cached.
  if (existsSync(join(ROOT, 'assets/images/cards', `${handle}.webp`))) {
    html = html.replace(
      /(<div class="gallery-main" id="gallery-main">)\s*<div class="skeleton w-full h-full"><\/div>\s*(<\/div>)/,
      `$1<img src="/assets/images/cards/${handle}.webp?v=1&amp;width=800" alt="${escAttr(p.title)}" width="1000" height="1000" fetchpriority="high">$2`
    );
  }
  // Bake the price into the visible span. Raw HTML used to show an empty node
  // (client JS fills it), so non-JS crawlers saw no price outside the JSON-LD.
  // The hydration script still overwrites this with the live Shopify price.
  if (price) {
    html = html.replace(
      /(<span id="product-price"[^>]*>)[\s\S]*?(<\/span>)/,
      `$1$$${parseFloat(price).toFixed(2)}$2`
    );
  }
  return html;
}

// Rewrite one region exactly once, or stop: a page whose anchor moved is a page
// this script no longer understands, and guessing would damage it.
function once(html, re, to, what, handle) {
  const n = (html.match(new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g')) || []).length;
  if (n !== 1) throw new Error(`${handle}: expected one ${what}, found ${n}. Fix the page or the anchor before re-running.`);
  return html.replace(re, to);
}

// The inside of <div ... id="product-desc">, matched by depth, since Shopify's copy
// can hold divs of its own.
function replaceDesc(html, inner, handle) {
  const open = html.indexOf('id="product-desc">');
  if (open < 0 || html.indexOf('id="product-desc">', open + 1) >= 0) throw new Error(`${handle}: expected one #product-desc`);
  const start = open + 'id="product-desc">'.length;
  const tag = /<(\/?)div\b[^>]*>/g;
  tag.lastIndex = start;
  let depth = 1, m;
  while ((m = tag.exec(html))) {
    depth += m[1] ? -1 : 1;
    if (depth === 0) return html.slice(0, start) + inner + html.slice(m.index);
  }
  throw new Error(`${handle}: #product-desc never closes`);
}

function updateInPlace(html, { p, shown, bakedTitle, title, desc, headInject, descHtml, price, handle }) {
  const wrap = (inner) => (_, a, b) => a + inner + b;
  html = once(html, /<title>[\s\S]*?<\/title>/, () => `<title>${escText(title)}</title>`, '<title>', handle);
  html = once(html, /(<meta name="description" content=")[^"]*(">)/, wrap(escAttr(desc)), 'meta description', handle);
  html = once(html, /^<link rel="canonical"[^\n]*\n/m, () => headInject, 'baked head block', handle);
  html = once(html, /(<li [^>]*id="breadcrumb-title"[^>]*>)[\s\S]*?(<\/li>)/, wrap(escText(p.title)), 'breadcrumb title', handle);
  // A page with its own title (window.__PRODUCT_TITLE__) also chose its own H1.
  if (!bakedTitle) html = once(html, /(<h1 id="product-title"[^>]*>)[\s\S]*?(<\/h1>)/, wrap(escText(shown)), 'H1', handle);
  html = replaceDesc(html, descHtml, handle);
  if (price) html = once(html, /(<span id="product-price"[^>]*>)[\s\S]*?(<\/span>)/, wrap('$' + parseFloat(price).toFixed(2)), 'price', handle);
  const origin = (CLAIMS[handle] || []).map((c) => ORIGIN[c]).find(Boolean) || '';
  html = once(html, /id="product-details" data-origin="[^"]*"/, () => `id="product-details" data-origin="${escAttr(origin)}"`, 'data-origin', handle);
  return html;
}

async function main() {
  const template = await readFile(join(ROOT, 'product.html'), 'utf8');

  const res = await fetch(STOREFRONT_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Shopify-Storefront-Access-Token': STOREFRONT_TOKEN },
    body: JSON.stringify({ query: ALL_PRODUCTS_QUERY }),
  });
  const json = await res.json();
  const products = (json.data && json.data.products.edges || []).map((e) => e.node);
  if (!products.length) throw new Error('No products returned from Shopify');

  for (const h of Object.keys(CLAIMS)) {
    if (!products.some((p) => p.handle === h)) console.warn(`CLAIMS lists ${h}, which Shopify no longer has: update the map`);
  }

  await mkdir(join(ROOT, 'products'), { recursive: true });
  let count = 0, created = 0;
  for (const p of products) {
    if (!p.handle) continue;
    const file = join(ROOT, 'products', `${p.handle}.html`);
    const existing = existsSync(file) ? await readFile(file, 'utf8') : null;
    const html = renderProduct(template, p, existing);
    if (existing === html) continue;
    await writeFile(file, html, 'utf8');
    if (existing) count++; else created++;
  }
  console.log(`Updated ${count} existing product pages in place, created ${created} new ones from product.html`);
  if (created) console.log('A new page comes from product.html: run build-reviews.mjs, build-blocks.mjs and build-chrome.mjs after, and check it against an existing page.');
}

main().catch((e) => { console.error(e); process.exit(1); });
