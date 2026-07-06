/*
  POST /api/create-checkout-session
  ----------------------------------
  Runs on the server (Vercel), not in the browser. This is where the
  Stripe SECRET key is allowed to live — as an environment variable,
  never in a file that ships to the browser.

  What it does:
  1. Verifies who's actually asking (via their Supabase session token —
     never trusts a buyer ID the browser just hands it).
  2. Looks up the real listing price server-side (never trusts a price
     the browser sends — that would let anyone buy anything for $1).
  3. Creates a Stripe Checkout session and a matching "pending" order row.
  4. Returns the Checkout URL for the browser to redirect to.
*/

const { createClient } = require('@supabase/supabase-js');
const Stripe = require('stripe');

const stripe = Stripe(process.env.STRIPE_SECRET_KEY);

// Two Supabase clients, deliberately different:
// - `supabaseAuth` uses the public anon key, just to verify the buyer's token.
// - `supabaseAdmin` uses the service_role key, which bypasses RLS, so the
//   server (not the browser) can write an order on the buyer's behalf.
const supabaseAuth = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_ANON_KEY);
const supabaseAdmin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.replace('Bearer ', '');
    if (!token) return res.status(401).json({ error: 'Sign in required.' });

    const { data: userData, error: userError } = await supabaseAuth.auth.getUser(token);
    if (userError || !userData?.user) return res.status(401).json({ error: 'Invalid session, please sign in again.' });
    const buyer = userData.user;

    const { listingId } = req.body || {};
    if (!listingId) return res.status(400).json({ error: 'Missing listingId.' });

    const { data: listing, error: listingError } = await supabaseAdmin
      .from('listings')
      .select('*')
      .eq('id', listingId)
      .single();
    if (listingError || !listing) return res.status(404).json({ error: 'Listing not found.' });
    if (listing.status !== 'active') return res.status(400).json({ error: 'This listing is no longer available.' });
    if (listing.seller_id === buyer.id) return res.status(400).json({ error: "You can't buy your own listing." });

    const origin = req.headers.origin || `https://${req.headers.host}`;

    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      payment_method_types: ['card'],
      line_items: [{
        price_data: {
          currency: 'usd',
          product_data: { name: listing.name },
          unit_amount: Math.round(Number(listing.price) * 100),
        },
        quantity: 1,
      }],
      success_url: `${origin}/?checkout=success`,
      cancel_url: `${origin}/?checkout=cancel`,
      metadata: {
        listingId: listing.id,
        buyerId: buyer.id,
        sellerId: listing.seller_id,
      },
    });

    await supabaseAdmin.from('orders').insert({
      listing_id: listing.id,
      buyer_id: buyer.id,
      seller_id: listing.seller_id,
      amount: listing.price,
      status: 'pending',
      stripe_checkout_session_id: session.id,
    });

    return res.status(200).json({ url: session.url });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Something went wrong creating checkout.' });
  }
};
