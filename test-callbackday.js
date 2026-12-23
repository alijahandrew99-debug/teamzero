// Call-back "once a day per number" suite.
//
// Gate 3 of placeCallback is the only per-number throttle on the AI dialler, and
// the thing that makes "a person who submits the form three times gets one call,
// not three" true. It compared UTC calendar days while every other gate on the
// same path (quiet hours) uses the BUSINESS's local day, so for every US zone the
// day rolled over INSIDE the 9am-8pm calling window and the throttle switched off
// for the rest of the evening.
//
// The dial itself is stubbed (we are not calling Twilio), but everything above it
// is real: a real POST to the real public /f/<slug> route, the real consent check,
// the real do-not-call check, the real gate 3.
process.env.PORT = '8117';
process.env.DATA_DIR = require('path').join(require('os').tmpdir(), 'dp-cbday-' + Date.now());
require('fs').mkdirSync(process.env.DATA_DIR, { recursive: true });
process.env.PUBLIC_URL = 'http://127.0.0.1:8117';
process.env.TWILIO_ACCOUNT_SID = 'ACtest'; process.env.TWILIO_AUTH_TOKEN = 'testtoken';
process.env.TWILIO_PHONE_NUMBER = '+15550000000';
process.env.OWNER_EMAILS = 'nobody@example.com'; process.env.DEV_UNLOCK = '1';

const voice = require('./lib/voice');
// Stub the one call that would reach Twilio. Everything else runs for real.
const dials = [];
voice.placeCall = async ({ to, from }) => {
  dials.push({ to, from, at: new Date().toISOString() });
  return { sid: 'CA' + dials.length.toString().padStart(30, '0'), status: 'queued' };
};
require('./server.js');

const db = require('./lib/db');
const callback = require('./lib/callback');
let pass = 0, fail = 0;
const ok = (l, c, x) => { c ? pass++ : fail++; console.log((c ? '  PASS  ' : '  FAIL  ') + l + (!c && x !== undefined ? ' -> ' + String(x).slice(0, 300) : '')); };

// ---- a frozen clock, so "4:30pm Pacific" is a thing we can be at ----
const RealDate = Date;
let FIXED = null;
global.Date = class extends RealDate {
  constructor(...a) { super(...(a.length ? a : [FIXED === null ? RealDate.now() : FIXED])); }
  static now() { return FIXED === null ? RealDate.now() : FIXED; }
};
const at = (iso) => { FIXED = new RealDate(iso).getTime(); };
const realNow = () => { FIXED = null; };

const TZ = 'America/Los_Angeles';
const SLUG = 'cbdayslug';
const BIZ_NUMBER = '+15551110000';
const CALLER = '5551230001';

function localClock(iso, tz = TZ) {
  return new Intl.DateTimeFormat('en-US', { timeZone: tz, dateStyle: 'short', timeStyle: 'short' }).format(new RealDate(iso));
}

async function submitForm(phone) {
  const body = new URLSearchParams({ name: 'Pat Caller', phone, need: 'water heater', consent: '1' }).toString();
  const r = await fetch(`http://127.0.0.1:8117/f/${SLUG}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Forwarded-Proto': 'http' },
    body,
  });
  return { status: r.status, text: await r.text() };
}
// The form answers the browser first and dials 1500ms later, un-awaited.
const settle = () => new Promise((r) => setTimeout(r, 2200));

(async () => {
  realNow();
  const acct = db.createAccount({ email: 'shop@example.com', passHash: 'x', salt: 'y' });
  db.updateAccount(acct.id, { plan: 'frontdesk', tier: 'frontdesk', subStatus: 'active', formSlug: SLUG });
  const prof = db.createProfile(acct.id, { name: 'Pacific Plumbing' });
  db.saveProfileVoice(acct.id, prof.id, { enabled: true, number: BIZ_NUMBER, timezone: TZ, agentName: 'Robin' });

  // --- 1. the morning call goes out ---
  at('2026-12-23T18:00:00.000Z');                       // 10:00 Pacific
  console.log(`\n  (clock: ${localClock('2026-12-23T18:00:00.000Z')} Pacific — inside calling hours)`);
  let r = await submitForm(CALLER);
  ok('the form accepts the first request', r.status === 200, r.status);
  await settle();
  ok('and the AI rings them once', dials.length === 1, dials.length);

  // --- 2. the same number, same local day, after the UTC day has rolled ---
  at('2026-12-24T00:30:00.000Z');                       // 16:30 Pacific, SAME local day
  console.log(`\n  (clock: ${localClock('2026-12-24T00:30:00.000Z')} Pacific — still the same local day, still inside calling hours)`);
  const hrs = callback.withinCallingHours(TZ);
  ok('still inside the calling window, so nothing is queued for tomorrow', hrs.ok === true, JSON.stringify(hrs));
  r = await submitForm(CALLER);
  ok('the form accepts a second request (it always does — it is a new row)', r.status === 200, r.status);
  await settle();
  ok('gate 3 stops the SECOND dial to the same number on the same local day', dials.length === 1, `${dials.length} dials: ${JSON.stringify(dials.map((d) => d.at))}`);

  // --- 3. late evening, same local day ---
  at('2026-12-24T03:45:00.000Z');                       // 19:45 Pacific, SAME local day
  console.log(`\n  (clock: ${localClock('2026-12-24T03:45:00.000Z')} Pacific — same local day, last hour of the window)`);
  r = await submitForm(CALLER);
  await settle();
  ok('and a third request that evening is still only one call in total', dials.length === 1, dials.length);

  // --- 4. the next LOCAL day really does get a fresh call ---
  at('2026-12-24T18:00:00.000Z');                       // 10:00 Pacific, next local day
  console.log(`\n  (clock: ${localClock('2026-12-24T18:00:00.000Z')} Pacific — a genuinely new local day)`);
  r = await submitForm(CALLER);
  await settle();
  ok('a new local day allows a new call-back', dials.length === 2, dials.length);

  // --- 5. a different number is never blocked by another number's call ---
  r = await submitForm('5559998888');
  await settle();
  ok('a different number is unaffected', dials.length === 3, dials.length);

  // --- 6. the helper itself, directly ---
  at('2026-12-24T18:00:00.000Z');
  ok('calledToday() is true for a number called earlier the same local day',
    callback.calledToday(acct.id, require('./lib/suppression').phoneKey('+1' + CALLER), TZ) === true);
  ok('calledToday() is false for a number never called',
    callback.calledToday(acct.id, require('./lib/suppression').phoneKey('+15550001111'), TZ) === false);

  // --- 7. localDay agrees with Intl for the zones customers are actually in ---
  ok('callback.localDay is exported', typeof callback.localDay === 'function', typeof callback.localDay);
  for (const [tz, iso, want] of (typeof callback.localDay === 'function' ? [
    ['America/Los_Angeles', '2026-12-24T00:30:00.000Z', '2026-12-23'],
    ['America/Chicago', '2026-12-24T00:30:00.000Z', '2026-12-23'],
    ['America/New_York', '2026-12-24T00:30:00.000Z', '2026-12-23'],
    ['America/New_York', '2026-12-24T06:30:00.000Z', '2026-12-24'],
    ['Pacific/Honolulu', '2026-12-24T07:00:00.000Z', '2026-12-23'],
  ] : [])) {
    const got = callback.localDay(tz, new RealDate(iso));
    ok(`localDay(${tz}, ${iso}) === ${want}`, got === want, got);
  }
  if (typeof callback.localDay === 'function') {
    ok('localDay falls back to the UTC day on a nonsense zone',
      callback.localDay('Not/AZone', new RealDate('2026-12-24T00:30:00.000Z')) === '2026-12-24');
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  // Without this an assertion that THROWS leaves the http server holding the
  // event loop open and the suite hangs instead of failing.
  console.error('\n  FAIL  suite threw: ' + (e && e.stack || e));
  process.exit(1);
});
