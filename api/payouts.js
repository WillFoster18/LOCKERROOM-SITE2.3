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
        // Marketplace configuration (Accounts v2): the seller is a "recipient"
        // that only receives transfers. LockerRoom pays Stripe fees and is
        // responsible for losses; the seller gets the Stripe Express dashboard.
        const account = await stripe.v2.core.accounts.create({
          contact_email: user.email,
          display_name: user.email,
          dashboard: 'express',
          identity: { country: chosen.toLowerCase(), entity_type: 'individual' },
          defaults: {
            responsibilities: { fees_collector: 'application', losses_collector: 'application' },
          },
          configuration: {
            recipient: { capabilities: { stripe_balance: { stripe_transfers: { requested: true } } } },
          },
          metadata: { supabase_user_id: user.id },
        }, { idempotencyKey: `seller-account-v2-${user.id}` });

        // A double click can send two requests at once; Stripe's idempotency key
        // returns the same account to both, so just keep whichever row landed first.
        const { error } = await supabaseAdmin
          .from('seller_accounts')
          .upsert({ user_id: user.id, stripe_account_id: account.id, country: chosen },
                  { onConflict: 'user_id', ignoreDuplicates: true });
        if (error) throw error;
        const data = await getSellerAccount(user.id);
        sellerAccount = data;
      }

      const origin = siteOrigin(req);
      const link = await stripe.v2.core.accountLinks.create({
        account: sellerAccount.stripe_account_id,
        use_case: {
          type: 'account_onboarding',
          account_onboarding: {
            configurations: ['recipient'],
            refresh_url: `${origin}/?payouts=refresh`,
            return_url: `${origin}/?payouts=return`,
            collection_options: { fields: 'eventually_due' },
          },
        },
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
    return res.status(500).json({ error: err?.raw?.message || err?.message || 'Something went wrong with payout setup.' });
  }
};
