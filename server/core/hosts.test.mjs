// Run with: node --test core/
// The user's Macs: which Mac a name reaches, how list_hosts tells them apart, and how an answer
// from another Mac is marked. The route itself needs two daemons: see docs/development.md.
import assert from "node:assert/strict";
import { test } from "node:test";
import { pickMac } from "./paseo.mjs";
import { fromMac, hostsResult, hostState, toMac } from "./text.mjs";

const NOW = Date.parse("2026-12-05T18:00:00Z");
const SELF = { serverId: "srv_main", label: "Work MacBook Pro" };
const host = (fields) => ({
  registrationId: "hr_1",
  serverId: "srv_anna",
  label: "Anna’s MacBook Pro",
  source: { id: "god-mode", key: "god-mode" },
  metadata: {},
  enabled: true,
  status: "online",
  targetDescription: "relay",
  lastOnlineAt: "2026-12-05T17:59:00Z",
  nextRetryAt: null,
  error: null,
  ...fields,
});
const daemonWith = (hosts) => ({ listHosts: async () => ({ self: SELF, hosts }) });

test("a Mac is reached by its name, or by words its name has", async () => {
  const client = daemonWith([host({})]);
  for (const said of ["Anna’s MacBook Pro", "Anna's MacBook Pro", "anna", "Anna MacBook"]) {
    const { mac } = await pickMac(client, said);
    assert.equal(mac?.name, "Anna’s MacBook Pro", said);
    assert.equal(mac.main, false);
    assert.equal(mac.serverId, "srv_anna");
  }
  const { mac } = await pickMac(client, "Work MacBook Pro");
  assert.equal(mac.main, true, "the main Mac by its own name");
});

test("a word every Mac's name has never picks one, even when only the main Mac is there", async () => {
  for (const said of ["Mac B", "second Mac", "Anna's laptop"]) {
    const { ask } = await pickMac(daemonWith([]), said);
    assert.equal(ask?.data.needs_clarification.kind, "host", said);
  }
  const { ask } = await pickMac(daemonWith([host({})]), "Mac B");
  assert.deepEqual(ask.data.needs_clarification.candidates, ["Work MacBook Pro", "Anna’s MacBook Pro"]);
});

test("a name no Mac has asks, listing every Mac so the assistant can map the user's words", async () => {
  const { ask } = await pickMac(daemonWith([host({})]), "ноутбук Анны");
  assert.equal(ask.data.needs_clarification.kind, "host");
  assert.deepEqual(ask.data.needs_clarification.candidates, ["Work MacBook Pro", "Anna’s MacBook Pro"]);
  assert.match(ask.text, /No Mac is called "ноутбук Анны", so nothing was done/);
  assert.match(ask.text, /Work MacBook Pro \(main\), Anna’s MacBook Pro/);
  assert.doesNotMatch(ask.text, /Connect on God Mode's screen/, "another Mac is already connected");
});

test("with no other Mac connected, the question says how to add one", async () => {
  const { ask } = await pickMac(daemonWith([]), "Anna");
  assert.deepEqual(ask.data.needs_clarification.candidates, ["Work MacBook Pro"]);
  assert.match(ask.text, /added with Connect on God Mode's screen/);
});

test("a name two Macs fit equally asks which one", async () => {
  const twins = [host({}), host({ registrationId: "hr_2", serverId: "srv_studio", label: "Studio MacBook Pro" })];
  const { ask } = await pickMac(daemonWith(twins), "MacBook");
  assert.equal(ask.data.needs_clarification.kind, "host");
  assert.match(ask.text, /Several Macs could match "MacBook"/);
});

test("a host Paseo has not reached yet is named by what it has", () => {
  assert.equal(toMac(host({ label: null })).name, "srv_anna");
  assert.equal(toMac(host({ label: null, serverId: null })).name, "hr_1");
  assert.equal(toMac(host({ status: "error", error: { code: "authentication_failed", message: "the key changed" } })).error, "the key changed");
});

test("a Mac's state says whether it can be reached, and since when it sleeps", () => {
  const mac = (fields) => toMac(host(fields));
  assert.equal(hostState(mac({}), NOW), "online");
  assert.equal(hostState(mac({ status: "offline", lastOnlineAt: "2026-12-05T15:00:00Z" }), NOW), "offline: probably asleep or disconnected, last online 3 h ago");
  assert.equal(hostState(mac({ status: "offline", lastOnlineAt: null }), NOW), "offline: probably asleep or disconnected");
  assert.match(hostState(mac({ status: "connecting" }), NOW), /^offline: Paseo is trying to reach it/);
  assert.equal(hostState(mac({ status: "error", error: { code: "x", message: "the key changed" } }), NOW), "unreachable: the key changed");
  assert.equal(hostState(mac({ status: "disabled" }), NOW), "switched off in Paseo");
});

test("list_hosts names every Mac, the main one first, with its state", () => {
  const macs = [
    { name: SELF.label, main: true, serverId: SELF.serverId, status: "online", lastOnlineAt: null, error: null },
    toMac(host({ status: "offline", lastOnlineAt: "2026-12-05T15:00:00Z" })),
  ];
  const { text, data } = hostsResult(macs, NOW);
  assert.equal(
    text,
    [
      "2 Macs:",
      "- Work MacBook Pro (main): online",
      "- Anna’s MacBook Pro: offline: probably asleep or disconnected, last online 3 h ago",
      "Every other tool takes a Mac's name as host; leave host out for the main Mac.",
    ].join("\n"),
  );
  assert.deepEqual(data.hosts, [
    { name: "Work MacBook Pro", main: true, status: "online", last_online_at: null, last_online_ago: null, error: null },
    { name: "Anna’s MacBook Pro", main: false, status: "offline", last_online_at: "2026-12-05T15:00:00Z", last_online_ago: "3 h ago", error: null },
  ]);
  assert.match(hostsResult(macs.slice(0, 1), NOW).text, /^1 Mac:[\s\S]*No other Mac is connected/);
});

test("an answer from another Mac starts with its name and carries it", () => {
  assert.deepEqual(fromMac({ text: "2 chats.", data: { total: 2 } }, "Anna’s MacBook Pro"), {
    text: "On Anna’s MacBook Pro: 2 chats.",
    data: { total: 2, host: "Anna’s MacBook Pro" },
  });
  assert.deepEqual(fromMac("plain", "Studio"), { text: "On Studio: plain", data: { host: "Studio" } });
  const failed = fromMac({ error: "no commands" }, "Studio");
  assert.equal(failed.error, "On Studio: no commands");
  const images = fromMac({ text: "1 image.", data: {}, meta: { "god-mode/images": { images: [] } } }, "Studio");
  assert.deepEqual(images.meta, { "god-mode/images": { images: [] } }, "the widget's images stay");
});
