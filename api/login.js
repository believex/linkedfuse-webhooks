import { createClient } from '@supabase/supabase-js';
import { applyCors, EMAIL_RE, UUID_RE, rateLimited, clientIp } from '../lib/http.js';

// Desktop-app login. The app sends { email, token } (the Access Token from the
// welcome email = the Supabase user id). We verify it server-side with the admin
// key, which never leaves Vercel, and return a one-time token_hash that the app
// exchanges for a normal Supabase session with verifyOtp(). No password is set
// or used.
const FAIL = { error: 'Login failed. Check your email and access token.' };

export default async function handler(req, res) {
  applyCors(req, res);
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const token = String(req.body?.token || '').trim();

    if (rateLimited(`ip:${clientIp(req)}`, 20, 10 * 60 * 1000) ||
        rateLimited(`em:${email}`, 8, 10 * 60 * 1000)) {
      return res.status(429).json({ error: 'Too many attempts. Try again in a few minutes.' });
    }
    if (!EMAIL_RE.test(email) || !UUID_RE.test(token)) return res.status(401).json(FAIL);

    const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const { data, error } = await supabase.auth.admin.getUserById(token);
    const user = data?.user;
    // Same message for every failure so the endpoint can't be used to probe accounts.
    if (error || !user || (user.email || '').toLowerCase() !== email) return res.status(401).json(FAIL);

    // Beehiiv unsubscribe webhook switches this off.
    if (user.user_metadata?.access_enabled === false) {
      return res.status(403).json({ error: 'Your access is not active. Contact support@linkedfuse.com.' });
    }

    const { data: link, error: linkError } = await supabase.auth.admin.generateLink({
      type: 'magiclink',
      email,
    });
    if (linkError || !link?.properties?.hashed_token) {
      console.error('generateLink failed:', linkError?.message);
      return res.status(500).json({ error: 'Login service error. Try again shortly.' });
    }

    return res.status(200).json({ token_hash: link.properties.hashed_token });
  } catch (err) {
    console.error('Login error:', err.message);
    return res.status(500).json({ error: 'Login service error. Try again shortly.' });
  }
}
