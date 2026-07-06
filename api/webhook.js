/*
  POST /api/webhook
  -------------------
  Stripe calls this endpoint directly (not your browser) when a payment
  actually completes. This is the one source of truth for "did this
  order really get paid" — never trust the browser redirecting to a
  success page as proof of payment, since anyone could visit that URL
  directly without paying anything.

  Setup note: this route needs the RAW request body to verify Stripe's
  signature, so body parsing is disabled below — don't remove that.
*/

const { createClient } = require('@supabase/supabase-js');
const Stripe = require('stripe');

const stripe = Stripe(process.env.STRIPE_SECRET_KEY);
const supabaseAdmin = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

module.exports.config = {
  api: { bodyParser: false },
};

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).end();

  const signature = req.headers['stripe-signature'];
  let event;

  try {
    const rawBody = await readRawBody(req);
    event = stripe.webhooks.constructEvent(rawBody, signature, process.env.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    console.error('Webhook signature verification failed:', err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  if (event.type === 'checkout.session.completed') {
    const session = event.data.object;

    await supabaseAdmin
      .from('orders')
      .update({ status: 'paid' })
      .eq('stripe_checkout_session_id', session.id);

    const listingId = session.metadata?.listingId;
    if (listingId) {
      await supabaseAdmin
        .from('listings')
        .update({ status: 'sold' })
        .eq('id', listingId);
    }
  }

  res.status(200).json({ received: true });
};
