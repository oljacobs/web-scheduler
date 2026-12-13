// Direct requests and trade board posts are separate request types (2026-12-12).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function setup(fetchImpl) {
  const noop = () => {};
  const el = new Proxy(function () {}, { get: () => el, apply: () => el });
  const ctx = {
    console, setTimeout, clearTimeout, setInterval: noop, requestAnimationFrame: noop, URLSearchParams, Intl, Date, Map, Set,
    document: { addEventListener: noop, getElementById: () => null, querySelectorAll: () => [],
      querySelector: () => null, createElement: () => el, body: el, readyState: "loading" },
    window: { APP_CONFIG: { schedulerApiUrl: "https://api.test" }, addEventListener: noop,
      location: { origin: "http://x" }, alert: noop, confirm: () => true },
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    sessionStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    navigator: {}, fetch: fetchImpl || (() => Promise.reject(new Error("no network in tests"))),
  };
  ctx.window.document = ctx.document;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8"), ctx);
  return { run: (code) => vm.runInContext(code, ctx), ctx };
}

test("direct and board trades are both server-owned; legacy board trades are not", () => {
  const { run } = setup();
  assert.equal(run(`isServerTrade({ type: "direct" })`), true);
  assert.equal(run(`isServerTrade({ type: "board" })`), true);
  assert.equal(run(`isServerTrade({ type: "trade" })`), false);
});

test("posting to the board calls the board endpoint, not the whole-state save", async () => {
  const calls = [];
  const { run, ctx } = setup((url, init) => {
    calls.push({ url, body: init && init.body });
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ trades: [] }) });
  });
  ctx.usesSchedulerApi = () => true;
  ctx.schedulerApiHeaders = async () => ({});
  ctx.refreshTargetedSchedulerState = async () => {};
  ctx.persistAppState = () => { throw new Error("whole-state save must not run"); };
  run(`state.currentUserId = "EMP-1";
       dom["trade-post-shift"] = { value: "2027-02-08|E115|Officer|0" };
       dom["trade-post-notes"] = { value: "Need off" };`);
  await run(`postBoardTrade()`);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/api\/scheduler\/board-trades\/$/);
  assert.deepEqual(JSON.parse(calls[0].body),
    { date: "2027-02-08", unitId: "E115", role: "Officer", startMinute: 0, note: "Need off" });
});

test("a direct request needs a named coworker", async () => {
  const calls = [];
  const { run, ctx } = setup((url) => { calls.push(url); return Promise.resolve({ ok: true, json: async () => ({}) }); });
  ctx.usesSchedulerApi = () => true;
  run(`state.currentUserId = "EMP-1";
       dom["trade-direct-shift"] = { value: "2027-02-08|E115|Officer|0" };
       dom["trade-direct-partner"] = { value: "" };`);
  await run(`sendDirectTrade()`);
  assert.equal(calls.length, 0);
});
