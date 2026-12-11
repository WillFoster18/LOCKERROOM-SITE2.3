/* GET /sitemap.xml (rewritten here): home, main pages and every active listing. */
const { supabaseAdmin } = require('./_lib');
const SITE = 'https://shoplockerroom.com';

module.exports = async (req, res) => {
  const { data } = await supabaseAdmin.from('listings')
    .select('id, created_at').eq('status', 'active').order('created_at', { ascending: false }).limit(5000);
  const urls = [`<url><loc>${SITE}/</loc><changefreq>daily</changefreq><priority>1.0</priority></url>`]
    .concat((data || []).map(l => `<url><loc>${SITE}/l/${l.id}</loc><lastmod>${new Date(l.created_at).toISOString().slice(0, 10)}</lastmod><changefreq>weekly</changefreq></url>`));
  res.setHeader('Content-Type', 'application/xml; charset=utf-8');
  res.setHeader('Cache-Control', 'public, s-maxage=3600');
  res.status(200).send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.join('')}</urlset>`);
};
