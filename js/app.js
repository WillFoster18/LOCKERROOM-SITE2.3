/* ---------------- Demo data (used until the backend is configured, or as a seed) ---------------- */
const gradients = [
  'linear-gradient(135deg,#1E4FD6,#0A0B0D)',
  'linear-gradient(135deg,#0B2C6B,#1C1F23)',
  'linear-gradient(135deg,#0A0B0D,#28313E)',
  'linear-gradient(135deg,#3E6FE0,#0B2C6B)',
];

const DEMO_LISTINGS = [
  {id:'demo-1', bib:'04', cat:'Skis', name:"Atomic Redster S9 165cm", meta:"GS · FIS Homologated · Bindings incl.", price:520, seller:'K. Landry', location:'Mont-Tremblant, QC', proof:true,
    specs:[['Discipline','Giant Slalom'],['Length','165 cm'],['Radius','30 m'],['Races Used','18'],['Bindings','Included, DIN 6–14']],
    raw:{category:'Skis', discipline:'Giant Slalom', lengthCm:165, racesUsed:18}},
  {id:'demo-2', bib:'11', cat:'Suits', name:"Spyder World Cup Race Suit", meta:"Men's M · Slalom Cut · 2024", price:310, seller:'T. Whitfield', location:'Stowe, VT', proof:true,
    specs:[['Discipline','Slalom'],['Size',"Men's M"],['Chest','98 cm'],['Waist','82 cm'],['Races Used','22']],
    raw:{category:'Race Suit', discipline:'Slalom', chestCm:98, waistCm:82, racesUsed:22}},
  {id:'demo-3', bib:'23', cat:'Boots', name:"Lange RS 130 Race Boots", meta:"26.5 · 97mm Last · Punched", price:390, seller:'A. Boucher', location:'Ottawa, ON', proof:false,
    specs:[['Size','26.5'],['Last Width','97 mm'],['Flex','130'],['Races Used','40'],['Punches','5th metatarsal, both feet']],
    raw:{category:'Boots', bootLength:26.5, flex:130, racesUsed:40}},
  {id:'demo-4', bib:'30', cat:'Skis', name:"Rossignol Hero Athlete FIS GS", meta:"188cm · 30m Radius · Plate incl.", price:610, seller:'M. Cyr', location:'Burlington, VT', proof:true,
    specs:[['Discipline','Giant Slalom'],['Length','188 cm'],['Radius','30 m'],['Races Used','2'],['Plate','World Cup plate included']],
    raw:{category:'Skis', discipline:'Giant Slalom', lengthCm:188, racesUsed:2}},
  {id:'demo-5', bib:'07', cat:'Poles', name:"Swix Composite GS Race Poles", meta:"130cm · Race Bend", price:75, seller:'J. Fortin', location:'Lake Placid, NY', proof:false,
    specs:[['Length','130 cm'],['Discipline','Giant Slalom'],['Races Used','15'],['Baskets','Race baskets included']],
    raw:{category:'Poles', discipline:'Giant Slalom', racesUsed:15}},
  {id:'demo-6', bib:'16', cat:'Boots', name:"Head Raptor WCR 130", meta:"26.0 · 98mm Last", price:340, seller:'S. Nguyen', location:'Killington, VT', proof:true,
    specs:[['Size','26.0'],['Last Width','98 mm'],['Flex','130'],['Races Used','25']],
    raw:{category:'Boots', bootLength:26.0, flex:130, racesUsed:25}},
  {id:'demo-7', bib:'19', cat:'Suits', name:"Rossignol Infinity Speed Suit", meta:"Women's S · Downhill/Super G Cut", price:280, seller:'C. Beaulieu', location:'Whistler, BC', proof:false,
    specs:[['Discipline','Downhill / Super G'],['Size',"Women's S"],['Chest','88 cm'],['Waist','70 cm'],['Races Used','30']],
    raw:{category:'Race Suit', discipline:'Super G', chestCm:88, waistCm:70, racesUsed:30}},
  {id:'demo-8', bib:'02', cat:'Skis', name:"Salomon S/Race Slalom Pro", meta:"160cm · 12.5m Radius", price:475, seller:'D. Roy', location:'Sherbrooke, QC', proof:true,
    specs:[['Discipline','Slalom'],['Length','160 cm'],['Radius','12.5 m'],['Races Used','9'],['Bindings','Included']],
    raw:{category:'Skis', discipline:'Slalom', lengthCm:160, racesUsed:9}},
];

// Sample listings are only shown when running locally without a backend.
let listings = [];
let proofOnly = listings.filter(l => l.proof);

/* ---------------- Session state ---------------- */
let currentUser = null;     // Supabase user, or null if signed out / backend not configured
let currentProfile = null;  // racer profile, from Supabase or localStorage depending on mode
let pendingProofFile = null; // file staged in the sell form before the listing exists yet
let pendingViewAfterInit = null;  // e.g. 'orders' after returning from Stripe
let pendingPayoutsRefresh = false; // Stripe onboarding link expired; make a new one

/* ---------------- Boot sequence ---------------- */
async function init(){
  if (Backend.isConfigured) {
    currentUser = await Backend.getCurrentUser();
    Backend.onAuthChange(async (user) => {
      currentUser = user;
      await loadProfileForContext();
      updateAuthNav();
      rerenderAll();
      onSignedInUserChanged();
    });
  }
  await loadProfileForContext();
  await loadListings();
  updateAuthNav();
  updateProfileBadge();
  rerenderAll();
  if (pendingPayoutsRefresh && currentUser) { startPayoutOnboarding(); return; }
  if (pendingViewAfterInit && currentUser) switchView(pendingViewAfterInit);
}

async function loadListings(){
  if (Backend.isConfigured) {
    const remote = await Backend.fetchListings();
    if (remote && remote.length) {
      listings = remote.map((row, idx) => ({
        id: row.id,
        bib: String(idx + 1).padStart(2, '0'),
        cat: row.category,
        name: row.name,
        meta: row.meta || '',
        price: row.price,
        shipCa: row.ship_ca == null ? null : Number(row.ship_ca),
        shipUs: row.ship_us == null ? null : Number(row.ship_us),
        parcel: row.parcel || null,
        shipsTo: Array.isArray(row.ships_to) ? row.ships_to : [],
        shipFrom: row.ship_from_region || '',
        seller: row.seller_name || 'LockerRoom Seller',
        team: row.seller_team_name || null,
        sellerId: row.seller_id,
        photos: Array.isArray(row.photos) ? row.photos : [],
        location: row.location || '',
        proof: !!row.has_proof_run,
        specs: row.specs || [],
        raw: row.raw || {},
      }));
    } else {
      listings = []; // no real listings yet: show empty states, never fake gear
    }
  } else {
    listings = DEMO_LISTINGS;
  }
  proofOnly = listings.filter(l => l.proof);
}

async function rerenderAll(){
  renderBrowse(document.querySelector('.filter-bar button.active')?.dataset.filter || 'all');
  await renderProofFeed();
  renderHomeProof();
}

/* ---------------- Racer Profile ---------------- */
const LOCAL_PROFILE_KEY = 'lockerroom_racer_profile_v1';

function getLocalProfile(){
  try {
    const raw = localStorage.getItem(LOCAL_PROFILE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch(e) { return null; }
}

function saveLocalProfile(profile){
  localStorage.setItem(LOCAL_PROFILE_KEY, JSON.stringify(profile));
}

async function loadProfileForContext(){
  if (Backend.isConfigured && currentUser) {
    currentProfile = await Backend.getProfile(currentUser.id);
  } else {
    currentProfile = getLocalProfile();
  }
}

function openProfileModal(){
  const existing = currentProfile || {};
  document.getElementById('profile-discipline').value = existing.discipline || 'Giant Slalom';
  document.getElementById('profile-length').value = existing.preferred_length_cm ?? existing.preferredLengthCm ?? '';
  document.getElementById('profile-bootlength').value = existing.boot_length ?? existing.bootLength ?? '';
  document.getElementById('profile-flex').value = existing.desired_flex ?? existing.desiredFlex ?? '';
  document.getElementById('profile-chest').value = existing.chest_cm ?? existing.chestCm ?? '';
  document.getElementById('profile-waist').value = existing.waist_cm ?? existing.waistCm ?? '';
  document.getElementById('profile-modal').classList.add('open');
}

function closeProfileModal(){
  document.getElementById('profile-modal').classList.remove('open');
}

async function submitProfile(event){
  event.preventDefault();
  const discipline = document.getElementById('profile-discipline').value;
  const preferredLengthCm = parseFloat(document.getElementById('profile-length').value) || null;
  const bootLength = parseFloat(document.getElementById('profile-bootlength').value) || null;
  const desiredFlex = parseFloat(document.getElementById('profile-flex').value) || null;
  const chestCm = parseFloat(document.getElementById('profile-chest').value) || null;
  const waistCm = parseFloat(document.getElementById('profile-waist').value) || null;

  try {
    if (Backend.isConfigured && currentUser) {
      await Backend.saveProfile(currentUser.id, {
        discipline,
        preferred_length_cm: preferredLengthCm,
        boot_length: bootLength,
        desired_flex: desiredFlex,
        chest_cm: chestCm,
        waist_cm: waistCm,
      });
      currentProfile = await Backend.getProfile(currentUser.id);
    } else {
      currentProfile = { discipline, preferredLengthCm, bootLength, desiredFlex, chestCm, waistCm };
      saveLocalProfile(currentProfile);
    }
  } catch (err) {
    alert('Could not save your profile: ' + err.message);
    return;
  }

  closeProfileModal();
  rerenderAll();
  updateProfileBadge();
}

function updateProfileBadge(){
  const badge = document.getElementById('profile-nav-label');
  if (!badge) return;
  badge.textContent = currentProfile ? 'Edit Racer Profile' : 'Set Up Racer Profile';
}

/* ---------------- Auth ---------------- */
function openAuthModal(){
  if (!Backend.isConfigured) {
    alert("Sign-in is temporarily unavailable. Please try again later.");
    return;
  }
  if (currentUser) {
    handleSignOut();
    return;
  }
  document.getElementById('auth-modal').classList.add('open');
}

function closeAuthModal(){
  document.getElementById('auth-modal').classList.remove('open');
}

async function handleAuthSubmit(event, mode){
  event.preventDefault();
  const email = document.getElementById('auth-email').value.trim();
  const password = document.getElementById('auth-password').value;
  if (!email || !password) return;

  try {
    if (mode === 'signup') {
      await Backend.signUp(email, password);
      alert('Account created. Check your email if Supabase has email confirmation turned on, then sign in.');
    } else {
      await Backend.signIn(email, password);
      currentUser = await Backend.getCurrentUser();
      await loadProfileForContext();
      updateAuthNav();
      updateProfileBadge();
      rerenderAll();
      onSignedInUserChanged();
      closeAuthModal();
    }
  } catch (err) {
    alert('Authentication error: ' + err.message);
  }
}

async function handleSignOut(){
  await Backend.signOut();
  currentUser = null;
  await loadProfileForContext();
  updateAuthNav();
  updateProfileBadge();
  rerenderAll();
  onSignedInUserChanged();
}

// Never leave one person's orders or payout details on screen for the next
// person who signs in on the same device.
function clearOrdersView(){
  ['payouts-panel', 'purchases-list', 'sales-list'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.innerHTML = '<p class="muted">Loading…</p>';
  });
}
function onSignedInUserChanged(){
  clearOrdersView();
  const ordersActive = document.getElementById('view-orders')?.classList.contains('active');
  if (!ordersActive) return;
  if (currentUser) loadOrdersView(); else switchView('home');
}

function updateAuthNav(){
  const label = document.getElementById('auth-nav-label');
  if (!label) return;
  if (!Backend.isConfigured) { label.textContent = 'Sign In'; return; }
  label.textContent = currentUser ? `Sign Out (${currentUser.email})` : 'Sign In';
  const ordersNav = document.getElementById('orders-nav');
  if (ordersNav) ordersNav.style.display = currentUser ? '' : 'none';
}

/* ---------------- Fit Confidence (live, via FitConfidence engine) ---------------- */
function fitFor(listing){
  if (!currentProfile) return { score: null, breakdown: [], note: 'Set up your racer profile to see a Fit Confidence score.' };
  // Normalize DB-style snake_case profile fields to the engine's camelCase contract.
  const p = currentProfile;
  const normalized = {
    discipline: p.discipline,
    preferredLengthCm: p.preferred_length_cm ?? p.preferredLengthCm,
    bootLength: p.boot_length ?? p.bootLength,
    desiredFlex: p.desired_flex ?? p.desiredFlex,
    chestCm: p.chest_cm ?? p.chestCm,
    waistCm: p.waist_cm ?? p.waistCm,
  };
  return FitConfidence.computeFitConfidence(normalized, listing.raw);
}

function fitChipHtml(listing){
  const fit = fitFor(listing);
  if (fit.score == null) return `<span class="fit-chip" style="color:var(--frost-dark); background:var(--snow-2);">Set profile for Fit Score</span>`;
  return `<span class="fit-chip">${fit.score.toFixed(0)} Fit</span>`;
}

/* ---------------- Render helpers ---------------- */
function grad(i){ return gradients[i % gradients.length]; }

function isSample(l){ return String(l.id).startsWith('demo-'); }

function fmtShip(v){ return v === 0 ? 'free' : `$${Number(v).toFixed(v % 1 ? 2 : 0)}`; }
function shipSummary(l){
  if (l.parcel) {
    const where = l.shipsTo.length === 2 ? 'Canada & US' : l.shipsTo[0] === 'CA' ? 'Canada' : 'US';
    return `+ shipping, calculated to your address${l.shipFrom ? ` · ships from ${l.shipFrom}` : ''} · ${where}`;
  }
  const parts = [];
  if (l.shipCa != null) parts.push(`${fmtShip(l.shipCa)} to Canada`);
  if (l.shipUs != null) parts.push(`${fmtShip(l.shipUs)} to the US`);
  return parts.length ? `+ shipping: ${parts.join(' · ')}` : '';
}
function shipChoiceHtml(l){
  const opts = [['CA','Canada',l.shipCa],['US','United States',l.shipUs]];
  const available = opts.filter(o => o[2] != null);
  const preferred = available.length === 1 ? available[0][0] : null;
  return `<div style="width:100%;"><b style="font-size:14px;">Ship to</b>
    <div class="ship-choice">${opts.map(([code,label,v]) => v == null
      ? `<label class="disabled"><input type="radio" name="ship-to" disabled> ${label} <span style="color:#5b6472;">(not offered)</span></label>`
      : `<label><input type="radio" name="ship-to" value="${code}" data-ship="${v}" ${preferred === code ? 'checked' : ''} onchange="updateBuyTotal(${Number(l.price)})"> ${label} · ${fmtShip(v)} shipping</label>`).join('')}
    </div></div>`;
}
let currentQuote = null; // { listingId, country, postal, usd }

function liveShipHtml(l){
  const opts = [['CA','Canada'],['US','United States']];
  const only = l.shipsTo.length === 1 ? l.shipsTo[0] : null;
  return `<div style="width:100%;"><b style="font-size:14px;">Shipping to</b>
    <div class="ship-choice">${opts.map(([code,label]) => l.shipsTo.includes(code)
      ? `<label><input type="radio" name="ship-to" value="${code}" ${only === code ? 'checked' : ''} onchange="currentQuote=null; updateLiveTotal(${Number(l.price)})"> ${label}</label>`
      : `<label class="disabled"><input type="radio" name="ship-to" disabled> ${label} <span style="color:#5b6472;">(not offered)</span></label>`).join('')}
    </div>
    <div class="quote-row">
      <input type="text" id="ship-postal" placeholder="Postal / ZIP code" autocomplete="postal-code" onkeydown="if(event.key==='Enter'){event.preventDefault(); getShipQuote('${l.id}', ${Number(l.price)});}" oninput="currentQuote=null; updateLiveTotal(${Number(l.price)})">
      <button class="btn btn-ghost" type="button" style="color:var(--navy); border-color:var(--frost);" onclick="getShipQuote('${l.id}', ${Number(l.price)})">Get shipping price</button>
    </div>
    <div id="ship-quote-result" class="quote-result"></div>
  </div>`;
}

async function getShipQuote(listingId, price){
  const sel = document.querySelector('input[name="ship-to"]:checked');
  const postal = (document.getElementById('ship-postal')?.value || '').trim();
  const out = document.getElementById('ship-quote-result');
  if (!sel) { out.textContent = 'Choose Canada or the US first.'; return; }
  if (!postal) { out.textContent = 'Enter your postal or ZIP code.'; return; }
  out.textContent = 'Getting live rates…';
  try {
    const qs = new URLSearchParams({ listingId, country: sel.value, postal });
    const res = await fetch(`/api/shipping-quote?${qs}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Could not get a shipping price.');
    currentQuote = { listingId, country: sel.value, postal, usd: data.usd };
    out.innerHTML = `<b>$${data.usd} shipping</b> to ${esc(data.zip)} · ${esc(data.carrier)} ${esc(data.service)}${data.days ? `, about ${data.days} business day${data.days === 1 ? '' : 's'}` : ''}`;
  } catch (e) {
    currentQuote = null;
    out.textContent = e.message;
  }
  updateLiveTotal(price);
}

function updateLiveTotal(price){
  const btn = document.getElementById('buy-now-btn');
  if (!btn) return;
  btn.textContent = currentQuote ? `Buy Now — $${(price + currentQuote.usd).toFixed((price + currentQuote.usd) % 1 ? 2 : 0)}` : `Buy Now — $${price} + shipping`;
}

function updateBuyTotal(price){
  const sel = document.querySelector('input[name="ship-to"]:checked');
  const btn = document.getElementById('buy-now-btn');
  if (!btn) return;
  const ship = sel ? Number(sel.dataset.ship) : null;
  btn.textContent = ship == null ? `Buy Now — $${price} + shipping` : `Buy Now — $${(price + ship).toFixed((price + ship) % 1 ? 2 : 0)}`;
}

function renderCard(l, i){
  const cover = l.photos && l.photos[0];
  return `<div class="card" onclick="showDetail('${l.id}')">
    <div class="card-img${cover ? ' has-photo' : ''}" style="background:${cover ? `url('${encodeURI(cover)}')` : grad(i)}">
      <span class="bib-tag">BIB ${esc(l.bib)}</span>${isSample(l) ? `<span class="sample-tag">Sample</span>` : ''}${cover ? '' : esc(l.name.split(' ').slice(0,2).join(' '))}
    </div>
    <div class="card-body">
      <div class="cat">${esc(l.cat)}${l.team ? `<span class="team-badge">Verified Team</span>` : ''}</div>
      <h3>${esc(l.name)}</h3>
      <div class="meta">${esc(l.meta)}</div>
      <div class="card-foot">
        <span class="price">$${l.price}</span>
        ${fitChipHtml(l)}
      </div>
      ${shipSummary(l) ? `<div class="card-ship">${shipSummary(l)}</div>` : ''}
      ${l.proof ? `<div class="proof-tag">Proof Run available</div>` : ``}
    </div>
  </div>`;
}

function renderBrowse(filter='all'){
  const el = document.getElementById('browse-grid');
  const items = filter==='all' ? listings : listings.filter(l=>l.cat===filter);
  if (!items.length) {
    const what = filter==='all' ? 'gear' : ({Skis:'skis',Boots:'boots',Suits:'race suits',Poles:'poles or protection'}[filter] || 'gear');
    el.innerHTML = `<div class="empty-state">
      <h3>No ${what} listed yet</h3>
      <p>LockerRoom just launched. Be one of the first racers to list your gear.</p>
      <button class="btn btn-primary" data-view="sell" onclick="switchView('sell')">List Your Gear</button>
    </div>`;
    return;
  }
  el.innerHTML = items.map((l,i)=>renderCard(l,i)).join('');
}

function renderProofCard(l, i){
  return `<div class="proof-card" onclick="showDetail('${l.id}')">
    <div class="proof-video" style="background:${grad(i)}">
      <span class="badge">PROOF RUN</span>
      <div class="play">▶</div>
    </div>
    <div class="proof-caption"><b>${esc(l.seller)}</b><span>on the ${esc(l.name)}</span></div>
  </div>`;
}

/* ---------------- Proof Runs Feed (TikTok-style, shoppable) ---------------- */
async function renderProofFeed(){
  const container = document.getElementById('feed-scroll');
  if (!container) return; // not on this view yet

  let entries = [];

  if (Backend.isConfigured) {
    const allRuns = await Backend.getAllProofRuns();
    if (allRuns && allRuns.length) {
      entries = allRuns
        .map(run => {
          const listing = listings.find(l => String(l.id) === String(run.listing_id));
          return listing ? { videoUrl: run.video_url, listing } : null;
        })
        .filter(Boolean);
    }
  }

  // Local preview only (no backend): show sample Proof Run cards.
  if (!entries.length && !Backend.isConfigured) {
    entries = proofOnly.map((l, i) => ({ videoUrl: null, listing: l, gradIndex: i }));
  }

  if (!entries.length) {
    container.innerHTML = `<div class="feed-slide"><div class="feed-empty">
      <h3>No Proof Runs yet</h3>
      <p>Upload one from the Sell page to be the first in the feed.</p>
    </div></div>`;
    return;
  }

  container.innerHTML = entries.map((e, i) => renderFeedSlide(e, i)).join('');
  setupFeedObserver();
}

function renderFeedSlide(entry, i){
  const l = entry.listing;
  const fit = fitFor(l);
  const media = entry.videoUrl
    ? `<video class="feed-video" src="${entry.videoUrl}" loop muted playsinline></video>`
    : `<div class="feed-fallback" style="background:${grad(entry.gradIndex ?? i)}"></div>`;

  return `<div class="feed-slide" data-listing-id="${l.id}">
    ${media}
    <div class="feed-gradient-overlay"></div>
    ${entry.videoUrl ? `<button class="feed-mute-btn" onclick="toggleFeedMute(this)">🔇</button>` : ''}
    <div class="feed-content">
      <div class="feed-seller">
        <div class="seller-avatar" style="width:30px;height:30px;font-size:12px;">${esc(l.seller.split(' ').map(w=>w[0]).join(''))}</div>
        ${esc(l.seller)}
      </div>
      <div class="feed-listing-name">${esc(l.name)}${isSample(l) ? ' <span class="sample-tag" style="position:static; vertical-align:middle;">Sample</span>' : ''}</div>
      <div class="feed-meta-row">
        <span class="feed-price">$${l.price}</span>
        ${fit.score != null ? `<span class="feed-fit-chip">${fit.score.toFixed(0)} Fit</span>` : ''}
      </div>
      <div class="feed-actions">
        <button class="btn btn-primary" onclick="showDetail('${l.id}')">Shop This Gear</button>
      </div>
    </div>
  </div>`;
}

function toggleFeedMute(btn){
  const video = btn.parentElement.querySelector('video');
  video.muted = !video.muted;
  btn.textContent = video.muted ? '🔇' : '🔊';
}

function setupFeedObserver(){
  const slides = document.querySelectorAll('#feed-scroll .feed-slide');
  const observer = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
      const video = entry.target.querySelector('video');
      if (!video) return;
      if (entry.isIntersecting && entry.intersectionRatio > 0.6) {
        video.play().catch(() => {}); // ignore autoplay rejection, e.g. before any user interaction
      } else {
        video.pause();
      }
    });
  }, { threshold: [0, 0.6, 1] });
  slides.forEach(s => observer.observe(s));
}

function renderHomeProof(){
  const strip = document.getElementById('home-proof-strip');
  strip.innerHTML = proofOnly.length
    ? proofOnly.slice(0,5).map((l,i)=>renderProofCard(l,i)).join('')
    : `<div class="empty-state empty-state-inline"><p>The first Proof Runs will show up here as racers list their gear.</p></div>`;
}

function scoreBarClass(v){ return v < 75 ? 'yellow' : ''; }

async function showDetail(id){
  const l = listings.find(x=>String(x.id)===String(id));
  const i = listings.indexOf(l);
  const fit = fitFor(l);

  const proofBlock = l.proof
    ? `<div class="proof-card" id="detail-proof-card" style="margin-top:16px;">
        <div class="proof-video" style="height:140px; background:${grad(i+1)}" id="detail-proof-video">
          <span class="badge">PROOF RUN</span>
          <div class="play">▶</div>
        </div>
        <div class="proof-caption"><b>${esc(l.seller)}</b><span>racing on this exact ${esc(l.cat.toLowerCase().slice(0,-1))}</span></div>
      </div>`
    : `<div class="score-note" style="margin-top:16px;">No Proof Run uploaded yet for this listing.</div>`;

  const fitCardBlock = fit.score == null
    ? `<div class="score-card" style="padding:20px;">
        <div class="top"><b>Fit Confidence</b><span>No profile yet</span></div>
        <div class="score-note">${fit.note} <button class="btn btn-dark" style="margin-top:10px; padding:9px 16px; font-size:13px;" onclick="openProfileModal()">Set Up Racer Profile</button></div>
      </div>`
    : `<div class="score-card" style="padding:20px;">
        <div class="top"><b>Fit Confidence Breakdown</b><span>Live, from your racer profile</span></div>
        <div class="score-bars">
          ${fit.breakdown.map(b=>`<div class="score-bar-row"><span class="label">${b[0]}</span><div class="score-bar-track"><div class="score-bar-fill ${scoreBarClass(b[1])}" style="width:${b[1]}%"></div></div><span class="pct">${b[1]}%</span></div>`).join('')}
        </div>
        <div class="score-note">${fit.note}</div>
      </div>`;

  document.getElementById('detail-content').innerHTML = `
    <div>
      ${l.photos && l.photos.length
        ? `<div class="detail-media has-photo" id="detail-main-photo" style="background:url('${encodeURI(l.photos[0])}')"><span class="bib-tag">BIB ${esc(l.bib)}</span></div>
           ${l.photos.length > 1 ? `<div class="detail-thumbs">${l.photos.map((u, n) => `<img src="${encodeURI(u)}" alt="Photo ${n + 1}" class="${n === 0 ? 'active' : ''}" onclick="showDetailPhoto(this, '${encodeURI(u)}')">`).join('')}</div>` : ''}`
        : `<div class="detail-media" style="background:${grad(i)}"><span class="bib-tag">BIB ${esc(l.bib)}</span>${esc(l.name)}</div>`}
      ${proofBlock}
    </div>
    <div class="detail-info">
      <div class="cat">${esc(l.cat)}</div>
      <h1>${esc(l.name)}</h1>
      <div class="price-row"><span class="price">$${l.price}</span>${fit.score != null ? `<span class="fit-chip">${fit.score.toFixed(0)} Fit Confidence</span>` : ''}</div>
      <div class="seller-row">
        <div class="seller-avatar">${esc(l.seller.split(' ').map(w=>w[0]).join(''))}</div>
        <div>Sold by <b>${esc(l.seller)}</b>${l.team ? `<span class="team-badge">Verified Team · ${esc(l.team)}</span>` : ''}${l.location ? ' · ' + esc(l.location) : ''}</div>
      </div>
      ${currentUser && l.sellerId === currentUser.id ? `<div class="owner-actions">
        <button class="btn btn-ghost" style="color:var(--navy); border-color:var(--frost);" onclick="editListingPrice('${l.id}')">Change price</button>
        <button class="btn btn-ghost" style="color:#A12020; border-color:#F1B5B5;" onclick="removeMyListing('${l.id}')">Remove listing</button>
      </div>` : ''}
      <ul class="spec-list">
        ${l.specs.map(s=>`<li><span>${esc(s[0])}</span><span>${esc(s[1])}</span></li>`).join('')}
      </ul>
      ${fitCardBlock}
      <div class="detail-actions">
        ${isSample(l)
          ? `<button class="btn btn-primary" disabled style="opacity:0.55; cursor:not-allowed;">Sample listing, not for sale</button>`
          : currentUser && l.sellerId === currentUser.id
          ? `<button class="btn btn-primary" disabled style="opacity:0.55; cursor:not-allowed;">This is your listing</button>`
          : l.parcel
          ? `${liveShipHtml(l)}<button class="btn btn-primary" id="buy-now-btn" onclick="handleBuyNow('${l.id}')">Buy Now — $${l.price} + shipping</button>`
          : (l.shipCa == null && l.shipUs == null)
          ? `<button class="btn btn-primary" disabled style="opacity:0.55; cursor:not-allowed;">Shipping not set up for this listing</button>`
          : `${shipChoiceHtml(l)}<button class="btn btn-primary" id="buy-now-btn" onclick="handleBuyNow('${l.id}')">Buy Now — $${l.price} + shipping</button>`}
        ${!isSample(l) && !(currentUser && l.sellerId === currentUser.id) ? `<p class="legal-agree" style="margin-top:10px; width:100%;">Used gear, sold by an independent seller. By buying, you agree to the <a href="#" data-view="terms" onclick="event.preventDefault(); switchView('terms')">Terms</a> and <a href="#" onclick="event.preventDefault(); switchView('refunds')">Buyer Protection Policy</a>.</p>` : ''}
        <button class="btn btn-ghost" style="color:var(--navy); border-color:var(--frost);" onclick="alert('Messaging sellers is coming soon.')">Message Seller</button>
      </div>
    </div>
  `;

  currentQuote = null;
  if (!l.parcel) updateBuyTotal(Number(l.price));

  // Real, hosted Proof Run videos (once backend is configured) play for real here.
  if (l.proof && Backend.isConfigured) {
    const clips = await Backend.getProofRunsForListing(l.id);
    if (clips.length) {
      const videoEl = document.getElementById('detail-proof-video');
      if (videoEl) {
        videoEl.outerHTML = `<video id="detail-proof-video" src="${clips[0].video_url}" controls style="width:100%; height:220px; background:#000; border-radius:0;"></video>`;
      }
    }
  }

  switchView('detail');
}

/* ---------------- Checkout (Stripe) ---------------- */
async function handleBuyNow(listingId){
  if (!Backend.isConfigured) {
    alert('Checkout is temporarily unavailable. Please try again later.');
    return;
  }
  if (!currentUser) {
    alert('Sign in first to buy something.');
    openAuthModal();
    return;
  }

  const shipSel = document.querySelector('input[name="ship-to"]:checked');
  if (!shipSel) { alert('Choose where the item is shipping to.'); return; }
  const shipTo = shipSel.value;
  const listing = listings.find(x => String(x.id) === String(listingId));
  let postal;
  if (listing && listing.parcel) {
    if (!currentQuote || currentQuote.listingId !== listingId || currentQuote.country !== shipTo) {
      alert('Enter your postal or ZIP code and get the shipping price first.');
      return;
    }
    postal = currentQuote.postal;
  }

  try {
    const token = await Backend.getAccessToken();
    const res = await fetch('/api/create-checkout-session', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`,
      },
      body: JSON.stringify({ listingId, shipTo, postal }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Checkout failed.');
    window.location.href = data.url;
  } catch (err) {
    alert('Could not start checkout: ' + err.message);
  }
}

function checkCheckoutRedirect(){
  const params = new URLSearchParams(window.location.search);
  const checkout = params.get('checkout');
  if (checkout === 'success') {
    alert('Payment complete. Thanks for your order! You can track it under My Orders.');
    pendingViewAfterInit = 'orders';
  } else if (checkout === 'cancel') {
    alert('Checkout was cancelled — no payment was made. The item stays reserved for up to 30 minutes, then goes back on sale.');
  }
  if (params.get('view') === 'orders') pendingViewAfterInit = 'orders';
  const payouts = params.get('payouts');
  if (payouts === 'return') {
    pendingViewAfterInit = 'orders';
  } else if (payouts === 'refresh') {
    pendingPayoutsRefresh = true;
  }
  if (checkout || payouts || params.get('view')) {
    params.delete('checkout');
    params.delete('payouts');
    params.delete('view');
    const newUrl = window.location.pathname + (params.toString() ? '?' + params.toString() : '');
    window.history.replaceState({}, '', newUrl);
  }
}

/* ---------------- Sell form ---------------- */
function onProofRunFileSelected(input){
  const file = input.files && input.files[0];
  if (!file) return;
  if (!file.type.startsWith('video/')) { alert('Please choose a video file for the Proof Run.'); return; }

  pendingProofFile = file;
  const preview = document.getElementById('sell-proof-preview');
  const localUrl = URL.createObjectURL(file);
  preview.innerHTML = `<video src="${localUrl}" controls style="width:100%; max-height:220px; border-radius:8px; margin-top:12px;"></video><p style="font-size:12px; color:var(--frost-dark); margin-top:6px;">Attached — will upload when you submit the listing.</p>`;
}

async function handleListingSubmit(event){
  event.preventDefault();

  if (!Backend.isConfigured) {
    alert('Listing is temporarily unavailable. Please try again later.');
    return;
  }
  if (!currentUser) {
    alert('Sign in first so the listing can be attached to your account.');
    openAuthModal();
    return;
  }

  const payoutStatus = await getPayoutStatus();
  if (!payoutStatus || !payoutStatus.ready) {
    if (confirm('Before you list gear, set up payouts so you can get paid when it sells. It takes a few minutes on Stripe. Set up payouts now?')) {
      switchView('orders');
    }
    return;
  }

  const f = event.target;
  if (!document.getElementById('sell-agree').checked) { alert('Please confirm the checkbox above the Submit button before listing.'); return; }
  const photoFiles = Array.from(document.getElementById('sell-photos-input').files || []).slice(0, 6);
  if (!photoFiles.length) { alert('Add at least one photo. Listings with clear photos sell much faster.'); return; }
  const displayName = f.querySelector('#sell-display-name').value.trim();
  if (displayName.length < 2) { alert('Add the seller name buyers will see (at least 2 characters).'); return; }
  const category = f.querySelector('#sell-category').value;
  const discipline = f.querySelector('#sell-discipline').value;
  const brand = f.querySelector('#sell-brand').value;
  const modelSize = f.querySelector('#sell-model-size').value;
  const condition = f.querySelector('#sell-condition').value;
  const racesUsed = parseInt(f.querySelector('#sell-races-used').value, 10) || 0;
  const price = parseFloat(f.querySelector('#sell-price').value) || 0;
  if (!brand.trim() || !modelSize.trim()) { alert('Add the brand and the model/size so buyers know what it is.'); return; }
  if (!(price >= 1)) { alert('Add an asking price of at least $1.'); return; }
  const shipsTo = [];
  if (f.querySelector('#sell-ships-ca').checked) shipsTo.push('CA');
  if (f.querySelector('#sell-ships-us').checked) shipsTo.push('US');
  if (!shipsTo.length) { alert('Choose at least one country you ship to.'); return; }
  const num = (id) => Number(String(f.querySelector(id).value).replace(',', '.'));
  const parcel = { length: num('#sell-parcel-l'), width: num('#sell-parcel-w'), height: num('#sell-parcel-h'), weight: num('#sell-parcel-kg') };
  if (!(parcel.length > 0 && parcel.width > 0 && parcel.height > 0 && parcel.weight > 0) || parcel.length > 250 || parcel.weight > 30) {
    alert('Enter the boxed size in cm and the weight in kg (max 250 cm long, 30 kg).'); return;
  }
  const v = (id) => f.querySelector(id).value.trim();
  const shipFrom = {
    name: v('#sf-name'), street1: v('#sf-street1'), street2: v('#sf-street2') || null,
    city: v('#sf-city'), state: v('#sf-state').toUpperCase(), zip: v('#sf-zip').toUpperCase(),
    country: f.querySelector('#sf-country').value, phone: v('#sf-phone'),
  };
  if (shipFrom.name.length < 2 || shipFrom.street1.length < 3 || shipFrom.city.length < 2 || shipFrom.state.length < 2 || shipFrom.zip.length < 3 || shipFrom.phone.replace(/\D/g,'').length < 7) {
    alert('Add your full ship-from address and phone number. It stays private and is only used for shipping rates and your labels.'); return;
  }

  const listing = {
    seller_name: displayName, // the database replaces this with the name saved on the seller's profile
    category,
    name: `${brand} ${modelSize}`.trim(),
    meta: `${discipline} · ${condition}`,
    price,
    parcel,
    ships_to: shipsTo,
    ship_from_region: `${shipFrom.city}, ${shipFrom.state}`,
    location: '',
    specs: [
      ['Discipline', discipline],
      ['Condition', condition],
      ['Races Used', String(racesUsed)],
    ],
    raw: { category, discipline, racesUsed },
  };

  const submitBtn = document.getElementById('sell-submit');
  if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = 'Publishing…'; }
  try {
    await Backend.saveProfile(currentUser.id, { display_name: displayName });
    await Backend.saveShipFrom(currentUser.id, shipFrom);
    const created = await Backend.createListing(currentUser.id, listing);
    await Backend.uploadListingPhotos(currentUser.id, created.id, photoFiles);
    if (pendingProofFile) {
      await Backend.uploadProofRun(currentUser.id, created.id, pendingProofFile);
      pendingProofFile = null;
    }
    await loadListings();
    rerenderAll();
    alert('Listing published.');
    f.reset();
    document.getElementById('sell-proof-preview').innerHTML = '';
    document.getElementById('sell-photos-preview').innerHTML = '';
    switchView('browse');
  } catch (err) {
    alert('Could not publish listing: ' + err.message);
  } finally {
    if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = 'Submit Listing'; }
  }
}

function onListingPhotosSelected(input){
  const files = Array.from(input.files || []);
  if (files.length > 6) alert('Only the first 6 photos will be used.');
  const row = document.getElementById('sell-photos-preview');
  row.innerHTML = files.slice(0, 6).map(f => `<img src="${URL.createObjectURL(f)}" alt="">`).join('');
}

function showDetailPhoto(thumb, url){
  const main = document.getElementById('detail-main-photo');
  if (main) main.style.backgroundImage = `url('${url}')`;
  document.querySelectorAll('.detail-thumbs img').forEach(img => img.classList.toggle('active', img === thumb));
}

async function removeMyListing(listingId){
  if (!confirm('Remove this listing? Buyers will no longer see it.')) return;
  try {
    await Backend.removeListing(listingId);
    await loadListings();
    rerenderAll();
    switchView('browse');
  } catch (e) { alert('Could not remove the listing: ' + e.message); }
}

async function editListingPrice(listingId){
  const l = listings.find(x => String(x.id) === String(listingId));
  const input = prompt('New price in USD:', l ? l.price : '');
  if (input === null) return;
  const price = Math.round(parseFloat(input) * 100) / 100;
  if (!(price >= 1)) { alert('Enter a price of at least $1.'); return; }
  try {
    await Backend.updateListingPrice(listingId, price);
    await loadListings();
    rerenderAll();
    showDetail(listingId);
  } catch (e) { alert('Could not update the price: ' + e.message); }
}

/* ---------------- Seller fee rate ---------------- */
const PARCEL_PRESETS = {
  'Skis': [190, 30, 15, 7], 'Boots': [45, 38, 30, 6], 'Race Suit': [40, 30, 10, 1],
  'Poles': [140, 15, 10, 2], 'Protection': [60, 40, 20, 3],
};
function applyParcelPreset(force){
  const cat = document.getElementById('sell-category')?.value;
  const p = PARCEL_PRESETS[cat]; if (!p) return;
  ['l','w','h','kg'].forEach((k, i) => {
    const el = document.getElementById(`sell-parcel-${k}`);
    if (el && (force || !el.value)) el.value = p[i];
  });
}
async function prefillShipFrom(){
  if (!currentUser) return;
  const a = await Backend.getShipFrom(currentUser.id);
  if (!a) return;
  const set = (id, val) => { const el = document.getElementById(id); if (el && !el.value && val) el.value = val; };
  set('sf-name', a.name); set('sf-street1', a.street1); set('sf-street2', a.street2);
  set('sf-city', a.city); set('sf-state', a.state); set('sf-zip', a.zip); set('sf-phone', a.phone);
  const c = document.getElementById('sf-country'); if (c && a.country) c.value = a.country;
}

async function updateSellFeeRate(){
  applyParcelPreset(false);
  prefillShipFrom();
  const box = document.getElementById('sell-fee-rate');
  if (!box) return;
  const nameInput = document.getElementById('sell-display-name');
  if (nameInput && !nameInput.value && currentUser) {
    const prof = await Backend.getProfile(currentUser.id);
    if (prof && prof.display_name) nameInput.value = prof.display_name;
  }
  const team = currentUser ? await Backend.getMyTeam() : null;
  if (team) {
    box.className = 'fee-rate-box team';
    box.textContent = `5% on each sale · Verified Team: ${team}`;
  } else {
    box.className = 'fee-rate-box';
    box.textContent = '9% on each sale · Verified teams pay 5% (request a team account below)';
  }
}

/* ---------------- Payouts & orders ---------------- */
async function api(path, options = {}){
  const token = await Backend.getAccessToken();
  const res = await fetch(path, {
    ...options,
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}`, ...(options.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Request failed.');
  return data;
}

async function getPayoutStatus(){
  try { return await api('/api/payouts', { method: 'POST', body: JSON.stringify({ action: 'status' }) }); }
  catch (e) { console.error(e); return null; }
}

async function startPayoutOnboarding(){
  const countryEl = document.getElementById('payout-country');
  const country = countryEl ? countryEl.value : undefined;
  if (countryEl && !country) { alert('Choose the country your bank account is in.'); return; }
  if (countryEl && !confirm(`Set up payouts to a bank in ${country === 'CA' ? 'Canada' : 'the United States'}? Stripe can't change this later.`)) return;
  try {
    const { url } = await api('/api/payouts', { method: 'POST', body: JSON.stringify({ action: 'onboard', country }) });
    window.location.href = url;
  } catch (e) { alert(e.message); switchView('orders'); }
}

async function restartPayoutCountry(country){
  if (!confirm(`Start payout setup over with a bank in ${country === 'CA' ? 'Canada' : 'the United States'}?`)) return;
  try {
    const { url } = await api('/api/payouts', { method: 'POST', body: JSON.stringify({ action: 'onboard', country }) });
    window.location.href = url;
  } catch (e) { alert(e.message); }
}

async function openPayoutDashboard(){
  try {
    const { url } = await api('/api/payouts', { method: 'POST', body: JSON.stringify({ action: 'dashboard' }) });
    window.open(url, '_blank', 'noopener');
  } catch (e) { alert(e.message); }
}

function esc(v){ return String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function fmtDate(iso){ return iso ? new Date(iso).toLocaleDateString(undefined, { month:'short', day:'numeric', year:'numeric' }) : ''; }
function withShip(o){
  const ship = Number(o.shipping_amount || 0);
  return ship > 0 ? `${money(o.amount, o.currency)} + ${money(ship, o.currency)} shipping` : money(o.amount, o.currency);
}
function money(amount, currency='usd'){ return `${Number(amount).toLocaleString(undefined,{style:'currency',currency:currency.toUpperCase()})}`; }

const STATUS_LABELS = {
  paid:      ['Paid, waiting to ship', 'warn'],
  shipped:   ['Shipped', 'warn'],
  releasing: ['Paying seller', 'warn'],
  released:  ['Complete', 'good'],
  problem:   ['Problem reported', 'bad'],
  refunded:  ['Refunded', 'bad'],
};
function statusChip(status){
  const [label, cls] = STATUS_LABELS[status] || [status, ''];
  return `<span class="order-status ${cls}">${esc(label)}</span>`;
}

function renderPayoutsPanel(status){
  const el = document.getElementById('payouts-panel');
  if (!status) { el.innerHTML = `<p class="muted">Couldn't load payout status. Try again in a moment.</p>`; return; }
  if (status.ready) {
    el.innerHTML = `<p><b>Payouts are set up.</b> When your gear sells and the buyer confirms delivery, the money goes to your bank through Stripe.</p>
      <div class="payouts-row"><button class="btn btn-dark" onclick="openPayoutDashboard()">View payouts on Stripe</button></div>`;
  } else if (status.connected) {
    const other = status.country === 'CA' ? 'US' : 'CA';
    el.innerHTML = `<p><b>Payout setup isn't finished.</b> Stripe still needs a few details before you can get paid.</p>
      <div class="payouts-row"><button class="btn btn-primary" onclick="startPayoutOnboarding()">Finish payout setup</button></div>
      <p class="muted" style="margin-top:10px; font-size:13px;">Bank country: ${status.country === 'CA' ? 'Canada' : 'United States'}. Wrong country?
        <a href="#" onclick="event.preventDefault(); restartPayoutCountry('${other}')">Start over with ${other === 'CA' ? 'Canada' : 'the United States'}</a></p>`;
  } else {
    el.innerHTML = `<p>To sell on LockerRoom, connect a bank account through Stripe. LockerRoom keeps a 9% fee (5% for verified teams) and you get the rest.</p>
      <div class="payouts-row">
        <label for="payout-country" style="margin:0;">Your bank is in</label>
        <select id="payout-country"><option value="">Choose…</option><option value="CA">Canada</option><option value="US">United States</option></select>
        <button class="btn btn-primary" onclick="startPayoutOnboarding()">Set up payouts</button>
      </div>`;
  }
}

function shipTo(o){
  const s = o.shipping; if (!s) return '';
  const a = s.address || {};
  return `<div><b>Ship to:</b> ${esc(s.name)}, ${esc([a.line1, a.line2, a.city, a.state, a.postal_code, a.country].filter(Boolean).join(', '))}</div>`;
}
function tracking(o){
  return o.tracking_number ? `<div><b>Tracking:</b> ${esc(o.tracking_carrier)} ${esc(o.tracking_number)}</div>` : '';
}

function renderPurchase(o){
  let actions = '';
  if (o.status === 'paid' || o.status === 'shipped') {
    actions = `<div class="order-actions">
      <button class="btn btn-primary" onclick="orderAction('${o.id}','confirm')">It arrived as described</button>
      <button class="btn btn-ghost" style="color:var(--navy); border-color:var(--frost);" onclick="reportProblem('${o.id}')">Report a problem</button>
    </div>`;
  }
  const hold = o.status === 'shipped' && o.release_at
    ? `<div>If you don't confirm or report a problem by ${fmtDate(o.release_at)}, the seller is paid automatically.</div>` : '';
  return `<div class="order-row"><div>
      ${statusChip(o.status)}
      <h4>${esc(o.listing_name)}</h4>
      <div class="order-meta">
        <div>${withShip(o)} · Ordered ${fmtDate(o.created_at)}</div>
        ${tracking(o)}${hold}
        ${o.problem_note ? `<div><b>Problem:</b> ${esc(o.problem_note)}</div>` : ''}
      </div>
    </div>${actions}</div>`;
}

function renderSale(o){
  let actions = '';
  if (o.status === 'paid') {
    actions = `<div class="order-actions">
      ${o.label_url ? `<a class="btn btn-ghost" style="color:var(--navy); border-color:var(--frost);" href="${encodeURI(o.label_url)}" target="_blank" rel="noopener">Print shipping label</a>` : ''}
      <input id="carrier-${o.id}" placeholder="Carrier (e.g. UPS)" value="${esc(o.tracking_carrier || '')}">
      <input id="tracking-${o.id}" placeholder="Tracking number" value="${esc(o.tracking_number || '')}">
      <button class="btn btn-primary" onclick="markShipped('${o.id}')">Mark shipped</button>
    </div>`;
  }
  const payout = o.status === 'released' && o.transfer_amount
    ? `<div><b>Paid to you:</b> ${money(o.transfer_amount / 100, o.transfer_currency || 'usd')} on ${fmtDate(o.released_at)}</div>`
    : `<div>You'll receive the sale price minus LockerRoom's ${Math.round(Number(o.fee_rate) * 100)}% fee${Number(o.shipping_amount) > 0 && !o.label_url ? ', plus the full shipping amount' : ''}.</div>`;
  const hold = o.status === 'shipped' && o.release_at
    ? `<div>Payment releases when the buyer confirms delivery, or automatically on ${fmtDate(o.release_at)}.</div>` : '';
  return `<div class="order-row"><div>
      ${statusChip(o.status)}
      <h4>${esc(o.listing_name)}</h4>
      <div class="order-meta">
        <div>${withShip(o)} · Sold ${fmtDate(o.created_at)}</div>
        ${o.status === 'paid' || o.status === 'shipped' ? shipTo(o) : ''}
        ${tracking(o)}${payout}${hold}
        ${o.problem_note ? `<div><b>Problem:</b> ${esc(o.problem_note)}. LockerRoom will be in touch.</div>` : ''}
      </div>
    </div>${actions}</div>`;
}

async function loadOrdersView(){
  if (!currentUser) { openAuthModal(); return; }
  const requestedFor = currentUser.id;
  const [status, orders] = await Promise.all([
    getPayoutStatus(),
    api('/api/orders').catch(e => { console.error(e); return null; }),
  ]);
  if (!currentUser || currentUser.id !== requestedFor) return; // user switched mid-load
  renderPayoutsPanel(status);
  const pEl = document.getElementById('purchases-list');
  const sEl = document.getElementById('sales-list');
  if (!orders) { pEl.innerHTML = sEl.innerHTML = `<p class="muted">Couldn't load orders. Try again in a moment.</p>`; return; }
  pEl.innerHTML = orders.purchases.length ? orders.purchases.map(renderPurchase).join('') : `<p class="muted">No purchases yet.</p>`;
  sEl.innerHTML = orders.sales.length ? orders.sales.map(renderSale).join('') : `<p class="muted">No sales yet.</p>`;
}

async function orderAction(orderId, action, extra = {}){
  if (action === 'confirm' && !confirm('Confirm the gear arrived as described? This pays the seller and can\'t be undone.')) return;
  try {
    await api('/api/orders', { method: 'POST', body: JSON.stringify({ orderId, action, ...extra }) });
    await loadOrdersView();
  } catch (e) { alert(e.message); }
}

function reportProblem(orderId){
  const note = prompt('What went wrong? (For example: not as described, damaged, never arrived.) LockerRoom will hold the seller\'s payment and contact you.');
  if (note === null) return;
  orderAction(orderId, 'problem', { note });
}

function markShipped(orderId){
  const carrier = document.getElementById(`carrier-${orderId}`).value.trim();
  const trackingNumber = document.getElementById(`tracking-${orderId}`).value.trim();
  if (!trackingNumber) { alert('Add a tracking number first.'); return; }
  orderAction(orderId, 'ship', { carrier, trackingNumber });
}

/* ---------------- View switching ---------------- */
function switchView(name){
  document.querySelectorAll('.view').forEach(v=>v.classList.remove('active'));
  document.getElementById('view-'+name).classList.add('active');
  document.querySelectorAll('.navbtn').forEach(b=>{
    b.classList.toggle('active', b.dataset.view===name);
  });
  window.scrollTo({top:0, behavior:'instant'});
  if (name === 'orders') loadOrdersView();
  if (name === 'sell') updateSellFeeRate();
}

document.querySelectorAll('[data-view]').forEach(el=>{
  el.addEventListener('click', (e)=>{
    e.preventDefault();
    switchView(el.dataset.view);
  });
});

document.querySelectorAll('.filter-bar button').forEach(btn=>{
  btn.addEventListener('click', ()=>{
    document.querySelectorAll('.filter-bar button').forEach(b=>b.classList.remove('active'));
    btn.classList.add('active');
    renderBrowse(btn.dataset.filter);
  });
});

/* ---------------- Init ---------------- */
checkCheckoutRedirect();
init();
