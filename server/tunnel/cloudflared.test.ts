import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Tunnel, cloudflaredPaths, configText, installerText, releaseAsset, routedHostname } from "./cloudflared.ts";

test("each system downloads its own cloudflared build, packed only on macOS", () => {
  assert.deepEqual(releaseAsset("darwin", "arm64"), { name: "cloudflared-darwin-arm64.tgz", packed: true });
  assert.deepEqual(releaseAsset("darwin", "x64"), { name: "cloudflared-darwin-amd64.tgz", packed: true });
  assert.deepEqual(releaseAsset("win32", "arm64"), { name: "cloudflared-windows-amd64.exe", packed: false });
  assert.deepEqual(releaseAsset("linux", "x64"), { name: "cloudflared-linux-amd64", packed: false });
  assert.deepEqual(releaseAsset("linux", "arm64"), { name: "cloudflared-linux-arm64", packed: false });
  assert.deepEqual(releaseAsset("linux", "arm"), { name: "cloudflared-linux-arm", packed: false });
  assert.throws(() => releaseAsset("linux", "riscv64"), /no cloudflared build for Linux on riscv64/);
});

test("Linux finds a packaged or Linuxbrew cloudflared before downloading one; macOS looks where it did", () => {
  const own = "/home/me/.paseo/god-mode/bin/cloudflared";
  assert.deepEqual(cloudflaredPaths("linux", own), ["/usr/local/bin/cloudflared", "/usr/bin/cloudflared", "/home/linuxbrew/.linuxbrew/bin/cloudflared", own]);
  assert.deepEqual(cloudflaredPaths("darwin", own), ["/opt/homebrew/bin/cloudflared", "/usr/local/bin/cloudflared", own]);
});

test("the hostname comes out of what `tunnel route dns` says, new or already there", () => {
  assert.equal(routedHostname("2026-11-16T13:24:33Z INF Added CNAME gm.devxpro.net which will route to this tunnel tunnelID=5f54"), "gm.devxpro.net");
  assert.equal(routedHostname("INF gm.Example.com is already configured to route to your tunnel tunnelID=5f54"), "gm.example.com");
  assert.equal(routedHostname("ERR Failed to add route: code: 1003, reason: Failed to create record"), null);
});

test("the config publishes one hostname to the gateway and nothing else", () => {
  const text = configText("5f54a111-0000-4000-8000-000000000000", "gm.devxpro.net", 47860);
  assert.match(text, /^tunnel: 5f54a111-0000-4000-8000-000000000000$/m);
  assert.match(text, /^ {2}- hostname: gm\.devxpro\.net\n {4}service: http:\/\/127\.0\.0\.1:47860$/m);
  assert.match(text, /^ {2}- service: http_status:404$/m, "anything else is a 404");
  assert.match(text, /^no-autoupdate: true$/m);
});

test("Disconnect forgets the tunnel on this Mac: its record, config, credentials and the address", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "god-mode-tunnel-"));
  const before = process.env.GOD_MODE_DATA_DIR;
  process.env.GOD_MODE_DATA_DIR = dir;
  t.after(() => {
    if (before === undefined) delete process.env.GOD_MODE_DATA_DIR;
    else process.env.GOD_MODE_DATA_DIR = before;
    rmSync(dir, { recursive: true, force: true });
  });
  writeFileSync(join(dir, "tunnel.json"), JSON.stringify({ url: "https://gm.example.com", hostname: "gm.example.com", tunnelId: "5f54", name: "god-mode" }));
  const urls: (string | null)[] = [];
  const tunnel = new Tunnel(47999, (url) => urls.push(url));
  // Without its config and credentials the tunnel is known but not run: no cloudflared starts here.
  await tunnel.start();
  assert.equal(tunnel.status().record?.hostname, "gm.example.com");
  assert.equal(tunnel.status().running, false);
  mkdirSync(join(dir, "tunnel"));
  for (const file of ["config.yml", "credentials.json", "cloudflared.pid", "cloudflared.log"]) writeFileSync(join(dir, "tunnel", file), "x");

  assert.deepEqual(await tunnel.disconnect(), { hostname: "gm.example.com" });
  assert.deepEqual([tunnel.status().record, tunnel.status().setup], [null, { step: "idle" }]);
  assert.deepEqual(urls, [null], "the gateway is told there is no address");
  for (const file of ["tunnel.json", "tunnel/config.yml", "tunnel/credentials.json", "tunnel/cloudflared.pid"]) assert.ok(!existsSync(join(dir, file)), file);
  assert.ok(existsSync(join(dir, "tunnel", "cloudflared.log")), "what cloudflared printed stays");
  assert.deepEqual(await tunnel.disconnect(), { hostname: null }, "a second Disconnect has nothing to forget");
});

test("before installing cloudflared, God Mode says how: Homebrew's formula, or Cloudflare's own build from GitHub", () => {
  assert.equal(installerText("/opt/homebrew/bin/brew", "darwin", "arm64"), "God Mode needs cloudflared, Cloudflare's tunnel program, and installs it with Homebrew: brew install cloudflared.");
  assert.match(installerText(null, "darwin", "arm64"), /downloads Cloudflare's latest cloudflared-darwin-arm64\.tgz from github\.com\/cloudflare\/cloudflared into its own folder\.$/);
  assert.match(installerText(null, "linux", "x64"), /cloudflared-linux-amd64 /);
  assert.throws(() => installerText(null, "linux", "riscv64"), /no cloudflared build/);
});
