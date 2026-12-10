/*
  GET /api/shipping-quote?listingId=...&country=CA|US&postal=...

  Live shipping price for a listing to a buyer's postal code. Public: buyers
  can check shipping before signing in. Checkout re-quotes on the server, so
  nothing returned here is trusted later.
*/
const { supabaseAdmin } = require('./_lib');
const shipping = require('./_shipping');

module.exports = async (req, res) => {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  const { listingId, country, postal } = req.query || {};
  const c = String(country || '').toUpperCase();
  if (!listingId || !['CA', 'US'].includes(c)) return res.status(400).json({ error: 'Choose Canada or the US.' });

  const { data: listing } = await supabaseAdmin
    .from('listings').select('id, name, price, seller_id, parcel, ships_to, status')
    .eq('id', listingId).maybeSingle();
  if (!listing || listing.status !== 'active') return res.status(404).json({ error: 'Listing not available.' });

  try {
    const q = await shipping.quoteForListing(listing, c, postal);
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({ usd: q.usd, carrier: q.carrier, service: q.service, days: q.days, zip: q.zip });
  } catch (err) {
    if (err.userFacing) return res.status(400).json({ error: err.message });
    console.error('shipping-quote failed', err);
    return res.status(502).json({ error: "We couldn't get a shipping price right now. Try again in a minute." });
  }
};
