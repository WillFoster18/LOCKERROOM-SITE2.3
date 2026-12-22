/*
  LockerRoom Backend
  -------------------
  This is the one file that knows whether a real backend is configured.
  Everything else in app.js calls into here and doesn't need to care —
  if config.js still has placeholder values, everything falls back to
  the original local-only demo behavior (localStorage + hardcoded
  listings), so the site keeps working before you've set up Supabase.

  Once js/config.js has real values, this switches to talking to a real
  Postgres database with real user accounts, automatically.
*/

const Backend = (() => {
  const cfg = window.LOCKERROOM_CONFIG || {};
  const isConfigured = Boolean(
    cfg.SUPABASE_URL &&
    cfg.SUPABASE_ANON_KEY &&
    cfg.SUPABASE_URL !== 'YOUR_SUPABASE_URL'
  );

  // Supabase puts the result of an email link in the address after "#".
  // Read it before the library clears it.
  const linkParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  const emailLink = { type: linkParams.get('type'), errorCode: linkParams.get('error_code') || linkParams.get('error') };

  const client = (isConfigured && window.supabase)
    ? window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY)
    : null;

  if (isConfigured && !window.supabase) {
    console.warn('LockerRoom: config.js is filled in, but the Supabase library did not load. Check the <script> tag in index.html.');
  }

  // ---------------- Auth ----------------

  async function signUp(email, password, metadata) {
    if (!client) throw new Error('Backend not configured yet.');
    const { data, error } = await client.auth.signUp({ email, password, options: metadata ? { data: metadata } : undefined });
    if (error) throw error;
    // Supabase doesn't say so outright when an email already has an account:
    // it returns a user with no sign-in methods.
    if (data?.user && Array.isArray(data.user.identities) && !data.user.identities.length) {
      throw new Error('That email already has an account. Sign in instead, or use "Forgot password?" to set a new one.');
    }
    return data;
  }

  async function sendPasswordReset(email) {
    if (!client) throw new Error('Backend not configured yet.');
    const { error } = await client.auth.resetPasswordForEmail(email);
    if (error) throw error;
  }

  async function setPassword(password) {
    if (!client) throw new Error('Backend not configured yet.');
    const { error } = await client.auth.updateUser({ password });
    if (error) throw error;
  }

  async function signIn(email, password) {
    if (!client) throw new Error('Backend not configured yet.');
    const { data, error } = await client.auth.signInWithPassword({ email, password });
    if (error) throw error;
    return data;
  }

  async function signOut() {
    if (!client) return;
    await client.auth.signOut();
  }

  async function getCurrentUser() {
    if (!client) return null;
    const { data } = await client.auth.getUser();
    return data?.user || null;
  }

  function onAuthChange(callback) {
    if (!client) return;
    // Run outside Supabase's own callback: calling the library from inside it can lock up.
    client.auth.onAuthStateChange((_event, session) => setTimeout(() => callback(session?.user || null), 0));
  }

  async function getAccessToken() {
    if (!client) return null;
    const { data } = await client.auth.getSession();
    return data?.session?.access_token || null;
  }

  // ---------------- Racer profile ----------------

  async function getProfile(userId) {
    if (!client) return null;
    const { data, error } = await client
      .from('profiles')
      .select('*')
      .eq('id', userId)
      .maybeSingle();
    if (error) { console.error(error); return null; }
    return data;
  }

  async function saveProfile(userId, profile) {
    if (!client) return;
    const { error } = await client
      .from('profiles')
      .upsert({ id: userId, ...profile });
    if (error) throw error;
  }

  // The seller's private ship-from address (only they and the server can read it).
  async function getShipFrom(userId) {
    if (!client) return null;
    const { data, error } = await client.from('seller_ship_from').select('*').eq('user_id', userId).maybeSingle();
    if (error) { console.error(error); return null; }
    return data;
  }
  async function saveShipFrom(userId, addr) {
    if (!client) throw new Error('Backend not configured yet.');
    const { error } = await client.from('seller_ship_from')
      .upsert({ user_id: userId, name: null, street1: null, street2: null, phone: null, ...addr, updated_at: new Date().toISOString() });
    if (error) throw error;
  }

  // The signed-in user's approved team name, or null.
  async function getMyTeam() {
    if (!client) return null;
    const { data, error } = await client.rpc('my_team');
    if (error) { console.error(error); return null; }
    return data || null;
  }

  // ---------------- Listings ----------------

  async function fetchListings() {
    if (!client) return null; // signals "use local demo data" to app.js
    const { data, error } = await client
      .from('listings')
      .select('*')
      .eq('status', 'active')
      .order('created_at', { ascending: false });
    if (error) { console.error(error); return null; }
    return data;
  }

  async function createListing(sellerId, listing) {
    if (!client) throw new Error('Backend not configured yet.');
    const { data, error } = await client
      .from('listings')
      .insert({ seller_id: sellerId, ...listing })
      .select()
      .single();
    if (error) throw error;
    return data;
  }

  // Resize an image in the browser so uploads stay small and fast (max 1600px, JPEG).
  function resizeImage(file, maxSide = 1600, quality = 0.85) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => {
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        URL.revokeObjectURL(url);
        canvas.toBlob(b => b ? resolve(b) : reject(new Error('Could not process image.')), 'image/jpeg', quality);
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error(`${file.name} isn't an image we can read.`)); };
      img.src = url;
    });
  }

  // Uploads photos into the seller's own folder and saves their URLs on the listing.
  // Turns the chosen files into upload-ready JPEGs. Done before the listing is
  // created, so an unreadable photo never leaves a half-made listing behind.
  async function preparePhotos(files) {
    const blobs = [];
    for (const f of files) blobs.push(await resizeImage(f));
    return blobs;
  }

  async function uploadPhotoFiles(sellerId, listingId, blobs) {
    if (!client) throw new Error('Backend not configured yet.');
    const urls = [];
    for (let i = 0; i < blobs.length; i++) {
      const blob = blobs[i];
      const path = `${sellerId}/${listingId}/${Date.now()}-${i}.jpg`;
      const { error } = await client.storage.from('listing-photos').upload(path, blob, { contentType: 'image/jpeg' });
      if (error) throw error;
      urls.push(client.storage.from('listing-photos').getPublicUrl(path).data.publicUrl);
    }
    return urls;
  }

  async function uploadListingPhotos(sellerId, listingId, blobs) {
    const urls = await uploadPhotoFiles(sellerId, listingId, blobs);
    const { error } = await client.from('listings').update({ photos: urls }).eq('id', listingId);
    if (error) throw error;
    return urls;
  }

  // Deletes stored files by their public URL. Best effort: a leftover file does no harm.
  async function deleteFiles(bucket, urls) {
    const marker = `/object/public/${bucket}/`;
    const paths = (urls || []).filter(u => u.includes(marker)).map(u => decodeURIComponent(u.split(marker)[1]));
    if (paths.length) await client.storage.from(bucket).remove(paths).catch(e => console.warn(e));
  }

  // ---------------- My Listings ----------------

  async function getMyListings(userId) {
    if (!client) return [];
    const { data, error } = await client.from('listings').select('*').eq('seller_id', userId).order('created_at', { ascending: false });
    if (error) throw error;
    return data;
  }

  async function updateListing(listingId, patch) {
    if (!client) throw new Error('Backend not configured yet.');
    // .select() so an update that matched nothing is an error, not a silent no-op.
    const { data, error } = await client.from('listings').update(patch).eq('id', listingId).select().maybeSingle();
    if (error) throw error;
    if (!data) throw new Error("That listing can't be edited right now.");
    return data;
  }

  async function removeProofRuns(listingId, exceptUrl) {
    const { data } = await client.from('proof_runs').select('id, video_url').eq('listing_id', listingId);
    const old = (data || []).filter(r => r.video_url !== exceptUrl);
    if (old.length) {
      const { error } = await client.from('proof_runs').delete().in('id', old.map(r => r.id));
      if (error) throw error;
      await deleteFiles('proof-runs', old.map(r => r.video_url));
    }
    if (!exceptUrl) await updateListing(listingId, { has_proof_run: false });
  }

  // ---------------- Notifications (the bell) ----------------
  async function getNotifications(userId) {
    if (!client || !userId) return [];
    const { data, error } = await client.from('notifications').select('id, title, body, link, read_at, created_at')
      .eq('user_id', userId).order('created_at', { ascending: false }).limit(30);
    if (error) throw error;
    return data || [];
  }
  async function markNotificationsRead(ids) {
    if (!client || !ids.length) return;
    const { error } = await client.from('notifications').update({ read_at: new Date().toISOString() }).in('id', ids);
    if (error) throw error;
  }

  // Seller takes their own listing down (e.g. sold elsewhere).
  async function removeListing(listingId) {
    if (!client) throw new Error('Backend not configured yet.');
    const { error } = await client.from('listings').update({ status: 'removed' }).eq('id', listingId);
    if (error) throw error;
  }

  async function updateListingPrice(listingId, price) {
    if (!client) throw new Error('Backend not configured yet.');
    const { error } = await client.from('listings').update({ price }).eq('id', listingId);
    if (error) throw error;
  }

  // ---------------- Proof Runs ----------------

  async function uploadProofRun(sellerId, listingId, file) {
    if (!client) throw new Error('Backend not configured yet.');
    // Phone and screen-recording names often have characters storage rejects.
    const ext = (/\.(mp4|mov|webm|m4v|3gp)$/i.exec(file.name) || [, file.type === 'video/quicktime' ? 'mov' : 'mp4'])[1].toLowerCase();
    const path = `${sellerId}/${Date.now()}.${ext}`;
    const { error: uploadError } = await client.storage
      .from('proof-runs')
      .upload(path, file, { contentType: file.type || 'video/mp4' });
    if (uploadError) throw uploadError;

    const { data: urlData } = client.storage.from('proof-runs').getPublicUrl(path);
    const videoUrl = urlData.publicUrl;

    if (listingId) {
      const { error: insertError } = await client
        .from('proof_runs')
        .insert({ listing_id: listingId, seller_id: sellerId, video_url: videoUrl });
      if (insertError) throw insertError;

      await client.from('listings').update({ has_proof_run: true }).eq('id', listingId);
    }

    return videoUrl;
  }

  async function getProofRunsForListing(listingId) {
    if (!client) return [];
    const { data, error } = await client
      .from('proof_runs')
      .select('*')
      .eq('listing_id', listingId)
      .order('created_at', { ascending: false });
    if (error) { console.error(error); return []; }
    return data;
  }

  async function getAllProofRuns() {
    if (!client) return null; // signals "use local demo data" to app.js
    const { data, error } = await client
      .from('proof_runs')
      .select('*')
      .order('created_at', { ascending: false });
    if (error) { console.error(error); return null; }
    return data;
  }

  return {
    isConfigured, emailLink, sendPasswordReset, setPassword,
    signUp, signIn, signOut, getCurrentUser, onAuthChange, getAccessToken,
    getProfile, saveProfile, getMyTeam, getShipFrom, saveShipFrom,
    fetchListings, createListing, preparePhotos, uploadListingPhotos, removeListing, updateListingPrice,
    getMyListings, updateListing, uploadPhotoFiles, deleteFiles, removeProofRuns,
    getNotifications, markNotificationsRead,
    uploadProofRun, getProofRunsForListing, getAllProofRuns,
  };
})();
