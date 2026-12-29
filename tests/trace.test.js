const test = require("node:test");
const assert = require("node:assert");
process.env.DARWINBOX_PASSWORD = "Sup3rSecretPw!";
const { redactSecrets, redactPageText } = require("../trace");

test("credentials and emails never reach the log", () => {
  assert.equal(redactSecrets("pw Sup3rSecretPw! for a.b@arvind.in"), "pw [hidden] for [email]");
});
test("page text hides query strings, tokens and long numbers", () => {
  const out = redactPageText(`https://x.com/login?code=abc phone 9876543210 ${"a".repeat(40)}`);
  assert.equal(out, "https://x.com/login phone [number] [token]");
});
test("dates and timeouts stay readable", () => {
  assert.equal(redactPageText("29-12-2026 Timeout 30000ms exceeded"), "29-12-2026 Timeout 30000ms exceeded");
});
