// Repro for audit 2026-12-30 — lens (d), the voice call state machine.
//
// Two findings, both driven through the REAL public call-back route (/f/<slug>),
// so a pass means the whole path behaves, not just a helper:
//
//   A. DOUBLE DIAL. placeCallback checks "called today" (server.js:343) BEFORE
//      the Twilio await (server.js:362) and marks calledAt AFTER it
//      (server.js:368). Two submissions of the same number whose dials land
//      inside that window both pass the gate and both ring the person.
//
//   B. STRANDED 'new'. db.addCallback stamps status:'new' (lib/db.js:525) and
//      the form path's only dial is an un-awaited setTimeout(...,1500)
//      (server.js:1013). runCallbackQueue only ever looks at status==='queued'
//      (server.js:379), so a row whose timer never fired -- a deploy, a crash --
//      is invisible to the sweeper for ever.
process.env.PORT = '8131';
process.env.DATA_DIR = require('path').join(require('os').tmpdir(), 'dp-inflight-' + Date.now());
require('fs').mkdirSync(process.env.DATA_DIR, { recursive: true });
process.env.PUBLIC_URL = 'http://127.0.0.1:8131';
process.env.TWILIO_ACCOUNT_SID = 'ACtest'; process.env.TWILIO_AUTH_TOKEN = 'testtoken';
process.env.OWNER_EMAILS = 'owner@x.com'; process.env.DEV_UNLOCK = '1';
// Keep the quiet-hours gate out of the way: this repro is about the dial race,
// and the audit runs at 06:33 America/Chicago where the real window is shut.
process.env.CALLBACK_EARLIEST = '0'; process.env.CALLBACK_LATEST = '24';

const aiEarly = require('./../../lib/ai');
const realCallAI = aiEarly.callAI;
global.__aiStub = null;
aiEarly.callAI = (...a) => (global.__aiStub ? global.__aiStub(...a) : realCallAI(...a));
require('./../../server.js');

const db = require('./../../lib/db'), auth = require('./../../lib/auth'),
      voice = require('./../../lib/voice'), callback = require('./../../lib/callback'),
      suppress = require('./../../lib/suppression');

let pass = 0, fail = 0;
const ok = (l, c, x) => { c ? pass++ : fail++; console.log((c ? '  PASS  ' : '  FAIL  ') + l + (!c && x !== undefined ? ' -> ' + String(x).slice(0, 300) : '')); };

// Stand in for Twilio's Calls.json POST: count every dial and hold the await
// open for 400ms, the middle of the 200-900ms round trip COST.md implies.
const dials = [];
voice.placeCall = async ({ to, from }) => {
  dials.push({ to, at: Date.now() });
  await new Promise((r) => setTimeout(r, 400));
  return { sid: 'CA' + Math.random().toString(16).slice(2, 12), status: 'queued' };
};

const CUST = '+15558884444';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  await sleep(800);
  const { passHash, salt } = auth.hashPassword('x');
  const acc = db.createAccount({ email: 'shop@inflight.test', passHash, salt });
  db.updateAccount(acc.id, { subStatus: 'active', tier: 'frontdesk', plan: 'pro',
    voice: { number: '+15550003333', enabled: true, agentName: 'Sarah', record: false } });
  db.createProfile(acc.id, { name: 'Ace Plumbing', offer: 'plumbing repair', audience: 'homeowners' });
  const slug = callback.ensureFormSlug(db.getAccount(acc.id));

  const submit = () => fetch(`http://127.0.0.1:8131/f/${slug}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ name: 'Dana Reed', phone: CUST, need: 'burst pipe', consent: '1' }).toString(),
  });

  // ---- A. two submissions of the same number, dials landing together ----
  console.log('\nA. Same number submitted twice; both dials land inside the Twilio round trip');
  const r1 = await submit();
  const r2 = await submit();
  ok('both submissions accepted', r1.status === 200 && r2.status === 200, `${r1.status}/${r2.status}`);
  const rowsAfter = db.getCallbacks(acc.id, 50).filter((c) => c.phoneKey === suppress.phoneKey(CUST));
  ok('two separate call-back rows created (no dedupe on phoneKey)', rowsAfter.length === 2, rowsAfter.length);
  // the form arms setTimeout(...,1500); wait past it plus the stubbed round trip
  await sleep(2600);
  console.log(`     dials placed to ${CUST}: ${dials.filter((d) => d.to === CUST).length}`);
  ok('EXPECTED (correct behaviour): exactly ONE AI call to this person',
     dials.filter((d) => d.to === CUST).length === 1,
     dials.filter((d) => d.to === CUST).length + ' calls — the once-a-day gate was checked before the dial and marked after it');

  // ---- B. a 'new' row the timer never got to is invisible to the sweeper ----
  console.log('\nB. A form row whose 1500ms timer never fired (deploy/crash in the window)');
  const stranded = db.addCallback(acc.id, {
    source: 'form', name: 'Sam Vale', phone: '+15557776666', phoneKey: suppress.phoneKey('+15557776666'),
    need: 'no hot water', consent: true, consentText: callback.consentText('Ace Plumbing', '+15557776666'),
    consentAt: db.nowISO(), profileId: db.getProfiles(acc.id)[0].id,
  });
  ok("row is created at status 'new'", stranded.status === 'new', stranded.status);
  const seenByQueue = db.readCollection('callbacks')
    .filter((c) => c.status === 'queued' && (!c.dueAt || Date.parse(c.dueAt) <= Date.now()))
    .some((c) => c.id === stranded.id);
  ok('EXPECTED (correct behaviour): the queue sweeper can see this row',
     seenByQueue, "runCallbackQueue filters status==='queued' only, so a stranded 'new' row is never retried");
  // and prove it stays stranded across a full sweep interval
  const before = dials.length;
  await sleep(1200);
  ok('EXPECTED: stranded row eventually dialled', dials.length > before,
     'still never dialled; the person was told "Sarah will ring you in the next minute or so"');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(0);
})();
