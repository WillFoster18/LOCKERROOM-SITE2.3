/*
  POST /api/webhook

  Stripe calls this endpoint directly when something happens to a payment.
  It's the only source of truth for "was this order really paid": the
  browser's redirect to ?checkout=success proves nothing.

  Events handled (select these when creating the webhook in Stripe):
    checkout.session.completed   → order paid, listing sold
    checkout.session.expired     → order cancelled, listing back on sale
    charge.refunded              → order refunded
    charge.dispute.created       → order flagged as a problem (seller payout held)

  This route needs the RAW request body to verify Stripe's signature, so body
  parsing is disabled below. Don't remove that.
*/

const { stripe, supabaseAdmin } = require('./_lib');
const emails = require('./_email');
const shippingLib = require('./_shipping');

// Buy the shipping label right after payment, for listings with live shipping.
// Never throws: if it fails, the seller ships on their own and LockerRoom is told.
// Off by default: sellers buy their own label and get the buyer's shipping
// payment in their payout. Set SHIPPO_BUY_LABELS=true in Vercel to have
// LockerRoom buy prepaid labels instead (Shippo then bills LockerRoom's card).
async function buyLabelFor(order) {
  if (process.env.SHIPPO_BUY_LABELS !== 'true') return order;
  if (!order.ship_quote) return order;
  try {
    const { data: listing } = await supabaseAdmin.from('listings')
      .select('id, name, price, parcel, seller_id').eq('id', order.listing_id).maybeSingle();
    if (!listing?.parcel) return order;
    const label = await shippingLib.buyLabel(order, listing, order.buyer_email);
    const { data: updated } = await supabaseAdmin.from('orders').update({
      label_url: label.labelUrl,
      tracking_carrier: label.carrier,
      tracking_number: label.trackingNumber,
      shippo_transaction_id: label.transactionId,
      updated_at: now(),
    }).eq('id', order.id).select('*').single();
    return updated || order;
  } catch (err) {
    console.error('Label purchase failed for order', order.id, err.message);
    const { data: updated } = await supabaseAdmin.from('orders')
      .update({ label_error: String(err.message).slice(0, 500), updated_at: now() })
      .eq('id', order.id).select('*').single();
    await emails.labelFailed(updated || order).catch(() => {});
    return updated || order;
  }
}

const config = { api: { bodyParser: false } };

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

const now = () => new Date().toISOString();

async function onBoostPaid(session) {
  const boostId = session.metadata?.boostId;
  if (!boostId) return;
  const { data: boost, error } = await supabaseAdmin.from('listing_boosts')
    .update({ status: 'paid', paid_at: now() })
    .eq('id', boostId).in('status', ['pending', 'cancelled'])
    .select('*').maybeSingle();
  if (error) throw error;
  if (!boost) return; // already handled
  const { data: listing } = await supabaseAdmin.from('listings')
    .select('featured_until').eq('id', boost.listing_id).maybeSingle();
  const start = Math.max(Date.now(), listing?.featured_until ? Date.parse(listing.featured_until) : 0);
  const until = new Date(start + boost.days * 86400000).toISOString();
  await supabaseAdmin.from('listings').update({ featured_until: until }).eq('id', boost.listing_id);
}

async function onCheckoutCompleted(session) {
  if (session.payment_status !== 'paid') return;
  if (session.metadata?.kind === 'boost') return onBoostPaid(session);
  const orderId = session.metadata?.orderId;
  if (!orderId) return;

  const paymentIntent = await stripe.paymentIntents.retrieve(session.payment_intent);
  const shippingDetails = session.collected_information?.shipping_details || session.shipping_details || null;
  const shipping = shippingDetails
    ? { ...shippingDetails, phone: session.customer_details?.phone || shippingDetails.phone || null }
    // Pickup orders have no address: keep the buyer's name so the seller knows who to expect.
    : session.customer_details?.name ? { name: session.customer_details.name } : null;

  const { data: order, error: orderError } = await supabaseAdmin
    .from('orders')
    .update({
      status: 'paid',
      stripe_payment_intent_id: paymentIntent.id,
      stripe_charge_id: paymentIntent.latest_charge,
      shipping,
      buyer_email: session.customer_details?.email || undefined,
      updated_at: now(),
    })
    .eq('id', orderId)
    .in('status', ['pending', 'cancelled']) // cancelled: paid just as the session expired
    .select('*')
    .maybeSingle();

  if (orderError) throw orderError; // Stripe retries the event

  // Uses the session's listing id so a retry still marks it sold.
  const listingId = order?.listing_id || session.metadata?.listingId;
  if (listingId) {
    const { error: soldError } = await supabaseAdmin.from('listings').update({ status: 'sold' })
      .eq('id', listingId).in('status', ['reserved', 'active']);
    if (soldError) throw soldError;
  }
  if (order) {
    const withLabel = await buyLabelFor({ ...order, shipping: order.shipping || shipping });
    await emails.orderPaid(withLabel);
  }
}

async function onCheckoutExpired(session) {
  if (session.metadata?.kind === 'boost') {
    await supabaseAdmin.from('listing_boosts').update({ status: 'cancelled' })
      .eq('id', session.metadata.boostId).eq('status', 'pending');
    return;
  }
  const orderId = session.metadata?.orderId;
  if (!orderId) return;
  const { data: order } = await supabaseAdmin
    .from('orders')
    .update({ status: 'cancelled', updated_at: now() })
    .eq('id', orderId).eq('status', 'pending')
    .select('listing_id').maybeSingle();
  if (order?.listing_id) {
    await supabaseAdmin.from('listings').update({ status: 'active' })
      .eq('id', order.listing_id).eq('status', 'reserved');
  }
}

async function onChargeRefunded(charge) {
  if (!charge.refunded) return; // partial refunds are handled manually
  const { data: order, error } = await supabaseAdmin.from('orders')
    .update({ status: 'refunded', updated_at: now() })
    .eq('stripe_charge_id', charge.id)
    .not('status', 'in', '("released","refunded")')
    .select('*').maybeSingle();
  if (error) throw error;
  if (order) return emails.orderRefunded(order);
  const { data: paidOut } = await supabaseAdmin.from('orders').select('*')
    .eq('stripe_charge_id', charge.id).eq('status', 'released').maybeSingle();
  if (paidOut) await emails.lossAlert(paidOut, 'You refunded a buyer after the seller was already paid.');
}

async function onDisputeCreated(dispute) {
  const note = `Card dispute opened: ${dispute.reason}`;
  const { data: order, error } = await supabaseAdmin.from('orders')
    .update({ status: 'problem', problem_note: note, updated_at: now() })
    .eq('stripe_charge_id', dispute.charge)
    .in('status', ['paid', 'shipped'])
    .select('*').maybeSingle();
  if (error) throw error;
  if (order) return emails.orderProblem(order, note);
  const { data: paidOut } = await supabaseAdmin.from('orders').select('*')
    .eq('stripe_charge_id', dispute.charge).in('status', ['released', 'releasing']).maybeSingle();
  if (paidOut) await emails.lossAlert(paidOut, `${note}. The seller was already paid.`);
}

const handler = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).end();

  let event;
  try {
    const rawBody = await readRawBody(req);
    event = stripe.webhooks.constructEvent(rawBody, req.headers['stripe-signature'], process.env.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    console.error('Webhook signature verification failed:', err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  try {
    switch (event.type) {
      case 'checkout.session.completed': await onCheckoutCompleted(event.data.object); break;
      case 'checkout.session.expired':   await onCheckoutExpired(event.data.object); break;
      case 'charge.refunded':            await onChargeRefunded(event.data.object); break;
      case 'charge.dispute.created':     await onDisputeCreated(event.data.object); break;
      default: break;
    }
  } catch (err) {
    console.error('Webhook handler error:', event.type, err);
    return res.status(500).json({ error: 'Handler failed; Stripe will retry.' });
  }

  res.status(200).json({ received: true });
};

module.exports = handler;
module.exports.config = config;
module.exports.onCheckoutCompleted = onCheckoutCompleted;
