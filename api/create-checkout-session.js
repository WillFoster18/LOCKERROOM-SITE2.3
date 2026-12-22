/*
  POST /api/create-checkout-session   body: { listingId, shipTo: 'CA' | 'US' | 'PICKUP', postal }

  Runs on the server (Vercel). The Stripe secret key only lives here, as an
  environment variable.

  1. Verifies the buyer from their Supabase session (never trusts IDs from the browser).
  2. Looks up the real price server-side (never trusts a price from the browser).
  3. Reserves the listing so two people can't buy it at once. The reservation lapses when the Checkout session expires.
  4. Creates the order and a Stripe Checkout session that collects a shipping address.

  The money is charged to LockerRoom's Stripe account. The seller is paid later
  (see _lib.js releaseOrder) once the buyer confirms delivery or the hold period ends.
*/

const {
  stripe, supabaseAdmin, FEE_RATE_INDIVIDUAL, FEE_RATE_TEAM,
  requireUser, siteOrigin, getSellerAccount, refreshSellerReadiness, isVerifiedTeamSeller, buyerFeeFor, cancelPendingCheckout, PICKUP_ENABLED,
} = require('./_lib');
const crypto = require('crypto');
const shippingLib = require('./_shipping');

const CHECKOUT_MINUTES = 30; // Stripe's minimum session lifetime

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  let reservedListingId = null;
  let createdOrderId = null;
  try {
    const buyer = await requireUser(req);
    if (!buyer) return res.status(401).json({ error: 'Sign in required.' });

    const { listingId, shipTo, postal } = req.body || {};
    const protectedOrder = true; // Buyer Protection is a standard fee on every order
    if (!listingId) return res.status(400).json({ error: 'Missing listingId.' });
    const country = String(shipTo || '').toUpperCase();
    const pickup = PICKUP_ENABLED && country === 'PICKUP';
    if (!pickup && !['CA', 'US'].includes(country)) return res.status(400).json({ error: 'Choose where the item is shipping to.' });

    // A buyer has one checkout open at a time. Starting a new one closes the
    // last, so coming back to the same item (or picking another) always works
    // and nobody can tie up several listings at once.
    const { data: openOrders } = await supabaseAdmin.from('orders').select('*')
      .eq('buyer_id', buyer.id).eq('status', 'pending').limit(5);
    for (const o of openOrders || []) {
      const outcome = await cancelPendingCheckout(o);
      if (outcome === 'paid' && o.listing_id === listingId) {
        return res.status(400).json({ error: "You've already paid for this item. It's in My Orders." });
      }
    }

    const { data: listing, error: listingError } = await supabaseAdmin
      .from('listings').select('*').eq('id', listingId).single();
    if (listingError || !listing) return res.status(404).json({ error: 'Listing not found.' });
    if (listing.status !== 'active') return res.status(400).json({ error: 'This listing is no longer available.' });
    if (listing.seller_id === buyer.id) return res.status(400).json({ error: "You can't buy your own listing." });

    // A price this buyer agreed with the seller, if it's still valid and still a saving.
    const { data: deals } = await supabaseAdmin.from('offers').select('id, amount')
      .eq('listing_id', listing.id).eq('buyer_id', buyer.id).eq('status', 'accepted').gt('expires_at', new Date().toISOString()).limit(1);
    const deal = (deals || []).find(d => Number(d.amount) < Number(listing.price)) || null;
    const price = deal ? Number(deal.amount) : Number(listing.price);
    if (!(price >= 1)) return res.status(400).json({ error: 'This listing has an invalid price.' });

    // Shipping is paid by the buyer: a live carrier rate (Shippo) for listings
    // with a box size, otherwise the seller's fixed price for that country.
    let shipping, shipQuote = null;
    if (pickup) {
      if (!listing.pickup) return res.status(400).json({ error: "This seller doesn't offer local pickup." });
      shipping = 0;
    } else if (listing.parcel) {
      try {
        shipQuote = await shippingLib.quoteForListing({ ...listing, price }, country, postal);
      } catch (err) {
        if (err.userFacing) return res.status(400).json({ error: err.message });
        throw err;
      }
      shipping = shipQuote.usd;
    } else {
      const shipRaw = country === 'CA' ? listing.ship_ca : listing.ship_us;
      if (shipRaw == null) {
        return res.status(400).json({ error: `This seller doesn't ship to ${country === 'CA' ? 'Canada' : 'the United States'}.` });
      }
      shipping = Math.round(Number(shipRaw) * 100) / 100;
    }
    if (!(shipping >= 0)) return res.status(400).json({ error: 'This listing has an invalid shipping price.' });

    // Sellers can list and sell before connecting a bank: LockerRoom holds the
    // money until delivery anyway, and releaseOrder waits for their setup.
    // This only refreshes the saved status, so the sale email can remind them.
    const sellerAccount = await getSellerAccount(listing.seller_id);
    if (sellerAccount) await refreshSellerReadiness(sellerAccount).catch(e => console.warn('Seller status check failed', e.message));

    const feeRate = (await isVerifiedTeamSeller(listing.seller_id)) ? FEE_RATE_TEAM : FEE_RATE_INDIVIDUAL;

    // Reserve the listing (only succeeds if it's still active).
    const { data: reserved } = await supabaseAdmin
      .from('listings').update({ status: 'reserved' })
      .eq('id', listing.id).eq('status', 'active')
      .select('id').maybeSingle();
    if (!reserved) return res.status(409).json({ error: 'Someone else is checking out this item right now.' });
    reservedListingId = listing.id;

    const { data: order, error: orderError } = await supabaseAdmin
      .from('orders')
      .insert({
        listing_id: listing.id,
        listing_name: listing.name,
        buyer_id: buyer.id,
        seller_id: listing.seller_id,
        buyer_email: buyer.email,
        amount: price,
        offer_id: deal ? deal.id : null,
        shipping_amount: shipping,
        buyer_protection: protectedOrder,
        buyer_fee: protectedOrder ? buyerFeeFor(price) : 0,
        ship_country: pickup ? null : country,
        fulfillment: pickup ? 'pickup' : 'ship',
        pickup_code: pickup ? String(crypto.randomInt(0, 1000000)).padStart(6, '0') : null,
        ship_quote: shipQuote,
        currency: 'usd',
        fee_rate: feeRate,
        status: 'pending',
      })
      .select('*').single();
    if (orderError) throw orderError;
    createdOrderId = order.id;

    const origin = siteOrigin(req);
    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      line_items: [{
        price_data: {
          currency: 'usd',
          product_data: {
            name: (String(listing.name || '').trim() || `${listing.category || 'Gear'} on LockerRoom`).slice(0, 250),
            description: [String(listing.meta || '').trim(), pickup ? `Local pickup near ${listing.ship_from_region || 'the seller'}` : ''].filter(Boolean).join(' · ') || undefined,
          },
          unit_amount: Math.round(price * 100),
        },
        quantity: 1,
      }, ...(protectedOrder ? [{
        price_data: {
          currency: 'usd',
          product_data: {
            name: 'LockerRoom Buyer Protection',
            description: pickup ? 'Payment held until you check the gear in person and hand over your pickup code.' : 'Payment held until it arrives as described, with help from LockerRoom if it doesn\'t.',
          },
          unit_amount: Math.round(buyerFeeFor(price) * 100),
        },
        quantity: 1,
      }] : [])],
      customer_email: buyer.email,
      ...(pickup ? {} : { shipping_address_collection: { allowed_countries: [country] },
      phone_number_collection: { enabled: true }, // carriers need a phone for delivery and customs
      shipping_options: [{
        shipping_rate_data: {
          type: 'fixed_amount',
          display_name: shipQuote
            ? `${shipQuote.carrier} ${shipQuote.service}`.slice(0, 100)
            : shipping > 0 ? `Shipping to ${country === 'CA' ? 'Canada' : 'the US'} (set by seller)` : 'Free shipping',
          fixed_amount: { amount: Math.round(shipping * 100), currency: 'usd' },
        },
      }] }),
      payment_intent_data: {
        metadata: { orderId: order.id, listingId: listing.id },
      },
      expires_at: Math.floor(Date.now() / 1000) + CHECKOUT_MINUTES * 60,
      success_url: `${origin}/?checkout=success`,
      cancel_url: `${origin}/l/${listing.id}?checkout=cancel&order=${order.id}`,
      metadata: { orderId: order.id, listingId: listing.id, buyerId: buyer.id, sellerId: listing.seller_id },
    });

    const { error: linkError } = await supabaseAdmin.from('orders')
      .update({ stripe_checkout_session_id: session.id })
      .eq('id', order.id);
    if (linkError) {
      await stripe.checkout.sessions.expire(session.id).catch(() => {});
      throw linkError;
    }

    return res.status(200).json({ url: session.url });
  } catch (err) {
    console.error(err);
    if (createdOrderId) {
      await supabaseAdmin.from('orders').update({ status: 'cancelled' }).eq('id', createdOrderId).eq('status', 'pending');
    }
    if (reservedListingId) {
      await supabaseAdmin.from('listings').update({ status: 'active' })
        .eq('id', reservedListingId).eq('status', 'reserved');
    }
    return res.status(500).json({ error: 'Something went wrong creating checkout.' });
  }
};
