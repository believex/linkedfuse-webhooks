import { createClient } from '@supabase/supabase-js';
import { timingSafeEqual } from 'node:crypto';
import { EMAIL_RE } from '../lib/http.js';

// Beehiiv webhook URL must be .../api/unsubscribe?key=<UNSUBSCRIBE_SECRET>
function authorised(req) {
  const expected = process.env.UNSUBSCRIBE_SECRET;
  const given = String(req.query?.key || '');
  if (!expected || !given) return false;
  const a = Buffer.from(given), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }
  
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  if (!process.env.UNSUBSCRIBE_SECRET) {
    console.error('UNSUBSCRIBE_SECRET is not set; refusing all unsubscribe webhooks');
    return res.status(503).json({ error: 'Not configured' });
  }
  if (!authorised(req)) return res.status(401).json({ error: 'Unauthorized' });

  try {
    
    // Try multiple possible email locations in the payload
    const email = req.body?.data?.email 
      || req.body?.email 
      || req.body?.data?.subscriber?.email;
    
    if (!email || !EMAIL_RE.test(String(email))) {
      console.log('No valid email found in payload');
      return res.status(400).json({ error: 'Email not provided' });
    }

    console.log('Processing unsubscribe');

    const supabase = createClient(
      process.env.SUPABASE_URL,
      process.env.SUPABASE_SERVICE_KEY
    );

    // Use filter instead of listing all users
    const { data: { users }, error: fetchError } = await supabase.auth.admin.listUsers({
      filter: { email: String(email).toLowerCase() }
    });
    
    if (fetchError) throw fetchError;

    if (users && users.length > 0) {
      const { error: updateError } = await supabase.auth.admin.updateUserById(
        users[0].id,
        { user_metadata: { ...(users[0].user_metadata || {}), access_enabled: false } }
      );
      
      if (updateError) throw updateError;
      console.log('Access revoked');
    } else {
      console.log('No matching user');
    }

    return res.status(200).json({ success: true, message: 'Access revoked' });

  } catch (error) {
    console.error('Unsubscribe webhook error:', error);
    return res.status(500).json({ error: 'Webhook error' });
  }
}