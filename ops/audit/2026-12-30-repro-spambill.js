// Carried item check for audit 2026-12-30 (first raised 2026-10-21, again 12-09).
//
// /voice/status has two billing paths. The live one excludes calls where nobody
// spoke and calls flagged spam. The fallback one -- taken whenever the in-memory
// call is gone, which is exactly where a Twilio retry lands after endCall() --
// applies no exclusion at all. It only asks "have I billed this SID yet?", and
// for an excluded call the honest answer is 0, so the retry bills it in full.
//
// Twilio delivers status callbacks AT LEAST once, so the retry is not exotic.
process.env.PORT = '8134';
process.env.DATA_DIR = require('path').join(require('os').tmpdir(), 'dp-spambill-' + Date.now());
require('fs').mkdirSync(process.env.DATA_DIR, { recursive: true });
process.env.PUBLIC_URL = 'http://127.0.0.1:8134';
process.env.TWILIO_ACCOUNT_SID = 'ACtest'; process.env.TWILIO_AUTH_TOKEN = 'testtoken';
process.env.OWNER_EMAILS = 'owner@x.com'; process.env.DEV_UNLOCK = '1';

const aiEarly = require('./../../lib/ai');
const realCallAI = aiEarly.callAI;
global.__aiStub = null;
aiEarly.callAI = (...a) => (global.__aiStub ? global.__aiStub(...a) : realCallAI(...a));
require('./../../server.js');

const crypto = require('crypto');
const db = require('./../../lib/db'), auth = require('./../../lib/auth'), voice = require('./../../lib/voice');
let pass = 0, fail = 0;
const ok = (l, c, x) => { c ? pass++ : fail++; console.log((c ? '  PASS  ' : '  FAIL  ') + l + (!c && x !== undefined ? ' -> ' + String(x).slice(0, 300) : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function sign(url, params) {
  const data = Object.keys(params).sort().reduce((acc, k) => acc + k + params[k], url);
  return crypto.createHmac('sha1', 'testtoken').update(Buffer.from(data, 'utf8')).digest('base64');
}
async function hook(path, params) {
  const url = 'http://127.0.0.1:8134' + path;
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Forwarded-Proto': 'http', 'X-Twilio-Signature': sign(url, params) }, body: new URLSearchParams(params).toString() });
  return { status: r.status, text: await r.text() };
}

const BIZ = '+15550003333', ROBO = '+15559990000';

(async () => {
  await sleep(800);
  const { passHash, salt } = auth.hashPassword('x');
  const acc = db.createAccount({ email: 'shop@spambill.test', passHash, salt });
  db.updateAccount(acc.id, { subStatus: 'active', tier: 'frontdesk', plan: 'pro',
    voice: { number: BIZ, enabled: true, agentName: 'Sarah', record: false, spamFilter: false, textBack: false } });
  const prof = db.createProfile(acc.id, { name: 'Ace Plumbing', offer: 'plumbing repair', audience: 'homeowners' });
  const minutes = () => Number(db.getAccount(acc.id).voiceMinutesUsed || 0);

  // A 180-second call on which the caller never said a word: dead air, the case
  // the live path exists to exclude.
  const sid = 'CAdeadair0001';
  const account = db.getAccount(acc.id);
  voice.startCall(sid, { accountId: acc.id, account, profile: prof, direction: 'inbound', from: ROBO, to: BIZ });
  db.saveCall(acc.id, { sid, direction: 'inbound', from: ROBO, to: BIZ, status: 'in-progress', transcript: [] });

  const start = minutes();
  await hook('/voice/status', { CallSid: sid, CallStatus: 'completed', CallDuration: '180', From: ROBO, To: BIZ });
  await sleep(400);
  const afterFirst = minutes();
  ok('live path bills nothing for a call nobody spoke on', afterFirst - start === 0, `billed ${afterFirst - start} min`);
  ok('in-memory call was cleared, so a retry takes the fallback', voice.getCall(sid) === null, 'still in memory');

  // The same completed call, delivered a second time.
  await hook('/voice/status', { CallSid: sid, CallStatus: 'completed', CallDuration: '180', From: ROBO, To: BIZ });
  await sleep(400);
  const afterRetry = minutes();
  console.log(`     minutes billed: first delivery ${afterFirst - start}, after retry ${afterRetry - start}`);
  ok('EXPECTED: the retry bills nothing either', afterRetry - afterFirst === 0,
     `the retry billed ${afterRetry - afterFirst} min for a call the live path had deliberately excluded`);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(0);
})();
