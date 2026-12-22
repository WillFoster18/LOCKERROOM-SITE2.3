/*
  Transactional emails, sent through Resend (https://resend.com).

  Environment variables (Vercel):
    RESEND_API_KEY   re_...   — without it, emails are skipped (logged) and nothing breaks
    EMAIL_FROM       e.g. "LockerRoom <orders@shoplockerroom.com>" (domain must be verified in Resend)
    ADMIN_EMAIL      where problem reports and disputes go (defaults to the owner's address)

  Every function here is best-effort: an email failure never blocks an order.
*/

const { supabaseAdmin } = require('./_lib');

const FROM = process.env.EMAIL_FROM || 'LockerRoom <orders@shoplockerroom.com>';
const ADMIN = process.env.ADMIN_EMAIL || 'willjsfoster@gmail.com';
const SUPPORT = 'support@shoplockerroom.com'; // forwards to the team inbox (ImprovMX)
const SITE = 'https://shoplockerroom.com';

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const usd = (n) => `$${Number(n).toFixed(2)}`;

async function send(to, subject, bodyHtml) {
  if (!to) return;
  if (!process.env.RESEND_API_KEY) {
    console.log(`[email skipped — no RESEND_API_KEY] to=${to} subject="${subject}"`);
    return;
  }
  const html = `<!doctype html><html><body style="margin:0;background:#F3F5F8;font-family:Inter,Arial,sans-serif;color:#0A0B0D;">
    <div style="max-width:560px;margin:0 auto;padding:28px 20px;">
      <div style="font-weight:800;font-size:20px;letter-spacing:.5px;margin-bottom:18px;">LOCKERROOM</div>
      <div style="background:#fff;border-radius:12px;padding:24px;line-height:1.55;font-size:15px;">${bodyHtml}</div>
      <div style="font-size:12px;color:#6B7280;margin-top:16px;">LockerRoom · <a href="${SITE}" style="color:#6B7280;">shoplockerroom.com</a> · Questions? Just reply, or email <a href="mailto:${SUPPORT}" style="color:#6B7280;">${SUPPORT}</a></div>
    </div></body></html>`;
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: FROM, to: [to], reply_to: SUPPORT, subject, html }),
    });
    if (!res.ok) console.error('Email failed', res.status, await res.text());
  } catch (err) {
    console.error('Email error', err);
  }
}

async function emailFor(userId) {
  if (!userId) return null;
  const { data } = await supabaseAdmin.auth.admin.getUserById(userId);
  return data?.user?.email || null;
}

const button = (label) => `<p style="margin-top:20px;"><a href="${SITE}/?view=orders" style="background:#1E4FD6;color:#fff;padding:11px 18px;border-radius:8px;text-decoration:none;font-weight:600;">${label}</a></p>`;

function shippingBlock(shipping) {
  if (!shipping) return '';
  const a = shipping.address || {};
  const lines = [shipping.name, a.line1, a.line2, [a.city, a.state, a.postal_code].filter(Boolean).join(', '), a.country, shipping.phone ? `Phone (for the label): ${shipping.phone}` : ''].filter(Boolean);
  return `<p style="background:#F3F5F8;padding:12px 14px;border-radius:8px;"><b>Ship to:</b><br>${lines.map(esc).join('<br>')}</p>`;
}

function boxText(order) {
  const p = order.parcel || order.ship_quote?.parcel;
  return p ? `${p.length} × ${p.width} × ${p.height} cm, ${p.weight} kg` : 'the size you listed';
}

// ---- Sellers who haven't connected a bank yet ----
async function payoutNote(sellerId) {
  const { data } = await supabaseAdmin.from('seller_accounts').select('payouts_ready').eq('user_id', sellerId).maybeSingle();
  if (data?.payouts_ready) return '';
  return `<p style="background:#E4ECFC;padding:12px 14px;border-radius:8px;"><b>Set up payouts so we can pay you.</b> Connect your bank through Stripe in My Orders. It takes about 5 minutes, and you can do it any time before the payout is due.</p>`;
}

async function payoutSetupNeeded(order, daysWaiting) {
  const sellerEmail = await emailFor(order.seller_id);
  await send(sellerEmail, `Your money for ${order.listing_name} is waiting`,
    `<p><b>Your sale of ${esc(order.listing_name)} is complete, and your payout is ready to send.</b> We just need to know where.</p>
     <p>Connect your bank through Stripe in My Orders. It takes about 5 minutes. We'll send the money within a day of you finishing.</p>
     ${button('Set up payouts')}`);
  if (daysWaiting >= 14) {
    await send(ADMIN, `Seller hasn't set up payouts: ${order.listing_name} (order ${order.id})`,
      `<p>This payout has been waiting ${esc(daysWaiting)} days because the seller hasn't connected a bank. The money is still held.</p>
       <p>Seller: ${esc(sellerEmail)}<br>Order: ${esc(order.id)}</p>`);
  }
}

// ---- Local pickup ----
const PICKUP_SAFETY = 'Meet somewhere public, like a ski lodge or a race venue. If a junior racer is involved, a parent should be there.';
const messagesButton = (label) => `<p style="margin-top:20px;"><a href="${SITE}/?view=orders" style="background:#1E4FD6;color:#fff;padding:11px 18px;border-radius:8px;text-decoration:none;font-weight:600;">${label}</a></p>`;

async function pickupPaid(order) {
  const sellerEmail = await emailFor(order.seller_id);
  const buyerName = order.shipping?.name || 'The buyer';
  const setup = await payoutNote(order.seller_id);
  await Promise.all([
    send(sellerEmail, `You sold ${order.listing_name}: arrange pickup`,
      `<p><b>Your ${esc(order.listing_name)} sold for ${usd(order.amount)}, for local pickup.</b> ${esc(buyerName)} has already paid.</p>
       <p><b>1.</b> In My Orders, tap <b>Message the buyer</b> and agree on a time and place.<br>
          <b>2.</b> Let them check the gear when you meet.<br>
          <b>3.</b> They give you a 6-digit code. Enter it in My Orders <b>before you hand over the gear</b>. That's what gets you paid.</p>
       <p>No code means no payout, so don't leave the gear without it. Never accept cash or an e-transfer instead.</p>
       ${setup}
       <p>${PICKUP_SAFETY}</p>${messagesButton('Arrange pickup')}`),
    send(order.buyer_email, `Order confirmed: ${order.listing_name} (local pickup)`,
      `<p><b>Thanks for your order.</b> You paid ${usd(Number(order.amount) + Number(order.buyer_fee || 0))} for ${esc(order.listing_name)} (${usd(order.amount)} + ${usd(order.buyer_fee || 0)} Buyer Protection).</p>
       <p>Your pickup code:</p>
       <p style="background:#F3F5F8;padding:14px;border-radius:8px;font-size:28px;font-weight:800;letter-spacing:6px;text-align:center;">${esc(order.pickup_code)}</p>
       <p><b>Only share the code once you've met the seller, checked the gear and you're happy with it.</b> Giving it to them makes the sale final. Don't send it in a message.</p>
       <p>Next, tap <b>Message the seller</b> in My Orders to agree on a time and place. If the gear isn't as described, keep the code and tap "Report a problem" instead. Your payment stays on hold.</p>
       <p>${PICKUP_SAFETY}</p>${messagesButton('View your order')}`),
  ]);
}

async function orderPickedUp(order) {
  const sellerEmail = await emailFor(order.seller_id);
  await Promise.all([
    send(sellerEmail, `Pickup confirmed: ${order.listing_name}`,
      `<p><b>The code matched, so ${esc(order.listing_name)} is officially sold.</b></p>
       <p>Your payout goes out on ${esc(new Date(order.release_at).toDateString())}. We hold every payment for a few days to protect against card fraud.</p>${messagesButton('View My Orders')}`),
    send(order.buyer_email, `Picked up: ${order.listing_name}`,
      `<p><b>You've picked up ${esc(order.listing_name)}.</b> Enjoy it!</p>
       <p>If you didn't give the seller your pickup code, reply to this email right away and we'll stop the payment.</p>`),
  ]);
}

async function pickupReminder(order) {
  const sellerEmail = await emailFor(order.seller_id);
  await Promise.all([
    send(sellerEmail, `Reminder: arrange pickup for ${order.listing_name}`,
      `<p>${esc(order.listing_name)} sold a week ago and hasn't been picked up. Message the buyer to set a time. You're paid after you enter their pickup code.</p>${messagesButton('Message the buyer')}`),
    send(order.buyer_email, `Reminder: pick up ${order.listing_name}`,
      `<p>You bought ${esc(order.listing_name)} a week ago and haven't picked it up yet. Message the seller to set a time. If plans have changed, reply to this email and we'll help.</p>${messagesButton('Message the seller')}`),
  ]);
}

async function notPickedUpAlert(order) {
  const sellerEmail = await emailFor(order.seller_id);
  await send(ADMIN, `Not picked up after 14 days: ${order.listing_name} (order ${order.id})`,
    `<p><b>This pickup order still hasn't been collected.</b> Both people were reminded at 7 days.</p>
     <p>Order: ${esc(order.id)}<br>Buyer: ${esc(order.buyer_email)}<br>Seller: ${esc(sellerEmail)}</p>
     <p>Contact both. If it isn't going ahead, refund the buyer in Stripe (payment ${esc(order.stripe_payment_intent_id)}).</p>`);
}

async function orderPaid(order) {
  if (order.fulfillment === 'pickup') return pickupPaid(order);
  const sellerEmail = await emailFor(order.seller_id);
  const feePct = Math.round(Number(order.fee_rate) * 100);
  const setup = await payoutNote(order.seller_id);
  const sellerBody = order.label_url
    ? `<p><b>Your ${esc(order.listing_name)} sold for ${usd(order.amount)}.</b> Shipping is already paid for.</p>
       <p><b>1.</b> Print your prepaid ${esc(order.tracking_carrier || '')} label: <a href="${esc(order.label_url)}">Download shipping label (PDF)</a><br>
          <b>2.</b> Pack it in a box no bigger or heavier than you listed (${esc(boxText(order))}), tape the label on, and drop it off within 3 days.<br>
          <b>3.</b> In My Orders, click <b>Mark shipped</b>. The tracking number (${esc(order.tracking_number || '')}) is already filled in.</p>
       ${shippingBlock(order.shipping)}
       <p>LockerRoom holds the payment until the buyer confirms it arrived as described, or automatically a few days after the carrier shows it delivered. You'll receive the sale price minus LockerRoom's ${feePct}% fee.</p>`
    : `<p><b>Your ${esc(order.listing_name)} sold for ${usd(order.amount)}${Number(order.shipping_amount) > 0 ? `, plus ${usd(order.shipping_amount)} the buyer paid for shipping` : ''}.</b></p>
       <p>Pack it carefully and ship it within 3 days with tracking${order.ship_quote ? ` (the shipping price was estimated for ${esc(order.ship_quote.carrier)} ${esc(order.ship_quote.service)} and a box about ${esc(boxText(order))}; any tracked carrier is fine)` : ''}. Then mark it shipped with the tracking number in My Orders. The buyer's shipping payment is added to your payout.</p>
       ${shippingBlock(order.shipping)}
       <p>When you mark it shipped, choose the carrier and enter the tracking number. You're paid when the buyer confirms it arrived, or automatically a few days after the carrier shows it delivered. You'll receive the sale price minus LockerRoom's ${feePct}% fee${Number(order.shipping_amount) > 0 ? ', plus the full shipping amount' : ''}.</p>`;
  await Promise.all([
    send(sellerEmail, `You sold ${order.listing_name} — time to ship`, sellerBody + setup + button('Mark it shipped')),
    send(order.buyer_email, `Order confirmed: ${order.listing_name}`,
      `<p><b>Thanks for your order.</b> You paid ${usd(Number(order.amount) + Number(order.shipping_amount || 0) + Number(order.buyer_fee || 0))} for ${esc(order.listing_name)} (${usd(order.amount)}${Number(order.shipping_amount) > 0 ? ` + ${usd(order.shipping_amount)} shipping` : ''}${Number(order.buyer_fee) > 0 ? ` + ${usd(order.buyer_fee)} Buyer Protection` : ''}).</p>
       <p>The seller has been asked to ship within 3 days. We'll email you the tracking number as soon as it ships.</p>
       ${order.buyer_protection === false
         ? `<p>This order was placed without Buyer Protection. Your payment is still held until the gear arrives, but if there's an issue you'll need to sort it out with the seller directly.</p>`
         : `<p>You're covered by LockerRoom Buyer Protection: your payment is held until you confirm the gear arrived as described. If something's wrong, use "Report a problem" in My Orders before confirming.</p>`}
       ${button('View your order')}`),
  ]);
}

async function labelFailed(order) {
  const sellerEmail = await emailFor(order.seller_id);
  await send(ADMIN, `Label purchase failed: ${order.listing_name} (order ${order.id})`,
    `<p><b>The shipping label couldn't be bought automatically.</b> The seller was told to ship on their own; the buyer's ${usd(order.shipping_amount || 0)} shipping payment will be added to their payout.</p>
     <p>Order: ${esc(order.id)}<br>Seller: ${esc(sellerEmail)}<br>Error: ${esc(order.label_error)}</p>
     <p>You can also buy the label by hand in the Shippo dashboard and send it to the seller.</p>`);
}

const CARRIER_NAMES = { canada_post: 'Canada Post', ups: 'UPS', fedex: 'FedEx', purolator: 'Purolator', usps: 'USPS', dhl_express: 'DHL Express', other: '', shippo: 'Test carrier' };
function carrierName(c) { return CARRIER_NAMES[c] ?? c ?? ''; }

async function orderShipped(order) {
  await send(order.buyer_email, `Shipped: ${order.listing_name}`,
    `<p><b>Your ${esc(order.listing_name)} is on the way.</b></p>
     <p>Tracking: ${esc(carrierName(order.tracking_carrier))} ${esc(order.tracking_number)}</p>
     <p>When it arrives, check it matches the listing, then tap "It arrived as described" in My Orders. If something's wrong, tap "Report a problem". The seller isn't paid until the carrier shows it delivered and you've had a few days to check it.</p>
     ${button('View your order')}`);
}

async function orderDelivered(order) {
  const by = order.release_at ? new Date(order.release_at).toDateString() : 'in a few days';
  await send(order.buyer_email, `Delivered: ${order.listing_name}`,
    `<p><b>${esc(carrierName(order.tracking_carrier) || 'The carrier')} shows your ${esc(order.listing_name)} as delivered.</b></p>
     <p>Give it a check. If it's as described, tap "It arrived as described" in My Orders. If anything's wrong, tap "Report a problem" before ${esc(by)}. After that, the seller is paid automatically.</p>
     ${button('Check your order')}`);
}

async function shipmentAlert(order, reason) {
  const sellerEmail = await emailFor(order.seller_id);
  await send(ADMIN, `Check shipment: ${order.listing_name} (order ${order.id})`,
    `<p><b>This order's payout is on hold until someone looks at it.</b></p>
     <p>${esc(reason)}</p>
     <p>Order: ${esc(order.id)}<br>Carrier: ${esc(carrierName(order.tracking_carrier) || order.tracking_carrier)} · Tracking: ${esc(order.tracking_number)}<br>
     Status: ${esc(order.tracking_status || 'not checked')} ${esc(order.tracking_status_detail || '')}<br>
     Buyer: ${esc(order.buyer_email)} · Seller: ${esc(sellerEmail)}</p>
     <p>Options: ask the seller for proof of shipment, refund the buyer in Stripe, or release by hand (see OPERATIONS.md).</p>`);
}

async function orderReleased(order) {
  const sellerEmail = await emailFor(order.seller_id);
  const amount = order.transfer_amount != null
    ? `${(order.transfer_amount / 100).toFixed(2)} ${String(order.transfer_currency || 'usd').toUpperCase()}`
    : 'your payout';
  await send(sellerEmail, `Payment released for ${order.listing_name}`,
    `<p><b>${esc(amount)} is on its way to you</b> for ${esc(order.listing_name)}.</p>
     <p>Stripe sends it to your bank on your normal payout schedule. You can track it with "View payouts on Stripe" in My Orders.</p>
     ${button('View My Orders')}`);
}

async function orderProblem(order, reason) {
  const sellerEmail = await emailFor(order.seller_id);
  await Promise.all([
    send(ADMIN, `Problem reported: ${order.listing_name} (order ${order.id})`,
      `<p><b>A buyer reported a problem.</b> The seller's payout is on hold.</p>
       <p>Order: ${esc(order.id)}<br>Item: ${esc(order.listing_name)} · ${usd(order.amount)}<br>Buyer: ${esc(order.buyer_email)}<br>Seller: ${esc(sellerEmail)}</p>
       <p>Reason: ${esc(reason)}</p>
       <p>To refund the buyer, refund the payment in the Stripe dashboard (payment ${esc(order.stripe_payment_intent_id)}).</p>`),
    send(sellerEmail, `Buyer reported a problem with ${order.listing_name}`,
      `<p>The buyer reported a problem with ${esc(order.listing_name)}. Your payout is on hold while LockerRoom looks into it.</p>
       <p>Reason given: ${esc(reason)}</p>
       <p>We'll be in touch. You can reply to this email with photos or details that help.</p>`),
  ]);
}

// ---- Messaging ----
async function newMessage(toUserId, { fromName, listingName, preview, conversationId, kind, listingId }) {
  if (kind) return offerEmail(toUserId, { fromName, listingName, preview, conversationId, kind, listingId });
  const to = await emailFor(toUserId);
  const link = `${SITE}/?view=messages&c=${encodeURIComponent(conversationId)}`;
  await send(to, `New message about ${listingName || 'your gear'}`,
    `<p><b>${esc(fromName)}</b> sent you a message about <b>${esc(listingName || 'a listing')}</b>:</p>
     <p style="background:#F3F5F8;padding:12px 14px;border-radius:8px;white-space:pre-wrap;">${esc(preview)}</p>
     <p style="margin-top:20px;"><a href="${link}" style="background:#1E4FD6;color:#fff;padding:11px 18px;border-radius:8px;text-decoration:none;font-weight:600;">Reply on LockerRoom</a></p>
     <p style="font-size:13px;color:#6B7280;">Replying to this email won't reach them. For your safety, keep all messages and payments on LockerRoom.</p>`);
}

async function offerEmail(toUserId, { fromName, listingName, preview, conversationId, kind, listingId }) {
  const to = await emailFor(toUserId);
  const thread = `${SITE}/?view=messages&c=${encodeURIComponent(conversationId)}`;
  const item = esc(listingName || 'your gear');
  const { data: listing } = kind === 'accepted' && listingId ? await supabaseAdmin.from('listings').select('seller_id').eq('id', listingId).maybeSingle() : { data: null };
  const toBuyer = listing && listing.seller_id !== toUserId;
  const copy = {
    offer: { subject: `New offer on ${listingName || 'your gear'}`, lead: `<b>${esc(fromName)}</b> made an offer on <b>${item}</b>:`, tail: 'You have 48 hours to accept, decline or name another price.', label: 'Answer the offer', link: thread },
    accepted: toBuyer
      ? { subject: `Offer accepted: ${listingName || 'your item'}`, lead: `<b>${esc(fromName)}</b> and you agreed on a price for <b>${item}</b>:`, tail: "You have 48 hours to buy it at that price. It isn't reserved, so someone else could still buy it first.", label: 'Buy it now', link: `${SITE}/l/${encodeURIComponent(listingId)}` }
      : { subject: `Offer accepted: ${listingName || 'your gear'}`, lead: `<b>${esc(fromName)}</b> agreed to your price for <b>${item}</b>:`, tail: "They have 48 hours to pay. We'll email you as soon as it sells. Until then it stays up for everyone at the full price.", label: 'View the conversation', link: thread },
    declined: { subject: `Offer declined: ${listingName || 'your item'}`, lead: `<b>${esc(fromName)}</b> declined the offer on <b>${item}</b>.`, tail: 'You can make another offer or send a message.', label: 'View the conversation', link: thread },
  }[kind];
  await send(to, copy.subject, `<p>${copy.lead}</p>
     <p style="background:#F3F5F8;padding:12px 14px;border-radius:8px;white-space:pre-wrap;">${esc(preview)}</p>
     <p>${copy.tail}</p>
     <p style="margin-top:20px;"><a href="${copy.link}" style="background:#1E4FD6;color:#fff;padding:11px 18px;border-radius:8px;text-decoration:none;font-weight:600;">${copy.label}</a></p>`);
}

async function messageReported(conv, reporterId, reason, transcript) {
  const rows = transcript.map(m => `<p style="margin:6px 0;"><b>${m.sender_id === conv.buyer_id ? 'Buyer' : 'Seller'}</b> <span style="color:#6B7280;font-size:12px;">${esc(new Date(m.created_at).toISOString().slice(0, 16).replace('T', ' '))}</span><br>${esc(m.body)}</p>`).join('');
  await send(ADMIN, `Reported conversation: ${conv.listing_name || conv.id}`,
    `<p>A ${reporterId === conv.buyer_id ? 'buyer' : 'seller'} reported a conversation.</p>
     <p><b>Reason:</b> ${esc(reason || '(none given)')}</p>
     <p style="font-size:13px;color:#6B7280;">Conversation ${esc(conv.id)} · buyer ${esc(conv.buyer_id)} · seller ${esc(conv.seller_id)}</p>
     <div style="background:#F3F5F8;padding:12px 14px;border-radius:8px;">${rows || '(no messages)'}</div>`);
}

async function filterAbuse(userId, count) {
  const email = await emailFor(userId);
  await send(ADMIN, 'Someone keeps trying to share contact info in messages',
    `<p>User ${esc(userId)} (${esc(email || 'unknown email')}) had ${count} messages blocked by the contact-info filter in the last 24 hours. They may be trying to move a deal off LockerRoom.</p>`);
}

// ---- Things that need attention ----
async function payoutFailed(order, reason) {
  const sellerEmail = await emailFor(order.seller_id);
  await send(ADMIN, `Payout failed: ${order.listing_name || 'order'} (order ${order.id})`,
    `<p><b>A seller's payout didn't go through.</b> The daily job tries again unless it says to check Stripe.</p>
     <p>Reason: ${esc(reason)}</p>
     <p>Order: ${esc(order.id)}<br>Seller: ${esc(sellerEmail)}<br>Payment: ${esc(order.stripe_payment_intent_id)}</p>`);
}

async function lossAlert(order, what) {
  const sellerEmail = await emailFor(order.seller_id);
  await send(ADMIN, `Money at risk: ${order.listing_name || 'order'} (order ${order.id})`,
    `<p><b>${esc(what)}</b> LockerRoom is out this money unless it's recovered from the seller.</p>
     <p>Order: ${esc(order.id)}<br>Seller: ${esc(sellerEmail)}<br>Paid to seller: ${esc((Number(order.transfer_amount || 0) / 100).toFixed(2))} ${esc(String(order.transfer_currency || '').toUpperCase())}<br>Transfer: ${esc(order.stripe_transfer_id)}</p>
     <p>In Stripe, open the transfer and choose Reverse to take it back from the seller's balance (Terms, section 4). For a dispute, also submit the listing, tracking and messages as evidence before Stripe's deadline.</p>`);
}

async function orderRefunded(order) {
  const sellerEmail = await emailFor(order.seller_id);
  const total = Number(order.amount) + Number(order.shipping_amount || 0) + Number(order.buyer_fee || 0);
  await Promise.all([
    send(order.buyer_email, `Refunded: ${order.listing_name}`,
      `<p><b>Your ${usd(total)} payment for ${esc(order.listing_name)} has been refunded.</b></p>
       <p>It goes back to your original payment method and usually shows up within 5 to 10 business days.</p>`),
    send(sellerEmail, `Order refunded: ${order.listing_name}`,
      `<p>The order for <b>${esc(order.listing_name)}</b> was refunded to the buyer, so there's no payout for it. If you haven't shipped it, please don't.</p>
       <p>Still have the item? You can list it again any time.</p>`),
  ]);
}

async function shipReminder(order) {
  const sellerEmail = await emailFor(order.seller_id);
  await send(sellerEmail, `Reminder: ship ${order.listing_name}`,
    `<p><b>Your buyer is waiting on ${esc(order.listing_name)}.</b> It sold 3 days ago and isn't marked shipped yet.</p>
     <p>If it's on its way, add the carrier and tracking number in My Orders. That's what starts your payout. If something's come up, reply to this email so we can sort it out with the buyer.</p>
     ${shippingBlock(order.shipping)}${button('Add tracking')}`);
}

async function notShippedAlert(order) {
  const sellerEmail = await emailFor(order.seller_id);
  await send(ADMIN, `Not shipped after 6 days: ${order.listing_name} (order ${order.id})`,
    `<p><b>The seller still hasn't marked this order shipped.</b> They were reminded at 3 days.</p>
     <p>Order: ${esc(order.id)}<br>Buyer: ${esc(order.buyer_email)}<br>Seller: ${esc(sellerEmail)}</p>
     <p>Contact the seller. If they can't ship, refund the buyer in Stripe (payment ${esc(order.stripe_payment_intent_id)}).</p>`);
}

module.exports = { payoutSetupNeeded, orderPickedUp, pickupReminder, notPickedUpAlert, payoutFailed, lossAlert, orderRefunded, shipReminder, notShippedAlert, newMessage, messageReported, filterAbuse, orderPaid, orderShipped, orderDelivered, shipmentAlert, orderReleased, orderProblem, labelFailed };
