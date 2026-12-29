// Runs the Darwinbox automation on this Mac, in a real Chrome window.
//
// Signs in by itself with the login saved in the macOS Keychain by
// setup-login.command. Nothing is written to a file.
// LOOK-ONLY unless started with --live: nothing is submitted or approved.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const LIVE = process.argv.includes("--live");
process.env.DARWINBOX_URL ||= "https://arvind.darwinbox.in";
process.env.DARWINBOX_EMPLOYEE_ID ||= JSON.parse(
  fs.readFileSync(path.join(__dirname, "local-config.json"), "utf8")
).employeeId;
process.env.DARWINBOX_LOOK_ONLY = LIVE ? "" : "1";

// Must be set before ./config is loaded, which also makes the log hide them.
for (const name of ["USERNAME", "PASSWORD", "TOTP_SECRET"]) {
  const key = `DARWINBOX_${name}`;
  if (process.env[key]) continue;
  try {
    process.env[key] = execFileSync(
      "/usr/bin/security", ["find-generic-password", "-a", name, "-s", "darwinbox-automation", "-w"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }
    ).trim();
  } catch (_) {}
}
const HAS_LOGIN = ["USERNAME", "PASSWORD", "TOTP_SECRET"].every((n) => process.env[`DARWINBOX_${n}`]);

const { chromium } = require("playwright");
const { installConsole, traceContext, logPageState } = require("./trace");
const { KILL_WEBAUTHN, enterCredentials, resolveAuth } = require("./browser");
const { regularizeAttendance } = require("./attendance-orchestrator");
const { approveAllLeaveRequests } = require("./leave-approval");

const BASE = process.env.DARWINBOX_URL;
const PROFILE = process.env.DARWINBOX_PROFILE_DIR
  || path.join(os.homedir(), "Library", "Application Support", "darwinbox-automation", "chrome-profile");

installConsole();

const signedIn = (url) => {
  const u = new URL(url);
  return u.origin === new URL(BASE).origin && u.pathname.startsWith("/ms/");
};

async function ensureSignedIn(page) {
  await page.goto(`${BASE}/user/login`, { waitUntil: "domcontentloaded", timeout: 60000 }).catch(() => {});
  await page.waitForURL((u) => signedIn(String(u)), { timeout: 15000, waitUntil: "commit" }).catch(() => {});
  if (!signedIn(page.url())) {
    const state = await logPageState(page, "sign-in needed");
    if (state.blocked) throw new Error(`Darwinbox showed a robot check: ${state.summary}`);
    // Start from a clean sign-in page rather than a half-remembered account.
    await page.context().clearCookies();
    await page.goto(`${BASE}/user/login`, { waitUntil: "domcontentloaded", timeout: 60000 });
    await enterCredentials(page);
    await resolveAuth(page);
    await page.waitForURL((u) => signedIn(String(u)), { timeout: 60000, waitUntil: "commit" });
  }
  console.log("✅ Signed in to Darwinbox");
}

(async () => {
  console.log(LIVE ? "LIVE RUN" : "LOOK-ONLY RUN — nothing will be submitted or approved");
  if (!HAS_LOGIN) throw new Error("No saved login — double-click setup-login.command first");
  fs.mkdirSync(PROFILE, { recursive: true, mode: 0o700 });
  const context = await chromium.launchPersistentContext(PROFILE, {
    channel: "chrome", headless: false, viewport: { width: 1280, height: 800 },
  });
  await context.addInitScript(KILL_WEBAUTHN); // password + code, no fingerprint prompt
  traceContext(context);
  const problems = [];
  let summary = null, approvals = null;
  try {
    const page = await context.newPage();
    for (const p of context.pages()) if (p !== page) await p.close().catch(() => {});
    await ensureSignedIn(page);
    try { summary = await regularizeAttendance(page); }
    catch (e) { problems.push(`Attendance: ${e.message.split("\n")[0]}`); }
    try { approvals = await approveAllLeaveRequests(page); }
    catch (e) { problems.push(`Approvals: ${e.message.split("\n")[0]}`); }
  } catch (e) {
    problems.push(`Sign-in: ${e.message.split("\n")[0]}`);
  } finally {
    await context.close().catch(() => {});
  }

  const lines = [LIVE ? "LIVE RUN" : "LOOK-ONLY RUN"];
  if (summary) {
    lines.push(`Days read: ${summary.scanned.length}`);
    lines.push(LIVE ? `Regularized: ${summary.succeeded.join(", ") || "none"}` : `Would regularize: ${(summary.wouldSubmit || []).join(", ") || "none"}`);
    if (summary.failed.length) problems.push(`Not regularized: ${summary.failed.join(", ")}`);
  }
  for (const [name, b] of Object.entries(approvals || {})) {
    lines.push(`${name}: ${LIVE ? `${b.approved} approved` : `would approve ${b.total ?? 0}`}`);
    (b.pending || b.records || []).forEach((r) => lines.push(`   - ${r}`));
    if (b.failed) problems.push(`${name}: ${b.failed} failed`);
  }
  lines.push(problems.length ? `PROBLEMS:\n   ${problems.join("\n   ")}` : "No problems");
  console.log(`\n════ RESULT\n${lines.join("\n")}`);
  fs.writeFileSync(path.join(__dirname, "last-result.txt"), lines.join("\n") + "\n");
  process.exit(problems.length ? 1 : 0);
})().catch((e) => { console.error("❌", e.message); process.exit(1); });
