/*
  GET /api/release-due  — run daily by Vercel Cron (see vercel.json).

  Pays sellers for shipped orders whose hold period has ended without the
  buyer confirming or reporting a problem. Vercel sends the CRON_SECRET as a
  Bearer token; any other caller is refused.
*/

const { supabaseAdmin, releaseOrder } = require('./_lib');

module.exports = async (req, res) => {
  const expected = process.env.CRON_SECRET;
  if (!expected || req.headers.authorization !== `Bearer ${expected}`) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const { data: due, error } = await supabaseAdmin
    .from('orders')
    .select('id')
    .eq('status', 'shipped')
    .lte('release_at', new Date().toISOString())
    .limit(100);
  if (error) return res.status(500).json({ error: error.message });

  const results = [];
  for (const o of due || []) {
    results.push({ id: o.id, ...(await releaseOrder(o.id, ['shipped'])) });
  }
  return res.status(200).json({ processed: results.length, results });
};
