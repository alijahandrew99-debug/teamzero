// Repro for ops/audit/2026-12-02.md §1 -- plans.consume() computes the new
// usage counter from a snapshot the CALLER took before an `await`, so metered
// leads that landed during that await are silently erased.
//
//   node ops/audit/2026-12-02-repro-consume.js
//
// Uses a throwaway DATA_DIR, touches no real data, makes no network calls. It
// drives the real lib/db.js and lib/plans.js and replays the exact interleaving
// the night shift produces every night (server.js:747-750 launches
// agents.keeperRun WITHOUT awaiting it, then startProspectJob; both meter the
// same account), so a pass here is the real behaviour, not a model of it.
const os = require('os'), path = require('path');
process.env.DATA_DIR = path.join(os.tmpdir(), 'dp-consume-repro-' + Date.now());
require('fs').mkdirSync(process.env.DATA_DIR, { recursive: true });

const ROOT = path.join(__dirname, '..', '..');
const db = require(path.join(ROOT, 'lib/db'));
const plans = require(path.join(ROOT, 'lib/plans'));

const line = (s) => console.log(s);
let fails = 0;
function check(label, got, want) {
  const ok = got === want;
  if (!ok) fails++;
  line(`  ${ok ? 'PASS' : 'FAIL'}  ${label}: got ${got}, want ${want}`);
}

function freshAccount(patch = {}) {
  const a = db.createAccount({ email: `shop-${db.uid()}@repro.test`, passHash: 'x', salt: 'y' });
  return db.updateAccount(a.id, { tier: 'frontdesk', subStatus: 'active', usagePeriod: plans.periodKey(), leadsUsed: 0, ...patch });
}

// ---------------------------------------------------------------- case 1
// The night shift, exactly as server.js:747-750 runs it.
async function case1() {
  line('--- 1. KEEPER holds a snapshot across its draft await; PROSPECTOR meters 20 ---');
  line('    agents.js:473 reads the account, agents.js:482 awaits the draft,');
  line('    agents.js:495 calls plans.consume(acct, 1) with the PRE-await object.');
  const id = freshAccount().id;

  // agents.js:473 -- keeperRun's per-iteration read, before the await.
  const acct = db.getAccount(id);

  // agents.js:482 -- `await outboundDraft(...)`: seconds of AI time. Everything
  // below runs during it. This is server.js:248-253's onProgress, which reads
  // the account fresh every time and so accumulates correctly on its own.
  await (async () => {
    for (let i = 0; i < 20; i++) plans.consume(db.getAccount(id), 1, false);
  })();
  check('PROSPECTOR alone recorded its 20', Number(db.getAccount(id).leadsUsed), 20);

  // agents.js:495 -- keeperRun resumes and meters its own lead.
  plans.consume(acct, 1, false);
  check('21 leads metered, account shows', Number(db.getAccount(id).leadsUsed), 21);
}

// ---------------------------------------------------------------- case 2
// The same shape, but across the plan ceiling, so the TOP-UP balance the
// customer PAID for is re-derived from the stale snapshot too.
async function case2() {
  line('\n--- 2. Same race at the plan ceiling: the paid top-up balance drifts ---');
  // frontdesk includes 200 leads. Start 1 under the line with 100 top-up leads.
  const id = freshAccount({ leadsUsed: 199, topupLeads: 100 }).id;
  const acct = db.getAccount(id);                 // snapshot: leadsUsed 199
  await (async () => {
    for (let i = 0; i < 5; i++) plans.consume(db.getAccount(id), 1, false);
  })();                                            // -> 204 used, 4 drawn
  const mid = db.getAccount(id);
  line(`    after PROSPECTOR's 5: leadsUsed ${mid.leadsUsed}, topupLeads ${mid.topupLeads}`);
  plans.consume(acct, 1, false);                   // stale: writes 199+1 = 200
  const end = db.getAccount(id);
  check('6 leads past 199, leadsUsed', Number(end.leadsUsed), 205);
  check('5 of them past the 200 ceiling, topupLeads', Number(end.topupLeads), 95);
}

// ---------------------------------------------------------------- case 3
// Proof this is the SNAPSHOT and not the counter: identical interleaving, but
// consume() is handed a freshly-read account.
async function case3() {
  line('\n--- 3. Control: identical interleaving, fresh read at the point of write ---');
  const id = freshAccount().id;
  const acct = db.getAccount(id);
  await (async () => {
    for (let i = 0; i < 20; i++) plans.consume(db.getAccount(id), 1, false);
  })();
  plans.consume(db.getAccount(acct.id), 1, false); // the only difference
  check('21 leads metered, account shows', Number(db.getAccount(id).leadsUsed), 21);
}

(async () => {
  await case1();
  await case2();
  await case3();
  line(`\n${fails ? `${fails} FAILURE(S)` : 'all checks passed'}`);
  line('Case 3 passing while 1 and 2 fail is the whole finding: db.js is fully');
  line('synchronous, so a re-read and the write that follows it cannot interleave.');
  process.exit(fails ? 1 : 0);
})();
