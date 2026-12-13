// God Mode's other address: Tailscale Funnel publishes the gateway at https://<machine>.<tailnet>.ts.net,
// with no domain of the user's own. It uses one of two Tailscales:
// - the user's own, when there is one (the Mac or Windows app, or a tailscaled that answers on its usual
//   socket): God Mode only turns a funnel on and off in it, and the address is this machine's name;
// - otherwise God Mode's own: the open-source tailscaled in userspace mode, without a VPN and without root,
//   as a machine named god-mode in the user's tailnet. God Mode installs it once the user agrees (Homebrew
//   on a Mac, Tailscale's static build on Linux), runs it while the plugin runs, and signs it in through a
//   link the user opens.
// The first time, Tailscale also answers with a link where the tailnet's admin allows Funnel. Tailscale keeps
// a funnel on by itself. Disconnect turns God Mode's funnel off and nothing else of the user's.
import { type ChildProcess, spawn } from "node:child_process";
import { createWriteStream, existsSync } from "node:fs";
import { chmod, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { arch } from "node:os";
import { join, win32 } from "node:path";
import { run, tail } from "../process.ts";
import { dataDir, readJson, writeJson } from "../store.ts";

export interface FunnelRecord {
  url: string;
  hostname: string;
  port: number;
  /** God Mode runs its own Tailscale for it, rather than using the user's. */
  own?: boolean;
}

export type FunnelSetup =
  | { step: "idle" }
  /** No Tailscale here: how God Mode would install its own, for the user to agree to first. Never kept as the state. */
  | { step: "needs-install"; installer: string }
  | { step: "installing" }
  | { step: "checking" }
  | { step: "signing-in"; loginUrl: string; expiresAt: string }
  | { step: "approving"; approveUrl: string; expiresAt: string }
  | { step: "done"; url: string }
  | { step: "failed"; error: string };

export interface FunnelHealth {
  /** The Tailscale behind the address runs and is signed in. */
  running: boolean;
  /** The funnel to the gateway is on. */
  connected: boolean;
  /** What is wrong, in a sentence for the screen; null while it works. */
  problem: string | null;
}

export interface FunnelStatus extends FunnelHealth {
  record: FunnelRecord | null;
  setup: FunnelSetup;
}

/** What `tailscale status --json` says about this machine. */
export interface Self {
  state: string;
  /** Its name in the tailnet, without the final dot; null without MagicDNS. */
  hostname: string | null;
}

interface Handler {
  Proxy?: string;
  Path?: string;
  Text?: string;
}

/** The part of Tailscale's serve config (`tailscale funnel status --json`) God Mode reads. */
export interface ServeConfig {
  TCP?: Record<string, unknown>;
  Web?: Record<string, { Handlers?: Record<string, Handler> }>;
  AllowFunnel?: Record<string, boolean>;
}

/** The two binaries God Mode's own Tailscale runs from. */
export interface OwnBinaries {
  tailscale: string;
  tailscaled: string;
}

/** What the Funnel looks up and installs; tests hand in stand-ins. */
export interface FunnelHooks {
  /** The command line of the user's Tailscale, if one is installed. */
  findSystem: () => string | null;
  /** The binaries of God Mode's own Tailscale, if installed. */
  findOwn: () => OwnBinaries | null;
  /** How God Mode would install its own Tailscale here, said before it does; null where it cannot. */
  installer: () => string | null;
  /** Installs God Mode's own Tailscale and answers where it is. */
  install: () => Promise<OwnBinaries>;
}

/** A Tailscale command line, and the arguments that point it at God Mode's own daemon when it is that one. */
interface Cli {
  bin: string;
  prefix: string[];
}

/** The ports Funnel can listen on, in the order God Mode tries them. */
export const FUNNEL_PORTS = [443, 8443, 10000];
/** The machine name of God Mode's own Tailscale in the tailnet. */
export const OWN_HOSTNAME = "god-mode";
const MAC_APP = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
const LINUXBREW = "/home/linuxbrew/.linuxbrew/bin";
const BREW = ["/opt/homebrew/bin/brew", "/usr/local/bin/brew"];
const WAIT_MS = 10 * 60_000;
const HEALTH_TTL_MS = 5_000;
const recordFile = () => join(dataDir(), "tailscale.json");
const binDir = () => join(dataDir(), "bin");
/** God Mode's own Tailscale: its state (the machine's key), socket, log and pid. Readable only by the user. */
const ownDir = () => join(dataDir(), "tailscale");
const ownSocket = () => join(ownDir(), "ts.sock");
const ownCli = (bins: OwnBinaries): Cli => ({ bin: bins.tailscale, prefix: [`--socket=${ownSocket()}`] });
const psBinary = () => ["/bin/ps", "/usr/bin/ps"].find((path) => existsSync(path)) ?? "/bin/ps";
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Where the command line of the user's Tailscale may be, in order. On macOS the app carries it in its
 * bundle (the App Store and the Standalone variant alike); the Standalone app's CLI integration and
 * Homebrew's open-source build put one in a bin directory.
 */
export function tailscalePaths(platform: NodeJS.Platform, programFiles = process.env.ProgramFiles ?? "C:\\Program Files"): string[] {
  if (platform === "darwin") return [MAC_APP, "/usr/local/bin/tailscale", "/opt/homebrew/bin/tailscale"];
  if (platform === "win32") return [win32.join(programFiles, "Tailscale", "tailscale.exe")];
  return ["/usr/bin/tailscale", "/usr/local/bin/tailscale", "/usr/sbin/tailscale", `${LINUXBREW}/tailscale`];
}

export function findTailscale(): string | null {
  return tailscalePaths(process.platform).find((path) => existsSync(path)) ?? null;
}

/** Whether a command line belongs to the Tailscale app, which is the user's even while it is signed out or off. */
export const isApp = (bin: string) => bin === MAC_APP || /\\tailscale\.exe$/i.test(bin);

/** Where God Mode's own Tailscale may run from: Homebrew's build on a Mac; on Linux a package's, Linuxbrew's or its own download. */
export function ownPaths(platform: NodeJS.Platform, own: string): OwnBinaries[] {
  const pair = (dir: string, daemonDir = dir) => ({ tailscale: join(dir, "tailscale"), tailscaled: join(daemonDir, "tailscaled") });
  if (platform === "darwin") return [pair("/opt/homebrew/bin"), pair("/usr/local/bin")];
  if (platform === "linux") return [pair("/usr/bin", "/usr/sbin"), pair(LINUXBREW), pair(own)];
  return [];
}

export function findOwn(): OwnBinaries | null {
  return ownPaths(process.platform, binDir()).find((pair) => existsSync(pair.tailscale) && existsSync(pair.tailscaled)) ?? null;
}

/** Tailscale's name for this processor in its static Linux builds, or null where it has none. */
export function linuxArch(cpu: string): string | null {
  return ({ x64: "amd64", arm64: "arm64", arm: "arm", ia32: "386" } as Record<string, string>)[cpu] ?? null;
}

/** What installing God Mode's own Tailscale would do, said before anything is installed; null where it cannot. */
export function ownInstaller(platform: NodeJS.Platform, brew: string | null, cpu: string): string | null {
  const then = "Then you sign in to Tailscale and allow Funnel.";
  if (platform === "darwin" && brew) {
    return `No Tailscale here, so God Mode runs its own, without a VPN, as the machine god-mode in your tailnet. It installs it with Homebrew: brew install tailscale. ${then}`;
  }
  const build = platform === "linux" ? linuxArch(cpu) : null;
  if (build) {
    return `No Tailscale here, so God Mode runs its own, without a VPN, as the machine god-mode in your tailnet. It downloads Tailscale's latest static build for Linux (${build}) from pkgs.tailscale.com into its own folder. ${then}`;
  }
  return null;
}

/** Why God Mode cannot install a Tailscale of its own here. */
const NO_TAILSCALE =
  process.platform === "darwin"
    ? "Tailscale is not installed. Install the Tailscale app from tailscale.com/download and sign in, or install Homebrew so God Mode can run its own, then press Connect again."
    : "Tailscale is not installed. Install it from tailscale.com/download and sign in, then press Connect again.";

async function installOwn(): Promise<OwnBinaries> {
  if (process.platform === "darwin") {
    const brew = BREW.find((path) => existsSync(path));
    if (!brew) throw new Error(NO_TAILSCALE);
    const result = await run(brew, ["install", "tailscale"], { timeoutMs: 10 * 60_000 });
    if (!result.ok) throw new Error(`brew install tailscale failed:\n${tail(result)}`);
  } else {
    // Tailscale's static build: a .tgz with tailscale and tailscaled in a versioned folder.
    const build = linuxArch(arch());
    if (process.platform !== "linux" || !build) throw new Error(NO_TAILSCALE);
    const index = await fetch("https://pkgs.tailscale.com/stable/?mode=json");
    const name = index.ok ? ((await index.json()) as { Tarballs?: Record<string, string> }).Tarballs?.[build] : undefined;
    if (!name) throw new Error(`pkgs.tailscale.com names no static build for ${build}.`);
    const response = await fetch(`https://pkgs.tailscale.com/stable/${name}`);
    if (!response.ok) throw new Error(`Downloading ${name} failed: HTTP ${response.status}`);
    const unpack = join(binDir(), "tailscale-unpack");
    await rm(unpack, { recursive: true, force: true });
    await mkdir(unpack, { recursive: true, mode: 0o700 });
    const archive = join(unpack, name);
    await writeFile(archive, Buffer.from(await response.arrayBuffer()), { mode: 0o600 });
    const unpacked = await run("tar", ["-xzf", archive, "-C", unpack]);
    if (!unpacked.ok) throw new Error(`Unpacking ${name} failed:\n${tail(unpacked)}`);
    const folder = (await readdir(unpack, { withFileTypes: true })).find((entry) => entry.isDirectory())?.name;
    if (!folder) throw new Error(`${name} holds no folder.`);
    for (const file of ["tailscale", "tailscaled"]) {
      await rename(join(unpack, folder, file), join(binDir(), file));
      await chmod(join(binDir(), file), 0o755);
    }
    await rm(unpack, { recursive: true, force: true });
  }
  const found = findOwn();
  if (!found) throw new Error("Tailscale was installed but is not where God Mode looks for it.");
  return found;
}

export function readSelf(text: string): Self {
  const status = JSON.parse(text) as { BackendState?: unknown; Self?: { DNSName?: unknown } };
  const name = typeof status.Self?.DNSName === "string" ? status.Self.DNSName.replace(/\.$/, "").toLowerCase() : "";
  return { state: typeof status.BackendState === "string" ? status.BackendState : "Unknown", hostname: name || null };
}

/** Why a Tailscale cannot carry the address right now, in a sentence; null when it can. */
export function selfProblem(self: Self, own = false): string | null {
  if (self.state === "NeedsLogin") return own ? "God Mode's Tailscale is signed out of your tailnet. Press Turn on and sign in again." : "Tailscale is signed out. Open Tailscale and sign in.";
  if (self.state === "NeedsMachineAuth") return "Tailscale waits for the tailnet's admin to approve this machine.";
  if (self.state !== "Running") return own ? "God Mode's Tailscale is not connected yet." : "Tailscale is not connected. Open Tailscale and turn it on.";
  if (!self.hostname) return "This machine has no name in the tailnet. Turn on MagicDNS in Tailscale's admin console, under DNS.";
  return null;
}

export function readServeConfig(text: string): ServeConfig {
  const trimmed = text.trim();
  return trimmed && trimmed !== "null" ? (JSON.parse(trimmed) as ServeConfig) : {};
}

const bare = (target: string | undefined) => (target ?? "").replace(/\/+$/, "");

/** Whether a port of this machine serves the gateway, and only the gateway. */
function servesGateway(config: ServeConfig, hostname: string, port: number, target: string): boolean {
  const handlers = Object.entries(config.Web?.[`${hostname}:${port}`]?.Handlers ?? {});
  return handlers.length === 1 && handlers[0]?.[0] === "/" && bare(handlers[0][1].Proxy) === bare(target);
}

/**
 * The Funnel port for the gateway: the one it had while that is still free or the gateway's, else the
 * first free one. Null when Tailscale serves something else on all three: God Mode never takes over a
 * port the user set up for something of their own.
 */
export function pickPort(config: ServeConfig, hostname: string, target: string, preferred?: number): number | null {
  const free = (port: number) => !config.TCP?.[String(port)] && !config.Web?.[`${hostname}:${port}`];
  const order = preferred ? [preferred, ...FUNNEL_PORTS.filter((port) => port !== preferred)] : FUNNEL_PORTS;
  return order.find((port) => free(port) || servesGateway(config, hostname, port, target)) ?? null;
}

/** Whether the funnel to the gateway is on: the port serves the gateway, and to the internet. */
export function published(config: ServeConfig, hostname: string, port: number, target: string): boolean {
  return servesGateway(config, hostname, port, target) && config.AllowFunnel?.[`${hostname}:${port}`] === true;
}

export const funnelUrl = (hostname: string, port: number) => (port === 443 ? `https://${hostname}` : `https://${hostname}:${port}`);

/** A failed `tailscale funnel`, for the screen: what Tailscale said, with the fix it needs where one is known. */
export function funnelError(output: string, timedOut: boolean): string {
  if (timedOut) return "Allowing Funnel did not finish in ten minutes. Press Connect again.";
  const said = tail({ ok: false, code: null, stdout: output, stderr: "" }, 6);
  if (/flag provided but not defined/i.test(output)) return "This Tailscale is too old for God Mode's funnel. Update Tailscale, then press Connect again.";
  if (/access denied|permission denied|operator/i.test(output)) {
    return `Tailscale would not change its settings for this user. On Linux, allow it once with: sudo tailscale set --operator=$USER. Then press Connect again.\n${said}`;
  }
  return `Turning on the funnel failed:\n${said}`;
}

/** A failed sign-in of God Mode's own Tailscale (`tailscale up`), for the screen. */
export function loginError(output: string, timedOut: boolean): string {
  if (timedOut) return "Signing in to Tailscale did not finish in ten minutes. Press Connect again.";
  return `Signing in to Tailscale failed:\n${tail({ ok: false, code: null, stdout: output, stderr: "" }, 6)}`;
}

export class Funnel {
  private record: FunnelRecord | null = null;
  private setupState: FunnelSetup = { step: "idle" };
  /** A command waiting for the user: a sign-in or allowing Funnel. */
  private waiting: ChildProcess | null = null;
  /** God Mode's own tailscaled, while it runs. */
  private daemon: ChildProcess | null = null;
  private restarts = 0;
  private restartTimer: NodeJS.Timeout | null = null;
  private stopping = false;
  private health: { at: number; value: FunnelHealth } | null = null;
  /** Counts setups: a setup that Disconnect or a newer setup replaced leaves the state alone. */
  private attempt = 0;
  private readonly port: number;
  private readonly onUrl: (url: string | null) => void;
  private readonly hooks: FunnelHooks;

  constructor(port: number, onUrl: (url: string | null) => void, hooks: Partial<FunnelHooks> = {}) {
    this.port = port;
    this.onUrl = onUrl;
    this.hooks = {
      findSystem: findTailscale,
      findOwn,
      installer: () => ownInstaller(process.platform, BREW.find((path) => existsSync(path)) ?? null, arch()),
      install: installOwn,
      ...hooks,
    };
  }

  /** Picks up the address from an earlier run, and starts God Mode's own Tailscale when the address is on it. */
  async start(): Promise<void> {
    this.record = await readJson<FunnelRecord | null>(recordFile(), null);
    if (!this.record) return;
    this.onUrl(this.record.url);
    const bins = this.record.own ? this.hooks.findOwn() : null;
    if (bins) await this.runDaemon(bins);
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.attempt += 1;
    this.waiting?.kill();
    await this.stopDaemon();
  }

  /** Whether this address is in use or being set up: then the other one waits. */
  active(): boolean {
    return this.record !== null || this.busy();
  }

  /** The address, its setup, and whether it works, asked of Tailscale at most every few seconds. */
  async status(): Promise<FunnelStatus> {
    const record = this.record;
    const base = { record, setup: this.setupState };
    if (!record) return { ...base, running: false, connected: false, problem: null };
    if (!this.health || this.health.at < Date.now() - HEALTH_TTL_MS) this.health = { at: Date.now(), value: await this.check(record) };
    return { ...base, ...this.health.value };
  }

  /**
   * Connect, or Turn on for an address that stopped working. Without a Tailscale here and without the
   * user's yes (`confirmed`) it installs nothing and answers how it would install God Mode's own. Answers
   * once it is done, or as soon as a step takes long or waits for the user (installing, a link to sign in
   * or to allow Funnel); the rest follows behind, and the screen follows it in the status.
   */
  async beginSetup(confirmed = false): Promise<FunnelSetup> {
    if (this.busy()) return this.setupState;
    const mine = ++this.attempt;
    this.health = null;
    let reachedUser: () => void = () => {};
    const atUser = new Promise<void>((resolve) => {
      reachedUser = resolve;
    });
    const set = (state: FunnelSetup) => {
      if (mine !== this.attempt) return;
      this.setupState = state;
      if (state.step === "installing" || state.step === "signing-in" || state.step === "approving") reachedUser();
    };
    const flow = this.connect(mine, confirmed, set).catch(async (error: Error) => {
      set({ step: "failed", error: String(error?.message ?? error) });
      // A Tailscale of its own that did not get as far as an address does not keep running.
      if (mine === this.attempt && !this.record?.own) await this.stopDaemon();
      return undefined;
    });
    return Promise.race([flow.then((reply) => reply ?? this.setupState), atUser.then(() => this.setupState)]);
  }

  /**
   * Disconnect: turns God Mode's funnel off and forgets the address here. With God Mode's own Tailscale it
   * also signs that machine out and deletes its state. `left` says the funnel in the user's Tailscale may
   * still be on, because Tailscale could not be asked.
   */
  async disconnect(): Promise<{ hostname: string | null; left: boolean; own: boolean }> {
    const record = this.record;
    this.attempt += 1;
    this.waiting?.kill();
    this.record = null;
    this.health = null;
    this.setupState = { step: "idle" };
    let left = false;
    const own = record?.own === true;
    if (own || (!record && this.daemon)) {
      const bins = this.hooks.findOwn();
      if (bins && this.daemon) {
        const cli = ownCli(bins);
        if (record) await run(cli.bin, [...cli.prefix, "funnel", `--https=${record.port}`, "off"], { timeoutMs: 30_000 });
        await run(cli.bin, [...cli.prefix, "logout"], { timeoutMs: 30_000 });
      }
      await this.stopDaemon();
      await rm(ownDir(), { recursive: true, force: true });
    } else if (record) {
      const bin = this.hooks.findSystem();
      if (bin) await run(bin, ["funnel", `--https=${record.port}`, "off"], { timeoutMs: 30_000 });
      const config = bin ? await this.config({ bin, prefix: [] }).catch(() => null) : null;
      left = config === null || published(config, record.hostname, record.port, this.target());
    }
    await rm(recordFile(), { force: true });
    this.onUrl(null);
    return { hostname: record?.hostname ?? null, left, own };
  }

  private busy(): boolean {
    return ["installing", "checking", "signing-in", "approving"].includes(this.setupState.step);
  }

  private target(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  /** The whole setup, step by step. Answers needs-install when it stops to ask; throws when it fails. */
  private async connect(mine: number, confirmed: boolean, set: (state: FunnelSetup) => void): Promise<FunnelSetup | undefined> {
    set({ step: "checking" });
    // An address on God Mode's own Tailscale stays on it, so Turn on keeps the same address.
    let cli = this.record?.own ? null : await this.systemCli();
    let own = false;
    if (!cli) {
      own = true;
      let bins = this.hooks.findOwn();
      if (!bins) {
        const installer = this.hooks.installer();
        if (!installer) throw new Error(NO_TAILSCALE);
        if (!confirmed) {
          set({ step: "idle" });
          return { step: "needs-install", installer };
        }
        set({ step: "installing" });
        bins = await this.hooks.install();
      }
      cli = await this.startOwn(bins);
      if (mine !== this.attempt) return undefined;
      // Signed in already, `up` answers at once; otherwise it prints Tailscale's sign-in link and waits.
      const login = await this.watch(cli, ["up", "--reset", `--hostname=${OWN_HOSTNAME}`, "--accept-dns=false"], loginError);
      if (login.link) set({ step: "signing-in", loginUrl: login.link, expiresAt: new Date(Date.now() + WAIT_MS).toISOString() });
      await login.done;
      if (mine !== this.attempt) return undefined;
      set({ step: "checking" });
    }
    const self = await this.self(cli);
    const problem = selfProblem(self, own);
    if (problem) throw new Error(problem);
    const hostname = self.hostname as string;
    const port = pickPort(await this.config(cli), hostname, this.target(), this.record?.port);
    if (port === null) throw new Error(`Tailscale already serves something else on ports 443, 8443 and 10000 of ${hostname}. Free one of them, then press Connect again.`);
    const funnel = await this.watch(cli, ["funnel", "--bg", "--yes", `--https=${port}`, this.target()], funnelError);
    if (funnel.link) set({ step: "approving", approveUrl: funnel.link, expiresAt: new Date(Date.now() + WAIT_MS).toISOString() });
    await funnel.done;
    if (mine !== this.attempt) return undefined;
    await this.finish(hostname, port, own);
    return undefined;
  }

  /**
   * The user's own Tailscale, if there is one: the app, which counts even while it is signed out or off,
   * or a command line whose tailscaled answers on its usual socket. Null means God Mode runs its own.
   */
  private async systemCli(): Promise<Cli | null> {
    const bin = this.hooks.findSystem();
    if (!bin) return null;
    const cli = { bin, prefix: [] };
    if (isApp(bin)) return cli;
    return (await this.self(cli).then(
      () => true,
      () => false,
    ))
      ? cli
      : null;
  }

  /** Starts God Mode's own tailscaled if it is not running, and waits until it answers on its socket. */
  private async startOwn(bins: OwnBinaries): Promise<Cli> {
    await this.runDaemon(bins);
    const cli = ownCli(bins);
    for (let i = 0; i < 50; i += 1) {
      if (await this.self(cli).then(
        () => true,
        () => false,
      ))
        return cli;
      await sleep(200);
    }
    throw new Error("God Mode's Tailscale did not start. Press Connect again.");
  }

  /** Runs God Mode's own tailscaled in userspace mode, and restarts it, a little later each time, whenever it stops. */
  private async runDaemon(bins: OwnBinaries): Promise<void> {
    if (this.daemon || this.stopping) return;
    await mkdir(ownDir(), { recursive: true, mode: 0o700 });
    await this.stopStray();
    if (this.daemon || this.stopping) return;
    const log = createWriteStream(join(ownDir(), "tailscaled.log"), { flags: "a", mode: 0o600 });
    const child = spawn(bins.tailscaled, ["--tun=userspace-networking", `--statedir=${ownDir()}`, `--socket=${ownSocket()}`, "--port=0"], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.daemon = child;
    await writeFile(join(ownDir(), "tailscaled.pid"), `${child.pid}\n`, { mode: 0o600 });
    child.stdout?.on("data", (chunk) => log.write(chunk));
    child.stderr?.on("data", (chunk) => log.write(chunk));
    child.on("error", (error) => log.write(`[god-mode] tailscaled did not start: ${error.message}\n`));
    child.on("close", () => {
      log.end();
      // One that stop or Disconnect ended, or that a newer one replaced, is not restarted.
      if (this.daemon !== child) return;
      this.daemon = null;
      if (this.stopping || !(this.record?.own || this.busy())) return;
      const delay = Math.min(60_000, 1000 * 2 ** this.restarts);
      this.restarts += 1;
      this.restartTimer = setTimeout(() => void this.runDaemon(bins), delay);
    });
  }

  private async stopDaemon(): Promise<void> {
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = null;
    const child = this.daemon;
    this.daemon = null;
    if (child && child.exitCode === null) {
      const exited = new Promise((resolve) => child.once("close", resolve));
      child.kill();
      await Promise.race([exited, sleep(5000)]);
    }
    await rm(join(ownDir(), "tailscaled.pid"), { force: true });
  }

  /** A tailscaled of God Mode's own left from an earlier run is stopped first: one daemon per state. */
  private async stopStray(): Promise<void> {
    const pid = Number((await readFile(join(ownDir(), "tailscaled.pid"), "utf8").catch(() => "")).trim());
    if (!pid) return;
    const command = await run(psBinary(), ["-o", "command=", "-p", String(pid)]);
    if (command.ok && command.stdout.includes("tailscaled") && command.stdout.includes(ownSocket())) {
      try {
        process.kill(pid);
      } catch {
        // Already gone.
      }
      await sleep(500);
    }
  }

  private async finish(hostname: string, port: number, own: boolean): Promise<void> {
    const record: FunnelRecord = { url: funnelUrl(hostname, port), hostname, port, ...(own ? { own: true } : {}) };
    await writeJson(recordFile(), record);
    this.record = record;
    this.health = null;
    this.setupState = { step: "done", url: record.url };
    this.onUrl(record.url);
  }

  private async check(record: FunnelRecord): Promise<FunnelHealth> {
    let cli: Cli;
    if (record.own) {
      const bins = this.hooks.findOwn();
      if (!bins) return { running: false, connected: false, problem: "God Mode's Tailscale is not installed here any more. Disconnect, then connect Tailscale again." };
      if (!this.daemon) return { running: false, connected: false, problem: "God Mode's Tailscale is not running; God Mode starts it again on its own." };
      cli = ownCli(bins);
    } else {
      const bin = this.hooks.findSystem();
      if (!bin) return { running: false, connected: false, problem: "Tailscale is not installed here any more." };
      cli = { bin, prefix: [] };
    }
    let self: Self;
    try {
      self = await this.self(cli);
    } catch (error) {
      return { running: false, connected: false, problem: (error as Error).message };
    }
    const problem = selfProblem(self, record.own === true);
    if (problem) return { running: false, connected: false, problem };
    if (self.hostname !== record.hostname) {
      return { running: true, connected: false, problem: `This machine is ${self.hostname} in Tailscale now. Turn on gives God Mode that address, and Claude and ChatGPT then connect again.` };
    }
    const config = await this.config(cli).catch(() => null);
    if (!config) return { running: true, connected: false, problem: "Tailscale did not say what it serves." };
    return published(config, record.hostname, record.port, this.target())
      ? { running: true, connected: true, problem: null }
      : { running: true, connected: false, problem: "God Mode's funnel is off in Tailscale. Press Turn on." };
  }

  private async self(cli: Cli): Promise<Self> {
    const result = await run(cli.bin, [...cli.prefix, "status", "--json"], { timeoutMs: 15_000 });
    try {
      // Signed out, it still prints its state; only an unreachable Tailscale prints none.
      return readSelf(result.stdout);
    } catch {
      throw new Error("Tailscale is not running. Open Tailscale and sign in.");
    }
  }

  private async config(cli: Cli): Promise<ServeConfig> {
    const result = await run(cli.bin, [...cli.prefix, "funnel", "status", "--json"], { timeoutMs: 15_000 });
    if (!result.ok) throw new Error(`Tailscale did not say what it serves:\n${tail(result, 6)}`);
    return readServeConfig(result.stdout);
  }

  /**
   * A Tailscale command that may print a link for the user and then wait for them: resolves with the link
   * if it prints one, or with none once it is done; `done` settles when the command succeeds or fails.
   */
  private watch(cli: Cli, args: string[], failure: (output: string, timedOut: boolean) => string): Promise<{ link: string | null; done: Promise<void> }> {
    return new Promise((answer) => {
      const child = spawn(cli.bin, [...cli.prefix, ...args], { stdio: ["ignore", "pipe", "pipe"] });
      this.waiting = child;
      let output = "";
      let answered = false;
      let timedOut = false;
      let settle: (error?: Error) => void = () => {};
      const done = new Promise<void>((resolve, reject) => {
        settle = (error) => (error ? reject(error) : resolve());
      });
      done.catch(() => {});
      const reply = (link: string | null) => {
        if (answered) return;
        answered = true;
        answer({ link, done });
      };
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill();
      }, WAIT_MS);
      const read = (chunk: Buffer) => {
        output += chunk;
        const link = /https:\/\/login\.tailscale\.com\/\S+/.exec(output)?.[0];
        if (link) reply(link);
      };
      child.stdout?.on("data", read);
      child.stderr?.on("data", read);
      child.on("error", (error) => {
        clearTimeout(timer);
        reply(null);
        settle(error);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (this.waiting === child) this.waiting = null;
        reply(null);
        settle(code === 0 ? undefined : new Error(failure(output, timedOut)));
      });
    });
  }
}
