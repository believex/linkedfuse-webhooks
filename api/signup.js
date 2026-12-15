import { createClient } from '@supabase/supabase-js';
import { Resend } from 'resend';
import { applyCors, EMAIL_RE, escapeHtml, rateLimited, clientIp } from '../lib/http.js';

export default async function handler(req, res) {
  applyCors(req, res);
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  let createdUserId = null;
  const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  try {
    if (rateLimited(`signup:${clientIp(req)}`, 5, 10 * 60 * 1000)) {
      return res.status(429).json({ error: 'Too many attempts. Please try again later.' });
    }

    const firstName = String(req.body?.firstName || '').trim().slice(0, 80);
    const email = String(req.body?.email || '').trim().toLowerCase();
    const referralSource = String(req.body?.referralSource || '').trim().slice(0, 80) || null;

    if (!firstName || !EMAIL_RE.test(email) || email.length > 254) {
      return res.status(400).json({ error: 'Please enter a valid name and email.' });
    }

    // 1. Create Supabase Auth user
    const { data: authData, error: authError } = await supabase.auth.admin.createUser({
      email,
      email_confirm: true,
      user_metadata: { first_name: firstName, access_enabled: true, referral_source: referralSource },
    });
    if (authError) {
      if (/already|registered|exists/i.test(authError.message)) {
        return res.status(409).json({ error: 'This email is already on the list.' });
      }
      throw authError;
    }
    createdUserId = authData.user.id;

    // 2. Subscribe to Beehiiv
    const beehiivResponse = await fetch(
      'https://api.beehiiv.com/v2/publications/pub_052d8f60-40c6-45de-a319-e994fa5dffff/subscriptions',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${process.env.BEEHIIV_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ email, reactivate_existing: false, send_welcome_email: false }),
      },
    );
    if (!beehiivResponse.ok) throw new Error(`Beehiiv subscription failed (${beehiivResponse.status})`);

    // 3. Welcome email with the download link and access token
    const DOWNLOAD_URL = 'https://downloads.linkedfuse.com/LinkedFuse-Setup.exe'; // always the latest release
    const resend = new Resend(process.env.RESEND_API_KEY);
    const { error: sendError } = await resend.emails.send({
      from: 'LinkedFuse <noreply@mail.linkedfuse.com>',
      to: email,
      subject: 'Welcome to LinkedFuse - Download and Access Token',
      html: `
        <h2>Welcome ${escapeHtml(firstName)}!</h2>
        <p>Your LinkedFuse account has been created.</p>
        <p><a href="${DOWNLOAD_URL}"><strong>Download LinkedFuse for Windows</strong></a></p>
        <p><strong>Your Access Token:</strong> ${authData.user.id}</p>
        <p>Install LinkedFuse, then sign in with this email address and your access token. Please keep this email, you'll need the token again.</p>
        <p>If Windows shows a warning when you open the file, click <em>More info</em>, then <em>Run anyway</em>.</p>
      `,
    });
    if (sendError) throw new Error(`Resend failed: ${sendError.message}`);

    // 4. Tell the owner about the new signup. Best effort: never affects the signup itself.
    try {
      await resend.emails.send({
        from: 'LinkedFuse <noreply@mail.linkedfuse.com>',
        to: 'mail@linkedfuse.com',
        subject: 'New LinkedFuse signup',
        html: `<p>New signup: <strong>${escapeHtml(email)}</strong>${firstName ? ` (${escapeHtml(firstName)})` : ''}</p><p>${new Date().toISOString()}</p>`,
      });
    } catch (e) {
      console.error('Signup alert failed:', e.message);
    }

    return res.status(200).json({ success: true, message: 'Signup successful' });
  } catch (error) {
    console.error('Signup error:', error.message);
    // Roll back so the person can simply try again (no orphaned half-signup).
    if (createdUserId) {
      await supabase.auth.admin.deleteUser(createdUserId).catch((e) => console.error('Rollback failed:', e.message));
    }
    return res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
}
