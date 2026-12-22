/*
  In-app messaging between buyers and sellers.

  GET  /api/messages                          → { conversations: [...], unread }
  GET  /api/messages?conversationId=...       → { conversation, messages } (marks it read)
  POST /api/messages  body: { action, ... }
       'start'      { listingId, body }       buyer opens (or reuses) a thread about a listing
       'startOrder' { orderId }                buyer or seller opens the thread for an order (no message)
       'send'       { conversationId, body }
       'report'     { conversationId, reason }
       'block'      { conversationId }
       'offer'        { listingId, amount, body? }  buyer offers a price
       'offerCounter' { offerId, amount }           whoever received an offer names another price
       'offerAccept'  { offerId }                   buyer can then pay that price for 48 hours
       'offerDecline' { offerId }
       'confirmAge'                            records the user's 18+ confirmation

  Every message passes the contact-info filter (js/contact-filter.js) here on the
  server; the browser runs the same check only for instant feedback.
*/

const { supabaseAdmin, requireUser } = require('./_lib');
const { checkMessage } = require('../js/contact-filter.js');
const emails = require('./_email');

const MAX_MESSAGES_PER_HOUR = 40;
const MAX_NEW_THREADS_PER_DAY = 15;
const FILTER_ALERT_AT = 3;               // blocked attempts in 24h before LockerRoom is emailed
const OFFER_HOURS = 48;                  // to answer an offer, and then to buy at the agreed price
const MIN_OFFER_SHARE = 0.5;             // offers below half the asking price are refused
const MAX_OFFERS_PER_LISTING = 6;        // per buyer, counters included
const EMAIL_QUIET_MINUTES = 30;          // at most one "new message" email per thread per half hour, unless they've read it since

const CONV_FIELDS = 'id, listing_id, listing_name, buyer_id, seller_id, created_at, last_message_at, last_message_preview, last_sender_id, buyer_last_read_at, seller_last_read_at, buyer_notified_at, seller_notified_at';

class HttpError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}

const role = (conv, userId) => (conv.buyer_id === userId ? 'buyer' : conv.seller_id === userId ? 'seller' : null);
const otherId = (conv, userId) => (conv.buyer_id === userId ? conv.seller_id : conv.buyer_id);

async function getConversation(id, userId) {
  if (!id) throw new HttpError(400, 'Missing conversation.');
  const { data } = await supabaseAdmin.from('conversations').select(CONV_FIELDS).eq('id', id).maybeSingle();
  if (!data || !role(data, userId)) throw new HttpError(404, 'Conversation not found.');
  return data;
}

async function displayNames(ids) {
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return {};
  const { data } = await supabaseAdmin.from('profiles').select('id, username, club').in('id', unique);
  const out = {};
  // Usernames only: real names are never shown to other users.
  (data || []).forEach(p => { if (p.username) out[p.id] = '@' + p.username + (p.club ? ` · ${p.club}` : ''); });
  return out;
}

async function isBlocked(a, b) {
  const { data } = await supabaseAdmin.from('user_blocks').select('blocker_id')
    .or(`and(blocker_id.eq.${a},blocked_id.eq.${b}),and(blocker_id.eq.${b},blocked_id.eq.${a})`).limit(1);
  return !!(data && data.length);
}

async function requireAdult(user) {
  if (user.user_metadata && user.user_metadata.age_confirmed) return;
  const { data } = await supabaseAdmin.from('profiles').select('age_confirmed_at').eq('id', user.id).maybeSingle();
  if (data && data.age_confirmed_at) return;
  throw new HttpError(403, 'Please confirm you are 18 or older to use messages.', 'age');
}

async function requireUsername(userId) {
  const { data } = await supabaseAdmin.from('profiles').select('username').eq('id', userId).maybeSingle();
  if (!data || !data.username) throw new HttpError(403, 'Choose a username before sending messages.', 'username');
}

async function rateLimit(userId) {
  const since = new Date(Date.now() - 3600e3).toISOString();
  const { count } = await supabaseAdmin.from('messages').select('id', { count: 'exact', head: true })
    .eq('sender_id', userId).gte('created_at', since);
  if ((count || 0) >= MAX_MESSAGES_PER_HOUR) throw new HttpError(429, "You're sending messages very quickly. Take a short break and try again.");
}

// A paid pickup order between these two people: they need to agree where to meet.
async function pickupOrder(conv) {
  if (!conv || !conv.listing_id) return null;
  const { data } = await supabaseAdmin.from('orders').select('id, pickup_code').eq('listing_id', conv.listing_id)
    .eq('buyer_id', conv.buyer_id).eq('fulfillment', 'pickup').in('status', ['paid', 'problem']).limit(1);
  return (data && data[0]) || null;
}

async function filterOrThrow(userId, conversationId, body, opts) {
  const result = checkMessage(body, opts);
  if (result.ok) return String(body).trim();
  if (!['empty', 'length'].includes(result.category)) {
    await supabaseAdmin.from('message_filter_hits').insert({ sender_id: userId, conversation_id: conversationId || null, category: result.category });
    const since = new Date(Date.now() - 24 * 3600e3).toISOString();
    const { count } = await supabaseAdmin.from('message_filter_hits').select('id', { count: 'exact', head: true })
      .eq('sender_id', userId).gte('created_at', since);
    if (count === FILTER_ALERT_AT) await emails.filterAbuse(userId, count);
  }
  throw new HttpError(422, result.message, 'blocked_content');
}

async function postMessage(user, conv, body, { offerId = null, emailKind = null } = {}) {
  const now = new Date().toISOString();
  const { data: msg, error } = await supabaseAdmin.from('messages')
    .insert({ conversation_id: conv.id, sender_id: user.id, body, offer_id: offerId }).select('id, sender_id, body, created_at').single();
  if (error) throw error;

  const mine = role(conv, user.id);
  const theirs = mine === 'buyer' ? 'seller' : 'buyer';
  const update = {
    last_message_at: now,
    last_message_preview: body.slice(0, 140),
    last_sender_id: user.id,
    [`${mine}_last_read_at`]: now,
  };

  // Email the other person, without flooding them during a quick back-and-forth.
  const lastRead = conv[`${theirs}_last_read_at`];
  const lastEmailed = conv[`${theirs}_notified_at`];
  const quiet = lastEmailed && Date.now() - Date.parse(lastEmailed) < EMAIL_QUIET_MINUTES * 60e3;
  const readSinceEmail = lastEmailed && lastRead && Date.parse(lastRead) > Date.parse(lastEmailed);
  const names = await displayNames([user.id]);
  const fromName = names[user.id] || (mine === 'buyer' ? 'A buyer' : 'The seller');
  const who = fromName.split(' · ')[0];
  await emails.tell(otherId(conv, user.id),
    emailKind === 'offer' ? `${who} ${body.split('\n')[0].replace(/^O/, 'o').replace(/^C/, 'c')}` : emailKind ? `${who} ${emailKind} your offer` : `New message from ${who}`,
    emailKind ? conv.listing_name : `${conv.listing_name}: ${body}`, `/?view=messages&c=${conv.id}`, `${emailKind ? 'offer' : 'chat'}:${conv.id}`);
  if (emailKind || !lastEmailed || !quiet || readSinceEmail) { // offers have a deadline, so always email
    update[`${theirs}_notified_at`] = now;
    await emails.newMessage(otherId(conv, user.id), { fromName, listingName: conv.listing_name, preview: body.slice(0, 280), conversationId: conv.id, kind: emailKind, listingId: conv.listing_id });
  }
  await supabaseAdmin.from('conversations').update(update).eq('id', conv.id);
  return msg;
}

// ---------------- Offers ----------------
const usd = (n) => `$${Number(n).toFixed(Number(n) % 1 ? 2 : 0)}`;
const live = (o) => Date.parse(o.expires_at) > Date.now();
const offerStatus = (o) => (['pending', 'accepted'].includes(o.status) && !live(o) ? 'expired' : o.status);

function offerAmount(raw, listing) {
  const amount = Math.round(Number(raw) * 100) / 100;
  const price = Number(listing.price);
  if (!(amount >= 1)) throw new HttpError(400, 'Enter an offer in US dollars.');
  if (amount >= price) throw new HttpError(400, `Offers need to be below the ${usd(price)} asking price.`);
  if (amount < price * MIN_OFFER_SHARE) throw new HttpError(400, `The lowest offer for this item is ${usd(Math.ceil(price * MIN_OFFER_SHARE))}.`);
  return amount;
}

async function activeListing(id) {
  const { data } = await supabaseAdmin.from('listings').select('id, name, price, seller_id, status').eq('id', id).maybeSingle();
  if (!data || data.status !== 'active') throw new HttpError(404, 'This item is no longer available.');
  return data;
}

async function createOffer(user, conv, listing, amount, note) {
  const madeBy = role(conv, user.id);
  const { count } = await supabaseAdmin.from('offers').select('id', { count: 'exact', head: true }).eq('conversation_id', conv.id);
  if ((count || 0) >= MAX_OFFERS_PER_LISTING) throw new HttpError(429, "You've both made a lot of offers on this one. Try working it out in messages.");
  // One live offer at a time: a new one replaces whatever was waiting.
  await supabaseAdmin.from('offers').update({ status: 'replaced', responded_at: new Date().toISOString() }).eq('conversation_id', conv.id).eq('status', 'pending');
  const { data: offer, error } = await supabaseAdmin.from('offers').insert({
    conversation_id: conv.id, listing_id: listing.id, buyer_id: conv.buyer_id, seller_id: conv.seller_id,
    made_by: madeBy, amount, status: 'pending', expires_at: new Date(Date.now() + OFFER_HOURS * 3600e3).toISOString(),
  }).select('*').single();
  if (error && error.code === '23505') throw new HttpError(409, 'An offer was just made. Refresh to see it.');
  if (error) throw error;
  await postMessage(user, conv, `${madeBy === 'buyer' ? 'Offered' : 'Countered with'} ${usd(amount)}${note ? `\n${note}` : ''}`, { offerId: offer.id, emailKind: 'offer' });
  return offer;
}

// Loads an offer this person can answer: it's still open and the other side made it.
async function offerToAnswer(user, offerId) {
  const { data: offer } = await supabaseAdmin.from('offers').select('*').eq('id', offerId).maybeSingle();
  if (!offer || ![offer.buyer_id, offer.seller_id].includes(user.id)) throw new HttpError(404, 'Offer not found.');
  const me = offer.buyer_id === user.id ? 'buyer' : 'seller';
  if (offer.made_by === me) throw new HttpError(400, "That's your own offer. Wait for their answer.");
  if (offer.status !== 'pending') throw new HttpError(400, 'This offer has already been answered.');
  if (!live(offer)) throw new HttpError(400, 'This offer has expired.');
  const conv = await getConversation(offer.conversation_id, user.id);
  if (await isBlocked(conv.buyer_id, conv.seller_id)) throw new HttpError(403, 'Messages in this conversation are turned off.');
  return { offer, conv };
}

// Prices this buyer can pay right now, by listing.
async function acceptedOffers(userId) {
  const { data } = await supabaseAdmin.from('offers').select('id, listing_id, amount, expires_at')
    .eq('buyer_id', userId).eq('status', 'accepted').gt('expires_at', new Date().toISOString());
  return (data || []).map(o => ({ listingId: o.listing_id, amount: Number(o.amount), until: o.expires_at }));
}

async function listConversations(userId) {
  const { data } = await supabaseAdmin.from('conversations').select(CONV_FIELDS)
    .or(`buyer_id.eq.${userId},seller_id.eq.${userId}`)
    .order('last_message_at', { ascending: false }).limit(100);
  const convs = (data || []).filter(c => c.last_sender_id); // hide threads with no messages yet
  const names = await displayNames(convs.map(c => otherId(c, userId)));
  let unread = 0;
  const out = convs.map(c => {
    const r = role(c, userId);
    const readAt = c[`${r}_last_read_at`];
    const isUnread = c.last_sender_id !== userId && (!readAt || Date.parse(c.last_message_at) > Date.parse(readAt));
    if (isUnread) unread++;
    return {
      id: c.id, listingId: c.listing_id, listingName: c.listing_name, role: r,
      otherName: names[otherId(c, userId)] || (r === 'buyer' ? 'Seller' : 'Buyer'),
      lastMessageAt: c.last_message_at, preview: c.last_message_preview, lastFromMe: c.last_sender_id === userId, unread: isUnread,
    };
  });
  return { conversations: out, unread, offers: await acceptedOffers(userId) };
}

async function openConversation(userId, id) {
  const conv = await getConversation(id, userId);
  const { data: messages } = await supabaseAdmin.from('messages').select('id, sender_id, body, created_at, offer_id')
    .eq('conversation_id', id).order('created_at', { ascending: true }).limit(500);
  const r = role(conv, userId);
  await supabaseAdmin.from('conversations').update({ [`${r}_last_read_at`]: new Date().toISOString() }).eq('id', id);
  await supabaseAdmin.from('notifications').update({ read_at: new Date().toISOString() })
    .eq('user_id', userId).in('dedupe_key', [`chat:${id}`, `offer:${id}`]).is('read_at', null);
  const { data: offerRows } = await supabaseAdmin.from('offers').select('*').eq('conversation_id', id);
  const offers = {};
  (offerRows || []).forEach(o => { offers[o.id] = { id: o.id, amount: Number(o.amount), status: offerStatus(o), mine: o.made_by === r, until: o.expires_at }; });
  const names = await displayNames([otherId(conv, userId)]);
  const blocked = await isBlocked(conv.buyer_id, conv.seller_id);
  const { data: order } = conv.listing_id
    ? await supabaseAdmin.from('orders').select('id, status').eq('listing_id', conv.listing_id).eq('buyer_id', conv.buyer_id)
        .in('status', ['paid', 'shipped', 'releasing', 'released', 'problem', 'refunded']).limit(1).maybeSingle()
    : { data: null };
  return {
    conversation: {
      id: conv.id, listingId: conv.listing_id, listingName: conv.listing_name, role: r,
      otherName: names[otherId(conv, userId)] || (r === 'buyer' ? 'Seller' : 'Buyer'),
      blocked, orderStatus: order ? order.status : null, allowMeeting: !!(await pickupOrder(conv)),
    },
    messages: (messages || []).map(m => ({ id: m.id, mine: m.sender_id === userId, body: m.body, createdAt: m.created_at, offer: offers[m.offer_id] || null })),
  };
}

async function findOrCreate(listingId, listingName, buyerId, sellerId) {
  const { data: existing } = await supabaseAdmin.from('conversations').select(CONV_FIELDS)
    .eq('listing_id', listingId).eq('buyer_id', buyerId).maybeSingle();
  if (existing) return { conv: existing, created: false };
  const { data, error } = await supabaseAdmin.from('conversations')
    .insert({ listing_id: listingId, listing_name: listingName || '', buyer_id: buyerId, seller_id: sellerId })
    .select(CONV_FIELDS).single();
  if (error && error.code === '23505') { // created at the same moment by another request
    const { data: again } = await supabaseAdmin.from('conversations').select(CONV_FIELDS)
      .eq('listing_id', listingId).eq('buyer_id', buyerId).single();
    return { conv: again, created: false };
  }
  if (error) throw error;
  return { conv: data, created: true };
}

module.exports = async (req, res) => {
  try {
    const user = await requireUser(req);
    if (!user) return res.status(401).json({ error: 'Sign in to use messages.' });

    if (req.method === 'GET') {
      const id = req.query && req.query.conversationId;
      if (id) return res.status(200).json(await openConversation(user.id, id));
      return res.status(200).json(await listConversations(user.id));
    }
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });

    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const { action } = body;

    if (action === 'confirmAge') {
      await supabaseAdmin.from('profiles').upsert({ id: user.id, age_confirmed_at: new Date().toISOString() }, { onConflict: 'id' });
      return res.status(200).json({ ok: true });
    }

    if (action === 'start') {
      await requireAdult(user);
      await requireUsername(user.id);
      const { data: listing } = await supabaseAdmin.from('listings').select('id, name, seller_id, status').eq('id', body.listingId).maybeSingle();
      if (!listing || listing.status !== 'active') throw new HttpError(404, 'This listing is no longer available.');
      if (listing.seller_id === user.id) throw new HttpError(400, "That's your own listing.");
      if (await isBlocked(user.id, listing.seller_id)) throw new HttpError(403, "You can't message this seller.");
      await rateLimit(user.id);
      const clean = await filterOrThrow(user.id, null, body.body);
      const { data: existing } = await supabaseAdmin.from('conversations').select('id').eq('listing_id', listing.id).eq('buyer_id', user.id).maybeSingle();
      if (!existing) {
        const since = new Date(Date.now() - 24 * 3600e3).toISOString();
        const { count } = await supabaseAdmin.from('conversations').select('id', { count: 'exact', head: true }).eq('buyer_id', user.id).gte('created_at', since);
        if ((count || 0) >= MAX_NEW_THREADS_PER_DAY) throw new HttpError(429, "You've started a lot of conversations today. Try again tomorrow.");
      }
      const { conv } = await findOrCreate(listing.id, listing.name, user.id, listing.seller_id);
      const message = await postMessage(user, conv, clean);
      return res.status(200).json({ conversationId: conv.id, message: { id: message.id, mine: true, body: message.body, createdAt: message.created_at } });
    }

    if (action === 'offer') {
      await requireAdult(user);
      await requireUsername(user.id);
      const listing = await activeListing(body.listingId);
      if (listing.seller_id === user.id) throw new HttpError(400, "That's your own listing.");
      if (await isBlocked(user.id, listing.seller_id)) throw new HttpError(403, "You can't message this seller.");
      await rateLimit(user.id);
      const amount = offerAmount(body.amount, listing);
      const note = String(body.body || '').trim() ? await filterOrThrow(user.id, null, String(body.body).slice(0, 900)) : '';
      const { conv } = await findOrCreate(listing.id, listing.name, user.id, listing.seller_id);
      await createOffer(user, conv, listing, amount, note);
      return res.status(200).json({ conversationId: conv.id });
    }

    if (action === 'offerCounter') {
      await requireAdult(user);
      await requireUsername(user.id);
      const { offer, conv } = await offerToAnswer(user, body.offerId);
      await rateLimit(user.id);
      const listing = await activeListing(offer.listing_id);
      const amount = offerAmount(body.amount, listing);
      if (amount === Number(offer.amount)) throw new HttpError(400, 'That matches their offer. Accept it instead.');
      await createOffer(user, conv, listing, amount, '');
      return res.status(200).json({ ok: true });
    }

    if (action === 'offerAccept' || action === 'offerDecline') {
      const { offer, conv } = await offerToAnswer(user, body.offerId);
      const accept = action === 'offerAccept';
      if (accept) await activeListing(offer.listing_id);
      const until = new Date(Date.now() + OFFER_HOURS * 3600e3).toISOString();
      const { data: done } = await supabaseAdmin.from('offers')
        .update({ status: accept ? 'accepted' : 'declined', responded_at: new Date().toISOString(), ...(accept ? { expires_at: until } : {}) })
        .eq('id', offer.id).eq('status', 'pending').select('id').maybeSingle();
      if (!done) throw new HttpError(409, 'This offer was just answered. Refresh to see it.');
      if (accept) {
        // An earlier agreed price no longer counts once a new one is agreed.
        await supabaseAdmin.from('offers').update({ status: 'replaced' }).eq('conversation_id', conv.id).eq('status', 'accepted').neq('id', offer.id);
      }
      await postMessage(user, conv, `${accept ? 'Accepted' : 'Declined'} the ${usd(offer.amount)} offer`, { emailKind: accept ? 'accepted' : 'declined' });
      return res.status(200).json({ ok: true, listingId: offer.listing_id });
    }

    if (action === 'startOrder') {
      const { data: order } = await supabaseAdmin.from('orders').select('id, listing_id, listing_name, buyer_id, seller_id, status').eq('id', body.orderId).maybeSingle();
      if (!order || ![order.buyer_id, order.seller_id].includes(user.id) || !order.listing_id) throw new HttpError(404, 'Order not found.');
      const { conv } = await findOrCreate(order.listing_id, order.listing_name, order.buyer_id, order.seller_id);
      return res.status(200).json({ conversationId: conv.id });
    }

    if (action === 'send') {
      await requireAdult(user);
      await requireUsername(user.id);
      const conv = await getConversation(body.conversationId, user.id);
      if (await isBlocked(conv.buyer_id, conv.seller_id)) throw new HttpError(403, "Messages in this conversation are turned off.");
      await rateLimit(user.id);
      const pickup = await pickupOrder(conv);
      if (pickup && pickup.pickup_code && String(body.body || '').replace(/[^0-9]/g, '').includes(pickup.pickup_code)) {
        throw new HttpError(422, "Don't send the pickup code in a message. The buyer gives it in person, after checking the gear.", 'blocked_content');
      }
      const clean = await filterOrThrow(user.id, conv.id, body.body, { allowMeeting: !!pickup });
      const message = await postMessage(user, conv, clean);
      return res.status(200).json({ message: { id: message.id, mine: true, body: message.body, createdAt: message.created_at } });
    }

    if (action === 'report') {
      const conv = await getConversation(body.conversationId, user.id);
      const reason = String(body.reason || '').slice(0, 1000);
      await supabaseAdmin.from('message_reports').insert({ conversation_id: conv.id, reporter_id: user.id, reason });
      await supabaseAdmin.from('conversations').update({ reported_at: new Date().toISOString() }).eq('id', conv.id);
      const { data: transcript } = await supabaseAdmin.from('messages').select('sender_id, body, created_at')
        .eq('conversation_id', conv.id).order('created_at', { ascending: true }).limit(200);
      await emails.messageReported(conv, user.id, reason, transcript || []);
      return res.status(200).json({ ok: true });
    }

    if (action === 'block') {
      const conv = await getConversation(body.conversationId, user.id);
      await supabaseAdmin.from('user_blocks').upsert({ blocker_id: user.id, blocked_id: otherId(conv, user.id) }, { onConflict: 'blocker_id,blocked_id' });
      return res.status(200).json({ ok: true });
    }

    throw new HttpError(400, 'Unknown action.');
  } catch (err) {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, code: err.code });
    console.error('messages error', err);
    return res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
};
