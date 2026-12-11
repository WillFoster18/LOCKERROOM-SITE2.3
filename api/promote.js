/*
  POST /api/promote   body: { listingId, days: 7 | 14 }

  The seller pays (Stripe Checkout) to feature their listing at the top of
  Browse. The webhook marks the boost paid and extends listings.featured_until.
*/
const { stripe, supabaseAdmin, requireUser, siteOrigin, BOOST_OPTIONS } = require('./_lib');

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  try {
    const user = await requireUser(req);
    if (!user) return res.status(401).json({ error: 'Sign in first.' });

    const { listingId } = req.body || {};
    const days = Number((req.body || {}).days);
    const amount = BOOST_OPTIONS[days];
    if (!listingId || !amount) return res.status(400).json({ error: 'Choose 7 or 14 days.' });

    const { data: listing } = await supabaseAdmin.from('listings')
      .select('id, name, seller_id, status').eq('id', listingId).maybeSingle();
    if (!listing || listing.seller_id !== user.id) return res.status(404).json({ error: 'Listing not found.' });
    if (listing.status !== 'active') return res.status(400).json({ error: 'Only active listings can be featured.' });

    const { data: boost, error } = await supabaseAdmin.from('listing_boosts')
      .insert({ listing_id: listing.id, seller_id: user.id, days, amount })
      .select('*').single();
    if (error) throw error;

    const origin = siteOrigin(req);
    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      line_items: [{
        price_data: {
          currency: 'usd',
          product_data: {
            name: `Featured listing · ${days} days`,
            description: `"${String(listing.name || 'Your listing').slice(0, 80)}" shows first in Browse with a Featured badge.`,
          },
          unit_amount: Math.round(amount * 100),
        },
        quantity: 1,
      }],
      customer_email: user.email,
      metadata: { kind: 'boost', boostId: boost.id, listingId: listing.id },
      payment_intent_data: { metadata: { kind: 'boost', boostId: boost.id } },
      expires_at: Math.floor(Date.now() / 1000) + 30 * 60,
      success_url: `${origin}/?promoted=success`,
      cancel_url: `${origin}/?promoted=cancel`,
    });
    await supabaseAdmin.from('listing_boosts').update({ stripe_checkout_session_id: session.id }).eq('id', boost.id);
    return res.status(200).json({ url: session.url });
  } catch (err) {
    console.error('promote failed', err);
    return res.status(500).json({ error: err.message || 'Could not start checkout.' });
  }
};
