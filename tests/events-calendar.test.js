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

test("the grid starts on the right weekday, lists each day's items and escapes text", () => {
  const { run } = setup();
  run(`Object.assign(CALENDAR_DATA, { key: "2026-12-01|2026-12-31", status: "ready", data: ${JSON.stringify(PAYLOAD)}, loadedAt: Date.now() })`);
  const html = run(`renderEventsCalendar(getDateRange())`);
  const grid = html.slice(html.indexOf('class="ec-grid"'), html.indexOf('class="ec-legend"'));
  // Dec 1 2026 is a Tuesday: two blank cells for Sun and Mon, then one button per day that opens it.
  assert.equal((grid.match(/ec-day is-blank/g) || []).length, 2);
  assert.equal((grid.match(/data-nav-date=/g) || []).length, 31);
  assert.match(html, /December 2026/);
  const dec5 = grid.slice(grid.indexOf('data-nav-date="2026-12-05"'), grid.indexOf('data-nav-date="2026-12-06"'));
  assert.match(dec5, /1000<\/span><span class="ec-line-text">Station 115 open house/);
  assert.match(dec5, /is-approved[\s\S]*Jones for Smith · Engine 115/);
  assert.match(dec5, /Callback 3 · TIFMAS 1 · EMTF OT 2/);
  assert.match(grid, /is-open[\s\S]*Lee · open/);
  assert.match(html, /Holiday &lt;party&gt;/);
  assert.match(html, /officers only/);
});

test("shift tour events are hidden; the A/B/C chip already says it", () => {
  const { run } = setup();
  const tours = ["A Tour", "B tour", " C Tour ", "A Shift Tour", "B-Tour"];
  const keep = ["Tour of Station 115", "LT Post to Freefly Training", "Tour"];
  assert.deepEqual(JSON.parse(run(`JSON.stringify(${JSON.stringify(tours)}.map((subject) => isShiftTourEvent({ subject })))`)), tours.map(() => true));
  assert.deepEqual(JSON.parse(run(`JSON.stringify(${JSON.stringify(keep)}.map((subject) => isShiftTourEvent({ subject })))`)), keep.map(() => false));
  const view = JSON.parse(run(`JSON.stringify(calendarDayView({ events: [{ subject: "A Tour" }, { subject: "EMS meeting" }], trades: [], availability: [] }))`));
  assert.deepEqual(view.events.map((e) => e.subject), ["EMS meeting"]);
});

test("pending trades sort first and the filter narrows what a day shows", () => {
  const { run } = setup();
  const day = {
    events: [{ subject: "Board meeting" }],
    trades: [
      { status: "approved", requester: "A One", coveredBy: "B Two" },
      { status: "posted", requester: "C Three", coveredBy: "" },
      { status: "accepted", requester: "D Four", coveredBy: "E Five" },
    ],
    availability: [{ key: "general", label: "Callback", count: 2 }],
  };
  const all = JSON.parse(run(`JSON.stringify(calendarDayView(${JSON.stringify(day)}))`));
  assert.deepEqual(all.trades.map((t) => run(`calendarTradeState(${JSON.stringify(t)})`)), ["pending", "open", "approved"]);
  const trades = JSON.parse(run(`JSON.stringify(calendarDayView(${JSON.stringify(day)}, "trades"))`));
  assert.equal(trades.events.length, 0);
  assert.equal(trades.availability.length, 0);
  assert.equal(trades.trades.length, 3);
  // In a cell, trades waiting on someone come first, so "+N more" never hides them.
  const lines = JSON.parse(run(`JSON.stringify(calendarCellItems(calendarDayView(${JSON.stringify(day)})))`));
  assert.match(lines[0], /is-pending/);
  assert.match(lines[1], /is-open/);
  assert.match(lines[2], /Board meeting/);
  assert.match(lines[3], /is-approved/);
});

test("a busy day shows three lines and \"+N more\"", () => {
  const { run } = setup();
  const events = Array.from({ length: 6 }, (_, i) => ({ id: i, subject: `Meeting ${i}`, start: "2026-12-09T09:00:00-06:00", startDate: "2026-12-09", endDate: "2026-12-09", allDay: false }));
  run(`Object.assign(CALENDAR_DATA, { key: "2026-12-01|2026-12-31", status: "ready", data: ${JSON.stringify({ events, trades: [], availability: {} })}, loadedAt: Date.now() })`);
  const html = run(`renderEventsCalendar(getDateRange())`);
  const cell = html.slice(html.indexOf('data-nav-date="2026-12-09"'), html.indexOf('data-nav-date="2026-12-10"'));
  assert.equal((cell.match(/class="ec-line /g) || []).length, 3);
  assert.match(cell, /\+3 more/);
});

test("the phone agenda lists the selected week and dims days from another month", () => {
  const { run } = setup();
  run(`Object.assign(CALENDAR_DATA, { key: "2026-12-01|2026-12-31", status: "ready", data: ${JSON.stringify(PAYLOAD)}, loadedAt: Date.now() })`);
  run(`state.currentDate = "2026-12-01"`);
  const html = run(`renderEventsCalendar(getDateRange())`);
  const agenda = html.slice(html.indexOf('class="ec-agenda"'));
  // Week of Tue Dec 1 runs Sun Nov 29 to Sat Dec 5.
  assert.equal((agenda.match(/data-cal-select=/g) || []).length, 7);
  assert.equal((agenda.match(/is-other-month/g) || []).length, 2);
  assert.equal((agenda.match(/class="ec-agenda-day/g) || []).length, 5);
  assert.match(agenda, /Station 115 open house/);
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

function openOtSetup() {
  const { run, ctx } = setup();
  run(`
    todayIso = () => "2026-12-01";
    state.currentUserId = "ME"; state.currentRole = "employee";
    state.employees = [
      { id: "ME", name: "Test Member", shift: "B", status: "active", certs: ["paramedic", "emt"], rideUp: [] },
      { id: "OTHER", name: "Test Other", shift: "A", status: "active", certs: ["emt"], rideUp: [] },
    ];
    state.units = [{ id: "M900", name: "Medic 900", type: "Medic", visible: true, sortOrder: 1 }];
    state.overtimePosts = [];
    state.assignments = { "2026-12-02": { M900: [{ id: "OTHER" }] }, "2026-12-03": {}, "2026-11-30": { M900: [{ id: "OTHER" }] } };
  `);
  return { run, ctx };
}

test("open OT counts use the same qualifications as Coverage and exclude past and unbuilt days", () => {
  const { run } = openOtSetup();
  const result = JSON.parse(run(`JSON.stringify([...calendarOpenSeats(["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03"], "2026-12-01")])`));
  const expected = run(`coverageGaps("2026-12-02", 1).filter(g => canApplyToGap(g, "ME")).length`);
  assert.ok(expected > 0);
  assert.deepEqual(result, [["2026-12-02", expected]]);
  run(`state.currentRole = "supervisor"`);
  assert.equal(run(`calendarOpenSeats(["2026-12-02"], "2026-12-01").get("2026-12-02")`), run(`coverageGaps("2026-12-02", 1).length`));
});

test("light duty and an existing assignment suppress ineligible seats, but an applicant still sees their seat", () => {
  const { run } = openOtSetup();
  run(`state.employees[0].lightDutyStart = "2026-12-02"`);
  assert.equal(run(`calendarOpenSeats(["2026-12-02"], "2026-12-01").size`), 0);
  run(`var gap = coverageGaps("2026-12-02", 1)[0]; state.overtimePosts = [{ unitId: gap.unitId, date: gap.date, role: gap.role, status: "open", applicants: ["ME"] }]`);
  assert.equal(run(`calendarOpenSeats(["2026-12-02"], "2026-12-01").get("2026-12-02")`), 1);
  run(`state.employees[0].lightDutyStart = null; state.overtimePosts = []; state.assignments["2026-12-02"].M900.push({ id: "ME" })`);
  assert.equal(run(`calendarOpenSeats(["2026-12-02"], "2026-12-01").size`), 0);
});

test("Open OT filter limits grid and agenda; independent buttons do not nest", () => {
  const { run } = openOtSetup();
  run(`state.currentDate = "2026-12-02"; CALENDAR_UI.filter = "open-ot"; Object.assign(CALENDAR_DATA, { key: "2026-12-01|2026-12-31", status: "ready", data: ${JSON.stringify(PAYLOAD)}, loadedAt: Date.now() })`);
  const html = run(`renderEventsCalendar(getDateRange())`);
  assert.match(html, /data-cal-filter="open-ot" aria-pressed="true"/);
  assert.equal((html.match(/data-calendar-coverage="2026-12-02"/g) || []).length, 2);
  assert.doesNotMatch(html, /Station 115 open house/);
  assert.doesNotMatch(html, /<button\b[^>]*>(?:(?!<\/button>)[\s\S])*<button\b/);
  run(`CALENDAR_UI.filter = "events"`);
  assert.doesNotMatch(run(`renderEventsCalendar(getDateRange())`), /data-calendar-coverage=/);
});

test("month gaps are calculated once and clicking OT opens the requested Coverage date on all platoons", () => {
  const { run } = openOtSetup();
  run(`
    var originalGaps = coverageGaps, gapCalls = 0;
    coverageGaps = (...args) => { gapCalls++; return originalGaps(...args); };
    Object.assign(CALENDAR_DATA, { key: "2026-12-01|2026-12-31", status: "ready", data: ${JSON.stringify(PAYLOAD)}, loadedAt: Date.now() });
    renderEventsCalendar(getDateRange());
  `);
  assert.equal(run(`gapCalls`), 1);
  run(`
    var captured = {};
    renderCoveragePanel = () => { captured.date = state.coverageStartDate; captured.filter = state.coverageShift; captured.openDates = state.coverageOpenDates.slice(); };
    selectDrawerTab = (tab) => { captured.tab = tab; };
    setDrawerOpen = (open) => { captured.open = open; };
    var handler; var button = { dataset: { calendarCoverage: "2028-01-05" }, addEventListener: (type, fn) => { if (type === "click") handler = fn; } };
    var root = { querySelectorAll: (selector) => selector === "[data-calendar-coverage]" ? [button] : [] };
    state.coverageShift = "mine"; attachCalendarSelectEvents(root); handler();
  `);
  assert.deepEqual(JSON.parse(run(`JSON.stringify(captured)`)), { date: "2028-01-05", filter: "all", openDates: ["2028-01-05"], tab: "coverage", open: true });
});

test("Coverage actually renders the selected future date, even beyond the normal look-ahead", () => {
  const { run } = openOtSetup();
  const result = JSON.parse(run(`(() => {
    const target = "2028-01-05";
    state.assignments[target] = { M900: [{ id: "OTHER" }] };
    const list = { innerHTML: "", querySelectorAll: () => [], querySelector: () => null };
    dom["coverage-list"] = list; dom["coverage-days"] = { value: "1" };
    dom["coverage-summary"] = { textContent: "" };
    selectDrawerTab = () => {}; setDrawerOpen = () => {};
    openCalendarCoverage(target);
    return JSON.stringify({ html: list.innerHTML, summary: dom["coverage-summary"].textContent, shift: state.coverageShift });
  })()`));
  assert.match(result.html, /data-coverage-date="2028-01-05" open/);
  assert.match(result.summary, /starting/);
  assert.equal(result.shift, "all");
});
