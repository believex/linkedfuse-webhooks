// ONE-OFF: sends the "LinkedFuse Now Live" email to the people who signed up before launch.
// Remove this file after the send. Protected by a secret whose SHA-256 is below.
import { createClient } from '@supabase/supabase-js';
import { Resend } from 'resend';
import { createHash, timingSafeEqual } from 'node:crypto';
import { escapeHtml } from '../lib/http.js';

const KEY_HASH = 'c5065c32c8ad67374d9f38397efa1902f11d8a209fac9feaa9de6a37cda32b13';
const DOWNLOAD_URL = 'https://downloads.linkedfuse.com/LinkedFuse-Setup.exe';
const BEEHIIV = 'https://api.beehiiv.com/v2/publications/pub_052d8f60-40c6-45de-a319-e994fa5dffff/subscriptions/by_email/';

const ok = (k) => {
  const a = Buffer.from(createHash('sha256').update(String(k || '')).digest('hex'));
  const b = Buffer.from(KEY_HASH);
  return a.length === b.length && timingSafeEqual(a, b);
};

function message(u) {
  const name = escapeHtml(u.user_metadata?.first_name || 'there');
  return {
    from: 'LinkedFuse <noreply@mail.linkedfuse.com>',
    to: u.email,
    replyTo: 'mail@linkedfuse.com',
    subject: 'LinkedFuse Now Live',
    html: `
      <h2>Hi ${name}, LinkedFuse is now live!</h2>
      <p>Your wait is over. LinkedFuse is free forever, and you can download it now.</p>
      <p><a href="${DOWNLOAD_URL}"><strong>Download LinkedFuse for Windows</strong></a></p>
      <p><strong>Your Access Token:</strong> ${u.id}</p>
      <p>Install LinkedFuse, then sign in with this email address and your access token. Please keep this email, you'll need the token again.</p>
      <p>If Windows shows a warning when you open the file, click <em>More info</em>, then <em>Run anyway</em>.</p>
      <p>Questions? Email mail@linkedfuse.com.</p>
    `,
    text: `Hi ${u.user_metadata?.first_name || 'there'}, LinkedFuse is now live and free forever.\n\nDownload for Windows: ${DOWNLOAD_URL}\nYour access token: ${u.id}\n\nInstall LinkedFuse, then sign in with this email address and your access token. If Windows shows a warning, click More info, then Run anyway.\n\nQuestions? Email mail@linkedfuse.com.`,
  };
}

export default async function handler(req, res) {
  if (req.method !== 'POST' || !ok(req.body?.key)) return res.status(404).json({ error: 'Not found' });
  const { mode = 'dry', offset = 0, limit = 40, exclude = [], onlyEmail } = req.body;
  try {
    const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    let users = [];
    for (let page = 1; ; page++) {
      const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: 200 });
      if (error) throw error;
      users = users.concat(data.users);
      if (data.users.length < 200) break;
    }
    const skip = new Set(exclude.map((e) => e.toLowerCase()));
    users = users
      .filter((u) => u.email && u.user_metadata?.access_enabled !== false && !skip.has(u.email.toLowerCase()))
      .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));

    if (mode === 'list') {
      return res.json({ total: users.length, users: users.map((u) => [u.email, u.created_at.slice(0, 16)]) });
    }

    if (mode === 'test') {
      const u = users.find((x) => x.email.toLowerCase() === String(onlyEmail).toLowerCase());
      if (!u) return res.status(400).json({ error: 'No such user' });
      const r = await new Resend(process.env.RESEND_API_KEY).emails.send(message(u));
      return res.json({ sent: r.error ? 0 : 1, error: r.error?.message });
    }

    // Beehiiv check: only email people who are still subscribed.
    const slice = users.slice(offset, offset + limit);
    const eligible = [], skipped = [];
    for (const u of slice) {
      const r = await fetch(BEEHIIV + encodeURIComponent(u.email), { headers: { Authorization: `Bearer ${process.env.BEEHIIV_API_KEY}` } });
      const status = r.ok ? (await r.json()).data?.status : `http${r.status}`;
      (status === 'active' ? eligible : skipped).push(status === 'active' ? u : [u.email, status]);
    }
    if (mode === 'dry') return res.json({ total: users.length, offset, checked: slice.length, eligible: eligible.length, skipped });

    if (mode === 'send') {
      if (!eligible.length) return res.json({ total: users.length, offset, sent: 0, skipped });
      const r = await new Resend(process.env.RESEND_API_KEY).batch.send(eligible.map(message), { idempotencyKey: `launch-2026-12-15-${offset}-${limit}` });
      if (r.error) return res.status(502).json({ error: r.error.message });
      return res.json({ total: users.length, offset, sent: eligible.length, skipped, next: offset + limit < users.length ? offset + limit : null });
    }
    return res.status(400).json({ error: 'Bad mode' });
  } catch (e) {
    console.error('broadcast error', e);
    return res.status(500).json({ error: 'Failed' });
  }
}
