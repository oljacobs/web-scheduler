// Events & Trades calendar view (2026-12-12). Run: node --test tests/
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function setup(fetchImpl) {
  const noop = () => {};
  const el = new Proxy(function () {}, { get: () => el, apply: () => el });
  const ctx = {
    console: { ...console, warn: noop }, setTimeout, clearTimeout, setInterval: noop, URLSearchParams, Intl, Date, Map, Set, JSON,
    requestAnimationFrame: (fn) => fn(),
    document: { addEventListener: noop, getElementById: () => null, querySelectorAll: () => [],
      querySelector: () => null, createElement: () => el, body: el, readyState: "loading" },
    window: { APP_CONFIG: { schedulerApiUrl: "https://api.test" }, addEventListener: noop, location: { origin: "http://x" }, alert: noop, confirm: () => true },
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    sessionStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    navigator: {}, fetch: fetchImpl || (() => Promise.reject(new Error("no network in tests"))),
  };
  ctx.window.document = ctx.document;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8"), ctx);
  const run = (code) => vm.runInContext(code, ctx);
  run(`render = () => {}; state.currentView = "calendar"; state.currentDate = "2026-12-01";`);
  return { run, ctx };
}

const PAYLOAD = {
  start: "2026-12-01", end: "2026-12-31", pendingTradesShown: true,
  events: [
    { id: 1, subject: "Station 115 open house", location: "St 115", start: "2026-12-05T10:00:00-06:00",
      end: "2026-12-05T13:00:00-06:00", startDate: "2026-12-05", endDate: "2026-12-05", allDay: false, categories: [], link: "" },
    { id: 2, subject: "Holiday <party>", location: "", start: "2026-12-24T00:00:00-06:00",
      end: "2026-12-26T00:00:00-06:00", startDate: "2026-12-24", endDate: "2026-12-25", allDay: true, categories: [], link: "" },
  ],
  trades: [
    { id: "dt-1", date: "2026-12-05", status: "approved", type: "direct", unit: "Engine 115", role: "", requester: "Alex Smith", coveredBy: "Sam Jones" },
    { id: "dt-2", date: "2026-12-06", status: "posted", type: "board", unit: "", role: "", requester: "Pat Lee", coveredBy: "" },
  ],
  availability: { "2026-12-05": { general: 3, "tifmas:deployment": 1, "emtf:backfill": 2 } },
};

test("items are grouped by Central date and multi-day events land on each day", () => {
  const { run } = setup();
  const out = JSON.parse(run(`(() => {
    const m = calendarItemsByDate(${JSON.stringify(PAYLOAD)}, getDateRange());
    return JSON.stringify({ d5: m.get("2026-12-05"), d24: m.get("2026-12-24").events.length,
      d25: m.get("2026-12-25").events.length, d26: m.get("2026-12-26").events.length, d6: m.get("2026-12-06").trades.length });
  })()`));
  assert.equal(out.d5.events.length, 1);
  assert.equal(out.d5.trades.length, 1);
  assert.deepEqual(out.d5.availability.map((a) => a.label + " " + a.count), ["Callback 3", "TIFMAS 1", "EMTF OT 2"]);
  assert.equal(out.d24, 1);
  assert.equal(out.d25, 1);
  assert.equal(out.d26, 0);
  assert.equal(out.d6, 1);
});

test("the grid starts on the right weekday, escapes text, and marks pending trades", () => {
  const { run } = setup();
  run(`Object.assign(CALENDAR_DATA, { key: "2026-12-01|2026-12-31", status: "ready", data: ${JSON.stringify(PAYLOAD)}, loadedAt: Date.now() })`);
  const html = run(`renderEventsCalendar(getDateRange())`);
  // Dec 1 2026 is a Tuesday: two blank cells for Sun and Mon.
  assert.equal((html.match(/ec-day is-blank/g) || []).length, 2);
  assert.equal((html.match(/data-nav-date=/g) || []).length, 31);
  assert.match(html, /1000<\/span>/);
  assert.match(html, /Holiday &lt;party&gt;/);
  assert.match(html, /Jones for Smith · Engine 115/);
  assert.match(html, /badge-warning">Pending<\/span>[\s\S]*Lee · open/);
  assert.match(html, /officers only/);
});

test("it fetches the visible month once, then shows an error with a retry", async () => {
  const urls = [];
  const { run } = setup((url) => { urls.push(url); return Promise.resolve({ ok: false, status: 500 }); });
  assert.match(run(`renderEventsCalendar(getDateRange())`), /Loading calendar/);
  run(`renderEventsCalendar(getDateRange())`);
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(urls, ["https://api.test/api/scheduler/calendar/?start=2026-12-01&end=2026-12-31"]);
  assert.match(run(`renderEventsCalendar(getDateRange())`), /data-calendar-retry/);
});

test("without the scheduler server the view says so instead of fetching", () => {
  const { run } = setup();
  run(`window.APP_CONFIG.schedulerApiUrl = ""`);
  assert.match(run(`renderEventsCalendar(getDateRange())`), /needs the scheduler server/);
});

test("month arrows step whole months in the calendar view", () => {
  const { run } = setup();
  run(`state.currentDate = "2026-01-31"; shiftDate(1)`);
  assert.equal(run(`state.currentDate`), "2026-02-01");
});
