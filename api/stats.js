// Owner-only stats. POST { email, token }: same credentials as the app (email + access token),
// and the email must be listed in admin_users.
import { createClient } from '@supabase/supabase-js';
import { applyCors, EMAIL_RE, UUID_RE, rateLimited, clientIp } from '../lib/http.js';
import { computeStats } from '../lib/stats.js';

const DAY = 86400000;

async function all(query) { // page through a Supabase select
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await query().range(from, from + 999);
    if (error) throw error;
    rows.push(...data);
    if (data.length < 1000) break;
  }
  return rows;
}

export default async function handler(req, res) {
  applyCors(req, res);
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (rateLimited(`stats:${clientIp(req)}`, 30, 10 * 60 * 1000)) return res.status(429).json({ error: 'Too many attempts.' });

  const email = String(req.body?.email || '').trim().toLowerCase();
  const token = String(req.body?.token || '').trim();
  if (!EMAIL_RE.test(email) || !UUID_RE.test(token)) return res.status(401).json({ error: 'Invalid credentials' });

  try {
    const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, { auth: { autoRefreshToken: false, persistSession: false } });
    const { data: u } = await supabase.auth.admin.getUserById(token);
    if (!u?.user || u.user.email?.toLowerCase() !== email) return res.status(401).json({ error: 'Invalid credentials' });
    const { data: admin } = await supabase.from('admin_users').select('email').eq('email', email).maybeSingle();
    if (!admin) return res.status(401).json({ error: 'Invalid credentials' });

    const since = new Date(Date.now() - 45 * DAY);
    const sinceDate = since.toISOString().slice(0, 10);
    let users = [];
    for (let page = 1; ; page++) {
      const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: 200 });
      if (error) throw error;
      users = users.concat(data.users);
      if (data.users.length < 200) break;
    }
    const [sessions, counters, campaigns, logs] = await Promise.all([
      all(() => supabase.from('app_sessions').select('user_id,install_id,app_version,os,started_at,last_seen').order('started_at', { ascending: true })),
      all(() => supabase.from('daily_action_counters').select('*').gte('date', sinceDate).order('date', { ascending: true })),
      all(() => supabase.from('campaigns').select('id,status').order('created_at', { ascending: true })),
      all(() => supabase.from('activity_logs').select('status,created_at').neq('status', 'success').gte('created_at', since.toISOString()).order('created_at', { ascending: true })),
    ]);
    const errorsByDay = {};
    for (const l of logs) { const d = l.created_at.slice(0, 10); errorsByDay[d] = (errorsByDay[d] || 0) + 1; }

    res.setHeader('Cache-Control', 'no-store');
    return res.json(computeStats({
      users: users.map((x) => ({ id: x.id, email: x.email, created_at: x.created_at, user_metadata: x.user_metadata })),
      sessions, counters, campaigns, errorsByDay,
    }));
  } catch (e) {
    console.error('stats error', e);
    return res.status(500).json({ error: 'Failed' });
  }
}
