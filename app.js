const state = {
  currentUserId: null,
  currentUserDisplayName: null,
  currentUserTitle: null,
  currentUserEmail: null,
  currentUserEntraId: null,
  loginRole: "employee",
  currentRole: "employee",
  isAuthenticated: false,
  currentView: "day",
  currentDate: todayIso(),
  scheduleStatus: "draft",
  stateVersion: null,
  units: [],
  staffingTemplates: [],
  studentRiderFlags: [],
  shiftDebts: [],
  mandatoryBackfill: [],
  mandatoryImportPreview: null,
  employees: [],
  trades: [],
  overtimePosts: [],
  notifications: [],
  auditLog: [],
  importPreview: null,
  unitImportPreview: null,
  rosterImportPreview: null,
  assignments: {},
  // Server-owned feature switches. Mandatory/forced overtime is off by default
  // until the callback-availability workflow replaces it.
  schedulerFeatures: { mandatoryBackfill: false },
  certificationLimits: {},   // last good day of each member's cards; from the server, never sent back
  callbackSettings: { horizonDays: 21, updatedAt: null },
  callbackAvailability: [],
  callbackCandidates: [],
  callbackHistory: [],
  staffingReport: null,
  // Paramedic rotation balance (medic vs. other units). rotationBalance is the
  // current fiscal year, loaded at sign-in for the board chips and the self-view;
  // rotationReport is whatever the Manage -> Rotation tab last asked for.
  rotationBalance: null,
  rotationReport: null,
  rotationDetail: null,
  rotationPlatoon: "all",
  accountabilityExceptionsOnly: false,
  callbackSpecificTime: false,
  // Reference data pushed down by the server (never sent back up). Empty in
  // Supabase/localStorage mode, which is why every reader guards on it.
  payCodes: [],
  // Server-owned, officer-managed daily seat radios. Never include this in the
  // compatibility whole-state save; updates use /seat-radios/ only.
  seatRadioAssignments: [],
  radioOptions: [],
  activeSurface: "schedule",
  activeAdminTab: "employees",
  employeeFilter: { search: "", shift: "all", status: "active", sort: "name" },
  selectedEmployeeId: null,
  employeeDraft: null,
  persistence: {
    backend: "browser-memory",
    status: "Loading data source…",
    hasRemote: false,
    isSaving: false,
    lastSavedAt: null,
  },
};

// Anchor date for seeding assignment data
const baseDate = "2026-04-13";
// Continuous 48-hour rotation: A → B → C → A → B → C …  (no off days between shifts)
// A: 4/13–4/14, B: 4/15–4/16, C: 4/17–4/18, then repeats
const ROTATION_BASE_DATE = "2026-04-13";
const rotationPattern = ["A", "A", "B", "B", "C", "C"];
// The three platoons that actually rotate. ADMIN is a roster grouping, NOT a
// rotation: it never comes on duty by date, and the 72-hour rule and the
// mandatory-overtime pool must never consider it.
const ROTATION_PLATOONS = ["A", "B", "C"];
const PLATOON_ADMIN = "ADMIN";
const ALL_PLATOONS = [...ROTATION_PLATOONS, PLATOON_ADMIN];
// Bump key so old AA/BB/CC data doesn't load and break the renamed shifts
const LOCAL_STORAGE_KEY = "d7fr-scheduler-state-v3";
const REMOTE_STATE_ID = "primary";

const firstNames = [
  "Alex", "Jordan", "Taylor", "Morgan", "Casey", "Dakota", "Avery", "Parker", "Riley", "Cameron",
  "Quinn", "Hayden", "Reese", "Logan", "Harper", "Rowan", "Skyler", "Mason", "Peyton", "Blake",
];
const lastNames = [
  "Adams", "Brooks", "Carter", "Diaz", "Ellis", "Foster", "Garcia", "Hayes", "Irwin", "Jensen",
  "Keller", "Lawson", "Morris", "Norris", "Owens", "Price", "Ramirez", "Stewart", "Turner", "Ward",
];

// "admin" is a QUALIFICATION, not a rank: granted in-app when somebody moves to
// light duty or an admin post, and required by every seat on an Admin unit. It is
// what keeps the whole department out of those pick lists.
const CAP_ADMIN = "admin";
const CAP_MOF = "mof";
const employeeRoles = ["paramedic", "emt", "engineer", "officer", CAP_MOF, CAP_ADMIN];
// Medical LICENSES are held by the person, not granted by rank. The roster
// spreadsheet only knows rank, so a re-import must never strip a license that
// was granted in-app (e.g. an Engineer who is also a paramedic).
const LICENSE_CAPABILITIES = ["paramedic", "emt"];
// Everything a PERSON holds rather than a rank grants. The roster spreadsheet
// knows only rank, so each of these must be merged forward on a re-import or an
// in-app grant is silently wiped -- the admin qualification included.
const PERSON_HELD_CAPABILITIES = [...LICENSE_CAPABILITIES, CAP_MOF, CAP_ADMIN];
// "Admin" is last because it is not an apparatus: it is the 10hr Mon-Thu
// admin / light-duty position type. See UNIT_POSITION_REQUIREMENTS.Admin.
const unitTypes = ["Engine", "Ladder", "Medic", "Batt", "MOF", "Tender", "Brush", "Rescue", "Admin", "Special"];
const employeeTitleOptions = ["Batt. Chief", "Div. Chief", "Captain", "Lieutenant", "Engineer", "MOF", "FF/EMTP", "FF/EMT"];

// Titles that grant supervisor access in this app
const SUPERVISOR_TITLES = ["Batt. Chief", "Div. Chief", "Captain", "Lieutenant", "MOF"];

// Seat requirements by unit type. Each seat needs a CAPABILITY (cap), not a raw
// rank — a person qualifies if their capabilities (rank-derived certs + any
// ride-up grants) include it. cap: null = any qualified rider. Most-restrictive
// seats are listed first so the greedy matcher reserves the best candidate.
//   Capabilities: "officer", "engineer", "paramedic", "emt".
//   cap can be an array to accept any one of several (e.g. Batt ICT).
//   otCap = what OVERTIME for the seat asks for when that is stricter than cap.
//   MOF overtime goes only to medical officers, while the board still accepts an
//   officer a supervisor places there by hand.
//   required: false = optional rider seat (doesn't count toward minimum staffing).
const UNIT_POSITION_REQUIREMENTS = {
  Batt: [
    { role: "BC",  label: "BC Position",  cap: "officer" },
    { role: "ICT", label: "ICT Position", cap: ["officer", "engineer"] },
  ],
  // Officer first, then driver, then riders — same reading order as Engine.
  // Seat order here IS display order on the card, so an inconsistency between
  // trucks is a usability bug, not cosmetics.
  Ladder: [
    { role: "Officer", label: "Officer",         cap: "officer" },
    { role: "Driver",  label: "Driver/Engineer", cap: "engineer" },
    { role: "FF1",     label: "FF 1",            cap: null },
    { role: "FF2",     label: "FF 2",            cap: null },
  ],
  Medic: [
    { role: "EMTP", label: "Paramedic", cap: "paramedic" },  // license-only, no ride-up
    { role: "EMT",  label: "EMT",       cap: "emt" },
  ],
  MOF: [
    { role: "MOF", label: "MOF", cap: ["officer", CAP_MOF], otCap: CAP_MOF },
  ],
  // Admin / light duty. EVERY seat is optional and rank-free, on purpose: an
  // admin position with nobody on it is normal, not a staffing failure, and it
  // must never raise a danger alert the way an unstaffed rig does. Six slots
  // because several people can be on light duty at once.
  Admin: Array.from({ length: 6 }, (_, i) => ({
    role: `ADM${i + 1}`, label: `Admin ${i + 1}`, cap: CAP_ADMIN, required: false,
  })),
  Special: [{ role: "MEMBER1", label: "Member 1", cap: null }],
  // Engine: 2 required seats (Officer + Engineer), then up to 3 optional riders
  // of any rank -- minimum 2 filled, staff up to 5.
  Engine: [
    { role: "Officer",  label: "Officer",       cap: "officer" },
    { role: "Engineer", label: "Engineer",      cap: "engineer" },
    { role: "FF1",      label: "Firefighter 1", cap: null, required: false },
    { role: "FF2",      label: "Firefighter 2", cap: null, required: false },
    { role: "FF3",      label: "Firefighter 3", cap: null, required: false },
  ],
  // Officer first, like Engine and Ladder (#307). The role KEY stays "Driver": it is
  // stored on saved assignments (seat_role), so renaming it would orphan them; only
  // the visible label changes. FF seats are optional riders, per BACKLOG item 5.
  Rescue: [
    { role: "Officer", label: "Officer",          cap: "officer" },
    { role: "Driver",  label: "Engineer",         cap: "engineer" },
    { role: "FF1",     label: "Firefighter 1",    cap: null, required: false },
    { role: "FF2",     label: "Firefighter 2",    cap: null, required: false },
  ],
  Tender: [
    { role: "Driver", label: "Driver", cap: "engineer" },
  ],
  Brush: [
    { role: "Driver",  label: "Driver",  cap: null },       // any firefighter may drive brush
    { role: "Officer", label: "Officer", cap: "officer" },
  ],
};

// Readable names for capabilities, used in staffing-alert messages.
const CAPABILITY_LABELS = { officer: "officer", engineer: "driver/engineer",
  paramedic: "paramedic", emt: "EMT", [CAP_MOF]: "medical officer", [CAP_ADMIN]: "admin qualified" };
// Which capabilities can be granted as ride-up (medical licenses cannot).
const RIDE_UP_CAPABILITIES = ["officer", "engineer", CAP_MOF];

let msalInstance = null;
const GRAPH_SCOPES = ["User.Read", "User.ReadBasic.All"];

const dom = {};

document.addEventListener("DOMContentLoaded", async () => {
  cacheDom();
  wireEvents();
  await hydrateAppState();
  await initMsal(); // attempt silent re-login from cached session
  initializeControls();
  render();
});

function cacheDom() {
  const ids = [
    "ms-sign-in-btn", "sign-out-btn", "auth-message", "access-gate-title", "access-gate-detail", "auth-role-badge",
    "auth-signed-out", "auth-signed-in", "auth-user-name", "auth-user-title", "auth-user-initials",
    "date-input",
    "prev-btn", "today-btn", "next-btn", "schedule-status", "publish-btn", "summary-grid", "alert-strip",
    "pay-codes-toggle", "hours-toggle", "radios-toggle", "trades-toggle", "student-riders-toggle", "add-special-assignment", "cancel-special-assignment",
    "schedule-container", "schedule-title", "schedule-subtitle", "save-indicator",
    // Trade board
    "trade-board", "trade-post-shift", "trade-post-notes", "trade-post-btn", "trade-balance",
    "trade-direct-shift", "trade-direct-partner", "trade-direct-notes", "trade-direct-btn",
    "unit-toggle-list", "notification-center", "notification-heading",
    "approval-queue", "audit-log", "print-btn", "notify-btn",
    "print-options", "print-sheet",
    // Employee import
    "import-file", "preview-import-btn", "apply-import-btn", "import-message", "import-preview",
    "download-employee-template-btn",
    // Unit import
    "unit-import-file", "unit-preview-import-btn", "unit-apply-import-btn", "unit-import-message",
    "unit-import-preview", "download-unit-template-btn",
    // D7FR roster import
    "roster-import-file", "roster-preview-btn", "roster-apply-btn",
    "roster-import-message", "roster-import-preview",
    // Roster filters
    "employee-search", "roster-shift-filter", "employee-status-filter", "roster-sort", "employee-roster", "employee-editor",
    "storage-status",
    // Shell chrome: top bar, collapsible sidebar, right-hand tool drawer
    "sidebar-toggle", "drawer-toggle", "drawer-close", "drawer-scrim",
    // Staffing templates
    "template-unit", "template-shift", "template-seats",
    "template-push-days", "template-push-btn", "template-push-summary",
    "export-audit-btn",
    "coverage-list", "coverage-summary", "coverage-days", "coverage-badge", "coverage-shift",
    "personal-panel",
    // Mandatory backfill
    "mandatory-fy", "mandatory-platoon", "download-mandatory-btn", "mandatory-import-file",
    "mandatory-preview-btn", "mandatory-apply-btn", "mandatory-import-message",
    "mandatory-import-preview", "mandatory-summary",
    "callback-horizon-days", "save-callback-settings-btn", "callback-settings-message",
    "callback-candidate-start-date", "callback-candidate-end-date", "callback-candidate-start", "callback-candidate-end", "callback-candidate-cap", "callback-candidate-team", "callback-candidate-purpose", "callback-overtime-post", "callback-specific-time-toggle", "callback-specific-time-fields", "find-callback-candidates-btn", "callback-candidate-list", "callback-history-list",
    "rotation-fy", "rotation-include-ot", "rotation-platoon", "load-rotation-btn", "export-rotation-btn", "rotation-message", "rotation-list", "rotation-detail",
    "snapshot-report-start", "snapshot-report-end", "snapshot-report-kind", "load-snapshot-report-btn", "capture-snapshot-btn", "snapshot-report-message", "snapshot-report-summary", "snapshot-report-list",
    "tool-drawer", "drawer-badge", "reserve-panel",
    "surface-schedule-btn", "surface-admin-btn", "surface-certs-btn", "schedule-surface", "admin-surface", "certs-surface",
  ];
  ids.forEach((id) => {
    dom[id] = document.getElementById(id);
  });
  dom.viewButtons = [...document.querySelectorAll(".view-button[data-view]")];
  dom.mainContent = document.getElementById("main-content");
  dom.accessGate = document.getElementById("access-gate");
  dom.appShell = document.querySelector(".app-shell");
  dom.tabButtons = [...document.querySelectorAll(".tab-button[data-tab]")];
  dom.tabPanes = [...document.querySelectorAll(".tab-pane[data-tab-id]")];
  dom.surfaceButtons = {
    schedule: document.getElementById("surface-schedule-btn"),
    admin: document.getElementById("surface-admin-btn"),
  };
}

function wireEvents() {
  dom["ms-sign-in-btn"].addEventListener("click", handleMsalLogin);
  dom["sign-out-btn"].addEventListener("click", handleMsalSignOut);
  attachHeaderMenuEvents();
  dom["date-input"].addEventListener("change", () => {
    state.currentDate = dom["date-input"].value;
    render();
  });
  dom["schedule-status"].addEventListener("change", () => {
    state.scheduleStatus = dom["schedule-status"].value;
    addAudit(`Schedule marked as ${state.scheduleStatus}.`, "System");
    render();
    persistAppState("Schedule status updated");
  });
  dom["publish-btn"].addEventListener("click", handlePublish);
  dom["prev-btn"].addEventListener("click", () => shiftDate(-1));
  dom["next-btn"].addEventListener("click", () => shiftDate(1));
  dom["today-btn"].addEventListener("click", () => {
    state.currentDate = todayIso();
    render();
  });
  dom["print-btn"].addEventListener("click", openPrintOptions);
  loadPayUiPreference();
  renderPayCodeToggle();
  renderHoursToggle();
  renderTradesToggle();
  renderStudentRidersToggle();
  renderRadioToggle();
  dom["pay-codes-toggle"].addEventListener("click", togglePayCodeUi);
  dom["radios-toggle"]?.addEventListener("click", toggleRadioUi);
  dom["hours-toggle"]?.addEventListener("click", toggleHoursUi);
  dom["trades-toggle"]?.addEventListener("click", toggleTradesUi);
  dom["student-riders-toggle"]?.addEventListener("click", toggleStudentRidersUi);
  dom["add-special-assignment"]?.addEventListener("click", openSpecialAssignmentDialog);
  dom["cancel-special-assignment"]?.addEventListener("click", openSpecialAssignmentCancellationDialog);
  dom["notify-btn"].addEventListener("click", createDailyDigest);

  // Employee import
  dom["preview-import-btn"].addEventListener("click", previewEmployeeImport);
  dom["apply-import-btn"].addEventListener("click", applyEmployeeImport);
  dom["download-employee-template-btn"].addEventListener("click", downloadEmployeeTemplate);

  // Unit import
  dom["unit-preview-import-btn"].addEventListener("click", previewUnitImport);
  dom["unit-apply-import-btn"].addEventListener("click", applyUnitImport);
  dom["download-unit-template-btn"].addEventListener("click", downloadUnitTemplate);

  attachShellChromeEvents();
  attachBoardMoveEvents();
  attachPrintEvents();
  attachTemplateEvents();
  dom["export-audit-btn"]?.addEventListener("click", exportAuditLog);
  dom["coverage-days"]?.addEventListener("change", renderCoveragePanel);
  dom["trade-post-btn"]?.addEventListener("click", postBoardTrade);
  dom["trade-direct-btn"]?.addEventListener("click", sendDirectTrade);
  dom["trade-direct-shift"]?.addEventListener("change", renderTradeBoard);
  dom["download-mandatory-btn"]?.addEventListener("click", downloadMandatoryTemplate);
  dom["mandatory-fy"]?.addEventListener("change", renderMandatorySummary);
  dom["mandatory-platoon"]?.addEventListener("change", renderMandatorySummary);
  dom["mandatory-preview-btn"]?.addEventListener("click", handleMandatoryPreview);
  dom["mandatory-apply-btn"]?.addEventListener("click", applyMandatoryImport);
  dom["save-callback-settings-btn"]?.addEventListener("click", saveCallbackSettings);
  dom["find-callback-candidates-btn"]?.addEventListener("click", findCallbackCandidates);
  document.getElementById("acct-filters")?.addEventListener("submit", (event) => {
    event.preventDefault();
    loadStaffingReport();
  });
  document.querySelectorAll("[data-acct-range]").forEach((chip) => {
    chip.addEventListener("click", () => applyAccountabilityPreset(chip.dataset.acctRange));
  });
  document.querySelectorAll("[data-acct-export]").forEach((btn) => {
    btn.addEventListener("click", () => exportAccountabilityReport(btn.dataset.acctExport));
  });
  dom["capture-snapshot-btn"]?.addEventListener("click", captureSelectedStaffingSnapshots);
  dom["load-rotation-btn"]?.addEventListener("click", loadRotationReport);
  dom["export-rotation-btn"]?.addEventListener("click", exportRotationCsv);
  dom["rotation-platoon"]?.addEventListener("change", (event) => {
    state.rotationPlatoon = event.target.value;
    renderRotationReport();
  });
  dom["callback-specific-time-toggle"]?.addEventListener("click", () => {
    state.callbackSpecificTime = !state.callbackSpecificTime;
    renderCallbackSettings();
  });
  dom["coverage-shift"]?.addEventListener("change", (e) => {
    state.coverageShift = e.target.value;
    renderCoveragePanel();
  });

  // D7FR roster import
  dom["roster-preview-btn"].addEventListener("click", previewRosterImport);
  dom["roster-apply-btn"].addEventListener("click", applyRosterImport);

  // Roster filters
  dom["employee-search"].addEventListener("input", () => {
    state.employeeFilter.search = dom["employee-search"].value;
    renderEmployeeRoster();
  });
  dom["roster-shift-filter"].addEventListener("change", () => {
    state.employeeFilter.shift = dom["roster-shift-filter"].value;
    renderEmployeeRoster();
  });
  dom["employee-status-filter"].addEventListener("change", () => {
    state.employeeFilter.status = dom["employee-status-filter"].value;
    renderEmployeeRoster();
  });
  dom["roster-sort"].addEventListener("change", () => {
    state.employeeFilter.sort = dom["roster-sort"].value;
    renderEmployeeRoster();
  });

  // View switcher
  dom.viewButtons.forEach((button) => {
    button.addEventListener("click", () => {
      state.currentView = button.dataset.view;
      render();
    });
  });

  // Switching sections always lands on the Day view. Month/Week/Admin are one-off
  // looks; a view left over from last time made the board open on a month grid.
  dom.surfaceButtons.schedule.addEventListener("click", () => {
    state.currentView = "day";
    state.activeSurface = "schedule";
    render();
    persistAppState("Workspace switched");
  });
  dom["surface-certs-btn"]?.addEventListener("click", openCertifications);
  dom["certs-surface"]?.addEventListener("click", onCertificationClick);
  dom["certs-surface"]?.addEventListener("submit", onCertificationSubmit);
  dom["certs-surface"]?.addEventListener("change", onCertificationChange);
  // Alert emails link straight here. Already open in this tab: no page load happens.
  window.addEventListener("hashchange", () => { if (state.isAuthenticated) openCertificationsFromLink(); });
  dom.surfaceButtons.admin.addEventListener("click", () => {
    if (!canAccessAdmin()) {
      showToast("Supervisor sign-in is required for admin tools.", "error");
      return;
    }
    state.currentView = "day";
    state.activeSurface = "admin";
    render();
    persistAppState("Workspace switched");
  });

  // Admin tabs
  dom.tabButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeAdminTab = btn.dataset.tab;
      dom.tabButtons.forEach((b) => b.classList.toggle("is-active", b.dataset.tab === state.activeAdminTab));
      dom.tabPanes.forEach((pane) => pane.classList.toggle("hidden", pane.dataset.tabId !== state.activeAdminTab));
      syncAdminGridWidth();
      if (state.activeAdminTab === "accountability") loadStaffingReport();
      if (state.activeAdminTab === "rotation" && !state.rotationReport) loadRotationReport();
      persistAppState("Admin tab switched");
    });
  });
}

function initializeControls() {
  dom["date-input"].value = state.currentDate;
  dom["schedule-status"].value = state.scheduleStatus;
  // Default to the fiscal year people are picking for. D7FR names a fiscal
  // year by its ending calendar year: FY2027 is 2026-10-01 through 2027-09-30.
  if (dom["mandatory-fy"] && !dom["mandatory-fy"].value) {
    dom["mandatory-fy"].value = String(planningFiscalYear());
  }
  dom["employee-search"].value = state.employeeFilter.search;
  dom["roster-shift-filter"].value = state.employeeFilter.shift;
  dom["employee-status-filter"].value = state.employeeFilter.status;
  dom["roster-sort"].value = state.employeeFilter.sort;
  // Callback moved to the Tools drawer; a saved admin tab of "callback" would leave
  // the admin panel with no pane showing.
  if (state.activeAdminTab === "callback") state.activeAdminTab = "employees";
  // Restore active tab
  dom.tabButtons.forEach((b) => b.classList.toggle("is-active", b.dataset.tab === state.activeAdminTab));
  dom.tabPanes.forEach((pane) => pane.classList.toggle("hidden", pane.dataset.tabId !== state.activeAdminTab));
  syncAdminGridWidth();
  renderSurfaceState();
}

// Accountability is a wide report table; the Employee Editor beside it has
// nothing to edit there, so that tab gets the full width.
function syncAdminGridWidth() {
  document.querySelector(".admin-grid")?.classList.toggle("is-wide", ["accountability", "rotation"].includes(state.activeAdminTab));
}

function seedEmployees() {
  const shiftAssignments = ["A", "B", "C"];
  const pins = ["1111", "2222", "3333", "4444", "5555", "6666"];
  const titles = employeeTitleOptions;

  for (let i = 0; i < 60; i += 1) {
    const first = firstNames[i % firstNames.length];
    const last = lastNames[(i * 3) % lastNames.length];
    const shift = shiftAssignments[i % shiftAssignments.length];
    const primaryCert = employeeRoles[i % employeeRoles.length];
    const secondaryCert = employeeRoles[(i + 1) % employeeRoles.length];
    const isSupervisor = primaryCert === "officer" || i % 14 === 0;

    state.employees.push({
      id: `EMP-${String(i + 1).padStart(3, "0")}`,
      name: `${first} ${last}`,
      shift,
      title: titles[i % titles.length],
      certs: Array.from(new Set([primaryCert, secondaryCert, "emt"])),
      pin: isSupervisor ? "9000" : pins[i % pins.length],
      email: `${first.toLowerCase()}.${last.toLowerCase()}@d7fr.org`,
      isSupervisor,
      status: "active",
    });
  }
}

function seedAssignments(preserveExisting = false) {
  // DEMO SCAFFOLDING ONLY. This invents 180 days of staffing by picking whoever
  // is on the matching platoon — it does NOT check seat capabilities. Running it
  // against the live department would fabricate assignments that look real and
  // then get persisted to Railway on the next save. Hard-off whenever the
  // Django API is the backend.
  if (usesSchedulerApi()) return;
  const existingAssignments = preserveExisting ? state.assignments || {} : {};
  state.assignments = existingAssignments;
  // Seed 180 days of assignments
  for (let offset = 0; offset < 180; offset += 1) {
    const date = addDays(baseDate, offset);
    const shift = getShiftForDate(date);
    const dayUnits = state.assignments[date] || {};

    visibleUnitsAll().forEach((unit, index) => {
      if (preserveExisting && Array.isArray(dayUnits[unit.id])) {
        return;
      }
      const eligible = state.employees.filter((employee) => employee.shift === shift);
      const assigned = [];
      const targetCount = unit.minStaff + ((index + offset) % 4 === 0 ? -1 : 0);

      eligible.forEach((employee) => {
        if (assigned.length >= Math.max(1, targetCount)) {
          return;
        }
        // In seed, avoid assigning the same employee to two units on the same day
        const alreadyAssigned = Object.values(dayUnits).flat().find((person) => person.id === employee.id);
        if (!alreadyAssigned) {
          assigned.push(employee);
        }
      });

      dayUnits[unit.id] = unitRunsOn(unit, date) ? assigned : [];
    });

    state.assignments[date] = dayUnits;
  }
}

function seedWorkflowData() {
  state.trades = [
    {
      id: "TR-1001",
      status: "pending",
      employeeId: "EMP-001",
      partnerId: "EMP-004",
      date: addDays(todayIso(), 4),
      notes: "Family event coverage request",
      type: "trade",
      createdBy: "Alex Adams",
    },
    {
      id: "TR-1002",
      status: "approved",
      employeeId: "EMP-008",
      partnerId: "EMP-011",
      date: addDays(todayIso(), 8),
      notes: "Mutual swap completed",
      type: "trade",
      createdBy: "Skyler Norris",
    },
  ];

  state.overtimePosts = [
    {
      id: "OT-2001",
      status: "open",
      unitId: "M2",
      date: addDays(todayIso(), 2),
      qualification: "paramedic",
      reportTime: "07:30",
      applicants: ["EMP-019", "EMP-032"],
    },
    {
      id: "OT-2002",
      status: "approved",
      unitId: "L1",
      date: addDays(todayIso(), 7),
      qualification: "engineer",
      reportTime: "07:30",
      approvedEmployeeId: "EMP-017",
      applicants: ["EMP-017"],
    },
  ];

  state.notifications = [
    createNotification("Email digest queued for on-duty personnel.", "email", "system"),
  ];

  state.auditLog = [
    createAuditEntry("Initial dataset loaded.", "System"),
    createAuditEntry("Schedule generated 180 days ahead.", "System"),
  ];
}

async function hydrateAppState() {
  // The Django API requires a signed-in user's token, so its data can only be
  // loaded AFTER sign-in (see loadRemoteStateAfterAuth, called from the MSAL
  // flow). At startup in API mode we therefore start from an EMPTY state and
  // show a sign-in prompt -- we deliberately do NOT load stale browser data
  // (which could later be saved over the server) and never write at startup.
  if (usesSchedulerApi()) {
    seedDefaultState();
    state.persistence.backend = "api";
    state.persistence.hasRemote = true;
    setPersistenceStatus("Sign in to load the schedule", "warning");
    return;
  }

  // --- Supabase mode (unchanged: anon key lets us load at startup) ---
  const remoteConfigured = hasRemotePersistence();
  let loaded = false;

  if (remoteConfigured) {
    state.persistence.backend = "supabase";
    state.persistence.hasRemote = true;
    try {
      const remoteState = await loadRemoteState();
      if (remoteState) {
        applyPersistedState(remoteState);
        loaded = true;
        setPersistenceStatus(`Connected to ${remoteLabel()}`, "ok");
      } else {
        seedDefaultState();
        await persistAppState("Initial remote seed");
        loaded = true;
        setPersistenceStatus(`${remoteLabel()} seeded with starter data`, "ok");
      }
    } catch (error) {
      console.error("Remote load failed", error);
      setPersistenceStatus(`${remoteLabel()} unavailable, using browser fallback`, "warning");
    }
  }

  if (!loaded) {
    const local = loadLocalState();
    if (local) {
      applyPersistedState(local);
      loaded = true;
      state.persistence.backend = "local-storage";
      setPersistenceStatus("Using saved browser data", "warning");
    }
  }

  if (!loaded) {
    seedDefaultState();
    saveLocalState();
    state.persistence.backend = remoteConfigured ? "supabase-fallback" : "local-storage";
    setPersistenceStatus(remoteConfigured ? "Using browser fallback data" : "Using browser-only data", "warning");
  }
}

// Load the real schedule from the Django API once we have an authenticated
// account. Called right BEFORE setAuthFromToken so the identity sync runs
// against the real roster. Safe: on failure it leaves state as-is and never
// writes, so it can't overwrite the server with empty data.
async function loadRemoteStateAfterAuth() {
  if (!usesSchedulerApi()) return true;
  let loaded = false;
  // In API mode the app starts EMPTY and fetches after sign-in. Without this
  // flag the board renders blank for a beat, which reads as "the schedule got
  // wiped" rather than "still loading".
  state.isLoadingRemote = true;
  render();
  try {
    const remoteState = await loadRemoteState();   // carries the bearer token now
    if (remoteState) {
      applyPersistedState(remoteState);
      rememberServerBase();
      state.persistence.backend = "api";
      state.persistence.hasRemote = true;
      setPersistenceStatus("Connected to server", "ok");
      clearSchedulerSignInLost();
      loaded = true;
    }
    await loadCallbackSettings();
    await loadCallbackAvailability();
    // A refresh after sign-in (edits, callback accepts) re-reads the balance too. The
    // FIRST load happens in setAuthFromToken: on sign-in this function runs BEFORE
    // identity is set, so isAuthenticated is still false here.
    if (state.isAuthenticated) loadRotationBalance();
  } catch (error) {
    if (isSchedulerAuthError(error)) {
      // markSchedulerSignInLost already set the status and the sign-in prompt.
    } else {
      console.error("Post-sign-in load failed", error);
      setPersistenceStatus("Server unavailable — try refreshing", "warning");
      if (!state.isAuthenticated) {
        setAuthMessage("You're still signed in, but the server did not send the schedule. Refresh the page to try again.");
      }
    }
  } finally {
    state.isLoadingRemote = false;
  }
  return loaded;
}

function seedDefaultState() {
  state.employees = [];
  state.units = [];
  state.trades = [];
  state.overtimePosts = [];
  state.notifications = [];
  state.auditLog = [];
  state.importPreview = null;
  state.unitImportPreview = null;
  state.activeSurface = "schedule";
  state.activeAdminTab = "employees";
  state.employeeFilter = { search: "", shift: "all", status: "active", sort: "name" };
  state.selectedEmployeeId = null;
  state.employeeDraft = null;
  state.assignments = {};
}

function defaultUnits() {
  return [
    { id: "E1",  name: "Engine 1",    type: "Engine",  minStaff: 4, requiredCerts: ["paramedic"], shift: "A", visible: true  },
    { id: "E2",  name: "Engine 2",    type: "Engine",  minStaff: 4, requiredCerts: ["paramedic"], shift: "B", visible: true  },
    { id: "E3",  name: "Engine 3",    type: "Engine",  minStaff: 4, requiredCerts: ["paramedic"], shift: "C", visible: true  },
    { id: "L1",  name: "Ladder 1",    type: "Ladder",  minStaff: 4, requiredCerts: ["paramedic"], shift: "A", visible: true  },
    { id: "L2",  name: "Ladder 2",    type: "Ladder",  minStaff: 4, requiredCerts: ["paramedic"], shift: "B", visible: true  },
    { id: "M1",  name: "Medic 1",     type: "Medic",   minStaff: 2, requiredCerts: ["paramedic"], shift: "A", visible: true  },
    { id: "M2",  name: "Medic 2",     type: "Medic",   minStaff: 2, requiredCerts: ["paramedic"], shift: "B", visible: true  },
    { id: "M3",  name: "Medic 3",     type: "Medic",   minStaff: 2, requiredCerts: ["paramedic"], shift: "C", visible: true  },
    { id: "BC1", name: "Battalion 1", type: "Batt",    minStaff: 2, requiredCerts: ["officer"],   shift: "A", visible: true  },
    { id: "BC2", name: "Battalion 2", type: "Batt",    minStaff: 2, requiredCerts: ["officer"],   shift: "B", visible: true  },
    { id: "T1",  name: "Tender 1",    type: "Tender",  minStaff: 2, requiredCerts: ["emt"],       shift: "C", visible: true  },
    { id: "R1",  name: "Rescue 1",    type: "Rescue",  minStaff: 3, requiredCerts: ["paramedic"], shift: "A", visible: true  },
    { id: "HM1", name: "Hazmat 1",    type: "Rescue",  minStaff: 3, requiredCerts: ["engineer"],  shift: "B", visible: true  },
    { id: "SV1", name: "Safety 1",    type: "MOF",     minStaff: 2, requiredCerts: ["officer"],   shift: "C", visible: true  },
    { id: "U14", name: "Utility 14",  type: "MOF",     minStaff: 2, requiredCerts: ["emt"],       shift: "C", visible: false },
    { id: "U15", name: "Utility 15",  type: "MOF",     minStaff: 2, requiredCerts: ["emt"],       shift: "A", visible: false },
    { id: "R2",  name: "Rescue 2",    type: "Rescue",  minStaff: 3, requiredCerts: ["paramedic"], shift: "B", visible: false },
    { id: "M4",  name: "Medic 4",     type: "Medic",   minStaff: 2, requiredCerts: ["paramedic"], shift: "C", visible: false },
    { id: "B1",  name: "Brush 1",     type: "Brush",   minStaff: 2, requiredCerts: ["emt"],       shift: "A", visible: false },
    { id: "B2",  name: "Brush 2",     type: "Brush",   minStaff: 2, requiredCerts: ["emt"],       shift: "B", visible: false },
    { id: "L3",  name: "Ladder 3",    type: "Ladder",  minStaff: 4, requiredCerts: ["paramedic"], shift: "C", visible: false },
    { id: "E4",  name: "Engine 4",    type: "Engine",  minStaff: 4, requiredCerts: ["paramedic"], shift: "A", visible: false },
  ];
}

/** Maps CSV / legacy lowercase types and persisted data to canonical `unitTypes` values. */
function normalizeUnitType(rawType, unitId = "") {
  const raw = String(rawType || "").trim();
  const id = String(unitId || "");
  if (!raw) return null;
  if (unitTypes.includes(raw)) return raw;
  const caseMatch = unitTypes.find((t) => t.toLowerCase() === raw.toLowerCase());
  if (caseMatch) return caseMatch;
  const lower = raw.toLowerCase();
  if (lower === "engine") return "Engine";
  if (lower === "ladder") return "Ladder";
  if (lower === "ambulance") return "Medic";
  if (lower === "supervisor") return /^SV/i.test(id) ? "MOF" : "Batt";
  if (lower === "specialty") {
    if (/^T\d/i.test(id)) return "Tender";
    return "Rescue";
  }
  if (lower === "reserve") {
    if (/^B\d/i.test(id)) return "Brush";
    if (/^M\d/i.test(id)) return "Medic";
    if (/^E\d/i.test(id)) return "Engine";
    if (/^L\d/i.test(id)) return "Ladder";
    if (/^R\d/i.test(id)) return "Rescue";
    if (/^U\d/i.test(id)) return "MOF";
    return "Engine";
  }
  return null;
}

function migratePersistedUnitTypes(units) {
  if (!Array.isArray(units)) return;
  units.forEach((unit) => {
    if (!unit || typeof unit !== "object") return;
    const next = normalizeUnitType(unit.type, unit.id);
    unit.type = next || "Engine";
  });
}

// ─── Render ──────────────────────────────────────────────────────────────────

function render() {
  syncMandatoryBackfillFeature();
  renderStudentRidersToggle();
  dom["date-input"].value = state.currentDate;
  dom["schedule-status"].value = state.scheduleStatus;
  // Default to the fiscal year people are picking for: after Oct 1 that's the
  // current one, before it that's the one about to start.
  if (dom["mandatory-fy"] && !dom["mandatory-fy"].value) {
    dom["mandatory-fy"].value = String(planningFiscalYear());
  }
  dom.viewButtons.forEach((button) => button.classList.toggle("is-active", button.dataset.view === state.currentView));
  // Lets CSS show the Day-only controls (Show options) only on the Day view.
  document.body.dataset.view = state.currentView;
  renderSurfaceState();
  renderSummary();
  renderAlerts();
  renderSchedule();
  renderUnitControls();
  renderNotifications();
  renderApprovalQueue();
  renderAuditLog();
  renderImportPreview();
  renderUnitImportPreview();
  renderRosterImportPreview();
  renderEmployeeRoster();
  renderEmployeeEditor();
  renderPermissionStates();
  renderPersistenceStatus();
  renderSaveIndicator();
  renderReservePanel();
  renderCoveragePanel();
  renderTradeBoard();
  renderPersonalPanel();
  renderMyCallbackPanel();
  if (mandatoryBackfillEnabled()) {
    renderMandatoryImportPreview();
    renderMandatorySummary();
  }
  renderDrawerBadge();
  renderTemplateEditor();   // binds its own seat events
  renderCallbackSettings();
}

function callbackSettingsUrl() {
  return `${window.APP_CONFIG.schedulerApiUrl.replace(/\/$/, "")}/api/scheduler/callback-settings/`;
}

function callbackAvailabilityUrl() {
  return `${window.APP_CONFIG.schedulerApiUrl.replace(/\/$/, "")}/api/scheduler/callback/availability/`;
}

function callbackApiUrl(path) {
  return `${window.APP_CONFIG.schedulerApiUrl.replace(/\/$/, "")}/api/scheduler/callback/${path}`;
}

function manualTradesApiUrl() {
  return `${window.APP_CONFIG.schedulerApiUrl.replace(/\/$/, "")}/api/scheduler/manual-trades/`;
}

// Trades owned by the server's targeted endpoints (never saved through /state/).
// "direct" = sent to one named coworker; "board" = posted to the open board.
function isServerTrade(trade) {
  return trade?.type === "direct" || trade?.type === "board";
}

function boardTradesApiUrl() {
  return `${window.APP_CONFIG.schedulerApiUrl.replace(/\/$/, "")}/api/scheduler/board-trades/`;
}

function directTradesApiUrl(path = "") {
  return `${window.APP_CONFIG.schedulerApiUrl.replace(/\/$/, "")}/api/scheduler/direct-trades/${path}`;
}

function overtimeSignupApiUrl() {
  return `${window.APP_CONFIG.schedulerApiUrl.replace(/\/$/, "")}/api/scheduler/overtime/signup/`;
}

async function refreshTargetedSchedulerState() {
  const remoteState = await loadRemoteState();
  applyPersistedState(remoteState);
  rememberServerBase();
  state.persistence.backend = "api";
  state.persistence.lastSavedAt = new Date().toISOString();
  saveLocalState();
  render();
}

function seatRadiosApiUrl() {
  return `${window.APP_CONFIG.schedulerApiUrl.replace(/\/$/, "")}/api/scheduler/seat-radios/`;
}

function radioForSeat(date, unitId, seatRole) {
  return (state.seatRadioAssignments || []).find((row) =>
    row.date === date && row.unitId === unitId && row.seatRole === seatRole)?.radio || "";
}

async function saveSeatRadio(date, unitId, seatRole, radio) {
  const response = await fetch(seatRadiosApiUrl(), {
    method: "PUT", headers: await schedulerApiHeaders(),
    body: JSON.stringify({ date, unitId, seatRole, radio }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.detail || "Could not save the radio assignment.");
  const rows = state.seatRadioAssignments || [];
  state.seatRadioAssignments = radio
    ? [...rows.filter((row) => !(row.date === date && row.unitId === unitId && row.seatRole === seatRole)),
       { date, unitId, seatRole, radio }]
    : rows.filter((row) => !(row.date === date && row.unitId === unitId && row.seatRole === seatRole));
  if (Number.isInteger(data.stateVersion)) state.stateVersion = data.stateVersion;
}

function studentRidersApiUrl(path = "") {
  return `${window.APP_CONFIG.schedulerApiUrl.replace(/\/$/, "")}/api/scheduler/student-riders/${path}`;
}

function staffingSnapshotApiUrl(path) {
  return `${window.APP_CONFIG.schedulerApiUrl.replace(/\/$/, "")}/api/scheduler/staffing-snapshots/${path}`;
}

async function captureStaffingSnapshots(dates, captureKind = "published") {
  if (!usesSchedulerApi()) return;
  const response = await fetch(staffingSnapshotApiUrl("capture/"), {
    method: "POST",
    headers: await schedulerApiHeaders(),
    body: JSON.stringify({ dates, captureKind }),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.detail || "The staffing snapshot could not be captured.");
  return data;
}

async function capturePublishedSnapshots(dates) {
  try {
    await captureStaffingSnapshots(dates, "published");
  } catch (_) {
    throw new Error("The published schedule was saved, but its history snapshot could not be captured.");
  }
}

function selectedSnapshotDates(start, end) {
  if (!start || !end || start > end) return [];
  const dates = [];
  for (let cursor = start; cursor <= end && dates.length <= 31; cursor = addDays(cursor, 1)) {
    dates.push(cursor);
  }
  return dates.length <= 31 ? dates : [];
}

async function captureSelectedStaffingSnapshots() {
  if (!usesSchedulerApi() || state.currentRole !== "supervisor") return;
  const start = dom["snapshot-report-start"]?.value || todayIso();
  const end = dom["snapshot-report-end"]?.value || start;
  const captureKind = dom["snapshot-report-kind"]?.value || "nightly";
  const dates = selectedSnapshotDates(start, end);
  if (!dates.length) {
    showToast("Choose an ordered date range of up to 31 days to capture.", "error");
    return;
  }
  const button = dom["capture-snapshot-btn"];
  if (button) button.disabled = true;
  try {
    const result = await captureStaffingSnapshots(dates, captureKind);
    const label = captureKind.replace("_", " ");
    showToast(`${result.created} ${label} snapshot${result.created === 1 ? "" : "s"} captured; ${result.existing} already existed.`, "success");
    await loadStaffingReport();
  } catch (error) {
    showToast(error.message || "Could not capture the current schedule.", "error");
  } finally {
    if (button) button.disabled = false;
  }
}

const ACCOUNTABILITY_REASON_LABELS = {
  unspecified: "Unspecified OT",
  sick: "Sick-call coverage",
  minimum_staffing: "Minimum staffing",
  severe_weather: "Severe weather",
  activation: "Operational activation",
  training: "Training",
  deployment: "Deployment backfill",
  special_event: "Special-event backfill",
  holdover: "Holdover / extended duty",
  unclassified_legacy: "Legacy unclassified OT",
};

function formatAccountabilityDay(iso) {
  return new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" })
    .format(new Date(`${iso}T12:00:00Z`));
}

function formatHours(value) {
  const n = Number(value || 0);
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

// Quick ranges for the Accountability filters. Shift days, so "today" is the
// operational day from todayIso(), never the raw calendar date.
function accountabilityPresetRange(preset, today = todayIso()) {
  if (preset === "last14") return { start: addDays(today, -13), end: today };
  if (preset === "month") return { start: startOfMonth(today), end: today };
  if (preset === "lastmonth") {
    const end = addDays(startOfMonth(today), -1);
    return { start: startOfMonth(end), end };
  }
  return null;
}

function applyAccountabilityPreset(preset) {
  const range = accountabilityPresetRange(preset);
  if (!range) return;
  if (dom["snapshot-report-start"]) dom["snapshot-report-start"].value = range.start;
  if (dom["snapshot-report-end"]) dom["snapshot-report-end"].value = range.end;
  loadStaffingReport();
}

function accountabilityStatus(row) {
  if (row.minimumStaffingMet === false) return { key: "below", label: "Below minimum", badge: "badge-danger" };
  if (row.minimumStaffingMet === true) return { key: "met", label: "Met", badge: "acct-badge-ok" };
  return { key: "unrated", label: "Not rated", badge: "acct-badge-muted" };
}

function renderStaffingReport() {
  const message = dom["snapshot-report-message"];
  const summary = dom["snapshot-report-summary"];
  const list = dom["snapshot-report-list"];
  if (!message || !summary || !list) return;
  const report = state.staffingReport;
  if (!report) {
    message.textContent = usesSchedulerApi() ? "Choose a date range and load the report." : "Accountability reports require the scheduler server connection.";
    summary.innerHTML = "";
    list.innerHTML = "";
    return;
  }
  const totals = report.totals || {};
  const snapshots = report.snapshots || [];
  const below = Number(totals.unitsBelowMinimum || 0);
  const forced = Number(totals.forcedOvertimePosts || 0);
  const kindLabel = { shift_end: "Shift-ended", nightly: "Nightly", published: "Saved" }[report.captureKind] || report.captureKind;
  message.textContent = `${kindLabel} snapshots · ${formatAccountabilityDay(report.start)} through ${formatAccountabilityDay(report.end)}`;
  summary.innerHTML = `
    <div class="acct-stat"><span>Unit-days recorded</span><strong>${totals.unitSnapshots || 0}</strong></div>
    <div class="acct-stat${below ? " is-alert" : ""}"><span>Below minimum</span><strong>${below}</strong></div>
    <div class="acct-stat"><span>Overtime hours</span><strong>${formatHours(totals.overtimeHours)}</strong></div>
    <div class="acct-stat${forced ? " is-warn" : ""}"><span>Forced OT posts</span><strong>${forced}</strong></div>`;

  const reasons = Object.entries(totals.overtimeHoursByReason || {})
    .map(([reason, hours]) => [reason, Number(hours) || 0])
    .filter(([, hours]) => hours > 0)
    .sort((a, b) => b[1] - a[1]);
  const maxReason = reasons.length ? reasons[0][1] : 0;
  const causeHtml = reasons.length ? `
    <section class="acct-card acct-causes" aria-label="Overtime by cause">
      <h3>Overtime by cause</h3>
      <ul class="accountability-breakdown">${reasons.map(([reason, hours]) => `
        <li><span class="acct-cause-name">${escapeHtml(ACCOUNTABILITY_REASON_LABELS[reason] || reason)}</span>
          <span class="acct-bar" aria-hidden="true"><span style="width:${Math.max(4, Math.round((hours / maxReason) * 100))}%"></span></span>
          <span class="acct-cause-hours">${formatHours(hours)} h</span></li>`).join("")}
      </ul>
    </section>` : "";

  if (!snapshots.length) {
    list.innerHTML = `${causeHtml}<div class="acct-empty"><strong>No captured records in this range.</strong><p class="helper-text">Try another capture point, or record the schedule now from the section below.</p></div>`;
    return;
  }
  const exceptionsOnly = Boolean(state.accountabilityExceptionsOnly);
  const isException = (row) => row.minimumStaffingMet === false || Number(row.overtimeHours || 0) > 0 || Number(row.forcedOvertimePosts || 0) > 0;
  const shown = exceptionsOnly ? snapshots.filter(isException) : snapshots;
  const byDay = new Map();
  shown.forEach((row) => {
    if (!byDay.has(row.shiftDate)) byDay.set(row.shiftDate, []);
    byDay.get(row.shiftDate).push(row);
  });
  const body = [...byDay.entries()].map(([day, rows]) => {
    const dayBelow = rows.filter((row) => row.minimumStaffingMet === false).length;
    const dayOt = rows.reduce((sum, row) => sum + Number(row.overtimeHours || 0), 0);
    return `<tbody>
      <tr class="acct-day"><th colspan="5" scope="rowgroup">${escapeHtml(formatAccountabilityDay(day))}
        <span>${dayBelow ? `${dayBelow} below minimum · ` : ""}${formatHours(dayOt)} OT h</span></th></tr>
      ${rows.map((row) => {
        const st = accountabilityStatus(row);
        const staffed = row.requiredStaff == null ? `${row.staffedCount}` : `${row.staffedCount}/${row.requiredStaff}`;
        return `<tr class="acct-row is-${st.key}">
          <td data-label="Unit"><strong>${escapeHtml(row.unitName)}</strong></td>
          <td data-label="Staffed" class="num">${staffed}</td>
          <td data-label="OT hours" class="num${Number(row.overtimeHours || 0) ? "" : " is-empty"}">${Number(row.overtimeHours || 0) ? formatHours(row.overtimeHours) : "—"}</td>
          <td data-label="Forced" class="num${Number(row.forcedOvertimePosts || 0) ? "" : " is-empty"}">${Number(row.forcedOvertimePosts || 0) || "—"}</td>
          <td data-label="Status"><span class="badge ${st.badge}">${st.label}</span></td>
        </tr>`;
      }).join("")}
    </tbody>`;
  }).join("");
  const exceptionCount = snapshots.filter(isException).length;
  list.innerHTML = `${causeHtml}
    <section class="acct-card" aria-label="Unit-days">
      <div class="acct-table-head">
        <h3>Unit-days</h3>
        <label class="acct-toggle"><input type="checkbox" id="acct-exceptions-only"${exceptionsOnly ? " checked" : ""} />
          Only below minimum or overtime (${exceptionCount})</label>
      </div>
      ${shown.length ? `<div class="acct-table-wrap"><table class="acct-table">
        <thead><tr><th scope="col">Unit</th><th scope="col" class="num">Staffed</th><th scope="col" class="num">OT hours</th><th scope="col" class="num">Forced</th><th scope="col">Minimum</th></tr></thead>
        ${body}
      </table></div>` : `<p class="helper-text">Every unit met minimum staffing with no overtime in this range.</p>`}
    </section>`;
  document.getElementById("acct-exceptions-only")?.addEventListener("change", (event) => {
    state.accountabilityExceptionsOnly = event.target.checked;
    renderStaffingReport();
  });
}

function accountabilityRange() {
  const start = dom["snapshot-report-start"]?.value || "";
  const end = dom["snapshot-report-end"]?.value || "";
  if (!start || !end || start > end) return null;
  if (diffDays(start, end) > 366) return null;
  return { start, end };
}

function payrollExportUrl(params) {
  return `${window.APP_CONFIG.schedulerApiUrl.replace(/\/$/, "")}/api/scheduler/payroll/export/?${new URLSearchParams(params)}`;
}

async function exportAccountabilityReport(fileType) {
  if (!usesSchedulerApi()) {
    showToast("Exports need the server connection.", "error");
    return;
  }
  const range = accountabilityRange();
  if (!range) {
    showToast("Choose a From date on or before the Through date, up to a year apart.", "error");
    return;
  }
  const report = document.getElementById("acct-export-report")?.value || "summary";
  const captureKind = dom["snapshot-report-kind"]?.value || "shift_end";
  const buttons = [...document.querySelectorAll("[data-acct-export]")];
  const clicked = buttons.find((b) => b.dataset.acctExport === fileType);
  const original = clicked ? clicked.textContent : "";
  buttons.forEach((b) => { b.disabled = true; });
  if (clicked) clicked.textContent = "Preparing…";
  try {
    const response = await fetch(payrollExportUrl({ report, file: fileType, captureKind, ...range }), {
      headers: await schedulerApiHeaders(),
    });
    if (!response.ok) {
      let detail = "";
      try { detail = (await response.json()).detail || ""; } catch (_) { /* not JSON */ }
      throw new Error(detail || `Export failed with status ${response.status}`);
    }
    const blob = await response.blob();
    const names = { summary: "hours-summary", detail: "hours-detail", accountability: "staffing-accountability" };
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `d7fr-${names[report] || report}-${range.start}-to-${range.end}.${fileType}`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    showToast("Export downloaded.", "success");
  } catch (error) {
    console.error("Payroll export failed", error);
    showToast(error.message || "Export failed. Check the connection and try again.", "error");
  } finally {
    buttons.forEach((b) => { b.disabled = false; });
    if (clicked) clicked.textContent = original;
  }
}

async function loadStaffingReport() {
  if (!usesSchedulerApi() || state.currentRole !== "supervisor") return;
  if (dom["snapshot-report-start"] && !dom["snapshot-report-start"].value) {
    const range = accountabilityPresetRange("last14");
    dom["snapshot-report-start"].value = range.start;
    if (dom["snapshot-report-end"] && !dom["snapshot-report-end"].value) dom["snapshot-report-end"].value = range.end;
  }
  const start = dom["snapshot-report-start"]?.value || todayIso();
  const end = dom["snapshot-report-end"]?.value || todayIso();
  const captureKind = dom["snapshot-report-kind"]?.value || "shift_end";
  if (dom["snapshot-report-end"]) dom["snapshot-report-end"].value = end;
  const button = dom["load-snapshot-report-btn"];
  if (button) button.disabled = true;
  try {
    const query = new URLSearchParams({ start, end, captureKind });
    const response = await fetch(`${staffingSnapshotApiUrl("report/")}?${query}`, { headers: await schedulerApiHeaders() });
    const data = await response.json();
    if (!response.ok) throw new Error(data.detail || "Could not load the accountability report.");
    state.staffingReport = data;
  } catch (error) {
    state.staffingReport = null;
    showToast(error.message || "Could not load the accountability report.", "error");
  } finally {
    if (button) button.disabled = false;
  }
  renderStaffingReport();
}

// --------------------------------------------------------------------------- //
//  Paramedic rotation balance: medic-unit hours vs. every other unit
// --------------------------------------------------------------------------- //
// The server decides who is in the rotation (paramedics on A/B/C, not ranked
// officers), which units are "medic" (print category Medical) and counts worked
// hours across all stations. This side only displays it. Officers get everyone;
// anyone else gets only their own row.
const ROTATION_BANDS = {
  balanced: { label: "Balanced", cls: "badge-success" },
  drifting: { label: "Drifting", cls: "badge-warning" },
  out_of_balance: { label: "Out of balance", cls: "badge-danger" },
  no_hours: { label: "No hours yet", cls: "badge-soft" },
};

function rotationApiUrl(path = "") {
  return `${window.APP_CONFIG.schedulerApiUrl.replace(/\/$/, "")}/api/scheduler/rotation-balance/${path}`;
}

// Fiscal year is named by its END year and starts Oct 1: FY2027 = 2026-10-01..2027-09-30.
function fiscalYearFor(iso) {
  const [year, month] = String(iso).split("-").map(Number);
  return month >= 10 ? year + 1 : year;
}

function rotationSharePct(row) {
  return row && row.medicShare != null ? Math.round(row.medicShare * 100) : null;
}

function rotationRowFor(employeeId, data = state.rotationBalance) {
  return (data?.rows || []).find((row) => row.employeeId === employeeId) || null;
}

// Same bands as the server (scheduler/rotation_balance.py band_for).
function rotationBandFor(medic, other) {
  const total = medic + other;
  if (total <= 0) return "no_hours";
  const share = medic / total;
  if (share >= 0.4 && share <= 0.6) return "balanced";
  if (share >= 0.3 && share <= 0.7) return "drifting";
  return "out_of_balance";
}

// Matches the server: medic side = print category Medical (falling back to the
// unit type when the server sent no category).
function rotationIsMedicUnit(unit) {
  if (!unit) return false;
  if (unit.printCategory || unit.printCategoryEffective) return printCategoryOf(unit) === "medical";
  return unit.type === "Medic";
}

// Only the Station 115 medics (server's medicUnitCodes, default M115/M115B) are
// the medic side. Any other medic (M116 ...) is "skip": counted on neither side.
const ROTATION_DEFAULT_MEDIC_UNITS = ["M115", "M115B"];
function rotationUnitCode(value) {
  return String(value || "").replace(/\s+/g, "").toUpperCase();
}
function rotationSide(unit, data = state.rotationBalance) {
  if (!unit) return "skip";
  const codes = (data?.medicUnitCodes || ROTATION_DEFAULT_MEDIC_UNITS).map(rotationUnitCode);
  if (codes.includes(rotationUnitCode(unit.id)) || codes.includes(rotationUnitCode(unit.name))) return "medic";
  return rotationIsMedicUnit(unit) ? "skip" : "other";
}

// Hours on the BOARD from the server's scheduledFrom day through `date`, for one
// person. The server counts worked days before scheduledFrom; the board is the
// truth from there on, including moves not yet saved, so a look-ahead day's chip
// reflects where everyone is placed through that day.
function rotationBoardHours(employeeId, date, data = state.rotationBalance) {
  const out = { medic: 0, other: 0 };
  const from = data?.scheduledFrom;
  if (!from || !date || date < from) return out;
  const last = data.end && data.end < date ? data.end : date;
  for (let d = from, guard = 0; d <= last && guard < 400; d = addDays(d, 1), guard += 1) {
    const byUnit = state.assignments?.[d] || {};
    Object.entries(byUnit).forEach(([unitId, people]) => {
      const unit = unitById(unitId);
      if (!unit || isAdminUnit(unit) || isSpecialAssignment(unit)) return;
      (people || []).forEach((p) => {
        if (!p || p.id !== employeeId || p._off) return;
        const blk = blockOf(p, unitTourMinutes(unit));
        const hours = Math.max(0, blk.end - blk.start) / 60;
        const side = rotationSide(unit, data);
        if (side === "medic") out.medic += hours;
        else if (side === "other") out.other += hours;
      });
    });
  }
  return out;
}

// Worked hours (server) + board placements through `date`. Null if not in the rotation.
function rotationProjection(employeeId, date) {
  const row = rotationRowFor(employeeId);
  if (!row) return null;
  const board = rotationBoardHours(employeeId, date);
  const medic = row.medicHours + board.medic;
  const other = row.otherHours + board.other;
  const total = medic + other;
  return { medic, other, share: total ? medic / total : null, band: rotationBandFor(medic, other) };
}

// Small "Medic 64%" chip next to a paramedic's name on the Day view seat cards.
// Officers only. Counts worked shifts plus everything placed on the board through
// the day being viewed, so it follows moves and look-ahead days. Nothing for
// someone with no hours yet.
function rotationChipHtml(employeeId, date) {
  if (state.currentRole !== "supervisor" || state.rotationBalance?.scope !== "all") return "";
  const p = rotationProjection(employeeId, date || todayIso());
  if (!p) return "";
  const since = formatDate(state.rotationBalance.countedFrom || state.rotationBalance.start);
  if (p.share == null) {
    // In the rotation but no counted hours yet (e.g. only M116 time, which is not
    // counted): keep the chip on the name so nobody looks dropped from the list.
    const title = `No counted hours since ${since}. Only the counted medic units and other units count; time on other medics (such as M116) does not.`;
    return ` <span class="badge rotation-chip ${ROTATION_BANDS.no_hours.cls}" title="${escapeHtml(title)}">Medic –</span>`;
  }
  const pct = Math.round(p.share * 100);
  const band = ROTATION_BANDS[p.band] || ROTATION_BANDS.no_hours;
  const title = `Through ${formatDate(date || todayIso())}, counting since ${since}: ${p.medic.toFixed(0)}h on a medic, ${p.other.toFixed(0)}h on other units (${band.label.toLowerCase()})`;
  return ` <span class="badge rotation-chip ${band.cls}" title="${escapeHtml(title)}">Medic ${pct}%</span>`;
}

function rotationOptionSuffix(employeeId) {
  if (state.currentRole !== "supervisor" || state.rotationBalance?.scope !== "all") return "";
  const pct = rotationSharePct(rotationRowFor(employeeId));
  return pct == null ? "" : ` · Medic ${pct}%`;
}

async function fetchRotation(params) {
  const query = new URLSearchParams(params);
  const response = await fetch(`${rotationApiUrl()}?${query}`, { headers: await schedulerApiHeaders() });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.detail || "Could not load the rotation balance.");
  return data;
}

async function loadRotationBalance() {
  if (!usesSchedulerApi() || !state.isAuthenticated) return;
  try {
    state.rotationBalance = await fetchRotation({ fy: String(fiscalYearFor(todayIso())) });
    render();
  } catch (error) {
    // Quiet on purpose: this decorates the board; a failure must not nag every sign-in.
    console.warn("Rotation balance load failed", error);
    state.rotationBalance = null;
  }
}

function rotationReportParams() {
  const fy = dom["rotation-fy"]?.value || String(fiscalYearFor(todayIso()));
  const includeOvertime = dom["rotation-include-ot"] ? dom["rotation-include-ot"].checked : true;
  return { fy, includeOvertime: includeOvertime ? "1" : "0" };
}

function populateRotationFiscalYears() {
  const select = dom["rotation-fy"];
  if (!select || select.options.length) return;
  const current = fiscalYearFor(todayIso());
  select.innerHTML = [current, current - 1, current - 2]
    .map((fy) => `<option value="${fy}">FY${fy} (Oct ${fy - 1} – Sep ${fy})</option>`).join("");
}

async function loadRotationReport() {
  if (!usesSchedulerApi() || state.currentRole !== "supervisor") return;
  populateRotationFiscalYears();
  const button = dom["load-rotation-btn"];
  if (button) button.disabled = true;
  try {
    state.rotationReport = await fetchRotation(rotationReportParams());
    state.rotationDetail = null;
  } catch (error) {
    state.rotationReport = null;
    showToast(error.message, "error");
  } finally {
    if (button) button.disabled = false;
  }
  renderRotationReport();
}

function rotationBarHtml(row) {
  const counted = row.medicHours + row.otherHours;
  const scheduled = row.scheduledMedicHours + row.scheduledOtherHours;
  const total = counted + scheduled;
  if (!total) return '<div class="rotation-bar is-empty" aria-hidden="true"></div>';
  const seg = (hours, cls) => (hours > 0 ? `<span class="${cls}" style="width:${(hours / total) * 100}%"></span>` : "");
  return `<div class="rotation-bar" aria-hidden="true">${seg(row.medicHours, "is-medic")}${seg(row.scheduledMedicHours, "is-medic is-scheduled")}${seg(row.otherHours, "is-other")}${seg(row.scheduledOtherHours, "is-other is-scheduled")}<i class="rotation-mid"></i></div>`;
}

function rotationDate(iso) {
  return iso ? formatDate(iso) : "—";
}

function renderRotationReport() {
  const message = dom["rotation-message"];
  const list = dom["rotation-list"];
  if (!message || !list) return;
  const report = state.rotationReport;
  if (!report) {
    message.textContent = usesSchedulerApi()
      ? "Choose a fiscal year to see each paramedic's medic vs. other unit hours."
      : "The rotation report needs the scheduler server connection.";
    list.innerHTML = "";
    renderRotationDetail();
    return;
  }
  const platoon = state.rotationPlatoon || "all";
  const rows = (report.rows || []).filter((row) => platoon === "all" || row.shift === platoon);
  message.textContent = `Worked hours ${formatDate(report.countedFrom || report.start)} through ${formatDate(report.end)}, all stations${report.includeOvertime ? ", overtime included" : ", regular time only"}. Paramedics on A/B/C; ranked officers are left out. Target is about 50% medic.`;
  const body = rows.map((row) => {
    const band = ROTATION_BANDS[row.band] || ROTATION_BANDS.no_hours;
    const pct = rotationSharePct(row);
    const scheduled = row.scheduledMedicHours + row.scheduledOtherHours;
    return `<tr>
      <th scope="row"><button type="button" class="link-button" data-rotation-detail="${escapeHtml(row.employeeId)}">${escapeHtml(row.name)}</button></th>
      <td>${escapeHtml(row.shift || "—")}</td>
      <td class="num">${row.medicHours.toFixed(1)}</td>
      <td class="num">${row.otherHours.toFixed(1)}</td>
      <td class="num"><strong>${pct == null ? "—" : `${pct}%`}</strong>${rotationBarHtml(row)}</td>
      <td><span class="badge ${band.cls}">${band.label}</span></td>
      <td>${rotationDate(row.lastMedicDate)}</td>
      <td>${rotationDate(row.lastOtherDate)}</td>
      <td class="num">${scheduled ? `${row.scheduledMedicHours.toFixed(0)} / ${row.scheduledOtherHours.toFixed(0)}` : "—"}</td>
    </tr>`;
  }).join("");
  const units = `<p class="helper-text">Counted as medic: ${escapeHtml((report.medicUnits || []).join(", ") || "none in range")}. Counted as other: ${escapeHtml((report.otherUnits || []).join(", ") || "none in range")}. Change a unit's side with its print category in Manage → Units.</p>`;
  list.innerHTML = rows.length
    ? `<div class="rotation-table-wrap"><table class="rotation-table">
        <thead><tr><th scope="col">Paramedic</th><th scope="col">Shift</th><th scope="col" class="num">Medic hrs</th><th scope="col" class="num">Other hrs</th><th scope="col" class="num">Medic share</th><th scope="col">Balance</th><th scope="col">Last on a medic</th><th scope="col">Last off a medic</th><th scope="col" class="num">Scheduled medic / other</th></tr></thead>
        <tbody>${body}</tbody></table></div>${units}`
    : '<p class="helper-text">No paramedics match this filter.</p>';
  list.querySelectorAll("[data-rotation-detail]").forEach((btn) => {
    btn.addEventListener("click", () => loadRotationDetail(btn.dataset.rotationDetail));
  });
  renderRotationDetail();
}

async function loadRotationDetail(employeeId) {
  try {
    const data = await fetchRotation({ ...rotationReportParams(), employee: employeeId });
    state.rotationDetail = data.detail || null;
  } catch (error) {
    state.rotationDetail = null;
    showToast(error.message, "error");
  }
  renderRotationDetail();
}

function renderRotationDetail() {
  const el = dom["rotation-detail"];
  if (!el) return;
  const detail = state.rotationDetail;
  if (!detail) { el.innerHTML = ""; return; }
  const rows = (detail.shifts || []).map((shift) => `<tr>
      <td>${formatDate(shift.date)}</td><td>${escapeHtml(shift.unit)}</td>
      <td>${shift.side === "medic" ? "Medic" : "Other"}</td><td>${escapeHtml(shift.seat || "—")}</td>
      <td class="num">${Number(shift.hours).toFixed(1)}</td><td>${shift.overtime ? "Overtime" : "Regular"}</td></tr>`).join("");
  el.innerHTML = `<article class="queue-item"><div class="unit-card-header"><strong>${escapeHtml(detail.name)}: shifts counted</strong>
      <button type="button" class="button button-secondary" id="close-rotation-detail">Close</button></div>
    ${rows ? `<div class="rotation-table-wrap"><table class="rotation-table"><thead><tr><th scope="col">Date</th><th scope="col">Unit</th><th scope="col">Side</th><th scope="col">Seat</th><th scope="col" class="num">Hours</th><th scope="col">Type</th></tr></thead><tbody>${rows}</tbody></table></div>` : '<p class="helper-text">No shifts in this range.</p>'}</article>`;
  el.querySelector("#close-rotation-detail")?.addEventListener("click", () => {
    state.rotationDetail = null;
    renderRotationDetail();
  });
}

async function exportRotationCsv() {
  if (!usesSchedulerApi()) return showToast("The rotation export needs the server connection.", "error");
  const btn = dom["export-rotation-btn"];
  const params = rotationReportParams();
  try {
    if (btn) btn.disabled = true;
    const response = await fetch(`${rotationApiUrl("export.csv")}?${new URLSearchParams(params)}`, { headers: await schedulerApiHeaders() });
    if (!response.ok) throw new Error(`Export failed with status ${response.status}`);
    const blob = await response.blob();
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `rotation-balance-FY${params.fy}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(link.href);
  } catch (error) {
    showToast(error.message || "Rotation export failed.", "error");
  } finally {
    if (btn) btn.disabled = false;
  }
}

// A paramedic's own numbers on their home panel. Empty for anyone not in the rotation.
function renderRotationSelf() {
  const data = state.rotationBalance;
  const row = rotationRowFor(state.currentUserId, data);
  if (!row) return "";
  const band = ROTATION_BANDS[row.band] || ROTATION_BANDS.no_hours;
  const pct = rotationSharePct(row);
  return `<div class="personal-section rotation-self">
      <h3>Your medic balance · FY${fiscalYearFor(data.start)}</h3>
      <div class="personal-row"><span><strong>${pct == null ? "—" : `${pct}% medic`}</strong> · ${row.medicHours.toFixed(0)}h medic, ${row.otherHours.toFixed(0)}h other units</span>
        <span class="badge ${band.cls}">${band.label}</span></div>
      ${rotationBarHtml(row)}
      <p class="helper-text">Worked hours since ${formatDate(data.countedFrom || data.start)} across all stations, overtime included. The goal is about half on a medic.</p>
    </div>`;
}

async function loadCallbackSettings() {
  if (!usesSchedulerApi()) return;
  try {
    const response = await fetch(callbackSettingsUrl(), { headers: await schedulerApiHeaders() });
    if (!response.ok) throw new Error(`Callback settings load failed with status ${response.status}`);
    const data = await response.json();
    state.callbackSettings = { ...state.callbackSettings, ...data };
  } catch (error) {
    console.warn("Callback settings unavailable", error);
  }
}

async function loadCallbackAvailability() {
  if (!usesSchedulerApi()) return;
  try {
    const response = await fetch(callbackAvailabilityUrl(), { headers: await schedulerApiHeaders() });
    if (!response.ok) throw new Error(`Availability load failed with status ${response.status}`);
    const data = await response.json();
    state.callbackAvailability = Array.isArray(data.availability) ? data.availability : [];
  } catch (error) {
    console.warn("Availability unavailable", error);
  }
}

async function loadCallbackHistory() {
  if (!usesSchedulerApi() || state.currentRole !== "supervisor") return;
  try {
    const response = await fetch(callbackApiUrl("history/"), { headers: await schedulerApiHeaders() });
    if (!response.ok) throw new Error(`Callback history load failed with status ${response.status}`);
    const data = await response.json();
    state.callbackHistory = Array.isArray(data.history) ? data.history : [];
  renderCallbackSettings();
  renderStaffingReport();
  } catch (error) {
    console.warn("Callback history unavailable", error);
  }
}

function renderCallbackSettings() {
  const select = dom["callback-horizon-days"];
  const button = dom["save-callback-settings-btn"];
  const message = dom["callback-settings-message"];
  if (!select || !button || !message) return;
  select.value = String(state.callbackSettings.horizonDays || 21);
  const available = usesSchedulerApi();
  select.disabled = !available;
  button.disabled = !available;
  message.textContent = available
    ? "Members will be able to enter availability through the selected window once callback sign-up launches."
    : "Callback settings require the scheduler server connection.";
  const defaultDate = todayIso();
  if (!dom["callback-candidate-start-date"].value) dom["callback-candidate-start-date"].value = defaultDate;
  if (!dom["callback-candidate-end-date"].value) dom["callback-candidate-end-date"].value = defaultDate;
  dom["callback-specific-time-fields"].classList.toggle("hidden", !state.callbackSpecificTime);
  dom["callback-specific-time-toggle"].textContent = state.callbackSpecificTime ? "Use full shift day" : "Use specific hours";
  const posts = (state.overtimePosts || []).filter((post) => ["open", "requested"].includes(post.status));
  dom["callback-overtime-post"].innerHTML = `<option value="">Record only</option>${posts.map((post) => `<option value="${escapeHtml(post.id)}">${escapeHtml(unitLabel(post.unitId))} — ${escapeHtml(post.role || "open seat")} — ${escapeHtml(formatDate(post.date))}</option>`).join("")}`;
  dom["callback-candidate-list"].innerHTML = (state.callbackCandidates || []).map((row) => `<article class="queue-item"><div class="unit-card-header"><div><strong>${escapeHtml(row.employee.name)}</strong><p class="helper-text">${escapeHtml(row.employee.title || "—")} · ${escapeHtml(row.employee.shift || "—")} Shift</p></div><span class="button-row"><button class="button button-primary button-small" data-callback-accept="${row.id}">Accepted</button><button class="button button-secondary button-small" data-callback-outcome="declined" data-callback-availability="${row.id}">Declined</button><button class="button button-secondary button-small" data-callback-outcome="no_answer" data-callback-availability="${row.id}">No answer</button><button class="button button-secondary button-small" data-callback-outcome="unavailable" data-callback-availability="${row.id}">Unavailable</button></span></div></article>`).join("") || "<p class=\"helper-text\">Choose a time window to find callback candidates.</p>";
  dom["callback-candidate-list"].querySelectorAll("[data-callback-outcome]").forEach((button) => button.addEventListener("click", () => recordCallbackOutcome(button.dataset.callbackAvailability, button.dataset.callbackOutcome)));
  dom["callback-candidate-list"].querySelectorAll("[data-callback-accept]").forEach((button) => button.addEventListener("click", () => acceptCallbackCandidate(button.dataset.callbackAccept)));
  dom["callback-history-list"].innerHTML = (state.callbackHistory || []).map((entry) => `<article class="queue-item"><div class="unit-card-header"><div><strong>${escapeHtml(entry.employeeName)}</strong> — ${escapeHtml(callbackOutcomeLabel(entry.outcome))}<p class="helper-text">${escapeHtml(new Date(entry.createdAt).toLocaleString())} · recorded by ${escapeHtml(entry.officerName)}${entry.unitName ? ` · ${escapeHtml(entry.unitName)}` : ""}${entry.note ? `<br>${escapeHtml(entry.note)}` : ""}</p></div></div></article>`).join("") || "<p class=\"helper-text\">No callback outcomes have been recorded yet.</p>";
}

function callbackOutcomeLabel(outcome) {
  return { accepted: "Accepted", declined: "Declined", no_answer: "No answer", unavailable: "Unavailable" }[outcome] || outcome;
}

async function findCallbackCandidates() {
  const start = state.callbackSpecificTime ? dom["callback-candidate-start"]?.value : dom["callback-candidate-start-date"]?.value;
  const end = state.callbackSpecificTime ? dom["callback-candidate-end"]?.value : dom["callback-candidate-end-date"]?.value;
  if (!start || !end) return showToast(state.callbackSpecificTime ? "Choose a start and end time." : "Choose a start and end date.", "error");
  const range = state.callbackSpecificTime
    ? { startAt: centralInputToUtc(start), endAt: centralInputToUtc(end) }
    : callbackShiftDateRange(start, end);
  const query = new URLSearchParams({ ...range, requiredCap: dom["callback-candidate-cap"].value,
    team: dom["callback-candidate-team"].value,
    ...(dom["callback-candidate-purpose"].value ? { purpose: dom["callback-candidate-purpose"].value } : {}) });
  try {
    const response = await fetch(`${callbackApiUrl("candidates/")}?${query}`, { headers: await schedulerApiHeaders() });
    const data = await response.json();
    if (!response.ok) throw new Error(data.detail || "Could not find callback candidates.");
    state.callbackCandidates = data.candidates || [];
    renderCallbackSettings();
  } catch (error) { showToast(error.message || "Could not find callback candidates.", "error"); }
}

async function recordCallbackOutcome(availabilityId, outcome) {
  const note = window.prompt("Note (optional):") || "";
  try {
    const response = await fetch(callbackApiUrl("outcomes/"), { method: "POST", headers: await schedulerApiHeaders(), body: JSON.stringify({ availabilityId, outcome, note }) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.detail || "Could not record outcome.");
    await loadCallbackHistory();
    showToast("Callback outcome recorded.");
  } catch (error) { showToast(error.message || "Could not record outcome.", "error"); }
}

async function acceptCallbackCandidate(availabilityId) {
  const overtimePostId = dom["callback-overtime-post"].value;
  if (!overtimePostId) return recordCallbackOutcome(availabilityId, "accepted");
  const note = window.prompt("Note (optional):") || "";
  try {
    const response = await fetch(callbackApiUrl("accept/"), { method: "POST", headers: await schedulerApiHeaders(), body: JSON.stringify({ availabilityId, overtimePostId, note }) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.detail || "Could not add callback candidate to the overtime opening.");
    await loadRemoteStateAfterAuth();
    await loadCallbackHistory();
    showToast("Accepted callback candidate added to the overtime opening.");
  } catch (error) { showToast(error.message || "Could not add callback candidate.", "error"); }
}

async function saveCallbackSettings() {
  if (!usesSchedulerApi()) return;
  const horizonDays = Number(dom["callback-horizon-days"]?.value);
  if (![14, 21, 30].includes(horizonDays)) {
    showToast("Choose a 14, 21, or 30 day callback window.", "error");
    return;
  }
  const button = dom["save-callback-settings-btn"];
  button.disabled = true;
  try {
    const response = await fetch(callbackSettingsUrl(), {
      method: "PUT",
      headers: await schedulerApiHeaders(),
      body: JSON.stringify({ horizonDays }),
    });
    if (!response.ok) throw new Error(`Callback settings save failed with status ${response.status}`);
    state.callbackSettings = { ...state.callbackSettings, ...await response.json() };
    showToast(`Availability window set to ${horizonDays} days.`);
    renderCallbackSettings();
  } catch (error) {
    console.error("Callback settings save failed", error);
    showToast("Could not save the callback window. Try again.", "error");
  } finally {
    button.disabled = false;
  }
}

async function submitCallbackAvailability(special = false) {
  if (!usesSchedulerApi()) {
    showToast("Availability requires the scheduler server connection.", "error");
    return;
  }
  const startInput = document.getElementById(special ? "team-start-date" : "callback-start-date");
  const endInput = document.getElementById(special ? "team-end-date" : "callback-end-date");
  if (!startInput?.value || !endInput?.value) {
    showToast("Choose both a start and end date.", "error");
    return;
  }
  const range = callbackShiftDateRange(startInput.value, endInput.value);
  const team = special ? document.querySelector('[name="availability-team"]:checked').value : "general";
  const purpose = special ? document.querySelector('[name="availability-purpose"]:checked').value : "callback";
  const button = document.getElementById(special ? "add-team-availability-btn" : "add-callback-availability-btn");
  if (button.disabled) return;
  button.disabled = true;
  try {
    const response = await fetch(callbackAvailabilityUrl(), {
      method: "POST",
      headers: await schedulerApiHeaders(),
      body: JSON.stringify({ ...range, team, purpose }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.detail || "Could not add availability.");
    // Availability is outside the board payload; keep this tab's board version so a stale board still gets a 409.
    state.callbackAvailability = [...state.callbackAvailability, data];
    render();
    showToast("Availability added.");
  } catch (error) {
    showToast(error.message || "Could not add availability. Refresh your list before retrying after a connection loss.", "error");
  } finally {
    button.disabled = false;
  }
}

// Interpret all availability controls as Central time, regardless of device timezone.
function centralInputToUtc(value) {
  const target = Date.parse(`${value.length === 10 ? value + "T08:00:00" : value}Z`);
  let instant = target;
  for (let i = 0; i < 3; i++) {
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
    }).formatToParts(new Date(instant)).map((part) => [part.type, part.value]));
    const wall = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
    instant += target - wall;
  }
  return new Date(instant).toISOString();
}

function callbackShiftDateRange(startDate, endDate) {
  const next = new Date(`${endDate}T12:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return { startAt: centralInputToUtc(startDate), endAt: centralInputToUtc(next.toISOString().slice(0, 10)) };
}

async function withdrawCallbackAvailability(id) {
  if (!usesSchedulerApi()) return;
  try {
    const response = await fetch(`${callbackAvailabilityUrl()}${encodeURIComponent(id)}/withdraw/`, {
      method: "POST", headers: await schedulerApiHeaders(),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.detail || "Could not withdraw availability.");
    state.callbackAvailability = state.callbackAvailability.map((row) => row.id === data.id ? data : row);
    render();
    showToast("Availability withdrawn.");
  } catch (error) {
    showToast(error.message || "Could not withdraw availability.", "error");
  }
}

function mandatoryBackfillEnabled() {
  return state.schedulerFeatures?.mandatoryBackfill === true;
}

function syncMandatoryBackfillFeature() {
  const enabled = mandatoryBackfillEnabled();
  const tab = dom.tabButtons.find((button) => button.dataset.tab === "mandatory");
  const pane = dom.tabPanes.find((item) => item.dataset.tabId === "mandatory");
  tab?.classList.toggle("hidden", !enabled);
  pane?.classList.toggle("hidden", !enabled || state.activeAdminTab !== "mandatory");
  if (!enabled && state.activeAdminTab === "mandatory") state.activeAdminTab = "employees";
}

// Passive reassurance in place of the old "Save Supervisor Edits" button.
// Reports what already happened rather than offering an action.
function renderSaveIndicator() {
  const el = dom["save-indicator"];
  if (!el) return;
  if (state.persistence.isSaving) {
    el.textContent = "Saving…";
    el.className = "save-indicator is-saving";
    return;
  }
  if (!state.persistence.lastSavedAt) {
    el.textContent = "";
    el.className = "save-indicator";
    return;
  }
  const when = new Date(state.persistence.lastSavedAt).toLocaleTimeString("en-US", {
    hour: "numeric", minute: "2-digit", timeZone: "America/Chicago",
  });
  el.textContent = `Saved ${when}`;
  el.className = "save-indicator";
}

// Badge = work actually waiting on a supervisor: pending trades + open overtime
// posts with nobody approved. Zero means the drawer can be safely ignored.
function renderDrawerBadge() {
  const el = dom["drawer-badge"];
  if (!el) return;
  const pendingTrades = (state.trades || []).filter((t) => t.status === "pending").length;
  const openPosts = (state.overtimePosts || []).filter((p) => p.status === "open" && !p.approvedEmployeeId).length;
  const total = pendingTrades + openPosts;
  el.textContent = String(total);
  el.classList.toggle("hidden", total === 0);
}

// The header's More menu is a native <details>. Close it on an outside click,
// on Esc (focus back on More), and once an item inside it has been chosen.
function attachHeaderMenuEvents() {
  const menu = document.querySelector(".app-topbar .nav-more");
  if (!menu) return;
  document.addEventListener("click", (event) => {
    if (menu.open && !menu.contains(event.target)) menu.open = false;
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !menu.open) return;
    menu.open = false;
    menu.querySelector("summary")?.focus();
  });
  menu.querySelector(".nav-menu-panel")?.addEventListener("click", (event) => {
    if (event.target.closest(".nav-menu-item")) menu.open = false;
  });
}

function renderSurfaceState() {
  const adminAllowed = canAccessAdmin();
  if (!adminAllowed && state.activeSurface === "admin") {
    state.activeSurface = "schedule";
  }
  if (!certificationsAvailable() && state.activeSurface === "certs") state.activeSurface = "schedule";
  dom.surfaceButtons.schedule.classList.toggle("is-active", state.activeSurface === "schedule");
  dom.surfaceButtons.admin.classList.toggle("is-active", state.activeSurface === "admin");
  // Admin settings lives in the More menu; crew never see it rather than seeing
  // a dead item. More reads as "you are here" while admin settings are open.
  dom.surfaceButtons.admin.hidden = !adminAllowed;
  dom.surfaceButtons.admin.classList.toggle("is-current", state.activeSurface === "admin");
  document.getElementById("nav-more-toggle")?.classList.toggle("is-current", state.activeSurface !== "schedule");
  if (dom["surface-certs-btn"]) {
    dom["surface-certs-btn"].hidden = !certificationsAvailable();
    dom["surface-certs-btn"].classList.toggle("is-current", state.activeSurface === "certs");
  }
  dom["certs-surface"]?.classList.toggle("hidden", state.activeSurface !== "certs");
  syncCertifications();
  dom["schedule-surface"].classList.toggle("hidden", state.activeSurface !== "schedule");
  dom["admin-surface"].classList.toggle("hidden", state.activeSurface !== "admin");
}

// Save state is shown ONLY when something is wrong. A permanent "connected"
// pill is banner blindness waiting to happen, and the one message that must cut
// through is "your change did not save."
function renderPersistenceStatus() {
  const el = dom["storage-status"];
  if (!el) return;
  const p = state.persistence;
  const degraded =
    p.backend === "local-storage" || p.backend === "supabase-fallback" ||
    p.backend === "api-fallback" || p.backend === "browser-memory";
  const isDanger = p.level === "danger" || p.backend === "browser-memory";
  const isWarning = p.level === "warning" || degraded;

  el.className = "save-banner";
  if (!isDanger && !isWarning) {
    el.classList.add("hidden");
    el.textContent = "";
    return;
  }
  el.classList.add(isDanger ? "is-danger" : "is-warning");
  el.textContent = isDanger
    ? `Changes are NOT being saved to the server. ${p.status}`
    : `Working from a backup data source — changes may not reach the server. ${p.status}`;
}

function canAccessAdmin() {
  return state.isAuthenticated && state.currentRole === "supervisor";
}




function renderSummary() {
  const range = getDateRange();
  const visibleUnitList = operationsUnits();
  const activeShift = getShiftForDate(state.currentDate);
  const offUnits = state.units.filter((u) => !isAdminUnit(u)).length - visibleUnitList.length;
  const uncovered = range.flatMap((date) => getStaffingAlerts(date)).filter((alert) => alert.level === "danger").length;

  // One line instead of four cards. The cards took a full row above the board
  // to say things the board already shows; the platoon chip keeps its colour.
  const shiftKey = String(activeShift || "").toLowerCase();
  dom["summary-grid"].innerHTML = `
    <div class="summary-line">
      <span class="summary-item"><span class="shift-chip shift-${escapeHtml(shiftKey)}">${escapeHtml(activeShift)}</span> <strong>${escapeHtml(activeShift)} shift</strong> on duty</span>
      <span class="summary-item"><strong>${visibleUnitList.length}</strong> units <small>(${offUnits} hidden / reserve)</small></span>
      <span class="summary-item"><strong>${activeEmployees().length}</strong> employees</span>
      <span class="summary-item${uncovered ? " summary-danger" : ""}"><strong>${uncovered}</strong> coverage risk${uncovered === 1 ? "" : "s"}</span>
      <span class="summary-item">${state.scheduleStatus === "published" ? "Saved" : "Draft"}</span>
    </div>
  `;
}

// One chip PER UNIT ("Batt 115 — 2 open seats"), not per empty seat. A full
// unit used to produce four near-identical chips and push everything else off
// the strip; grouping keeps the whole day readable at a glance.
function groupAlertsByUnit(alerts) {
  const byUnit = new Map();
  alerts.forEach((a) => {
    const key = a.unitId || a.unitName || a.message;
    if (!byUnit.has(key)) {
      byUnit.set(key, { unitName: a.unitName || "", level: a.level, count: 0, needs: [] });
    }
    const entry = byUnit.get(key);
    entry.count += 1;
    if (a.level === "danger") entry.level = "danger";   // danger outranks warning
    if (a.need && !entry.needs.includes(a.need)) entry.needs.push(a.need);
  });
  // Worst first, then most seats open — the units a chief needs to act on.
  return [...byUnit.values()].sort((a, b) => {
    if (a.level !== b.level) return a.level === "danger" ? -1 : 1;
    return b.count - a.count;
  });
}

function renderAlerts() {
  const groups = groupAlertsByUnit(getStaffingAlerts(state.currentDate));
  if (!groups.length) {
    dom["alert-strip"].innerHTML =
      `<div class="alert-chip is-clear">All units staffed — ${formatDate(state.currentDate)}</div>`;
    return;
  }
  const shown = groups.slice(0, 6);
  const hidden = groups.length - shown.length;
  dom["alert-strip"].innerHTML =
    shown
      .map((g) => {
        const seats = `${g.count} open seat${g.count === 1 ? "" : "s"}`;
        // Full detail on hover; the chip itself stays short.
        const title = g.needs.length ? `Needs: ${g.needs.join(", ")}` : seats;
        return `<div class="alert-chip is-${g.level}" title="${escapeHtml(title)}">
          <span class="alert-count">${g.count}</span>
          <span class="alert-unit">${escapeHtml(g.unitName)}</span>
          <span class="alert-detail">${seats}</span>
        </div>`;
      })
      .join("") +
    (hidden > 0 ? `<div class="alert-chip is-more">+${hidden} more</div>` : "");
}

// ─── Schedule Views ───────────────────────────────────────────────────────────

function renderSchedule() {
  const range = getDateRange();
  const viewLabels = { day: "Daily Schedule", week: "Weekly Schedule",
    month: "Monthly Schedule", worksheet: "Daily Worksheet", admin: "Admin & Light Duty",
    calendar: "Calendar" };
  dom["schedule-title"].textContent = viewLabels[state.currentView] || "Schedule View";
  dom["schedule-subtitle"].textContent = `${formatDate(range[0])}${range.length > 1 ? ` through ${formatDate(range[range.length - 1])}` : ""}`;

  if (state.isLoadingRemote) {
    dom["schedule-container"].innerHTML = `
      <div class="schedule-skeleton" role="status" aria-live="polite">
        <p class="helper-text">Loading schedule…</p>
        ${Array.from({ length: 4 }, () => '<div class="skeleton-card"></div>').join("")}
      </div>`;
    return;
  }

  if (state.currentView === "calendar") {
    dom["schedule-container"].innerHTML = renderEventsCalendar(range);
  } else if (state.currentView === "admin") {
    dom["schedule-container"].innerHTML = renderAdminSchedule(range);
  } else if (state.currentView === "day") {
    dom["schedule-container"].innerHTML = renderTimelineCard(range[0]);
  } else if (state.currentView === "worksheet") {
    dom["schedule-container"].innerHTML = renderWorksheet(range[0]);
  } else if (state.currentView === "week") {
    dom["schedule-container"].innerHTML = renderWeekCalendar(range);
  } else {
    dom["schedule-container"].innerHTML = renderMonthCalendar(range);
  }

  attachUnitMoveEvents();
  attachSeatTimeEvents(dom["schedule-container"]);
  attachPayCodeEvents(dom["schedule-container"]);
  attachSeatRadioEvents(dom["schedule-container"]);
  attachManualTradeEvents(dom["schedule-container"]);
  attachStudentRiderEvents(dom["schedule-container"]);
  attachMandatoryDailyEvents(dom["schedule-container"]);
  attachCalendarNavEvents();
  attachMonthModeEvents(dom["schedule-container"]);
  attachCalendarRetryEvents(dom["schedule-container"]);
  attachCalendarSelectEvents(dom["schedule-container"]);
  attachWorksheetEvents(dom["schedule-container"]);
  attachUnitServiceEvents(dom["schedule-container"]);
  if (BOARD_MOVE.source && BOARD_MOVE.mode === "tap") {
    if (state.currentView === "day" && BOARD_MOVE.source.date === state.currentDate) decorateBoardMove();
    else cancelBoardMove();
  }
}

// ─── Staffing templates ──────────────────────────────────────────────────────
// A template is a STANDING CREW for one unit on one platoon: E115's A-shift crew
// differs from its B-shift crew. A "push" turns templates into real assignments
// for every date that platoon is on duty.
//
// Assignments are GENERATED, never derived at read time. That means the schedule
// you see is the schedule that is stored, editing a template never silently
// rewrites history, and PTO is just a normal edit to one date.

const TEMPLATE_PUSH_DEFAULT_DAYS = 180;   // ~6 months

// How many audit/notification rows the BROWSER carries. Full history lives on
// the server; this is only the display window.
const HISTORY_KEEP = 250;

// Overtime reports this long before the open hours begin: an 0800 tour is 0730.
const REPORT_LEAD_MINUTES = 30;

// "HH:MM" report time for a unit. `hours` is the gap's open windows; a seat open
// only from 1200 reports at 1130. No hours = the start of the unit's day.
function reportTimeFor(unit, hours) {
  return minuteToTimeValue((hours?.[0]?.start || 0) - REPORT_LEAD_MINUTES, unit);
}

function postReportTime(post) {
  return post.reportTime || reportTimeFor(unitById(post.unitId));
}

function renderTemplateEditor() {
  const unitSelect = dom["template-unit"];
  const seatsEl = dom["template-seats"];
  if (!unitSelect || !seatsEl) return;

  // Every unit is templatable, including reserves — pre-building a reserve crew
  // is exactly how a long-term front-line outage gets staffed.
  const units = visibleUnitsAll();
  const selectedUnit = state.templateUnitId && units.some((u) => u.id === state.templateUnitId)
    ? state.templateUnitId
    : units[0]?.id || "";
  state.templateUnitId = selectedUnit;
  const unit = unitById(selectedUnit);
  const adminUnit = isAdminUnit(unit);
  // An admin position has no platoon, so the platoon picker is meaningless there
  // -- and leaving it live would let someone build three near-identical "A/B/C"
  // admin crews that can never all be right.
  const shift = adminUnit ? TEMPLATE_KEY_ADMIN : (state.templateShift || "A");
  if (!adminUnit) state.templateShift = shift;

  unitSelect.innerHTML = units
    .map((u) => `<option value="${u.id}" ${u.id === selectedUnit ? "selected" : ""}>
      ${escapeHtml(u.name)}${isAdminUnit(u) ? " (admin)" : u.onDemand ? " (reserve)" : ""}</option>`)
    .join("");
  if (dom["template-shift"]) {
    dom["template-shift"].value = adminUnit ? (state.templateShift || "A") : shift;
    dom["template-shift"].disabled = adminUnit;
    dom["template-shift"].title = adminUnit
      ? "Admin positions have no platoon — one standing crew covers Mon-Thu."
      : "";
  }
  const positions = positionsForUnit(unit);
  if (!unit || !positions) {
    seatsEl.innerHTML = `<div class="empty-state">No seat layout defined for this unit type.</div>`;
    return;   // no selects rendered, nothing to bind
  }

  const tpl = templateFor(selectedUnit, shift);
  // Only people on THIS platoon — a standing crew is by definition the platoon's
  // own people. Overtime and cross-staffing stay one-off edits on the board.
  // A rig's standing crew is by definition the platoon's own people; overtime
  // and cross-staffing stay one-off edits on the board. An admin position draws
  // from everybody, because that is where light duty goes regardless of platoon.
  const pool = adminUnit ? activeEmployees() : activeEmployees().filter((e) => e.shift === shift);

  seatsEl.innerHTML = positions
    .map((pos) => {
      const current = tpl?.seats?.[pos.role] || "";
      const eligible = pool.filter((e) => seatAccepts(pos, e));
      const options = eligible
        .map((e) => `<option value="${e.id}" ${e.id === current ? "selected" : ""}>
          ${escapeHtml(e.name)} — ${escapeHtml(e.title || "—")}${escapeHtml(rotationOptionSuffix(e.id))}</option>`)
        .join("");
      const need = seatNeedLabel(pos);
      return `<div class="seat-row ${seatIsRequired(pos) ? "" : "seat-optional"}">
        <span class="seat-label">${escapeHtml(pos.label)}${need ? ` <em>(${escapeHtml(need)})</em>` : ""}</span>
        <select class="template-seat-select" data-role="${escapeHtml(pos.role)}">
          <option value="">— none —</option>${options}
        </select>
      </div>`;
    })
    .join("");

  const filled = positions.filter((pos) => tpl?.seats?.[pos.role]).length;
  if (dom["template-push-summary"]) {
    dom["template-push-summary"].textContent = adminUnit
      ? `${unit.name} · Mon-Thu admin crew (${windowLabel({ start: 0, end: unitTourMinutes(unit) }, unit)}, ${durationLabel(unitTourMinutes(unit))}) — ${filled} of ${positions.length} seats set.`
      : `${unit.name} · ${shift} shift — ${filled} of ${positions.length} seats set.`;
  }

  // Setting innerHTML above DESTROYED the previous selects and their listeners.
  // Re-binding here — rather than in the callers — is the whole point: the unit
  // and platoon dropdowns used to re-render without re-binding, which left the
  // seat selects completely inert the moment you switched platoon.
  attachTemplateSeatEvents();
}

function attachTemplateEvents() {
  dom["template-unit"]?.addEventListener("change", (e) => {
    state.templateUnitId = e.target.value;
    renderTemplateEditor();
  });
  dom["template-shift"]?.addEventListener("change", (e) => {
    state.templateShift = e.target.value;
    renderTemplateEditor();
  });
  dom["template-push-btn"]?.addEventListener("click", () => {
    const days = Math.min(365, Math.max(1, Number(dom["template-push-days"]?.value) || TEMPLATE_PUSH_DEFAULT_DAYS));
    applyTemplatePush(days);
  });
}

// Delegated: the seat selects are re-rendered on every change.
function attachTemplateSeatEvents() {
  [...(dom["template-seats"]?.querySelectorAll(".template-seat-select") || [])].forEach((select) => {
    select.addEventListener("change", () => {
      if (state.currentRole !== "supervisor") {
        showToast("Supervisor sign-in required to edit templates.", "error");
        return;
      }
      const tplUnit = unitById(state.templateUnitId);
      const key = isAdminUnit(tplUnit) ? TEMPLATE_KEY_ADMIN : state.templateShift;
      upsertTemplateSeat(state.templateUnitId, key, select.dataset.role, select.value);
      addAudit(
        `Staffing template updated: ${unitLabel(state.templateUnitId)} ` +
        `${key === TEMPLATE_KEY_ADMIN ? "Mon-Thu admin crew" : `${key} shift`}.`,
        currentUserName()
      );
      renderTemplateEditor();   // re-renders AND re-binds
      persistAppState("Staffing template updated");
    });
  });
}

// Provenance lives on each stored assignment row. "manual" always wins: a push
// may overwrite what a push wrote, never what a person placed.
function markManual(people) {
  return (people || []).map((p) => ({ ...p, _src: "manual" }));
}

function isTemplateGenerated(people) {
  return (people || []).length > 0 && people.every((p) => p && p._src === "template");
}

function templateFor(unitId, shift) {
  return (state.staffingTemplates || []).find((t) => t.unitId === unitId && t.shift === shift) || null;
}

function upsertTemplateSeat(unitId, shift, role, employeeId) {
  if (!Array.isArray(state.staffingTemplates)) state.staffingTemplates = [];
  let tpl = templateFor(unitId, shift);
  if (!tpl) {
    tpl = { unitId, shift, seats: {} };
    state.staffingTemplates.push(tpl);
  }
  if (employeeId) tpl.seats[role] = employeeId;
  else delete tpl.seats[role];
}

// Build the crew a template implies for one date. Archived or deleted people are
// DROPPED rather than seated, so the seat reads as an open gap and raises a normal
// staffing alert instead of looking covered by someone who no longer works here.
// A template is keyed by unit AND by which crew it is. For a rig that is the
// platoon on duty; an admin position has no platoon -- its standing crew is the
// same every Monday through Thursday -- so it uses one sentinel key. Keeping the
// two in one keyspace is what stops a 48hr platoon crew and a 10hr admin crew
// from ever being mistaken for each other on a push.
const TEMPLATE_KEY_ADMIN = "ADMIN";

function templateKeyForUnit(unit, date) {
  return isAdminUnit(unit) ? TEMPLATE_KEY_ADMIN : getShiftForDate(date);
}

function crewFromTemplate(unitId, date) {
  const unit = unitById(unitId);
  const tpl = templateFor(unitId, templateKeyForUnit(unit, date));
  if (!tpl) return [];
  const positions = positionsForUnit(unit) || [];
  const crew = [];
  positions.forEach((pos) => {
    const empId = tpl.seats?.[pos.role];
    if (!empId) return;
    const emp = employeeById(empId);
    if (!emp || emp.status === "archived") return;
    if (crew.some((p) => p.id === emp.id)) return;
    // Only a card that has ALREADY lapsed empties a pushed seat. Crews go out
    // months ahead, and a renewal in between is the normal case.
    if (certSeatBlock(emp, unit, pos.role, todayIso()) && date >= todayIso()) return;
    crew.push({ ...emp, _src: "template", _seat: pos.role });
  });
  return crew;
}

// "Name (unit)" for each standing-crew member a push leaves out over an expired card.
function lapsedTemplateMembers(unitDays) {
  const out = new Set();
  unitDays.forEach(({ date, unitId }) => {
    const unit = unitById(unitId);
    Object.entries(templateFor(unitId, templateKeyForUnit(unit, date))?.seats || {}).forEach(([role, id]) => {
      const emp = employeeById(id);
      if (emp && emp.status !== "archived" && certSeatBlock(emp, unit, role, todayIso())) out.add(`${emp.name} (${unit.name})`);
    });
  });
  return [...out];
}

// Dry run. Returns exactly what a push WOULD do, so the confirm dialog can state
// it in plain numbers before anything is written.
function previewTemplatePush(days = TEMPLATE_PUSH_DEFAULT_DAYS) {
  const result = { created: 0, replaced: 0, skippedManual: 0, noTemplate: 0, dates: 0, unitDays: [] };
  for (let offset = 0; offset < days; offset += 1) {
    const date = addDays(todayIso(), offset);
    let touched = false;
    // Operations rigs run every shift day; admin positions run Mon-Thu. Both
    // push, each on its own calendar, and neither can write to the other's.
    [...unitsForDate(date), ...specialAssignmentsForDate(date), ...adminUnitsForDate(date)].forEach((unit) => {
      const crew = crewFromTemplate(unit.id, date);
      if (!crew.length) { result.noTemplate += 1; return; }
      const existing = getAssignments(date, unit.id);
      if (existing.length && !isTemplateGenerated(existing)) { result.skippedManual += 1; return; }
      if (existing.length) result.replaced += 1; else result.created += 1;
      result.unitDays.push({ date, unitId: unit.id, crew });
      touched = true;
    });
    if (touched) result.dates += 1;
  }
  return result;
}

function applyTemplatePush(days = TEMPLATE_PUSH_DEFAULT_DAYS) {
  if (state.currentRole !== "supervisor") {
    showToast("Supervisor sign-in required to push staffing.", "error");
    return;
  }
  const plan = previewTemplatePush(days);
  if (!plan.unitDays.length) {
    // Say WHY. "Nothing to push" with no reason is a dead end, and the most
    // common cause — templates that only cover reserve units — is expected
    // behaviour rather than a mistake.
    const templates = state.staffingTemplates || [];
    const withSeats = templates.filter((t) => Object.values(t.seats || {}).some(Boolean));
    let reason;
    if (!withSeats.length) {
      reason = "No templates have any seats filled yet. Set a crew above first.";
    } else {
      const frontLine = withSeats.filter((t) => !unitById(t.unitId)?.onDemand);
      if (!frontLine.length) {
        const names = [...new Set(withSeats.map((t) => unitById(t.unitId)?.name).filter(Boolean))];
        reason =
          `Templates exist only for reserve units (${names.join(", ")}). Reserve units are ` +
          `not on duty on any date, so a push has nothing to write — their crews are applied ` +
          `when you put the unit in service for a date.`;
      } else {
        reason =
          `Templates exist for ${frontLine.length} front-line unit/platoon combination` +
          `${frontLine.length === 1 ? "" : "s"}, but every matching date already has ` +
          `hand-edited staffing, which a push never overwrites.`;
      }
    }
    window.alert(`Nothing to push.\n\n${reason}`);
    return;
  }
  const lapsed = lapsedTemplateMembers(plan.unitDays);
  const ok = window.confirm(
    `Push standing crews for the next ${days} days?\n\n` +
    `• ${plan.created} unit-days will be filled\n` +
    `• ${plan.replaced} previously pushed unit-days will be refreshed\n` +
    `• ${plan.skippedManual} will be SKIPPED (edited by hand — never overwritten)\n` +
    `• ${plan.noTemplate} have no template for the platoon on duty\n` +
    (lapsed.length ? `• Left open because of an expired card: ${lapsed.join(", ")}\n` : "") + "\n" +
    `Spans ${plan.dates} dates. PTO and swaps you have already entered are safe.`
  );
  if (!ok) return;

  plan.unitDays.forEach(({ date, unitId, crew }) => {
    if (!state.assignments[date]) state.assignments[date] = {};
    state.assignments[date][unitId] = crew;
  });
  // ONE audit entry, not one per assignment — a 1,200-row log entry is unreadable.
  addAudit(
    `Staffing templates pushed for ${days} days: ${plan.created} filled, ${plan.replaced} refreshed, ${plan.skippedManual} manual skipped.`,
    currentUserName()
  );
  render();
  persistAppState("Staffing templates pushed");
  showToast(`Pushed staffing across ${plan.dates} dates.`, "success");
}

// Pulls the COMPLETE audit history from the server, not the 250-row display
// window the SPA carries. Runs through fetch rather than a plain link because
// the endpoint needs a bearer token.
async function exportAuditLog() {
  const btn = dom["export-audit-btn"];
  if (!usesSchedulerApi()) {
    showToast("Audit export needs the server connection.", "error");
    return;
  }
  const original = btn ? btn.textContent : "";
  try {
    if (btn) { btn.disabled = true; btn.textContent = "Preparing…"; }
    const url = `${window.APP_CONFIG.schedulerApiUrl.replace(/\/$/, "")}/api/scheduler/audit/export.csv`;
    const response = await fetch(url, { headers: await schedulerApiHeaders() });
    if (!response.ok) throw new Error(`Export failed with status ${response.status}`);
    const blob = await response.blob();
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `d7fr-audit-${todayIso()}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(link.href);
    showToast("Audit log exported.", "success");
  } catch (error) {
    console.error("Audit export failed", error);
    showToast("Audit export failed — check the connection and try again.", "error");
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = original; }
  }
}

// ─── App shell chrome: sidebar collapse + right tool drawer ──────────────────

// One scrim serves both overlays; it stays up while EITHER is open so closing
// one never leaves the other floating over an un-dimmed page.
function syncScrim() {
  const anyOpen =
    document.body.classList.contains("drawer-open") ||
    document.body.classList.contains("sidebar-open");
  dom["drawer-scrim"]?.classList.toggle("hidden", !anyOpen);
}

function setDrawerOpen(open) {
  const drawer = dom["tool-drawer"];
  if (!drawer) return;
  const resetCoverage = !open && Boolean(state.coverageStartDate);
  if (resetCoverage) state.coverageStartDate = null;
  drawer.classList.toggle("is-open", open);
  drawer.setAttribute("aria-hidden", open ? "false" : "true");
  dom["drawer-toggle"]?.setAttribute("aria-expanded", open ? "true" : "false");
  document.body.classList.toggle("drawer-open", open);
  syncScrim();
  if (resetCoverage) renderCoveragePanel();
}

function setSidebarOpen(open) {
  document.body.classList.toggle("sidebar-open", open);
  dom["sidebar-toggle"]?.setAttribute("aria-expanded", open ? "true" : "false");
  syncScrim();
}

function selectDrawerTab(name) {
  if (name === "callback") loadCallbackHistory();
  [...document.querySelectorAll("[data-drawer-tab]")].forEach((btn) =>
    btn.classList.toggle("is-active", btn.dataset.drawerTab === name)
  );
  [...document.querySelectorAll("[data-drawer-pane]")].forEach((pane) =>
    pane.classList.toggle("hidden", pane.dataset.drawerPane !== name)
  );
}

function attachShellChromeEvents() {
  dom["drawer-toggle"]?.addEventListener("click", () =>
    setDrawerOpen(!dom["tool-drawer"].classList.contains("is-open"))
  );
  dom["drawer-close"]?.addEventListener("click", () => setDrawerOpen(false));
  dom["drawer-scrim"]?.addEventListener("click", () => {
    setDrawerOpen(false);
    setSidebarOpen(false);
  });
  dom["sidebar-toggle"]?.addEventListener("click", () =>
    setSidebarOpen(!document.body.classList.contains("sidebar-open"))
  );
  [...document.querySelectorAll("[data-drawer-tab]")].forEach((btn) => {
    btn.addEventListener("click", () => selectDrawerTab(btn.dataset.drawerTab));
  });
  // Escape closes whichever overlay is open — expected on both desktop and tablet.
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    setDrawerOpen(false);
    setSidebarOpen(false);
  });
}

// In/out of service controls for on-demand apparatus.
// SCOPED to a root element on purpose: the schedule and the drawer are rendered
// by separate passes, and an unscoped querySelectorAll would bind the schedule's
// buttons a second time on the drawer pass — firing deactivate twice per click.
function attachUnitServiceEvents(root) {
  const scope = root || document;
  [...scope.querySelectorAll("[data-activate-unit]")].forEach((btn) => {
    btn.addEventListener("click", () => {
      if (state.currentRole !== "supervisor") return;
      activateUnitForDate(btn.dataset.activateUnit, btn.dataset.activateDate);
    });
  });
  [...scope.querySelectorAll("[data-deactivate-unit]")].forEach((btn) => {
    btn.addEventListener("click", () => {
      if (state.currentRole !== "supervisor") return;
      deactivateUnitForDate(btn.dataset.deactivateUnit, btn.dataset.deactivateDate);
    });
  });
}

// Admin & light duty. A separate board on purpose: these positions are constant,
// run a 10hr Monday-Thursday week, and follow none of the operations rules --
// no platoon, no mandatory overtime, no PTO tour limits. They are excluded from
// the daily board, the wall sheet, staffing alerts and the overtime and trade
// boards so they cannot clog operations scheduling.
function renderAdminSchedule(range) {
  const positions = adminUnits();
  if (!positions.length) {
    return `<div class="empty-state">No admin positions yet. Add a unit under
      Manage → Units and set its schedule to <strong>Admin / light duty</strong>.</div>`;
  }

  const onLight = (state.employees || []).filter((e) => e.status !== "archived"
    && range.some((d) => onLightDuty(e, d)));
  const roster = onLight.length
    ? `<div class="admin-roster">
        <h4>On light duty this week</h4>
        <ul>${onLight.map((e) => {
          const until = e.lightDutyEnd ? `through ${formatDate(e.lightDutyEnd)}` : "no return date set";
          const note = e.lightDutyNote ? ` — ${escapeHtml(e.lightDutyNote)}` : "";
          return `<li><strong>${escapeHtml(e.name)}</strong> <small>${until}${note}</small></li>`;
        }).join("")}</ul>
      </div>`
    : `<div class="admin-roster"><h4>On light duty this week</h4>
        <p class="helper-text">Nobody. Set the dates on a member under Manage → Employees.</p></div>`;

  const isSupervisor = state.currentRole === "supervisor";
  const days = range.map((date) => {
    const running = adminUnitsForDate(date);
    if (!running.length) {
      return `<article class="timeline-card admin-day admin-day-off">
        <div class="timeline-head"><div><h3>${formatDate(date)}</h3>
        <p class="helper-text">Not an admin day.</p></div></div></article>`;
    }
    const cards = running.map((unit) => {
      const people = getAssignments(date, unit.id);
      const { seats, off } = assignPeopleToSeats(unit.type, people, unit, date);
      const filled = seats.filter((seat) => seat.people.length);
      let rows = filled.map((seat) => seatSectionHtml(seat, unit, date, isSupervisor)).join("");
      // One open slot, not one per empty seat: six stacked dropdowns on every
      // day of the week is noise, and there is always another slot behind it.
      const nextOpen = seats.find((seat) => !seat.people.length);
      if (isSupervisor && nextOpen) {
        rows += seatRowHtml(nextOpen, null, unit, date, isSupervisor, false, "Add person");
      }
      rows += offRosterHtml(off, unit, date, isSupervisor);
      const tourLabel = `${windowLabel({ start: 0, end: unitTourMinutes(unit) }, unit)} · ${durationLabel(unitTourMinutes(unit))}`;
      return `<section class="unit-card" data-apparatus="admin">
          <div class="unit-card-header">
            <div><h3>${escapeHtml(unit.name)}</h3>
              <div class="unit-meta"><span>Admin</span><span>${tourLabel}</span></div></div>
          </div>
          <div class="seat-list">${rows || '<div class="empty-state">No seats defined for this position.</div>'}</div>
        </section>`;
    }).join("");
    return `<article class="timeline-card admin-day">
      <div class="timeline-head"><div><h3>${formatDate(date)}</h3>
      <p class="helper-text">10-hour admin day</p></div></div>
      <div class="timeline-grid">${cards}</div></article>`;
  }).join("");

  return `<div class="admin-board">
    <p class="helper-text">Admin and light-duty positions are kept off the daily
    operations board, the printed sheet, and the overtime and trade boards. They
    do not count toward mandatory overtime or PTO tour limits.</p>
    ${roster}${days}</div>`;
}

// Day view: full timeline card with unit details
function renderTimelineCard(date) {
  const shift = getShiftForDate(date);
  const alerts = getStaffingAlerts(date);
  const unitsMarkup = dayStationGroupsHtml(date, shift);
  const specialMarkup = specialAssignmentsForDate(date)
    .map((unit) => renderUnitCard(unit, date, shift))
    .join("");

  return `
    <article class="timeline-card">
      <div class="timeline-head">
        <div>
          <h3>${formatDate(date)}</h3>
          <p class="helper-text">${shift} Shift on duty • continuous 48-hour rotation</p>
        </div>
        <div class="pill-group">
          <span class="pill">${alerts.filter((item) => item.level === "danger").length} staffing risks</span>
          <span class="pill pill-highlight">${alerts.filter((item) => item.level === "warning").length} watch items</span>
        </div>
      </div>
      ${dayBoardHtml(date, unitsMarkup)}
      ${specialMarkup ? `<section class="special-assignment-section"><h3>Special assignments</h3><p class="helper-text">These are Scheduler-only details. They block double-booking but do not affect apparatus readiness.</p><div class="timeline-grid">${specialMarkup}</div></section>` : ""}
      ${/* Below the board (2026-11-29) so the day's staffing is the first thing on screen. */ ""}
      ${renderMandatoryDailyPanel(date)}
    </article>
  `;
}

// Mandatory picks are planning data, not automatic assignments. Keep them on
// the officer's daily board so the person on the hook is visible when a real,
// already-notified coverage gap needs a documented Force decision.
function renderMandatoryDailyPanel(date) {
  if (!mandatoryBackfillEnabled() || state.currentRole !== "supervisor") return "";
  const candidates = mandatoryForDate(date);
  if (!candidates.length) return "";
  const gaps = coverageGaps(date, 1);
  const rows = candidates.map((candidate) => {
    const eligible = gaps.filter((gap) => forceCandidatesForGap(gap)
      .some((row) => row.employee.id === candidate.employee.id));
    const forceable = eligible.filter((gap) => gap.post?.notifiedAt && !(gap.post?.applicants || []).length);
    const action = forceable.length
      ? forceable.map((gap) => `<button class="button button-secondary button-small" data-daily-force-gap="${gap.key}">Force to ${escapeHtml(gap.unitName)} — ${escapeHtml(gap.label)}</button>`).join("")
      : eligible.length
        ? '<span class="helper-text">Coverage must be announced before a Force decision.</span>'
        : '<span class="helper-text">No eligible open seat today.</span>';
    return `<div class="mandatory-daily-row"><div><strong>#${candidate.order || 1} ${escapeHtml(candidate.employee.name)}</strong><span>${escapeHtml(candidate.employee.title || candidate.employee.shift || "")}</span></div><div class="button-row">${action}</div></div>`;
  }).join("");
  return `<section class="mandatory-daily-panel" aria-label="Mandatory backfill for ${formatDate(date)}">
    <h3>Mandatory backfill</h3><p class="helper-text">People designated for this date. They remain in their normal seat until an officer makes a Force assignment for a qualifying, notified gap.</p>${rows}
  </section>`;
}

function attachMandatoryDailyEvents(root) {
  root?.querySelectorAll("[data-daily-force-gap]").forEach((button) => {
    button.addEventListener("click", () => forceInToGap(button.dataset.dailyForceGap, coverageGaps(state.currentDate, 1)));
  });
}

// Supervisor-only tray of on-demand apparatus not currently in service for this
// date (reserve engines, surge medics, brush/tender). Hidden entirely when there
// are none, so it never clutters a normal day.
// Renders into the tool drawer's Reserve tab (not inline under the schedule),
// so the board keeps full width. Day-view date is the one being acted on.
function renderReservePanel() {
  const el = dom["reserve-panel"];
  if (!el) return;
  el.innerHTML = renderReserveTray(state.currentDate);
  attachUnitServiceEvents(el);
}

function renderReserveTray(date) {
  if (state.currentRole !== "supervisor") {
    return '<div class="empty-state">Supervisor sign-in required to place units in service.</div>';
  }
  const available = inactiveOnDemandUnits(date);
  if (!available.length) {
    return '<div class="empty-state">Every reserve unit is already in service for this date.</div>';
  }
  const rows = available
    .map(
      (unit) => `
      <div class="toggle-item">
        <div>
          <strong>${escapeHtml(unit.name)}</strong>
          <p class="helper-text">${escapeHtml(unit.type || "Unit")} • out of service</p>
        </div>
        <button class="button button-secondary button-small" data-activate-unit="${unit.id}" data-activate-date="${date}">
          Put in service
        </button>
      </div>`
    )
    .join("");
  return `
    <div class="reserve-tray">
      <h4>Reserve / on-demand apparatus</h4>
      <p class="helper-text">Not staffed unless placed in service. Applies to ${formatDate(date)} only.</p>
      ${rows}
    </div>
  `;
}

// "Out of service" control shown on an in-service on-demand unit's card.
function unitServiceControlHtml(unit, date) {
  if (!unit.onDemand || state.currentRole !== "supervisor") return "";
  return `<button class="button button-secondary button-small" data-deactivate-unit="${unit.id}" data-deactivate-date="${date}">Out of service</button>`;
}

// "Clear": everyone working this unit today goes to the Bench in one step, so
// a crew can be rebuilt by dragging. Members off this tour (PTO etc.) stay
// where they are -- they are accounted for, not waiting for a seat.
function unitClearControlHtml(unit, date) {
  if (state.currentRole !== "supervisor" || state.currentView !== "day") return "";
  const working = getAssignments(date, unit.id).filter((p) => p && !isAbsent(p));
  if (!working.length) return "";
  return `<button type="button" class="button button-secondary button-small unit-clear" data-clear-unit="${escapeHtml(unit.id)}"
    data-clear-date="${date}" title="Move everyone on ${escapeHtml(unit.name)} to the Bench">Clear</button>`;
}

// Members cleared off a unit stay on the Bench for this date even when they are
// not on the platoon on duty (overtime, a trade), until they are seated again.
// Kept in memory only: after a reload an off-platoon member who was never
// re-seated is no longer listed, the same as removing them one seat at a time.
const BENCH_HOLD = new Map();

function clearUnitToBench(date, unitId) {
  const unit = unitById(unitId);
  if (!unit) return [];
  const rows = getAssignments(date, unitId);
  const moved = rows.filter((p) => p && !isAbsent(p));
  if (!moved.length) return [];
  if (!state.assignments[date]) state.assignments[date] = {};
  state.assignments[date][unitId] = markManual(rows.filter((p) => p && isAbsent(p)));
  if (!BENCH_HOLD.has(date)) BENCH_HOLD.set(date, new Set());
  const ids = [...new Set(moved.map((p) => p.id))];
  ids.forEach((id) => BENCH_HOLD.get(date).add(id));
  const names = ids.map((id) => employeeById(id)?.name || moved.find((p) => p.id === id)?.name || id);
  addAudit(`${unit.name} cleared to the Bench on ${formatDate(date)}: ${names.join(", ")}.`, currentUserName());
  return names;
}

function canManageStudentRiders() {
  const current = employeeById(state.currentUserId);
  return !!current && personCapabilities(current).includes("mof");
}

function studentRiderFlag(unit, date) {
  return (state.studentRiderFlags || []).find((item) => item.date === date && item.unitId === unit.id) || null;
}

function studentRiderControlHtml(unit, date) {
  if (isAdminUnit(unit)) return "";
  const assigned = studentRiderFlag(unit, date);
  const edit = canManageStudentRiders() && STUDENT_RIDERS_UI.show && state.currentView === "day" && usesSchedulerApi()
    ? `<button class="button button-secondary button-small seat-student-rider" data-student-unit="${unit.id}" data-student-date="${date}">${assigned ? "Edit student" : "Add student"}</button>`
    : "";
  return `${assigned ? '<span class="badge badge-soft">Student rider</span>' : ""}${edit}`;
}

// Week view: compact 7-column calendar grid
function renderWeekCalendar(dates) {
  const today = todayIso();
  const cols = dates.map((date) => {
    const shift = getShiftForDate(date);
    const alerts = getStaffingAlerts(date);
    const riskCount = alerts.filter((a) => a.level === "danger").length;
    const warnCount = alerts.filter((a) => a.level === "warning").length;
    const isToday = date === today;
    const isSelected = date === state.currentDate;
    const dayName = new Intl.DateTimeFormat("en-US", { weekday: "short" }).format(new Date(`${date}T12:00:00`));
    const dayNum = new Date(`${date}T12:00:00`).getDate();

    const activeUnits = unitsForDate(date);
    // Same count as the Day card and the Month table: covered required seats.
    const unitRows = activeUnits
      .map((unit) => {
        const s = unitDayStaffing(unit, date) || { filled: 0, required: 0, ok: true };
        return `<div class="cal-unit-row ${s.ok ? "cal-ok" : "cal-warn"}">
          <span class="cal-unit-name">${unit.name}</span>
          <span class="cal-unit-count">${s.filled}/${s.required}</span>
        </div>`;
      })
      .join("");

    return `
      <div class="cal-day-col ${isToday ? "is-today" : ""} ${isSelected ? "is-selected" : ""}">
        <button class="cal-day-head" data-nav-date="${date}">
          <span class="cal-weekday">${dayName}</span>
          <span class="cal-date-num">${dayNum}</span>
          <span class="shift-chip shift-${shift.toLowerCase()}">${shift}</span>
          ${riskCount > 0 ? `<span class="risk-chip">${riskCount} risk${riskCount > 1 ? "s" : ""}</span>` : ""}
          ${warnCount > 0 && riskCount === 0 ? `<span class="warn-chip">${warnCount} watch</span>` : ""}
        </button>
        <div class="cal-units">
          ${shift === "off" ? '<span class="cal-off-label">Off rotation</span>' : unitRows || '<span class="cal-off-label">No visible units</span>'}
        </div>
      </div>
    `;
  }).join("");

  return `<div class="week-calendar">${cols}</div>`;
}

// ─── Month staffing (design review phase 3) ───────────────────────────────────
// Units down the side (grouped by station, like the Day board), days across the
// top, and in every cell the unit's covered required seats over required seats:
// the same count the Day card's badge shows. Green = staffed, red = short, grey
// = the unit is not in service that day. Tap a cell (or a date) to open that
// day. "Names" swaps the counts for the crew's last names, like the old month
// sheet, for when you need WHO, not just how many.
const MONTH_UI_KEY = "d7fr-scheduler-month-names";
const MONTH_UI = { names: false };
try { MONTH_UI.names = localStorage.getItem(MONTH_UI_KEY) === "1"; } catch (e) { MONTH_UI.names = false; }

function unitDayStaffing(unit, date) {
  if (!unitRunsOn(unit, date)) return null;
  const people = getAssignments(date, unit.id);
  const positions = positionsForUnit(unit);
  if (!positions) {
    const present = people.filter((p) => !isAbsent(p));
    const required = unit.minStaff || 0;
    return { filled: Math.min(present.length, required), required, ok: present.length >= required, people: present };
  }
  const { seats } = assignPeopleToSeats(unit.type, people, unit, date);
  const required = seats.filter((s) => seatIsRequired(s.pos));
  const filled = required.filter((s) => s.covered).length;
  const seated = [];
  seats.forEach((s) => s.people.forEach((p) => { if (!seated.includes(p)) seated.push(p); }));
  return { filled, required: required.length, ok: filled >= required.length, people: seated };
}

function lastName(name) {
  const parts = String(name || "").trim().split(/\s+/);
  return parts.length > 1 ? parts[parts.length - 1] : parts[0] || "";
}

function renderMonthCalendar(dates) {
  const today = todayIso();
  const units = operationsUnits().filter((unit) => dates.some((date) => unitRunsOn(unit, date)));
  const groups = new Map();
  units.sort(byBoardOrder).forEach((unit) => {
    const station = printStationOf(unit) || "Other";
    if (!groups.has(station)) groups.set(station, []);
    groups.get(station).push(unit);
  });
  const stations = [...groups.keys()].sort((a, b) => (a === "Other") - (b === "Other")
    || String(a).localeCompare(String(b), undefined, { numeric: true }));

  const staffing = new Map();   // `${unitId}|${date}` -> result, computed once
  units.forEach((unit) => dates.forEach((date) => staffing.set(`${unit.id}|${date}`, unitDayStaffing(unit, date))));
  const shortByDate = new Map(dates.map((date) => [date,
    units.filter((unit) => { const s = staffing.get(`${unit.id}|${date}`); return s && !s.ok; }).length]));

  const dow = ["S", "M", "T", "W", "T", "F", "S"];
  const colClass = (date) => `${date === today ? " is-today" : ""}${date === state.currentDate ? " is-selected" : ""}`;
  const head = `
    <tr class="mx-dow"><th scope="col" class="mx-unit-head"></th>${dates.map((date) =>
      `<th scope="col" class="${colClass(date)}">${dow[new Date(`${date}T12:00:00`).getDay()]}</th>`).join("")}</tr>
    <tr class="mx-date"><th scope="col" class="mx-unit-head">Unit</th>${dates.map((date) =>
      `<th scope="col" class="${colClass(date)}"><button type="button" data-nav-date="${date}" aria-label="Open ${formatDate(date)}">${Number(date.slice(8))}</button></th>`).join("")}</tr>
    <tr class="mx-platoon"><th scope="row" class="mx-unit-head">Platoon</th>${dates.map((date) => {
      const shift = getShiftForDate(date);
      return `<td class="${colClass(date)}"><span class="shift-chip shift-${escapeHtml(String(shift).toLowerCase())}">${shift === "off" ? "·" : escapeHtml(shift)}</span></td>`;
    }).join("")}</tr>`;

  const body = stations.map((station) => {
    const label = station === "Other" ? "Other units" : `Station ${station}`;
    const rows = groups.get(station).map((unit) => `<tr>
        <th scope="row" class="mx-unit">${escapeHtml(unit.name)}</th>${dates.map((date) => {
          const s = staffing.get(`${unit.id}|${date}`);
          if (!s) return `<td class="mx-cell is-off${colClass(date)}"><span aria-label="${escapeHtml(unit.name)} not in service ${formatDate(date)}">–</span></td>`;
          const state_ = s.ok ? "is-ok" : "is-short";
          // A person working split blocks in two seats is listed once.
          const seen = new Set();
          const names = s.people.filter((p) => {
            const key = p.id || p.employeeId || p.name;
            if (!key || seen.has(key)) return false;
            seen.add(key);
            return true;
          }).map((p) => lastName(p.name)).filter(Boolean);
          const content = MONTH_UI.names
            ? (names.length ? names.map((n) => `<span>${escapeHtml(n)}</span>`).join("") : "<span>—</span>")
            : `${s.filled}/${s.required}`;
          const aria = `${unit.name}, ${formatDate(date)}: ${s.filled} of ${s.required} required seats covered${s.ok ? "" : " (short)"}`;
          return `<td class="mx-cell ${state_}${colClass(date)}"><button type="button" data-nav-date="${date}" aria-label="${escapeHtml(aria)}" title="${escapeHtml(names.join(", ") || "No crew")}">${content}</button></td>`;
        }).join("")}</tr>`).join("");
    return `<tr class="mx-station"><th scope="rowgroup" colspan="${dates.length + 1}">${escapeHtml(label)}</th></tr>${rows}`;
  }).join("");

  const foot = `<tr class="mx-short"><th scope="row" class="mx-unit-head">Short</th>${dates.map((date) => {
      const n = shortByDate.get(date);
      return `<td class="${colClass(date)}${n ? " has-short" : ""}">${n ? n : "✓"}</td>`;
    }).join("")}</tr>`;

  const shortDays = [...shortByDate.values()].filter(Boolean).length;
  return `
    <div class="month-staffing">
      <div class="mx-toolbar">
        <p class="helper-text">${shortDays ? `<strong class="mx-short-count">${shortDays} day${shortDays === 1 ? "" : "s"} with a unit short</strong> · ` : "Every unit staffed to required · "}tap a cell to open that day</p>
        <div class="mx-mode" role="group" aria-label="Show in cells">
          <button type="button" data-month-mode="counts" aria-pressed="${!MONTH_UI.names}">Counts</button>
          <button type="button" data-month-mode="names" aria-pressed="${MONTH_UI.names}">Names</button>
        </div>
      </div>
      <div class="mx-scroll">
        <table class="mx-table${MONTH_UI.names ? " is-names" : ""}">
          <thead>${head}</thead>
          <tbody>${body || `<tr><td colspan="${dates.length + 1}" class="empty-state">No units in service this month.</td></tr>`}</tbody>
          <tfoot>${foot}</tfoot>
        </table>
      </div>
      <p class="helper-text mx-legend"><span class="mx-key is-ok">2/2</span> staffed to required
        <span class="mx-key is-short">1/2</span> short <span class="mx-key is-off">–</span> not in service
        · counts are covered required seats, the same number as the Day card</p>
    </div>`;
}

function attachMonthModeEvents(root) {
  root?.querySelectorAll("[data-month-mode]").forEach((button) => {
    button.addEventListener("click", () => {
      MONTH_UI.names = button.dataset.monthMode === "names";
      try { localStorage.setItem(MONTH_UI_KEY, MONTH_UI.names ? "1" : "0"); } catch (e) { /* not remembered */ }
      render();
    });
  });
}

// ─── Events & Trades calendar (2026-12-12) ────────────────────────────────────
// A month grid fed by GET /api/scheduler/calendar/: department events synced
// from the events@d7fr.org mailbox, approved trades (pending ones too, for
// officers -- the server decides), and how many members offered availability
// each day. Read-only; tapping a date opens that day on the board.
const CALENDAR_DATA = { key: "", status: "idle", data: null, loadedAt: 0 };
const CALENDAR_STALE_MS = 5 * 60 * 1000;   // events sync every 15 min server-side

function calendarApiUrl(start, end) {
  return `${window.APP_CONFIG.schedulerApiUrl.replace(/\/$/, "")}/api/scheduler/calendar/?start=${start}&end=${end}`;
}

// A stale refresh keeps showing the old month until the new one arrives.
async function loadCalendarMonth(start, end, keepShowing = false) {
  const key = `${start}|${end}`;
  if (keepShowing) CALENDAR_DATA.loadedAt = Date.now();
  else Object.assign(CALENDAR_DATA, { key, status: "loading", data: null });
  try {
    const response = await fetch(calendarApiUrl(start, end), { headers: await schedulerApiHeaders() });
    if (!response.ok) throw new Error(`Calendar load failed with status ${response.status}`);
    const data = await response.json();
    if (CALENDAR_DATA.key !== key) return;
    Object.assign(CALENDAR_DATA, { status: "ready", data, loadedAt: Date.now() });
  } catch (error) {
    console.warn(error);
    if (CALENDAR_DATA.key === key) CALENDAR_DATA.status = "error";
  }
  if (state.currentView === "calendar") render();
}

const AVAILABILITY_LABELS = { general: "Callback", tifmas: "TIFMAS", emtf: "EMTF", rescue: "RESCUE" };

function availabilityLabel(key) {
  const [team, purpose] = String(key).split(":");
  const name = AVAILABILITY_LABELS[team] || team;
  return purpose === "backfill" ? `${name} OT` : name;
}

function calendarEventTime(event) {
  if (event.allDay) return "All day";
  const match = /T(\d{2}):(\d{2})/.exec(event.start || "");
  return match ? `${match[1]}${match[2]}` : "";
}

// Groups the API payload by Central date. Multi-day events land on each day.
function calendarItemsByDate(data, dates) {
  const byDate = new Map(dates.map((date) => [date, { events: [], trades: [], availability: [] }]));
  (data?.events || []).forEach((event) => {
    dates.forEach((date) => {
      if (date >= event.startDate && date <= event.endDate) byDate.get(date).events.push(event);
    });
  });
  (data?.trades || []).forEach((trade) => byDate.get(trade.date)?.trades.push(trade));
  Object.entries(data?.availability || {}).forEach(([date, counts]) => {
    const day = byDate.get(date);
    if (day) day.availability = Object.entries(counts).map(([key, count]) => ({ key, label: availabilityLabel(key), count }));
  });
  return byDate;
}

function renderEventsCalendar(dates) {
  if (!usesSchedulerApi()) {
    return `<p class="empty-state">The calendar needs the scheduler server.</p>`;
  }
  const start = dates[0];
  const end = dates[dates.length - 1];
  const key = `${start}|${end}`;
  const stale = CALENDAR_DATA.status === "ready" && Date.now() - CALENDAR_DATA.loadedAt > CALENDAR_STALE_MS;
  if (CALENDAR_DATA.key !== key || CALENDAR_DATA.status === "idle" || stale) {
    if (!stale) Object.assign(CALENDAR_DATA, { key, status: "loading", data: null });
    loadCalendarMonth(start, end, stale);
  }
  if (CALENDAR_DATA.status === "loading" || CALENDAR_DATA.key !== key) {
    return `<p class="helper-text" role="status">Loading calendar…</p>`;
  }
  if (CALENDAR_DATA.status === "error") {
    return `<p class="empty-state">Couldn't load the calendar. <button type="button" class="button button-secondary" data-calendar-retry>Try again</button></p>`;
  }

  const today = todayIso();
  const byDate = calendarItemsByDate(CALENDAR_DATA.data, dates);
  const openSeats = calendarOpenSeats(dates, today);
  openSeats.forEach((count, date) => { byDate.get(date).openSeats = count; });
  // The selected day is the toolbar date, so the arrows, Today and the date
  // picker all move it. Outside the shown month it falls back to the 1st.
  const selected = byDate.has(state.currentDate) ? state.currentDate : start;
  const views = new Map(dates.map((date) => [date, calendarDayView(byDate.get(date), CALENDAR_UI.filter)]));
  const pendingNote = CALENDAR_DATA.data?.pendingTradesShown ? " · pending trades shown to officers only" : "";
  return `
    <div class="events-calendar">
      <div class="ec-toolbar">
        <h3 class="ec-month">${escapeHtml(calendarMonthLabel(start))}</h3>
        ${calendarFilterHtml()}
      </div>
      <div class="ec-layout">
        ${calendarGridHtml(dates, views, selected, today)}
        ${calendarLegendHtml()}
      </div>
      ${calendarAgendaHtml(dates, views, selected, today)}
      <p class="helper-text">Events from events@d7fr.org${pendingNote} · shift tours are shown by the A/B/C chip</p>
    </div>`;
}

// ─── Calendar: month grid (desktop), week strip + agenda (phone) ─────────────
// Design review 2026-12-16, option A + C (the user chose A for desktop so each
// day's items show without clicking). Each cell lists its items one line each
// with "+N more"; clicking a day opens it on the board. Under 700px the grid
// becomes a week strip and a day-by-day list (CSS picks which one shows).
const CALENDAR_UI = { filter: "all" };
const CALENDAR_FILTERS = [["all", "All"], ["events", "Events"], ["trades", "Trades"], ["availability", "Callback"], ["open-ot", "Open OT"]];

// "A Tour", "B shift tour"...: the events mailbox repeats the platoon on duty as
// an all-day event every day. The A/B/C chip already says it, so these were
// almost half of everything the month showed (31 of 66 in Dec 2026).
function isShiftTourEvent(event) {
  return /^\s*[abc][\s-]*(shift\s*)?tour\s*$/i.test(String(event?.subject || ""));
}

// "approved" | "pending" (a partner accepted, waiting on an officer) | "open"
// (posted to the board, nobody has taken it).
function calendarTradeState(trade) {
  if (trade.status === "approved") return "approved";
  return trade.coveredBy ? "pending" : "open";
}

function calendarTradeLabel(trade) {
  return trade.coveredBy ? `${lastName(trade.coveredBy)} for ${lastName(trade.requester)}` : `${lastName(trade.requester)} · open`;
}

// An empty or unloaded date is not evidence that the whole roster is vacant.
// Compute the month once; the same counts feed the grid and the phone agenda.
function calendarOpenSeats(dates, today) {
  const counts = new Map();
  if (!dates.length) return counts;
  const eligibleDates = new Set(dates.filter((date) => date >= today &&
    Object.values(state.assignments?.[date] || {}).some((rows) => Array.isArray(rows) && rows.some((row) => row && row.id))));
  if (!eligibleDates.size) return counts;
  const supervisor = state.currentRole === "supervisor";
  const me = state.currentUserId;
  coverageGaps(dates[0], dates.length).forEach((gap) => {
    if (!eligibleDates.has(gap.date)) return;
    if (!supervisor && !canApplyToGap(gap, me) && !(gap.post?.applicants || []).includes(me)) return;
    counts.set(gap.date, (counts.get(gap.date) || 0) + 1);
  });
  return counts;
}

// One day's items after the tour rule and the filter. Pending trades sort first
// so an officer's eye lands on what needs approving.
function calendarDayView(day, filter = "all") {
  const show = (kind) => filter === "all" || filter === kind;
  const order = { pending: 0, open: 1, approved: 2 };
  return {
    events: show("events") ? (day?.events || []).filter((event) => !isShiftTourEvent(event)) : [],
    trades: show("trades") ? [...(day?.trades || [])].sort((a, b) => order[calendarTradeState(a)] - order[calendarTradeState(b)]) : [],
    availability: show("availability") ? day?.availability || [] : [],
    openSeats: show("open-ot") ? day?.openSeats || 0 : 0,
  };
}

function calendarMonthLabel(date) {
  return new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric" }).format(new Date(`${date}T12:00:00`));
}

function calendarLongDate(date) {
  return new Intl.DateTimeFormat("en-US", { weekday: "long", month: "short", day: "numeric" }).format(new Date(`${date}T12:00:00`));
}

function calendarShiftChip(date) {
  const shift = String(getShiftForDate(date) || "off");
  const label = shift === "off" ? "Off" : shift;
  return `<span class="shift-chip shift-${escapeHtml(shift.toLowerCase())}" title="${escapeHtml(shift === "off" ? "No platoon" : `${shift} shift on duty`)}">${escapeHtml(label)}</span>`;
}

function calendarFilterHtml() {
  return `<div class="ec-filter" role="group" aria-label="Show on the calendar">${CALENDAR_FILTERS.map(([key, label]) =>
    `<button type="button" class="ec-filter-btn${CALENDAR_UI.filter === key ? " is-active" : ""}" data-cal-filter="${key}" aria-pressed="${CALENDAR_UI.filter === key}">${label}</button>`).join("")}</div>`;
}

// Cell items in priority order: trades waiting on someone first (so "+N more"
// never hides a pending trade from an officer), then events, then approved
// trades. Callback sign-ups get their own line at the foot of the cell.
const CALENDAR_CELL_ITEMS = 4;

function calendarCellItems(view) {
  const waiting = view.trades.filter((t) => calendarTradeState(t) !== "approved");
  const approved = view.trades.filter((t) => calendarTradeState(t) === "approved");
  const tradeLine = (trade) => {
    const tradeState = calendarTradeState(trade);
    const icon = { approved: "⇄", pending: "⏳", open: "○" }[tradeState];
    return `<span class="ec-line is-trade is-${tradeState}" title="${escapeHtml([calendarTradeLabel(trade), trade.unit, tradeState].filter(Boolean).join(" · "))}"><span class="ec-line-time" aria-hidden="true">${icon}</span><span class="ec-line-text">${escapeHtml(calendarTradeLabel(trade))}${trade.unit ? ` · ${escapeHtml(trade.unit)}` : ""}</span></span>`;
  };
  const eventLine = (event) => `<span class="ec-line is-event${event.allDay ? " is-allday" : ""}" title="${escapeHtml([event.subject, event.location].filter(Boolean).join(" · "))}"><span class="ec-line-time">${escapeHtml(calendarEventTime(event))}</span><span class="ec-line-text">${escapeHtml(event.subject)}</span></span>`;
  return [...waiting.map(tradeLine), ...view.events.map(eventLine), ...approved.map(tradeLine)];
}

function calendarGridHtml(dates, views, selected, today) {
  const lead = new Date(`${dates[0]}T12:00:00`).getDay();
  const blanks = Array.from({ length: lead }, () => `<div class="ec-day is-blank" aria-hidden="true"></div>`).join("");
  const cells = dates.map((date) => {
    const view = views.get(date);
    const items = calendarCellItems(view);
    const max = view.availability.length ? CALENDAR_CELL_ITEMS - 1 : CALENDAR_CELL_ITEMS;
    // Show all when only one would be hidden: "+1 more" takes the same room.
    const shown = items.length > max ? items.slice(0, max - 1) : items;
    const more = items.length - shown.length;
    const callback = view.availability.length
      ? `<span class="ec-line is-avail"><span class="ec-line-time" aria-hidden="true">☎</span><span class="ec-line-text">${escapeHtml(view.availability.map((a) => `${a.label} ${a.count}`).join(" · "))}</span></span>` : "";
    const classes = `ec-day${date === today ? " is-today" : ""}${date === selected ? " is-selected" : ""}${date < today ? " is-past" : ""}`;
    return `<div class="${classes}"><button type="button" class="ec-day-main" data-nav-date="${date}" aria-label="Open ${escapeHtml(formatDate(date))} on the board">
        <span class="ec-day-head"><span class="ec-num">${Number(date.slice(8))}</span>${date === today ? `<span class="ec-today-tag">Today</span>` : ""}${calendarShiftChip(date)}</span>
        ${shown.join("")}
        ${more ? `<span class="ec-more">+${more} more</span>` : ""}
        ${callback ? `<span class="ec-foot">${callback}</span>` : ""}
      </button>${view.openSeats ? calendarOpenSeatsButton(date, view.openSeats) : ""}</div>`;
  }).join("");
  const dow = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => `<div class="ec-dow">${d}</div>`).join("");
  return `<div class="ec-grid">${dow}${blanks}${cells}</div>`;
}

function calendarLegendHtml() {
  return `<p class="ec-legend" aria-hidden="true">
      <span class="ec-key is-approved">⇄ Approved trade</span>
      <span class="ec-key is-pending">⏳ Pending approval</span>
      <span class="ec-key is-open">○ Open on the board</span>
      <span class="ec-key is-avail">☎ Callback sign-ups</span>
      <span>Click a day to open it on the board.</span></p>`;
}

function calendarEventItemHtml(event) {
  const title = event.link ? `<a href="${escapeHtml(event.link)}" target="_blank" rel="noopener">${escapeHtml(event.subject)}</a>` : escapeHtml(event.subject);
  return `<li class="ec-item is-event${event.allDay ? " is-allday" : ""}">
      <span class="ec-item-time">${escapeHtml(calendarEventTime(event))}</span>
      <span class="ec-item-body"><span class="ec-item-title">${title}</span>${event.location ? `<span class="ec-item-sub">${escapeHtml(event.location)}</span>` : ""}</span>
    </li>`;
}

function calendarTradeItemHtml(trade) {
  const tradeState = calendarTradeState(trade);
  const word = { approved: "Approved", pending: "Pending approval", open: "Open on the trade board" }[tradeState];
  const sub = [trade.unit, trade.role, word].filter(Boolean).join(" · ");
  return `<li class="ec-item is-trade is-${tradeState}">
      <span class="ec-item-time" aria-hidden="true">${{ approved: "⇄", pending: "⏳", open: "○" }[tradeState]}</span>
      <span class="ec-item-body"><span class="ec-item-title">${escapeHtml(calendarTradeLabel(trade))}</span><span class="ec-item-sub">${escapeHtml(sub)}</span></span>
    </li>`;
}

function calendarAvailabilityItemHtml(list) {
  const total = list.reduce((sum, a) => sum + a.count, 0);
  return `<li class="ec-item is-avail">
      <span class="ec-item-time" aria-hidden="true">☎</span>
      <span class="ec-item-body"><span class="ec-item-title">${total} signed up for callback</span><span class="ec-item-sub">${escapeHtml(list.map((a) => `${a.count} ${a.label}`).join(" · "))}</span></span>
    </li>`;
}

function calendarOpenSeatsButton(date, count) {
  const label = `${count} open OT seat${count === 1 ? "" : "s"}`;
  return `<button type="button" class="ec-open-ot" data-calendar-coverage="${date}" aria-label="${label} on ${escapeHtml(formatDate(date))}; open Coverage">${label} ›</button>`;
}

function calendarDayItemsHtml(view, date) {
  const items = [
    ...view.events.map(calendarEventItemHtml),
    ...view.trades.map(calendarTradeItemHtml),
    ...(view.availability.length ? [calendarAvailabilityItemHtml(view.availability)] : []),
    ...(view.openSeats ? [`<li class="ec-item is-open-ot">${calendarOpenSeatsButton(date, view.openSeats)}</li>`] : []),
  ];
  return items.length ? `<ul class="ec-items">${items.join("")}</ul>` : `<p class="ec-empty">Nothing scheduled.</p>`;
}

// Phone: a week strip (the selected day's week) and that week's days as a
// list. Days of the week that fall in another month are dimmed and, when
// tapped, move the calendar to that month.
function calendarAgendaHtml(dates, views, selected, today) {
  // Sunday-first, like the month grid (startOfWeek() is Monday-first).
  const sunday = addDays(selected, -new Date(`${selected}T12:00:00`).getDay());
  const week = Array.from({ length: 7 }, (_, i) => addDays(sunday, i));
  const strip = week.map((date) => {
    const view = views.get(date);
    const dots = view ? [view.events.length && "is-event", view.trades.length && "is-trade", view.availability.length && "is-avail", view.openSeats && "is-open-ot"].filter(Boolean) : [];
    const classes = `ec-strip-day${date === selected ? " is-selected" : ""}${date === today ? " is-today" : ""}${view ? "" : " is-other-month"}`;
    return `<button type="button" class="${classes}" data-cal-select="${date}" aria-pressed="${date === selected}" aria-label="${escapeHtml(formatDate(date))}">
        <span class="ec-strip-dow">${"SMTWTFS"[new Date(`${date}T12:00:00`).getDay()]}</span>
        <span class="ec-strip-num">${Number(date.slice(8))}</span>
        ${calendarShiftChip(date)}
        <span class="ec-dots">${dots.map((d) => `<i class="${d}"></i>`).join("")}</span>
      </button>`;
  }).join("");
  const days = week.filter((date) => views.has(date)).map((date) => `
      <section class="ec-agenda-day${date === selected ? " is-selected" : ""}">
        <h4>${date === today ? "Today · " : ""}${escapeHtml(formatDate(date).replace(/, \d{4}$/, ""))} ${calendarShiftChip(date)}
          <button type="button" class="ec-agenda-open" data-nav-date="${date}">Open day ›</button></h4>
        ${calendarDayItemsHtml(views.get(date), date)}
      </section>`).join("");
  return `<div class="ec-agenda">
      <div class="ec-strip">${strip}</div>
      ${days}
    </div>`;
}

function openCalendarCoverage(date) {
  state.coverageShift = "all";
  state.coverageStartDate = date;
  state.coverageOpenDates = [date];
  renderCoveragePanel();
  selectDrawerTab("coverage");
  setDrawerOpen(true);
  const summary = dom["coverage-list"]?.querySelector(`[data-coverage-date="${date}"] summary`);
  summary?.scrollIntoView?.({ block: "nearest" });
  summary?.focus?.();
}

function attachCalendarSelectEvents(root) {
  root?.querySelectorAll("[data-calendar-coverage]").forEach((button) => {
    button.addEventListener("click", () => openCalendarCoverage(button.dataset.calendarCoverage));
  });
  root?.querySelectorAll("[data-cal-select]").forEach((button) => {
    button.addEventListener("click", () => {
      state.currentDate = button.dataset.calSelect;
      render();
    });
  });
  root?.querySelectorAll("[data-cal-filter]").forEach((button) => {
    button.addEventListener("click", () => {
      CALENDAR_UI.filter = button.dataset.calFilter;
      render();
    });
  });
}

function attachCalendarRetryEvents(root) {
  root?.querySelectorAll("[data-calendar-retry]").forEach((button) => {
    button.addEventListener("click", () => {
      CALENDAR_DATA.status = "idle";
      render();
    });
  });
}

// ─── Daily worksheet (design review phase 4) ──────────────────────────────────
// The day as a dense table, for checking payroll, hours and notes: one row per
// assigned block, every open required window, and everyone off this tour. It
// reads the same seat model as the Day board (assignPeopleToSeats), so the two
// always agree. Moving people stays on the board; here a supervisor can set
// pay codes and radios in place (always shown here -- this IS the payroll
// view), and "Open on board" jumps to the Day view.
function worksheetRowsForDate(date) {
  const rows = [];
  const groups = new Map();
  unitsForDate(date).forEach((unit) => {
    const station = printStationOf(unit) || "Other";
    if (!groups.has(station)) groups.set(station, []);
    groups.get(station).push(unit);
  });
  const stations = [...groups.keys()].sort((a, b) => (a === "Other") - (b === "Other")
    || String(a).localeCompare(String(b), undefined, { numeric: true }));
  stations.forEach((station) => {
    groups.get(station).forEach((unit) => {
      const tour = unitTourMinutes(unit);
      const people = getAssignments(date, unit.id);
      const positions = positionsForUnit(unit);
      const base = { station, unit };
      if (!positions) {
        people.filter((p) => !isAbsent(p)).forEach((person) =>
          rows.push({ ...base, kind: "assigned", pos: { label: person.title || "Crew", role: "" }, person, block: blockOf(person, tour) }));
        return;
      }
      const { seats, extra, off } = assignPeopleToSeats(unit.type, people, unit, date);
      seats.forEach((seat) => {
        seat.people.forEach((person) => rows.push({ ...base, kind: "assigned", pos: seat.pos, person, block: blockOf(person, tour) }));
        if (seatIsRequired(seat.pos)) {
          seat.gaps.forEach((gap) => rows.push({ ...base, kind: "open", pos: seat.pos, person: null, block: gap }));
        }
      });
      (extra || []).forEach((person) => rows.push({ ...base, kind: "assigned", pos: { label: "Extra rider", role: "" }, person, block: blockOf(person, tour) }));
      (off || []).forEach((person) => rows.push({ ...base, kind: "off", pos: { label: "Off", role: "" }, person, block: blockOf(person, tour) }));
    });
  });
  return rows;
}

function renderWorksheet(date) {
  const isSupervisor = state.currentRole === "supervisor";
  const rows = worksheetRowsForDate(date);
  const onDuty = rows.filter((r) => r.kind === "assigned");
  const hours = onDuty.reduce((sum, r) => sum + (r.block.end - r.block.start), 0) / 60;
  const open = rows.filter((r) => r.kind === "open").length;
  const offCount = rows.filter((r) => r.kind === "off").length;
  let lastStation = null;
  let lastUnit = null;
  const body = rows.map((row) => {
    const { unit, person, pos, block, kind } = row;
    let stationRow = "";
    if (row.station !== lastStation) {
      lastStation = row.station;
      const label = row.station === "Other" ? "Other units" : `Station ${row.station}`;
      stationRow = `<tr class="ws-station"><th colspan="10" scope="rowgroup">${escapeHtml(label)}</th></tr>`;
    }
    const firstOfUnit = unit.id !== lastUnit;
    lastUnit = unit.id;
    const start = minuteToTimeValue(block.start, unit);
    const end = minuteToTimeValue(block.end, unit);
    const hrs = ((block.end - block.start) / 60).toFixed(1).replace(/\.0$/, "");
    const unitCell = `<td class="ws-unit">${firstOfUnit ? `<button type="button" class="ws-unit-link" data-nav-date="${date}" title="Open ${escapeHtml(unit.name)} on the board">${escapeHtml(unit.name)}</button>` : ""}</td>`;
    const search = escapeHtml([unit.name, pos.label, person?.name, person?.title, person?._pay, person?._off].filter(Boolean).join(" ").toLowerCase());
    if (kind === "open") {
      return `${stationRow}<tr class="ws-row is-open${firstOfUnit ? " is-first" : ""}" data-ws-search="${search} open">
          ${unitCell}<td>${escapeHtml(pos.label)}</td><td colspan="2"><span class="ws-open">Open</span></td>
          <td class="ws-num">${start}</td><td class="ws-num">${end}</td><td class="ws-num">${hrs}</td><td></td><td></td>
          <td class="ws-notes">${escapeHtml(seatNeedLabel(pos) ? `Needs ${seatNeedLabel(pos)}` : "Any qualified member")}</td></tr>`;
    }
    if (kind === "off") {
      const note = [absenceLabel(person._off), person._offNote].filter(Boolean).join(" — ");
      return `${stationRow}<tr class="ws-row is-off${firstOfUnit ? " is-first" : ""}" data-ws-search="${search} off">
          ${unitCell}<td>Off</td><td class="ws-name">${escapeHtml(person.name)}</td><td>${escapeHtml(person.title || "")}</td>
          <td class="ws-num">${start}</td><td class="ws-num">${end}</td><td class="ws-num">${hrs}</td>
          <td><span class="pay-chip">${escapeHtml(person._off || "")}</span></td><td></td><td class="ws-notes">${escapeHtml(note)}</td></tr>`;
    }
    const pay = payCodeBlockHtml(person, unit, date, isSupervisor, true);
    const radio = pos.role ? seatRadioHtml(pos, unit, date, isSupervisor, true) : "";
    const notes = [
      person._paid ? `Trade · paid to ${employeeById(person._paid)?.name || "another member"}` : "",
      !isSupervisor && person._payNote ? person._payNote : "",
    ].filter(Boolean).join(" · ");
    return `${stationRow}<tr class="ws-row${firstOfUnit ? " is-first" : ""}" data-ws-search="${search}">
        ${unitCell}<td>${escapeHtml(pos.label)}</td><td class="ws-name">${escapeHtml(person.name)}</td><td>${escapeHtml(person.title || "")}</td>
        <td class="ws-num">${start}</td><td class="ws-num">${end}</td><td class="ws-num">${hrs}</td>
        <td class="ws-pay">${pay}</td><td class="ws-radio">${radio}</td><td class="ws-notes">${escapeHtml(notes)}</td></tr>`;
  }).join("");
  return `
    <section class="worksheet">
      <div class="ws-toolbar">
        <p class="helper-text ws-totals"><strong>${onDuty.length}</strong> on duty · <strong>${hours.toFixed(1).replace(/\.0$/, "")}</strong> hours
          ${open ? ` · <strong class="ws-open-count">${open} open</strong>` : ""} · ${offCount} off this tour</p>
        <label class="ws-filter"><span class="visually-hidden">Filter the worksheet</span>
          <input type="search" id="ws-filter" placeholder="Filter: name, unit, pay code…" autocomplete="off"></label>
      </div>
      <div class="ws-scroll">
        <table class="ws-table">
          <thead><tr>
            <th scope="col">Unit</th><th scope="col">Seat</th><th scope="col">Name</th><th scope="col">Rank</th>
            <th scope="col" class="ws-num">Start</th><th scope="col" class="ws-num">End</th><th scope="col" class="ws-num">Hours</th>
            <th scope="col">Pay code${isSupervisor ? " / note" : ""}</th><th scope="col">Radio</th><th scope="col">Notes</th>
          </tr></thead>
          <tbody>${body || '<tr><td colspan="10" class="empty-state">No units in service on this day.</td></tr>'}</tbody>
        </table>
      </div>
      <p class="helper-text ws-empty hidden" id="ws-empty">No rows match the filter.</p>
    </section>`;
}

function attachWorksheetEvents(root) {
  const input = root?.querySelector("#ws-filter");
  if (!input) return;
  input.addEventListener("input", () => {
    const q = input.value.trim().toLowerCase();
    let shown = 0;
    root.querySelectorAll(".ws-row").forEach((row) => {
      const match = !q || (row.dataset.wsSearch || "").includes(q);
      row.classList.toggle("hidden", !match);
      if (match) shown += 1;
    });
    root.querySelectorAll(".ws-station").forEach((head) => head.classList.toggle("hidden", !!q));
    root.querySelector("#ws-empty")?.classList.toggle("hidden", shown > 0);
  });
}

function renderUnitCard(unit, date, activeShift) {
  const people = getAssignments(date, unit.id);
  // The truck is in service on any date it's shown; the platoon on duty staffs it.
  const isActive = unitRunsOn(unit, date);
  const isSupervisor = state.currentRole === "supervisor";
  const positions = positionsForUnit(unit);

  // --- Unlisted unit type: keep the simple single-dropdown + list behavior. ---
  if (!positions) {
    const booked = assignedEmployeeIdsForDate(date);
    const base = eligibleEmployeesForDate(date);
    const options = base
      .filter((e) => !booked.has(e.id))
      .map((e) => `<option value="${e.id}">${escapeHtml(e.name)} (${e.shift || "?"})</option>`)
      .join("");
    const staffingOk = people.length >= (unit.minStaff || 0);
    const cls = !isActive ? "badge-soft" : staffingOk ? "badge-success" : "badge-danger";
    const lbl = !isActive ? "Off rotation" : staffingOk ? "Staffed" : "Needs attention";
    const rows = people.map((p) => seatRowHtml({ label: p.title || "Crew", cap: null }, p, unit, date, isSupervisor, false, p.title || "Crew")).join("");
    return `
    <section class="unit-card" data-apparatus="${escapeHtml(unit.type || "")}">
      <div class="unit-card-header">
        <div class="unit-title"><h3>${escapeHtml(unit.name)}</h3><span class="unit-type-tag">${escapeHtml(unit.type || "Unit")}</span></div>
        <div class="unit-card-actions">
          <span class="badge ${cls}" title="${lbl}">${isActive ? `${people.length}/${unit.minStaff || 0}` : lbl}</span>
          ${unitServiceControlHtml(unit, date)}
          ${studentRiderControlHtml(unit, date)}
          ${unitClearControlHtml(unit, date)}
        </div>
      </div>
      <div class="seat-list">${rows || `<div class="empty-state">No assignment on this date.</div>`}
        ${isSupervisor ? `<div class="seat-row seat-optional"><span class="seat-label">Add personnel</span>
          <select class="assignment-select" data-date="${date}" data-unit="${unit.id}"><option value="">— choose —</option>${options}</select></div>` : ""}
      </div>
    </section>`;
  }

  // --- Seat-based units (Engine, Ladder, Medic, ...) ---
  const { seats, extra, off } = assignPeopleToSeats(unit.type, people, unit, date);
  const requiredSeats = seats.filter((s) => seatIsRequired(s.pos));
  const optionalSeats = seats.filter((s) => !seatIsRequired(s.pos));
  // Covered, not merely occupied: a required seat with four of twenty-four hours
  // filled does not count toward "Staffed".
  const requiredFilled = requiredSeats.filter((s) => s.covered).length;
  const requiredCount = requiredSeats.length;
  const optionalFilled = optionalSeats.filter((s) => s.person).length;
  const fullyStaffed = requiredFilled >= requiredCount;

  const statusClass = !isActive ? "badge-soft" : fullyStaffed ? "badge-success" : "badge-danger";
  const statusLabel = !isActive ? "Off rotation" : fullyStaffed ? "Staffed" : "Needs attention";

  // Required seats always render (person or dropdown). Filled optional seats
  // render; then one "additional" dropdown while optional capacity remains.
  let rowsHtml = "";
  seats.forEach((s) => {
    if (seatIsRequired(s.pos) || s.person) {
      rowsHtml += seatSectionHtml(s, unit, date, isSupervisor);
    }
  });
  const optionalLeft = optionalSeats.length - optionalFilled;
  if (isSupervisor && optionalLeft > 0) {
    // The "Add rider" row stands in for the next open rider seat, so dragging or
    // tap-moving someone onto it lands them in that seat (dropRole), while the
    // dropdown itself keeps its old, unpinned behaviour.
    const nextOpen = optionalSeats.find((s) => !s.person);
    rowsHtml += seatRowHtml(
      { label: "Additional personnel", cap: null, dropRole: nextOpen?.pos.role }, null, unit, date, isSupervisor, false,
      // Short on purpose: the label column is narrow on the compact board.
      `Add rider · ${optionalLeft} left`,
    );
  }
  // Safety net: anyone assigned who didn't fit a seat still shows (removable).
  extra.forEach((p) => {
    rowsHtml += seatRowHtml({ label: "Extra", cap: null }, p, unit, date, isSupervisor, false, "Extra rider");
  });
  // Who is OFF is NOT listed here any more (#298): a member on PTO used to stay
  // grouped under their old apparatus, which kept a name on a rig they were not
  // covering. They now collect in the "Off this tour" panel at the bottom of the
  // day view (offBoardHtml). Staffing math is unchanged -- assignPeopleToSeats
  // already kept absences out of the seats; the card just says how many are off.
  const offCount = (off || []).length;

  const totalSeats = positions.length;
  return `
    <section class="unit-card" data-apparatus="${escapeHtml(unit.type || "")}">
      <div class="unit-card-header">
        <div class="unit-title">
          <h3>${escapeHtml(unit.name)}</h3>
          <span class="unit-type-tag">${escapeHtml(unit.type || "Unit")}</span>
          <span class="unit-meta-note">up to ${totalSeats}</span>
          ${offCount ? `<span class="unit-off-count" title="Listed under Off this tour on the Bench">${offCount} off</span>` : ""}
        </div>
        <div class="unit-card-actions">
          <span class="badge ${statusClass}" title="${statusLabel}: ${requiredFilled} of ${requiredCount} required seats covered">${isActive ? `${requiredFilled}/${requiredCount} required` : statusLabel}</span>
          ${unitServiceControlHtml(unit, date)}
          ${studentRiderControlHtml(unit, date)}
          ${unitClearControlHtml(unit, date)}
        </div>
      </div>
      <div class="seat-list">
        ${rowsHtml || `<div class="empty-state">No positions defined for this unit.</div>`}
      </div>
    </section>
  `;
}

// ─── Unit Controls (Units tab) ────────────────────────────────────────────────

function renderUnitControls() {
  const supervisorLocked = !state.isAuthenticated || state.currentRole !== "supervisor";
  if (dom["add-special-assignment"]) {
    dom["add-special-assignment"].disabled = supervisorLocked || !usesSchedulerApi();
  }
  if (dom["cancel-special-assignment"]) {
    dom["cancel-special-assignment"].disabled = supervisorLocked || !usesSchedulerApi();
  }

  // Listed in the order they appear on the board, because that is the thing
  // being edited. Showing them in some other order and then offering "move up"
  // is how you end up moving the wrong truck.
  const ordered = [...state.units].sort(byBoardOrder);

  dom["unit-toggle-list"].innerHTML = ordered
    .map(
      (unit, index) => `
      <div class="toggle-item unit-edit-row">
        <div class="unit-order">
          <button class="button button-secondary button-small" data-unit-up="${unit.id}"
            ${index === 0 || supervisorLocked ? "disabled" : ""}
            aria-label="Move ${escapeHtml(unit.name)} up">↑</button>
          <button class="button button-secondary button-small" data-unit-down="${unit.id}"
            ${index === ordered.length - 1 || supervisorLocked ? "disabled" : ""}
            aria-label="Move ${escapeHtml(unit.name)} down">↓</button>
        </div>
        <div class="unit-edit-info">
          <strong>${unit.name}</strong>
          ${
            supervisorLocked || isSpecialAssignment(unit)
              ? `<p class="helper-text">${unit.type} • ${isSpecialAssignment(unit) ? `special assignment · ${unit.assignmentCategory || "other"}` : unit.onDemand ? "on demand" : "runs daily"}</p>`
              : `<select class="unit-type-select" data-unit-type="${unit.id}" title="Edit unit type">
                  ${unitTypes.map((t) => `<option value="${t}" ${t === unit.type ? "selected" : ""}>${t}</option>`).join("")}
                </select>
                <select class="unit-type-select" data-unit-class="${unit.id}" title="48hr rotation, or a 10hr Mon-Thu admin position">
                  <option value="operations" ${isAdminUnit(unit) ? "" : "selected"}>Operations — 48hr rotation</option>
                  <option value="admin" ${isAdminUnit(unit) ? "selected" : ""}>Admin / light duty — 10hr Mon-Thu</option>
                </select>`
          }
          ${!isAdminUnit(unit) && !isSpecialAssignment(unit) && !supervisorLocked ? `
          <div class="print-setup-row" style="display:flex;gap:0.75rem;align-items:center;flex-wrap:wrap;margin-top:0.35rem">
            <label style="display:flex;gap:0.35rem;align-items:center;white-space:nowrap">Station
              <input type="text" maxlength="40" style="width:5rem;min-width:0;flex:0 0 auto"
                data-unit-station="${unit.id}" value="${escapeHtml(unit.station || "")}"
                placeholder="${escapeHtml(unit.stationEffective || "auto")}"
                aria-label="Station for ${escapeHtml(unit.name)}" /></label>
            <label style="display:flex;gap:0.35rem;align-items:center;white-space:nowrap">Print group
              <select data-unit-printcat="${unit.id}" aria-label="Print category for ${escapeHtml(unit.name)}">
                <option value="">Auto (${escapeHtml(PRINT_CATEGORY_LABELS[unit.printCategoryEffective] || "by type")})</option>
                ${Object.entries(PRINT_CATEGORY_LABELS).map(([k, v]) => `<option value="${k}" ${unit.printCategory === k ? "selected" : ""}>${v}</option>`).join("")}
              </select></label>
          </div>` : ""}
          ${isAdminUnit(unit) ? `<p class="helper-text">${windowLabel({ start: 0, end: unitTourMinutes(unit) }, unit)} · ${durationLabel(unitTourMinutes(unit))} · Mon-Thu — kept off the operations board.</p>` : ""}
          ${crewBounds(unit) && !isAdminUnit(unit) && !isSpecialAssignment(unit) ? (supervisorLocked ? "" : `
          <div class="crew-size-row" style="display:flex;gap:0.75rem;align-items:center;flex-wrap:wrap;margin-top:0.35rem">
            <label style="display:flex;gap:0.35rem;align-items:center;white-space:nowrap">Min crew
              <input type="number" min="1" max="${CREW_LIMIT}" step="1" inputmode="numeric"
                style="width:4.5rem;min-width:0;flex:0 0 auto"
                data-unit-crew="${unit.id}" data-crew-field="min"
                value="${crewNumber(unit.crewMin) ?? ""}" placeholder="${crewBounds(unit).defaultMin}"
                aria-label="Minimum crew for ${escapeHtml(unit.name)}" /></label>
            <label style="display:flex;gap:0.35rem;align-items:center;white-space:nowrap">Max crew
              <input type="number" min="1" max="${CREW_LIMIT}" step="1" inputmode="numeric"
                style="width:4.5rem;min-width:0;flex:0 0 auto"
                data-unit-crew="${unit.id}" data-crew-field="max"
                value="${crewNumber(unit.crewMax) ?? ""}" placeholder="${crewBounds(unit).defaultMax}"
                aria-label="Maximum crew for ${escapeHtml(unit.name)}" /></label>
          </div>`) + `<p class="helper-text">${crewSummary(unit)}${supervisorLocked ? "" : " · blank = type default"}</p>` : ""}
        </div>
        <input type="checkbox" data-unit-toggle="${unit.id}" ${unit.visible ? "checked" : ""} ${supervisorLocked ? "disabled" : ""} aria-label="Show ${unit.name}" />
      </div>
    `,
    )
    .join("");

  // Board order. Moving a unit RENUMBERS the whole list 1..N rather than nudging
  // one number, so two units can never end up sharing a sort_order and falling
  // back to alphabetical -- which is what buried MOF115 at the bottom.
  const moveUnit = (unitId, delta) => {
    const list = [...state.units].sort(byBoardOrder);
    const from = list.findIndex((u) => u.id === unitId);
    const to = from + delta;
    if (from === -1 || to < 0 || to >= list.length) return;
    list.splice(to, 0, list.splice(from, 1)[0]);
    list.forEach((u, i) => { u.sortOrder = i + 1; });
    addAudit(`${unitLabel(unitId)} moved to position ${to + 1} on the board.`, currentUserName());
    render();
    persistAppState("Board order updated");
  };
  [...document.querySelectorAll("[data-unit-up]")].forEach((b) =>
    b.addEventListener("click", () => moveUnit(b.dataset.unitUp, -1)));
  [...document.querySelectorAll("[data-unit-down]")].forEach((b) =>
    b.addEventListener("click", () => moveUnit(b.dataset.unitDown, 1)));

  // Visibility toggles
  [...document.querySelectorAll("[data-unit-toggle]")].forEach((checkbox) => {
    checkbox.addEventListener("change", () => {
      const unit = state.units.find((item) => item.id === checkbox.dataset.unitToggle);
      if (!unit) return;
      const hiding = !checkbox.checked && unit.visible;
      if (hiding) {
        // Hiding a front-line truck is how "out of service" is recorded here. Offer
        // to release its crew from today forward instead of stranding them (#300).
        offerReleaseCrew(unit, crewOnUnitFrom(unit.id, todayIso()), "from today forward");
      }
      unit.visible = checkbox.checked;
      addAudit(`${unit.name} ${unit.visible ? "shown" : "hidden"} on schedule view.`, currentUserName());
      render();
      persistAppState("Unit visibility updated");
    });
  });

  // Type editing
  [...document.querySelectorAll("[data-unit-type]")].forEach((select) => {
    select.addEventListener("change", () => {
      const unit = state.units.find((item) => item.id === select.dataset.unitType);
      if (!unit) return;
      const oldType = unit.type;
      unit.type = select.value;
      addAudit(`${unit.name} type changed from ${oldType} to ${unit.type}.`, currentUserName());
      persistAppState("Unit type updated");
    });
  });

  // Crew size. Blank = the type default. A number below the qualification floor
  // (e.g. a Ladder min of 1 would make Driver/Engineer optional) is raised to the
  // floor WITH a message, rather than stored as a setting the board ignores.
  [...document.querySelectorAll("[data-unit-crew]")].forEach((input) => {
    input.addEventListener("change", () => {
      const unit = state.units.find((item) => item.id === input.dataset.unitCrew);
      const b = crewBounds(unit);
      if (!unit || !b) return;
      const isMin = input.dataset.crewField === "min";
      const raw = String(input.value || "").trim();
      let n = raw === "" ? null : crewNumber(raw);
      if (raw !== "" && n === null) {
        window.alert(`Crew size must be a whole number from 1 to ${CREW_LIMIT}, or blank for the ${unit.type} default.`);
        render();
        return;
      }
      const floor = isMin ? b.floorMin : b.floorMax;
      if (n !== null && n < floor) {
        window.alert(`${unit.name} can't go below ${floor}: ${b.locked.join(", ")} ${b.locked.length === 1 ? "is" : "are"} always ${isMin ? "required" : "on the card"}. Set to ${floor}.`);
        n = floor;
      }
      const otherMin = crewNumber(unit.crewMin);
      const otherMax = crewNumber(unit.crewMax);
      if (n !== null && isMin && otherMax !== null && n > otherMax) {
        window.alert(`Min crew (${n}) can't be more than max crew (${otherMax}). Raise max first.`);
        render();
        return;
      }
      if (n !== null && !isMin && otherMin !== null && n < otherMin) {
        window.alert(`Max crew (${n}) can't be less than min crew (${otherMin}). Lower min first.`);
        render();
        return;
      }
      const before = crewSummary(unit);
      unit[isMin ? "crewMin" : "crewMax"] = n;
      addAudit(`${unit.name} crew size changed: ${before} → ${crewSummary(unit)}.`, currentUserName());
      render();
      persistAppState("Crew size updated");
    });
  });

  // #302: station and print group. Blank = derive (vehicle station, call-sign
  // digits; type default), so the server's `printCategory`/`station` stay empty
  // unless somebody deliberately overrides.
  [...document.querySelectorAll("[data-unit-station]")].forEach((input) => {
    input.addEventListener("change", () => {
      const unit = state.units.find((item) => item.id === input.dataset.unitStation);
      if (!unit) return;
      unit.station = input.value.trim();
      addAudit(`${unit.name} print station set to ${unit.station || "auto"}.`, currentUserName());
      render();
      persistAppState("Unit station updated");
    });
  });
  [...document.querySelectorAll("[data-unit-printcat]")].forEach((select) => {
    select.addEventListener("change", () => {
      const unit = state.units.find((item) => item.id === select.dataset.unitPrintcat);
      if (!unit) return;
      unit.printCategory = select.value;
      addAudit(`${unit.name} print group set to ${PRINT_CATEGORY_LABELS[select.value] || "auto"}.`, currentUserName());
      render();
      persistAppState("Unit print group updated");
    });
  });

  // Operations vs admin. Switching to admin also sets the 10hr Mon-Thu shape, so
  // a half-configured admin unit -- one that reads as admin but still runs a
  // 24-hour tour every day -- is not something a supervisor can create by
  // accident. Switching back restores the operations tour.
  [...document.querySelectorAll("[data-unit-class]")].forEach((select) => {
    select.addEventListener("change", () => {
      const unit = state.units.find((item) => item.id === select.dataset.unitClass);
      if (!unit) return;
      const toAdmin = select.value === "admin";
      if (toAdmin && !window.confirm(
        `Make ${unit.name} an admin / light-duty position?\n\n` +
        `It becomes a 10-hour Monday-Thursday day and is removed from the daily ` +
        `operations board, the printed sheet, staffing alerts, and the overtime ` +
        `and trade boards. Any assignments already on it stay put.`)) {
        select.value = "operations";
        return;
      }
      unit.scheduleClass = toAdmin ? "admin" : "operations";
      unit.tourMinutes = toAdmin ? ADMIN_TOUR_MINUTES : TOUR_MINUTES;
      unit.tourStartHour = TOUR_START_HOUR;
      unit.weekdays = toAdmin ? [...WEEKDAYS_MON_THU] : [];
      addAudit(`${unit.name} moved to the ${toAdmin ? "admin / light duty" : "operations"} schedule.`, currentUserName());
      render();
      persistAppState("Unit schedule class updated");
    });
  });
}

function specialAssignmentApiUrl() {
  return `${window.APP_CONFIG.schedulerApiUrl.replace(/\/$/, "")}/api/scheduler/special-assignments/`;
}

function specialAssignmentTemplatesApiUrl() {
  return `${window.APP_CONFIG.schedulerApiUrl.replace(/\/$/, "")}/api/scheduler/special-assignment-templates/`;
}

function specialAssignmentDeploymentsApiUrl(deploymentId = "") {
  const base = `${window.APP_CONFIG.schedulerApiUrl.replace(/\/$/, "")}/api/scheduler/special-assignment-deployments/`;
  return deploymentId ? `${base}${deploymentId}/` : base;
}

async function openSpecialAssignmentCancellationDialog() {
  if (state.currentRole !== "supervisor" || !usesSchedulerApi()) {
    showToast("Supervisor sign-in and the scheduler server are required.", "error");
    return;
  }
  let deployments;
  try {
    const response = await fetch(specialAssignmentDeploymentsApiUrl(), { headers: await schedulerApiHeaders() });
    if (!response.ok) throw new Error("Could not load special assignments.");
    deployments = (await response.json()).filter((deployment) => deployment.status !== "cancelled");
  } catch (error) {
    showToast(error.message || "Could not load special assignments.", "error");
    return;
  }
  if (!deployments.length) {
    showToast("There are no active special assignments to cancel.", "error");
    return;
  }
  document.getElementById("special-assignment-cancel-dialog")?.remove();
  const dlg = document.createElement("dialog");
  dlg.id = "special-assignment-cancel-dialog";
  dlg.className = "app-dialog";
  dlg.innerHTML = `<form method="dialog" class="dialog-body"><h3>Cancel special assignment</h3>
    <p class="helper-text">Cancellation removes active special shifts, preserves an audit record, and restores a displaced normal assignment only when it has not changed since deployment.</p>
    <label>Assignment <select id="cancel-special-deployment">${deployments.map((deployment) => `<option value="${deployment.id}">${escapeHtml(deployment.name)} · ${deployment.start_date}–${deployment.end_date}</option>`).join("")}</select></label>
    <p id="special-cancel-error" class="helper-text dialog-error hidden"></p>
    <div class="dialog-footer"><button value="cancel" formnovalidate class="button button-secondary">Keep assignment</button><button id="special-cancel-confirm" value="cancel" class="button button-danger">Cancel assignment</button></div></form>`;
  document.body.appendChild(dlg);
  dlg.querySelector("#special-cancel-confirm").addEventListener("click", async (event) => {
    event.preventDefault();
    const selected = deployments.find((deployment) => String(deployment.id) === dlg.querySelector("#cancel-special-deployment").value);
    if (!selected || !window.confirm(`Cancel ${selected.name}? This removes its active special shifts. The cancellation remains in the audit log.`)) return;
    const button = dlg.querySelector("#special-cancel-confirm");
    button.disabled = true;
    try {
      const response = await fetch(specialAssignmentDeploymentsApiUrl(selected.id), { method: "DELETE", headers: await schedulerApiHeaders() });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || "Could not cancel the special assignment.");
      await loadRemoteStateAfterAuth();
      render();
      dlg.close();
      const review = data.reviewRequired?.length ? ` ${data.reviewRequired.length} restoration(s) need officer review.` : "";
      showToast(`Special assignment cancelled.${data.restored ? ` ${data.restored} normal assignment(s) restored.` : ""}${review}`, "success");
    } catch (error) {
      dlg.querySelector("#special-cancel-error").textContent = error.message || "Could not cancel the special assignment.";
      dlg.querySelector("#special-cancel-error").classList.remove("hidden");
      button.disabled = false;
    }
  });
  dlg.addEventListener("close", () => dlg.remove());
  dlg.showModal();
}

function openSpecialAssignmentDialog() {
  if (state.currentRole !== "supervisor" || !usesSchedulerApi()) {
    showToast("Supervisor sign-in and the scheduler server are required.", "error");
    return;
  }
  document.getElementById("special-assignment-dialog")?.remove();
  const dlg = document.createElement("dialog");
  dlg.id = "special-assignment-dialog";
  dlg.className = "app-dialog";
  dlg.innerHTML = `
    <form method="dialog" class="dialog-body">
      <h3>Add special assignment</h3>
      <p class="helper-text">Scheduler-only staffing detail. It does not create a checklist apparatus or affect apparatus readiness.</p>
      <label>Name <input id="special-name" type="text" maxlength="100" placeholder="VTO medical detail" required></label>
      <label>Purpose
        <select id="special-category">
          <option value="military">Military</option><option value="vto">VTO</option>
          <option value="event">Event</option><option value="training">Training</option><option value="other">Other</option>
        </select>
      </label>
      <label>Staffing pattern
        <select id="special-template"><option value="">Custom single time block</option></select>
      </label>
      <fieldset class="dialog-group"><legend>Pre-staff entire deployment (optional)</legend>
        <p class="helper-text">Use for the same crew on every generated block. Conflicting members can be moved from the daily schedule after creation.</p>
        <label>Members
          <select id="special-employees" multiple size="5">${activeEmployees().map((employee) => `<option value="${employee.id}">${escapeHtml(employee.name)} — ${escapeHtml(employee.title || "—")}</option>`).join("")}</select>
        </label>
      </fieldset>
      <div class="dialog-times">
        <label>Start date <input id="special-start-date" type="date" value="${state.currentDate}"></label>
        <label>End date <input id="special-end-date" type="date" value="${state.currentDate}"></label>
      </div>
      <div class="dialog-times special-custom-block">
        <label>Start hour <select id="special-start-hour">${Array.from({ length: 24 }, (_, hour) => `<option value="${hour}"${hour === 8 ? " selected" : ""}>${String(hour).padStart(2, "0")}:00</option>`).join("")}</select></label>
        <label>Duration (hours) <input id="special-duration" type="number" min="1" max="24" step="0.5" value="12"></label>
      </div>
      <div class="button-row special-custom-block"><button class="button button-secondary button-small" type="button" data-special-duration="12">12 hours</button><button class="button button-secondary button-small" type="button" data-special-duration="24">24 hours</button></div>
      <fieldset class="dialog-group special-custom-block"><legend>Required roles</legend>
        <div class="dialog-times"><label>Officers <input id="special-officer-count" type="number" min="0" max="10" value="0"></label><label>Paramedics <input id="special-paramedic-count" type="number" min="0" max="10" value="0"></label><label>EMTs <input id="special-emt-count" type="number" min="0" max="10" value="0"></label></div>
      </fieldset>
      <div class="dialog-times special-custom-block"><label>Minimum crew <input id="special-crew-min" type="number" min="1" max="10" value="1"></label><label>Maximum crew <input id="special-crew-max" type="number" min="1" max="10" value="1"></label></div>
      <label class="special-custom-block"><input id="special-save-template" type="checkbox"> Save this staffing pattern for future assignments</label>
      <label id="special-template-name-wrap" class="hidden">Pattern name <input id="special-template-name" type="text" maxlength="100" placeholder="VTO 4-hour medic/EMT detail"></label>
      <p id="special-assignment-error" class="helper-text dialog-error hidden"></p>
      <div class="dialog-footer"><button value="cancel" formnovalidate class="button button-secondary">Cancel</button><button id="special-assignment-save" value="save" class="button button-primary">Create assignment</button></div>
    </form>`;
  document.body.appendChild(dlg);
  const templateSelect = dlg.querySelector("#special-template");
  const setCustomBlockVisibility = () => {
    const usingTemplate = Boolean(templateSelect.value);
    dlg.querySelectorAll(".special-custom-block").forEach((element) => element.classList.toggle("hidden", usingTemplate));
    dlg.querySelector("#special-template-name-wrap").classList.toggle("hidden", usingTemplate || !dlg.querySelector("#special-save-template").checked);
  };
  templateSelect.addEventListener("change", setCustomBlockVisibility);
  dlg.querySelector("#special-save-template").addEventListener("change", setCustomBlockVisibility);
  schedulerApiHeaders().then((headers) => fetch(specialAssignmentTemplatesApiUrl(), { headers }))
    .then((response) => response.ok ? response.json() : [])
    .then((templates) => (Array.isArray(templates) ? templates : []).forEach((template) => {
      const option = document.createElement("option");
      option.value = template.id;
      option.textContent = `${template.name} (${template.category})`;
      templateSelect.appendChild(option);
    }))
    .catch(() => {});
  dlg.querySelectorAll("[data-special-duration]").forEach((button) => button.addEventListener("click", () => {
    dlg.querySelector("#special-duration").value = button.dataset.specialDuration;
  }));
  dlg.querySelector("#special-assignment-save").addEventListener("click", async (event) => {
    event.preventDefault();
    const fail = (message) => {
      const error = dlg.querySelector("#special-assignment-error");
      error.textContent = message;
      error.classList.remove("hidden");
    };
    const count = (id) => Number(dlg.querySelector(id).value || 0);
    const requirements = [
      ["officer", count("#special-officer-count")], ["paramedic", count("#special-paramedic-count")], ["emt", count("#special-emt-count")],
    ].filter(([, amount]) => Number.isInteger(amount) && amount > 0).map(([capability, amount]) => ({ capability, count: amount }));
    const duration = Number(dlg.querySelector("#special-duration").value);
    const crewMin = count("#special-crew-min");
    const crewMax = count("#special-crew-max");
    if (!Number.isFinite(duration) || duration < 1 || duration > 24 || (duration * 60) % 30) return fail("Use a duration from 1 to 24 hours in 30-minute increments.");
    if (!Number.isInteger(crewMin) || !Number.isInteger(crewMax) || crewMin < 1 || crewMax < crewMin || crewMax > CREW_LIMIT) return fail("Use a crew range from 1 to 10, with minimum no greater than maximum.");
    if (requirements.reduce((total, item) => total + item.count, 0) > crewMin) return fail("Minimum crew must cover every required role.");
      const templateId = templateSelect.value;
      const employeeIds = [...dlg.querySelector("#special-employees").selectedOptions].map((option) => option.value);
      const save = dlg.querySelector("#special-assignment-save");
      save.disabled = true;
      try {
        const customBlock = { startHour: Number(dlg.querySelector("#special-start-hour").value), tourMinutes: Math.round(duration * 60), crewMin, crewMax, requirements };
        if (!templateId && dlg.querySelector("#special-save-template").checked) {
          const templateName = dlg.querySelector("#special-template-name").value.trim();
          if (!templateName) throw new Error("Enter a name for the saved staffing pattern.");
          const templateResponse = await fetch(specialAssignmentTemplatesApiUrl(), {
            method: "POST", headers: await schedulerApiHeaders(),
            body: JSON.stringify({ name: templateName, category: dlg.querySelector("#special-category").value, blocks: [customBlock] }),
          });
          const templateData = await templateResponse.json().catch(() => ({}));
          if (!templateResponse.ok) throw new Error(templateData.detail || "Could not save the staffing pattern.");
        }
      const deploymentPayload = {
        name: dlg.querySelector("#special-name").value.trim(), category: dlg.querySelector("#special-category").value,
        startDate: dlg.querySelector("#special-start-date").value, endDate: dlg.querySelector("#special-end-date").value,
        templateId: templateId || undefined, blocks: templateId ? undefined : [customBlock], employeeIds,
      };
      let response = await fetch(specialAssignmentDeploymentsApiUrl(), {
        method: "POST", headers: await schedulerApiHeaders(), body: JSON.stringify({
          ...deploymentPayload,
        }),
      });
      let data = await response.json().catch(() => ({}));
      let openCoverage = false;
      let conflicts = [];
      if (response.status === 409 && Array.isArray(data.conflicts) && data.conflicts.length) {
        conflicts = data.conflicts;
        const lines = conflicts.slice(0, 6).map((conflict) =>
          `${conflict.employeeName}: ${conflict.unitName} on ${conflict.date} (${conflict.start}-${conflict.end})`).join("\n");
        const suffix = conflicts.length > 6 ? `\n+ ${conflicts.length - 6} more conflict(s)` : "";
        if (!window.confirm(`These members are already scheduled:\n\n${lines}${suffix}\n\nRemove only the overlapping hours from those normal assignments and reassign them to this Special Assignment?`)) {
          save.disabled = false;
          return;
        }
        openCoverage = window.confirm("Open normal overtime coverage for the affected required seats?");
        response = await fetch(specialAssignmentDeploymentsApiUrl(), {
          method: "POST", headers: await schedulerApiHeaders(),
          body: JSON.stringify({ ...deploymentPayload, replaceConflicts: true }),
        });
        data = await response.json().catch(() => ({}));
      }
      if (!response.ok) throw new Error(data.detail || "Could not create the special assignment.");
      await loadRemoteStateAfterAuth();
      if (openCoverage) {
        const byDate = new Map();
        conflicts.forEach((conflict) => {
          if (!byDate.has(conflict.date)) byDate.set(conflict.date, new Set());
          byDate.get(conflict.date).add(conflict.unitId);
        });
        byDate.forEach((unitIds, date) => openSpecialAssignmentCoverage(date, unitIds));
        await persistAppState("Special assignment coverage opened");
      }
      render();
      dlg.close();
      showToast("Special assignment deployment created.", "success");
    } catch (error) {
      fail(error.message || "Could not create the special assignment.");
      save.disabled = false;
    }
  });
  dlg.addEventListener("close", () => dlg.remove());
  dlg.showModal();
}

// ─── Employee Roster ──────────────────────────────────────────────────────────

function renderEmployeeRoster() {
  const addButton = document.getElementById("add-employee-btn");
  if (addButton) {
    addButton.hidden = state.currentRole !== "supervisor";
    addButton.onclick = openAddEmployeeDialog;
  }
  const { search, shift, status, sort } = state.employeeFilter;
  const activeShift = getShiftForDate(state.currentDate);
  const query = search.trim().toLowerCase();

  let employees = state.employees.map((employee) => normalizeEmployeeRecord(employee));

  if (status !== "all") {
    employees = employees.filter((employee) => employee.status === status);
  }

  if (shift !== "all") {
    employees = employees.filter((employee) => employee.shift === shift);
  }

  if (query) {
    employees = employees.filter((employee) =>
      [employee.name, employee.title, employee.email, employee.id].some((field) => String(field || "").toLowerCase().includes(query)),
    );
  }

  // Sort
  if (sort === "name") {
    employees.sort((a, b) => a.name.localeCompare(b.name));
  } else if (sort === "cert") {
  const certOrder = { officer: 0, [CAP_MOF]: 1, paramedic: 2, engineer: 3, emt: 4 };
    employees.sort((a, b) => {
      const aLevel = Math.min(...a.certs.map((c) => certOrder[c] ?? 99));
      const bLevel = Math.min(...b.certs.map((c) => certOrder[c] ?? 99));
      return aLevel - bLevel || a.name.localeCompare(b.name);
    });
  } else if (sort === "shift") {
    const shiftOrder = { A: 0, B: 1, C: 2 };
    employees.sort((a, b) => (shiftOrder[a.shift] ?? 99) - (shiftOrder[b.shift] ?? 99) || a.name.localeCompare(b.name));
  }

  if (!employees.length) {
    dom["employee-roster"].innerHTML = '<div class="empty-state">No employees match the current filter.</div>';
    return;
  }

  const rows = employees
    .map((emp) => {
      const onDuty = emp.shift === activeShift;
      const archived = emp.status === "archived";

      const dayAssignments = Object.entries(state.assignments[state.currentDate] || {})
        .filter(([, people]) => people.some((p) => p.id === emp.id))
        .map(([unitId]) => unitById(unitId)?.name)
        .filter(Boolean);

      const dutyBadge = archived
        ? `<span class="badge badge-warning roster-duty-badge">Archived</span>`
        : onDuty
        ? `<span class="badge badge-success roster-duty-badge">On duty</span>`
        : `<span class="badge badge-soft roster-duty-badge">Off duty</span>`;

      return `
        <div class="roster-row ${archived ? "is-archived" : ""}">
          <div class="roster-row-info">
            <strong>${emp.name}</strong>
            <small>${emp.title} • ${emp.shift} Shift • ${emp.id}</small>
          </div>
          <div class="roster-row-meta">
            <div class="roster-status">
              <div class="pill-group">
                ${emp.certs.map((c) => `<span class="pill pill-cap" data-cap="${escapeHtml(c)}">${CAPABILITY_LABELS[c] || c}</span>`).join("")}
              </div>
              ${dutyBadge}
            </div>
            ${
              canAccessAdmin()
                ? `<div class="roster-actions">
                    <button class="button button-secondary button-small" data-edit-employee="${emp.id}">Edit</button>
                    <button class="button button-secondary button-small" data-toggle-employee-status="${emp.id}">
                      ${archived ? "Restore" : "Archive"}
                    </button>
                  </div>`
                : ""
            }
          </div>
          <div class="roster-assignments">
            <small>${emp.email || "No email on file"}${dayAssignments.length ? ` • Assigned: ${dayAssignments.join(", ")}` : ""}</small>
          </div>
        </div>
      `;
    })
    .join("");

  dom["employee-roster"].innerHTML = rows;
  attachEmployeeManagementEvents();
}

function renderEmployeeEditor() {
  const employee = employeeById(state.selectedEmployeeId);
  if (!employee || !state.employeeDraft) {
    dom["employee-editor"].innerHTML = '<div class="editor-empty">Choose an employee from the directory to edit credentials, contact details, shift, or archive status.</div>';
    return;
  }

  const draft = state.employeeDraft;
  dom["employee-editor"].innerHTML = `
    <div class="editor-card">
      <div>
        <strong>${employee.name}</strong>
        <p class="helper-text">${employee.id} • ${employee.status === "archived" ? "Archived employee" : "Active employee"}</p>
      </div>
      <div class="editor-grid">
        <label>
          Name
          <input id="employee-edit-name" type="text" value="${escapeHtml(draft.name || "")}" />
        </label>
        <label>
          Title
          <input id="employee-edit-title" type="text" list="employee-title-options" value="${escapeHtml(draft.title || "")}" />
          <datalist id="employee-title-options">
            ${employeeTitleOptions.map((titleOption) => `<option value="${escapeHtml(titleOption)}"></option>`).join("")}
          </datalist>
        </label>
        <label>
          Email
          <input id="employee-edit-email" type="email" value="${escapeHtml(draft.email || "")}" />
        </label>
        <label>
          Shift
          <select id="employee-edit-shift">
            <option value="" ${!draft.shift ? "selected" : ""}>Unassigned</option>
            ${ROTATION_PLATOONS.map((shiftOption) => `<option value="${shiftOption}" ${draft.shift === shiftOption ? "selected" : ""}>${shiftOption} Shift</option>`).join("")}
            <option value="${PLATOON_ADMIN}" ${draft.shift === PLATOON_ADMIN ? "selected" : ""}>Admin / light duty</option>
          </select>
        </label>
        <label>
          Status
          <select id="employee-edit-status">
            <option value="active" ${draft.status === "active" ? "selected" : ""}>Active</option>
            <option value="archived" ${draft.status === "archived" ? "selected" : ""}>Archived</option>
          </select>
        </label>
      </div>
      <div class="editor-section">
        <strong>Credentials</strong>
        <div class="checkbox-grid">
          ${employeeRoles.map((role) => `
            <label class="check-tile">
              <input type="checkbox" class="employee-cert-toggle" value="${role}" ${draft.certs.includes(role) ? "checked" : ""} />
              <span>${CAPABILITY_LABELS[role] || capitalize(role)}</span>
            </label>
          `).join("")}
        </div>
      </div>
      <div class="editor-section">
        <strong>Ride-up (acting) qualifications</strong>
        <p class="helper-text" style="margin:0 0 6px">Cleared to act above rank in these roles. Medical (paramedic/EMT) is license-only and not listed here.</p>
        <div class="checkbox-grid">
          ${RIDE_UP_CAPABILITIES.map((cap) => `
            <label class="check-tile">
              <input type="checkbox" class="employee-rideup-toggle" value="${cap}" ${(draft.rideUp || []).includes(cap) ? "checked" : ""} />
              <span>Acting ${CAPABILITY_LABELS[cap] || capitalize(cap)}</span>
            </label>
          `).join("")}
        </div>
      </div>
      <div class="editor-section">
        <strong>Light duty</strong>
        <p class="helper-text" style="margin:0 0 6px">Dates only. While this range
          is open they cannot be placed on an apparatus and a supervisor who tries
          is told why — they stay available for admin positions.
          <strong>Do not record a medical detail here.</strong></p>
        <div class="editor-grid">
          <label>
            From
            <input id="employee-edit-ld-start" type="date" value="${escapeHtml(draft.lightDutyStart || "")}" />
          </label>
          <label>
            Through
            <input id="employee-edit-ld-end" type="date" value="${escapeHtml(draft.lightDutyEnd || "")}" />
          </label>
        </div>
        <label>
          Note (optional)
          <input id="employee-edit-ld-note" type="text" maxlength="200"
                 placeholder="e.g. Admin week until re-cert"
                 value="${escapeHtml(draft.lightDutyNote || "")}" />
        </label>
        <p class="helper-text" style="margin:6px 0 0">Leaving <em>Through</em> blank keeps
          it open-ended: they stay off the rigs until someone closes it.</p>
      </div>
      <label class="check-tile">
        <input id="employee-edit-supervisor" type="checkbox" ${draft.isSupervisor ? "checked" : ""} />
        <span>Supervisor access</span>
      </label>
      <div class="editor-footer">
        <button id="save-employee-btn" class="button button-primary">Save Employee</button>
        <button id="cancel-employee-btn" class="button button-secondary">Cancel</button>
      </div>
    </div>
  `;
  attachEmployeeEditorEvents();
}

function attachEmployeeManagementEvents() {
  [...document.querySelectorAll("[data-edit-employee]")].forEach((button) => {
    button.addEventListener("click", () => {
      const employee = employeeById(button.dataset.editEmployee);
      if (!employee) return;
      state.selectedEmployeeId = employee.id;
      state.employeeDraft = createEmployeeDraft(employee);
      renderEmployeeEditor();
      // block:"nearest" is the whole trick — it scrolls ONLY if the editor is off
      // screen. On a wide layout the sticky editor is already visible so nothing
      // moves (previously a hard scroll threw the supervisor back to the top of a
      // 71-person list); on a stacked layout it scrolls down to it. No breakpoint
      // guess, and it cannot silently do nothing.
      dom["employee-editor"].scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
  });

  [...document.querySelectorAll("[data-toggle-employee-status]")].forEach((button) => {
    button.addEventListener("click", () => {
      const employee = employeeById(button.dataset.toggleEmployeeStatus);
      if (!employee) return;
      if (employee.id === state.currentUserId && employee.status !== "archived") {
        showToast("You cannot archive the account currently signed in.", "error");
        return;
      }
      employee.status = employee.status === "archived" ? "active" : "archived";
      addAudit(`${employee.name} ${employee.status === "archived" ? "archived" : "restored"} in employee directory.`, currentUserName());
      createNotification(`${employee.name} ${employee.status === "archived" ? "archived" : "restored"} in employee directory.`, "email", currentUserName());
      if (state.selectedEmployeeId === employee.id) {
        state.employeeDraft = createEmployeeDraft(employee);
      }
      render();
      persistAppState(`Employee ${employee.status === "archived" ? "archived" : "restored"}`);
    });
  });
}

function attachEmployeeEditorEvents() {
  const certInputs = [...document.querySelectorAll(".employee-cert-toggle")];
  const rideUpInputs = [...document.querySelectorAll(".employee-rideup-toggle")];
  const syncDraft = () => {
    if (!state.employeeDraft) return;
    state.employeeDraft.name = document.getElementById("employee-edit-name").value.trim();
    state.employeeDraft.title = document.getElementById("employee-edit-title").value.trim();
    state.employeeDraft.email = document.getElementById("employee-edit-email").value.trim();
    state.employeeDraft.shift = document.getElementById("employee-edit-shift").value || null;
    state.employeeDraft.status = document.getElementById("employee-edit-status").value;
    state.employeeDraft.isSupervisor = document.getElementById("employee-edit-supervisor").checked;
    state.employeeDraft.certs = certInputs.filter((input) => input.checked).map((input) => input.value);
    state.employeeDraft.rideUp = rideUpInputs.filter((input) => input.checked).map((input) => input.value);
  };

  [
    "employee-edit-name",
    "employee-edit-title",
    "employee-edit-email",
    "employee-edit-shift",
    "employee-edit-status",
    "employee-edit-supervisor",
  ].forEach((id) => {
    document.getElementById(id)?.addEventListener("input", syncDraft);
    document.getElementById(id)?.addEventListener("change", syncDraft);
  });
  certInputs.forEach((i) => i.addEventListener("change", syncDraft));
  rideUpInputs.forEach((i) => i.addEventListener("change", syncDraft));

  [["employee-edit-ld-start", "lightDutyStart"],
   ["employee-edit-ld-end", "lightDutyEnd"],
   ["employee-edit-ld-note", "lightDutyNote"]].forEach(([id, key]) => {
    document.getElementById(id)?.addEventListener("input", (event) => {
      if (state.employeeDraft) state.employeeDraft[key] = event.target.value;
    });
  });

  document.getElementById("save-employee-btn")?.addEventListener("click", saveEmployeeDraft);
  document.getElementById("cancel-employee-btn")?.addEventListener("click", () => {
    const employee = employeeById(state.selectedEmployeeId);
    state.employeeDraft = employee ? createEmployeeDraft(employee) : null;
    renderEmployeeEditor();
  });
}

function createEmployeeDraft(employee) {
  const normalized = normalizeEmployeeRecord(employee);
  return {
    id: normalized.id,
    name: normalized.name,
    title: normalized.title,
    email: normalized.email,
    shift: normalized.shift || null,
    status: normalized.status,
    isSupervisor: normalized.isSupervisor,
    certs: [...normalized.certs],
    rideUp: [...(normalized.rideUp || [])],
    lightDutyStart: normalized.lightDutyStart || "",
    lightDutyEnd: normalized.lightDutyEnd || "",
    lightDutyNote: normalized.lightDutyNote || "",
  };
}

function saveEmployeeDraft() {
  if (!canAccessAdmin() || !state.employeeDraft) {
    return;
  }
  if (!state.employeeDraft.name) {
    showToast("Employee name is required.", "error");
    return;
  }
  if (state.employeeDraft.shift && !ALL_PLATOONS.includes(state.employeeDraft.shift)) {
    showToast("Employee shift must be A, B, C, or Admin.", "error");
    return;
  }
  if (!["active", "archived"].includes(state.employeeDraft.status)) {
    showToast("Employee status must be active or archived.", "error");
    return;
  }
  if (!state.employeeDraft.certs.length) {
    showToast("Select at least one credential.", "error");
    return;
  }
  // A backwards range would silently never match, so the member would look
  // available while the record says otherwise. Bounce it instead.
  const ldStart = state.employeeDraft.lightDutyStart || "";
  const ldEnd = state.employeeDraft.lightDutyEnd || "";
  if (ldEnd && !ldStart) {
    showToast("Light duty needs a start date, not just an end date.", "error");
    return;
  }
  if (ldStart && ldEnd && ldEnd < ldStart) {
    showToast("Light duty cannot end before it starts.", "error");
    return;
  }
  const employee = employeeById(state.selectedEmployeeId);
  if (!employee) return;
  const wasOnLightDuty = onLightDuty(employee, state.currentDate);
  Object.assign(employee, {
    ...state.employeeDraft,
    certs: Array.from(new Set(state.employeeDraft.certs)),
    rideUp: Array.from(new Set((state.employeeDraft.rideUp || []).filter((c) => RIDE_UP_CAPABILITIES.includes(c)))),
    isSupervisor: state.employeeDraft.isSupervisor ||
                  state.employeeDraft.certs.includes("officer") ||
                  SUPERVISOR_TITLES.some((t) => t.toLowerCase() === (state.employeeDraft.title || "").toLowerCase()),
  });
  if (employee.id === state.currentUserId && employee.status === "archived") {
    employee.status = "active";
    showToast("The signed-in supervisor cannot archive their own account.", "error");
  }
  state.employeeDraft = createEmployeeDraft(employee);
  // Light duty changes who may be put on a rig, so it is its own audit line
  // rather than being buried in a generic "profile updated".
  const nowOnLightDuty = onLightDuty(employee, state.currentDate);
  if (nowOnLightDuty !== wasOnLightDuty) {
    addAudit(
      nowOnLightDuty
        ? `${employee.name} placed on light duty ${employee.lightDutyStart} to ${employee.lightDutyEnd || "(open-ended)"} — off apparatus assignment.`
        : `${employee.name} returned to full duty — available for apparatus assignment.`,
      currentUserName(),
    );
  }
  addAudit(`${employee.name} updated in employee directory.`, currentUserName());
  createNotification(`${employee.name} profile updated in employee directory.`, "email", currentUserName());
  render();
  showToast("Employee changes saved.", "success");
  persistAppState("Employee updated");
}

// ─── Notifications, Queues, Audit ─────────────────────────────────────────────

// `title` and `time` are DERIVED, not stored. queueNotification() sets them on the
// local object, but NotificationSerializer on the Django side has no such fields
// (it has subject / createdAt / createdBy), so both vanish on the first round trip
// -- which is why every notification older than the current session rendered as
// "undefined" above the message and "EMAIL • undefined" below it. Derive them at
// render time from fields that actually survive, and never read a raw property
// that the server does not send.
function notificationTitle(n) {
  if (n.subject) return n.subject;
  const channel = String(n.channel || "email").toLowerCase();
  if (channel === "sms") return "SMS";
  if (channel === "in_app") return "In-app";
  return "Email";
}

function notificationTime(n) {
  if (n.time) return n.time;              // set locally, before any round trip
  if (n.createdAt) {                      // what the server actually returns
    const when = new Date(n.createdAt);
    if (!Number.isNaN(when.getTime())) return formatDateTime(when);
  }
  return "";
}

// Maintenance / checklist notices ("Maintenance update: ... Closed") belong to the
// checklist app's My requests page, not the scheduler's activity list.
function isSchedulerNotification(notification) {
  return !String(notification.relatedKind || "").startsWith("maintenance");
}

function renderNotifications() {
  const officer = state.currentRole === "supervisor";
  dom["notification-heading"].textContent = officer ? "Notice outbox" : "My notices";
  const visible = state.notifications.filter((n) => isSchedulerNotification(n)
    && (officer || (state.currentUserId && n.recipientId === state.currentUserId)));
  dom["notification-center"].innerHTML = visible.length
    ? visible
        .slice()
        .reverse()
        .map((notification) => {
          const channel = String(notification.channel || "email").toUpperCase().replace("_", "-");
          // No roster recipient: either a system email with an explicit address
          // (the daily health digest) or a board activity note that goes nowhere.
          const recipient = notification.recipientId === state.currentUserId
            ? "you"
            : notification.recipientId
              ? (employeeById(notification.recipientId)?.name || "Unknown recipient")
              : (notification.recipientEmail || "");
          const meta = [recipient ? `To ${recipient}` : "Board activity", notification.createdBy && `from ${notification.createdBy}`,
            channel, notificationTime(notification)]
            .filter(Boolean)
            .join(" • ");
          return `
        <article class="queue-item">
          <strong>${escapeHtml(notificationTitle(notification))}</strong>
          <p>${escapeHtml(notification.message || "")}</p>
          <time>${escapeHtml(meta)}</time>
        </article>
      `;
        })
        .join("")
    : `<div class="empty-state">No notifications queued.</div>`;
}

function renderApprovalQueue() {
  // ONLY outstanding decisions. This list previously included every trade and
  // overtime post ever created — resolved ones never left, and they still showed
  // live Approve/Deny buttons.
  const queue = [
    ...state.trades
      .filter((t) => t.status === "pending")
      .map((trade) => ({ ...trade, queueType: "trade" })),
    ...state.overtimePosts
      .filter((p) => p.status !== "awarded" && p.status !== "closed" && (p.applicants || []).length > 0)
      .map((post) => ({ ...post, queueType: "overtime" })),
  ].sort((a, b) => (a.date || "").localeCompare(b.date || ""));

  dom["approval-queue"].innerHTML = queue.length
    ? queue
        .map((item) => {
          const pending = item.status === "pending" || item.status === "open";
          const label = item.queueType === "trade" ? "Trade" : "Overtime";
          const details =
            item.queueType === "trade"
              ? `${employeeById(item.employeeId)?.name} ↔ ${employeeById(item.partnerId)?.name}`
              : `${unitLabel(item.unitId)} • ${item.qualification} needed`;
          return `
            <article class="queue-item">
              <div class="unit-card-header">
                <strong>${label} • ${formatDate(item.date)}</strong>
                <span class="badge ${pending ? "badge-warning" : "badge-success"}">${item.status}</span>
              </div>
              <p>${details}</p>
              <p class="helper-text">${item.notes || `${item.applicants?.length || 0} applicant(s) in queue`}</p>
              <div class="queue-item-actions ${state.currentRole !== "supervisor" ? "hidden" : ""}">
                ${item.queueType === "trade"
                  ? `<button class="button button-secondary" data-approve="${item.id}">Approve</button>
                     <button class="button button-secondary" data-deny="${item.id}">Deny</button>`
                  : `<p class="helper-text">Award this to a named applicant from the schedule page or Coverage tab.</p>`}
              </div>
            </article>
          `;
        })
        .join("")
    : `<div class="empty-state">Nothing waiting on a decision.</div>`;

  [...document.querySelectorAll("[data-approve]")].forEach((button) => {
    button.addEventListener("click", () => approveQueueItem(button.dataset.approve));
  });
  [...document.querySelectorAll("[data-deny]")].forEach((button) => {
    button.addEventListener("click", () => denyQueueItem(button.dataset.deny));
  });
}

function renderAuditLog() {
  dom["audit-log"].innerHTML = state.auditLog.length
    ? state.auditLog
        .slice()
        .reverse()
        .slice(0, 10)
        .map(
          (item) => `
        <article class="queue-item">
          <strong>${escapeHtml(item.actor || "System")}</strong>
          <p>${escapeHtml(item.message || "")}</p>
          <time>${escapeHtml(item.time || "")}</time>
        </article>
      `,
        )
        .join("")
    : `<div class="empty-state">Audit trail will appear here.</div>`;
}

function renderImportPreview() {
  if (!state.importPreview) {
    dom["import-preview"].innerHTML = `<div class="empty-state">No preview yet. Choose a CSV and click Preview.</div>`;
    return;
  }
  dom["import-preview"].innerHTML = buildImportPreviewHtml(state.importPreview, "Employee");
}

function renderUnitImportPreview() {
  if (!state.unitImportPreview) {
    dom["unit-import-preview"].innerHTML = `<div class="empty-state">No preview yet. Choose a CSV and click Preview.</div>`;
    return;
  }
  dom["unit-import-preview"].innerHTML = buildImportPreviewHtml(state.unitImportPreview, "Unit");
}

function buildImportPreviewHtml(preview, label) {
  const { stats, errors, warnings, rows } = preview;
  const sampleRows = rows.slice(0, 5);
  const tableHeaders = sampleRows.length ? Object.keys(sampleRows[0]) : [];

  return `
    <article class="queue-item">
      <strong>${label} import preview</strong>
      <p>${stats.valid} valid row(s), ${errors.length} error(s), ${warnings.length} warning(s)</p>
      <time>Ready for supervisor review</time>
    </article>
    ${
      errors.length
        ? `<article class="queue-item">
            <strong>Errors</strong>
            <div class="status-box status-box-error">
              <p>The import is blocked until these are fixed:</p>
              <ul class="status-list">${errors.map((e) => `<li>${e.message || "Unknown error."}</li>`).join("")}</ul>
            </div>
          </article>`
        : ""
    }
    ${
      warnings.length
        ? `<article class="queue-item">
            <strong>Warnings</strong>
            <div class="status-box status-box-warning">
              <p>These will not block import but should be reviewed:</p>
              <ul class="status-list">${warnings.map((w) => `<li>${w.message || "Unknown warning."}</li>`).join("")}</ul>
            </div>
          </article>`
        : ""
    }
    ${
      sampleRows.length
        ? `<article class="queue-item">
            <strong>Sample rows</strong>
            <table class="preview-table">
              <thead><tr>${tableHeaders.map((h) => `<th>${h}</th>`).join("")}</tr></thead>
              <tbody>${sampleRows.map((row) => `<tr>${tableHeaders.map((h) => `<td>${row[h] ?? ""}</td>`).join("")}</tr>`).join("")}</tbody>
            </table>
          </article>`
        : ""
    }
  `;
}

// ─── Permission States ────────────────────────────────────────────────────────

function renderPermissionStates() {
  const supervisorLocked = !state.isAuthenticated || state.currentRole !== "supervisor";
  const employeeLocked = !state.isAuthenticated;

  dom["publish-btn"].disabled = supervisorLocked;
  // Primary emphasis only while there is something to publish; otherwise it
  // out-shouts the actual task, which is staffing the board.
  const isDraft = state.scheduleStatus === "draft";
  dom["publish-btn"].classList.toggle("button-primary", isDraft);
  dom["publish-btn"].classList.toggle("button-secondary", !isDraft);
  dom["notify-btn"].disabled = employeeLocked;
  dom["print-btn"].disabled = employeeLocked;
  dom["notify-btn"].hidden = employeeLocked;
  dom["print-btn"].hidden = employeeLocked;
  dom["schedule-status"].disabled = supervisorLocked;
  // Crew retain read-only schedule, radio, pay-code, and time information, but
  // do not see controls that only an officer is allowed to use.
  ["pay-codes-toggle", "hours-toggle", "trades-toggle"].forEach((id) => {
    dom[id]?.classList.toggle("hidden", supervisorLocked);
  });
  // Student riders are an MOF qualification, not a rank. A Captain or
  // Lieutenant who is not qualified as the Medical Officer must not see this
  // control; the API independently enforces the same rule.
  dom["student-riders-toggle"]?.classList.toggle("hidden", !canManageStudentRiders());
  // Employee import
  dom["import-file"].disabled = supervisorLocked;
  dom["preview-import-btn"].disabled = supervisorLocked;
  dom["apply-import-btn"].disabled = supervisorLocked || !state.importPreview || state.importPreview.errors.length > 0;
  dom["download-employee-template-btn"].disabled = supervisorLocked;
  // Unit import
  dom["unit-import-file"].disabled = supervisorLocked;
  dom["unit-preview-import-btn"].disabled = supervisorLocked;
  dom["unit-apply-import-btn"].disabled = supervisorLocked || !state.unitImportPreview || state.unitImportPreview.errors.length > 0;
  dom["download-unit-template-btn"].disabled = supervisorLocked;
  // D7FR roster import
  dom["roster-import-file"].disabled = supervisorLocked;
  dom["roster-preview-btn"].disabled = supervisorLocked;
  dom["roster-apply-btn"].disabled = supervisorLocked || !state.rosterImportPreview?.length;
  dom["employee-search"].disabled = supervisorLocked;
  dom["roster-shift-filter"].disabled = supervisorLocked;
  dom["employee-status-filter"].disabled = supervisorLocked;
  dom["roster-sort"].disabled = supervisorLocked;

  dom.mainContent.classList.toggle("is-locked", !state.isAuthenticated);
  // On mobile: show sidebar (login) above main content when signed out, below when signed in
  dom.appShell.classList.toggle("is-authenticated", state.isAuthenticated);

  // Auth panel — toggle signed-in / signed-out views
  renderAccessGate();
  dom["auth-signed-in"].classList.toggle("hidden", !state.isAuthenticated);
  dom["sign-out-btn"].hidden = !state.isAuthenticated;
  // Signed out, Sign in is the one gold button; Tools has nothing to show yet.
  dom["drawer-toggle"].hidden = !state.isAuthenticated;
  if (state.isAuthenticated) {
    const displayName = state.currentUserDisplayName || "User";
    const title = state.currentUserTitle || "";
    dom["auth-user-name"].textContent = displayName;
    dom["auth-user-title"].textContent = title;
    const initials = displayName.split(" ").filter(Boolean).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
    dom["auth-user-initials"].textContent = initials;
    const isSup = state.currentRole === "supervisor";
    dom["auth-role-badge"].textContent = isSup ? "Supervisor" : "Employee";
    dom["auth-role-badge"].className = `badge ${isSup ? "badge-warning" : "badge-soft"}`;
  } else {
    dom["auth-role-badge"].textContent = "Department access";
    dom["auth-role-badge"].className = "badge badge-soft";
  }

  if (supervisorLocked) {
    dom["publish-btn"].title = "Supervisor sign-in required";
  } else {
    dom["publish-btn"].removeAttribute("title");
  }

  if (!canAccessAdmin()) {
    state.activeSurface = "schedule";
  }
}

// ─── Event Handlers ───────────────────────────────────────────────────────────

function attachUnitMoveEvents() {
  [...document.querySelectorAll(".assignment-select")].forEach((select) => {
    select.addEventListener("change", () => {
      if (!select.value) return;
      const date = select.dataset.date;
      const unitId = select.dataset.unit;
      const employee = employeeById(select.value);
      if (!employee) return;
      const existingAssignments = getAssignments(date, unitId);
      const unit = unitById(unitId);
      const tour = unitTourMinutes(unit);

      // Light duty is a hard stop on an operations rig, and the chief is told
      // why rather than left wondering where the name went.
      if (!employeeAvailableForUnit(employee, unit, date)) {
        window.alert(`${lightDutyReason(employee, date)}\n\nThey can be placed on an admin position instead.`);
        select.value = "";
        return;
      }

      const certBlock = certSeatBlock(employee, unit, select.dataset.seatRole, date);
      if (certBlock) {
        certBlockAlert(employee, certBlock);
        select.value = "";
        return;
      }

      // The picker may have been rendered for a specific uncovered window (the
      // "OPEN 1200-0800" row). Absent that, a pick means the whole tour.
      const start = select.dataset.start !== undefined && Number.isFinite(Number(select.dataset.start))
        ? snapToSlot(Number(select.dataset.start)) : 0;
      const end = select.dataset.end !== undefined && Number.isFinite(Number(select.dataset.end))
        ? snapToSlot(Number(select.dataset.end)) : tour;
      const win = { start, end };

      // The same employee may hold more than one block on this unit, but the
      // blocks must not overlap -- nobody is in two places for the same hour.
      if (existingAssignments.some((person) => person.id === employee.id
        && blocksOverlap(blockOf(person, tour), win))) {
        select.value = "";
        return;
      }
      // Nor may they be covering that window on another rig.
      if (isBookedDuring(date, employee.id, win, unitId, unit) && !isSpecialAssignment(unit)) {
        window.alert(`${employee.name} is already assigned elsewhere during ${windowLabel(win, unit)}.`);
        select.value = "";
        return;
      }
      if (isSpecialAssignment(unit) && isBookedDuring(date, employee.id, win, unitId, unit)) {
        const message = `${employee.name} is already scheduled during ${windowLabel(win, unit)}.\n\nMove them to ${unit.name} for this time block? Their overlapping normal assignment will become open.`;
        if (!window.confirm(message)) {
          select.value = "";
          return;
        }
        const affectedUnitIds = moveEmployeeToSpecialAssignment(date, employee.id, win, unit);
        if (window.confirm("Open overtime coverage for the affected normal assignment?")) {
          openSpecialAssignmentCoverage(date, affectedUnitIds);
          addAudit(`Overtime coverage requested after moving ${employee.name} to ${unit.name} on ${formatDate(date)}.`, currentUserName());
        }
      }

      const placed = { ...employee };
      if (select.dataset.seatRole) placed._seat = select.dataset.seatRole;
      // Only stamp the block when it is NOT a full tour, so an ordinary
      // assignment is byte-for-byte what it was before partial shifts existed.
      if (!(start === 0 && end === tour)) {
        placed._start = start;
        placed._end = end;
      }

      if (!state.assignments[date]) state.assignments[date] = {};
      // A human touched this unit-day: stamp EVERY row on it manual so a future
      // template push skips the whole crew, not just the seat that changed.
      state.assignments[date][unitId] = markManual([...existingAssignments, placed]);
      const forWindow = (start === 0 && end === tour) ? "" : ` (${windowLabel(win, unit)})`;
      addAudit(`${employee.name} added to ${unitLabel(unitId)} on ${formatDate(date)}${forWindow}.`, currentUserName());
      createNotification(`${employee.name} assigned to ${unitLabel(unitId)} for ${formatDate(date)}.`, "email", currentUserName());
      render();
      persistAppState("Assignment updated");
    });
  });

  [...document.querySelectorAll("[data-remove-assignment]")].forEach((button) => {
    button.addEventListener("click", () => {
      const date = button.dataset.removeDate;
      const unitId = button.dataset.removeUnit;
      const employeeId = button.dataset.removeAssignment;
      const removeStart = button.dataset.removeStart;
      const position = (positionsForUnit(unitById(unitId)) || [])
        .find((pos) => pos.role === button.dataset.removeRole);
      if (position && seatNeedsOfficer(position)) {
        openOfficerSeatRemovalDialog({ date, unitId, employeeId, startMinute: removeStart, role: position.role });
        return;
      }
      if (!removeAssignmentBlock({ date, unitId, employeeId, startMinute: removeStart })) return;
      render();
      persistAppState("Assignment removed");
    });
  });

  [...document.querySelectorAll("[data-clear-unit]")].forEach((button) => {
    button.addEventListener("click", () => {
      const date = button.dataset.clearDate;
      const unitId = button.dataset.clearUnit;
      const before = JSON.parse(JSON.stringify(state.assignments[date] || {}));
      const names = clearUnitToBench(date, unitId);
      if (!names.length) return;
      cancelBoardMove();
      render();
      persistAppState("Unit cleared to Bench");
      const label = unitLabel(unitId);
      showUndoToast(`${label} cleared: ${names.length} ${names.length === 1 ? "member" : "members"} on the Bench.`, () => {
        state.assignments[date] = before;
        addAudit(`Undid: ${label} cleared to the Bench (${formatDate(date)}).`, currentUserName());
        render();
        persistAppState("Clear undone");
      });
    });
  });

  // Move picks the person up (tap-to-move): every seat they can take lights up,
  // and the old list dialog is one click away on the move bar ("List options").
  [...document.querySelectorAll(".seat-move")].forEach((button) => {
    button.addEventListener("click", () => {
      const { movePerson: personId, moveDate: date, moveUnit: unitId, moveStart: startMinute, moveRole: role } = button.dataset;
      startBoardMove({ kind: "seat", date, unitId, personId, startMinute: Number(startMinute), role }, "tap");
    });
  });
  [...document.querySelectorAll("[data-bench-move]")].forEach((button) => {
    button.addEventListener("click", () => {
      startBoardMove({ kind: "bench", date: button.dataset.date, employeeId: button.dataset.benchMove,
        fromUnitId: button.dataset.fromUnit || "" }, "tap");
    });
  });

  [...document.querySelectorAll("[data-displaced-move]")].forEach((select) => {
    select.addEventListener("change", () => {
      if (!select.value) return;
      const moved = moveDisplacedPerson({
        date: select.dataset.date,
        employeeId: select.dataset.displacedMove,
        fromUnitId: select.dataset.fromUnit || "",
        toUnitId: select.value,
      });
      if (!moved) { select.value = ""; return; }
      render();
      persistAppState("Displaced member placed");
      showToast("Member placed on the unit.", "success");
    });
  });
}

function moveEmployeeToSpecialAssignment(date, employeeId, specialWindow, specialUnit) {
  const targetStart = unitTourStartHour(specialUnit) * 60 + specialWindow.start;
  const targetEnd = unitTourStartHour(specialUnit) * 60 + specialWindow.end;
  const byUnit = state.assignments?.[date] || {};
  const affectedUnitIds = new Set();
  Object.entries(byUnit).forEach(([otherUnitId, people]) => {
    if (otherUnitId === specialUnit.id) return;
    const otherUnit = unitById(otherUnitId);
    if (!otherUnit || isSpecialAssignment(otherUnit)) return;
    const replacement = [];
    (people || []).forEach((person) => {
      if (person.id !== employeeId) {
        replacement.push(person);
        return;
      }
      const block = blockOf(person, unitTourMinutes(otherUnit));
      const absolute = absoluteBlock(person, otherUnit);
      if (!blocksOverlap(absolute, { start: targetStart, end: targetEnd })) {
        replacement.push(person);
        return;
      }
      affectedUnitIds.add(otherUnitId);
      const otherBase = unitTourStartHour(otherUnit) * 60;
      const beforeEnd = Math.max(block.start, Math.min(block.end, targetStart - otherBase));
      const afterStart = Math.min(block.end, Math.max(block.start, targetEnd - otherBase));
      if (block.start < beforeEnd) replacement.push({ ...person, _start: block.start, _end: beforeEnd });
      if (afterStart < block.end) replacement.push({ ...person, _start: afterStart, _end: block.end });
    });
    state.assignments[date][otherUnitId] = markManual(replacement);
  });
  addAudit(`${employeeById(employeeId)?.name || "Employee"} moved to ${specialUnit.name} on ${formatDate(date)} for ${windowLabel(specialWindow, specialUnit)}.`, currentUserName());
  return affectedUnitIds;
}

function openSpecialAssignmentCoverage(date, affectedUnitIds) {
  const gaps = coverageGaps(date, 1).filter((gap) => affectedUnitIds.has(gap.unitId));
  gaps.forEach((gap) => ensureOvertimePost(gap, "open"));
  showToast(gaps.length
    ? `Opened ${gaps.length} normal overtime coverage ${gaps.length === 1 ? "post" : "posts"}.`
    : "The normal assignment is open; no required overtime post was needed.", "success");
}

function seatNeedsOfficer(pos) {
  return (Array.isArray(pos?.cap) ? pos.cap : [pos?.cap]).includes("officer");
}

function removeAssignmentBlock({ date, unitId, employeeId, startMinute, reason }) {
  const unit = unitById(unitId);
  if (!unit || !state.assignments[date]) return false;
  state.assignments[date][unitId] = markManual(
    getAssignments(date, unitId).filter((person) => !(person.id === employeeId
      && blockOf(person, unitTourMinutes(unit)).start === Number(startMinute)))
  );
  const name = employeeById(employeeId)?.name || "Employee";
  addAudit(`${name} removed from ${unitLabel(unitId)} on ${formatDate(date)}${reason ? ` — ${reason}` : ""}.`, currentUserName());
  createNotification(`${name} removed from ${unitLabel(unitId)} for ${formatDate(date)}.`, "email", currentUserName());
  return true;
}

// Every open seat on the day's schedule this block could move to: on the same unit
// or any other unit running that date. "Open" = the seat has an uncovered gap that
// holds the block; "qualified" = seatAccepts + light duty; and the person must not
// be committed somewhere else in that window (their own current block is ignored,
// because moving it is the point). Returns [{ unit, pos, window, sameUnit }].
function seatMoveTargets(person, unit, date, fromRole) {
  const emp = resolvePerson(person);
  const srcTour = unitTourMinutes(unit);
  const abs = absoluteBlock(person, unit);
  const fullTour = isFullTour(person, srcTour);
  const elsewhere = (assignedBlocksForDate(date).get(person.id) || [])
    .filter((b) => b.unitId !== unit.id);
  const out = [];
  unitsForDate(date).forEach((target) => {
    if (!positionsForUnit(target)?.length) return;
    if (!employeeAvailableForUnit(emp, target, date)) return;
    const tour = unitTourMinutes(target);
    const base = unitTourStartHour(target) * 60;
    // A whole-tour assignment stays a whole tour on the new unit; a partial block
    // keeps its clock hours and must fit inside the new unit's tour.
    const win = fullTour ? { start: 0, end: tour } : { start: abs.start - base, end: abs.end - base };
    if (win.start < 0 || win.end > tour || win.start >= win.end) return;
    const targetAbs = { start: base + win.start, end: base + win.end };
    const sameUnit = target.id === unit.id;
    // Committed on another unit during that window (the source block is leaving).
    if (!sameUnit && elsewhere.some((b) => blocksOverlap(b, targetAbs))) return;
    const { seats } = assignPeopleToSeats(target.type, getAssignments(date, target.id), target, date);
    seats.forEach((seat) => {
      if (sameUnit && seat.pos.role === fromRole) return;
      if (!seatAccepts(seat.pos, emp) || certSeatBlock(emp, target, seat.pos.role, date)) return;
      if (!seat.gaps.some((g) => g.start <= win.start && g.end >= win.end)) return;
      out.push({ unit: target, pos: seat.pos, window: win, sameUnit });
    });
  });
  return out;
}

// Move one block to a seat found by seatMoveTargets. Same unit: re-pin the seat.
// Other unit: take the block off the old unit and put it on the new one, pinned to
// the seat, keeping its hours. Both units are stamped manual (a template push must
// not undo it) and the move is audited.
function applySeatMove({ date, unitId, personId, startMinute, target }) {
  const unit = unitById(unitId);
  const person = getAssignments(date, unitId).find((row) => row.id === personId
    && blockOf(row, unitTourMinutes(unit)).start === Number(startMinute));
  if (!unit || !person) return false;
  if (target.unit.id === unitId) {
    return !!updateAssignedPerson(date, unitId, personId, { _seat: target.pos.role }, startMinute);
  }
  const tour = unitTourMinutes(target.unit);
  const moved = { ...person, _seat: target.pos.role };
  delete moved._start;
  delete moved._end;
  if (!(target.window.start === 0 && target.window.end === tour)) {
    moved._start = target.window.start;
    moved._end = target.window.end;
  }
  state.assignments[date][unitId] = markManual(getAssignments(date, unitId).filter((row) => row !== person));
  state.assignments[date][target.unit.id] = markManual([...getAssignments(date, target.unit.id), moved]);
  return true;
}

// ─── Board moves: drag, tap-to-move and swap (design review phase 2) ──────────
// One engine behind both gestures. A SOURCE is a seated block or a Bench member:
//   { kind: "seat",  date, unitId, personId, startMinute, role }
//   { kind: "bench", date, employeeId, fromUnitId }
// boardMoveTargets() answers "where can this go?" with the SAME rules the Move
// dialog and the Bench dropdown already enforce (seatMoveTargets, seatAccepts,
// employeeAvailableForUnit, booked-elsewhere), plus one new action: SWAP, when a
// filled seat's occupant is qualified for the source seat and vice versa. Every
// change is one state edit, one audit line and one save, so a swap reaches the
// server in a single write -- never half done.
const BOARD_MOVE = { source: null, mode: null, targets: null };

function boardSeatKey(unitId, role) {
  return `${unitId}|${role}`;
}

function boardSourceRow(src) {
  if (src.kind !== "seat") return null;
  const unit = unitById(src.unitId);
  if (!unit) return null;
  return getAssignments(src.date, src.unitId).find((row) => row.id === src.personId
    && blockOf(row, unitTourMinutes(unit)).start === Number(src.startMinute)) || null;
}

function boardSourceName(src) {
  if (src.kind === "seat") return boardSourceRow(src)?.name || "Member";
  return employeeById(src.employeeId)?.name || "Member";
}

// Map of seatKey -> { action: "place" | "swap", unit, pos, window, other }.
function boardMoveTargets(src) {
  const out = new Map();
  const date = src.date;
  if (src.kind === "seat") {
    const unit = unitById(src.unitId);
    const person = boardSourceRow(src);
    if (!unit || !person || isAbsent(person)) return out;
    seatMoveTargets(person, unit, date, src.role).forEach((target) => {
      out.set(boardSeatKey(target.unit.id, target.pos.role), { action: "place", ...target });
    });
    // Swaps are whole-tour for whole-tour only: a partial block trading with a
    // full tour has no single obvious meaning, and guessing is how hours go missing.
    if (!isFullTour(person, unitTourMinutes(unit))) return out;
    const me = resolvePerson(person);
    const sourcePos = (positionsForUnit(unit) || []).find((pos) => pos.role === src.role);
    if (!sourcePos) return out;
    unitsForDate(date).forEach((target) => {
      if (isAdminUnit(target) || !positionsForUnit(target)?.length) return;
      if (target.id !== unit.id && !employeeAvailableForUnit(me, target, date)) return;
      const { seats } = assignPeopleToSeats(target.type, getAssignments(date, target.id), target, date);
      seats.forEach((seat) => {
        const key = boardSeatKey(target.id, seat.pos.role);
        if (out.has(key)) return;
        if (target.id === unit.id && seat.pos.role === src.role) return;
        if (seat.people.length !== 1) return;
        const other = seat.people[0];
        if (!other || other.id === person.id || isAbsent(other)) return;
        if (!isFullTour(other, unitTourMinutes(target))) return;
        const them = resolvePerson(other);
        if (!seatAccepts(seat.pos, me) || !seatAccepts(sourcePos, them)) return;
        if (certSeatBlock(me, target, seat.pos.role, date) || certSeatBlock(them, unit, src.role, date)) return;
        if (target.id !== unit.id && !employeeAvailableForUnit(them, unit, date)) return;
        out.set(key, { action: "swap", unit: target, pos: seat.pos, other,
          window: { start: 0, end: unitTourMinutes(target) } });
      });
    });
    return out;
  }
  // Bench member: whole tour onto an open, qualified seat. (A split tour or a
  // seat that is only partly open still uses the dropdowns on the card.)
  const employee = employeeById(src.employeeId);
  if (!employee) return out;
  const leaving = src.fromUnitId || "";
  const elsewhere = (assignedBlocksForDate(date).get(employee.id) || []).filter((b) => b.unitId !== leaving);
  unitsForDate(date).forEach((target) => {
    if (isAdminUnit(target) || !positionsForUnit(target)?.length) return;
    if (!employeeAvailableForUnit(employee, target, date)) return;
    const tour = unitTourMinutes(target);
    const base = unitTourStartHour(target) * 60;
    if (elsewhere.some((b) => blocksOverlap(b, { start: base, end: base + tour }))) return;
    const { seats } = assignPeopleToSeats(target.type, getAssignments(date, target.id), target, date);
    seats.forEach((seat) => {
      if (!seatAccepts(seat.pos, employee) || certSeatBlock(employee, target, seat.pos.role, date)) return;
      if (!seat.gaps.some((g) => g.start <= 0 && g.end >= tour)) return;
      out.set(boardSeatKey(target.id, seat.pos.role), { action: "place", unit: target, pos: seat.pos,
        window: { start: 0, end: tour } });
    });
  });
  return out;
}

// Swap two whole-tour blocks. Same unit: exchange seat pins. Two units: each
// person moves to the other's unit and seat. Both unit-days are stamped manual.
function applySeatSwap(src, target) {
  const date = src.date;
  const unit = unitById(src.unitId);
  const mine = boardSourceRow(src);
  const other = target.other;
  if (!unit || !mine || !other) return false;
  if (target.unit.id === unit.id) {
    state.assignments[date][unit.id] = markManual(getAssignments(date, unit.id).map((row) => {
      if (row === mine) return { ...row, _seat: target.pos.role };
      if (row === other) return { ...row, _seat: src.role };
      return row;
    }));
    return true;
  }
  const strip = (row, seat) => { const copy = { ...row, _seat: seat }; delete copy._start; delete copy._end; return copy; };
  state.assignments[date][unit.id] = markManual([
    ...getAssignments(date, unit.id).filter((row) => row !== mine), strip(other, src.role)]);
  state.assignments[date][target.unit.id] = markManual([
    ...getAssignments(date, target.unit.id).filter((row) => row !== other), strip(mine, target.pos.role)]);
  return true;
}

// Perform a move found by boardMoveTargets. Returns a short description, or ""
// when nothing changed. Saving and Undo are the caller's (commitBoardMove).
function performBoardMove(src, target) {
  const date = src.date;
  const who = boardSourceName(src);
  const where = `${target.pos.label} on ${target.unit.name}`;
  if (src.kind === "bench") {
    const ok = moveDisplacedPerson({ date, employeeId: src.employeeId, fromUnitId: src.fromUnitId || "", toUnitId: target.unit.id, role: target.pos.role });
    if (!ok) return "";
    updateAssignedPerson(date, target.unit.id, src.employeeId, { _seat: target.pos.role });
    addAudit(`${who} placed in ${where} for ${formatDate(date)}.`, currentUserName());
    return `${who} placed in ${where}`;
  }
  const fromUnit = unitById(src.unitId);
  if (target.action === "swap") {
    const otherName = target.other.name || "member";
    if (!applySeatSwap(src, target)) return "";
    addAudit(`${who} (${src.role} on ${fromUnit.name}) and ${otherName} (${target.pos.role} on ${target.unit.name}) swapped seats for ${formatDate(date)}.`, currentUserName());
    if (target.unit.id !== src.unitId) {
      createNotification(`${who} moved to ${target.unit.name} for ${formatDate(date)}.`, "email", currentUserName());
      createNotification(`${otherName} moved to ${fromUnit.name} for ${formatDate(date)}.`, "email", currentUserName());
    }
    return `${who} and ${otherName} swapped`;
  }
  if (!applySeatMove({ date, unitId: src.unitId, personId: src.personId, startMinute: src.startMinute, target })) return "";
  addAudit(`${who} intentionally moved from ${src.role || "unrecorded position"} on ${fromUnit.name} to ${where} for ${formatDate(date)}.`, currentUserName());
  if (target.unit.id !== src.unitId) {
    createNotification(`${who} moved to ${target.unit.name} for ${formatDate(date)}.`, "email", currentUserName());
  }
  return `${who} moved to ${where}`;
}

function commitBoardMove(src, target) {
  const date = src.date;
  // Undo restores this date's assignments exactly as they were. It is offered
  // for a few seconds only, and only for the move just made.
  const before = JSON.parse(JSON.stringify(state.assignments[date] || {}));
  const message = performBoardMove(src, target);
  cancelBoardMove();
  if (!message) { render(); return false; }
  render();
  persistAppState(target.action === "swap" ? "Seats swapped" : "Position moved");
  showUndoToast(`${message}.`, () => {
    state.assignments[date] = before;
    addAudit(`Undid: ${message} (${formatDate(date)}).`, currentUserName());
    render();
    persistAppState("Move undone");
  });
  return true;
}

function startBoardMove(src, mode) {
  if (state.currentRole !== "supervisor") return;
  // Starting the next move closes the previous move's Undo; the toast and the
  // move bar would otherwise sit on top of each other on a phone.
  document.getElementById("app-toast")?.remove();
  BOARD_MOVE.source = src;
  BOARD_MOVE.mode = mode;
  BOARD_MOVE.targets = boardMoveTargets(src);
  if (mode === "tap" && !BOARD_MOVE.targets.size) {
    cancelBoardMove();
    showToast(`No open or swappable seat fits ${boardSourceName(src)} for that block.`, "error");
    return;
  }
  decorateBoardMove();
}

function cancelBoardMove() {
  BOARD_MOVE.source = null;
  BOARD_MOVE.mode = null;
  BOARD_MOVE.targets = null;
  document.body.classList.remove("is-board-moving");
  document.querySelectorAll(".is-move-target, .is-move-swap, .is-move-source, .is-drop-hover").forEach((el) =>
    el.classList.remove("is-move-target", "is-move-swap", "is-move-source", "is-drop-hover"));
  document.querySelectorAll(".move-here").forEach((el) => el.remove());
  document.getElementById("board-move-bar")?.remove();
}

// Light up every target. In tap mode each target also gets a real button, so the
// whole thing works from the keyboard and on a phone, not only with a mouse.
function decorateBoardMove() {
  const { source, targets, mode } = BOARD_MOVE;
  if (!source || !targets) return;
  document.body.classList.add("is-board-moving");
  document.querySelectorAll(".move-here").forEach((el) => el.remove());
  document.querySelectorAll("[data-seat-key]").forEach((row) => {
    const target = targets.get(row.dataset.seatKey);
    row.classList.toggle("is-move-target", !!target);
    row.classList.toggle("is-move-swap", target?.action === "swap");
    if (target && mode === "tap") {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "move-here";
      button.dataset.moveHere = row.dataset.seatKey;
      button.textContent = target.action === "swap" ? `Swap with ${target.other.name}` : "Place here";
      row.appendChild(button);
    }
  });
  const sourceEl = source.kind === "seat"
    ? document.querySelector(`[data-drag-seat="${CSS.escape(source.personId)}"][data-unit="${CSS.escape(source.unitId)}"][data-start="${source.startMinute}"]`)
    : document.querySelector(`[data-drag-bench="${CSS.escape(source.employeeId)}"]`);
  sourceEl?.closest(".seat-row, .displaced-row")?.classList.add("is-move-source");
  if (mode !== "tap") return;
  let bar = document.getElementById("board-move-bar");
  if (!bar) {
    bar = document.createElement("div");
    bar.id = "board-move-bar";
    bar.className = "board-move-bar";
    bar.setAttribute("role", "status");
    document.body.appendChild(bar);
  }
  // Count the seats actually highlighted on screen (a unit with two open rider
  // seats shows one "Add rider" row), so the number matches what you can tap.
  const shown = [...new Set([...document.querySelectorAll(".seat-row.is-move-target")].map((row) => row.dataset.seatKey))]
    .map((key) => targets.get(key)).filter(Boolean);
  const swaps = shown.filter((t) => t.action === "swap").length;
  const places = shown.length - swaps;
  bar.innerHTML = `<span><strong>${escapeHtml(boardSourceName(source))}</strong> selected.
      Tap a highlighted seat: ${places} open${swaps ? `, ${swaps} swap${swaps === 1 ? "" : "s"}` : ""}.</span>
    <span class="board-move-actions">
      ${source.kind === "seat" ? '<button type="button" class="button button-secondary button-small" data-move-list>List options</button>' : ""}
      <button type="button" class="button button-secondary button-small" data-move-cancel>Cancel <kbd>Esc</kbd></button>
    </span>`;
}

function showUndoToast(message, onUndo) {
  document.getElementById("app-toast")?.remove();
  const toast = document.createElement("div");
  toast.id = "app-toast";
  toast.className = "app-toast app-toast-success app-toast-undo";
  toast.setAttribute("role", "status");
  toast.innerHTML = `<span>${escapeHtml(message)}</span><button type="button" class="toast-undo">Undo</button>`;
  document.body.appendChild(toast);
  let done = false;
  toast.querySelector(".toast-undo").addEventListener("click", () => {
    if (done) return;
    done = true;
    toast.remove();
    onUndo();
    showToast("Move undone.", "success");
  });
  requestAnimationFrame(() => requestAnimationFrame(() => toast.classList.add("is-visible")));
  setTimeout(() => {
    done = true;
    toast.classList.remove("is-visible");
    setTimeout(() => toast.remove(), 350);
  }, 8000);
}

// Delegated once: the board is re-rendered on every change, the document is not.
function attachBoardMoveEvents() {
  document.addEventListener("click", (event) => {
    const here = event.target.closest("[data-move-here]");
    if (here && BOARD_MOVE.source) {
      const target = BOARD_MOVE.targets?.get(here.dataset.moveHere);
      if (target) commitBoardMove(BOARD_MOVE.source, target);
      return;
    }
    if (event.target.closest("[data-move-cancel]")) { cancelBoardMove(); return; }
    if (event.target.closest("[data-move-list]") && BOARD_MOVE.source?.kind === "seat") {
      const src = BOARD_MOVE.source;
      cancelBoardMove();
      openSeatMoveDialog({ personId: src.personId, unitId: src.unitId, date: src.date, startMinute: src.startMinute, fromRole: src.role });
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && BOARD_MOVE.source) cancelBoardMove();
  });
  document.addEventListener("dragstart", (event) => {
    const seat = event.target.closest?.("[data-drag-seat]");
    const bench = event.target.closest?.("[data-drag-bench]");
    if (!seat && !bench) return;
    const src = seat
      ? { kind: "seat", date: seat.dataset.date, unitId: seat.dataset.unit, personId: seat.dataset.dragSeat,
          startMinute: Number(seat.dataset.start), role: seat.dataset.role }
      : { kind: "bench", date: bench.dataset.date, employeeId: bench.dataset.dragBench, fromUnitId: bench.dataset.fromUnit || "" };
    cancelBoardMove();
    startBoardMove(src, "drag");
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", boardSourceName(src));
  });
  document.addEventListener("dragover", (event) => {
    if (BOARD_MOVE.mode !== "drag") return;
    const row = event.target.closest?.("[data-seat-key]");
    document.querySelectorAll(".is-drop-hover").forEach((el) => { if (el !== row) el.classList.remove("is-drop-hover"); });
    if (!row || !BOARD_MOVE.targets?.has(row.dataset.seatKey)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    row.classList.add("is-drop-hover");
  });
  document.addEventListener("drop", (event) => {
    if (BOARD_MOVE.mode !== "drag") return;
    const row = event.target.closest?.("[data-seat-key]");
    const target = row && BOARD_MOVE.targets?.get(row.dataset.seatKey);
    if (!target) return;
    event.preventDefault();
    commitBoardMove(BOARD_MOVE.source, target);
  });
  document.addEventListener("dragend", () => {
    if (BOARD_MOVE.mode === "drag") cancelBoardMove();
  });
}

// Units grouped by station (the same station the print sheet uses: the unit's
// station setting, else the 3-digit number in its id/name), stations in number
// order, units in board order inside each. Each station is its own grid, so a
// short Batt card no longer leaves a ragged hole beside a tall Ladder card on
// a mixed row; cards on one row share a height.
function dayStationGroupsHtml(date, shift) {
  const groups = new Map();
  unitsForDate(date).forEach((unit) => {
    const station = printStationOf(unit) || "Other";
    if (!groups.has(station)) groups.set(station, []);
    groups.get(station).push(unit);
  });
  const dangerUnits = new Set(getStaffingAlerts(date).filter((a) => a.level === "danger").map((a) => a.unitId));
  const order = [...groups.keys()].sort((a, b) => (a === "Other") - (b === "Other")
    || String(a).localeCompare(String(b), undefined, { numeric: true }));
  return order.map((station) => {
    const units = groups.get(station);
    const short = units.filter((unit) => dangerUnits.has(unit.id)).length;
    const label = station === "Other" ? "Other units" : `Station ${station}`;
    return `<section class="station-group" aria-label="${escapeHtml(label)}">
        <h3 class="station-heading">${escapeHtml(label)}
          <span class="station-meta">${units.length} unit${units.length === 1 ? "" : "s"}${short
            ? ` · <span class="station-short">${short} short</span>` : " · staffed"}</span></h3>
        <div class="timeline-grid">${units.map((unit) => renderUnitCard(unit, date, shift)).join("")}</div>
      </section>`;
  }).join("");
}

// The Day board: Bench (unassigned and off this tour) beside the unit columns.
// With nobody on the Bench the units take the full width.
function dayBoardHtml(date, unitsMarkup) {
  const bench = `${displacedBoardHtml(date)}${offBoardHtml(date)}`;
  const grid = `<div class="day-units">${unitsMarkup || '<div class="empty-state">No visible units scheduled for this day.</div>'}</div>`;
  if (!bench.trim()) return grid;
  return `<div class="day-board">
      <aside class="bench" aria-label="Bench: unassigned and off this tour">
        <h3 class="bench-title">Bench</h3>
        ${bench}
      </aside>
      ${grid}
    </div>`;
}

function openSeatMoveDialog({ personId, unitId, date, startMinute, fromRole }) {
  const unit = unitById(unitId);
  const person = getAssignments(date, unitId).find((row) => row.id === personId
    && blockOf(row, unitTourMinutes(unit)).start === Number(startMinute));
  if (!unit || !person) return;
  const targets = seatMoveTargets(person, unit, date, fromRole);
  if (!targets.length) return showToast("No open qualified seat is available for that block.", "error");

  // This unit first, then the rest in board order; each unit is one option group.
  const unitsInOrder = [unit, ...unitsForDate(date).filter((u) => u.id !== unit.id)];
  const options = unitsInOrder.map((u) => {
    const rows = targets.map((t, i) => ({ t, i })).filter(({ t }) => t.unit.id === u.id);
    if (!rows.length) return "";
    return `<optgroup label="${escapeHtml(u.id === unit.id ? `${u.name} (this unit)` : u.name)}">${
      rows.map(({ t, i }) => `<option value="${i}">${escapeHtml(t.pos.label)}${
        isFullTour(person, unitTourMinutes(unit)) ? "" : ` — ${escapeHtml(windowLabel(t.window, t.unit))}`}</option>`).join("")}</optgroup>`;
  }).join("");

  document.getElementById("seat-move-dialog")?.remove();
  const dlg = document.createElement("dialog");
  dlg.id = "seat-move-dialog";
  dlg.className = "app-dialog";
  dlg.innerHTML = `<form method="dialog" class="dialog-body">
    <h3>Move ${escapeHtml(person.name)}</h3>
    <p class="helper-text">${escapeHtml(unit.name)} · ${formatDate(date)} · ${escapeHtml(fromRole || "unrecorded position")}.
      Any open seat on today's schedule they are qualified for. This changes only this assigned block and is recorded in the schedule audit.</p>
    <label>Move to
      <select id="seat-move-target">${options}</select>
    </label>
    <div class="dialog-footer"><button value="cancel" formnovalidate class="button button-secondary">Cancel</button>
      <button id="seat-move-save" value="save" class="button button-primary">Record move</button></div>
  </form>`;
  document.body.appendChild(dlg);
  dlg.querySelector("#seat-move-save").addEventListener("click", (event) => {
    event.preventDefault();
    const target = targets[Number(dlg.querySelector("#seat-move-target").value)];
    if (!target) return;
    if (!applySeatMove({ date, unitId, personId, startMinute, target })) return;
    const where = target.unit.id === unitId ? `${target.pos.role} on ${unit.name}` : `${target.pos.role} on ${target.unit.name}`;
    addAudit(`${person.name} intentionally moved from ${fromRole || "unrecorded position"} on ${unit.name} to ${where} for ${formatDate(date)}.`, currentUserName());
    if (target.unit.id !== unitId) {
      createNotification(`${person.name} moved to ${target.unit.name} for ${formatDate(date)}.`, "email", currentUserName());
    }
    dlg.close();
    render();
    persistAppState("Position moved");
    showToast(`${person.name} moved to ${target.pos.label}${target.unit.id === unitId ? "" : ` on ${target.unit.name}`}.`, "success");
  });
  dlg.addEventListener("close", () => dlg.remove());
  dlg.showModal();
}

function openOfficerSeatRemovalDialog({ date, unitId, employeeId, startMinute, role }) {
  const unit = unitById(unitId);
  const person = getAssignments(date, unitId).find((row) => row.id === employeeId
    && blockOf(row, unitTourMinutes(unit)).start === Number(startMinute));
  const target = (positionsForUnit(unit) || []).find((pos) => pos.role === role);
  if (!unit || !person || !target) return;
  const outgoing = blockOf(person, unitTourMinutes(unit));
  const candidates = getAssignments(date, unitId).filter((row) => row.id !== employeeId && !isAbsent(row)
    && row._seat !== role && blocksOverlap(blockOf(row, unitTourMinutes(unit)), outgoing)
    && seatAccepts(target, resolvePerson(row)) && !certSeatBlock(row, unit, role, date));
  const uniqueCandidates = candidates.filter((row, index) => candidates.findIndex((other) => other.id === row.id) === index);

  document.getElementById("officer-seat-removal-dialog")?.remove();
  const dlg = document.createElement("dialog");
  dlg.id = "officer-seat-removal-dialog";
  dlg.className = "app-dialog";
  dlg.innerHTML = `<form method="dialog" class="dialog-body">
    <h3>Remove ${escapeHtml(person.name)} from ${escapeHtml(target.label)}?</h3>
    <p class="helper-text">${escapeHtml(unit.name)} · ${formatDate(date)}. The app will not move another member into this higher-qualified seat automatically.</p>
    <fieldset class="dialog-group dialog-decision">
      <legend>Choose the coverage action</legend>
      <label class="check-tile"><input type="radio" name="officer-seat-action" value="vacant" checked><span>Leave ${escapeHtml(target.label)} vacant</span></label>
      ${uniqueCandidates.length ? `<label class="check-tile"><input type="radio" name="officer-seat-action" value="move"><span>Deliberately move an eligible member up</span></label>
        <label id="officer-seat-candidate-wrap">Eligible member<select id="officer-seat-candidate">${uniqueCandidates.map((row) => `<option value="${escapeHtml(row.id)}" data-start="${blockOf(row, unitTourMinutes(unit)).start}">${escapeHtml(row.name)}${row._seat ? ` — from ${escapeHtml(row._seat)}` : ""}</option>`).join("")}</select></label>` : ""}
      <label class="check-tile"><input type="radio" name="officer-seat-action" value="overtime"><span>Create an unannounced voluntary overtime opening</span></label>
    </fieldset>
    <p id="officer-seat-error" class="helper-text dialog-error hidden"></p>
    <div class="dialog-footer"><button value="cancel" formnovalidate class="button button-secondary">Cancel</button>
      <button id="officer-seat-remove" value="save" class="button button-primary">Remove and continue</button></div>
  </form>`;
  document.body.appendChild(dlg);
  const candidateWrap = dlg.querySelector("#officer-seat-candidate-wrap");
  dlg.querySelectorAll('[name="officer-seat-action"]').forEach((radio) => radio.addEventListener("change", () => {
    candidateWrap?.classList.toggle("hidden", radio.value !== "move" || !radio.checked);
  }));
  candidateWrap?.classList.add("hidden");
  dlg.querySelector("#officer-seat-remove").addEventListener("click", (event) => {
    event.preventDefault();
    const action = dlg.querySelector('[name="officer-seat-action"]:checked')?.value;
    if (!action) return;
    removeAssignmentBlock({ date, unitId, employeeId, startMinute, reason: `${target.label} coverage decision: ${action}` });
    if (action === "move") {
      const selected = dlg.querySelector("#officer-seat-candidate").selectedOptions[0];
      const moved = employeeById(selected.value);
      updateAssignedPerson(date, unitId, selected.value, { _seat: role }, selected.dataset.start);
      addAudit(`${moved?.name || "Eligible member"} intentionally moved to ${target.label} after ${person.name} was removed on ${formatDate(date)}.`, currentUserName());
    } else if (action === "overtime") {
      const gap = coverageGaps(date, 1).find((item) => item.unitId === unitId && item.role === role);
      if (gap) ensureOvertimePost(gap, "requested");
      addAudit(`Unannounced voluntary overtime opening created for ${target.label} on ${unit.name} for ${formatDate(date)}.`, currentUserName());
    }
    dlg.close();
    render();
    persistAppState("Officer seat coverage decision");
    showToast(action === "overtime" ? "Officer removed; voluntary overtime opening created without notice." : "Officer removed; coverage decision recorded.", "success");
  });
  dlg.addEventListener("close", () => dlg.remove());
  dlg.showModal();
}

// Editing a person's hours on a seat row. Like every other edit on this board
// there is no Save button: the change persists on `change`, and the field itself
// reports whether it reached the server (flashPayFieldSaved).
// ─── Time off ────────────────────────────────────────────────────────────────
// Recording PTO does two separate things, and conflating them is the mistake this
// dialog exists to prevent:
//   1. The member comes off the seat. Always. The rig is short and says so.
//   2. Whether to CALL SOMEONE IN for those hours is a decision a chief makes,
//      never something the app does on its own (BACKLOG.md §1). Answering "no"
//      leaves the seat visibly short but keeps the hours off the overtime board.
// `training: true` opens the same dialog as "At training": reason preset to
// Training and "Part of it" selected, so a chief splitting a tour for a training
// block types only the hours.
function openTimeOffDialog({ personId, unitId, date, startMinute, training = false }) {
  const unit = unitById(unitId);
  const tour = unitTourMinutes(unit);
  const person = getAssignments(date, unitId)
    .find((p) => p.id === personId && blockOf(p, tour).start === Number(startMinute));
  if (!person || !unit) return;
  const blk = blockOf(person, tour);

  document.getElementById("time-off-dialog")?.remove();
  const dlg = document.createElement("dialog");
  dlg.id = "time-off-dialog";
  dlg.className = "app-dialog";
  dlg.innerHTML = timeOffDialogHtml(person, unit, date, blk, { training });
  document.body.appendChild(dlg);
  wireTimeOffDialog(dlg, { person, personId, unit, unitId, date, blk });
  dlg.addEventListener("close", () => dlg.remove());
  dlg.showModal();
}

function timeOffDialogHtml(person, unit, date, blk, { training = false } = {}) {
  const tour = unitTourMinutes(unit);
  // A training split defaults to the first 5 hours (or the whole block if shorter).
  const partEnd = training ? Math.min(blk.end, blk.start + 300) : blk.end;
  return `
    <form method="dialog" class="dialog-body">
      <h3>${training ? "At training" : "Time off"} — ${escapeHtml(person.name)}</h3>
      <p class="helper-text">${escapeHtml(unit.name)} · ${formatDate(date)} ·
        currently ${windowLabel(blk, unit)} (${durationLabel(blk.end - blk.start)})</p>

      <label>Reason
        <select id="off-reason">
          ${ABSENCE_REASONS.map((r) => `<option value="${r.code}"${training && r.code === ABSENCE_TRAINING_CODE ? " selected" : ""}>${escapeHtml(r.label)}</option>`).join("")}
        </select>
      </label>
      <label>Note <input id="off-note" type="text" maxlength="200"
        placeholder="Required for “Other”" aria-describedby="off-note-hint"></label>
      <p id="off-note-hint" class="helper-text hidden">Say what this time off is — “Other” can’t be saved without a note.</p>
      <p id="off-training-hint" class="helper-text${training ? "" : " hidden"}">Training keeps the member on duty and paid as worked
        hours. The seat shows open for these hours so someone can cover it.</p>

      <fieldset class="dialog-group">
        <legend>Hours off</legend>
        <label class="check-tile"><input type="radio" name="off-span" value="full"${training ? "" : " checked"}>
          <span>The whole ${durationLabel(blk.end - blk.start)}</span></label>
        <label class="check-tile"><input type="radio" name="off-span" value="part"${training ? " checked" : ""}>
          <span>Part of it</span></label>
        <div id="off-part" class="dialog-times${training ? "" : " hidden"}">
          <input id="off-start" type="time" step="1800" value="${minuteToTimeValue(blk.start, unit)}"
            aria-label="Time off starts">
          <span aria-hidden="true">–</span>
          <input id="off-end" type="time" step="1800" value="${minuteToTimeValue(partEnd, unit)}"
            aria-label="Time off ends">
        </div>
      </fieldset>

      <fieldset class="dialog-group">
        <legend>Dates</legend>
        <div class="dialog-times">
          <label>From <input id="off-from" type="date" value="${date}"></label>
          <label>Through <input id="off-to" type="date" value="${date}"></label>
        </div>
        <p class="helper-text">Only tours this member is already scheduled on
          ${escapeHtml(unit.name)} are changed — a date they were never on is skipped.</p>
      </fieldset>

      <fieldset class="dialog-group dialog-decision">
        <legend>Open these hours for backfill?</legend>
        <p class="helper-text">The seat shows short either way. This decides whether
          the hours go to the overtime board to be filled.</p>
        <label class="check-tile"><input type="radio" name="off-fill" value="yes">
          <span>Yes — post to the overtime board</span></label>
        <label class="check-tile"><input type="radio" name="off-fill" value="no">
          <span>No — leave it short, don’t call anyone in</span></label>
      </fieldset>

      <p id="off-error" class="helper-text dialog-error hidden"></p>
      <div class="dialog-footer">
        <button value="cancel" formnovalidate class="button button-secondary">Cancel</button>
        <button id="off-save" value="save" class="button button-primary">${training ? "Record training" : "Record time off"}</button>
      </div>
    </form>`;
}

function wireTimeOffDialog(dlg, { person, personId, unit, unitId, date, blk }) {
  const tour = unitTourMinutes(unit);
  const partBox = dlg.querySelector("#off-part");
  dlg.querySelectorAll('[name="off-span"]').forEach((radio) => {
    radio.addEventListener("change", () => partBox.classList.toggle("hidden", radio.value !== "part"));
  });

  const fail = (msg) => {
    const el = dlg.querySelector("#off-error");
    el.textContent = msg;
    el.classList.remove("hidden");
  };

  const noteHint = dlg.querySelector("#off-note-hint");
  const reasonSelect = dlg.querySelector("#off-reason");
  const trainingHint = dlg.querySelector("#off-training-hint");
  const syncNoteHint = () => {
    const needed = reasonSelect.value === "OTHER";
    noteHint.classList.toggle("hidden", !needed);
    trainingHint?.classList.toggle("hidden", reasonSelect.value !== ABSENCE_TRAINING_CODE);
    dlg.querySelector("#off-note").required = needed;
  };
  reasonSelect.addEventListener("change", syncNoteHint);
  syncNoteHint();

  dlg.querySelector("#off-save").addEventListener("click", (event) => {
    event.preventDefault();
    const reason = dlg.querySelector("#off-reason").value;
    const note = dlg.querySelector("#off-note").value.trim().slice(0, 200);
    if (reason === "OTHER" && !note) return fail("Add a note explaining the “Other” time off.");
    const whole = dlg.querySelector('[name="off-span"]:checked').value === "full";
    let start = blk.start;
    let end = blk.end;
    if (!whole) {
      start = timeValueToMinute(dlg.querySelector("#off-start").value, { unit });
      end = timeValueToMinute(dlg.querySelector("#off-end").value, { preferEnd: true, unit });
      if (start === null || end === null) return fail("Enter both times on the half hour.");
      if (start >= end) return fail("Time off has to end after it starts.");
      if (start < blk.start || end > blk.end) {
        return fail(`They are only on this unit ${windowLabel(blk, unit)}. Time off has to sit inside that.`);
      }
    }

    // No default on purpose: a chief has to actually answer this one.
    const fillChoice = dlg.querySelector('[name="off-fill"]:checked');
    if (!fillChoice) return fail("Say whether to open these hours for backfill.");
    const openForBackfill = fillChoice.value === "yes";

    const from = dlg.querySelector("#off-from").value || date;
    const to = dlg.querySelector("#off-to").value || from;
    if (to < from) return fail("The end date is before the start date.");

    const result = applyTimeOff({
      personId, unitId, from, to, start, end, reason, note, openForBackfill,
    });
    dlg.close();
    dlg.remove();
    if (!result.applied) {
      window.alert(`Nothing changed.\n\n${employeeById(personId)?.name || "That member"} is not ` +
        `scheduled on ${unitLabel(unitId)} for any date in that range.`);
      return;
    }
    const skipped = result.skipped
      ? `\n\n${result.skipped} date${result.skipped === 1 ? "" : "s"} in the range skipped — not scheduled on this unit.`
      : "";
    showToast(`${absenceLabel(reason)} recorded for ${result.applied} tour${result.applied === 1 ? "" : "s"}.${skipped}`, "success");
    render();
    persistAppState("Time off recorded");
  });
}

// Write the absence across a date range. Each shift day is its own row, so a 48
// stays two rows and payroll reads the hours right.
function applyTimeOff({ personId, unitId, from, to, start, end, reason, note, openForBackfill }) {
  const unit = unitById(unitId);
  const tour = unitTourMinutes(unit);
  let applied = 0;
  let skipped = 0;

  for (let day = from; day <= to; day = addDays(day, 1)) {
    const list = getAssignments(day, unitId);
    // PTO applies to tours they were actually scheduled for. A date they were
    // never on has nothing to take off, and inventing a row there would put them
    // on a rig they were not assigned to.
    const idx = list.findIndex((p) => p.id === personId && !isAbsent(p)
      && blockOf(p, tour).start <= start && blockOf(p, tour).end >= end);
    if (idx === -1) { skipped += 1; continue; }

    const existing = list[idx];
    const eb = blockOf(existing, tour);
    const stamp = (block, extra) => {
      const next = { ...existing, ...extra };
      if (block.start === 0 && block.end === tour) { delete next._start; delete next._end; }
      else { next._start = block.start; next._end = block.end; }
      return next;
    };

    const offPart = stamp({ start, end }, {
      _off: reason,
      _offNote: note || "",
      // The absence carries the decision, so the overtime board can honour it
      // without a second place to look.
      ...(openForBackfill ? { _noFill: undefined } : { _noFill: "1" }),
      // Pay coding belongs to the hours actually worked, not to the hours off.
      _pay: undefined, _payNote: undefined, _payFor: undefined,
    });
    Object.keys(offPart).forEach((k) => { if (offPart[k] === undefined) delete offPart[k]; });

    const rebuilt = list.filter((_, i) => i !== idx);
    // Whatever of the original block they still WORK stays as its own row.
    if (eb.start < start) rebuilt.push(stamp({ start: eb.start, end: start }, {}));
    rebuilt.push(offPart);
    if (end < eb.end) rebuilt.push(stamp({ start: end, end: eb.end }, {}));

    if (!state.assignments[day]) state.assignments[day] = {};
    state.assignments[day][unitId] = markManual(rebuilt);
    applied += 1;

    addAudit(
      `${employeeById(personId)?.name || "Employee"} off ${reason} on ${unitLabel(unitId)} ` +
      `${formatDate(day)} ${windowLabel({ start, end }, unit)} (${durationLabel(end - start)})` +
      `${openForBackfill ? " — posted for backfill" : " — left short, no backfill"}` +
      `${note ? `: ${note}` : ""}.`,
      currentUserName(),
    );
  }
  return { applied, skipped };
}

function openManualTradeDialog({ personId, unitId, date, startMinute, role }) {
  const unit = unitById(unitId);
  if (!unit) return;
  const tour = unitTourMinutes(unit);
  const person = getAssignments(date, unitId)
    .find((item) => item.id === personId && blockOf(item, tour).start === Number(startMinute));
  const position = positionsForUnit(unit).find((item) => item.role === role);
  if (!person || !position) return;

  document.getElementById("manual-trade-dialog")?.remove();
  const dlg = document.createElement("dialog");
  dlg.id = "manual-trade-dialog";
  dlg.className = "app-dialog";
  dlg.innerHTML = manualTradeDialogHtml(person, unit, date, blockOf(person, tour), position);
  document.body.appendChild(dlg);
  wireManualTradeDialog(dlg, { personId, unitId, date, startMinute: Number(startMinute) });
  dlg.addEventListener("close", () => dlg.remove());
  dlg.showModal();
}

function manualTradeDialogHtml(person, unit, date, blk, position) {
  const options = seatDropdownOptions(position, unit, date, blk);
  const unavailable = !options;
  return `
    <form method="dialog" class="dialog-body">
      <h3>Record trade — ${escapeHtml(person.name)}</h3>
      <p class="helper-text">${escapeHtml(unit.name)} · ${formatDate(date)} ·
        ${windowLabel(blk, unit)} (${durationLabel(blk.end - blk.start)})</p>
      <p class="helper-text">${escapeHtml(person.name)} remains paid but is not on duty. The covering member works unpaid. An existing banked day between these members is settled automatically.</p>
      <label>Covering member
        <select id="trade-working-member" ${unavailable ? "disabled" : ""}>
          <option value="">— choose —</option>${options}
        </select>
      </label>
      ${unavailable ? `<p class="helper-text">No qualified, available members can cover this seat.</p>` : ""}
      <label>Note <input id="trade-note" type="text" maxlength="300" placeholder="Optional"></label>
      <p id="manual-trade-error" class="helper-text dialog-error hidden"></p>
      <div class="dialog-footer">
        <button value="cancel" formnovalidate class="button button-secondary">Cancel</button>
        <button id="manual-trade-save" value="save" class="button button-primary" ${unavailable ? "disabled" : ""}>Record trade</button>
      </div>
    </form>`;
}

function wireManualTradeDialog(dlg, { personId, unitId, date, startMinute }) {
  const fail = (message) => {
    const error = dlg.querySelector("#manual-trade-error");
    error.textContent = message;
    error.classList.remove("hidden");
  };
  dlg.querySelector("#manual-trade-save")?.addEventListener("click", async (event) => {
    event.preventDefault();
    const workingEmployeeId = dlg.querySelector("#trade-working-member")?.value;
    if (!workingEmployeeId) return fail("Choose the member covering this trade.");
    const save = dlg.querySelector("#manual-trade-save");
    save.disabled = true;
    try {
      const response = await fetch(manualTradesApiUrl(), {
        method: "POST",
        headers: await schedulerApiHeaders(),
        body: JSON.stringify({
          date,
          unitId,
          paidEmployeeId: personId,
          workingEmployeeId,
          startMinute,
          note: dlg.querySelector("#trade-note")?.value.trim().slice(0, 300) || "",
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || "Could not record the trade.");
      await loadRemoteStateAfterAuth();
      render();
      dlg.close();
      showToast(data.settled ? "Trade recorded and banked day settled." : "Trade recorded and banked day added.", "success");
    } catch (error) {
      fail(error.message || "Could not record the trade. Try again.");
      save.disabled = false;
    }
  });
}

function attachManualTradeEvents(scope) {
  const root = scope || document;
  [...root.querySelectorAll(".seat-trade")].forEach((button) => {
    button.addEventListener("click", () => {
      const { tradePerson: personId, tradeUnit: unitId, tradeDate: date, tradeStart: startMinute, tradeRole: role } = button.dataset;
      openManualTradeDialog({ personId, unitId, date, startMinute, role });
    });
  });
}

async function openStudentRiderDialog({ unitId, date }) {
  const unit = unitById(unitId);
  if (!unit || !canManageStudentRiders() || !usesSchedulerApi()) return;
  let rider = null;
  if (studentRiderFlag(unit, date)) {
    try {
      const response = await fetch(`${studentRidersApiUrl()}?date=${encodeURIComponent(date)}&unitId=${encodeURIComponent(unitId)}`, {
        headers: await schedulerApiHeaders(),
      });
      if (!response.ok) throw new Error("Could not load the student rider.");
      rider = await response.json();
    } catch (error) {
      showToast(error.message || "Could not load the student rider.", "error");
      return;
    }
  }

  document.getElementById("student-rider-dialog")?.remove();
  const dlg = document.createElement("dialog");
  dlg.id = "student-rider-dialog";
  dlg.className = "app-dialog";
  dlg.innerHTML = studentRiderDialogHtml(unit, date, rider);
  document.body.appendChild(dlg);
  wireStudentRiderDialog(dlg, { unitId, date, rider });
  dlg.addEventListener("close", () => dlg.remove());
  dlg.showModal();
}

function studentRiderDialogHtml(unit, date, rider) {
  const qualification = rider?.qualification || "emt";
  return `
    <form method="dialog" class="dialog-body">
      <h3>${rider ? "Edit" : "Add"} student rider</h3>
      <p class="helper-text">${escapeHtml(unit.name)} · ${formatDate(date)} · 12-hour shift</p>
      <label>Student name <input id="student-rider-name" type="text" maxlength="200" value="${escapeHtml(rider?.name || "")}" required></label>
      <label>School <input id="student-rider-school" type="text" maxlength="200" value="${escapeHtml(rider?.school || "")}" required></label>
      <label>Qualification
        <select id="student-rider-qualification">
          <option value="emt"${qualification === "emt" ? " selected" : ""}>EMT</option>
          <option value="paramedic"${qualification === "paramedic" ? " selected" : ""}>Paramedic</option>
        </select>
      </label>
      <p id="student-rider-error" class="helper-text dialog-error hidden"></p>
      <div class="dialog-footer">
        ${rider ? '<button id="student-rider-remove" value="remove" class="button button-secondary">Remove student</button>' : ""}
        <button value="cancel" formnovalidate class="button button-secondary">Cancel</button>
        <button id="student-rider-save" value="save" class="button button-primary">Save student</button>
      </div>
    </form>`;
}

function wireStudentRiderDialog(dlg, { unitId, date, rider }) {
  const fail = (message) => {
    const error = dlg.querySelector("#student-rider-error");
    error.textContent = message;
    error.classList.remove("hidden");
  };
  const reload = async () => {
    await loadRemoteStateAfterAuth();
    render();
    dlg.close();
  };
  dlg.querySelector("#student-rider-save")?.addEventListener("click", async (event) => {
    event.preventDefault();
    const name = dlg.querySelector("#student-rider-name")?.value.trim() || "";
    const school = dlg.querySelector("#student-rider-school")?.value.trim() || "";
    const qualification = dlg.querySelector("#student-rider-qualification")?.value || "";
    if (!name || !school) return fail("Enter the student name and school.");
    const save = dlg.querySelector("#student-rider-save");
    save.disabled = true;
    try {
      const response = await fetch(rider ? studentRidersApiUrl(`${rider.id}/`) : studentRidersApiUrl(), {
        method: rider ? "PUT" : "POST",
        headers: await schedulerApiHeaders(),
        body: JSON.stringify(rider ? { name, school, qualification } : { date, unitId, name, school, qualification }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || "Could not save the student rider.");
      await reload();
      showToast(rider ? "Student rider updated." : "Student rider added.", "success");
    } catch (error) {
      fail(error.message || "Could not save the student rider.");
      save.disabled = false;
    }
  });
  dlg.querySelector("#student-rider-remove")?.addEventListener("click", async (event) => {
    event.preventDefault();
    if (!window.confirm("Remove this student rider from the unit?")) return;
    try {
      const response = await fetch(studentRidersApiUrl(`${rider.id}/`), {
        method: "DELETE",
        headers: await schedulerApiHeaders(),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || "Could not remove the student rider.");
      await reload();
      showToast("Student rider removed.", "success");
    } catch (error) {
      fail(error.message || "Could not remove the student rider.");
    }
  });
}

function attachStudentRiderEvents(scope) {
  const root = scope || document;
  [...root.querySelectorAll(".seat-student-rider")].forEach((button) => {
    button.addEventListener("click", () => {
      openStudentRiderDialog({ unitId: button.dataset.studentUnit, date: button.dataset.studentDate });
    });
  });
}

function attachSeatTimeEvents(scope) {
  const root = scope || document;

  [...root.querySelectorAll(".seat-off")].forEach((button) => {
    button.addEventListener("click", () => {
      const { offPerson: personId, offUnit: unitId, offDate: date, offStart: startMinute } = button.dataset;
      openTimeOffDialog({ personId, unitId, date, startMinute });
    });
  });

  [...root.querySelectorAll(".seat-training")].forEach((button) => {
    button.addEventListener("click", () => {
      const { offPerson: personId, offUnit: unitId, offDate: date, offStart: startMinute } = button.dataset;
      openTimeOffDialog({ personId, unitId, date, startMinute, training: true });
    });
  });

  // "Split" turns a whole-tour assignment into a partial one. It defaults to
  // 12 on / 12 off because that is the case this exists for; the chief then
  // drags the handoff to wherever it actually is. Setting the end back to 0800
  // makes it a full tour again, so nothing here is one-way.
  [...root.querySelectorAll(".seat-split")].forEach((button) => {
    button.addEventListener("click", () => {
      const { splitPerson: personId, splitDate: date, splitUnit: unitId } = button.dataset;
      const unit = unitById(unitId);
      // Half of THIS unit's tour: 12 hours on a rig, 5 on a 10-hour admin day.
      const half = snapToSlot(unitTourMinutes(unit) / 2);
      updateAssignedPerson(date, unitId, personId, { _start: 0, _end: half }, 0);
      addAudit(
        `${employeeById(personId)?.name || "Employee"} on ${unitLabel(unitId)} ${formatDate(date)} split to ${windowLabel({ start: 0, end: half }, unit)}; the rest of the tour is open.`,
        currentUserName(),
      );
      render();
      persistAppState("Shift split");
    });
  });

  [...root.querySelectorAll(".seat-time")].forEach((input) => {
    input.addEventListener("change", () => {
      const host = input.closest("[data-block-person]");
      if (!host) return;
      const { blockPerson: personId, blockDate: date, blockUnit: unitId } = host.dataset;
      const wasStart = Number(host.dataset.blockStart);
      const startEl = host.querySelector('[data-block-field="start"]');
      const endEl = host.querySelector('[data-block-field="end"]');

      const unit = unitById(unitId);
      const tour = unitTourMinutes(unit);
      const start = timeValueToMinute(startEl?.value, { unit });
      const end = timeValueToMinute(endEl?.value, { preferEnd: true, unit });
      const current = getAssignments(date, unitId)
        .find((p) => p.id === personId && blockOf(p, tour).start === wasStart);
      if (!current) return;

      // Reject rather than silently "fix": a chief who typed the wrong end time
      // needs to see it bounce, not find a shift they never meant to create.
      const revert = (msg) => {
        window.alert(msg);
        render();
      };
      if (start === null || end === null) return revert("Enter both times on the half hour, as HH:MM.");
      const tourWindow = windowLabel({ start: 0, end: tour }, unit);
      if (start >= end) {
        return revert(`The end of a block has to come after its start, inside this unit's ${tourWindow} tour.`);
      }
      if (end > tour) {
        return revert(`This unit's tour is ${tourWindow} (${durationLabel(tour)}). A block can't run past the end of it.`);
      }
      const win = { start, end };
      // Same person, another block on this rig.
      const clashHere = getAssignments(date, unitId).some((p) => p.id === personId
        && blockOf(p, tour).start !== wasStart && blocksOverlap(blockOf(p, tour), win));
      if (clashHere) return revert(`That overlaps another block ${employeeById(personId)?.name || "this person"} already holds on ${unitLabel(unitId)}.`);
      // Same person, another rig.
      if (isBookedDuring(date, personId, win, unitId, unit)) {
        return revert(`${employeeById(personId)?.name || "This person"} is assigned elsewhere during ${windowLabel(win, unit)}.`);
      }

      const full = start === 0 && end === tour;
      updateAssignedPerson(date, unitId, personId, {
        // "" deletes the key, which is what a full tour should look like on the
        // wire: exactly what the board sent before partial shifts existed.
        _start: full ? "" : start,
        _end: full ? "" : end,
      }, wasStart);
      addAudit(
        `${employeeById(personId)?.name || "Employee"} on ${unitLabel(unitId)} ${formatDate(date)} set to ${full ? "the full tour" : `${windowLabel(win, unit)} (${durationLabel(end - start)})`}.`,
        currentUserName(),
      );
      const saving = persistAppState("Shift hours updated");
      flashPayFieldSaved(input, saving);
      Promise.resolve(saving).finally(() => render());
    });
  });
}

function attachCalendarNavEvents() {
  [...document.querySelectorAll("[data-nav-date]")].forEach((btn) => {
    btn.addEventListener("click", () => {
      state.currentDate = btn.dataset.navDate;
      state.currentView = "day";
      render();
    });
  });
}

// ─── Microsoft Entra ID (MSAL) Auth ─────────────────────────────────────────

// True from the moment a remembered sign-in is found (or the popup closes) until
// the board is up. The schedule takes seconds to arrive, and showing "Sign in"
// for that whole wait made every refresh look like a sign-out: people clicked it
// and started the slow load over again.
let signInBusy = false;

function setSignInBusy(busy) {
  signInBusy = busy;
  renderAccessGate();
}

// The reason a sign-in did not finish, for screen readers and on the gate itself.
function setAuthMessage(text) {
  if (dom["auth-message"]) dom["auth-message"].textContent = text;
  if (!signInBusy && dom["access-gate-detail"]) dom["access-gate-detail"].textContent = text;
}

function renderAccessGate() {
  const waiting = !state.isAuthenticated && Boolean(signInBusy || state.isLoadingRemote);
  dom.accessGate?.classList.toggle("hidden", state.isAuthenticated);
  // No Sign in button while already signing in.
  dom["auth-signed-out"]?.classList.toggle("hidden", state.isAuthenticated || waiting);
  if (dom["access-gate-title"]) {
    dom["access-gate-title"].textContent = waiting ? "Loading the schedule…" : "Sign in to view and manage the schedule";
  }
  if (dom["access-gate-detail"]) {
    dom["access-gate-detail"].textContent = waiting
      ? "You're signed in. This can take a few seconds."
      : (dom["auth-message"]?.textContent || "");
  }
}

async function initMsal() {
  if (!window.msal) {
    console.error("MSAL: library did not load — check network/CSP for alcdn.msauth.net");
    setAuthMessage("Sign-in unavailable — please refresh the page.");
    return;
  }
  if (!window.APP_CONFIG?.msalConfig) {
    console.error("MSAL: APP_CONFIG.msalConfig is missing");
    setAuthMessage("Sign-in unavailable — configuration error.");
    return;
  }
  try {
    msalInstance = new msal.PublicClientApplication(window.APP_CONFIG.msalConfig);
    await msalInstance.initialize();
    // Attempt silent re-login from a cached session
    const accounts = msalInstance.getAllAccounts();
    if (accounts.length > 0) {
      setSignInBusy(true);
      let haveToken = false;
      try {
        const tokenResponse = await msalInstance.acquireTokenSilent({ scopes: GRAPH_SCOPES, account: accounts[0] });
        haveToken = true;
        // Pull the real schedule from the API before syncing identity, so the
        // signed-in user is matched against the actual roster.
        // If it did not load, stay on the sign-in screen with the reason, rather
        // than matching the person against an empty roster (no role, no buttons).
        if (await loadRemoteStateAfterAuth()) {
          await setAuthFromToken(tokenResponse.accessToken, accounts[0]);
        }
      } catch (silentErr) {
        if (haveToken) {
          // Signed in fine; something after that failed (usually the profile read).
          console.error("Sign-in could not finish", silentErr);
          setAuthMessage("Sign-in could not finish. Refresh the page to try again.");
        } else {
          console.info("MSAL: quiet sign-in failed, interactive sign-in required.", silentErr?.errorCode || silentErr);
          setAuthMessage("Your sign-in expired. Sign in again to load the schedule.");
        }
      } finally {
        setSignInBusy(false);
      }
      render();
    }
  } catch (err) {
    console.error("MSAL init failed:", err.errorCode || err.message, err);
    setAuthMessage("Sign-in unavailable — please refresh the page.");
    msalInstance = null; // ensure null so button gives feedback below
  }
}

async function handleMsalLogin() {
  if (!msalInstance) {
    setAuthMessage("Sign-in unavailable — please refresh the page.");
    showToast("Microsoft sign-in is not ready. Try refreshing.", "error");
    return;
  }
  setAuthMessage("Opening Microsoft sign-in…");
  try {
    // Use blank.html as the popup redirect target — avoids re-running the full
    // app inside the popup, which can cause MSAL to fail silently.
    const popupRedirectUri = window.location.origin + "/blank.html";
    const loginResponse = await msalInstance.loginPopup({
      scopes: GRAPH_SCOPES,
      redirectUri: popupRedirectUri,
    });
    setSignInBusy(true);
    const tokenResponse = await msalInstance.acquireTokenSilent({
      scopes: GRAPH_SCOPES,
      account: loginResponse.account,
      redirectUri: popupRedirectUri,
    });
    // Load the real schedule from the API before syncing identity against it.
    const loaded = await loadRemoteStateAfterAuth();
    if (!loaded) {
      render();
      return;
    }
    await setAuthFromToken(tokenResponse.accessToken, loginResponse.account);
    render();
    // Supabase mode persists the identity link on sign-in. In API mode we must
    // NOT save here -- the server roster is authoritative and a save before any
    // real edit could overwrite it. Edits will persist normally afterwards.
    if (!usesSchedulerApi()) persistAppState("User signed in");
  } catch (err) {
    if (err.errorCode === "user_cancelled" || err.message?.includes("user_cancelled")) {
      setAuthMessage("Sign-in cancelled.");
    } else {
      console.error("MSAL login error:", err.errorCode || err.message, err);
      setAuthMessage("Sign-in failed — please try again.");
      showToast(`Microsoft sign-in failed: ${err.errorCode || err.message}`, "error");
    }
  } finally {
    setSignInBusy(false);
  }
}

function handleMsalSignOut() {
  state.isAuthenticated = false;
  state.currentUserId = null;
  state.currentUserDisplayName = null;
  state.currentUserTitle = null;
  state.currentUserEmail = null;
  state.currentUserEntraId = null;
  state.currentRole = "employee";
  state.loginRole = "employee";
  setAuthMessage("Sign in with your D7FR Microsoft account.");
  render();
  if (msalInstance) {
    const accounts = msalInstance.getAllAccounts();
    if (accounts.length > 0) {
      msalInstance.logoutPopup({ account: accounts[0] }).catch(() => {});
    }
  }
}

async function setAuthFromToken(accessToken, account) {
  const profile = await fetchGraphProfile(accessToken);
  const entraJobTitle = (profile.jobTitle || "").trim();
  const displayName = (profile.displayName || account.name || "Unknown").trim();
  const email = (profile.mail || profile.userPrincipalName || account.username || "").trim();
  const entraId = profile.id || account.localAccountId;
  // Sync identity — roster title/certs take precedence over Entra ID job title
  const employee = syncEmployeeFromEntraProfile({ entraId, name: displayName, email, entraJobTitle });
  state.currentUserId = employee.id;
  state.currentUserDisplayName = displayName;
  // Use the roster title (authoritative); fall back to what Entra ID reports
  state.currentUserTitle = employee.title || entraJobTitle;
  state.currentUserEmail = email;
  state.currentUserEntraId = entraId;
  // Role is derived from the matched/updated employee record, not raw Entra ID title
  state.loginRole = employee.isSupervisor ? "supervisor" : "employee";
  state.currentRole = state.loginRole;
  state.isAuthenticated = true;
  // Not awaited: the Day view chips and self-view fill in when it lands; sign-in never waits on it.
  loadRotationBalance();
  openCertificationsFromLink();
  if (usesSchedulerApi() && state.currentRole === "supervisor") {
    const recorded = baselineDisplayedSeatRoles();
    if (recorded) {
      render();
      persistAppState("Current seat positions recorded");
      showToast(`Recorded ${recorded} current seat position${recorded === 1 ? "" : "s"}.`, "success");
    }
  }
}

async function fetchGraphProfile(accessToken) {
  const res = await fetch(
    "https://graph.microsoft.com/v1.0/me?$select=id,displayName,mail,userPrincipalName,jobTitle,department",
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (!res.ok) throw new Error(`Graph API error ${res.status}`);
  return res.json();
}

function syncEmployeeFromEntraProfile({ entraId, name, email, entraJobTitle }) {
  // Match by Entra ID first, then email — links existing roster entries to their Azure AD identity
  let emp = state.employees.find(
    (e) => (e.entraId && e.entraId === entraId) || (e.email && e.email.toLowerCase() === email.toLowerCase())
  );
  if (emp) {
    // Roster is authoritative for title, shift, and certs.
    // Entra ID only provides identity fields (who you are, not what rank you hold).
    emp.entraId = entraId;
    emp.name = name;
    emp.email = email;
    emp.status = "active";
    // Only apply Entra ID job title if the roster record has no title yet
    if (!emp.title && entraJobTitle) {
      emp.title = entraJobTitle;
      emp.certs = defaultCertsForTitle(entraJobTitle);
    }
    // Always recalculate isSupervisor from the current (possibly roster-set) title
    emp.isSupervisor = SUPERVISOR_TITLES.some((t) => t.toLowerCase() === (emp.title || "").toLowerCase());
  } else {
    // No roster match — create a placeholder record using whatever Entra ID provides.
    // A supervisor should import the full roster so new logins get linked properly.
    emp = {
      id: `ENTRA-${entraId.slice(-8).toUpperCase()}`,
      entraId,
      name,
      shift: null,
      title: entraJobTitle || "",
      certs: defaultCertsForTitle(entraJobTitle),
      email,
      isSupervisor: SUPERVISOR_TITLES.some((t) => t.toLowerCase() === (entraJobTitle || "").toLowerCase()),
      status: "active",
    };
    state.employees.push(emp);
    addAudit(`${name} added to roster via Entra ID (unmatched — import roster to assign title).`, "System");
  }
  return emp;
}

function defaultCertsForTitle(title) {
  const t = (title || "").toLowerCase();
  if (t.includes("ff/emtp") || t.includes("paramedic")) return ["paramedic", "emt"];
  if (t.includes("ff/emt")) return ["emt"];
  if (t.includes("engineer")) return ["engineer", "emt"];
  if (t.includes("lieutenant") || t.includes("captain")) return ["officer", "emt"];
  if (t.includes("batt") || t.includes("chief") || t.includes("div")) return ["officer"];
  if (t.includes("mof")) return ["officer", "emt"];
  return ["emt"];
}

// ─────────────────────────────────────────────────────────────────────────────

async function handlePublish() {
  if (state.currentRole !== "supervisor") {
    showToast("Supervisor sign-in required to save schedules.", "error");
    return;
  }
  // Publishing emails no one: it only marks the dates final. Surface the gaps
  // first, since publish time is the last cheap moment to catch an unfilled seat.
  const range = getDateRange();
  const openSeats = range.flatMap((d) => getStaffingAlerts(d)).filter((a) => a.level === "danger").length;
  const label = range.length > 1
    ? `${formatDate(range[0])} through ${formatDate(range[range.length - 1])}`
    : formatDate(range[0]);
  const warning = openSeats > 0
    ? `\n\nWARNING: ${openSeats} required seat${openSeats === 1 ? " is" : "s are"} still unfilled.`
    : "\n\nAll required seats are filled.";
  if (!window.confirm(`Save the ${state.currentView} schedule for ${label} to the server?${warning}\n\nNo one is emailed.`)) {
    return;
  }
  state.scheduleStatus = "published";
  dom["schedule-status"].value = "published";
  addAudit(`Saved ${state.currentView} schedule anchored on ${formatDate(state.currentDate)} (${openSeats} unfilled required seats).`, currentUserName());
  render();
  await persistAppState("Schedule saved");
  if (state.persistence.backend !== "api") {
    showToast("Schedule history was not captured because the schedule did not save to the server.", "error");
    return;
  }
  try {
    await capturePublishedSnapshots(range);
    showToast("Schedule saved to server.", "success");
  } catch (error) {
    console.error("Published snapshot capture failed", error);
    showToast(error.message || "Schedule history capture failed. Please notify an officer.", "error");
  }
}



// Look-ahead matches the longest template push (365 days) so a chief can see
// every gap in the schedule that has actually been built.
const COVERAGE_MAX_DAYS = 365;
const COVERAGE_DEFAULT_DAYS = 14;
function coverageLookAheadDays(raw) {
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n) || n < 1) return COVERAGE_DEFAULT_DAYS;
  return Math.min(COVERAGE_MAX_DAYS, n);
}

// One list, two audiences. Supervisors see every gap with notify/award controls;
// employees see only gaps they are CREDENTIALED for and can apply to or withdraw
// from. Same data, so the two can never drift apart.
function renderCoveragePanel() {
  const listEl = dom["coverage-list"];
  if (!listEl) return;
  const isSupervisor = state.currentRole === "supervisor";
  const days = coverageLookAheadDays(dom["coverage-days"]?.value);
  // Show the clamped value so the box never claims more than the list covers.
  if (dom["coverage-days"] && dom["coverage-days"].value !== "" && Number(dom["coverage-days"].value) !== days) {
    dom["coverage-days"].value = String(days);
  }
  const me = state.currentUserId;
  const myShift = employeeById(me)?.shift || null;

  // Battalion chiefs run one platoon, so default to their own and let them widen
  // it. "mine" is stored rather than the literal letter so the filter follows the
  // signed-in user instead of sticking to whoever looked first.
  // A member looking for overtime starts on every platoon: their own shift's days
  // are the ones they already work, so "mine" would hide what they can pick up.
  if (state.coverageShift === undefined) state.coverageShift = isSupervisor && myShift ? "mine" : "all";
  const filter = state.coverageShift;
  const wantShift = filter === "mine"
    ? (ROTATION_PLATOONS.includes(myShift) ? myShift : null)
    : (ROTATION_PLATOONS.includes(filter) ? filter : null);
  renderCoverageShiftOptions(myShift);

  const coverageStart = state.coverageStartDate || todayIso();
  const allGaps = coverageGaps(coverageStart, days);
  const gaps = wantShift ? allGaps.filter((g) => getShiftForDate(g.date) === wantShift) : allGaps;

  const visible = isSupervisor
    ? gaps
    : gaps.filter((g) => canApplyToGap(g, me) || (g.post?.applicants || []).includes(me));

  if (dom["coverage-summary"]) {
    const scope = wantShift ? `${wantShift} shift` : "all platoons";
    const rangeLabel = state.coverageStartDate ? `${days} days starting ${formatDate(coverageStart)}` : `next ${days} days`;
    dom["coverage-summary"].textContent = isSupervisor
      ? `${gaps.length} unfilled seat${gaps.length === 1 ? "" : "s"} • ${scope} • ${rangeLabel}.`
      : `${visible.length} shift${visible.length === 1 ? "" : "s"} you qualify for • ${scope} • ${rangeLabel}.${ownCertNote(me)}`;
  }

  if (!visible.length) {
    listEl.innerHTML = `<div class="empty-state">${
      isSupervisor
        ? `No coverage gaps${wantShift ? ` on ${wantShift} shift` : ""} — every required seat is filled.`
        : `No open shifts you qualify for${wantShift ? ` on ${wantShift} shift` : ""} right now.`
    }</div>`;
    updateCoverageBadge(gaps, visible, isSupervisor);
    return;
  }

  // Grouped BY DATE and collapsed by default. A chief scans to the shift they
  // care about, opens it, and sends out everything on that date in one action —
  // which is the actual workflow. Ungrouped, an empty schedule produces a wall.
  const byDate = new Map();
  visible.forEach((gap) => {
    if (!byDate.has(gap.date)) byDate.set(gap.date, []);
    byDate.get(gap.date).push(gap);
  });

  if (!Array.isArray(state.coverageOpenDates)) state.coverageOpenDates = [];

  listEl.innerHTML = [...byDate.entries()].map(([date, dayGaps]) => {
    const applicants = dayGaps.reduce((n, g) => n + (g.post?.applicants || []).length, 0);
    const unsent = dayGaps.filter((g) => !g.post?.notifiedAt).length;
    const isOpen = state.coverageOpenDates.includes(date);

    const rows = dayGaps.map((gap) => {
      const post = gap.post;
      const posted = post?.applicants || [];
      const applied = posted.includes(me);

      const applicantRows = isSupervisor && posted.length
        ? `<div class="applicant-list">${posted.map((id) => {
            const emp = employeeById(id);
            if (!emp) return "";
            return `<div class="applicant-row">
              <span><strong>${escapeHtml(emp.name)}</strong> — ${escapeHtml(emp.title || "—")}</span>
              <span class="button-row">
                <button class="button button-primary button-small" data-award-post="${post.id}" data-award-emp="${id}">Award</button>
                <button class="button button-secondary button-small" data-decline-post="${post.id}" data-decline-emp="${id}">Decline</button>
              </span>
            </div>`;
          }).join("")}</div>`
        : "";

      // Force-in only appears once a gap has been announced and nobody took it —
      // it should never be the first move.
      const forceable = mandatoryBackfillEnabled() && isSupervisor && post?.notifiedAt && !posted.length;
      // Officers pick up overtime too, so they get the same button members do.
      const signUp = applied
        ? `<button class="button button-secondary button-small" data-withdraw-post="${post.id}">Withdraw</button>`
        : canApplyToGap(gap, me)
          ? `<button class="button ${isSupervisor ? "button-secondary" : "button-primary"} button-small" data-apply-gap="${gap.key}">Sign up</button>`
          : "";
      const action = isSupervisor
        ? signUp + `<button class="button button-secondary button-small" data-notify-gap="${gap.key}">
             ${post?.notifiedAt ? "Re-send" : "Notify"}
           </button>` +
          (forceable
            ? `<button class="button button-secondary button-small" data-force-gap="${gap.key}"
                 title="Assign from the mandatory backfill list">Force</button>`
            : "")
        : signUp;

      return `<article class="queue-item coverage-item">
        <div class="unit-card-header">
          <div>
            <strong>${escapeHtml(gap.unitName)} — ${escapeHtml(gap.label)}</strong>
            <p class="helper-text">needs ${escapeHtml(gap.need || "any qualified rider")}${
              posted.length ? ` • ${posted.length} signed up` : ""}</p>
          </div>
          <div class="unit-card-actions">
            ${post?.status === "awarded" && awardIsHeld(post)
                ? (post.forced
                    ? '<span class="badge badge-warning">Forced</span>'
                    : '<span class="badge badge-success">Awarded</span>')
                : action}
          </div>
        </div>
        ${applicantRows}
      </article>`;
    }).join("");

    return `<details class="coverage-day" data-coverage-date="${date}" ${isOpen ? "open" : ""}>
      <summary>
        <span class="coverage-day-head">
          <span><strong>${formatDate(date)}</strong>
            <span class="helper-text">${getShiftForDate(date)} shift</span></span>
          <span class="coverage-day-tags">
            <span class="badge badge-danger">${dayGaps.length} open</span>
            ${applicants ? `<span class="badge badge-warning">${applicants} signed up</span>` : ""}
            ${isSupervisor && unsent ? `<button class="button button-secondary button-small"
              data-notify-date="${date}">Send out ${unsent}</button>` : ""}
          </span>
        </span>
      </summary>
      <div class="coverage-day-body">${rows}</div>
    </details>`;
  }).join("");

  updateCoverageBadge(gaps, visible, isSupervisor);
  attachCoverageEvents(gaps);
}

// Supervisors are alerted to gaps with people waiting on a decision; employees to
// shifts they could still pick up.
function renderCoverageShiftOptions(myShift) {
  const el = dom["coverage-shift"];
  if (!el) return;
  const opts = [
    ...(myShift ? [{ value: "mine", label: `My shift (${myShift})` }] : []),
    { value: "A", label: "A shift" },
    { value: "B", label: "B shift" },
    { value: "C", label: "C shift" },
    { value: "all", label: "All platoons" },
  ];
  const markup = opts
    .map((o) => `<option value="${o.value}" ${o.value === state.coverageShift ? "selected" : ""}>${o.label}</option>`)
    .join("");
  if (el.innerHTML !== markup) el.innerHTML = markup;
}

function updateCoverageBadge(gaps, visible, isSupervisor) {
  const el = dom["coverage-badge"];
  if (!el) return;
  const count = isSupervisor
    ? gaps.filter((g) => (g.post?.applicants || []).length && g.post?.status !== "awarded").length
    : visible.filter((g) => !(g.post?.applicants || []).includes(state.currentUserId)).length;
  el.textContent = String(count);
  el.classList.toggle("hidden", count === 0);
}

function attachCoverageEvents(gaps) {
  const root = dom["coverage-list"];
  if (!root) return;
  root.querySelectorAll("[data-coverage-date]").forEach((d) => {
    d.addEventListener("toggle", () => {
      const date = d.dataset.coverageDate;
      const open = new Set(state.coverageOpenDates || []);
      if (d.open) open.add(date); else open.delete(date);
      state.coverageOpenDates = [...open];
    });
  });
  // Inside <summary>, so stop the click from also toggling the disclosure.
  root.querySelectorAll("[data-notify-date]").forEach((b) =>
    b.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      notifyAllGapsOnDate(b.dataset.notifyDate, gaps);
    }));
  root.querySelectorAll("[data-force-gap]").forEach((b) =>
    b.addEventListener("click", () => forceInToGap(b.dataset.forceGap, gaps)));
  root.querySelectorAll("[data-notify-gap]").forEach((b) =>
    b.addEventListener("click", () => notifyGap(b.dataset.notifyGap, gaps)));
  root.querySelectorAll("[data-apply-gap]").forEach((b) =>
    b.addEventListener("click", () => applyForGap(b.dataset.applyGap, gaps)));
  root.querySelectorAll("[data-withdraw-post]").forEach((b) =>
    b.addEventListener("click", () => withdrawFromGap(b.dataset.withdrawPost)));
  root.querySelectorAll("[data-approve-trade]").forEach((b) =>
    b.addEventListener("click", () => approveTrade(b.dataset.approveTrade)));
  root.querySelectorAll("[data-deny-trade]").forEach((b) =>
    b.addEventListener("click", () => denyTrade(b.dataset.denyTrade)));
  root.querySelectorAll("[data-award-post]").forEach((b) =>
    b.addEventListener("click", () => awardOvertime(b.dataset.awardPost, b.dataset.awardEmp)));
  root.querySelectorAll("[data-decline-post]").forEach((b) =>
    b.addEventListener("click", () => declineApplicant(b.dataset.declinePost, b.dataset.declineEmp)));
}

// ─── Trade board ─────────────────────────────────────────────────────────────
// An employee posts a shift they need covered; another employee ACCEPTS (binding,
// no second confirm); a supervisor approves.
//
// PAY DOES NOT FOLLOW THE WORKER. The poster keeps their normal pay for that
// date; the accepter works it unpaid and is owed a day back. That obligation is
// recorded in state.shiftDebts — the trade board and "banked time" are one system.

function tradeById(id) {
  return (state.trades || []).find((t) => t.id === id) || null;
}

// Shifts the signed-in person could post: their own future assignments that
// aren't already on the board.
function postableShiftsFor(employeeId, horizonDays) {
  const posted = new Set(
    (state.trades || [])
      .filter((t) => ["posted", "accepted", "approved"].includes(t.status))
      .map((t) => `${t.date}|${t.unitId}`)
  );
  const out = [];
  let date = todayIso();
  for (let i = 0; i < (horizonDays || 120); i += 1) {
    const byUnit = state.assignments?.[date] || {};
    Object.entries(byUnit).forEach(([unitId, people]) => {
      if (!(people || []).some((p) => p && p.id === employeeId)) return;
      if (posted.has(`${date}|${unitId}`)) return;
      const unit = unitById(unitId);
      const { seats } = assignPeopleToSeats(unit?.type, people, unit, date);
      // Search every block in a seat, not just the first: on a split tour the
      // relief is the SECOND name in the seat and would otherwise show as
      // "Rider" on their own shift list.
      const mine = seats.find((st) => st.people.some((pp) => pp && pp.id === employeeId));
      const myBlock = (people || []).find((pp) => pp && pp.id === employeeId);
      const hours = myBlock ? blockLabel(myBlock, unit) : "";
      const block = myBlock ? blockOf(myBlock, unitTourMinutes(unit)) : { start: 0 };
      out.push({
        date, unitId,
        unitName: unit?.name || unitId,
        role: mine?.pos?.role || "",
        label: (mine?.pos?.label || "Rider") + (hours ? ` (${hours})` : ""),
        hours, startMinute: block.start,
      });
    });
    date = addDays(date, 1);
  }
  return out;
}

// Seat check for the APPROVER, never a gate on requesting or accepting. Swap the
// accepter in for the poster and ask whether every REQUIRED seat still fills.
// The greedy seat-filler rearranges exactly the way a supervisor would, so
// reshuffling is permitted for free. A false result is shown to the officer as
// a warning; the officer decides whether to approve anyway.
function tradeCrewIsLegal(trade, accepter) {
  const unit = unitById(trade.unitId);
  const positions = positionsForUnit(unit);
  if (!unit || !positions) return true;          // untyped unit: no seat rules
  const crew = getAssignments(trade.date, trade.unitId)
    .filter((p) => p && p.id !== trade.employeeId)
    .map((p) => resolvePerson(p) || p)
    .concat([accepter]);
  const { seats } = assignPeopleToSeats(unit.type, crew, unit, trade.date);
  // Covered, not occupied: a trade that leaves twenty hours of a required seat
  // open is not a legal crew just because someone's name is on the row.
  return seats.filter((st) => seatIsRequired(st.pos)).every((st) => st.covered);
}

// Who may request / accept a trade. Qualifications and seat fit are deliberately
// NOT checked here: any active member may ask, and the officer approving the
// trade sees a seat warning (tradeCrewIsLegal) and makes the call. The only
// blocks are ones that make the trade impossible: it is your own, it is not
// open, it was sent to someone else, or you are already working that date.
function canAcceptTrade(trade, employeeId) {
  const emp = employeeById(employeeId);
  if (!emp || emp.status === "archived") return false;
  if (trade.status !== "posted") return false;
  if (trade.employeeId === employeeId) return false;            // not your own
  if (trade.type === "direct" && trade.partnerId !== employeeId) return false;
  if (assignedEmployeeIdsForDate(trade.date).has(employeeId)) return false;
  return true;
}

function selectedShift(selectId) {
  const value = dom[selectId]?.value;
  if (!state.currentUserId || !value) return null;
  const [date, unitId, role, rawStartMinute] = value.split("|");
  return { date, unitId, role, startMinute: Number.parseInt(rawStartMinute, 10) || 0 };
}

// Ask ONE named coworker to cover a shift. They accept, then a Shift Officer decides.
async function sendDirectTrade() {
  const shift = selectedShift("trade-direct-shift");
  const partnerId = dom["trade-direct-partner"]?.value || "";
  if (!shift) { showToast("Choose the shift you need covered.", "error"); return; }
  if (!partnerId) { showToast("Choose the coworker to ask.", "error"); return; }
  if (!usesSchedulerApi()) {
    showToast("Trade requests require the secured scheduler service.", "error");
    return;
  }
  const note = (dom["trade-direct-notes"]?.value || "").slice(0, 300);
  try {
    const response = await fetch(directTradesApiUrl(), {
      method: "POST", headers: await schedulerApiHeaders(),
      body: JSON.stringify({ ...shift, partnerId, note }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.detail || "Could not send the trade request.");
    if (dom["trade-direct-notes"]) dom["trade-direct-notes"].value = "";
    await refreshTargetedSchedulerState();
    showToast(`Request sent to ${employeeById(partnerId)?.name || "your coworker"}. A Shift Officer approves it after they accept.`, "success");
  } catch (error) {
    showToast(error.message || "Could not send the trade request.", "error");
  }
}

// Post a shift to the open trade board. Anyone may accept; a Shift Officer decides.
async function postBoardTrade() {
  const shift = selectedShift("trade-post-shift");
  if (!shift) { showToast("Choose the shift to post.", "error"); return; }
  const note = (dom["trade-post-notes"]?.value || "").slice(0, 300);
  if (usesSchedulerApi()) {
    try {
      const response = await fetch(boardTradesApiUrl(), {
        method: "POST", headers: await schedulerApiHeaders(), body: JSON.stringify({ ...shift, note }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || "Could not post to the trade board.");
      if (dom["trade-post-notes"]) dom["trade-post-notes"].value = "";
      await refreshTargetedSchedulerState();
      showToast("Posted to the trade board.", "success");
    } catch (error) {
      showToast(error.message || "Could not post to the trade board.", "error");
    }
    return;
  }
  // Legacy (no scheduler API): local state, saved with the whole schedule.
  const { date, unitId, role } = shift;
  const trade = {
    id: `TR-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    status: "posted",
    employeeId: state.currentUserId,
    partnerId: null,
    date,
    unitId,
    role: role || "",
    type: "trade",
    notes: note,
    acceptedAt: null,
    approvedBy: "",
    createdBy: currentUserName(),
  };
  state.trades.push(trade);
  if (dom["trade-post-notes"]) dom["trade-post-notes"].value = "";
  addAudit(`${currentUserName()} posted ${unitById(unitId)?.name || unitId} on ${formatDate(date)} to the trade board.`, currentUserName());
  render();
  persistAppState("Trade posted");
  showToast("Posted to the trade board.", "success");
}

async function cancelTrade(tradeId) {
  const trade = tradeById(tradeId);
  if (!trade || trade.employeeId !== state.currentUserId) return;
  if (trade.status !== "posted") {
    showToast("Already accepted — a supervisor has to resolve it.", "error");
    return;
  }
  if (isServerTrade(trade)) {
    try {
      const response = await fetch(directTradesApiUrl(`${encodeURIComponent(tradeId)}/withdraw/`), {
        method: "POST", headers: await schedulerApiHeaders(),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || "Could not withdraw the trade.");
      await refreshTargetedSchedulerState();
      showToast(trade.type === "board" ? "Removed from the trade board." : "Trade request withdrawn.", "success");
    } catch (error) {
      showToast(error.message || "Could not withdraw the trade.", "error");
    }
    return;
  }
  trade.status = "cancelled";
  addAudit(`Trade for ${formatDate(trade.date)} withdrawn by ${currentUserName()}.`, currentUserName());
  render();
  persistAppState("Trade withdrawn");
}

// Accepting is BINDING — it goes straight to a supervisor, no second confirm
// from the poster.
async function acceptTrade(tradeId) {
  const trade = tradeById(tradeId);
  if (!trade || !state.currentUserId) return;
  if (!canAcceptTrade(trade, state.currentUserId)) {
    showToast("You are not eligible to cover this shift.", "error");
    return;
  }
  if (isServerTrade(trade)) {
    try {
      const response = await fetch(directTradesApiUrl(`${encodeURIComponent(tradeId)}/accept/`), {
        method: "POST", headers: await schedulerApiHeaders(),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || "Could not accept the trade.");
      await refreshTargetedSchedulerState();
      showToast("Accepted — a Shift Officer approves or denies it next.", "success");
    } catch (error) {
      showToast(error.message || "Could not accept the trade.", "error");
    }
    return;
  }
  trade.partnerId = state.currentUserId;
  trade.status = "accepted";
  trade.acceptedAt = new Date().toISOString();
  queueNotification({
    recipientId: trade.employeeId,
    subject: `Trade accepted — ${formatDate(trade.date)}`,
    message: `${currentUserName()} accepted your ${formatDate(trade.date)} shift on ` +
             `${unitById(trade.unitId)?.name || trade.unitId}. Awaiting supervisor approval.`,
    relatedKind: "trade",
    relatedId: trade.id,
  });
  addAudit(`${currentUserName()} accepted the trade for ${formatDate(trade.date)}.`, currentUserName());
  render();
  persistAppState("Trade accepted");
  showToast("Accepted — sent for supervisor approval.", "success");
}

// A day owed, one row per approved trade. Auto-settles the reciprocal: if the
// poster already owed the accepter a day, this squares them rather than stacking
// a second obligation — which is how crews actually think about it.
function recordShiftDebt(trade) {
  if (!Array.isArray(state.shiftDebts)) state.shiftDebts = [];
  const reciprocal = state.shiftDebts.find(
    (d) => !d.settledAt && d.debtorId === trade.partnerId && d.creditorId === trade.employeeId
  );
  if (reciprocal) {
    reciprocal.settledByTradeId = trade.id;
    reciprocal.settledAt = new Date().toISOString();
    return { settled: true };
  }
  state.shiftDebts.push({
    debtorId: trade.employeeId,      // poster kept the pay
    creditorId: trade.partnerId,     // accepter worked unpaid
    originTradeId: trade.id,
    settledByTradeId: null,
    settledAt: null,
  });
  return { settled: false };
}

function shiftDebtBalance(employeeId) {
  const open = (state.shiftDebts || []).filter((d) => !d.settledAt);
  const owed = open.filter((d) => d.creditorId === employeeId).length;
  const owes = open.filter((d) => d.debtorId === employeeId).length;
  return { owed, owes, net: owed - owes };
}

async function approveTrade(tradeId) {
  if (state.currentRole !== "supervisor") return;
  const trade = tradeById(tradeId);
  if (!trade || trade.status !== "accepted") return;
  const accepter = employeeById(trade.partnerId);
  const poster = employeeById(trade.employeeId);
  if (!accepter || !poster) return;
  if (isServerTrade(trade)) {
    try {
      const response = await fetch(directTradesApiUrl(`${encodeURIComponent(tradeId)}/decision/`), {
        method: "POST", headers: await schedulerApiHeaders(), body: JSON.stringify({ decision: "approve" }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || "Could not approve the direct trade.");
      await refreshTargetedSchedulerState();
      showToast("Direct trade approved.", "success");
    } catch (error) {
      showToast(error.message || "Could not approve the direct trade.", "error");
    }
    return;
  }
  // The officer decides. Warn when the crew would not cover every required
  // seat, but let them approve anyway (they may move someone else to cover it).
  if (!tradeCrewIsLegal(trade, accepter) && !window.confirm(
    `${accepter.name} may not be qualified for a required seat on ` +
    `${unitById(trade.unitId)?.name || trade.unitId} on ${formatDate(trade.date)}. ` +
    `Approve this trade anyway?`)) {
    return;
  }

  // Swap on the board. The accepter WORKS it; the poster is still PAID for it.
  const crew = getAssignments(trade.date, trade.unitId).filter((p) => p && p.id !== trade.employeeId);
  if (!state.assignments[trade.date]) state.assignments[trade.date] = {};
  state.assignments[trade.date][trade.unitId] = markManual([
    ...crew,
    { ...accepter, _paid: trade.employeeId },
  ]);

  trade.status = "approved";
  trade.approvedBy = currentUserName();
  const { settled } = recordShiftDebt(trade);

  const unitName = unitById(trade.unitId)?.name || trade.unitId;
  queueNotification({
    recipientId: trade.partnerId,
    subject: `Trade approved — ${formatDate(trade.date)}`,
    message: `You are covering ${unitName} on ${formatDate(trade.date)} for ${poster.name}. ` +
             (settled ? `This squares the day they owed you.` : `${poster.name} now owes you a day.`),
    relatedKind: "trade",
    relatedId: trade.id,
  });
  queueNotification({
    recipientId: trade.employeeId,
    subject: `Trade approved — ${formatDate(trade.date)}`,
    message: `${accepter.name} is covering your ${formatDate(trade.date)} shift on ${unitName}. ` +
             `You keep your pay for the date. ` +
             (settled ? `Your day owed to them is now settled.` : `You owe them a day.`),
    relatedKind: "trade",
    relatedId: trade.id,
  });
  addAudit(
    `Trade approved: ${accepter.name} covers ${poster.name} on ${unitName} ${formatDate(trade.date)} ` +
    `(pay stays with ${poster.name}; ${settled ? "reciprocal day settled" : "day owed recorded"}).`,
    currentUserName()
  );
  render();
  persistAppState("Trade approved");
  showToast(`Approved — ${accepter.name} covers ${formatDate(trade.date)}.`, "success");
}

async function denyTrade(tradeId) {
  if (state.currentRole !== "supervisor") return;
  const trade = tradeById(tradeId);
  if (!trade) return;
  if (isServerTrade(trade)) {
    try {
      const response = await fetch(directTradesApiUrl(`${encodeURIComponent(tradeId)}/decision/`), {
        method: "POST", headers: await schedulerApiHeaders(), body: JSON.stringify({ decision: "deny" }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.detail || "Could not deny the direct trade.");
      await refreshTargetedSchedulerState();
      showToast("Direct trade not approved.", "success");
    } catch (error) {
      showToast(error.message || "Could not deny the direct trade.", "error");
    }
    return;
  }
  trade.status = "denied";
  trade.approvedBy = currentUserName();
  [trade.employeeId, trade.partnerId].filter(Boolean).forEach((id) => {
    queueNotification({
      recipientId: id,
      subject: `Trade not approved — ${formatDate(trade.date)}`,
      message: `The trade for ${formatDate(trade.date)} was not approved.`,
      relatedKind: "trade",
      relatedId: trade.id,
    });
  });
  addAudit(`Trade for ${formatDate(trade.date)} denied.`, currentUserName());
  render();
  persistAppState("Trade denied");
}

function renderTradeBoard() {
  const boardEl = dom["trade-board"];
  if (!boardEl) return;
  const me = state.currentUserId;

  // Both forms list only your OWN upcoming shifts, so nobody can post someone else's.
  const postable = me ? postableShiftsFor(me, 120) : [];
  const shiftOptions = postable.length
    ? postable.map((sh) => `<option value="${sh.date}|${sh.unitId}|${escapeHtml(sh.role)}|${sh.startMinute}">
        ${formatDate(sh.date)} — ${escapeHtml(sh.unitName)} (${escapeHtml(sh.label)})
      </option>`).join("")
    : `<option value="">No upcoming shifts</option>`;
  [["trade-post-shift", "trade-post-btn"], ["trade-direct-shift", "trade-direct-btn"]].forEach(([selectId, buttonId]) => {
    const select = dom[selectId];
    if (!select) return;
    const previous = select.value;
    select.innerHTML = shiftOptions;
    if ([...select.options].some((option) => option.value === previous)) select.value = previous;
    select.disabled = !postable.length;
    if (dom[buttonId]) dom[buttonId].disabled = !postable.length;
  });
  if (dom["trade-direct-partner"]) {
    const [date, unitId, role] = (dom["trade-direct-shift"]?.value || "").split("|");
    const draft = { employeeId: me, date, unitId, role, status: "posted", type: "direct" };
    const selectedPartner = dom["trade-direct-partner"].value;
    const candidates = activeEmployees().filter((employee) =>
      canAcceptTrade({ ...draft, partnerId: employee.id }, employee.id));
    dom["trade-direct-partner"].innerHTML = `<option value="">Choose a coworker</option>`
      + candidates.map((employee) => `<option value="${escapeHtml(employee.id)}">${escapeHtml(employee.name)}</option>`).join("");
    if ([...dom["trade-direct-partner"].options].some((option) => option.value === selectedPartner)) {
      dom["trade-direct-partner"].value = selectedPartner;
    }
    const usable = usesSchedulerApi() && candidates.length && postable.length;
    dom["trade-direct-partner"].disabled = !usable;
    if (dom["trade-direct-btn"]) dom["trade-direct-btn"].disabled = !usable;
  }

  if (dom["trade-balance"] && me) {
    const { owed, owes, net } = shiftDebtBalance(me);
    dom["trade-balance"].innerHTML = `<div class="status-box ${net < 0 ? "status-box-warning" : ""}">
      <strong>Banked days:</strong> owed to you ${owed} • you owe ${owes}
      ${net === 0 ? "— all square." : net > 0 ? `— net +${net}.` : `— net ${net}.`}
      <br /><span class="helper-text">A trade you cover is unpaid; the poster keeps that day's pay and owes you a day back.</span>
    </div>`;
  }

  const isSupervisor = state.currentRole === "supervisor";
  const open = (state.trades || [])
    .filter((t) => ["posted", "accepted"].includes(t.status) && t.date >= todayIso())
    .filter((t) => t.type !== "direct" || t.employeeId === me || t.partnerId === me || isSupervisor)
    .sort((a, b) => a.date.localeCompare(b.date));

  if (!open.length) {
    boardEl.innerHTML = `<div class="empty-state">Nothing on the trade board right now.</div>`;
    return;
  }

  boardEl.innerHTML = open.map((t) => {
    const poster = employeeById(t.employeeId);
    const accepter = t.partnerId ? employeeById(t.partnerId) : null;
    const unitName = unitById(t.unitId)?.name || t.unitId;
    const mine = t.employeeId === me;
    const eligible = canAcceptTrade(t, me);

    let action = "";
    if (t.status === "accepted") {
      action = `<span class="badge badge-warning">Accepted — waiting on a Shift Officer</span>`;
    } else if (mine) {
      action = `<button class="button button-secondary button-small" data-cancel-trade="${t.id}">Withdraw</button>`;
    } else if (eligible) {
      action = `<button class="button button-primary button-small" data-accept-trade="${t.id}">Accept</button>`;
    } else {
      action = `<span class="helper-text">Not eligible</span>`;
    }

    return `<article class="queue-item">
      <div class="unit-card-header">
        <div>
          <strong>${escapeHtml(unitName)} — ${escapeHtml(t.role || "seat")}</strong>
          <p class="helper-text">${formatDate(t.date)} • ${getShiftForDate(t.date)} shift •
            ${t.type === "direct"
              ? `<span class="badge badge-soft">Request</span> ${escapeHtml(poster?.name || "—")} → ${escapeHtml(accepter?.name || "—")}`
              : `<span class="badge badge-soft">Trade board</span> posted by ${escapeHtml(poster?.name || "—")}`}${t.status === "accepted" && accepter && t.type !== "direct" ? ` • accepted by ${escapeHtml(accepter.name)}` : ""}</p>
          ${t.notes ? `<p class="helper-text">"${escapeHtml(t.notes)}"</p>` : ""}
        </div>
        <div class="unit-card-actions">${action}</div>
      </div>
    </article>`;
  }).join("");

  boardEl.querySelectorAll("[data-accept-trade]").forEach((b) =>
    b.addEventListener("click", () => acceptTrade(b.dataset.acceptTrade)));
  boardEl.querySelectorAll("[data-cancel-trade]").forEach((b) =>
    b.addEventListener("click", () => cancelTrade(b.dataset.cancelTrade)));
}

// ─── Personal landing view ───────────────────────────────────────────────────
// Answers the two "at a glance" questions the drawer cannot: an employee asking
// "what am I working next, and did I get that overtime?", and a supervisor
// asking "who signed up for what I sent out?".

// Awarded overtime, keyed date|unitId, so an assignment can be badged as OT.
function awardedOvertimeIndex() {
  const map = new Map();
  (state.overtimePosts || []).forEach((p) => {
    if (p.status === "awarded" && p.approvedEmployeeId) {
      map.set(`${p.date}|${p.unitId}|${p.approvedEmployeeId}`, p);
    }
  });
  return map;
}

// An employee's next N working days, scanning forward. Includes overtime, since
// from the crew's point of view it is simply a day they are working.
function upcomingShiftsFor(employeeId, count, horizonDays) {
  const found = [];
  const ot = awardedOvertimeIndex();
  let date = todayIso();
  for (let i = 0; i < (horizonDays || 60) && found.length < (count || 4); i += 1) {
    const byUnit = state.assignments?.[date] || {};
    Object.entries(byUnit).forEach(([unitId, people]) => {
      if (found.length >= (count || 4)) return;
      if (!(people || []).some((p) => p && p.id === employeeId)) return;
      found.push({
        date,
        unitId,
        unitName: unitById(unitId)?.name || unitId,
        platoon: getShiftForDate(date),
        isOvertime: ot.has(`${date}|${unitId}|${employeeId}`),
      });
    });
    date = addDays(date, 1);
  }
  return found;
}

function renderPersonalPanel() {
  const el = dom["personal-panel"];
  if (!el) return;
  if (!state.isAuthenticated || !state.currentUserId) {
    el.classList.add("hidden");
    return;
  }
  el.classList.remove("hidden");
  // Supervisors get BOTH: they are not immune from mandatory or from picking up
  // overtime, so they need their own next shifts as well as the sign-up inbox.
  // For a supervisor the panel is folded by default: it sat above the daily
  // schedule and pushed the board an extra ~300px down for the person editing
  // it. The open/closed choice is remembered in this browser.
  if (state.currentRole === "supervisor") {
    const open = personalPanelOpen();
    el.innerHTML = `<details class="personal-fold"${open ? " open" : ""}>
        <summary><span class="personal-fold-title">Your next shifts &amp; sign-ups</span><span class="personal-fold-hint">${open ? "Hide" : "Show"}</span></summary>
        ${renderEmployeeUpcoming()}${renderSupervisorInbox()}
      </details>`;
    el.querySelector(".personal-fold")?.addEventListener("toggle", (event) => {
      try { localStorage.setItem(PERSONAL_PANEL_KEY, event.target.open ? "1" : "0"); } catch (e) { /* not remembered */ }
      const hint = el.querySelector(".personal-fold-hint");
      if (hint) hint.textContent = event.target.open ? "Hide" : "Show";
    });
  } else {
    el.innerHTML = renderEmployeeUpcoming();
  }
  attachPersonalPanelEvents();
}

const PERSONAL_PANEL_KEY = "d7fr-scheduler-personal-panel-open";
function personalPanelOpen() {
  try { return localStorage.getItem(PERSONAL_PANEL_KEY) === "1"; } catch (e) { return false; }
}

// Members add and withdraw callback availability from Tools > Callback, not from
// the "Your next shifts" panel (moved to free up that panel).
function renderMyCallbackPanel() {
  const el = document.getElementById("my-callback-panel");
  if (!el) return;
  // The Callback drawer tab is for every signed-in member (own availability). The
  // window / candidates / history block under it is supervisor-only -- the API
  // refuses everyone else. If the drawer is sitting on the pane when the user
  // signs out, fall back to Reserve.
  const signedIn = !!(state.isAuthenticated && state.currentUserId);
  const callbackTab = document.getElementById("callback-drawer-tab");
  callbackTab?.classList.toggle("hidden", !signedIn);
  document.getElementById("callback-supervisor-tools")
    ?.classList.toggle("hidden", !(signedIn && state.currentRole === "supervisor"));
  if (!signedIn && callbackTab?.classList.contains("is-active")) selectDrawerTab("reserve");
  if (!state.isAuthenticated || !state.currentUserId) {
    el.classList.add("hidden");
    el.innerHTML = "";
    return;
  }
  el.classList.remove("hidden");
  // Don't rebuild while the member is typing dates into it.
  if (el.contains(document.activeElement) && document.activeElement.tagName === "INPUT") return;
  el.innerHTML = renderCallbackAvailability();
  el.querySelector("#add-callback-availability-btn")?.addEventListener("click", () => submitCallbackAvailability(false));
  el.querySelector("#add-team-availability-btn")?.addEventListener("click", () => submitCallbackAvailability(true));
  el.querySelectorAll("[data-withdraw-callback]").forEach((button) =>
    button.addEventListener("click", () => withdrawCallbackAvailability(button.dataset.withdrawCallback)));
}

function renderEmployeeUpcoming() {
  const me = state.currentUserId;
  const shifts = upcomingShiftsFor(me, 4, 90);
  const awarded = (state.overtimePosts || [])
    .filter((p) => p.status === "awarded" && p.approvedEmployeeId === me && p.date >= todayIso()
      && awardIsHeld(p))
    .sort((a, b) => a.date.localeCompare(b.date));
  const pending = (state.overtimePosts || [])
    .filter((p) => p.status !== "awarded" && (p.applicants || []).includes(me) && p.date >= todayIso())
    .sort((a, b) => a.date.localeCompare(b.date));

  const shiftCards = shifts.length
    ? shifts.map((sh) => `
        <div class="next-shift ${sh.isOvertime ? "is-overtime" : ""}">
          <span class="next-shift-date">${formatDate(sh.date)}</span>
          <strong>${escapeHtml(sh.unitName)}</strong>
          <span class="next-shift-meta">${sh.platoon} shift</span>
          ${sh.isOvertime ? '<span class="badge badge-warning">Overtime</span>' : ""}
        </div>`).join("")
    : '<div class="empty-state">No upcoming shifts on the schedule yet.</div>';

  const awardedList = awarded.length
    ? `<div class="personal-section">
        <h3>Overtime awarded</h3>
        ${awarded.map((p) => `
          <div class="personal-row is-awarded">
            <span><strong>${escapeHtml(unitById(p.unitId)?.name || p.unitId)}</strong>
              — ${escapeHtml(p.role || "open seat")}</span>
            <span>${formatDate(p.date)} • report ${escapeHtml(postReportTime(p))}</span>
          </div>`).join("")}
      </div>`
    : "";

  const pendingList = pending.length
    ? `<div class="personal-section">
        <h3>Applications pending</h3>
        ${pending.map((p) => `
          <div class="personal-row">
            <span>${escapeHtml(unitById(p.unitId)?.name || p.unitId)} — ${escapeHtml(p.role || "open seat")}</span>
            <span>${formatDate(p.date)} • awaiting decision</span>
          </div>`).join("")}
      </div>`
    : "";

  return `
    <div class="panel-heading">
      <div>
        <h2>Your next shifts</h2>
        <p class="helper-text">The next four days you are on the schedule, overtime included.</p>
      </div>
    </div>
    <div class="next-shift-grid">${shiftCards}</div>
    ${awardedList}
    ${pendingList}
    ${renderRotationSelf()}`;
}

const AVAILABILITY_TEAM_LABELS = { tifmas: "TIFMAS", emtf: "EMTF", rescue: "RESCUE" };

function renderCallbackAvailability() {
  const rows = (state.callbackAvailability || []).filter((row) => row.status === "active");
  const list = (special) => rows.filter((row) => ((row.team || "general") !== "general") === special)
    .map((row) => `<article class="queue-item"><div class="unit-card-header"><div>
      <strong>${special ? `${escapeHtml(AVAILABILITY_TEAM_LABELS[row.team] || row.team)} • ${row.purpose === "backfill" ? "Backfill OT for a deployment" : "Deployment"}` : "Overtime callback"}</strong>
      <p class="helper-text">${escapeHtml(callbackDateSpanLabel(row))}</p></div>
      <button class="button button-secondary button-small" data-withdraw-callback="${row.id}">Withdraw</button></div></article>`).join("")
    || '<p class="helper-text">No availability submitted.</p>';
  const dates = (prefix) => `<div class="template-controls">
    <label>Start date<input id="${prefix}-start-date" type="date" required></label>
    <label>End date<input id="${prefix}-end-date" type="date" required></label>
    <button class="button button-primary" id="add-${prefix === "callback" ? "callback" : "team"}-availability-btn">Add availability</button></div>`;
  const choices = (name, legend, options) => `<fieldset class="dialog-group availability-choices"><legend>${legend}</legend>
        ${options.map(([value, label], i) => `<label class="check-tile"><input type="radio" name="${name}" value="${value}" ${i === 0 ? "checked" : ""}><span>${label}</span></label>`).join("")}
      </fieldset>`;
  return `<h2>Availability</h2>
    <p class="helper-text">Each date covers 0800–0800 Central. Sign up up to ${state.callbackSettings.horizonDays || 21} days ahead.</p>
    <section class="panel personal-section"><h3>Overtime callback</h3>${dates("callback")}<div class="stack-list">${list(false)}</div></section>
    <section class="panel personal-section"><h3>Special teams</h3>
      <p class="helper-text">Any member may sign up, including for backfill OT during a deployment.</p>
      ${choices("availability-team", "Team", Object.entries(AVAILABILITY_TEAM_LABELS))}
      ${choices("availability-purpose", "Purpose", [["deployment", "Deployment"], ["backfill", "Backfill OT for a deployment"]])}
      ${dates("team")}<div class="stack-list">${list(true)}</div></section>`;
}

function callbackDateSpanLabel(row) {
  const start = new Date(row.startAt);
  const end = new Date(row.endAt);
  end.setDate(end.getDate() - 1);
  const options = { month: "short", day: "numeric", year: "numeric", timeZone: "America/Chicago" };
  const startLabel = start.toLocaleDateString("en-US", options);
  const endLabel = end.toLocaleDateString("en-US", options);
  return startLabel === endLabel ? startLabel : `${startLabel} – ${endLabel}`;
}

// Only gaps that have ALREADY been pushed out and have someone waiting. This is
// deliberately not the full future gap list — that is what the Coverage tab is
// for, and mixing them is what made the drawer feel cluttered.
function renderSupervisorInbox() {
  const myShift = employeeById(state.currentUserId)?.shift || null;
  const waiting = (state.overtimePosts || [])
    .filter((p) => p.status !== "awarded" && (p.applicants || []).length > 0 && p.date >= todayIso())
    .filter((p) => !myShift || state.coverageShift === "all" || getShiftForDate(p.date) === (state.coverageShift === "mine" || !state.coverageShift ? myShift : state.coverageShift))
    .sort((a, b) => a.date.localeCompare(b.date));

  const tradesWaiting = (state.trades || [])
    .filter((t) => t.status === "accepted" && t.date >= todayIso())
    .sort((a, b) => a.date.localeCompare(b.date));

  if (!waiting.length && !tradesWaiting.length) {
    return `
      <div class="personal-section">
        <h3>Waiting on you</h3>
        <p class="helper-text">No approvals outstanding.</p>
      </div>`;
  }

  const tradeRows = tradesWaiting.map((t) => {
    const poster = employeeById(t.employeeId);
    const accepter = employeeById(t.partnerId);
    const unitName = unitById(t.unitId)?.name || t.unitId;
    const legal = accepter ? tradeCrewIsLegal(t, accepter) : false;
    const certBlock = certSeatBlock(accepter, unitById(t.unitId), t.role, t.date);
    return `<article class="queue-item">
      <div class="unit-card-header">
        <div>
          <span class="badge badge-soft">Trade</span>
          <strong>${escapeHtml(unitName)} — ${escapeHtml(t.role || "seat")}</strong>
          <p class="helper-text">${formatDate(t.date)} • ${escapeHtml(accepter?.name || "—")}
            covers ${escapeHtml(poster?.name || "—")} • pay stays with ${escapeHtml(poster?.name || "—")}</p>
          ${legal ? "" : '<p class="helper-text" style="color:var(--danger)">Heads up: with this trade, a required seat may not be covered by a qualified member. Approve only if you will cover it.</p>'}
          ${certBlock ? `<p class="helper-text" style="color:var(--danger)">${escapeHtml(`${accepter.name}: ${certBlock}`)}. Approving puts them in this seat anyway.</p>` : ""}
        </div>
        <span class="button-row">
          <button class="button button-primary button-small" data-approve-trade="${t.id}">Approve</button>
          <button class="button button-secondary button-small" data-deny-trade="${t.id}">Deny</button>
        </span>
      </div>
    </article>`;
  }).join("");

  const rows = waiting.map((p) => {
    const unitName = unitById(p.unitId)?.name || p.unitId;
    const applicants = (p.applicants || []).map((id) => {
      const emp = employeeById(id);
      if (!emp) return "";
      return `<div class="applicant-row">
        <span><strong>${escapeHtml(emp.name)}</strong> — ${escapeHtml(emp.title || "—")} (${escapeHtml(emp.shift || "?")} shift)</span>
        <span class="button-row">
          <button class="button button-primary button-small" data-award-post="${p.id}" data-award-emp="${id}">Award</button>
          <button class="button button-secondary button-small" data-decline-post="${p.id}" data-decline-emp="${id}">Decline</button>
        </span>
      </div>`;
    }).join("");
    return `<article class="queue-item">
      <div class="unit-card-header">
        <div>
          <span class="badge badge-soft">Overtime</span>
          <strong>${escapeHtml(unitName)} — ${escapeHtml(p.role || "open seat")}</strong>
          <p class="helper-text">${formatDate(p.date)} • ${getShiftForDate(p.date)} shift •
            ${(p.applicants || []).length} signed up${p.notifiedAt ? "" : " • not yet sent out"}</p>
        </div>
      </div>
      <div class="applicant-list">${applicants}</div>
    </article>`;
  }).join("");

  return `
    <div class="personal-section">
      <h3>Waiting on you <span class="badge badge-warning">${waiting.length + tradesWaiting.length}</span></h3>
      <p class="helper-text" style="margin-bottom:10px">
        Overtime sign-ups and, in future, accepted trades. Full gap list is in Tools → Coverage.
      </p>
      <div class="stack-list">${tradeRows}${rows}</div>
    </div>`;
}

function attachPersonalPanelEvents() {
  const root = dom["personal-panel"];
  if (!root) return;
  root.querySelectorAll("[data-approve-trade]").forEach((b) =>
    b.addEventListener("click", () => approveTrade(b.dataset.approveTrade)));
  root.querySelectorAll("[data-deny-trade]").forEach((b) =>
    b.addEventListener("click", () => denyTrade(b.dataset.denyTrade)));
  root.querySelectorAll("[data-award-post]").forEach((b) =>
    b.addEventListener("click", () => awardOvertime(b.dataset.awardPost, b.dataset.awardEmp)));
  root.querySelectorAll("[data-decline-post]").forEach((b) =>
    b.addEventListener("click", () => declineApplicant(b.dataset.declinePost, b.dataset.declineEmp)));
}

// ─── Mandatory backfill (forced hire) ────────────────────────────────────────
// NOT a rotation the system derives. Employees pick their dates at the start of
// the fiscal year and supervisors enter them for the year ahead. The fairness
// decision was already made when people picked, so this is stored, not computed.

// WHICH PLATOON CAN BE FORCED ON A DATE.
//
// Nobody may be made to work 72 hours straight, so a platoon can only be brought
// in on a date it works NEITHER the day before NOR the day after. On a 48/96
// rotation that leaves exactly one eligible platoon per date:
//
//   C shift day 1 -> B just finished a 48, so B would hit 72. Forced pool is A.
//   C shift day 2 -> A starts a 48 tomorrow, so A would hit 72. Forced pool is B.
//
// Derived from rotationPattern rather than hardcoded, so changing the rotation
// changes this automatically instead of silently breaking it.
function mandatoryEligibleShift(date) {
  const onDuty = getShiftForDate(date);
  const prev = getShiftForDate(addDays(date, -1));
  const next = getShiftForDate(addDays(date, 1));
  // ROTATION_PLATOONS, not every platoon: the admin group never rotates, never
  // comes on duty, and must never be forced onto a rig by the 72-hour rule.
  const candidates = ROTATION_PLATOONS.filter((sh) => sh !== onDuty && sh !== prev && sh !== next);
  return candidates.length === 1 ? candidates[0] : null;
}

// Fiscal year runs Oct 1 -> Sep 30 and is NAMED BY ITS END YEAR, which is the
// department standard. FY2027 = 2026-10-01 .. 2027-09-30.
function fiscalYearBounds(fiscalYear) {
  return { start: `${fiscalYear - 1}-10-01`, end: `${fiscalYear}-09-30` };
}

function currentFiscalYear(dateIso) {
  const d = dateIso || todayIso();
  const [y, m] = d.split("-").map(Number);
  return m >= 10 ? y + 1 : y;
}

// The year supervisors are PREPARING, which is not the year we are in. Picks are
// collected before Oct 1 for the year about to start, so from July onward the
// useful default is the upcoming fiscal year, not the one running out.
function planningFiscalYear(dateIso) {
  const d = dateIso || todayIso();
  const [y, m] = d.split("-").map(Number);
  return m >= 7 ? y + 1 : y;
}

// The whole point of generating rather than handing over a blank sheet: the app
// already knows which platoon is on duty on every date, so supervisors never have
// to work that out by hand — which is where the errors would come from.
function buildMandatoryTemplateCsv(fiscalYear, platoon) {
  const { start, end } = fiscalYearBounds(fiscalYear);
  // The platoon column supervisors actually need is the FORCED pool, not who is
  // on duty — those are different platoons on every date. Both are emitted so the
  // sheet is self-explanatory.
  const rows = ["date,onDutyPlatoon,mandatoryPlatoon,designation,employeeEmailOrBadge,order,notes"];
  let date = start;
  while (date <= end) {
    const onDuty = getShiftForDate(date);
    const eligible = mandatoryEligibleShift(date);
    if (!platoon || platoon === "all" || eligible === platoon) {
      rows.push(`${date},${onDuty},${eligible || ""},Primary,,1,`);
      rows.push(`${date},${onDuty},${eligible || ""},Secondary,,2,`);
    }
    date = addDays(date, 1);
  }
  return rows.join("\n");
}

function downloadMandatoryTemplate() {
  const fiscalYear = Number(dom["mandatory-fy"]?.value) || planningFiscalYear();
  const platoon = dom["mandatory-platoon"]?.value || "all";
  const label = platoon === "all" ? "all" : platoon.toLowerCase();
  downloadCsv(`d7fr-mandatory-fy${fiscalYear}-${label}.csv`, buildMandatoryTemplateCsv(fiscalYear, platoon));
}

// Matched on email first, then badge — the two identifiers a supervisor actually
// has to hand. Employee ids are internal and nobody types those.
function findEmployeeByIdentifier(token) {
  const t = String(token || "").trim().toLowerCase();
  if (!t) return null;
  return (
    state.employees.find((e) => (e.email || "").toLowerCase() === t) ||
    state.employees.find((e) => String(e.badge || "").toLowerCase() === t) ||
    state.employees.find((e) => (e.id || "").toLowerCase() === t) ||
    null
  );
}

// Excel shows 2026-10-01 as 10/1/2026 and writes it that way when it saves a CSV,
// so take US month/day/year as well as the template's own form. A real calendar
// date only: 2/30 is refused rather than rolled into March.
function mandatoryDateIso(value) {
  const text = String(value ?? "").trim();
  const iso = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  const us = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})$/);
  if (!iso && !us) return "";
  const [y, m, d] = iso ? iso.slice(1).map(Number) : [Number(us[3]), Number(us[1]), Number(us[2])];
  const year = y < 100 ? 2000 + y : y;
  const check = new Date(Date.UTC(year, m - 1, d));
  if (check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) return "";
  return `${year}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

// The completed sheet as an Excel workbook. Dates are read as Excel's day number,
// never as a JavaScript Date, so no timezone can move a pick to the day before.
function parseMandatoryWorkbook(arrayBuffer) {
  if (!window.XLSX) throw new Error("Excel library not loaded. Refresh the page and try again.");
  const { read, utils, SSF } = window.XLSX;
  const workbook = read(new Uint8Array(arrayBuffer), { type: "array" });
  const date1904 = Boolean(workbook.Workbook?.WBProps?.date1904);
  for (const name of workbook.SheetNames) {
    // blankrows keeps the error messages' row numbers equal to Excel's.
    const cells = utils.sheet_to_json(workbook.Sheets[name], { header: 1, defval: "", blankrows: true, range: 0 });
    const headers = (cells[0] || []).map(normalizeHeader);
    if (!headers.includes("date") || !headers.includes("employeeemailorbadge")) continue;
    return cells.slice(1).map((row) => {
      const entry = {};
      headers.forEach((header, index) => {
        if (!header) return;
        let value = row[index] ?? "";
        if (header === "date" && typeof value === "number") {
          const { y, m, d } = SSF.parse_date_code(value, { date1904 });
          value = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
        }
        entry[header] = String(value).trim();
      });
      return entry;
    });
  }
  throw new Error("No sheet in this file has the date and employeeEmailOrBadge columns from the download.");
}

function previewMandatoryImport(input) {
  const rows = Array.isArray(input) ? input : parseCsv(input);
  const errors = [];
  const warnings = [];
  const validRows = [];
  const seen = new Set();
  const seenDesignations = new Set();

  rows.forEach((row, index) => {
    const line = index + 2;
    const token = (row.employeeemailorbadge || row.employee || "").trim();
    if (!token) return;                                // nobody picked yet
    const date = mandatoryDateIso(row.date);
    if (!date) {
      errors.push({ message: `Row ${line}: "${escapeHtml(row.date || "")}" is not a date. Use 10/1/2026 or 2026-10-01.` });
      return;
    }
    const expectedOnDuty = getShiftForDate(date);
    const expectedMandatory = mandatoryEligibleShift(date);
    const onDuty = String(row.ondutyplatoon || "").trim().toUpperCase();
    const mandatory = String(row.mandatoryplatoon || "").trim().toUpperCase();
    const designation = String(row.designation || "").trim().toLowerCase();
    const expectedOrder = designation === "primary" ? 1 : designation === "secondary" ? 2 : 0;
    if (onDuty !== expectedOnDuty || mandatory !== expectedMandatory || !expectedOrder || Number(row.order) !== expectedOrder) {
      errors.push({ message: `Row ${line}: date, platoon, designation, or call order does not match the mandatory template.` });
      return;
    }
    const designationKey = `${date}|${designation}`;
    if (seenDesignations.has(designationKey)) {
      errors.push({ message: `Row ${line}: ${designation} is listed more than once for ${date}.` });
      return;
    }
    seenDesignations.add(designationKey);
    const emp = findEmployeeByIdentifier(token);
    if (!emp) {
      errors.push({ message: `Row ${line}: no employee matches "${escapeHtml(token)}".` });
      return;
    }
    if (emp.status === "archived") {
      warnings.push({ message: `Row ${line}: ${emp.name} is archived.` });
    }
    const key = `${emp.id}|${date}`;
    if (seen.has(key)) {
      // Nobody can be both first and second call. Keep the first and say so, rather
      // than hold back a whole year's list over one date.
      warnings.push({ message: `Row ${line}: ${emp.name} is already on ${formatDate(date)} in another row, so ` +
        `the ${designation} spot stays empty. Pick someone else for it and upload again.` });
      return;
    }
    seen.add(key);

    // HARD ERROR, not a warning: forcing a platoon that works the adjacent day
    // means 72 consecutive hours. That is a rest-rule violation, not a typo.
    const eligible = mandatoryEligibleShift(date);
    if (!emp.shift) {
      errors.push({ message: `Row ${line}: ${emp.name} has no platoon assigned.` });
      return;
    }
    if (eligible && emp.shift !== eligible) {
      errors.push({
        message: `Row ${line}: ${emp.name} is ${emp.shift} shift, but only ${eligible} shift can be ` +
                 `forced on ${date} (${getShiftForDate(date)} shift is on duty). ` +
                 `${emp.shift} shift works an adjacent day — that would be 72 hours straight.`,
      });
      return;
    }
    validRows.push({
      employeeId: emp.id,
      date,
      order: expectedOrder,
      fiscalYear: currentFiscalYear(date),
      notes: (row.notes || "").slice(0, 200),
    });
  });

  return { rows, errors, warnings, validRows, stats: { valid: validRows.length } };
}

function applyMandatoryImport() {
  if (state.currentRole !== "supervisor" || !state.isAuthenticated) {
    dom["mandatory-import-message"].textContent = "Supervisor sign-in is required.";
    return;
  }
  const preview = state.mandatoryImportPreview;
  if (!preview || preview.errors.length) {
    dom["mandatory-import-message"].textContent = "Resolve import errors before applying.";
    return;
  }
  if (!Array.isArray(state.mandatoryBackfill)) state.mandatoryBackfill = [];
  let added = 0;
  let updated = 0;
  // A spot the sheet fills now belongs to the person in the sheet. Without this a
  // corrected sheet left the old pick beside the new one. Empty spots change nothing.
  const listed = new Set(preview.validRows.map((row) => `${row.employeeId}|${row.date}`));
  const filled = new Set(preview.validRows.map((row) => `${row.date}|${row.order}`));
  const before = state.mandatoryBackfill.length;
  state.mandatoryBackfill = state.mandatoryBackfill.filter((m) =>
    listed.has(`${m.employeeId}|${m.date}`) || !filled.has(`${m.date}|${m.order || 1}`));
  const replaced = before - state.mandatoryBackfill.length;
  preview.validRows.forEach((row) => {
    const existing = state.mandatoryBackfill.find(
      (m) => m.employeeId === row.employeeId && m.date === row.date
    );
    if (existing) { Object.assign(existing, row); updated += 1; }
    else { state.mandatoryBackfill.push(row); added += 1; }
  });
  state.mandatoryImportPreview = null;
  addAudit(`Mandatory backfill import applied: ${added} added, ${updated} updated, ${replaced} replaced.`, currentUserName());
  dom["mandatory-import-file"].value = "";
  render();
  persistAppState("Mandatory backfill imported");
  showToast(`Mandatory list updated: ${added} added, ${updated} updated${replaced ? `, ${replaced} old pick(s) replaced` : ""}.`, "success");
}

// FORCE-IN: the only path that may notify people who are already on duty, and
// the only one that ignores the same-day exclusion. Kept deliberately separate
// from eligibleForGap() rather than relaxing it — voluntary overtime must keep
// the strict rule, and a shared "flexible" rule would quietly erode it.
//
// Candidates are the people who PRE-PICKED this date (see the Mandatory tab),
// filtered to the one platoon the 72-hour rule allows, in their picked order.
function forceCandidatesForGap(gap) {
  const eligibleShift = mandatoryEligibleShift(gap.date);
  const pos = { cap: gap.cap };
  return mandatoryForDate(gap.date)
    .filter((m) => {
      const emp = m.employee;
      if (!emp || emp.status === "archived" || onLightDuty(emp, gap.date)) return false;
      if (eligibleShift && emp.shift !== eligibleShift) return false;  // 72-hour rule
      if (certSeatBlock(emp, unitById(gap.unitId), gap.role, gap.date)) return false;
      return seatAccepts(pos, emp);                                    // must hold the seat
    })
    .map((m) => ({ ...m, alreadyWorking: assignedEmployeeIdsForDate(gap.date).has(m.employee.id) }));
}

function forceInToGap(gapKeyStr, gaps) {
  if (!mandatoryBackfillEnabled()) {
    showToast("Mandatory backfill is disabled. Use the callback list when it is available.", "error");
    return;
  }
  if (state.currentRole !== "supervisor") {
    showToast("Supervisor sign-in required to force staffing.", "error");
    return;
  }
  const gap = gaps.find((g) => g.key === gapKeyStr);
  if (!gap) return;
  const candidates = forceCandidatesForGap(gap);
  if (!candidates.length) {
    window.alert(
      `Nobody is available to force onto ${gap.unitName} for ${formatDate(gap.date)}.\n\n` +
      `Only ${mandatoryEligibleShift(gap.date) || "—"} shift may be forced on that date ` +
      `(the 72-hour rule), and nobody on the mandatory list for that date holds ` +
      `${gap.need || "this seat"}.`
    );
    return;
  }

  const first = candidates[0];
  const warn = first.alreadyWorking
    ? `\n\nNOTE: ${first.employee.name} is ALREADY on the schedule that day. Forcing them means a 48-hour tour.`
    : "";
  const ok = window.confirm(
    `Force ${first.employee.name} (#${first.order || 1} on the mandatory list, ${first.employee.shift} shift) ` +
    `onto ${gap.unitName} — ${gap.label} for ${formatDate(gap.date)}?` +
    `\n\n${candidates.length} candidate(s) on the list for this date.${warn}` +
    `\n\nThis is a FORCED assignment, not a volunteer pickup.`
  );
  if (!ok) return;

  const post = ensureOvertimePost(gap, "open");
  post.status = "awarded";
  post.approvedEmployeeId = first.employee.id;
  post.forced = true;

  if (!state.assignments[gap.date]) state.assignments[gap.date] = {};
  state.assignments[gap.date][gap.unitId] = markManual([
    ...getAssignments(gap.date, gap.unitId),
    { ...first.employee, _type: "overtime", _pay: "MOT" },
  ]);

  queueOvertimeNotice({
    recipientId: first.employee.id,
    channel: "email",
    subject: `MANDATORY overtime — ${gap.unitName} ${formatDate(gap.date)}`,
    message: `You have been assigned mandatory coverage on ${gap.unitName} ` +
             `(${gap.label}) for ${formatDate(gap.date)}. Report at ` +
             `${postReportTime(post)}. This is a forced assignment.`,
    relatedKind: "overtime",
    relatedId: post.id,
  });
  addAudit(
    `FORCED ${first.employee.name} onto ${gap.unitName} ${gap.label} for ${formatDate(gap.date)} ` +
    `(mandatory list #${first.order || 1}${first.alreadyWorking ? ", already on duty" : ""}).`,
    currentUserName()
  );
  render();
  persistAppState("Mandatory backfill assigned");
  showToast(`${first.employee.name} forced onto ${formatDate(gap.date)}.`, "success");
}

// Who is designated for a date, first-called first.
async function handleMandatoryPreview() {
  if (state.currentRole !== "supervisor") {
    dom["mandatory-import-message"].textContent = "Supervisor sign-in is required.";
    return;
  }
  const file = dom["mandatory-import-file"].files[0];
  if (!file) {
    dom["mandatory-import-message"].textContent = "Choose the completed sheet first.";
    return;
  }
  let preview;
  try {
    preview = previewMandatoryImport(/\.xls[xm]?$/i.test(file.name)
      ? parseMandatoryWorkbook(await file.arrayBuffer())
      : await file.text());
    if (!preview.rows.length || (!preview.validRows.length && !preview.errors.length)) {
      throw new Error("No names were found in this file, so there is nothing to import.");
    }
  } catch (error) {
    state.mandatoryImportPreview = null;
    dom["mandatory-import-message"].textContent = error.message || "Could not read this file.";
    renderMandatoryImportPreview();
    return;
  }
  state.mandatoryImportPreview = { ...preview, type: "mandatory" };
  const { errors, warnings, validRows } = preview;
  dom["mandatory-import-message"].textContent = errors.length
    ? `${errors.length} error(s) — nothing will be applied. ${errors.slice(0, 2).map((e) => e.message).join(" ")}`
    : `${validRows.length} pick(s) ready${warnings.length ? `, ${warnings.length} warning(s)` : ""}.`;
  renderMandatoryImportPreview();
}

function renderMandatoryImportPreview() {
  const el = dom["mandatory-import-preview"];
  if (!el) return;
  const preview = state.mandatoryImportPreview;
  el.innerHTML = preview ? buildImportPreviewHtml(preview, "Mandatory") : "";
}

// A supervisor needs to see coverage of the LIST itself: which duty dates still
// have nobody designated. That is the gap that matters before Oct 1.
function renderMandatorySummary() {
  const el = dom["mandatory-summary"];
  if (!el) return;
  const fiscalYear = Number(dom["mandatory-fy"]?.value) || planningFiscalYear();
  const { start, end } = fiscalYearBounds(fiscalYear);
  const picks = (state.mandatoryBackfill || []).filter((m) => m.date >= start && m.date <= end);
  const byDate = new Set(picks.map((m) => m.date));

  let dutyDates = 0;
  let covered = 0;
  let date = start;
  while (date <= end) {
    dutyDates += 1;
    if (byDate.has(date)) covered += 1;
    date = addDays(date, 1);
  }
  const people = new Set(picks.map((m) => m.employeeId)).size;
  el.innerHTML = `<div class="status-box ${covered < dutyDates ? "status-box-warning" : ""}">
    <strong>FY${fiscalYear}</strong> (${formatDate(start)} – ${formatDate(end)}):
    ${covered} of ${dutyDates} dates have someone designated, across ${people}
    ${people === 1 ? "person" : "people"}.
    ${covered < dutyDates ? `<br /><span class="helper-text">${dutyDates - covered} dates still have nobody on the mandatory list.</span>` : ""}
  </div>`;
}

function mandatoryForDate(date) {
  return (state.mandatoryBackfill || [])
    .filter((m) => m.date === date)
    .sort((a, b) => (a.order || 1) - (b.order || 1))
    .map((m) => ({ ...m, employee: employeeById(m.employeeId) }))
    .filter((m) => m.employee);
}

// ─── Overtime: gaps, applications, awards ────────────────────────────────────
// The OPPORTUNITY is the staffing gap itself. A post records that the gap is open
// for applications; "notify" records that qualified people were told. That is why
// an employee can apply to a gap nobody has announced yet — applying creates the
// post in "requested" state so a supervisor sees the demand.

// A gap is identified by unit + date + seat role. Derived from the real schedule,
// never typed in, so a post can't ask for a qualification the seat doesn't need.
function gapKey(unitId, date, role) {
  return `${unitId}|${date}|${role}`;
}

// Every unfilled REQUIRED seat across a date range, with the capability it needs.
function coverageGaps(startDate, days) {
  const gaps = [];
  for (let offset = 0; offset < days; offset += 1) {
    const date = addDays(startDate, offset);
    unitsForDate(date).forEach((unit) => {
      const positions = positionsForUnit(unit);
      if (!positions) return;
      const dayPeople = getAssignments(date, unit.id);
      const { seats } = assignPeopleToSeats(unit.type, dayPeople, unit, date);
      // Hours a chief deliberately left short. The seat still shows open on the
      // board -- staffing is staffing -- but nobody gets called in for them.
      const tourLen = unitTourMinutes(unit);
      const noFill = dayPeople.filter((p) => isAbsent(p) && p._noFill)
        .map((p) => blockOf(p, tourLen));
      seats.forEach((seat) => {
        if (seat.covered || !seatIsRequired(seat.pos)) return;
        const fillable = seat.gaps.filter((g) => !noFill.some((n) => blocksOverlap(n, g)));
        if (seat.people.length && !fillable.length) return;
        // Already awarded = filled. Without this the row lingers with an
        // "Awarded" badge, which is exactly the clutter the list should shed.
        const existingPost = overtimePostForGap(unit.id, date, seat.pos.role);
        if (existingPost && existingPost.status === "awarded" && awardIsHeld(existingPost)) return;
        const cap = seat.pos.otCap || seat.pos.cap;
        gaps.push({
          key: gapKey(unit.id, date, seat.pos.role),
          unitId: unit.id, unitName: unit.name, date,
          role: seat.pos.role,
          // A half-covered seat posts the hours that are actually open, so
          // nobody signs up for overtime and finds someone already in the seat.
          label: fillable.length && fillable.length !== 0 && seat.people.length
            ? `${seat.pos.label} (${fillable.map((g) => windowLabel(g, unit)).join(", ")})`
            : seat.pos.label,
          hours: fillable.length ? fillable : seat.gaps,
          cap, need: seatNeedLabel({ cap }),
          post: existingPost,
        });
      });
    });
  }
  return gaps;
}

// An award only stands while the awarded member is still on that unit that day.
// Taking them off the schedule used to leave the post "awarded": the member kept
// an "Overtime awarded" banner and the coverage list hid the reopened seat, so
// nobody could be sent out for it. A date whose schedule isn't loaded is left
// alone rather than guessed at.
function awardIsHeld(post) {
  if (!post || post.status !== "awarded" || !post.approvedEmployeeId) return true;
  if (!state.assignments?.[post.date]) return true;
  return getAssignments(post.date, post.unitId)
    .some((p) => p.id === post.approvedEmployeeId && !isAbsent(p));
}

// Reopen awards whose member is no longer on the schedule. Runs before an
// officer's save so the server (and the email sign-up links) see the seat open.
function reconcileAwardedPosts() {
  const today = todayIso();
  let released = 0;
  (state.overtimePosts || []).forEach((post) => {
    if (post.status !== "awarded" || !post.date || post.date < today || awardIsHeld(post)) return;
    const removedId = post.approvedEmployeeId;
    post.status = post.notifiedAt ? "open" : "requested";
    post.approvedEmployeeId = null;
    post.forced = false;
    post.applicants = (post.applicants || []).filter((id) => id !== removedId);
    const unitName = unitById(post.unitId)?.name || post.unitId;
    addAudit(`Overtime award released — ${employeeById(removedId)?.name || removedId} is no longer on ` +
             `${unitName} ${formatDate(post.date)}; the ${post.role || "open"} seat is open again.`,
             currentUserName());
    released += 1;
  });
  return released;
}

function overtimePostForGap(unitId, date, role) {
  return (state.overtimePosts || []).find(
    (p) => p.unitId === unitId && p.date === date && p.role === role
  ) || null;
}

// Who may work this gap: credentialed for the seat, active, not on light duty, and
// NOT already on the schedule that date. Same-day double-booking is barred
// department-wide.
function eligibleForGap(gap) {
  const booked = assignedEmployeeIdsForDate(gap.date);
  const pos = { cap: gap.cap };
  return activeEmployees().filter((e) => !booked.has(e.id) && !onLightDuty(e, gap.date) && seatAccepts(pos, e)
    && !certSeatBlock(e, unitById(gap.unitId), gap.role, gap.date));
}

function canApplyToGap(gap, employeeId) {
  return eligibleForGap(gap).some((e) => e.id === employeeId);
}

// What the post says about the seat, taken from the gap as it stands now. Run again
// on every send, because the open hours or the seat's rule may have changed.
function refreshOvertimePost(post, gap) {
  post.requiredCap = Array.isArray(gap.cap) ? gap.cap.join("|") : (gap.cap || "");
  post.qualification = gap.need;    // legacy display field
  post.reportTime = reportTimeFor(unitById(gap.unitId), gap.hours);
}

function ensureOvertimePost(gap, status) {
  let post = overtimePostForGap(gap.unitId, gap.date, gap.role);
  if (post) return post;
  post = {
    id: `OT-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    status: status || "requested",
    unitId: gap.unitId,
    date: gap.date,
    role: gap.role,
    applicants: [],
    notifiedAt: null,
  };
  refreshOvertimePost(post, gap);
  state.overtimePosts.push(post);
  return post;
}

// Supervisor announces gaps to everyone qualified. Queues one notification per
// recipient — nothing sends yet, but the outbox is real and persisted, so turning
// on email (or SMS) later delivers these rather than starting from scratch.
function notifyGap(gapKeyStr, gaps) {
  if (state.currentRole !== "supervisor") {
    showToast("Supervisor sign-in required to send coverage alerts.", "error");
    return;
  }
  const gap = gaps.find((g) => g.key === gapKeyStr);
  if (!gap) return;
  const post = ensureOvertimePost(gap, "open");
  post.status = "open";
  post.notifiedAt = new Date().toISOString();
  refreshOvertimePost(post, gap);

  const recipients = eligibleForGap(gap);
  recipients.forEach((emp) => {
    queueOvertimeNotice({
      recipientId: emp.id,
      channel: "email",
      subject: `Overtime available — ${gap.unitName} ${formatDate(gap.date)}`,
      message: `${gap.unitName} needs a ${gap.label}${gap.need ? ` (${gap.need})` : ""} on ` +
               `${formatDate(gap.date)}. Sign in to the scheduler to apply.`,
      relatedKind: "overtime",
      relatedId: post.id,
    });
  });
  addAudit(
    `Coverage alert sent for ${gap.unitName} ${gap.label} on ${formatDate(gap.date)} (${recipients.length} qualified).`,
    currentUserName()
  );
  render();
  persistAppState("Coverage alert queued");
  showToast(`Queued for ${recipients.length} qualified ${recipients.length === 1 ? "person" : "people"}.`, "success");
}

// "Scan to the date, send out for that shift" — one action for the whole day
// rather than a button per seat.
function notifyAllGapsOnDate(date, gaps) {
  if (state.currentRole !== "supervisor") {
    showToast("Supervisor sign-in required to send coverage alerts.", "error");
    return;
  }
  const pending = gaps.filter((g) => g.date === date && !g.post?.notifiedAt);
  if (!pending.length) {
    showToast("Every gap on this date has already been sent out.", "error");
    return;
  }
  pending.forEach((gap) => notifyGapSilently(gap));
  addAudit(`Coverage alerts sent for ${pending.length} seat(s) on ${formatDate(date)}.`, currentUserName());
  render();
  persistAppState("Coverage alerts queued");
  showToast(`Sent out ${pending.length} open seat${pending.length === 1 ? "" : "s"} for ${formatDate(date)}.`, "success");
}

// Shared body of notifyGap without the render/persist/toast, so a bulk send does
// ONE save and ONE audit line instead of one per seat.
function notifyGapSilently(gap) {
  const post = ensureOvertimePost(gap, "open");
  post.status = "open";
  post.notifiedAt = new Date().toISOString();
  refreshOvertimePost(post, gap);
  eligibleForGap(gap).forEach((emp) => {
    queueOvertimeNotice({
      recipientId: emp.id,
      channel: "email",
      subject: `Overtime available — ${gap.unitName} ${formatDate(gap.date)}`,
      message: `${gap.unitName} needs a ${gap.label}${gap.need ? ` (${gap.need})` : ""} on ` +
               `${formatDate(gap.date)}. Sign in to the scheduler to apply.`,
      relatedKind: "overtime",
      relatedId: post.id,
    });
  });
  return post;
}

// One seat, one member. The whole-schedule save is officers only, so a sign-up sent
// that way was refused by the server while the screen said it had gone through.
async function saveOvertimeSignup(seat, action) {
  const response = await fetch(overtimeSignupApiUrl(), {
    method: "POST", headers: await schedulerApiHeaders(), body: JSON.stringify({ ...seat, action }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.detail || "Could not save your sign-up. Try again.");
  await refreshTargetedSchedulerState();
}

// ─── Certifications ──────────────────────────────────────────────────────────
// Driver license, NREMT and Texas cards, which can close seats, and "tracked" cards
// (ACLS, Red Card and so on), which are only recorded. The server owns the records and the rules
// (scheduler/certifications.py); nothing here goes into the saved schedule state.
// The screen is redrawn only when its own data changes, never by render(), so a
// background refresh cannot wipe a half-filled form.
const CERTS = { user: null, status: "idle", data: null, error: "", show: "", busy: false };
const CERT_FILTERS = [["", "Everyone"], ["expired", "Expired"], ["expiring", "Expiring in 60 days"], ["missing", "Missing"]];
const CERT_BADGES = { current: "badge-success", expiring: "badge-warning", expired: "badge-danger", none: "badge-soft" };

function certificationsApiUrl(path = "") {
  return `${window.APP_CONFIG.schedulerApiUrl.replace(/\/$/, "")}/api/scheduler/certifications/${path}`;
}

function certificationsAvailable() {
  return Boolean(state.isAuthenticated && usesSchedulerApi());
}

function openCertifications() {
  if (!certificationsAvailable()) return;
  state.activeSurface = "certs";
  CERTS.status = "idle";   // opening the screen always shows fresh records
  render();
}

function openCertificationsFromLink() {
  if (window.location.hash !== "#certifications") return;
  window.history?.replaceState?.(null, "", window.location.pathname + window.location.search);
  openCertifications();
}

function syncCertifications() {
  // Another person signing in on the same screen must never see the last one's cards.
  if (CERTS.user !== state.currentUserId || !state.isAuthenticated) {
    Object.assign(CERTS, { user: state.currentUserId, status: "idle", data: null, error: "", show: "", busy: false });
    if (dom["certs-surface"]) dom["certs-surface"].innerHTML = "";
  }
  if (state.activeSurface === "certs" && CERTS.status === "idle") loadCertifications();
}

async function certificationRequest(path, options = {}) {
  const headers = await schedulerApiHeaders();
  // The browser sets the multipart boundary itself.
  if (typeof FormData !== "undefined" && options.body instanceof FormData) delete headers["Content-Type"];
  const response = await fetch(certificationsApiUrl(path), { ...options, headers });
  if (!response.ok) {
    const problem = await response.json().catch(() => ({}));
    throw new Error(problem.detail || "Certifications could not be reached. Try again.");
  }
  return response;
}

async function loadCertifications() {
  const user = state.currentUserId;
  CERTS.status = "loading";
  renderCertifications();
  try {
    const data = await (await certificationRequest("")).json();
    if (CERTS.user !== user) return;
    Object.assign(CERTS, { status: "ready", data, error: "" });
    setCertificationLimits(data.seatLimits);
  } catch (error) {
    if (CERTS.user !== user) return;
    Object.assign(CERTS, { status: "error", error: error.message });
  }
  renderCertifications();
}

function certDate(iso) {
  return new Date(`${iso}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function certBadge(key, words) {
  return `<span class="badge ${CERT_BADGES[key] || "badge-soft"}">${escapeHtml(words)}</span>`;
}

function certViewButton(record, text = "View card") {
  return record?.hasPhoto ? `<button type="button" class="cert-link" data-cert-photo="${Number(record.id)}">${text}</button>` : "";
}

function certLevelOptions(levels) {
  return levels.map((l) => `<option value="${escapeHtml(l.value)}">${escapeHtml(l.label)}</option>`).join("");
}

function certFileInput(label, required) {
  return `<label>${label}<input type="file" name="photo" accept="image/*,application/pdf"${required ? " required" : ""}></label>`;
}

function certIdInput(value = "", label = "Red Card ID") {
  return `<label>${label}<input type="text" name="cardId" maxlength="40" value="${escapeHtml(value)}"></label>`;
}

function certKindName(kind) {
  return kind.fullName ? `${kind.label} (${kind.fullName})` : kind.label;
}

function certIdNote(record) {
  return record.cardId ? `ID ${escapeHtml(record.cardId)} · ` : "";
}

function myOtherCertsHtml(cards, kinds) {
  if (!cards.length) return "";
  const held = cards.filter((card) => card.verified || card.pending || card.sentBack);
  const rest = kinds.filter((kind) => kind.tracked && !held.some((card) => card.kind === kind.kind));
  return `<h3 class="cert-subhead">Other certifications</h3>
    <p class="helper-text">Tracked for the record only. These never keep you out of a seat.</p>
    ${held.length ? `<div class="cert-grid">${held.map((card) => myCertCardHtml(card, [])).join("")}</div>` : ""}
    ${rest.length ? `<details class="cert-add"><summary>Add another certification</summary>
      <form class="cert-form cert-grid" data-cert-form="mine">
        <label>Certification<select name="kind" required><option value="">Pick one</option>${rest.map((k) => `<option value="${escapeHtml(k.kind)}">${escapeHtml(certKindName(k))}</option>`).join("")}</select></label>
        ${rest.some((k) => k.hasId) ? certIdInput("", "Red Card ID (Red Card only)") : ""}
        <label>Expiration date<input type="date" name="expiresOn" required></label>
        ${certFileInput("Photo or PDF (optional)", false)}
        <div class="cert-actions"><button class="button button-primary" type="submit">Hand in</button></div>
      </form></details>` : ""}`;
}

function myCertCardHtml(card, levels) {
  const { verified, pending, sentBack } = card;
  return `<section class="cert-card">
      <div class="cert-card-top"><h4>${escapeHtml(card.label)}</h4>${certBadge(card.standing, card.words)}</div>
      ${verified ? `<p class="helper-text">${verified.level ? `${escapeHtml(verified.level)} · ` : ""}${certIdNote(verified)}Expires ${certDate(verified.expiresOn)} ${certViewButton(verified)}</p>` : ""}
      ${pending ? `<p class="helper-text"><strong>Waiting for an officer.</strong> ${certIdNote(pending)}Expires ${certDate(pending.expiresOn)} ${certViewButton(pending)}</p>` : ""}
      ${sentBack ? `<p class="cert-sent-back"><strong>Sent back:</strong> ${escapeHtml(sentBack.reviewNote)}</p>` : ""}
      <details${sentBack ? " open" : ""}>
        <summary>${verified || pending ? "Hand in a new card" : "Hand in this card"}</summary>
        <form class="cert-form" data-cert-form="mine">
          <input type="hidden" name="kind" value="${escapeHtml(card.kind)}">
          ${card.hasLevel ? `<label>Level on the card<select name="level" required><option value="">Pick one</option>${certLevelOptions(levels)}</select></label>` : ""}
          <label>Expiration date<input type="date" name="expiresOn" required></label>
          ${card.kind === "red_card" ? certIdInput((verified || pending || sentBack)?.cardId) : ""}
          ${card.photo ? certFileInput(card.tracked ? "Photo or PDF (optional)" : "Photo or PDF of the card", !card.tracked) : `<p class="helper-text">No photo needed. Show an officer the card so they can check the date.</p>`}
          <button class="button button-primary" type="submit">Hand in</button>
        </form>
      </details>
    </section>`;
}

function certWaitingHtml(item) {
  return `<form class="cert-card cert-form" data-cert-form="review" data-cert-id="${Number(item.id)}">
      <div><h4>${escapeHtml(item.name)}</h4>
        <p class="helper-text">${escapeHtml(item.label)}${item.level ? ` · ${escapeHtml(item.level)}` : ""}${item.cardId ? ` · ID ${escapeHtml(item.cardId)}` : ""} · ${item.hasPhoto ? certViewButton(item) : "No photo, ask to see the card"}</p></div>
      ${item.own ? `<p class="helper-text">This one is yours. Another officer has to check it.</p>` : `
      <label>Expiration date<input type="date" name="expiresOn" value="${escapeHtml(item.expiresOn)}" required></label>
      <label>If sending back, what needs fixing?<input type="text" name="note" maxlength="300"></label>
      <div class="cert-actions"><button class="button button-primary" type="submit" value="verify">Verify</button>
        <button class="button button-secondary" type="submit" value="reject">Send back</button></div>`}
    </form>`;
}

function certRosterHtml(roster, show) {
  const rows = roster.filter((row) => !show || row[show]);
  const filters = CERT_FILTERS.map(([key, label]) => {
    const count = key ? roster.filter((row) => row[key]).length : roster.length;
    return `<button type="button" class="button ${key === show ? "button-primary" : "button-secondary"}" data-cert-show="${key}" aria-pressed="${key === show}">${label} (${count})</button>`;
  }).join("");
  const body = rows.map((row) => `<tr><th scope="row">${escapeHtml(row.name)} ${row.missing ? `<span class="badge badge-danger">Missing</span>` : ""}</th>
      ${row.cells.map((cell) => `<td data-label="${escapeHtml(cell.label)}"><div>${certBadge(cell.standing, cell.words)}
        ${cell.record ? `<span class="helper-text">${certDate(cell.record.expiresOn)} ${certViewButton(cell.record, "View")}</span>` : ""}</div></td>`).join("")}
      <td data-label="Other"><div class="cert-others">${(row.other || []).map((c) => `<div>${certBadge(c.standing, c.label)}
        <span class="helper-text">${certIdNote(c.record)}${certDate(c.record.expiresOn)} ${certViewButton(c.record, "View")}</span></div>`).join("") || `<span class="helper-text">None</span>`}</div></td></tr>`).join("");
  return `<div class="cert-actions" role="group" aria-label="Show">${filters}</div>
    <p class="helper-text">Missing means no driver license on file for someone who can fill a driving seat (engineer, EMT, officer or MOF), or neither NREMT nor Texas on file for an EMT or paramedic. The Other column never closes a seat.</p>
    ${rows.length ? `<table class="cert-table"><thead><tr><th scope="col">Member</th>${rows[0].cells.map((c) => `<th scope="col">${escapeHtml(c.label)}</th>`).join("")}<th scope="col">Other</th></tr></thead><tbody>${body}</tbody></table>`
      : `<p class="helper-text">Nobody here.</p>`}`;
}

function certImportHtml() {
  return `<section class="panel"><details id="cert-import"><summary>Load many at once from a spreadsheet</summary>
      <p class="helper-text">For dates you already have on a list. No photos needed, and they count right away.</p>
      <ol class="cert-steps">
        <li><button type="button" class="cert-link" data-cert-sheet>Download the sheet</button>. It lists the roster and every date already on file.</li>
        <li>Fill in the dates you have. Blank cells change nothing.</li>
        <li>Choose the file and preview it. Nothing is saved until you load it.</li>
      </ol>
      <form class="cert-form" data-cert-form="import">
        <label>Filled-in sheet (Excel or CSV)<input type="file" name="file" accept=".xlsx,.csv" required></label>
        <label class="cert-check"><input type="checkbox" name="includeExpired" value="1"> Also load expired licenses, NREMT and Texas cards. Those members can't be put in the seats that need them.</label>
        <div class="cert-actions"><button class="button button-secondary" type="submit">Preview</button></div>
        <div id="cert-import-plan" aria-live="polite"></div>
      </form></details></section>`;
}

function certImportPlanHtml(plan, ignoredColumns = []) {
  const count = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const line = (item) => `<li><strong>${escapeHtml(item.name)}</strong>${item.label ? ` · ${escapeHtml(item.label)}` : ""}${item.cardId ? ` · ID ${escapeHtml(item.cardId)}` : ""}${item.expiresOn ? ` · ${item.was && item.was !== item.expiresOn ? `${certDate(item.was)} to ` : ""}${certDate(item.expiresOn)}` : ""}${item.note ? `. ${escapeHtml(item.note)}` : ""} <span class="helper-text">Row ${Number(item.row)}</span></li>`;
  const group = (title, items, open) => items.length ? `<details${open ? " open" : ""}><summary>${title} (${items.length})</summary><ul class="cert-plan">${items.map(line).join("")}</ul></details>` : "";
  const of = (...actions) => plan.items.filter((item) => actions.includes(item.action));
  return `<h4>${plan.cards ? `Ready to load ${count(plan.cards, "date")} for ${count(plan.members, "member")}` : "Nothing new to load"}</h4>
    ${plan.same ? `<p class="helper-text">${count(plan.same, "date")} already on file, no change.</p>` : ""}
    ${ignoredColumns.length ? `<p class="helper-text">Columns not used: ${escapeHtml(ignoredColumns.join(", "))}</p>` : ""}
    ${plan.closes.length ? `<p class="cert-sent-back"><strong>These members can't be put in the seats that need the expired card:</strong> ${escapeHtml(plan.closes.join(", "))}</p>` : ""}
    ${group("Needs fixing in the file, not loaded", of("problem"), true)}
    ${group("Left out", of("left"), true)}
    ${group("Will be loaded", of("add", "update"), false)}
    ${plan.cards ? `<div class="cert-actions"><button class="button button-primary" type="submit" name="confirm" value="${escapeHtml(plan.digest)}">Load ${count(plan.cards, "date")}</button></div>` : ""}`;
}

function certOfficerHtml(data) {
  const people = data.roster.filter((row) => !row.self);
  const kinds = data.kinds || data.roster[0]?.cells || [];
  return `<section class="panel"><h3>Waiting to be checked (${data.waiting.length})</h3>
      ${data.waiting.length ? `<p class="helper-text">Compare the date with the card. Correct it here if it's off, then verify.</p>
        <div class="cert-grid">${data.waiting.map(certWaitingHtml).join("")}</div>` : `<p class="helper-text">Nothing is waiting.</p>`}</section>
    <section class="panel"><h3>Everyone</h3><div id="cert-roster">${certRosterHtml(data.roster, CERTS.show)}</div></section>
    <section class="panel"><details><summary>Enter a card for someone</summary>
      <p class="helper-text">Use this when you have the card in front of you. It counts right away.</p>
      <form class="cert-form cert-grid" data-cert-form="entry">
        <label>Member<select name="employeeId" required><option value="">Pick one</option>${people.map((p) => `<option value="${escapeHtml(p.employeeId)}">${escapeHtml(p.name)}</option>`).join("")}</select></label>
        <label>Card<select name="kind" required>${kinds.map((k) => `<option value="${escapeHtml(k.kind)}">${escapeHtml(certKindName(k))}</option>`).join("")}</select></label>
        ${kinds.some((k) => k.hasId) ? certIdInput("", "Red Card ID (Red Card only)") : ""}
        <label>Level (NREMT and Texas)<select name="level"><option value="">Not needed</option>${certLevelOptions(data.levels)}</select></label>
        <label>Expiration date<input type="date" name="expiresOn" required></label>
        ${certFileInput(kinds.some((k) => k.kind === "driver_license" && !k.photo) ? "Photo or PDF (optional, not for licenses)" : "Photo or PDF (optional)", false)}
        <div class="cert-actions"><button class="button button-primary" type="submit">Save</button></div>
      </form></details></section>
    ${certImportHtml()}`;
}

function renderCertifications() {
  const root = dom["certs-surface"];
  if (!root) return;
  const { status, data, error } = CERTS;
  const heading = `<div class="panel-heading"><div><h2>Certifications</h2>
      <p class="helper-text">Hand in each card when you get it or renew it. It counts once an officer has checked the date.</p></div></div>`;
  if (status === "error") {
    root.innerHTML = `<section class="panel">${heading}<p role="alert">${escapeHtml(error)}</p><button type="button" class="button button-secondary" data-cert-retry>Try again</button></section>`;
    return;
  }
  if (!data) {
    root.innerHTML = `<section class="panel">${heading}<p class="helper-text" role="status">Loading certifications…</p></section>`;
    return;
  }
  const mine = data.mine || [];
  root.innerHTML = `<section class="panel">${heading}${data.mine
      ? `<div class="cert-grid">${mine.filter((card) => !card.tracked).map((card) => myCertCardHtml(card, data.levels)).join("")}</div>
        ${myOtherCertsHtml(mine.filter((card) => card.tracked), data.kinds || [])}`
      : `<p class="helper-text">Your account isn't matched to anyone on the roster. Ask IT to check the email on your roster record.</p>`}</section>
    ${data.officer ? certOfficerHtml(data) : ""}`;
}

async function openCertificationPhoto(id) {
  // Opened before the wait: browsers block a tab opened after one.
  const tab = window.open("", "_blank");
  try {
    const file = await (await certificationRequest(`${id}/photo/`)).blob();
    const url = URL.createObjectURL(file);
    if (tab) tab.location.href = url; else window.location.href = url;
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (error) {
    tab?.close();
    showToast(error.message, "error");
  }
}

async function downloadCertificationSheet() {
  try {
    const url = URL.createObjectURL(await (await certificationRequest("import/")).blob());
    const link = document.createElement("a");
    link.href = url;
    link.download = "certifications.xlsx";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (error) {
    showToast(error.message, "error");
  }
}

// A preview belongs to one file and one setting of the box, so changing either clears it.
function onCertificationChange(event) {
  if (!event.target.closest('[data-cert-form="import"]')) return;
  document.getElementById("cert-import-plan").innerHTML = "";
}

function onCertificationClick(event) {
  if (event.target.closest("[data-cert-sheet]")) { downloadCertificationSheet(); return; }
  const photo = event.target.closest("[data-cert-photo]");
  if (photo) { openCertificationPhoto(photo.dataset.certPhoto); return; }
  if (event.target.closest("[data-cert-retry]")) { loadCertifications(); return; }
  const filter = event.target.closest("[data-cert-show]");
  if (!filter) return;
  // Only the list is redrawn, so a half-filled form above it survives.
  CERTS.show = filter.dataset.certShow;
  const list = document.getElementById("cert-roster");
  list.innerHTML = certRosterHtml(CERTS.data.roster, CERTS.show);
  list.querySelector(`[data-cert-show="${CERTS.show}"]`)?.focus();
}

async function onCertificationSubmit(event) {
  const form = event.target.closest("[data-cert-form]");
  if (!form) return;
  event.preventDefault();
  if (CERTS.busy) return;
  const user = CERTS.user;
  const type = form.dataset.certForm;
  const fields = new FormData(form);
  const buttons = [...form.querySelectorAll("button")];
  let request;
  let done = "Handed in. It counts once an officer has checked it.";
  let preview = false;
  if (type === "review") {
    const decision = event.submitter?.value === "reject" ? "reject" : "verify";
    const note = String(fields.get("note") || "").trim();
    if (decision === "reject" && !note) {
      showToast("Say what needs fixing so the member knows.", "error");
      form.querySelector('[name="note"]')?.focus();
      return;
    }
    request = [`${form.dataset.certId}/review/`, { method: "POST", body: JSON.stringify({ decision, note, expiresOn: fields.get("expiresOn") }) }];
    done = decision === "verify" ? "Verified." : "Sent back.";
  } else if (type === "import") {
    // Only the Load button carries the preview's digest. Enter in the form previews.
    preview = event.submitter?.name !== "confirm";
    if (!preview) fields.set("confirm", event.submitter.value);
    request = ["import/", { method: "POST", body: fields }];
  } else {
    // An empty file field still sends an empty file, which the server would refuse.
    if (!fields.get("photo")?.size) fields.delete("photo");
    request = ["", { method: "POST", body: fields }];
    if (type === "entry") done = "Saved. It counts now.";
  }
  CERTS.busy = true;
  buttons.forEach((button) => { button.disabled = true; });
  try {
    const data = await (await certificationRequest(...request)).json();
    if (CERTS.user !== user) return;
    if (preview) {
      const box = document.getElementById("cert-import-plan");
      if (box) box.innerHTML = certImportPlanHtml(data.plan, data.ignoredColumns);
      return;
    }
    if (data.loaded) done = `Loaded ${data.loaded.cards} date${data.loaded.cards === 1 ? "" : "s"} for ${data.loaded.members} member${data.loaded.members === 1 ? "" : "s"}.`;
    Object.assign(CERTS, { status: "ready", data, error: "" });
    setCertificationLimits(data.seatLimits);
    renderCertifications();
    showToast(done, "success");
  } catch (error) {
    // The form stays as typed so nothing has to be entered twice.
    if (CERTS.user === user) showToast(error.message, "error");
  } finally {
    if (CERTS.user === user) CERTS.busy = false;
    buttons.forEach((button) => { button.disabled = false; });
  }
}

// Employee self-service. Works whether or not the gap has been announced.
async function applyForGap(gapKeyStr, gaps) {
  const gap = gaps.find((g) => g.key === gapKeyStr);
  if (!gap || !state.currentUserId) return;
  if (!canApplyToGap(gap, state.currentUserId)) {
    showToast("You are not eligible for this shift.", "error");
    return;
  }
  if (usesSchedulerApi()) {
    try {
      await saveOvertimeSignup({ unitId: gap.unitId, date: gap.date, role: gap.role,
        reportTime: reportTimeFor(unitById(gap.unitId), gap.hours) }, "apply");
      showToast("You're on the list. A Shift Officer picks who gets the shift.", "success");
    } catch (error) {
      showToast(error.message || "Could not save your sign-up. Try again.", "error");
    }
    return;
  }
  const post = ensureOvertimePost(gap, "requested");
  if (post.applicants.includes(state.currentUserId)) return;
  post.applicants = [...post.applicants, state.currentUserId];
  addAudit(`${currentUserName()} applied for overtime — ${gap.unitName} ${gap.label} on ${formatDate(gap.date)}.`, currentUserName());
  render();
  persistAppState("Overtime application submitted");
  showToast("Application submitted.", "success");
}

async function withdrawFromGap(postId) {
  const post = (state.overtimePosts || []).find((p) => p.id === postId);
  if (!post || !state.currentUserId) return;
  if (post.status === "awarded") {
    showToast("This shift has already been awarded.", "error");
    return;
  }
  if (usesSchedulerApi()) {
    try {
      await saveOvertimeSignup({ unitId: post.unitId, date: post.date, role: post.role }, "withdraw");
      showToast("You're off the list.", "success");
    } catch (error) {
      showToast(error.message || "Could not take you off the list. Try again.", "error");
    }
    return;
  }
  post.applicants = (post.applicants || []).filter((id) => id !== state.currentUserId);
  addAudit(`${currentUserName()} withdrew from overtime on ${formatDate(post.date)}.`, currentUserName());
  render();
  persistAppState("Overtime application withdrawn");
  showToast("Application withdrawn.", "success");
}

// Supervisor picks the winner — never automatic. Awarding writes a REAL assignment
// (marked manual so a template push can't overwrite it) and tells every applicant
// where they stand, successful or not.
function awardOvertime(postId, employeeId) {
  if (state.currentRole !== "supervisor") {
    showToast("Supervisor sign-in required to award overtime.", "error");
    return;
  }
  const post = (state.overtimePosts || []).find((p) => p.id === postId);
  const employee = employeeById(employeeId);
  if (!post || !employee) return;
  if (assignedEmployeeIdsForDate(post.date).has(employeeId)) {
    showToast(`${employee.name} is already on the schedule that day.`, "error");
    return;
  }
  if (onLightDuty(employee, post.date)) {
    showToast(`${lightDutyReason(employee, post.date)} They cannot work overtime.`, "error");
    return;
  }
  const certBlock = certSeatBlock(employee, unitById(post.unitId), post.role, post.date);
  if (certBlock) {
    showToast(`${employee.name} can't take this seat. ${certBlock}.`, "error");
    return;
  }

  post.status = "awarded";
  post.approvedEmployeeId = employeeId;

  if (!state.assignments[post.date]) state.assignments[post.date] = {};
  const existing = getAssignments(post.date, post.unitId);
  state.assignments[post.date][post.unitId] = markManual([
    ...existing,
    { ...employee, _type: "overtime", _pay: "VOT" },
  ]);

  const unitName = unitById(post.unitId)?.name || post.unitId;
  queueOvertimeNotice({
    recipientId: employeeId,
    channel: "email",
    subject: `Overtime awarded — ${unitName} ${formatDate(post.date)}`,
    message: `You have been awarded the ${post.role || "open"} seat on ${unitName} for ` +
             `${formatDate(post.date)}. Report at ${postReportTime(post)}.`,
    relatedKind: "overtime",
    relatedId: post.id,
  });
  (post.applicants || []).filter((id) => id !== employeeId).forEach((id) => {
    queueOvertimeNotice({
      recipientId: id,
      channel: "email",
      subject: `Overtime filled — ${unitName} ${formatDate(post.date)}`,
      message: `The ${post.role || "open"} seat on ${unitName} for ${formatDate(post.date)} ` +
               `has been filled. Thank you for volunteering.`,
      relatedKind: "overtime",
      relatedId: post.id,
    });
  });

  addAudit(`Overtime awarded to ${employee.name} — ${unitName} ${formatDate(post.date)}.`, currentUserName());
  render();
  persistAppState("Overtime awarded");
  showToast(`Awarded to ${employee.name}.`, "success");
}

function declineApplicant(postId, employeeId) {
  if (state.currentRole !== "supervisor") return;
  const post = (state.overtimePosts || []).find((p) => p.id === postId);
  const employee = employeeById(employeeId);
  if (!post || !employee) return;
  post.applicants = (post.applicants || []).filter((id) => id !== employeeId);
  queueOvertimeNotice({
    recipientId: employeeId,
    channel: "email",
    subject: `Overtime application — ${formatDate(post.date)}`,
    message: `Your application for ${unitById(post.unitId)?.name || post.unitId} on ` +
             `${formatDate(post.date)} was not selected.`,
    relatedKind: "overtime",
    relatedId: post.id,
  });
  addAudit(`Overtime application declined for ${employee.name} on ${formatDate(post.date)}.`, currentUserName());
  render();
  persistAppState("Overtime application declined");
}

function createDailyDigest() {
  if (!state.isAuthenticated) {
    showToast("Sign-in required to send the daily digest.", "error");
    return;
  }
  createNotification(`Daily digest sent for ${formatDate(state.currentDate)} to on-duty personnel.`, "email", "System");
  addAudit(`Daily digest generated for ${formatDate(state.currentDate)}.`, "System");
  render();
  persistAppState("Daily digest created");
}

// ─── Import ───────────────────────────────────────────────────────────────────

async function previewEmployeeImport() {
  if (state.currentRole !== "supervisor" || !state.isAuthenticated) {
    dom["import-message"].textContent = "Supervisor sign-in is required to preview imports.";
    return;
  }
  const file = dom["import-file"].files[0];
  if (!file) {
    dom["import-message"].textContent = "Choose a CSV file first.";
    return;
  }
  const raw = await file.text();
  const rows = parseCsv(raw);
  if (!rows.length) {
    state.importPreview = { type: "employees", rows: [], errors: [{ message: "The CSV did not contain any data rows." }], warnings: [], validRows: [], stats: { valid: 0 } };
    dom["import-message"].textContent = "The selected CSV was empty.";
    render();
    return;
  }
  const preview = validateEmployeeImport(rows);
  state.importPreview = { ...preview, type: "employees" };
  if (preview.errors.length) {
    dom["import-message"].textContent = `Preview found ${preview.errors.length} error(s). ${preview.errors.slice(0, 2).map((e) => e.message).join(" ")}`;
  } else if (preview.warnings.length) {
    dom["import-message"].textContent = `Preview ready with ${preview.warnings.length} warning(s). Review before applying.`;
  } else {
    dom["import-message"].textContent = `Preview ready for ${rows.length} row(s). No blocking errors.`;
  }
  render();
  dom["import-preview"].scrollIntoView({ behavior: "smooth", block: "start" });
}

function applyEmployeeImport() {
  if (state.currentRole !== "supervisor" || !state.isAuthenticated) {
    dom["import-message"].textContent = "Supervisor sign-in is required.";
    return;
  }
  if (!state.importPreview) {
    dom["import-message"].textContent = "Preview the CSV before applying it.";
    return;
  }
  if (state.importPreview.errors.length) {
    dom["import-message"].textContent = "Resolve import errors before applying.";
    return;
  }
  mergeEmployees(state.importPreview.validRows);
  state.importPreview = null;
  seedAssignments(true);
  addAudit("Employee CSV import applied.", currentUserName());
  createNotification("Employee import completed successfully.", "email", currentUserName());
  dom["import-message"].textContent = "Employee import applied and schedule regenerated.";
  dom["import-file"].value = "";
  render();
  showToast("Employee import applied successfully.", "success");
  persistAppState("Employee CSV import applied");
}

// ── D7FR Roster Import (.xlsx) ────────────────────────────────────────────────
// Parses the department's staff contact spreadsheet directly — no reformatting
// required. Section headers (A SHIFT / B SHIFT / C SHIFT) set the shift field.
// Rank prefixes in the name column determine the D7FR title; DSHS cert column
// resolves Firefighter entries to FF/EMTP or FF/EMT.

const D7FR_RANK_PREFIXES = [
  "Fire Chief", "Assistant Chief", "Division Chief", "Battalion Chief",
  "Captain", "Lieutenant", "Engineer", "EVT",
  "Prob. Paramedic", "Prob. Firefighter", "Firefighter", "Dr.",
];

function parseD7FRRankFromName(rawName) {
  const name = (rawName || "").trim();
  for (const prefix of D7FR_RANK_PREFIXES) {
    if (name.startsWith(prefix + " ")) {
      return { rank: prefix, cleanName: name.slice(prefix.length).trim().replace(/\.$/, "").trim() };
    }
  }
  return { rank: null, cleanName: name };
}

function d7frRankToTitle(rank, dshsCert) {
  const cert = (dshsCert || "").toString().trim().toUpperCase();
  const rankMap = {
    "Fire Chief":       "Batt. Chief",
    "Assistant Chief":  "Div. Chief",
    "Division Chief":   "Div. Chief",
    "Battalion Chief":  "Batt. Chief",
    "Captain":          "Captain",
    "Lieutenant":       "Lieutenant",
    "Engineer":         "Engineer",
    "EVT":              "Engineer",   // Emergency Vehicle Technician — same apparatus role
  };
  if (rankMap[rank]) return rankMap[rank];
  // Firefighter-rank entries: cert level determines title
  if (rank === "Firefighter" || rank === "Prob. Firefighter" || rank === "Prob. Paramedic") {
    return cert === "PARAMEDIC" ? "FF/EMTP" : "FF/EMT";
  }
  return null; // Dr., unnamed admin support — no scheduling role, skip
}

// Parse an optional roster "Ride-up / Acting" cell into capability tokens.
// Free text like "Officer", "Driver", or "Acting Officer; Engineer" all work.
function parseRideUpTokens(text) {
  if (!text) return [];
  const t = text.toLowerCase();
  const out = [];
  if (t.includes("officer")) out.push("officer");
  if (t.includes("driver") || t.includes("engineer")) out.push("engineer");
  return Array.from(new Set(out));
}

function parseD7FRRosterXlsx(arrayBuffer) {
  if (!window.XLSX) throw new Error("SheetJS library not loaded — please refresh.");
  const workbook = window.XLSX.read(new Uint8Array(arrayBuffer), { type: "array" });
  const ws = workbook.Sheets[workbook.SheetNames[0]];
  const rows = window.XLSX.utils.sheet_to_json(ws, { header: 1, defval: null });

  const SECTION_SHIFTS = {
    "ADMINISTRATION": null,
    "A SHIFT": "A",
    "B SHIFT": "B",
    "C SHIFT": "C",
    "NEW HIRES": null,
  };

  let currentShift = null;
  const employees = [];

  for (const row of rows) {
    const col0 = (row[0] || "").toString().trim();
    const col1 = (row[1] || "").toString().trim();
    const col2 = (row[2] || "").toString().trim();
    const col3 = (row[3] || "").toString().trim();
    const col4 = (row[4] || "").toString().trim(); // optional Ride-up / Acting column

    // Section header row
    if (col0 in SECTION_SHIFTS) { currentShift = SECTION_SHIFTS[col0]; continue; }
    // Column header rows (Badge Number in col2) or shift aggregate email rows
    if (col2 === "Badge Number" || /^shift[abc]@/i.test(col1)) continue;
    // Empty rows or rows without a valid email
    if (!col0 || !col1 || !col1.includes("@")) continue;

    const { rank, cleanName } = parseD7FRRankFromName(col0);
    const title = d7frRankToTitle(rank, col3);
    if (!title) continue; // Skip Dr., unnamed admin support

    employees.push({
      name:       cleanName,
      email:      col1.toLowerCase(),
      badge:      col2,
      dshsCert:   col3 || "—",
      title,
      shift:      currentShift,
      certs:      defaultCertsForTitle(title),
      rideUp:     parseRideUpTokens(col4), // [] when the column is absent/blank
      isSupervisor: SUPERVISOR_TITLES.some((t) => t.toLowerCase() === title.toLowerCase()),
    });
  }
  return employees;
}

async function previewRosterImport() {
  if (state.currentRole !== "supervisor" || !state.isAuthenticated) {
    dom["roster-import-message"].textContent = "Supervisor sign-in required.";
    return;
  }
  const file = dom["roster-import-file"].files[0];
  if (!file) { dom["roster-import-message"].textContent = "Choose an .xlsx file first."; return; }
  if (!window.XLSX) { dom["roster-import-message"].textContent = "Excel library not loaded — refresh the page."; return; }

  try {
    const buffer = await file.arrayBuffer();
    const parsed = parseD7FRRosterXlsx(buffer);
    if (!parsed.length) { dom["roster-import-message"].textContent = "No valid employee rows found."; return; }

    // Annotate each entry. Three outcomes, matched by email (case-insensitive):
    //  - "add"       : not in the roster and not seen earlier in this file -> new record
    //  - "update"    : already in the roster -> refresh fields, never a 2nd record
    //  - "duplicate" : the same email appears more than once in THIS file -> skipped
    const seenEmails = new Set();
    state.rosterImportPreview = parsed.map((emp) => {
      const email = (emp.email || "").toLowerCase();
      const existing = state.employees.find(
        (e) => e.email && e.email.toLowerCase() === email
      );
      const inFileDuplicate = email && seenEmails.has(email);
      if (email) seenEmails.add(email);
      let action = "add";
      if (inFileDuplicate) action = "duplicate";
      else if (existing) action = "update";
      return {
        ...emp,
        _action: action,
        _existingTitle: existing?.title || null,
        _existingShift: existing?.shift || null,
        _dupReason: inFileDuplicate
          ? "listed more than once in this file"
          : (existing ? "already in roster" : null),
      };
    });

    const adds       = state.rosterImportPreview.filter((r) => r._action === "add").length;
    const updates    = state.rosterImportPreview.filter((r) => r._action === "update").length;
    const duplicates = state.rosterImportPreview.filter((r) => r._action === "duplicate").length;
    dom["roster-import-message"].textContent =
      `Preview ready — ${adds} new, ${updates} update(s)` +
      (duplicates ? `, ${duplicates} duplicate(s) skipped` : "") +
      `. Review below then click Apply Roster.`;
    render();
    dom["roster-import-preview"].scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (err) {
    console.error("Roster import error:", err);
    dom["roster-import-message"].textContent = `Error: ${err.message}`;
  }
}

function applyRosterImport() {
  if (state.currentRole !== "supervisor" || !state.isAuthenticated) {
    dom["roster-import-message"].textContent = "Supervisor sign-in required.";
    return;
  }
  if (!state.rosterImportPreview?.length) {
    dom["roster-import-message"].textContent = "Preview the roster before applying.";
    return;
  }

  let added = 0, updated = 0, skipped = 0;
  const processedEmails = new Set();  // guard: never touch the same email twice in one apply
  state.rosterImportPreview.forEach((emp) => {
    const email = (emp.email || "").toLowerCase();
    // Skip in-file duplicates, and any email we've already handled this run.
    if (emp._action === "duplicate" || (email && processedEmails.has(email))) {
      skipped++;
      return;
    }
    if (email) processedEmails.add(email);

    const existing = state.employees.find(
      (e) => e.email && e.email.toLowerCase() === email
    );
    if (existing) {
      // Roster is authoritative — update title, shift, certs, badge. Never a 2nd record.
      existing.name        = emp.name;
      existing.title       = emp.title;
      // Roster is authoritative for RANK-derived certs (officer/engineer), but
      // medical licenses are person-held — merge them forward so an in-app
      // paramedic grant survives every roster re-import.
      const personHeld = (existing.certs || []).filter((c) => PERSON_HELD_CAPABILITIES.includes(c));
      existing.certs       = Array.from(new Set([...emp.certs, ...personHeld]));
      existing.isSupervisor = emp.isSupervisor;
      existing.badge       = emp.badge;
      if (emp.shift) existing.shift = emp.shift; // preserve null for admin/new hires
      // Ride-up: only overwrite when the roster actually supplied one, so
      // in-app grants aren't wiped by a roster that has no ride-up column.
      if (emp.rideUp && emp.rideUp.length) existing.rideUp = emp.rideUp;
      else if (!Array.isArray(existing.rideUp)) existing.rideUp = [];
      existing.status      = "active";
      updated++;
    } else {
      state.employees.push({
        id:          `ROSTER-${emp.badge || String(state.employees.length + 1).padStart(3, "0")}`,
        entraId:     null,
        name:        emp.name,
        email:       emp.email,
        badge:       emp.badge,
        shift:       emp.shift,
        title:       emp.title,
        certs:       emp.certs,
        rideUp:      emp.rideUp || [],
        isSupervisor: emp.isSupervisor,
        status:      "active",
      });
      added++;
    }
  });

  state.rosterImportPreview = null;
  const skipNote = skipped ? `, ${skipped} duplicate(s) skipped` : "";
  addAudit(`D7FR roster import applied: ${added} added, ${updated} updated${skipNote}.`, currentUserName());
  createNotification(`Roster import complete — ${added} added, ${updated} updated${skipNote}.`, "email", currentUserName());
  dom["roster-import-message"].textContent = `Applied — ${added} new, ${updated} updated${skipNote}.`;
  dom["roster-import-file"].value = "";
  render();
  showToast(`Roster applied: ${added} new, ${updated} updated.`, "success");
  persistAppState("D7FR roster import applied");
}

function renderRosterImportPreview() {
  const container = dom["roster-import-preview"];
  if (!container) return;
  if (!state.rosterImportPreview?.length) { container.innerHTML = ""; return; }

  const adds       = state.rosterImportPreview.filter((r) => r._action === "add").length;
  const updates    = state.rosterImportPreview.filter((r) => r._action === "update").length;
  const duplicates = state.rosterImportPreview.filter((r) => r._action === "duplicate").length;

  container.innerHTML =
    `<p class="helper-text" style="margin:0 0 0.5rem">
       <strong>${adds}</strong> to add &nbsp;·&nbsp; <strong>${updates}</strong> to update` +
       (duplicates ? ` &nbsp;·&nbsp; <strong>${duplicates}</strong> duplicate(s) skipped` : "") +
     `</p>` +
    state.rosterImportPreview.map((r) => {
      const actionBadge = r._action === "add"
        ? `<span class="badge" style="background:var(--success-bg,#d1fae5);color:#065f46;flex-shrink:0">+ new</span>`
        : r._action === "duplicate"
        ? `<span class="badge" style="background:var(--warning-bg,#fef3c7);color:#92400e;flex-shrink:0">duplicate</span>`
        : `<span class="badge badge-soft" style="flex-shrink:0">update</span>`;
      const dupNote = r._dupReason
        ? ` <span class="helper-text">(${r._dupReason})</span>` : "";
      const titleNote = r._action === "update" && r._existingTitle && r._existingTitle !== r.title
        ? ` <span class="helper-text">(was ${r._existingTitle})</span>` : "";
      const shiftNote = r._action === "update" && r.shift && r._existingShift !== r.shift
        ? ` <span class="helper-text">(was ${r._existingShift || "none"})</span>` : "";
      return `<div class="stack-item" style="display:flex;align-items:center;gap:0.75rem;padding:0.5rem 0.75rem${r._action === "duplicate" ? ";opacity:0.65" : ""}">
        ${actionBadge}
        <div style="flex:1;min-width:0;overflow:hidden">
          <p style="margin:0;font-weight:600;font-size:0.875rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${r.name}</p>
          <p style="margin:0;font-size:0.78rem;color:var(--text-secondary)">${r.email}${dupNote}</p>
        </div>
        <div style="text-align:right;white-space:nowrap;font-size:0.8rem;flex-shrink:0">
          <p style="margin:0;font-weight:500">${r.title}${titleNote}</p>
          <p style="margin:0;color:var(--text-secondary)">Shift ${r.shift || "—"}${shiftNote} · ${r.dshsCert}</p>
        </div>
      </div>`;
    }).join("");
}

async function previewUnitImport() {
  if (state.currentRole !== "supervisor" || !state.isAuthenticated) {
    dom["unit-import-message"].textContent = "Supervisor sign-in is required to preview imports.";
    return;
  }
  const file = dom["unit-import-file"].files[0];
  if (!file) {
    dom["unit-import-message"].textContent = "Choose a CSV file first.";
    return;
  }
  const raw = await file.text();
  const rows = parseCsv(raw);
  if (!rows.length) {
    state.unitImportPreview = { type: "units", rows: [], errors: [{ message: "The CSV did not contain any data rows." }], warnings: [], validRows: [], stats: { valid: 0 } };
    dom["unit-import-message"].textContent = "The selected CSV was empty.";
    render();
    return;
  }
  const preview = validateUnitImport(rows);
  state.unitImportPreview = { ...preview, type: "units" };
  if (preview.errors.length) {
    dom["unit-import-message"].textContent = `Preview found ${preview.errors.length} error(s). ${preview.errors.slice(0, 2).map((e) => e.message).join(" ")}`;
  } else if (preview.warnings.length) {
    dom["unit-import-message"].textContent = `Preview ready with ${preview.warnings.length} warning(s). Review before applying.`;
  } else {
    dom["unit-import-message"].textContent = `Preview ready for ${rows.length} row(s). No blocking errors.`;
  }
  render();
  dom["unit-import-preview"].scrollIntoView({ behavior: "smooth", block: "start" });
}

function applyUnitImport() {
  if (state.currentRole !== "supervisor" || !state.isAuthenticated) {
    dom["unit-import-message"].textContent = "Supervisor sign-in is required.";
    return;
  }
  if (!state.unitImportPreview) {
    dom["unit-import-message"].textContent = "Preview the CSV before applying it.";
    return;
  }
  if (state.unitImportPreview.errors.length) {
    dom["unit-import-message"].textContent = "Resolve import errors before applying.";
    return;
  }
  mergeUnits(state.unitImportPreview.validRows);
  state.unitImportPreview = null;
  seedAssignments(true);
  addAudit("Unit CSV import applied.", currentUserName());
  createNotification("Unit import completed successfully.", "email", currentUserName());
  dom["unit-import-message"].textContent = "Unit import applied and schedule regenerated.";
  dom["unit-import-file"].value = "";
  render();
  showToast("Unit import applied successfully.", "success");
  persistAppState("Unit CSV import applied");
}

function downloadEmployeeTemplate() {
  downloadCsv(
    "d7fr-employees-template.csv",
    [
      "id,name,shift,title,certs,pin,email,isSupervisor,status",
      'EMP-061,"Jamie Stone",A,Firefighter,"emt|paramedic",1234,jamie.stone@d7fr.org,false,active',
      'EMP-062,"Avery Cole",B,Captain,"officer|emt",9000,avery.cole@d7fr.org,true,archived',
    ].join("\n"),
  );
}

function downloadUnitTemplate() {
  downloadCsv(
    "d7fr-units-template.csv",
    [
      // No "shift" column: apparatus are staffed by the platoon on duty that
      // date. onDemand=true means the unit only runs on dates it's activated.
      "id,name,type,minStaff,requiredCerts,onDemand,sortOrder,visible",
      'E5,"Engine 5",Engine,4,"paramedic",false,9,true',
      'B5,"Brush 5",Brush,2,"emt",true,100,true',
    ].join("\n"),
  );
}

function approveQueueItem(id) {
  const trade = state.trades.find((item) => item.id === id);
  if (trade) {
    trade.status = "approved";
    queueNotification({
      recipientId: trade.employeeId,
      subject: `Trade approved — ${formatDate(trade.date)}`,
      message: `Your trade for ${formatDate(trade.date)} with ${employeeById(trade.partnerId)?.name || "a partner"} was approved.`,
      relatedKind: "trade",
      relatedId: trade.id,
    });
    if (trade.partnerId) {
      queueNotification({
        recipientId: trade.partnerId,
        subject: `Trade approved — ${formatDate(trade.date)}`,
        message: `The trade with ${employeeById(trade.employeeId)?.name || "a colleague"} for ${formatDate(trade.date)} was approved.`,
        relatedKind: "trade",
        relatedId: trade.id,
      });
    }
    addAudit(`Trade ${trade.id} approved.`, currentUserName());
    render();
    persistAppState("Trade approved");
    return;
  }
  // Overtime is never awarded automatically. This branch used to set
  // approvedEmployeeId = applicants[0] — which, with fabricated applicants,
  // handed real shifts to people who had never volunteered. Awarding now goes
  // through awardOvertime(postId, employeeId) with a named applicant.
  if (state.overtimePosts.some((item) => item.id === id)) {
    showToast("Choose an applicant to award this shift to.", "error");
  }
}

function denyQueueItem(id) {
  const trade = state.trades.find((item) => item.id === id);
  if (trade) {
    trade.status = "denied";
    createNotification(`Trade request for ${formatDate(trade.date)} denied. Both employees were notified.`, "email", currentUserName());
    addAudit(`Trade ${trade.id} denied.`, currentUserName());
    render();
    persistAppState("Trade denied");
    return;
  }
  const overtime = state.overtimePosts.find((item) => item.id === id);
  if (overtime) {
    overtime.status = "denied";
    createNotification(`Open shift for ${unitLabel(overtime.unitId)} on ${formatDate(overtime.date)} was closed without assignment.`, "email", currentUserName());
    addAudit(`Overtime ${overtime.id} denied or closed.`, currentUserName());
    render();
    persistAppState("Overtime denied");
  }
}

// ─── Toast ────────────────────────────────────────────────────────────────────

function showToast(message, type = "success") {
  const existing = document.getElementById("app-toast");
  if (existing) existing.remove();

  const toast = document.createElement("div");
  toast.id = "app-toast";
  toast.className = `app-toast app-toast-${type}`;
  toast.textContent = message;
  document.body.appendChild(toast);

  // Trigger transition
  requestAnimationFrame(() => {
    requestAnimationFrame(() => toast.classList.add("is-visible"));
  });

  setTimeout(() => {
    toast.classList.remove("is-visible");
    setTimeout(() => toast.remove(), 350);
  }, 3000);
}

// ─── Date / Schedule Helpers ──────────────────────────────────────────────────

function shiftDate(direction) {
  if (state.currentView === "month" || state.currentView === "calendar") {
    // Whole months, so the arrows never skip or repeat one.
    const [year, month] = state.currentDate.split("-").map(Number);
    const next = new Date(year, month - 1 + direction, 1);
    state.currentDate = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, "0")}-01`;
    render();
    return;
  }
  const amount = state.currentView === "day" || state.currentView === "worksheet" ? 1 : 7;
  state.currentDate = addDays(state.currentDate, direction * amount);
  render();
}

function getDateRange() {
  if (state.currentView === "day" || state.currentView === "worksheet") {
    return [state.currentDate];
  }
  // The admin week IS the unit of work here -- a 10hr Mon-Thu position is read a
  // week at a time, not a day at a time like a rig at shift change.
  if (state.currentView === "admin") {
    return Array.from({ length: 7 }, (_, index) => addDays(startOfWeek(state.currentDate), index));
  }
  if (state.currentView === "week") {
    return Array.from({ length: 7 }, (_, index) => addDays(startOfWeek(state.currentDate), index));
  }
  // The real length of the month: a fixed 30 dropped the 31st and ran into
  // March in February.
  const first = startOfMonth(state.currentDate);
  const [year, month] = first.split("-").map(Number);
  const days = new Date(year, month, 0).getDate();
  return Array.from({ length: days }, (_, index) => addDays(first, index));
}

function getAssignments(date, unitId) {
  return state.assignments?.[date]?.[unitId] || [];
}

function getStaffingAlerts(date) {
  return unitsForDate(date)
    .flatMap((unit) => {
      const people = getAssignments(date, unit.id);
      const positions = positionsForUnit(unit);
      if (positions) {
        return checkPositionStaffing(unit, people, positions, date);
      }
      // Fallback: generic minStaff + cert check for any unlisted type
      const alerts = [];
      if (people.length < unit.minStaff) {
        alerts.push({
          level: "danger", unitId: unit.id, unitName: unit.name, need: "",
          message: `${unit.name} short ${unit.minStaff - people.length} slot(s).`,
        });
      }
      (unit.requiredCerts || []).forEach((cert) => {
        if (!people.some((p) => (p.certs || []).includes(cert))) {
          alerts.push({
            level: "warning", unitId: unit.id, unitName: unit.name,
            need: CAPABILITY_LABELS[cert] || cert,
            message: `${unit.name} missing ${cert} coverage.`,
          });
        }
      });
      return alerts;
    });
}

// Position-fill check, delegated to the same greedy seat-filler the board draws
// from so the alerts and the card can never disagree.
//
// A partially covered required seat is STILL SHORT. A rig with someone on the
// first four hours and nobody on the other twenty is not staffed, and the alert
// says which hours are open rather than just "unfilled".
function checkPositionStaffing(unit, people, positions, date) {
  const alerts = [];
  const { seats } = assignPeopleToSeats(unit.type, people, unit, date);
  seats.forEach((seat) => {
    if (seat.covered || !seatIsRequired(seat.pos)) return;
    const need = seatNeedLabel(seat.pos);
    const open = seat.people.length
      ? ` — open ${seat.gaps.map((g) => windowLabel(g, unit)).join(", ")}`
      : "";
    const state_ = seat.people.length ? "partially covered" : "unfilled";
    alerts.push({
      level: "danger",
      unitId: unit.id,
      unitName: unit.name,
      need,
      message: `${unit.name} — ${seat.pos.label} ${state_}${open}${need ? ` (needs: ${need})` : ""}.`,
    });
  });
  // Fall back to the old per-position scan for a unit type the seat-filler
  // doesn't know, so an unlisted apparatus is never silently reported as fine.
  if (!UNIT_POSITION_REQUIREMENTS[unit.type]) {
    const unmatched = [...people];
    positions.forEach((pos) => {
      const idx = unmatched.findIndex((p) => seatAccepts(pos, resolvePerson(p)));
      if (idx !== -1) {
        unmatched.splice(idx, 1);
      } else if (seatIsRequired(pos)) {
        const need = seatNeedLabel(pos);
        alerts.push({
          level: "danger", unitId: unit.id, unitName: unit.name, need,
          message: `${unit.name} — ${pos.label} unfilled${need ? ` (needs: ${need})` : ""}.`,
        });
      }
    });
  }
  return alerts;
}

// ─── Time blocks within a tour ────────────────────────────────────────────────
// A tour is 0800-0800. Every block is measured in MINUTES FROM 0800, so a full
// tour is 0..1440 and nothing ever has to reason about wrapping midnight.
// "I work the first 4, another chief works the last 20" is 0..240 and 240..1440.
//
// A person object with no _start/_end is a full tour. That is what every row
// written before partial shifts existed means, and what the server still sends
// for a whole-day assignment.
// The operations default. A unit may say otherwise: an admin / light-duty
// position is a 10-hour Monday-Thursday day, and its minutes are measured from
// its own tour start. Nothing below hard-codes 1440 any more -- it asks the unit.
const TOUR_MINUTES = 1440;
const TOUR_START_HOUR = 8;
const ADMIN_TOUR_MINUTES = 600;          // 0800-1800
const WEEKDAYS_MON_THU = [0, 1, 2, 3];   // Mon=0, matching Date#getDay() shifted

// Everything is scheduled in half hours -- an hour or an hour and a half at a
// minimum -- so a time that isn't on :00 or :30 is a typo, not a shift.
const SLOT_MINUTES = 30;

function snapToSlot(minute) {
  return Math.round(minute / SLOT_MINUTES) * SLOT_MINUTES;
}

// "4h", "1.5h", "20h" -- how a chief says it, not 240 minutes.
function durationLabel(minutes) {
  const h = minutes / 60;
  return `${Number.isInteger(h) ? h : h.toFixed(1)}h`;
}

function unitTourMinutes(unit) {
  const n = Number(unit?.tourMinutes);
  return Number.isFinite(n) && n > 0 && n <= TOUR_MINUTES ? n : TOUR_MINUTES;
}

function unitTourStartHour(unit) {
  const n = Number(unit?.tourStartHour);
  return Number.isFinite(n) && n >= 0 && n <= 23 ? n : TOUR_START_HOUR;
}

// ─── Absence ─────────────────────────────────────────────────────────────────
// A member on PTO for part of a tour still holds a block: the hours are a payroll
// fact and have to reach the export. But they are NOT covering the seat. So an
// absence block keeps its hours and covers nothing -- which is what makes
// minimum staffing honest. The rig shows the hours OPEN, and the board shows
// separately who is off and why.
// What a supervisor records on the board. These are staffing facts a chief
// enters; nothing else belongs in this dropdown. Codes must match the server's
// Assignment.SUPERVISOR_ABSENCE_CODES. OTHER is the catch-all and cannot be saved
// without a free-text note saying what it is.
const ABSENCE_TRAINING_CODE = "TRAINING";
const ABSENCE_REASONS = [
  { code: "PTO", label: "PTO" },
  { code: "SICK", label: "Sick leave" },
  { code: "FMLA", label: "FMLA" },
  { code: "MILITARY", label: "Military" },
  // TRAINING is not leave: the member is ON DUTY (payroll counts the hours as
  // worked) but away from the seat, so the seat reads open for those hours and
  // someone -- usually voluntary OT -- can cover it. Must match the server's
  // Assignment.ABSENCE_TRAINING.
  { code: ABSENCE_TRAINING_CODE, label: "Training (on duty)" },
  { code: "OTHER", label: "Other" },
];

// LTD is LIGHT DUTY. It is never picked from the dropdown -- it is derived from
// the member's light-duty date range, and admin enters its payroll, not this app.
// It shows on the board for one reason: so a rig cannot read as staffed by
// somebody who is on light duty for the next two months.
const ABSENCE_LIGHT_DUTY = "LTD";
const ABSENCE_LABELS = {
  ...Object.fromEntries(ABSENCE_REASONS.map((r) => [r.code, r.label])),
  [ABSENCE_LIGHT_DUTY]: "Light duty",
};

function isAbsent(person) {
  return !!person?._off;
}

function absenceLabel(code) {
  return ABSENCE_LABELS[code] || code || "";
}

// A member already on the schedule who then goes on light duty does NOT stop
// being on the board -- their future tours are still sitting there. Deriving the
// absence here, rather than rewriting those rows, means the range can be changed
// or closed and every affected tour follows immediately.
function lightDutyBlockFor(person, unit, date) {
  if (!date || isAdminUnit(unit)) return null;         // light duty IS the admin week
  if (isAbsent(person)) return null;                    // already accounted for
  const emp = employeeById(person?.id);
  if (!onLightDuty(emp, date)) return null;
  return { ...person, _off: ABSENCE_LIGHT_DUTY, _offNote: emp.lightDutyNote || "",
           // Nobody is called in for light duty: the member is still being paid,
           // and admin owns that. Posting it to the overtime board would be wrong.
           _noFill: "1", _derivedLightDuty: true };
}

function isAdminUnit(unit) {
  return unit?.scheduleClass === "admin";
}

function isSpecialAssignment(unit) {
  return unit?.scheduleClass === "special_assignment";
}

// Mon=0 .. Sun=6, so it lines up with the server's date.weekday().
function isoWeekday(dateStr) {
  const d = new Date(`${dateStr}T12:00:00`);
  return (d.getDay() + 6) % 7;
}

function blockOf(person, tour) {
  const TOUR = Number.isFinite(tour) && tour > 0 ? tour : TOUR_MINUTES;
  const FULL = { start: 0, end: TOUR };
  const rawStart = person?._start;
  const rawEnd = person?._end;
  if (rawStart === undefined && rawEnd === undefined) return FULL;
  // Defaulting the two fields INDEPENDENTLY is a trap: a junk _start next to a
  // real _end quietly produces a four-hour block nobody typed. If either field
  // is present and unusable, the whole block is untrustworthy -- fall back to
  // the full tour, which is also what the server does with the same payload.
  const start = rawStart === undefined ? 0 : rawStart;
  const end = rawEnd === undefined ? TOUR : rawEnd;
  if (!Number.isFinite(start) || !Number.isFinite(end)) return FULL;
  // Backwards or out of range reads as a full tour rather than as a zero-length
  // one: a garbled field must never make someone silently vanish from a seat
  // that the board then reports as covered. A 14-hour block on a 10-hour admin
  // day is out of range for exactly this reason.
  if (!(start >= 0 && start < end && end <= TOUR)) return FULL;
  return { start, end };
}

function isFullTour(person, tour) {
  const TOUR = Number.isFinite(tour) && tour > 0 ? tour : TOUR_MINUTES;
  const b = blockOf(person, TOUR);
  return b.start === 0 && b.end === TOUR;
}

// 240 -> "1200". Wall clock, because that is what a chief writes on the board.
function minuteToClock(minute, startHour) {
  const base = Number.isFinite(startHour) ? startHour : TOUR_START_HOUR;
  const total = ((base * 60 + minute) % 1440 + 1440) % 1440;
  return `${String(Math.floor(total / 60)).padStart(2, "0")}${String(total % 60).padStart(2, "0")}`;
}

function blockLabel(person, unit) {
  const tour = unitTourMinutes(unit);
  if (isFullTour(person, tour)) return "";
  const b = blockOf(person, tour);
  const h = unitTourStartHour(unit);
  return `${minuteToClock(b.start, h)}-${minuteToClock(b.end, h)}`;
}

// <input type="time"> speaks "HH:MM" wall clock; everything else here speaks
// minutes from 0800. These two are the only place that translation happens.
function minuteToTimeValue(minute, unit) {
  const clock = minuteToClock(minute, unitTourStartHour(unit));
  return `${clock.slice(0, 2)}:${clock.slice(2)}`;
}

// "12:00" -> 240. A wall time at or before 0800 belongs to the BACK of the tour
// (the next morning), which is why 0800 itself reads as the end, not the start,
// unless it is the field's existing value.
function timeValueToMinute(value, { preferEnd = false, unit = null } = {}) {
  const startHour = unitTourStartHour(unit);
  const tour = unitTourMinutes(unit);
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(value || "").trim());
  if (!m) return null;
  const hour = Number(m[1]);
  const min = Number(m[2]);
  if (!(hour >= 0 && hour < 24 && min >= 0 && min < 60)) return null;
  let minute = (hour * 60 + min) - startHour * 60;
  if (minute < 0) minute += 1440;
  minute = snapToSlot(minute);
  if (minute === 0 && preferEnd) minute = tour;
  return minute;
}

function windowLabel(win, unit) {
  const h = unitTourStartHour(unit);
  return `${minuteToClock(win.start, h)}-${minuteToClock(win.end, h)}`;
}

// Half-open: a relief that starts exactly when the outgoing block ends is a
// handoff, not a conflict.
function blocksOverlap(a, b) {
  return a.start < b.end && b.start < a.end;
}

// The parts of the tour NOT covered by these people. Returns [] when the tour is
// fully covered. This is what makes "partially covered still reads as short"
// true: the seat is only done when this list is empty.
function tourGaps(people, tour) {
  const TOUR = Number.isFinite(tour) && tour > 0 ? tour : TOUR_MINUTES;
  const blocks = (people || []).filter(Boolean).map((p) => blockOf(p, TOUR))
    .sort((a, b) => a.start - b.start);
  const gaps = [];
  let cursor = 0;
  blocks.forEach((b) => {
    if (b.start > cursor) gaps.push({ start: cursor, end: b.start });
    cursor = Math.max(cursor, b.end);
  });
  if (cursor < TOUR) gaps.push({ start: cursor, end: TOUR });
  return gaps;
}

function tourCovered(people, tour) {
  return tourGaps(people, tour).length === 0;
}

// ─── Per-seat staffing helpers ────────────────────────────────────────────────
function seatIsRequired(pos) { return pos.required !== false; }
function seatAllowsAny(pos) { const c = pos.cap; return !c || (Array.isArray(c) && c.length === 0); }

// ─── Crew size per unit ──────────────────────────────────────────────────────
// Set in Manage -> Units (or Django admin): unit.crewMin / unit.crewMax. Blank =
// the type's own layout in UNIT_POSITION_REQUIREMENTS, untouched. Min makes the
// first N seats (in layout order) required; max is how many seats the card
// offers, adding any-rank riders past the type's list. Neither can take away a
// qualification: every seat up to the last REQUIRED capability seat stays
// required, and no capability seat is ever dropped -- only trailing riders.
// EVERY reader of a unit's seats goes through positionsForUnit(); reading the
// table directly would show the type default and ignore the unit's setting.
const CREW_LIMIT = 10;

function crewNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= CREW_LIMIT ? n : null;
}

function crewBounds(unit) {
  const base = UNIT_POSITION_REQUIREMENTS[unit?.type];
  if (!base) return null;
  let lastRequiredCap = -1;
  let lastCap = -1;
  base.forEach((p, i) => {
    if (seatAllowsAny(p)) return;
    lastCap = i;
    if (seatIsRequired(p)) lastRequiredCap = i;
  });
  return {
    base,
    floorMin: lastRequiredCap + 1,                 // can't un-require a qualification seat
    floorMax: Math.max(lastCap + 1, 1),            // can't drop a qualification seat
    defaultMin: base.filter(seatIsRequired).length,
    defaultMax: base.length,
    locked: base.slice(0, Math.max(lastCap + 1, 0)).filter((p) => !seatAllowsAny(p)).map((p) => p.label),
  };
}

function positionsForUnit(unit) {
  if (isSpecialAssignment(unit)) {
    const requirements = Array.isArray(unit.specialRequirements) ? unit.specialRequirements : [];
    const seats = [];
    requirements.forEach((item) => {
      const capability = String(item?.capability || "");
      const count = Number(item?.count);
      if (!CAPABILITY_LABELS[capability] || !Number.isInteger(count) || count < 1) return;
      for (let index = 1; index <= count; index += 1) {
        seats.push({ role: `${capability.toUpperCase()}${index}`, label: `${CAPABILITY_LABELS[capability]} ${index}`, cap: capability });
      }
    });
    const minimum = crewNumber(unit.crewMin) || Math.max(seats.length, 1);
    const maximum = crewNumber(unit.crewMax) || minimum;
    while (seats.length < maximum) {
      const number = seats.length + 1;
      seats.push({ role: `MEMBER${number}`, label: `Member ${number}`, cap: null, required: seats.length < minimum });
    }
    return seats.map((seat, index) => ({ ...seat, required: index < minimum }));
  }
  const b = crewBounds(unit);
  if (!b) return undefined;
  const min = crewNumber(unit.crewMin);
  const max = crewNumber(unit.crewMax);
  if (min === null && max === null) return b.base;
  const effMin = min === null ? null : Math.max(min, b.floorMin);
  let total = max === null ? b.base.length : Math.max(max, b.floorMax);
  if (effMin !== null) total = Math.max(total, effMin);
  const seats = b.base.slice(0, total).map((p) => ({ ...p }));
  const riders = b.base.filter(seatAllowsAny);
  const labelStem = riders.some((p) => /^Firefighter /.test(p.label)) ? "Firefighter "
    : riders.some((p) => /^FF /.test(p.label)) ? "FF " : "Rider ";
  const used = new Set(seats.map((p) => p.role));
  let n = 1;
  while (seats.length < total) {
    while (used.has(`FF${n}`)) n += 1;
    used.add(`FF${n}`);
    seats.push({ role: `FF${n}`, label: `${labelStem}${n}`, cap: null, required: false });
  }
  if (effMin !== null) seats.forEach((p, i) => { p.required = i < effMin; });
  return seats;
}

function crewSummary(unit) {
  const positions = positionsForUnit(unit);
  if (!positions) return "";
  const custom = crewNumber(unit.crewMin) !== null || crewNumber(unit.crewMax) !== null;
  return `Crew ${positions.filter(seatIsRequired).length} required, up to ${positions.length}`
    + (custom ? " (set for this unit)" : ` (${unit.type} default)`);
}

// A person's full capability set = rank-derived certs PLUS ride-up grants.
// This is what makes "acting" work: an Engineer marked ride-up "officer" gains
// the officer capability without changing their permanent rank.
function personCapabilities(emp) {
  if (!emp) return [];
  return [...(emp.certs || []), ...(emp.rideUp || [])];
}

// Resolve an assignment snapshot back to the live roster record so capability
// checks use current certs/ride-up, not whatever was stored when they were added.
function resolvePerson(p) {
  return (p && employeeById(p.id)) || p;
}

// Does a person qualify for a seat? Any-cap seats accept anyone; otherwise the
// person must hold at least one of the seat's required capabilities.
function seatAccepts(pos, emp) {
  // An archived person never satisfies a seat. Their pushed future assignments
  // therefore read as open gaps and raise alerts instead of looking covered.
  if (!emp || emp.status === "archived") return false;
  if (seatAllowsAny(pos)) return true;
  const need = Array.isArray(pos.cap) ? pos.cap : [pos.cap];
  const caps = personCapabilities(emp);
  return need.some((c) => caps.includes(c));
}

function seatNeedLabel(pos) {
  if (seatAllowsAny(pos)) return "";
  const need = Array.isArray(pos.cap) ? pos.cap : [pos.cap];
  return need.map((c) => CAPABILITY_LABELS[c] || c).join(" or ");
}

// Every block a person already holds on a date, keyed by employee id. Used to
// keep someone from being double-booked -- but a person who works 0800-1200 on
// one rig is genuinely free for 1200-0800 on another, so this has to be read as
// OVERLAP, not "are they on the schedule today at all".
// Comparing two units' blocks means comparing MINUTES FROM MIDNIGHT, not each
// unit's own offset. Today a rig and an admin position both start at 0800 so the
// numbers happen to agree -- but the moment one of them doesn't, an unconverted
// comparison silently declares someone free when they are not.
function absoluteBlock(person, unit) {
  const b = blockOf(person, unitTourMinutes(unit));
  const base = unitTourStartHour(unit) * 60;
  return { start: base + b.start, end: base + b.end };
}

function assignedBlocksForDate(date) {
  // Only count assignments to units that still EXIST, so leftover/orphaned
  // assignments to deleted apparatus can never make someone read as booked.
  const byEmployee = new Map();
  const byId = new Map(state.units.map((u) => [u.id, u]));
  const byUnit = state.assignments?.[date] || {};
  Object.entries(byUnit).forEach(([unitId, people]) => {
    const unit = byId.get(unitId);
    if (!unit) return;
    (people || []).forEach((p) => {
      if (!p) return;
      if (!byEmployee.has(p.id)) byEmployee.set(p.id, []);
      byEmployee.get(p.id).push({ ...absoluteBlock(p, unit), unitId });
    });
  });
  return byEmployee;
}

// Is this person already committed during `window` on this date? `window` is in
// `unit`'s own minutes; it is converted before comparing.
function isBookedDuring(date, employeeId, window, ignoreUnitId, unit) {
  const base = unitTourStartHour(unit) * 60;
  const abs = { start: base + window.start, end: base + window.end };
  const blocks = assignedBlocksForDate(date).get(employeeId) || [];
  return blocks.some((b) => (ignoreUnitId ? b.unitId !== ignoreUnitId : true)
    && blocksOverlap(b, abs));
}

// ─── Light duty ──────────────────────────────────────────────────────────────
// An injured member comes off the 48hr rotation for a stretch and works a 10hr
// admin week instead. This is a DATE RANGE, because the board is built weeks
// ahead: a chief staffing three weeks out has to be stopped then, not only today.
function onLightDuty(emp, date) {
  const start = emp?.lightDutyStart;
  if (!start) return false;
  if (date < start) return false;
  // No end date stays open on purpose. "Nobody set a return date" must not read
  // as "back to full duty".
  return !emp.lightDutyEnd || date <= emp.lightDutyEnd;
}

function lightDutyReason(emp, date) {
  if (!onLightDuty(emp, date)) return "";
  const until = emp.lightDutyEnd ? `through ${formatDate(emp.lightDutyEnd)}` : "(no return date set)";
  const note = emp.lightDutyNote ? ` — ${emp.lightDutyNote}` : "";
  return `${emp.name} is on light duty ${until}${note}.`;
}

// ─── Expired certifications ──────────────────────────────────────────────────
// Mirrors seat_needs() and check_new_placements() in the backend's
// certifications.py, which refuses the save; change both together. Here the rule
// keeps a member out of the pickers and says why. The server sends the last day
// each verified card is good. Nothing on file = no limit.
function setCertificationLimits(limits) {
  if (limits && typeof limits === "object") state.certificationLimits = limits;
}

// Which cards a seat depends on, out of "driver" and "ems".
const CERT_LICENSE_SEATS = ["Medic|EMT", "Batt|ICT", "MOF|MOF"];
function certSeatNeeds(unit, role) {
  const needs = [];
  if (["Driver", "Engineer"].includes(role) || CERT_LICENSE_SEATS.includes(`${unit?.type}|${role}`)
    || (unit?.type === "Special" && /^ENGINEER\d+$/.test(role || ""))) needs.push("driver");
  if (unit?.type === "Medic") needs.push("ems");
  return needs;
}

// Short reason this member's card closes the seat that day, or "".
function certSeatBlock(emp, unit, role, date) {
  if (!date || date < todayIso()) return "";
  const limits = state.certificationLimits?.[emp?.id] || {};
  return certSeatNeeds(unit, role).filter((need) => limits[need] && limits[need] < date).map((need) =>
    `${need === "driver" ? "Driver license" : "NREMT/Texas"} ${limits[need] < todayIso() ? "expired" : "expires"} ${certDate(limits[need])}`).join(" · ");
}

// For a member's own open-shift list: why some seats are missing from it.
function ownCertNote(employeeId) {
  const lapsed = Object.entries(state.certificationLimits?.[employeeId] || {}).filter(([, last]) => last < todayIso());
  return lapsed.map(([need, last]) => ` Your ${need === "driver" ? "driver license" : "NREMT/Texas certification"} expired ${certDate(last)}, `
    + `so seats that need ${need === "driver" ? "a license" : "it"} aren't listed. Hand in the renewed card under More, Certifications.`).join("");
}

function certBlockAlert(emp, block) {
  window.alert(`${emp.name} can't take this seat. ${block}.\n\nOnce an officer has checked the renewed card in Certifications, the seat opens up again.`);
}

// Who may be placed on THIS unit on this date. Light duty takes someone off the
// rigs, not off the schedule: they remain available for admin positions, which
// is the entire point of having one.
function employeeAvailableForUnit(emp, unit, date) {
  if (!emp || emp.status === "archived") return false;
  if (isAdminUnit(unit)) return true;
  return !onLightDuty(emp, date);
}

// Every employee id assigned to ANY unit on a date, ignoring blocks entirely.
// Kept for the untyped-unit picker and anywhere "on the schedule at all" is the
// real question. Seat pickers must use isBookedDuring instead.
function assignedEmployeeIdsForDate(date) {
  return new Set(assignedBlocksForDate(date).keys());
}

// Greedily seat a unit's assigned people. Specific/required seats are listed
// first, so they claim their eligible people before the any-rank rider seats.
//
// A seat is covered by a LIST of people, not one: split coverage (first 4 hours,
// then a relief for the last 20) is one seat filled by two people. A seat keeps
// pulling non-overlapping eligible people out of the pool until the tour is
// covered or nobody is left.
//
// Returns { seats: [{ pos, person|null, people: [], gaps: [], covered }], extra }.
// `person` is the first block holder and exists so every older call site that
// reads seat.person still works; `covered` is the honest answer to "is this seat
// done", and for a full-tour assignment the two say the same thing.
function assignPeopleToSeats(unitType, people, unit, date) {
  // The UNIT's layout (crew size applied) when we have the unit; the type table otherwise.
  const positions = unit && unit.type === unitType ? positionsForUnit(unit) : UNIT_POSITION_REQUIREMENTS[unitType];
  if (!positions) {
    const r = people.map((p) => lightDutyBlockFor(p, unit, date) || p);
    return { seats: [], extra: r.filter((p) => !isAbsent(p)), off: r.filter(isAbsent) };
  }
  // The tour is the UNIT's, not a constant: a 10-hour admin day is fully covered
  // at 600 minutes, where a rig would still have fourteen hours open.
  const tour = unitTourMinutes(unit);
  // Somebody on PTO is NOT available to the seat filler. Pulling them out here,
  // before any seat is considered, is what makes the gap and the staffing alert
  // tell the truth -- rather than a rig reading "Staffed" because a name is on
  // the row while the person is at home.
  const resolved = people.map((p) => lightDutyBlockFor(p, unit, date) || p);
  const off = resolved.filter(isAbsent);
  const working = resolved.filter((p) => !isAbsent(p));
  // Earliest block first, so a seat fills from the start of the tour forward.
  // A recorded seat always wins. It is an officer's decision, so a later
  // credential change or roster-order change must never quietly re-seat them.
  // Only legacy blocks without `_seat` use the former greedy display fallback.
  const bySeat = new Map(positions.map((pos) => [pos.role, []]));
  const fixedExtra = [];
  const pool = [];
  working.forEach((person) => {
    if (person._seat && bySeat.has(person._seat)) bySeat.get(person._seat).push(person);
    else if (person._seat === "Extra") fixedExtra.push(person);
    else pool.push(person);
  });
  pool.sort((a, b) => blockOf(a, tour).start - blockOf(b, tour).start);
  const seats = positions.map((pos) => {
    const claimed = [...(bySeat.get(pos.role) || [])]
      .sort((a, b) => blockOf(a, tour).start - blockOf(b, tour).start);
    for (;;) {
      if (tourCovered(claimed, tour)) break;
      const idx = pool.findIndex((p) => seatAccepts(pos, resolvePerson(p))
        && !claimed.some((c) => blocksOverlap(blockOf(c, tour), blockOf(p, tour))));
      if (idx === -1) break;
      claimed.push(pool.splice(idx, 1)[0]);
    }
    return {
      pos,
      person: claimed[0] || null,
      people: claimed,
      gaps: claimed.length ? tourGaps(claimed, tour) : [{ start: 0, end: tour }],
      covered: claimed.length > 0 && tourCovered(claimed, tour),
    };
  });
  return { seats, extra: [...fixedExtra, ...pool], off };
}

// Options for one seat's dropdown: active, rank-eligible for the seat, and NOT
// already assigned anywhere that day (no double-booking). Non-supervisors are
// scoped to the unit's shift (supervisors may cross-staff for overtime).
function seatDropdownOptions(pos, unit, date, window) {
  // The window this pick is meant to fill. Defaults to the whole tour, so a
  // normal pick behaves exactly as before; when a seat is half covered we pass
  // the gap, and someone already working the OTHER half stays selectable.
  const win = window || { start: 0, end: unitTourMinutes(unit) };
  const base = eligibleEmployeesForDate(date);
  const onDuty = getShiftForDate(date);
  const candidates = base
    // Light duty takes someone off the RIGS, not off the schedule -- they stay
    // pickable for admin positions, which is the whole reason one exists.
    .filter((e) => employeeAvailableForUnit(e, unit, date))
    .filter((e) => isSpecialAssignment(unit) || !isBookedDuring(date, e.id, win, null, unit))
    .filter((e) => seatAccepts(pos, e));
  // An expired card is shown, greyed out with the reason, so an officer isn't left
  // wondering where the name went.
  const blocked = candidates.map((e) => [e, certSeatBlock(e, unit, pos.role, date)]).filter(([, why]) => why);
  const blockedIds = new Set(blocked.map(([e]) => e.id));
  const open = candidates.filter((e) => !blockedIds.has(e.id));

  // Grouped by platoon, the on-duty one first — that is who a supervisor is
  // normally choosing from. Cross-platoon (overtime) options stay available but
  // sit below, clearly labelled, instead of being mixed in alphabetically.
  const optionFor = (e) => {
    const acting = !seatAllowsAny(pos) && !(e.certs || []).some((c) => (Array.isArray(pos.cap) ? pos.cap : [pos.cap]).includes(c));
    const booked = isBookedDuring(date, e.id, win, null, unit);
    return `<option value="${e.id}">${escapeHtml(e.name)} — ${escapeHtml(e.title || "—")}${acting ? " (acting)" : ""}${booked ? " (scheduled conflict)" : ""}</option>`;
  };
  // On an admin position the admin platoon comes first and nothing is
  // "overtime" -- an admin day is not a rotation shift, and labelling a rig's
  // platoon as overtime here would be nonsense.
  const admin = isAdminUnit(unit);
  // #297: an administrative chief can act as the Battalion Chief. The picker only
  // ever listed the A/B/C rotation platoons on an operations unit, so anyone on the
  // ADMIN platoon -- who is in `candidates` and passes the officer check -- was
  // never offered in ANY group and could not be put in the BC seat. Command staff
  // are offered on Batt units only, below the on-duty shift, so ordinary rigs'
  // lists do not grow. They remain subject to every check above (booked
  // elsewhere, capability, light duty).
  const offerAdminStaff = !admin && unit?.type === "Batt";
  const order = admin
    ? [PLATOON_ADMIN, ...ROTATION_PLATOONS]
    : [onDuty, ...(offerAdminStaff ? [PLATOON_ADMIN] : []),
       ...ROTATION_PLATOONS.filter((sh) => sh !== onDuty)];
  const groups = order
    .map((sh) => {
      const members = open.filter((e) => e.shift === sh).sort((a, b) => a.name.localeCompare(b.name));
      if (!members.length) return "";
      let label;
      if (sh === PLATOON_ADMIN) label = admin ? "Admin / light duty" : "Admin staff (acting BC)";
      else if (admin) label = `${sh} shift`;
      else label = sh === onDuty ? `${sh} shift — on duty` : `${sh} shift — off duty (overtime)`;
      return `<optgroup label="${label}">${members.map(optionFor).join("")}</optgroup>`;
    })
    .join("");
  const unassigned = open.filter((e) => !ALL_PLATOONS.includes(e.shift))
    .sort((a, b) => a.name.localeCompare(b.name));
  return groups + (unassigned.length
    ? `<optgroup label="No platoon assigned">${unassigned.map(optionFor).join("")}</optgroup>`
    : "") + (blocked.length
    ? `<optgroup label="Can't be assigned">${blocked.sort(([a], [b]) => a.name.localeCompare(b.name))
      .map(([e, why]) => `<option value="" disabled>${escapeHtml(e.name)} — ${escapeHtml(why)}</option>`).join("")}</optgroup>`
    : "");
}

// ─── Pay codes ────────────────────────────────────────────────────────────────
// Whether the EDITING controls are shown. A per-viewer view preference, so it
// lives in localStorage rather than the shared state -- one supervisor turning
// codes on must not change what the next person sees.
const PAY_UI_KEY = "d7fr-scheduler-pay-ui";
const PAY_UI = { show: false };

// Same idea for the hours controls. Most of the time a supervisor is filling
// seats, not splitting tours, and a Split + Time off button under every name is
// clutter on a board read at shift change. Off by default; hours a seat ALREADY
// has still show as a chip, and the "Off this tour" roster still shows, so
// nothing is ever hidden -- only the editing controls are.
const HOURS_UI_KEY = "d7fr-scheduler-hours-ui";
const HOURS_UI = { show: false };
const TRADES_UI_KEY = "d7fr-scheduler-trades-ui";
const TRADES_UI = { show: false };
const STUDENT_RIDERS_UI_KEY = "d7fr-scheduler-student-riders-ui";
const STUDENT_RIDERS_UI = { show: false };
// Radio pickers were always on. They stay on by default (unset = on) so nobody
// loses them, but can now be hidden like the others; a set radio still shows.
const RADIO_UI_KEY = "d7fr-scheduler-radio-ui";
const RADIO_UI = { show: true };

function loadPayUiPreference() {
  try {
    RADIO_UI.show = localStorage.getItem(RADIO_UI_KEY) !== "0";
  } catch (e) {
    RADIO_UI.show = true;
  }
  try {
    PAY_UI.show = localStorage.getItem(PAY_UI_KEY) === "1";
  } catch (e) {
    PAY_UI.show = false;
  }
  try {
    HOURS_UI.show = localStorage.getItem(HOURS_UI_KEY) === "1";
  } catch (e) {
    HOURS_UI.show = false;
  }
  try {
    TRADES_UI.show = localStorage.getItem(TRADES_UI_KEY) === "1";
  } catch (e) {
    TRADES_UI.show = false;
  }
  try {
    STUDENT_RIDERS_UI.show = localStorage.getItem(STUDENT_RIDERS_UI_KEY) === "1";
  } catch (e) {
    STUDENT_RIDERS_UI.show = false;
  }
}

function toggleStudentRidersUi() {
  STUDENT_RIDERS_UI.show = !STUDENT_RIDERS_UI.show;
  try {
    localStorage.setItem(STUDENT_RIDERS_UI_KEY, STUDENT_RIDERS_UI.show ? "1" : "0");
  } catch (e) {
  }
  renderStudentRidersToggle();
  render();
}

function renderStudentRidersToggle() {
  const btn = dom["student-riders-toggle"];
  if (!btn) return;
  const enabled = STUDENT_RIDERS_UI.show && canManageStudentRiders();
  btn.classList.toggle("is-active", enabled);
  btn.disabled = !canManageStudentRiders();
  btn.setAttribute("aria-pressed", enabled ? "true" : "false");
  btn.textContent = "Students";
}

function toggleTradesUi() {
  TRADES_UI.show = !TRADES_UI.show;
  try {
    localStorage.setItem(TRADES_UI_KEY, TRADES_UI.show ? "1" : "0");
  } catch (e) {
  }
  renderTradesToggle();
  render();
}

function renderTradesToggle() {
  const btn = dom["trades-toggle"];
  if (!btn) return;
  btn.classList.toggle("is-active", TRADES_UI.show);
  btn.setAttribute("aria-pressed", TRADES_UI.show ? "true" : "false");
  btn.textContent = "Trades";
}

function toggleHoursUi() {
  HOURS_UI.show = !HOURS_UI.show;
  try {
    localStorage.setItem(HOURS_UI_KEY, HOURS_UI.show ? "1" : "0");
  } catch (e) {
    // Private window or blocked site data: the toggle still works for this
    // session, it just will not be remembered. Not worth telling anyone.
  }
  renderHoursToggle();
  render();
}

function renderHoursToggle() {
  const btn = dom["hours-toggle"];
  if (!btn) return;
  btn.classList.toggle("is-active", HOURS_UI.show);
  btn.setAttribute("aria-pressed", HOURS_UI.show ? "true" : "false");
  btn.textContent = "Hours & time off";
}

function togglePayCodeUi() {
  PAY_UI.show = !PAY_UI.show;
  try {
    localStorage.setItem(PAY_UI_KEY, PAY_UI.show ? "1" : "0");
  } catch (e) {
    // Private window or blocked site data: the toggle still works for this
    // session, it just will not be remembered. Not worth telling anyone.
  }
  renderPayCodeToggle();
  render();
}

function renderPayCodeToggle() {
  const btn = dom["pay-codes-toggle"];
  if (!btn) return;
  btn.classList.toggle("is-active", PAY_UI.show);
  btn.setAttribute("aria-pressed", PAY_UI.show ? "true" : "false");
  btn.textContent = "Pay codes";
}

function toggleRadioUi() {
  RADIO_UI.show = !RADIO_UI.show;
  try {
    localStorage.setItem(RADIO_UI_KEY, RADIO_UI.show ? "1" : "0");
  } catch (e) {
  }
  renderRadioToggle();
  render();
}

function renderRadioToggle() {
  const btn = dom["radios-toggle"];
  if (!btn) return;
  btn.classList.toggle("is-active", RADIO_UI.show);
  btn.setAttribute("aria-pressed", RADIO_UI.show ? "true" : "false");
  btn.textContent = "Radios";
}

// The department already has a payroll vocabulary (Paycom labor distribution
// codes). Rather than inventing a parallel "reason" taxonomy, a seat carries the
// code payroll will actually be billed under. `state.payCodes` is reference data
// pushed down by the server; the SPA never stores its own copy.
function payCodeDef(code) {
  if (!code) return null;
  return (state.payCodes || []).find((p) => p.code === code) || null;
}

function payCodeOptionsHtml(selected) {
  const codes = state.payCodes || [];
  if (!codes.length) return "";
  // Group headings come from payroll's own grouping so the list reads the way
  // the paper sheet does.
  const groups = [];
  codes.forEach((c) => {
    const g = c.group || "Other";
    let bucket = groups.find((b) => b.name === g);
    if (!bucket) { bucket = { name: g, items: [] }; groups.push(bucket); }
    bucket.items.push(c);
  });
  return groups.map((g) => {
    const opts = g.items.map((c) => {
      const label = c.description ? `${c.code} — ${c.description}` : c.code;
      return `<option value="${escapeHtml(c.code)}"${c.code === selected ? " selected" : ""}>${escapeHtml(label)}</option>`;
    }).join("");
    return `<optgroup label="${escapeHtml(g.name)}">${opts}</optgroup>`;
  }).join("");
}

// Roster picker for codes whose comment prompt is "For who" (covering someone
// else's shift). Stores a roster id, never a typed name, so the print sheet and
// any later Paycom export resolve to a real person.
function payForOptionsHtml(person, selected) {
  return activeEmployees()
    .filter((e) => e.id !== person.id)
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((e) => `<option value="${e.id}"${e.id === selected ? " selected" : ""}>${escapeHtml(e.name)}</option>`)
    .join("");
}

// The pay block hangs under a filled seat row. Supervisors get the controls;
// everyone else sees the code read-only, because the crew needs to be able to
// verify what they were coded as without being able to change it.
function payCodeBlockHtml(person, unit, date, isSupervisor, forceEdit = false) {
  const codes = state.payCodes || [];
  if (!codes.length) return "";
  const code = person._pay || "";
  const def = payCodeDef(code);

  // Read-only whenever the viewer cannot edit OR has the controls switched off.
  // A code that IS set always shows: the toggle hides the pickers, never the data.
  if (!isSupervisor || !(PAY_UI.show || forceEdit)) {
    if (!code) return "";
    const forWho = person._payFor ? (employeeById(person._payFor)?.name || "") : "";
    return `<div class="seat-pay seat-pay-readonly">
        <span class="pay-chip">${escapeHtml(code)}</span>
        ${forWho ? `<span class="pay-detail">for ${escapeHtml(forWho)}</span>` : ""}
        ${person._payNote ? `<span class="pay-detail">${escapeHtml(person._payNote)}</span>` : ""}
      </div>`;
  }

  const attrs = `data-pay-date="${date}" data-pay-unit="${unit.id}" data-pay-person="${person.id}"`
    + ` data-pay-start="${blockOf(person, unitTourMinutes(unit)).start}"`;
  let extra = "";
  if (def && def.wantsPerson) {
    extra += `<select class="pay-for" ${attrs} aria-label="Covering for">
        <option value="">— for who —</option>${payForOptionsHtml(person, person._payFor || "")}
      </select>`;
  } else if (def && def.commentRequired) {
    const missing = !(person._payNote || "").trim();
    extra += `<input class="pay-note${missing ? " pay-note-missing" : ""}" type="text" ${attrs}
        value="${escapeHtml(person._payNote || "")}"
        placeholder="${escapeHtml(def.commentPrompt || "Comment")} (required)"
        aria-label="${escapeHtml(def.commentPrompt || "Comment")}">`;
  } else if (def) {
    extra += `<input class="pay-note" type="text" ${attrs}
        value="${escapeHtml(person._payNote || "")}"
        placeholder="${escapeHtml(def.commentPrompt || "Note (optional)")}"
        aria-label="${escapeHtml(def.commentPrompt || "Note")}">`;
  }

  return `<div class="seat-pay">
      <select class="pay-select" ${attrs} aria-label="Pay code for ${escapeHtml(person.name)}">
        <option value="">— pay code —</option>${payCodeOptionsHtml(code)}
      </select>
      ${extra}
    </div>`;
}

// Patch one assigned person in place. Keys set to "" or undefined are DELETED
// rather than stored empty, so a cleared code leaves no orphan note behind.
//
// The whole unit-day is stamped manual: a pay code is a payroll record a human
// entered, and a later template push must not silently wipe it.
function updateAssignedPerson(date, unitId, personId, patch, startMinute) {
  const list = getAssignments(date, unitId);
  // A person can legitimately hold two blocks on one rig (first four hours, back
  // for the last two). Matching on id alone would patch whichever came first.
  const idx = startMinute === undefined || startMinute === null
    ? list.findIndex((p) => p.id === personId)
    : list.findIndex((p) => p.id === personId
        && blockOf(p, unitTourMinutes(unitById(unitId))).start === Number(startMinute));
  if (idx === -1) return null;
  const next = { ...list[idx] };
  Object.entries(patch).forEach(([k, v]) => {
    if (v === undefined || v === null || v === "") delete next[k];
    else next[k] = v;
  });
  const updated = [...list];
  updated[idx] = next;
  if (!state.assignments[date]) state.assignments[date] = {};
  state.assignments[date][unitId] = markManual(updated);
  return next;
}

// The board has no Save button by design (see index.html: every edit persists on
// change). That works for clicks, where the result is visibly on screen, but a
// typed note gives no feedback at all -- you blur the field and nothing happens.
// So the FIELD confirms itself, rather than adding a save button that isn't
// load-bearing anywhere else.
function flashPayFieldSaved(el, promise) {
  if (!el) return;
  el.classList.remove("pay-field-saved", "pay-field-failed");
  el.classList.add("pay-field-saving");
  Promise.resolve(promise).finally(() => {
    el.classList.remove("pay-field-saving");
    // persistAppState swallows its own errors and falls back to the browser, so
    // "it resolved" is not the same as "the server has it". The backend field is.
    const backend = String(state.persistence.backend || "");
    const reachedServer = backend === "api" || backend === "supabase";
    el.classList.add(reachedServer ? "pay-field-saved" : "pay-field-failed");
    el.title = reachedServer ? "Saved" : "NOT saved to the server — saved in this browser only";
    setTimeout(() => el.classList.remove("pay-field-saved", "pay-field-failed"), 1800);
  });
}

function attachSeatRadioEvents(scope) {
  if (!scope) return;
  scope.querySelectorAll("[data-seat-radio]").forEach((select) => {
    select.addEventListener("change", async () => {
      select.disabled = true;
      try {
        await saveSeatRadio(select.dataset.date, select.dataset.unit, select.dataset.seatRole, select.value);
        showToast(select.value ? `Radio ${select.value} assigned.` : "Radio assignment cleared.", "success");
        render();
      } catch (error) {
        showToast(error.message || "Could not save the radio assignment.", "error");
        select.disabled = false;
      }
    });
  });
}

function attachPayCodeEvents(scope) {
  const root = scope || document;

  [...root.querySelectorAll(".pay-select")].forEach((select) => {
    select.addEventListener("change", () => {
      const { payDate: date, payUnit: unitId, payPerson: personId, payStart } = select.dataset;
      const code = select.value;
      // Changing (or clearing) the code drops the old comment and the old
      // "for who" -- they belonged to the previous code and would be misleading.
      const person = updateAssignedPerson(date, unitId, personId, {
        _pay: code, _payNote: "", _payFor: "",
      }, payStart);
      if (!person) return;
      const who = employeeById(personId)?.name || "Employee";
      // Name the hours when there are hours to name -- a code on half a tour is
      // a different payroll fact from a code on all of it.
      const hrs = blockLabel(person, unitById(unitId));
      const span = hrs ? ` (${hrs})` : "";
      addAudit(
        code
          ? `${who} coded ${code} on ${unitLabel(unitId)}${span} for ${formatDate(date)}.`
          : `Pay code cleared for ${who} on ${unitLabel(unitId)}${span}, ${formatDate(date)}.`,
        currentUserName(),
      );
      render();
      persistAppState("Pay code updated");
    });
  });

  // `change` (not `input`) on purpose: it fires on blur, so a re-render never
  // yanks the caret out of a half-typed comment.
  [...root.querySelectorAll(".pay-note")].forEach((input) => {
    input.addEventListener("change", () => {
      const { payDate: date, payUnit: unitId, payPerson: personId, payStart } = input.dataset;
      const note = input.value.trim().slice(0, 300);
      if (!updateAssignedPerson(date, unitId, personId, { _payNote: note }, payStart)) return;
      const tourLen = unitTourMinutes(unitById(unitId));
      const current = getAssignments(date, unitId).find((p) => p.id === personId
        && String(blockOf(p, tourLen).start) === String(payStart));
      input.classList.toggle(
        "pay-note-missing",
        !note && !!payCodeDef(current?._pay)?.commentRequired,
      );
      flashPayFieldSaved(input, persistAppState("Pay code comment updated"));
    });
  });

  [...root.querySelectorAll(".pay-for")].forEach((select) => {
    select.addEventListener("change", () => {
      const { payDate: date, payUnit: unitId, payPerson: personId, payStart } = select.dataset;
      if (!updateAssignedPerson(date, unitId, personId, { _payFor: select.value }, payStart)) return;
      const who = employeeById(personId)?.name || "Employee";
      const target = employeeById(select.value)?.name;
      addAudit(
        target
          ? `${who} covering for ${target} on ${unitLabel(unitId)}, ${formatDate(date)}.`
          : `Coverage target cleared for ${who} on ${unitLabel(unitId)}, ${formatDate(date)}.`,
        currentUserName(),
      );
      flashPayFieldSaved(select, persistAppState("Pay code coverage updated"));
    });
  });
}

// Who is off this tour, for how long, and why. Rendered under the seats rather
// than inside them: an absence is not a seat, and showing it as one is how a rig
// ends up reading "Staffed" with somebody at home.
function offRowHtml(person, unit, date, isSupervisor, showUnit) {
  const tour = unitTourMinutes(unit);
  const blk = blockOf(person, tour);
  const span = isFullTour(person, tour)
    ? `the full tour (${durationLabel(tour)})`
    : `${windowLabel(blk, unit)} · ${durationLabel(blk.end - blk.start)}`;
  const note = person._offNote ? ` — ${escapeHtml(person._offNote)}` : "";
  const from = showUnit ? ` · from ${escapeHtml(unit.name)}` : "";
  // A light-duty row gets no ×, because it is derived from the member's dates
  // rather than entered here. The reason sits in the detail text, AFTER the name:
  // as its own no-shrink item it squeezed the name off the narrow Bench.
  const derived = person._derivedLightDuty ? " (set by their light-duty dates)" : "";
  return `<div class="off-row">
        <span class="off-chip">${escapeHtml(person._off)}</span>
        <span class="off-who" title="${escapeHtml(person.name)} — ${escapeHtml(absenceLabel(person._off))}${derived}"><strong>${escapeHtml(person.name)}</strong>
          <small>${escapeHtml(absenceLabel(person._off))}${derived} · ${span}${note}${from}</small></span>
        ${isSupervisor && !person._derivedLightDuty ? `<button class="button button-secondary button-small"
          data-remove-assignment="${person.id}" data-remove-date="${date}"
          data-remove-unit="${unit.id}" data-remove-start="${blk.start}"
          aria-label="Clear time off for ${escapeHtml(person.name)}">×</button>` : ""}
      </div>`;
}

// Per-unit roster. Still used by the admin / light-duty board, where each
// position is its own small world.
function offRosterHtml(off, unit, date, isSupervisor) {
  if (!off || !off.length) return "";
  const rows = off.map((person) => offRowHtml(person, unit, date, isSupervisor, false)).join("");
  return `<div class="off-roster">
      <h4>Off this tour</h4>${rows}
    </div>`;
}

// #300: nobody may be assigned but invisible. A member can be displaced two ways:
//   * STRANDED   -- still assigned to a unit the board is not showing today (hidden /
//                   out of service / on-demand and not activated). Their name used to
//                   vanish from the board and they could not be placed elsewhere.
//   * UNASSIGNED -- on duty today with no seat anywhere, e.g. released from an
//                   out-of-service truck. Only listed once the day's board is being
//                   staffed, so an empty future day does not list a whole platoon.
// Both go in one section at the top of the day so a supervisor can drop them on an
// in-service truck without re-enabling the one that is out. Absences (PTO etc.),
// light duty and admin-position assignments are NOT displacement.
function displacedForDate(date) {
  const shown = new Set([...unitsForDate(date), ...specialAssignmentsForDate(date)].map((u) => u.id));
  const unitsById = new Map(state.units.map((u) => [u.id, u]));
  const seated = new Set();
  const stranded = new Map();
  let boardHasCrew = false;
  Object.entries(state.assignments?.[date] || {}).forEach(([unitId, people]) => {
    const unit = unitsById.get(unitId);
    if (!unit) return;                       // orphaned unit: never counts as booked
    (people || []).filter(Boolean).forEach((person) => {
      if (isAbsent(person)) {
        seated.add(person.id);               // on PTO etc.: accounted for, not lost
      } else if (shown.has(unitId) || isAdminUnit(unit)) {
        seated.add(person.id);
        if (shown.has(unitId)) boardHasCrew = true;
      } else {
        if (!stranded.has(person.id)) stranded.set(person.id, { person, unit });
      }
    });
  });
  const entries = [];
  stranded.forEach(({ person, unit }, id) => {
    if (seated.has(id)) return;              // also seated on a shown unit: not lost
    entries.push({ kind: "stranded", person, unit, employee: employeeById(id) });
  });
  const held = BENCH_HOLD.get(date) || new Set();
  if (boardHasCrew || held.size) {
    const onDuty = getShiftForDate(date);
    activeEmployees()
      .filter((e) => e.shift === onDuty && !onLightDuty(e, date))
      .forEach((employee) => {
        if (seated.has(employee.id) || stranded.has(employee.id)) return;
        entries.push({ kind: "unassigned", person: { ...employee }, unit: null, employee });
      });
    held.forEach((id) => {
      const employee = employeeById(id);
      if (!employee || seated.has(id) || stranded.has(id)) return;
      if (entries.some((e) => e.person.id === id)) return;
      entries.push({ kind: "unassigned", person: { ...employee }, unit: null, employee });
    });
  }
  return entries.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "stranded" ? -1 : 1)
    || (a.person.name || "").localeCompare(b.person.name || ""));
}

function displacedReason(unit) {
  if (!unit) return "No seat today";
  return unit.visible === false ? `${unit.name} — out of service` : `${unit.name} — not in service today`;
}

function displacedBoardHtml(date) {
  const entries = displacedForDate(date);
  if (!entries.length) return "";
  const isSupervisor = state.currentRole === "supervisor";
  const targets = unitsForDate(date);
  const options = targets.map((unit) => {
    const filled = getAssignments(date, unit.id).filter((p) => !isAbsent(p)).length;
    return `<option value="${escapeHtml(unit.id)}">${escapeHtml(unit.name)} (${filled}/${unit.minStaff || 0})</option>`;
  }).join("");
  const rowHtml = ({ kind, person, unit }) => `
      <div class="displaced-row ${kind === "stranded" ? "is-stranded" : ""}">
        <span class="displaced-chip">${kind === "stranded" ? "Displaced" : "Unassigned"}</span>
        <span class="displaced-who"${isSupervisor ? ` draggable="true" data-drag-bench="${escapeHtml(person.id)}" data-date="${date}" data-from-unit="${unit ? escapeHtml(unit.id) : ""}" title="Drag onto an open seat"` : ""}><strong title="${escapeHtml(person.name || person.id)}">${escapeHtml(person.name || person.id)}</strong>
          <small>${escapeHtml([person.title, kind === "stranded" ? `from ${displacedReason(unit)}` : ""].filter(Boolean).join(" · "))}</small></span>
        ${isSupervisor ? `<button type="button" class="button button-secondary button-small bench-move" data-bench-move="${escapeHtml(person.id)}"
              data-date="${date}" data-from-unit="${unit ? escapeHtml(unit.id) : ""}">Move</button>` : ""}
        ${isSupervisor ? `<select class="displaced-move" data-displaced-move="${escapeHtml(person.id)}"
              data-date="${date}" data-from-unit="${unit ? escapeHtml(unit.id) : ""}"
              aria-label="Move ${escapeHtml(person.name || person.id)} to an in-service unit" title="Place on a unit">
            <option value="">Place…</option>${options}</select>` : ""}
      </div>`;
  const stranded = entries.filter((e) => e.kind === "stranded");
  const unassigned = entries.filter((e) => e.kind !== "stranded");
  // Stranded members always show. A long unassigned list folds away so it never
  // pushes the board off the screen; it opens by itself when it is short.
  // The list stays open: it lives in the Bench beside the board, where the names
  // are there to be dragged, and the rows are one line each.
  const unassignedHtml = !unassigned.length ? "" : unassigned.length > 6
    ? `<details class="displaced-more" open><summary>${unassigned.length} unassigned on-duty members</summary>${unassigned.map(rowHtml).join("")}</details>`
    : unassigned.map(rowHtml).join("");
  return `<section class="displaced-board" aria-label="Displaced and unassigned members">
      <h4>Displaced / unassigned (${entries.length})</h4>
      <p class="helper-text">On duty with no seat on an in-service unit. ${isSupervisor
        ? "Drag a name onto an open seat, or press Move and tap one."
        : "A supervisor will place them."}</p>
      ${stranded.map(rowHtml).join("")}${unassignedHtml}
    </section>`;
}

// Move one displaced member onto an in-service unit. Their blocks are carried over
// (a split-tour member keeps their hours); only the seat pin is dropped, because the
// seat belonged to the unit they left.
function moveDisplacedPerson({ date, employeeId, fromUnitId, toUnitId, role }) {
  const employee = employeeById(employeeId);
  const target = unitById(toUnitId);
  if (!employee || !target) return false;
  if (!employeeAvailableForUnit(employee, target, date)) {
    window.alert(`${lightDutyReason(employee, date)}\n\nThey can be placed on an admin position instead.`);
    return false;
  }
  const rows = fromUnitId
    ? getAssignments(date, fromUnitId).filter((p) => p.id === employeeId)
    : [{ ...employee }];
  if (!rows.length) return false;
  const blocks = (assignedBlocksForDate(date).get(employeeId) || []).filter((b) => b.unitId !== fromUnitId);
  const clash = rows.some((row) => {
    const abs = absoluteBlock(row, target);
    return blocks.some((b) => blocksOverlap(b, abs));
  });
  if (clash) {
    window.alert(`${employee.name} is already assigned elsewhere during that time.`);
    return false;
  }
  const placed = rows.map((row) => { const copy = { ...row }; delete copy._seat; return copy; });
  // "Place…" names a unit, not a seat, so look at where the board would seat them.
  const landing = role ? [role] : assignPeopleToSeats(target.type, [...getAssignments(date, toUnitId), ...placed], target, date)
    .seats.filter((seat) => seat.people.some((p) => p.id === employeeId)).map((seat) => seat.pos.role);
  const certBlock = (landing.length ? landing : [""]).map((seat) => certSeatBlock(employee, target, seat, date)).find(Boolean);
  if (certBlock) {
    certBlockAlert(employee, certBlock);
    return false;
  }
  if (!state.assignments[date]) state.assignments[date] = {};
  if (fromUnitId) {
    state.assignments[date][fromUnitId] = (state.assignments[date][fromUnitId] || [])
      .filter((p) => p.id !== employeeId);
  }
  state.assignments[date][toUnitId] = markManual([...getAssignments(date, toUnitId), ...placed]);
  addAudit(`${employee.name} moved ${fromUnitId ? `from ${unitLabel(fromUnitId)} (out of service) ` : "from unassigned "}to ${unitLabel(toUnitId)} on ${formatDate(date)}.`, currentUserName());
  createNotification(`${employee.name} assigned to ${unitLabel(toUnitId)} for ${formatDate(date)}.`, "email", currentUserName());
  return true;
}

// #298: everyone off on this date, in ONE panel at the bottom of the day view,
// sorted by name, each row saying which apparatus they came off. Same rows, same
// clear (x) button as before -- only the placement changed.
function offBoardHtml(date) {
  const isSupervisor = state.currentRole === "supervisor";
  const entries = [];
  [...unitsForDate(date), ...specialAssignmentsForDate(date)].forEach((unit) => {
    const people = getAssignments(date, unit.id);
    const { off } = assignPeopleToSeats(unit.type, people, unit, date);
    (off || []).forEach((person) => entries.push({ person, unit }));
  });
  if (!entries.length) return "";
  entries.sort((a, b) => (a.person.name || "").localeCompare(b.person.name || ""));
  return `<section class="off-roster off-board" aria-label="Off this tour">
      <h4>Off this tour (${entries.length})</h4>
      ${entries.map(({ person, unit }) => offRowHtml(person, unit, date, isSupervisor, true)).join("")}
    </section>`;
}

// A whole seat: every person covering part of the tour, then a pick row for each
// hour still open. A fully covered seat looks exactly as it always did -- one
// row, no times -- so the common case gains no clutter.
function seatSectionHtml(seat, unit, date, isSupervisor) {
  const required = seatIsRequired(seat.pos);
  const tour = unitTourMinutes(unit);
  const split = seat.people.length > 1 || seat.people.some((p) => !isFullTour(p, tour));

  // The radio belongs to the SEAT, so it rides on the seat's first line instead
  // of taking a row of its own under every seat (it used to add ~40px per seat).
  const radio = seatRadioHtml(seat.pos, unit, date, isSupervisor);
  if (!seat.people.length) {
    return seatRowHtml(seat.pos, null, unit, date, isSupervisor, required, undefined, radio);
  }

  let html = seat.people.map((person, i) => seatRowHtml(
    seat.pos, person, unit, date, isSupervisor, required,
    // Continuation rows name the seat too -- an arrow alone is unreadable once
    // the card is scrolled and the first row is off screen.
    i === 0 ? undefined : `↳ ${seat.pos.label}`,
    i === 0 ? radio : "",
  )).join("");

  // Every hour still open gets its own labelled pick row, so filling the back
  // half of a tour is one click from the gap it belongs to rather than a guess.
  //
  // Only a REQUIRED seat's open hours are a staffing hole (red, "OPEN"). An
  // optional rider seat covered for part of the tour -- e.g. 5 hours of
  // voluntary OT while a crew member is at training -- is complete as it
  // stands: its remaining hours stay pickable but read as optional, matching
  // the staffing alerts and coverage posts, which already ignore optional seats.
  if (split) {
    seat.gaps.forEach((gap) => {
      const label = required
        ? `${seat.pos.label} — OPEN ${windowLabel(gap, unit)} (${durationLabel(gap.end - gap.start)})`
        : `${seat.pos.label} — optional ${windowLabel(gap, unit)} (${durationLabel(gap.end - gap.start)})`;
      const rowClass = required ? "seat-gap" : "seat-optional seat-gap-optional";
      html += isSupervisor
        ? `<div class="seat-row ${rowClass}">
            <span class="seat-label">${escapeHtml(label)}</span>
            <select class="assignment-select" data-date="${date}" data-unit="${unit.id}"
                    data-seat-role="${escapeHtml(seat.pos.role)}" data-start="${gap.start}" data-end="${gap.end}">
              <option value="">— choose —</option>${seatDropdownOptions(seat.pos, unit, date, gap)}
            </select>
          </div>`
        : `<div class="seat-row ${rowClass}"><span class="seat-label">${escapeHtml(label)}</span>
            <span class="seat-empty">${required ? "Unfilled" : "—"}</span></div>`;
    });
  }
  return html;
}

// Compact, inline radio for a seat. With "Radios" switched off under Show, a
// radio that IS set still shows as a chip -- the toggle hides the picker, never
// the data -- and an unset one shows nothing.
function seatRadioHtml(pos, unit, date, isSupervisor, forceEdit = false) {
  if (!usesSchedulerApi() || !["day", "worksheet"].includes(state.currentView) || !pos.role) return "";
  const radio = radioForSeat(date, unit.id, pos.role);
  if (!isSupervisor || !(RADIO_UI.show || forceEdit)) return radio
    ? `<span class="seat-radio seat-radio-readonly" title="Radio">${escapeHtml(radio)}</span>` : "";
  const options = (state.radioOptions || []).map((value) =>
    `<option value="${escapeHtml(value)}"${value === radio ? " selected" : ""}>${escapeHtml(value)}</option>`).join("");
  return `<label class="seat-radio"><select data-seat-radio data-date="${date}" data-unit="${unit.id}" data-seat-role="${escapeHtml(pos.role)}" aria-label="Radio for ${escapeHtml(pos.label || pos.role)}">
    <option value="">Radio</option>${options}</select></label>`;
}

// One seat row: shows the assigned person (with Remove) or a pick dropdown.
function seatRowHtml(pos, person, unit, date, isSupervisor, required, labelOverride, radioHtml = "") {
  // "(optional)" earns its place on a rig, where it distinguishes a rider seat
  // from one that must be filled. On an admin position EVERY seat is optional,
  // so the suffix says nothing and just makes the label longer.
  const optionalSuffix = required || isAdminUnit(unit) ? "" : " (optional)";
  const label = labelOverride || `${pos.label}${optionalSuffix}`;
  let control;
  if (person) {
    const tourLen = unitTourMinutes(unit);
    const blk = blockOf(person, tourLen);
    const partial = !isFullTour(person, tourLen);
    // The hours are shown on the row only when they are not the whole tour:
    // stamping "0800-0800" on every normal assignment is noise. The duration
    // rides along because "0800-1230" is not something you read as 4.5h at a
    // glance at 3am.
    const hours = partial
      ? `<span class="seat-block">${blockLabel(person, unit)} · ${durationLabel(blk.end - blk.start)}</span>`
      : "";
    // Most assignments are the whole tour, and putting two time pickers on every
    // one of those rows would add a lot of chrome to the normal case for nothing.
    // So: a full-tour row gets a Split button, and the pickers appear once the
    // row is actually partial.
    let timeEditor = "";
    const canEditHours = isSupervisor && HOURS_UI.show;
    if (canEditHours && partial) {
      timeEditor = `<span class="seat-times" data-block-person="${person.id}" data-block-date="${date}" data-block-unit="${unit.id}" data-block-start="${blk.start}">
          <input type="time" step="1800" class="seat-time" data-block-field="start" value="${minuteToTimeValue(blk.start, unit)}" aria-label="Start time for ${escapeHtml(person.name)}">
          <span aria-hidden="true">–</span>
          <input type="time" step="1800" class="seat-time" data-block-field="end" value="${minuteToTimeValue(blk.end, unit)}" aria-label="End time for ${escapeHtml(person.name)}">
        </span>`;
    } else if (canEditHours) {
      timeEditor = `<button class="button button-secondary button-small seat-split" data-split-person="${person.id}" data-split-date="${date}" data-split-unit="${unit.id}" title="Split this tour — ${escapeHtml(person.name)} works part of it">Split</button>`;
    }
    const markOff = canEditHours
      ? `<button class="button button-secondary button-small seat-off"
          data-off-person="${person.id}" data-off-date="${date}" data-off-unit="${unit.id}"
          data-off-start="${blk.start}"
          title="Record PTO or other time off for ${escapeHtml(person.name)}">Time off</button>`
      : "";
    // "At training": a split where the member stays on duty. Same dialog and
    // storage as Time off, preset to Training and part of the tour.
    const trainingBtn = canEditHours
      ? `<button class="button button-secondary button-small seat-training"
          data-off-person="${person.id}" data-off-date="${date}" data-off-unit="${unit.id}"
          data-off-start="${blk.start}"
          title="${escapeHtml(person.name)} stays on duty but is at training for part of the tour">At training (split)</button>`
      : "";
    const tradeEditor = isSupervisor && TRADES_UI.show && state.currentView === "day"
      && usesSchedulerApi() && !isAdminUnit(unit) && !!pos.role && !person._paid
      ? `<button class="button button-secondary button-small seat-trade"
          data-trade-person="${person.id}" data-trade-date="${date}" data-trade-unit="${unit.id}" data-trade-start="${blk.start}" data-trade-role="${escapeHtml(pos.role || "")}" title="Record an officer-entered trade for ${escapeHtml(person.name)}">Trade</button>`
      : "";
    const certBlock = certSeatBlock(person, unit, pos.role, date);
    const certFlag = certBlock ? `<span class="seat-cert-flag">${escapeHtml(certBlock)}</span>` : "";
    const tradePay = person._paid
      ? `<span class="seat-block">Trade · paid to ${escapeHtml(employeeById(person._paid)?.name || "another member")}</span>`
      : "";
    // One line per seat. Move stays visible because it is the action officers
    // reach for most; Split, Time off, Trade and Remove live in the ⋯ menu so
    // the names, not a row of identical buttons, are what the eye finds.
    // (Partial-tour time pickers stay inline: they ARE the row's data.)
    const splitBtn = canEditHours && !partial ? timeEditor : "";
    const inlineTimes = partial ? timeEditor : "";
    const removeBtn = isSupervisor
      ? `<button class="seat-menu-item seat-menu-danger" type="button" data-remove-assignment="${person.id}" data-remove-date="${date}" data-remove-unit="${unit.id}" data-remove-start="${blk.start}" data-remove-role="${escapeHtml(pos.role || "")}">Remove from seat</button>`
      : "";
    const menuItems = [splitBtn, trainingBtn, markOff, tradeEditor, removeBtn].filter(Boolean)
      .map((html) => html.replace(/class="button button-secondary button-small /, 'class="seat-menu-item '))
      .join("");
    const menu = menuItems
      ? `<details class="seat-menu"><summary aria-label="More actions for ${escapeHtml(person.name)}" title="More actions">⋯</summary><div class="seat-menu-panel">${menuItems}</div></details>`
      : "";
    control = `<div class="seat-person${inlineTimes.includes("seat-times") ? " has-times" : ""}">
        <span class="seat-who"${isSupervisor && pos.role && state.currentView === "day" && !isAdminUnit(unit)
          ? ` draggable="true" data-drag-seat="${escapeHtml(person.id)}" data-date="${date}" data-unit="${unit.id}" data-start="${blk.start}" data-role="${escapeHtml(pos.role)}" title="Drag to another seat"` : ""}><strong title="${escapeHtml(person.name)}">${escapeHtml(person.name)}</strong> <small class="seat-sub"><span class="seat-sub-text">${escapeHtml(person.title || "—")} · ${person.shift || "?"}</span>${rotationChipHtml(person.id, date)}</small>${hours}${tradePay}${certFlag}</span>
        ${inlineTimes}
        ${isSupervisor ? `<button class="button button-secondary button-small seat-move" data-move-person="${person.id}" data-move-date="${date}" data-move-unit="${unit.id}" data-move-start="${blk.start}" data-move-role="${escapeHtml(pos.role || "")}">Move</button>` : ""}
        ${menu}
      </div>`;
  } else if (isSupervisor) {
    control = `<select class="assignment-select" data-date="${date}" data-unit="${unit.id}" data-seat-role="${escapeHtml(pos.role || "")}">
        <option value="">— choose —</option>${seatDropdownOptions(pos, unit, date)}
      </select>`;
  } else {
    control = `<span class="seat-empty">${required ? "Unfilled" : "—"}</span>`;
  }
  const pay = person ? payCodeBlockHtml(person, unit, date, isSupervisor) : "";
  const extras = pay || radioHtml ? `<div class="seat-extras">${pay}${radioHtml}</div>` : "";
  // Drop target identity for drag / tap-to-move. Only real seats (with a role)
  // on the operations board take part; "Add rider" and extras do not.
  const dropRole = pos.role || pos.dropRole;
  const seatAttrs = dropRole && state.currentView === "day" && !isAdminUnit(unit)
    ? ` data-seat-key="${escapeHtml(boardSeatKey(unit.id, dropRole))}"` : "";
  return `<div class="seat-row ${required ? "" : "seat-optional"}${pay ? " seat-row-pay" : ""}"${seatAttrs}><span class="seat-label">${escapeHtml(label)}</span>${control}${extras}</div>`;
}

function getShiftForDate(date) {
  const diff = diffDays(ROTATION_BASE_DATE, date);
  const index = ((diff % rotationPattern.length) + rotationPattern.length) % rotationPattern.length;
  return rotationPattern[index];
}

function visibleUnits() {
  return state.units.filter((unit) => unit.visible);
}

// Admin and light-duty positions are DELIBERATELY not operations units. They are
// constant, they run a 10-hour Monday-Thursday week, and they follow none of the
// operations rules -- no platoon, no mandatory overtime, no PTO tour limits.
// Mixing them into the daily board and the wall sheet clogs the thing crews
// actually read at shift change, so `visibleUnits` is split at the source and
// everything operational goes through the operations half.
function operationsUnits() {
  return visibleUnits().filter((unit) => unit.scheduleClass !== "admin" && !isSpecialAssignment(unit));
}

function specialAssignmentUnits() {
  return visibleUnits().filter(isSpecialAssignment).sort(byBoardOrder);
}

function adminUnits() {
  return visibleUnits().filter(isAdminUnit).sort(byBoardOrder);
}

// Admin positions run on their own weekdays (Mon-Thu), not on the 48hr rotation.
function adminUnitsForDate(date) {
  const weekday = isoWeekday(date);
  return adminUnits().filter((unit) => {
    const days = Array.isArray(unit.weekdays) ? unit.weekdays : [];
    return days.length === 0 || days.includes(weekday);
  });
}

// An apparatus is a physical truck: it does NOT belong to a platoon. Whichever
// platoon (A/B/C) is on duty that date staffs it. Front-line units therefore run
// EVERY shift day. On-demand units (Brush, Tender, reserve) only run on dates a
// supervisor has explicitly activated them.
function unitRunsOn(unit, date) {
  if (!unit) return false;
  if (!unit.onDemand) return true;
  return Array.isArray(unit.activeDates) && unit.activeDates.includes(date);
}

// Board order: explicit sortOrder first (front-line units are 1..8 in the order
// crews read the board), then name as a stable tiebreak for everything sharing
// the default. Never rely on array order — it comes from the API.
function byBoardOrder(a, b) {
  const ao = Number.isFinite(a.sortOrder) ? a.sortOrder : 100;
  const bo = Number.isFinite(b.sortOrder) ? b.sortOrder : 100;
  if (ao !== bo) return ao - bo;
  return String(a.name || "").localeCompare(String(b.name || ""));
}

// The units in service on a given date (replaces the old `unit.shift === shift`).
function unitsForDate(date) {
  return operationsUnits().filter((unit) => unitRunsOn(unit, date)).sort(byBoardOrder);
}

function specialAssignmentsForDate(date) {
  return specialAssignmentUnits().filter((unit) => unitRunsOn(unit, date));
}

// On-demand units NOT in service on this date. These are hidden from the normal
// schedule (they aren't running), so supervisors need a separate tray to put one
// in service — otherwise there's no way to ever activate them.
function inactiveOnDemandUnits(date) {
  return operationsUnits().filter((unit) => unit.onDemand && !unitRunsOn(unit, date)).sort(byBoardOrder);
}

// Put an on-demand unit in service for a single date.
function activateUnitForDate(unitId, date) {
  const unit = unitById(unitId);
  if (!unit || !unit.onDemand) return;
  if (!Array.isArray(unit.activeDates)) unit.activeDates = [];
  if (unit.activeDates.includes(date)) return;
  unit.activeDates = [...unit.activeDates, date].sort();
  addAudit(`${unit.name} placed in service for ${formatDate(date)}.`, currentUserName());
  // Offer the standing crew. This is the long-term-outage workflow: activating a
  // reserve rig for 21 shifts should not mean building 21 crews by hand.
  const shift = getShiftForDate(date);
  const crew = crewFromTemplate(unitId, date);
  if (crew.length && !getAssignments(date, unitId).length) {
    const names = crew.map((p) => p.name).join(", ");
    if (window.confirm(`Fill ${unit.name} from its ${shift}-shift template?\n\n${names}`)) {
      if (!state.assignments[date]) state.assignments[date] = {};
      state.assignments[date][unitId] = crew;
      addAudit(`${unit.name} staffed from ${shift}-shift template for ${formatDate(date)}.`, currentUserName());
    }
  }
  render();
  persistAppState(`${unit.name} in service`);
  showToast(`${unit.name} is in service for ${formatDate(date)}.`, "success");
}

// #300: taking a truck out of service must not strand its crew. A member left on a
// hidden / out-of-service unit still counts as BOOKED (assignedBlocksForDate counts
// every unit that exists), so they vanish from the board AND cannot be placed on
// another truck until the unit is re-enabled. Releasing removes those assignments
// so the members fall back to the unassigned pool. Only today and later are touched:
// past tours are payroll history and are never rewritten.
function crewOnUnitFrom(unitId, fromDate, toDate) {
  const found = [];
  Object.keys(state.assignments || {}).sort().forEach((day) => {
    if (day < fromDate || (toDate && day > toDate)) return;
    const people = (state.assignments[day]?.[unitId] || []).filter(Boolean);
    if (people.length) found.push({ date: day, people });
  });
  return found;
}

function uniqueNames(found) {
  return [...new Set(found.flatMap((f) => f.people.map((p) => p.name || employeeById(p.id)?.name || p.id)))];
}

// Ask, then release. Returns true when the crew was released. Cancel keeps the crew
// assigned (the old behaviour), so a misclick still cannot destroy a day's staffing.
function offerReleaseCrew(unit, found, scopeText) {
  if (!found.length) return false;
  const names = uniqueNames(found);
  const tours = found.reduce((n, f) => n + f.people.length, 0);
  const release = window.confirm(
    `${unit.name} is going out of service. ${names.length} ${names.length === 1 ? "person is" : "people are"} ` +
    `assigned to it ${scopeText} (${tours} assignment${tours === 1 ? "" : "s"}):\n\n${names.join(", ")}\n\n` +
    `OK = release them to the Displaced / unassigned list at the top of the day so they can be placed on another unit.\n` +
    `Cancel = leave them assigned to ${unit.name}. They still appear in the Displaced list so they can be moved.`
  );
  if (!release) return false;
  found.forEach(({ date, people }) => {
    state.assignments[date][unit.id] = [];
    addAudit(
      `${unit.name} out of service — released to unassigned pool on ${formatDate(date)}: ` +
      `${people.map((p) => p.name || p.id).join(", ")}.`,
      currentUserName(),
    );
  });
  return true;
}

// Take an on-demand unit out of service for a single date. Assignments are left
// intact rather than deleted, so putting it back in service restores the crew —
// and so a misclick can never silently destroy a day's staffing.
function deactivateUnitForDate(unitId, date) {
  const unit = unitById(unitId);
  if (!unit || !unit.onDemand) return;
  const found = crewOnUnitFrom(unitId, date, date);
  if (found.length && !window.confirm(`Take ${unit.name} out of service for ${formatDate(date)}?`)) return;
  const released = offerReleaseCrew(unit, found, `on ${formatDate(date)}`);
  unit.activeDates = (unit.activeDates || []).filter((d) => d !== date);
  addAudit(`${unit.name} taken out of service for ${formatDate(date)}.`, currentUserName());
  render();
  persistAppState(`${unit.name} out of service`);
  showToast(
    `${unit.name} is out of service for ${formatDate(date)}.` +
    `${released ? " Crew released to the unassigned pool." : found.length ? " Crew kept assigned." : ""}`,
    "success",
  );
}

// Who is eligible to ride on a given date = the platoon on duty that date.
// Supervisors may cross-staff (overtime), so they see everyone.
function eligibleEmployeesForDate(date) {
  const onDuty = getShiftForDate(date);
  return state.currentRole === "supervisor"
    ? activeEmployees()
    // The admin platoon is never "on duty" by rotation, so scoping a
    // non-supervisor strictly to the on-duty platoon would hide them from every
    // admin position. They are always in scope; the seat's admin qualification
    // is what actually narrows the list.
    : activeEmployees().filter((e) => e.shift === onDuty || e.shift === PLATOON_ADMIN);
}

function visibleUnitsAll() {
  // Sorted COPY — never sort state.units in place, or the admin list and the
  // board can disagree with what gets persisted.
  return [...state.units].sort(byBoardOrder);
}


// ─── Notification / Audit Helpers ─────────────────────────────────────────────

// Every notification is an OUTBOX ROW, not a log line. Nothing sends yet — the
// mail and SMS transports aren't built — but rows persist server-side as
// "queued", so switching delivery on later is a transport change rather than a
// redesign, and messages written in the meantime are not lost.
function queueNotification({ recipientId = null, channel = "email", subject = "", message, relatedKind = "", relatedId = "" }) {
  const entry = {
    id: `NT-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    recipientId,
    channel,
    subject,
    message,
    status: "queued",
    relatedKind,
    relatedId,
    createdBy: currentUserName(),
    time: formatDateTime(new Date()),
    title: channel === "sms" ? "SMS" : channel === "in_app" ? "In-app" : channel === "teams" ? "Teams" : "Email",
  };
  state.notifications.push(entry);
  if (state.notifications.length > HISTORY_KEEP * 2) {
    state.notifications = state.notifications.slice(-HISTORY_KEEP);
  }
  return entry;
}

// Overtime notices go to email AND Teams. Same recipient, same text: email is
// the member's copy, the Teams chat message is what they see first on the phone,
// and both are kept in the d7fr.org tenant. The server decides whether each can
// be delivered (kill switch, allowlist, TEAMS_WORKFLOW_URL), so a Teams copy with
// nowhere to go is marked skipped there, never lost here.
function queueOvertimeNotice(fields) {
  const email = queueNotification({ ...fields, channel: "email" });
  queueNotification({ ...fields, channel: "teams" });
  return email;
}

// Legacy broadcast helper — no single addressee. Kept so existing call sites
// keep working; prefer queueNotification() when there IS a recipient.
// It has no addressee, so it is an in-app activity note: queuing it as email only
// produced a "skipped" row on every send run.
function createNotification(message, channel, createdBy) {
  return queueNotification({
    channel: "in_app",
    subject: "",
    message,
    relatedKind: "",
    relatedId: "",
  });
}

// AUDIT POLICY — log things that CHANGE THE SCHEDULE or someone's obligations.
// This is the record a chief reads to answer "who moved this crew, and when",
// so signal matters more than completeness.
//
//   LOG:        assignments added/removed, units in/out of service, unit
//               visibility, publishes, trades, overtime awards, roster and
//               credential changes, template pushes.
//   DON'T LOG:  sign-ins (they fired on every silent token refresh — 122 in one
//               day), tab and workspace switches, anything purely about what one
//               person is looking at.
//
// Authentication events belong in an auth log, not the scheduling record.
function addAudit(message, actor) {
  state.auditLog.push(createAuditEntry(message, actor));
  // Trim in memory too, or a long session rebuilds the same problem.
  if (state.auditLog.length > HISTORY_KEEP * 2) {
    state.auditLog = state.auditLog.slice(-HISTORY_KEEP);
  }
}

function createAuditEntry(message, actor) {
  return {
    id: `AU-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    message,
    actor,
    time: formatDateTime(new Date()),
  };
}

function currentUserName() {
  return state.currentUserDisplayName || employeeById(state.currentUserId)?.name || "System";
}

function employeeById(id) {
  const employee = state.employees.find((item) => item.id === id);
  return employee ? normalizeEmployeeRecord(employee) : null;
}

function activeEmployeeById(id) {
  return activeEmployees().find((employee) => employee.id === id);
}

function activeEmployees() {
  return state.employees.map(normalizeEmployeeRecord).filter((employee) => employee.status === "active");
}

function archivedEmployees() {
  return state.employees.map(normalizeEmployeeRecord).filter((employee) => employee.status === "archived");
}

function normalizeEmployeeRecord(employee) {
  if (!employee) return null;
  employee.certs = Array.isArray(employee.certs) ? employee.certs : [];
  employee.rideUp = Array.isArray(employee.rideUp) ? employee.rideUp : [];
  employee.status = employee.status === "archived" ? "archived" : "active";
  return employee;
}

// Never let a missing unit print the word "undefined" into an audit line or a
// notification. Those strings are stored as TEXT at write time, so a lookup that
// misses is baked into the record permanently -- there is no re-render that fixes
// it later. Falls back to the raw id, which at least identifies the truck.
function unitLabel(id) {
  return unitById(id)?.name || id || "unknown unit";
}

function unitById(id) {
  return state.units.find((unit) => unit.id === id);
}

// ─── Date Utilities ───────────────────────────────────────────────────────────

function todayIso() {
  // The department's "shift day" runs 0800 to 0800 (America/Chicago), so this
  // returns the OPERATIONAL shift day, not the raw calendar date:
  //   - computed in Central time, never UTC (UTC made it read as "tomorrow" in
  //     the evening), and
  //   - before 08:00 it rolls back to the previous calendar date, because the
  //     crew that came on the previous morning is still on duty until 0800.
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Chicago",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", hour12: false,
  }).formatToParts(new Date());
  const val = (t) => parts.find((p) => p.type === t).value;
  const centralDate = `${val("year")}-${val("month")}-${val("day")}`;
  const centralHour = parseInt(val("hour"), 10) % 24; // %24 guards a midnight "24"
  if (centralHour >= 8) return centralDate;
  // Before 0800 -> previous shift day. Do the -1 in pure UTC (noon anchor) so
  // it can't be knocked off-by-one by the viewer's own timezone.
  const d = new Date(`${centralDate}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

function addDays(dateString, amount) {
  const date = new Date(`${dateString}T12:00:00`);
  date.setDate(date.getDate() + amount);
  return date.toISOString().slice(0, 10);
}

function diffDays(start, end) {
  const startDate = new Date(`${start}T12:00:00`);
  const endDate = new Date(`${end}T12:00:00`);
  return Math.round((endDate - startDate) / 86400000);
}

function startOfWeek(dateString) {
  const date = new Date(`${dateString}T12:00:00`);
  const day = date.getDay();
  const offset = (day + 6) % 7;
  date.setDate(date.getDate() - offset);
  return date.toISOString().slice(0, 10);
}

function startOfMonth(dateString) {
  return `${dateString.slice(0, 8)}01`;
}

function formatDate(dateString) {
  return new Intl.DateTimeFormat("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(new Date(`${dateString}T12:00:00`));
}

function formatDateTime(date) {
  // Military (24-hour) time format
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

// ─── CSV Parsing & Validation ─────────────────────────────────────────────────

function parseCsv(input) {
  const rows = [];
  let current = "";
  let row = [];
  let inQuotes = false;

  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    const next = input[index + 1];
    if (char === '"') {
      if (inQuotes && next === '"') { current += '"'; index += 1; }
      else { inQuotes = !inQuotes; }
      continue;
    }
    if (char === "," && !inQuotes) { row.push(current.trim()); current = ""; continue; }
    if ((char === "\n" || char === "\r") && !inQuotes) {
      if (char === "\r" && next === "\n") index += 1;
      row.push(current.trim());
      if (row.some((cell) => cell !== "")) rows.push(row);
      row = []; current = "";
      continue;
    }
    current += char;
  }
  if (current || row.length) {
    row.push(current.trim());
    if (row.some((cell) => cell !== "")) rows.push(row);
  }
  if (!rows.length) return [];

  const headers = rows[0].map((header) => normalizeHeader(header));
  return rows.slice(1).map((cells) => {
    const entry = {};
    headers.forEach((header, index) => { entry[header] = cells[index] ?? ""; });
    return entry;
  });
}

function validateEmployeeImport(rows) {
  const errors = [];
  const warnings = [];
  const validRows = [];

  rows.forEach((row, index) => {
    const line = index + 2;
    const certs = splitList(row.certs);
    const status = normalizeImportEmployeeStatus(row.status, row.archived);
    const normalized = {
      id: row.id || `EMP-${String(state.employees.length + validRows.length + 1).padStart(3, "0")}`,
      name: row.name || "",
      shift: (row.shift || "").toUpperCase(),
      title: row.title || "Firefighter",
      certs,
      pin: row.pin || (parseBoolean(row.issupervisor) || certs.includes("officer") ? "9000" : "1111"),
      email: row.email || "",
      isSupervisor: parseBoolean(row.issupervisor),
      status,
    };
    if (!normalized.name) { errors.push({ message: `Row ${line}: missing name.` }); return; }
    if (!ALL_PLATOONS.includes(normalized.shift)) { errors.push({ message: `Row ${line}: shift must be A, B, C, or ADMIN.` }); return; }
    if (!["active", "archived"].includes(normalized.status)) { errors.push({ message: `Row ${line}: status must be active or archived.` }); return; }
    if (!normalized.email) warnings.push({ message: `Row ${line}: no email address.` });
    const invalidCerts = certs.filter((cert) => !employeeRoles.includes(cert));
    if (invalidCerts.length) { errors.push({ message: `Row ${line}: invalid cert values: ${invalidCerts.join(", ")}.` }); return; }
    validRows.push(normalized);
  });

  return { rows, errors, warnings, validRows, stats: { valid: validRows.length } };
}

function validateUnitImport(rows) {
  const errors = [];
  const warnings = [];
  const validRows = [];

  rows.forEach((row, index) => {
    const line = index + 2;
    const requiredCerts = splitList(row.requiredcerts);
    const normalizedType = normalizeUnitType(row.type, row.id || "");
    const normalized = {
      id: row.id || "",
      name: row.name || "",
      type: normalizedType,
      minStaff: Number(row.minstaff),
      requiredCerts,
      // Apparatus have no platoon. Optional "onDemand" column marks a unit that
      // only runs on dates a supervisor activates (Brush, Tender, reserve).
      onDemand: parseBoolean(row.ondemand),
      activeDates: [],
      // Blank/invalid sortOrder falls to 100, which sorts after the front-line
      // units and then alphabetically among the reserves.
      sortOrder: Number.isFinite(Number(row.sortorder)) && row.sortorder !== "" ? Number(row.sortorder) : 100,
      visible: parseBoolean(row.visible),
    };
    if (!normalized.id || !normalized.name) { errors.push({ message: `Row ${line}: missing id or name.` }); return; }
    if (!normalizedType || !unitTypes.includes(normalizedType)) {
      errors.push({
        message: `Row ${line}: invalid type "${row.type || ""}". Must be one of: ${unitTypes.join(", ")} (legacy names like engine, ambulance, supervisor are accepted).`,
      });
      return;
    }
    if (!Number.isFinite(normalized.minStaff) || normalized.minStaff < 1) { errors.push({ message: `Row ${line}: minStaff must be a positive number.` }); return; }
    const invalidCerts = requiredCerts.filter((cert) => !employeeRoles.includes(cert));
    if (invalidCerts.length) { errors.push({ message: `Row ${line}: invalid required certs: ${invalidCerts.join(", ")}.` }); return; }
    validRows.push(normalized);
  });

  return { rows, errors, warnings, validRows, stats: { valid: validRows.length } };
}

function mergeEmployees(rows) {
  rows.forEach((row) => {
    const existingIndex = state.employees.findIndex((employee) => employee.id === row.id);
    const nextEmployee = {
      ...state.employees[existingIndex],
      ...row,
      certs: Array.from(new Set(row.certs.length ? row.certs : ["emt"])),
      isSupervisor: row.isSupervisor || row.certs.includes("officer"),
      status: row.status === "archived" ? "archived" : "active",
    };
    if (existingIndex >= 0) { state.employees[existingIndex] = nextEmployee; }
    else { state.employees.push(nextEmployee); }
  });
}

function mergeUnits(rows) {
  rows.forEach((row) => {
    const existingIndex = state.units.findIndex((unit) => unit.id === row.id);
    if (existingIndex >= 0) { state.units[existingIndex] = { ...state.units[existingIndex], ...row }; }
    else { state.units.push(row); }
  });
}

function splitList(value) {
  return (value || "").split(/[|;]+/).map((item) => item.trim().toLowerCase()).filter(Boolean);
}

function normalizeImportEmployeeStatus(statusValue, archivedValue) {
  const status = String(statusValue || "").trim().toLowerCase();
  if (status === "active" || status === "archived") {
    return status;
  }
  return parseBoolean(archivedValue) ? "archived" : "active";
}

function parseBoolean(value) {
  return ["true", "yes", "1", "y"].includes(String(value || "").toLowerCase());
}

function normalizeHeader(header) {
  return String(header || "").trim().toLowerCase().replace(/[^a-z0-9]/g, "");
}

function downloadCsv(filename, content) {
  const blob = new Blob([content], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function capitalize(value) {
  return String(value).charAt(0).toUpperCase() + String(value).slice(1);
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// ─── Persistence ──────────────────────────────────────────────────────────────

function hasRemotePersistence() {
  const config = window.APP_CONFIG || {};
  // The new Django API takes priority when configured; otherwise fall back to
  // the original Supabase blob. Either one counts as "remote".
  return usesSchedulerApi() || Boolean(config.supabaseUrl && config.supabaseAnonKey);
}

// --- Backend selection -------------------------------------------------------
// When APP_CONFIG.schedulerApiUrl is set, load/save go to the Django REST API
// (/api/scheduler/state/). When it's blank, everything behaves exactly as before
// (Supabase). This lets us cut over one environment at a time with zero risk to
// the live app until the URL is filled in.
function usesSchedulerApi() {
  return Boolean((window.APP_CONFIG || {}).schedulerApiUrl);
}

// A hung GET /state/ used to leave "Loading schedule…" up with no way out.
const STATE_LOAD_TIMEOUT_MS = 45000;

function schedulerStateUrl() {
  return `${window.APP_CONFIG.schedulerApiUrl.replace(/\/$/, "")}/api/scheduler/state/`;
}

// Human label for the status pill so it reads correctly for whichever backend.
function remoteLabel() {
  return usesSchedulerApi() ? "server" : "Supabase";
}

function schedulerApiScopesList() {
  const scopes = (window.APP_CONFIG || {}).schedulerApiScopes;
  return Array.isArray(scopes) ? scopes : [];
}

// Attach a Microsoft token so the Django API can verify the caller.
//
// With sign-in configured, a request is NEVER sent without a token. It used to
// be: when the quiet renewal failed (typically the next morning, once the
// browser's refresh token has aged out and the phone blocks the hidden-iframe
// fallback), every call went out bare, the server refused it, and the board
// showed an empty day with no buttons while saves silently failed. Now the call
// throws an auth-expired error and the page asks the person to sign in again.
//
// Only with no MSAL or no API scope configured (local dev against a DEBUG
// dev-open API) does a request go out without a token, as before.
async function schedulerApiHeaders() {
  const headers = { "Content-Type": "application/json" };
  const scopes = schedulerApiScopesList();
  if (!msalInstance || !scopes.length) return headers;
  const account = msalInstance.getAllAccounts()[0];
  if (account) {
    try {
      const res = await msalInstance.acquireTokenSilent({ scopes, account });
      if (res && res.accessToken) {
        headers.Authorization = `Bearer ${res.accessToken}`;
        return headers;
      }
    } catch (error) {
      console.warn("Scheduler API token renewal failed; the person must sign in again.", error);
    }
  }
  markSchedulerSignInLost();
  throw schedulerAuthError();
}

// ─── Sign-in lost mid-session ────────────────────────────────────────────────
let schedulerAuthLost = false;
let saveWaitingForSignIn = false;

function schedulerAuthError() {
  const error = new Error("Your Microsoft sign-in expired. Sign in again to load or save the schedule.");
  error.status = 401;
  error.authExpired = true;
  return error;
}

function isSchedulerAuthError(error) {
  return Boolean(error && error.authExpired);
}

function markSchedulerSignInLost() {
  if (!schedulerAuthLost) console.warn("Scheduler sign-in lost; asking the person to sign in again.");
  schedulerAuthLost = true;
  setPersistenceStatus("Signed out. Sign in again to load or save the schedule.", "danger");
  if (!state.isAuthenticated) {
    setAuthMessage("Your sign-in expired. Sign in again to load the schedule.");
  }
  renderSignInLostBanner();
}

function clearSchedulerSignInLost() {
  schedulerAuthLost = false;
  renderSignInLostBanner();
}

// A bar across the top with its own button. The popup has to open straight from
// a click: browsers block a popup opened later from a background save.
function renderSignInLostBanner() {
  if (typeof document === "undefined" || !document.body) return;
  const existing = document.getElementById("signin-lost-banner");
  // Signed-out people already see the sign-in screen and its button.
  if (!schedulerAuthLost || !state.isAuthenticated) {
    if (existing) existing.remove();
    return;
  }
  if (existing) return;
  const bar = document.createElement("div");
  bar.id = "signin-lost-banner";
  bar.className = "signin-lost-banner";
  bar.setAttribute("role", "alert");
  bar.innerHTML = `<span>Your Microsoft sign-in expired. Changes are not reaching the server until you sign in again.</span>
    <button type="button" class="button button-primary">Sign in again</button>`;
  bar.querySelector("button").addEventListener("click", recoverSchedulerSignIn);
  document.body.prepend(bar);
}

async function recoverSchedulerSignIn() {
  if (!msalInstance) {
    showToast("Microsoft sign-in is not ready. Try refreshing.", "error");
    return;
  }
  const popupRedirectUri = window.location.origin + "/blank.html";
  const account = msalInstance.getAllAccounts()[0];
  try {
    const apiToken = await msalInstance.acquireTokenPopup({
      scopes: schedulerApiScopesList(), account, redirectUri: popupRedirectUri,
    });
    clearSchedulerSignInLost();
    setPersistenceStatus("Signed in again", "ok");
    if (saveWaitingForSignIn) {
      // The edit that failed is still on this board. Save it now; a 409 here is
      // caught up and merged exactly like any other save.
      saveWaitingForSignIn = false;
      await persistAppState("Saved after signing in again");
    } else if (Number.isInteger(state.stateVersion)) {
      await refreshTargetedSchedulerState();
    } else {
      // Nothing ever loaded (signed out before the first load): do the full sign-in.
      const signedIn = apiToken.account || account;
      const graph = await msalInstance.acquireTokenSilent({ scopes: GRAPH_SCOPES, account: signedIn });
      if (await loadRemoteStateAfterAuth()) await setAuthFromToken(graph.accessToken, signedIn);
    }
    render();
    showToast("Signed in again.", "success");
  } catch (error) {
    if (isSchedulerAuthError(error)) return; // still signed out; the banner stays up
    const cancelled = error?.errorCode === "user_cancelled" || String(error?.message || "").includes("user_cancelled");
    if (!cancelled) console.error("Sign-in recovery failed", error);
    showToast(cancelled ? "Sign-in cancelled. Changes are still not being saved."
      : `Microsoft sign-in failed: ${error?.errorCode || error?.message}`, "error");
  }
}

function remoteBaseUrl() {
  return `${window.APP_CONFIG.supabaseUrl.replace(/\/$/, "")}/rest/v1/scheduler_state`;
}

async function loadRemoteState() {
  if (usesSchedulerApi()) {
    const timeout = typeof AbortSignal !== "undefined" && AbortSignal.timeout
      ? AbortSignal.timeout(STATE_LOAD_TIMEOUT_MS) : undefined;
    let response;
    try {
      response = await fetch(schedulerStateUrl(), { headers: await schedulerApiHeaders(), signal: timeout });
    } catch (error) {
      if (error?.name === "TimeoutError") throw new Error("The server took too long to send the schedule. Try refreshing.");
      throw error;
    }
    if (!response.ok) throw new Error(`API load failed with status ${response.status}`);
    return await response.json(); // already the full state object
  }
  const response = await fetch(`${remoteBaseUrl()}?id=eq.${encodeURIComponent(REMOTE_STATE_ID)}&select=state`, {
    headers: remoteHeaders(),
  });
  if (!response.ok) throw new Error(`Remote load failed with status ${response.status}`);
  const rows = await response.json();
  return rows[0]?.state || null;
}

// Every board edit autosaves, so several changes can happen while the first
// request is still in flight. The server deliberately accepts exactly one
// stateVersion at a time. Keep one request in flight and coalesce later edits
// behind it; the next payload is built only after the accepted version returns.
// A real 409 still stops here for an officer to review -- replaying a whole
// department state object over another officer's change would defeat the guard.
let persistenceLoop = null;
let persistenceGeneration = 0;
let pendingPersistenceReason = "";

// ─── Catch-up after a 409 ─────────────────────────────────────────────────────
// The server only accepts a save built on its current stateVersion. When another
// tab, device or officer saves first, this browser's copy is one version behind
// and every later save would be refused until a refresh. Instead, keep a copy of
// the last state the server accepted (the "base"), and on a 409 fetch the newer
// server copy and reapply only what changed here since the base. Unit-days,
// roster rows and other records this browser did not touch keep the server's
// newer values, so the other officer's work is kept too.
let serverBase = null;
const MERGE_KEYS = ["units", "staffingTemplates", "mandatoryBackfill", "shiftDebts", "employees",
  "trades", "overtimePosts", "notifications", "auditLog", "assignments", "scheduleStatus"];
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const cloneJson = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

function rememberServerBase(payload = serializableState()) {
  serverBase = cloneJson(payload);
}

// Three-way merge of one value: keep the server's unless this browser changed it.
function mergeValue(base, local, server, overlaps, label) {
  if (sameJson(local, base)) return server;
  if (!sameJson(server, base) && !sameJson(server, local)) overlaps.push(label);
  return local;
}

function mergeById(base = [], local = [], server = [], overlaps, label, keyOf = (row) => String(row.id)) {
  const hasIds = (rows) => Array.isArray(rows) && rows.every((row) => row && typeof row === "object" && row.id != null)
    && new Set(rows.map(keyOf)).size === rows.length;
  if (!hasIds(base) || !hasIds(local) || !hasIds(server)) return mergeValue(base, local, server, overlaps, label);
  const byId = (rows) => new Map(rows.map((row) => [keyOf(row), row]));
  const b = byId(base); const l = byId(local); const s = byId(server);
  const out = [];
  const seen = new Set();
  server.forEach((row) => {
    const id = keyOf(row);
    seen.add(id);
    if (b.has(id) && !l.has(id)) {
      // Removed here. Keep it removed unless the server also edited it.
      if (!sameJson(row, b.get(id))) { overlaps.push(label); }
      return;
    }
    out.push(l.has(id) ? mergeValue(b.get(id), l.get(id), row, overlaps, label) : row);
  });
  local.forEach((row) => {
    const id = keyOf(row);
    if (seen.has(id) || b.has(id)) return; // already merged, or deleted on the server
    out.push(row);
  });
  return out;
}

function mergeAssignments(base = {}, local = {}, server = {}, overlaps) {
  const out = cloneJson(server) || {};
  const dates = new Set([...Object.keys(base), ...Object.keys(local)]);
  dates.forEach((date) => {
    const units = new Set([...Object.keys(base[date] || {}), ...Object.keys(local[date] || {})]);
    units.forEach((unitId) => {
      const b = base[date]?.[unitId]; const l = local[date]?.[unitId]; const s = server[date]?.[unitId];
      if (sameJson(l, b)) return;
      const name = unitById(unitId)?.name || unitId;
      if (!out[date]) out[date] = {};
      if (l === undefined) { delete out[date][unitId]; return; }
      // Both sides changed this unit-day: merge person by person (one row per
      // person and block), so two officers editing different seats both stick.
      out[date][unitId] = sameJson(s, b) ? l
        : mergeById(b || [], l, s || [], overlaps, `${name} on ${formatDate(date)}`, (row) => `${row.id}|${row._start ?? 0}`);
    });
  });
  return out;
}

function mergeStates(base, local, server) {
  const overlaps = [];
  const merged = {};
  MERGE_KEYS.forEach((key) => {
    if (key === "assignments") merged.assignments = mergeAssignments(base.assignments, local.assignments, server.assignments, overlaps);
    else if (Array.isArray(local[key]) || Array.isArray(server[key])) merged[key] = mergeById(base[key], local[key], server[key], overlaps, key);
    else merged[key] = mergeValue(base[key], local[key], server[key], overlaps, key);
  });
  return { merged, overlaps };
}

// Fetch the newer server copy and lay this browser's edits on top of it.
// Returns the overlap list, or null when catching up is not possible.
async function catchUpWithServer() {
  if (!serverBase) return null;
  const local = cloneJson(serializableState());
  const remote = await loadRemoteState();
  if (!remote || !Number.isInteger(remote.stateVersion)) return null;
  // applyPersistedState normalises the server copy the same way the local copy
  // was normalised, but it also resets view fields; put those back afterwards.
  const keepUi = {
    currentView: state.currentView, currentDate: state.currentDate, activeSurface: state.activeSurface,
    activeAdminTab: state.activeAdminTab, selectedEmployeeId: state.selectedEmployeeId,
    employeeDraft: state.employeeDraft, employeeFilter: state.employeeFilter,
  };
  applyPersistedState(remote);
  const server = cloneJson(serializableState());
  const { merged, overlaps } = mergeStates(serverBase, local, server);
  MERGE_KEYS.forEach((key) => { state[key] = merged[key]; });
  Object.assign(state, keepUi);
  rememberServerBase(server);
  saveLocalState();
  render();
  return overlaps;
}

async function persistAppState(reason) {
  if (state.currentRole === "supervisor") reconcileAwardedPosts();
  // Browser storage is a recovery copy, not a substitute for Railway. Retain
  // it so a real conflict is reviewable without silently reposting it over
  // another officer's accepted work.
  saveLocalState();
  pendingPersistenceReason = reason || pendingPersistenceReason;
  persistenceGeneration += 1;

  if (persistenceLoop) return persistenceLoop;

  persistenceLoop = (async () => {
    state.persistence.isSaving = true;
    renderSaveIndicator();
    let catchUps = 0;
    let overlapNote = "";

    for (;;) {
      // Snapshot at the same time as the generation number. An edit that lands
      // while this request is in flight gets a fresh stateVersion and payload
      // on the next loop, rather than racing this one with the old token.
      const saveGeneration = persistenceGeneration;
      const saveReason = pendingPersistenceReason;
      pendingPersistenceReason = "";
      const savePayload = serializableState();

      try {
        if (hasRemotePersistence()) {
          await saveRemoteState(savePayload);
          rememberServerBase(savePayload);
          state.persistence.backend = usesSchedulerApi() ? "api" : "supabase";
          state.persistence.lastSavedAt = new Date().toISOString();
          setPersistenceStatus(overlapNote
            || `Saved to ${remoteLabel()}${saveReason ? ` • ${saveReason}` : ""}`, overlapNote ? "warning" : "ok");
        } else {
          state.persistence.backend = "local-storage";
          state.persistence.lastSavedAt = null;
          setPersistenceStatus(`Saved in browser${saveReason ? ` • ${saveReason}` : ""}`, "warning");
        }
      } catch (error) {
        // A 409 means another tab, device or officer saved first. Catch up with
        // the server copy, keep this browser's edits on top, and save again.
        if (usesSchedulerApi() && error?.status === 409 && catchUps < 3) {
          catchUps += 1;
          let overlaps = null;
          try { overlaps = await catchUpWithServer(); } catch (catchUpError) { console.error("Catch-up failed", catchUpError); }
          if (overlaps) {
            const unique = [...new Set(overlaps)];
            if (unique.length) {
              const shown = unique.slice(0, 3).join(", ");
              overlapNote = `Saved. ${shown}${unique.length > 3 ? ` and ${unique.length - 3} more` : ""} was also changed in another window; both sets of changes were combined, and yours won where they touched the same seat.`;
              showToast(overlapNote, "warning");
            }
            pendingPersistenceReason = saveReason;
            persistenceGeneration += 1;
            continue;
          }
        }
        if (isSchedulerAuthError(error)) {
          // Not a conflict and not the server: the edit is fine, it just has no
          // token. Keep it on the board and save it once they sign in again.
          saveWaitingForSignIn = true;
          state.persistence.lastSavedAt = null;
          state.persistence.backend = "api-fallback";
          pendingPersistenceReason = "";
          setPersistenceStatus("Not saved: your sign-in expired. Sign in again to save.", "danger");
          break;
        }
        console.error("Persist failed", error);
        // A 409 we could not catch up from might be another officer's accepted
        // work. Never blindly repost over it, and never leave an old "Saved" time visible.
        state.persistence.lastSavedAt = null;
        pendingPersistenceReason = "";
        if (usesSchedulerApi() && error?.status === 409) {
          state.persistence.backend = "api-conflict";
          setPersistenceStatus(
            "The schedule changed on the server. Refresh to review it; your newest change is only in this browser.",
            "danger",
          );
        } else {
          state.persistence.backend = hasRemotePersistence()
            ? (usesSchedulerApi() ? "api-fallback" : "supabase-fallback")
            : "local-storage";
          const refused = error?.code === "certification_expired";
          if (refused) {
            showToast(error.message, "error");
            render();
          }
          setPersistenceStatus(error?.message || "Saved in browser fallback only", refused ? "danger" : "warning");
        }
        break;
      }

      if (persistenceGeneration === saveGeneration) break;
    }
  })().finally(() => {
    state.persistence.isSaving = false;
    persistenceLoop = null;
    renderPersistenceStatus();
    renderSaveIndicator();
  });

  return persistenceLoop;
}

async function saveRemoteState(payload = serializableState()) {
  if (usesSchedulerApi()) {
    const response = await fetch(schedulerStateUrl(), {
      method: "PUT",
      headers: await schedulerApiHeaders(),
      body: JSON.stringify(payload),
    });
    const responsePayload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(responsePayload.detail || `API save failed with status ${response.status}`);
      error.status = response.status;
      error.code = responsePayload.code;
      setCertificationLimits(responsePayload.certificationLimits);
      throw error;
    }
    if (Number.isInteger(responsePayload.stateVersion)) state.stateVersion = responsePayload.stateVersion;
    return responsePayload;
  }
  const response = await fetch(remoteBaseUrl(), {
    method: "POST",
    headers: {
      ...remoteHeaders(),
      "Content-Type": "application/json",
      Prefer: "resolution=merge-duplicates,return=minimal",
    },
    body: JSON.stringify({ id: REMOTE_STATE_ID, state: payload }),
  });
  if (!response.ok) {
    const error = new Error(`Remote save failed with status ${response.status}`);
    error.status = response.status;
    throw error;
  }
}

function remoteHeaders() {
  return {
    apikey: window.APP_CONFIG.supabaseAnonKey,
    Authorization: `Bearer ${window.APP_CONFIG.supabaseAnonKey}`,
  };
}

function saveLocalState() {
  // Best-effort only. A quota error here previously threw out of persistAppState
  // AND out of its catch block (which called this again), so one oversized state
  // took down the entire save path instead of just the local backup.
  try {
    window.localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(serializableState()));
  } catch (error) {
    console.warn("Local backup skipped (state too large for browser storage)", error);
    try { window.localStorage.removeItem(LOCAL_STORAGE_KEY); } catch (_) { /* nothing more to do */ }
  }
}

function loadLocalState() {
  const raw = window.localStorage.getItem(LOCAL_STORAGE_KEY);
  if (!raw) return null;
  try { return JSON.parse(raw); }
  catch (error) { console.error("Local state parse failed", error); return null; }
}

function serializableState() {
  return {
    units: state.units,
    staffingTemplates: state.staffingTemplates,
    mandatoryBackfill: state.mandatoryBackfill,
    shiftDebts: state.shiftDebts,
    employees: state.employees,
    trades: state.trades,
    overtimePosts: state.overtimePosts,
    // CAPPED. These two are append-only and grow forever: every seat change,
    // toggle and publish adds a row. Uncapped they reached 18 MB, which blew
    // both the localStorage quota AND the request size — so NOTHING could save,
    // by any route, and the browser reported it as a CORS error.
    // The server keeps full history (audit entries are never pruned there); the
    // SPA only needs a recent window to display.
    notifications: (state.notifications || []).slice(-HISTORY_KEEP),
    auditLog: (state.auditLog || []).slice(-HISTORY_KEEP),
    assignments: state.assignments,
    stateVersion: state.stateVersion,
    scheduleStatus: state.scheduleStatus,
    employeeFilter: state.employeeFilter,
    activeSurface: state.activeSurface,
    activeAdminTab: state.activeAdminTab,
  };
}

function applyPersistedState(data) {
  // Migrate old AA/BB/CC shift names to A/B/C
  migrateShiftNames(data);
  // Migrate legacy title values to current D7FR title set
  migrateEmployeeTitles(data);
  // Drop the fixed per-unit platoon; trucks run daily and are staffed by the
  // platoon on duty. See unitRunsOn()/unitsForDate().
  migrateUnitShiftModel(data);

  if (Array.isArray(data.units)) {
    migratePersistedUnitTypes(data.units);
    state.units = data.units;
  } else {
    state.units = defaultUnits();
  }
  state.staffingTemplates = Array.isArray(data.staffingTemplates) ? data.staffingTemplates : [];
  state.studentRiderFlags = Array.isArray(data.studentRiderFlags) ? data.studentRiderFlags : [];
  state.mandatoryBackfill = Array.isArray(data.mandatoryBackfill) ? data.mandatoryBackfill : [];
  if (data.schedulerFeatures && typeof data.schedulerFeatures === "object") {
    state.schedulerFeatures = { ...state.schedulerFeatures, ...data.schedulerFeatures };
  }
  setCertificationLimits(data.certificationLimits);
  state.shiftDebts = Array.isArray(data.shiftDebts) ? data.shiftDebts : [];
  state.employees = Array.isArray(data.employees) ? data.employees : [];
  state.trades = Array.isArray(data.trades) ? data.trades : [];
  state.overtimePosts = Array.isArray(data.overtimePosts) ? data.overtimePosts : [];
  state.notifications = Array.isArray(data.notifications) ? data.notifications : [];
  state.auditLog = Array.isArray(data.auditLog) ? data.auditLog : [];
  state.assignments = data.assignments && typeof data.assignments === "object" ? data.assignments : {};
  state.stateVersion = Number.isInteger(data.stateVersion) ? data.stateVersion : null;
  // Pay codes are REFERENCE data: the Django API sends them down with the state,
  // and serializableState() deliberately never sends them back. Only overwrite
  // when the payload actually carries them -- a localStorage restore has no
  // payCodes key, and blanking the list there would silently kill the picker.
  if (Array.isArray(data.payCodes)) state.payCodes = data.payCodes;
  if (Array.isArray(data.radioOptions)) state.radioOptions = data.radioOptions;
  if (Array.isArray(data.seatRadioAssignments)) state.seatRadioAssignments = data.seatRadioAssignments;
  state.scheduleStatus = data.scheduleStatus || "draft";
  state.employeeFilter = {
    search: data.employeeFilter?.search || "",
    shift: data.employeeFilter?.shift || "all",
    status: data.employeeFilter?.status || "active",
    sort: data.employeeFilter?.sort || "name",
  };
  state.activeSurface = data.activeSurface || "schedule";
  state.currentView = "day";   // never restored: every load starts on the Day view
  const adminTabMap = { "emp-import": "imports", "unit-import": "imports", "units-mgmt": "units" };
  state.activeAdminTab = adminTabMap[data.activeAdminTab] || data.activeAdminTab || "employees";
  state.selectedEmployeeId = null;
  state.employeeDraft = null;
  seedAssignments(true);
}

// The pre-seat data model did not record a position. On the first officer
// session after this rollout, preserve the seat the board is displaying now;
// subsequent renders use that stored decision rather than re-running the
// greedy matcher. This is intentionally an officer-only, one-time baseline.
function baselineDisplayedSeatRoles() {
  let recorded = 0;
  Object.entries(state.assignments || {}).forEach(([date, byUnit]) => {
    Object.entries(byUnit || {}).forEach(([unitId, people]) => {
      const unit = unitById(unitId);
      if (!unit || !positionsForUnit(unit)) return;
      const { seats } = assignPeopleToSeats(unit.type, people || [], unit, date);
      seats.forEach((seat) => {
        seat.people.forEach((placed) => {
          const row = (people || []).find((candidate) => candidate.id === placed.id
            && blockOf(candidate, unitTourMinutes(unit)).start === blockOf(placed, unitTourMinutes(unit)).start);
          if (row && !row._seat) {
            row._seat = seat.pos.role;
            recorded += 1;
          }
        });
      });
      // A rider beyond the configured seat capacity is a deliberate extra, not
      // an unclaimed candidate for a higher-qualified seat on the next render.
      const placedIds = new Set(seats.flatMap((seat) => seat.people).map((row) =>
        `${row.id}|${blockOf(row, unitTourMinutes(unit)).start}`));
      (people || []).filter((row) => !isAbsent(row) && !row._seat
        && !placedIds.has(`${row.id}|${blockOf(row, unitTourMinutes(unit)).start}`))
        .forEach((row) => {
          row._seat = "Extra";
          recorded += 1;
        });
    });
  });
  return recorded;
}

// Migrate legacy title values to current D7FR title strings
function migrateEmployeeTitles(data) {
  const map = {
    Firefighter: "FF/EMT",
    FAO: "Engineer",
    Paramedic: "FF/EMTP",
    "Batt Chief": "Batt. Chief",
    "Battalion Chief": "Batt. Chief",
    "Division Chief": "Div. Chief",
    Officer: "Lieutenant",
  };
  if (Array.isArray(data.employees)) {
    data.employees.forEach((e) => {
      if (e.title && map[e.title]) e.title = map[e.title];
      // Also derive isSupervisor from title so it stays in sync after migration
      if (e.title) {
        e.isSupervisor = e.isSupervisor || SUPERVISOR_TITLES.some((t) => t.toLowerCase() === e.title.toLowerCase());
      }
    });
  }
}

// Backward-compatible migration from AA/BB/CC → A/B/C
function migrateShiftNames(data) {
  const shiftMap = { AA: "A", BB: "B", CC: "C" };
  if (Array.isArray(data.employees)) {
    data.employees.forEach((e) => {
      if (shiftMap[e.shift]) e.shift = shiftMap[e.shift];
      e.status = e.status === "archived" ? "archived" : "active";
    });
  }
  if (Array.isArray(data.units)) {
    data.units.forEach((u) => { if (shiftMap[u.shift]) u.shift = shiftMap[u.shift]; });
  }
}

// Units used to carry a FIXED platoon (E116=B, E115=C…), which meant a truck
// only appeared on 1 day in 3. Real apparatus run every shift day and are
// staffed by whichever platoon is on duty. This drops that field and gives every
// unit an explicit run rule instead.
function migrateUnitShiftModel(data) {
  if (!Array.isArray(data.units)) return;
  data.units.forEach((u) => {
    if (typeof u.onDemand !== "boolean") u.onDemand = false;
    if (!Array.isArray(u.activeDates)) u.activeDates = [];
    if (!Number.isFinite(u.sortOrder)) u.sortOrder = 100;
    delete u.shift;
  });
}

function setPersistenceStatus(message, level) {
  state.persistence.status = message;
  state.persistence.level = level;
}


// ─── Printable shift sheet ───────────────────────────────────────────────────
// The print button used to be `window.print()` against the live board, which
// prints a staffing TOOL. What a shift needs is a DOCUMENT: a 48-hour window on
// one page, the units you actually care about, and the pay code and note against
// each person. Different job, so it gets its own DOM rather than more print CSS.

const PRINT_STATE = { start: null, days: 2, units: null, notes: {} };

function printableUnits() {
  // The printed sheet goes on the wall at shift change. Admin positions are
  // constant and belong nowhere near it.
  return operationsUnits().slice().sort(byBoardOrder);
}

function printSheetDates() {
  const start = PRINT_STATE.start || state.currentDate || todayIso();
  return Array.from({ length: PRINT_STATE.days }, (_, i) => addDays(start, i));
}

function payCodeFor(person) {
  const code = person?._pay;
  if (!code) return null;
  const def = (state.payCodes || []).find((p) => p.code === code) || { code };
  const forWho = person._payFor ? resolvePerson({ id: person._payFor }) : null;
  return {
    code,
    note: person._payNote || "",
    forName: forWho?.name || "",
    description: def.description || "",
  };
}

function printSeatRows(unit, date) {
  // resolvePerson() swaps the stored assignment for the live ROSTER record, which
  // is correct for name/title/certs and WRONG for pay codes: the code lives on the
  // stored assignment (_pay/_payNote/_payFor), and mapping straight through
  // resolvePerson silently dropped it. The sheet printed an empty code column no
  // matter what the board showed -- nothing to do with draft vs published.
  const people = getAssignments(date, unit.id)
    .map((stored) => {
      const live = resolvePerson(stored);
      if (!live) return null;
      // These are assignment-block facts, not employee facts.  Preserve the
      // entire scheduling context used by the print renderer: otherwise a
      // live-roster refresh can make a stored position re-run the legacy
      // greedy matcher, turn time off into work, or hide trade attribution.
      return {
        ...live,
        _seat: stored._seat,
        _start: stored._start,
        _end: stored._end,
        _off: stored._off,
        _offNote: stored._offNote,
        _noFill: stored._noFill,
        _paid: stored._paid,
        _pay: stored._pay,
        _payNote: stored._payNote,
        _payFor: stored._payFor,
      };
    })
    .filter(Boolean);
  const { seats, extra } = assignPeopleToSeats(unit.type, people, unit, date);
  // assignPeopleToSeats returns { pos, person } -- the seat definition is nested
  // under `pos`. Reading seat.label/seat.role/seat.required off the wrapper gave
  // undefined for every row: the label printed as "undefined" and, because
  // `undefined !== false`, every optional rider seat printed as required.
  // One printed row per block holder, so a split tour prints as the two names
  // and hours it actually is rather than only whoever happened to be first.
  const rows = [];
  seats.forEach((seat) => {
    const label = seat.pos.label || seat.pos.role || "Seat";
    const required = seatIsRequired(seat.pos);
    if (!seat.people.length) {
      rows.push({ label, person: null, required, radio: radioForSeat(date, unit.id, seat.pos.role) });
      return;
    }
    seat.people.forEach((person, i) => {
      rows.push({
        label: i === 0 ? label : `${label} (cont.)`,
        person, required, hours: blockLabel(person, unit), radio: radioForSeat(date, unit.id, seat.pos.role),
      });
    });
    // An optional seat worked for part of the tour prints as the block it is;
    // its unworked hours are not an opening and must not print as OPEN.
    if (!seat.covered && required) {
      seat.gaps.forEach((gap) => {
        rows.push({ label: `${label} — OPEN ${windowLabel(gap, unit)}`, person: null, required, radio: radioForSeat(date, unit.id, seat.pos.role) });
      });
    }
  });
  extra.forEach((person) => rows.push({ label: "Rider", person, required: false, radio: "" }));
  return rows;
}

// #302: print groups. Colour is a convenience, never the only signal -- every
// group has a heading word and a distinct border STYLE (solid / double / dashed /
// dotted) so a black-and-white photocopy still separates them.
const PRINT_CATEGORY_LABELS = { command: "Command", suppression: "Suppression", medical: "Medical", special: "Special / Other" };
const PRINT_CATEGORY_ORDER = ["command", "suppression", "medical", "special"];

function printCategoryOf(unit) {
  const c = unit.printCategory || unit.printCategoryEffective || "";
  return PRINT_CATEGORY_LABELS[c] ? c : "special";
}

function printStationOf(unit) {
  const explicit = String(unit.station || unit.stationEffective || "").trim();
  if (explicit) return explicit;
  const digits = String(unit.id || unit.name || "").match(/(\d{3})/);
  return digits ? digits[1] : "";
}

// #308: per-date notes. Loaded into PRINT_STATE.notes when the sheet is built;
// edited in the print dialog, saved through /shift-notes/ (officers only).
function shiftNotesApiUrl(query = "") {
  return `${window.APP_CONFIG.schedulerApiUrl.replace(/\/$/, "")}/api/scheduler/shift-notes/${query}`;
}

async function loadShiftNotes(dates) {
  PRINT_STATE.notes = {};
  if (!dates.length || !state.isAuthenticated) return;
  try {
    const q = `?start=${dates[0]}&end=${dates[dates.length - 1]}`;
    const response = await fetch(shiftNotesApiUrl(q), { headers: await schedulerApiHeaders() });
    const data = await response.json().catch(() => ({}));
    if (response.ok && data.notes) PRINT_STATE.notes = data.notes;
  } catch (err) { /* notes are optional on the sheet; print without them */ }
}

async function saveShiftNote(date, text) {
  const response = await fetch(shiftNotesApiUrl(), {
    method: "PUT", headers: await schedulerApiHeaders(),
    body: JSON.stringify({ date, text }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.detail || "Could not save the note.");
  if (text.trim()) PRINT_STATE.notes[date] = { text: text.trim() };
  else delete PRINT_STATE.notes[date];
}

function printOffList(date) {
  const entries = [];
  [...unitsForDate(date)].forEach((unit) => {
    const { off } = assignPeopleToSeats(unit.type, getAssignments(date, unit.id), unit, date);
    (off || []).forEach((person) => entries.push({ person, unit }));
  });
  entries.sort((a, b) => (a.person.name || "").localeCompare(b.person.name || ""));
  return entries;
}

function printUnitCard(unit, date) {
  const rows = printSeatRows(unit, date).map((row) => {
    const pay = row.person ? payCodeFor(row.person) : null;
    // An unfilled REQUIRED seat is the thing an officer is scanning for, so it
    // gets the ink. Optional rider seats left empty are not news.
    // The hours print next to the name only on a split seat -- a whole-tour
    // row keeps the clean single-name look the wall sheet has always had.
    const name = row.person
      ? escapeHtml(row.person.name) + (row.hours ? ` <span class="print-hours">${row.hours}</span>` : "")
      : (row.required ? '<span class="print-open">OPEN</span>' : "—");
    const codeCell = pay
      ? `<span class="print-code">${pay.code}</span>` +
        (pay.forName ? ` for ${escapeHtml(pay.forName)}` : "") +
        (pay.note ? `<span class="print-note"> — ${escapeHtml(pay.note)}</span>` : "")
      : "";
    return `<tr><th>${row.label}</th><td>${name}</td><td>${row.radio ? `<span class="print-radio">Radio: ${escapeHtml(row.radio)}</span>` : ""}</td><td>${codeCell}</td></tr>`;
  }).join("");
  return `
    <section class="print-unit">
      <h3><span class="print-unit-name print-cat-${printCategoryOf(unit)}">${escapeHtml(unit.name)}</span> <span class="print-cat-tag">${PRINT_CATEGORY_LABELS[printCategoryOf(unit)]}</span></h3>
      <table><thead><tr><th>Seat</th><th>Employee</th><th>Assigned radio</th><th>Time / pay code</th></tr></thead><tbody>${rows}</tbody></table>
    </section>`;
}

function renderPrintSheet() {
  const host = dom["print-sheet"];
  if (!host) return;
  const dates = printSheetDates();
  const units = printableUnits().filter(
    (u) => !PRINT_STATE.units || PRINT_STATE.units.has(u.id));
  const notes = PRINT_STATE.notes || {};

  const header = `
    <div class="print-head">
      <h1>D7FR Shift Schedule</h1>
      <p>${dates.map((d) => `${formatDate(d)} (${getShiftForDate(d) || "—"} shift)`).join("  ·  ")}</p>
      <p class="print-meta">Printed ${formatDateTime(new Date())}${
        state.scheduleStatus === "draft" ? " — DRAFT, not saved" : ""}</p>
    </div>
    <div class="print-legend" aria-label="Group key">
      ${PRINT_CATEGORY_ORDER.map((c) => `<span class="print-key print-cat-${c}">${PRINT_CATEGORY_LABELS[c]}</span>`).join("")}
    </div>`;

  const body = dates.map((date) => {
    const running = units.filter((u) => unitRunsOn(u, date));
    if (!running.length) return "";
    // Station first (numerically, no-station last), then group, then board order.
    const stations = [...new Set(running.map(printStationOf))]
      .sort((a, b) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b, undefined, { numeric: true })));
    const stationBlocks = stations.map((station) => {
      const inStation = running.filter((u) => printStationOf(u) === station)
        .sort((a, b) => PRINT_CATEGORY_ORDER.indexOf(printCategoryOf(a)) - PRINT_CATEGORY_ORDER.indexOf(printCategoryOf(b))
          || byBoardOrder(a, b));
      return `<div class="print-station">
          <h3 class="print-station-head">${station ? `Station ${escapeHtml(station)}` : "Other / no station"}</h3>
          <div class="print-grid">${inStation.map((u) => printUnitCard(u, date)).join("")}</div>
        </div>`;
    }).join("");
    const noteText = (notes[date]?.text || "").trim();
    const noteBlock = noteText
      ? `<div class="print-notes"><strong>Notes</strong><div>${escapeHtml(noteText).replace(/\n/g, "<br>")}</div></div>` : "";
    const off = printOffList(date);
    const offBlock = off.length
      ? `<div class="print-off"><strong>Off this tour</strong><ul>${off.map(({ person, unit }) =>
          `<li>${escapeHtml(person.name)} — ${escapeHtml(absenceLabel(person._off))}${
            person._offNote ? ` (${escapeHtml(person._offNote)})` : ""} <span class="print-note">· ${escapeHtml(unit.name)}</span></li>`).join("")}</ul></div>` : "";
    return `<div class="print-day"><h2>${formatDate(date)} · ${getShiftForDate(date) || "—"} shift</h2>
              ${noteBlock}${stationBlocks}${offBlock}</div>`;
  }).join("");

  host.innerHTML = header + (body || "<p>No apparatus in service for these dates.</p>");
}

function openPrintOptions() {
  const host = dom["print-options"];
  if (!host) { window.print(); return; }
  PRINT_STATE.start = PRINT_STATE.start || state.currentDate || todayIso();
  const units = printableUnits();
  host.querySelector("[data-print-start]").value = PRINT_STATE.start;
  host.querySelector("[data-print-days]").value = String(PRINT_STATE.days);
  renderPrintNotesEditor(host);
  host.querySelector("[data-print-units]").innerHTML = units.map((u) => `
    <label class="print-unit-pick">
      <input type="checkbox" value="${u.id}"
        ${!PRINT_STATE.units || PRINT_STATE.units.has(u.id) ? "checked" : ""}> ${u.name}
    </label>`).join("");
  host.hidden = false;
}

// #308: one textarea per printed date. Officers edit; everyone else sees the
// text read-only. Saved on blur so a note typed and then "Print" is not lost.
async function renderPrintNotesEditor(host) {
  const box = host.querySelector("[data-print-notes]");
  if (!box) return;
  const dates = printSheetDates();
  await loadShiftNotes(dates);
  const canEdit = state.currentRole === "supervisor";
  box.innerHTML = dates.map((d) => `
    <label class="print-note-edit">${formatDate(d)} notes
      <textarea rows="2" maxlength="4000" data-print-note="${d}" ${canEdit ? "" : "readonly"}
        placeholder="${canEdit ? "PR events, meetings, classes…" : ""}">${escapeHtml(PRINT_STATE.notes[d]?.text || "")}</textarea>
    </label>`).join("");
  box.querySelectorAll("[data-print-note]").forEach((area) => {
    area.addEventListener("change", async () => {
      try { await saveShiftNote(area.dataset.printNote, area.value); }
      catch (err) { window.alert(err.message); }
    });
  });
}

function closePrintOptions() {
  if (dom["print-options"]) dom["print-options"].hidden = true;
}

function attachPrintEvents() {
  const host = dom["print-options"];
  if (!host) return;
  host.querySelector("[data-print-cancel]").addEventListener("click", closePrintOptions);
  // Notes are per printed date, so changing the window re-seats the editors.
  ["[data-print-start]", "[data-print-days]"].forEach((sel) => {
    host.querySelector(sel).addEventListener("change", () => {
      PRINT_STATE.start = host.querySelector("[data-print-start]").value || PRINT_STATE.start;
      PRINT_STATE.days = Number(host.querySelector("[data-print-days]").value) || PRINT_STATE.days;
      renderPrintNotesEditor(host);
    });
  });
  host.querySelector("[data-print-all]").addEventListener("click", () => {
    host.querySelectorAll("[data-print-units] input").forEach((i) => { i.checked = true; });
  });
  host.querySelector("[data-print-none]").addEventListener("click", () => {
    host.querySelectorAll("[data-print-units] input").forEach((i) => { i.checked = false; });
  });
  host.querySelector("[data-print-go]").addEventListener("click", async () => {
    PRINT_STATE.start = host.querySelector("[data-print-start]").value || todayIso();
    PRINT_STATE.days = Number(host.querySelector("[data-print-days]").value) || 2;
    const picked = [...host.querySelectorAll("[data-print-units] input:checked")]
      .map((i) => i.value);
    // No selection means every unit, not an empty page.
    PRINT_STATE.units = picked.length ? new Set(picked) : null;
    // Flush any note still focused, then refresh from the server so the sheet
    // prints what is actually saved.
    for (const area of host.querySelectorAll("[data-print-note]")) {
      if (!area.readOnly) { try { await saveShiftNote(area.dataset.printNote, area.value); } catch (err) { window.alert(err.message); return; } }
    }
    await loadShiftNotes(printSheetDates());
    renderPrintSheet();
    closePrintOptions();
    window.print();
  });
}


function addEmployeeFormHtml() {
  return `<form class="dialog-body">
    <h3 id="add-employee-heading">Add employee</h3>
    ${["name", "email", "badge", "title"].map((field) => `<label>${capitalize(field)}
      <input name="${field}" type="${field === "email" ? "email" : "text"}"
        maxlength="${field === "name" ? 200 : field === "email" ? 254 : field === "badge" ? 43 : 100}"
        ${["name", "email"].includes(field) ? "required" : ""}></label>`).join("")}
    <p class="helper-text">Use a d7fr.org email. Leave badge blank to assign the next available roster ID.</p>
    <label>Shift <select name="shift"><option value="">Unassigned</option>
      ${ALL_PLATOONS.map((shift) => `<option value="${shift}">${shift}</option>`).join("")}</select></label>
    <fieldset><legend>Credentials</legend><div class="checkbox-grid">
      ${employeeRoles.map((cap) => `<label class="check-tile"><input type="checkbox" name="certs" value="${cap}">
        ${CAPABILITY_LABELS[cap] || capitalize(cap)}</label>`).join("")}</div></fieldset>
    <fieldset><legend>Ride-up (acting) qualifications</legend><div class="checkbox-grid">
      ${RIDE_UP_CAPABILITIES.map((cap) => `<label class="check-tile"><input type="checkbox" name="rideUp" value="${cap}">
        Acting ${CAPABILITY_LABELS[cap] || capitalize(cap)}</label>`).join("")}</div></fieldset>
    <label><input type="checkbox" name="isSupervisor"> Supervisor access</label>
    <p class="helper-text" role="alert" data-add-error></p>
    <div class="template-controls"><button type="button" class="button button-secondary" data-add-cancel>Cancel</button>
      <button type="submit" class="button button-primary">Add employee</button></div>
  </form>`;
}

async function addEmployeeTargeted(payload) {
  const reply = await fetch(`${window.APP_CONFIG.schedulerApiUrl.replace(/\/$/, "")}/api/scheduler/employees/add/`, {
    method: "POST", headers: await schedulerApiHeaders(), body: JSON.stringify(payload),
  });
  const data = await reply.json();
  if (!reply.ok) throw new Error(Object.values(data).flat().join(" ") || "Could not add employee.");
  state.employees.push(data.employee);
  state.stateVersion = data.stateVersion;
  // Keep the merge baseline aware of this server-owned addition.
  if (serverBase?.employees) serverBase.employees.push(cloneJson(data.employee));
  render();
  return data.employee;
}

function openAddEmployeeDialog() {
  if (state.currentRole !== "supervisor" || !usesSchedulerApi()) {
    showToast("Supervisor sign-in and the scheduler server are required.", "error");
    return;
  }
  document.getElementById("add-employee-dialog")?.remove();
  const dlg = document.createElement("dialog");
  dlg.id = "add-employee-dialog";
  dlg.className = "app-dialog";
  dlg.setAttribute("aria-labelledby", "add-employee-heading");
  dlg.innerHTML = addEmployeeFormHtml();
  document.body.appendChild(dlg);
  const form = dlg.querySelector("form");
  form.querySelector("[data-add-cancel]").onclick = () => dlg.close();
  let busy = false;
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy) return;
    busy = true;
    const button = form.querySelector('[type="submit"]');
    button.disabled = true;
    const fields = new FormData(form);
    const payload = Object.fromEntries(["name", "email", "badge", "title", "shift"].map((key) => [key, fields.get(key).trim()]));
    payload.certs = fields.getAll("certs");
    payload.rideUp = fields.getAll("rideUp");
    payload.isSupervisor = fields.has("isSupervisor");
    try {
      await addEmployeeTargeted(payload);
      dlg.close();
      showToast("Employee added.", "success");
    } catch (error) {
      form.querySelector("[data-add-error]").textContent = `${error.message} If the connection dropped, refresh the directory before retrying.`;
    } finally {
      busy = false;
      button.disabled = false;
    }
  });
  dlg.addEventListener("close", () => dlg.remove());
  dlg.showModal();
}
