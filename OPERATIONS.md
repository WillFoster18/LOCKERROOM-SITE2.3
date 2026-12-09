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

## Environment variables (Vercel → Settings → Environment Variables)
| Name | What |
|---|---|
| `STRIPE_SECRET_KEY` | `sk_test_…` now; `sk_live_…` at launch |
| `STRIPE_WEBHOOK_SECRET` | from the Stripe webhook pointing at `https://shoplockerroom.com/api/webhook` |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY` | public Supabase project values |
| `SUPABASE_SERVICE_ROLE_KEY` | server-only Supabase key |
| `CRON_SECRET` | protects the daily payout job |
| `RESEND_API_KEY` | order emails (skipped if missing) |
| `EMAIL_FROM` | e.g. `LockerRoom <orders@shoplockerroom.com>` (domain verified in Resend) |
| `ADMIN_EMAIL` | where problem reports go |

## Database changes
SQL migrations live in `supabase/migrations/`, applied in number order.
