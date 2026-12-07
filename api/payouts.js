/*
  POST /api/payouts   body: { action: 'status' | 'onboard' | 'dashboard', country?: 'US' | 'CA' }

  Seller payout setup through Stripe Connect.
  - status:    is this seller set up to get paid?
  - onboard:   create (once) the seller's connected account and return a
               Stripe-hosted onboarding link.
  - dashboard: return a one-time login link to the seller's Stripe Express dashboard.
*/

const {
  stripe, supabaseAdmin, SELLER_COUNTRIES,
  requireUser, siteOrigin, getSellerAccount, refreshSellerReadiness,
} = require('./_lib');

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  try {
    const user = await requireUser(req);
    if (!user) return res.status(401).json({ error: 'Sign in required.' });

    const { action, country } = req.body || {};
    let sellerAccount = await getSellerAccount(user.id);

    if (action === 'status') {
      if (!sellerAccount) return res.status(200).json({ connected: false, ready: false });
      const { ready } = await refreshSellerReadiness(sellerAccount);
      return res.status(200).json({ connected: true, ready, country: sellerAccount.country });
    }

    if (action === 'onboard') {
      if (!sellerAccount) {
        const chosen = String(country || '').toUpperCase();
        if (!SELLER_COUNTRIES.includes(chosen)) {
          return res.status(400).json({ error: 'Choose the country where your bank account is (US or Canada).' });
        }
        // Marketplace configuration: the seller only receives transfers.
        // LockerRoom pays Stripe fees and is responsible for losses; the seller
        // gets the Stripe Express dashboard to see payouts.
        const account = await stripe.accounts.create({
          country: chosen,
          email: user.email,
          controller: {
            stripe_dashboard: { type: 'express' },
            fees: { payer: 'application' },
            losses: { payments: 'application' },
            requirement_collection: 'stripe',
          },
          capabilities: { transfers: { requested: true } },
          business_type: 'individual',
          business_profile: {
            mcc: '5941', // sporting goods
            product_description: 'Used ski racing gear sold on LockerRoom',
            url: 'https://shoplockerroom.com',
          },
          metadata: { supabase_user_id: user.id },
        }, { idempotencyKey: `seller-account-${user.id}` });

        const { data, error } = await supabaseAdmin
          .from('seller_accounts')
          .insert({ user_id: user.id, stripe_account_id: account.id, country: chosen })
          .select('*')
          .single();
        if (error) throw error;
        sellerAccount = data;
      }

      const origin = siteOrigin(req);
      const link = await stripe.accountLinks.create({
        account: sellerAccount.stripe_account_id,
        type: 'account_onboarding',
        refresh_url: `${origin}/?payouts=refresh`,
        return_url: `${origin}/?payouts=return`,
        collection_options: { fields: 'eventually_due' },
      });
      return res.status(200).json({ url: link.url });
    }

    if (action === 'dashboard') {
      if (!sellerAccount) return res.status(400).json({ error: 'Set up payouts first.' });
      const login = await stripe.accounts.createLoginLink(sellerAccount.stripe_account_id);
      return res.status(200).json({ url: login.url });
    }

    return res.status(400).json({ error: 'Unknown action.' });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: err?.raw?.message || 'Something went wrong with payout setup.' });
  }
};
