/*
  Delivery tracking for payouts.

  A seller's payout is only scheduled once the carrier reports the parcel as
  DELIVERED: RELEASE_DAYS_AFTER_DELIVERY days later (longer for a seller's
  first sales), unless the buyer confirms or reports a problem first.
*/
const {
  supabaseAdmin, RELEASE_DAYS_AFTER_DELIVERY, RELEASE_DAYS_AFTER_DELIVERY_NEW_SELLER, NEW_SELLER_SALES,
} = require('./_lib');
const { trackShipment } = require('./_shipping');

const DAY = 24 * 60 * 60 * 1000;

async function holdDaysFor(sellerId) {
  const { count } = await supabaseAdmin.from('orders')
    .select('id', { count: 'exact', head: true })
    .eq('seller_id', sellerId).eq('status', 'released');
  return (count || 0) < NEW_SELLER_SALES ? RELEASE_DAYS_AFTER_DELIVERY_NEW_SELLER : RELEASE_DAYS_AFTER_DELIVERY;
}

/** Check the carrier and update the order. Returns { order, newlyDelivered }. */
async function refreshTracking(order) {
  const t = await trackShipment(order.tracking_carrier, order.tracking_number);
  if (!t) return { order, newlyDelivered: false };

  const patch = {
    tracking_status: t.status,
    tracking_status_detail: t.detail || null,
    tracking_checked_at: new Date().toISOString(),
  };
  let newlyDelivered = false;
  const deliveredAt = t.date && !Number.isNaN(Date.parse(t.date)) ? new Date(t.date) : new Date();
  if (t.status === 'DELIVERED' && deliveredAt.getTime() < Date.parse(order.created_at)) {
    // Delivered before this order existed: it's some other parcel's number.
    patch.tracking_status = 'MISMATCH';
    patch.tracking_status_detail = 'This tracking number was delivered before the order was placed.';
  } else if (t.status === 'DELIVERED' && !order.delivered_at) {
    const days = await holdDaysFor(order.seller_id);
    patch.delivered_at = deliveredAt.toISOString();
    patch.release_at = new Date(Math.max(Date.now(), deliveredAt.getTime()) + days * DAY).toISOString();
    newlyDelivered = true;
  }
  const { data: updated } = await supabaseAdmin.from('orders').update(patch)
    .eq('id', order.id).eq('status', order.status).select('*').maybeSingle();
  return { order: updated || order, newlyDelivered };
}

module.exports = { refreshTracking, holdDaysFor, DAY };
