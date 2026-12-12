// Run with: node --test core/
// Plugin arguments that name a chat (chatArgs): God Mode settles what the user said (a name, the
// start of an id) into the chat's full id before the plugin is called, the way every chat tool
// does, and leaves every other argument and every plugin without the key exactly as before.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCapabilities, signature } from "./capabilities.mjs";
import { pluginActionOn, pluginReadOn } from "./paseo.mjs";

const NOW = Date.now();
const at = (minutes) => new Date(NOW - minutes * 60_000).toISOString();
const SECRET = "test-secret";

const chat = (id, title, fields = {}) => ({ id, title, project: "lab", status: "idle", minutes: 30, archived: false, ...fields });
const FLEET = chat("9f1c2d3e-0000-4000-8000-000000000001", "Fleet map", { minutes: 5 });
const BUDGET = chat("2b3c4d5e-0000-4000-8000-000000000002", "Budget export", { minutes: 50 });
const TWIN_A = chat("3c4d5e6f-0000-4000-8000-000000000003", "Release notes", { minutes: 10 });
const TWIN_B = chat("4d5e6f70-0000-4000-8000-000000000004", "Release notes", { minutes: 20, status: "running" });

// A plugin that tells a chat's account: one read and one confirmed action naming a chat, and a
// read whose argument only looks like one.
function describe({ chatArgs = ["agentId"] } = {}) {
  const agentId = { type: "string", minLength: 1, description: "The chat's full id" };
  return {
    schema: "paseo.capabilities/1",
    title: "Accounts",
    summary: "Which account a chat runs on.",
    operations: [
      {
        id: "chat_account",
        kind: "read",
        method: "acc.chat",
        title: "A chat's account",
        input: { type: "object", properties: { agentId }, required: ["agentId"] },
        output: { fields: ["account", "title"] },
        outcome: { error: "error" },
        ...(chatArgs ? { chatArgs } : {}),
      },
      {
        id: "move_check",
        kind: "read",
        method: "acc.check",
        title: "Can it move",
        input: { type: "object", properties: { agentId, account: { type: "string" } }, required: ["agentId", "account"] },
        outcome: { error: "error" },
        ...(chatArgs ? { chatArgs } : {}),
      },
      {
        id: "switch_chat",
        kind: "action",
        method: "acc.switch",
        title: "Move a chat",
        input: { type: "object", properties: { agentId, account: { type: "string" } }, required: ["agentId", "account"] },
        risk: "disruptive",
        confirm: "always",
        confirmText: "Move {target.title} to {account}.",
        target: { read: "move_check", args: { agentId: "agentId", account: "account" }, show: ["title"] },
        outcome: { error: "error" },
        ...(chatArgs ? { chatArgs } : {}),
      },
      {
        id: "note",
        kind: "read",
        method: "acc.note",
        title: "A note by key",
        input: { type: "object", properties: { key: { type: "string" } } },
      },
    ],
  };
}

// The daemon: plugins as listPlugins and invokePluginRpc answer them, chats as fetchAgents and
// fetchAgent do (an id or the start of one; several matches refused). Every call is recorded.
function fakeDaemon(chats, { capabilities = describe(), extra = {} } = {}) {
  const calls = { rpc: [], fetchAgents: 0, fetchAgent: [] };
  const titles = new Map(chats.map((c) => [c.id, c.title]));
  const agent = (c) => ({
    agent: {
      id: c.id,
      title: c.title,
      status: c.status,
      requiresAttention: false,
      attentionReason: null,
      pendingPermissions: [],
      updatedAt: at(c.minutes),
      createdAt: at(c.minutes + 60),
      archivedAt: c.archived ? at(c.minutes) : null,
      cwd: `/Users/r/${c.project}`,
      workspaceId: `wks_${c.id.slice(0, 8)}`,
      provider: "claude",
      currentModeId: "default",
    },
    project: { projectName: c.project, workspaceName: c.project },
  });
  const rpc = {
    "meta.describe": () => capabilities,
    "acc.chat": ({ agentId }) => (titles.has(agentId) ? { account: "work", title: titles.get(agentId), error: "" } : { account: "", title: "", error: "no chat has exactly this id" }),
    "acc.check": ({ agentId }) => (titles.has(agentId) ? { title: titles.get(agentId), error: "" } : { title: "", error: "unknown chat" }),
    "acc.switch": ({ agentId, account }) => ({ moved: agentId, to: account, error: "" }),
    "acc.note": ({ key }) => ({ key }),
    ...extra,
  };
  return {
    calls,
    chats,
    async listPlugins() {
      return [{ id: "acc", name: "Accounts", status: "running", enabled: true, path: "/plugins/acc" }];
    },
    async invokePluginRpc(pluginId, method, input) {
      if (method !== "meta.describe") calls.rpc.push([method, input]);
      return rpc[method](input);
    },
    async fetchAgents() {
      calls.fetchAgents += 1;
      return { entries: [...chats].filter((c) => !c.archived).sort((a, b) => a.minutes - b.minutes).map(agent) };
    },
    async fetchAgent(identifier) {
      calls.fetchAgent.push(identifier);
      const found = chats.filter((c) => c.id.startsWith(identifier));
      if (found.length > 1) throw new Error(`Agent identifier "${identifier}" is ambiguous`);
      return found.length === 1 ? agent(found[0]) : null;
    },
    async fetchWorkspaces() {
      return { entries: [], pageInfo: { nextCursor: null, prevCursor: null, hasMore: false } };
    },
  };
}

const ALL = [FLEET, BUDGET, TWIN_A, TWIN_B];

// ---- the contract --------------------------------------------------------------------------------

test("chatArgs names the offered text arguments that are chats; anything else costs only the key", () => {
  const good = parseCapabilities(describe());
  assert.equal(good.invalid, undefined);
  const byId = Object.fromEntries(good.capabilities.operations.map((op) => [op.id, op]));
  assert.deepEqual(byId.chat_account.chatArgs, ["agentId"]);
  assert.deepEqual(byId.switch_chat.chatArgs, ["agentId"]);
  assert.deepEqual(byId.note.chatArgs, []);
  assert.deepEqual(good.capabilities.skipped, []);

  const raw = describe();
  raw.operations[0].chatArgs = ["agentId", "missing"];
  raw.operations[1].chatArgs = "agentId";
  raw.operations[2].fixed = { force: true };
  raw.operations[2].chatArgs = ["force"];
  raw.operations[3].input.properties.count = { type: "integer" };
  raw.operations[3].chatArgs = ["count"];
  const bad = parseCapabilities(raw);
  const ops = Object.fromEntries(bad.capabilities.operations.map((op) => [op.id, op]));
  assert.deepEqual(Object.keys(ops).sort(), ["chat_account", "move_check", "note", "switch_chat"], "every operation stays");
  assert.deepEqual(ops.chat_account.chatArgs, ["agentId"], "the good name stays");
  assert.deepEqual(ops.move_check.chatArgs, []);
  assert.deepEqual(ops.switch_chat.chatArgs, []);
  assert.deepEqual(ops.note.chatArgs, []);
  assert.deepEqual(
    bad.capabilities.skipped.map((s) => s.id).sort(),
    ["chat_account.chatArgs", "move_check.chatArgs", "note.chatArgs", "switch_chat.chatArgs"],
  );
});

test("the arguments line says an argument is a chat, taken by name or id", () => {
  const { capabilities } = parseCapabilities(describe());
  const op = capabilities.operations.find((o) => o.id === "chat_account");
  assert.match(signature(op), /^agentId: a chat: its name or id \(required\)/);
  const plain = parseCapabilities(describe({ chatArgs: null })).capabilities.operations.find((o) => o.id === "chat_account");
  assert.match(signature(plain), /^agentId: string \(required\)/);
});

// ---- reads ---------------------------------------------------------------------------------------

test("a plugin that marks no chat argument gets its arguments exactly as before, and no chat is looked up", async () => {
  const client = fakeDaemon(ALL, { capabilities: describe({ chatArgs: null }) });
  const result = await pluginReadOn(client, { plugin: "acc", operation: "chat_account", args: { agentId: "Fleet map" } });
  assert.deepEqual(client.calls.rpc, [["acc.chat", { agentId: "Fleet map" }]]);
  assert.equal(client.calls.fetchAgents, 0);
  assert.deepEqual(client.calls.fetchAgent, []);
  assert.equal(result.data.chats, undefined);
  assert.equal(result.data.refused, true, "the plugin's own refusal, as before");
});

test("an argument that is not a chat is never resolved, even on a plugin that marks others", async () => {
  const client = fakeDaemon(ALL);
  await pluginReadOn(client, { plugin: "acc", operation: "note", args: { key: "Fleet map" } });
  assert.deepEqual(client.calls.rpc, [["acc.note", { key: "Fleet map" }]]);
  assert.equal(client.calls.fetchAgents, 0);
});

test("a chat named by its title reaches the plugin as its full id, and the answer says which chat it took", async () => {
  const client = fakeDaemon(ALL);
  const result = await pluginReadOn(client, { plugin: "acc", operation: "chat_account", args: { agentId: "fleet map" } });
  assert.deepEqual(client.calls.rpc, [["acc.chat", { agentId: FLEET.id }]]);
  assert.match(result.text, new RegExp(`^Chat: Fleet map \\[id ${FLEET.id}\\]\\.`));
  assert.deepEqual(result.data.chats, [{ id: FLEET.id, name: "Fleet map", project: "lab" }]);
  assert.equal(result.data.result.account, "work");
});

test("the start of an id is settled by Paseo, as in every chat tool", async () => {
  const client = fakeDaemon(ALL);
  await pluginReadOn(client, { plugin: "acc", operation: "chat_account", args: { agentId: BUDGET.id.slice(0, 8) } });
  assert.deepEqual(client.calls.rpc, [["acc.chat", { agentId: BUDGET.id }]]);
});

test("a full id costs one lookup and no chat list, and the answer names no chat it did not have to find", async () => {
  const client = fakeDaemon(ALL);
  const result = await pluginReadOn(client, { plugin: "acc", operation: "chat_account", args: { agentId: BUDGET.id.toUpperCase() } });
  assert.deepEqual(client.calls.rpc, [["acc.chat", { agentId: BUDGET.id }]]);
  assert.equal(client.calls.fetchAgents, 0);
  assert.deepEqual(client.calls.fetchAgent, [BUDGET.id]);
  assert.equal(result.data.chats, undefined);
});

test("a full id this Mac does not know is asked about as unknown, which sends God Mode to the other Macs", async () => {
  const client = fakeDaemon(ALL);
  const unknown = "aaaaaaaa-0000-4000-8000-00000000000f";
  const result = await pluginReadOn(client, { plugin: "acc", operation: "chat_account", args: { agentId: unknown } });
  assert.equal(result.data.needs_clarification.reason, "unknown_id");
  assert.deepEqual(client.calls.rpc, []);
});

test("a name no chat has is a question with the closest chats, and the plugin is not called", async () => {
  const client = fakeDaemon(ALL);
  const result = await pluginReadOn(client, { plugin: "acc", operation: "chat_account", args: { agentId: "этот чат" } });
  assert.equal(result.data.needs_clarification.kind, "chat");
  assert.equal(result.data.needs_clarification.reason, "no_match");
  assert.deepEqual(client.calls.rpc, []);
});

test("two chats of one name: a read takes the only working one and says so", async () => {
  const client = fakeDaemon(ALL);
  const result = await pluginReadOn(client, { plugin: "acc", operation: "chat_account", args: { agentId: "Release notes" } });
  assert.deepEqual(client.calls.rpc, [["acc.chat", { agentId: TWIN_B.id }]]);
  assert.match(result.text, /matches 2 chats; this is the only active one/);
  assert.match(result.data.chats[0].note, /only active one/);
});

test("two idle chats of one name are a question, not a guess", async () => {
  const twins = [FLEET, { ...TWIN_A }, { ...TWIN_B, status: "idle" }];
  const client = fakeDaemon(twins);
  const result = await pluginReadOn(client, { plugin: "acc", operation: "chat_account", args: { agentId: "Release notes" } });
  assert.equal(result.data.needs_clarification.reason, "same_name");
  assert.equal(result.data.needs_clarification.candidates.length, 2);
  assert.deepEqual(client.calls.rpc, []);
});

test("an argument that is not text is left for the arguments check to refuse", async () => {
  const client = fakeDaemon(ALL);
  const result = await pluginReadOn(client, { plugin: "acc", operation: "chat_account", args: { agentId: 42 } });
  assert.match(result.invalid, /agentId must be string/);
  assert.equal(client.calls.fetchAgents, 0);
});

// ---- actions -------------------------------------------------------------------------------------

test("an action never picks between chats of one name, even when one is working", async () => {
  const client = fakeDaemon(ALL);
  const result = await pluginActionOn(client, { plugin: "acc", operation: "switch_chat", args: { agentId: "Release notes", account: "work" }, secret: SECRET });
  assert.equal(result.data.needs_clarification.kind, "chat");
  assert.match(result.text, /so nothing was done/);
  assert.deepEqual(client.calls.rpc, []);
});

test("an action by name is confirmed for that chat's id, and runs on it after the yes, by name or by id", async () => {
  const client = fakeDaemon(ALL);
  const args = { agentId: "Fleet map", account: "work" };
  const asked = await pluginActionOn(client, { plugin: "acc", operation: "switch_chat", args, secret: SECRET, now: NOW });
  assert.equal(asked.data.outcome, "needs_confirmation");
  assert.match(asked.text, /^Chat: Fleet map/);
  assert.match(asked.data.confirm_text, /Move Fleet map to work/);
  assert.deepEqual(client.calls.rpc, [["acc.check", { agentId: FLEET.id, account: "work" }]], "the target is read for the full id");

  const byName = await pluginActionOn(client, { plugin: "acc", operation: "switch_chat", args, confirmation: asked.data.confirmation, secret: SECRET, now: NOW });
  assert.equal(byName.data.outcome, "done");
  assert.deepEqual(client.calls.rpc.at(-1), ["acc.switch", { agentId: FLEET.id, account: "work" }]);

  const again = await pluginActionOn(client, { plugin: "acc", operation: "switch_chat", args, secret: SECRET, now: NOW });
  const byId = await pluginActionOn(client, {
    plugin: "acc",
    operation: "switch_chat",
    args: { agentId: FLEET.id, account: "work" },
    confirmation: again.data.confirmation,
    secret: SECRET,
    now: NOW,
  });
  assert.equal(byId.data.outcome, "done", "the yes is for the chat, whichever way it is named");
});

test("a name that means another chat by the time of the yes runs nothing and asks again", async () => {
  const chats = [FLEET, BUDGET];
  const client = fakeDaemon(chats);
  const args = { agentId: "Fleet map", account: "work" };
  const asked = await pluginActionOn(client, { plugin: "acc", operation: "switch_chat", args, secret: SECRET, now: NOW });
  // Meanwhile the chat is renamed, and another one takes the name.
  chats[0] = { ...FLEET, title: "Fleet map (old)" };
  chats[1] = { ...BUDGET, title: "Fleet map" };
  const result = await pluginActionOn(client, { plugin: "acc", operation: "switch_chat", args, confirmation: asked.data.confirmation, secret: SECRET, now: NOW });
  assert.equal(result.data.outcome, "needs_confirmation");
  assert.match(result.text, /confirmation was for something else/);
  assert.equal(client.calls.rpc.filter(([method]) => method === "acc.switch").length, 0, "nothing ran");
});

test("a confirmation names the chat as the user named it, while its token is for the chat's id", async () => {
  const capabilities = describe();
  capabilities.operations.push({
    id: "close_chat",
    kind: "action",
    method: "acc.close",
    title: "Close a chat",
    input: { type: "object", properties: { agentId: { type: "string" } }, required: ["agentId"] },
    risk: "disruptive",
    confirm: "always",
    confirmText: "Close {agentId}.",
    chatArgs: ["agentId"],
  });
  const client = fakeDaemon(ALL, { capabilities, extra: { "acc.close": ({ agentId }) => ({ closed: agentId, error: "" }) } });
  const args = { agentId: "budget export" };
  const asked = await pluginActionOn(client, { plugin: "acc", operation: "close_chat", args, secret: SECRET, now: NOW });
  assert.equal(asked.data.confirm_text, "Close Budget export.");
  assert.ok(!asked.data.confirm_text.includes(BUDGET.id));
  const byId = await pluginActionOn(client, {
    plugin: "acc",
    operation: "close_chat",
    args: { agentId: BUDGET.id },
    confirmation: asked.data.confirmation,
    secret: SECRET,
    now: NOW,
  });
  assert.equal(byId.data.outcome, "done", "the token is for the chat's id");
  assert.deepEqual(client.calls.rpc.at(-1), ["acc.close", { agentId: BUDGET.id }]);
});

test("a chatArgs reason in the catalog stays short whatever the plugin sent", () => {
  const raw = describe();
  raw.operations[0].chatArgs = ["x".repeat(100_000), { nested: true }, 1, 2, 3, 4, 5];
  const { capabilities } = parseCapabilities(raw);
  const reason = capabilities.skipped.find((s) => s.id === "chat_account.chatArgs").reason;
  assert.ok(reason.length < 500, `${reason.length}`);
});

test("looking for a chat on another Mac: a Mac without the plugin answers only when the chat is there", async () => {
  const { chatHunt } = await import("./paseo.mjs");
  const id = FLEET.id;
  // Milena's Mac has the chat but not the plugin; a third Mac has neither.
  const withChat = fakeDaemon([FLEET]);
  withChat.listPlugins = async () => [];
  const without = fakeDaemon([BUDGET]);
  without.listPlugins = async () => [];
  const read = (client) => pluginReadOn(client, { plugin: "acc", operation: "chat_account", args: { agentId: id } });
  const there = await chatHunt(read, id)(withChat, {});
  assert.equal(there.data.needs_clarification.kind, "plugin", "the truth: the plugin is missing where the chat is");
  const elsewhere = await chatHunt(read, id)(without, {});
  assert.equal(elsewhere.data.needs_clarification.reason, "unknown_id", "the hunt goes on");
  // A Mac with the plugin answers as before.
  const full = await chatHunt(read, id)(fakeDaemon([FLEET]), {});
  assert.equal(full.data.result.account, "work");
});
