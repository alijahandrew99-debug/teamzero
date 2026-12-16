// The "Answering is OFF" switch has to switch off BOTH halves of the agent.
//
// /voice/incoming has always honoured vcfg.enabled (<Reject reason="busy">, so
// the caller falls through to their carrier voicemail). /sms/incoming never
// read the flag, so an owner who turned answering off -- having just been told
// "callers will get your voicemail instead of the AI until you switch it back
// on" -- still had the AI answering texts, booking jobs into a diary nobody was
// watching, emailing booking announcements and firing booking.created hooks.
//
// Every webhook below is a REAL signed Twilio POST against the running server,
// so a pass means the whole route is gated, not just a helper. STOP is asserted
// separately and on purpose: an opt-out is law, and must keep working whatever
// the toggle says.
process.env.PORT = '8132'; process.env.DATA_DIR = require('path').join(require('os').tmpdir(), 'dp-smsfix-' + Date.now());
require('fs').mkdirSync(process.env.DATA_DIR, { recursive: true });
process.env.PUBLIC_URL = 'http://127.0.0.1:8132';
process.env.TWILIO_ACCOUNT_SID = 'ACtest'; process.env.TWILIO_AUTH_TOKEN = 'testtoken';
process.env.OWNER_EMAILS = 'owner@x.com'; process.env.DEV_UNLOCK = '1';
const aiEarly = require('./lib/ai');
const realCallAI = aiEarly.callAI;
global.__aiStub = null;
aiEarly.callAI = (...a) => (global.__aiStub ? global.__aiStub(...a) : realCallAI(...a));
require('./server.js');
const crypto = require('crypto');
const db = require('./lib/db'), auth = require('./lib/auth');
const suppress = require('./lib/suppression');
let pass = 0, fail = 0;
const ok = (l, c, x) => { c ? pass++ : fail++; console.log((c ? '  PASS  ' : '  FAIL  ') + l + (!c && x !== undefined ? ' -> ' + String(x).slice(0, 300) : '')); };
function sign(url, params) {
  const data = Object.keys(params).sort().reduce((acc, k) => acc + k + params[k], url);
  return crypto.createHmac('sha1', 'testtoken').update(Buffer.from(data, 'utf8')).digest('base64');
}
async function hook(path, params) {
  const url = 'http://127.0.0.1:8132' + path;
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Forwarded-Proto': 'http', 'X-Twilio-Signature': sign(url, params) }, body: new URLSearchParams(params).toString() });
  return { status: r.status, text: await r.text() };
}
const BIZ = '+15550007777', T1 = '+15558881234', T2 = '+15558885678', T3 = '+15558889999';
const booked = JSON.stringify({ say: 'Booked you in.', action: 'book', name: 'Dana', reason: 'burst pipe', when: 'Tuesday 2pm', whenISO: new Date(Date.now() + 86400000).toISOString(), urgency: 'routine' });

(async () => {
  await new Promise((r) => setTimeout(r, 800));
  const { passHash, salt } = auth.hashPassword('x');
  const acc = db.createAccount({ email: 'shop@smsfix.test', passHash, salt });
  db.updateAccount(acc.id, { subStatus: 'active', tier: 'frontdesk', plan: 'pro' });
  const prof = db.createProfile(acc.id, { name: 'Ace Plumbing', offer: 'plumbing repair', audience: 'homeowners' });
  db.saveProfileVoice(acc.id, prof.id, { number: BIZ, enabled: false, agentName: 'Sarah', record: false });

  console.log('\n--- answering OFF ---');
  let asked = false;
  global.__aiStub = async () => { asked = true; return booked; };
  const r1 = await hook('/sms/incoming', { MessageSid: 'SM1', From: T1, To: BIZ, Body: 'my pipe is leaking, can someone come Tuesday?' });
  await new Promise((r) => setTimeout(r, 250));
  ok('a CALL is still rejected', /<Reject/.test((await hook('/voice/incoming', { CallSid: 'CA1', From: T1, To: BIZ, CallStatus: 'ringing' })).text));
  ok('the texter gets silence, not an AI reply', r1.status === 200 && !/<Message>/.test(r1.text), r1.text);
  ok('no AI call was made (no spend)', asked === false);
  ok('no job was booked', db.getAppointments(acc.id).length === 0, JSON.stringify(db.getAppointments(acc.id)));
  // Matched on "Text from", not just the trailing reason: /voice/incoming logs
  // the near-identical "Call from ... answering is switched off" for the call
  // above, and a looser pattern passes on that line even with the gate missing.
  ok('the owner is told a TEXT went unanswered',
    db.getActivity(acc.id, 20).some((a) => /^Text from .* answering is switched off/.test(a.msg || '')),
    JSON.stringify(db.getActivity(acc.id, 20).map((a) => a.msg)));

  console.log('\n--- STOP must still work while answering is OFF (it is law) ---');
  const r2 = await hook('/sms/incoming', { MessageSid: 'SM2', From: T2, To: BIZ, Body: 'STOP' });
  ok('STOP is acknowledged', /<Message>/.test(r2.text) && /unsubscribed/i.test(r2.text), r2.text);
  ok('STOP actually suppressed the number', suppress.isPhoneSuppressed(acc.id, T2).blocked === true);

  console.log('\n--- answering back ON: unchanged behaviour ---');
  db.saveProfileVoice(acc.id, prof.id, { enabled: true });
  asked = false;
  const r3 = await hook('/sms/incoming', { MessageSid: 'SM3', From: T3, To: BIZ, Body: 'can someone come Tuesday?' });
  await new Promise((r) => setTimeout(r, 250));
  ok('the texter gets an AI reply again', /<Message>/.test(r3.text) && asked, r3.text);
  ok('and the job books again', db.getAppointments(acc.id).length === 1, JSON.stringify(db.getAppointments(acc.id)));

  console.log(`\n${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
})();
