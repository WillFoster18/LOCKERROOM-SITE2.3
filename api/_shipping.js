/*
  Live carrier shipping through Shippo (https://goshippo.com).

  - quoteForListing(): cheapest tracked rate from the seller's ship-from
    address to the buyer's postal code, converted to USD for checkout.
  - buyLabel(): after payment, buys the label to the buyer's real address
    (same carrier service when possible) and returns the label + tracking.

  SHIPPO_API_KEY lives only on the server. Test tokens (shippo_test_...) return
  real rates but free, non-shippable labels.
*/

const { supabaseAdmin } = require('./_lib');

const SHIPPO = 'https://api.goshippo.com';
const PACKING_BUFFER = 1.05;     // 5% on top of the carrier rate (fuel/FX drift)
const FALLBACK_CAD_TO_USD = 0.72;

// Typical boxed sizes (cm / kg). Sellers can adjust on the Sell form.
const PARCEL_PRESETS = {
  Skis:       { length: 190, width: 30, height: 15, weight: 7 },
  Boots:      { length: 45,  width: 38, height: 30, weight: 6 },
  'Race Suit':{ length: 40,  width: 30, height: 10, weight: 1 },
  Poles:      { length: 140, width: 15, height: 10, weight: 2 },
  Protection: { length: 60,  width: 40, height: 20, weight: 3 },
};

function enabled() { return !!process.env.SHIPPO_API_KEY; }

async function shippo(path, body) {
  const res = await fetch(`${SHIPPO}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: {
      Authorization: `ShippoToken ${process.env.SHIPPO_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = typeof data === 'object' ? JSON.stringify(data).slice(0, 400) : String(data);
    throw new Error(`Shippo ${path} ${res.status}: ${msg}`);
  }
  return data;
}

function cleanParcel(p) {
  const n = (v, min, max) => Math.min(max, Math.max(min, Number(v) || 0));
  return {
    length: String(n(p.length, 5, 250)),
    width: String(n(p.width, 5, 150)),
    height: String(n(p.height, 2, 150)),
    distance_unit: 'cm',
    weight: String(n(p.weight, 0.1, 30)),
    mass_unit: 'kg',
  };
}

// For prices, only the city, province/state and postal code matter. The rest are
// placeholders: sellers aren't asked for a street or phone when they list.
function quoteFromAddress(a) {
  return { name: 'LockerRoom Seller', street1: '1 Main St', city: a.city, state: a.state, zip: a.zip, country: a.country };
}

function fromAddress(a, email) {
  return {
    name: a.name, street1: a.street1, street2: a.street2 || undefined,
    city: a.city, state: a.state, zip: a.zip, country: a.country,
    phone: a.phone, email: email || undefined,
  };
}

// Rates need only enough of the destination to price it. Shippo/carriers
// accept a postal code + country; city/state help, but aren't required here.
// The first letter of a Canadian postal code always identifies the province.
const CA_PROVINCE_BY_LETTER = {
  A: 'NL', B: 'NS', C: 'PE', E: 'NB', G: 'QC', H: 'QC', J: 'QC',
  K: 'ON', L: 'ON', M: 'ON', N: 'ON', P: 'ON', R: 'MB', S: 'SK',
  T: 'AB', V: 'BC', X: 'NT', Y: 'YT',
};

async function quoteToAddress(country, postal) {
  const place = await lookupPlace(country, postal) || {};
  if (country === 'CA') {
    const prov = CA_PROVINCE_BY_LETTER[postal[0]];
    if (place.state !== prov) place.city = ''; // lookup disagreed: don't trust its city either
    place.state = prov || '';
  }
  return {
    name: 'Buyer', zip: postal, country,
    street1: '1 Main St', // placeholder: only the postal code, city and province/state affect the price
    city: place?.city || '', state: place?.state || '',
  };
}

// City + province/state for a postal/ZIP code. UPS needs them for cross-border quotes.
async function lookupPlace(country, postal) {
  const key = country === 'CA' ? postal.slice(0, 3) : postal.slice(0, 5);
  try {
    const r = await fetch(`https://api.zippopotam.us/${country.toLowerCase()}/${encodeURIComponent(key)}`);
    if (!r.ok) return null;
    const j = await r.json();
    const p = j?.places?.[0];
    if (!p) return null;
    // Canadian entries look like "Toronto (Harbourfront / CN Tower / ...)": keep the city.
    const city = String(p['place name'] || '').split(' (')[0].split(' Central')[0].trim().slice(0, 60);
    return { city, state: p['state abbreviation'] };
  } catch (e) {
    console.error('Postal lookup failed', e.message);
    return null;
  }
}

function normalizePostal(country, postal) {
  const p = String(postal || '').toUpperCase().replace(/\s+/g, '');
  if (country === 'CA' && /^[A-Z]\d[A-Z]\d[A-Z]\d$/.test(p)) return `${p.slice(0,3)} ${p.slice(3)}`;
  if (country === 'US' && /^\d{5}(-?\d{4})?$/.test(p)) return p.slice(0, 5);
  return null;
}

let fxCache = null;
async function cadToUsd() {
  if (fxCache && Date.now() - fxCache.at < 6 * 3600 * 1000) return fxCache.rate;
  try {
    const r = await fetch('https://api.frankfurter.app/latest?from=CAD&to=USD');
    const j = await r.json();
    const rate = Number(j?.rates?.USD);
    if (rate > 0.5 && rate < 1.2) { fxCache = { rate, at: Date.now() }; return rate; }
  } catch (e) { console.error('FX lookup failed', e.message); }
  return FALLBACK_CAD_TO_USD;
}

async function toUsd(amount, currency) {
  const a = Number(amount);
  if (String(currency).toUpperCase() === 'USD') return a;
  if (String(currency).toUpperCase() === 'CAD') return a * (await cadToUsd());
  throw new Error(`Unsupported rate currency ${currency}`);
}

function customsFor(listing, sellerAddr, priceUsd) {
  const parcel = listing.parcel || {};
  return {
    contents_type: 'MERCHANDISE',
    non_delivery_option: 'RETURN',
    certify: true,
    certify_signer: sellerAddr.name,
    incoterm: 'DDU',
    items: [{
      description: `Used ski racing equipment: ${String(listing.name).slice(0, 40)}`,
      quantity: 1,
      net_weight: String(Number(parcel.weight) || 1),
      mass_unit: 'kg',
      value_amount: String(Math.max(1, Math.round(Number(listing.price)))),
      value_currency: 'USD',
      origin_country: sellerAddr.country,
    }],
  };
}

// Prefer tracked, non-freight services; take the cheapest in USD.
async function pickRate(rates, preferToken) {
  const usable = (rates || []).filter(r => r && r.amount && r.servicelevel);
  if (!usable.length) return null;
  if (preferToken) {
    const same = usable.find(r => r.servicelevel.token === preferToken);
    if (same) return same;
  }
  let best = null, bestUsd = Infinity;
  for (const r of usable) {
    const usd = await toUsd(r.amount, r.currency);
    if (usd < bestUsd) { best = r; bestUsd = usd; }
  }
  return best;
}

async function getSellerAddress(sellerId) {
  const { data } = await supabaseAdmin.from('seller_ship_from').select('*').eq('user_id', sellerId).maybeSingle();
  return data;
}

/** Returns { usd, carrier, service, token, days, currency, amount } or throws with a buyer-friendly message. */
async function quoteForListing(listing, country, postal) {
  if (!enabled()) throw Object.assign(new Error('Live shipping is not available right now.'), { userFacing: true });
  if (!listing.parcel) throw Object.assign(new Error('This listing uses a fixed shipping price.'), { userFacing: true });
  if (!Array.isArray(listing.ships_to) || !listing.ships_to.includes(country)) {
    throw Object.assign(new Error(`This seller doesn't ship to ${country === 'CA' ? 'Canada' : 'the United States'}.`), { userFacing: true });
  }
  const zip = normalizePostal(country, postal);
  if (!zip) throw Object.assign(new Error(country === 'CA' ? 'Enter a valid postal code, like M4V 1C4.' : 'Enter a valid ZIP code, like 13617.'), { userFacing: true });

  const seller = await getSellerAddress(listing.seller_id);
  if (!seller) throw Object.assign(new Error("The seller hasn't added a ship-from address yet."), { userFacing: true });

  const crossBorder = seller.country !== country;
  const shipment = await shippo('/shipments/', {
    address_from: quoteFromAddress(seller),
    address_to: await quoteToAddress(country, zip),
    parcels: [cleanParcel(listing.parcel)],
    customs_declaration: crossBorder ? customsFor(listing, { ...seller, name: 'LockerRoom Seller' }, listing.price) : undefined,
    async: false,
  });
  const rate = await pickRate(shipment.rates);
  if (!rate) {
    const msgs = (shipment.messages || []).filter(m => !/doesn't support one or more shipment options|restricted from using this carrier/i.test(m.text || ''));
    console.error('No Shippo rates', JSON.stringify(msgs).slice(0, 3000));
    const tooBig = (shipment.messages || []).some(m => /No services are appropriate|parcel criteria|dimension|size/i.test(m.text || ''));
    const cross = seller.country !== country;
    throw Object.assign(new Error(
      cross && tooBig
        ? `This item is too large to ship to ${country === 'US' ? 'the US' : 'Canada'} through our carriers yet. Email support@shoplockerroom.com and we'll help arrange shipping.`
        : "We couldn't get a shipping price to that address. Check the postal code and try again."
    ), { userFacing: true });
  }
  const usd = Math.ceil((await toUsd(rate.amount, rate.currency)) * PACKING_BUFFER);
  return {
    usd,
    carrier: rate.provider,
    service: rate.servicelevel.name,
    token: rate.servicelevel.token,
    days: rate.estimated_days || null,
    amount: rate.amount,
    currency: rate.currency,
    zip,
    country,
    parcel: listing.parcel,
  };
}

/** Buy the label after payment. Returns { labelUrl, trackingNumber, carrier, transactionId }. */
async function buyLabel(order, listing, buyerEmail) {
  const seller = await getSellerAddress(order.seller_id);
  if (!seller || !seller.street1 || !seller.phone) throw new Error('Seller has no full ship-from address.');
  const s = order.shipping || {};
  const a = s.address || {};
  const country = a.country;
  const to = {
    name: s.name || 'Buyer', street1: a.line1, street2: a.line2 || undefined,
    city: a.city, state: a.state, zip: a.postal_code, country,
    phone: s.phone || undefined, email: buyerEmail || undefined,
  };
  const crossBorder = seller.country !== country;
  const shipment = await shippo('/shipments/', {
    address_from: fromAddress(seller),
    address_to: to,
    parcels: [cleanParcel(listing.parcel)],
    customs_declaration: crossBorder ? customsFor(listing, seller, order.amount) : undefined,
    async: false,
  });
  const rate = await pickRate(shipment.rates, order.ship_quote?.token);
  if (!rate) throw new Error(`No rates for label: ${JSON.stringify(shipment.messages || []).slice(0, 300)}`);
  const tx = await shippo('/transactions/', { rate: rate.object_id, label_file_type: 'PDF', async: false });
  if (tx.status !== 'SUCCESS') throw new Error(`Label purchase failed: ${JSON.stringify(tx.messages || []).slice(0, 300)}`);
  return {
    labelUrl: tx.label_url,
    trackingNumber: tx.tracking_number,
    carrier: rate.provider,
    transactionId: tx.object_id,
  };
}

// Carriers sellers can pick. Tokens are Shippo's. "other" can't be verified,
// so those orders need the buyer to confirm (or LockerRoom to check by hand).
const CARRIERS = {
  canada_post: 'Canada Post', ups: 'UPS', fedex: 'FedEx', purolator: 'Purolator',
  usps: 'USPS', dhl_express: 'DHL Express', other: 'Other carrier',
};
function isTestKey() { return String(process.env.SHIPPO_API_KEY || '').startsWith('shippo_test_'); }
function carrierAllowed(c) { return Object.prototype.hasOwnProperty.call(CARRIERS, c) || (c === 'shippo' && isTestKey()); }

/** Ask the carrier (via Shippo) where a parcel is. Returns { status, detail, date } or null. */
async function trackShipment(carrier, trackingNumber) {
  if (!enabled() || !carrier || carrier === 'other' || !trackingNumber) return null;
  const res = await fetch(`${SHIPPO}/tracks/${encodeURIComponent(carrier)}/${encodeURIComponent(trackingNumber)}`, {
    headers: { Authorization: `ShippoToken ${process.env.SHIPPO_API_KEY}` },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.warn('Tracking lookup failed', carrier, res.status, JSON.stringify(data).slice(0, 300));
    return { status: 'UNKNOWN', detail: 'Tracking number not recognized yet', date: null };
  }
  const t = data.tracking_status || {};
  return {
    status: String(t.status || 'UNKNOWN').toUpperCase(),
    detail: String(t.status_details || '').slice(0, 300),
    date: t.status_date || null,
  };
}

module.exports = { enabled, quoteForListing, buyLabel, normalizePostal, PARCEL_PRESETS, CARRIERS, carrierAllowed, trackShipment };
