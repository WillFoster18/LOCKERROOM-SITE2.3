/* ---------------- Demo data (used until the backend is configured, or as a seed) ---------------- */
const gradients = [
  'linear-gradient(135deg,#1E4FD6,#0A0B0D)',
  'linear-gradient(135deg,#0B2C6B,#1C1F23)',
  'linear-gradient(135deg,#0A0B0D,#28313E)',
  'linear-gradient(135deg,#3E6FE0,#0B2C6B)',
];

const DEMO_LISTINGS = [
  {id:'demo-1', bib:'04', cat:'Skis', name:"Atomic Redster S9 165cm", meta:"GS · FIS Homologated · Bindings incl.", price:520, seller:'K. Landry', location:'Mont-Tremblant, QC', proof:true,
    specs:[['Discipline','Giant Slalom'],['Length','165 cm'],['Radius','30 m'],['Seasons used','2'],['Bindings','Included, DIN 6–14']],
    raw:{category:'Skis', discipline:'Giant Slalom', lengthCm:165, seasonsUsed:2}},
  {id:'demo-2', bib:'11', cat:'Suits', name:"Spyder World Cup Race Suit", meta:"Men's M · Slalom Cut · 2024", price:310, seller:'T. Whitfield', location:'Stowe, VT', proof:true,
    specs:[['Discipline','Slalom'],['Suit size','M (fits 172–179 cm)'],['Seasons used','2']],
    raw:{category:'Race Suit', discipline:'Slalom', suitSize:'M', seasonsUsed:2}},
  {id:'demo-3', bib:'23', cat:'Boots', name:"Lange RS 130 Race Boots", meta:"26.5 · 97mm Last · Punched", price:390, seller:'A. Boucher', location:'Ottawa, ON', proof:false,
    specs:[['Size','26.5'],['Last Width','97 mm'],['Flex','130'],['Seasons used','3'],['Punches','5th metatarsal, both feet']],
    raw:{category:'Boots', bootLength:26.5, flex:130, seasonsUsed:3}},
  {id:'demo-4', bib:'30', cat:'Skis', name:"Rossignol Hero Athlete FIS GS", meta:"188cm · 30m Radius · Plate incl.", price:610, seller:'M. Cyr', location:'Burlington, VT', proof:true,
    specs:[['Discipline','Giant Slalom'],['Length','188 cm'],['Radius','30 m'],['Seasons used','1'],['Plate','World Cup plate included']],
    raw:{category:'Skis', discipline:'Giant Slalom', lengthCm:188, seasonsUsed:1}},
  {id:'demo-5', bib:'07', cat:'Poles', name:"Swix Composite GS Race Poles", meta:"130cm · Race Bend", price:75, seller:'J. Fortin', location:'Lake Placid, NY', proof:false,
    specs:[['Length','130 cm'],['Discipline','Giant Slalom'],['Seasons used','2'],['Baskets','Race baskets included']],
    raw:{category:'Poles', discipline:'Giant Slalom', seasonsUsed:2}},
  {id:'demo-6', bib:'16', cat:'Boots', name:"Head Raptor WCR 130", meta:"26.0 · 98mm Last", price:340, seller:'S. Nguyen', location:'Killington, VT', proof:true,
    specs:[['Size','26.0'],['Last Width','98 mm'],['Flex','130'],['Seasons used','2']],
    raw:{category:'Boots', bootLength:26.0, flex:130, seasonsUsed:2}},
  {id:'demo-7', bib:'19', cat:'Suits', name:"Rossignol Infinity Speed Suit", meta:"Women's S · Downhill/Super G Cut", price:280, seller:'C. Beaulieu', location:'Whistler, BC', proof:false,
    specs:[['Discipline','Downhill / Super G'],['Suit size','S (fits 165–172 cm)'],['Seasons used','3']],
    raw:{category:'Race Suit', discipline:'Super G', suitSize:'S', seasonsUsed:3}},
  {id:'demo-8', bib:'02', cat:'Skis', name:"Salomon S/Race Slalom Pro", meta:"160cm · 12.5m Radius", price:475, seller:'D. Roy', location:'Sherbrooke, QC', proof:true,
    specs:[['Discipline','Slalom'],['Length','160 cm'],['Radius','12.5 m'],['Seasons used','1'],['Bindings','Included']],
    raw:{category:'Skis', discipline:'Slalom', lengthCm:160, seasonsUsed:1}},
];

// Sample listings are only shown when running locally without a backend.
let listings = [];
let proofOnly = listings.filter(l => l.proof);

const PICKUP_ON = !!(window.LOCKERROOM_CONFIG || {}).PICKUP_ENABLED;

/* ---------------- Session state ---------------- */
let currentUser = null;     // Supabase user, or null if signed out / backend not configured
let currentProfile = null;  // racer profile, from Supabase or localStorage depending on mode
let pendingProofFile = null; // file staged in the sell form before the listing exists yet
let viewAfterSignIn = null;       // where an email link was heading before they signed in
let pendingViewAfterInit = null;  // e.g. 'orders' after returning from Stripe
let pendingPayoutsRefresh = false; // Stripe onboarding link expired; make a new one
let editing = null;                // the listing open on the Edit page
let pendingCheckoutCancel = null;  // order id, after backing out of Stripe Checkout
let pendingConversationId = null;  // from a "new message" email link

/* ---------------- Boot sequence ---------------- */
async function init(){
  if (Backend.isConfigured) {
    currentUser = await Backend.getCurrentUser();
    Backend.onAuthChange(async (user) => {
      // This also fires when a tab regains focus. Only react when the person
      // changes, so half-written messages and forms aren't wiped.
      const same = (user?.id || null) === (currentUser?.id || null);
      currentUser = user;
      if (same) return;
      await loadProfileForContext();
      updateAuthNav();
      rerenderAll();
      onSignedInUserChanged();
    });
  }
  await loadProfileForContext();
  if (pendingCheckoutCancel) {
    // Put the item back on sale before loading listings, so it's there to look at.
    const id = pendingCheckoutCancel;
    pendingCheckoutCancel = null;
    if (currentUser) {
      try { await api('/api/orders', { method: 'POST', body: JSON.stringify({ orderId: id, action: 'cancelCheckout' }) }); }
      catch (e) { console.error(e); }
    }
    notify("No payment was made. It's still for sale if you change your mind.", 'info', 'Checkout cancelled');
  }
  await loadListings();
  updateAuthNav();
  updateProfileBadge();
  rerenderAll();
  handleEmailLink();
  if (pendingPayoutsRefresh && currentUser) { startPayoutOnboarding(); return; }
  if (['messages', 'orders'].includes(pendingViewAfterInit) && !currentUser) {
    // From an email link: ask them to sign in, then take them where the email pointed.
    viewAfterSignIn = pendingViewAfterInit;
    openAuthModal();
    if (viewAfterSignIn === 'messages') notify('Sign in to read and reply to your messages.', 'info', 'Messages');
    else notify('Sign in to see your order.', 'info', 'My Orders');
  }
  if (pendingViewAfterInit && (currentUser || pendingViewAfterInit === 'browse')) { switchView(pendingViewAfterInit); return; }
  openListingFromUrl();
}

/* ---------------- Listing URLs (/l/<id>) ---------------- */
function listingIdFromPath(){
  const m = window.location.pathname.match(/^\/l\/([0-9a-fA-F-]{8,})\/?$/);
  return m ? m[1] : null;
}
function openListingFromUrl(){
  const id = listingIdFromPath();
  if (!id) return;
  if (listings.some(x => String(x.id) === id)) { showDetail(id, { fromUrl: true }); return; }
  history.replaceState({}, '', '/');
  switchView('browse');
  notify("That item has sold or was taken down. Here's what's available now.", 'info', 'No longer available');
}
window.addEventListener('popstate', () => {
  const id = listingIdFromPath();
  if (id && listings.some(x => String(x.id) === id)) showDetail(id, { fromUrl: true });
  else switchView(document.getElementById('view-detail').classList.contains('active') ? 'browse' : 'home', { fromUrl: true });
});
function setListingMeta(l){
  if (!l) { document.title = 'LockerRoom — Race Gear, Built for Racers'; return; }
  document.title = `${l.name} — ${fmtMoney(totalWithFee(l.price))} | LockerRoom`;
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
        wasPrice: Number(row.previous_price) > Number(row.price) ? Number(row.previous_price) : null,
        shipCa: row.ship_ca == null ? null : Number(row.ship_ca),
        shipUs: row.ship_us == null ? null : Number(row.ship_us),
        parcel: row.parcel || null,
        shipsTo: Array.isArray(row.ships_to) ? row.ships_to : [],
        pickup: PICKUP_ON && row.pickup === true,
        shipFrom: row.ship_from_region || '',
        seller: row.seller_name || 'LockerRoom Seller',
        team: row.seller_team_name || null,
        club: row.seller_club || null,
        sellerId: row.seller_id,
        photos: Array.isArray(row.photos) ? row.photos : [],
        location: row.location || '',
        proof: !!row.has_proof_run,
        specs: row.specs || [],
        raw: row.raw || {},
        featuredUntil: row.featured_until || null,
      }));
      // Paid promotions first (newest promotion first), then newest listings.
      const featured = (l) => l.featuredUntil && Date.parse(l.featuredUntil) > Date.now();
      listings.sort((a, b) => (featured(b) - featured(a)) || 0);
      listings.forEach((l, i) => { l.featured = featured(l); l.bib = String(i + 1).padStart(2, '0'); });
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
  document.getElementById('profile-height').value = existing.height_cm ?? existing.heightCm ?? '';
  document.getElementById('profile-modal').classList.add('open');
  renderProfileIdentity();
}

async function renderProfileIdentity(){
  const el = document.getElementById('profile-identity');
  if (!el) return;
  if (!currentUser) { el.hidden = true; return; }
  const id = await loadIdentity();
  el.hidden = false;
  el.innerHTML = id && id.username
    ? `<span>Shown to others as <b>@${esc(id.username)}</b>${id.club ? ` · ${esc(id.club)}` : ''}</span><button type="button" class="link-btn" onclick="usernameDialog().then(renderProfileIdentity)">Change</button>`
    : `<span>You haven't chosen a username yet.</span><button type="button" class="link-btn" onclick="usernameDialog({ first: true }).then(renderProfileIdentity)">Choose one</button>`;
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
  const heightCm = parseFloat(document.getElementById('profile-height').value) || null;
  if (heightCm != null && (heightCm < 100 || heightCm > 230)) { notify('Enter your height in centimetres, for example 178.', 'info', 'Check your height'); return; }

  try {
    if (Backend.isConfigured && currentUser) {
      await Backend.saveProfile(currentUser.id, {
        discipline,
        preferred_length_cm: preferredLengthCm,
        boot_length: bootLength,
        desired_flex: desiredFlex,
        height_cm: heightCm,
      });
      currentProfile = await Backend.getProfile(currentUser.id);
    } else {
      currentProfile = { discipline, preferredLengthCm, bootLength, desiredFlex, heightCm };
      saveLocalProfile(currentProfile);
    }
  } catch (err) {
    notifyError(err.message, "Couldn't save your profile");
    return;
  }

  closeProfileModal();
  rerenderAll();
  updateProfileBadge();
  notify('Fit Confidence scores are now matched to you on every listing.', 'success', 'Racer profile saved');
}

function updateProfileBadge(){
  const badge = document.getElementById('profile-nav-label');
  if (!badge) return;
  badge.textContent = currentProfile ? 'My Profile' : 'Racer Profile';
}


/* ---------------- On-site messages (replace browser alert/confirm/prompt) ---------------- */
const UI_ICONS = {
  success: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  error:   '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 7v6"/><circle cx="12" cy="17" r="0.6" fill="currentColor"/></svg>',
  info:    '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 11v6"/><circle cx="12" cy="7.5" r="0.6" fill="currentColor"/></svg>',
};

function notify(message, type = 'info', title = '') {
  let stack = document.getElementById('toast-stack');
  if (!stack) {
    stack = document.createElement('div');
    stack.id = 'toast-stack';
    stack.setAttribute('aria-live', 'polite');
    document.body.appendChild(stack);
  }
  const t = document.createElement('div');
  t.className = `toast toast-${type}`;
  t.setAttribute('role', type === 'error' ? 'alert' : 'status');
  t.innerHTML = `<div class="toast-icon">${UI_ICONS[type] || UI_ICONS.info}</div>
    <div class="toast-body">${title ? `<div class="toast-title">${esc(title)}</div>` : ''}<div class="toast-msg">${esc(message)}</div></div>
    <button class="toast-close" aria-label="Dismiss">&times;</button>`;
  const close = () => { t.classList.add('leaving'); setTimeout(() => t.remove(), 220); };
  t.querySelector('.toast-close').onclick = close;
  stack.appendChild(t);
  requestAnimationFrame(() => t.classList.add('shown'));
  setTimeout(close, type === 'error' ? 9000 : 6000);
}
function notifyError(message, title = "That didn't work") { notify(message, 'error', title); }

function uiDialog({ title, message, confirmText = 'OK', cancelText = 'Cancel', input = null, danger = false }) {
  return new Promise(resolve => {
    const wrap = document.createElement('div');
    wrap.className = 'ui-dialog-backdrop';
    wrap.innerHTML = `<div class="ui-dialog" role="dialog" aria-modal="true">
      ${title ? `<h3>${esc(title)}</h3>` : ''}
      ${message ? `<p>${esc(message)}</p>` : ''}
      ${input ? `<${input.multiline ? 'textarea rows="4"' : 'input type="text"'} class="ui-dialog-input" placeholder="${esc(input.placeholder || '')}">${input.multiline ? '</textarea>' : ''}` : ''}
      <div class="ui-dialog-actions">
        ${cancelText ? `<button class="btn btn-ghost ui-cancel" type="button">${esc(cancelText)}</button>` : ''}
        <button class="btn ${danger ? 'btn-danger' : 'btn-primary'} ui-ok" type="button">${esc(confirmText)}</button>
      </div></div>`;
    document.body.appendChild(wrap);
    const field = wrap.querySelector('.ui-dialog-input');
    if (field && input && input.value != null) field.value = input.value;
    const done = (val) => { wrap.remove(); document.removeEventListener('keydown', onKey); resolve(val); };
    const ok = () => done(input ? field.value : true);
    const cancel = () => done(input ? null : false);
    const onKey = (e) => { if (e.key === 'Escape') cancel(); if (e.key === 'Enter' && !(input && input.multiline)) ok(); };
    document.addEventListener('keydown', onKey);
    wrap.querySelector('.ui-ok').onclick = ok;
    const c = wrap.querySelector('.ui-cancel'); if (c) c.onclick = cancel;
    wrap.addEventListener('click', e => { if (e.target === wrap) cancel(); });
    setTimeout(() => (field || wrap.querySelector('.ui-ok')).focus(), 30);
  });
}
const askConfirm = (title, message, opts = {}) => uiDialog({ title, message, ...opts });
const askInput = (title, message, opts = {}) => uiDialog({ title, message, confirmText: opts.confirmText || 'Save', input: { placeholder: opts.placeholder, value: opts.value, multiline: opts.multiline } });

/* ---------------- Auth ---------------- */
function openAuthModal(){
  if (!Backend.isConfigured) {
    notifyError("Sign-in is down for a moment. Please try again shortly.", "Can't sign in right now");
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

// What to say after someone arrives from an email link (confirm or reset).
function handleEmailLink(){
  const { type, errorCode } = Backend.emailLink || {};
  if (!type && !errorCode) return;
  if (window.location.hash) history.replaceState({}, '', window.location.pathname + window.location.search);
  if (errorCode) { notifyError('That email link has expired or was already used. Try signing in, or ask for a new one.', 'Link expired'); openAuthModalIfSignedOut(); return; }
  if (type === 'recovery' && currentUser) { newPasswordDialog(); return; }
  if (type === 'signup' && currentUser) notify("Your email is confirmed and you're signed in.", 'success', 'Welcome to LockerRoom');
}
function openAuthModalIfSignedOut(){ if (!currentUser) openAuthModal(); }

async function forgotPassword(){
  const typed = document.getElementById('auth-email').value.trim();
  const email = typed || await askInput('Reset your password', 'Enter the email you signed up with.', { placeholder: 'you@example.com', confirmText: 'Send link' });
  if (!email) return;
  try {
    await Backend.sendPasswordReset(email.trim());
    closeAuthModal();
    notify(`If ${email.trim()} has an account, a link to set a new password is on its way. Check spam if you don't see it.`, 'success', 'Check your inbox');
  } catch (e) { notifyError(e.message, "Couldn't send the link"); }
}

function newPasswordDialog(){
  const wrap = document.createElement('div');
  wrap.className = 'ui-dialog-backdrop';
  wrap.innerHTML = `<div class="ui-dialog" role="dialog" aria-modal="true">
    <h3>Set a new password</h3>
    <p>At least 6 characters.</p>
    <input type="password" class="ui-dialog-input" id="new-password" autocomplete="new-password" minlength="6">
    <div class="msg-hint" hidden></div>
    <div class="ui-dialog-actions"><button class="btn btn-primary ui-ok" type="button">Save password</button></div>
  </div>`;
  document.body.appendChild(wrap);
  const field = wrap.querySelector('#new-password');
  const hint = wrap.querySelector('.msg-hint');
  const save = async () => {
    if (field.value.length < 6) { hint.textContent = 'Use at least 6 characters.'; hint.hidden = false; return; }
    try { await Backend.setPassword(field.value); wrap.remove(); notify('Your new password is saved.', 'success', "You're signed in"); }
    catch (e) { hint.textContent = e.message; hint.hidden = false; }
  };
  wrap.querySelector('.ui-ok').onclick = save;
  field.addEventListener('keydown', e => { if (e.key === 'Enter') save(); });
  setTimeout(() => field.focus(), 30);
}

async function handleAuthSubmit(event, mode){
  event.preventDefault();
  const email = document.getElementById('auth-email').value.trim();
  const password = document.getElementById('auth-password').value;
  if (!email || !password) { notify('Enter your email and a password.', 'info', 'Almost there'); return; }

  try {
    if (mode === 'signup') {
      if (!document.getElementById('auth-age')?.checked) { notify('Tick the box to confirm you are 18 or older. Junior racers can use a parent\'s account.', 'info', 'Age confirmation needed'); return; }
      await Backend.signUp(email, password, { age_confirmed: true });
      closeAuthModal();
      notify(`We sent a confirmation link to ${email}. Click it, then sign in to get started.`, 'success', 'Check your inbox');
    } else {
      await Backend.signIn(email, password);
      currentUser = await Backend.getCurrentUser();
      await loadProfileForContext();
      updateAuthNav();
      updateProfileBadge();
      rerenderAll();
      onSignedInUserChanged();
      closeAuthModal();
      notify("You're signed in.", 'success', 'Welcome back');
    }
  } catch (err) {
    notifyError(err.message, mode === 'signup' ? "Couldn't create your account" : "Couldn't sign you in");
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
  if (currentUser && viewAfterSignIn) { const v = viewAfterSignIn; viewAfterSignIn = null; switchView(v); return; }
  currentIdentity = null;
  renderSellIdentity();
  clearOrdersView();
  clearMessagesView();
  editing = null;
  document.getElementById('my-listings').innerHTML = '<p class="muted">Loading…</p>';
  document.getElementById('edit-listing').innerHTML = '';
  if (['view-listings', 'view-edit'].some(id => document.getElementById(id).classList.contains('active'))) switchView(currentUser ? 'listings' : 'home');
  if (document.getElementById('view-messages')?.classList.contains('active')) { if (currentUser) loadMessagesView(); else switchView('home'); }
  const ordersActive = document.getElementById('view-orders')?.classList.contains('active');
  if (!ordersActive) return;
  if (currentUser) loadOrdersView(); else switchView('home');
}

function updateAuthNav(){
  const label = document.getElementById('auth-nav-label');
  if (!label) return;
  if (!Backend.isConfigured) { label.textContent = 'Sign In'; return; }
  label.textContent = currentUser ? 'Sign Out' : 'Sign In';
  document.querySelector('header.site').classList.toggle('signed-in', !!currentUser);
  toggleAccountMenu(false);
  renderAccountButton();
  label.parentElement.title = currentUser ? `Signed in as ${currentUser.email}` : '';
  const ordersNav = document.getElementById('orders-nav');
  if (ordersNav) ordersNav.style.display = currentUser ? '' : 'none';
  const listingsNav = document.getElementById('listings-nav');
  if (listingsNav) listingsNav.style.display = currentUser ? '' : 'none';
  const messagesNav = document.getElementById('messages-nav');
  if (messagesNav) messagesNav.style.display = currentUser ? '' : 'none';
  refreshUnreadBadge();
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
    heightCm: p.height_cm ?? p.heightCm,
  };
  return FitConfidence.computeFitConfidence(normalized, listing.raw);
}

function fitChipHtml(listing){
  const fit = fitFor(listing);
  if (fit.score == null) return `<span class="fit-chip fit-chip-muted" title="Set up your racer profile to see a Fit score">Fit: add profile</span>`;
  return `<span class="fit-chip">${fit.score.toFixed(0)} Fit</span>`;
}

/* ---------------- Render helpers ---------------- */
function grad(i){ return gradients[i % gradients.length]; }
// Safe to place inside url('...'), src="..." and onclick="...'...'".
function mediaUrl(u){
  const s = String(u || '');
  if (!/^https:\/\//i.test(s)) return '';
  return encodeURI(s).replace(/['()&]/g, c => ({ "'": '%27', '(': '%28', ')': '%29', '&': '%26' }[c]));
}
// Reads "480", "$480", "1,200" and "1,200.50". Returns NaN for anything else.
function parsePrice(v){
  const s = String(v ?? '').replace(/[\s$]|usd/gi, '');
  if (!/^\d{1,3}(,\d{3})+(\.\d{1,2})?$|^\d+(\.\d{1,2})?$/.test(s)) return NaN;
  return Math.round(Number(s.replace(/,/g, '')) * 100) / 100;
}
const FILTER_CATEGORIES = { Suits: ['Race Suit', 'Suits'], Poles: ['Poles', 'Protection'] };
const GEAR_NOUN = { Skis: 'pair of skis', Boots: 'pair of boots', 'Race Suit': 'suit', Suits: 'suit', Poles: 'pair of poles', Protection: 'gear' };

function isSample(l){ return String(l.id).startsWith('demo-'); }

function fmtShip(v){ return v === 0 ? 'free' : `$${Number(v).toFixed(v % 1 ? 2 : 0)}`; }
function shipSummary(l){
  if (l.parcel) {
    if (!l.shipsTo.length) return `Local pickup only${l.shipFrom ? ` · near ${l.shipFrom}` : ''}`;
    const where = l.shipsTo.length === 2 ? 'Canada & US' : l.shipsTo[0] === 'CA' ? 'Canada' : 'US';
    return `+ shipping${l.shipFrom ? ` · from ${l.shipFrom}` : ''} · to ${where}${l.pickup ? ' · or local pickup' : ''}`;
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
  const only = l.shipsTo.length === 1 && !l.pickup ? l.shipsTo[0] : null;
  const pickupOnly = l.pickup && !l.shipsTo.length;
  const near = l.shipFrom ? `near ${esc(l.shipFrom)}` : 'from the seller';
  return `<div style="width:100%;"><b style="font-size:14px;">${pickupOnly ? 'How you get it' : l.pickup ? 'Ship to, or pick up' : 'Shipping to'}</b>
    <div class="ship-choice">${pickupOnly ? '' : opts.map(([code,label]) => l.shipsTo.includes(code)
      ? `<label><input type="radio" name="ship-to" value="${code}" ${only === code ? 'checked' : ''} onchange="currentQuote=null; onDeliveryChoice(${Number(l.price)})"> ${label}</label>`
      : `<label class="disabled"><input type="radio" name="ship-to" disabled> ${label} <span style="color:#5b6472;">(not offered)</span></label>`).join('')}${l.pickup
      ? `<label><input type="radio" name="ship-to" value="PICKUP" ${pickupOnly ? 'checked' : ''} onchange="currentQuote=null; onDeliveryChoice(${Number(l.price)})"> Local pickup <span style="color:#5b6472;">(free)</span></label>` : ''}
    </div>
    <div class="pickup-note" id="pickup-note" ${pickupOnly ? '' : 'hidden'}><b>Pick it up in person ${near}.</b> Pay here, then message the seller to agree on a time and place. You'll get a 6-digit code: check the gear, and only give the seller the code if you're happy. That makes the sale final.</div>
    <div class="quote-row" id="quote-row" ${pickupOnly ? 'hidden' : ''}>
      <input type="text" id="ship-postal" placeholder="Postal / ZIP code" autocomplete="postal-code" onkeydown="if(event.key==='Enter'){event.preventDefault(); getShipQuote('${l.id}', ${Number(l.price)});}" oninput="currentQuote=null; updateLiveTotal(${Number(l.price)})">
      <button class="btn btn-ghost" type="button" style="color:var(--navy); border-color:var(--frost);" onclick="getShipQuote('${l.id}', ${Number(l.price)})">Get shipping price</button>
    </div>
    <div id="ship-quote-result" class="quote-result"></div>
  </div>`;
}

function pickupChosen(){ return document.querySelector('input[name="ship-to"]:checked')?.value === 'PICKUP'; }
function onDeliveryChoice(price){
  const pickup = pickupChosen();
  const note = document.getElementById('pickup-note'); if (note) note.hidden = !pickup;
  const row = document.getElementById('quote-row'); if (row) row.hidden = pickup;
  const out = document.getElementById('ship-quote-result'); if (out) out.textContent = '';
  const copy = document.getElementById('protection-copy'); if (copy) copy.textContent = pickup ? PROTECTION_COPY.pickup : PROTECTION_COPY.ship;
  updateLiveTotal(price);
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

// Buyer Protection: same formula as the server (2% of item, $3–$12). Ticked by default.
const BUYER_FEE = { rate: 0.02, min: 3, max: 12 };
function buyerFeeFor(price){ return Math.round(Math.min(BUYER_FEE.max, Math.max(BUYER_FEE.min, Number(price) * BUYER_FEE.rate)) * 100) / 100; }
function fmtMoney(n){ const d = Number(n) % 1 ? 2 : 0; return `$${Number(n).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })}`; }
function protectionOn(){ return true; } // Buyer Protection is included on every order
// The all-in price, with the old one crossed out after a price drop.
function priceHtml(l){
  return l.wasPrice ? `${fmtMoney(totalWithFee(l.price))} <s class="was-price"><span class="sr-only">was </span>${fmtMoney(totalWithFee(l.wasPrice))}</s>` : fmtMoney(totalWithFee(l.price));
}
function totalWithFee(price){ return Math.round((Number(price) + buyerFeeFor(price)) * 100) / 100; }

const PROTECTION_COPY = {
  ship: "Your payment is held until the gear arrives as described. If it doesn't, LockerRoom steps in and you can get your money back.",
  pickup: "Your payment is held until you've checked the gear in person. Not as described? Keep your code, report a problem, and LockerRoom steps in.",
};
function protectionHtml(l){
  const fee = buyerFeeFor(l.price);
  return `<div class="protection-box">
    <span class="protection-shield"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M12 3l7 3v5c0 4.6-3 8.3-7 10-4-1.7-7-5.4-7-10V6z"/><path d="M8.8 12.2l2.2 2.2 4.4-4.6" stroke-linecap="round"/></svg></span>
    <span class="protection-text"><b>Buyer Protection included · ${fmtMoney(fee)}</b>
      <span id="protection-copy">${l.pickup && !l.shipsTo.length ? PROTECTION_COPY.pickup : PROTECTION_COPY.ship}</span></span>
  </div>`;
}

function setBuyLabel(price, ship){
  const btn = document.getElementById('buy-now-btn');
  if (!btn) return;
  const fee = protectionOn() ? buyerFeeFor(price) : 0;
  btn.textContent = ship == null
    ? `Buy Now — ${fmtMoney(price + fee)} + shipping`
    : `Buy Now — ${fmtMoney(price + ship + fee)}`;
  const box = document.getElementById('protection-box');
  if (box) box.classList.toggle('off', !protectionOn());
}

function refreshBuyTotal(price){
  if (document.getElementById('ship-postal')) return updateLiveTotal(price);
  return updateBuyTotal(price);
}

function updateLiveTotal(price){
  setBuyLabel(price, pickupChosen() ? 0 : currentQuote ? currentQuote.usd : null);
}

function updateBuyTotal(price){
  const sel = document.querySelector('input[name="ship-to"]:checked');
  setBuyLabel(price, sel ? Number(sel.dataset.ship) : null);
}

function renderCard(l, i){
  const cover = l.photos && l.photos[0];
  return `<div class="card${l.featured ? ' card-featured' : ''}" onclick="showDetail('${l.id}')">
    <div class="card-img${cover ? ' has-photo' : ''}" style="background:${cover ? `url('${mediaUrl(cover)}')` : grad(i)}">
      <span class="bib-tag">BIB ${esc(l.bib)}</span>${l.featured ? `<span class="featured-tag">★ Featured</span>` : l.wasPrice ? `<span class="featured-tag drop-tag">Price drop</span>` : ''}${isSample(l) ? `<span class="sample-tag">Sample</span>` : ''}${cover ? '' : esc(l.name.split(' ').slice(0,2).join(' '))}
    </div>
    <div class="card-body">
      <div class="cat">${esc(l.cat)}${l.team ? `<span class="team-badge">Verified Team</span>` : ''}</div>
      <h3>${esc(l.name)}</h3>
      <div class="meta">${esc(l.meta)}</div>
      <div class="card-foot">
        <span class="price">${priceHtml(l)}<small class="price-note">incl. Buyer Protection</small></span>
        ${fitChipHtml(l)}
      </div>
      ${shipSummary(l) ? `<div class="card-ship">${shipSummary(l)}</div>` : ''}
      ${l.proof ? `<div class="proof-tag">Proof Run available</div>` : ``}
    </div>
  </div>`;
}

function renderBrowse(filter='all'){
  const el = document.getElementById('browse-grid');
  const items = filter==='all' ? listings : listings.filter(l => (FILTER_CATEGORIES[filter] || [filter]).includes(l.cat));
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
    container.innerHTML = `<div class="feed-slide feed-slide-empty"><div class="feed-empty">
      <div class="feed-empty-icon"><svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M8 5.5v13l10.5-6.5z"/></svg></div>
      <h3>Proof Runs are coming</h3>
      <p>Short clips of racers skiing the exact gear they're selling. Listings with a Proof Run show up here first.</p>
      <div class="feed-empty-actions">
        <button class="btn btn-primary" onclick="switchView('sell')">Add a Proof Run to your listing</button>
        <button class="btn btn-ghost" onclick="switchView('browse')">Browse gear</button>
      </div>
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
    ? `<video class="feed-video" src="${mediaUrl(entry.videoUrl)}" loop muted playsinline></video>`
    : `<div class="feed-fallback" style="background:${grad(entry.gradIndex ?? i)}"></div>`;

  return `<div class="feed-slide" data-listing-id="${l.id}">
    ${media}
    <div class="feed-gradient-overlay"></div>
    ${entry.videoUrl ? `<button class="feed-mute-btn" onclick="toggleFeedMute(this)">🔇</button>` : ''}
    <div class="feed-content">
      <div class="feed-seller">
        <div class="seller-avatar" style="width:30px;height:30px;font-size:12px;">${esc(initialsFor(l.seller))}</div>
        ${esc(l.seller)}
      </div>
      <div class="feed-listing-name">${esc(l.name)}${isSample(l) ? ' <span class="sample-tag" style="position:static; vertical-align:middle;">Sample</span>' : ''}</div>
      <div class="feed-meta-row">
        <span class="feed-price">${priceHtml(l)}</span>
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
    : `<div class="proof-empty-card">
        <div class="feed-empty-icon"><svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M8 5.5v13l10.5-6.5z"/></svg></div>
        <div><b>Be the first Proof Run.</b><span>Add a short clip when you list your gear. Buyers trust what they can see.</span></div>
        <button class="btn btn-primary" onclick="switchView('sell')">List with a Proof Run</button>
      </div>`;
}

function scoreBarClass(v){ return v < 75 ? 'yellow' : ''; }

// Prices this buyer has agreed with sellers: { [listingId]: { amount, until } }
let myDeals = {};
function withDeal(l){
  const d = l && myDeals[l.id];
  return d && Date.parse(d.until) > Date.now() && d.amount < l.price ? { ...l, price: d.amount, wasPrice: Number(l.price), deal: d } : l;
}

async function showDetail(id, opts = {}){
  const base = listings.find(x=>String(x.id)===String(id));
  if (!base) return;
  const l = withDeal(base);
  if (!opts.fromUrl && window.location.pathname !== `/l/${l.id}` && !isSample(l)) history.pushState({ listing: l.id }, '', `/l/${l.id}`);
  setListingMeta(l);
  const i = listings.indexOf(base);
  const fit = fitFor(l);

  const proofBlock = l.proof
    ? `<div class="proof-card" id="detail-proof-card" style="margin-top:16px;">
        <div class="proof-video" style="height:140px; background:${grad(i+1)}" id="detail-proof-video">
          <span class="badge">PROOF RUN</span>
          <div class="play">▶</div>
        </div>
        <div class="proof-caption"><b>${esc(l.seller)}</b><span>racing on this exact ${esc(GEAR_NOUN[l.cat] || 'gear')}</span></div>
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
        ? `<button type="button" class="photo-stage" id="photo-stage" onclick="openPhotoViewer()" aria-label="View photo full size">
             <span class="photo-blur" style="background-image:url('${mediaUrl(l.photos[0])}')"></span>
             <img src="${mediaUrl(l.photos[0])}" alt="${esc(l.name)}" onload="fitPhotoStage(this)">
             <span class="bib-tag">BIB ${esc(l.bib)}</span>
           </button>
           ${l.photos.length > 1 ? `<div class="detail-thumbs">${l.photos.map((u, n) => `<button type="button" class="${n === 0 ? 'active' : ''}" aria-label="Photo ${n + 1} of ${l.photos.length}" data-src="${mediaUrl(u)}" onclick="showDetailPhoto(this)"><img src="${mediaUrl(u)}" alt=""></button>`).join('')}</div>` : ''}`
        : `<div class="detail-media" style="background:${grad(i)}"><span class="bib-tag">BIB ${esc(l.bib)}</span>${esc(l.name)}</div>`}
      ${proofBlock}
      ${currentUser && l.sellerId === currentUser.id ? `<button type="button" class="link-btn media-edit" onclick="openEditListing('${l.id}', 'edit-media')">Change or delete photos and video</button>` : ''}
    </div>
    <div class="detail-info">
      <div class="cat">${esc(l.cat)}</div>
      <h1>${esc(l.name)}</h1>
      <div class="price-row"><span class="price">${priceHtml(l)}</span>${l.deal ? `<span class="drop-chip">Your agreed price</span>` : l.wasPrice ? `<span class="drop-chip">Price drop · save ${fmtMoney(Math.round((totalWithFee(l.wasPrice) - totalWithFee(l.price)) * 100) / 100)}</span>` : ''}${fit.score != null ? `<span class="fit-chip">${fit.score.toFixed(0)} Fit Confidence</span>` : ''}</div>
      <div class="price-breakdown">${fmtMoney(l.price)} item + ${fmtMoney(buyerFeeFor(l.price))} Buyer Protection${l.parcel && !l.shipsTo.length ? '' : ' · shipping calculated at checkout'}</div>
      ${l.deal ? `<div class="deal-note"><b>You and the seller agreed on ${fmtMoney(l.price)}.</b> Buy it by ${fmtDateTime(l.deal.until)} to get this price. It isn't reserved, so someone else could still buy it first.</div>` : ''}
      <div class="seller-row">
        <div class="seller-avatar">${esc(initialsFor(l.seller))}</div>
        <div>Sold by <b>${esc(l.seller)}</b>${l.club ? ` · ${esc(l.club)}` : ''}${l.team ? `<span class="team-badge">Verified Team · ${esc(l.team)}</span>` : ''}${l.location ? ' · ' + esc(l.location) : ''}</div>
      </div>
      ${currentUser && l.sellerId === currentUser.id ? `<div class="owner-actions">
        ${l.featured
          ? `<span class="featured-status">★ Featured until ${fmtDate(l.featuredUntil)}</span><button class="btn btn-ghost" style="color:var(--navy); border-color:var(--frost);" onclick="promoteListing('${l.id}')">Extend</button>`
          : `<button class="btn btn-primary" onclick="promoteListing('${l.id}')">★ Feature this listing</button>`}
        <button class="btn btn-ghost" style="color:var(--navy); border-color:var(--frost);" onclick="openEditListing('${l.id}')">Edit listing</button>
        <button class="btn btn-ghost" style="color:#A12020; border-color:#F1B5B5;" onclick="removeMyListing('${l.id}')">Remove listing</button>
      </div>` : ''}
      <ul class="spec-list">
        ${l.specs.map(s=>`<li><span>${esc(s[0])}</span><span>${esc(s[1])}</span></li>`).join('')}
      </ul>
      <button class="share-link" onclick="shareListing('${l.id}')"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12v7a1 1 0 001 1h14a1 1 0 001-1v-7"/><path d="M12 3v12"/><path d="M7 8l5-5 5 5"/></svg> Share</button>
      ${l.raw && l.raw.notes ? `<div class="seller-notes"><b>Seller notes</b><p>${esc(l.raw.notes)}</p></div>` : ''}
      ${fitCardBlock}
      <div class="detail-actions">
        ${isSample(l)
          ? `<button class="btn btn-primary" disabled style="opacity:0.55; cursor:not-allowed;">Sample listing, not for sale</button>`
          : currentUser && l.sellerId === currentUser.id
          ? `<button class="btn btn-primary" disabled style="opacity:0.55; cursor:not-allowed;">This is your listing</button>`
          : l.parcel
          ? `${liveShipHtml(l)}${protectionHtml(l)}<button class="btn btn-primary" id="buy-now-btn" onclick="handleBuyNow('${l.id}')">Buy Now — ${fmtMoney(totalWithFee(l.price))} + shipping</button>`
          : (l.shipCa == null && l.shipUs == null)
          ? `<button class="btn btn-primary" disabled style="opacity:0.55; cursor:not-allowed;">Shipping not set up for this listing</button>`
          : `${shipChoiceHtml(l)}${protectionHtml(l)}<button class="btn btn-primary" id="buy-now-btn" onclick="handleBuyNow('${l.id}')">Buy Now — ${fmtMoney(totalWithFee(l.price))} + shipping</button>`}
        ${!isSample(l) && !(currentUser && l.sellerId === currentUser.id) ? `<p class="legal-agree" style="margin-top:10px; width:100%;">Used gear, sold by an independent seller. By buying, you agree to the <a href="#" data-view="terms" onclick="event.preventDefault(); switchView('terms')">Terms</a> and <a href="#" onclick="event.preventDefault(); switchView('refunds')">Buyer Protection Policy</a>.</p>` : ''}
        ${isSample(l) || l.deal || (currentUser && l.sellerId === currentUser.id) ? '' : `<button class="btn btn-dark" onclick="makeOffer('${l.id}')">Make an Offer</button>`}
        ${currentUser && l.sellerId === currentUser.id ? '' : `<button class="btn btn-ghost" style="color:var(--navy); border-color:var(--frost);" onclick="askAboutListing('${l.id}')">Message Seller</button>`}
      </div>
    </div>
  `;

  currentQuote = null;
  refreshBuyTotal(Number(l.price));

  // Real, hosted Proof Run videos (once backend is configured) play for real here.
  if (l.proof && Backend.isConfigured) {
    const clips = await Backend.getProofRunsForListing(l.id);
    if (clips.length) {
      const videoEl = document.getElementById('detail-proof-video');
      if (videoEl) {
        videoEl.outerHTML = `<video id="detail-proof-video" src="${mediaUrl(clips[0].video_url)}" controls playsinline preload="metadata" style="width:100%; height:220px; background:#000; border-radius:0;"></video>`;
      }
    }
  }

  switchView('detail');
}

/* ---------------- Checkout (Stripe) ---------------- */
async function handleBuyNow(listingId){
  if (!Backend.isConfigured) {
    notifyError('Checkout is down for a moment. Please try again shortly.', "Can't check out right now");
    return;
  }
  if (!currentUser) {
    notify('Sign in or create a free account to buy gear.', 'info', 'Sign in to continue');
    openAuthModal();
    return;
  }

  const shipSel = document.querySelector('input[name="ship-to"]:checked');
  if (!shipSel) { notify('Choose how you want to get it first.', 'info', 'Shipping or pickup?'); return; }
  const shipTo = shipSel.value;
  const listing = listings.find(x => String(x.id) === String(listingId));
  let postal;
  if (shipTo === 'PICKUP') {
    if (!(await askConfirm('Pick this up in person?', `You'll need to meet the seller${listing && listing.shipFrom ? ` near ${listing.shipFrom}` : ''}. Meet somewhere public, and check the gear before giving them your code.`, { confirmText: 'Continue to payment' }))) return;
  } else if (listing && listing.parcel) {
    if (!currentQuote || currentQuote.listingId !== listingId || currentQuote.country !== shipTo) {
      notify('Enter your postal or ZIP code and tap "Get shipping price" first.', 'info', 'Shipping price needed');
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
    notifyError(err.message, "Couldn't start checkout");
  }
}

function checkCheckoutRedirect(){
  const params = new URLSearchParams(window.location.search);
  const checkout = params.get('checkout');
  if (checkout === 'success') {
    setTimeout(() => notify("Your payment went through and the seller has been told to ship. We'll email you the tracking number as soon as it's on its way.", 'success', 'Order placed. Thank you!'), 400);
    pendingViewAfterInit = 'orders';
  } else if (checkout === 'cancel') {
    pendingCheckoutCancel = params.get('order');
    params.delete('order');
  }
  const promoted = params.get('promoted');
  if (promoted === 'success') setTimeout(() => notify('Your listing now shows first in Browse with a ★ Featured badge. It can take a few seconds to appear.', 'success', "You're featured!"), 400);
  if (promoted === 'cancel') setTimeout(() => notify('No payment was made. You can feature your listing any time from its page.', 'info', 'Promotion cancelled'), 400);
  if (['orders', 'browse'].includes(params.get('view'))) pendingViewAfterInit = params.get('view');
  if (params.get('view') === 'messages') { pendingViewAfterInit = 'messages'; pendingConversationId = params.get('c'); params.delete('c'); }
  const payouts = params.get('payouts');
  if (payouts === 'return') {
    pendingViewAfterInit = 'orders';
  } else if (payouts === 'refresh') {
    pendingPayoutsRefresh = true;
  }
  if (checkout || payouts || promoted || params.get('view')) {
    params.delete('promoted');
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
  input.value = ''; // so picking the same file again still works
  if (!file) return;
  if (!file.type.startsWith('video/')) { notify('Choose a video file for your Proof Run.', 'info', 'Video needed'); return; }
  if (file.size > 50 * 1024 * 1024) { notify('Videos can be up to 50 MB. Trim the clip to 10 to 20 seconds, or lower the recording quality, and try again.', 'info', 'Video too large'); return; }
  pendingProofFile = file;
  renderSellProof();
}
function renderSellProof(){
  document.getElementById('sell-proof-preview').innerHTML = pendingProofFile
    ? `<video src="${URL.createObjectURL(pendingProofFile)}" controls playsinline preload="metadata" class="edit-video"></video>
       <div class="edit-actions"><label class="btn btn-ghost edit-file">Replace video<input type="file" accept="video/*" onchange="onProofRunFileSelected(this)"></label><button type="button" class="link-btn danger" onclick="pendingProofFile = null; renderSellProof()">Remove video</button></div>`
    : '';
  document.getElementById('sell-proof-box').hidden = !!pendingProofFile;
}

async function handleListingSubmit(event){
  event.preventDefault();

  if (!Backend.isConfigured) {
    notifyError('Listing is down for a moment. Please try again shortly.', "Can't list right now");
    return;
  }
  if (!currentUser) {
    notify('Sign in or create a free account so the listing is tied to you.', 'info', 'Sign in to list gear');
    openAuthModal();
    return;
  }

  const f = event.target;
  if (!document.getElementById('sell-agree').checked) { notify('Tick the agreement box just above the Submit button.', 'info', 'One more step'); return; }
  const photoFiles = sellPhotos.map(p => p.file);
  if (!photoFiles.length) { notify('Add at least one photo. Listings with clear photos sell much faster.', 'info', 'Photos needed'); return; }
  if (!(await ensureUsername())) return;
  const category = f.querySelector('#sell-category').value;
  const discipline = f.querySelector('#sell-discipline').value;
  const brand = f.querySelector('#sell-brand').value;
  const modelSize = f.querySelector('#sell-model-size').value;
  const condition = f.querySelector('#sell-condition').value;
  const seasonsEl = f.querySelector('#sell-seasons-used');
  if (seasonsEl.value === '') { notify('Choose how many seasons it has been used.', 'info', 'Seasons used'); return; }
  const seasonsUsed = Number(seasonsEl.value);
  const seasonsLabel = seasonsEl.options[seasonsEl.selectedIndex].text;
  const price = parsePrice(f.querySelector('#sell-price').value);
  const suitSize = category === 'Race Suit' ? f.querySelector('#sell-suit-size').value : '';
  if (category === 'Race Suit' && !suitSize) { notify('Pick the suit size so buyers get an accurate fit score.', 'info', 'Suit size needed'); return; }
  const numOrNull = (id) => { const v = String(f.querySelector(id)?.value || '').replace(',', '.').trim(); if (!v) return null; const n = Number(v); return Number.isFinite(n) ? n : NaN; };
  const spec = {};
  if (category === 'Skis') {
    spec.lengthCm = numOrNull('#spec-ski-length'); spec.radiusM = numOrNull('#spec-ski-radius');
    if (!(spec.lengthCm >= 80 && spec.lengthCm <= 230)) { notify('Add the ski length in cm (for example 165).', 'info', 'Ski length needed'); return; }
    if (spec.radiusM != null && !(spec.radiusM >= 5 && spec.radiusM <= 60)) { notify('Turn radius should be in metres, for example 12.7. Or leave it blank.', 'info', 'Check the radius'); return; }
  }
  if (category === 'Boots') {
    spec.bootLength = numOrNull('#spec-boot-size'); spec.flex = numOrNull('#spec-boot-flex'); spec.lastMm = numOrNull('#spec-boot-last');
    if (!(spec.bootLength >= 15 && spec.bootLength <= 33)) { notify('Add the mondo boot size, for example 26.5.', 'info', 'Boot size needed'); return; }
    if (!(spec.flex >= 40 && spec.flex <= 200)) { notify('Add the boot flex, for example 130.', 'info', 'Flex needed'); return; }
    if (spec.lastMm != null && !(spec.lastMm >= 85 && spec.lastMm <= 110)) { notify('Last width is in mm, usually 92–100. Or leave it blank.', 'info', 'Check the last width'); return; }
  }
  if (category === 'Poles') {
    spec.poleLengthCm = numOrNull('#spec-pole-length');
    if (spec.poleLengthCm != null && !(spec.poleLengthCm >= 60 && spec.poleLengthCm <= 160)) { notify('Pole length should be in cm, for example 120. Or leave it blank.', 'info', 'Check the pole length'); return; }
  }
  Object.keys(spec).forEach(k => { if (spec[k] == null) delete spec[k]; });
  const notes = String(f.querySelector('#sell-fit-notes')?.value || '').trim().slice(0, 600);
  if (!brand.trim() || !modelSize.trim()) { notify('Add the brand and the model or size so buyers know exactly what it is.', 'info', 'Brand and model needed'); return; }
  if (!(price >= 1 && price <= 20000)) { notify('Enter your asking price in US dollars, for example 480 or 1,200.', 'info', 'Check the price'); return; }
  const contact = [`${brand} ${modelSize}`, notes].map(t => t.trim() ? ContactFilter.checkMessage(t) : { ok: true }).find(r => !r.ok);
  if (contact) { notify(`${contact.message.replace('in messages', 'in listings')} Buyers can message you on LockerRoom.`, 'info', 'Edit your listing text'); return; }
  const shipsTo = [];
  if (f.querySelector('#sell-ships-ca').checked) shipsTo.push('CA');
  if (f.querySelector('#sell-ships-us').checked) shipsTo.push('US');
  const pickup = PICKUP_ON && f.querySelector('#sell-pickup').checked;
  const pickupOnly = pickup && !shipsTo.length;
  if (!shipsTo.length && !pickup) { notify(PICKUP_ON ? 'Tick Canada, the US, local pickup, or any mix.' : 'Tick Canada, the US, or both.', 'info', 'How will buyers get it?'); return; }
  const v = (id) => f.querySelector(id).value.trim();
  const shipFrom = { city: v('#sf-city'), state: regionCode(v('#sf-state')), zip: v('#sf-zip').toUpperCase(), country: f.querySelector('#sf-country').value };
  if (shipFrom.city.length < 2 || shipFrom.state.length < 2) { notify('Add the city and province or state the gear is in.', 'info', 'Where is it?'); return; }
  const zipOk = shipFrom.country === 'CA' ? /^[A-Z]\d[A-Z][ -]?\d[A-Z]\d$/.test(shipFrom.zip) : /^\d{5}(-\d{4})?$/.test(shipFrom.zip);
  if (!pickupOnly && !zipOk) { notify(shipFrom.country === 'CA' ? 'Add your postal code, like M4V 1C4. It stays private.' : 'Add your ZIP code, like 13617. It stays private.', 'info', 'Postal code needed'); return; }
  const parcel = typicalBox(category, spec);

  const listing = {
    seller_name: `@${currentIdentity.username}`, // the database always stamps this from the seller's profile
    category,
    name: `${brand} ${modelSize}${spec.lengthCm ? ` ${spec.lengthCm}cm` : ''}${spec.bootLength ? ` ${spec.bootLength}` : ''}`.replace(/\s+/g, ' ').trim(),
    meta: `${discipline} · ${condition}`,
    price,
    parcel,
    ships_to: shipsTo,
    ...(PICKUP_ON ? { pickup } : {}),
    ship_from_region: `${shipFrom.city}, ${shipFrom.state}`,
    location: '',
    specs: [
      ['Discipline', discipline],
      ...(spec.lengthCm ? [['Length', `${spec.lengthCm} cm`]] : []),
      ...(spec.radiusM ? [['Turn radius', `${spec.radiusM} m`]] : []),
      ...(spec.bootLength ? [['Boot size (mondo)', String(spec.bootLength)]] : []),
      ...(spec.flex ? [['Flex', String(spec.flex)]] : []),
      ...(spec.lastMm ? [['Last width', `${spec.lastMm} mm`]] : []),
      ...(spec.poleLengthCm ? [['Pole length', `${spec.poleLengthCm} cm`]] : []),
      ...(suitSize ? [['Suit size', `${FitConfidence.SUIT_SIZES[suitSize].label} (fits ${FitConfidence.SUIT_SIZES[suitSize].min}–${FitConfidence.SUIT_SIZES[suitSize].max} cm)`]] : []),
      ['Condition', condition],
      ['Seasons used', seasonsLabel],
    ],
    raw: { category, discipline, seasonsUsed, ...spec, ...(suitSize ? { suitSize } : {}), ...(notes ? { notes } : {}) },
  };

  const submitBtn = document.getElementById('sell-submit');
  if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = 'Publishing…'; }
  try {
    const photos = await Backend.preparePhotos(photoFiles);
    if (!pickupOnly) await Backend.saveShipFrom(currentUser.id, shipFrom);
    const created = await Backend.createListing(currentUser.id, listing);
    try {
      await Backend.uploadListingPhotos(currentUser.id, created.id, photos);
    } catch (e) {
      // No photos means no listing: take it back down so trying again doesn't make two.
      await Backend.removeListing(created.id).catch(() => {});
      throw e;
    }
    if (pendingProofFile) {
      try { await Backend.uploadProofRun(currentUser.id, created.id, pendingProofFile); }
      catch (e) { console.error(e); notifyError(`Your listing is live, but the video didn't upload: ${e.message}`, 'Proof Run not added'); }
      pendingProofFile = null;
    }
    await loadListings();
    rerenderAll();
    notify("Racers can now find it in Browse. We'll email you the moment it sells.", 'success', 'Your gear is live');
    f.reset();
    toggleSuitSize();
    togglePickupFields();
    renderSellProof();
    sellPhotos = []; renderPhotoTiles('sell');
    switchView('listings');
    offerPayoutSetup();
  } catch (err) {
    notifyError(err.message, "Couldn't publish your listing");
  } finally {
    if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = 'Submit Listing'; }
  }
}

// Photo tiles with change, remove and cover controls. Used by the Sell form and Edit listing.
// Each photo is { url } when already saved, or { file, preview } when new. `list` names the array the buttons act on.
const MAX_PHOTOS = 6;
let sellPhotos = [];
function photoList(list){ return list === 'edit' ? editing.photos : sellPhotos; }
function renderPhotoTiles(list){
  document.getElementById(list === 'edit' ? 'edit-photos' : 'sell-photos-preview').innerHTML = photoList(list).map((p, i) => `<div class="edit-photo">
      <img src="${p.url ? mediaUrl(p.url) : p.preview}" alt="Photo ${i + 1}">
      <label class="edit-change edit-file">Change<input type="file" accept="image/jpeg,image/png,image/webp" aria-label="Change photo ${i + 1}" onchange="changePhoto('${list}', ${i}, this)"></label>
      ${i === 0 ? '<span class="edit-cover">Cover</span>' : `<button type="button" class="edit-cover" onclick="makeCover('${list}', ${i})">Make cover</button>`}
      <button type="button" class="edit-remove" aria-label="Remove photo ${i + 1}" onclick="dropPhoto('${list}', ${i})">&times;</button>
    </div>`).join('');
}
function isPhoto(file){ return /^image\/(jpeg|png|webp)$/.test(file.type); }
function addPhotos(list, input){
  const files = Array.from(input.files || []);
  const good = files.filter(isPhoto), photos = photoList(list), room = Math.max(0, MAX_PHOTOS - photos.length);
  if (good.length < files.length) notify('Photos need to be JPG, PNG or WebP files.', 'info', 'Some files were skipped');
  if (good.length > room) notify(`Listings can have up to ${MAX_PHOTOS} photos. Remove one to make room.`, 'info', 'Photo limit');
  good.slice(0, room).forEach(file => photos.push({ file, preview: URL.createObjectURL(file) }));
  input.value = '';
  renderPhotoTiles(list);
}
function changePhoto(list, i, input){
  const file = input.files && input.files[0];
  if (!file) return;
  if (!isPhoto(file)) { input.value = ''; notify('Photos need to be JPG, PNG or WebP files.', 'info', 'Choose a photo'); return; }
  photoList(list)[i] = { file, preview: URL.createObjectURL(file) };
  renderPhotoTiles(list);
}
function makeCover(list, i){ const p = photoList(list); p.unshift(p.splice(i, 1)[0]); renderPhotoTiles(list); }
function dropPhoto(list, i){ photoList(list).splice(i, 1); renderPhotoTiles(list); }

function showDetailPhoto(thumb){
  const stage = document.getElementById('photo-stage');
  stage.querySelector('img').src = thumb.dataset.src;
  stage.querySelector('.photo-blur').style.backgroundImage = `url('${thumb.dataset.src}')`;
  document.querySelectorAll('.detail-thumbs button').forEach(b => b.classList.toggle('active', b === thumb));
}
// Shapes the photo box to the first photo (within reason). It then stays put while flipping through the rest.
function fitPhotoStage(img){
  img.onload = null;
  if (img.naturalWidth) img.parentElement.style.aspectRatio = String(Math.min(1.5, Math.max(0.8, img.naturalWidth / img.naturalHeight)));
}
// Full-screen photos: arrows, swipe, Escape.
function openPhotoViewer(){
  const thumbs = [...document.querySelectorAll('.detail-thumbs button')];
  const urls = thumbs.length ? thumbs.map(t => t.dataset.src) : [document.querySelector('#photo-stage img').src];
  let n = Math.max(0, thumbs.findIndex(t => t.classList.contains('active')));
  const wrap = document.createElement('div');
  wrap.className = 'photo-viewer';
  wrap.setAttribute('role', 'dialog'); wrap.setAttribute('aria-modal', 'true'); wrap.setAttribute('aria-label', 'Photos');
  wrap.innerHTML = `<img alt=""><button type="button" class="pv-close" aria-label="Close">×</button>${urls.length > 1 ? '<button type="button" class="pv-nav pv-prev" aria-label="Previous photo">‹</button><button type="button" class="pv-nav pv-next" aria-label="Next photo">›</button><span class="pv-count"></span>' : ''}`;
  document.body.appendChild(wrap);
  const img = wrap.querySelector('img'), count = wrap.querySelector('.pv-count');
  const show = (k) => { n = (k + urls.length) % urls.length; img.src = urls[n]; img.alt = `Photo ${n + 1} of ${urls.length}`; if (count) count.textContent = `${n + 1} / ${urls.length}`; if (thumbs[n]) showDetailPhoto(thumbs[n]); };
  const onKey = (e) => { if (e.key === 'Escape') close(); else if (urls.length > 1 && e.key === 'ArrowRight') show(n + 1); else if (urls.length > 1 && e.key === 'ArrowLeft') show(n - 1); };
  const close = () => { document.removeEventListener('keydown', onKey); window.removeEventListener('popstate', close); wrap.remove(); const s = document.getElementById('photo-stage'); if (s) s.focus({ preventScroll: true }); };
  document.addEventListener('keydown', onKey); window.addEventListener('popstate', close);
  if (urls.length > 1) { wrap.querySelector('.pv-prev').onclick = () => show(n - 1); wrap.querySelector('.pv-next').onclick = () => show(n + 1); }
  wrap.querySelector('.pv-close').onclick = close;
  wrap.addEventListener('click', e => { if (e.target === wrap) close(); });
  let x0 = null;
  wrap.addEventListener('touchstart', e => { x0 = e.touches.length === 1 ? e.touches[0].clientX : null; }, { passive: true });
  wrap.addEventListener('touchend', e => { if (x0 === null || urls.length < 2) return; const dx = e.changedTouches[0].clientX - x0; if (Math.abs(dx) > 50) show(n + (dx < 0 ? 1 : -1)); x0 = null; });
  show(n);
  wrap.querySelector('.pv-close').focus();
}

async function removeMyListing(listingId){
  if (!(await askConfirm('Remove this listing?', "Buyers won't see it anymore. You can put it back up from My Listings.", { confirmText: 'Remove listing', danger: true }))) return;
  try {
    await Backend.removeListing(listingId);
    await loadListings();
    rerenderAll();
    switchView('listings');
    notify('Your listing has been taken down.', 'success', 'Listing removed');
  } catch (e) { notifyError(e.message, "Couldn't remove the listing"); }
}

// "Message Seller" on a listing: write the first message in a small dialog.
async function askAboutListing(id){
  const l = listings.find(x => String(x.id) === String(id));
  if (!currentUser) { openAuthModal(); notify('Sign in or create a free account to message the seller.', 'info', 'Message the seller'); return; }
  const text = await composeMessageDialog(l);
  if (text === null) return;
  try {
    const { conversationId } = await sendWithAgeCheck({ action: 'start', listingId: id, body: text });
    pendingConversationId = conversationId;
    switchView('messages');
    notify("We'll email you when the seller replies.", 'success', 'Message sent');
  } catch (e) { notifyError(e.message, "Couldn't send your message"); }
}

// Share sheet for a listing: a story-sized picture plus the link.
async function shareListing(id){
  const l = listings.find(x => String(x.id) === String(id)); // the public price, never an agreed one
  const url = `${window.location.origin}/l/${id}`;
  if (!l) { try { await navigator.clipboard.writeText(url); notify('Paste it anywhere.', 'success', 'Link copied'); } catch (e) { notify(url, 'info', 'Copy this link'); } return; }
  const wrap = document.createElement('div');
  wrap.className = 'ui-dialog-backdrop';
  wrap.innerHTML = `<div class="ui-dialog share-dialog" role="dialog" aria-modal="true" aria-label="Share this listing">
    <div class="story-preview" aria-live="polite"><span>Making your story image…</span></div>
    <div class="share-side">
      <h3>Share this listing</h3>
      <div class="share-how"></div>
      <button class="btn btn-primary share-main" type="button" disabled>Share to Instagram</button>
      <button class="btn btn-ghost share-copy" type="button">Copy link</button>
      ${navigator.share ? '<button class="btn btn-ghost share-link-out" type="button">Send the link</button>' : ''}
      <button class="link-btn ui-cancel" type="button">Close</button>
    </div>
  </div>`;
  document.body.appendChild(wrap);
  const $ = (q) => wrap.querySelector(q);
  let imgUrl = null;
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  const close = () => { wrap.remove(); document.removeEventListener('keydown', onKey); if (imgUrl) URL.revokeObjectURL(imgUrl); };
  document.addEventListener('keydown', onKey);
  $('.ui-cancel').onclick = close;
  wrap.addEventListener('click', e => { if (e.target === wrap) close(); });
  const copy = () => navigator.clipboard ? navigator.clipboard.writeText(url).then(() => true, () => false) : Promise.resolve(false);
  $('.share-copy').onclick = async () => { if (await copy()) notify('Paste it in a Link sticker, text or group chat.', 'success', 'Link copied'); else notify(url, 'info', 'Copy this link'); };
  if ($('.share-link-out')) $('.share-link-out').onclick = () => navigator.share({ title: `${l.name} on LockerRoom`, url }).catch(() => {});

  const main = $('.share-main'), how = $('.share-how');
  try {
    const blob = await StoryImage.make({
      name: l.name, photo: l.photos && l.photos[0] ? mediaUrl(l.photos[0]) : null, meta: l.meta,
      price: fmtMoney(totalWithFee(l.price)), was: l.wasPrice ? fmtMoney(totalWithFee(l.wasPrice)) : null, proof: !!l.proof,
    });
    if (!wrap.isConnected) return;
    imgUrl = URL.createObjectURL(blob);
    $('.story-preview').innerHTML = `<img src="${imgUrl}" alt="Story image for ${esc(l.name)}"><span class="sticker-spot">Link sticker goes here</span>`;
    const fileName = `lockerroom-${(l.name || 'gear').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'gear'}.jpg`;
    const file = new File([blob], fileName, { type: 'image/jpeg' });
    const touch = window.matchMedia('(pointer: coarse)').matches;
    if (touch && navigator.canShare && navigator.canShare({ files: [file] })) {
      how.innerHTML = `<ol class="share-steps"><li>Tap the button, then pick <b>Instagram</b> and <b>Story</b>.</li><li>In Instagram, tap the <b>sticker icon</b>, choose <b>Link</b> and paste. <span class="share-copied">We copy the link for you.</span></li><li>Drag the sticker to the spot shown and post. Anyone who taps it lands on this listing.</li></ol>`;
      main.onclick = () => { copy().then(done => { $('.share-copied').textContent = done ? '✓ Link copied.' : 'Tap Copy link below first.'; }); navigator.share({ files: [file] }).catch(e => { if (e.name !== 'AbortError') notify('Press and hold the image to save it, then add it to your story.', 'info', "Couldn't open sharing"); }); };
    } else {
      how.innerHTML = touch
        ? 'Save the image and add it to your story. Then tap <b>Copy link</b>, add a <b>Link sticker</b> in Instagram and paste. Anyone who taps it lands on this listing.'
        : '<b>Posting to your story? Do this on your phone.</b> Open this listing there and tap Share. The tappable link has to be added in the Instagram app.';
      main.textContent = 'Save image';
      main.onclick = () => { const a = document.createElement('a'); a.href = imgUrl; a.download = fileName; document.body.appendChild(a); a.click(); a.remove(); };
    }
    main.disabled = false;
  } catch (e) {
    console.error(e);
    if (!wrap.isConnected) return;
    $('.story-preview').remove(); main.remove();
    how.textContent = "The story image couldn't be made, but you can still share the link.";
  }
}

async function promoteListing(listingId){
  const l = listings.find(x => String(x.id) === String(listingId));
  const days = await pickPromotion(l);
  if (!days) return;
  try {
    const { url } = await api('/api/promote', { method: 'POST', body: JSON.stringify({ listingId, days }) });
    window.location.href = url;
  } catch (e) { notifyError(e.message, "Couldn't start the promotion"); }
}

function pickPromotion(l){
  return new Promise(resolve => {
    const wrap = document.createElement('div');
    wrap.className = 'ui-dialog-backdrop';
    wrap.innerHTML = `<div class="ui-dialog" role="dialog" aria-modal="true">
      <h3>Feature this listing</h3>
      <p>${l && l.featured ? `Already featured until ${fmtDate(l.featuredUntil)}. Extra days are added on top. ` : ''}Featured listings show first in Browse with a ★ Featured badge, so more racers see them.</p>
      <div class="promo-options">
        <button class="promo-option" data-days="7"><b>7 days</b><span>$5</span></button>
        <button class="promo-option best" data-days="14"><b>14 days</b><span>$9</span><em>Best value</em></button>
      </div>
      <div class="ui-dialog-actions"><button class="btn btn-ghost ui-cancel" type="button">Not now</button></div>
    </div>`;
    document.body.appendChild(wrap);
    const done = (v) => { wrap.remove(); resolve(v); };
    wrap.querySelectorAll('.promo-option').forEach(b => b.onclick = () => done(Number(b.dataset.days)));
    wrap.querySelector('.ui-cancel').onclick = () => done(null);
    wrap.addEventListener('click', e => { if (e.target === wrap) done(null); });
  });
}

/* ---------------- My Listings ---------------- */
const REGION_CODES = { alberta:'AB', 'british columbia':'BC', manitoba:'MB', 'new brunswick':'NB', newfoundland:'NL', 'newfoundland and labrador':'NL', 'nova scotia':'NS', ontario:'ON', 'prince edward island':'PE', quebec:'QC', 'québec':'QC', saskatchewan:'SK', yukon:'YT', alabama:'AL', alaska:'AK', arizona:'AZ', arkansas:'AR', california:'CA', colorado:'CO', connecticut:'CT', delaware:'DE', florida:'FL', georgia:'GA', hawaii:'HI', idaho:'ID', illinois:'IL', indiana:'IN', iowa:'IA', kansas:'KS', kentucky:'KY', louisiana:'LA', maine:'ME', maryland:'MD', massachusetts:'MA', michigan:'MI', minnesota:'MN', mississippi:'MS', missouri:'MO', montana:'MT', nebraska:'NE', nevada:'NV', 'new hampshire':'NH', 'new jersey':'NJ', 'new mexico':'NM', 'new york':'NY', 'north carolina':'NC', 'north dakota':'ND', ohio:'OH', oklahoma:'OK', oregon:'OR', pennsylvania:'PA', 'rhode island':'RI', 'south carolina':'SC', 'south dakota':'SD', tennessee:'TN', texas:'TX', utah:'UT', vermont:'VT', virginia:'VA', washington:'WA', 'west virginia':'WV', wisconsin:'WI', wyoming:'WY' };
function regionCode(v){ const s = String(v || '').trim(); return REGION_CODES[s.toLowerCase()] || s.toUpperCase(); }

let myListings = [];
const LISTING_STATUS = { active: ['For sale', 'good'], reserved: ['Buyer checking out', 'warn'], sold: ['Sold', ''], removed: ['Taken down', ''] };

async function loadMyListings(){
  if (!currentUser) { openAuthModal(); return; }
  const who = currentUser.id;
  const el = document.getElementById('my-listings');
  let rows;
  try { rows = await Backend.getMyListings(who); }
  catch (e) { el.innerHTML = `<p class="muted">Couldn't load your listings. Try again in a moment.</p>`; return; }
  if (!currentUser || currentUser.id !== who) return;
  myListings = rows;
  if (!rows.length) {
    el.innerHTML = `<div class="empty-state"><h3>Nothing listed yet</h3><p>List a pair of skis, boots, a suit or anything else you race in. It's free.</p><button class="btn btn-primary" onclick="switchView('sell')">List Your Gear</button></div>`;
    return;
  }
  const order = { active: 0, reserved: 0, sold: 1, removed: 2 };
  rows.sort((a, b) => (order[a.status] ?? 3) - (order[b.status] ?? 3));
  el.innerHTML = rows.map(renderMyListing).join('');
}

function renderMyListing(r){
  const [label, cls] = LISTING_STATUS[r.status] || [r.status, ''];
  const cover = r.photos && r.photos[0];
  const was = Number(r.previous_price) > Number(r.price) ? ` <s class="was-price">${fmtMoney(r.previous_price)}</s>` : '';
  const featured = r.featured_until && Date.parse(r.featured_until) > Date.now();
  const ghost = 'class="btn btn-ghost" style="color:var(--navy); border-color:var(--frost);"';
  const actions = r.status === 'active' ? `
      <button class="btn btn-primary" onclick="openEditListing('${r.id}')">Edit</button>
      <button ${ghost} onclick="showDetail('${r.id}')">View</button>
      <button ${ghost} onclick="shareListing('${r.id}')">Share</button>
      <button ${ghost} onclick="promoteListing('${r.id}')">${featured ? 'Extend feature' : '★ Feature'}</button>
      <button class="link-btn danger" onclick="removeMyListing('${r.id}')">Take down</button>`
    : r.status === 'removed' && r.name ? `<button ${ghost} onclick="relistMyListing('${r.id}')">Put back up</button>`
    : r.status === 'sold' ? `<button ${ghost} onclick="switchView('orders')">View order</button>` : '';
  return `<div class="my-listing${r.status === 'removed' ? ' is-off' : ''}">
    <div class="my-listing-photo" ${cover ? `style="background-image:url('${mediaUrl(cover)}')"` : ''}></div>
    <div class="my-listing-info">
      <span class="order-status ${cls}">${esc(label)}</span>
      <h4>${esc(r.name || 'Untitled listing')}</h4>
      <div class="order-meta">Your price: <b>${fmtMoney(r.price)}</b>${was} · Listed ${fmtDate(r.created_at)}${r.has_proof_run ? ' · Proof Run' : ''}${featured ? ` · ★ Featured until ${fmtDate(r.featured_until)}` : ''}</div>
      ${r.status === 'reserved' ? '<div class="order-meta">Someone is paying right now, so it can\'t be edited. It comes back if they don\'t finish.</div>' : ''}
      ${r.status === 'active' && !r.has_proof_run ? `<div class="order-meta"><button class="link-btn" onclick="openEditListing('${r.id}', 'edit-proof')">Add a Proof Run video</button></div>` : ''}
    </div>
    <div class="my-listing-actions">${actions}</div>
  </div>`;
}

async function relistMyListing(id){
  try {
    await Backend.updateListing(id, { status: 'active' });
    await loadListings(); rerenderAll(); loadMyListings();
    notify('Racers can find it in Browse again.', 'success', 'Back up for sale');
  } catch (e) { notifyError(e.message, "Couldn't put it back up"); }
}

const SEASON_OPTIONS = [['0', 'Never used'], ['0.5', 'Less than 1'], ['1', '1'], ['2', '2'], ['3', '3'], ['4', '4'], ['5', '5 or more']];
const CONDITIONS = ['Like New', 'Light Race Wear', 'Moderate Race Wear', 'Well Raced'];

async function openEditListing(id, focusId){
  if (!currentUser) { openAuthModal(); return; }
  let r;
  try { r = (await Backend.getMyListings(currentUser.id)).find(x => String(x.id) === String(id)); }
  catch (e) { notifyError(e.message, "Couldn't open the listing"); return; }
  if (!r) return;
  if (r.status !== 'active') { notify(r.status === 'reserved' ? 'A buyer is checking out right now. Try again in a few minutes.' : 'Only listings that are for sale can be edited.', 'info', "Can't edit this one"); return; }
  const clips = r.has_proof_run ? await Backend.getProofRunsForListing(id) : [];
  // photos: { url } for ones already saved, { file, preview } for new ones
  editing = { row: r, photos: (r.photos || []).map(url => ({ url })), clip: clips[0] ? clips[0].video_url : null, newVideo: null, removeVideo: false };
  const raw = r.raw || {};
  const specValue = (name) => ((r.specs || []).find(s => s[0] === name) || [])[1];
  const condition = specValue('Condition') || String(r.meta || '').split(' · ')[1] || '';
  const ships = r.ships_to || [];
  const opt = (value, label, on) => `<option value="${esc(value)}"${on ? ' selected' : ''}>${esc(label)}</option>`;
  document.getElementById('edit-listing').innerHTML = `
    <form class="sell-form" onsubmit="saveListingEdits(event)">
      <div class="full"><label for="edit-name">Title</label><input type="text" id="edit-name" maxlength="120" value="${esc(r.name)}">
        <p class="field-hint">Wrong category or size? Take it down and list it again so fit scores stay right.</p></div>
      <div><label for="edit-price">Asking price (USD)</label><input type="text" inputmode="decimal" id="edit-price" value="${esc(Number(r.price))}" oninput="showDropPreview()">
        <p class="field-hint" id="edit-drop"></p></div>
      <div><label for="edit-condition">Condition</label><select id="edit-condition">${CONDITIONS.map(c => opt(c, c, c === condition)).join('')}</select></div>
      <div><label for="edit-seasons">Seasons used</label><select id="edit-seasons">${raw.seasonsUsed == null ? opt('', 'Choose…', true) : ''}${SEASON_OPTIONS.map(([v, l]) => opt(v, l, raw.seasonsUsed != null && Number(v) === Number(raw.seasonsUsed))).join('')}</select></div>
      <div class="full ship-fields"><label>How buyers get it</label>
        <div class="ship-to-checks">
          <label><input type="checkbox" id="edit-ca" ${ships.includes('CA') ? 'checked' : ''}> Ship to Canada</label>
          <label><input type="checkbox" id="edit-us" ${ships.includes('US') ? 'checked' : ''}> Ship to the US</label>
          ${PICKUP_ON ? `<label><input type="checkbox" id="edit-pickup" ${r.pickup ? 'checked' : ''}> Local pickup</label>` : ''}
        </div></div>
      <div class="full"><label for="edit-notes">Notes for buyers</label><textarea rows="4" id="edit-notes" maxlength="600">${esc(raw.notes || '')}</textarea></div>
      <div class="full" id="edit-media"><label>Photos</label>
        <div id="edit-photos" class="edit-photos"></div>
        <label class="btn btn-ghost edit-file">Add photos<input type="file" id="edit-photo-input" accept="image/jpeg,image/png,image/webp" multiple onchange="addPhotos('edit', this)"></label>
        <p class="field-hint">Up to 6. The first one is the cover. Buyers see your changes once you save.</p></div>
      <div class="full" id="edit-proof"><label>Proof Run video</label><div id="edit-proof-box"></div></div>
      <div class="full edit-actions"><button class="btn btn-primary" type="submit" id="edit-save">Save changes</button><button class="btn btn-ghost" type="button" style="color:var(--navy); border-color:var(--frost);" onclick="switchView('listings')">Cancel</button></div>
    </form>`;
  renderPhotoTiles('edit'); renderEditProof(); showDropPreview();
  switchView('edit');
  if (focusId) document.getElementById(focusId)?.scrollIntoView({ block: 'center' });
}

// Mirrors the database rule (track_price_drop), so sellers know what buyers will see.
function showDropPreview(){
  const out = document.getElementById('edit-drop');
  const now = Number(editing.row.price);
  const next = parsePrice(document.getElementById('edit-price').value);
  if (!(next >= 1) || next === now) { out.textContent = 'Lower it and buyers see the old price crossed out.'; return; }
  const raised = editing.row.price_raised_at && Date.now() - Date.parse(editing.row.price_raised_at) < 14 * 86400000;
  if (next > now) out.textContent = "Raising the price. If you lower it again within 14 days, it won't show as a price drop.";
  else if (raised) out.textContent = "You raised this price in the last 14 days, so it won't show as a price drop.";
  else if (next < now * 0.3) out.textContent = "That's a very big change, so it saves as a correction, not a price drop.";
  else { const was = Number(editing.row.previous_price) > now ? Number(editing.row.previous_price) : now; out.innerHTML = `Buyers will see <b>${fmtMoney(totalWithFee(next))}</b> <s class="was-price">${fmtMoney(totalWithFee(was))}</s> with a Price drop badge.`; }
}

function renderEditProof(){
  const box = document.getElementById('edit-proof-box');
  const src = editing.newVideo ? editing.newVideo.preview : !editing.removeVideo && editing.clip ? mediaUrl(editing.clip) : null;
  if (!src && editing.removeVideo && editing.clip) {
    box.innerHTML = `<p class="field-hint" style="margin-top:0;">The video will be deleted when you save.</p>
      <div class="edit-actions"><button type="button" class="link-btn" onclick="editing.removeVideo = false; renderEditProof()">Undo</button><label class="btn btn-ghost edit-file">Add a different video<input type="file" accept="video/*" onchange="pickEditVideo(this)"></label></div>`;
    return;
  }
  box.innerHTML = `${src ? `<video src="${src}" controls playsinline preload="metadata" class="edit-video"></video>` : '<p class="field-hint" style="margin-top:0;">Show this exact gear being skied. 10 to 20 seconds is plenty (up to 50 MB).</p>'}
    <div class="edit-actions"><label class="btn btn-ghost edit-file">${src ? 'Replace video' : 'Add a video'}<input type="file" accept="video/*" onchange="pickEditVideo(this)"></label>
    ${src ? '<button type="button" class="link-btn danger" onclick="clearEditVideo()">Remove video</button>' : ''}</div>`;
}
function pickEditVideo(input){
  const file = input.files && input.files[0];
  if (!file) return;
  if (!file.type.startsWith('video/')) { notify('Choose a video file for your Proof Run.', 'info', 'Video needed'); return; }
  if (file.size > 50 * 1024 * 1024) { notify('Videos can be up to 50 MB. Trim the clip to 10 to 20 seconds and try again.', 'info', 'Video too large'); return; }
  editing.newVideo = { file, preview: URL.createObjectURL(file) }; editing.removeVideo = false;
  renderEditProof();
}
function clearEditVideo(){ editing.newVideo = null; editing.removeVideo = true; renderEditProof(); }

async function saveListingEdits(event){
  event.preventDefault();
  const r = editing.row;
  const val = (id) => document.getElementById(id).value.trim();
  const on = (id) => !!document.getElementById(id)?.checked;
  const name = val('edit-name').replace(/\s+/g, ' ');
  if (name.length < 2) { notify('Give your listing a title, like "Atomic Redster S9 165cm".', 'info', 'Title needed'); return; }
  const price = parsePrice(val('edit-price'));
  if (!(price >= 1 && price <= 20000)) { notify('Enter your asking price in US dollars, for example 480 or 1,200.', 'info', 'Check the price'); return; }
  const seasons = document.getElementById('edit-seasons');
  if (seasons.value === '') { notify('Choose how many seasons it has been used.', 'info', 'Seasons used'); return; }
  if (!editing.photos.length) { notify('Keep at least one photo.', 'info', 'Photo needed'); return; }
  const notes = val('edit-notes');
  const contact = [name, notes].map(t => t ? ContactFilter.checkMessage(t) : { ok: true }).find(x => !x.ok);
  if (contact) { notify(`${contact.message.replace('in messages', 'in listings')} Buyers can message you on LockerRoom.`, 'info', 'Edit your listing text'); return; }
  const ships_to = [on('edit-ca') && 'CA', on('edit-us') && 'US'].filter(Boolean);
  const pickup = PICKUP_ON ? on('edit-pickup') : !!r.pickup;
  if (!ships_to.length && !pickup) { notify('Tick at least one way for buyers to get it.', 'info', 'How will buyers get it?'); return; }

  const btn = document.getElementById('edit-save');
  btn.disabled = true; btn.textContent = 'Saving…';
  try {
    // A pickup-only listing never gave a postal code; shipping needs one to be priced.
    if (ships_to.length && !(await Backend.getShipFrom(currentUser.id))) {
      const zip = String(await askInput('Where does it ship from?', 'Add your postal or ZIP code so buyers get a shipping price. It stays private.', { placeholder: 'M4V 1C4 or 13617', confirmText: 'Continue' }) || '').trim().toUpperCase();
      const country = /^[A-Z]\d[A-Z][ -]?\d[A-Z]\d$/.test(zip) ? 'CA' : /^\d{5}(-\d{4})?$/.test(zip) ? 'US' : null;
      const [city, state] = String(r.ship_from_region || '').split(',').map(x => x.trim());
      if (!country || !city || !state) throw new Error('A valid postal or ZIP code is needed to offer shipping.');
      await Backend.saveShipFrom(currentUser.id, { city, state: regionCode(state), zip, country });
    }
    const blobs = await Backend.preparePhotos(editing.photos.filter(p => p.file).map(p => p.file));
    const uploaded = await Backend.uploadPhotoFiles(currentUser.id, r.id, blobs);
    const photos = editing.photos.map(p => p.url || uploaded.shift());

    const condition = val('edit-condition');
    const seasonsLabel = seasons.options[seasons.selectedIndex].text;
    const specs = (r.specs || []).filter(s => !['Condition', 'Seasons used', 'Races Used'].includes(s[0])).concat([['Condition', condition], ['Seasons used', seasonsLabel]]);
    const raw = { ...(r.raw || {}), seasonsUsed: Number(seasons.value) };
    delete raw.racesUsed;
    if (notes) raw.notes = notes; else delete raw.notes;
    const discipline = raw.discipline || String(r.meta || '').split(' · ')[0];
    const saved = await Backend.updateListing(r.id, { name, price, specs, raw, photos, ships_to, meta: [discipline, condition].filter(Boolean).join(' · '), ...(PICKUP_ON ? { pickup } : {}) });
    Backend.deleteFiles('listing-photos', (r.photos || []).filter(u => !photos.includes(u)));

    let videoError = null;
    try {
      if (editing.newVideo) { const url = await Backend.uploadProofRun(currentUser.id, r.id, editing.newVideo.file); await Backend.removeProofRuns(r.id, url); }
      else if (editing.removeVideo && editing.clip) await Backend.removeProofRuns(r.id);
    } catch (e) { console.error(e); videoError = e; }

    await loadListings(); rerenderAll();
    switchView('listings');
    if (videoError) notifyError(`Everything else is saved, but the video wasn't: ${videoError.message}`, 'Proof Run not saved');
    else if (Number(saved.previous_price) > Number(saved.price) && Number(saved.price) < Number(r.price)) notify(`Buyers now see ${fmtMoney(totalWithFee(saved.price))} with the old price crossed out.`, 'success', 'Price drop is live');
    else notify('Your listing is up to date.', 'success', 'Changes saved');
  } catch (e) { notifyError(e.message, "Couldn't save your changes"); }
  finally { btn.disabled = false; btn.textContent = 'Save changes'; }
}

/* ---------------- Seller fee rate ---------------- */
const PARCEL_PRESETS = {
  'Skis': [190, 30, 15, 7], 'Boots': [45, 38, 30, 6], 'Race Suit': [40, 30, 10, 1],
  'Poles': [140, 15, 10, 2], 'Protection': [60, 40, 20, 3],
};
function toggleCategoryFields(){
  const cat = document.getElementById('sell-category')?.value;
  let any = false;
  document.querySelectorAll('.spec-group').forEach(g => { const on = g.dataset.cat === cat; g.style.display = on ? '' : 'none'; any = any || on; });
  const wrap = document.querySelector('.spec-fields'); if (wrap) wrap.style.display = any ? '' : 'none';
  const model = document.getElementById('sell-model-size');
  if (model) model.placeholder = ({ 'Race Suit': 'e.g. World Cup GS suit, 2024', Boots: 'e.g. RS 130 ZB', Poles: 'e.g. Speed Carbon GS' })[cat] || 'e.g. Redster S9 FIS';
}
const toggleSuitSize = toggleCategoryFields; // older name, still called in a few places

// A typical box for this gear, used to price shipping before anyone has packed it.
// Skis and poles are sized from the length the seller typed.
function typicalBox(category, spec = {}){
  const [length, width, height, weight] = PARCEL_PRESETS[category];
  const gear = category === 'Skis' ? spec.lengthCm : category === 'Poles' ? spec.poleLengthCm : null;
  return { length: gear ? Math.ceil((gear + 12) / 5) * 5 : length, width, height, weight };
}
async function prefillShipFrom(){
  if (!currentUser) return;
  const a = await Backend.getShipFrom(currentUser.id);
  if (!a) return;
  const set = (id, val) => { const el = document.getElementById(id); if (el && !el.value && val) el.value = val; };
  set('sf-city', a.city); set('sf-state', a.state); set('sf-zip', a.zip);
  const c = document.getElementById('sf-country'); if (c && a.country) c.value = a.country;
}

// Pickup-only listings don't need a box size or a full address.
function togglePickupFields(){
  const wrap = document.getElementById('sell-pickup-wrap');
  if (!wrap) return;
  wrap.hidden = !PICKUP_ON;
  const on = PICKUP_ON && document.getElementById('sell-pickup').checked;
  const only = on && !document.getElementById('sell-ships-ca').checked && !document.getElementById('sell-ships-us').checked;
  document.getElementById('sell-pickup-hint').hidden = !on;
  document.querySelectorAll('.ship-fields .ship-only').forEach(el => { el.hidden = only; });
  document.querySelectorAll('.ship-fields .pickup-only').forEach(el => { el.hidden = !only; });
}
['sell-ships-ca', 'sell-ships-us'].forEach(id => document.getElementById(id)?.addEventListener('change', togglePickupFields));

async function updateSellFeeRate(){
  togglePickupFields();
  toggleSuitSize();
  prefillShipFrom();
  const box = document.getElementById('sell-fee-rate');
  if (!box) return;
  renderSellIdentity();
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

// After listing: payouts can wait, but it's worth offering while they're here.
async function offerPayoutSetup(){
  const status = await getPayoutStatus();
  if (!status || status.ready) return;
  if (await askConfirm('Want to set up payouts now?', "You'll need a bank account connected through Stripe to get paid. It takes about 5 minutes, and you can do it now or after your gear sells.", { confirmText: 'Set up now', cancelText: 'Later' })) switchView('orders');
}

async function startPayoutOnboarding(){
  const countryEl = document.getElementById('payout-country');
  const country = countryEl ? countryEl.value : undefined;
  if (countryEl && !country) { notify('Choose the country your bank account is in.', 'info', 'Bank country needed'); return; }
  if (countryEl && !(await askConfirm(`Bank in ${country === 'CA' ? 'Canada' : 'the United States'}?`, "Stripe can't change the country later, so double-check before continuing.", { confirmText: 'Continue to Stripe' }))) return;
  try {
    const { url } = await api('/api/payouts', { method: 'POST', body: JSON.stringify({ action: 'onboard', country }) });
    window.location.href = url;
  } catch (e) { notifyError(e.message, "Couldn't open payout setup"); switchView('orders'); }
}

async function restartPayoutCountry(country){
  if (!(await askConfirm('Start over?', `Set up payouts again with a bank in ${country === 'CA' ? 'Canada' : 'the United States'}.`, { confirmText: 'Start over' }))) return;
  try {
    const { url } = await api('/api/payouts', { method: 'POST', body: JSON.stringify({ action: 'onboard', country }) });
    window.location.href = url;
  } catch (e) { notifyError(e.message, "Couldn't restart payout setup"); }
}

async function openPayoutDashboard(){
  try {
    const { url } = await api('/api/payouts', { method: 'POST', body: JSON.stringify({ action: 'dashboard' }) });
    window.open(url, '_blank', 'noopener');
  } catch (e) { notifyError(e.message, "Couldn't open your payouts"); }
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
  pickup_paid:    ['Paid, waiting for pickup', 'warn'],
  pickup_shipped: ['Picked up', 'good'],
  releasing: ['Paying seller', 'warn'],
  released:  ['Complete', 'good'],
  problem:   ['Problem reported', 'bad'],
  refunded:  ['Refunded', 'bad'],
};
function orderStatusKey(o){ return o.fulfillment === 'pickup' && ['paid', 'shipped'].includes(o.status) ? `pickup_${o.status}` : o.status; }
function statusChip(status){
  const [label, cls] = STATUS_LABELS[status] || [status, ''];
  return `<span class="order-status ${cls}">${esc(label)}</span>`;
}

function renderPayoutsPanel(status, sales = []){
  const el = document.getElementById('payouts-panel');
  if (!status) { el.innerHTML = `<p class="muted">Couldn't load payout status. Try again in a moment.</p>`; return; }
  if (status.ready) {
    el.innerHTML = `<p><b>Payouts are set up.</b> When your gear sells and the buyer confirms delivery, the money goes to your bank through Stripe.</p>
      <div class="payouts-row"><button class="btn btn-dark" onclick="openPayoutDashboard()">View payouts on Stripe</button></div>`;
    return;
  }
  const owed = sales.filter(o => ['paid', 'shipped'].includes(o.status)).length;
  const owedHtml = owed ? `<p class="payouts-owed"><b>You have ${owed === 1 ? 'a sale' : `${owed} sales`} waiting on this.</b> We're holding your money and can't send it until your bank is connected.</p>` : '';
  if (status.connected) {
    const other = status.country === 'CA' ? 'US' : 'CA';
    el.innerHTML = `${owedHtml}<p><b>Payout setup isn't finished.</b> Stripe still needs a few details before you can get paid.</p>
      <div class="payouts-row"><button class="btn btn-primary" onclick="startPayoutOnboarding()">Finish payout setup</button></div>
      <p class="muted" style="margin-top:10px; font-size:13px;">Bank country: ${status.country === 'CA' ? 'Canada' : 'United States'}. Wrong country?
        <a href="#" onclick="event.preventDefault(); restartPayoutCountry('${other}')">Start over with ${other === 'CA' ? 'Canada' : 'the United States'}</a></p>`;
  } else {
    el.innerHTML = `${owedHtml}<p>To get paid, connect a bank account through Stripe. You can list gear first and do this any time before your payout is due. LockerRoom keeps a 9% fee (5% for verified teams) and you get the rest.</p>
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
  return `<div><b>Ship to:</b> ${esc(s.name)}, ${esc([a.line1, a.line2, a.city, a.state, a.postal_code, a.country].filter(Boolean).join(', '))}${s.phone ? `<br><b>Phone for the label:</b> ${esc(s.phone)}` : ''}</div>`;
}
const CARRIERS = { canada_post: 'Canada Post', ups: 'UPS', fedex: 'FedEx', purolator: 'Purolator', usps: 'USPS', dhl_express: 'DHL Express', other: 'Other carrier' };
const TRACK_LABELS = { PRE_TRANSIT: 'Label created, waiting for pickup', TRANSIT: 'In transit', DELIVERED: 'Delivered', RETURNED: 'Returned to sender', FAILURE: 'Delivery problem', UNKNOWN: 'Waiting for the carrier to scan it', MISMATCH: 'Check the tracking number' };
const TRACK_LINKS = {
  canada_post: 'https://www.canadapost-postescanada.ca/track-reperage/en#/search?searchFor=',
  ups: 'https://www.ups.com/track?tracknum=', fedex: 'https://www.fedex.com/fedextrack/?trknbr=',
  usps: 'https://tools.usps.com/go/TrackConfirmAction?tLabels=', purolator: 'https://www.purolator.com/en/shipping/tracker?pin=',
};
function carrierLabel(c){ return CARRIERS[c] || (c === 'shippo' ? 'Test carrier' : (c || '')); }
function tracking(o){
  if (!o.tracking_number) return '';
  const st = o.tracking_carrier === 'other' ? 'Not tracked by LockerRoom'
    : (o.tracking_status ? (TRACK_LABELS[o.tracking_status] || o.tracking_status) : 'Checking with the carrier…');
  const cls = o.tracking_status === 'DELIVERED' ? 'good' : (['RETURNED','FAILURE','MISMATCH'].includes(o.tracking_status) ? 'bad' : '');
  const link = TRACK_LINKS[o.tracking_carrier];
  const number = link ? `<a href="${link}${encodeURIComponent(o.tracking_number)}" target="_blank" rel="noopener">${esc(o.tracking_number)}</a>` : esc(o.tracking_number);
  return `<div><b>Tracking:</b> ${esc(carrierLabel(o.tracking_carrier))} ${number} <span class="track-pill ${cls}">${esc(st)}</span></div>`;
}
function carrierSelectHtml(id){
  return `<select id="${id}"><option value="">Carrier…</option>${Object.entries(CARRIERS).map(([k,v]) => `<option value="${k}">${v}</option>`).join('')}</select>`;
}

function pickupPurchaseHtml(o){
  if (o.status === 'paid') return `<div class="pickup-code-box"><span>Your pickup code</span><b>${esc(o.pickup_code)}</b><p>Message the seller to agree on a time and a public place. Give them this code in person, only after you've checked the gear. That makes the sale final.</p></div>`;
  if (o.picked_up_at) return `<div>You picked this up on ${fmtDate(o.picked_up_at)}.</div>`;
  return '';
}
async function enterPickupCode(orderId){
  const input = document.getElementById(`pickup-${orderId}`);
  const code = input.value.replace(/\D/g, '');
  if (code.length !== 6) { notify("Enter the 6-digit code from the buyer's My Orders page.", 'info', 'Pickup code needed'); return; }
  try {
    const { releaseAt } = await api('/api/orders', { method: 'POST', body: JSON.stringify({ orderId, action: 'pickup', code }) });
    await loadOrdersView();
    notify(`It's sold. Your payout goes out on ${fmtDate(releaseAt)}. You can hand over the gear now.`, 'success', 'Code accepted');
  } catch (e) { notifyError(e.message, "That didn't match"); }
}

function renderPurchase(o){
  const isPickup = o.fulfillment === 'pickup';
  let actions = '';
  if (o.status === 'paid' || o.status === 'shipped') {
    actions = `<div class="order-actions">
      ${o.status === 'shipped' && !isPickup ? `<button class="btn btn-primary" onclick="orderAction('${o.id}','confirm')">It arrived as described</button>` : ''}
      ${o.buyer_protection === false || o.picked_up_at ? '' : `<button class="btn btn-ghost" style="color:var(--navy); border-color:var(--frost);" onclick="reportProblem('${o.id}')">Report a problem</button>`}
    </div>`;
  }
  const hold = isPickup ? pickupPurchaseHtml(o)
    : o.status === 'shipped' && o.release_at
    ? `<div>Delivered. If you don't confirm or report a problem by ${fmtDate(o.release_at)}, the seller is paid automatically.</div>`
    : o.status === 'paid' ? `<div>The seller has 3 days to ship. We'll email you the tracking number, and your payment is held until it arrives.</div>`
    : o.status === 'shipped' ? `<div>The seller isn't paid until it's delivered and you've had a few days to check it.</div>` : '';
  return `<div class="order-row"><div>
      ${statusChip(orderStatusKey(o))}
      <h4>${esc(o.listing_name)}</h4>
      <div class="order-meta">
        <div>${withShip(o)}${Number(o.buyer_fee) > 0 ? ` + ${money(o.buyer_fee, o.currency)} Buyer Protection` : ''} · Ordered ${fmtDate(o.created_at)}</div>
        ${o.buyer_protection === false ? `<div>No Buyer Protection on this order.</div>` : ''}
        ${tracking(o)}${hold}
        ${o.problem_note ? `<div><b>Problem:</b> ${esc(o.problem_note)}</div>` : ''}
        <div><button class="link-btn" onclick="messageAboutOrder('${o.id}')">Message the seller</button></div>
      </div>
    </div>${actions}</div>`;
}

function renderSale(o){
  let actions = '';
  const isPickup = o.fulfillment === 'pickup';
  if (o.status === 'paid' && isPickup) {
    actions = `<div class="order-actions">
      <input id="pickup-${o.id}" inputmode="numeric" maxlength="7" autocomplete="off" placeholder="6-digit pickup code">
      <button class="btn btn-primary" onclick="enterPickupCode('${o.id}')">Confirm pickup</button>
    </div>`;
  } else if (o.status === 'paid') {
    actions = `<div class="order-actions">
      ${o.label_url ? `<a class="btn btn-ghost" style="color:var(--navy); border-color:var(--frost);" href="${encodeURI(o.label_url)}" target="_blank" rel="noopener">Print shipping label</a>` : ''}
      ${carrierSelectHtml(`carrier-${o.id}`)}
      <input id="tracking-${o.id}" placeholder="Tracking number" value="${esc(o.tracking_number || '')}">
      <button class="btn btn-primary" onclick="markShipped('${o.id}')">Mark shipped</button>
    </div>`;
  }
  if (o.status === 'shipped' && !o.delivered_at) {
    actions = `<div class="order-actions"><details class="fix-tracking"><summary>Fix tracking number</summary>
      ${carrierSelectHtml(`carrier-${o.id}`)}
      <input id="tracking-${o.id}" placeholder="Tracking number" value="${esc(o.tracking_number || '')}">
      <button class="btn btn-dark" onclick="markShipped('${o.id}')">Save tracking</button></details>
    </div>`;
  }
  const payout = o.status === 'released' && o.transfer_amount
    ? `<div><b>Paid to you:</b> ${money(o.transfer_amount / 100, o.transfer_currency || 'usd')} on ${fmtDate(o.released_at)}</div>`
    : `<div>You'll receive the sale price minus LockerRoom's ${Math.round(Number(o.fee_rate) * 100)}% fee${Number(o.shipping_amount) > 0 && !o.label_url ? ', plus the full shipping amount' : ''}.</div>`;
  const hold = isPickup && o.status === 'paid' ? `<div><b>Local pickup${o.shipping && o.shipping.name ? ` · ${esc(o.shipping.name)}` : ''}.</b> Message the buyer to agree on a time and a public place. Let them check the gear, then enter their code here <b>before you hand it over</b>. No code, no payout.</div>`
    : isPickup && o.status === 'shipped' ? `<div>Picked up ${fmtDate(o.picked_up_at)}. Your payout goes out on ${fmtDate(o.release_at)}.</div>`
    : o.status !== 'shipped' ? ''
    : o.release_at ? `<div>Delivered. You're paid when the buyer confirms, or automatically on ${fmtDate(o.release_at)}.</div>`
    : o.tracking_carrier === 'other' ? `<div>This carrier can't be tracked automatically, so you're paid once the buyer confirms it arrived.</div>`
    : `<div>You're paid a few days after the carrier shows it delivered (or sooner if the buyer confirms).</div>`;
  return `<div class="order-row"><div>
      ${statusChip(orderStatusKey(o))}
      <h4>${esc(o.listing_name)}</h4>
      <div class="order-meta">
        <div>${withShip(o)} · Sold ${fmtDate(o.created_at)}</div>
        ${!isPickup && (o.status === 'paid' || o.status === 'shipped') ? shipTo(o) : ''}
        ${!isPickup && o.status === 'paid' && o.box ? `<div>The buyer paid ${money(o.shipping_amount, o.currency)} for shipping, estimated for a box about ${o.box.length} × ${o.box.width} × ${o.box.height} cm and ${o.box.weight} kg${o.ship_service ? ` by ${esc(o.ship_service)}` : ''}. Any tracked carrier is fine.</div>` : ''}
        ${tracking(o)}${payout}${hold}
        ${o.problem_note ? `<div><b>Problem:</b> ${esc(o.problem_note)}. LockerRoom will be in touch.</div>` : ''}
        <div><button class="link-btn" onclick="messageAboutOrder('${o.id}')">Message the buyer</button></div>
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
  renderPayoutsPanel(status, orders ? orders.sales : []);
  const pEl = document.getElementById('purchases-list');
  const sEl = document.getElementById('sales-list');
  if (!orders) { pEl.innerHTML = sEl.innerHTML = `<p class="muted">Couldn't load orders. Try again in a moment.</p>`; return; }
  pEl.innerHTML = orders.purchases.length ? orders.purchases.map(renderPurchase).join('') : `<p class="muted">No purchases yet.</p>`;
  sEl.innerHTML = orders.sales.length ? orders.sales.map(renderSale).join('') : `<p class="muted">No sales yet.</p>`;
}

async function orderAction(orderId, action, extra = {}){
  if (action === 'confirm' && !(await askConfirm('Did it arrive as described?', "Confirming pays the seller and can't be undone. If anything's wrong, report a problem instead.", { confirmText: 'Yes, all good' }))) return;
  try {
    await api('/api/orders', { method: 'POST', body: JSON.stringify({ orderId, action, ...extra }) });
    await loadOrdersView();
    const done = {
      ship: ['Marked as shipped', "The buyer has your tracking number. You'll be paid when they confirm it arrived, or automatically a few days after the carrier shows it delivered."],
      confirm: ['Thanks for confirming!', "The seller is being paid. Enjoy the new gear."],
      problem: ["We're on it", "The seller's payment is on hold, and we'll be in touch by email shortly."],
    }[action];
    if (done) notify(done[1], 'success', done[0]);
  } catch (e) { notifyError(e.message); }
}

async function reportProblem(orderId){
  const note = await askInput('Report a problem', "Tell us what happened: not as described, damaged, never arrived, or something else. We'll hold the seller's payment while we sort it out.", { multiline: true, confirmText: 'Send report', placeholder: 'What went wrong?' });
  if (note === null) return;
  orderAction(orderId, 'problem', { note });
}

function markShipped(orderId){
  const carrier = document.getElementById(`carrier-${orderId}`).value;
  const trackingNumber = document.getElementById(`tracking-${orderId}`).value.trim();
  if (!carrier) { notify('Choose the carrier you shipped with.', 'info', 'Carrier needed'); return; }
  if (!trackingNumber) { notify('Add the tracking number so the buyer can follow the package.', 'info', 'Tracking number needed'); return; }
  orderAction(orderId, 'ship', { carrier, trackingNumber });
}

/* ---------------- Username & club (public identity) ---------------- */
let currentIdentity = null; // { username, club, canChangeUsernameAt } for the signed-in user

function initialsFor(name){
  const n = String(name || '').replace(/^@/, '').trim();
  if (!n) return 'LR';
  const words = n.split(/[\s_]+/).filter(Boolean);
  return (words.length > 1 ? words[0][0] + words[1][0] : n.slice(0, 2)).toUpperCase();
}

async function loadIdentity(force){
  if (!currentUser || !Backend.isConfigured) { currentIdentity = null; return null; }
  if (currentIdentity && !force && currentIdentity.userId === currentUser.id) return currentIdentity;
  try { currentIdentity = { ...(await api('/api/account')), userId: currentUser.id }; }
  catch (e) { console.error(e); currentIdentity = null; }
  return currentIdentity;
}

// Makes sure the signed-in user has a username; asks for one if not. Resolves true/false.
async function ensureUsername(opts = {}){
  if (!currentUser) { openAuthModal(); return false; }
  const id = await loadIdentity(opts.force);
  if (id && id.username) return true;
  const saved = await usernameDialog({ first: true });
  return !!(saved && saved.username);
}

async function renderSellIdentity(){
  const box = document.getElementById('sell-identity');
  if (!box) return;
  if (!currentUser) { box.innerHTML = '<span class="muted">Sign in to choose your username</span>'; return; }
  const id = await loadIdentity();
  box.innerHTML = id && id.username
    ? `<span><b>@${esc(id.username)}</b>${id.club ? ` · ${esc(id.club)}` : ''}</span><button type="button" class="link-btn" onclick="usernameDialog()">Change</button>`
    : `<span class="muted">No username yet</span><button type="button" class="link-btn" onclick="usernameDialog({ first: true })">Choose a username</button>`;
}

function usernameDialog(opts = {}){
  const id = currentIdentity || {};
  const locked = !!(id.username && id.canChangeUsernameAt);
  return new Promise(resolve => {
    const wrap = document.createElement('div');
    wrap.className = 'ui-dialog-backdrop';
    wrap.innerHTML = `<div class="ui-dialog" role="dialog" aria-modal="true">
      <h3>${opts.first ? 'Choose a username' : 'Username & club'}</h3>
      <p>${opts.first ? 'This is the name buyers and sellers see. ' : ''}Don't use your real name: your full name stays private.</p>
      <label class="ui-label">Username</label>
      <div class="username-input"><span>@</span><input class="ui-dialog-input" id="un-name" maxlength="20" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="e.g. gsracer22" value="${esc(id.username || '')}" ${locked ? 'disabled' : ''}></div>
      <div class="ui-help">${locked ? `You can change your username again on ${fmtDate(id.canChangeUsernameAt)}.` : '3–20 letters, numbers or underscores. You can change it once every 30 days.'}</div>
      <label class="ui-label">Club or team <span class="muted">(optional)</span></label>
      <input class="ui-dialog-input" id="un-club" maxlength="40" placeholder="e.g. Ottawa Ski Club" value="${esc(id.club || '')}">
      <div class="msg-hint" id="un-error" hidden></div>
      <div class="ui-dialog-actions">
        <button class="btn btn-ghost ui-cancel" type="button">Cancel</button>
        <button class="btn btn-primary ui-ok" type="button">Save</button>
      </div>
    </div>`;
    document.body.appendChild(wrap);
    const nameEl = wrap.querySelector('#un-name');
    const clubEl = wrap.querySelector('#un-club');
    const errEl = wrap.querySelector('#un-error');
    const okBtn = wrap.querySelector('.ui-ok');
    const showErr = (m) => { errEl.textContent = m; errEl.hidden = !m; };
    nameEl.addEventListener('input', () => { nameEl.value = nameEl.value.replace(/[^A-Za-z0-9_]/g, ''); showErr(''); });
    const done = (v) => { wrap.remove(); resolve(v); };
    okBtn.onclick = async () => {
      const username = nameEl.value.trim();
      if (!locked && !/^[A-Za-z0-9_]{3,20}$/.test(username)) { showErr('Usernames are 3 to 20 letters, numbers or underscores.'); return; }
      okBtn.disabled = true; okBtn.textContent = 'Saving…';
      try {
        const saved = await api('/api/account', { method: 'POST', body: JSON.stringify({ username: locked ? id.username : username, club: clubEl.value.trim() }) });
        currentIdentity = null;
        await loadIdentity(true);
        renderSellIdentity(); renderAccountButton();
        await loadListings(); rerenderAll();
        done(saved);
        notify(`You're @${saved.username} on LockerRoom.`, 'success', 'Saved');
      } catch (e) {
        showErr(e.message);
        okBtn.disabled = false; okBtn.textContent = 'Save';
      }
    };
    wrap.querySelector('.ui-cancel').onclick = () => done(null);
    wrap.addEventListener('click', e => { if (e.target === wrap) done(null); });
    setTimeout(() => (locked ? clubEl : nameEl).focus(), 30);
  });
}

/* ---------------- Messages ---------------- */
let activeConversationId = null;
let threadPollTimer = null;
let unreadPollTimer = null;

async function msgApi(path, options = {}){
  const token = await Backend.getAccessToken();
  const res = await fetch(path, { ...options, headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const err = new Error(data.error || 'Request failed.'); err.code = data.code; throw err; }
  return data;
}

// Sends a POST to /api/messages; if the account hasn't confirmed 18+, asks once and retries.
async function sendWithAgeCheck(payload){
  const post = (body) => msgApi('/api/messages', { method: 'POST', body: JSON.stringify(body) });
  const handled = new Set();
  // An account can need both steps (18+ and username), so keep going until it sends.
  for (;;) {
    try { return await post(payload); }
    catch (e) {
      if (!['age', 'username'].includes(e.code) || handled.has(e.code)) throw e;
      handled.add(e.code);
      if (e.code === 'username') {
        if (!(await ensureUsername({ force: true }))) throw new Error('Choose a username to send messages.');
      } else {
        const ok = await askConfirm('Are you 18 or older?', "LockerRoom accounts are for adults. Junior racers can buy and sell through a parent's account.", { confirmText: "Yes, I'm 18+" });
        if (!ok) throw new Error('Messages are only available to account holders who are 18 or older.');
        await post({ action: 'confirmAge' });
      }
    }
  }
}

// Live warning under a message box, using the same rules the server enforces.
function attachFilterHint(textarea, hintEl, sendBtn, opts){
  const update = () => {
    const v = textarea.value;
    const r = v.trim() ? ContactFilter.checkMessage(v, opts) : { ok: true };
    hintEl.textContent = r.ok ? '' : r.message;
    hintEl.hidden = r.ok;
    if (sendBtn) sendBtn.disabled = !v.trim() || !r.ok;
  };
  textarea.addEventListener('input', update);
  update();
  return update;
}

const MIN_OFFER_SHARE = 0.5; // same as api/messages.js

// Asks for a price. Shows what the buyer would pay all-in. Resolves { amount, note } or null.
function offerDialog({ title, itemName, asking, askNote, forBuyer }){
  const low = Math.ceil(asking * MIN_OFFER_SHARE);
  return new Promise(resolve => {
    const wrap = document.createElement('div');
    wrap.className = 'ui-dialog-backdrop';
    wrap.innerHTML = `<div class="ui-dialog msg-compose" role="dialog" aria-modal="true">
      <h3>${esc(title)}</h3>
      <p>${itemName ? `<b>${esc(itemName)}</b> · ` : ''}asking ${fmtMoney(asking)}</p>
      <label class="ui-label" for="offer-amount">${forBuyer ? 'Your offer (USD)' : 'Your price (USD)'}</label>
      <div class="username-input"><span>$</span><input class="ui-dialog-input" id="offer-amount" inputmode="decimal" autocomplete="off" placeholder="${Math.round(asking * 0.9)}"></div>
      <div class="ui-help" id="offer-help"></div>
      ${askNote ? '<label class="ui-label" for="offer-note">Message <span class="muted">(optional)</span></label><textarea class="ui-dialog-input" id="offer-note" rows="2" maxlength="900" placeholder="e.g. I can pick them up this weekend"></textarea>' : ''}
      <div class="msg-hint" hidden></div>
      <div class="ui-dialog-actions"><button class="btn btn-ghost ui-cancel" type="button">Cancel</button><button class="btn btn-primary ui-ok" type="button" disabled>Send offer</button></div>
    </div>`;
    document.body.appendChild(wrap);
    const amt = wrap.querySelector('#offer-amount'), note = wrap.querySelector('#offer-note'), ok = wrap.querySelector('.ui-ok'), hint = wrap.querySelector('.msg-hint'), help = wrap.querySelector('#offer-help');
    const update = () => {
      const n = parsePrice(amt.value);
      const bad = !amt.value.trim() ? null : !(n >= 1) ? 'Enter a price, for example 380.' : n >= asking ? `Offers need to be below the ${fmtMoney(asking)} asking price.` : n < low ? `The lowest offer for this item is ${fmtMoney(low)}.` : null;
      const filter = note && note.value.trim() ? ContactFilter.checkMessage(note.value) : { ok: true };
      hint.textContent = bad || (filter.ok ? '' : filter.message); hint.hidden = !hint.textContent;
      ok.disabled = !(n >= 1) || !!hint.textContent;
      help.textContent = ok.disabled ? '' : forBuyer ? `You'd pay ${fmtMoney(totalWithFee(n))} with Buyer Protection, plus any shipping.` : `The buyer would pay ${fmtMoney(totalWithFee(n))} plus any shipping. You'd get ${fmtMoney(Math.round(n * 91) / 100)} after the 9% fee.`;
    };
    amt.addEventListener('input', update); if (note) note.addEventListener('input', update);
    const done = (v) => { wrap.remove(); resolve(v); };
    const send = () => { if (!ok.disabled) done({ amount: parsePrice(amt.value), note: note ? note.value.trim() : '' }); };
    ok.onclick = send; amt.addEventListener('keydown', e => { if (e.key === 'Enter') send(); });
    wrap.querySelector('.ui-cancel').onclick = () => done(null);
    wrap.addEventListener('click', e => { if (e.target === wrap) done(null); });
    setTimeout(() => amt.focus(), 30);
  });
}

async function makeOffer(id){
  const l = listings.find(x => String(x.id) === String(id));
  if (!l) return;
  if (!currentUser) { openAuthModal(); notify('Sign in or create a free account to make an offer.', 'info', 'Make an offer'); return; }
  const o = await offerDialog({ title: 'Make an offer', itemName: l.name, asking: Number(l.price), askNote: true, forBuyer: true });
  if (!o) return;
  try {
    const { conversationId } = await sendWithAgeCheck({ action: 'offer', listingId: id, amount: o.amount, body: o.note });
    pendingConversationId = conversationId;
    switchView('messages');
    notify("The seller has 48 hours to answer. We'll email you when they do.", 'success', `Offered ${fmtMoney(o.amount)}`);
  } catch (e) { notifyError(e.message, "Couldn't send your offer"); }
}

async function answerOffer(offerId, action, conversationId, listingId, role){
  try {
    if (action === 'offerCounter') {
      const l = listings.find(x => String(x.id) === String(listingId));
      if (!l) { notify('This item is no longer for sale.', 'info', 'No longer available'); return; }
      const o = await offerDialog({ title: 'Name another price', itemName: l.name, asking: Number(l.price), forBuyer: l.sellerId !== currentUser.id });
      if (!o) return;
      await sendWithAgeCheck({ action, offerId, amount: o.amount });
    } else {
      if (action === 'offerAccept' && !(await askConfirm('Accept this offer?', role === 'buyer' ? "You'll have 48 hours to buy at this price. It isn't reserved, so someone else could still buy it first." : 'The buyer gets 48 hours to pay this price. The item stays up for everyone until someone buys it.', { confirmText: 'Accept' }))) return;
      await sendWithAgeCheck({ action, offerId });
    }
    await refreshUnreadBadge();
    await openThread(conversationId);
    if (action === 'offerAccept') notify('Price agreed for the next 48 hours.', 'success', 'Offer accepted');
  } catch (e) { notifyError(e.message, "Couldn't answer the offer"); }
}

const OFFER_LABELS = { pending: 'Waiting for an answer', accepted: 'Accepted', declined: 'Declined', expired: 'Expired', replaced: 'Replaced by a newer offer' };
function offerCardHtml(m, c){
  const o = m.offer;
  const note = m.body.split('\n').slice(1).join('\n');
  const listed = c.listingId && listings.some(x => String(x.id) === String(c.listingId));
  const args = (a) => `answerOffer('${esc(o.id)}','${a}','${esc(c.id)}','${esc(c.listingId)}','${esc(c.role)}')`;
  const actions = c.blocked ? '' : o.status === 'pending' && !o.mine && listed
    ? `<div class="offer-actions"><button class="btn btn-primary" onclick="${args('offerAccept')}">Accept</button><button class="btn btn-ghost" onclick="${args('offerCounter')}">Counter</button><button class="link-btn danger" onclick="${args('offerDecline')}">Decline</button></div>`
    : o.status === 'accepted' && c.role === 'buyer' && listed && !c.orderStatus
    ? `<div class="offer-actions"><button class="btn btn-primary" onclick="showDetail('${esc(c.listingId)}')">Buy at this price</button></div>` : '';
  const when = o.status === 'pending' ? (o.mine ? ` · until ${fmtDateTime(o.until)}` : ` by ${fmtDateTime(o.until)}`) : o.status === 'accepted' ? ` · buy by ${fmtDateTime(o.until)}` : '';
  return `<div class="offer-card ${m.mine ? 'mine' : 'theirs'} is-${esc(o.status)}">
    <span>${m.mine ? 'Your offer' : `${esc(c.otherName.split(' · ')[0])}'s offer`}</span><b>${fmtMoney(o.amount)}</b>
    ${note ? `<p>${esc(note)}</p>` : ''}<small>${esc(!listed && o.status === 'pending' ? 'Item no longer for sale' : o.status === 'pending' && !o.mine ? 'Answer' : OFFER_LABELS[o.status] || o.status)}${listed ? when : ''}</small>${actions}</div>`;
}
function fmtDateTime(iso){ return new Date(iso).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); }

function composeMessageDialog(l){
  return new Promise(resolve => {
    const wrap = document.createElement('div');
    wrap.className = 'ui-dialog-backdrop';
    wrap.innerHTML = `<div class="ui-dialog msg-compose" role="dialog" aria-modal="true">
      <h3>Message the seller</h3>
      <p>${l ? `About <b>${esc(l.name)}</b>. ` : ''}Ask about condition, wear, fit or shipping.</p>
      <textarea class="ui-dialog-input" rows="4" maxlength="1000" placeholder="Hi! How much have these been used, and is there any damage?"></textarea>
      <div class="msg-hint" hidden></div>
      <p class="msg-fineprint">Phone numbers, emails, social media, addresses and outside payments can't be shared. Pay through LockerRoom so Buyer Protection covers you.</p>
      <div class="ui-dialog-actions">
        <button class="btn btn-ghost ui-cancel" type="button">Cancel</button>
        <button class="btn btn-primary ui-ok" type="button" disabled>Send</button>
      </div>
    </div>`;
    document.body.appendChild(wrap);
    const ta = wrap.querySelector('textarea');
    const ok = wrap.querySelector('.ui-ok');
    attachFilterHint(ta, wrap.querySelector('.msg-hint'), ok);
    const done = (v) => { wrap.remove(); resolve(v); };
    ok.onclick = () => done(ta.value.trim());
    wrap.querySelector('.ui-cancel').onclick = () => done(null);
    wrap.addEventListener('click', e => { if (e.target === wrap) done(null); });
    setTimeout(() => ta.focus(), 30);
  });
}

function clearMessagesView(){
  activeConversationId = null;
  stopThreadPolling();
  const list = document.getElementById('msg-list');
  const thread = document.getElementById('msg-thread');
  if (list) list.innerHTML = '<p class="muted">Loading…</p>';
  if (thread) thread.innerHTML = emptyThreadHtml();
  document.getElementById('msg-layout')?.classList.remove('thread-open');
  if (!currentUser) setUnreadBadge(0);
}
const emptyThreadHtml = () => `<div class="msg-empty"><p>Pick a conversation, or tap <b>Message Seller</b> on any listing to ask a question.</p></div>`;

function timeAgo(iso){
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)}d`;
  return fmtDate(iso);
}

async function loadMessagesView(){
  if (!currentUser) { openAuthModal(); return; }
  const requestedFor = currentUser.id;
  let data;
  try { data = await msgApi('/api/messages'); }
  catch (e) { document.getElementById('msg-list').innerHTML = `<p class="muted">Couldn't load messages. Try again in a moment.</p>`; return; }
  if (!currentUser || currentUser.id !== requestedFor) return;
  renderConversationList(data.conversations);
  setUnreadBadge(data.unread);
  const target = pendingConversationId || (activeConversationId && data.conversations.some(c => c.id === activeConversationId) ? activeConversationId : null);
  pendingConversationId = null;
  if (target) openThread(target);
  else if (data.conversations.length && window.innerWidth > 760) openThread(data.conversations[0].id);
}

function renderConversationList(convs){
  const el = document.getElementById('msg-list');
  if (!convs.length) { el.innerHTML = `<div class="msg-list-empty"><p>No messages yet.</p><button class="btn btn-dark" onclick="switchView('browse')">Browse gear</button></div>`; return; }
  el.innerHTML = convs.map(c => `<button class="msg-conv${c.id === activeConversationId ? ' active' : ''}${c.unread ? ' unread' : ''}" data-id="${esc(c.id)}" onclick="openThread('${esc(c.id)}')">
      <div class="msg-conv-top"><b>${esc(c.otherName)}</b><span>${esc(timeAgo(c.lastMessageAt))}</span></div>
      <div class="msg-conv-listing">${esc(c.listingName)} · ${c.role === 'buyer' ? 'Buying' : 'Selling'}</div>
      <div class="msg-conv-preview">${c.lastFromMe ? 'You: ' : ''}${esc(c.preview)}</div>
    </button>`).join('');
}

async function openThread(id, opts = {}){
  activeConversationId = id;
  document.querySelectorAll('.msg-conv').forEach(b => b.classList.toggle('active', b.dataset.id === id));
  document.querySelector(`.msg-conv[data-id="${CSS.escape(id)}"]`)?.classList.remove('unread');
  document.getElementById('msg-layout').classList.add('thread-open');
  const thread = document.getElementById('msg-thread');
  if (!opts.silent) thread.innerHTML = '<p class="muted" style="padding:20px;">Loading…</p>';
  let data;
  try { data = await msgApi(`/api/messages?conversationId=${encodeURIComponent(id)}`); }
  catch (e) { if (!opts.silent) thread.innerHTML = `<div class="msg-empty"><p>${esc(e.message)}</p></div>`; return; }
  if (activeConversationId !== id) return;
  if (!document.getElementById('view-messages').classList.contains('active')) return; // they've moved on
  renderThread(data, opts.silent);
  if (opts.silent) return;
  refreshUnreadBadge();
  startThreadPolling();
}

function renderThread({ conversation: c, messages }, silent){
  const thread = document.getElementById('msg-thread');
  const listingLink = c.listingId && listings.some(x => String(x.id) === String(c.listingId))
    ? `<button class="link-btn" onclick="showDetail('${esc(c.listingId)}')">View listing</button>` : '';
  const orderNote = c.orderStatus ? `<button class="link-btn" onclick="switchView('orders')">View order</button>` : '';
  const bubbles = messages.map(m => m.offer ? offerCardHtml(m, c) : `<div class="msg-bubble ${m.mine ? 'mine' : 'theirs'}"><div>${esc(m.body)}</div><time>${esc(timeAgo(m.createdAt))}</time></div>`).join('')
    || `<p class="muted" style="text-align:center;">No messages yet. Say hi!</p>`;

  if (silent && thread.querySelector('.msg-bubbles')) {
    const box = thread.querySelector('.msg-bubbles');
    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
    box.innerHTML = bubbles;
    if (atBottom) box.scrollTop = box.scrollHeight;
    return;
  }

  thread.innerHTML = `
    <div class="msg-thread-head">
      <button class="msg-back" onclick="closeThreadMobile()" aria-label="Back to conversations">←</button>
      <div class="msg-thread-title"><b>${esc(c.otherName)}</b><span>${esc(c.listingName)} · ${c.role === 'buyer' ? 'You are buying' : 'You are selling'}</span></div>
      <div class="msg-thread-actions">${listingLink}${orderNote}
        <button class="link-btn" onclick="reportConversation('${esc(c.id)}')">Report</button>
        ${c.blocked ? '' : `<button class="link-btn danger" onclick="blockConversation('${esc(c.id)}')">Block</button>`}
      </div>
    </div>
    <div class="msg-bubbles">${bubbles}</div>
    ${c.blocked
      ? `<div class="msg-blocked">Messages in this conversation are turned off.</div>`
      : `<form class="msg-composer" onsubmit="event.preventDefault(); sendInThread('${esc(c.id)}')">
          <div class="msg-hint" hidden></div>
          <div class="msg-composer-row">
            <textarea id="msg-input" rows="1" maxlength="1000" placeholder="Write a message…"></textarea>
            <button class="btn btn-primary" id="msg-send" type="submit" disabled>Send</button>
          </div>
        </form>`}`;
  const box = thread.querySelector('.msg-bubbles');
  box.scrollTop = box.scrollHeight;
  const ta = document.getElementById('msg-input');
  if (ta) {
    attachFilterHint(ta, thread.querySelector('.msg-hint'), document.getElementById('msg-send'), { allowMeeting: c.allowMeeting });
    ta.addEventListener('input', () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 140) + 'px'; });
    ta.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (!document.getElementById('msg-send').disabled) sendInThread(c.id); } });
  }
}

async function sendInThread(id){
  const ta = document.getElementById('msg-input');
  const btn = document.getElementById('msg-send');
  const text = ta.value.trim();
  if (!text) return;
  btn.disabled = true;
  try {
    await sendWithAgeCheck({ action: 'send', conversationId: id, body: text });
    ta.value = ''; ta.style.height = 'auto';
    ta.dispatchEvent(new Event('input'));
    await openThread(id, { silent: true });
    const box = document.querySelector('.msg-bubbles'); if (box) box.scrollTop = box.scrollHeight;
    msgApi('/api/messages').then(d => renderConversationList(d.conversations)).catch(() => {});
  } catch (e) {
    notifyError(e.message, "Couldn't send");
    btn.disabled = false;
  }
}

function closeThreadMobile(){
  activeConversationId = null;
  stopThreadPolling();
  document.getElementById('msg-layout').classList.remove('thread-open');
  document.getElementById('msg-thread').innerHTML = emptyThreadHtml();
  loadMessagesView();
}

async function reportConversation(id){
  const reason = await askInput('Report this conversation', "Tell us what's wrong. LockerRoom will review the messages.", { multiline: true, confirmText: 'Send report', placeholder: 'e.g. asked me to pay outside LockerRoom' });
  if (reason === null) return;
  try {
    await msgApi('/api/messages', { method: 'POST', body: JSON.stringify({ action: 'report', conversationId: id, reason }) });
    notify("Thanks for flagging it. We'll take a look, usually within a day.", 'success', 'Report sent');
  } catch (e) { notifyError(e.message, "Couldn't send the report"); }
}

async function blockConversation(id){
  if (!(await askConfirm('Block this person?', "Neither of you will be able to send messages in this conversation. Any order between you still goes ahead as normal.", { confirmText: 'Block' }))) return;
  try {
    await msgApi('/api/messages', { method: 'POST', body: JSON.stringify({ action: 'block', conversationId: id }) });
    await openThread(id);
    notify("They can't message you any more.", 'success', 'Blocked');
  } catch (e) { notifyError(e.message, "Couldn't block"); }
}

async function messageAboutOrder(orderId){
  try {
    const { conversationId } = await msgApi('/api/messages', { method: 'POST', body: JSON.stringify({ action: 'startOrder', orderId }) });
    pendingConversationId = conversationId;
    switchView('messages');
  } catch (e) { notifyError(e.message, "Couldn't open messages"); }
}

function startThreadPolling(){
  stopThreadPolling();
  threadPollTimer = setInterval(() => {
    if (document.hidden || !activeConversationId) return;
    openThread(activeConversationId, { silent: true });
  }, 12000);
}
function stopThreadPolling(){ if (threadPollTimer) { clearInterval(threadPollTimer); threadPollTimer = null; } }

function setUnreadBadge(n){
  const b = document.getElementById('messages-badge');
  if (!b) return;
  b.hidden = !n;
  b.textContent = n > 9 ? '9+' : String(n || '');
}
function setDeals(offers){
  const before = JSON.stringify(myDeals);
  myDeals = Object.fromEntries((offers || []).map(o => [o.listingId, o]));
  // If they're looking at that item right now, show the agreed price.
  const id = listingIdFromPath();
  if (before !== JSON.stringify(myDeals) && id && document.getElementById('view-detail').classList.contains('active')) showDetail(id, { fromUrl: true });
}
async function refreshUnreadBadge(){
  refreshBell();
  if (!currentUser || !Backend.isConfigured) { setUnreadBadge(0); setDeals([]); return; }
  try { const d = await msgApi('/api/messages'); setUnreadBadge(d.unread); setDeals(d.offers); } catch (e) { /* quiet */ }
  if (!unreadPollTimer) unreadPollTimer = setInterval(() => { if (!document.hidden && currentUser) refreshUnreadBadge(); }, 60000);
}

/* ---------------- Notifications (the bell) ---------------- */
let bellItems = [];
let bellSeen = null; // ids already known, so new arrivals pop up once. null until the first load.
let bellUser = null;

async function refreshBell(){
  const wrap = document.getElementById('bell-wrap');
  const uid = currentUser && Backend.isConfigured ? currentUser.id : null;
  wrap.hidden = !uid;
  if (uid !== bellUser) { bellUser = uid; bellItems = []; bellSeen = null; toggleBell(false); renderBell(); }
  if (!uid) return;
  try {
    const items = await Backend.getNotifications(uid);
    if (uid !== bellUser) return;
    const key = (n) => `${n.id}|${n.created_at}`; // a replaced one keeps its id but gets a new time
    const fresh = bellSeen ? items.filter(n => !n.read_at && !bellSeen.has(key(n))) : [];
    bellSeen = new Set(items.map(key));
    bellItems = items;
    renderBell();
    const openThreadNow = document.getElementById('view-messages').classList.contains('active') && activeConversationId;
    fresh.filter(n => !(openThreadNow && n.link.includes(activeConversationId))).slice(0, 2).forEach(n => notify(n.body || '', 'info', n.title));
  } catch (e) { /* quiet: the next check tries again */ }
}

function bellTime(iso){
  const m = Math.floor((Date.now() - Date.parse(iso)) / 60000);
  return m < 1 ? 'Just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.floor(m / 60)} hr ago` : m < 10080 ? `${Math.floor(m / 1440)} day${m < 2880 ? '' : 's'} ago` : fmtDate(iso);
}

function renderBell(){
  const unread = bellItems.filter(n => !n.read_at).length;
  const badge = document.getElementById('bell-badge');
  badge.hidden = !unread; badge.textContent = unread > 9 ? '9+' : String(unread || '');
  document.getElementById('bell-btn').setAttribute('aria-label', unread ? `Notifications, ${unread} new` : 'Notifications');
  document.getElementById('bell-panel').innerHTML = `<h3>Notifications</h3>${bellItems.length
    ? `<div class="bell-list">${bellItems.map(n => `<button type="button" class="bell-item${n.read_at ? '' : ' is-new'}" onclick="openNotification('${esc(n.id)}')"><b>${esc(n.title)}</b>${n.body ? `<span>${esc(n.body)}</span>` : ''}<small>${bellTime(n.created_at)}</small></button>`).join('')}</div>`
    : '<p class="bell-empty">Nothing yet. Offers, messages, sales and shipping updates show up here, and we email you too.</p>'}`;
}

function toggleBell(force){
  const panel = document.getElementById('bell-panel');
  const open = typeof force === 'boolean' ? force : panel.hidden;
  if (open === !panel.hidden) return;
  panel.hidden = !open;
  document.getElementById('bell-btn').setAttribute('aria-expanded', String(open));
  if (open) { toggleMobileMenu(false); renderBell(); return; }
  // Closing it marks what was on screen as read.
  markBellRead(bellItems.filter(n => !n.read_at));
}
function markBellRead(items){
  if (!items.length) return;
  const now = new Date().toISOString();
  items.forEach(n => { n.read_at = now; });
  renderBell();
  Backend.markNotificationsRead(items.map(n => n.id)).catch(() => {});
}

function openNotification(id){
  const n = bellItems.find(x => x.id === id);
  if (!n) return;
  toggleBell(false);
  const u = new URL(n.link, window.location.origin);
  const view = u.searchParams.get('view');
  if (view === 'messages') { pendingConversationId = u.searchParams.get('c'); switchView('messages'); }
  else if (['orders', 'browse', 'listings'].includes(view)) switchView(view);
  else if (u.origin === window.location.origin) window.location.href = u.href;
}
document.addEventListener('click', (e) => { if (!e.target.closest('#bell-wrap')) toggleBell(false); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') toggleBell(false); });
// Coming back to the tab checks right away instead of waiting for the next minute.
document.addEventListener('visibilitychange', () => { if (!document.hidden && currentUser) refreshUnreadBadge(); });

/* ---------------- Account menu (computers; phones use the main menu) ---------------- */
async function renderAccountButton(){
  const btn = document.getElementById('acct-btn'), head = document.getElementById('acct-head');
  if (!currentUser) { btn.textContent = ''; head.textContent = ''; return; }
  const uid = currentUser.id, email = currentUser.email || '';
  const show = (name) => { btn.textContent = (name || email || '?').slice(0, 1).toUpperCase(); head.textContent = name ? `@${name}` : email; };
  show(currentIdentity && currentIdentity.username);
  try { const me = await loadIdentity(); if (currentUser && currentUser.id === uid && me) show(me.username); } catch (e) { /* the email is fine */ }
}
function toggleAccountMenu(force){
  const header = document.querySelector('header.site');
  const open = typeof force === 'boolean' ? force : !header.classList.contains('acct-open');
  header.classList.toggle('acct-open', open);
  document.getElementById('acct-btn').setAttribute('aria-expanded', String(open));
  if (open) toggleBell(false);
}
document.addEventListener('click', (e) => { if (!e.target.closest('#acct-btn') && (e.target.closest('#acct-menu button') || !e.target.closest('#acct-menu'))) toggleAccountMenu(false); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') toggleAccountMenu(false); });

/* ---------------- Mobile menu ---------------- */
function toggleMobileMenu(force){
  const header = document.querySelector('header.site');
  const open = typeof force === 'boolean' ? force : !header.classList.contains('menu-open');
  header.classList.toggle('menu-open', open);
  const btn = header.querySelector('.menu-toggle');
  if (btn) { btn.setAttribute('aria-expanded', String(open)); btn.setAttribute('aria-label', open ? 'Close menu' : 'Open menu'); }
}
document.addEventListener('click', (e) => {
  const header = document.querySelector('header.site');
  if (!header || !header.classList.contains('menu-open')) return;
  if (e.target.closest('nav.links button') || !e.target.closest('header.site')) toggleMobileMenu(false);
});

/* ---------------- View switching ---------------- */
function switchView(name, opts = {}){
  toggleMobileMenu(false);
  if (name !== 'detail') {
    if (!opts.fromUrl && listingIdFromPath()) history.pushState({}, '', '/');
    setListingMeta(null);
  }
  document.querySelectorAll('.view').forEach(v=>v.classList.remove('active'));
  document.getElementById('view-'+name).classList.add('active');
  document.querySelectorAll('.navbtn').forEach(b=>{
    b.classList.toggle('active', b.dataset.view===name);
  });
  document.getElementById('acct-btn').classList.toggle('active', ['listings', 'edit', 'orders'].includes(name));
  window.scrollTo({top:0, behavior:'instant'});
  if (name === 'orders') loadOrdersView();
  if (name === 'listings') loadMyListings();
  if (name === 'messages') loadMessagesView(); else stopThreadPolling();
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
