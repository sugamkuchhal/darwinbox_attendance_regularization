// Approves pending Leave, Time Correction, Optional Holiday and Work From Home tasks in the Darwinbox Task Box.
// Assumes the browser is already logged in (login() has been called).

const { DARWINBOX_URL } = require("./config");
const { sleep } = require("./utils");
const { takeStepScreenshot } = require("./reporting");
const { logPageState } = require("./trace");

const LEAVE_REQUESTS_TABLE      = "table#core_taskbox_tasks";
// One slow script on the page can hold up "domcontentloaded" for 30s+ although
// the page is usable. Continue once it is received, then wait for the table.
const PAGE_LOAD                 = { waitUntil: "commit", timeout: 60000 };
const TABLE_LOAD_TIMEOUT_MS     = 60000;
const TAB_SWITCH_TIMEOUT_MS     = 10000;
const APPROVE_RENDER_TIMEOUT_MS = 10000;

// ─── Helpers ──────────────────────────────────────────────────────────────────

async function waitForTable(page) {
  await page.waitForSelector(LEAVE_REQUESTS_TABLE, { timeout: TABLE_LOAD_TIMEOUT_MS });
}

async function getCurrentCategory(page) {
  return page.evaluate(() => document.querySelector("#task_category_id")?.value);
}

async function countButtons(page, selector) {
  return page.evaluate((sel) => document.querySelectorAll(sel).length, selector);
}

// Total pending across all pages, from "1 - 10 of 12 Records". The page only
// shows 10, so the button count alone does not drop when a page refills.
async function countPending(page, selector) {
  const onPage = await countButtons(page, selector);
  if (onPage === 0) return 0;
  const total = await page.evaluate(() => {
    const m = (document.body.innerText || "").match(/\d+\s*-\s*\d+\s+of\s+(\d+)\s+Records/i);
    return m ? Number(m[1]) : 0;
  });
  return Math.max(onPage, total);
}

// Extract employee name and request type from the first row containing an approve button.
async function extractFirstRowInfo(page, approveSelector, index = 0) {
  return page.evaluate(({ sel, index }) => {
    const btn = document.querySelectorAll(sel)[index];
    if (!btn) return null;
    const row = btn.closest("tr");
    if (!row) return null;
    const table = row.closest("table");
    const heads = table
      ? [...table.querySelectorAll("thead th")].map((th) => th.textContent.trim())
      : [];
    const cells = [...row.querySelectorAll("td")].map((td) => {
      const clone = td.cloneNode(true);
      clone.querySelectorAll("DBX-DS-BUTTON, button, a").forEach((el) => el.remove());
      return clone.textContent.trim().replace(/\s+/g, " ");
    });
    const byHeader = {};
    heads.forEach((h, i) => { if (h && cells[i]) byHeader[h] = cells[i]; });
    // Checked on the untouched row: the type is shown as a link, removed above.
    const isWfh = [...row.querySelectorAll("td")]
      .some((td) => /^work from home$/i.test(td.textContent.trim().replace(/\s+/g, " ")));
    return { byHeader, isWfh, cells: cells.filter((t) => t.length > 0) };
  }, { sel: approveSelector, index });
}

// Prefer named columns (Employee Name / Type / Applied For) over cell position,
// so the record shows the date the request is FOR, not when it was submitted.
function formatRow(info) {
  if (!info) return null;
  const h = info.byHeader || {};
  const pick = (...names) => {
    for (const n of names) {
      const key = Object.keys(h).find((k) => k.toLowerCase().includes(n));
      if (key && h[key]) return h[key];
    }
    return null;
  };
  // Keep only the date from "Applied For" — drop the time range.
  const appliedFor = (pick("applied for") || "").split(/\s+\d{2}:\d{2}/)[0].trim();
  const parts = [
    pick("employee name", "requested for"),
    pick("type", "flow name"),
    appliedFor || null,
  ].filter(Boolean);
  if (parts.length) return parts.join(" | ");
  return (info.cells || []).slice(0, 2).join(" | ") || null;
}

// ─── Tab navigation ───────────────────────────────────────────────────────────

// Click a named tab. The clickable element is div.tab-container inside each
// DBX-DS-TAB's shadow root — the outer custom element does not respond to .click().
async function tryClickTab(page, tabName) {
  return page.evaluate((name) => {
    const tabGroup = document.querySelector("#dbx_vertical_tabs");
    if (!tabGroup?.shadowRoot) return false;
    for (const tab of tabGroup.shadowRoot.querySelectorAll("DBX-DS-TAB")) {
      const container = tab.shadowRoot?.querySelector("div.tab-container");
      if (container?.textContent?.trim() === name) {
        container.click();
        return true;
      }
    }
    return false;
  }, tabName);
}

// The sidebar tabs render after the table. Without this wait, a slow page looks
// the same as "tab absent, nothing pending". A page that finishes loading with
// no tabs is taken as empty; one that never finishes is an error.
async function waitForTabs(page) {
  const hasTabs = () =>
    (document.querySelector("#dbx_vertical_tabs")?.shadowRoot?.querySelectorAll("DBX-DS-TAB").length || 0) > 0;
  const ready = await page.waitForFunction(hasTabs, undefined, { timeout: TABLE_LOAD_TIMEOUT_MS })
    .then(() => true).catch(() => false);
  if (ready) return;
  const state = await page.evaluate(() => document.readyState).catch(() => "unknown");
  if (state !== "complete") throw new Error("Task Box did not finish loading");
}

// Ensure we are on the given tab and its data has loaded.
// Returns false if the tab is not present in the sidebar (0 pending = tab hidden).
async function ensureTab(page, tabName, categoryValue, approveSelector) {
  await waitForTabs(page);
  const current = await getCurrentCategory(page);
  if (current !== categoryValue) {
    const clicked = await tryClickTab(page, tabName);
    if (!clicked) return false; // Tab absent — nothing pending

    // Category indicator updates immediately (before data XHR).
    await page.waitForFunction(
      (val) => document.querySelector("#task_category_id")?.value === val,
      categoryValue,
      { timeout: TAB_SWITCH_TIMEOUT_MS }
    );
  }

  // Wait for approve buttons to render (data XHR completes ~1s after category switch).
  // Graceful timeout: 0 buttons = nothing pending.
  await page.waitForFunction(
    (sel) => document.querySelectorAll(sel).length > 0,
    approveSelector,
    { timeout: APPROVE_RENDER_TIMEOUT_MS }
  ).catch(() => {});

  return true;
}

// ─── Generic approval loop ────────────────────────────────────────────────────

async function approveCategory(page, { tabName, categoryValue, approveSelector, label }) {
  console.log(`\n🔍 Checking ${label}...`);

  // Always start from a fresh Task Box load so prior navigation state doesn't matter.
  await page.goto(`${DARWINBOX_URL}/tasksApi/GetTasks`, PAGE_LOAD);

  const tableExists = await page.waitForSelector(LEAVE_REQUESTS_TABLE, { timeout: TABLE_LOAD_TIMEOUT_MS })
    .then(() => true).catch(() => false);

  if (!tableExists) {
    const state = await logPageState(page, "no task table");
    if (state.blocked || state.unfinished) throw new Error(`Task Box did not load — got ${state.summary}`);
    console.log(`⚠️ No task table on the page — no ${label} approved (Task Box is empty, or did not load)`);
    return { approved: 0, failed: 0 };
  }

  const onTab = await ensureTab(page, tabName, categoryValue, approveSelector);
  if (!onTab) {
    console.log(`✅ No ${tabName} tab — nothing pending`);
    return { approved: 0, failed: 0 };
  }

  const initialCount = await countPending(page, approveSelector);
  if (initialCount === 0) {
    console.log(`✅ No pending ${label}`);
    return { approved: 0, failed: 0 };
  }

  console.log(`📋 ${initialCount} pending ${label}`);
  if (process.env.DARWINBOX_LOOK_ONLY) {
    const pending = [];
    const shown = await countButtons(page, approveSelector);
    for (let i = 0; i < shown; i++) {
      pending.push(formatRow(await extractFirstRowInfo(page, approveSelector, i)) || "unknown");
    }
    console.log(`👀 Look-only — nothing approved. ${initialCount} pending, first page shows ${pending.length}`);
    return { approved: 0, failed: 0, pending, total: initialCount };
  }

  const results = { approved: 0, failed: 0, records: [], failedRecords: [] };

  while (true) {
    const countBefore = await countPending(page, approveSelector);
    if (countBefore === 0) break;

    const rowInfo = await extractFirstRowInfo(page, approveSelector);
    const rowLabel = formatRow(rowInfo) || "unknown";
    console.log(`\n   🖊️  Approving: ${rowLabel} (${countBefore} remaining)...`);

    // Time Correction and Work From Home share one approve button, so check the
    // row really belongs to this tab before acting on it.
    const isWfhRow = !!rowInfo?.isWfh;
    if (isWfhRow !== (categoryValue === "wfh_request")) {
      console.warn(`   ⚠️ Row does not belong under ${tabName} — stopping`);
      results.failed++;
      results.failedRecords.push(`${rowLabel} — did not match ${tabName}`);
      break;
    }

    try {
      const btn = page.locator(approveSelector).first();
      await btn.waitFor({ state: "visible", timeout: 5000 });
      await btn.click();
    } catch (err) {
      console.warn(`   ⚠️ Click failed: ${err.message}`);
      await takeStepScreenshot(page, `${label.replace(/ /g,"_")}_click_failed.png`, "click failed", { log: true });
      results.failed++;
      results.failedRecords.push(`${rowLabel} — ${err.message}`);
      break;
    }

    await sleep(2000);
    await page.reload(PAGE_LOAD);

    const tableFound = await page.waitForSelector(LEAVE_REQUESTS_TABLE, { timeout: TABLE_LOAD_TIMEOUT_MS })
      .then(() => true).catch(() => false);

    if (!tableFound) {
      console.log(`   ✅ Approved (Task Box exited — all ${label} processed)`);
      results.approved++;
      if (rowInfo) results.records.push(formatRow(rowInfo));
      break;
    }

    const onTabAfter = await ensureTab(page, tabName, categoryValue, approveSelector);
    if (!onTabAfter) {
      console.log(`   ✅ Approved (${tabName} tab removed — 0 remaining)`);
      results.approved++;
      if (rowInfo) results.records.push(formatRow(rowInfo));
      break;
    }

    const countAfter = await countPending(page, approveSelector);
    if (countAfter < countBefore) {
      const delta = countBefore - countAfter;
      console.log(`   ✅ Approved (${delta} removed, ${countAfter} remaining)`);
      results.approved += delta;
      if (rowInfo) results.records.push(formatRow(rowInfo));
    } else {
      console.warn(`   ⚠️ Count unchanged after approval — stopping`);
      await takeStepScreenshot(page, `${label.replace(/ /g,"_")}_unchanged.png`, "count unchanged", { log: true });
      results.failed++;
      results.failedRecords.push(`${rowLabel} — approval did not take effect`);
      break;
    }
  }

  return results;
}

// ─── Public entry point ───────────────────────────────────────────────────────

async function approveAllLeaveRequests(page) {
  const leaveResult = await approveCategory(page, {
    tabName: "Leave Requests",
    categoryValue: "leave_task",
    approveSelector: 'DBX-DS-BUTTON[data-action="leave_app_rej_approve"]',
    label: "leave requests",
  });

  const tcResult = await approveCategory(page, {
    tabName: "Time Correction",
    categoryValue: "attendance_request",
    approveSelector: 'DBX-DS-BUTTON[data-action="attendance_app_rej_accept"]',
    label: "time corrections",
  });

  const ohResult = await approveCategory(page, {
    tabName: "Optional Holiday Requests",
    categoryValue: "leave_task_oh",
    approveSelector: 'DBX-DS-BUTTON[data-action="request_optional_holiday_approve"]',
    label: "optional holiday requests",
  });

  const wfhResult = await approveCategory(page, {
    tabName: "Work From Home Requests",
    categoryValue: "wfh_request",
    approveSelector: 'DBX-DS-BUTTON[data-action="attendance_app_rej_accept"]',
    label: "work from home requests",
  });

  console.log(`\n✅ Task approvals done. Leave: ${leaveResult.approved} approved. Time Correction: ${tcResult.approved} approved. Optional Holiday: ${ohResult.approved} approved. Work From Home: ${wfhResult.approved} approved.`);
  return {
    leave: leaveResult,
    timeCorrection: tcResult,
    optionalHoliday: ohResult,
    workFromHome: wfhResult,
  };
}

module.exports = { approveAllLeaveRequests };
