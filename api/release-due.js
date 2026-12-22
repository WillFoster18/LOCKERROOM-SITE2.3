/*
  GET /api/release-due  — run daily by Vercel Cron (see vercel.json).

  1. Checks tracking for shipped orders that haven't been delivered yet.
     Delivered orders get a payout date (a few days after delivery).
  2. Flags shipments that look stuck, returned or unverifiable to LockerRoom.
  3. Pays sellers whose payout date has passed without the buyer confirming
     or reporting a problem.
  4. Reminds sellers who haven't shipped after 3 days, and tells LockerRoom
     after 6, so a buyer's money never sits forgotten.

  Vercel sends CRON_SECRET as a Bearer token; any other caller is refused.
*/
const { supabaseAdmin, releaseOrder } = require('./_lib');
const { refreshTracking, DAY } = require('./_tracking');
const emails = require('./_email');

module.exports = async (req, res) => {
  const expected = process.env.CRON_SECRET;
  if (!expected || req.headers.authorization !== `Bearer ${expected}`) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  // 1. Refresh tracking.
  const { data: inTransit } = await supabaseAdmin.from('orders').select('*')
    .eq('status', 'shipped').is('delivered_at', null).neq('tracking_carrier', 'other')
    .order('tracking_checked_at', { ascending: true, nullsFirst: true }).limit(60);
  let delivered = 0;
  for (const o of inTransit || []) {
    try {
      const { order, newlyDelivered } = await refreshTracking(o);
      if (newlyDelivered) { delivered++; await emails.orderDelivered(order).catch(() => {}); }
    } catch (e) { console.error('tracking refresh failed', o.id, e.message); }
  }

  // 2. Alert LockerRoom (once per order) about shipments that need a human look.
  const { data: open } = await supabaseAdmin.from('orders').select('*')
    .eq('status', 'shipped').is('delivered_at', null).is('tracking_alerted_at', null).limit(100);
  let alerted = 0;
  for (const o of open || []) {
    const age = Date.now() - Date.parse(o.shipped_at || o.updated_at);
    let reason = null;
    if (o.tracking_status === 'MISMATCH') reason = 'The tracking number was delivered before this order was placed, so it belongs to a different parcel. Ask the seller for the right one.';
    else if (['RETURNED', 'FAILURE'].includes(o.tracking_status)) reason = `Carrier reports ${o.tracking_status.toLowerCase()}: ${o.tracking_status_detail || ''}`;
    else if (o.tracking_carrier === 'other' && age > 14 * DAY) reason = 'Shipped with an unverifiable carrier 14+ days ago and the buyer has not confirmed delivery.';
    else if ((!o.tracking_status || o.tracking_status === 'UNKNOWN') && age > 4 * DAY) reason = "Tracking number still isn't recognized by the carrier 4+ days after shipping.";
    else if (age > 21 * DAY) reason = 'In transit for 21+ days without delivery.';
    if (!reason) continue;
    await supabaseAdmin.from('orders').update({ tracking_alerted_at: new Date().toISOString() }).eq('id', o.id);
    await emails.shipmentAlert(o, reason).catch(() => {});
    alerted++;
  }

  // 3. Release payouts that are due (release_at is only set after delivery).
  const { data: due, error } = await supabaseAdmin.from('orders').select('id')
    .eq('status', 'shipped').not('release_at', 'is', null).lte('release_at', new Date().toISOString()).limit(100);
  if (error) return res.status(500).json({ error: error.message });
  const results = [];
  for (const o of due || []) results.push({ id: o.id, ...(await releaseOrder(o.id, ['shipped'])) });

  // A payout that stopped halfway (server crash) stays 'releasing'. Paying again
  // blindly could double-pay, so a person checks Stripe first.
  const { data: stuck } = await supabaseAdmin.from('orders').select('*')
    .eq('status', 'releasing').lt('updated_at', new Date(Date.now() - 3600e3).toISOString()).limit(20);
  for (const o of stuck || []) await emails.payoutFailed(o, 'The payout started but never finished. Check Stripe for a transfer before retrying.').catch(() => {});

  // 4. Orders the seller hasn't shipped.
  const { data: unshipped } = await supabaseAdmin.from('orders').select('*').eq('status', 'paid').limit(200);
  let reminded = 0;
  for (const o of unshipped || []) {
    const age = Date.now() - Date.parse(o.created_at);
    if (o.fulfillment === 'pickup') {
      const now = new Date().toISOString();
      if (age > 14 * DAY && !o.ship_alerted_at) {
        await supabaseAdmin.from('orders').update({ ship_alerted_at: now }).eq('id', o.id);
        await emails.notPickedUpAlert(o).catch(() => {});
      } else if (age > 7 * DAY && !o.ship_reminded_at) {
        await supabaseAdmin.from('orders').update({ ship_reminded_at: now }).eq('id', o.id);
        await emails.pickupReminder(o).catch(() => {});
        reminded++;
      }
      continue;
    }
    const stamp = new Date().toISOString();
    if (age > 6 * DAY && !o.ship_alerted_at) {
      await supabaseAdmin.from('orders').update({ ship_alerted_at: stamp }).eq('id', o.id);
      await emails.notShippedAlert(o).catch(() => {});
    } else if (age > 3 * DAY && !o.ship_reminded_at) {
      await supabaseAdmin.from('orders').update({ ship_reminded_at: stamp }).eq('id', o.id);
      await emails.shipReminder(o).catch(() => {});
      reminded++;
    }
  }

  return res.status(200).json({ reminded, checked: (inTransit || []).length, delivered, alerted, released: results.length, results });
};
