/*
  Shared server helpers for the /api functions. Files starting with "_" are
  not exposed as routes by Vercel.

  Required environment variables (set in Vercel → Settings → Environment Variables):
    STRIPE_SECRET_KEY            sk_test_... (sandbox) or sk_live_... (live)
    STRIPE_WEBHOOK_SECRET        whsec_... for the /api/webhook endpoint
    SUPABASE_URL                 https://<project>.supabase.co
    SUPABASE_ANON_KEY            public anon key
    SUPABASE_SERVICE_ROLE_KEY    service role key (server only, never in the browser)
    CRON_SECRET                  any long random string; Vercel sends it to /api/release-due
*/

const { createClient } = require('@supabase/supabase-js');
const Stripe = require('stripe');

const stripe = Stripe(process.env.STRIPE_SECRET_KEY);
const supabaseAuth = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_ANON_KEY);
const supabaseAdmin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

// LockerRoom's cut of each sale.
const FEE_RATE_INDIVIDUAL = 0.09;
const FEE_RATE_TEAM = 0.05;

// Buyer protection fee, paid by the buyer on top of the item and shipping.
// Kept entirely by LockerRoom. 2% of the item price, between $3 and $12.
const BUYER_FEE = { rate: 0.02, min: 3, max: 12 };
function buyerFeeFor(itemPrice) {
  const raw = Number(itemPrice) * BUYER_FEE.rate;
  return Math.round(Math.min(BUYER_FEE.max, Math.max(BUYER_FEE.min, raw)) * 100) / 100;
}

// Paid promotion: listing shows first in Browse with a Featured badge.
const BOOST_OPTIONS = { 7: 5.00, 14: 9.00 }; // days -> USD

// After the seller marks an order shipped, the buyer has this long to confirm
// receipt or report a problem. If they do neither, the seller is paid automatically.
// (Allows ~7 days for shipping plus a 3-day inspection window.)
// Seller is paid this many days after the carrier shows DELIVERED (if the buyer
// hasn't confirmed or reported a problem first). Longer for brand-new sellers.
const RELEASE_DAYS_AFTER_DELIVERY = 3;
const RELEASE_DAYS_AFTER_DELIVERY_NEW_SELLER = 7;
const NEW_SELLER_SALES = 2;
const AUTO_RELEASE_DAYS_AFTER_SHIPPING = 10;

const SELLER_COUNTRIES = ['US', 'CA'];

// Local pickup. The switch is here AND in js/config.js.
const PICKUP_ENABLED = true;
const PICKUP_MAX_ATTEMPTS = 8; // wrong codes before LockerRoom has to step in

async function requireUser(req) {
  const token = (req.headers.authorization || '').replace('Bearer ', '');
  if (!token) return null;
  const { data, error } = await supabaseAuth.auth.getUser(token);
  if (error || !data?.user) return null;
  return data.user;
}

function siteOrigin(req) {
  return req.headers.origin || `https://${req.headers.host}`;
}

async function getSellerAccount(userId) {
  const { data } = await supabaseAdmin
    .from('seller_accounts')
    .select('*')
    .eq('user_id', userId)
    .maybeSingle();
  return data || null;
}

// Asks Stripe whether the connected account can receive transfers, and caches the answer.
async function refreshSellerReadiness(sellerAccount) {
  const account = await stripe.v2.core.accounts.retrieve(sellerAccount.stripe_account_id, {
    include: ['configuration.recipient'],
  });
  const status = account.configuration?.recipient?.capabilities?.stripe_balance?.stripe_transfers?.status;
  const ready = status === 'active';
  if (ready !== sellerAccount.payouts_ready) {
    await supabaseAdmin
      .from('seller_accounts')
      .update({ payouts_ready: ready, updated_at: new Date().toISOString() })
      .eq('user_id', sellerAccount.user_id);
  }
  return { ready, account };
}

// A seller gets the 5% team rate only if LockerRoom approved their email
// (approved_team_emails) or flagged their profile directly.
async function isVerifiedTeamSeller(userId) {
  const [{ data: profile }, { data: userData }] = await Promise.all([
    supabaseAdmin.from('profiles').select('is_verified_team').eq('id', userId).maybeSingle(),
    supabaseAdmin.auth.admin.getUserById(userId),
  ]);
  if (profile?.is_verified_team) return true;
  const email = (userData?.user?.email || '').toLowerCase();
  if (!email) return false;
  const { data: team } = await supabaseAdmin
    .from('approved_team_emails').select('email').eq('email', email).maybeSingle();
  return !!team;
}

/*
  Pays the seller for an order. Safe to call more than once: the conditional
  status update means only one caller wins, and the Stripe idempotency key
  stops a duplicate transfer if a retry happens after a crash.
*/
async function releaseOrder(orderId, fromStatuses = ['shipped']) {
  const { data: current } = await supabaseAdmin
    .from('orders').select('*').eq('id', orderId).maybeSingle();
  if (!current || !fromStatuses.includes(current.status)) {
    return { ok: false, reason: 'Order is not in a releasable state.' };
  }
  const originalStatus = current.status;

  // The seller may not have connected a bank yet. Keep the money held, leave the
  // payout due so the daily job pays them once they have, and remind them.
  const payee = await getSellerAccount(current.seller_id);
  let payeeReady = false;
  try { payeeReady = !!payee && (await refreshSellerReadiness(payee)).ready; }
  catch (e) { console.error('Seller status check failed', e.message); payeeReady = !!payee?.payouts_ready; }
  if (!payeeReady) {
    const dueSince = current.release_at || new Date().toISOString();
    if (!current.release_at) {
      await supabaseAdmin.from('orders').update({ release_at: dueSince, updated_at: new Date().toISOString() }).eq('id', orderId).eq('status', originalStatus);
    }
    const daysWaiting = Math.floor((Date.now() - Date.parse(dueSince)) / 86400000);
    if ([0, 3, 7, 14, 30].includes(daysWaiting)) {
      try { await require('./_email').payoutSetupNeeded(current, daysWaiting); } catch (e) { console.error('Payout setup email failed', e); }
    }
    return { ok: false, retrying: true, reason: "Waiting for the seller to set up payouts." };
  }

  const { data: claimed } = await supabaseAdmin
    .from('orders')
    .update({ status: 'releasing', updated_at: new Date().toISOString() })
    .eq('id', orderId)
    .eq('status', originalStatus)
    .select('*')
    .maybeSingle();
  if (!claimed) return { ok: false, reason: 'Order is already being processed.' };

  try {
    const sellerAccount = await getSellerAccount(claimed.seller_id);
    if (!sellerAccount) throw new Error('Seller has no payout account.');

    // Transfer in the currency the charge actually settled in (a Canadian
    // platform may settle USD card payments in CAD).
    const charge = await stripe.charges.retrieve(claimed.stripe_charge_id, { expand: ['balance_transaction'] });
    // Never pay a seller for money that went back, or may go back, to the buyer.
    if (charge.refunded || charge.amount_refunded > 0) throw new Error('This payment was refunded (fully or partly), so it needs to be settled by hand.');
    if (charge.disputed) {
      const disputes = await stripe.disputes.list({ charge: charge.id, limit: 10 });
      if (disputes.data.some(d => !['won', 'warning_closed'].includes(d.status))) throw new Error('This payment has a card dispute that is open or was lost.');
    }
    const bt = charge.balance_transaction;
    const gross = bt.amount;                // settled amount, before Stripe fees, in minor units
    // The fee applies to the item price only; the seller keeps all of the shipping
    // the buyer paid. Work out the seller's share in USD, then apply it to the
    // settled amount (which may be in CAD).
    const item = Number(claimed.amount);
    const ship = Number(claimed.shipping_amount || 0);
    // If LockerRoom bought the label, the buyer's shipping paid for it, so the
    // seller gets the item share only. Otherwise the seller paid for shipping
    // themselves and gets the shipping money too.
    const sellerShip = claimed.label_url ? 0 : ship;
    const buyerFee = Number(claimed.buyer_fee || 0); // LockerRoom's, never the seller's
    const sellerShare = (item * (1 - Number(claimed.fee_rate)) + sellerShip) / (item + ship + buyerFee);
    const transferAmount = Math.floor(gross * sellerShare);

    const transfer = await stripe.transfers.create({
      amount: transferAmount,
      currency: bt.currency,
      destination: sellerAccount.stripe_account_id,
      source_transaction: claimed.stripe_charge_id,
      metadata: { orderId: claimed.id, listingId: claimed.listing_id || '' },
    }, { idempotencyKey: `release-${claimed.id}` });

    await supabaseAdmin
      .from('orders')
      .update({
        status: 'released',
        stripe_transfer_id: transfer.id,
        transfer_amount: transferAmount,
        transfer_currency: bt.currency,
        released_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('id', claimed.id);
    try {
      const { data: done } = await supabaseAdmin.from('orders').select('*').eq('id', claimed.id).maybeSingle();
      if (done) await require('./_email').orderReleased(done); // required here to avoid a circular import
    } catch (e) { console.error('Release email failed', e); }
    return { ok: true };
  } catch (err) {
    console.error('Release failed for order', orderId, err);
    // Put it back with a payout date of now, so the daily job retries it even
    // if tracking never showed the parcel delivered.
    await supabaseAdmin
      .from('orders')
      .update({ status: originalStatus, release_at: claimed.release_at || new Date().toISOString(), updated_at: new Date().toISOString() })
      .eq('id', claimed.id)
      .eq('status', 'releasing');
    try { await require('./_email').payoutFailed(claimed, err.message); } catch (e) { console.error('Payout alert failed', e); }
    return { ok: false, retrying: true, reason: 'Payout failed; it will be retried.' };
  }
}

/*
  Ends a buyer's unpaid checkout and puts the item back on sale. Expiring the
  Stripe session first means it can no longer be paid. If it was already paid,
  the order is left alone. Returns 'cancelled', 'paid' or 'none'.
*/
async function cancelPendingCheckout(order) {
  if (!order || order.status !== 'pending') return 'none';
  if (order.stripe_checkout_session_id) {
    const session = await stripe.checkout.sessions.retrieve(order.stripe_checkout_session_id);
    if (session.status === 'complete') return 'paid';
    if (session.status === 'open') {
      try { await stripe.checkout.sessions.expire(session.id); }
      catch (e) {
        const again = await stripe.checkout.sessions.retrieve(session.id);
        if (again.status === 'complete') return 'paid';
        if (again.status === 'open') throw e;
      }
    }
  }
  const { data: cancelled } = await supabaseAdmin.from('orders')
    .update({ status: 'cancelled', updated_at: new Date().toISOString() })
    .eq('id', order.id).eq('status', 'pending').select('listing_id').maybeSingle();
  if (cancelled?.listing_id) {
    await supabaseAdmin.from('listings').update({ status: 'active' }).eq('id', cancelled.listing_id).eq('status', 'reserved');
  }
  return 'cancelled';
}

module.exports = {
  cancelPendingCheckout, PICKUP_ENABLED, PICKUP_MAX_ATTEMPTS,
  stripe, supabaseAdmin,
  RELEASE_DAYS_AFTER_DELIVERY, RELEASE_DAYS_AFTER_DELIVERY_NEW_SELLER, NEW_SELLER_SALES,
  FEE_RATE_INDIVIDUAL, FEE_RATE_TEAM, BUYER_FEE, buyerFeeFor, BOOST_OPTIONS, AUTO_RELEASE_DAYS_AFTER_SHIPPING, SELLER_COUNTRIES,
  requireUser, siteOrigin, getSellerAccount, refreshSellerReadiness, releaseOrder, isVerifiedTeamSeller,
};
