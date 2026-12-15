// Pure statistics for the owner's stats page. No network access in here, so it can be tested with fake data.
const DAY = 86400000;
const iso = (t) => new Date(t).toISOString();
const day = (t) => iso(t).slice(0, 10);
const median = (a) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const round = (n, d = 1) => Math.round(n * 10 ** d) / 10 ** d;
const lastDays = (now, n) => Array.from({ length: n }, (_, i) => day(now - (n - 1 - i) * DAY));

export function computeStats({ users, sessions, counters, campaigns, errorsByDay = {}, now = Date.now() }) {
  const ONLINE_MS = 150000; // a launch is "online" if it pinged in the last 2.5 minutes
  const S = sessions.map((s) => ({ ...s, a: Date.parse(s.started_at), b: Date.parse(s.last_seen) }));
  const days30 = lastDays(now, 30), days14 = lastDays(now, 14);
  const emailOf = Object.fromEntries(users.map((u) => [u.id, u.email]));

  // --- Signups & activation ---
  const withAccess = users.filter((u) => u.user_metadata?.access_enabled !== false);
  const created = (n) => users.filter((u) => now - Date.parse(u.created_at) < n * DAY).length;
  const firstByUser = {};
  for (const s of S) if (!firstByUser[s.user_id] || s.a < firstByUser[s.user_id]) firstByUser[s.user_id] = s.a;
  const everOpened = new Set(S.map((s) => s.user_id));
  const signupsPerDay = days30.map((d) => [d, users.filter((u) => u.created_at.slice(0, 10) === d).length]);

  // --- Installs (one install id = one computer) ---
  const firstByInstall = {};
  for (const s of S) if (!firstByInstall[s.install_id] || s.a < firstByInstall[s.install_id]) firstByInstall[s.install_id] = s.a;
  const installsPerDay = days30.map((d) => [d, Object.values(firstByInstall).filter((t) => day(t) === d).length]);

  // --- Online now / daily-weekly-monthly active ---
  const online = S.filter((s) => now - s.b <= ONLINE_MS);
  const activeUsers = (n) => new Set(S.filter((s) => now - s.b < n * DAY).map((s) => s.user_id)).size;
  const dau = new Set(S.filter((s) => day(s.b) === day(now) || day(s.a) === day(now)).map((s) => s.user_id)).size;
  const wau = activeUsers(7), mau = activeUsers(30);

  // --- Concurrency: last 24h in 15-minute buckets, plus daily peak over 14 days ---
  const BUCKET = 15 * 60000, start = Math.floor((now - DAY) / BUCKET) * BUCKET;
  const bucketCount = (t0, t1) => new Set(S.filter((s) => s.a < t1 && s.b + 60000 > t0).map((s) => s.user_id)).size;
  const concurrency24h = Array.from({ length: 96 }, (_, i) => [iso(start + i * BUCKET), bucketCount(start + i * BUCKET, start + (i + 1) * BUCKET)]);
  const peakPerDay = days14.map((d) => {
    const t0 = Date.parse(d + 'T00:00:00Z'); let peak = 0;
    for (let i = 0; i < 96; i++) peak = Math.max(peak, bucketCount(t0 + i * BUCKET, t0 + (i + 1) * BUCKET));
    return [d, peak];
  });

  // --- Time in the app (minutes recorded by the app per user per day) ---
  const C = counters.filter((c) => c.date >= days30[0] && (c.active_minutes || 0) > 0);
  const minutesByDay = Object.fromEntries(days30.map((d) => [d, []]));
  const perUser = {};
  for (const c of C) {
    (minutesByDay[c.date] ||= []).push(c.active_minutes);
    (perUser[c.user_id] ||= { minutes: 0, days: 0, actions: 0 });
    perUser[c.user_id].minutes += c.active_minutes; perUser[c.user_id].days += 1;
  }
  for (const c of counters) if (c.date >= days30[0] && perUser[c.user_id]) perUser[c.user_id].actions += c.total_actions || 0;
  const allMins = C.map((c) => c.active_minutes);
  const avgHoursPerDay = days30.map((d) => [d, round(minutesByDay[d].length ? minutesByDay[d].reduce((x, y) => x + y, 0) / minutesByDay[d].length / 60 : 0, 2)]);
  const sessionLens = S.filter((s) => s.b > s.a).map((s) => (s.b - s.a) / 60000);

  // --- Retention by first-launch day ---
  const retention = [1, 7, 30].map((n) => {
    const cohort = Object.entries(firstByUser).filter(([, t]) => now - t >= n * DAY);
    const back = cohort.filter(([u, t]) => S.some((s) => s.user_id === u && s.b >= t + n * DAY - DAY / 2 && s.a <= t + n * DAY + DAY / 2)).length;
    return { day: n, cohort: cohort.length, returned: back, pct: cohort.length ? round((back / cohort.length) * 100, 0) : null };
  });

  // --- Actions ---
  const NON_COUNT = new Set(['id', 'user_id', 'date', 'created_at', 'updated_at', 'active_minutes', 'total_actions']);
  const byType = {};
  for (const c of counters) if (c.date >= days30[0]) for (const [k, v] of Object.entries(c)) if (!NON_COUNT.has(k) && typeof v === 'number') byType[k] = (byType[k] || 0) + v;
  const actionsPerDay = days30.map((d) => [d, counters.filter((c) => c.date === d).reduce((x, c) => x + (c.total_actions || 0), 0)]);

  // --- Versions & systems (latest launch of each install) ---
  const latest = {};
  for (const s of S) if (!latest[s.install_id] || s.a > latest[s.install_id].a) latest[s.install_id] = s;
  const tally = (key) => Object.entries(Object.values(latest).reduce((m, s) => ((m[s[key] || 'unknown'] = (m[s[key] || 'unknown'] || 0) + 1), m), {})).sort((a, b) => b[1] - a[1]);

  const campaignsByStatus = campaigns.reduce((m, c) => ((m[c.status || 'unknown'] = (m[c.status || 'unknown'] || 0) + 1), m), {});

  return {
    generatedAt: iso(now),
    headline: {
      onlineNow: new Set(online.map((s) => s.user_id)).size,
      signups: users.length, withAccess: withAccess.length,
      installs: Object.keys(firstByInstall).length,
      activated: everOpened.size,
      neverOpened: users.filter((u) => !everOpened.has(u.id)).length,
      dau, wau, mau, stickiness: mau ? round((dau / mau) * 100, 0) : null,
      avgHoursPerActiveDay: round(allMins.length ? allMins.reduce((x, y) => x + y, 0) / allMins.length / 60 : 0, 2),
      medianHoursPerActiveDay: round(median(allMins) / 60, 2),
      totalHours30d: round(allMins.reduce((x, y) => x + y, 0) / 60, 1),
      avgSessionMinutes: round(sessionLens.length ? sessionLens.reduce((x, y) => x + y, 0) / sessionLens.length : 0, 0),
      signups7d: created(7), signups30d: created(30),
      campaigns: campaigns.length,
    },
    onlineUsers: [...new Set(online.map((s) => emailOf[s.user_id]).filter(Boolean))],
    signupsPerDay, installsPerDay, avgHoursPerDay, peakPerDay, concurrency24h, actionsPerDay,
    actionsByType: Object.entries(byType).sort((a, b) => b[1] - a[1]),
    retention, versions: tally('app_version'), systems: tally('os'),
    campaignsByStatus: Object.entries(campaignsByStatus),
    errorsPerDay: days14.map((d) => [d, errorsByDay[d] || 0]),
    topUsers: Object.entries(perUser).map(([id, v]) => ({ email: emailOf[id] || id, hours: round(v.minutes / 60, 1), activeDays: v.days, actions: v.actions })).sort((a, b) => b.hours - a.hours).slice(0, 25),
  };
}
