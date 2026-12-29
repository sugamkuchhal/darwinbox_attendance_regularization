// Run tracing: records what the browser did and what each site answered, so a
// failed run can be diagnosed from its log alone.
//
// Logs may be readable by others, so nothing here prints typed values, query
// strings or the content of signed-in pages. Page text is only printed for
// sign-in pages, error pages and bot-check pages, and is redacted first.
const {
  USERNAME, PASSWORD, EMPLOYEE_ID, DARWINBOX_TOTP_SECRET,
} = require("./config");
const { redactUrl } = require("./utils");

const MAX_API_LINES   = 200;
const MAX_ERROR_LINES = 40;
const startedAt = Date.now();

// ─── Redaction ────────────────────────────────────────────────────────────────

const SECRETS = [USERNAME, PASSWORD, EMPLOYEE_ID, DARWINBOX_TOTP_SECRET, process.env.SMTP_PASS]
  .map((s) => (s || "").trim())
  .filter((s) => s.length >= 4);

// Safe for every log line: hides credentials and email addresses only.
function redactSecrets(text) {
  let out = String(text);
  for (const s of SECRETS) out = out.split(s).join("[hidden]");
  return out.replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "[email]");
}

// Stricter, for anything that came from a web page: also hides URL query
// strings, long tokens and long numbers (IDs, phone numbers, codes).
function redactPageText(text) {
  return redactSecrets(text)
    .replace(/(https?:\/\/[^\s?#]+)[?#]\S*/g, "$1")
    .replace(/[A-Za-z0-9+/=_-]{32,}/g, "[token]")
    .replace(/\b\d{4,6}ms\b|\d{5,}/g, (m) => (m.endsWith("ms") ? m : "[number]"));
}

function safeUrl(url) {
  return redactPageText(redactUrl(url));
}

function firstLine(err) {
  return redactPageText(String(err?.message || err).split("\n")[0]).slice(0, 250);
}

// ─── Console ──────────────────────────────────────────────────────────────────

// Prefix every line with seconds since start, and redact it.
function installConsole() {
  for (const level of ["log", "warn", "error"]) {
    const original = console[level].bind(console);
    console[level] = (...args) => {
      const secs = ((Date.now() - startedAt) / 1000).toFixed(1).padStart(6);
      original(
        args
          .map((a) => redactSecrets(a instanceof Error ? a.stack : a))
          .join(" ")
          .split("\n")
          .map((l) => `[${secs}s] ${l}`)
          .join("\n")
      );
    };
  }
}

// Shows the reason on the run's summary page in GitHub.
function annotateError(message) {
  const text = redactPageText(message).replace(/\s*\n\s*/g, " ").slice(0, 500);
  process.stdout.write(`::error::${text}\n`);
}

// ─── Browser events ───────────────────────────────────────────────────────────

const lastDocument = new WeakMap(); // page → { status, challenged }
let apiLines = 0;
let errorLines = 0;

const isOwnHost = (url) => {
  try { return /(^|\.)(darwinbox\.(in|com)|onearvind\.com)$/.test(new URL(url).hostname); }
  catch (_) { return false; }
};

function logCapped(message) {
  errorLines++;
  if (errorLines <= MAX_ERROR_LINES) console.log(message);
  else if (errorLines === MAX_ERROR_LINES + 1) console.log("   🌐 further browser errors not shown");
}

async function onResponse(page, response) {
  try {
    const request = response.request();
    const type    = request.resourceType();
    const url     = response.url();
    const status  = response.status();

    if (type === "document" && request.isNavigationRequest() && response.frame() === page.mainFrame()) {
      const h = response.headers();
      const challenged = h["cf-mitigated"] === "challenge";
      lastDocument.set(page, { status, challenged });
      const extra = [
        h.server && `server=${h.server}`,
        h["cf-mitigated"] && `cf-mitigated=${h["cf-mitigated"]}`,
        h["cf-ray"] && `cf-ray=${h["cf-ray"]}`,
        h["retry-after"] && `retry-after=${h["retry-after"]}`,
        h.location && `→ ${safeUrl(new URL(h.location, url).href)}`,
      ].filter(Boolean).join(" ");
      console.log(`   🌐 page ${status} ${safeUrl(url)} ${extra}`);
      return;
    }

    if ((type === "xhr" || type === "fetch") && isOwnHost(url)) {
      apiLines++;
      if (apiLines <= MAX_API_LINES) console.log(`   🌐 api ${status} ${request.method()} ${safeUrl(url)}`);
      else if (apiLines === MAX_API_LINES + 1) console.log("   🌐 further api calls not shown");
    } else if (status >= 400) {
      logCapped(`   🌐 ${type} ${status} ${safeUrl(url)}`);
    }
  } catch (_) {} // tracing must never break a run
}

function wrap(target, method, describe) {
  const original = target[method];
  if (typeof original !== "function" || original.traced) return;
  const traced = async function (...args) {
    const t0 = Date.now();
    const label = redactPageText(describe.call(this, args)).slice(0, 160);
    try {
      const result = await original.apply(this, args);
      console.log(`   · ${method} ${label} — ok (${Date.now() - t0}ms)`);
      return result;
    } catch (err) {
      console.log(`   · ${method} ${label} — not done after ${Date.now() - t0}ms: ${firstLine(err)}`);
      throw err;
    }
  };
  traced.traced = true;
  target[method] = traced;
}

function tracePage(page) {
  page.on("response", (r) => onResponse(page, r));
  page.on("requestfailed", (r) => {
    const reason = r.failure()?.errorText || "unknown";
    if (reason === "net::ERR_ABORTED" && !r.isNavigationRequest()) return; // normal on page change
    logCapped(`   🌐 request failed (${reason}) ${r.resourceType()} ${safeUrl(r.url())}`);
  });
  page.on("framenavigated", (f) => {
    if (f === page.mainFrame()) console.log(`   🌐 now at ${safeUrl(f.url())}`);
  });
  page.on("pageerror", (e) => logCapped(`   🌐 page script error: ${firstLine(e)}`));
  page.on("crash", () => console.log("   🌐 PAGE CRASHED"));

  // Only the selector or address is described — never a typed value.
  wrap(page, "goto", (a) => safeUrl(a[0]));
  wrap(page, "reload", () => "");
  for (const m of ["click", "fill", "waitForSelector"]) wrap(page, m, (a) => String(a[0]));
  wrap(page, "waitForFunction", () => "(page condition)");
  wrap(page, "waitForNavigation", () => "");

  const locatorProto = Object.getPrototypeOf(page.locator("body"));
  for (const m of ["click", "fill", "waitFor"]) {
    wrap(locatorProto, m, function () { return String(this); });
  }
}

function traceContext(context) {
  context.on("page", (page) => {
    try { tracePage(page); }
    catch (err) { console.warn(`⚠️ Tracing not attached: ${firstLine(err)}`); }
  });
}

// ─── Page state ───────────────────────────────────────────────────────────────

const BLOCK_TITLE = /just a moment|attention required|access denied|verify you are human|you have been blocked/i;

// Logs what is on screen. Returns { blocked, summary }.
async function logPageState(page, label) {
  const url = page.url();
  const doc = lastDocument.get(page) || {};
  const s = await page.evaluate(() => {
    const visible = (el) => el.getClientRects().length > 0;
    return {
      title: document.title,
      text: (document.body?.innerText || "").replace(/\s+/g, " ").trim(),
      ready: document.readyState,
      tables: document.querySelectorAll("table").length,
      rows: document.querySelectorAll("table tr").length,
      frames: document.querySelectorAll("iframe").length,
      inputs: [...document.querySelectorAll("input")]
        .map((i) => `${i.type}:${i.name || i.id || "-"}${visible(i) ? "" : "(not visible)"}`)
        .slice(0, 20),
      buttons: [...document.querySelectorAll('button, [role="button"], input[type="submit"]')]
        .filter(visible)
        .map((b) => (b.innerText || b.value || b.getAttribute("aria-label") || "").trim().slice(0, 40))
        .filter(Boolean)
        .slice(0, 15),
    };
  }).catch((err) => ({ error: firstLine(err) }));

  if (s.error) {
    console.log(`🔍 [${label}] page could not be read: ${s.error}`);
    return { blocked: !!doc.challenged, summary: `unreadable page at ${safeUrl(url)}` };
  }

  const blocked = !!doc.challenged || BLOCK_TITLE.test(s.title);
  const signIn  = /^https:\/\/login\.microsoft(online)?\.com\//i.test(url)
    || /^https:\/\/adfs\./i.test(url)
    || /\/user\/login\/?([?#]|$)/i.test(url);
  const showText = blocked || signIn || doc.status >= 400;

  console.log(`🔍 [${label}] address : ${safeUrl(url)}`);
  console.log(`🔍 [${label}] status  : ${doc.status ?? "unknown"}, load state: ${s.ready}`);
  console.log(`🔍 [${label}] title   : "${redactPageText(s.title)}"`);
  console.log(`🔍 [${label}] content : ${s.text.length} characters, ${s.tables} table(s), ${s.rows} row(s), ${s.frames} frame(s)`);
  if (showText) {
    console.log(`🔍 [${label}] text    : "${redactPageText(s.text).slice(0, 800)}"`);
    console.log(`🔍 [${label}] inputs  : ${redactPageText(s.inputs.join(", ")) || "none"}`);
    console.log(`🔍 [${label}] buttons : ${redactPageText(s.buttons.join(" | ")) || "none"}`);
  } else {
    console.log(`🔍 [${label}] text    : not shown (signed-in page)`);
  }
  if (blocked) console.log(`🚫 [${label}] This is a bot-check / block page, not the real page`);

  return {
    blocked,
    unfinished: s.ready === "loading",
    summary: `${blocked ? "bot-check/block page" : "unexpected page"} "${redactPageText(s.title)}" at ${safeUrl(url)} (status ${doc.status ?? "unknown"})`,
  };
}

module.exports = {
  installConsole, annotateError, traceContext, logPageState, redactSecrets, redactPageText,
};
