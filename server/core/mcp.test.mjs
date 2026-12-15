// Run with: node --test core/*.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMcpHandler, readConfig, TOOLS } from "./mcp.mjs";
import { HostOffline, PaseoOffline } from "./paseo.mjs";
import { VERSION } from "./version.mjs";
import { changeResult } from "./models.mjs";
import { chatData, chatRenameResult, fromMac, hostsResult, pinnedResult, pinResult, rowQuestion, rowsQuestion, toMac, workspaceRenameResult } from "./text.mjs";

const SECRET = "https://app.paseo.sh/#offer=secret-offer";

const sampleChat = chatData(
  {
    id: "a22524fe-055b-44b8-a9b6-82c9910d7e21",
    title: "Fleet map",
    project: "proxy",
    workspace: "Fleet map D",
    status: "running",
    attention: null,
    permissions: [],
    updatedAt: "2026-10-16T16:36:24.043Z",
    createdAt: "2026-10-16T14:40:52.697Z",
    archived: false,
  },
  Date.parse("2026-10-16T16:40:00Z"),
);

function fakeOps(overrides = {}) {
  const calls = [];
  const op = (name) => async (url, args) => {
    calls.push({ name, url, args });
    return overrides[name] ? overrides[name](args) : { text: `${name} ok`, data: { echo: name } };
  };
  const ops = Object.fromEntries(
    ["overview", "listHosts", "listChats", "listPinnedChats", "readChat", "readMessage", "readActivity", "showImages", "searchMessages", "listModels", "startChat", "sendMessage", "readApproval", "answerApproval", "answerQuestions", "stopChat", "archiveChat", "pinChat", "renameChat", "renameWorkspace", "setChatModel", "listSlashCommands", "runSlashCommand", "pluginRead", "pluginAction"].map((n) => [n, op(n)]),
  );
  return { ops, calls };
}

function fakeLog() {
  const rows = [];
  return {
    rows,
    async record(entry) {
      rows.push(entry);
    },
    async recent() {
      return `${rows.length} row(s)`;
    },
  };
}

const rpc = (method, params) => ({ jsonrpc: "2.0", id: 1, method, params });
const call = (name, args) => rpc("tools/call", { name, arguments: args });
// The daemon as the gateway passes it; tests never connect, so url() and credential() are never read.
const DAEMON = { url: () => "ws://127.0.0.1:6767/ws", credential: () => null, secret: SECRET };
const configured = () => readConfig({ daemon: DAEMON });

// Enough JSON Schema to check our own outputs: type (incl. arrays of types),
// properties, required, items, enum.
function validate(schema, value, path = "$") {
  const errors = [];
  const types = [].concat(schema.type ?? []);
  const typeOf = (v) => (v === null ? "null" : Array.isArray(v) ? "array" : Number.isInteger(v) ? "integer" : typeof v);
  if (types.length && !types.some((t) => t === typeOf(value) || (t === "number" && typeof value === "number"))) {
    return [`${path}: expected ${types.join("|")}, got ${typeOf(value)}`];
  }
  if (schema.enum && !schema.enum.includes(value)) errors.push(`${path}: ${value} not in enum`);
  if (typeOf(value) === "object") {
    for (const key of schema.required ?? []) if (!(key in value)) errors.push(`${path}.${key}: missing`);
    for (const [key, sub] of Object.entries(schema.properties ?? {})) {
      if (value[key] !== undefined) errors.push(...validate(sub, value[key], `${path}.${key}`));
    }
  }
  if (typeOf(value) === "array" && schema.items) value.forEach((v, i) => errors.push(...validate(schema.items, v, `${path}[${i}]`)));
  return errors;
}

const schemaOf = (name) => TOOLS.find((t) => t.name === name).outputSchema;

test("readConfig: the daemon as given, and risky actions always confirmed", () => {
  const config = readConfig({ daemon: DAEMON });
  assert.equal(config.daemon, DAEMON);
  assert.equal(config.confirmRisky, true);
  assert.equal(readConfig().daemon, null);
});

test("instructions carry the Russian hints and the confirmation rule for everyone, and route each request to one call", async () => {
  const { ops } = fakeOps();
  const ru = await createMcpHandler({ config: configured(), ops })(rpc("initialize"));
  const text = ru.result.instructions;
  assert.match(text, /^Paseo runs the user's coding agents\. One call first: /);
  assert.match(text, /A chat is one agent conversation \(Claude, Codex…\) in a project/);
  assert.match(text, /Answer in the user's language/);
  assert.match(text, /по SEO/);
  assert.match(text, /Not commands, ask «Отправить\?» first: «можешь закинуть»/);
  assert.match(text, /what agents or subagents do now → read_activity/);
  assert.match(text, /where something was said → search_messages/);
  assert.match(text, /a picture → show_images/);
  assert.match(text, /call one only when the user's latest words tell you to act now/);
  assert.match(text, /"ok" after a draft you did not ask about/);
  for (const phrase of ["write/draft a prompt", "…and then we'll send it", "ask the agent to …", "let's tell it …", "you can/could send it"]) assert.ok(text.includes(phrase), phrase);
  assert.match(text, /One instruction from the user is one write call/);
  assert.match(text, /never send it again or a reworded copy, not even after you described or planned what happens next/);
  assert.match(text, /delivered=true means it arrived/);
  assert.match(text, /busy = not delivered/);
  assert.match(text, /a plain "send it" means add it \(if_busy steer\)/);
  assert.match(text, /do not poll/);
  assert.match(text, /never read ids, hashes or links aloud/);
  assert.match(text, /Pass a chat's id when an earlier result gave it: titles repeat\./);
  assert.match(text, /Otherwise pass the name the user said, with no list_chats first; the tool acts only on one clear match\./);
  assert.match(
    text,
    /needs_clarification means nothing was done: ask the user which one, unless their words pick one \("the latest" is the one updated most recently\) or this conversation already read or used exactly one of them; then call again with its id\./,
  );
  assert.match(text, /must have heard exactly what will happen and said yes/);
  const marker = "where something was said → search_messages;";
  const routingEnd = text.indexOf(marker) + marker.length;
  assert.ok(routingEnd > marker.length && routingEnd <= 512, `the routing sits in the first 512 characters (ends at ${routingEnd})`);
  const slash = "slash commands (/compact) → run_slash_command, list_slash_commands.";
  const slashEnd = text.indexOf(slash) + slash.length;
  assert.ok(slashEnd > slash.length && slashEnd <= 512, `slash command routing sits in the first 512 characters too (ends at ${slashEnd})`);
  // Reading on: by itself when the question needs the cut part, never for a gist or a count.
  const readOn = "If an answer is cut (truncated, next_offset) and the question needs the rest, read on unasked: read_message by id, or the same call with next_offset. Not for a gist or count.";
  const readOnEnd = text.indexOf(readOn) + readOn.length;
  assert.ok(readOnEnd > readOn.length && readOnEnd <= 512, `when to read on sits in the first 512 characters too (ends at ${readOnEnd})`);
  assert.match(text, /the end of a long output \(an error, a test summary, a conclusion\) with read_message mode tail; a text of many pages: say how long it is and offer to read on\./);
  assert.doesNotMatch(text, /One call per request/, "reading on is no longer against the rules");
  // A model kept an agent's thinking to itself as if it were its own hidden reasoning.
  assert.match(text, /An agent's thinking \(read_chat view thinking\) is not hidden and not your own reasoning: it is the agent's working notes, which Paseo shows the user in the chat\. When asked how it reasoned or why it decided, read them and retell them\./);
  assert.match(text, /"archive it", "compact it", "pin it", "rename it", "switch it to Sonnet", "set its effort to max"\), or are "yes"/);
  assert.match(text, /«переименуй закреп …» are commands \(a pin's label is its workspace's name: rename_workspace\); «а можно переименовать\?» is a question/);
  assert.match(text, /Switching a chat's model or effort, or opening a chat in a workspace, is a command too: «переключи на …»/);
  assert.match(text, /«а можно переключить\?», «может, поставить max\?» are questions: ask first\./);
  assert.match(text, /and "effort" as «форт»/);
});

test("the server version fingerprints what the model reads, stable for the same metadata", async () => {
  const ops = fakeOps().ops;
  const first = (await createMcpHandler({ config: configured(), ops })(rpc("initialize"))).result.serverInfo.version;
  const again = (await createMcpHandler({ config: readConfig(), ops })(rpc("initialize"))).result.serverInfo.version;
  assert.match(first, new RegExp(`^${VERSION.replaceAll(".", "\\.")}\\+[0-9a-f]{8}$`));
  assert.equal(first, again, "the daemon is not part of what the model reads");
});

test("server/discover is not served, so Claude and ChatGPT fall back to initialize", async () => {
  const reply = await createMcpHandler({ config: configured(), ops: fakeOps().ops })(rpc("server/discover"));
  assert.equal(reply.error.code, -32601);
});

test("initialize negotiates the protocol version", async () => {
  const handle = createMcpHandler({ config: readConfig({}), ops: fakeOps().ops });
  assert.equal((await handle(rpc("initialize", { protocolVersion: "2025-11-25" }))).result.protocolVersion, "2025-11-25");
  assert.equal((await handle(rpc("initialize", { protocolVersion: "1999-01-01" }))).result.protocolVersion, "2025-06-18");
});

test("tools/list exposes twenty-six tools, output schemas and honest annotations", async () => {
  const { result } = await createMcpHandler({ config: readConfig({}), ops: fakeOps().ops })(rpc("tools/list"));
  assert.deepEqual(
    result.tools.map((t) => t.name),
    [
      "overview",
      "list_hosts",
      "list_chats",
      "list_pinned_chats",
      "read_chat",
      "read_message",
      "read_activity",
      "show_images",
      "search_messages",
      "list_models",
      "start_chat",
      "send_message",
      "read_approval",
      "answer_approval",
      "answer_questions",
      "stop_chat",
      "archive_chat",
      "pin_chat",
      "rename_chat",
      "rename_workspace",
      "set_chat_model",
      "list_slash_commands",
      "run_slash_command",
      "plugin_read",
      "plugin_action",
      "get_logs",
    ],
  );
  for (const tool of result.tools) {
    assert.equal(Boolean(tool.outputSchema), tool.name !== "get_logs", `${tool.name} outputSchema`);
  }
  const byName = Object.fromEntries(TOOLS.map((t) => [t.name, t]));
  assert.equal(byName.read_chat.annotations.readOnlyHint, true);
  assert.equal(byName.read_message.annotations.readOnlyHint, true);
  assert.deepEqual(byName.read_message.inputSchema.required, ["chat"], "everything else has a default");
  assert.deepEqual(byName.read_message.inputSchema.properties.mode.enum, ["head", "tail", "full"]);
  assert.deepEqual(byName.read_message.inputSchema.properties.role.enum, ["user", "agent"]);
  assert.equal(byName.read_message.inputSchema.properties.size.maximum, 6000, "the page one answer carries: read_chat's longest");
  assert.equal(byName.list_pinned_chats.annotations.readOnlyHint, true);
  assert.equal(byName.list_pinned_chats.inputSchema.required, undefined, "list_pinned_chats without arguments lists every pin");
  assert.equal(byName.read_activity.annotations.readOnlyHint, true);
  assert.equal(byName.show_images.annotations.readOnlyHint, true);
  assert.equal(byName.show_images.inputSchema.required, undefined, "show_images works without a chat");
  assert.equal(byName.search_messages.annotations.readOnlyHint, true);
  assert.equal(byName.list_models.annotations.readOnlyHint, true);
  assert.equal(byName.list_models.inputSchema.required, undefined, "list_models without a provider lists them all");
  assert.equal(byName.send_message.annotations.readOnlyHint, false);
  assert.equal(byName.read_approval.annotations.readOnlyHint, true);
  assert.equal(byName.answer_questions.annotations.readOnlyHint, false);
  assert.equal(byName.answer_questions.annotations.destructiveHint, false);
  assert.deepEqual(byName.answer_questions.inputSchema.required, ["chat", "request", "answers"], "answers go to the request read_approval gave");
  assert.deepEqual(byName.answer_questions.inputSchema.properties.answers.items.required, ["question"]);
  assert.equal(byName.stop_chat.annotations.destructiveHint, false);
  assert.equal(byName.archive_chat.annotations.readOnlyHint, false);
  assert.equal(byName.archive_chat.annotations.destructiveHint, false);
  assert.equal(byName.pin_chat.annotations.readOnlyHint, false);
  assert.equal(byName.pin_chat.annotations.destructiveHint, false, "one more call undoes a pin");
  assert.equal(byName.pin_chat.annotations.idempotentHint, true, "a pin already as asked is left alone");
  assert.deepEqual(byName.pin_chat.inputSchema.required, ["action"], "a chat or, instead, a row's workspace_id");
  assert.deepEqual(byName.pin_chat.inputSchema.properties.action.enum, ["pin", "unpin"]);
  for (const tool of ["rename_chat", "rename_workspace"]) {
    assert.equal(byName[tool].annotations.readOnlyHint, false, tool);
    assert.equal(byName[tool].annotations.destructiveHint, false, `${tool}: one more call undoes it`);
    assert.equal(byName[tool].annotations.idempotentHint, true, `${tool}: a name already as asked is left alone`);
    assert.match(byName[tool].description, /done=true means Paseo shows the new name, read back after the change: tell the user old_name and new_name/, tool);
    assert.match(byName[tool].description, /needs_clarification means nothing changed: ask which/, tool);
    assert.match(byName[tool].description, /Act without confirming first/, tool);
  }
  assert.deepEqual(byName.rename_chat.inputSchema.required, ["chat", "new_name"]);
  assert.deepEqual(byName.rename_workspace.inputSchema.required, ["workspace", "new_name"]);
  assert.deepEqual(byName.rename_chat.outputSchema.properties.outcome.enum, ["renamed", "unchanged", "archived", "error"]);
  assert.deepEqual(byName.rename_workspace.outputSchema.properties.outcome.enum, ["renamed", "unchanged", "error"], "an archived workspace is not in the sidebar at all");
  // A row's label is the workspace's: the wrong tool of the two changes the wrong name.
  assert.match(byName.rename_chat.description, /A row of Paseo's sidebar, the Pinned section included, shows its workspace's name instead: for a row or a pin's label use rename_workspace/);
  assert.match(byName.rename_workspace.description, /The name a row shows, in the Pinned section too, is its workspace's name: a pinned row stays pinned and shows the new name, and the chats in it stay and keep their own names/);
  assert.match(byName.rename_workspace.description, /Pass workspace: the \[id …\] of a chat in it, or its \[workspace …\], from earlier results/);
  assert.match(byName.list_pinned_chats.outputSchema.properties.pinned.items.properties.name.description, /rename_workspace changes it/);
  assert.equal(byName.set_chat_model.annotations.readOnlyHint, false);
  assert.equal(byName.set_chat_model.annotations.destructiveHint, false, "one more call puts it back");
  assert.equal(byName.set_chat_model.annotations.idempotentHint, true, "a model already set is left alone");
  assert.deepEqual(byName.set_chat_model.inputSchema.required, ["chat"], "model, thinking or both: the call checks that");
  assert.deepEqual(Object.keys(byName.set_chat_model.inputSchema.properties), ["chat", "model", "thinking", "host"], "no site defaults, no mode: only what is asked, on the Mac asked");
  assert.deepEqual(byName.set_chat_model.outputSchema.properties.outcome.enum, ["changed", "partial", "unchanged", "archived", "other_runtime", "unavailable", "error"]);
  assert.deepEqual(byName.start_chat.inputSchema.required, ["prompt"], "a project, or an existing workspace in its place");
  assert.ok(byName.start_chat.inputSchema.properties.workspace, "start_chat can open a chat in an existing workspace");
  assert.equal(byName.plugin_read.annotations.readOnlyHint, true);
  assert.equal(byName.plugin_action.annotations.readOnlyHint, false);
  assert.equal(byName.plugin_action.annotations.destructiveHint, false);
  assert.equal(byName.plugin_action.annotations.openWorldHint, true, "a plugin can reach people and services");
  assert.equal(byName.list_slash_commands.annotations.readOnlyHint, true);
  assert.equal(byName.run_slash_command.annotations.readOnlyHint, false);
  assert.equal(byName.run_slash_command.annotations.destructiveHint, false);
  assert.equal(byName.run_slash_command.annotations.openWorldHint, true, "a command can post on a pull request or start a cloud routine");
  assert.deepEqual(byName.run_slash_command.inputSchema.required, ["chat", "command"]);
  assert.deepEqual(byName.run_slash_command.inputSchema.properties.if_busy.enum, ["interrupt"], "no steer: Paseo replaces the turn either way");
  assert.ok(TOOLS.filter((t) => !["plugin_action", "run_slash_command"].includes(t.name)).every((t) => t.annotations.openWorldHint === false));
  assert.equal(byName.plugin_read.inputSchema.required, undefined, "plugin_read without a plugin lists them");
  assert.deepEqual(byName.plugin_action.inputSchema.required, ["plugin", "operation"]);
  assert.match(byName.read_chat.description, /turns=5/);
  assert.match(byName.search_messages.description, /Do not read chats one by one/);
  assert.deepEqual(byName.read_chat.inputSchema.properties.view.enum, ["text", "commands", "thinking"]);
  assert.equal(byName.read_chat.inputSchema.properties.query, undefined);
  assert.equal(byName.read_activity.inputSchema.required, undefined, "read_activity works without a chat");
});

test("the call rules are repeated where ChatGPT picks the tool", () => {
  const byName = Object.fromEntries(TOOLS.map((t) => [t.name, t]));
  assert.match(byName.list_chats.description, /^Use this only to find chats/);
  assert.match(byName.list_chats.description, /If you already have the chat, skip this/);
  assert.match(byName.overview.description, /do not list chats afterwards/);
  assert.match(byName.read_chat.description, /never one turn per call, and next_turn reads further back/);
  assert.match(byName.read_chat.description, /Every turn says whether it has thinking and tool calls/);
  assert.match(byName.read_chat.description, /its working notes, which Paseo shows the user in the chat \(not hidden, and not your own reasoning\): when asked how it reasoned or why it decided, read and retell them, since its reply gives only the conclusion; a turn without any names the turns that have them with what the user asked there: read the one the question is about/);
  assert.doesNotMatch(byName.read_chat.description, /share none/, "Claude Code here records thinking: the hint made the model give up");
  assert.match(byName.read_message.description, /Call it yourself, unasked, when an answer you got is cut and the question needs the cut part/);
  assert.match(byName.read_message.description, /next_offset null is the end\. For the end of a long text \(an error, a test summary, a conclusion\), mode tail first\. Not for a gist or a count/);
  assert.match(byName.read_activity.description, /when the user asks what they found or concluded, read_message with the message_id on its line \(result_id\)/);
  assert.match(byName.search_messages.description, /For how many, total_matches is the answer: no paging\./);
  // Numbers a model asks for get through ChatGPT's own check; the Site uses what it can.
  assert.equal(byName.read_chat.inputSchema.properties.max_chars.maximum, 20000);
  assert.equal(byName.read_activity.inputSchema.properties.max_chars.maximum, 20000);
  assert.equal(byName.search_messages.inputSchema.properties.limit.maximum, 100);
  assert.match(byName.read_chat.description, /use read_activity/);
  assert.match(byName.read_activity.description, /Leave chat empty to cover every chat/);
  assert.match(byName.search_messages.description, /pass chat to search a single chat/);
  assert.match(byName.read_chat.description, /Images read as \[image N\]/);
  assert.match(byName.read_chat.description, /use show_images/);
  assert.match(byName.show_images.description, /first and only tool of the turn/);
  assert.match(byName.show_images.description, /no read_chat or list_chats first/);
  assert.match(byName.show_images.description, /Never describe an image you cannot see/);
  assert.match(byName.read_chat.description, /the user's own message is cut at 300 characters/);
  assert.match(byName.read_chat.description, /read it with read_message/);
  assert.match(byName.read_chat.inputSchema.properties.max_chars.description, /at most 6000 is used\. A longer reply, and the user's message past 300 characters \(200 for several turns\), are read whole with read_message\./);
  assert.match(byName.read_message.description, /^Use this when the user wants the exact text of one message/);
  assert.match(byName.read_message.description, /never cut without saying so: the answer has truncated, remaining_chars and next_offset/);
  assert.match(byName.read_message.description, /never give it as the whole message/);
  assert.match(byName.search_messages.description, /read_message with the match's message_id/);
  assert.match(byName.read_chat.description, /When the question needs the cut part, read it with read_message: a message by agent_message_id or user_message_id/);
  assert.match(byName.read_message.description, /the part read_chat cut off \("read the rest", "what are points 6 and 7\?"\)/);
  assert.match(byName.read_message.description, /Pass the id you have/);
  assert.match(byName.read_message.description, /a turn's whole thinking and a tool call's whole output \(read_chat views thinking and commands\) and a subagent's whole final message \(read_activity's result_id\)/);
  assert.match(byName.read_chat.description, /a tool call by its id \(view commands\), a turn's thinking by thinking_id\./);
  assert.match(byName.read_activity.description, /read_message with the message_id on its line \(result_id\) reads its whole final message; not for whether they are done/);
  assert.match(byName.send_message.description, /The agent's answer is not in the result: offer to check it later with read_chat; do not poll\./);
  assert.doesNotMatch(byName.send_message.description, /say so and stop/, "stop read as: no more calls, not even to read the rest of the reply");
  assert.match(byName.search_messages.description, /newest first; pass chat to search a single chat \(next_offset shows its older matches\)/);
  for (const tool of ["read_chat", "read_message", "read_activity", "show_images", "search_messages", "send_message", "read_approval", "answer_approval", "answer_questions", "stop_chat", "archive_chat", "pin_chat", "rename_chat", "set_chat_model", "list_slash_commands", "run_slash_command"]) {
    const chat = byName[tool].inputSchema.properties.chat.description;
    assert.match(chat, /Ids are for calls only/, tool);
    assert.match(chat, /Keep the chat being discussed/, tool);
    assert.match(chat, /its id from earlier results in this conversation when you have it, the \[id …\] after its name \(names repeat/, tool);
    assert.match(chat, /to the user, say the chat's name as results give it/, tool);
    assert.match(chat, /The tool resolves a name itself, so no list_chats first\./, tool);
    assert.match(chat, /"Fleet map \(proxy\)"/, `${tool}: a project can narrow the name`);
    const clarify = byName[tool].outputSchema.properties.needs_clarification;
    assert.match(clarify.description, /nothing was done\. Ask the user which one; call again with a candidate's id yourself only if the user's words pick it/, tool);
    assert.ok(clarify.properties.reason.enum.includes("same_name"), tool);
  }
  assert.match(byName.list_chats.description, /resolve a name themselves/);
  // A chat picked by its pin goes through list_pinned_chats: no other tool knows pins.
  assert.match(byName.list_pinned_chats.description, /^Use this when the user asks about pinned chats, the Pinned section at the top of Paseo's sidebar/);
  assert.match(byName.list_pinned_chats.description, /Also call it first when the user picks a chat by its pin \("read the pinned chat in proxy"\): pinned is not a name, so the other tools cannot find it/);
  assert.match(byName.list_pinned_chats.description, /then pass the chat's id to read_chat or the tool asked for, and if several pinned chats fit, ask which/);
  assert.match(byName.list_pinned_chats.description, /Paseo pins a workspace: a row usually holds one chat, sometimes none or several/);
  assert.match(byName.list_pinned_chats.inputSchema.properties.query.description, /not "pinned" or "chat"/);
  assert.match(byName.send_message.description, /archived means NOT delivered/);
  assert.deepEqual(byName.send_message.inputSchema.properties.if_archived.enum, ["restore"]);
  assert.match(byName.send_message.inputSchema.properties.if_archived.description, /^Only after an archived result/);
  // Write tools: only on an explicit command, the outcome is the truth, no duplicates, no polling.
  assert.match(byName.send_message.description, /when the user's latest words tell you to send now/);
  assert.match(byName.send_message.description, /One instruction = one call: never split it into several messages, never send it again or a reworded copy/);
  assert.match(byName.send_message.description, /ask "Send it\?" first/);
  assert.match(byName.send_message.description, /delivered=true means it arrived/);
  assert.match(byName.send_message.description, /busy means NOT delivered/);
  assert.match(byName.send_message.description, /never say it was sent/);
  assert.match(byName.send_message.inputSchema.properties.if_busy.description, /a plain "send it"/);
  assert.equal(byName.send_message.inputSchema.properties.again, undefined, "no dedupe switch: a new command always sends");
  assert.equal(byName.start_chat.inputSchema.properties.again, undefined);
  assert.deepEqual(byName.send_message.outputSchema.properties.outcome.enum, ["not_waiting", "busy", "archived", "use_run_slash_command", "unavailable"]);
  assert.deepEqual(byName.start_chat.outputSchema.properties.outcome.enum, ["not_waiting", "needs_confirmation", "use_run_slash_command"]);
  assert.match(byName.send_message.description, /slash commands \("\/compact"\) is NOT sent: use_run_slash_command means run it with run_slash_command instead/);
  assert.match(byName.start_chat.description, /A task that begins with "\/name" starts nothing \(use_run_slash_command\)/);
  assert.match(byName.start_chat.description, /tell you to start it now/);
  assert.match(byName.start_chat.description, /One instruction = one chat: never start it twice/);
  assert.match(byName.start_chat.description, /do not poll/);
  assert.match(byName.answer_approval.description, /wait for their yes first/);
  assert.match(byName.answer_approval.description, /use send_message/);
  // Questions an agent asks: read in full, answered with the user's own choices, never guessed.
  assert.match(byName.answer_approval.description, /A request that asks questions \("waiting for an answer"\) takes answers, not allow: read it with read_approval and send the user's choices with answer_questions; deny dismisses it\./);
  assert.match(byName.read_approval.description, /^Use this when a chat waits for the user \(its state says "waiting for an answer" or "waiting for approval"\)/);
  assert.match(byName.read_approval.description, /its numbered options, the recommended one marked/);
  assert.match(byName.read_approval.description, /Read the questions and their options to the user, then send what they choose with answer_questions/);
  assert.match(byName.answer_questions.description, /^Use this only to send the user's own answers to the questions a chat asks/);
  assert.match(byName.answer_questions.description, /Never choose for the user, not even the recommended option/);
  assert.match(byName.answer_questions.description, /if they answered only some, ask about the rest before calling/);
  assert.match(byName.answer_questions.description, /"The recommended ones" or "as it suggests" is the user choosing the options marked recommended/);
  assert.match(byName.answer_questions.description, /delivered=true means the agent got it, never send it again/);
  assert.match(byName.answer_questions.outputSchema.properties.questions.items.properties.options.items.properties.recommended.description, /Never choose it for the user/);
  assert.match(byName.stop_chat.description, /wait for their yes/);
  assert.match(byName.archive_chat.description, /wait for their yes/);
  assert.match(byName.archive_chat.description, /a new message to it brings it back/);
  assert.match(byName.archive_chat.description, /busy means nothing was archived/);
  // Pins: a chat is pinned through its row, a pinned row with no chat by its workspace id.
  assert.match(byName.pin_chat.description, /^Use this only when the user's latest words tell you to pin or unpin a chat in Paseo's sidebar/);
  assert.match(byName.pin_chat.description, /Paseo pins the chat's row, its workspace/);
  assert.match(byName.pin_chat.description, /with any other chat it holds/);
  assert.match(byName.pin_chat.description, /the \[id …\] start_chat gave a chat just started/);
  assert.match(byName.pin_chat.description, /needs_clarification means nothing changed: ask which/);
  assert.match(byName.pin_chat.description, /A chat picked by its pin \("unpin the pinned chat in proxy"\) is found with list_pinned_chats first/);
  assert.match(byName.pin_chat.description, /a row with no chat takes its name, or its \[workspace …\] from there/);
  assert.match(byName.pin_chat.description, /No read-back needed/);
  assert.match(byName.list_pinned_chats.outputSchema.properties.pinned.items.properties.workspace_id.description, /pin_chat takes it for a row with no chat/);
  // A chat's model and thinking level change in the same chat, never through a new one.
  assert.match(byName.set_chat_model.description, /^Use this when the user's latest words tell you to change which model an existing chat runs on, or its thinking level \(effort\), in that same chat/);
  assert.match(byName.set_chat_model.description, /"set its effort to max"/);
  assert.match(byName.set_chat_model.description, /The chat keeps its history and its conversation goes on: no new chat starts, and a chat that is working is changed too/);
  assert.match(byName.set_chat_model.description, /a Claude chat cannot move to Codex, other_runtime says so, and a chat on that model is a new one \(start_chat\) without this chat's history, so ask the user/);
  assert.match(byName.set_chat_model.description, /never call it again for this request/);
  // A subagent's model and effort are read, never assumed: null means Paseo has not reported them.
  const subagent = byName.read_activity.outputSchema.properties.chats.items.properties.subagents.items.properties;
  for (const field of ["model", "effort"]) {
    assert.deepEqual(subagent[field].type, ["string", "null"], `${field} may be null`);
    assert.match(subagent[field].description, /null: Paseo has not reported it; say so, never assume the main agent's/, field);
  }
  assert.match(subagent.model.description, /so it is what really runs, not what the prompt asked for/);
  assert.match(subagent.effort.description, /after any downgrade the model needed/);
  assert.match(byName.read_activity.description, /which model and thinking effort they run on/);
  assert.match(byName.read_activity.description, /Name the chat to get every one of its subagents, the finished ones of earlier turns too, 15 per answer/);
  assert.match(byName.read_activity.description, /when next_offset is a number and the question needs the rest, call again with it as offset/);
  assert.equal(byName.read_activity.inputSchema.properties.offset.minimum, 0);
  assert.deepEqual(byName.read_activity.outputSchema.properties.chats.items.properties.next_offset.type, ["integer", "null"]);
  assert.match(byName.read_activity.description, /A null model or effort is one Paseo has not reported: say so, do not assume the main agent's/);
  assert.match(byName.set_chat_model.description, /needs_clarification means nothing changed: ask the user which model or level, then call again/);
  assert.match(byName.set_chat_model.description, /This is the way for \/model and \/effort, which run_slash_command does not\./);
  assert.match(byName.set_chat_model.inputSchema.properties.thinking.description, /only where the new model offers it/);
  // Another tab in a workspace that exists, rather than a new workspace.
  assert.match(byName.start_chat.description, /To open the chat in a workspace that already exists, as another tab beside its chats/);
  assert.match(byName.start_chat.description, /pass workspace: the \[id …\] of a chat in it, or its \[workspace …\], from earlier results, or its name as the user said it/);
  assert.match(byName.start_chat.description, /Without workspace the chat gets a workspace of its own, as New chat does\./);
  assert.match(byName.start_chat.inputSchema.properties.workspace.description, /Leave empty for a workspace of its own/);
  assert.match(byName.read_chat.description, /view "thinking"/);
  // Slash commands: listing is never a required first step; a run follows the write rules.
  assert.match(byName.list_slash_commands.description, /To run a command, call run_slash_command directly; no list first/);
  assert.match(byName.list_slash_commands.description, /Not for the shell commands an agent ran: that is read_chat view commands/);
  assert.match(byName.run_slash_command.description, /only when the user's latest words tell you to run a slash command in a chat now/);
  assert.match(byName.run_slash_command.description, /Pass the command's name in English as the chat lists it/);
  assert.match(byName.run_slash_command.description, /needs_confirmation: say confirm_text and, only after the user's yes, call again/);
  assert.match(byName.run_slash_command.description, /busy: the chat is working and nothing was sent/);
  assert.match(byName.run_slash_command.description, /delivered=true means it reached the agent: never run it again for that request/);
  assert.match(byName.run_slash_command.description, /do not poll/);
});

test("without the secret, tools refuse except get_logs", async () => {
  const { ops, calls } = fakeOps();
  const handle = createMcpHandler({ config: readConfig({}), ops, log: fakeLog() });
  const refused = await handle(call("overview", {}));
  assert.equal(refused.result.isError, true);
  assert.match(refused.result.content[0].text, /not connected to Paseo on this Mac/);
  assert.equal(calls.length, 0);
  assert.equal((await handle(call("get_logs", {}))).result.isError, undefined);
});

test("structured data travels as structuredContent next to the text", async () => {
  const response = await createMcpHandler({ config: configured(), ops: fakeOps().ops })(call("list_chats", {}));
  assert.equal(response.result.content[0].text, "listChats ok");
  assert.deepEqual(response.result.structuredContent, { echo: "listChats" });
});

test("operations that still return a plain string keep working", async () => {
  const { ops } = fakeOps({ overview: () => "plain text" });
  const response = await createMcpHandler({ config: configured(), ops })(call("overview", {}));
  assert.equal(response.result.content[0].text, "plain text");
  assert.equal(response.result.structuredContent, undefined);
});

test("read_chat, read_activity, list_chats, list_pinned_chats and search_messages pass their arguments through", async () => {
  const { ops, calls } = fakeOps();
  const handle = createMcpHandler({ config: configured(), ops });
  await handle(call("read_chat", { chat: "#a22524f", turns: 5, max_chars: 3000 }));
  assert.deepEqual(calls.at(-1).args, { chat: "#a22524f", view: "text", turn: 1, turns: 5, maxChars: 3000 });
  await handle(call("read_chat", { chat: "fleet" }));
  assert.equal(calls.at(-1).args.turns, 1, "one turn stays the default");
  await handle(call("read_chat", { chat: "fleet", view: "thinking", turns: 2 }));
  assert.deepEqual(calls.at(-1).args, { chat: "fleet", view: "thinking", turn: 1, turns: 2, maxChars: undefined });
  const before = calls.length;
  for (const view of ["turns", "search"]) assert.equal((await handle(call("read_chat", { chat: "fleet", view }))).error.code, -32602, view);
  assert.equal(calls.length, before, "removed views run nothing");
  await handle(call("read_activity", {}));
  assert.deepEqual(calls.at(-1), { name: "readActivity", url: DAEMON, args: { chat: undefined, maxChars: undefined } });
  await handle(call("read_activity", { chat: "fleet", max_chars: 900 }));
  assert.deepEqual(calls.at(-1).args, { chat: "fleet", maxChars: 900 });
  await handle(call("read_activity", { chat: "fleet", offset: 15 }));
  assert.deepEqual(calls.at(-1).args, { chat: "fleet", maxChars: undefined, offset: 15 });
  await handle(call("list_chats", { query: "DNSSEC", include_archived: true }));
  assert.deepEqual(calls.at(-1).args, { project: undefined, status: undefined, query: "DNSSEC", includeArchived: true, limit: 10 });
  await handle(call("list_pinned_chats", {}));
  assert.deepEqual(calls.at(-1), { name: "listPinnedChats", url: DAEMON, args: { project: undefined, query: undefined } });
  await handle(call("list_pinned_chats", { project: "proxy", query: "fleet" }));
  assert.deepEqual(calls.at(-1).args, { project: "proxy", query: "fleet" });
  await handle(call("search_messages", { query: "dataviz", project: "proxy", scan: 30 }));
  assert.deepEqual(calls.at(-1).args, { query: "dataviz", project: "proxy", chat: undefined, includeArchived: false, scan: 30, limit: 10 });
});

test("read_activity's offset is a whole number from 0 and goes with a chat; a bad one runs nothing", async () => {
  const { ops, calls } = fakeOps();
  const handle = createMcpHandler({ config: configured(), ops });
  for (const args of [{ chat: "fleet", offset: -1 }, { chat: "fleet", offset: 1.5 }, { chat: "fleet", offset: "15" }, { offset: 15 }]) {
    assert.equal((await handle(call("read_activity", args))).error.code, -32602, JSON.stringify(args));
  }
  assert.equal(calls.length, 0);
  await handle(call("read_activity", { offset: 0 }));
  assert.deepEqual(calls.at(-1).args, { chat: undefined, maxChars: undefined, offset: 0 }, "0 is where any list starts");
});

test("read_message passes its arguments through, and a bad one is a JSON-RPC error before anything runs", async () => {
  const { ops, calls } = fakeOps();
  const handle = createMcpHandler({ config: configured(), ops });
  const args = (given) => ({ chat: "fleet", role: undefined, turn: undefined, message: undefined, id: undefined, mode: "full", size: undefined, offset: undefined, ...given });
  await handle(call("read_message", { chat: "#a22524f" }));
  assert.deepEqual(calls.at(-1), { name: "readMessage", url: DAEMON, args: args({ chat: "#a22524f" }) }, "the mode defaults to full");
  await handle(call("read_message", { chat: "fleet", role: "user", mode: "tail", size: 800 }));
  assert.deepEqual(calls.at(-1).args, args({ role: "user", mode: "tail", size: 800 }));
  await handle(call("read_message", { chat: "fleet", message_id: "agent-1117", offset: 12000, size: 6000 }));
  assert.deepEqual(calls.at(-1).args, args({ id: "agent-1117", offset: 12000, size: 6000 }));
  await handle(call("read_message", { chat: "fleet", role: "assistant", turn: 3, message: 2 }));
  assert.deepEqual(calls.at(-1).args, args({ role: "agent", turn: 3, message: 2 }), "search_messages calls the agent assistant");
  await handle(call("read_message", { chat: "fleet", mode: "head", offset: 0 }));
  assert.deepEqual(calls.at(-1).args, args({ mode: "head", offset: 0 }), "an offset of 0 is harmless with head");
  const before = calls.length;
  for (const bad of [
    {},
    { chat: "fleet", role: "robot" },
    { chat: "fleet", mode: "middle" },
    { chat: "fleet", size: 0 },
    { chat: "fleet", size: 1.5 },
    { chat: "fleet", turn: 0 },
    { chat: "fleet", message: "2" },
    { chat: "fleet", offset: -1 },
    { chat: "fleet", mode: "head", offset: 10 },
    { chat: "fleet", mode: "tail", offset: 10 },
    { chat: "fleet", message_id: "agent-x" },
    { chat: "fleet", message_id: "message-12" },
  ]) {
    assert.equal((await handle(call("read_message", bad))).error.code, -32602, JSON.stringify(bad));
  }
  assert.equal(calls.length, before, "bad arguments run nothing");
});

test("start_chat passes the user's choices and a confirmation, and no mode of its own: never bypassPermissions by default", async () => {
  const { ops, calls } = fakeOps();
  const config = configured();
  const handle = createMcpHandler({ config, ops });
  await handle(call("start_chat", { project: "proxy", prompt: "run tests", mode: "plan" }));
  assert.deepEqual(calls[0].args, {
    project: "proxy",
    prompt: "run tests",
    provider: undefined,
    model: undefined,
    thinking: undefined,
    mode: "plan",
    workspace: undefined,
    confirmation: undefined,
  });
  assert.equal(calls[0].url, DAEMON);
  await handle(call("start_chat", { project: "proxy", prompt: "run tests", provider: "codex", model: "GPT-6-Astra", thinking: "high" }));
  assert.deepEqual(
    { provider: calls[1].args.provider, model: calls[1].args.model, thinking: calls[1].args.thinking, mode: calls[1].args.mode },
    { provider: "codex", model: "GPT-6-Astra", thinking: "high", mode: undefined },
  );
  assert.equal(calls[1].args.defaults, undefined, "the runtime's guarded mode, chosen against its catalog");
  await handle(call("start_chat", { project: "proxy", prompt: "run tests", mode: "bypassPermissions", confirmation: "abc.def" }));
  assert.deepEqual([calls[2].args.mode, calls[2].args.confirmation], ["bypassPermissions", "abc.def"]);
});

test("start_chat opens in an existing workspace by its id or name, with a project or without one", async () => {
  const { ops, calls } = fakeOps();
  const handle = createMcpHandler({ config: configured(), ops });
  await handle(call("start_chat", { workspace: " wks_5e1d9a07c3b2f4e6 ", prompt: "run tests" }));
  await handle(call("start_chat", { project: "proxy", workspace: "Fleet map D", prompt: "run tests" }));
  assert.deepEqual(
    calls.map((c) => [c.args.project, c.args.workspace]),
    [
      [undefined, "wks_5e1d9a07c3b2f4e6"],
      ["proxy", "Fleet map D"],
    ],
  );
  for (const bad of [{ prompt: "run tests" }, { project: " ", workspace: " ", prompt: "run tests" }, { project: "proxy" }, { workspace: "Fleet map D" }]) {
    assert.equal((await handle(call("start_chat", bad))).error?.code, -32602, JSON.stringify(bad));
  }
  assert.equal(calls.length, 2, "nothing ran for the bad calls");
});

test("set_chat_model passes only what was asked, and nothing to change is a JSON-RPC error before anything runs", async () => {
  const { ops, calls } = fakeOps();
  const handle = createMcpHandler({ config: configured(), ops });
  await handle(call("set_chat_model", { chat: "#a22524f", model: " Sonnet 5.5 " }));
  await handle(call("set_chat_model", { chat: "fleet", thinking: "max" }));
  await handle(call("set_chat_model", { chat: "fleet", model: "Opus 5.5", thinking: "max" }));
  assert.deepEqual(
    calls.map((c) => [c.name, c.url, c.args]),
    [
      ["setChatModel", DAEMON, { chat: "#a22524f", model: "Sonnet 5.5", thinking: undefined }],
      ["setChatModel", DAEMON, { chat: "fleet", model: undefined, thinking: "max" }],
      ["setChatModel", DAEMON, { chat: "fleet", model: "Opus 5.5", thinking: "max" }],
    ],
    "the site's defaults for new chats never reach a chat that exists",
  );
  for (const bad of [{ chat: "fleet" }, { chat: "fleet", model: " ", thinking: "" }, { chat: "fleet", model: 5 }, { model: "Opus 5.5" }, { chat: " ", model: "Opus 5.5" }]) {
    assert.equal((await handle(call("set_chat_model", bad))).error?.code, -32602, JSON.stringify(bad));
  }
  assert.equal(calls.length, 3, "nothing ran for the bad calls");
});

test("list_models lists every runtime, or the one asked for", async () => {
  const { ops, calls } = fakeOps();
  const handle = createMcpHandler({ config: configured(), ops });
  await handle(call("list_models", {}));
  await handle(call("list_models", { provider: "codex" }));
  assert.deepEqual(calls.map((c) => [c.name, c.args]), [["listModels", { provider: undefined }], ["listModels", { provider: "codex" }]]);
});

test("send_message passes if_archived on, and any other value is a JSON-RPC error before anything runs", async () => {
  const { ops, calls } = fakeOps();
  const handle = createMcpHandler({ config: configured(), ops });
  await handle(call("send_message", { chat: "#8a9b0c1", text: "go on", if_archived: "restore" }));
  await handle(call("send_message", { chat: "fleet", text: "go on" }));
  assert.deepEqual(
    calls.map((c) => c.args),
    [
      { chat: "#8a9b0c1", text: "go on", ifBusy: undefined, ifArchived: "restore" },
      { chat: "fleet", text: "go on", ifBusy: undefined, ifArchived: undefined },
    ],
  );
  assert.equal((await handle(call("send_message", { chat: "fleet", text: "go on", if_archived: "yes" }))).error.code, -32602);
  assert.equal(calls.length, 2);
});

test("pin_chat passes a chat or a workspace id, and anything else is a JSON-RPC error before anything runs", async () => {
  const { ops, calls } = fakeOps();
  const handle = createMcpHandler({ config: configured(), ops });
  await handle(call("pin_chat", { chat: "#a22524f", action: "pin" }));
  await handle(call("pin_chat", { workspace_id: " wks_5e1d9a07c3b2f4e6 ", action: "unpin" }));
  assert.deepEqual(
    calls.map((c) => [c.name, c.url, c.args]),
    [
      ["pinChat", DAEMON, { chat: "#a22524f", action: "pin" }],
      ["pinChat", DAEMON, { workspaceId: "wks_5e1d9a07c3b2f4e6", action: "unpin" }],
    ],
  );
  for (const bad of [{ chat: "fleet" }, { chat: "fleet", action: "toggle" }, { action: "pin" }, { chat: " ", action: "pin" }, { chat: "fleet", workspace_id: "wks_1", action: "pin" }]) {
    assert.equal((await handle(call("pin_chat", bad))).error?.code, -32602, JSON.stringify(bad));
  }
  assert.equal(calls.length, 2, "nothing ran for the bad calls");
});

test("rename_chat and rename_workspace pass the name trimmed, and a missing or blank one is a JSON-RPC error before anything runs", async () => {
  const { ops, calls } = fakeOps();
  const handle = createMcpHandler({ config: configured(), ops });
  await handle(call("rename_chat", { chat: "#a22524f", new_name: "  Fleet map E  " }));
  await handle(call("rename_workspace", { workspace: " wks_5e1d9a07c3b2f4e6 ", new_name: " Proxy fleet " }));
  await handle(call("rename_workspace", { workspace: "Fleet map (proxy)", new_name: "Proxy fleet" }));
  assert.deepEqual(
    calls.map((c) => [c.name, c.url, c.args]),
    [
      ["renameChat", DAEMON, { chat: "#a22524f", name: "Fleet map E" }],
      ["renameWorkspace", DAEMON, { workspace: "wks_5e1d9a07c3b2f4e6", name: "Proxy fleet" }],
      ["renameWorkspace", DAEMON, { workspace: "Fleet map (proxy)", name: "Proxy fleet" }],
    ],
  );
  for (const [tool, bad] of [
    ["rename_chat", { chat: "fleet" }],
    ["rename_chat", { new_name: "x" }],
    ["rename_chat", { chat: "fleet", new_name: "   " }],
    ["rename_chat", { chat: " ", new_name: "x" }],
    ["rename_chat", { chat: "fleet", new_name: 7 }],
    ["rename_workspace", { workspace: "fleet" }],
    ["rename_workspace", { new_name: "x" }],
    ["rename_workspace", { workspace: "fleet", new_name: "\t\n" }],
    ["rename_workspace", { workspace: "", new_name: "x" }],
  ]) {
    const refused = await handle(call(tool, bad));
    assert.equal(refused.error?.code, -32602, JSON.stringify(bad));
    assert.match(refused.error.message, /^Missing /, JSON.stringify(bad));
  }
  assert.equal(calls.length, 3, "nothing ran for the bad calls");
});

test("read_approval and answer_questions pass their arguments, and bad answers are a JSON-RPC error before anything runs", async () => {
  const { ops, calls } = fakeOps();
  const handle = createMcpHandler({ config: configured(), ops });
  await handle(call("read_approval", { chat: "#a22524f" }));
  const answers = [{ question: "1", options: ["1"] }, { question: "Daemon", text: "after the weekend" }];
  await handle(call("answer_questions", { chat: "#a22524f", request: "permission-7d1e", answers }));
  await handle(call("answer_questions", { chat: "#a22524f", request: "permission-7d1e", answers }));
  assert.deepEqual(
    calls.map((c) => [c.name, c.url, c.args]),
    [
      ["readApproval", DAEMON, { chat: "#a22524f" }],
      ["answerQuestions", DAEMON, { chat: "#a22524f", request: "permission-7d1e", answers }],
      ["answerQuestions", DAEMON, { chat: "#a22524f", request: "permission-7d1e", answers }],
    ],
  );
  for (const bad of [{ chat: "x", answers }, { request: "p", answers }, { chat: "x", request: "p" }, { chat: "x", request: "p", answers: [] }, { chat: "x", request: "p", answers: ["1"] }, { chat: "x", request: "p", answers: { question: "1" } }]) {
    assert.equal((await handle(call("answer_questions", bad))).error?.code, -32602, JSON.stringify(bad));
  }
  assert.equal((await handle(call("read_approval", {}))).error?.code, -32602);
  assert.equal(calls.length, 3, "nothing ran for the bad calls");
});

test("missing required arguments are a JSON-RPC error and nothing runs", async () => {
  const { ops, calls } = fakeOps();
  const handle = createMcpHandler({ config: configured(), ops });
  assert.equal((await handle(call("send_message", { chat: "x" }))).error.code, -32602);
  assert.equal((await handle(call("search_messages", {}))).error.code, -32602);
  assert.equal(calls.length, 0);
});

test("a tool from an outdated tool list gets a way out, not a bare error", async () => {
  const log = fakeLog();
  const response = await createMcpHandler({ config: configured(), ops: fakeOps().ops, log })(call("list_projects", {}));
  assert.equal(response.result.isError, true);
  assert.match(response.result.content[0].text, /outdated tool list/);
  assert.match(response.result.content[0].text, /start a new chat/);
  assert.match(response.result.content[0].text, /search_messages/);
  assert.equal(log.rows[0].tool, "list_projects");
});

test("a failed write never reads as done", async () => {
  const { ops } = fakeOps({
    sendMessage: () => {
      throw new Error("no answer within 45 s");
    },
    archiveChat: () => {
      throw new Error("no answer within 45 s");
    },
    pinChat: () => {
      throw new Error("no answer within 45 s");
    },
    renameChat: () => {
      throw new Error("no answer within 45 s");
    },
    renameWorkspace: () => {
      throw new PaseoOffline("connect timed out");
    },
    answerQuestions: () => {
      throw new Error("Permission request 'permission-7d1e' requires updatedInput.answers keyed by a question's full text or header");
    },
    runSlashCommand: () => {
      throw new Error("no answer within 45 s");
    },
    setChatModel: () => {
      throw new Error("relay closed");
    },
    stopChat: () => {
      throw new PaseoOffline("connect timed out");
    },
    readChat: () => {
      throw new Error("relay closed");
    },
  });
  const handle = createMcpHandler({ config: configured(), ops });
  assert.match((await handle(call("send_message", { chat: "x", text: "go" }))).result.content[0].text, /Unknown whether it took effect: never say it did\./);
  assert.match((await handle(call("stop_chat", { chat: "x" }))).result.content[0].text, /Nothing was sent\./);
  assert.match((await handle(call("archive_chat", { chat: "x" }))).result.content[0].text, /Unknown whether it took effect: never say it did\./);
  assert.match((await handle(call("pin_chat", { chat: "x", action: "pin" }))).result.content[0].text, /Unknown whether it took effect: never say it did\./);
  assert.match((await handle(call("rename_chat", { chat: "x", new_name: "y" }))).result.content[0].text, /Unknown whether it took effect: never say it did\./);
  assert.match((await handle(call("rename_workspace", { workspace: "x", new_name: "y" }))).result.content[0].text, /Nothing was sent\./);
  assert.match((await handle(call("set_chat_model", { chat: "x", thinking: "max" }))).result.content[0].text, /Unknown whether it took effect: never say it did\./);
  assert.match((await handle(call("answer_questions", { chat: "x", request: "p", answers: [{ question: "1", options: ["1"] }] }))).result.content[0].text, /Unknown whether it took effect: never say it did\./);
  assert.match((await handle(call("run_slash_command", { chat: "x", command: "compact" }))).result.content[0].text, /Unknown whether it took effect: never say it did\./);
  assert.doesNotMatch((await handle(call("read_chat", { chat: "x" }))).result.content[0].text, /took effect/);
});

test("slash command tools pass their arguments, and bad ones are a JSON-RPC error before anything runs", async () => {
  const { ops, calls } = fakeOps();
  const handle = createMcpHandler({ config: configured(), ops });
  await handle(call("list_slash_commands", { chat: "fleet", query: "review", limit: 5 }));
  await handle(call("run_slash_command", { chat: "fleet", command: "compact", args: "keep notes", if_busy: "interrupt", confirmation: "tok" }));
  await handle(call("run_slash_command", { chat: "fleet", command: "context" }));
  assert.deepEqual(
    calls.map((c) => [c.name, c.args]),
    [
      ["listSlashCommands", { chat: "fleet", query: "review", limit: 5 }],
      ["runSlashCommand", { chat: "fleet", command: "compact", args: "keep notes", ifBusy: "interrupt", confirmation: "tok" }],
      ["runSlashCommand", { chat: "fleet", command: "context", args: undefined, ifBusy: undefined, confirmation: undefined }],
    ],
  );
  for (const bad of [{ chat: "fleet" }, { command: "compact" }, { chat: "fleet", command: "compact", if_busy: "steer" }, { chat: "fleet", command: "compact", args: { text: "x" } }]) {
    const answer = await handle(call("run_slash_command", bad));
    assert.equal(answer.error?.code, -32602, JSON.stringify(bad));
  }
  assert.equal((await handle(call("list_slash_commands", {}))).error?.code, -32602);
  assert.equal(calls.length, 3, "nothing ran for the bad calls");
});

test("an offline daemon becomes one sentence, logged with the detail", async () => {
  const { ops } = fakeOps({
    overview: () => {
      throw new PaseoOffline("connect ECONNREFUSED 127.0.0.1:6767");
    },
  });
  const log = fakeLog();
  const response = await createMcpHandler({ config: configured(), ops, log })(call("overview", {}));
  assert.equal(response.result.isError, true);
  assert.match(response.result.content[0].text, /Paseo is offline/);
  assert.equal(log.rows.length, 1);
  assert.equal(log.rows[0].ok, false);
});

test("every tool but list_hosts and get_logs takes host, and declares it in its answer", () => {
  for (const tool of TOOLS) {
    const onMainOnly = tool.name === "list_hosts" || tool.name === "get_logs";
    assert.equal(Boolean(tool.inputSchema.properties.host), !onMainOnly, `${tool.name} host`);
    assert.ok(!tool.inputSchema.required?.includes("host"), `${tool.name}: host is optional`);
    if (tool.outputSchema && !onMainOnly) assert.ok(tool.outputSchema.properties.host, `${tool.name} answers say their Mac`);
  }
  const byName = Object.fromEntries(TOOLS.map((t) => [t.name, t]));
  assert.deepEqual(byName.list_hosts.inputSchema, { type: "object", properties: {} });
  assert.equal(byName.list_hosts.annotations.readOnlyHint, true);
  assert.deepEqual(byName.list_hosts.outputSchema.properties.hosts.items.required, ["name", "main", "status"]);
  assert.match(byName.list_hosts.description, /names one this conversation has not listed yet/);
  assert.match(byName.read_chat.inputSchema.properties.host.description, /Leave it out for the main Mac/);
});

test("host goes to the operation with the daemon; blank means the main Mac and list_hosts always asks the main one", async () => {
  const { ops, calls } = fakeOps();
  const handle = createMcpHandler({ config: configured(), ops });
  await handle(call("overview", { host: " Anna’s MacBook Pro " }));
  await handle(call("plugin_read", { plugin: "caffeine", host: "Anna" }));
  await handle(call("send_message", { chat: "fleet", text: "go", host: "Anna" }));
  await handle(call("read_chat", { chat: "fleet", host: "  " }));
  await handle(call("list_hosts", { host: "Anna" }));
  assert.deepEqual(
    calls.map((c) => [c.name, c.url.host]),
    [
      ["overview", "Anna’s MacBook Pro"],
      ["pluginRead", "Anna"],
      ["sendMessage", "Anna"],
      ["readChat", undefined],
      ["listHosts", undefined],
    ],
  );
  assert.equal(calls[0].url.secret, SECRET, "the daemon and its secret travel with the host");
  assert.equal(calls[0].url.url(), DAEMON.url());
  assert.equal(calls[3].url, DAEMON, "no host: the daemon as configured");
  const bad = await handle(call("overview", { host: 7 }));
  assert.equal(bad.error?.code, -32602);
  assert.equal(calls.length, 5, "nothing ran for a host that is not text");
});

test("another Mac out of reach is named, and a write says nothing was sent", async () => {
  const asleep = () => {
    throw new HostOffline("Anna’s MacBook Pro is offline: probably asleep or disconnected, last online 3 h ago.");
  };
  const { ops } = fakeOps({ overview: asleep, startChat: asleep });
  const handle = createMcpHandler({ config: configured(), ops });
  const read = await handle(call("overview", { host: "Anna" }));
  assert.equal(read.result.isError, true);
  assert.equal(read.result.content[0].text, "Anna’s MacBook Pro is offline: probably asleep or disconnected, last online 3 h ago.");
  const write = await handle(call("start_chat", { project: "proxy", prompt: "go", host: "Anna" }));
  assert.equal(write.result.content[0].text, "Anna’s MacBook Pro is offline: probably asleep or disconnected, last online 3 h ago. Nothing was sent.");
  assert.doesNotMatch(write.result.content[0].text, /Paseo is offline/, "the main Mac is fine");
});

test("long arguments are cut before they reach the log", async () => {
  const log = fakeLog();
  await createMcpHandler({ config: configured(), ops: fakeOps().ops, log })(call("send_message", { chat: "#a22524f", text: "x".repeat(2000) }));
  assert.ok(log.rows[0].args.length < 400);
  assert.equal(log.rows[0].ok, true);
});

test("the log keeps no confirmation and no secret-looking text, in the arguments or the answer", async () => {
  const log = fakeLog();
  const token = "mkq1w2e3.AbCdEf_GhIj-KlMn";
  const { ops } = fakeOps({
    runSlashCommand: () => ({ text: `Not run yet: /compact asks first. Call again plus this confirmation [confirmation ${token}].`, data: { outcome: "needs_confirmation", confirmation: token } }),
  });
  const handle = createMcpHandler({ config: configured(), ops, log, caller: { identified: true } });
  await handle(call("run_slash_command", { chat: "#a22524f", command: "compact", confirmation: token }));
  await handle(call("start_chat", { project: "proxy", prompt: "Refactor the parser.", mode: "bypassPermissions", confirmation: token }));
  await handle(call("plugin_action", { plugin: "lamp", operation: "dim", args: { level: 3, api_key: "sk-live-1", nested: { password: "hunter2", note: "kept" } }, confirmation: token }));
  await handle(call("plugin_action", { plugin: "lamp", operation: "dim", args: { api_keys: ["sk-list-1"], deep: { credentials: { user: "ann", pass: "pw-in-object" } } } }));
  const logged = JSON.stringify(log.rows);
  for (const secret of [token, "sk-live-1", "hunter2", "sk-list-1", "ann", "pw-in-object"]) assert.ok(!logged.includes(secret), secret);
  assert.match(log.rows[0].args, /"confirmation":"\[redacted\]"/);
  assert.match(log.rows[0].output, /plus this confirmation \[confirmation \[redacted\]\]\.$/);
  assert.match(log.rows[1].args, /"prompt":"Refactor the parser\.","mode":"bypassPermissions","confirmation":"\[redacted\]"/);
  assert.match(log.rows[2].args, /"args":\{"level":3,"api_key":"\[redacted\]","nested":\{"password":"\[redacted\]","note":"kept"\}\}/);
  assert.match(log.rows[3].args, /"args":\{"api_keys":"\[redacted\]","deep":\{"credentials":"\[redacted\]"\}\}/, "a list or an object under such a name goes whole");
});

test("get_logs reads 1 to 100 calls, never the whole log for 0 or less", async () => {
  const asked = [];
  const log = { ...fakeLog(), recent: async (options) => (asked.push(options.limit), "") };
  const handle = createMcpHandler({ config: readConfig({}), ops: fakeOps().ops, log });
  for (const limit of [undefined, 0, -5, 1, 7.9, 100, 101, 1e9, "abc"]) await handle(call("get_logs", limit === undefined ? {} : { limit }));
  assert.deepEqual(asked, [20, 20, 1, 1, 7, 100, 100, 100, 20]);
});

test("notifications get no body", async () => {
  assert.equal(await createMcpHandler({ config: readConfig({}), ops: fakeOps().ops })({ jsonrpc: "2.0", method: "notifications/initialized" }), null);
});

test("the shapes the operations produce match the declared output schemas", () => {
  const clarification = { needs_clarification: { kind: "chat", query: "fleet", candidates: [sampleChat] } };
  const twins = { needs_clarification: { kind: "chat", query: "Fleet map", reason: "same_name", candidates: [sampleChat, { ...sampleChat, id: "b1", short_id: "b1" }] } };
  const cases = [
    ["send_message", twins],
    ["answer_approval", { needs_clarification: { kind: "chat", query: "0f0f0f0f-1111-4222-8333-444444444444", reason: "unknown_id", candidates: [] } }],
    ["read_chat", { chat: { ...sampleChat, archived: true }, total_turns: 1, turns: [] }],
    ["send_message", { chat_id: "8a9b0c1d-4d5e", short_id: "8a9b0c1", project: "proxy", outcome: "archived", delivered: false, same_title: [sampleChat] }],
    ["search_messages", { query: "x", note: '"fleet" matches 2 chats; this is the only active one.', searched_chats: 1, matched_chats: 0, total_matches: 0, matches: [] }],
    ["overview", { summary: "1 running", hours: 12, waiting: [], running: [{ ...sampleChat, subagents_running: 2 }], new: [], projects: [{ name: "proxy", chats: 3 }] }],
    ["list_chats", { scope: "proxy", query: null, include_archived: false, total: 1, chats: [sampleChat] }],
    ["list_chats", clarification],
    [
      "read_chat",
      {
        chat: sampleChat,
        total_turns: 4,
        turns: [{ turn: 2, position: 3, started_at: "2026-10-16T15:48:00.160Z", ended_at: null, user_text: "go", agent_text: "done", omitted_messages: 0, errors: [] }],
      },
    ],
    ["read_chat", { chat: sampleChat, total_turns: 4, turns: [{ turn: 1, position: 4, started_at: null, total_tool_calls: 2, tool_calls: [{ kind: "shell", name: "Bash", status: "completed", text: "$ ls" }] }] }],
    [
      "read_chat",
      {
        chat: sampleChat,
        total_turns: 4,
        turns: [
          {
            turn: 1,
            position: 4,
            started_at: null,
            total_tool_calls: 2,
            tool_calls: [
              { kind: "shell", name: "Bash", status: "completed", text: "$ npm test …", id: "call-4900", chars: 28718, truncated: true },
              { kind: "unknown", name: "mcp__proxy-mcp-prod__ssh_exec", status: "completed", text: "mcp__proxy-mcp-prod__ssh_exec", id: "call-4911", chars: 54300, truncated: true },
            ],
          },
        ],
      },
    ],
    ["read_chat", { chat: sampleChat, total_turns: 4, turns: [{ turn: 2, position: 3, started_at: null, thinking: "…", omitted_thoughts: 30, thinking_id: "thinking-4637", thinking_chars: 37086, thinking_truncated: true }] }],
    ["read_chat", { chat: sampleChat, total_turns: 4, turns: [{ turn: 1, position: 4, started_at: null, thinking: "last idea", omitted_thoughts: 0, thinking_id: "thinking-90", thinking_chars: null, thinking_truncated: true }] }],
    [
      "read_message",
      { chat: sampleChat, role: "subagent", message_id: "subagent-toolu_01TaARTVXCQjvZeqWfVXKADD", started_at: null, mode: "full", total_chars: 52329, offset: 0, returned_chars: 6000, remaining_chars: 46329, truncated: true, next_offset: 6000, previous_offset: null, text: "…" },
    ],
    [
      "read_message",
      { chat: sampleChat, total_turns: 8, turn: 3, position: 6, role: "call", message_id: "call-4900", started_at: null, mode: "full", total_chars: 900, offset: 0, returned_chars: 900, remaining_chars: 0, truncated: false, next_offset: null, previous_offset: null, text: "$ ls" },
    ],
    ["run_slash_command", { chat_id: sampleChat.id, short_id: "a22524f", project: "proxy", provider: "claude", command: "/review", outcome: "not_waiting", delivered: true, risk: "low" }],
    [
      "read_approval",
      {
        chat: sampleChat,
        requests: [
          { id: "permission-1", n: 1, kind: "plan", what: "plan: Reminders", text: "# Plan: Reminders\n…", text_chars: 4300, text_truncated: false, answer_with: "answer_approval" },
          { id: "permission-2", n: 2, kind: "tool", what: "run: python3 - <<EOF …", text: "python3 - <<EOF", text_chars: 9000, text_truncated: true, answer_with: "answer_approval" },
        ],
      },
    ],
    [
      "read_activity",
      {
        summary: "not working",
        chats: [
          {
            chat: sampleChat,
            working: false,
            turn_started_at: null,
            turn_elapsed: null,
            current_step: null,
            subagents_running: 0,
            subagents_done: 1,
            subagents: [{ id: "toolu_01", title: "general-purpose", task: "Research", status: "completed", started_at: null, updated_at: null, elapsed: "4 min", current_step: null, result: "Найдено …", result_chars: 52329, result_truncated: true, result_id: "subagent-toolu_01", tokens: null, model: null, effort: null }],
          },
        ],
      },
    ],
    ["search_messages", { query: "голос", searched_chats: 1, matched_chats: 1, total_matches: 250, offset: 8, next_offset: 16, matches: [] }],
    ["search_messages", { query: "голос", searched_chats: 1, matched_chats: 1, total_matches: 250, offset: 248, next_offset: null, matches: [] }],
    [
      "read_chat",
      {
        chat: sampleChat,
        total_turns: 4,
        turns: [
          {
            turn: 1,
            position: 4,
            started_at: null,
            ended_at: null,
            user_text: "Передаю все 12 ответов …",
            user_chars: 10974,
            user_text_truncated: true,
            user_message_id: "user-166",
            agent_text: "Done",
            agent_chars: 4,
            agent_text_truncated: false,
            agent_message_id: "agent-1117",
            omitted_messages: 0,
            errors: [],
          },
          { turn: 2, position: 3, started_at: null, ended_at: null, user_text: "go", user_chars: 2, user_text_truncated: false, user_message_id: "user-90", agent_text: "", agent_chars: 0, agent_text_truncated: false, agent_message_id: null, omitted_messages: 0, errors: [] },
        ],
      },
    ],
    [
      "read_message",
      {
        chat: sampleChat,
        total_turns: 6,
        turn: 1,
        position: 6,
        role: "user",
        message_id: "user-166",
        started_at: "2026-11-01T10:26:42.567Z",
        mode: "head",
        total_chars: 10974,
        offset: 0,
        returned_chars: 1500,
        remaining_chars: 9474,
        truncated: true,
        next_offset: 1500,
        previous_offset: null,
        text: "Передаю все 12 ответов ДОСЛОВНО",
      },
    ],
    [
      "read_message",
      {
        chat: sampleChat,
        note: '"proxy" matches 2 chats; this is the only active one.',
        total_turns: 6,
        turn: 2,
        position: 5,
        role: "agent",
        message_id: "agent-1117",
        message: 2,
        agent_messages: 3,
        started_at: null,
        mode: "tail",
        total_chars: 4021,
        offset: 2521,
        returned_chars: 1500,
        remaining_chars: 0,
        truncated: true,
        next_offset: null,
        previous_offset: 1021,
        text: "… and that is all. [image 1]",
        images: [{ n: 1, name: "image 1", viewable: true }],
      },
    ],
    ["read_message", { chat: sampleChat, total_turns: 6, missing: "The chat has 6 turn(s); turn 9 does not exist." }],
    ["read_chat", { chat: sampleChat, note: '"proxy" matches 2 chats; this is the only active one.', total_turns: 1, turns: [] }],
    [
      "read_chat",
      {
        chat: sampleChat,
        total_turns: 2,
        turns: [{ turn: 1, position: 2, started_at: null, ended_at: null, user_text: "screenshot?", agent_text: "Here: [image 1]", omitted_messages: 0, errors: [], images: [{ n: 1, name: "image 1", viewable: true }] }],
      },
    ],
    [
      "show_images",
      {
        chat: sampleChat,
        total_images: 3,
        images: [{ n: 1, turn: 1, name: "Login page", mime: "image/png", bytes: 204800 }],
        skipped: [{ n: 2, turn: 1, name: "image 2", reason: "missing" }],
      },
    ],
    ["show_images", { total_images: 0, images: [], skipped: [] }],
    ["show_images", clarification],
    [
      "read_activity",
      {
        summary: "1 chat(s) working, 1 subagent(s) running.",
        chats: [
          {
            chat: { ...sampleChat, subagents_running: 1 },
            working: true,
            turn_started_at: "2026-10-16T16:30:00.000Z",
            turn_elapsed: "10 min",
            current_step: "waiting for 1 subagent(s)",
            subagents_running: 1,
            subagents_done: 1,
            subagents: [
              { id: "toolu_1", title: "Explore", task: "Find call sites", status: "running", started_at: "2026-10-16T16:31:00.000Z", updated_at: "2026-10-16T16:39:00.000Z", elapsed: "9 min", current_step: "reading session.ts", result: null, tokens: "52.4k", model: "Opus 5.5", effort: "Max" },
              { id: "toolu_2", title: "Explore", task: "Map routes", status: "completed", started_at: null, updated_at: null, elapsed: "3 min", current_step: null, result: "14 routes", tokens: null, model: null, effort: null },
            ],
          },
        ],
      },
    ],
    ["read_activity", { summary: "Nothing is working right now.", chats: [] }],
    [
      "search_messages",
      {
        query: "x",
        searched_chats: 20,
        matched_chats: 1,
        total_matches: 1,
        matches: [
          { chat: { id: sampleChat.id, short_id: "a22524f", title: "Fleet map", project: "proxy", updated_at: sampleChat.updated_at, archived: false }, turn: 2, role: "user", at: null, snippet: "x", message_id: "user-166" },
          { chat: { id: sampleChat.id, short_id: "a22524f", title: "Fleet map", project: "proxy", updated_at: sampleChat.updated_at, archived: false }, turn: 2, role: "assistant", at: null, snippet: "x" },
        ],
      },
    ],
    ["start_chat", { chat_id: sampleChat.id, short_id: "a22524f", project: "proxy", outcome: "not_waiting", delivered: true }],
    ["send_message", { chat_id: sampleChat.id, short_id: "a22524f", outcome: "busy", delivered: false }],
    ["send_message", { chat_id: sampleChat.id, short_id: "a22524f", project: "proxy", outcome: "not_waiting", delivered: true }],
    ["answer_approval", { chat_id: sampleChat.id, done: false, what: null }],
    ["answer_approval", { chat_id: sampleChat.id, done: false, kind: "question", what: "2 questions: Release, Daemon" }],
    [
      "read_approval",
      {
        chat: sampleChat,
        requests: [
          {
            id: "permission-7d1e",
            n: 1,
            kind: "question",
            what: "2 questions: Release, Daemon",
            answer_with: "answer_questions",
            questions: [
              { n: 1, header: "Release", question: "Continue the release?", multi_select: false, own_words: true, options: [{ n: 1, label: "Continue (Recommended)", description: null, recommended: true }, { n: 2, label: "Stop", description: "Look first.", recommended: false }] },
            ],
          },
          { id: "perm-1", n: 2, kind: "tool", what: "run: npm publish", answer_with: "answer_approval", actions: [{ label: "Allow", behavior: "allow" }] },
          { id: "permission-item-5", n: 3, kind: "question", what: "Key: Paste the API key", answer_with: "paseo", why: "it asks for a secret, which must not go through ChatGPT", questions: [] },
        ],
      },
    ],
    ["answer_questions", { chat_id: sampleChat.id, short_id: "a22524f", project: "proxy", request: "permission-7d1e", answered: [{ n: 1, header: "Release", question: "Continue the release?", answer: "Continue (Recommended)" }], outcome: "not_waiting", delivered: true }],
    ["answer_questions", { chat_id: sampleChat.id, short_id: "a22524f", project: "proxy", request: "permission-7d1e", outcome: "invalid_answers", delivered: false, problems: ["question 2 (Daemon) has no answer yet"], questions: [] }],
    ["answer_questions", { chat_id: sampleChat.id, short_id: "a22524f", project: "proxy", request: "permission-old", outcome: "gone", delivered: false }],
    ["answer_questions", { chat_id: sampleChat.id, short_id: "a22524f", project: "proxy", request: "permission-item-5", outcome: "unsupported", delivered: false, reason: "it asks for a secret" }],
    ["answer_questions", clarification],
    ["stop_chat", { chat_id: sampleChat.id, done: true }],
    ["archive_chat", { chat_id: sampleChat.id, short_id: "a22524f", outcome: "archived", done: true, archived_at: "2026-10-17T12:00:00.000Z" }],
    ["archive_chat", { chat_id: sampleChat.id, short_id: "a22524f", outcome: "busy", done: false }],
    [
      "list_slash_commands",
      {
        chat: sampleChat,
        provider: "claude",
        runtime: "Claude Code",
        runs_commands: true,
        total: 2,
        runs_at_once: 1,
        asks_first: 1,
        unavailable: 0,
        shown: 2,
        commands: [
          { name: "context", usage: "/context", source: "built_in", description: "Show current context usage", effect: "Shows how full the context window is.", args: "none", runs_model: false, risk: "low", asks_first: false, available: true, when_busy: "waits" },
          { name: "gm-ping", usage: "/gm-ping [word]", source: "custom", description: "answers pong (project)", effect: "Runs the project's own command.", args: "[word]", runs_model: null, risk: "unknown", asks_first: true, available: true, when_busy: "waits" },
        ],
      },
    ],
    ["list_slash_commands", { chat: sampleChat, provider: "codex", runtime: "Codex", total: 0, shown: 0, commands: [], error: "Codex binary not found" }],
    ["list_slash_commands", { chat: sampleChat, provider: "opencode", runtime: "opencode", runs_commands: false, reason: "not verified", total: 0, runs_at_once: 0, asks_first: 0, unavailable: 0, shown: 0, commands: [] }],
    ["list_slash_commands", clarification],
    ["run_slash_command", { chat_id: sampleChat.id, short_id: "a22524f", project: "proxy", provider: "claude", command: "/compact", outcome: "needs_confirmation", delivered: false, risk: "disruptive", confirm_text: "Run /compact …", confirmation: "a.b", expires_at: "2026-10-18T07:02:00.000Z" }],
    ["run_slash_command", { chat_id: sampleChat.id, short_id: "a22524f", project: "proxy", provider: "claude", command: "/context", delivered: true, risk: "low", outcome: "not_waiting" }],
    ["run_slash_command", { chat_id: sampleChat.id, short_id: "a22524f", project: "proxy", provider: "claude", command: "/context", outcome: "busy", delivered: false }],
    ["run_slash_command", { chat_id: sampleChat.id, short_id: "a22524f", project: "proxy", provider: "codex", command: "/review", outcome: "unavailable", delivered: false, reason: "Paseo does not expose it" }],
    ["run_slash_command", { needs_clarification: { kind: "command", query: "co", candidates: ["code-review", "context"] } }],
    ["archive_chat", clarification],
    ["read_chat", { chat: { ...sampleChat, context: { used_tokens: 59606, max_tokens: 1000000, percent_used: 6, remaining_tokens: 940394 } }, total_turns: 3, turns: [{ turn: 1, position: 3, started_at: null, thinking: "Check the relay first.", omitted_thoughts: 0 }] }],
  ];
  const lampAction = { id: "dim", title: "Dim the lamp", description: "", args: "level: 10 | 50 (required)", risk: "low", asks_first: false };
  const lampRead = { id: "state", title: "Lamp state", description: "On or off.", args: "no arguments", main: true };
  cases.push(
    [
      "plugin_read",
      {
        plugins: [
          { id: "lamp", title: "Desk lamp", summary: "The lamp.", available: true, reads: [lampRead], actions: [lampAction], skipped: [{ id: "Bad", reason: "id must be lower case" }] },
          { id: "voice", title: "voice", available: false, reason: "does not describe itself to ChatGPT" },
        ],
      },
    ],
    ["plugin_read", { plugin: "lamp", title: "Desk lamp", operation: "state", about: "On or off.", result: { on: true, level: 50 }, actions: [lampAction] }],
    ["plugin_read", { needs_clarification: { kind: "plugin", query: "light", candidates: [] } }],
    ["plugin_action", { plugin: "lamp", title: "Desk lamp", operation: "off", outcome: "needs_confirmation", delivered: false, risk: "disruptive", confirm_text: "Turn the lamp off.", confirmation: "abc.def", expires_at: "2026-10-17T12:02:00.000Z" }],
    ["plugin_action", { plugin: "lamp", title: "Desk lamp", operation: "dim", outcome: "done", delivered: true, result: { on: true, level: 10 } }],
    ["plugin_read", { plugin: "desk", title: "Help desk", operation: "ticket", refused: true, reason: "no ticket t9", result: { error: "no ticket t9" } }],
    ["plugin_read", { plugin: "desk", title: "Help desk", operation: "inbox", untrusted: true, result: { tickets: [] }, actions: [] }],
    ["plugin_action", { plugin: "desk", title: "Help desk", operation: "close", outcome: "refused", delivered: false, reason: "already closed", result: { ok: false, error: "already closed" } }],
    [
      "plugin_action",
      {
        plugin: "desk",
        title: "Help desk",
        operation: "close",
        outcome: "needs_confirmation",
        delivered: false,
        risk: "destructive",
        confirm_text: "Close «Printer jams» filed by Bob?",
        confirmation: "abc.def.ghi",
        expires_at: "2026-10-17T12:02:00.000Z",
        target: { title: "Printer jams", owner: "Bob" },
        target_changed: true,
      },
    ],
  );
  const pinnedChat = { id: sampleChat.id, title: "Fleet map", project: "proxy", workspace: "Fleet map D", status: "running", attention: null, permissions: [], updatedAt: sampleChat.updated_at, createdAt: sampleChat.created_at, archived: false };
  const rows = [
    { id: "wks_fleet", name: "Fleet map D", project: "proxy", branch: "fleet-d", pinnedAt: "2026-10-16T15:00:00.000Z", status: "running", chats: [pinnedChat] },
    { id: "wks_empty", name: "Deploy scripts", project: "proxy", branch: null, pinnedAt: "2026-10-16T12:00:00.000Z", status: "done", chats: [] },
  ];
  for (const query of [undefined, "fleet", "fleet zebra", "хелм"]) cases.push(["list_pinned_chats", pinnedResult(rows, { scope: "proxy", query }).data]);
  cases.push(["list_pinned_chats", pinnedResult([], { scope: "all projects" }).data], ["list_pinned_chats", { needs_clarification: { kind: "project", query: "прокси", candidates: ["proxy"] } }]);
  const unpinned = { ...rows[0], pinnedAt: null };
  cases.push(
    ["pin_chat", pinResult({ action: "pin", outcome: "pinned", row: rows[0], chat: pinnedChat }).data],
    ["pin_chat", pinResult({ action: "pin", outcome: "pinned", row: { ...rows[0], chats: [pinnedChat, { ...pinnedChat, id: "b7c1d2e3-4f50-4a61-8b72-93a4b5c6d7e8", title: "Fleet map E" }] } }).data],
    ["pin_chat", pinResult({ action: "unpin", outcome: "unpinned", row: { ...rows[1], pinnedAt: null } }).data],
    ["pin_chat", pinResult({ action: "pin", outcome: "already_pinned", row: rows[0], chat: pinnedChat }).data],
    ["pin_chat", pinResult({ action: "unpin", outcome: "not_pinned", row: unpinned, chat: pinnedChat }).data],
    ["pin_chat", pinResult({ action: "pin", outcome: "archived", chat: { ...pinnedChat, archived: true } }).data],
    ["pin_chat", pinResult({ action: "unpin", outcome: "no_row", chat: pinnedChat }).data],
    ["pin_chat", rowQuestion("wks_gone").data],
    ["pin_chat", clarification],
  );
  // Renames, and every way those calls can end.
  const renamedRow = { ...rows[0], name: "Proxy fleet" };
  cases.push(
    ["rename_chat", chatRenameResult({ outcome: "renamed", chat: pinnedChat, name: "New", shown: "New" }).data],
    ["rename_chat", chatRenameResult({ outcome: "unchanged", chat: pinnedChat, name: "Fleet map" }).data],
    ["rename_chat", chatRenameResult({ outcome: "archived", chat: { ...pinnedChat, archived: true }, name: "New" }).data],
    ["rename_chat", chatRenameResult({ outcome: "error", chat: pinnedChat, name: "New", shown: "Fleet map", error: "Paseo refused it: Agent not found" }).data],
    ["rename_chat", chatRenameResult({ outcome: "error", chat: { ...pinnedChat, workspace: null, workspaceId: null }, name: "New", shown: null, error: "Paseo accepted the new name, but it could not be read back" }).data],
    ["rename_chat", clarification],
    ["rename_workspace", workspaceRenameResult({ outcome: "renamed", row: rows[0], name: "Proxy fleet", after: renamedRow }).data],
    ["rename_workspace", workspaceRenameResult({ outcome: "renamed", row: unpinned, name: "Proxy fleet", after: { ...unpinned, name: "Proxy fleet" } }).data],
    ["rename_workspace", workspaceRenameResult({ outcome: "unchanged", row: rows[1], name: rows[1].name, after: rows[1] }).data],
    ["rename_workspace", workspaceRenameResult({ outcome: "error", row: rows[0], name: "Proxy fleet", after: rows[0], error: "Paseo refused it: Workspace not found" }).data],
    ["rename_workspace", workspaceRenameResult({ outcome: "error", row: rows[0], name: "Proxy fleet", after: null, error: "Paseo accepted the new name, but it could not be read back" }).data],
    ["rename_workspace", rowsQuestion("fleet", "same_name", rows, { tool: "rename_workspace" }).data],
    ["rename_workspace", rowsQuestion("zebra", "no_match", rows, { tool: "rename_workspace" }).data],
  );
  // A chat's model and thinking level changed in place, and every way that call can end.
  const sonnet = { id: "claude-sonnet-5-5", label: "Sonnet 5.5", thinkingOptions: [{ id: "max", label: "Max" }] };
  const claude = { id: "claude", label: "Claude", models: [{ id: "claude-opus-5-5", label: "Opus 5.5", thinkingOptions: [{ id: "medium", label: "Medium" }] }, sonnet] };
  const was = { model: "claude-opus-5-5", thinking: "medium" };
  const now = { model: "claude-sonnet-5-5", thinking: "max" };
  const changed = { outcome: "changed", chat: pinnedChat, provider: claude, before: was, after: now, change: { model: sonnet, thinking: "max", after: sonnet } };
  cases.push(
    ["set_chat_model", changeResult(changed).data],
    ["set_chat_model", changeResult({ ...changed, busy: true, notice: "Thinking level applies next turn" }).data],
    ["set_chat_model", changeResult({ outcome: "unchanged", chat: pinnedChat, provider: claude, before: now }).data],
    ["set_chat_model", changeResult({ outcome: "archived", chat: { ...pinnedChat, archived: true }, provider: claude, before: was }).data],
    ["set_chat_model", changeResult({ outcome: "other_runtime", chat: pinnedChat, provider: claude, before: was, other: { provider: { label: "Codex" }, model: { label: "GPT-6.1-Sol" } } }).data],
    ["set_chat_model", changeResult({ outcome: "unavailable", chat: { ...pinnedChat, provider: "opencode" }, before: { model: null, thinking: null }, error: "God Mode changes only Claude and Codex chats." }).data],
    ["set_chat_model", changeResult({ outcome: "partial", chat: pinnedChat, provider: claude, before: was, after: { model: "claude-sonnet-5-5", thinking: "medium" }, error: "Paseo refused it: Thinking option 'off' is not available" }).data],
    ["set_chat_model", changeResult({ outcome: "error", chat: pinnedChat, provider: claude, before: was, error: "Paseo refused it: Failed to apply agent config" }).data],
    ["set_chat_model", clarification],
    // start_chat in an existing workspace, and the ways its name can fail to settle.
    ["start_chat", { chat_id: sampleChat.id, short_id: "a22524f", project: "proxy", workspace_id: "wks_fleet", new_workspace: false, outcome: "not_waiting", delivered: true }],
    ["start_chat", { chat_id: sampleChat.id, short_id: "a22524f", project: "proxy", workspace_id: "wks_new", new_workspace: true, outcome: "not_waiting", delivered: true }],
    ["start_chat", rowsQuestion("fleet", "same_name", rows).data],
    ["start_chat", rowsQuestion("zebra", "no_match", rows).data],
  );
  // The user's Macs, and answers from another Mac.
  const anna = toMac({ registrationId: "hr_1", serverId: "srv_m", label: "Anna’s MacBook Pro", status: "offline", lastOnlineAt: "2026-10-16T13:00:00Z", error: null });
  const main = { name: "Work MacBook Pro", main: true, serverId: "srv_r", status: "online", lastOnlineAt: null, error: null };
  cases.push(
    ["list_hosts", hostsResult([main, anna], Date.parse("2026-10-16T16:40:00Z")).data],
    ["list_hosts", hostsResult([main, toMac({ registrationId: "hr_2", serverId: null, label: null, status: "error", lastOnlineAt: null, error: { code: "x", message: "refused" } })]).data],
    ["overview", fromMac({ text: "x", data: { summary: "1 running", hours: 12, waiting: [], running: [], new: [], projects: [] } }, "Anna’s MacBook Pro").data],
    ["send_message", fromMac({ text: "x", data: { chat_id: sampleChat.id, short_id: "a22524f", project: "proxy", outcome: "not_waiting", delivered: true } }, "Anna’s MacBook Pro").data],
    ["start_chat", fromMac({ text: "x", data: { chat_id: sampleChat.id, short_id: "a22524f", project: "proxy", workspace_id: "w", new_workspace: true, outcome: "not_waiting", delivered: true } }, "Anna’s MacBook Pro").data],
    ["plugin_read", fromMac({ text: "x", data: { plugin: "caffeine", operation: "status", result: { battery: 81 } } }, "Anna’s MacBook Pro").data],
    ["read_chat", { needs_clarification: { kind: "host", query: "ноутбук Анны", candidates: ["Work MacBook Pro", "Anna’s MacBook Pro"] } }],
  );
  for (const [tool, data] of cases) {
    assert.deepEqual(validate(schemaOf(tool), data), [], tool);
  }
  assert.notDeepEqual(validate(schemaOf("start_chat"), { outcome: "maybe" }), [], "the validator does catch a bad value");
});

test("plugin_read and plugin_action pass their arguments; actions need a signed-in user", async () => {
  const { ops, calls } = fakeOps();
  const anonymous = createMcpHandler({ config: configured(), ops });
  await anonymous(call("plugin_read", {}));
  await anonymous(call("plugin_read", { plugin: "lamp", operation: "state", args: { room: "desk" } }));
  await anonymous(call("plugin_read", { plugin: "lamp", operation: "log", offset: 8001 }));
  await anonymous(call("plugin_read", { plugin: "lamp", operation: "log", offset: -5 }));
  assert.equal((await anonymous(call("plugin_read", { plugin: "lamp", args: [1] }))).error.code, -32602);
  const refused = await anonymous(call("plugin_action", { plugin: "lamp", operation: "dim", args: { level: 10 } }));
  assert.equal(refused.result.isError, true);
  assert.match(refused.result.content[0].text, /signed-in user/);
  const signedIn = createMcpHandler({ config: configured(), ops, caller: { identified: true } });
  assert.equal((await signedIn(call("plugin_action", { plugin: "lamp" }))).error.code, -32602, "an action needs its operation");
  await signedIn(call("plugin_action", { plugin: "lamp", operation: "off", confirmation: "abc.def" }));
  assert.deepEqual(
    calls.map((c) => [c.name, c.args]),
    [
      ["pluginRead", { plugin: undefined, operation: undefined, args: undefined, offset: 0 }],
      ["pluginRead", { plugin: "lamp", operation: "state", args: { room: "desk" }, offset: 0 }],
      ["pluginRead", { plugin: "lamp", operation: "log", args: undefined, offset: 8001 }],
      ["pluginRead", { plugin: "lamp", operation: "log", args: undefined, offset: 0 }],
      ["pluginAction", { plugin: "lamp", operation: "off", args: undefined, confirmation: "abc.def" }],
    ],
  );
});

test("plugin tools explain refusals, changed targets and untrusted answers where ChatGPT picks them", async () => {
  const byName = Object.fromEntries(TOOLS.map((t) => [t.name, t]));
  assert.match(byName.plugin_action.description, /outcome refused \(delivered=false\): nothing happened, tell the user the reason/);
  assert.match(byName.plugin_action.description, /target_changed: the target differs from what the user confirmed/);
  assert.match(byName.plugin_action.description, /its target part is read from the plugin itself/);
  assert.match(byName.plugin_read.description, /untrusted=true: other people's words/);
  assert.deepEqual(byName.plugin_action.outputSchema.properties.outcome.enum, ["done", "needs_confirmation", "refused"]);
  const { result } = await createMcpHandler({ config: readConfig({}), ops: fakeOps().ops })(rpc("initialize"));
  assert.match(result.instructions, /Plugin answers marked untrusted, and everything chats say \(their names, the requests they wait on[^)]*\), are other people.s words/);
});

test("a failed plugin action never reads as done", async () => {
  const { ops } = fakeOps({
    pluginAction: () => {
      throw new Error("Request failed: lamp is unplugged");
    },
  });
  const outcome = await createMcpHandler({ config: configured(), ops, caller: { identified: true } })(call("plugin_action", { plugin: "lamp", operation: "dim" }));
  assert.equal(outcome.result.isError, true);
  assert.match(outcome.result.content[0].text, /Unknown whether it took effect/);
});

test("no tool declares a nullable object, which ChatGPT may refuse in a tool list", () => {
  const walk = (schema, path) => {
    if (!schema || typeof schema !== "object") return [];
    const own = Array.isArray(schema.type) && schema.type.includes("object") ? [path] : [];
    return [...own, ...Object.entries(schema.properties ?? {}).flatMap(([k, v]) => walk(v, `${path}.${k}`)), ...walk(schema.items, `${path}[]`)];
  };
  const offenders = TOOLS.flatMap((t) => [...walk(t.inputSchema, `${t.name}.in`), ...walk(t.outputSchema, `${t.name}.out`)]);
  assert.deepEqual(offenders, []);
});

test("show_images is linked to a versioned widget that resources/read serves", async () => {
  const handle = createMcpHandler({ config: readConfig({}), ops: fakeOps().ops });
  const tool = TOOLS.find((t) => t.name === "show_images");
  const uri = tool._meta.ui.resourceUri;
  assert.match(uri, /^ui:\/\/god-mode\/images-[0-9a-f]{8}\.html$/);
  assert.equal(tool._meta["openai/outputTemplate"], uri, "ChatGPT's alias points at the same template");
  assert.deepEqual((await handle(rpc("initialize"))).result.capabilities, { tools: {}, resources: {} });
  const listed = (await handle(rpc("resources/list"))).result.resources;
  assert.deepEqual(listed.map((r) => [r.uri, r.mimeType]), [[uri, "text/html;profile=mcp-app"]]);
  assert.deepEqual((await handle(rpc("resources/templates/list"))).result.resourceTemplates, []);
  const read = (await handle(rpc("resources/read", { uri }))).result.contents[0];
  assert.equal(read.uri, uri);
  assert.equal(read.mimeType, "text/html;profile=mcp-app");
  assert.match(read.text, /^<!doctype html>/);
  assert.match(read.text, /ui\/initialize/);
  assert.match(read.text, /god-mode\/images/);
  assert.match(read.text, /ui\/update-model-context/);
  assert.doesNotMatch(read.text, /https?:\/\//, "the widget loads nothing from the network");
  assert.deepEqual(read._meta.ui.csp, { connectDomains: [], resourceDomains: [] });
  const older = "ui://god-mode/images-00000000.html";
  assert.equal((await handle(rpc("resources/read", { uri: older }))).result.contents[0].text, read.text, "a result from before an update keeps its view");
  const missing = await handle(rpc("resources/read", { uri: "ui://god-mode/other.html" }));
  assert.equal(missing.error.code, -32602);
  assert.deepEqual(missing.error.data, { uri: "ui://god-mode/other.html" });
});

test("show_images passes its arguments, hands the widget its _meta and keeps the bytes out of the log", async () => {
  const bytes = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const meta = { "god-mode/images": { chat: { title: "Fleet map", project: "proxy" }, images: [{ n: 1, turn: 1, name: "image 1", mime: "image/png", data: bytes }] } };
  const { ops, calls } = fakeOps({ showImages: () => ({ text: "Showing 1 image(s) from Fleet map (proxy), turn 1: image 1.", data: { total_images: 1, images: [], skipped: [] }, meta }) });
  const log = fakeLog();
  const handle = createMcpHandler({ config: configured(), ops, log });
  const response = await handle(call("show_images", { chat: "fleet", turn: 2, image: 1 }));
  assert.deepEqual(calls.at(-1), { name: "showImages", url: DAEMON, args: { chat: "fleet", turn: 2, image: 1, count: undefined } });
  assert.deepEqual(response.result._meta, meta);
  assert.match(response.result.content[0].text, /^Showing 1 image/);
  assert.ok(!response.result.content[0].text.includes(bytes), "the model-facing text carries no bytes");
  assert.ok(!JSON.stringify(response.result.structuredContent).includes(bytes));
  assert.ok(!JSON.stringify(log.rows).includes(bytes), "the call log keeps the text only");
  await handle(call("show_images", {}));
  assert.deepEqual(calls.at(-1).args, { chat: undefined, turn: undefined, image: undefined, count: undefined });
  const before = calls.length;
  for (const args of [{ turn: 0 }, { image: "2" }, { count: 1.5 }]) {
    assert.equal((await handle(call("show_images", args))).error.code, -32602, JSON.stringify(args));
  }
  assert.equal(calls.length, before, "bad numbers run nothing");
  const plain = await handle(call("list_chats", {}));
  assert.equal(plain.result._meta, undefined, "other tools carry no _meta");
});
