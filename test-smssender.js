// Who is allowed to send a text, and from what number.
//
// Every customer texts from THEIR OWN Twilio line (`account.voice.number`),
// which each call site passes to sendSMS as `from`. The shared
// TWILIO_PHONE_NUMBER is only the owner's demo line. It used to be part of
// smsConfigured(), so a server without that owner-only variable sent no texts
// at all -- no booking confirmation, no emergency pre-alert to the on-call
// tech, no missed-call text-back -- even for a paying customer with their own
// number. These are real signed Twilio webhooks against the running server,
// with the Twilio REST API intercepted so no message can leave a test run.
process.env.PORT = '8107';
process.env.DATA_DIR = require('path').join(require('os').tmpdir(), 'dp-smssender-' + Date.now());
require('fs').mkdirSync(process.env.DATA_DIR, { recursive: true });
process.env.PUBLIC_URL = 'http://127.0.0.1:8107';
process.env.TWILIO_ACCOUNT_SID = 'ACtest'; process.env.TWILIO_AUTH_TOKEN = 'testtoken';
delete process.env.TWILIO_PHONE_NUMBER;        // the owner's shared demo line is NOT configured
process.env.OWNER_EMAILS = 'owner@sms.test'; process.env.DEV_UNLOCK = '1';

// voice.js destructures callAI at require time, so the stub goes in first.
const aiEarly = require('./lib/ai');
const realCallAI = aiEarly.callAI;
global.__aiStub = null;
aiEarly.callAI = (...a) => (global.__aiStub ? global.__aiStub(...a) : realCallAI(...a));

// Intercept Twilio REST: nothing leaves, and every attempt is recorded.
const realFetch = global.fetch;
let sent = [];
global.fetch = async (url, opts) => {
  const u = String(url);
  if (/api\.twilio\.com/.test(u)) {
    if (/Messages\.json/.test(u)) {
      const b = new URLSearchParams(String((opts && opts.body) || ''));
      sent.push({ to: b.get('To'), from: b.get('From'), body: String(b.get('Body') || '') });
      return new Response(JSON.stringify({ sid: 'SMtest' }), { status: 201 });
    }
    return new Response(JSON.stringify({ sid: 'CAtest', status: 'queued' }), { status: 201 });
  }
  return realFetch(url, opts);
};

require('./server.js');
const crypto = require('crypto');
const db = require('./lib/db'), auth = require('./lib/auth'), notify = require('./lib/notify');

let pass = 0, fail = 0;
const ok = (l, c, x) => { c ? pass++ : fail++; console.log((c ? '  PASS  ' : '  FAIL  ') + l + (!c && x !== undefined ? ' -> ' + String(x).slice(0, 300) : '')); };

function sign(url, params) {
  const data = Object.keys(params).sort().reduce((acc, k) => acc + k + params[k], url);
  return crypto.createHmac('sha1', 'testtoken').update(Buffer.from(data, 'utf8')).digest('base64');
}
async function hook(path, params) {
  const url = 'http://127.0.0.1:8107' + path;
  const r = await realFetch(url, { method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Forwarded-Proto': 'http', 'X-Twilio-Signature': sign(url, params) },
    body: new URLSearchParams(params).toString() });
  return { status: r.status, text: await r.text() };
}
const settle = (ms = 500) => new Promise((r) => setTimeout(r, ms));

const BIZ = '+15550009999', CUST = '+15557770001', CUST2 = '+15557770002', CUST3 = '+15557770003';
const ONCALL = '+13125559001';

(async () => {
  await settle(900);
  const { passHash, salt } = auth.hashPassword('x');

  // A paying customer with their own phone line. NOT the owner.
  const acc = db.createAccount({ email: 'shop@sms.test', passHash, salt });
  db.updateAccount(acc.id, { subStatus: 'active', tier: 'frontdesk', plan: 'pro',
    voice: { number: BIZ, enabled: true, agentName: 'Sarah', record: false,
             transferTo: ONCALL, textBack: true } });
  const prof = db.createProfile(acc.id, { name: 'Ace Plumbing', offer: 'plumbing repair', audience: 'homeowners' });

  console.log('== a customer with their own line can text, with no owner demo number set ==');
  ok('TWILIO_PHONE_NUMBER is unset for this run', !process.env.TWILIO_PHONE_NUMBER);
  ok('smsConfigured() is true on credentials alone', notify.smsConfigured() === true);

  sent = [];
  const appt = db.addAppointment(acc.id, { profileId: prof.id, name: 'Dave', phone: CUST,
    reason: 'boiler not firing', whenText: 'tomorrow 10am',
    startsAt: new Date(Date.now() + 86400000).toISOString() });
  const r1 = await notify.announceBooking({ account: db.getAccount(acc.id), profile: prof, appointment: appt });
  ok('the caller gets a booking confirmation', !!(r1.sms && r1.sms.ok), JSON.stringify(r1.sms));
  ok('it is sent FROM the customer\'s own line', sent.length === 1 && sent[0].from === BIZ, JSON.stringify(sent));
  ok('and TO the caller', sent.length === 1 && sent[0].to === CUST, JSON.stringify(sent));

  console.log('== the emergency pre-alert reaches the on-call tech ==');
  sent = [];
  global.__aiStub = async () => JSON.stringify({ say: 'Getting someone on the line now.', action: 'transfer', urgency: 'emergency' });
  const S1 = 'CAsms00000000000000000000000001';
  await hook('/voice/incoming', { CallSid: S1, To: BIZ, From: CUST2, StirVerstat: 'TN-Validation-Passed-A' });
  const t1 = await hook('/voice/turn', { CallSid: S1, SpeechResult: 'burst pipe, water across the basement, I need someone now', Confidence: '0.97' });
  await settle();
  ok('the call is being transferred', /<Dial/.test(t1.text));
  ok('the on-call tech was texted before their phone rang', sent.some((m) => m.to === ONCALL), JSON.stringify(sent));
  ok('the alert says it is an emergency', sent.some((m) => /EMERGENCY/.test(m.body)), JSON.stringify(sent.map((m) => m.body)));

  console.log('== the missed-call text-back fires ==');
  sent = [];
  const S2 = 'CAsms00000000000000000000000002';
  await hook('/voice/incoming', { CallSid: S2, To: BIZ, From: CUST3, StirVerstat: 'TN-Validation-Passed-A' });
  await hook('/voice/status', { CallSid: S2, CallStatus: 'completed', CallDuration: '9', From: CUST3, To: BIZ });
  await settle(700);
  ok('the caller who hung up got a text back', sent.some((m) => m.to === CUST3), JSON.stringify(sent));
  ok('from the shop\'s own line', sent.every((m) => m.from === BIZ), JSON.stringify(sent));

  console.log('== an account with NO line of its own still cannot text ==');
  sent = [];
  const bare = db.createAccount({ email: 'bare@sms.test', passHash, salt });
  db.updateAccount(bare.id, { subStatus: 'active', tier: 'frontdesk', plan: 'pro' });
  const r2 = await notify.sendSMS(CUST, 'hello', '');
  ok('refused, because there is no honest sender', r2.ok === false, JSON.stringify(r2));
  ok('and it says so in words the owner can act on', /number to text from/i.test(r2.error || ''), r2.error);
  ok('nothing was sent to Twilio', sent.length === 0, JSON.stringify(sent));

  console.log('== the owner\'s demo line is still the fallback when it is set ==');
  sent = [];
  process.env.TWILIO_PHONE_NUMBER = '+12136820000';
  const r3 = await notify.sendSMS(CUST, 'demo line', '');
  ok('sends from the shared demo number', r3.ok === true && sent.length === 1 && sent[0].from === '+12136820000', JSON.stringify([r3, sent]));
  delete process.env.TWILIO_PHONE_NUMBER;

  console.log('== no credentials means no texting at all ==');
  sent = [];
  const keepSid = process.env.TWILIO_ACCOUNT_SID;
  delete process.env.TWILIO_ACCOUNT_SID;
  ok('smsConfigured() is false without credentials', notify.smsConfigured() === false);
  const r4 = await notify.sendSMS(CUST, 'nope', BIZ);
  ok('refused as not configured', r4.ok === false && /not configured/i.test(r4.error || ''), JSON.stringify(r4));
  ok('nothing was sent to Twilio', sent.length === 0, JSON.stringify(sent));
  process.env.TWILIO_ACCOUNT_SID = keepSid;

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('SUITE ERROR', e); process.exit(1); });
