// Paseo operations behind the God Mode tools. Each call opens one connection to the
// Paseo daemon on this Mac, does its work and closes. Every operation returns
// { text, data }: text to be read or spoken by the assistant, and data, the same
// facts as fields (the tools' structuredContent).
//
// `target` says how to reach the daemon: url() and credential() are read on every
// call, so a restarted daemon is picked up; secret signs confirmations; host, when set,
// names another of the user's Macs, reached through this Mac's Paseo (see Macs below).
// Unsupported import paths: keep @getpaseo/* pinned and re-run core/probe.mjs before bumping it.
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { createHostChannelTransport } from "@getpaseo/client/internal/hosts";
import {
  activityData,
  activityText,
  callText,
  candidatesText,
  charCount,
  chatData,
  chatLine,
  chatName,
  chatQuestion,
  chatRenameResult,
  chatState,
  choiceLine,
  contextLine,
  contextOf,
  describePermission,
  describeStep,
  fromMac,
  hasEveryWord,
  hostsResult,
  hostState,
  imageHint,
  imageMime,
  imageName,
  imageRef,
  imagesText,
  imageTarget,
  isStep,
  joined,
  latestFirst,
  MESSAGE_MODES,
  MESSAGE_PAGE,
  MESSAGE_PIECE,
  messageData,
  messageRef,
  messageText,
  messageWindow,
  namedChat,
  normalize,
  oneLine,
  parseMessageRef,
  pinnedResult,
  pinResult,
  pinRowFor,
  quoted,
  resolve,
  rowQuestion,
  rowsQuestion,
  settleChat,
  settleRow,
  snippet,
  subagentPage,
  subagentRef,
  toIso,
  toMac,
  toolCallData,
  truncate,
  withImagePlaceholders,
  withoutHidden,
  withoutImages,
  workspaceRenameResult,
} from "./text.mjs";
import {
  actionsLine,
  actionSummary,
  checkConfirmation,
  confirmationText,
  DESCRIBE_METHOD,
  issueConfirmation,
  judgeOutcome,
  otherReads,
  parseCapabilities,
  pickOperation,
  pickPlugin,
  prepareArgs,
  projectResult,
  readsLine,
  readSummary,
  resultLines,
  resultPage,
  signature,
  targetFacts,
  UNTRUSTED_NOTE,
} from "./capabilities.mjs";
import {
  adapterFor,
  commandData,
  commandText,
  compactionNote,
  confirmText,
  describeCommands,
  filterCommands,
  findCommand,
  listText,
  prepareCommandArgs,
  runRisk,
  splitCommand,
  withoutRepeatAfterCompaction,
} from "./slash.mjs";
import { catalogEntry, CHANGEABLE, changeResult, chooseChange, chooseStart, modeGuard, modelsData, modelsText, pickProvider, runtimeOf } from "./models.mjs";
import { answeredResult, answerResponse, approvalResult, prepareAnswers, questionsNeedAnswers } from "./questions.mjs";

const CONNECT_TIMEOUT_MS = 5_000;
const CHAT_PAGE = 200;
// Workspaces per page; Paseo serves at most 200.
const WORKSPACE_PAGE = 200;
const TURN_ENTRIES = 400;
const COMMANDS_SHOWN = 8;
const MAX_TURNS = 10;
const SEARCH_SCAN = { default: 20, max: 50 };
const SEARCH_CONCURRENCY = 8;
// Which chats are asked for their subagents: Paseo's chat list does not count them, and asking a chat
// it has not loaded takes seconds. Only a chat at work or changed lately is asked; a subagent quietly
// working in a chat nobody touched for a day is let go (measured on a live Paseo with 200 chats: about
// 20 asked in milliseconds, against 8 s for all of them).
const SUBAGENTS_FRESH_MS = 24 * 3_600_000;
// read_activity without a chat: how many subagents of each chat to show.
const SUBAGENTS_SHOWN = 6;
// read_activity for a named chat: how many of its subagents one answer lists, each with its result,
// so that an answer stays within the size known to reach the model whole.
const SUBAGENTS_PAGE = 15;
const SUBAGENT_TAIL = 12;
// show_images: what one answer carries (a Paseo screenshot is 50-500 KB) and how far it looks.
const IMAGE_MAX_BYTES = 1_000_000;
const IMAGES_MAX_BYTES = 1_500_000;
const IMAGES_SHOWN = 4;
const IMAGE_RECENT_TURNS = 3;
const IMAGE_SCAN_TURNS = 10;
const IMAGE_SCAN_CHATS = 8;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class PaseoOffline extends Error {}
// Another Mac the call named is out of reach, and nothing ran there. The message names it.
export class HostOffline extends Error {}

const clamp = (value, min, max) => Math.min(Math.max(value, min), max);

// Runs fn(client, place) on the Mac the call is for: this one, or the one target.host names.
// place.secret signs the confirmations issued there. A chat id this Mac does not know is looked
// up on the other Macs, so a chat found there keeps working without naming its Mac again.
async function withDaemon(target, fn) {
  const url = target?.url?.();
  if (!url) throw new PaseoOffline("Paseo is not running on this Mac, or it listens on a unix socket.");
  const client = new DaemonClient({
    url,
    // A fresh id per connection, so parallel tool calls never look like one client.
    clientId: `god-mode-${crypto.randomUUID()}`,
    clientType: "mcp",
    connectTimeoutMs: CONNECT_TIMEOUT_MS,
    localCredential: () => target.credential?.() ?? undefined,
    reconnect: { enabled: false },
  });
  try {
    await client.connect();
  } catch (error) {
    await client.close().catch(() => {});
    throw new PaseoOffline(String(error?.message ?? error));
  }
  try {
    const here = { secret: target.secret };
    if (target.host) {
      const picked = await pickMac(client, target.host);
      if (picked.ask) return picked.ask;
      return picked.mac.main ? await fn(client, here) : await onMac(client, picked.mac, target, fn);
    }
    const result = await fn(client, here);
    return unknownChat(result) ? ((await chatElsewhere(client, target, fn, result.data.needs_clarification.query)) ?? result) : result;
  } finally {
    await client.close().catch(() => {});
  }
}

// ---- Macs --------------------------------------------------------------------------------------
// Other Macs are Paseo's connected hosts of this Mac's daemon (`paseo host add`, or Connect on God
// Mode's screen). A call reaches one over a route: a session of that Mac's daemon carried by this
// one, with the rights of the link, which are the owner's. Nothing ever falls back to another Mac.

const ROUTE_TIMEOUT_MS = 5_000;

// This Mac first, then the Macs connected to its Paseo, as list_hosts gives them.
async function fetchMacs(client) {
  const { self, hosts } = await client.listHosts();
  return [{ name: self.label, main: true, serverId: self.serverId, status: "online", lastOnlineAt: null, error: null }, ...hosts.map(toMac)];
}

// The Mac a name means, or the question (tests drive it with a fake client): its exact name, or the
// one Mac whose name has every word said. Stricter than a chat's name, since a word every Mac shares
// ("Mac") must never send a call to the wrong one. Without a match every Mac comes back, so the
// assistant can map the user's words ("ноутбук Анны") to a name ("Anna's MacBook Pro") and call again.
export async function pickMac(client, query) {
  const macs = await fetchMacs(client);
  const exact = macs.filter((m) => normalize(m.name) === normalize(query));
  const fits = exact.length ? exact : macs.filter((m) => hasEveryWord(m.name, query));
  if (fits.length === 1) return { mac: fits[0] };
  const names = macs.map((m) => (m.main ? `${m.name} (main)` : m.name));
  const text =
    fits.length > 1
      ? candidatesText("Mac", query, fits.map((m) => m.name))
      : `No Mac is called "${query}", so nothing was done. The user's Macs: ${names.join(", ")}. If the user's words mean one of them, call again with its name as host (leave host out for the main Mac); otherwise ask which one.${macs.length === 1 ? " Other Macs are added with Connect on God Mode's screen in Paseo." : ""}`;
  return { ask: clarification("host", query, text, (fits.length > 1 ? fits : macs).map((m) => m.name)) };
}

// Runs fn on another Mac over a route of this Mac's daemon, and says the answer came from there.
// Confirmations issued there are signed for that Mac alone.
async function onMac(local, mac, target, fn) {
  if (mac.status !== "online") throw new HostOffline(`${mac.name} is ${hostState(mac)}.`);
  const scopeId = `god-mode-${crypto.randomUUID()}`;
  let routeId;
  try {
    routeId = await within(local.openHostRoute(mac.serverId, scopeId), ROUTE_TIMEOUT_MS, "opening a route");
  } catch (error) {
    throw new HostOffline(`${mac.name} did not answer: ${String(error?.message ?? error)}.`);
  }
  const remote = new DaemonClient({
    url: "ws://routed-host/ws",
    clientId: scopeId,
    clientType: "mcp",
    connectTimeoutMs: CONNECT_TIMEOUT_MS,
    transportFactory: createHostChannelTransport(local, mac.serverId, scopeId, routeId),
    reconnect: { enabled: false },
  });
  try {
    await remote.connect();
  } catch (error) {
    await remote.close().catch(() => {});
    throw new HostOffline(`${mac.name} did not answer: ${String(error?.message ?? error)}.`);
  }
  try {
    return fromMac(await fn(remote, { secret: `${target.secret}\nhost:${mac.serverId}` }), mac.name);
  } finally {
    await remote.close().catch(() => {});
  }
}

const unknownChat = (result) => result?.data?.needs_clarification?.reason === "unknown_id";
// A plugin call can find the other Mac without that plugin before it looks for the chat.
const noPlugin = (result) => result?.data?.needs_clarification?.kind === "plugin";
const NOT_HERE = { text: "", data: { needs_clarification: { reason: "unknown_id" } } };

// fn as tried on another Mac while looking for chat `id`. A Mac without the plugin answers only when
// the chat is there: that it lacks the plugin is then the truth about this chat. Otherwise it is one
// more Mac that does not know the chat.
export function chatHunt(fn, id = "") {
  return async (remote, place) => {
    const result = await fn(remote, place);
    if (!noPlugin(result)) return result;
    const here = UUID.test(id) ? await remote.fetchAgent(id.toLowerCase()).catch(() => null) : null;
    return here ? result : NOT_HERE;
  };
}

// A chat id this Mac does not know, tried on each online Mac in turn: the first that knows it runs
// the call. Null when none does. A Mac that cannot be reached is skipped; nothing ran there.
async function chatElsewhere(client, target, fn, id = "") {
  const hunt = chatHunt(fn, id);
  let macs;
  try {
    macs = await fetchMacs(client);
  } catch {
    return null;
  }
  for (const mac of macs.filter((m) => !m.main && m.status === "online")) {
    try {
      const result = await onMac(client, mac, target, hunt);
      if (!unknownChat(result)) return result;
    } catch (error) {
      if (!(error instanceof HostOffline)) throw error;
    }
  }
  return null;
}

export async function listHosts(target) {
  return withDaemon({ ...target, host: undefined }, async (client) => hostsResult(await fetchMacs(client)));
}

// Runs fn over items with at most `limit` in flight; results keep their order.
async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

function toChat({ agent, project }) {
  return {
    id: agent.id,
    title: agent.title || "(untitled)",
    project: project?.projectName ?? "(no project)",
    workspace: project?.workspaceName ?? null,
    // Paseo pins a workspace, not a chat: list_pinned_chats finds a pin's chats by this.
    workspaceId: agent.workspaceId ?? null,
    status: agent.status,
    attention: agent.requiresAttention ? agent.attentionReason : null,
    permissions: agent.pendingPermissions ?? [],
    updatedAt: agent.updatedAt,
    createdAt: agent.createdAt,
    archived: Boolean(agent.archivedAt),
    // Where the agent works: relative image paths in its messages start here.
    cwd: agent.cwd ?? null,
    // Context window and token counts; live in the daemon only, absent after a restart.
    usage: agent.lastUsage ?? null,
    // Which runtime the chat runs on (claude, codex…) and its permission mode: slash commands
    // depend on both.
    provider: agent.provider ?? null,
    mode: agent.currentModeId ?? null,
    // What it runs on, as Paseo's own chat list reports it (the runtime's report first).
    model: agent.runtimeInfo?.model ?? agent.model ?? null,
    thinking: agent.effectiveThinkingOptionId ?? agent.thinkingOptionId ?? null,
    // Background commands of the chat still running now: the count on Paseo's "background tasks"
    // pill. Paseo counts only running ones (a heartbeat never counts); a daemon that predates the
    // running count gives only the total.
    commandsRunning: agent.backgroundWork ? (agent.backgroundWork.runningCount ?? agent.backgroundWork.count ?? 0) : 0,
  };
}

async function fetchProjects(client) {
  const { projects } = await client.listProjects();
  return projects.map((p) => ({ name: p.projectDisplayName, directory: p.projectRootPath }));
}

async function fetchChats(client) {
  const { entries } = await client.fetchAgents({
    scope: "active",
    sort: [{ key: "updated_at", direction: "desc" }],
    page: { limit: CHAT_PAGE },
  });
  return markAlone(entries.map(toChat));
}

// Marks each chat that is alone in its sidebar row, counted among the active chats: Paseo's sidebar
// calls such a chat by its row's title (chatName). An archived chat has no row.
function markAlone(chats, active = chats) {
  const perRow = new Map();
  for (const c of active) if (c.workspaceId) perRow.set(c.workspaceId, (perRow.get(c.workspaceId) ?? 0) + 1);
  for (const c of chats) c.alone = !c.archived && perRow.get(c.workspaceId) === 1;
  return chats;
}

// Paseo's own search over title, workspace, branch and project. History
// includes archived chats whatever the filter says, so they are dropped here
// unless asked for. Without a query it lists chats newest first.
async function fetchChatHistory(client, { query, includeArchived, limit }) {
  const { entries } = await client.fetchAgentHistory({
    ...(query ? { search: query } : {}),
    filter: { includeArchived: Boolean(includeArchived) },
    sort: [{ key: "updated_at", direction: "desc" }],
    page: { limit },
  });
  const chats = entries.map(toChat);
  return includeArchived ? chats : chats.filter((c) => !c.archived);
}

function clarification(kind, query, text, names) {
  return { text, data: { needs_clarification: { kind, query: String(query ?? ""), candidates: names } } };
}

// An id as the tools hand it out: the whole id, or its start (short_id, "#a1b2c3d"), 6+ characters.
const ID_PREFIX = /^[0-9a-f]{6}[0-9a-f-]*$/;

// The chat an id names, archived chats included, or the question when it names none or several.
// Null when the reference is no id, or a word that only looks like one.
async function chatById(client, chats, query, { read }) {
  const raw = String(query ?? "").trim().replace(/^#/, "").toLowerCase();
  if (!ID_PREFIX.test(raw)) return null;
  const known = UUID.test(raw) ? chats.find((c) => c.id === raw) : null;
  if (known) return { chat: known };
  // A start of an id is Paseo's to settle: it looks through every chat it keeps, archived ones
  // too, so a short id an archived chat shares is never taken for an active chat's. It answers
  // null for an unknown id and refuses a start that several ids share.
  let fetched;
  try {
    fetched = await client.fetchAgent(raw);
  } catch (error) {
    if (!/ambiguous/i.test(String(error?.message ?? ""))) throw error;
    return { ask: chatQuestion(raw, "id_prefix", chats.filter((c) => c.id.startsWith(raw)), { read }) };
  }
  if (fetched) return { chat: chats.find((c) => c.id === fetched.agent.id) ?? toChat(fetched) };
  return UUID.test(raw) ? { ask: chatQuestion(raw, "unknown_id", [], { read }) } : null;
}

// Resolves a chat reference: an id of any chat, archived ones included, or a name among active
// chats only (see settleChat: a write acts only on one whole match, never on recency or state).
// Archived chats are looked through only when the user asks (include_archived of list_chats and
// search_messages), and then reached by id. Returns { chat, note? } or { ask }.
async function pickChat(client, query, chats, { read = false } = {}) {
  const active = chats ?? (await fetchChats(client));
  const byId = await chatById(client, active, query, { read });
  if (byId) return byId;
  const settled = settleChat(active, query, { read });
  if (settled.chat) return settled;
  return { ask: chatQuestion(query, settled.ask, settled.ask === "no_match" ? settled.chats.slice(0, 3) : settled.chats, { read }) };
}

// With no match the whole project list comes back, so the assistant can map a spoken
// name ("прокси") to its spelling ("proxy") and retry without asking.
function pickProject(projects, query) {
  const found = resolve(projects, query, { id: () => "", text: (p) => p.name });
  if (found.match) return { project: found.match };
  if (found.candidates.length === 0) {
    const names = projects.map((p) => p.name);
    return { ask: clarification("project", query, `No project matches "${query}". Projects: ${names.join(", ")}.`, names) };
  }
  const names = found.candidates.map((p) => p.name);
  return { ask: clarification("project", query, candidatesText("project", query, names), names) };
}

function section(title, chats, limit, now) {
  if (chats.length === 0) return [];
  const lines = chats.slice(0, limit).map((c) => chatLine(c, now));
  if (chats.length > limit) lines.push(`… and ${chats.length - limit} more`);
  return [`${title}:`, ...lines];
}

const isRunning = (c) => ["running", "initializing"].includes(c.status);
// A chat at work: its agent, a subagent or a background command of it.
const isWorking = (c) => isRunning(c) || c.subagentsRunning > 0 || c.commandsRunning > 0;
const isWaiting = (c) => c.permissions.length > 0 || c.attention === "permission";

// The chat's Claude Task/Agent subagents (Paseo's provider subagents). An archived chat or one the
// daemon cannot load simply has none. A closed chat has no process for a subagent to run in: Paseo
// marks the ones it saw running as canceled when it closes a chat, but one it never saw start (from
// before a restart of Paseo) keeps "running" for good. Such a one is told as canceled.
async function listSubagents(client, chat) {
  let subagents;
  try {
    subagents = (await client.listProviderSubagents(chat.id)).subagents ?? [];
  } catch {
    return [];
  }
  return chat.status === "closed" ? subagents.map((s) => (s.status === "running" ? { ...s, status: "canceled" } : s)) : subagents;
}

// Whether a chat is asked for its subagents (see SUBAGENTS_FRESH_MS). A closed chat has none working.
const fresh = (c, now) => c.status !== "closed" && (isRunning(c) || c.commandsRunning > 0 || now - Date.parse(c.updatedAt) < SUBAGENTS_FRESH_MS);

// Marks how many subagents are working in each chat. A turn can end while backgrounded subagents
// keep going, so an idle chat may still be working. A chat that is not fresh counts none.
async function countSubagents(client, chats, now = Date.now()) {
  await mapLimit(chats, SEARCH_CONCURRENCY, async (c) => {
    if (!fresh(c, now)) {
      c.subagentsRunning = 0;
      return;
    }
    const subagents = await listSubagents(client, c);
    c.subagents = subagents;
    c.subagentsRunning = subagents.filter((s) => s.status === "running").length;
  });
}

// Paseo's schedules that still fire, by the chat they prompt: heartbeats too. A finished schedule is
// left out, and so is every schedule of an archived chat, since Paseo finishes those on archiving.
// One that starts a new chat each run belongs to no chat. Null when this Paseo cannot list them.
async function fetchSchedules(client) {
  let schedules;
  try {
    ({ schedules } = await client.scheduleList());
  } catch {
    return null;
  }
  const byChat = new Map();
  for (const s of schedules ?? []) {
    if (s.target?.type !== "agent" || s.status === "completed") continue;
    byChat.set(s.target.agentId, [...(byChat.get(s.target.agentId) ?? []), s]);
  }
  return byChat;
}

// What is at work in each chat beyond its agent: working subagents and the schedules on it. Returns
// the schedules by chat (null when unknown), for chats a schedule names that are not among these.
async function addActivity(client, chats) {
  const [byChat] = await Promise.all([fetchSchedules(client), countSubagents(client, chats)]);
  for (const c of chats) c.schedules = byChat ? (byChat.get(c.id) ?? []) : undefined;
  return byChat;
}

export async function overview(target, args = {}) {
  return withDaemon(target, (client) => overviewOn(client, args));
}

// overview over an open connection (tests drive it with a fake client).
export async function overviewOn(client, { hours = 12 } = {}) {
  const [projects, chats] = await Promise.all([fetchProjects(client), fetchChats(client)]);
  const now = Date.now();
  const since = now - hours * 3_600_000;
  await addActivity(client, chats);
  const waiting = chats.filter(isWaiting);
  const running = chats.filter((c) => !isWaiting(c) && isWorking(c));
  const replies = chats.filter((c) => !isWaiting(c) && !isWorking(c) && c.attention && Date.parse(c.updatedAt) >= since);
  const perProject = projects.map((p) => ({ name: p.name, chats: chats.filter((c) => c.project === p.name).length }));
  const summary =
    waiting.length + running.length + replies.length === 0
      ? "Nothing needs the user right now and no chat is running."
      : `${waiting.length} waiting for the user, ${running.length} running, ${replies.length} with a new reply or error.`;
  const text = [
    summary,
    ...section("Waiting for the user", waiting, 8, now),
    ...section("Running", running, 8, now),
    ...section(`New replies and errors, last ${hours} h`, replies, 8, now),
    `Projects (chats): ${perProject.map((p) => `${p.name} (${p.chats})`).join(", ")}`,
  ].join("\n");
  const data = {
    summary,
    hours,
    waiting: waiting.map((c) => chatData(c, now)),
    running: running.map((c) => chatData(c, now)),
    new: replies.map((c) => chatData(c, now)),
    projects: perProject,
  };
  return { text, data };
}

const STATUS_FILTERS = {
  running: isWorking,
  waiting: isWaiting,
  new: (c) => c.attention === "finished" || c.attention === "error",
  all: () => true,
};

// list_chats' has: chats with something of theirs at work or set up.
const HAS_FILTERS = {
  schedules: { keep: (c) => c.schedules?.length > 0, words: "with schedules" },
  subagents: { keep: (c) => c.subagentsRunning > 0, words: "with subagents working" },
  commands: { keep: (c) => c.commandsRunning > 0, words: "with background commands running" },
};

export async function listChats(target, args = {}) {
  return withDaemon(target, (client) => listChatsOn(client, args));
}

// list_chats over an open connection (tests drive it with a fake client).
export async function listChatsOn(client, { project, status = "all", query, includeArchived = false, limit = 10, has } = {}) {
  let scope = "all projects";
  let projectName = null;
  if (project) {
    const picked = pickProject(await fetchProjects(client), project);
    if (picked.ask) return picked.ask;
    projectName = picked.project.name;
    scope = projectName;
  }
  let chats =
    query || includeArchived
      ? markAlone(await fetchChatHistory(client, { query, includeArchived, limit: CHAT_PAGE }), await fetchChats(client))
      : await fetchChats(client);
  // Paseo matches words as typed; spoken inflections ("флоту") fall back to
  // our own word matching over active chats.
  if (query && chats.length === 0) {
    const found = resolve(await fetchChats(client), query, { text: (c) => `${c.title} ${c.workspace ?? ""}` });
    chats = found.match ? [found.match] : found.candidates;
  }
  const byChat = await addActivity(client, chats);
  const filter = HAS_FILTERS[has];
  if (filter && has === "schedules") {
    if (!byChat) return { text: "This Mac's Paseo does not list schedules; it needs an update for that.", data: { scope, query: query ?? null, include_archived: includeArchived, total: 0, chats: [] } };
    // A schedule's chat can lie beyond the chats Paseo listed (it gives the latest CHAT_PAGE): read it by id.
    if (!query) {
      const listed = new Set(chats.map((c) => c.id));
      const beyond = (await mapLimit([...byChat.keys()].filter((id) => !listed.has(id)), SEARCH_CONCURRENCY, (id) => client.fetchAgent(id).catch(() => null)))
        .filter(Boolean)
        .map(toChat)
        .filter((c) => includeArchived || !c.archived);
      await addActivity(client, beyond);
      chats = [...chats, ...beyond];
    }
  }
  if (projectName) chats = chats.filter((c) => c.project === projectName);
  chats = chats.filter(STATUS_FILTERS[status] ?? STATUS_FILTERS.all);
  if (filter) chats = chats.filter(filter.keep);
  const now = Date.now();
  const shown = chats.slice(0, limit);
  const data = {
    scope,
    query: query ?? null,
    include_archived: includeArchived,
    ...(filter ? { has } : {}),
    total: chats.length,
    chats: shown.map((c) => chatData(c, now)),
  };
  const what = filter ? ` ${filter.words}` : "";
  if (chats.length === 0) {
    const state = status === "all" ? "" : `${status} `;
    return { text: `No ${state}chats${what} in ${scope}${query ? ` matching "${query}"` : ""}.`, data };
  }
  const more = chats.length > limit ? `\n… ${chats.length - limit} more; narrow it with project, status or query.` : "";
  // Steers the next call to an id it already has instead of another lookup.
  const hint = "\nPass a chat's [id …] to the next tool; no need to list again.";
  return { text: `${chats.length} chat(s)${what} in ${scope}:\n${shown.map((c) => chatLine(c, now)).join("\n")}${more}${hint}`, data };
}

// The rows of Paseo's sidebar: every workspace, page by page, since Paseo filters them by neither
// pin nor id. Archived workspaces never come back.
async function fetchAllWorkspaces(client) {
  const all = [];
  let cursor = null;
  do {
    const { entries, pageInfo } = await client.fetchWorkspaces({ page: { limit: WORKSPACE_PAGE, ...(cursor ? { cursor } : {}) } });
    all.push(...entries);
    cursor = pageInfo?.hasMore ? pageInfo.nextCursor : null;
  } while (cursor);
  return all;
}

// The rows of the Pinned section at the top of Paseo's sidebar. Paseo pins a workspace (its
// pinnedAt), not a chat. Latest pin first, as Paseo orders them: an order the user dragged is kept
// on their device, out of the daemon's reach.
async function fetchPinned(client) {
  const pinned = (await fetchAllWorkspaces(client)).filter((w) => w.pinnedAt);
  return pinned.sort((a, b) => String(b.pinnedAt).localeCompare(String(a.pinnedAt)));
}

// A sidebar row: a workspace with its active chats, newest first.
function toRow(w, chats) {
  return {
    id: w.id,
    name: w.name,
    project: w.projectDisplayName,
    // The folder its chats work in: start_chat opens a chat there.
    directory: w.workspaceDirectory ?? w.projectRootPath ?? null,
    branch: w.gitRuntime?.currentBranch ?? null,
    pinnedAt: w.pinnedAt ?? null,
    status: w.status,
    chats: chats.filter((c) => c.workspaceId === w.id),
  };
}

// Every row of Paseo's sidebar, each with its active chats.
async function fetchRows(client) {
  const [workspaces, chats] = await Promise.all([fetchAllWorkspaces(client), fetchChats(client)]);
  return workspaces.map((w) => toRow(w, chats));
}

// The row a tool is asked to act on: its workspace id or the id of a chat in it from earlier results,
// or a name, settled strictly like every write. Returns { row } or { ask }.
function pickRow(rows, query, { tool } = {}) {
  const raw = String(query).trim();
  const byId = rows.find((r) => r.id === raw) ?? rowOfChat(rows, raw);
  const settled = byId ? { row: byId } : settleRow(rows, raw);
  return settled.row ? settled : { ask: rowsQuestion(raw, settled.ask, settled.rows, { tool }) };
}

// The row holding the chat an id names: its whole id, or a start of it no other active chat has.
function rowOfChat(rows, raw) {
  const id = raw.replace(/^#/, "").toLowerCase();
  if (!ID_PREFIX.test(id)) return null;
  const chats = rows.flatMap((r) => r.chats.filter((c) => c.id.startsWith(id)).map((c) => ({ row: r, c })));
  return chats.length === 1 ? chats[0].row : null;
}

// The workspace start_chat is asked to open a chat in, among the rows of Paseo's sidebar (within a
// project when one is named). Returns { place } with the folder to work in, or { ask }.
async function pickWorkspace(client, query, project) {
  let rows = await fetchRows(client);
  if (project) {
    const picked = pickProject(await fetchProjects(client), project);
    if (picked.ask) return picked;
    rows = rows.filter((r) => r.project === picked.project.name);
  }
  const settled = pickRow(rows, query);
  if (settled.ask) return settled;
  const row = settled.row;
  const directory = row.directory ?? row.chats.find((c) => c.cwd)?.cwd;
  if (!directory) throw new Error(`Paseo gave no folder for the workspace "${row.name}"`);
  return { place: { name: row.project, directory, workspaceId: row.id, workspace: row.name } };
}

export async function listPinnedChats(target, args = {}) {
  return withDaemon(target, (client) => listPinnedChatsOn(client, args));
}

// list_pinned_chats over an open connection (tests drive it with a fake client): every pinned row
// with its active chats, newest first, in one project when asked.
export async function listPinnedChatsOn(client, { project, query } = {}) {
  const [projects, workspaces, chats] = await Promise.all([project ? fetchProjects(client) : [], fetchPinned(client), fetchChats(client)]);
  // Only the chats of pinned rows are asked about their subagents and schedules.
  const pinnedIds = new Set(workspaces.map((w) => w.id));
  await addActivity(client, chats.filter((c) => pinnedIds.has(c.workspaceId)));
  let scope = "all projects";
  if (project) {
    const picked = pickProject(projects, project);
    if (picked.ask) return picked.ask;
    scope = picked.project.name;
  }
  const rows = workspaces.filter((w) => !project || w.projectDisplayName === scope).map((w) => toRow(w, chats));
  return pinnedResult(rows, { scope, query });
}

// Loads `count` turns, newest first counted from `from` (1 = latest), each read
// back from its end so the final message is never cut off by the page size.
// Returns them oldest first, as a conversation reads.
async function loadTurns(client, agentId, from, count) {
  const index = await client.listAgentTimelinePrompts(agentId);
  const prompts = index.prompts ?? [];
  const total = prompts.length;
  const wanted = [];
  for (let turn = from + count - 1; turn >= from; turn -= 1) {
    const i = total - turn;
    if (i < 0 || i >= total) continue;
    wanted.push({
      turn,
      position: i + 1,
      start: prompts[i].seq,
      end: prompts[i + 1]?.seq ?? Infinity,
      preview: prompts[i].preview,
      startedAt: prompts[i].timestamp,
    });
  }
  if (wanted.length === 0) {
    return { total, prompts, turns: [], missing: `The chat has ${total} turn(s); turn ${from} does not exist.` };
  }
  const turns = await Promise.all(
    wanted.map(async (w) => {
      const page = await client.fetchAgentTimeline(
        agentId,
        w.end === Infinity
          ? { direction: "tail", limit: TURN_ENTRIES, projection: "projected" }
          : { direction: "before", cursor: { epoch: index.epoch, seq: w.end }, limit: TURN_ENTRIES, projection: "projected" },
      );
      const entries = page.entries.filter((e) => e.seqStart >= w.start && e.seqStart < w.end);
      // A turn longer than the page has lost its start. The user's message is then read on its own:
      // without it the turn would show Paseo's 120-character preview in its place.
      if (!entries.some((e) => e.item.type === "user_message")) {
        const first = await userMessageAt(client, agentId, index.epoch, w.start);
        if (first) entries.unshift(first);
      }
      // Whether the page reached back to the turn's start: a longer turn shows only its end.
      const complete = !page.hasOlder || (page.entries[0]?.seqStart ?? Infinity) <= w.start;
      return { ...w, items: entries.map((e) => e.item), entries, complete, endedAt: entries.at(-1)?.timestamp ?? null };
    }),
  );
  return { total, prompts, turns };
}

// The user's message that starts a turn, found by the position the prompt index gives, so it is read
// whole however long the turn is. Null when the daemon does not return it.
async function userMessageAt(client, agentId, epoch, seq) {
  const page = await client.fetchAgentTimeline(agentId, { direction: "after", cursor: { epoch, seq: Math.max(0, seq - 1) }, limit: 1, projection: "projected" });
  return page.entries.find((e) => e.item.type === "user_message" && e.seqStart <= seq && seq <= e.seqEnd) ?? null;
}

// A turn's parts. The agent's images become "[image N]", numbered through the turn, and come back
// separately with their sources.
function turnText(turn) {
  const items = withoutRepeatAfterCompaction(turn.items);
  const startOf = new Map((turn.entries ?? []).map((e) => [e.item, e.seqStart]));
  const agent = [];
  const images = [];
  let final = "";
  let finalSeq = null;
  for (const item of items) {
    // A done compaction (a /compact, or Claude's own when the context fills up) reads as a line.
    if (item.type === "compaction" && item.status === "completed") agent.push(compactionNote(item));
    if (item.type !== "assistant_message") continue;
    const shown = withImagePlaceholders(item.text, images.length + 1);
    agent.push(shown.text);
    if (shown.text.trim()) {
      final = shown.text;
      finalSeq = startOf.get(item) ?? null;
    }
    images.push(...shown.images);
  }
  return {
    user: items.find((i) => i.type === "user_message")?.text ?? turn.preview ?? "",
    agent,
    // The agent's last message of the turn, whole, and where it starts in the timeline (its id).
    final,
    finalSeq,
    images,
    errors: items.filter((i) => i.type === "error").map((i) => i.message),
    calls: items.filter((i) => i.type === "tool_call"),
    // What the model shared of its reasoning: Claude's thinking (often none) or Codex's summaries.
    thinking: items.filter((i) => i.type === "reasoning").map((i) => withoutImages(i.text)),
  };
}

// The chat line read_chat opens with, and how full its context window is when Paseo knows.
function chatHeader(target) {
  return [chatLine(target), contextLine(contextOf(target.usage))].filter(Boolean).join("\n");
}

// Said first in every answer that carries what a chat said, ran or asks: the plugins' note for other
// people's words, and where they are in the text (the quoting in text.mjs keeps them apart).
export const CHAT_NOTE = `${UNTRUSTED_NOTE} Here: names, text after labels, lines starting with ">", all after an empty line.`;

// What is left of a max_chars budget once the note opens the answer: the note counts in it, though a
// text never gets less than the smallest budget, 200.
const besideNote = (max) => Math.max(200, max - CHAT_NOTE.length - 1);

// An answer with a chat's words in it, marked so in its text and its data. A question about which
// chat, or invalid arguments, is God Mode's own and passes as it is.
function marked(result) {
  if (!result?.data || result.data.needs_clarification) return result;
  return { text: `${CHAT_NOTE}\n${result.text}`, data: { ...result.data, untrusted: true } };
}

// What read_chat cut from a turn, in words, so a cut text is never taken for the whole message. The
// way to the rest is read_message, with the id of the message that was cut.
function cutParts(t) {
  return [
    t.user_text_truncated && `the user's message (${t.user_chars} characters, message_id ${t.user_message_id})`,
    t.agent_text_truncated && `the agent's last message (${t.agent_chars} characters, message_id ${t.agent_message_id})`,
    t.omitted_messages > 0 && `${t.omitted_messages} earlier agent message(s)`,
  ].filter(Boolean);
}

// What a turn holds besides its messages: how many tool calls and how much thinking, so the view
// that shows them is asked for the right turn. A turn longer than a page has a thinking of unknown length.
function turnHolds(t, { thinking, calls }) {
  const whole = joined(thinking);
  return {
    total_tool_calls: calls.length,
    ...(whole ? { thinking_id: messageRef("thinking", t.start), thinking_chars: t.complete === false ? null : charCount(whole) } : {}),
  };
}

function holdsLine(t) {
  const parts = [
    t.thinking_id && `the agent's thinking, shown to the user in Paseo (${t.thinking_chars === null ? "a long one" : `${t.thinking_chars} characters`}; read_chat view thinking turn ${t.turn})`,
    t.total_tool_calls > 0 && `${t.total_tool_calls} tool call(s) (view commands)`,
  ].filter(Boolean);
  return parts.length ? `This turn also has ${parts.join(" and ")}.` : null;
}

function renderTurnsText(target, loaded, max) {
  const perTurn = Math.floor(max / loaded.turns.length);
  const userMax = loaded.turns.length === 1 ? 300 : 200;
  const shaped = loaded.turns.map((t) => {
    const { user, agent, final, finalSeq, images, errors, thinking, calls } = turnText(t);
    // Quoting adds "> " (and the indent of several turns) to each line: it counts in the budget.
    const { text: shownReply, omitted } = latestFirst(agent, perTurn, { lineCost: loaded.turns.length === 1 ? 2 : 4 });
    return {
      data: {
        turn: t.turn,
        position: t.position,
        started_at: toIso(t.startedAt),
        ended_at: toIso(t.endedAt),
        user_text: truncate(user, userMax),
        // truncate() judges the trimmed text; the count is of the message as it was written.
        user_chars: charCount(user),
        user_text_truncated: user.trim().length > userMax,
        user_message_id: messageRef("user", t.start),
        agent_text: shownReply,
        agent_chars: charCount(final),
        agent_text_truncated: final.trim() !== "" && !shownReply.includes(final.trim()),
        agent_message_id: finalSeq === null ? null : messageRef("agent", finalSeq),
        omitted_messages: omitted,
        errors,
        ...(images.length ? { images: images.map((i) => imageRef(i, target.cwd)) } : {}),
        ...turnHolds(t, { thinking, calls }),
      },
    };
  });
  const turns = shaped.map((s) => s.data);
  const header = chatHeader(target);
  let text;
  if (turns.length === 1) {
    // The single-turn layout predates batch reads; kept as it was.
    const [t] = turns;
    const omitted = t.omitted_messages ? ` (${t.omitted_messages} earlier message(s) omitted)` : "";
    text = [
      header,
      `Turn ${t.turn} of ${loaded.total}, counted from the latest.`,
      `User asked: ${quoted(t.user_text)}`,
      t.agent_text ? `Agent replied${omitted}: ${quoted(t.agent_text)}` : "Agent has not replied in this turn yet.",
      ...t.errors.map((e) => `Error: ${quoted(e)}`),
      ...(cutParts(t).length ? [`Cut: ${cutParts(t).join(", ")}. read_message gives a whole message, or its start or end.`] : []),
      ...(t.images ? [imageHint(t.turn, t.images.length)] : []),
      ...(holdsLine(t) ? [holdsLine(t)] : []),
    ].join("\n");
  } else {
    text = [
      header,
      `Turns ${turns[turns.length - 1].turn}-${turns[0].turn} of ${loaded.total} counted from the latest, oldest first:`,
      ...turns.flatMap((t) => [
        `- Turn ${t.turn} (${t.started_at ?? "time unknown"}):`,
        `  User: ${quoted(t.user_text, "  ")}`,
        t.agent_text ? `  Agent${t.omitted_messages ? ` (${t.omitted_messages} earlier message(s) omitted)` : ""}: ${quoted(t.agent_text, "  ")}` : "  Agent: (no reply yet)",
        ...t.errors.map((e) => `  Error: ${quoted(e, "  ")}`),
        ...(cutParts(t).length ? [`  Cut: ${cutParts(t).join(", ")}. read_message turn ${t.turn} gives a whole message, or its start or end.`] : []),
        ...(t.images ? [`  ${imageHint(t.turn, t.images.length)}`] : []),
        ...(holdsLine(t) ? [`  ${holdsLine(t)}`] : []),
      ]),
    ].join("\n");
  }
  return { text, data: { chat: chatData(target), total_turns: loaded.total, turns } };
}

// The latest calls of each turn; `offset` skips that many of the latest, so earlier ones are read on.
function renderTurnsCommands(target, loaded, max, { offset = 0 } = {}) {
  const shownPerTurn = loaded.turns.length === 1 ? COMMANDS_SHOWN : Math.max(3, Math.floor(12 / loaded.turns.length));
  const perTurn = Math.floor(max / loaded.turns.length);
  const turns = loaded.turns.map((t) => {
    const startOf = new Map((t.entries ?? []).map((e) => [e.item, e.seqStart]));
    const calls = turnText(t).calls;
    const end = Math.max(0, calls.length - offset);
    const shown = calls.slice(Math.max(0, end - shownPerTurn), end);
    const earlier = end - shown.length;
    const perCall = Math.max(120, Math.floor(perTurn / Math.max(1, shown.length)));
    return {
      turn: t.turn,
      position: t.position,
      started_at: toIso(t.startedAt),
      total_tool_calls: calls.length,
      tool_calls: shown.map((c) => toolCallData(c, perCall, startOf.get(c))),
      ...(offset > 0 || earlier > 0 ? { offset, next_offset: earlier > 0 ? offset + shown.length : null } : {}),
    };
  });
  const lines = [chatHeader(target)];
  for (const t of turns) {
    const first = t.total_tool_calls - (t.offset ?? 0) - t.tool_calls.length + 1;
    const scope =
      t.tool_calls.length === 0
        ? `${t.total_tool_calls} tool call(s), none at offset ${t.offset}`
        : (t.offset ?? 0) > 0
          ? `tool calls ${first}-${first + t.tool_calls.length - 1} of ${t.total_tool_calls}`
          : t.total_tool_calls > t.tool_calls.length
            ? `the last ${t.tool_calls.length} of ${t.total_tool_calls} tool calls`
            : `${t.total_tool_calls} tool call(s)`;
    const onward = t.next_offset ? `\n${first - 1} earlier call(s): read_chat with view commands, turn ${t.turn} and offset ${t.next_offset} shows them.` : "";
    // Before the calls, so it stays when their text is cut to fit.
    const cut = t.tool_calls.filter((c) => c.truncated).map((c) => c.id);
    const cutLine = cut.length ? `\nShown in part, read_message with the id reads one whole: ${cut.join(", ")}.` : "";
    lines.push(
      t.total_tool_calls === 0
        ? `Turn ${t.turn} of ${loaded.total}, counted from the latest: no commands or tool calls.`
        : `Turn ${t.turn} of ${loaded.total}, counted from the latest, ${scope}:${cutLine}${onward}${t.tool_calls.length ? `\n${truncate(quoted(t.tool_calls.map((c) => c.text).join("\n"), "", { all: true }), perTurn)}` : ""}`,
    );
  }
  return { text: lines.join("\n"), data: { chat: chatData(target), total_turns: loaded.total, turns } };
}

// The agent's reasoning in each turn, latest kept first when it does not fit. Claude often records
// no thinking text, so an empty turn says so instead of looking like a failed read.
function renderTurnsThinking(target, loaded, max, { elsewhere = null } = {}) {
  const perTurn = Math.floor(max / loaded.turns.length);
  const turns = loaded.turns.map((t) => {
    const thoughts = turnText(t).thinking;
    const { text: shown, omitted } = latestFirst(thoughts, perTurn, { lineCost: 2 });
    const whole = joined(thoughts);
    return {
      turn: t.turn,
      position: t.position,
      started_at: toIso(t.startedAt),
      thinking: shown,
      omitted_thoughts: omitted,
      // A turn longer than one page shows only its end, so its length is not known here.
      ...(whole ? { thinking_id: messageRef("thinking", t.start), thinking_chars: t.complete ? charCount(whole) : null, thinking_truncated: shown !== whole || !t.complete } : {}),
    };
  });
  const lines = [chatHeader(target)];
  for (const t of turns) {
    const where = `Turn ${t.turn} of ${loaded.total}, counted from the latest`;
    const size = t.thinking_chars === null ? "more than shown" : `${t.thinking_chars} characters`;
    const cut = t.thinking_truncated ? `\nCut: the turn's thinking has ${size} (message_id ${t.thinking_id}); read_message reads it whole.` : "";
    lines.push(
      t.thinking
        ? `${where}, the agent's thinking, the notes Paseo shows the user in the chat${t.omitted_thoughts ? ` (${t.omitted_thoughts} earlier part(s) omitted)` : ""}:${cut}\n${quoted(t.thinking, "", { all: true })}`
        : `${where}: no thinking in this turn.`,
    );
  }
  if (elsewhere) {
    const found = elsewhere.turns.map((t) => `turn ${t.turn}${t.prompt ? `, asked "${truncate(oneLine(t.prompt), 80)}"` : ""} (${t.thinking_chars} characters)`).join("; ");
    const beyond = elsewhere.all ? "" : `; turns before the latest ${elsewhere.looked} were not looked at: view thinking with turn ${elsewhere.looked + 1} and turns 10 looks further back`;
    lines.push(
      elsewhere.turns.length
        ? `Turns with thinking: ${found}${beyond}. Read the one the question is about: read_chat view thinking with its turn shows its latest part, where the conclusion is; read_message with its thinking_id reads all of it, from the start.`
        : `No other turn has thinking either${elsewhere.all ? "" : ` among the latest ${elsewhere.looked}`}${beyond}.`,
    );
  }
  return { text: lines.join("\n"), data: { chat: chatData(target), total_turns: loaded.total, turns, ...(elsewhere ? { thinking_elsewhere: elsewhere } : {}) } };
}

// Which turns of a chat hold thinking besides those read, from the oldest turn down: from the chat's
// latest TURN_ENTRIES entries, so a long chat's older turns are not looked at (`all` false, `looked`
// how many of the latest turns were).
async function turnsWithThinking(client, agentId, loaded) {
  const page = await client.fetchAgentTimeline(agentId, { direction: "tail", limit: TURN_ENTRIES, projection: "projected" });
  const prompts = loaded.prompts ?? [];
  const total = prompts.length;
  const read = new Set(loaded.turns.map((t) => t.turn));
  const parts = new Map();
  for (const e of page.entries) {
    if (e.item.type !== "reasoning") continue;
    const i = prompts.findLastIndex((p) => p.seq <= e.seqStart);
    if (i < 0 || read.has(total - i)) continue;
    parts.set(i, [...(parts.get(i) ?? []), withoutImages(e.item.text)]);
  }
  const turns = [...parts.entries()]
    // What the user asked in that turn (Paseo's preview of the prompt), to tell which turn the question is about.
    .map(([i, texts]) => ({ turn: total - i, prompt: prompts[i].preview ?? "", thinking_chars: charCount(joined(texts)), thinking_id: messageRef("thinking", prompts[i].seq) }))
    .filter((t) => t.thinking_chars > 0)
    .sort((a, b) => a.turn - b.turn)
    .slice(0, 5);
  const all = !page.hasOlder;
  const first = page.entries[0]?.seqStart ?? Infinity;
  return { turns, looked: all ? total : prompts.filter((p) => p.seq >= first).length, all };
}

const RENDERERS = { text: renderTurnsText, commands: renderTurnsCommands, thinking: renderTurnsThinking };

// Paseo gives a chat's places a page of 200 at a time, oldest first; this many pages are read, so the
// newest are found and the count is true.
const SEARCH_PAGES = 10;

// Searches one chat's messages; returns matches with turn numbers and snippets, newest first (what
// was said last is what is looked for most), `offset` of them skipped.
async function searchChat(client, chat, query, perChat, offset = 0) {
  const found = await client.searchAgentTimeline({ agentId: chat.id, query });
  const locations = [...(found.locations ?? [])];
  let cursor = found.nextCursor;
  for (let pages = 1; cursor && pages < SEARCH_PAGES; pages += 1) {
    const next = await client.searchAgentTimeline({ agentId: chat.id, query, cursor });
    locations.push(...(next.locations ?? []));
    cursor = next.nextCursor;
  }
  if (locations.length === 0) return { chat, total: 0, matches: [] };
  const index = await client.listAgentTimelinePrompts(chat.id);
  const prompts = index.prompts ?? [];
  const turnOf = (seq) => prompts.length - prompts.filter((p) => p.seq <= seq).length + 1;
  const matches = await Promise.all(
    locations.reverse().slice(offset, offset + perChat).map(async (location) => {
      const page = await client.fetchAgentTimeline(chat.id, {
        direction: "after",
        cursor: { epoch: found.epoch, seq: Math.max(0, location.seq - 1) },
        limit: 1,
        projection: "projected",
      });
      const entry = page.entries[0];
      // Paseo places a match at the end of its message. The id read_message takes names a user's
      // message by that place, its turn's prompt, and an agent's by where the message starts.
      const holds = entry && entry.seqStart <= location.seq && location.seq <= entry.seqEnd;
      return {
        turn: turnOf(location.seq),
        role: location.role,
        at: toIso(entry?.timestamp),
        snippet: snippet(withoutImages(entry?.item?.text), query),
        ...(holds ? { message_id: location.role === "user" ? messageRef("user", location.seq) : messageRef("agent", entry.seqStart) } : {}),
      };
    }),
  );
  return { chat, total: locations.length, more: Boolean(cursor), matches };
}

function matchLine(chat, m) {
  return `${chatName(chat)} (${oneLine(chat.project)}), turn ${m.turn} (${m.role}): ${m.snippet} [id ${chat.id}${m.message_id ? `, message_id ${m.message_id}` : ""}]`;
}

// A read that took the one active chat among several matches says so before its answer.
function withNote(result, note) {
  if (!note) return result;
  return { text: `${note}\n${result.text}`, data: { ...result.data, note } };
}

export async function readChat(target, args = {}) {
  return withDaemon(target, (client) => readChatOn(client, args));
}

// read_chat over an open connection (tests drive it with a fake client).
export async function readChatOn(client, { chat, view = "text", turn = 1, turns = 1, maxChars, offset = 0 } = {}) {
  const count = clamp(Math.trunc(turns) || 1, 1, MAX_TURNS);
  const from = Math.max(1, Math.trunc(turn) || 1);
  const max = clamp(maxChars ?? (count === 1 ? 1500 : Math.min(6000, 800 * count)), 200, 6000);
  const picked = await pickChat(client, chat, undefined, { read: true });
  if (picked.ask) return picked.ask;
  const target = picked.chat;
  const loaded = await loadTurns(client, target.id, from, count);
  if (loaded.missing) {
    return marked(withNote({ text: `${chatLine(target)}\n${loaded.missing}`, data: { chat: chatData(target), total_turns: loaded.total, turns: [] } }, picked.note));
  }
  const renderer = RENDERERS[view] ?? renderTurnsText;
  const blank = renderer === renderTurnsThinking && loaded.turns.some((t) => !joined(turnText(t).thinking));
  const elsewhere = blank ? await turnsWithThinking(client, target.id, loaded) : null;
  const result = renderer(target, loaded, max, { offset: Math.max(0, Math.trunc(offset) || 0), elsewhere });
  // The turn that comes before the ones read, for reading a long chat further back.
  const next = from + count <= loaded.total ? from + count : null;
  result.data.next_turn = next;
  if (count > 1 && next) result.text += `\n${loaded.total - next + 1} earlier turn(s): read_chat with turn ${next} reads on.`;
  return marked(withNote(result, picked.note));
}

// ---- read_message -------------------------------------------------------------------------------

// Pages of TURN_ENTRIES read back from a turn's end while one of its messages is sought.
const TURN_PAGES = 8;

// The entries of one turn, oldest first. They are read back from the turn's end, a page at a time,
// until `enough` says the message sought is among them, the turn's first entry is reached or
// TURN_PAGES pages are read; `complete` says the turn's start was reached.
async function turnEntries(client, agentId, epoch, w, enough) {
  let entries = [];
  let before = w.end === Infinity ? null : { epoch, seq: w.end };
  for (let pages = 0; pages < TURN_PAGES; pages += 1) {
    const page = await client.fetchAgentTimeline(
      agentId,
      before ? { direction: "before", cursor: before, limit: TURN_ENTRIES, projection: "projected" } : { direction: "tail", limit: TURN_ENTRIES, projection: "projected" },
    );
    entries = [...page.entries.filter((e) => e.seqStart >= w.start && e.seqStart < w.end), ...entries];
    const complete = page.entries.length === 0 || page.entries[0].seqStart <= w.start || !page.hasOlder;
    if (complete || enough(entries)) return { entries, complete };
    before = { epoch, seq: page.entries[0].seqStart };
  }
  return { entries, complete: false };
}

// The agent's messages in a turn's entries, oldest first: each with where it starts in the timeline
// (its id), when, its text with images as "[image N]" numbered through the turn as read_chat numbers
// them, and those images. An empty message (a cancelled turn leaves one) is left out.
function agentMessages(entries) {
  const entryOf = new Map(entries.map((e) => [e.item, e]));
  const messages = [];
  let numbered = 0;
  for (const item of withoutRepeatAfterCompaction(entries.map((e) => e.item))) {
    if (item.type !== "assistant_message") continue;
    const shown = withImagePlaceholders(item.text, numbered + 1);
    numbered += shown.images.length;
    if (!shown.text.trim()) continue;
    const entry = entryOf.get(item);
    messages.push({ seq: entry.seqStart, at: entry.timestamp, text: shown.text, images: shown.images });
  }
  return messages;
}

// Finds one message: the user's or an agent's message of a turn counted from the latest (`message`
// counts an agent's messages from its last), or the one a message id names, which holds still when
// the chat moves on. Returns it whole, with where it sits, or `missing` saying why there is none.
async function findMessage(client, agentId, { role, turn, message, ref }) {
  if (ref?.role === "subagent") return subagentMessage(client, agentId, ref.id);
  const index = await client.listAgentTimelinePrompts(agentId);
  const prompts = index.prompts ?? [];
  const total = prompts.length;
  // The turn of an id is the last one that starts at or before the message.
  const i = ref ? prompts.findLastIndex((p) => p.seq <= ref.seq) : total - turn;
  if (i < 0 || i >= total) {
    return { total, missing: ref ? `The chat has no message ${messageRef(ref.role, ref.seq)}.` : `The chat has ${total} turn(s); turn ${turn} does not exist.` };
  }
  const w = { start: prompts[i].seq, end: prompts[i + 1]?.seq ?? Infinity };
  const base = { total, turn: total - i, position: i + 1 };
  const nothing = () => ({ total, missing: `The chat has no message ${messageRef(ref.role, ref.seq)}.` });
  if (ref?.role === "thinking") {
    // A turn's thinking goes by the turn's start, all of its parts joined as read_chat joins them, so
    // the turn is read back to its start.
    if (ref.seq !== w.start) return nothing();
    const { entries, complete } = await turnEntries(client, agentId, index.epoch, w, () => false);
    if (!complete) return { total, missing: `Turn ${base.turn} is longer than can be read, so its whole thinking cannot be given.` };
    const thoughts = withoutRepeatAfterCompaction(entries.map((e) => e.item)).filter((item) => item.type === "reasoning");
    const first = entries.find((e) => e.item.type === "reasoning");
    return { ...base, role: "thinking", id: messageRef("thinking", w.start), at: first?.timestamp ?? null, text: joined(thoughts.map((item) => withoutImages(item.text))) };
  }
  if (ref?.role === "call") {
    const { entries } = await turnEntries(client, agentId, index.epoch, w, (loaded) => loaded.length > 0 && loaded[0].seqStart <= ref.seq);
    const entry = entries.find((e) => e.seqStart === ref.seq && e.item.type === "tool_call");
    if (!entry) return nothing();
    return { ...base, role: "call", id: messageRef("call", ref.seq), at: entry.timestamp, text: callText(entry.item), name: entry.item.name };
  }
  if ((ref ? ref.role : role) === "user") {
    if (ref && ref.seq !== w.start) return { total, missing: `The chat has no message ${messageRef(ref.role, ref.seq)}.` };
    const entry = await userMessageAt(client, agentId, index.epoch, w.start);
    if (!entry) return { total, missing: `The user's message of turn ${base.turn} could not be read.` };
    return { ...base, role: "user", id: messageRef("user", w.start), at: entry.timestamp, text: entry.item.text ?? "" };
  }
  const { entries, complete } = await turnEntries(
    client,
    agentId,
    index.epoch,
    w,
    ref ? (loaded) => loaded.length > 0 && loaded[0].seqStart <= ref.seq : (loaded) => agentMessages(loaded).length >= message,
  );
  const messages = agentMessages(entries);
  const at = ref ? messages.findIndex((m) => m.seq === ref.seq) : messages.length - message;
  if (at < 0 || at >= messages.length) {
    if (ref) return { total, missing: `The chat has no message ${messageRef(ref.role, ref.seq)}.` };
    // A turn too long to read back to its start may hold the message further back; say so.
    if (!complete) return { total, missing: `Message ${message} counted from the last is not among the last ${entries.length} entries of turn ${base.turn}, which is longer than can be read.` };
    const none = messages.length === 0 ? `The agent has not written a message in turn ${base.turn} yet.` : `Turn ${base.turn} has ${messages.length} agent message(s), so there is no message ${message} counted from the last.`;
    return { total, missing: none };
  }
  const found = messages[at];
  return { ...base, role: "agent", id: messageRef("agent", found.seq), at: found.at, text: found.text, images: found.images, number: messages.length - at, ...(complete ? { count: messages.length } : {}) };
}

// Pages of a subagent's own timeline read back while its last message is sought.
const SUBAGENT_PAGE = 50;
const SUBAGENT_PAGES = 4;

// A subagent's last message, from its own timeline: read back a page at a time until a message with
// words in it turns up. It belongs to the subagent, so it has no turn of the chat.
async function subagentMessage(client, agentId, id) {
  const missing = { missing: `The chat has no subagent ${subagentRef(id)}.` };
  const subagent = (await listSubagents(client, { id: agentId })).find((s) => s.id === id);
  if (!subagent) return missing;
  const title = subagent.title || "subagent";
  let before = null;
  for (let pages = 0; pages < SUBAGENT_PAGES; pages += 1) {
    const page = await client.fetchProviderSubagentTimeline(agentId, id, before ? { direction: "before", cursor: before, limit: SUBAGENT_PAGE } : { direction: "tail", limit: SUBAGENT_PAGE });
    const rows = page.rows ?? [];
    const last = rows.findLast((r) => r.item.type === "assistant_message" && String(r.item.text ?? "").trim());
    if (last) return { role: "subagent", id: subagentRef(id), title, at: last.timestamp, text: withoutImages(last.item.text) };
    if (rows.length === 0 || !page.hasOlder) break;
    before = { epoch: page.epoch, seq: rows[0].seqStart ?? rows[0].seq };
  }
  return { missing: `Subagent "${oneLine(title)}" has no message with words in it${before ? " among its latest entries" : ""}.` };
}

export async function readMessage(target, args = {}) {
  return withDaemon(target, (client) => readMessageOn(client, args));
}

// read_message over an open connection (tests drive it with a fake client). One message of a chat,
// whole or its start or end: head and tail take `size` characters from that end; full takes `size`
// from `offset`, at most MESSAGE_PAGE, and says what is left. Nothing is cut without saying how much
// is left.
export async function readMessageOn(client, { chat, role = "agent", turn = 1, message = 1, id, mode = "full", size, offset = 0 } = {}) {
  const ref = id === undefined ? null : parseMessageRef(id);
  if (id !== undefined && !ref) return { invalid: 'message_id is one that read_message returned, such as "agent-1117".' };
  const how = MESSAGE_MODES.includes(mode) ? mode : "full";
  const width = clamp(Math.trunc(size) || (how === "full" ? MESSAGE_PAGE : MESSAGE_PIECE), 1, MESSAGE_PAGE);
  const picked = await pickChat(client, chat, undefined, { read: true });
  if (picked.ask) return picked.ask;
  const target = picked.chat;
  const found = await findMessage(client, target.id, {
    role: role === "user" ? "user" : "agent",
    turn: Math.max(1, Math.trunc(turn) || 1),
    message: Math.max(1, Math.trunc(message) || 1),
    ref,
  });
  if (found.missing) {
    return marked(withNote({ text: `${chatLine(target)}\n${found.missing}`, data: { chat: chatData(target), total_turns: found.total, missing: found.missing } }, picked.note));
  }
  const window = messageWindow(found.text, { mode: how, size: width, offset });
  const text = messageText({ chatLine: chatLine(target), found, mode: how, window, size: width, asked: offset });
  return marked(withNote({ text, data: messageData({ chat: chatData(target), found, mode: how, size: width, window, cwd: target.cwd }) }, picked.note));
}

// The images in `count` turns of a chat starting at turn `from`, newest first: each with its turn,
// its N in that turn's text and its source.
async function imagesIn(client, chat, from, count) {
  const loaded = await loadTurns(client, chat.id, from, count);
  const images = loaded.turns.flatMap((t) => turnText(t).images.map((image) => ({ ...image, turn: t.turn })));
  return { total: loaded.total, images: images.reverse() };
}

// One turn when asked for; otherwise the latest turns, and further back (deep) when they hold none.
async function findImages(client, chat, { turn, deep }) {
  if (turn) return imagesIn(client, chat, turn, 1);
  const recent = await imagesIn(client, chat, 1, IMAGE_RECENT_TURNS);
  if (!deep || recent.images.length > 0 || recent.total <= IMAGE_RECENT_TURNS) return recent;
  return imagesIn(client, chat, IMAGE_RECENT_TURNS + 1, IMAGE_SCAN_TURNS - IMAGE_RECENT_TURNS);
}

// One image's bytes from the Mac, read from the daemon the way Paseo's own client reads the
// pictures in a chat. Only sources found in the chat's timeline get here, never a path from the
// caller. Returns { mime, bytes, data } or { reason }.
async function readImage(client, image, cwd) {
  const target = imageTarget(image.source, cwd);
  if (target.inline) {
    const bytes = Math.floor((target.inline.data.length * 3) / 4);
    return bytes > IMAGE_MAX_BYTES ? { reason: "too_large" } : { mime: target.inline.mime, bytes, data: target.inline.data };
  }
  if (target.link) return { reason: "link" };
  if (!target.file) return { reason: "unsupported" };
  try {
    const file = await client.readFile(target.file.cwd, target.file.path, undefined, IMAGE_MAX_BYTES);
    if (file.kind !== "image") return { reason: "unsupported" };
    return { mime: imageMime(target.file.path), bytes: file.bytes.byteLength, data: Buffer.from(file.bytes).toString("base64") };
  } catch (error) {
    const message = String(error?.message ?? error);
    if (/too large/i.test(message)) return { reason: "too_large" };
    if (/ENOENT|no such file/i.test(message)) return { reason: "missing" };
    if (/outside of workspace/i.test(message)) return { reason: "refused" };
    return { reason: "error" };
  }
}

// show_images over an open connection (tests drive it with a fake client). Picks the chat, finds
// its images, reads the wanted ones within the size budget and returns them three ways: speech in
// `text`, metadata in `data` and the bytes in `meta`, which only the widget sees.
export async function showImagesOn(client, { chat, turn, image, count } = {}) {
  const from = turn || image ? Math.max(1, Math.trunc(turn) || 1) : null;
  let target;
  let note;
  let found;
  if (chat) {
    const picked = await pickChat(client, chat, undefined, { read: true });
    if (picked.ask) return picked.ask;
    target = picked.chat;
    note = picked.note;
    found = await findImages(client, target, { turn: from, deep: true });
  } else {
    // "The latest screenshot": the most recently updated chat with an image in its latest turns.
    const chats = (await fetchChats(client)).slice(0, IMAGE_SCAN_CHATS);
    const scanned = await mapLimit(chats, 4, (c) => findImages(client, c, { turn: from, deep: false }).catch(() => ({ images: [] })));
    const index = scanned.findIndex((s) => s.images.length > 0);
    if (index < 0) {
      return { text: `No images in the latest turns of the ${chats.length} most recent chats.`, data: { total_images: 0, images: [], skipped: [] } };
    }
    target = chats[index];
    found = scanned[index];
  }
  const wanted = Math.trunc(image) || 0;
  const limit = clamp(Math.trunc(count) || (from ? IMAGES_SHOWN : 1), 1, IMAGES_SHOWN);
  let chosen = wanted ? found.images.filter((i) => i.n === wanted) : found.images.slice(0, limit);
  if (wanted && chosen.length === 0 && found.images.length > 0) {
    return {
      text: `Turn ${from} of ${chatName(target)} (${oneLine(target.project)}) [id ${target.id}] has ${found.images.length} image(s), so there is no image ${wanted}.`,
      data: { chat: chatData(target), ...(note ? { note } : {}), total_images: found.images.length, images: [], skipped: [] },
    };
  }
  // A whole turn reads in its own order; "the latest images" newest first.
  if (from) chosen = [...chosen].sort((a, b) => a.n - b.n);
  const shown = [];
  const skipped = [];
  let used = 0;
  for (const picked of chosen) {
    const read = await readImage(client, picked, target.cwd);
    const named = { ...picked, name: imageName(picked) };
    if (read.reason) skipped.push({ ...named, reason: read.reason });
    else if (used + read.bytes > IMAGES_MAX_BYTES) skipped.push({ ...named, reason: "too_much_at_once" });
    else {
      used += read.bytes;
      shown.push({ ...named, ...read });
    }
  }
  const text = imagesText({ chat: target, turn: from, found: found.images.length, shown, skipped });
  const data = {
    chat: chatData(target),
    ...(note ? { note } : {}),
    total_images: found.images.length,
    images: shown.map((i) => ({ n: i.n, turn: i.turn, name: i.name, mime: i.mime, bytes: i.bytes })),
    skipped: skipped.map((i) => ({ n: i.n, turn: i.turn, name: i.name, reason: i.reason })),
  };
  const meta = {
    "god-mode/images": {
      chat: { title: target.title, project: target.project },
      images: shown.map((i) => ({ n: i.n, turn: i.turn, name: i.name, mime: i.mime, data: i.data })),
    },
  };
  return { text: note ? `${note}\n${text}` : text, data, ...(shown.length ? { meta } : {}) };
}

export async function showImages(target, args = {}) {
  return withDaemon(target, (client) => showImagesOn(client, args));
}

// What a chat's agent and its subagents are doing now. `known` saves a second listing when the
// caller already has the subagents. With `offset` (a chat asked for by name) the list is all its
// subagents, of every turn, SUBAGENTS_PAGE at a time; without it, the first SUBAGENTS_SHOWN of the
// latest turn. Every subagent listed is read in detail (current step, result).
async function activityOf(client, chat, { known, offset } = {}) {
  const [subagents, prompts, tail] = await Promise.all([
    known ?? listSubagents(client, chat),
    client.listAgentTimelinePrompts(chat.id).then((r) => r.prompts ?? []).catch(() => []),
    isRunning(chat) ? client.fetchAgentTimeline(chat.id, { direction: "tail", limit: 40, projection: "projected" }).catch(() => null) : null,
  ]);
  const turnStart = prompts.at(-1);
  const listing = { turnStartedAt: turnStart?.timestamp ?? null, allTurns: offset !== undefined, offset, limit: offset === undefined ? SUBAGENTS_SHOWN : SUBAGENTS_PAGE };
  // The ones activityData lists.
  const { page: shown } = subagentPage(subagents, listing);
  const detailed = new Map(
    await mapLimit(shown, SUBAGENTS_SHOWN, async (s) => {
      try {
        const page = await client.fetchProviderSubagentTimeline(chat.id, s.id, { direction: "tail", limit: SUBAGENT_TAIL });
        const items = page.rows.map((r) => r.item).reverse();
        const step = items.find(isStep);
        const result = items.find((i) => i.type === "assistant_message")?.text;
        // Whole: activityData cuts it to fit and says how long it is.
        return [s.id, { ...s, step: describeStep(step), result: result ? withoutImages(result) : null }];
      } catch {
        return [s.id, s];
      }
    }),
  );
  const own = (tail?.entries ?? [])
    .filter((e) => !turnStart || e.seqStart >= turnStart.seq)
    .map((e) => e.item)
    .reverse()
    .find(isStep);
  return activityData({
    chat,
    subagents: subagents.map((s) => detailed.get(s.id) ?? s),
    parentStep: describeStep(own),
    ...listing,
  });
}

// read_activity: one chat, or every chat where an agent or a subagent is working now. A turn can
// end while backgrounded subagents keep going, so recent idle chats are asked too.
export async function readActivity(target, args = {}) {
  return withDaemon(target, (client) => readActivityOn(client, args));
}

// read_activity over an open connection (tests drive it with a fake client).
export async function readActivityOn(client, { chat, maxChars, offset } = {}) {
  const chats = await fetchChats(client);
  if (chat) {
    const picked = await pickChat(client, chat, chats, { read: true });
    if (picked.ask) return picked.ask;
    // One chat asked for by name: every subagent of it, finished ones of earlier turns too, so its
    // models and efforts are all there. A whole page fits the longest text, so each keeps its line.
    const activity = await activityOf(client, picked.chat, { offset: offset ?? 0 });
    const summary = activity.working ? "working" : "not working";
    return marked(withNote({ text: truncate(activityText(activity), besideNote(clamp(maxChars ?? 6000, 200, 6000))), data: { summary, chats: [activity] } }, picked.note));
  }
  const max = clamp(maxChars ?? 1500, 200, 6000);
  await countSubagents(client, chats);
  const working = chats.filter(isWorking);
  if (working.length === 0) {
    return { text: "No agent, subagent or background command is working right now.", data: { summary: "Nothing is working right now.", chats: [] } };
  }
  const activities = await Promise.all(working.map((c) => activityOf(client, c, { known: c.subagents })));
  const helpers = activities.reduce((n, a) => n + a.subagents_running, 0);
  const commands = working.reduce((n, c) => n + c.commandsRunning, 0);
  const summary = `${activities.length} chat(s) working, ${helpers} subagent(s) running${commands ? `, ${commands} background command(s) running` : ""}.`;
  return marked({ text: truncate([summary, ...activities.map(activityText)].join("\n"), besideNote(max)), data: { summary, chats: activities } });
}

// Finds where something was said, across many chats at once: Paseo searches
// one chat at a time, so the chats are searched here in parallel.
export async function searchMessages(target, args = {}) {
  return withDaemon(target, (client) => searchMessagesOn(client, args));
}

// search_messages over an open connection (tests drive it with a fake client).
export async function searchMessagesOn(client, { query, project, chat, includeArchived = false, scan, limit = 10, offset = 0 } = {}) {
  const wanted = clamp(Math.trunc(limit) || 10, 1, 30);
  // Older matches of one chat are read on by offset; across chats each shows its newest two.
  const skip = chat ? Math.max(0, Math.trunc(offset) || 0) : 0;
  let candidates;
  let note;
  if (chat) {
    const picked = await pickChat(client, chat, undefined, { read: true });
    if (picked.ask) return picked.ask;
    candidates = [picked.chat];
    note = picked.note;
  } else {
    candidates = includeArchived
      ? markAlone(await fetchChatHistory(client, { includeArchived: true, limit: CHAT_PAGE }), await fetchChats(client))
      : await fetchChats(client);
    if (project) {
      const picked = pickProject(await fetchProjects(client), project);
      if (picked.ask) return picked.ask;
      candidates = candidates.filter((c) => c.project === picked.project.name);
    }
    candidates = candidates.slice(0, clamp(Math.trunc(scan) || SEARCH_SCAN.default, 1, SEARCH_SCAN.max));
  }
  const perChat = chat ? Math.min(wanted, 8) : 2;
  const results = await mapLimit(candidates, SEARCH_CONCURRENCY, (c) =>
    searchChat(client, c, query, perChat, skip).catch(() => ({ chat: c, total: 0, matches: [] })),
  );
  const hits = results.filter((r) => r.total > 0);
  const matches = hits.flatMap((r) => r.matches.map((m) => ({ chat: r.chat, ...m }))).slice(0, wanted);
  const data = {
    query,
    searched_chats: candidates.length,
    matched_chats: hits.length,
    total_matches: 0,
    matches: matches.map(({ chat: c, ...m }) => ({
      chat: { id: c.id, short_id: c.id.slice(0, 7), title: c.title, project: c.project, updated_at: toIso(c.updatedAt), archived: c.archived },
      ...m,
    })),
  };
  const totalMatches = hits.reduce((n, r) => n + r.total, 0);
  // More places than the pages read: the count is the least there are.
  const atLeast = hits.some((r) => r.more) ? "more than " : "";
  if (chat) {
    const rest = totalMatches - skip - matches.length;
    Object.assign(data, { offset: skip, next_offset: rest > 0 ? skip + matches.length : null });
  }
  if (matches.length === 0) {
    if (totalMatches > 0) {
      data.total_matches = totalMatches;
      return withNote({ text: `"${query}" has ${atLeast}${totalMatches} match(es) in this chat, none at offset ${skip}.`, data }, note);
    }
    return withNote({ text: `No messages matching "${query}" in the ${candidates.length} most recent chat(s) searched.`, data }, note);
  }
  data.total_matches = totalMatches;
  const shown = matches.length < totalMatches ? `; ${matches.length} of ${atLeast}${totalMatches} matches shown, newest first` : "";
  const onward = data.next_offset ? `${totalMatches - data.next_offset} older match(es): search_messages with this chat and offset ${data.next_offset} shows them.` : null;
  return marked(
    withNote(
      {
        text: [`"${query}" found in ${hits.length} of ${candidates.length} chat(s) searched${shown}:`, ...matches.map((m) => matchLine(m.chat, m)), onward].filter(Boolean).join("\n"),
        data,
      },
      note,
    ),
  );
}

// God Mode never waits for an agent's reply: a write returns as soon as the message arrived, and
// read_chat tells what the agent said.
const NOT_WAITING = { text: "Not waiting for the reply; offer to check later with read_chat.", data: { outcome: "not_waiting", delivered: true } };

export async function startChat(target, args = {}) {
  // Confirmations are signed with God Mode's secret, for the Mac they were issued on.
  return withDaemon(target, (client, place) => startChatOn(client, { ...args, secret: place.secret }));
}

// What the user hears before a chat starts in a mode without permission prompts.
function startConfirmText(choice, where, prompt, guard) {
  const { provider } = choice;
  const mode = provider.modes.find((m) => m.id === choice.mode);
  const model = choice.model?.label ?? "its default model";
  const how = choice.mode ? `in mode ${mode?.label ?? choice.mode}` : "with no permission mode";
  const why = guard === "unattended" ? "the agent then runs commands and edits files without asking" : "nothing says the agent asks before it acts";
  // The task whole, however long: the yes covers only what the user heard, and the agent gets that.
  const said = `The task: "${oneLine(prompt)}".`;
  return `Start a ${provider.label} chat (${model}${choice.thinking ? `, thinking ${choice.thinking}` : ""}) in ${where} ${how}: ${why}. ${said} Start it?`;
}

// start_chat over an open connection (tests drive it with a fake client). The runtime, model,
// thinking level and mode are checked against Paseo's catalog first (see Models below); `defaults`
// are defaults for new chats, used where they fit the runtime the chat gets. Without
// `workspace` the chat gets a workspace of its own, as Paseo's New chat does; with one it opens in that
// workspace as another tab, in its folder, and Paseo keeps the workspace's name. A chat whose mode is
// not known to keep the agent asking (bypassPermissions, full-access, or a runtime without modes)
// starts only with a confirmation God Mode issued for exactly this request on this Mac.
export async function startChatOn(client, { project, workspace, prompt: asked, provider, model, thinking, mode, defaults = {}, confirmation, secret, now = Date.now() } = {}) {
  // The task without hidden characters, so the agent gets exactly what a confirmation reads out.
  const prompt = withoutHidden(asked);
  if (!prompt.trim()) return { invalid: "prompt has no visible text: ask the user for the task." };
  let place;
  if (workspace) {
    const picked = await pickWorkspace(client, workspace, project);
    if (picked.ask) return picked.ask;
    ({ place } = picked);
  } else {
    const picked = pickProject(await fetchProjects(client), project);
    if (picked.ask) return picked.ask;
    place = { name: picked.project.name, directory: picked.project.directory };
  }
  const chosen = chooseStart(await fetchCatalog(client, place.directory), { provider, model, thinking, mode }, defaults);
  if (chosen.ask) return chosen.ask;
  const { choice } = chosen;
  const where = place.workspaceId ? `${place.name}, in its workspace "${truncate(oneLine(place.workspace), 70)}"` : place.name;
  const guard = modeGuard(choice.provider, choice.mode);
  if (guard !== "guarded") {
    // Everything the new agent gets; the Mac is in the secret.
    const subject = {
      tool: "start_chat",
      provider: choice.provider.id,
      cwd: place.directory,
      workspace: place.workspaceId ?? null,
      prompt,
      model: choice.model?.id ?? null,
      thinking: choice.thinking ?? null,
      mode: choice.mode ?? null,
    };
    const verdict = confirmation ? await checkConfirmation(secret, confirmation, subject, now) : "none";
    if (verdict !== "ok") {
      const { token, expiresAt } = await issueConfirmation(secret, subject, now);
      const say = startConfirmText(choice, where, prompt, guard);
      const why = { expired: "That confirmation expired. ", mismatch: "That confirmation was for another request. " }[verdict] ?? "";
      return {
        text: `${why}Not started yet: this chat would run ${guard === "unattended" ? "without permission prompts" : "in a mode not known to ask before it acts"}, so it asks first. Tell the user: "${say}" Only after they say yes, call start_chat again with the same arguments plus this confirmation [confirmation ${token}].`,
        data: {
          project: place.name,
          ...runtimeOf(choice).data,
          outcome: "needs_confirmation",
          delivered: false,
          confirm_text: say,
          confirmation: token,
          expires_at: expiresAt,
        },
      };
    }
  }
  const agent = await client.createAgent({
    provider: choice.provider.id,
    cwd: place.directory,
    ...(place.workspaceId ? { workspaceId: place.workspaceId } : {}),
    initialPrompt: prompt,
    ...(choice.model ? { model: choice.model.id } : {}),
    ...(choice.thinking ? { thinkingOptionId: choice.thinking } : {}),
    ...(choice.mode ? { modeId: choice.mode } : {}),
    labels: { source: "god-mode" },
  });
  const runtime = runtimeOf(choice, agent);
  const outcome = NOT_WAITING;
  const workspaceId = agent.workspaceId ?? place.workspaceId;
  return {
    text: `Started a new chat [id ${agent.id}] in ${where} (${runtime.text}); the task arrived. Do not start it again.\n${outcome.text}`,
    data: {
      chat_id: agent.id,
      short_id: agent.id.slice(0, 7),
      project: place.name,
      ...(workspaceId ? { workspace_id: workspaceId } : {}),
      new_workspace: !place.workspaceId,
      ...runtime.data,
      ...outcome.data,
    },
  };
}

export async function sendMessage(target, args = {}) {
  return withDaemon(target, (client) => sendMessageOn(client, args));
}

// send_message over an open connection (tests drive it with a fake client).
export async function sendMessageOn(client, { chat, text, ifBusy, ifArchived } = {}) {
  const chats = await fetchChats(client);
  const picked = await pickChat(client, chat, chats);
  if (picked.ask) return picked.ask;
  const target = picked.chat;
  const title = namedChat(target);
  const ids = { chat_id: target.id, short_id: target.id.slice(0, 7), project: target.project };
  // Only an id reaches an archived chat, and a message brings it back. An active chat with its
  // title is most likely its continuation, and the id one kept from before the move.
  const namesakes = target.archived ? chats.filter((c) => normalize(c.title) === normalize(target.title)).slice(0, 5) : [];
  if (namesakes.length && ifArchived !== "restore") {
    return {
      text: [
        `Not sent: ${title} is archived, and ${namesakes.length === 1 ? "an active chat has" : `${namesakes.length} active chats have`} its title, most likely its continuation:`,
        ...namesakes.map((c) => `- ${choiceLine(c)}`),
        'Ask the user which chat they mean and send it there by its id. Only if they want the archived one back with this message, call again with if_archived "restore".',
      ].join("\n"),
      data: { ...ids, outcome: "archived", delivered: false, same_title: namesakes.map((c) => chatData(c)) },
    };
  }
  const busy = isRunning(target);
  if (busy && !ifBusy) {
    return {
      text: `Not sent: ${title} is busy. Ask the user whether to add this to its current work or interrupt it, then call again with if_busy.`,
      data: { ...ids, outcome: "busy", delivered: false },
    };
  }
  await client.sendAgentMessage(target.id, text, busy ? { activeTurnBehavior: ifBusy } : undefined);
  const outcome = NOT_WAITING;
  const back = target.archived ? " It was archived; the message brought it back." : "";
  return {
    text: `Sent to ${title}; it arrived.${back} Do not send it again.\n${outcome.text}`,
    data: { ...ids, ...outcome.data },
  };
}

export async function answerApproval(target, args = {}) {
  return withDaemon(target, (client) => answerApprovalOn(client, args));
}

// answer_approval over an open connection (tests drive it with a fake client).
export async function answerApprovalOn(client, { chat, decision, request } = {}) {
  const picked = await pickChat(client, chat);
  if (picked.ask) return picked.ask;
  const target = picked.chat;
  const pending = target.permissions;
  if (pending.length === 0) {
    return {
      text: `${chatLine(target)}\nNothing is waiting for approval here, so nothing was allowed or denied. If the agent asked the user a question in its text, answer it with send_message.`,
      data: { chat_id: target.id, done: false, what: null },
    };
  }
  // Only the request the user heard, named by its id: the requests a chat waits on change while the
  // user listens (answered in Paseo, withdrawn, a new one in its place), so never one picked by
  // position or by words. Without a waiting id nothing is answered, and the requests come back whole.
  const id = typeof request === "string" ? request.trim() : "";
  const permission = id ? pending.find((p) => p.id === id) : undefined;
  if (!permission) {
    const read = approvalResult(target);
    const verb = decision === "allow" ? "allowed" : "denied";
    const head = id
      ? `Nothing was ${verb}: that request no longer waits (answered in Paseo, withdrawn or replaced). The user has not heard what waits now:`
      : `Nothing was ${verb}: answer_approval answers only the request the user heard, by its [request …] id. What waits:`;
    const lines = read.text.split("\n");
    return marked({
      text: [lines[0], head, ...lines.slice(1), "Tell the user what it asks; only after their answer to that request, call answer_approval with its [request …]."].join("\n"),
      data: { chat_id: target.id, done: false, outcome: id ? "request_changed" : "needs_request", what: null, requests: read.data.requests },
    });
  }
  const behavior = decision === "allow" ? "allow" : "deny";
  // Questions take answers (answer_questions); denying dismisses them, as Paseo's own Dismiss does.
  if (permission.kind === "question" && behavior === "allow") return questionsNeedAnswers(target, permission);
  const what = describePermission(permission);
  // Press the same button the app would show ("Implement", "Reject", …).
  const action = permission.actions?.find((a) => a.behavior === behavior);
  const response = {
    behavior,
    ...(action ? { selectedActionId: action.id } : {}),
    ...(behavior === "deny" ? { message: "Denied by voice." } : {}),
  };
  await client.respondToPermissionAndWait(target.id, permission.id, response, 10_000);
  return {
    text: `${behavior === "allow" ? "Allowed" : "Denied"}: ${oneLine(what)} in ${namedChat(target)}.`,
    data: { chat_id: target.id, done: true, kind: permission.kind, decision: behavior, request: permission.id, what },
  };
}

// ---- Questions ----------------------------------------------------------------------------------
// read_approval and answer_questions. A question request (questions.mjs) is answered with the
// options the user chose, sent as Paseo's own form sends them: allow, with the request's input and
// its answers keyed by header.

export async function readApproval(target, args = {}) {
  return withDaemon(target, (client) => readApprovalOn(client, args));
}

// read_approval over an open connection (tests drive it with a fake client): every request the chat
// waits on, questions and options in full.
export async function readApprovalOn(client, { chat } = {}) {
  const picked = await pickChat(client, chat, undefined, { read: true });
  if (picked.ask) return picked.ask;
  return marked(withNote(approvalResult(picked.chat), picked.note));
}

export async function answerQuestions(target, args = {}) {
  return withDaemon(target, (client) => answerQuestionsOn(client, args));
}

// answer_questions over an open connection (tests drive it with a fake client). Nothing is sent
// unless the request is still the one read_approval gave and the answers fill its every question.
export async function answerQuestionsOn(client, { chat, request, answers } = {}) {
  const picked = await pickChat(client, chat);
  if (picked.ask) return picked.ask;
  const prepared = prepareAnswers(picked.chat, request, answers);
  // The questions come back with what was wrong, in the agent's words.
  if (prepared.refused) return prepared.refused.data.outcome === "invalid_answers" ? marked(prepared.refused) : prepared.refused;
  await client.respondToPermissionAndWait(picked.chat.id, prepared.permission.id, answerResponse(prepared.permission, prepared.filled), 10_000);
  return answeredResult(picked.chat, request, prepared.filled, NOT_WAITING);
}

export async function stopChat(target, args = {}) {
  return withDaemon(target, (client) => stopChatOn(client, args));
}

// stop_chat over an open connection (tests drive it with a fake client).
export async function stopChatOn(client, { chat } = {}) {
  const picked = await pickChat(client, chat);
  if (picked.ask) return picked.ask;
  const target = picked.chat;
  if (!isRunning(target)) {
    return { text: `${chatLine(target)}\nIt is not running; nothing was stopped.`, data: { chat_id: target.id, done: false } };
  }
  await client.cancelAgent(target.id);
  return {
    text: `Stopped ${namedChat(target)}. State before: ${chatState(target)}.`,
    data: { chat_id: target.id, done: true },
  };
}

// Archives a chat the way Paseo's Archive does: hidden from the list, history kept, and a new message
// brings it back. Paseo would interrupt a working agent and its subagents, so a busy chat is left
// alone and the user decides.
export async function archiveChat(target, { chat } = {}) {
  return withDaemon(target, (client) => archiveChatOn(client, { chat }));
}

// archive_chat over an open connection (tests drive it with a fake client).
export async function archiveChatOn(client, { chat } = {}) {
  const picked = await pickChat(client, chat);
  if (picked.ask) return picked.ask;
  const target = picked.chat;
  const ids = { chat_id: target.id, short_id: target.id.slice(0, 7) };
  if (target.archived) {
    return { text: `${chatLine(target)}\nIt is already archived; nothing changed.`, data: { ...ids, outcome: "already_archived", done: false } };
  }
  const helpers = (await listSubagents(client, target)).filter((s) => s.status === "running").length;
  if (isRunning(target) || helpers > 0 || target.commandsRunning > 0) {
    const what = isRunning(target) ? "its agent is working" : helpers > 0 ? `${helpers} subagent(s) are working` : `${target.commandsRunning} background command(s) are running`;
    return {
      text: `Not archived: ${namedChat(target)} is busy, ${what}, and archiving would interrupt it. Tell the user; it can be archived once it is done, or after stop_chat if they want it stopped.`,
      data: { ...ids, outcome: "busy", done: false },
    };
  }
  const { archivedAt } = await client.archiveAgent(target.id);
  return {
    text: `Archived ${namedChat(target)}. Its history is kept; a new message to it brings it back.`,
    data: { ...ids, outcome: "archived", done: true, archived_at: toIso(archivedAt) },
  };
}

export async function pinChat(target, args = {}) {
  return withDaemon(target, (client) => pinChatOn(client, args));
}

// pin_chat over an open connection (tests drive it with a fake client). Paseo pins a sidebar row, a
// workspace, as its own Pin and Unpin do: a chat is pinned through its row, and a row with no chat
// is reached by its name or its workspace id. A pin already as asked is left alone, since pinning
// again would move the row to the top of Pinned.
export async function pinChatOn(client, { chat, workspaceId, action } = {}) {
  const [workspaces, chats] = await Promise.all([fetchAllWorkspaces(client), fetchChats(client)]);
  const rows = workspaces.map((w) => toRow(w, chats));
  let target = null;
  let row;
  if (workspaceId) {
    row = rows.find((r) => r.id === workspaceId);
    if (!row) return rowQuestion(workspaceId);
  } else {
    const picked = await pickChat(client, chat, chats);
    if (picked.ask) {
      row = pinRowFor(rows, chats, chat, picked.ask.data.needs_clarification.reason);
      if (!row) return picked.ask;
    } else {
      target = picked.chat;
      if (target.archived) return pinResult({ action, outcome: "archived", chat: target });
      row = rows.find((r) => r.id === target.workspaceId);
      // With no row in the sidebar, the chat goes by its own title, not its workspace's.
      if (!row) return pinResult({ action, outcome: "no_row", chat: { ...target, alone: false } });
    }
  }
  const pin = action === "pin";
  if (pin === Boolean(row.pinnedAt)) return pinResult({ action, outcome: pin ? "already_pinned" : "not_pinned", row, chat: target });
  const { pinnedAt } = await client.setWorkspacePinned(row.id, pin);
  return pinResult({ action, outcome: pin ? "pinned" : "unpinned", row: { ...row, pinnedAt }, chat: target });
}

// Sends a rename and reads back what Paseo shows afterwards, whichever way the request went: a request
// that failed may still have landed, and one Paseo accepted may not have (it drops a chat's name while
// it is still creating the chat, and says accepted). shown is null when it could not be read.
async function renameAndReadBack(request, read) {
  let failure = null;
  try {
    await request();
  } catch (error) {
    failure = `Paseo refused it: ${truncate(error?.message ?? error, 200)}`;
  }
  let shown = null;
  try {
    shown = await read();
  } catch {
    // The answer then says it could not look.
  }
  return { failure, shown };
}

const notShown = (shown, name) => (shown === null ? "Paseo accepted the new name, but it could not be read back" : `Paseo accepted "${truncate(name, 70)}", but it does not show that name`);

export async function renameChat(target, args = {}) {
  return withDaemon(target, (client) => renameChatOn(client, args));
}

// rename_chat over an open connection (tests drive it with a fake client), with the request of
// Paseo's Rename on a chat's tab. It only names the chat: the row in the sidebar has the workspace's name.
export async function renameChatOn(client, { chat, name } = {}) {
  const picked = await pickChat(client, chat);
  if (picked.ask) return picked.ask;
  const target = picked.chat;
  const result = (outcome, fields = {}) => chatRenameResult({ outcome, chat: target, name, ...fields });
  if (target.archived) return result("archived");
  if (target.title === name) return result("unchanged");
  const { failure, shown } = await renameAndReadBack(
    () => client.updateAgent(target.id, { name }),
    async () => (await client.fetchAgent(target.id))?.agent.title ?? null,
  );
  return shown === name ? result("renamed", { shown }) : result("error", { shown, error: failure ?? notShown(shown, name) });
}

export async function renameWorkspace(target, args = {}) {
  return withDaemon(target, (client) => renameWorkspaceOn(client, args));
}

// rename_workspace over an open connection (tests drive it with a fake client), with the request of
// Paseo's Rename on a sidebar row. A row's name is its workspace's, the Pinned section's included, and
// the request changes only that: the pin and the chats are read back to say so.
export async function renameWorkspaceOn(client, { workspace, name } = {}) {
  const picked = pickRow(await fetchRows(client), workspace, { tool: "rename_workspace" });
  if (picked.ask) return picked.ask;
  const { row } = picked;
  const result = (outcome, fields = {}) => workspaceRenameResult({ outcome, row, name, ...fields });
  if (row.name === name) return result("unchanged", { after: row });
  const { failure, shown: after } = await renameAndReadBack(
    () => client.setWorkspaceTitle(row.id, name),
    async () => (await fetchRows(client)).find((r) => r.id === row.id) ?? null,
  );
  return after?.name === name ? result("renamed", { after }) : result("error", { after, error: failure ?? notShown(after?.name ?? null, name) });
}

// ---- Models -------------------------------------------------------------------------------------
// list_models, and the check start_chat makes before a chat starts. Paseo checks only the mode when
// it creates an agent: a model or thinking level its provider lacks gives a chat that fails on its
// first turn. models.mjs matches what the user said against this catalog.

// Paseo's catalog for a directory (it can differ per project), as its New chat shows it: every
// enabled provider with its models and modes. Listing waits for a provider Paseo is still loading.
async function fetchCatalog(client, cwd) {
  const scope = cwd ? { cwd } : {};
  const { entries } = await client.getProvidersSnapshot(scope);
  return Promise.all(
    entries
      .filter((entry) => entry.enabled !== false)
      .map(async (entry) => {
        if (!["ready", "loading"].includes(entry.status)) return catalogEntry(entry);
        const [models, modes] = await Promise.all([client.listProviderModels(entry.provider, scope), client.listProviderModes(entry.provider, scope)]);
        return catalogEntry(entry, models, modes);
      }),
  );
}

export async function listModels(target, args = {}) {
  return withDaemon(target, (client) => listModelsOn(client, args));
}

// list_models over an open connection (tests drive it with a fake client).
export async function listModelsOn(client, { provider } = {}) {
  const catalog = await fetchCatalog(client);
  let shown = catalog;
  if (provider) {
    const picked = pickProvider(catalog, provider);
    if (picked.ask) return picked.ask;
    shown = [picked.provider];
  }
  return { text: modelsText(shown), data: { providers: modelsData(shown) } };
}

export async function setChatModel(target, args = {}) {
  return withDaemon(target, (client) => setChatModelOn(client, args));
}

// The model and thinking level a chat runs on, as Paseo reports them.
const runningOn = (chat) => ({ model: chat.model, thinking: chat.thinking });

// Whether Paseo reports the change, or part of it, on the chat.
function reflects(now, { model, thinking }) {
  return {
    model: Boolean(model && (now.model === model.id || model.aliases?.includes(now.model))),
    thinking: thinking !== undefined && (now.thinking ?? null) === thinking,
  };
}

// set_chat_model over an open connection (tests drive it with a fake client). The chat keeps its history
// and its runtime: Paseo changes the model and thinking level of the live chat with its own request for
// it, in one request (the model first, since a level means something only against the model that offers
// it). A working chat is changed too; Paseo applies the level from its next turn. What is asked is
// checked against Paseo's catalog first, because Paseo's setters take any string, and what the chat
// runs on afterwards is read back from Paseo.
export async function setChatModelOn(client, { chat, model, thinking } = {}) {
  const picked = await pickChat(client, chat);
  if (picked.ask) return picked.ask;
  const target = picked.chat;
  const before = runningOn(target);
  const result = (outcome, fields = {}) => changeResult({ outcome, chat: target, before, ...fields });
  if (target.archived) return result("archived");
  if (!CHANGEABLE.includes(target.provider)) {
    return result("unavailable", { error: `God Mode changes the model and thinking level only of Claude and Codex chats, and this one runs on ${target.provider ?? "an unknown runtime"}. The user can change it in Paseo on the computer.` });
  }
  const catalog = await fetchCatalog(client, target.cwd);
  const runtime = catalog.find((p) => p.id === target.provider);
  if (!runtime?.available) {
    return result("unavailable", { provider: runtime ?? null, error: `Paseo cannot list ${target.provider} models now (${truncate(runtime?.error ?? "not set up", 150)}).` });
  }
  const chosen = chooseChange(catalog, { provider: target.provider, ...before }, { model, thinking });
  if (chosen.ask) return chosen.ask;
  if (chosen.other) return result("other_runtime", { provider: runtime, other: chosen.other });
  const { change } = chosen;
  if (!change.model && change.thinking === undefined) return result("unchanged", { provider: runtime });
  const busy = isRunning(target) || isWaiting(target);
  let notice = null;
  let failure = null;
  try {
    notice = (await client.applyAgentConfig(target.id, {
      ...(change.model ? { modelId: change.model.id } : {}),
      ...(change.thinking !== undefined ? { thinkingOptionId: change.thinking } : {}),
    }))?.message ?? null;
  } catch (error) {
    failure = `Paseo refused it: ${truncate(error?.message ?? error, 200)}`;
  }
  let after = null;
  try {
    const fetched = await client.fetchAgent(target.id);
    if (fetched) after = runningOn(toChat(fetched));
  } catch {
    // The answer then says it could not look.
  }
  if (!after) {
    // Nothing read back: after a failure it is unknown what was applied, after success the request stands.
    if (failure) return result("error", { provider: runtime, error: `${failure}; it could not be read back, so it is unknown whether part of it applied` });
    after = { model: change.model?.id ?? before.model, thinking: change.thinking === undefined ? before.thinking : change.thinking };
  }
  const reflected = reflects(after, change);
  const complete = (!change.model || reflected.model) && (change.thinking === undefined || reflected.thinking);
  if (failure || !complete) {
    const outcome = reflected.model || reflected.thinking ? "partial" : "error";
    return result(outcome, { provider: runtime, after, error: failure ?? "Paseo accepted it but still reports part of the old settings on the chat" });
  }
  return result("changed", { provider: runtime, after, change, busy, notice });
}

// ---- Slash commands -----------------------------------------------------------------------------
// list_slash_commands and run_slash_command. Which commands each provider runs, and how, is in
// slash.mjs; this part asks Paseo for a chat's commands and sends one as the message its provider
// interprets.


// The chat's commands with God Mode's verdict on each, or { error } when Paseo could not list them
// (an agent that cannot start, a provider that is not installed).
async function chatCommands(client, chat) {
  const payload = await client.listCommands({ agentId: chat.id });
  if (payload?.error) return { error: String(payload.error) };
  return { catalog: describeCommands(chat.provider, payload?.commands ?? []) };
}

export async function listSlashCommands(target, args = {}) {
  return withDaemon(target, (client) => listSlashCommandsOn(client, args));
}

// list_slash_commands over an open connection (tests drive it with a fake client). Listing starts
// the chat's agent when Paseo has not yet (after a restart of Paseo), as Paseo's own command menu does.
export async function listSlashCommandsOn(client, { chat, query, limit = 60 } = {}) {
  const picked = await pickChat(client, chat, undefined, { read: true });
  if (picked.ask) return picked.ask;
  const target = picked.chat;
  const base = { chat: chatData(target), provider: target.provider ?? "unknown", runtime: adapterFor(target.provider).label };
  const empty = { total: 0, shown: 0, commands: [] };
  if (target.archived) {
    return withNote({ text: `${chatLine(target)}\nIt is archived, and Paseo lists the commands of active chats only. A new message to it brings it back.`, data: { ...base, ...empty } }, picked.note);
  }
  const listed = await chatCommands(client, target);
  if (listed.error) {
    const error = truncate(listed.error, 300);
    return withNote({ text: `${chatLine(target)}\nPaseo could not list its commands: ${error}`, data: { ...base, ...empty, error } }, picked.note);
  }
  const { catalog } = listed;
  const words = String(query ?? "").trim();
  const matching = words ? filterCommands(catalog, words) : catalog.entries;
  const shown = matching.slice(0, clamp(Math.trunc(limit) || 60, 1, 100));
  const text = listText({ chatLine: chatLine(target), catalog, shown, total: matching.length, query: words, mode: target.mode });
  return marked(withNote(
    {
      text: shown.length < matching.length ? `${text}\n${matching.length - shown.length} more not shown; narrow it with a query.` : text,
      data: {
        ...base,
        runs_commands: catalog.runs,
        ...(catalog.reason ? { reason: catalog.reason } : {}),
        total: matching.length,
        runs_at_once: matching.filter((e) => e.available && !e.asks_first).length,
        asks_first: matching.filter((e) => e.available && e.asks_first).length,
        unavailable: matching.filter((e) => !e.available).length,
        shown: shown.length,
        commands: shown.map(commandData),
      },
    },
    picked.note,
  ));
}

export async function runSlashCommand(target, args = {}) {
  // Confirmations are signed with the plugin's own secret, for the Mac they were issued on.
  return withDaemon(target, (client, place) => runSlashCommandOn(client, { ...args, secret: place.secret }));
}

function commandQuestion(target, catalog, query, candidates) {
  if (candidates.length) {
    return clarification("command", query, candidatesText("command", query, candidates.map((e) => `${oneLine(e.usage)}: ${truncate(oneLine(e.effect), 100)}`)), candidates.map((e) => e.name));
  }
  const runnable = catalog.entries.filter((e) => e.available).map((e) => e.name);
  return clarification(
    "command",
    query,
    `No command of ${namedChat(target)} matches "${query}", so nothing was sent. ${runnable.length ? `Its commands: ${runnable.join(", ")}.` : "It offers none God Mode can run."} Ask the user which one they mean.`,
    [],
  );
}

// run_slash_command over an open connection (tests drive it with a fake client): the chat's own
// list decides what exists, the adapter what may run and how, the confirmation what the user agreed
// to; then one message. What the command did, read_chat tells later.
export async function runSlashCommandOn(client, { chat, command, args, ifBusy, confirmation, secret, now = Date.now() } = {}) {
  const picked = await pickChat(client, chat);
  if (picked.ask) return picked.ask;
  const target = picked.chat;
  const title = namedChat(target);
  const ids = { chat_id: target.id, short_id: target.id.slice(0, 7), project: target.project, provider: target.provider ?? "unknown" };
  const notRun = (reason, extra = {}) => ({ text: `Not run: ${reason} Nothing was sent.`, data: { ...ids, ...extra, outcome: "unavailable", delivered: false, reason } });
  if (target.archived) return notRun(`${title} is archived; a new message to it brings it back first.`);
  const adapter = adapterFor(target.provider);
  if (!adapter.runs) return notRun(adapter.reason);
  const split = splitCommand(command, args);
  if (split.invalid) return { invalid: split.invalid };
  const listed = await chatCommands(client, target);
  if (listed.error) return notRun(`Paseo could not list this chat's commands: ${truncate(listed.error, 200)}`);
  const found = findCommand(listed.catalog, split.name);
  if (!found.match) return commandQuestion(target, listed.catalog, split.name, found.candidates);
  const entry = found.match;
  if (!entry.available) return notRun(`/${entry.name} cannot run in ${title} from here. ${entry.reason}`, { command: `/${entry.name}` });
  const prepared = prepareCommandArgs(entry, split.args);
  if (prepared.invalid) return { invalid: prepared.invalid };
  const text = commandText(entry, prepared.args);
  const base = { ...ids, command: text };

  // A command sent to a working chat replaces its turn (Paseo does so even for steer), so it waits
  // for the user's word; Codex's /goal runs beside the turn and need not.
  const working = isRunning(target) || target.permissions.length > 0;
  const alongside = entry.when_busy === "alongside";
  if (working && !alongside && ifBusy !== "interrupt") {
    const what = target.permissions.length ? "waiting for an approval" : "working";
    return {
      text: `Not sent: ${title} is ${what}, and ${text} would stop that work. Ask the user whether to interrupt it; only on their explicit yes call again with if_busy interrupt.`,
      data: { ...base, outcome: "busy", delivered: false },
    };
  }
  const interrupting = working && !alongside;

  const risk = runRisk(entry, prepared.args);
  if (risk.asksFirst) {
    const subject = { tool: "run_slash_command", chat: target.id, command: text, interrupt: interrupting };
    const verdict = confirmation ? await checkConfirmation(secret, confirmation, subject, now) : "none";
    if (verdict !== "ok") {
      const { token, expiresAt } = await issueConfirmation(secret, subject, now);
      const say = confirmText(entry, { chatTitle: target.title, label: adapter.label, args: prepared.args, notes: risk.notes, interrupting, mode: target.mode });
      const why = { expired: "That confirmation expired. ", mismatch: "That confirmation was for something else. " }[verdict] ?? "";
      return {
        text: `${why}Not run yet: ${text} asks first. Tell the user: "${say}" Only after they say yes, call run_slash_command again with the same chat, command and args plus this confirmation [confirmation ${token}].`,
        data: { ...base, outcome: "needs_confirmation", delivered: false, risk: risk.risk, confirm_text: say, confirmation: token, expires_at: expiresAt },
      };
    }
  }

  await client.sendAgentMessage(target.id, text, { messageId: crypto.randomUUID(), ...(interrupting ? { activeTurnBehavior: "interrupt" } : {}) });
  return {
    text: `Sent ${text} to ${title}; it arrived. It ran once; never run it again for this request. Not waiting for the result; offer to check later with read_chat.`,
    data: { ...base, delivered: true, risk: risk.risk, outcome: "not_waiting" },
  };
}

// ---- Plugins that describe themselves (meta.describe) ----------------------------------------
// Every running plugin is asked for its paseo.capabilities/1 description; the ones that answer are
// what plugin_read and plugin_action offer, and nothing here knows a plugin by name. No cache: the
// list and the descriptions add a fraction of a second to a call, and a plugin updated a minute
// ago is described as it is now.

const DESCRIBE_TIMEOUT_MS = 4_000;

function within(promise, ms, what) {
  let timer;
  return Promise.race([
    Promise.resolve(promise).finally(() => clearTimeout(timer)),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${what}: no answer within ${ms / 1000} s`)), ms);
    }),
  ]);
}

// The installed plugins, each with its capabilities or the reason it has none. A query that is
// exactly a plugin's id asks that plugin alone.
async function describePlugins(client, query) {
  const listed = await client.listPlugins();
  const wanted = String(query ?? "").trim().toLowerCase();
  const exact = wanted ? listed.find((p) => p.id.toLowerCase() === wanted) : null;
  return Promise.all(
    (exact ? [exact] : listed).map(async (plugin) => {
      const entry = { id: plugin.id, name: plugin.name ?? plugin.id, capabilities: null, reason: "" };
      if (plugin.status !== "running") return { ...entry, reason: `not running (${plugin.status})` };
      try {
        const parsed = parseCapabilities(await within(client.invokePluginRpc(plugin.id, DESCRIBE_METHOD, {}), DESCRIBE_TIMEOUT_MS, DESCRIBE_METHOD));
        return parsed.invalid ? { ...entry, reason: `its ${DESCRIBE_METHOD} is not usable: ${parsed.invalid}` } : { ...entry, capabilities: parsed.capabilities };
      } catch (error) {
        const message = String(error?.message ?? error);
        return { ...entry, reason: /does not contribute RPC/i.test(message) ? "does not describe itself to God Mode" : truncate(message, 160) };
      }
    }),
  );
}

function pluginData(entry) {
  const caps = entry.capabilities;
  if (!caps) return { id: entry.id, title: entry.name, available: false, reason: entry.reason };
  return {
    id: entry.id,
    title: caps.title,
    summary: caps.summary,
    available: true,
    reads: caps.operations.filter((op) => op.kind === "read").map(readSummary),
    actions: caps.operations.filter((op) => op.kind === "action").map(actionSummary),
    // For the plugin's author: what its description offered that God Mode could not use, and why.
    ...(caps.skipped.length ? { skipped: caps.skipped } : {}),
  };
}

function catalogText(entries) {
  const usable = entries.filter((e) => e.capabilities);
  const others = entries.filter((e) => !e.capabilities);
  const lines = [usable.length ? "Plugins God Mode can use:" : "No installed plugin offers anything to God Mode yet."];
  for (const { id, capabilities: caps } of usable) {
    const reads = caps.operations.filter((op) => op.kind === "read").map((op) => `${op.id}${op.default ? " (main)" : ""}`);
    lines.push(`- ${caps.title} (${id}): ${caps.summary}`.trimEnd());
    lines.push(`  Reads (plugin_read): ${reads.join(", ") || "none"}.`);
    const actions = actionsLine(caps);
    if (actions) lines.push(`  ${actions}`);
    if (caps.skipped.length) lines.push(`  Dropped from its description: ${caps.skipped.map((s) => `${s.id} (${s.reason})`).join("; ")}.`);
  }
  if (others.length) lines.push(`Installed, nothing for God Mode: ${others.map((e) => `${e.name} (${e.reason})`).join("; ")}.`);
  return lines.join("\n");
}

// A plugin the user named, among those that describe themselves, or the question to ask.
async function pickDescribed(client, query) {
  const entries = await describePlugins(client, query);
  const found = pickPlugin(entries, query);
  if (found.match && !found.match.capabilities) {
    return { ask: { text: `${found.match.name} is installed but offers nothing to God Mode: ${found.match.reason}.`, data: { plugins: [pluginData(found.match)] } } };
  }
  if (found.match) return { entry: found.match };
  const usable = entries.filter((e) => e.capabilities);
  const names = found.candidates.length ? found.candidates : usable;
  const lines = names.map((e) => `${e.capabilities?.title ?? e.name} (${e.id})`);
  const text = found.candidates.length
    ? candidatesText("plugin", query, lines)
    : `No plugin matches "${query}". ${usable.length ? `Plugins God Mode can use: ${lines.join(", ")}.` : "No installed plugin offers anything to God Mode."}`;
  return { ask: clarification("plugin", query, text, names.map(pluginData)) };
}

function operationQuestion(entry, query, candidates, kind) {
  const caps = entry.capabilities;
  const lines = candidates.map((op) => `${op.id}: ${op.title}${kind === "action" ? ` (${signature(op)})` : ""}`);
  const text = query ? candidatesText(`${caps.title} ${kind}`, query, lines) : `Name the ${kind} of ${caps.title} to use:\n${lines.map((l) => `- ${l}`).join("\n")}`;
  return clarification("operation", query, text, candidates.map((op) => ({ id: op.id, title: op.title })));
}

// The arguments an operation marks as chats (chatArgs), turned from what the user said into the
// chat's full id, the only form a plugin takes: a name or the start of an id is settled the way
// every chat tool settles it (an action never picks between equals), and a question comes back
// when it cannot be. A full id is only looked up, so an id this Mac does not know is asked about as
// unknown and withDaemon looks for it on the other Macs. Anything that is not text is left for
// prepareArgs to refuse. `named`: the chats found by name, for the answer to say which one it is.
async function resolveChatArgs(client, op, args, { read }) {
  if (!op.chatArgs?.length || args === null || typeof args !== "object" || Array.isArray(args)) return { args, named: [] };
  const given = { ...args };
  const named = [];
  let active = null;
  for (const key of op.chatArgs) {
    const value = given[key];
    if (typeof value !== "string" || !value.trim()) continue;
    const said = value.trim();
    if (UUID.test(said)) {
      const fetched = await client.fetchAgent(said.toLowerCase());
      if (!fetched) return { ask: chatQuestion(said, "unknown_id", [], { read }) };
      given[key] = fetched.agent.id;
      continue;
    }
    active ??= await fetchChats(client);
    const picked = await pickChat(client, said, active, { read });
    if (picked.ask) return { ask: picked.ask };
    given[key] = picked.chat.id;
    named.push({ key, chat: picked.chat, note: picked.note });
  }
  return { args: given, named };
}

// An answer that says which chat a name was taken for, and any doubt about it.
function withChats(result, named) {
  if (!named.length || !result?.text) return result;
  const lines = named.flatMap(({ chat, note }) => [`Chat: ${namedChat(chat)}.`, note]).filter(Boolean);
  return {
    ...result,
    text: `${lines.join("\n")}\n${result.text}`,
    data: { ...result.data, chats: named.map(({ chat, note }) => ({ id: chat.id, name: chatName(chat), project: chat.project, ...(note ? { note } : {}) })) },
  };
}

export async function pluginRead(target, args = {}) {
  return withDaemon(target, (client) => pluginReadOn(client, args));
}

// How much of a read's answer one plugin_read text holds; the rest is read on with offset.
const PLUGIN_READ_CHARS = 8000;

// plugin_read over an open connection: without a plugin, what every plugin offers; with one, one
// of its reads (its main one unless named), trimmed to the fields it marked worth reading, and
// the plugin's other reads and its actions.
export async function pluginReadOn(client, { plugin, operation, args, offset = 0 } = {}) {
  if (!String(plugin ?? "").trim()) {
    const entries = await describePlugins(client);
    return { text: catalogText(entries), data: { plugins: entries.map(pluginData) } };
  }
  const picked = await pickDescribed(client, plugin);
  if (picked.ask) return picked.ask;
  const { entry } = picked;
  const caps = entry.capabilities;
  const found = pickOperation(caps, operation, "read");
  if (found.wrongKind) return { invalid: `${found.wrongKind.id} is an action of ${caps.title}: use plugin_action.` };
  // A plugin with no main read answers with what it offers rather than with a question.
  if (!found.match && !operation) return { text: catalogText([entry]), data: { plugins: [pluginData(entry)] } };
  if (!found.match) return operationQuestion(entry, operation, found.candidates, "read");
  const op = found.match;
  const chats = await resolveChatArgs(client, op, args, { read: true });
  if (chats.ask) return chats.ask;
  return withChats(await readOperation(client, entry, op, chats.args, offset), chats.named);
}

// One read of a plugin with its arguments settled: its answer, trimmed and paged.
async function readOperation(client, entry, op, args, offset) {
  const caps = entry.capabilities;
  const prepared = prepareArgs(op, args);
  if (prepared.invalid) return { invalid: prepared.invalid };
  const output = await client.invokePluginRpc(entry.id, op.method, prepared.args);
  const verdict = judgeOutcome(op, output);
  const result = projectResult(op, output);
  const marked = op.untrusted ? { untrusted: true } : {};
  const data = { plugin: entry.id, title: caps.title, operation: op.id, ...(op.description ? { about: op.description } : {}), ...marked };
  if (verdict.refused) {
    return {
      text: [`${caps.title} · ${op.title}: could not read it. ${verdict.reason}`, op.untrusted && UNTRUSTED_NOTE].filter(Boolean).join("\n"),
      data: { ...data, refused: true, reason: verdict.reason, result },
    };
  }
  // The plugin's other reads come with the answer as its actions do: the catalog lists them too,
  // but a model that went straight to the plugin never asked for it.
  const reads = otherReads(caps, op.id);
  const page = resultPage(result, PLUGIN_READ_CHARS, op.chronological, offset);
  const onward =
    page.next_offset !== null &&
    `Cut: ${page.total - page.next_offset} more characters; plugin_read with the same plugin, operation and args and offset ${page.next_offset} reads on.`;
  return {
    text: [
      `${caps.title} · ${op.title}`,
      op.description,
      op.untrusted && UNTRUSTED_NOTE,
      offset > 0 && `(from offset ${offset})`,
      page.text,
      onward,
      readsLine(caps, op.id),
      actionsLine(caps),
    ]
      .filter(Boolean)
      .join("\n"),
    data: {
      ...data,
      result,
      ...(offset > 0 || page.next_offset !== null ? { offset, next_offset: page.next_offset } : {}),
      ...(reads.length ? { reads: reads.map(readSummary) } : {}),
      actions: caps.operations.filter((o) => o.kind === "action").map(actionSummary),
    },
  };
}

// The facts about an action's target, read from the plugin with the read the action names, its
// arguments taken from the action's. Any failure (the arguments, the call, the read's own outcome,
// a missing field) means the target cannot be shown, so nothing may run.
async function readTarget(client, entry, op, args) {
  const read = entry.capabilities.operations.find((candidate) => candidate.id === op.target.read);
  const mapped = Object.fromEntries(Object.entries(op.target.args).filter(([, from]) => args[from] !== undefined).map(([to, from]) => [to, args[from]]));
  const prepared = prepareArgs(read, mapped);
  if (prepared.invalid) return { unavailable: prepared.invalid };
  let output;
  try {
    output = await client.invokePluginRpc(entry.id, read.method, prepared.args);
  } catch (error) {
    return { unavailable: truncate(String(error?.message ?? error), 200) };
  }
  const verdict = judgeOutcome(read, output);
  if (verdict.refused) return { unavailable: verdict.reason };
  const shown = targetFacts(op.target, output);
  return shown.missing ? { unavailable: shown.missing } : { facts: shown.facts };
}

export async function pluginAction(target, args = {}) {
  // Confirmations are signed with the plugin's own secret, for the Mac they were issued on.
  return withDaemon(target, (client, place) => pluginActionOn(client, { ...args, secret: place.secret }));
}

// plugin_action over an open connection. A low-risk action runs at once; anything else runs only
// with the confirmation issued for exactly these arguments, after the assistant read its text to the user.
export async function pluginActionOn(client, { plugin, operation, args, confirmation, secret, now = Date.now() } = {}) {
  const picked = await pickDescribed(client, plugin);
  if (picked.ask) return picked.ask;
  const { entry } = picked;
  const caps = entry.capabilities;
  const found = pickOperation(caps, operation, "action");
  if (found.wrongKind) return { invalid: `${found.wrongKind.id} is a read of ${caps.title}: use plugin_read.` };
  if (!found.match) return operationQuestion(entry, operation, found.candidates, "action");
  const op = found.match;
  // Settled before anything is signed: a confirmation is for the chat the name meant then, and a
  // name that means another chat by the yes no longer matches it.
  const chats = await resolveChatArgs(client, op, args, { read: false });
  if (chats.ask) return chats.ask;
  return withChats(await runAction(client, entry, op, chats.args, { confirmation, secret, now, named: chats.named }), chats.named);
}

// One action of a plugin with its arguments settled: asked first when it must be, then run.
async function runAction(client, entry, op, args, { confirmation, secret, now, named = [] }) {
  const caps = entry.capabilities;
  const prepared = prepareArgs(op, args);
  if (prepared.invalid) return { invalid: prepared.invalid };
  const base = { plugin: entry.id, title: caps.title, operation: op.id };
  if (op.confirm === "always") {
    // The target is read on both calls: once to show it, once more right before running, so a
    // target that changed in between is asked about again instead of acted on.
    let facts = null;
    if (op.target) {
      const shown = await readTarget(client, entry, op, prepared.args);
      if (shown.unavailable) {
        const reason = `its target could not be read: ${shown.unavailable}`;
        return { text: `Not done: ${caps.title} · ${op.title}, ${reason}. Nothing happened.`, data: { ...base, outcome: "refused", delivered: false, reason } };
      }
      facts = shown.facts;
    }
    const subject = { plugin: entry.id, operation: op.id, method: op.method, args: prepared.args };
    const verdict = confirmation ? await checkConfirmation(secret, confirmation, subject, now, facts) : "none";
    if (verdict !== "ok") {
      const { token, expiresAt } = await issueConfirmation(secret, subject, now, facts);
      // The user hears the chat's name where they named it; the token is still for its id.
      const shown = { ...prepared.args, ...Object.fromEntries(named.map(({ key, chat }) => [key, chatName(chat)])) };
      const say = confirmationText(caps, op, shown, facts);
      const why = {
        none: "",
        expired: "That confirmation expired. ",
        mismatch: "That confirmation was for something else. ",
        changed: "The target changed since the user confirmed; tell them what it is now. ",
      }[verdict];
      return {
        text: `${why}Not done: this action asks first. Tell the user: "${say}" Only after they say yes, call plugin_action again with the same plugin, operation and args plus this confirmation [confirmation ${token}].`,
        data: {
          ...base,
          outcome: "needs_confirmation",
          delivered: false,
          risk: op.risk,
          confirm_text: say,
          confirmation: token,
          expires_at: expiresAt,
          ...(facts ? { target: facts } : {}),
          ...(verdict === "changed" ? { target_changed: true } : {}),
        },
      };
    }
  }
  const output = await client.invokePluginRpc(entry.id, op.method, prepared.args);
  const verdict = judgeOutcome(op, output);
  const result = projectResult(op, output);
  const marked = op.untrusted ? { untrusted: true } : {};
  if (verdict.refused) {
    return {
      text: [`Not done: ${caps.title} · ${op.title}. ${verdict.reason}. Nothing happened; tell the user why.`, op.untrusted && UNTRUSTED_NOTE].filter(Boolean).join("\n"),
      data: { ...base, outcome: "refused", delivered: false, reason: verdict.reason, result, ...marked },
    };
  }
  return {
    text: [`Done: ${caps.title} · ${op.title}. It ran once; never repeat it for this request.`, op.untrusted && UNTRUSTED_NOTE, resultLines(result, 800)].filter(Boolean).join("\n"),
    data: { ...base, outcome: "done", delivered: true, result, ...marked },
  };
}
