# Running LockerRoom

Day-to-day admin tasks and the settings the site depends on.

## Approve a verified team (5% fee + badge)
Supabase → Table Editor → `approved_team_emails` → Insert row:
- `email`: the team account's sign-in email, **lowercase**
- `team_name`: shown on their listings, e.g. `Burke Mountain Academy`

Their existing and future listings get the "Verified Team" badge, and sales are charged 5%.
Delete the row to remove it.

## A buyer reports a problem
You get an email ("Problem reported"). The seller's payout is frozen (order status `problem`).
- **Refund the buyer:** Stripe Dashboard → Payments → find the payment (ID is in the email) → Refund.
  The order switches to `refunded` automatically.
- **Problem resolved, pay the seller:** in Supabase SQL editor run
  `update orders set status = 'shipped', release_at = now() where id = '<order id>';`
  The next daily payout run (14:17 UTC) pays them.

## Support email (support@shoplockerroom.com)
support@ forwards to Will's Gmail through ImprovMX (improvmx.com). Order emails set Reply-To to support@ too.
Buyers and sellers talk to each other in Messages, so support@ is only for problems.

## Shipments and payouts
Sellers pick a carrier and enter tracking. Every day at 14:17 UTC the payout job:
1. Checks tracking with the carrier (through Shippo). When it shows **Delivered**, the payout is
   scheduled 3 days later (7 days for a seller's first two sales). Buyers get a "Delivered" email.
2. Emails you ("Check shipment") about orders that need a look: returned or failed deliveries,
   tracking the carrier still doesn't recognize after 4 days, "Other carrier" orders the buyer hasn't
   confirmed after 14 days, or anything in transit 21+ days. Those payouts stay on hold.
3. Pays out orders whose payout date has passed.

4. Reminds sellers who haven't shipped after 3 days, and emails you ("Not shipped after 6 days").

Other emails you may get:
- **Payout failed:** the transfer to a seller didn't go through. It retries daily. If the payment was partly
  refunded or disputed, settle it by hand in Stripe.
- **Money at risk:** a refund or card dispute after the seller was already paid. Reverse the transfer in Stripe,
  and answer the dispute before Stripe's deadline.

Buyers can only confirm delivery after the order is marked shipped. Sellers can correct a tracking number until
it's delivered. Partial refunds aren't automatic: refund in Stripe, then pay the seller's share by hand.

Handle a "Check shipment" email by asking the seller for proof of shipping, then either refund the
buyer in Stripe or release by hand with the SQL above.

**Real tracking needs the live Shippo key.** With a `shippo_test_` key, only Shippo's test carrier works.

## Environment variables (Vercel → Settings → Environment Variables)
| Name | What |
|---|---|
| `STRIPE_SECRET_KEY` | live key (`sk_live_…`) |
| `STRIPE_WEBHOOK_SECRET` | from the Stripe webhook pointing at `https://shoplockerroom.com/api/webhook` |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY` | public Supabase project values |
| `SUPABASE_SERVICE_ROLE_KEY` | server-only Supabase key |
| `CRON_SECRET` | protects the daily payout job |
| `RESEND_API_KEY` | order emails (skipped if missing) |
| `EMAIL_FROM` | e.g. `LockerRoom <orders@shoplockerroom.com>` (domain verified in Resend) |
| `ADMIN_EMAIL` | where problem reports go |

## Database changes
SQL migrations live in `supabase/migrations/`, applied in number order.


## Messages between buyers and sellers

- Buyers tap **Message Seller** on a listing; either side can open the thread from **My Orders**. Everyone gets an email ("Reply on LockerRoom") when they have a new message, at most one per thread every 30 minutes unless they've read it since.
- **Contact info is blocked.** Phone numbers (including spelled-out digits), emails, social handles/apps, links, addresses/postal codes, long card/ID numbers and outside payments (e-transfer, PayPal, Venmo, cash, ...) are refused before they're saved. The rules live in `js/contact-filter.js` and run on the server in `api/messages.js`. Only the category of a blocked message is stored (`message_filter_hits`), never the text.
- **You're emailed** when someone has 3 blocked messages in 24 hours (likely trying to take a deal off LockerRoom), and when anyone reports a conversation (the email includes the transcript).
- Users can **block** each other; that stops messages in the thread but doesn't affect orders.
- Limits: 40 messages per hour and 15 new conversations per day per account.
- Accounts must be 18+: new sign-ups tick a box; older accounts are asked once when they first send a message.
- To read any conversation as admin: Supabase → Table editor → `conversations` / `messages`.

## Shipping prices
Sellers give only a city, province/state and postal code. The buyer's shipping price is estimated from that and a
typical box for the category (`PARCEL_PRESETS` in js/app.js; skis and poles use the listed length plus 12 cm).
Sellers keep any difference and cover any shortfall.

## Local pickup
On since 2026-12-22. The switch is `PICKUP_ENABLED` in **both** `js/config.js` and `api/_lib.js`.
- The buyer pays as usual (no shipping) and gets a 6-digit code. In person, they check the gear and give the seller the
  code; the seller enters it in My Orders. The payout then waits the normal hold (3 days, 7 for a seller's first two sales).
- Only the buyer can see the code (`orders.pickup_code`). The site won't let it be sent in a message.
- 8 wrong codes locks it. To unlock after checking with both people: `update orders set pickup_attempts = 0 where id = '<order id>';`
- Reminders go to both at 7 days; you're emailed at 14 days if it still hasn't been collected.
- Buyer says they never gave the code: `update orders set status = 'problem' where id = '<order id>';` stops the payout.

## Sellers who haven't set up payouts
Sellers can list and sell before connecting a bank. The buyer's money stays held. When a payout comes due and the seller
has no working Stripe account, nothing is sent; they get an email that day and again at 3, 7, 14 and 30 days, and you're
emailed at 14 and 30. The daily job pays them within a day of finishing setup. If someone never does, contact them before
refunding the buyer: the buyer has the gear by then.

## Editing listings and price drops
Sellers edit their own listings in **My Listings**: price, details, photos, Proof Run video, or take it down.
When the price goes down, the listing shows the old price crossed out and a "Price drop" tag. The database works
out the old price itself, so a seller can't fake one. Raising the price clears it.

## Offers
Buyers can offer 50% to 99% of the asking price from the listing page. The seller can accept, counter or decline in Messages.
- 48 hours to answer, then 48 hours to buy once accepted. Up to 6 offers and counters per conversation.
- An accepted offer does not reserve the item. Anyone can still buy it at full price until someone pays.
- Only that buyer gets the agreed price, and checkout looks it up on the server. Fees are worked out on the agreed price.
- Look up offers: `select * from offers where listing_id = '...' order by created_at;` An order's `offer_id` shows which offer it used.

## Notifications
Every order, offer and message event adds to the bell on the site (`notifications` table) and sends an email.
Messages email at most once every 30 minutes per conversation until they're read; offers and orders always email.
If someone says they missed an email, check Resend → Emails for their address. The free plan stops at 100 emails a day, but the bell keeps working.

## Sharing
The Share button makes a story-sized picture of the listing (js/story.js). It always shows the public price, never a privately agreed one.
