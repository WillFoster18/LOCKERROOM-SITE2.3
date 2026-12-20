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
    return data;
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
    client.auth.onAuthStateChange((_event, session) => callback(session?.user || null));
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
      .upsert({ user_id: userId, ...addr, updated_at: new Date().toISOString() });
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
  async function uploadListingPhotos(sellerId, listingId, files) {
    if (!client) throw new Error('Backend not configured yet.');
    const urls = [];
    for (let i = 0; i < files.length; i++) {
      const blob = await resizeImage(files[i]);
      const path = `${sellerId}/${listingId}/${Date.now()}-${i}.jpg`;
      const { error } = await client.storage.from('listing-photos').upload(path, blob, { contentType: 'image/jpeg' });
      if (error) throw error;
      urls.push(client.storage.from('listing-photos').getPublicUrl(path).data.publicUrl);
    }
    const { error } = await client.from('listings').update({ photos: urls }).eq('id', listingId);
    if (error) throw error;
    return urls;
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
    const path = `${sellerId}/${Date.now()}-${file.name}`;
    const { error: uploadError } = await client.storage
      .from('proof-runs')
      .upload(path, file);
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
    isConfigured,
    signUp, signIn, signOut, getCurrentUser, onAuthChange, getAccessToken,
    getProfile, saveProfile, getMyTeam, getShipFrom, saveShipFrom,
    fetchListings, createListing, uploadListingPhotos, removeListing, updateListingPrice,
    uploadProofRun, getProofRunsForListing, getAllProofRuns,
  };
})();
