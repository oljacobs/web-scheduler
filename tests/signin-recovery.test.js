// A lost Microsoft sign-in must never send a tokenless request, never sign the
// person in against an empty roster, and must keep a failed save for later.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function setup({ silentFails = false, accounts = [{ username: "a@d7fr.org" }] } = {}) {
  const noop = () => {};
  const el = new Proxy(function () {}, { get: () => el, apply: () => el });
  const calls = [];
  const ctx = {
    console: { ...console, warn: noop, error: noop, info: noop },
    setTimeout, clearTimeout, setInterval: noop, URLSearchParams, Intl, Date, Map, Set, Promise,
    document: { addEventListener: noop, getElementById: () => null, querySelectorAll: () => [],
      querySelector: () => null, createElement: () => el, body: el, readyState: "loading" },
    window: { APP_CONFIG: { schedulerApiUrl: "https://api.test", schedulerApiScopes: ["api://x/access_as_user"] },
      addEventListener: noop, location: { origin: "http://x" }, alert: noop, confirm: () => true },
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    sessionStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    navigator: {},
    fetch: (url, opts = {}) => {
      calls.push({ url, auth: (opts.headers || {}).Authorization || null, method: opts.method || "GET" });
      return Promise.resolve({ ok: false, status: 403, json: async () => ({}) });
    },
  };
  ctx.window.document = ctx.document;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8"), ctx);
  ctx.__msal = {
    getAllAccounts: () => accounts,
    acquireTokenSilent: async () => {
      if (silentFails) throw Object.assign(new Error("interaction_required"), { errorCode: "interaction_required" });
      return { accessToken: "tok" };
    },
  };
  vm.runInContext("msalInstance = globalThis.__msal; dom['auth-message'] = {}; render = () => {};", ctx);
  return { run: (code) => vm.runInContext(code, ctx), calls };
}

test("a failed quiet renewal throws instead of sending a request with no token", async () => {
  const { run, calls } = setup({ silentFails: true });
  const error = await run("schedulerApiHeaders().then(() => null, (e) => e)");
  assert.ok(error && error.authExpired, "expected an auth-expired error");
  assert.equal(calls.length, 0);
  assert.equal(run("schedulerAuthLost"), true);
  assert.equal(run("state.persistence.level"), "danger");
});

test("no signed-in account also refuses to send a bare request", async () => {
  const { run } = setup({ accounts: [] });
  const error = await run("schedulerApiHeaders().then(() => null, (e) => e)");
  assert.ok(error && error.authExpired);
});

test("a good token is attached as before", async () => {
  const { run } = setup();
  const headers = await run("schedulerApiHeaders()");
  assert.equal(headers.Authorization, "Bearer tok");
});

test("without an API scope (dev-open) requests still go out with no token", async () => {
  const { run } = setup({ silentFails: true });
  run("window.APP_CONFIG.schedulerApiScopes = []");
  const headers = await run("schedulerApiHeaders()");
  assert.equal(headers.Authorization, undefined);
});

test("a load that fails on sign-in reports failure and leaves the person signed out", async () => {
  const { run } = setup({ silentFails: true });
  const loaded = await run("loadRemoteStateAfterAuth()");
  assert.equal(loaded, false);
  assert.equal(run("state.isAuthenticated"), false);
  assert.equal(run("state.isLoadingRemote"), false);
  assert.match(run("dom['auth-message'].textContent"), /sign-in expired/i);
});

test("a save that fails on sign-in is kept for after the person signs in again", async () => {
  const { run, calls } = setup({ silentFails: true });
  run("state.isAuthenticated = true; state.currentRole = 'employee'; state.stateVersion = 7; state.persistence.hasRemote = true;");
  await run("persistAppState('Edit')");
  assert.equal(calls.length, 0, "nothing was sent without a token");
  assert.equal(run("saveWaitingForSignIn"), true);
  assert.match(run("state.persistence.status"), /Not saved: your sign-in expired/);
});

// ─── Refresh with a remembered sign-in ───────────────────────────────────────
function setupRestore({ silentFails = false, stateResponse, graphOk = true } = {}) {
  const ctx = setup({ silentFails });
  const make = () => ({ textContent: "", hiddenNow: false,
    classList: { toggle(_name, on) { this.owner.hiddenNow = on; } } });
  const els = {};
  ["auth-message", "auth-signed-out", "access-gate-title", "access-gate-detail"].forEach((id) => {
    els[id] = make(); els[id].classList.owner = els[id];
  });
  ctx.run("globalThis").__els = els;
  ctx.run("globalThis").__fetch = async (url) => {
    if (url.includes("graph.microsoft.com")) return { ok: graphOk, status: graphOk ? 200 : 503, json: async () => ({}) };
    return stateResponse;
  };
  ctx.run(`Object.assign(dom, globalThis.__els); fetch = globalThis.__fetch;
    window.APP_CONFIG.msalConfig = {};
    window.msal = msal = { PublicClientApplication: function () { return { ...globalThis.__msal, initialize: async () => {} }; } };
    applyPersistedState = () => {}; rememberServerBase = () => {}; loadCallbackSettings = async () => {};
    loadCallbackAvailability = async () => {};`);
  return { ...ctx, els };
}

test("a refresh shows loading, not Sign in, until the schedule arrives", async () => {
  let send;
  const { run, els } = setupRestore({ stateResponse: new Promise((resolve) => { send = resolve; }) });
  run("setAuthFromToken = async () => { state.isAuthenticated = true; }");
  const done = run("initMsal()");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(els["auth-signed-out"].hiddenNow, true, "no Sign in button while loading");
  assert.match(els["access-gate-title"].textContent, /Loading the schedule/);
  send({ ok: true, status: 200, json: async () => ({ stateVersion: 1 }) });
  await done;
  assert.equal(run("state.isAuthenticated"), true);
  assert.equal(run("signInBusy"), false);
});

test("a server failure on refresh says so and does not claim the sign-in expired", async () => {
  const { run, els } = setupRestore({ stateResponse: { ok: false, status: 503, json: async () => ({}) } });
  await run("initMsal()");
  assert.equal(els["auth-signed-out"].hiddenNow, false);
  assert.match(els["access-gate-detail"].textContent, /still signed in/);
});

test("a failed profile read after sign-in is reported, not swallowed", async () => {
  const { run, els } = setupRestore({ graphOk: false,
    stateResponse: { ok: true, status: 200, json: async () => ({ stateVersion: 1 }) } });
  await run("initMsal()");
  assert.equal(run("state.isAuthenticated"), false);
  assert.match(els["access-gate-detail"].textContent, /could not finish/);
});

test("a genuinely expired sign-in brings the Sign in button back", async () => {
  const { run, els } = setupRestore({ silentFails: true });
  await run("initMsal()");
  assert.equal(els["auth-signed-out"].hiddenNow, false);
  assert.match(els["access-gate-detail"].textContent, /expired/);
});
