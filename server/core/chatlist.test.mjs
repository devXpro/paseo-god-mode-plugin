// Run with: node --test core/
// What the chat lists say is at work in each chat beyond its agent, as Paseo's sidebar shows it:
// subagents working, background commands running (the "background tasks" pill) and the schedules on
// it. A fake daemon answers as Paseo 0.21 does: backgroundWork in each chat's snapshot, provider
// subagents per chat, and schedule/list. No network.
import assert from "node:assert/strict";
import { test } from "node:test";
import { archiveChatOn, listChatsOn, listPinnedChatsOn, overviewOn, readActivityOn } from "./paseo.mjs";
import { createMcpHandler, readConfig, TOOLS } from "./mcp.mjs";

const NOW = Date.now();
const at = (minutes) => new Date(NOW - minutes * 60_000).toISOString();
const later = (minutes) => new Date(NOW + minutes * 60_000).toISOString();

const workspace = (id, name, fields = {}) => ({ id, name, projectDisplayName: "lab", status: "done", gitRuntime: null, pinnedAt: null, ...fields });

// A chat as fetch_agents gives it; minutes is how long ago it last changed.
const chat = (id, title, minutes, fields = {}) => ({
  agent: {
    id,
    title,
    workspaceId: `wks_${id}`,
    status: "idle",
    pendingPermissions: [],
    updatedAt: at(minutes),
    createdAt: at(minutes + 60),
    archivedAt: null,
    cwd: "/Users/r/lab",
    provider: "claude",
    currentModeId: "default",
    ...fields,
  },
  project: { projectName: "lab", workspaceName: title },
});

const subagent = (id, status, minutes = 1) => ({ id, status, title: "Explore", description: `task ${id}`, createdAt: at(minutes + 5), updatedAt: at(minutes), subtitle: "Sonnet 5.5 · Medium" });

const schedule = (id, agentId, fields = {}) => ({
  id,
  name: null,
  prompt: "Check the CI of the release branch and tell me what broke",
  status: "active",
  cadence: { type: "every", everyMs: 10 * 60_000 },
  target: { type: "agent", agentId },
  createdAt: at(600),
  updatedAt: at(600),
  nextRunAt: later(7),
  lastRunAt: at(3),
  pausedAt: null,
  expiresAt: null,
  maxRuns: null,
  ...fields,
});

// The chats of a lab: one at work only through a background command, one with a subagent working
// after its turn, a quiet one with schedules, a closed one whose subagents still say "running"
// (a ghost from before a restart of Paseo), and one untouched for days with a subagent Paseo lists
// as running.
const COMMANDS = chat("aaaaaaaa-0000-4000-8000-000000000001", "Dev server", 30, { backgroundWork: { count: 3, runningCount: 2 } });
const HELPERS = chat("aaaaaaaa-0000-4000-8000-000000000002", "Refactor", 10);
const QUIET = chat("aaaaaaaa-0000-4000-8000-000000000003", "Nightly digest", 120);
const GHOST = chat("aaaaaaaa-0000-4000-8000-000000000004", "Old fleet", 300, { status: "closed" });
const STALE = chat("aaaaaaaa-0000-4000-8000-000000000005", "Forgotten", 5 * 24 * 60);
// Beyond the chats Paseo lists: only a schedule names it.
const FAR = chat("aaaaaaaa-0000-4000-8000-000000000006", "Far away", 9 * 24 * 60);

const SUBAGENTS = {
  [HELPERS.agent.id]: [subagent("toolu_1", "running"), subagent("toolu_2", "completed", 8)],
  [GHOST.agent.id]: [subagent("toolu_3", "running", 2000), subagent("toolu_4", "running", 2000)],
  [STALE.agent.id]: [subagent("toolu_5", "running", 7000)],
};

const SCHEDULES = [
  schedule("sch_1", QUIET.agent.id, { name: "Morning digest", cadence: { type: "cron", expression: "0 9 * * *", timezone: "Europe/Warsaw" }, nextRunAt: later(180) }),
  schedule("sch_2", QUIET.agent.id, { status: "paused", pausedAt: at(60), nextRunAt: null }),
  // Finished, as Paseo leaves a schedule of an archived chat: never shown.
  schedule("sch_3", HELPERS.agent.id, { status: "completed", nextRunAt: null }),
  // Starts a new chat on each run: belongs to no chat.
  { ...schedule("sch_4", null), target: { type: "new-agent", config: { provider: "claude", cwd: "/Users/r/lab" } } },
  schedule("sch_5", FAR.agent.id),
];

function fakeDaemon({ chats = [COMMANDS, HELPERS, QUIET, GHOST, STALE], all = [...chats, FAR], schedules = SCHEDULES, workspaces = [] } = {}) {
  const log = { subagentLists: [], archived: [] };
  return {
    log,
    async fetchAgents() {
      return { entries: chats };
    },
    async fetchAgent(id) {
      return all.find((c) => c.agent.id === id) ?? null;
    },
    async fetchAgentHistory() {
      return { entries: [] };
    },
    async listProjects() {
      return { projects: [{ projectDisplayName: "lab", projectRootPath: "/Users/r/lab" }] };
    },
    async fetchWorkspaces() {
      return { entries: workspaces, pageInfo: { hasMore: false } };
    },
    async listProviderSubagents(id) {
      log.subagentLists.push(id);
      return { subagents: SUBAGENTS[id] ?? [] };
    },
    async scheduleList() {
      if (!schedules) throw new Error("Unknown request type: schedule/list");
      return { schedules };
    },
    async listAgentTimelinePrompts() {
      return { prompts: [] };
    },
    async fetchAgentTimeline() {
      return { entries: [] };
    },
    async fetchProviderSubagentTimeline() {
      return { rows: [] };
    },
    async archiveAgent(id) {
      log.archived.push(id);
      return { archivedAt: new Date(NOW).toISOString() };
    },
  };
}

const byId = (data, c) => data.chats.find((x) => x.id === c.agent.id);
const lineOf = (text, c) => text.split("\n").find((l) => l.includes(`[id ${c.agent.id}]`));

test("every chat of list_chats says what works in it and what is scheduled on it", async () => {
  const client = fakeDaemon();
  const { text, data } = await listChatsOn(client, {});
  assert.match(lineOf(text, COMMANDS), /^Dev server \(lab\): 2 background command\(s\) running, 30 min ago \[id /);
  assert.match(lineOf(text, HELPERS), /: 1 subagent\(s\) working, 10 min ago/);
  assert.match(lineOf(text, QUIET), /2 schedule\(s\): "Morning digest" \(cron 0 9 \* \* \* Europe\/Warsaw, next in 3 h 0 min\); "Check the CI of the release branch and tell me what broke" \(every 10 min, paused\) \[id /);
  assert.deepEqual(
    [byId(data, COMMANDS).commands_running, byId(data, HELPERS).subagents_running, byId(data, QUIET).schedules.map((s) => [s.id, s.status, s.cadence])],
    [2, 1, [["sch_1", "active", "cron 0 9 * * * Europe/Warsaw"], ["sch_2", "paused", "every 10 min"]]],
  );
  assert.equal(byId(data, QUIET).schedules[1].next_run_at, null, "a paused schedule has no next run");
  assert.deepEqual(byId(data, HELPERS).schedules, [], "a finished schedule is never shown");
});

test("a closed chat's subagents are not working, whatever their last word was, and it is never asked", async () => {
  const client = fakeDaemon();
  const { text, data } = await listChatsOn(client, {});
  assert.equal(byId(data, GHOST).subagents_running, 0);
  assert.doesNotMatch(lineOf(text, GHOST), /subagent/);
  assert.ok(!client.log.subagentLists.includes(GHOST.agent.id));
});

test("only chats at work or changed within a day are asked for subagents", async () => {
  const client = fakeDaemon();
  const { data } = await listChatsOn(client, {});
  assert.deepEqual(client.log.subagentLists.sort(), [COMMANDS, HELPERS, QUIET].map((c) => c.agent.id).sort());
  assert.equal(byId(data, STALE).subagents_running, 0, "a chat untouched for days counts none");
});

test("status running takes a chat whose agent is done but whose subagents or commands still work", async () => {
  const { data } = await listChatsOn(fakeDaemon(), { status: "running" });
  assert.deepEqual(data.chats.map((c) => c.title), ["Dev server", "Refactor"]);
});

test("has picks the chats with schedules, subagents working or commands running, in one call", async () => {
  const schedules = await listChatsOn(fakeDaemon(), { has: "schedules" });
  assert.deepEqual(schedules.data.chats.map((c) => c.title), ["Nightly digest", "Far away"], "a scheduled chat beyond Paseo's list is read by its id");
  assert.equal(schedules.data.has, "schedules");
  assert.match(schedules.text, /^2 chat\(s\) with schedules in all projects:/);
  assert.deepEqual((await listChatsOn(fakeDaemon(), { has: "subagents" })).data.chats.map((c) => c.title), ["Refactor"]);
  assert.deepEqual((await listChatsOn(fakeDaemon(), { has: "commands" })).data.chats.map((c) => c.title), ["Dev server"]);
  const none = await listChatsOn(fakeDaemon({ schedules: [] }), { has: "schedules" });
  assert.equal(none.text, "No chats with schedules in all projects.");
});

test("a Paseo that cannot list schedules says so instead of answering none", async () => {
  const { text, data } = await listChatsOn(fakeDaemon({ schedules: null }), { has: "schedules" });
  assert.match(text, /does not list schedules/);
  assert.equal(data.total, 0);
  const plain = await listChatsOn(fakeDaemon({ schedules: null }), {});
  assert.equal(byId(plain.data, QUIET).schedules, undefined, "unknown, not none");
  assert.equal(byId(plain.data, COMMANDS).commands_running, 2, "the rest is still there");
});

test("a daemon without the running count gives the total; none at all is none", async () => {
  const old = chat("aaaaaaaa-0000-4000-8000-000000000007", "Older daemon", 5, { backgroundWork: { count: 1 } });
  const { data } = await listChatsOn(fakeDaemon({ chats: [old, STALE] }), {});
  assert.deepEqual([byId(data, old).commands_running, byId(data, STALE).commands_running], [1, 0]);
});

test("pinned chats carry the same, and only pinned chats are asked", async () => {
  const pinned = workspace(QUIET.agent.workspaceId, "Nightly digest", { pinnedAt: at(10) });
  const work = workspace(HELPERS.agent.workspaceId, "Refactor", { pinnedAt: at(20) });
  const client = fakeDaemon({ workspaces: [pinned, work, workspace(COMMANDS.agent.workspaceId, "Dev server")] });
  const { text, data } = await listPinnedChatsOn(client, {});
  assert.match(text, /Nightly digest.*2 schedule\(s\): "Morning digest"/);
  assert.match(text, /Refactor.*1 subagent\(s\) working/);
  assert.deepEqual(client.log.subagentLists.sort(), [HELPERS, QUIET].map((c) => c.agent.id).sort());
  assert.equal(data.pinned[1].chats[0].subagents_running, 1);
});

test("overview counts a chat with commands or subagents at work as running", async () => {
  const { data } = await overviewOn(fakeDaemon(), {});
  assert.deepEqual(data.running.map((c) => c.title).sort(), ["Dev server", "Refactor"]);
});

test("read_activity lists a chat working only through its background commands", async () => {
  const { text, data } = await readActivityOn(fakeDaemon(), {});
  assert.deepEqual(data.chats.map((a) => a.chat.title).sort(), ["Dev server", "Refactor"]);
  assert.match(data.summary, /^2 chat\(s\) working, 1 subagent\(s\) running, 2 background command\(s\) running\.$/);
  assert.match(text, /Dev server \(lab\) \[id [^\]]+\] is working: 2 background command\(s\) running\./);
});

test("read_activity on a closed chat tells its stuck subagents as canceled", async () => {
  const { data } = await readActivityOn(fakeDaemon(), { chat: GHOST.agent.id });
  const [activity] = data.chats;
  assert.equal(activity.working, false);
  assert.deepEqual([activity.subagents_running, activity.subagents.map((s) => s.status)], [0, ["canceled", "canceled"]]);
});

test("archive_chat leaves a chat with background commands running alone; a closed chat's ghosts do not hold it", async () => {
  const busy = fakeDaemon();
  const held = await archiveChatOn(busy, { chat: COMMANDS.agent.id });
  assert.equal(held.data.outcome, "busy");
  assert.match(held.text, /2 background command\(s\) are running/);
  assert.deepEqual(busy.log.archived, []);
  const ghost = fakeDaemon();
  assert.equal((await archiveChatOn(ghost, { chat: GHOST.agent.id })).data.outcome, "archived");
});

test("list_chats takes has from the schema and refuses a value it does not know", async () => {
  const def = TOOLS.find((t) => t.name === "list_chats");
  assert.deepEqual(def.inputSchema.properties.has.enum, ["schedules", "subagents", "commands"]);
  assert.ok(def.outputSchema.properties.chats.items.properties.schedules);
  assert.ok(def.outputSchema.properties.chats.items.properties.commands_running);
  assert.match(def.description, /no read_activity is needed/);
  const calls = [];
  const ops = { listChats: async (_target, args) => (calls.push(args), { text: "ok", data: {} }) };
  const daemon = { url: () => "ws://127.0.0.1:6767/ws", credential: () => null, secret: "s" };
  const handle = createMcpHandler({ config: readConfig({ daemon }), ops });
  const call = (args) => handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_chats", arguments: args } });
  const bad = await call({ has: "terminals" });
  assert.match(JSON.stringify(bad), /has must be one of schedules, subagents, commands/);
  assert.equal(calls.length, 0, "nothing ran");
  await call({ has: "schedules", status: "running" });
  assert.deepEqual([calls.at(-1).has, calls.at(-1).status], ["schedules", "running"]);
});
