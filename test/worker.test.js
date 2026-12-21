import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import worker, { UsageLedger, clearJwksCache } from "../api/worker.js";
import { attemptQuotaKey, dailySpendKey, estimateInputTokens, estimateSpendMicro, inflightKey, lookupItemHoldMicro, lookupTypicalMicro, monthQuotaKey, monthRefundKey, poolSpendKey, ratesForModel } from "../js/logic.js";

const src = fs.readFileSync(new URL("../api/worker.js", import.meta.url), "utf8");

test("health says a confirmed email can use lookups unless beta mode is on", async () => {
  const open = await worker.fetch(new Request("https://gear-locker-api.example/health"), {});
  assert.equal(open.status, 200);
  assert.equal((await open.json()).access, "verified");
  const beta = await worker.fetch(new Request("https://gear-locker-api.example/health"), { BETA_ONLY: "true" });
  assert.equal((await beta.json()).access, "allowlist");
});

test("lookup without a sign-in token is rejected", async () => {
  const res = await worker.fetch(new Request("https://gear-locker-api.example/lookup", { method: "POST", body: "{}" }), { ANTHROPIC_API_KEY: "test-key" });
  assert.equal(res.status, 401);
});

test("the worker keeps the hourly budget and the public site origins", () => {
  assert.match(src, /WATCH_BATCH:\s*"6"/);
  assert.doesNotMatch(src, /WATCH_BATCH:\s*"12"/);
  assert.match(src, /ALLOWED_ORIGINS:\s*"https:\/\/ace0nbase\.github\.io,https:\/\/getwarbox\.com,https:\/\/www\.getwarbox\.com"/);
  assert.doesNotMatch(src, /NATIVE_ORIGINS/);
  assert.doesNotMatch(src, /capacitor:\/\//);
  assert.doesNotMatch(src, /DAILY_AI_LIMIT/);
  assert.match(src, /ALERT_DAILY_CAP:\s*"6"/);
  assert.match(src, /MIN_ALERT_GAP_HOURS:\s*"20"/);
  assert.match(src, /FREE_SPEND_CAP_USD:\s*"25"/);
  assert.match(src, /notes:\s*""/);
  assert.equal((src.match(/max_uses:\s*spec\.searches/g) || []).length, 4);
  assert.doesNotMatch(src, /max_uses:\s*\d/);
  assert.match(src, /i < spec\.rounds/);
  assert.match(src, /roundFits/);
  assert.match(src, /SEARCH_RESULT_TOKENS/);
  assert.match(src, /Ammo price search is turned off/);
  assert.doesNotMatch(src, /Do not look up a price/);
  assert.doesNotMatch(src, /function ammoLookup|AmmoSeek/);
  const dealAt = src.indexOf("async function dealCheck");
  const fetchAt = src.indexOf("https://api.anthropic.com", dealAt);
  assert.ok(dealAt > 0 && fetchAt > dealAt);
  assert.doesNotMatch(src, /priceRouteBlocked/);
  const lookupAt = src.indexOf("async function lookupOne");
  const claudeAt = src.indexOf("callClaude", lookupAt);
  assert.ok(lookupAt > 0 && claudeAt > lookupAt);
  assert.doesNotMatch(src, /weightOnly/);
  assert.match(src, /pickModelAnswer\(/);
  assert.match(src, /settleLookup\(clean, parsed\)/);
  assert.match(src, /settleDeal\(w, j\)/);
  assert.match(src, /Item: \$\{name\}/);
  assert.match(src, /const name = it\.name \|\| ""/);
  assert.match(src, /const name = w\.name \|\| ""/);
  assert.doesNotMatch(src, /"restricted"/);
  assert.doesNotMatch(src, /normalizeGearLabel/);
  assert.match(src, /stripGunMarketSources/);
  assert.doesNotMatch(src, /PRICE_BACKSTOP/);
  assert.doesNotMatch(src, /photoIdHardBlocked/);
  assert.doesNotMatch(src, /loadBilling/);
  assert.doesNotMatch(src, /url\.pathname === "\/account\/plan"/);
  assert.doesNotMatch(src, /REVENUECAT_SECRET_API_KEY/);
  assert.doesNotMatch(src, /console\.log\([^)]*FIREBASE_SA_JSON/);
  assert.match(src, /pricedPhotoCategories\(CATS\)/);
  assert.match(src, /skipMonth: true/);
  const delAt = src.indexOf('url.pathname === "/account/delete"');
  const keyAt = src.indexOf("if (!env.ANTHROPIC_API_KEY)");
  assert.ok(delAt > 0 && keyAt > delAt);
  const delEnd = src.indexOf("if (!ROUTES.includes", delAt);
  const delBody = src.slice(delAt, delEnd);
  assert.ok(delBody.indexOf("signInIsRecent(accountUser.auth_time") > -1);
  assert.ok(delBody.indexOf("signInIsRecent(accountUser.auth_time") < delBody.indexOf("deleteWatchRecord"));
  assert.ok(delBody.indexOf("deleteUserFirestore") < delBody.indexOf("deleteWatchRecord"));
  assert.ok(delBody.indexOf("deleteWatchRecord") < delBody.indexOf("deleteAuthUser"));
  assert.ok(delBody.indexOf("deleteWatchRecord") < delBody.indexOf("queueUsageCleanup"));
  assert.ok(delBody.indexOf("queueUsageCleanup") < delBody.indexOf("enqueueRedaction"));
  assert.ok(delBody.indexOf("enqueueRedaction") < delBody.indexOf("clearUsageCounters"));
  assert.ok(delBody.indexOf("clearUsageCounters") < delBody.indexOf("deleteCleanupResult"));
  assert.ok(delBody.indexOf("deleteCleanupResult") < delBody.indexOf("deleteAuthUser"));
  assert.match(delBody, /sign-in is still here/);
  assert.match(delBody, /Couldn't finish deleting the account/);
  assert.match(delBody, /deleteCleanupResult/);
  assert.doesNotMatch(delBody, /deleteRevenueCatCustomerNow/);
  const queueFn = src.slice(src.indexOf("async function queueUsageCleanup"), src.indexOf("async function retryQueuedCleanups"));
  assert.match(queueFn, /CLEANUP_PREFIX \+ uid/);
  assert.doesNotMatch(queueFn, /redactPending/);
  const retryFn = src.slice(src.indexOf("async function retryQueuedCleanups"), src.indexOf("async function retryOnce"));
  assert.match(retryFn, /plan\.action === "wait"/);
  assert.ok(retryFn.indexOf('plan.action === "wait"') < retryFn.indexOf("env.WATCH.put"));
  const sessionAt = src.indexOf('url.pathname === "/account/session"');
  const apiKeyAt = src.indexOf("if (!env.ANTHROPIC_API_KEY)");
  assert.ok(sessionAt > 0 && sessionAt < apiKeyAt);
  assert.ok(src.indexOf("releaseEmailHold(env, sessionUser)") > sessionAt);
  const scheduled = src.slice(src.indexOf("async scheduled"));
  assert.match(scheduled, /sweepTombstones/);
  assert.ok(scheduled.indexOf("sweepTombstones") < scheduled.indexOf("pruneUsageCounters"));
  assert.match(scheduled, /pruneUsageCounters/);
  assert.ok(scheduled.indexOf("pruneUsageCounters") < scheduled.indexOf("retryQueuedCleanups"));
  assert.ok(scheduled.indexOf("retryQueuedCleanups") < scheduled.indexOf("runQueuedRedactions"));
  assert.ok(scheduled.indexOf("runQueuedRedactions") < scheduled.indexOf("ANTHROPIC_API_KEY"));
  assert.match(src, /roundInputTokens/);
  assert.match(src, /retryQueuedCleanups/);
  const authFn = src.slice(src.indexOf("async function deleteAuthUser"), src.indexOf("async function listWatchUsers"));
  assert.match(authFn, /env\.FIREBASE_SERVER_API_KEY/);
  assert.ok(authFn.indexOf("if (!key)") < authFn.indexOf("accounts:delete"));
  assert.match(authFn, /sign-in is still here/);
  assert.doesNotMatch(authFn, /referer/i);
  assert.match(src, /lookupBatchAllowance/);
  assert.ok(src.indexOf("lookupBatchAllowance") < src.indexOf("const lookBill = await reserveCall"));
  const bill = src.indexOf("const lookBill = await reserveCall");
  const call = src.indexOf("lookupOne(env, it,", bill);
  assert.ok(bill > 0 && call > bill);
  assert.match(src, /finishCall/);
  assert.match(src, /export \{ UsageLedger \}/);
  assert.doesNotMatch(src, /noteFreeSpend/);
  assert.doesNotMatch(src, /holdFreeSpend/);
  const ledger = fs.readFileSync(new URL("../api/usage-ledger.js", import.meta.url), "utf8");
  const reserveFn = ledger.slice(ledger.indexOf("reserve(req)"), ledger.indexOf("reconcile(req)"));
  assert.doesNotMatch(reserveFn, /\bawait\b/);
  assert.match(ledger, /import \{ DurableObject \} from ["']cloudflare:workers["']/);
  assert.match(ledger, /class UsageLedger extends DurableObject/);
  assert.match(ledger, /super\(ctx, env\)/);
  const counters = src.slice(src.indexOf("async function clearUsageCounters"), src.indexOf("async function retryOnce"));
  assert.match(counters, /clearUsageForUser/);
  assert.match(counters, /deleteUserKv/);
  assert.ok(src.indexOf("async function deleteWatchRecord") < src.indexOf("async function deleteAuthUser"));
  assert.match(src, /countRefund/);
  assert.match(src, /lookupPriced/);
  assert.match(src, /partial: true/);
  assert.match(src, /modelFetch/);
  assert.match(src, /100_000|REQUEST_DEADLINE_MS/);
  assert.match(src, /deadline\.signal/);
  assert.match(src, /canContinue\(deadline\)/);
  assert.ok(src.indexOf("function modelFetch") < src.indexOf("async function callClaude"));
  assert.doesNotMatch(src, /HANDLER_DELAY_MS/);
  assert.match(src, /fetch\(JWKS_URL, \{ signal \}\)/);
  assert.match(scheduled, /openDeadline\(env\)/);
  assert.match(scheduled, /deadline: late /);
  assert.match(scheduled, /runDueWatches\(env, \+\(env\.WATCH_BATCH \|\| 6\), deadline\)/);
});

function fakeSql() {
  const rows = new Map();
  return {
    rows,
    exec(sql, ...args) {
      const q = String(sql);
      const done = list => ({ toArray() { return list; } });
      if (q.startsWith("CREATE")) return done([]);
      if (q.startsWith("SELECT v")) return done(rows.has(args[0]) ? [{ v: rows.get(args[0]) }] : []);
      if (q.startsWith("SELECT 1")) return done(rows.has(args[0]) ? [{ n: 1 }] : []);
      if (q.startsWith("SELECT k")) return done([...rows.keys()].map(k => ({ k })));
      if (q.startsWith("INSERT")) { rows.set(args[0], args[1]); return done([]); }
      if (q.startsWith("DELETE")) { rows.delete(args[0]); return done([]); }
      throw new Error(q);
    },
  };
}

function b64url(buf) {
  return Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

test("one failed lookup is refunded, and a second batch in the same moment keeps the leftover slot", async () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pub = publicKey.export({ format: "jwk" });
  const kid = "refund-test";
  const jwks = { keys: [{ kty: pub.kty, n: pub.n, e: pub.e, kid, alg: "RS256", use: "sig" }] };
  const nowS = Math.floor(Date.now() / 1000);
  const sub = "userrefund";
  const head = b64url(JSON.stringify({ alg: "RS256", kid, typ: "JWT" }));
  const pay = b64url(JSON.stringify({
    aud: "gear-locker-c248c",
    iss: "https://securetoken.google.com/gear-locker-c248c",
    sub,
    email: "user@example.com",
    email_verified: true,
    iat: nowS,
    exp: nowS + 3600,
  }));
  const data = head + "." + pay;
  const sig = crypto.sign("RSA-SHA256", Buffer.from(data), privateKey);
  const token = data + "." + b64url(sig);
  const orig = globalThis.fetch;
  let anthropic = 0;
  let releaseRaceBatch = () => {};
  let markRaceBatchStarted = () => {};
  const raceBatchStarted = new Promise(resolve => { markRaceBatchStarted = resolve; });
  let raceGate = null;
  let hangAnthropic = false;
  let primFail = false;
  let fallbackCalls = 0;
  let abortEstimate = 0;
  let authDeletes = 0;
  let rcAbort = false;
  globalThis.fetch = async (url, opts) => {
    const u = String(url);
    if (u.includes("identitytoolkit.googleapis.com")) {
      authDeletes++;
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    }
    if (u.includes("firestore.googleapis.com")) {
      const body = u.includes(":runQuery") ? "[]" : JSON.stringify({ documents: [] });
      return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
    }
    if (u.includes("api.revenuecat.com")) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve(new Response("{}", { status: 200, headers: { "content-type": "application/json" } })), 150_000);
        const abort = () => {
          clearTimeout(timer);
          rcAbort = true;
          reject(new DOMException("The operation was aborted", "AbortError"));
        };
        const signal = opts && opts.signal;
        if (signal) {
          if (signal.aborted) abort();
          else signal.addEventListener("abort", abort, { once: true });
        }
      });
    }
    if (u.includes("googleapis.com")) return new Response(JSON.stringify(jwks), { status: 200, headers: { "content-type": "application/json" } });
    if (u.includes("api.anthropic.com")) {
      if (primFail) {
        anthropic += 1;
        const body = JSON.parse(opts.body);
        if (String(body.model).includes("sonnet")) {
          fallbackCalls += 1;
          await new Promise((resolve, reject) => {
            const signal = opts && opts.signal;
            const fail = () => reject(new DOMException("The operation was aborted", "AbortError"));
            if (signal) {
              if (signal.aborted) fail();
              else signal.addEventListener("abort", fail, { once: true });
            } else setTimeout(resolve, 5000);
          });
        }
        await new Promise(r => setTimeout(r, 800));
        return new Response(JSON.stringify({ error: { message: "bad model" }, usage: { input_tokens: 1000, output_tokens: 20 } }), { status: 400, headers: { "content-type": "application/json" } });
      }
      if (hangAnthropic) {
        const body = JSON.parse(opts.body);
        abortEstimate += estimateSpendMicro({ input_tokens: estimateInputTokens(JSON.stringify(body.messages || [])), output_tokens: 0, web_search_requests: 0 });
        anthropic += 1;
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("model call was not aborted")), 12000);
          const fail = () => { clearTimeout(timer); reject(new DOMException("The operation was aborted", "AbortError")); };
          const signal = opts && opts.signal;
          if (signal) {
            if (signal.aborted) fail();
            else signal.addEventListener("abort", fail, { once: true });
          }
        });
      }
      anthropic += 1;
      const body = JSON.parse(opts.body);
      const early = JSON.stringify(body.messages || []);
      if (early.includes("Race ")) {
        if (!raceGate) {
          raceGate = new Promise(resolve => { releaseRaceBatch = resolve; });
          markRaceBatchStarted();
        }
        await raceGate;
      }
      const blob = JSON.stringify(body.messages || []);
      if (blob.includes("Heavy")) {
        const answer = JSON.stringify({ retailNew: 20, usedLow: 10, usedHigh: 15, value: 12, weightOz: 8, priceNote: "Amazon $20", weightNote: "maker spec", sources: [] });
        return new Response(JSON.stringify({ stop_reason: "end_turn", content: [{ type: "text", text: answer }], usage: { input_tokens: 2000, output_tokens: 80000 } }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (blob.includes("Junk")) return new Response(JSON.stringify({ error: { message: "model blew up" }, usage: { input_tokens: 1000, output_tokens: 1000 } }), { status: 500, headers: { "content-type": "application/json" } });
      if (blob.includes("Fallback Item")) {
        const usage = String(body.model).includes("sonnet") ? { input_tokens: 2000, output_tokens: 2000 } : { input_tokens: 1000, output_tokens: 1000 };
        if (!String(body.model).includes("sonnet")) return new Response(JSON.stringify({ error: { message: "bad model" }, usage }), { status: 400, headers: { "content-type": "application/json" } });
        const answer = JSON.stringify({ retailNew: 20, usedLow: 10, usedHigh: 15, value: 12, weightOz: 8, priceNote: "Amazon $20", weightNote: "maker spec", sources: [] });
        return new Response(JSON.stringify({ stop_reason: "end_turn", content: [{ type: "text", text: answer }], usage }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (blob.includes("Fail Item")) return new Response(JSON.stringify({ error: { message: "model blew up" } }), { status: 500, headers: { "content-type": "application/json" } });
      const answer = JSON.stringify({ retailNew: 20, usedLow: 10, usedHigh: 15, value: 12, weightOz: 8, priceNote: "Amazon $20", weightNote: "maker spec", sources: [] });
      return new Response(JSON.stringify({ stop_reason: "end_turn", content: [{ type: "text", text: answer }], usage: { input_tokens: 10, output_tokens: 10 } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return orig(url, opts);
  };
  const envFor = ledger => ({
    ANTHROPIC_API_KEY: "test-key",
    FREE_SPEND_CAP_USD: "100000",
    FREE_DAILY_SPEND_CAP_USD: "100",
    PLAN_LIMIT_FREE: "10",
    DAILY_AI_LIMIT: "40",
    USAGE: { getByName: () => ledger },
  });
  const post = (ledger, items) => worker.fetch(new Request("https://gear-locker-api.example/lookup", {
    method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify({ items }),
  }), envFor(ledger));
  try {
    const now = new Date();
    const dayKey = attemptQuotaKey(sub, now);
    const monthKey = monthQuotaKey(sub, now);
    const poolKey = poolSpendKey(now);
    const sql = fakeSql();
    const ledger = new UsageLedger({ storage: { sql } }, {});
    sql.rows.set(monthKey, 7);
    sql.rows.set(dayKey, 0);
    sql.rows.set("seeded:spend", 1);
    sql.rows.set("spend:free", 0);
    const res = await post(ledger, [
      { id: "a", name: "Pouch A", category: "Pouches" },
      { id: "b", name: "Pouch B", category: "Pouches" },
      { id: "c", name: "Fail Item", category: "Pouches" },
      { id: "d", name: "Pouch D", category: "Pouches" },
    ]);
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(body.results.filter(r => r.ok).length, 3);
    assert.equal(body.results.find(r => r.id === "c").ok, false);
    assert.equal(body.results.find(r => r.id === "d").ok, true);
    assert.equal(sql.rows.get(monthKey), 7);
    assert.equal(sql.rows.get(dayKey), 4);
    assert.equal(anthropic, 4);

    const raceSql = fakeSql();
    const race = new UsageLedger({ storage: { sql: raceSql } }, {});
    raceSql.rows.set(monthKey, 5);
    raceSql.rows.set(dayKey, 0);
    raceSql.rows.set("seeded:spend", 1);
    raceSql.rows.set("spend:free", 0);
    const item = n => ({ id: "r" + n, name: "Race " + n, category: "Pouches" });
    const pairPromise = Promise.all([
      post(race, [1, 2, 3, 4].map(item)),
      post(race, [5, 6, 7, 8].map(item)),
    ]);
    await raceBatchStarted;
    await new Promise(r => setTimeout(r, 100));
    assert.equal(raceSql.rows.get(monthKey), 5);
    assert.equal(raceSql.rows.get(inflightKey(sub, now)), 4);
    releaseRaceBatch();
    const pair = await pairPromise;
    let busy = 0;
    let pricedRace = 0;
    for (const one of pair) {
      const out = await one.json();
      if (one.status === 429) {
        busy++;
        assert.match(out.error, /Try again in a moment/);
      } else {
        assert.equal(one.status, 200, JSON.stringify(out));
        pricedRace += out.results.filter(r => r.ok).length;
      }
    }
    assert.equal(busy, 1);
    assert.equal(pricedRace, 4);
    assert.equal(raceSql.rows.get(monthKey), 5);
    assert.equal(raceSql.rows.get(dayKey), 4);
    assert.equal(raceSql.rows.get(inflightKey(sub, now)) || 0, 0);
    const follow = await post(race, [9, 10, 11, 12].map(item));
    const followBody = await follow.json();
    assert.equal(follow.status, 200, JSON.stringify(followBody));
    assert.equal(followBody.results.filter(r => r.ok).length, 4);
    assert.equal(raceSql.rows.get(monthKey), 5);

    const junkSql = fakeSql();
    const junk = new UsageLedger({ storage: { sql: junkSql } }, {});
    junkSql.rows.set("seeded:spend", 1);
    junkSql.rows.set("spend:free", 0);
    const junkEnv = { ...envFor(junk), PLAN_LIMIT_FREE: "1000", FREE_SPEND_CAP_USD: "100000" };
    const beforeCalls = anthropic;
    let ran = 0;
    let blocked = 0;
    for (let n = 0; n < 25; n++) {
      const items = [0, 1, 2, 3].map(i => ({ id: "j" + n + "-" + i, name: "Junk " + n + "-" + i, category: "Pouches" }));
      const one = await worker.fetch(new Request("https://gear-locker-api.example/lookup", {
        method: "POST",
        headers: { authorization: "Bearer " + token, "content-type": "application/json" },
        body: JSON.stringify({ items }),
      }), junkEnv);
      const out = await one.json();
      if (one.status === 429) {
        blocked++;
        assert.match(out.error, /Daily lookup limit/);
      } else {
        assert.equal(one.status, 502, JSON.stringify(out));
        ran++;
      }
    }
    const unit = estimateSpendMicro({ input_tokens: 1000, output_tokens: 1000 });
    assert.equal(ran, 25);
    assert.equal(blocked, 0);
    assert.equal(anthropic - beforeCalls, 100);
    assert.equal(junkSql.rows.get(dayKey), 100);
    assert.equal(junkSql.rows.get(poolKey), 100 * unit);
    assert.ok(junkSql.rows.get(poolKey) < 25e6);

    const fbSql = fakeSql();
    const fbLedger = new UsageLedger({ storage: { sql: fbSql } }, {});
    fbSql.rows.set("seeded:spend", 1);
    fbSql.rows.set("spend:free", 0);
    const fbBefore = anthropic;
    const fbRes = await post(fbLedger, [{ id: "fb", name: "Fallback Item", category: "Pouches" }]);
    const fbBody = await fbRes.json();
    assert.equal(fbRes.status, 200, JSON.stringify(fbBody));
    assert.equal(fbBody.results.filter(r => r.ok).length, 1);
    assert.equal(anthropic - fbBefore, 2);
    const rateEnv = { FALLBACK_MODEL: "claude-sonnet-5-5", FALLBACK_INPUT_PER_MILLION: "3", FALLBACK_OUTPUT_PER_MILLION: "15", FALLBACK_SEARCH_EACH: "0.01" };
    const both = estimateSpendMicro({ input_tokens: 1000, output_tokens: 1000 }) + estimateSpendMicro({ input_tokens: 2000, output_tokens: 2000 }, ratesForModel(rateEnv, "claude-sonnet-5-5"));
    assert.equal(fbSql.rows.get(dailySpendKey(sub, now)), both);
    assert.equal(fbSql.rows.get(poolKey), both);
    assert.equal(fbSql.rows.get(dayKey), 1);

    const cappedSql = fakeSql();
    const capped = new UsageLedger({ storage: { sql: cappedSql } }, {});
    cappedSql.rows.set("seeded:spend", 1);
    cappedSql.rows.set("spend:free", 0);
    cappedSql.rows.set(poolKey, 25e6);
    const capBefore = anthropic;
    const capRes = await worker.fetch(new Request("https://gear-locker-api.example/lookup", {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({ items: [{ id: "cap", name: "Pouch Cap", category: "Pouches" }] }),
    }), { ...envFor(capped), FREE_SPEND_CAP_USD: "25" });
    const capBody = await capRes.json();
    assert.equal(capRes.status, 403, JSON.stringify(capBody));
    assert.match(capBody.error, /Lookups are paused/);
    assert.equal(anthropic, capBefore);

    const freshSql = fakeSql();
    const fresh = new UsageLedger({ storage: { sql: freshSql } }, {});
    freshSql.rows.set("seeded:spend", 1);
    freshSql.rows.set("spend:free", 0);
    const freshEnv = { ...envFor(fresh), PLAN_LIMIT_FREE: "10", FREE_DAILY_SPEND_CAP_USD: "0.75", FREE_SPEND_CAP_USD: "25" };
    const postFresh = items => worker.fetch(new Request("https://gear-locker-api.example/lookup", {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({ items }),
    }), freshEnv);
    const first = await postFresh([1, 2, 3, 4].map(n => ({ id: "t" + n, name: "Typical " + n, category: "Pouches" })));
    const firstBody = await first.json();
    assert.equal(first.status, 200, JSON.stringify(firstBody));
    assert.equal(firstBody.results.filter(r => r.ok).length, 4);
    assert.equal(firstBody.results.some(r => /spending limit/i.test(r.error || "")), false);
    let priced = 4;
    for (let n = 5; priced < 10; n++) {
      const one = await postFresh([{ id: "t" + n, name: "Typical " + n, category: "Pouches" }]);
      const body = await one.json();
      assert.equal(one.status, 200, JSON.stringify(body));
      assert.equal(body.results.filter(r => r.ok).length, 1);
      assert.equal(/spending limit/i.test(body.error || ""), false);
      priced++;
    }
    assert.equal(priced, 10);
    assert.ok(freshSql.rows.get(dailySpendKey(sub, now)) < 750000);
    const monthFull = await postFresh([{ id: "t11", name: "Typical 11", category: "Pouches" }]);
    const monthBody = await monthFull.json();
    assert.equal(monthFull.status, 200, JSON.stringify(monthBody));
    assert.equal(monthBody.results.filter(r => r.ok).length, 1);
    assert.doesNotMatch(monthBody.error || "", /this month's lookups|spending limit/);

    const heavySql = fakeSql();
    const heavy = new UsageLedger({ storage: { sql: heavySql } }, {});
    heavySql.rows.set("seeded:spend", 1);
    heavySql.rows.set("spend:free", 0);
    const heavyEnv = { ...envFor(heavy), PLAN_LIMIT_FREE: "10", FREE_DAILY_SPEND_CAP_USD: "0.75", FREE_SPEND_CAP_USD: "25" };
    const heavyBefore = anthropic;
    const heavyRes = await worker.fetch(new Request("https://gear-locker-api.example/lookup", {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({ items: [1, 2, 3, 4].map(n => ({ id: "h" + n, name: "Heavy " + n, category: "Pouches" })) }),
    }), heavyEnv);
    const heavyBody = await heavyRes.json();
    assert.equal(heavyRes.status, 200, JSON.stringify(heavyBody));
    assert.equal(heavyBody.results.filter(r => r.ok).length, 4);
    assert.equal(anthropic - heavyBefore, 4);
    const heavyUnit = estimateSpendMicro({ input_tokens: 2000, output_tokens: 80000 });
    assert.equal(heavySql.rows.get(dailySpendKey(sub, now)), 4 * heavyUnit);
    assert.ok(4 * heavyUnit > 750000);
    assert.ok(4 * lookupTypicalMicro(heavyEnv) < 750000);
    const again = await worker.fetch(new Request("https://gear-locker-api.example/lookup", {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({ items: [{ id: "h5", name: "Heavy 5", category: "Pouches" }] }),
    }), heavyEnv);
    const againBody = await again.json();
    assert.equal(again.status, 200, JSON.stringify(againBody));
    assert.equal(againBody.results.filter(r => r.ok).length, 1);
    assert.equal(heavySql.rows.get(dailySpendKey(sub, now)), 5 * heavyUnit);
    assert.equal(anthropic - heavyBefore, 5);
    assert.equal(Math.floor(25e6 / lookupItemHoldMicro({})), 36);

    const cappedDay = dailySpendKey(sub, now);
    const routes = [
      ["/identify", { image: "aaaa", category: "Pouches" }, {}],
      ["/battery", { name: "Light", category: "Pouches" }, {}],
      ["/pace", { location: "Camp" }, {}],
      ["/watch/check", { id: "w1" }, {
        WATCH: {
          get: async (key, type) => {
            if (key !== "w:" + sub) return null;
            const rec = { list: [{ id: "w1", name: "Pouch", category: "Pouches", target: 20 }] };
            return type === "json" ? rec : JSON.stringify(rec);
          },
          put: async () => {},
          delete: async () => {},
        },
      }],
    ];
    for (const [path, body, extraEnv] of routes) {
      const routeSql = fakeSql();
      const routeLedger = new UsageLedger({ storage: { sql: routeSql } }, {});
      routeSql.rows.set("seeded:spend", 1);
      routeSql.rows.set(poolKey, 25e6);
      const before = anthropic;
      const res = await worker.fetch(new Request("https://gear-locker-api.example" + path, {
        method: "POST",
        headers: { authorization: "Bearer " + token, "content-type": "application/json" },
        body: JSON.stringify(body),
      }), { ...envFor(routeLedger), FREE_SPEND_CAP_USD: "25", ...extraEnv });
      const out = await res.json();
      assert.equal(res.status, 403, path + " " + JSON.stringify(out));
      assert.match(out.error, /Lookups are paused/);
      assert.equal(anthropic, before, path);
    }

    const hangSql = fakeSql();
    const hangLedger = new UsageLedger({ storage: { sql: hangSql } }, {});
    hangSql.rows.set("seeded:spend", 1);
    hangSql.rows.set("seeded:pool", 1);
    const hangEnv = { ...envFor(hangLedger), REQUEST_DEADLINE_MS: "1500", PLAN_LIMIT_FREE: "20", FREE_DAILY_SPEND_CAP_USD: "10", FREE_SPEND_CAP_USD: "25" };
    hangAnthropic = true;
    const hangStarted = Date.now();
    const firstHang = worker.fetch(new Request("https://gear-locker-api.example/lookup", {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({ items: [1, 2, 3, 4].map(n => ({ id: "hang" + n, name: "Hang " + n, category: "Pouches" })) }),
    }), hangEnv);
    const flightNow = inflightKey(sub, new Date());
    const waitLive = Date.now() + 1000;
    while ((hangSql.rows.get(flightNow) || 0) < 4 && Date.now() < waitLive) await new Promise(r => setTimeout(r, 10));
    assert.equal(hangSql.rows.get(flightNow) || 0, 4);
    const busyHang = await worker.fetch(new Request("https://gear-locker-api.example/lookup", {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({ items: [5, 6, 7, 8].map(n => ({ id: "hang" + n, name: "Hang " + n, category: "Pouches" })) }),
    }), hangEnv);
    const busyBody = await busyHang.json();
    assert.equal(busyHang.status, 429, JSON.stringify(busyBody));
    assert.match(busyBody.error, /Try again in a moment/);
    assert.equal(hangSql.rows.get(flightNow) || 0, 4);
    const hung = await firstHang;
    const hungBody = await hung.json();
    assert.equal(hung.status, 502, JSON.stringify(hungBody));
    assert.ok(Date.now() - hangStarted < 8000, "elapsed " + (Date.now() - hangStarted));
    assert.equal(hangSql.rows.get(flightNow) || 0, 0);
    hangAnthropic = false;

    primFail = true;
    fallbackCalls = 0;
    const pfSql = fakeSql();
    const pfLedger = new UsageLedger({ storage: { sql: pfSql } }, {});
    pfSql.rows.set("seeded:spend", 1);
    pfSql.rows.set("seeded:pool", 1);
    const pfEnv = { ...envFor(pfLedger), REQUEST_DEADLINE_MS: "1200", ROUND_FLOOR_MS: "500", PLAN_LIMIT_FREE: "20", FREE_DAILY_SPEND_CAP_USD: "10", FREE_SPEND_CAP_USD: "25" };
    const pfStarted = Date.now();
    const pfFirst = worker.fetch(new Request("https://gear-locker-api.example/lookup", {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({ items: [1, 2, 3, 4].map(n => ({ id: "pf" + n, name: "HANGME PRIMFAIL " + n, category: "Pouches" })) }),
    }), pfEnv);
    const pfFlight = inflightKey(sub, new Date());
    const pfWait = Date.now() + 1000;
    while ((pfSql.rows.get(pfFlight) || 0) < 4 && Date.now() < pfWait) await new Promise(r => setTimeout(r, 10));
    assert.equal(pfSql.rows.get(pfFlight) || 0, 4);
    const pfBusy = await worker.fetch(new Request("https://gear-locker-api.example/lookup", {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({ items: [5, 6, 7, 8].map(n => ({ id: "pf" + n, name: "HANGME PRIMFAIL " + n, category: "Pouches" })) }),
    }), pfEnv);
    const pfBusyBody = await pfBusy.json();
    assert.equal(pfBusy.status, 429, JSON.stringify(pfBusyBody));
    assert.match(pfBusyBody.error, /Try again in a moment/);
    assert.equal(pfSql.rows.get(pfFlight) || 0, 4);
    const pfDone = await pfFirst;
    await pfDone.json();
    assert.equal(fallbackCalls, 0);
    assert.ok(Date.now() - pfStarted < 2500);
    assert.equal(pfSql.rows.get(pfFlight) || 0, 0);
    primFail = false;

    hangAnthropic = true;
    abortEstimate = 0;
    const abSql = fakeSql();
    const abLedger = new UsageLedger({ storage: { sql: abSql } }, {});
    abSql.rows.set("seeded:spend", 1);
    abSql.rows.set("seeded:pool", 1);
    const abEnv = { ...envFor(abLedger), REQUEST_DEADLINE_MS: "120", PLAN_LIMIT_FREE: "20", FREE_DAILY_SPEND_CAP_USD: "10", FREE_SPEND_CAP_USD: "25" };
    const abRes = await worker.fetch(new Request("https://gear-locker-api.example/lookup", {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({ items: [1, 2, 3, 4].map(n => ({ id: "ab" + n, name: "Abort " + n, category: "Pouches" })) }),
    }), abEnv);
    const abBody = await abRes.json();
    assert.equal(abRes.status, 502, JSON.stringify(abBody));
    assert.ok(abortEstimate > 0);
    assert.equal(abSql.rows.get(dailySpendKey(sub, new Date())), abortEstimate);
    assert.equal(abSql.rows.get(poolSpendKey(new Date())), abortEstimate);
    hangAnthropic = false;

    const delPay = b64url(JSON.stringify({
      aud: "gear-locker-c248c",
      iss: "https://securetoken.google.com/gear-locker-c248c",
      sub: "userdel",
      email: "user@example.com",
      email_verified: true,
      auth_time: nowS,
      iat: nowS,
      exp: nowS + 3600,
    }));
    const delData = head + "." + delPay;
    const delToken = delData + "." + b64url(crypto.sign("RSA-SHA256", Buffer.from(delData), privateKey));
    const jobs = [];
    const started = Date.now();
    const deleted = await worker.fetch(new Request("https://gear-locker-api.example/account/delete", {
      method: "POST",
      headers: { authorization: "Bearer " + delToken, "content-type": "application/json" },
      body: "{}",
    }), {
      FIREBASE_SERVER_API_KEY: "server-key",
      WATCH: {
        get: async () => null,
        put: async () => {},
        delete: async () => {},
        list: async () => ({ keys: [], list_complete: true }),
      },
      USAGE: { getByName: () => ({ clearUser: async () => ({ ok: true }) }) },
    }, { waitUntil(p) { jobs.push(Promise.resolve(p)); } });
    const deletedBody = await deleted.json();
    assert.equal(deleted.status, 200, JSON.stringify(deletedBody));
    assert.equal(authDeletes, 1);
    assert.ok(Date.now() - started < 1000, "delete response waited " + (Date.now() - started));
  } finally {
    globalThis.fetch = orig;
  }
});

test("a signed-in account can run market lookups on firearms, ammo, and magazines without a plan or category block", async () => {
  clearJwksCache();
  const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pub = publicKey.export({ format: "jwk" });
  const kid = "open-lookup";
  const jwks = { keys: [{ kty: pub.kty, n: pub.n, e: pub.e, kid, alg: "RS256", use: "sig" }] };
  const nowS = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: "RS256", kid, typ: "JWT" }));
  const pay = b64url(JSON.stringify({
    aud: "gear-locker-c248c",
    iss: "https://securetoken.google.com/gear-locker-c248c",
    sub: "useropen",
    email: "friend@example.com",
    email_verified: true,
    iat: nowS,
    exp: nowS + 3600,
  }));
  const data = head + "." + pay;
  const token = data + "." + b64url(crypto.sign("RSA-SHA256", Buffer.from(data), privateKey));
  const orig = globalThis.fetch;
  const prompts = [];
  globalThis.fetch = async (url, opts) => {
    const u = String(url);
    if (u.includes("googleapis.com")) return new Response(JSON.stringify(jwks), { status: 200, headers: { "content-type": "application/json" } });
    if (u.includes("api.anthropic.com")) {
      prompts.push(String(opts && opts.body || ""));
      const answer = JSON.stringify({
        retailNew: 40, usedLow: 20, usedHigh: 30, value: 28, weightOz: 12,
        priceNote: "GunBroker $40", weightNote: "maker spec",
        sources: [{ label: "GunBroker", url: "https://www.gunbroker.com/item/1" }],
      });
      return new Response(JSON.stringify({ stop_reason: "end_turn", content: [{ type: "text", text: answer }], usage: { input_tokens: 10, output_tokens: 10 } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return orig(url, opts);
  };
  try {
    const sql = fakeSql();
    const ledger = new UsageLedger({ storage: { sql } }, {});
    sql.rows.set("seeded:spend", 1);
    sql.rows.set("spend:free", 0);
    sql.rows.set(monthQuotaKey("useropen", new Date()), 40);
    const env = {
      ANTHROPIC_API_KEY: "test-key",
      FREE_SPEND_CAP_USD: "25",
      USAGE: { getByName: () => ledger },
    };
    const res = await worker.fetch(new Request("https://gear-locker-api.example/lookup", {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({ items: [
        { id: "fa", name: "Ranger", category: "Firearms", arm: "FA" },
        { id: "ammo", name: "Practice box", category: "Ammo" },
        { id: "mag", name: "PMAG", category: "Magazines" },
        { id: "trig", name: "Trigger", category: "Triggers & Parts" },
      ] }),
    }), env);
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(body.results.length, 4);
    for (const row of body.results) {
      assert.equal(row.ok, true, JSON.stringify(row));
      assert.equal(row.retailNew, 40, row.id);
      assert.equal(row.sources[0].url, "https://www.gunbroker.com/item/1", row.id);
    }
    assert.equal(prompts.some(p => /Do not look up a price/.test(p)), false);
    const identify = await worker.fetch(new Request("https://gear-locker-api.example/identify", {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({ image: "aaaa", category: "Firearms", arm: "FA" }),
    }), env);
    assert.notEqual(identify.status, 403);
    sql.rows.set(poolSpendKey(new Date()), 25e6);
    const capped = await worker.fetch(new Request("https://gear-locker-api.example/lookup", {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({ items: [{ id: "cap", name: "Ranger", category: "Firearms" }] }),
    }), env);
    const cappedBody = await capped.json();
    assert.equal(capped.status, 403, JSON.stringify(cappedBody));
    assert.match(cappedBody.error, /Lookups are paused/);
  } finally {
    globalThis.fetch = orig;
  }
});
