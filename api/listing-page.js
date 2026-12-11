/*
  GET /l/:id  (rewritten to /api/listing-page?id=:id)

  Serves the normal site, but with this listing's title, description,
  share image and structured data already in the page, so Google can index
  it and links shared in texts / Instagram / iMessage show a real preview.
  The app then opens the listing as usual.
*/
const fs = require('fs');
const path = require('path');
const { supabaseAdmin, buyerFeeFor } = require('./_lib');

const SITE = 'https://shoplockerroom.com';
let template = null;
function page() {
  if (!template) template = fs.readFileSync(path.join(process.cwd(), 'index.html'), 'utf8');
  return template;
}
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => `$${Number(n).toFixed(Number(n) % 1 ? 2 : 0)}`;

module.exports = async (req, res) => {
  const id = String((req.query || {}).id || '');
  let html = page();
  let status = 200;
  let listing = null;
  if (/^[0-9a-fA-F-]{8,}$/.test(id)) {
    const { data } = await supabaseAdmin.from('listings')
      .select('id, name, category, price, photos, specs, status, seller_name, ship_from_region')
      .eq('id', id).maybeSingle();
    listing = data && data.status !== 'removed' ? data : null;
  }
  if (listing) {
    const block = buildSeo(listing);
    html = html.replace(/<title>[\s\S]*?<\/title>/, `<title>${esc(block.title)}</title>`)
               .replace(/<!--SEO:START-->[\s\S]*?<!--SEO:END-->/, block.meta);
  } else {
    status = 404;
    html = html.replace(/<!--SEO:START-->[\s\S]*?<!--SEO:END-->/, '<meta name="robots" content="noindex">');
  }
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=600');
  res.status(status).send(html);
};

function buildSeo(l) {
  const total = Math.round((Number(l.price) + buyerFeeFor(l.price)) * 100) / 100;
  const block = seoBlockMeta(l, total);
  return { title: `${l.name} — ${money(total)} | LockerRoom`, meta: block };
}

function seoBlockMeta(l, total) {
  const url = `${SITE}/l/${l.id}`;
  const specs = Array.isArray(l.specs) ? l.specs.filter(s => Array.isArray(s) && s[1]).slice(0, 4).map(s => `${s[0]}: ${s[1]}`).join(' · ') : '';
  const desc = `Used ${String(l.category || 'race gear').toLowerCase()} for ski racers. ${specs ? specs + '. ' : ''}${l.ship_from_region ? `Ships from ${l.ship_from_region}. ` : ''}Payment held until it arrives.`.slice(0, 300);
  const image = (Array.isArray(l.photos) && l.photos[0]) || `${SITE}/assets/og-default.png`;
  const available = l.status === 'active';
  const ld = {
    '@context': 'https://schema.org', '@type': 'Product',
    name: l.name, description: desc, image: [image], category: l.category, url,
    offers: {
      '@type': 'Offer', priceCurrency: 'USD', price: total.toFixed(2), url,
      availability: available ? 'https://schema.org/InStock' : 'https://schema.org/SoldOut',
      itemCondition: 'https://schema.org/UsedCondition',
    },
  };
  return `<!--SEO:START-->
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${esc(url)}">
${available ? '' : '<meta name="robots" content="noindex">'}
<meta property="og:type" content="product">
<meta property="og:site_name" content="LockerRoom">
<meta property="og:title" content="${esc(l.name)} — ${esc(money(total))}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${esc(url)}">
<meta property="og:image" content="${esc(image)}">
<meta property="product:price:amount" content="${total.toFixed(2)}">
<meta property="product:price:currency" content="USD">
<meta name="twitter:card" content="summary_large_image">
<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>
<!--SEO:END-->`;
}
