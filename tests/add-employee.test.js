// Add employee: officer-only dialog posting to /api/scheduler/employees/add/. Run: node --test tests/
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
  return { run: (code) => vm.runInContext(code, ctx), ctx };
}


test("add form includes all fields and existing qualifications", () => {
  const { run } = setup();
  const html = run("addEmployeeFormHtml()");
  for (const name of ["name", "email", "badge", "title", "shift", "certs", "rideUp", "isSupervisor"]) {
    assert.ok(html.includes(`name="${name}"`), name);
  }
  assert.match(html, /role="alert"/);
});

test("targeted creation appends returned employee and revision without a state PUT", async () => {
  const {run, ctx} = setup();
  const calls = [];
  ctx.window.APP_CONFIG.schedulerApiUrl = "https://example.test";
  ctx.fetch = async (url, options) => {
    calls.push([url, options]);
    return {ok: true, json: async () => ({employee: {id:"ROSTER-007", name:"New"}, stateVersion: 12})};
  };
  run('schedulerApiHeaders = async () => ({}); render = () => {}; state.employees = []; persistAppState = () => {throw new Error("whole-state save");}');
  await run('addEmployeeTargeted({name:"New", email:"new@d7fr.org"})');
  assert.equal(run('state.employees[0].id'), 'ROSTER-007');
  assert.equal(run('state.stateVersion'), 12);
  assert.equal(calls.length, 1);
  assert.match(calls[0][0], /employees\/add\/$/);
  assert.equal(calls[0][1].method, 'POST');
});

test("server errors preserve roster and version", async () => {
  const {run, ctx} = setup();
  ctx.window.APP_CONFIG.schedulerApiUrl = "https://example.test";
  ctx.fetch = async () => ({ok:false, json:async () => ({email:["Already exists"]})});
  run('schedulerApiHeaders = async () => ({}); state.employees = []; state.stateVersion = 7');
  await assert.rejects(run('addEmployeeTargeted({})'), /Already exists/);
  assert.equal(run('state.employees.length'), 0);
  assert.equal(run('state.stateVersion'), 7);
});

test("members cannot open add dialog", () => {
  const {run} = setup();
  run('var toasts = []; state.currentRole = "member"; showToast = (m) => toasts.push(m); openAddEmployeeDialog()');
  assert.equal(run("toasts.length"), 1);
  assert.match(run("toasts[0]"), /Supervisor sign-in/);
  assert.equal(run('document.getElementById("add-employee-dialog")'), null);
});
