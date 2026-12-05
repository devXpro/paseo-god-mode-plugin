import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHostTarget } from "@getpaseo/protocol/host-target";
import { hostConnection, sourceKeyOf } from "./macs.ts";

// The app's registry as Paseo 0.19 stores it; the key is made up.
const KEY = "dGhpcyBpcyBub3QgYSByZWFsIGtleSwganVzdCA0NCBjaA==";
const relay = { id: "relay:wss:relay.example.com:443", type: "relay", relayEndpoint: "relay.example.com:443", useTls: true, daemonPublicKeyB64: KEY, minimumSecurityMode: "protected" };
const registry = (hosts: unknown[]) => JSON.stringify(hosts);
const main = { serverId: "srv_main", label: "Work-MacBook-Pro", connections: [{ id: "direct:localhost:6767", type: "directTcp", endpoint: "localhost:6767", useTls: false }], preferredConnectionId: "direct:localhost:6767" };
const anna = { serverId: "srv_anna", label: "Anna’s MacBook Pro", connections: [relay], preferredConnectionId: relay.id };

test("a relay connection becomes the relay link Paseo's host add takes, and Paseo reads it back the same", () => {
  const connection = hostConnection(registry([main, anna]), "srv_anna");
  assert.equal(connection, `relay://relay.example.com:443/srv_anna?key=${encodeURIComponent(KEY)}&ssl=true&security=protected`);
  const target = parseHostTarget(connection as string);
  assert.equal(target.kind, "socket");
  assert.equal(target.offer?.serverId, "srv_anna");
  assert.equal(target.offer?.daemonPublicKeyB64, KEY);
  assert.deepEqual(target.offer?.relay, { endpoint: "relay.example.com:443", useTls: true });
  assert.equal(target.offer?.minimumSecurityMode, "protected");
});

test("a direct connection becomes tcp://, with TLS and a password when the app keeps them", () => {
  const lan = { serverId: "srv_lan", label: "Studio", connections: [{ id: "d", type: "directTcp", endpoint: "192.168.1.20:6767", useTls: true, password: "p w" }], preferredConnectionId: "d" };
  const connection = hostConnection(registry([lan]), "srv_lan");
  assert.equal(connection, "tcp://192.168.1.20:6767?ssl=true&password=p+w");
  assert.equal(parseHostTarget(connection as string).password, "p w");
  assert.equal(hostConnection(registry([main]), "srv_main"), "tcp://localhost:6767");
});

test("the daemon's password the app keeps beside the connections goes with any of them", () => {
  const guarded = { ...anna, password: "s3cret" };
  assert.equal(parseHostTarget(hostConnection(registry([guarded]), anna.serverId) as string).password, "s3cret");
  const lan = { serverId: "srv_lan", password: "s3cret", connections: [{ id: "d", type: "directTcp", endpoint: "192.168.1.20:6767" }], preferredConnectionId: "d" };
  assert.equal(hostConnection(registry([lan]), "srv_lan"), "tcp://192.168.1.20:6767?password=s3cret");
});

test("the app's preferred connection goes first, and one God Mode cannot use is passed over", () => {
  const both = { ...anna, connections: [{ id: "d", type: "directTcp", endpoint: "10.0.0.5:6767" }, relay], preferredConnectionId: relay.id };
  assert.match(hostConnection(registry([both]), anna.serverId) as string, /^relay:\/\//);
  const socketFirst = { ...anna, connections: [{ id: "s", type: "directSocket", path: "/tmp/paseo.sock" }, relay], preferredConnectionId: "s" };
  assert.match(hostConnection(registry([socketFirst]), anna.serverId) as string, /^relay:\/\//);
});

test("no registry, a broken one, an unknown Mac or no usable connection give null", () => {
  assert.equal(hostConnection(null, "srv_x"), null);
  assert.equal(hostConnection("{not json", "srv_x"), null);
  assert.equal(hostConnection(JSON.stringify({ hosts: [] }), "srv_x"), null);
  assert.equal(hostConnection(registry([anna]), "srv_other"), null);
  assert.equal(hostConnection(registry([{ ...anna, connections: [{ id: "s", type: "directSocket" }] }]), anna.serverId), null);
  assert.equal(hostConnection(registry([{ ...anna, connections: [{ ...relay, daemonPublicKeyB64: "" }] }]), anna.serverId), null, "a relay without a key");
  assert.equal(hostConnection(registry([null, 3, anna]), anna.serverId)?.startsWith("relay://"), true, "junk entries are skipped");
});

test("Connect pressed again registers under the same source key", () => {
  assert.equal(sourceKeyOf("srv_anna"), "god-mode:srv_anna");
});
