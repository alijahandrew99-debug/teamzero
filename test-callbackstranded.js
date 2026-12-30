// A call-back request must not be able to go missing.
//
// db.addCallback stamps a new row 'new'. On the public form path the only thing
// that will ever dial it is an un-awaited setTimeout(..., 1500), and Render
// auto-deploys main, so the process going away inside that 1.5s window is a
// routine event. The timer dies with it and the row keeps the 'new' it was born
// with -- and runCallbackQueue only ever looked at 'queued', so the row was
// invisible to the sweeper for ever. The person had been told "Sarah will ring
// you in the next minute or so".
//
// This suite seeds a stranded row the way a dead process leaves one -- written
// to the store BEFORE the server boots, so no timer is ever armed for it -- and
// then waits for one real 60-second sweep. Slow on purpose: the point is that
// the production timer picks it up, not that a helper returns true.
const path = require('path'), fs = require('fs');
process.env.PORT = '8133';
process.env.DATA_DIR = path.join(require('os').tmpdir(), 'dp-cbstrand-' + Date.now());
fs.mkdirSync(process.env.DATA_DIR, { recursive: true });
process.env.PUBLIC_URL = 'http://127.0.0.1:8133';
process.env.TWILIO_ACCOUNT_SID = 'ACtest'; process.env.TWILIO_AUTH_TOKEN = 'testtoken';
process.env.OWNER_EMAILS = 'owner@x.com'; process.env.DEV_UNLOCK = '1';
process.env.CALLBACK_EARLIEST = '0'; process.env.CALLBACK_LATEST = '24';

// Seed the store before server.js is required, so nothing arms a timer for it.
const db = require('./lib/db'), auth = require('./lib/auth'),
      callback = require('./lib/callback'), suppress = require('./lib/suppression');

let pass = 0, fail = 0;
const ok = (l, c, x) => { c ? pass++ : fail++; console.log((c ? '  PASS  ' : '  FAIL  ') + l + (!c && x !== undefined ? ' -> ' + String(x).slice(0, 300) : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const { passHash, salt } = auth.hashPassword('x');
const acc = db.createAccount({ email: 'shop@strand.test', passHash, salt });
db.updateAccount(acc.id, { subStatus: 'active', tier: 'frontdesk', plan: 'pro',
  voice: { number: '+15550003333', enabled: true, agentName: 'Sarah', record: false } });
const prof = db.createProfile(acc.id, { name: 'Ace Plumbing', offer: 'plumbing repair', audience: 'homeowners' });

const STRANDED = '+15558884444', MIDDIAL = '+15558885555';
// updateCallback strips 'at' on purpose -- consent evidence is write-once -- so a
// backdated row has to be written to the store the way a dead process left it.
const CBFILE = path.join(process.env.DATA_DIR, 'callbacks.json');
const mk = (phone, atISO) => {
  const row = {
    id: db.uid(), accountId: acc.id, at: atISO, status: 'new',
    source: 'form', name: 'Dana Reed', phone, phoneKey: suppress.phoneKey(phone), need: 'burst pipe',
    consent: true, consentText: callback.consentText('Ace Plumbing', phone), consentAt: atISO,
    profileId: prof.id,
  };
  const all = fs.existsSync(CBFILE) ? JSON.parse(fs.readFileSync(CBFILE, 'utf8')) : [];
  all.push(row);
  fs.writeFileSync(CBFILE, JSON.stringify(all, null, 2));
  return row;
};
// Stranded: born five minutes ago, still 'new'.
const stranded = mk(STRANDED, new Date(Date.now() - 5 * 60000).toISOString());
// A row created just now is indistinguishable from one mid-dial, and must be
// left alone until it is past the threshold.
const fresh = mk(MIDDIAL, db.nowISO());

const aiEarly = require('./lib/ai');
const realCallAI = aiEarly.callAI;
global.__aiStub = null;
aiEarly.callAI = (...a) => (global.__aiStub ? global.__aiStub(...a) : realCallAI(...a));
require('./server.js');
const voice = require('./lib/voice');

const dials = [];
voice.placeCall = async ({ to }) => {
  dials.push(to);
  await new Promise((r) => setTimeout(r, 200));
  return { sid: 'CA' + Math.random().toString(16).slice(2, 12), status: 'queued' };
};
const row = (id) => db.getCallbacks(acc.id, 200).find((c) => c.id === id) || {};

(async () => {
  await sleep(800);
  console.log('\nSeeded state');
  const ageMin = (Date.now() - Date.parse(row(stranded.id).at)) / 60000;
  ok("stranded row is 'new' and five minutes old",
     row(stranded.id).status === 'new' && ageMin > 4.5 && ageMin < 6,
     row(stranded.id).status + ", " + ageMin.toFixed(1) + "min old");
  ok("just-created row is 'new' too", row(fresh.id).status === 'new', row(fresh.id).status);
  ok('nothing dialled at boot', dials.length === 0, dials.join(','));

  console.log('\nWaiting for one real 60s sweep...');
  for (let i = 0; i < 70 && !dials.length; i++) await sleep(1000);

  ok('the stranded request was finally dialled', dials.includes(STRANDED), dials.join(',') || 'never dialled');
  ok("and its row moved off 'new'", row(stranded.id).status === 'called', row(stranded.id).status);
  // The fresh row is ~60s old by now -- still inside the 2-minute threshold, so
  // the sweep must not have touched it.
  ok('a row that could still be mid-dial was left alone', !dials.includes(MIDDIAL),
     'swept a row only ' + Math.round((Date.now() - Date.parse(row(fresh.id).at)) / 1000) + 's old');

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
