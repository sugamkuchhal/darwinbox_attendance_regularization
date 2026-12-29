// Asks for the login in normal Mac pop-up boxes and saves it in the Keychain.
// Values are passed by stdin, never on a command line, in a file or in a log.
const { execFileSync } = require("child_process");
const { generateTotp } = require("./mfa");
const OSASCRIPT = process.env.TEST_OSASCRIPT || "/usr/bin/osascript";
const SECURITY = process.env.TEST_SECURITY || "/usr/bin/security";
const SERVICE = "darwinbox-automation";

const q = (s) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, '" & return & "')}"`;
function osa(script) {
  try {
    return execFileSync(OSASCRIPT, ["-"], { input: script, encoding: "utf8", stdio: ["pipe", "pipe", "ignore"] }).replace(/\n$/, "");
  } catch (_) {
    console.log("Setup cancelled. Nothing more was saved.");
    process.exit(1);
  }
}
const ask = (text, { hidden = false, initial = "" } = {}) =>
  osa(`text returned of (display dialog ${q(text)} default answer ${q(initial)} ${hidden ? "with hidden answer" : ""} buttons {"Cancel", "Next"} default button "Next" with title "Darwinbox setup")`);
const choose = (text, buttons) =>
  osa(`button returned of (display dialog ${q(text)} buttons {${buttons.map(q).join(", ")}} default button ${q(buttons.at(-1))} with title "Darwinbox setup")`);

function save(account, value) {
  const hex = Buffer.from(value, "utf8").toString("hex");
  execFileSync(SECURITY, ["-i"], { input: `add-generic-password -U -a ${account} -s ${SERVICE} -X ${hex}\n`, stdio: ["pipe", "ignore", "ignore"] });
  const back = execFileSync(SECURITY, ["find-generic-password", "-a", account, "-s", SERVICE, "-w"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  if (back !== value) throw new Error(`Could not save ${account} in the Keychain`);
}

const saved = (account) => {
  try { return execFileSync(SECURITY, ["find-generic-password", "-a", account, "-s", SERVICE, "-w"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); }
  catch (_) { return ""; }
};
// To change the password later: node setup-login.js --all
const askAll = process.argv.includes("--all") || !saved("USERNAME") || !saved("PASSWORD");

let key = "";
for (let note = ""; ; note = "That was not the secret key. It is long, about 16 to 32 letters and numbers, not the 6-digit code.\n\n") {
  key = ask(`${note}Paste the SECRET KEY from the Microsoft page.`).replace(/\s+/g, "").toUpperCase();
  if (key.length >= 16 && /^[A-Z2-7]+=*$/.test(key)) break;
}
save("TOTP_SECRET", key);

for (;;) {
  const left = 30 - (Math.floor(Date.now() / 1000) % 30);
  if (left < 15) { execFileSync("sleep", [String(left)]); }
  const code = generateTotp(key);
  const picked = choose(`Type this code into the SECURITY INFO page, where you copied the key:\n\n${code.slice(0, 3)} ${code.slice(3)}\n\nClick "It worked" ONLY after that page says "Authenticator app added".`, ["Give me a new code", "It worked"]);
  if (picked === "It worked") break;
}

if (askAll) {
let email = "";
while (!/^\S+@\S+\.\S+$/.test(email)) email = ask("Is this your Arvind email?", { initial: saved("USERNAME") }).trim();
save("USERNAME", email);
let password = "";
while (!password) password = ask("Your Microsoft password.", { hidden: true });
save("PASSWORD", password);
}
console.log("Saved. Starting in 40 seconds. Chrome will sign in by itself - do not type in it.");
execFileSync("sleep", ["40"]); // a code that was just used cannot be used again
