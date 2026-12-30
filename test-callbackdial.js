// One dial at a time, per number.
//
// placeCallback records a call-back as 'called' only AFTER Twilio's Calls.json
// POST returns, so for the length of that round trip the "already called today"
// gate cannot see a call that is already ringing. Two requests for the same
// number inside that window used to both pass it and both ring the person --
// two AI voices on one phone, two billed calls, and under the TCPA two separate
// artificial-voice calls.
//
// The public form manufactures that alignment rather than merely allowing it:
// every submission arms its own un-awaited setTimeout(..., 1500), so two
// submissions a second apart fire two dials together. Every case below goes
// through the real /f/<slug> route for that reason.
process.env.PORT = '8132';
process.env.DATA_DIR = require('path').join(require('os').tmpdir(), 'dp-cbdial-' + Date.now());
require('fs').mkdirSync(process.env.DATA_DIR, { recursive: true });
process.env.PUBLIC_URL = 'http://127.0.0.1:8132';
process.env.TWILIO_ACCOUNT_SID = 'ACtest'; process.env.TWILIO_AUTH_TOKEN = 'testtoken';
process.env.OWNER_EMAILS = 'owner@x.com'; process.env.DEV_UNLOCK = '1';
// The quiet-hours gate is a different test's subject; keep the window open so
// this suite passes whatever hour CI runs at.
process.env.CALLBACK_EARLIEST = '0'; process.env.CALLBACK_LATEST = '24';

const aiEarly = require('./lib/ai');
const realCallAI = aiEarly.callAI;
global.__aiStub = null;
aiEarly.callAI = (...a) => (global.__aiStub ? global.__aiStub(...a) : realCallAI(...a));
require('./server.js');

const db = require('./lib/db'), auth = require('./lib/auth'),
      voice = require('./lib/voice'), callback = require('./lib/callback'),
      suppress = require('./lib/suppression');

let pass = 0, fail = 0;
const ok = (l, c, x) => { c ? pass++ : fail++; console.log((c ? '  PASS  ' : '  FAIL  ') + l + (!c && x !== undefined ? ' -> ' + String(x).slice(0, 300) : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Stand in for Twilio: count dials, and hold the await open for 400ms -- the
// middle of the 200-900ms round trip, and the window the guard has to cover.
let dials = [];
let throwNext = false;
voice.placeCall = async ({ to }) => {
  dials.push(to);
  await new Promise((r) => setTimeout(r, 400));
  if (throwNext) throw new Error('Twilio 500');
  return { sid: 'CA' + Math.random().toString(16).slice(2, 12), status: 'queued' };
};
const dialsTo = (n) => dials.filter((d) => d === n).length;

const A = '+15558884444', B = '+15558885555', C = '+15558886666';

(async () => {
  await sleep(800);
  const { passHash, salt } = auth.hashPassword('x');
  const acc = db.createAccount({ email: 'shop@cbdial.test', passHash, salt });
  db.updateAccount(acc.id, { subStatus: 'active', tier: 'frontdesk', plan: 'pro',
    voice: { number: '+15550003333', enabled: true, agentName: 'Sarah', record: false } });
  db.createProfile(acc.id, { name: 'Ace Plumbing', offer: 'plumbing repair', audience: 'homeowners' });
  const slug = callback.ensureFormSlug(db.getAccount(acc.id));

  const submit = (phone, name = 'Dana Reed') => fetch(`http://127.0.0.1:8132/f/${slug}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ name, phone, need: 'burst pipe', consent: '1' }).toString(),
  });
  // the form arms setTimeout(..., 1500); wait past it plus the stubbed round trip
  const settle = () => sleep(2600);
  const rowsFor = (n) => db.getCallbacks(acc.id, 200).filter((c) => c.phoneKey === suppress.phoneKey(n));

  // ---- 1. the race itself ----
  console.log('\n1. Same number, two submissions, dials landing together');
  dials = [];
  const r1 = await submit(A), r2 = await submit(A);
  ok('both submissions accepted', r1.status === 200 && r2.status === 200, `${r1.status}/${r2.status}`);
  ok('two rows created (the form does not dedupe on phoneKey)', rowsFor(A).length === 2, rowsFor(A).length);
  await settle();
  ok('exactly ONE AI call placed to that person', dialsTo(A) === 1, dialsTo(A) + ' dials');
  const aRows = rowsFor(A);
  ok('one row is "called", the other is not', aRows.filter((c) => c.status === 'called').length === 1,
     aRows.map((c) => c.status).join(','));
  ok('the blocked row says why', aRows.some((c) => /already ringing|already called/i.test(c.note || '')),
     aRows.map((c) => c.status + ':' + (c.note || '')).join(' | '));

  // ---- 2. the guard must not serialise unrelated people ----
  console.log('\n2. Two DIFFERENT numbers at the same moment both get through');
  dials = [];
  await Promise.all([submit(B, 'Sam Vale'), submit(C, 'Jo Kerr')]);
  await settle();
  ok('both numbers dialled', dialsTo(B) === 1 && dialsTo(C) === 1, `B=${dialsTo(B)} C=${dialsTo(C)}`);

  // ---- 3. a dial that fails releases the hold and stays retryable ----
  // Nothing stamps calledAt on a failed dial, so the once-a-day gate does not
  // cover this case -- only the finally does.
  console.log('\n3. A dial that throws releases the hold');
  dials = [];
  const D = '+15558887777';
  throwNext = true;
  await submit(D, 'Kit Doyle');
  await settle();
  throwNext = false;
  ok('first attempt dialled and failed', dialsTo(D) === 1 && rowsFor(D).some((c) => c.status === 'failed'),
     rowsFor(D).map((c) => c.status).join(','));
  await submit(D, 'Kit Doyle');
  await settle();
  ok('a later attempt is NOT stuck behind a stale hold', dialsTo(D) === 2, dialsTo(D) + ' dials');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
