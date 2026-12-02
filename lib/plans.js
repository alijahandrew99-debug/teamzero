// Plans, free trial, and usage quotas.
//
// Pricing is USAGE-TIERED because AI cost scales with lead volume — a flat price
// can't work. Each tier's lead cap bounds worst-case AI spend so margin holds at
// every plan. A new user gets a free trial (real value before paying), then picks
// a tier.
const db = require('./db');

// NO free trial — every lead costs real AI money on the owner's key, so access
// is pay-first. Prospects see the demo video on the landing page instead.
const TRIAL_VOICE_MINUTES = Number(process.env.TRIAL_VOICE_MINUTES || 40);
const TRIAL_LEADS = 0;

// The tiers. `leads` is the monthly cap; `priceEnvKey` maps to the Stripe price
// ID env var. Order matters — used for display and downgrade logic.
// `voiceMinutes` bounds phone spend the same way `leads` bounds AI spend — a
// plan with uncapped minutes has no worst case, and call length is the one
// variable the operator does not control.
// The plan card is the last wall a buyer stands in front of. Every tier
// carries the words that go on that wall -- tagline, who it is for, exactly
// what they get -- so the app modal, the landing page and the public
// /plans.json all say the same thing and nobody can drift out of sync.
// Every feature listed here is one the product does TODAY for that tier;
// nothing aspirational, nothing gated behind an env flag.
const TIERS = {
  starter:  { id: 'starter',  name: 'Starter',  price: 99,   leads: 200,  voiceMinutes: 0,    priceEnvKey: 'STRIPE_PRICE_STARTER',
              group: 'leads', trial: true,
              blurb: 'One person’s worth of outbound, on autopilot',
              tagline: 'A full-time prospector for the price of lunch a week.',
              who: 'For the business that knows who its customers are and wants a steady stream of them.',
              features: [
                '200 verified leads a month, each with a personal email ready to approve',
                'Overnight auto-runs: wake up to a queue of prospects, not a blank screen',
                'Unlimited businesses under one login',
                'Domain warmup and daily sending limits that protect your reputation',
                'You approve every email before it sends — nothing goes out without you',
              ] },
  growth:   { id: 'growth',   name: 'Growth',   price: 299,  leads: 750,  voiceMinutes: 0,    priceEnvKey: 'STRIPE_PRICE_GROWTH',
              group: 'leads', trial: true, badge: 'Most popular for leads',
              blurb: 'About 25 new prospects a day, every day',
              tagline: 'The output of a small sales team, without the payroll.',
              who: 'For teams that already do outbound and want to triple the top of the funnel.',
              features: [
                '750 verified leads a month, personal email drafted for each',
                'Roughly 25 fresh prospects every working day',
                'Priority support from a real person',
                'Everything in Starter',
              ] },
  scale:    { id: 'scale',    name: 'Scale',    price: 699,  leads: 2000, voiceMinutes: 0,    priceEnvKey: 'STRIPE_PRICE_SCALE',
              group: 'leads', trial: true,
              blurb: 'Agency volume without the agency',
              tagline: 'Two thousand doors knocked on, every month.',
              who: 'For agencies and multi-location businesses running outbound at scale.',
              features: [
                '2,000 verified leads a month with a personal email drafted for each',
                'Webhooks and API access: plug it into your CRM or Zapier',
                'Priority support from a real person',
                'Everything in Growth',
              ] },
  // ONE voice tier, not two. A phone-only plan at $149 split the story in half
  // and made the flagship look expensive next to it; the thing worth paying for
  // is the whole front desk — it answers the phone AND goes and finds work.
  // That is also what no competitor bundles, so it is the plan we lead with.
  //
  // 500 minutes, not 1,000, and the reason is margin SHAPE rather than margin
  // level. Voice is ~92% of what this plan costs to deliver, so at 1,000
  // included minutes the gap between a light customer and a heavy one was
  // ~$103/mo — profit depended on customers NOT using what they bought, which
  // is a bet, not a business. At 500 that spread is ~$24, so the plan earns
  // about the same whoever buys it. 500 minutes is roughly 150-250 answered
  // calls, comfortably above what a single-location trade actually uses.
  // The door-opener. Phone ONLY — the thing a caller actually asks for ("how
  // much to answer my phone?") — priced under $200 so it can be quoted with a
  // straight face on a cold call. It feeds Front Desk rather than replacing it:
  // this answers the phone, Front Desk answers the phone AND goes and finds new
  // customers. 300 minutes (~100-150 calls) at ~$0.21/min caps worst-case voice
  // cost at ~$63, so even a maxed-out month clears ~$105 profit on a direct
  // sale — the owner's "$100 per customer" floor holds at the cap, not just on
  // average. No lead-gen here on purpose; wanting leads is the upgrade.
  receptionist:{ id: 'receptionist',name: 'AI Receptionist',price: 169, leads: 0, voiceMinutes: 300, priceEnvKey: 'STRIPE_PRICE_RECEPTIONIST',
              group: 'phone', trial: true,
              blurb: 'Your business phone, answered 24/7 — never miss a job again',
              tagline: 'Every call answered, every job booked, for less than a day of wages.',
              who: 'For the owner-operator who just wants the phone handled — nights, weekends, and the calls they can’t get to.',
              features: [
                'Answers 24/7 in a natural, human-sounding voice: nights, weekends, holidays',
                'Books straight into your calendar and texts the customer a confirmation',
                'Only says what you told it: your prices, your services, your hours',
                'Emergencies get transferred to you or your on-call tech, instantly',
                'Missed a call anyway? It texts them back within seconds',
                'Every call recorded and transcribed, so you know what was said',
                '300 talk-minutes a month — around 100 to 150 answered calls',
                'Recognizes repeat callers by number and greets them the way your staff would',
                'Answers in Spanish too, the moment a caller does',
                'Keep your own number — forward only the calls you miss',
              ] },
  frontdesk:{ id: 'frontdesk',name: 'Front Desk',price: 499, leads: 200,  voiceMinutes: 500,  priceEnvKey: 'STRIPE_PRICE_FRONTDESK',
              group: 'phone', trial: true, badge: 'Most popular', legacyPrices: [399, 449],
              blurb: 'Answers every call, books the job, and finds new customers too',
              tagline: 'Your phone answered. Your calendar filled. New customers found.',
              who: 'For the business that wants the whole front desk handled, inbound and outbound, for less than a week of a receptionist’s wages.',
              features: [
                'Answers 24/7 in a natural, human-sounding voice: nights, weekends, holidays',
                'Books straight into your calendar and texts the customer a confirmation',
                'Only says what you told it: your prices, your services, your hours',
                'Emergencies get transferred to you or your on-call tech, instantly',
                'Missed a call anyway? It texts them back within seconds',
                'Every call recorded and transcribed, so you know what was said',
                '500 talk-minutes a month — around 150 to 250 answered calls',
                'Between calls it finds 200 new customers and writes each a personal email',
                'You approve every email before it goes; nothing is sent without your say-so',
                'Recognizes repeat callers by number and greets them the way your staff would',
                'Answers in Spanish too, the moment a caller does',
                'Priority support from a real person',
              ] },
  complete: { id: 'complete', name: 'Complete', price: 1499, leads: 2000, voiceMinutes: 1000, priceEnvKey: 'STRIPE_PRICE_COMPLETE',
              group: 'phone', trial: true, badge: 'The whole team',
              blurb: 'Everything, at agency volume',
              tagline: 'A front desk and a sales floor, in one subscription.',
              who: 'For multi-location businesses and agencies that want the phone answered and the pipeline full, at scale.',
              features: [
                'Everything in Front Desk',
                '2,000 verified leads a month, each found, written to, and sent only on your approval',
                '1,000 talk-minutes for answering calls and booking jobs',
                'Webhooks and API access: plug it into your CRM or Zapier',
                'Priority support from a real person',
              ] },
};
const TIER_ORDER = ['receptionist', 'frontdesk', 'starter', 'growth', 'scale', 'complete'];

// ---- top-up packs ----
// The answer to "can I buy Front Desk AND Scale?" -- which the billing model
// deliberately forbids (one subscription per account, so nobody can be
// double-billed). Plans do not stack; a top-up is a ONE-TIME purchase that
// adds to the account's balance and is drawn down only after the month's
// plan allowance is spent. Unused balance carries over. Never automatic,
// never recurring, never called overage -- "no overage charges, ever" stays
// exactly true because only the customer can buy one, on purpose.
// PRICED so subscribing is always the better per-unit deal: 2,000 top-up
// leads cost the same $699 as a month of Scale, which gives 2,000 EVERY
// month -- so a spike buys a pack, and a pattern upgrades the plan.
const TOPUPS = {
  minutes250: { id: 'minutes250', name: '+250 phone minutes', price: 79,  minutes: 250, leads: 0 },
  leads500:   { id: 'leads500',   name: '+500 leads',         price: 199, minutes: 0,   leads: 500 },
  leads2000:  { id: 'leads2000',  name: '+2,000 leads',       price: 699, minutes: 0,   leads: 2000 },
};

// The promises that sit under every card. Each one is true of the product as
// built: no overage billing exists (allowances pause, they never bill more),
// checkout is hosted by Stripe, cancellation is one click in the portal.
const TRUST = [
  { k: 'Secure checkout by Stripe', v: 'We never see or store your card number.' },
  { k: 'Cancel in one click, any time', v: 'No contract, no setup fee, no minimum term. It runs to the end of the month you paid for.' },
  { k: 'No overage charges, ever', v: 'When an allowance is used up, it pauses. It never bills you more than the price you see.' },
  { k: 'Every plan: 7 days free', v: 'Card required so we know you are a real business; nothing is charged until day 8, and cancelling before then costs you nothing.' },
  { k: 'Your data stays yours', v: 'Your leads, calls, recordings and calendar belong to you, and you keep them when you change plans.' },
  { k: 'A real person on support', v: 'support@dawnpipe.com, answered by the people who built it.' },
];

function tierList() { return TIER_ORDER.map((k) => TIERS[k]); }
/** Tiers with an `available` flag: can this one actually be bought right now? */
/**
 * Tiers as the SITE should show them.
 *
 * `price` is what a customer will actually be charged — read back from the
 * Stripe price we would send them to, not from the number in TIERS. Those two
 * are the same in the steady state, and differ only in the window between
 * deciding on a new price and creating it in Stripe. In that window the site
 * must quote what the card will be debited: a page saying $449 over a $399
 * charge is wrong even though it is wrong in the customer's favour, and it
 * would also pay the referring rep a commission computed off a price nobody
 * paid. `listPrice` keeps the intended number for the owner's view.
 */
function catalogue() {
  return tierList().map((t) => {
    const id = priceIdForTier(t.id);
    //  is the number the OWNER set, full stop. Checkout guarantees the
    // customer is charged exactly that (it creates the Stripe price on demand
    // if it does not exist yet), so the site never has to hedge. 
    // is true whenever billing is configured, for the same reason: with a
    // Stripe key, every tier is sellable, because the price will exist by the
    // time anyone reaches the pay button.
    return { ...t, price: t.price, listPrice: t.price,
      available: !!id || !!process.env.STRIPE_SECRET_KEY, priceCurrent: priceIsCurrent(t.id) };
  });
}
/** Cheapest SELLABLE tier — what "plans from $X" should actually say. */
function cheapestTier() {
  const sellable = tierList().filter((t) => !!priceIdForTier(t.id));
  const pool = sellable.length ? sellable : tierList();
  return pool.reduce((a, b) => (b.price < a.price ? b : a));
}
function fromPrice() { return `$${cheapestTier().price}`; }
// ---- Stripe price discovery ----
// Every Dawnpipe price in Stripe carries metadata.tier. Rather than depend on
// four hand-typed STRIPE_PRICE_* slots in Render (a plan that exists in
// Stripe but whose env var was never pasted is a plan that dead-ends at
// checkout -- and that is exactly how "the plans are only in test mode"
// happened), we ask Stripe on boot for the active prices and match each tier
// by BOTH metadata.tier and the exact amount. An env var, if set, still wins.
// The amount check is the safety: a stale $399/400-minute price and the new
// $399/1,000-minute one share a tier tag, and the newest matching price wins.
const discovered = {};   // tierId -> current, sellable priceId
const legacyIds = {};    // tierId -> [older priceIds, still recognised]
const priceAmounts = {}; // priceId -> unit_amount in cents, for honest checks
const missingTaxCode = new Set(); // Dawnpipe product ids with no tax category
let discoveredAt = 0;
async function discoverPrices() {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) return discovered;
  const found = {};
  const legacy = {};
  let url = 'https://api.stripe.com/v1/prices?active=true&type=recurring&limit=100&expand[]=data.product';
  for (let guard = 0; url && guard < 5; guard++) {
    const r = await fetch(url, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15000) });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error((data.error && data.error.message) || `Stripe ${r.status}`);
    for (const p of data.data || []) {
      const tier = p.metadata && p.metadata.tier;
      priceAmounts[p.id] = Number(p.unit_amount);
      const t = TIERS[tier];
      if (!t) continue;
      // Tax-category audit happens HERE, before the amount checks: a
      // legacy-priced product (the old $399/$449 Front Desk) exits this loop
      // early as "legacy", but it still carries live subscriptions and needs
      // a tax category just as much as the current one. The category only
      // gates Stripe's opt-in Managed Payments -- checkout works without it
      // -- but the dashboard's "Needs info" badge reads like something is
      // broken, so the boot sync clears it for every Dawnpipe product.
      {
        const pr = p.product && typeof p.product === 'object' ? p.product : null;
        if (pr && pr.active !== false && /dawnpipe/i.test(pr.name || '') && !pr.tax_code) missingTaxCode.add(pr.id);
      }
      if (p.currency !== 'usd' || !p.recurring || p.recurring.interval !== 'month' || p.recurring.interval_count !== 1) continue;
      // Match the current price OR a listed legacy one. Without the legacy
      // list, raising a price makes every existing subscriber's price id
      // unrecognisable, and the webhook then cannot map their subscription
      // back to a tier -- silently downgrading a paying customer.
      const amounts = [t.price * 100, ...(t.legacyPrices || []).map((n) => n * 100)];
      if (!amounts.includes(Number(p.unit_amount))) continue;
      // Only the CURRENT price is sellable; legacy ones exist to be recognised.
      if (Number(p.unit_amount) !== t.price * 100) { legacy[tier] = legacy[tier] || []; legacy[tier].push(p.id); continue; }
      const prod = p.product && typeof p.product === 'object' ? p.product : null;
      if (prod && (prod.active === false || !/dawnpipe/i.test(prod.name || ''))) continue;
      if (!found[tier] || p.created > found[tier].created) found[tier] = { id: p.id, created: p.created };
    }
    url = data.has_more && data.data.length ? `https://api.stripe.com/v1/prices?active=true&type=recurring&limit=100&expand[]=data.product&starting_after=${data.data[data.data.length - 1].id}` : null;
  }
  for (const k of Object.keys(discovered)) delete discovered[k];
  for (const [tier, v] of Object.entries(found)) discovered[tier] = v.id;
  for (const k of Object.keys(legacyIds)) delete legacyIds[k];
  for (const [tier, ids] of Object.entries(legacy)) legacyIds[tier] = ids;
  discoveredAt = Date.now();
  return discovered;
}
function discoveredPrices() { return { ...discovered, at: discoveredAt }; }
function productsMissingTaxCode() { return [...missingTaxCode]; }
function clearMissingTaxCode(id) { missingTaxCode.delete(id); }
/** What each tier is ACTUALLY charging right now, in cents. For diagnostics. */
function chargedAmounts() {
  const out = {};
  for (const k of TIER_ORDER) { const id = priceIdForTier(k); out[k] = { priceId: id, cents: id ? (priceAmounts[id] ?? null) : null, listed: TIERS[k].price * 100 }; }
  return out;
}

function priceIdForTier(tierId) {
  const t = TIERS[tierId];
  if (!t) return '';
  // Fall back to a legacy price when the current one does not exist yet.
  // Raising a price is a two-step (change the number here, create the Stripe
  // price), and between those steps the flagship plan would otherwise have NO
  // sellable price at all -- a "choose your plan" button that dead-ends. Better
  // to keep selling at the old price for a few minutes than to be unbuyable.
  // Precedence is by CORRECTNESS, not by source. An env var is an escape
  // hatch, not an authority: a STRIPE_PRICE_* still pointing at last month's
  // price must not beat a correct price discovered from Stripe, or the site
  // quotes $449 and the card is debited $399 -- which is exactly what happened.
  // So: an env price that charges the right amount wins, then a discovered one
  // (correct by construction), then the env price anyway, then legacy.
  const env = process.env[t.priceEnvKey] || '';
  const want = t.price * 100;
  if (env && priceAmounts[env] === want) return env;
  if (discovered[tierId]) return discovered[tierId];
  if (env) return env;
  return (legacyIds[tierId] || [])[0] || '';
}
/** Is this tier being sold at its CURRENT price, or still on a legacy one? */
function priceIsCurrent(tierId) {
  const t = TIERS[tierId];
  if (!t) return true;
  const id = priceIdForTier(tierId);
  if (!id) return false;
  // Check the AMOUNT, not which slot the id came from. A STRIPE_PRICE_* env var
  // pinned to last month's price would otherwise report "current" while
  // charging the old number -- the page says $449, the card is debited $399.
  // If we have not seen the price in discovery we cannot vouch for it, so an
  // env-pinned id we know nothing about is reported as not-current rather than
  // assumed fine.
  const amount = priceAmounts[id];
  if (amount === undefined) return !process.env[t.priceEnvKey] && !!discovered[tierId];
  return amount === t.price * 100;
}
// Reverse-map a Stripe price ID back to a tier id (for the webhook).
function tierForPriceId(priceId) {
  for (const k of TIER_ORDER) if (process.env[TIERS[k].priceEnvKey] === priceId) return k;
  for (const k of TIER_ORDER) if (discovered[k] === priceId) return k;
  // A customer grandfathered on an older price is still on that tier.
  for (const k of TIER_ORDER) if ((legacyIds[k] || []).includes(priceId)) return k;
  return null;
}

function isPro(account) {
  return ['active', 'trialing'].includes(account && account.subStatus);
}
function accountTier(account) {
  const t = account && account.tier;
  return TIERS[t] ? t : 'starter'; // default paid tier if somehow unset
}

function periodKey(d = new Date()) {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Current usage + allowance for an account. Owners are unlimited. */
function usage(account, owner = false) {
  // The owner is uncapped, but still needs the phone STATUS indicators —
  // without a voice block the health bar silently skipped every phone chip,
  // so the one person reviewing the product could not see the warnings their
  // customers get ("no number", "answering is off", "out of minutes").
  if (owner) {
    return { plan: 'owner', tier: null, used: 0, limit: Infinity, remaining: Infinity, unlimited: true, isPro: true,
      voice: { used: 0, limit: Infinity, remaining: Infinity, included: true } };
  }

  const pro = isPro(account);
  const tier = pro ? accountTier(account) : null;
  const limit = pro ? TIERS[tier].leads : TRIAL_LEADS;

  // Paid plans reset monthly; the free trial is a one-time allowance that never resets.
  let used = Number(account.leadsUsed || 0);
  if (pro && account.usagePeriod !== periodKey()) used = 0;

  // A trial gets a taste of the phone, not the whole month's allowance: 400
  // free minutes on a card that has never been charged is a Twilio bill with
  // no revenue behind it. TRIAL_VOICE_MINUTES is enough for a few dozen real
  // calls -- plenty to prove it books their jobs, which is what the trial is for.
  const fullLimit = pro ? (TIERS[tier].voiceMinutes || 0) : 0;
  const vLimit = (account.subStatus === 'trialing' && fullLimit > 0) ? Math.min(fullLimit, TRIAL_VOICE_MINUTES) : fullLimit;
  let vUsed = Number(account.voiceMinutesUsed || 0);
  // Voice has its OWN period marker. Sharing one with leads meant whichever
  // counter was written second at a month boundary stamped the new period and
  // permanently froze the other at last month's total.
  if (pro && account.voicePeriod !== periodKey()) vUsed = 0;

  // Top-up balances sit ON TOP of the plan allowance and are drawn down (in
  // consume/consumeVoiceMinutes) only once the plan's own allowance is spent,
  // so an unused pack simply waits for the month it is needed.
  const topupLeads = Math.max(0, Number(account.topupLeads || 0));
  const topupMinutes = Math.max(0, Number(account.topupMinutes || 0));
  // The balance was already DECREMENTED for any usage beyond the plan line
  // (see consume), so the overflow has to be added back into the ceiling or
  // drawn usage would count against the pack twice and remaining would read
  // low. With it: remaining = plan-left + pack when under the line, and
  // exactly the pack when over it.
  const leadOverflow = Math.max(0, used - limit);
  const minOverflow = Math.max(0, vUsed - vLimit);
  return {
    plan: pro ? 'pro' : 'trial',
    tier,
    tierName: pro ? TIERS[tier].name : 'Free trial',
    used,
    limit: limit + topupLeads + leadOverflow,
    remaining: Math.max(0, limit + topupLeads + leadOverflow - used),
    topupLeads, topupMinutes,
    unlimited: false,
    isPro: pro,
    voice: { used: vUsed, limit: vLimit + topupMinutes + minOverflow, remaining: Math.max(0, vLimit + topupMinutes + minOverflow - vUsed), included: (vLimit + topupMinutes) > 0 },
  };
}

/** Record phone minutes against the plan's allowance, then the top-up balance. */
function consumeVoiceMinutes(account, minutes, owner = false) {
  if (owner || !minutes) return;
  // Read the counter at the moment of writing it, never from the caller's
  // object. See consume() below for why -- the two functions share the hazard
  // and the fix. Today's callers (server.js:1930, 1949) already read the
  // account immediately before calling, so this is a no-op for them; it is
  // here so the next caller cannot reintroduce the bug by holding a snapshot.
  const cur = db.getAccount(account.id) || account;
  const key = periodKey();
  const rolled = cur.voicePeriod !== key;
  const before = rolled ? 0 : Number(cur.voiceMinutesUsed || 0);
  const used = before + minutes;
  // Usage beyond the plan's own allowance draws down the top-up balance —
  // exactly the amount that crossed the line this call, never double-counted.
  const tier = TIERS[accountTier(cur)] || {};
  const planLimit = cur.subStatus === 'trialing' ? Math.min(tier.voiceMinutes || 0, TRIAL_VOICE_MINUTES) : (tier.voiceMinutes || 0);
  const draw = Math.max(0, used - planLimit) - Math.max(0, before - planLimit);
  const patch = { voiceMinutesUsed: used, voicePeriod: key };
  if (draw > 0) patch.topupMinutes = Math.max(0, Number(cur.topupMinutes || 0) - draw);
  db.updateAccount(account.id, patch);
}

/** Is this account allowed to place/answer AI calls right now? */
function voiceAllowed(account, owner = false) {
  if (owner) return { ok: true };
  const u = usage(account, owner);
  if (!u.isPro) return { ok: false, reason: 'Phone calling needs a paid plan.' };
  // Point at the CHEAPEST plan that includes calling, not the most expensive.
  // Naming Complete at $1,499 to a Starter customer who needs Front Desk at
  // $399 mostly buys an abandoned upgrade.
  if (!u.voice.included) return { ok: false, reason: `The ${u.tierName} plan doesn't include phone calls — Front Desk ($${TIERS.frontdesk.price}/mo) answers your line, books jobs, and finds new customers between calls.` };
  if (u.voice.remaining <= 0) return { ok: false, reason: `You've used all ${u.voice.limit} phone minutes this month. They reset next month — or add a one-time top-up pack from the plan screen if you need more now.` };
  return { ok: true, remaining: u.voice.remaining };
}

/** Record leads consumed, rolling the period for paid plans, then the top-up balance. */
function consume(account, n, owner = false) {
  if (owner || !n) return;
  // This is a read-modify-write on a counter, and `account` is whatever object
  // the caller happened to be holding. Callers reach here across an `await`:
  // agents.js:473 reads the account, agents.js:482 awaits the draft (seconds of
  // AI time), agents.js:495 calls us. db.updateAccount writes to disk and does
  // NOT touch the caller's object, so by the time we run, that snapshot has
  // already been overtaken by whatever else metered the account during the
  // await -- and writing `snapshot + n` silently erases all of it. The night
  // shift does exactly this every night: server.js:747 launches keeperRun
  // without awaiting it, then server.js:750 starts the prospect job, and both
  // meter the same account.
  //
  // So re-read here. db.js is fully synchronous, which means this read and the
  // write below cannot interleave with anything -- the whole update is atomic
  // without a lock. Same reasoning as the sentToday re-read at server.js:625.
  const cur = db.getAccount(account.id) || account;
  const pro = isPro(cur);
  const key = periodKey();
  const rolled = pro && cur.usagePeriod !== key;
  const before = rolled ? 0 : Number(cur.leadsUsed || 0);
  const used = before + n;
  const planLimit = pro ? (TIERS[accountTier(cur)] || {}).leads || 0 : TRIAL_LEADS;
  const draw = Math.max(0, used - planLimit) - Math.max(0, before - planLimit);
  const patch = { leadsUsed: used, usagePeriod: key };
  if (draw > 0) patch.topupLeads = Math.max(0, Number(cur.topupLeads || 0) - draw);
  db.updateAccount(account.id, patch);
}

module.exports = {
  usage, consume, consumeVoiceMinutes, voiceAllowed, isPro, TRIAL_LEADS, periodKey,
  TIERS, TIER_ORDER, TRUST, TOPUPS, tierList, catalogue, priceIdForTier, priceIsCurrent, tierForPriceId, accountTier, cheapestTier, fromPrice,
  discoverPrices, discoveredPrices, chargedAmounts, productsMissingTaxCode, clearMissingTaxCode,
};
