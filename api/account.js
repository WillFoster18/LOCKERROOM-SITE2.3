/*
  Public identity: username and optional club/team.

  GET  /api/account                                   → { username, club, canChangeUsernameAt }
  POST /api/account  { username, club }               → sets them (username: once every 30 days)

  Usernames are the only name buyers and sellers see. Real names stay private
  (Stripe has the seller's legal name for payouts).
*/

const { supabaseAdmin, requireUser } = require('./_lib');
const { checkMessage } = require('../js/contact-filter.js');

const CHANGE_EVERY_DAYS = 30;
const RESERVED = /^(admin|administrator|support|help|lockerroom|locker_room|shoplockerroom|official|staff|moderator|mod|system|root|stripe|shippo|team|seller|buyer|null|undefined|anonymous|me|you)$/i;
// Usernames can't advertise a way to reach someone off LockerRoom.
const CONTACT_WORDS = /(insta|ig_|_ig$|snap|whatsapp|telegram|tiktok|facebook|fb_|_fb$|gmail|hotmail|yahoo|icloud|outlook|venmo|paypal|zelle|cashapp|etransfer|interac|phone|dotcom|http|www)/i;

function usernameProblem(u) {
  if (!/^[A-Za-z0-9_]{3,20}$/.test(u)) return 'Usernames are 3 to 20 letters, numbers or underscores, with no spaces.';
  if (RESERVED.test(u)) return 'That username is reserved. Try another.';
  if (CONTACT_WORDS.test(u) || (u.replace(/\D/g, '').length >= 7)) return "Usernames can't include contact info, social handles or long numbers.";
  if (/^_|_$|__/.test(u)) return 'Usernames can\'t start or end with an underscore, or have two in a row.';
  return null;
}

function clubProblem(c) {
  if (c.length < 2 || c.length > 40) return 'Keep the club or team name between 2 and 40 characters.';
  const r = checkMessage(c);
  if (!r.ok) return "The club or team name can't include contact info or links.";
  return null;
}

async function getProfile(userId) {
  const { data } = await supabaseAdmin.from('profiles').select('username, username_changed_at, club').eq('id', userId).maybeSingle();
  return data || {};
}

const nextChange = (p) => (p.username && p.username_changed_at
  ? new Date(Date.parse(p.username_changed_at) + CHANGE_EVERY_DAYS * 86400e3).toISOString() : null);

module.exports = async (req, res) => {
  try {
    const user = await requireUser(req);
    if (!user) return res.status(401).json({ error: 'Sign in first.' });

    if (req.method === 'GET') {
      const p = await getProfile(user.id);
      const at = nextChange(p);
      return res.status(200).json({ username: p.username || null, club: p.club || null, canChangeUsernameAt: at && Date.parse(at) > Date.now() ? at : null });
    }
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed.' });

    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const username = String(body.username || '').trim().replace(/^@/, '');
    const club = String(body.club || '').trim().replace(/\s+/g, ' ');

    const p = await getProfile(user.id);
    const update = {};

    if (username && username !== p.username) {
      const problem = usernameProblem(username);
      if (problem) return res.status(400).json({ error: problem, field: 'username' });
      const changingCase = p.username && p.username.toLowerCase() === username.toLowerCase();
      const at = nextChange(p);
      if (!changingCase && at && Date.parse(at) > Date.now()) {
        return res.status(400).json({ error: `You can change your username again on ${new Date(at).toLocaleDateString('en-CA', { month: 'long', day: 'numeric' })}.`, field: 'username' });
      }
      const { data: taken } = await supabaseAdmin.from('profiles').select('id').ilike('username', username.replace(/_/g, '\\_')).neq('id', user.id).limit(1);
      if (taken && taken.length) return res.status(409).json({ error: 'That username is taken. Try another.', field: 'username' });
      update.username = username;
      if (!changingCase) update.username_changed_at = new Date().toISOString();
    } else if (!username && !p.username) {
      return res.status(400).json({ error: 'Choose a username.', field: 'username' });
    }

    if (club !== (p.club || '')) {
      if (club) {
        const problem = clubProblem(club);
        if (problem) return res.status(400).json({ error: problem, field: 'club' });
      }
      update.club = club || null;
    }

    if (Object.keys(update).length) {
      const { error } = await supabaseAdmin.from('profiles').upsert({ id: user.id, ...update }, { onConflict: 'id' });
      if (error && error.code === '23505') return res.status(409).json({ error: 'That username is taken. Try another.', field: 'username' });
      if (error) throw error;
    }
    const fresh = await getProfile(user.id);
    return res.status(200).json({ username: fresh.username, club: fresh.club || null });
  } catch (err) {
    console.error('account error', err);
    return res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
};
