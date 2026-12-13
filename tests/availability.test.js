// Availability signup: overtime callback and special teams (TIFMAS, EMTF, Rescue) lists, officer filters, Central-time inputs.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function setup() {
  const noop = () => {};
  const el = new Proxy(function () {}, { get: () => el, apply: () => el });
  const ctx = {
    console, setTimeout, clearTimeout, setInterval: noop, URLSearchParams, Intl, Date, Map, Set,
    document: { addEventListener: noop, getElementById: () => null, querySelectorAll: () => [],
      querySelector: () => null, createElement: () => el, body: el, readyState: "loading" },
    window: { APP_CONFIG: { schedulerApiUrl: "" }, addEventListener: noop, location: { origin: "http://x" }, alert: noop, confirm: () => true },
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    sessionStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    navigator: {}, fetch: () => Promise.reject(new Error("no network in tests")),
  };
  ctx.window.document = ctx.document;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8"), ctx);
  return (code) => vm.runInContext(code, ctx);
}


test("availability renders general callback and special team controls separately", () => {
  const run = setup();
  const html = run(`state.callbackAvailability = [
    {id:1, status:"active", startAt:"2026-12-15T14:00:00Z", endAt:"2026-12-16T14:00:00Z"},
    {id:2, status:"active", team:"tifmas", purpose:"backfill", startAt:"2026-12-15T14:00:00Z", endAt:"2026-12-16T14:00:00Z"},
    {id:3, status:"withdrawn", team:"rescue", purpose:"deployment"}]; renderCallbackAvailability()`);
  for (const label of ["Overtime callback", "Special teams", "TIFMAS", "EMTF", "RESCUE", "Deployment", "Backfill OT for a deployment"]) assert.ok(html.includes(label), label);
  assert.match(html, /name="availability-team"/);
  assert.match(html, /name="availability-purpose"/);
  assert.match(html, /id="callback-start-date"/);
  assert.match(html, /id="team-start-date"/);
  assert.match(html, /data-withdraw-callback="1"/);
  assert.match(html, /data-withdraw-callback="2"/);
  assert.doesNotMatch(html, /data-withdraw-callback="3"/);
});

test("availability date ranges follow 0800 Central including DST changes", () => {
  const run = setup();
  const range = JSON.parse(run('JSON.stringify(callbackShiftDateRange("2027-03-13", "2027-03-14"))'));
  assert.deepEqual(range, {startAt:"2027-03-13T14:00:00.000Z", endAt:"2027-03-15T13:00:00.000Z"});
  assert.equal(run('centralInputToUtc("2026-07-01T10:30")'), "2026-07-01T15:30:00.000Z");
});

test("officer search includes team and purpose with general as its default", () => {
  const index = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  assert.match(index, /id="callback-drawer-tab">Availability/);
  assert.match(index, /id="callback-candidate-team"><option value="general"/);
  assert.match(index, /id="callback-candidate-purpose"/);
});

test("special signup sends selected team/purpose without PUT and keeps the board version", async () => {
  const run = setup();
  run(`window.APP_CONFIG.schedulerApiUrl = "https://example.test";
    document.getElementById = (id) => id.includes("date") ? {value:"2026-12-20"} : {disabled:false};
    document.querySelector = (selector) => ({value: selector.includes("team") ? "rescue" : "backfill"});
    schedulerApiHeaders = async () => ({}); render = () => {}; showToast = () => {};
    persistAppState = () => { throw new Error("whole-state write"); };
    fetch = async (url, options) => {
      globalThis.sent = JSON.parse(options.body); globalThis.sentMethod = options.method;
      return {ok:true, json:async () => ({id:1, ...globalThis.sent, stateVersion:44})};
    };
    state.callbackAvailability = []; state.stateVersion = 7;`);
  await run('submitCallbackAvailability(true)');
  assert.equal(run('sent.team'), 'rescue');
  assert.equal(run('sent.purpose'), 'backfill');
  assert.equal(run('sentMethod'), 'POST');
  assert.equal(run('state.stateVersion'), 7);
  await run('submitCallbackAvailability(false)');
  assert.equal(run('sent.team'), 'general');
  assert.equal(run('sent.purpose'), 'callback');
});

test("officer search passes team and purpose to the targeted GET", async () => {
  const run = setup();
  run(`window.APP_CONFIG.schedulerApiUrl = "https://example.test";
    state.callbackSpecificTime = false;
    for (const id of ["callback-candidate-start-date", "callback-candidate-end-date"]) dom[id] = {value:"2026-12-20"};
    dom["callback-candidate-cap"] = {value:""};
    dom["callback-candidate-team"] = {value:"emtf"};
    dom["callback-candidate-purpose"] = {value:"deployment"};
    schedulerApiHeaders = async () => ({}); renderCallbackCandidates = () => {};
    fetch = async (url) => {globalThis.searchUrl = url; return {ok:true, json:async () => ({candidates:[]})};};`);
  await run('findCallbackCandidates()');
  assert.match(run('searchUrl'), /team=emtf/);
  assert.match(run('searchUrl'), /purpose=deployment/);
});

test("team and purpose choices use the shared check-tile style with one default each", () => {
  const run = setup();
  const html = run('state.callbackAvailability = []; renderCallbackAvailability()');
  assert.equal((html.match(/class="dialog-group availability-choices"/g) || []).length, 2);
  for (const value of ["tifmas", "emtf", "rescue", "deployment", "backfill"]) {
    assert.match(html, new RegExp(`<label class="check-tile"><input type="radio" name="availability-(team|purpose)" value="${value}"[^>]*><span>`));
  }
  assert.equal((html.match(/ checked>/g) || []).length, 2);
  assert.equal((html.match(/class="panel personal-section"/g) || []).length, 2);
});
