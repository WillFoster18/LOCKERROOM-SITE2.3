/*
  GET  /api/orders                       → { purchases: [...], sales: [...] } for the signed-in user
  POST /api/orders  body: { orderId, action, ... }
       action 'ship'    (seller)  { carrier, trackingNumber } → marks shipped, starts the hold timer
       action 'confirm' (buyer)                                → buyer got it as described; pays the seller now
       action 'problem' (buyer)   { note }                     → freezes the payout for LockerRoom to review
       action 'pickup'  (seller)  { code }                     → buyer handed over their code: gear collected, payout scheduled
       action 'cancelCheckout' (buyer)                         → backed out of Stripe Checkout: put the item back on sale now
*/

const {
  supabaseAdmin, requireUser, releaseOrder, cancelPendingCheckout, PICKUP_MAX_ATTEMPTS,
} = require('./_lib');
const crypto = require('crypto');
const { carrierAllowed } = require('./_shipping');
const { refreshTracking, holdDaysFor, DAY } = require('./_tracking');
const emails = require('./_email');
const { stripe } = require('./_lib');

async function reconcilePending(userId) {
  try {
    const { data: pending } = await supabaseAdmin.from('orders')
      .select('id, stripe_checkout_session_id')
      .or(`buyer_id.eq.${userId},seller_id.eq.${userId}`)
      .eq('status', 'pending')
      .not('stripe_checkout_session_id', 'is', null)
      .limit(5);
    const { onCheckoutCompleted } = require('./webhook');
    for (const o of pending || []) {
      const session = await stripe.checkout.sessions.retrieve(o.stripe_checkout_session_id);
      if (session.status === 'complete' && session.payment_status === 'paid') {
        console.log('Reconciled paid order missed by webhook', o.id);
        await onCheckoutCompleted(session);
      }
    }
    // Same safety net for paid listing promotions.
    const { data: boosts } = await supabaseAdmin.from('listing_boosts')
      .select('stripe_checkout_session_id').eq('seller_id', userId).eq('status', 'pending')
      .not('stripe_checkout_session_id', 'is', null).limit(5);
    for (const b of boosts || []) {
      const session = await stripe.checkout.sessions.retrieve(b.stripe_checkout_session_id);
      if (session.status === 'complete' && session.payment_status === 'paid') await onCheckoutCompleted(session);
    }
  } catch (err) {
    console.error('Reconcile failed', err.message);
  }
}

const PUBLIC_FIELDS = 'id, listing_id, listing_name, amount, shipping_amount, buyer_fee, buyer_protection, ship_country, currency, fee_rate, status, shipping, tracking_carrier, tracking_number, tracking_status, tracking_status_detail, delivered_at, label_url, problem_note, shipped_at, release_at, released_at, transfer_amount, transfer_currency, created_at, buyer_id, seller_id, buyer_email, fulfillment, picked_up_at';

module.exports = async (req, res) => {
  try {
    const user = await requireUser(req);
    if (!user) return res.status(401).json({ error: 'Sign in required.' });

    if (req.method === 'GET') {
      // Safety net: if Stripe's webhook was missed, ask Stripe directly about
      // this user's pending orders and finish any that were actually paid.
      await reconcilePending(user.id);
      const visible = ['paid', 'shipped', 'releasing', 'released', 'problem', 'refunded'];
      const [purchases, sales] = await Promise.all([
        supabaseAdmin.from('orders').select(`${PUBLIC_FIELDS}, pickup_code`).eq('buyer_id', user.id).in('status', visible).order('created_at', { ascending: false }),
        supabaseAdmin.from('orders').select(`${PUBLIC_FIELDS}, ship_quote`).eq('seller_id', user.id).in('status', visible).order('created_at', { ascending: false }),
      ]);
      // Buyers don't need the seller's payout details; sellers need the shipping address.
      const strip = (o, keys) => { const c = { ...o }; keys.forEach(k => delete c[k]); return c; };
      return res.status(200).json({
        purchases: (purchases.data || []).map(o => strip(o, ['transfer_amount', 'transfer_currency', 'fee_rate', 'buyer_email', 'label_url'])),
        // Sellers get the name, address and phone for the label (Privacy Policy), never the email.
        sales: (sales.data || []).map(o => {
          const c = strip(o, ['buyer_email', 'ship_quote']);
          // The box and service the buyer's shipping price was based on.
          c.box = o.ship_quote?.parcel || null;
          c.ship_service = o.ship_quote ? `${o.ship_quote.carrier} ${o.ship_quote.service}` : null;
          if (c.shipping && (o.fulfillment === 'pickup' || o.status === 'refunded')) c.shipping = { name: c.shipping.name };
          return c;
        }),
      });
    }

    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

    const { orderId, action, carrier, trackingNumber, note } = req.body || {};
    const { data: order } = await supabaseAdmin.from('orders').select('*').eq('id', orderId).maybeSingle();
    if (!order) return res.status(404).json({ error: 'Order not found.' });

    if (action === 'pickup') {
      if (order.seller_id !== user.id) return res.status(403).json({ error: 'Only the seller can enter the pickup code.' });
      if (order.fulfillment !== 'pickup' || order.status !== 'paid') return res.status(400).json({ error: "This order isn't waiting for pickup." });
      const tries = Number(order.pickup_attempts || 0);
      if (tries >= PICKUP_MAX_ATTEMPTS) return res.status(400).json({ error: 'Too many wrong codes. Email support@shoplockerroom.com and we\'ll sort it out.' });
      // Count the try first, and only if nobody else just used it, so guesses can't be raced.
      const { data: counted } = await supabaseAdmin.from('orders').update({ pickup_attempts: tries + 1 })
        .eq('id', order.id).eq('status', 'paid').eq('pickup_attempts', tries).select('id').maybeSingle();
      if (!counted) return res.status(409).json({ error: 'Please try that again.' });
      const given = Buffer.from(String(req.body.code || '').replace(/\D/g, '').padEnd(6, 'x').slice(0, 6));
      const wanted = Buffer.from(String(order.pickup_code || '').padEnd(6, 'y').slice(0, 6));
      if (!crypto.timingSafeEqual(given, wanted)) {
        const left = PICKUP_MAX_ATTEMPTS - tries - 1;
        return res.status(400).json({ error: left ? "That code doesn't match. Check it with the buyer." : 'Too many wrong codes. Email support@shoplockerroom.com and we\'ll sort it out.' });
      }
      // Same hold as a delivered parcel, so a stolen card shows up before the money leaves.
      const at = new Date();
      const releaseAt = new Date(at.getTime() + (await holdDaysFor(order.seller_id)) * DAY);
      const { data: collected } = await supabaseAdmin.from('orders').update({
        status: 'shipped', picked_up_at: at.toISOString(), delivered_at: at.toISOString(),
        release_at: releaseAt.toISOString(), updated_at: at.toISOString(),
      }).eq('id', order.id).eq('status', 'paid').select('*').maybeSingle();
      if (!collected) return res.status(409).json({ error: 'This order just changed. Refresh and try again.' });
      await emails.orderPickedUp(collected);
      return res.status(200).json({ ok: true, releaseAt: collected.release_at });
    }

    if (action === 'ship') {
      if (order.seller_id !== user.id) return res.status(403).json({ error: 'Only the seller can mark this shipped.' });
      if (order.fulfillment === 'pickup') return res.status(400).json({ error: "This order is for local pickup. Enter the buyer's pickup code instead." });
      // 'shipped' is allowed too, so a seller can fix a mistyped tracking number before delivery.
      const correcting = order.status === 'shipped' && !order.delivered_at;
      if (order.status !== 'paid' && !correcting) return res.status(400).json({ error: 'This order can’t be marked shipped right now.' });
      const carrierKey = String(carrier || '').trim();
      if (!carrierAllowed(carrierKey)) return res.status(400).json({ error: 'Choose the carrier you shipped with.' });
      const number = String(trackingNumber || '').replace(/\s+/g, '').toUpperCase();
      if (number.length < 6) return res.status(400).json({ error: 'Add the full tracking number so the buyer can follow the package.' });
      const { data: reused } = await supabaseAdmin.from('orders').select('id').eq('tracking_number', number.slice(0, 80)).neq('id', order.id).limit(1);
      if (reused && reused.length) return res.status(400).json({ error: 'That tracking number is already on another order. Check the number on your receipt.' });
      const shippedAt = new Date();
      // No payout date yet: it's set once the carrier shows the parcel delivered.
      const { data: shippedOrder } = await supabaseAdmin.from('orders').update({
        status: 'shipped',
        tracking_carrier: carrierKey,
        tracking_number: number.slice(0, 80),
        shipped_at: order.shipped_at || shippedAt.toISOString(),
        release_at: null,
        tracking_alerted_at: null,
        tracking_status: null,
        tracking_status_detail: null,
        updated_at: shippedAt.toISOString(),
      }).eq('id', order.id).eq('status', order.status).is('delivered_at', null).select('*').maybeSingle();
      if (shippedOrder) {
        const { order: tracked } = await refreshTracking(shippedOrder).catch(() => ({ order: shippedOrder }));
        await emails.orderShipped(tracked);
      }
      return res.status(200).json({ ok: true });
    }

    if (action === 'confirm') {
      if (order.buyer_id !== user.id) return res.status(403).json({ error: 'Only the buyer can confirm delivery.' });
      if (order.fulfillment === 'pickup') return res.status(400).json({ error: 'Give the seller your pickup code once you have checked the gear.' });
      if (order.status === 'paid') return res.status(400).json({ error: "The seller hasn't marked this shipped yet. You can confirm once it has shipped and arrived." });
      const result = await releaseOrder(order.id, ['shipped']);
      // If the transfer itself failed, the buyer's part is still done: LockerRoom
      // has been emailed and the daily job retries it.
      if (!result.ok && !result.retrying) return res.status(400).json({ error: result.reason });
      return res.status(200).json({ ok: true });
    }

    if (action === 'cancelCheckout') {
      if (order.buyer_id !== user.id) return res.status(403).json({ error: 'Not your order.' });
      const outcome = await cancelPendingCheckout(order);
      return res.status(200).json({ ok: outcome === 'cancelled', outcome });
    }

    if (action === 'problem') {
      if (order.buyer_id !== user.id) return res.status(403).json({ error: 'Only the buyer can report a problem.' });
      if (order.buyer_protection === false) {
        return res.status(400).json({ error: "This order was placed without Buyer Protection, so LockerRoom can't hold the payment or step in. Please contact the seller directly." });
      }
      if (order.picked_up_at) {
        return res.status(400).json({ error: "You've already checked and collected this in person, so the sale is final. If something serious is wrong, email support@shoplockerroom.com." });
      }
      const { data: updated } = await supabaseAdmin.from('orders').update({
        status: 'problem',
        problem_note: String(note || 'Buyer reported a problem.').slice(0, 1000),
        updated_at: new Date().toISOString(),
      }).eq('id', order.id).in('status', ['paid', 'shipped']).select('*').maybeSingle();
      if (!updated) return res.status(400).json({ error: 'This order can’t be reported right now.' });
      await emails.orderProblem(updated, updated.problem_note);
      return res.status(200).json({ ok: true });
    }

    return res.status(400).json({ error: 'Unknown action.' });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Something went wrong with this order.' });
  }
};
