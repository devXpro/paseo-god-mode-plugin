import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import {
  Funnel,
  type FunnelHooks,
  funnelError,
  funnelUrl,
  isApp,
  linuxArch,
  loginError,
  ownInstaller,
  ownPaths,
  pickPort,
  published,
  readServeConfig,
  readSelf,
  selfProblem,
  tailscalePaths,
} from "./tailscale.ts";

const HOST = "studio.tail1234.ts.net";
const OWN_HOST = "god-mode.tail1234.ts.net";
const GATEWAY = "http://127.0.0.1:47999";

test("the user's Tailscale is looked for in the app, then where its CLI installs put it; God Mode's own runs from Homebrew or a Linux build", () => {
  assert.deepEqual(tailscalePaths("darwin"), ["/Applications/Tailscale.app/Contents/MacOS/Tailscale", "/usr/local/bin/tailscale", "/opt/homebrew/bin/tailscale"]);
  assert.deepEqual(tailscalePaths("win32", "C:\\Program Files"), ["C:\\Program Files\\Tailscale\\tailscale.exe"]);
  assert.equal(tailscalePaths("linux")[0], "/usr/bin/tailscale");
  assert.ok(isApp("/Applications/Tailscale.app/Contents/MacOS/Tailscale"));
  assert.ok(isApp("C:\\Program Files\\Tailscale\\tailscale.exe"));
  assert.equal(isApp("/opt/homebrew/bin/tailscale"), false, "a bare command line counts only while its tailscaled answers");
  assert.deepEqual(ownPaths("darwin", "/x/bin")[0], { tailscale: "/opt/homebrew/bin/tailscale", tailscaled: "/opt/homebrew/bin/tailscaled" });
  assert.deepEqual(ownPaths("linux", "/x/bin"), [
    { tailscale: "/usr/bin/tailscale", tailscaled: "/usr/sbin/tailscaled" },
    { tailscale: "/home/linuxbrew/.linuxbrew/bin/tailscale", tailscaled: "/home/linuxbrew/.linuxbrew/bin/tailscaled" },
    { tailscale: "/x/bin/tailscale", tailscaled: "/x/bin/tailscaled" },
  ]);
  assert.deepEqual(ownPaths("win32", "/x/bin"), [], "Windows has only Tailscale's installer");
});

test("before installing its own Tailscale, God Mode says how: Homebrew on a Mac, the static build on Linux, and nothing where it cannot", () => {
  assert.match(ownInstaller("darwin", "/opt/homebrew/bin/brew", "arm64") ?? "", /without a VPN, as the machine god-mode in your tailnet\. It installs it with Homebrew: brew install tailscale\. Then you sign in to Tailscale and allow Funnel\.$/);
  assert.match(ownInstaller("linux", null, "x64") ?? "", /static build for Linux \(amd64\) from pkgs\.tailscale\.com/);
  assert.equal(ownInstaller("darwin", null, "arm64"), null, "a Mac without Homebrew");
  assert.equal(ownInstaller("win32", null, "x64"), null);
  assert.equal(ownInstaller("linux", null, "riscv64"), null);
  assert.deepEqual(["x64", "arm64", "arm", "ia32", "ppc64"].map(linuxArch), ["amd64", "arm64", "arm", "386", null]);
});

test("the machine's tailnet name comes without the final dot, and a state that cannot carry the address says why", () => {
  assert.deepEqual(readSelf(JSON.stringify({ BackendState: "Running", Self: { DNSName: "Studio.tail1234.ts.net." } })), { state: "Running", hostname: HOST });
  assert.deepEqual(readSelf(JSON.stringify({ BackendState: "NeedsLogin", Self: { DNSName: "" } })), { state: "NeedsLogin", hostname: null });
  assert.throws(() => readSelf("failed to connect to local Tailscale daemon"));
  assert.equal(selfProblem({ state: "Running", hostname: HOST }), null);
  assert.match(selfProblem({ state: "NeedsLogin", hostname: null }) ?? "", /^Tailscale is signed out\. Open Tailscale/);
  assert.match(selfProblem({ state: "NeedsLogin", hostname: null }, true) ?? "", /^God Mode's Tailscale is signed out.*Turn on/);
  assert.match(selfProblem({ state: "Stopped", hostname: HOST }) ?? "", /not connected/);
  assert.match(selfProblem({ state: "Running", hostname: null }) ?? "", /MagicDNS/);
});

test("the funnel takes a free port or its own, never one that serves something else", () => {
  const theirs = { "/": { Proxy: "http://127.0.0.1:3000" } };
  const mine = { "/": { Proxy: `${GATEWAY}/` } };
  assert.equal(pickPort({}, HOST, GATEWAY), 443);
  assert.equal(pickPort(readServeConfig("null"), HOST, GATEWAY), 443, "no serve config at all");
  assert.equal(pickPort({ TCP: { "443": { HTTPS: true } }, Web: { [`${HOST}:443`]: { Handlers: theirs } } }, HOST, GATEWAY), 8443);
  assert.equal(pickPort({ TCP: { "443": { TCPForward: "127.0.0.1:22" } } }, HOST, GATEWAY), 8443, "a raw TCP forward counts as taken");
  assert.equal(pickPort({ TCP: { "443": { HTTPS: true } }, Web: { [`${HOST}:443`]: { Handlers: mine } } }, HOST, GATEWAY), 443, "its own port again");
  assert.equal(pickPort({ Web: { [`${HOST}:443`]: { Handlers: { ...mine, "/x": { Text: "hi" } } } } }, HOST, GATEWAY), 8443, "a port shared with other paths is not its own");
  assert.equal(pickPort({}, HOST, GATEWAY, 10000), 10000, "the port it had comes first");
  const full = Object.fromEntries([443, 8443, 10000].map((port) => [`${HOST}:${port}`, { Handlers: theirs }]));
  assert.equal(pickPort({ Web: full }, HOST, GATEWAY), null);
  assert.equal(funnelUrl(HOST, 443), `https://${HOST}`);
  assert.equal(funnelUrl(HOST, 8443), `https://${HOST}:8443`);
});

test("the funnel is on only while the port serves the gateway to the internet", () => {
  const web = { [`${HOST}:443`]: { Handlers: { "/": { Proxy: GATEWAY } } } };
  assert.equal(published({ Web: web, AllowFunnel: { [`${HOST}:443`]: true } }, HOST, 443, GATEWAY), true);
  assert.equal(published({ Web: web }, HOST, 443, GATEWAY), false, "served inside the tailnet only");
  assert.equal(published({ AllowFunnel: { [`${HOST}:443`]: true } }, HOST, 443, GATEWAY), false);
});

test("a failed funnel or sign-in says what Tailscale said, with the fix where one is known", () => {
  assert.match(funnelError("", true), /did not finish in ten minutes/);
  assert.match(funnelError("flag provided but not defined: -yes", false), /too old/);
  assert.match(funnelError("Access denied: serve config denied", false), /sudo tailscale set --operator=\$USER[\s\S]*Access denied/);
  assert.match(funnelError("something else broke", false), /^Turning on the funnel failed:\nsomething else broke$/);
  assert.match(loginError("", true), /Signing in to Tailscale did not finish in ten minutes/);
  assert.match(loginError("backend error: invalid key", false), /^Signing in to Tailscale failed:\nbackend error: invalid key$/);
});

interface Side {
  backend: string;
  dns: string;
  config: Record<string, Record<string, unknown>>;
  allowed: boolean;
}

/**
 * Stand-ins for Tailscale: a `tailscale` command line that keeps two Tailscales in a file (the user's,
 * reached without --socket, and God Mode's own, reached with it), prints the links to sign in and to allow
 * Funnel and waits until the test signs in or allows; and a `tailscaled` that only stays alive.
 */
function fakeTailscale(dir: string, user: Partial<Side> & { answers: boolean }) {
  const stateFile = join(dir, "state.json");
  const calls = join(dir, "calls.log");
  const loginFile = join(dir, "logged-in");
  const allowFile = join(dir, "allowed");
  const daemonUp = join(dir, "daemon-up");
  const state = {
    user: { backend: "Running", dns: `${HOST}.`, config: {}, allowed: false, ...user },
    own: { backend: "NeedsLogin", dns: `${OWN_HOST}.`, config: {}, allowed: false },
  };
  writeFileSync(stateFile, JSON.stringify(state));
  const cli = join(dir, "tailscale");
  writeFileSync(
    cli,
    `#!/usr/bin/env node
const fs = require("node:fs");
let args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(calls)}, "tailscale " + args.join(" ") + "\\n");
const own = Boolean(args[0] && args[0].startsWith("--socket="));
if (own) args = args.slice(1);
const read = () => JSON.parse(fs.readFileSync(${JSON.stringify(stateFile)}, "utf8"));
const save = (state) => fs.writeFileSync(${JSON.stringify(stateFile)}, JSON.stringify(state));
const which = own ? "own" : "user";
let state = read();
if (own ? !fs.existsSync(${JSON.stringify(daemonUp)}) : !state.user.answers) {
  process.stderr.write("failed to connect to local tailscaled; it doesn't appear to be running\\n");
  process.exit(1);
}
const side = state[which];
const host = side.dns.replace(/\\.$/, "");
const wait = (file, then) => setInterval(() => fs.existsSync(file) && then(), 20);
if (args[0] === "status") {
  process.stdout.write(JSON.stringify({ BackendState: side.backend, Self: { DNSName: side.backend === "Running" ? side.dns : "" } }));
} else if (args[0] === "up") {
  const done = () => { const s = read(); s[which].backend = "Running"; save(s); console.log("Success."); process.exit(0); };
  if (side.backend === "Running") done();
  else { console.log("\\nTo authenticate, visit:\\n\\n\\thttps://login.tailscale.com/a/TESTLOGIN\\n"); wait(${JSON.stringify(loginFile)}, done); }
} else if (args[0] === "logout") {
  side.backend = "NeedsLogin";
  save(state);
} else if (args[0] === "funnel" && args[1] === "status") {
  process.stdout.write(JSON.stringify(side.config));
} else if (args[0] === "funnel" && args.includes("off")) {
  const port = args.find((a) => a.startsWith("--https=")).slice(8);
  const c = side.config;
  if (c.Web) delete c.Web[host + ":" + port];
  if (c.TCP) delete c.TCP[port];
  if (c.AllowFunnel) delete c.AllowFunnel[host + ":" + port];
  save(state);
} else if (args[0] === "funnel" && args.includes("--bg")) {
  const port = args.find((a) => a.startsWith("--https=")).slice(8);
  const target = args[args.length - 1];
  const on = () => {
    const s = read();
    const c = s[which].config;
    s[which].allowed = true;
    c.TCP = { ...c.TCP, [port]: { HTTPS: true } };
    c.Web = { ...c.Web, [host + ":" + port]: { Handlers: { "/": { Proxy: target } } } };
    c.AllowFunnel = { ...c.AllowFunnel, [host + ":" + port]: true };
    save(s);
    console.log("Available on the internet:\\n\\nhttps://" + host + "\\n|-- / proxy " + target);
    process.exit(0);
  };
  if (side.allowed) on();
  else { console.log("\\nFunnel is not enabled on your tailnet.\\nTo enable, visit:\\n\\n         https://login.tailscale.com/f/funnel?node=nTEST\\n"); wait(${JSON.stringify(allowFile)}, on); }
}
`,
  );
  const daemon = join(dir, "tailscaled");
  writeFileSync(
    daemon,
    `#!/usr/bin/env node
const fs = require("node:fs");
fs.appendFileSync(${JSON.stringify(calls)}, "tailscaled " + process.argv.slice(2).join(" ") + "\\n");
fs.writeFileSync(${JSON.stringify(daemonUp)}, "");
setInterval(() => {}, 1 << 30);
process.on("SIGTERM", () => {
  fs.rmSync(${JSON.stringify(daemonUp)}, { force: true });
  process.exit(0);
});
`,
  );
  chmodSync(cli, 0o755);
  chmodSync(daemon, 0o755);
  const read = () => JSON.parse(readFileSync(stateFile, "utf8")) as { user: Side & { answers: boolean }; own: Side };
  return {
    cli,
    bins: { tailscale: cli, tailscaled: daemon },
    login: () => writeFileSync(loginFile, ""),
    allow: () => writeFileSync(allowFile, ""),
    calls: () => (existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : []),
    state: read,
    write: (next: ReturnType<typeof read>) => writeFileSync(stateFile, JSON.stringify(next)),
  };
}

/** The Funnels each test made, stopped before its data directory is put back. */
const made = new WeakMap<TestContext, Funnel[]>();

/**
 * A data directory of its own for one test. Afterwards every Funnel the test made is stopped first, and
 * only then is GOD_MODE_DATA_DIR put back: work still running would otherwise land in the real ~/.paseo.
 */
function dataDirFor(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "god-mode-funnel-"));
  const before = process.env.GOD_MODE_DATA_DIR;
  process.env.GOD_MODE_DATA_DIR = join(dir, "data");
  made.set(t, []);
  t.after(async () => {
    await Promise.all((made.get(t) ?? []).map((funnel) => funnel.stop()));
    if (before === undefined) delete process.env.GOD_MODE_DATA_DIR;
    else process.env.GOD_MODE_DATA_DIR = before;
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

async function until(check: () => Promise<boolean>, what: string) {
  for (let i = 0; i < 300; i += 1) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail(`timed out waiting for ${what}`);
}

const userTailscale = (cli: string): Partial<FunnelHooks> => ({ findSystem: () => cli, findOwn: () => null, installer: () => null });

/** A Funnel that the test stops when it ends, passed or not: none of its commands or daemons outlive it. */
function funnelFor(t: TestContext, onUrl: (url: string | null) => void, hooks: Partial<FunnelHooks>): Funnel {
  const funnel = new Funnel(47999, onUrl, hooks);
  const list = made.get(t);
  if (!list) throw new Error("dataDirFor(t) first: a Funnel needs a data directory of the test's own.");
  list.push(funnel);
  return funnel;
}

test("with the user's Tailscale: Connect allows Funnel once, publishes the gateway, survives a restart, and Disconnect turns only its funnel off", async (t) => {
  const dir = dataDirFor(t);
  const fake = fakeTailscale(dir, { answers: true });
  const urls: (string | null)[] = [];
  const funnel = funnelFor(t, (url) => urls.push(url), userTailscale(fake.cli));
  await funnel.start();
  assert.equal(funnel.active(), false);

  const first = await funnel.beginSetup();
  assert.deepEqual([first.step, "approveUrl" in first && first.approveUrl], ["approving", "https://login.tailscale.com/f/funnel?node=nTEST"]);
  assert.equal(funnel.active(), true, "Cloudflare waits while Tailscale is being set up");
  fake.allow();
  await until(async () => (await funnel.status()).setup.step === "done", "the funnel to come up");
  const on = await funnel.status();
  assert.deepEqual(on.record, { url: `https://${HOST}`, hostname: HOST, port: 443 });
  assert.deepEqual([on.running, on.connected, on.problem], [true, true, null]);
  // A copy, so the assertion does not narrow `urls` to strings for the pushes below.
  assert.deepEqual([...urls], [`https://${HOST}`], "the gateway gets the address");
  assert.ok(fake.calls().includes(`tailscale funnel --bg --yes --https=443 ${GATEWAY}`));
  assert.ok(!fake.calls().some((call) => call.startsWith("tailscaled")), "the user's Tailscale needs no daemon of God Mode's");

  // After a restart the address is known at once, and a funnel someone turned off shows, with Turn on.
  await funnel.stop();
  const restarted = funnelFor(t, (url) => urls.push(url), userTailscale(fake.cli));
  await restarted.start();
  assert.equal(urls.at(-1), `https://${HOST}`);
  const state = fake.state();
  state.user.config = {};
  fake.write(state);
  const off = await restarted.status();
  assert.deepEqual([off.connected, off.problem], [false, "God Mode's funnel is off in Tailscale. Press Turn on."]);
  assert.equal((await restarted.beginSetup()).step, "done", "allowed once, Turn on needs no link");
  assert.equal(urls.at(-1), `https://${HOST}`, "and keeps the same address, so nobody is signed out");

  const gone = await restarted.disconnect();
  assert.deepEqual(gone, { hostname: HOST, left: false, own: false });
  assert.ok(fake.calls().includes("tailscale funnel --https=443 off"), "only God Mode's port is turned off, not the whole serve config");
  assert.equal(urls.at(-1), null);
  assert.ok(!existsSync(join(dir, "data", "tailscale.json")));
  assert.deepEqual(await restarted.disconnect(), { hostname: null, left: false, own: false }, "a second Disconnect has nothing to forget");
});

test("with the user's Tailscale: the next Funnel port when 443 serves something else, and why it cannot start", async (t) => {
  const dir = dataDirFor(t);
  const fake = fakeTailscale(dir, { answers: true, allowed: true, config: { TCP: { "443": { HTTPS: true } }, Web: { [`${HOST}:443`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:3000" } } } } } });
  const funnel = funnelFor(t, () => {}, userTailscale(fake.cli));
  assert.deepEqual(await funnel.beginSetup(), { step: "done", url: `https://${HOST}:8443` });
  assert.deepEqual(fake.state().user.config.Web?.[`${HOST}:443`], { Handlers: { "/": { Proxy: "http://127.0.0.1:3000" } } }, "the user's own funnel is untouched");
  await funnel.disconnect();

  const state = fake.state();
  state.user.backend = "NeedsLogin";
  fake.write(state);
  assert.deepEqual(await funnel.beginSetup(), { step: "failed", error: "Tailscale is signed out. Open Tailscale and sign in." });
  const missing = await funnelFor(t, () => {}, { findSystem: () => null, findOwn: () => null, installer: () => null }).beginSetup();
  assert.equal(missing.step, "failed");
  assert.match("error" in missing ? missing.error : "", /^Tailscale is not installed\. Install /);
});

test("without a Tailscale: God Mode asks, installs its own, runs it without a VPN, signs it in, and Disconnect signs it out and deletes it", async (t) => {
  const dir = dataDirFor(t);
  const own = join(dir, "data", "tailscale");
  // A command line is there, but no tailscaled of the user's answers: that is no Tailscale of the user's.
  const fake = fakeTailscale(dir, { answers: false });
  let installed = false;
  const hooks: Partial<FunnelHooks> = {
    findSystem: () => fake.cli,
    findOwn: () => (installed ? fake.bins : null),
    installer: () => "God Mode installs its own Tailscale.",
    install: async () => {
      installed = true;
      return fake.bins;
    },
  };
  const urls: (string | null)[] = [];
  const funnel = funnelFor(t, (url) => urls.push(url), hooks);
  await funnel.start();

  assert.deepEqual(await funnel.beginSetup(), { step: "needs-install", installer: "God Mode installs its own Tailscale." });
  assert.deepEqual([installed, (await funnel.status()).setup.step], [false, "idle"], "nothing is installed until the user says yes");
  assert.ok(!fake.calls().some((call) => call.startsWith("tailscaled")));

  const installing = await funnel.beginSetup(true);
  assert.equal(installing.step, "installing", "the screen gets an answer while the install runs");
  await until(async () => (await funnel.status()).setup.step === "signing-in", "the sign-in link");
  const signing = (await funnel.status()).setup;
  assert.equal("loginUrl" in signing && signing.loginUrl, "https://login.tailscale.com/a/TESTLOGIN");
  const socket = `--socket=${join(own, "ts.sock")}`;
  assert.ok(fake.calls().includes(`tailscaled --tun=userspace-networking --statedir=${own} ${socket} --port=0`), "userspace networking: no VPN, no root");
  assert.ok(fake.calls().includes(`tailscale ${socket} up --reset --hostname=god-mode --accept-dns=false`));
  fake.login();
  await until(async () => (await funnel.status()).setup.step === "approving", "the link to allow Funnel");
  fake.allow();
  await until(async () => (await funnel.status()).setup.step === "done", "the funnel on God Mode's own Tailscale");
  const on = await funnel.status();
  assert.deepEqual(on.record, { url: `https://${OWN_HOST}`, hostname: OWN_HOST, port: 443, own: true });
  assert.deepEqual([on.running, on.connected], [true, true]);
  assert.ok(fake.calls().includes(`tailscale ${socket} funnel --bg --yes --https=443 ${GATEWAY}`));
  assert.deepEqual(fake.state().user.config, {}, "the user's side is never touched");

  // A plugin reload: the old one stops its daemon, the new one starts it again from the same state.
  await funnel.stop();
  const daemons = fake.calls().filter((call) => call.startsWith("tailscaled")).length;
  const restarted = funnelFor(t, (url) => urls.push(url), hooks);
  await restarted.start();
  const started = () => fake.calls().filter((call) => call.startsWith("tailscaled")).length;
  await until(async () => started() === daemons + 1, "God Mode's Tailscale to run again with the plugin");
  assert.equal(urls.at(-1), `https://${OWN_HOST}`);
  await until(async () => (await restarted.status()).connected, "the address to work again");

  const gone = await restarted.disconnect();
  assert.deepEqual(gone, { hostname: OWN_HOST, left: false, own: true });
  assert.ok(fake.calls().includes(`tailscale ${socket} funnel --https=443 off`));
  assert.ok(fake.calls().includes(`tailscale ${socket} logout`), "the machine is signed out of the tailnet");
  assert.ok(!existsSync(own), "its state, the machine's key included, is deleted");
  assert.equal(urls.at(-1), null);
});

test("without a Tailscale where God Mode cannot install its own, Connect says what to install", async (t) => {
  dataDirFor(t);
  const funnel = funnelFor(t, () => {}, { findSystem: () => null, findOwn: () => null, installer: () => null });
  const out = await funnel.beginSetup(true);
  assert.equal(out.step, "failed");
  assert.match("error" in out ? out.error : "", /^Tailscale is not installed\. Install .*tailscale\.com\/download/);
});
