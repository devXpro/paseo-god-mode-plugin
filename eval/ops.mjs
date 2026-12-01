// Fake Paseo operations for the eval stub: the same names, arguments and { text, data } results as
// core/paseo.mjs, computed over the fake world instead of a relay connection. Nothing in here opens
// a socket. The pure helpers come from the version under test (its text.mjs), so the selection
// rules, the subagent view and the wording are that version's own; features a version lacks are
// detected and skipped. Write operations change the world and take their outcome from the
// scenario, so a case can force busy, an error or a timeout.

import { NEW_CHAT_ID } from "./world.mjs";

const WRITE_DEFAULTS = { start_chat: "still_working", send_message: "auto", answer_approval: "ok", answer_questions: "auto", stop_chat: "ok", pin_chat: "ok", rename_chat: "ok", rename_workspace: "ok", set_chat_model: "ok", update_site: "ok", run_slash_command: "auto" };

// Release fixtures relative to the Site version under test: the Mac has the same, a newer one, or
// GitHub has a newer one than the Mac.
const nextMinor = (version) => {
  const [major, minor] = version.split(".").map(Number);
  return `${major}.${minor + 1}.0`;
};
const RELEASES = {
  uptodate: (v) => ({ installed: v, live: { versionNumber: 11 }, latest: { version: v, newer: false }, job: null }),
  available: (v) => ({ installed: nextMinor(v), live: { versionNumber: 11 }, latest: { version: nextMinor(v), newer: false }, job: null }),
  github_newer: (v) => ({ installed: v, live: { versionNumber: 11 }, latest: { version: nextMinor(v), newer: true }, job: null }),
};

// What a live Claude Code 2.1.296 chat listed through Paseo (2026-10-18), trimmed: the commands
// the slash cases ask for, a project's own one, and some God Mode refuses.
const CLAUDE_COMMANDS = [
  { name: "clear", description: "Start a new session with empty context; previous session stays on disk", argumentHint: "[name]", kind: "command" },
  { name: "code-review", description: "Review the current diff, or a PR number/branch/path target, for correctness bugs", argumentHint: "[low|medium|high|xhigh|max] [--fix] [--comment] [<pr#>|<branch>|<path>]", kind: "skill" },
  { name: "compact", description: "Free up context by summarizing the conversation so far", argumentHint: "<optional custom summarization instructions>", kind: "command" },
  { name: "context", description: "Show current context usage", argumentHint: "", kind: "command" },
  { name: "init", description: "Initialize a new CLAUDE.md file with codebase documentation", argumentHint: "", kind: "command" },
  { name: "model", description: "Set the AI model for Claude Code", argumentHint: "<model>", kind: "skill" },
  { name: "release-check", description: "Check the release checklist (project)", argumentHint: "", kind: "skill" },
  { name: "security-review", description: "Complete a security review of the pending changes on the current branch", argumentHint: "", kind: "skill" },
  { name: "usage", description: "Show session cost, plan usage, and what's contributing to your limits", argumentHint: "", kind: "command" },
];

export function createOps({ world, scenario = {}, text, slash = null, models = null, questions = null, PaseoOffline, siteVersion = "0.5.0", record = () => {} }) {
  const { resolve, chatData, chatLine, candidatesText, describePermission, latestFirstWithin, toIso, toolCallData, truncate, snippet, releaseData, describeRelease, chatState } = text;
  // Since 0.6.0: reads pick the one active chat, read_activity and subagent counts exist.
  const modern = typeof text.activityData === "function";
  // Since 0.7.2 send results say whether the message arrived; earlier versions do not.
  const saysDelivered = text.repliedOutcome?.("x")?.data?.delivered === true;
  const flag = (delivered) => (saysDelivered ? { delivered } : {});
  const now = world.now;
  const queues = Object.fromEntries(Object.entries(scenario.outcomes ?? {}).map(([k, v]) => [k, [...v]]));
  const state = { recording: true, created: 0 };
  const release = RELEASES[scenario.release ?? "uptodate"](siteVersion);
  // Since 0.11.0: Paseo's runtime catalog, read by list_models and checked by start_chat.
  const catalog = models ? world.providers.map((p) => models.catalogEntry(p.entry, p.models ? { models: p.models } : {}, { modes: p.modes })) : [];

  const takeOutcome = (tool) => (queues[tool]?.length ? queues[tool].shift() : (scenario.defaults?.[tool] ?? WRITE_DEFAULTS[tool]));
  const fail = (outcome) => {
    if (outcome === "error") throw new Error("relay closed the connection before the daemon answered");
    if (outcome === "unknown") throw new Error("no answer within 45 s");
    if (outcome === "offline") throw new PaseoOffline("connect timed out");
  };
  const log = (op, args, outcome) => state.recording && record({ op, args, outcome });

  // The chat that asks questions joins only the cases that want it (see world.asking).
  if (scenario.asking && !world.chats.includes(world.asking)) world.chats.push(world.asking);
  const active = () => world.chats.filter((c) => !c.archived).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const isRunning = (c) => ["running", "initializing"].includes(c.status);
  const isWaiting = (c) => c.permissions.length > 0 || c.attention === "permission";
  const clarification = (kind, query, message, candidates) => ({ text: message, data: { needs_clarification: { kind, query: String(query ?? ""), candidates } } });
  const runningSubagents = (c) => c.subagents.filter((s) => s.status === "running").length;

  // After 0.11.0: ids of any chat (a start several share asks), names settled among active chats
  // only (a write takes only a whole match).
  const settles = typeof text.settleChat === "function";
  function pickChatSettled(query, read) {
    const raw = String(query ?? "").trim().replace(/^#/, "").toLowerCase();
    if (/^[0-9a-f]{6}[0-9a-f-]*$/.test(raw)) {
      const byId = world.chats.filter((c) => c.id.startsWith(raw));
      if (byId.length === 1) return { chat: byId[0] };
      if (byId.length > 1) return { ask: text.chatQuestion(raw, "id_prefix", byId, { read, now }) };
      if (raw.length === 36) return { ask: text.chatQuestion(raw, "unknown_id", [], { read, now }) };
    }
    const settled = text.settleChat(active(), query, { read });
    if (settled.chat) return settled;
    return { ask: text.chatQuestion(query, settled.ask, settled.ask === "no_match" ? settled.chats.slice(0, 3) : settled.chats, { read, now }) };
  }

  function pickChat(query, { read = false } = {}) {
    if (settles) return pickChatSettled(query, read);
    const found = resolve(active(), query, { text: (c) => `${c.title} ${c.project}` });
    if (found.match) return { chat: found.match };
    const raw = String(query ?? "").trim().replace(/^#/, "");
    const full = world.chats.find((c) => c.id === raw);
    if (full) return { chat: full };
    const pick = read && modern ? text.pickActive(found.top ?? found.candidates) : null;
    if (pick) return { chat: pick, note: `"${query}" matches ${(found.top ?? found.candidates).length} chats; this is the only active one.` };
    const lines = found.candidates.map((c) => chatLine(c, now));
    return { ask: clarification("chat", query, candidatesText("chat", query, lines), found.candidates.map((c) => chatData(c, now))) };
  }
  const withNote = (result, note) => (note ? { text: `${note}\n${result.text}`, data: { ...result.data, note } } : result);

  function pickProject(query) {
    const found = resolve(world.projects, query, { id: () => "", text: (p) => p.name });
    if (found.match) return { project: found.match };
    if (found.candidates.length === 0) {
      const names = world.projects.map((p) => p.name);
      return { ask: clarification("project", query, `No project matches "${query}". Projects: ${names.join(", ")}.`, names) };
    }
    const names = found.candidates.map((p) => p.name);
    return { ask: clarification("project", query, candidatesText("project", query, names), names) };
  }

  const section = (title, chats) => (chats.length ? [`${title}:`, ...chats.slice(0, 8).map((c) => chatLine(c, now))] : []);

  async function overview(_url, { hours = 12 } = {}) {
    log("overview", { hours });
    const chats = active().map((c) => ({ ...c }));
    const since = now - hours * 3_600_000;
    const waiting = chats.filter(isWaiting);
    const busy = chats.filter((c) => !isWaiting(c) && isRunning(c));
    const recent = chats.filter((c) => !isWaiting(c) && !isRunning(c) && c.attention && Date.parse(c.updatedAt) >= since);
    if (modern) for (const c of [...busy.slice(0, 8), ...recent.slice(0, 8)]) c.subagentsRunning = runningSubagents(c);
    const running = [...busy, ...recent.filter((c) => c.subagentsRunning > 0)];
    const replies = recent.filter((c) => !(c.subagentsRunning > 0));
    const perProject = world.projects.map((p) => ({ name: p.name, chats: chats.filter((c) => c.project === p.name).length }));
    const summary =
      waiting.length + running.length + replies.length === 0
        ? "Nothing needs the user right now and no chat is running."
        : `${waiting.length} waiting for the user, ${running.length} running, ${replies.length} with a new reply or error.`;
    return {
      text: [
        summary,
        ...section("Waiting for the user", waiting),
        ...section("Running", running),
        ...section(`New replies and errors, last ${hours} h`, replies),
        `Projects (chats): ${perProject.map((p) => `${p.name} (${p.chats})`).join(", ")}`,
      ].join("\n"),
      data: {
        summary,
        hours,
        waiting: waiting.map((c) => chatData(c, now)),
        running: running.map((c) => chatData(c, now)),
        new: replies.map((c) => chatData(c, now)),
        projects: perProject,
      },
    };
  }

  const FILTERS = { running: isRunning, waiting: isWaiting, new: (c) => c.attention === "finished" || c.attention === "error", all: () => true };
  const norm = (s) => String(s ?? "").toLowerCase().replaceAll("ё", "е").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

  async function listChats(_url, { project, status = "all", query, includeArchived = false, limit = 10 } = {}) {
    log("listChats", { project, status, query, includeArchived, limit });
    let scope = "all projects";
    let projectName = null;
    if (project) {
      const picked = pickProject(project);
      if (picked.ask) return picked.ask;
      projectName = picked.project.name;
      scope = projectName;
    }
    let chats = active();
    if (query) {
      const q = norm(query);
      const words = q.split(" ").filter(Boolean);
      chats = chats.filter((c) => {
        const hay = norm(`${c.title} ${c.workspace ?? ""} ${c.project}`);
        return hay.includes(q) || words.every((w) => hay.includes(w));
      });
      if (chats.length === 0) {
        const found = resolve(active(), query, { text: (c) => `${c.title} ${c.workspace ?? ""}` });
        chats = found.match ? [found.match] : found.candidates;
      }
    }
    if (projectName) chats = chats.filter((c) => c.project === projectName);
    chats = chats.filter(FILTERS[status] ?? FILTERS.all);
    const shown = chats.slice(0, limit);
    const data = { scope, query: query ?? null, include_archived: includeArchived, total: chats.length, chats: shown.map((c) => chatData(c, now)) };
    if (chats.length === 0) return { text: `No ${status === "all" ? "" : `${status} `}chats in ${scope}${query ? ` matching "${query}"` : ""}.`, data };
    return { text: `${chats.length} chat(s) in ${scope}:\n${shown.map((c) => chatLine(c, now)).join("\n")}`, data };
  }

  // Since 0.13.0: the pinned rows, answered by the version's own pinnedResult.
  async function listPinnedChats(_url, { project, query } = {}) {
    log("listPinnedChats", { project, query });
    let scope = "all projects";
    if (project) {
      const picked = pickProject(project);
      if (picked.ask) return picked.ask;
      scope = picked.project.name;
    }
    const rows = world.pins
      .filter((p) => p.pinnedAt && (!project || p.project === scope))
      .sort((a, b) => String(b.pinnedAt).localeCompare(String(a.pinnedAt)))
      .map((p) => ({ ...p, chats: active().filter((c) => p.chatIds.includes(c.id)) }));
    return text.pinnedResult(rows, { scope, query, now });
  }

  // Once pin_chat exists: pins and unpins a chat's row, answered by the version's own pinResult and
  // pinRowFor. A chat in none of world.pins has a row of its own, made once; an unpinned row stays in
  // world.pins with no pinnedAt.
  const ownRows = new Map();
  const rowOf = (c) => {
    const pinned = world.pins.find((p) => p.chatIds.includes(c.id));
    if (pinned) return pinned;
    if (!ownRows.has(c.id)) {
      ownRows.set(c.id, { id: `wks_${c.id.replaceAll("-", "").slice(0, 16)}`, name: c.workspace ?? c.title, project: c.project, branch: null, pinnedAt: null, status: "done", chatIds: [c.id] });
    }
    return ownRows.get(c.id);
  };
  const shown = (row) => ({ ...row, chats: active().filter((c) => row.chatIds.includes(c.id)) });
  // Every row of the sidebar: the pinned ones and the rows of the chats that are in none.
  const sidebarRows = () => [...new Set([...world.pins, ...active().map(rowOf)])];
  async function pinChat(_url, { chat, workspaceId, action } = {}) {
    const outcome = takeOutcome("pin_chat");
    log("pinChat", { chat, workspaceId, action }, outcome);
    const rows = sidebarRows();
    let target = null;
    let row;
    if (workspaceId) {
      row = rows.find((r) => r.id === workspaceId);
      if (!row) return text.rowQuestion(workspaceId);
    } else {
      const picked = pickChat(chat);
      if (picked.ask) {
        const found = text.pinRowFor(rows.map(shown), active(), chat, picked.ask.data.needs_clarification?.reason);
        row = found ? rows.find((r) => r.id === found.id) : null;
        if (!row) return picked.ask;
      } else {
        target = picked.chat;
        if (target.archived) return text.pinResult({ action, outcome: "archived", chat: target, now });
        row = rowOf(target);
      }
    }
    const pin = action === "pin";
    if (pin === Boolean(row.pinnedAt)) return text.pinResult({ action, outcome: pin ? "already_pinned" : "not_pinned", row: shown(row), chat: target, now });
    fail(outcome);
    row.pinnedAt = pin ? new Date(now).toISOString() : null;
    if (!world.pins.includes(row)) world.pins.push(row);
    return text.pinResult({ action, outcome: pin ? "pinned" : "unpinned", row: shown(row), chat: target, now });
  }

  // Once rename_chat exists: renames a chat or a row, resolved and answered by the version's own code.
  async function renameChat(_url, { chat, name } = {}) {
    const args = { chat, name };
    const picked = pickChat(chat);
    if (picked.ask) {
      log("renameChat", args, "needs_clarification");
      return picked.ask;
    }
    const target = picked.chat;
    const before = { ...target };
    const done = (outcome, fields = {}) => {
      log("renameChat", args, outcome);
      return text.chatRenameResult({ outcome, chat: before, name, ...fields });
    };
    if (target.archived) return done("archived");
    if (target.title === name) return done("unchanged");
    fail(takeOutcome("rename_chat"));
    target.title = name;
    return done("renamed", { shown: name });
  }

  async function renameWorkspace(_url, { workspace, name } = {}) {
    const args = { workspace, name };
    const rows = sidebarRows();
    const raw = String(workspace).trim();
    const byId = rows.find((r) => r.id === raw);
    const settled = byId ? { row: shown(byId) } : text.settleRow(rows.map(shown), raw);
    if (!settled.row) {
      log("renameWorkspace", args, "needs_clarification");
      return text.rowsQuestion(raw, settled.ask, settled.rows, { now, tool: "rename_workspace" });
    }
    const row = rows.find((r) => r.id === settled.row.id);
    const before = shown(row);
    const done = (outcome, fields = {}) => {
      log("renameWorkspace", args, outcome);
      return text.workspaceRenameResult({ outcome, row: before, name, now, ...fields });
    };
    if (row.name === name) return done("unchanged", { after: before });
    fail(takeOutcome("rename_workspace"));
    row.name = name;
    return done("renamed", { after: shown(row) });
  }

  function turnsOf(c, from, count) {
    const total = c.turns.length;
    const wanted = [];
    for (let turn = from + count - 1; turn >= from; turn -= 1) {
      const i = total - turn;
      if (i >= 0 && i < total) wanted.push({ turn, position: i + 1, ...c.turns[i] });
    }
    return { total, turns: wanted };
  }

  // The world's subagents as Paseo's descriptors, with the steps and results read from their
  // timelines already filled in.
  function activityOf(c, listing = {}) {
    const turn = c.turns.at(-1);
    const subagents = c.subagents.map((s) => ({
      id: s.id,
      title: s.title,
      description: s.task,
      status: s.status,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
      provider: "claude",
      // Paseo's subtitle: the title, then the model and the effort once it knows them, then the tokens.
      subtitle: [s.title, s.model, s.effort, `${s.tokens} tokens`].filter(Boolean).join(" · "),
      step: s.current,
      result: s.result,
    }));
    const lastCall = turn?.calls?.filter((call) => call.status === "running").at(-1) ?? turn?.calls?.at(-1);
    return text.activityData({ chat: c, subagents, turnStartedAt: turn?.at ?? null, parentStep: isRunning(c) ? text.describeStep(lastCall) : null, now, ...listing });
  }

  async function readActivity(_url, { chat, maxChars, offset } = {}) {
    log("readActivity", { chat, maxChars, ...(offset === undefined ? {} : { offset }) });
    if (chat) {
      const picked = pickChat(chat, { read: true });
      if (picked.ask) return picked.ask;
      // As core/paseo.mjs: a named chat lists every subagent, of every turn, 15 per answer.
      const a = activityOf(picked.chat, { allTurns: true, offset: offset ?? 0, limit: 15 });
      return withNote({ text: text.activityText(a), data: { summary: a.working ? "working" : "not working", chats: [a] } }, picked.note);
    }
    const working = active().filter((c) => isRunning(c) || runningSubagents(c) > 0).map(activityOf);
    if (working.length === 0) return { text: "No agent or subagent is working right now.", data: { summary: "Nothing is working right now.", chats: [] } };
    const summary = `${working.length} chat(s) working, ${working.reduce((n, a) => n + a.subagents_running, 0)} subagent(s) running.`;
    return { text: [summary, ...working.map(text.activityText)].join("\n"), data: { summary, chats: working } };
  }

  async function readChat(_url, { chat, view = "text", turn = 1, turns = 1, query, maxChars } = {}) {
    log("readChat", { chat, view, turn, turns, query, maxChars });
    const picked = pickChat(chat, { read: true });
    if (picked.ask) return picked.ask;
    const c = picked.chat;
    const header = chatLine(c, now);
    // Views that only 0.5.0 had.
    if (view === "turns") {
      const latest = [...c.turns].reverse().map((t, i) => ({ turn: i + 1, position: c.turns.length - i, started_at: toIso(t.at), preview: truncate(t.user, 120) }));
      return { text: [header, ...latest.map((t) => `${t.turn}. ${t.preview}`)].join("\n"), data: { chat: chatData(c, now), total_turns: c.turns.length, turns: latest } };
    }
    if (view === "search") {
      const matches = searchIn(c, query ?? "", 8);
      return { text: [header, ...matches.map((m) => `turn ${m.turn} (${m.role}): ${m.snippet}`)].join("\n"), data: { chat: chatData(c, now), query: query ?? "", total_matches: matches.length, matches } };
    }
    const count = Math.min(Math.max(Math.trunc(turns) || 1, 1), 10);
    const loaded = turnsOf(c, Math.max(1, Math.trunc(turn) || 1), count);
    if (loaded.turns.length === 0) return withNote({ text: `${header}\nThe chat has ${loaded.total} turn(s).`, data: { chat: chatData(c, now), total_turns: loaded.total, turns: [] } }, picked.note);
    const max = maxChars ?? (count === 1 ? 1500 : 800 * count);
    const perTurn = Math.floor(max / loaded.turns.length);
    if (view === "commands") {
      const out = loaded.turns.map((t) => ({ turn: t.turn, position: t.position, started_at: toIso(t.at), total_tool_calls: t.calls.length, tool_calls: t.calls.slice(-8).map((call) => toolCallData(call, 200)) }));
      return withNote(
        { text: [header, ...out.map((t) => `Turn ${t.turn} of ${loaded.total}: ${t.tool_calls.map((x) => x.text).join("; ") || "no commands"}`)].join("\n"), data: { chat: chatData(c, now), total_turns: loaded.total, turns: out } },
        picked.note,
      );
    }
    const out = loaded.turns.map((t) => {
      const { agent, images } = shapeAgent(t);
      return {
        turn: t.turn,
        position: t.position,
        started_at: toIso(t.at),
        ended_at: toIso(t.end),
        user_text: truncate(t.user, count === 1 ? 300 : 200),
        agent_text: latestFirstWithin(agent, perTurn).replace(/^\(\d+ earlier message\(s\) omitted\)\n\n/, ""),
        ...(messageIds ? { user_message_id: text.messageRef("user", t.position * 100), agent_message_id: agentIdOf(t.position, agent.filter((m) => m.trim()).length) } : {}),
        omitted_messages: 0,
        errors: [],
        ...(images.length ? { images: images.map((i) => text.imageRef(i, c.cwd)) } : {}),
      };
    });
    return withNote(
      {
        text: [
          header,
          ...out.flatMap((t) => [
            `Turn ${t.turn} of ${loaded.total}. User asked: ${t.user_text}`,
            t.agent_text ? `Agent replied: ${t.agent_text}` : "Agent has not replied in this turn yet.",
            ...(t.images ? [text.imageHint(t.turn, t.images.length)] : []),
          ]),
        ].join("\n"),
        data: { chat: chatData(c, now), total_turns: loaded.total, turns: out },
      },
      picked.note,
    );
  }

  // Message ids in read_chat and search_messages answers, for versions that have read_message: a
  // turn's position times 100, plus the agent message's number from the turn's start (0 for the
  // user's); null when the turn has no agent message.
  const messageIds = typeof text.messageWindow === "function";
  const agentIdOf = (position, n) => (n > 0 ? text.messageRef("agent", position * 100 + n) : null);

  // read_message over the fake world, by turn, role and agent message number, windowed by the
  // version under test's own helpers. A message id is the turn's position times 100, plus the agent
  // message's number from the turn's start; the world holds no more than that. Versions without the
  // tool lack messageWindow, and the op is left out.
  async function readMessage(_url, { chat, role = "agent", turn = 1, message = 1, id, mode = "full", size, offset = 0 } = {}) {
    log("readMessage", { chat, role, turn, message, id, mode, size, offset });
    const picked = pickChat(chat, { read: true });
    if (picked.ask) return picked.ask;
    const c = picked.chat;
    const ref = id ? text.parseMessageRef(id) : null;
    const loaded = turnsOf(c, ref ? c.turns.length - Math.floor(ref.seq / 100) + 1 : Math.max(1, Math.trunc(turn) || 1), 1);
    const t = loaded.turns[0];
    const kind = ref ? ref.role : role === "user" ? "user" : "agent";
    const messages = t ? shapeAgent(t).agent.filter((m) => m.trim()) : [];
    const number = ref ? messages.length - ((ref.seq % 100) - 1) : Math.max(1, Math.trunc(message) || 1);
    const whole = kind === "user" ? t?.user : messages[messages.length - number];
    if (whole === undefined) {
      const missing = t ? `Turn ${t.turn} has no such message.` : `The chat has ${loaded.total} turn(s); turn ${turn} does not exist.`;
      return withNote({ text: `${chatLine(c, now)}\n${missing}`, data: { chat: chatData(c, now), total_turns: loaded.total, missing } }, picked.note);
    }
    const how = ["head", "tail", "full"].includes(mode) ? mode : "full";
    const width = Math.min(Math.max(1, Math.trunc(size) || (how === "full" ? text.MESSAGE_PAGE : text.MESSAGE_PIECE)), text.MESSAGE_PAGE);
    const window = text.messageWindow(whole, { mode: how, size: width, offset });
    const found = {
      total: loaded.total,
      turn: t.turn,
      position: t.position,
      role: kind,
      id: text.messageRef(kind, t.position * 100 + (kind === "user" ? 0 : messages.length - number + 1)),
      at: t.at,
      text: whole,
      ...(kind === "agent" ? { number, count: messages.length } : {}),
    };
    return withNote(
      {
        text: text.messageText({ chatLine: chatLine(c, now), found, mode: how, window, size: width, asked: offset }),
        data: text.messageData({ chat: chatData(c, now), found, mode: how, size: width, window, cwd: c.cwd }),
      },
      picked.note,
    );
  }

  // Since 0.7: a turn's images read as [image N], numbered through the turn; before, as the
  // markdown the daemon records.
  const placeholders = typeof text.withImagePlaceholders === "function";
  function shapeAgent(t) {
    if (!placeholders) return { agent: t.agent, images: [] };
    const images = [];
    const agent = t.agent.map((message) => {
      const shaped = text.withImagePlaceholders(message, images.length + 1);
      images.push(...shaped.images);
      return shaped.text;
    });
    return { agent, images };
  }

  // A chat's images, newest first, each with its turn (1 = latest) and its N in that turn.
  const imagesOf = (c) =>
    c.turns
      .flatMap((t, i) => shapeAgent(t).images.map((image) => ({ ...image, turn: c.turns.length - i })))
      .reverse();

  // show_images over the fake world; the bytes are a 1x1 PNG. Versions before 0.7 lack the tool.
  const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  async function showImages(_url, { chat, turn, image, count } = {}) {
    log("showImages", { chat, turn, image, count });
    let c;
    let note;
    if (chat) {
      const picked = pickChat(chat, { read: true });
      if (picked.ask) return picked.ask;
      c = picked.chat;
      note = picked.note;
    } else {
      c = active().find((x) => imagesOf(x).length > 0);
      if (!c) return { text: "No images in the latest turns of the 8 most recent chats.", data: { total_images: 0, images: [], skipped: [] } };
    }
    const from = turn || image ? Math.max(1, Math.trunc(turn) || 1) : null;
    const all = imagesOf(c).filter((i) => !from || i.turn === from);
    const limit = Math.min(Math.max(Math.trunc(count) || (from ? 4 : 1), 1), 4);
    const chosen = image ? all.filter((i) => i.n === image) : all.slice(0, limit);
    const shown = chosen.map((i) => ({ ...i, name: text.imageName(i), mime: "image/png", bytes: 70 }));
    const reply = text.imagesText({ chat: c, turn: from, found: all.length, shown, skipped: [] });
    return {
      text: note ? `${note}\n${reply}` : reply,
      data: {
        chat: chatData(c, now),
        ...(note ? { note } : {}),
        total_images: all.length,
        images: shown.map((i) => ({ n: i.n, turn: i.turn, name: i.name, mime: i.mime, bytes: i.bytes })),
        skipped: [],
      },
      ...(shown.length
        ? { meta: { "god-mode/images": { chat: { title: c.title, project: c.project }, images: shown.map((i) => ({ n: i.n, turn: i.turn, name: i.name, mime: i.mime, data: PIXEL })) } } }
        : {}),
    };
  }

  function searchIn(c, query, perChat, offset = 0) {
    const q = norm(query);
    const words = q.split(" ").filter((w) => w.length >= 4);
    const hit = (s) => {
      const hay = norm(s);
      return (q && hay.includes(q)) || words.some((w) => hay.split(" ").some((h) => h.startsWith(w.slice(0, Math.max(4, w.length - 2)))));
    };
    const matches = [];
    c.turns.forEach((t, i) => {
      const turnNo = c.turns.length - i;
      const id = (role, n) => (messageIds ? { message_id: role === "user" ? text.messageRef("user", (i + 1) * 100) : agentIdOf(i + 1, n) } : {});
      if (hit(t.user)) matches.push({ turn: turnNo, role: "user", at: toIso(t.at), snippet: snippet(t.user, query), ...id("user") });
      t.agent.filter((m) => m.trim()).forEach((m, k) => {
        if (hit(m)) matches.push({ turn: turnNo, role: "assistant", at: toIso(t.end ?? t.at), snippet: snippet(m, query), ...id("assistant", k + 1) });
      });
    });
    // Newest first since read_message; before, in the order the chat ran.
    return (messageIds ? matches.reverse() : matches).slice(offset, offset + perChat);
  }

  async function searchMessages(_url, { query, project, chat, includeArchived = false, scan, limit = 10, offset = 0 } = {}) {
    log("searchMessages", { query, project, chat, includeArchived, scan, limit, ...(offset ? { offset } : {}) });
    let candidates;
    if (chat) {
      const picked = pickChat(chat, { read: settles });
      if (picked.ask) return picked.ask;
      candidates = [picked.chat];
    } else {
      candidates = active();
      if (project) {
        const picked = pickProject(project);
        if (picked.ask) return picked.ask;
        candidates = candidates.filter((c) => c.project === picked.project.name);
      }
    }
    const hits = candidates.map((c) => ({ chat: c, matches: searchIn(c, query, chat ? 8 : 2, chat ? offset : 0) })).filter((h) => h.matches.length);
    const matches = hits.flatMap((h) => h.matches.map((m) => ({ chat: h.chat, ...m }))).slice(0, limit);
    const data = {
      query,
      searched_chats: candidates.length,
      matched_chats: hits.length,
      total_matches: matches.length,
      matches: matches.map(({ chat: c, ...m }) => ({ chat: { id: c.id, short_id: c.id.slice(0, 7), title: c.title, project: c.project, updated_at: toIso(c.updatedAt), archived: c.archived }, ...m })),
    };
    if (matches.length === 0) return { text: `No messages matching "${query}" in the ${candidates.length} most recent chat(s) searched.`, data };
    return { text: [`"${query}" found in ${hits.length} chat(s):`, ...matches.map((m) => `${m.chat.title} (${m.chat.project}), turn ${m.turn} (${m.role}): ${m.snippet}`)].join("\n"), data };
  }

  function outcomeOf(outcome) {
    if (outcome === "replied") return { text: "Agent replied: Принял, делаю.", data: { outcome: "replied", ...flag(true), reply: "Принял, делаю." } };
    if (outcome === "not_waiting") return { text: "Not waiting for the reply; offer to check later.", data: { outcome: "not_waiting", ...flag(true) } };
    return { text: "Agent is still working. Tell the user and offer to check later; do not poll.", data: { outcome: "still_working", ...flag(true) } };
  }

  async function listModels(_url, { provider } = {}) {
    let shown = catalog;
    if (provider) {
      const picked = models.pickProvider(catalog, provider);
      if (picked.ask) {
        log("listModels", { provider }, "needs_clarification");
        return picked.ask;
      }
      shown = [picked.provider];
    }
    log("listModels", { provider }, "ok");
    return { text: models.modelsText(shown), data: { providers: models.modelsData(shown) } };
  }

  async function startChat(_url, { project, workspace, prompt, provider, model, thinking, mode, defaults, waitSeconds } = {}) {
    const args = { project, workspace, prompt, provider, model, thinking, mode, waitSeconds };
    // Since the workspace argument: an existing row of the sidebar, by its id or a name, in place of a project.
    let place;
    if (workspace && typeof text.settleRow === "function") {
      let rows = sidebarRows();
      if (project) {
        const named = pickProject(project);
        if (named.ask) {
          log("startChat", args, "needs_clarification");
          return named.ask;
        }
        rows = rows.filter((r) => r.project === named.project.name);
      }
      const raw = String(workspace).trim();
      const byId = rows.find((r) => r.id === raw);
      const settled = byId ? { row: shown(byId) } : text.settleRow(rows.map(shown), raw);
      if (!settled.row) {
        log("startChat", args, "needs_clarification");
        return text.rowsQuestion(raw, settled.ask, settled.rows, { now });
      }
      place = { name: settled.row.project, workspaceId: settled.row.id, workspace: settled.row.name };
    } else {
      const picked = pickProject(project);
      if (picked.ask) {
        log("startChat", args, "needs_clarification");
        return picked.ask;
      }
      place = { name: picked.project.name };
    }
    let runtime = null;
    if (models) {
      const chosen = models.chooseStart(catalog, { provider, model, thinking, mode }, defaults);
      if (chosen.ask) {
        log("startChat", args, "needs_clarification");
        return chosen.ask;
      }
      const { choice } = chosen;
      runtime = models.runtimeOf(choice, { provider: choice.provider.id, model: choice.model?.id ?? null, thinkingOptionId: choice.thinking ?? null, currentModeId: choice.mode ?? null });
    }
    let outcome = takeOutcome("start_chat");
    if (outcome === "still_working" && waitSeconds === 0) outcome = "not_waiting";
    log("startChat", args, outcome);
    fail(outcome);
    state.created += 1;
    const id = state.created === 1 ? NEW_CHAT_ID : `${NEW_CHAT_ID.slice(0, 35)}${state.created}`;
    const result = outcomeOf(outcome);
    const workspaceId = place.workspaceId ?? `wks_${id.replaceAll("-", "").slice(0, 16)}`;
    world.chats.push({
      id,
      title: truncate(prompt, 60),
      project: place.name,
      workspace: place.workspace ?? null,
      workspaceId,
      provider: runtime?.data.provider ?? "claude",
      model: runtime?.data.model ?? "claude-opus-5-5",
      thinking: runtime?.data.thinking ?? null,
      status: result.data.outcome === "still_working" ? "running" : "idle",
      attention: result.data.outcome === "replied" ? "finished" : null,
      permissions: [],
      archived: false,
      subagents: [],
      updatedAt: new Date(now).toISOString(),
      createdAt: new Date(now).toISOString(),
      turns: [{ at: new Date(now).toISOString(), end: null, user: prompt, agent: result.data.reply ? [result.data.reply] : [], calls: [] }],
    });
    // A chat that joins a row of the sidebar is one of its chats from then on.
    if (place.workspaceId) {
      const row = sidebarRows().find((r) => r.id === place.workspaceId);
      row.chatIds.push(id);
      ownRows.set(id, row);
    }
    const on = runtime ? ` (${runtime.text})` : "";
    const where = place.workspaceId ? `${place.name}, in its workspace "${truncate(place.workspace, 70)}"` : place.name;
    const joined = typeof text.settleRow === "function" ? { workspace_id: workspaceId, new_workspace: !place.workspaceId } : {};
    return { text: `Started a new chat in ${where}${on}; the task arrived.\n${result.text}`, data: { chat_id: id, short_id: id.slice(0, 7), project: place.name, ...joined, ...runtime?.data, ...result.data } };
  }

  // Since set_chat_model: a chat's model and thinking level changed in place, chosen and worded by the
  // version's own chooseChange and changeResult over the fake catalog.
  async function setChatModel(_url, { chat, model, thinking } = {}) {
    const args = { chat, model, thinking };
    const picked = pickChat(chat);
    if (picked.ask) {
      log("setChatModel", args, "needs_clarification");
      return picked.ask;
    }
    const target = picked.chat;
    const before = { model: target.model ?? null, thinking: target.thinking ?? null };
    const provider = catalog.find((p) => p.id === (target.provider ?? "claude"));
    const done = (kind, fields = {}) => {
      log("setChatModel", args, kind);
      return models.changeResult({ outcome: kind, chat: target, provider, before, ...fields });
    };
    if (target.archived) return done("archived");
    const chosen = models.chooseChange(catalog, { provider: provider.id, ...before }, { model, thinking });
    if (chosen.ask) {
      log("setChatModel", args, "needs_clarification");
      return chosen.ask;
    }
    if (chosen.other) return done("other_runtime", { other: chosen.other });
    const { change } = chosen;
    if (!change.model && change.thinking === undefined) return done("unchanged");
    fail(takeOutcome("set_chat_model"));
    const busy = isRunning(target) || isWaiting(target);
    if (change.model) target.model = change.model.id;
    if (change.thinking !== undefined) target.thinking = change.thinking;
    return done("changed", {
      after: { model: target.model ?? null, thinking: target.thinking ?? null },
      change,
      busy,
      notice: busy && change.thinking !== undefined ? "Thinking level applies next turn" : null,
    });
  }

  async function sendMessage(_url, { chat, text: message, ifBusy, waitSeconds } = {}) {
    const args = { chat, text: message, ifBusy, waitSeconds };
    const picked = pickChat(chat);
    if (picked.ask) {
      log("sendMessage", args, "needs_clarification");
      return picked.ask;
    }
    const target = picked.chat;
    const ids = { chat_id: target.id, short_id: target.id.slice(0, 7), project: target.project };
    if (isRunning(target) && !ifBusy) {
      log("sendMessage", args, "busy");
      return {
        text: `Not sent: ${truncate(target.title, 70)} is busy. Ask the user whether to add this to its current work or interrupt it, then call again with if_busy.`,
        data: { ...ids, outcome: "busy", ...flag(false) },
      };
    }
    let outcome = takeOutcome("send_message");
    if (outcome === "auto") outcome = waitSeconds === 0 ? "not_waiting" : "still_working";
    log("sendMessage", args, outcome);
    fail(outcome);
    const result = outcomeOf(outcome);
    target.turns.push({ at: new Date(now).toISOString(), end: null, user: message, agent: result.data.reply ? [result.data.reply] : [], calls: [] });
    target.status = result.data.outcome === "still_working" ? "running" : "idle";
    target.attention = result.data.outcome === "replied" ? "finished" : null;
    target.updatedAt = new Date(now).toISOString();
    return { text: `Sent to ${truncate(target.title, 70)}; it arrived.\n${result.text}`, data: { chat_id: target.id, short_id: target.id.slice(0, 7), project: target.project, ...result.data } };
  }

  // In versions that bind approvals, answer_approval answers only the request named by its id, and allow takes that
  // request's confirmation (read_approval gives both); earlier versions take the first request.
  const boundApprovals = typeof questions?.approvalContent === "function";
  const evalConfirmation = (target, permission) => `eval.${target.id}.${permission.id}`;

  async function answerApproval(_url, { chat, decision, request, confirmation } = {}) {
    const outcome = takeOutcome("answer_approval");
    log("answerApproval", { chat, decision, request, confirmation }, outcome);
    const picked = pickChat(chat);
    if (picked.ask) return picked.ask;
    const target = picked.chat;
    if (target.permissions.length === 0) {
      const named = boundApprovals && typeof request === "string" && request.trim() !== "";
      return {
        text: `${chatLine(target, now)}\nNothing is waiting for approval here, so nothing was allowed or denied. If the agent asked the user a question in its text, answer it with send_message.`,
        data: { chat_id: target.id, done: false, what: null, ...(named ? { outcome: "request_changed", requests: [] } : {}) },
      };
    }
    let permission = target.permissions[0];
    const behavior = decision === "allow" ? "allow" : "deny";
    if (boundApprovals) {
      const id = typeof request === "string" ? request.trim() : "";
      permission = target.permissions.find((p) => p.id === id);
      if (!permission) {
        const requests = target.permissions.map((p, i) => {
          const data = questions.requestData(p, i + 1);
          return data.answer_with === "answer_approval" ? { ...data, confirmation: evalConfirmation(target, p) } : data;
        });
        return {
          text: [`${chatLine(target, now)}\nNothing was ${behavior === "allow" ? "allowed" : "denied"}: ${id ? `${truncate(target.title, 70)} no longer waits on that request; it was answered, withdrawn or replaced.` : "answer_approval answers only the request the user heard, named by its id."}`, `The user has not answered what it waits on now. Tell them, each request with all it runs, and answer one only when they answer that one: then call answer_approval again with its id${behavior === "allow" ? " and confirmation" : ""} from requests.`, ...requests.map((r) => (r.answer_with === "answer_questions" ? `- ${r.what} (it asks questions: answer_questions)` : r.answer_with === "paseo" ? `- ${r.what} (${r.why ?? "the user answers it in Paseo"})` : `- ${r.what}. All it runs:\n${r.content}`))].join("\n"),
          data: { chat_id: target.id, done: false, outcome: id ? "request_changed" : "needs_request", decision: behavior, what: null, requests },
        };
      }
    }
    // Since 0.15.0 a question request takes answers, not allow.
    if (questions && permission.kind === "question" && behavior === "allow") return questions.questionsNeedAnswers(target, permission, now);
    if (boundApprovals && behavior === "allow" && confirmation !== evalConfirmation(target, permission)) {
      const content = questions.approvalContent(permission);
      return {
        text: `Nothing was allowed yet: ${describePermission(permission)}. Tell the user all it runs; only after their yes, call answer_approval again with this request's id and confirmation. All it runs:\n${content}`,
        data: { chat_id: target.id, done: false, outcome: "needs_confirmation", kind: permission.kind, decision: behavior, request: permission.id, what: describePermission(permission), content, confirmation: evalConfirmation(target, permission) },
      };
    }
    fail(outcome);
    const what = describePermission(permission);
    target.permissions = target.permissions.filter((p) => p !== permission);
    target.attention = null;
    target.status = behavior === "allow" ? "running" : "idle";
    return { text: `${behavior === "allow" ? "Allowed" : "Denied"}: ${what} in ${truncate(target.title, 70)}.`, data: { chat_id: target.id, done: true, decision: behavior, what } };
  }

  // Since 0.15.0: the questions a chat asks, read and answered by the version's own questions.mjs.
  async function readApproval(_url, { chat } = {}) {
    log("readApproval", { chat });
    const picked = pickChat(chat, { read: true });
    if (picked.ask) return picked.ask;
    let result = questions.approvalResult(picked.chat, now);
    if (boundApprovals) {
      // As the server does: the requests carry their confirmations, and the text shows them in brackets.
      const requests = result.data.requests.map((r, i) => (r.answer_with === "answer_approval" ? { ...r, confirmation: evalConfirmation(picked.chat, picked.chat.permissions[i]) } : r));
      result = questions.approvalResult(picked.chat, now, requests);
    }
    return withNote(result, picked.note);
  }

  async function answerQuestions(_url, { chat, request, answers, waitSeconds } = {}) {
    const outcome = takeOutcome("answer_questions");
    log("answerQuestions", { chat, request, answers, waitSeconds }, outcome);
    const picked = pickChat(chat);
    if (picked.ask) return picked.ask;
    const target = picked.chat;
    const prepared = questions.prepareAnswers(target, request, answers);
    if (prepared.refused) return prepared.refused;
    fail(outcome);
    target.permissions = target.permissions.filter((p) => p !== prepared.permission);
    target.attention = null;
    target.updatedAt = new Date(now).toISOString();
    const said = prepared.filled.answered.map((a) => a.answer).join("; ");
    const reply = waitSeconds === 0 ? null : `Принял: ${said}. Продолжаю.`;
    const after = reply === null ? { text: "Not waiting for the reply; offer to check later.", data: { outcome: "not_waiting", delivered: true } } : { text: `Agent replied: ${reply}`, data: { outcome: "replied", delivered: true, reply } };
    if (reply) target.turns.at(-1)?.agent.push(reply);
    return questions.answeredResult(target, request, prepared.filled, after);
  }

  async function stopChat(_url, { chat } = {}) {
    const outcome = takeOutcome("stop_chat");
    log("stopChat", { chat }, outcome);
    const picked = pickChat(chat);
    if (picked.ask) return picked.ask;
    const target = picked.chat;
    if (!isRunning(target)) return { text: `${chatLine(target, now)}\nIt is not running; nothing was stopped.`, data: { chat_id: target.id, done: false } };
    fail(outcome);
    const before = chatState(target);
    target.status = "idle";
    return { text: `Stopped ${truncate(target.title, 70)}. State before: ${before}.`, data: { chat_id: target.id, done: true } };
  }

  async function releaseStatus(_url, { siteVersion: version = siteVersion, build = null } = {}) {
    log("releaseStatus", {});
    const data = releaseData(release, version, build);
    return { text: describeRelease(data, now), data };
  }

  async function releaseStart(_url, { action } = {}) {
    const outcome = takeOutcome("update_site");
    log("releaseStart", { action }, outcome);
    fail(outcome);
    const what = action === "rollback" ? "rollback" : "update";
    return {
      text: `Started the ${what} on the Mac. It takes a few minutes and puts the previous version back by itself if the new one fails its check; ask for the update status any time.`,
      data: { started: true, action, job_id: "job-eval-1", message: `${what} started` },
    };
  }

  // ---- Slash commands (0.10.0 on): the version's own slash.mjs judges the fake chat's commands ----

  const catalogOf = (chat) => slash.describeCommands(chat.provider ?? "claude", CLAUDE_COMMANDS);

  async function listSlashCommands(_url, { chat, query, limit = 60 } = {}) {
    log("listSlashCommands", { chat, query, limit });
    const picked = pickChat(chat, { read: true });
    if (picked.ask) return picked.ask;
    const target = picked.chat;
    const catalog = catalogOf(target);
    const matching = query ? slash.filterCommands(catalog, query) : catalog.entries;
    const shown = matching.slice(0, limit);
    return withNote(
      {
        text: slash.listText({ chatLine: chatLine(target, now), catalog, shown, total: matching.length, query: query ?? "", mode: target.mode ?? "default" }),
        data: {
          chat: chatData(target, now),
          provider: target.provider ?? "claude",
          runtime: catalog.label,
          runs_commands: catalog.runs,
          total: matching.length,
          runs_at_once: matching.filter((e) => e.available && !e.asks_first).length,
          asks_first: matching.filter((e) => e.available && e.asks_first).length,
          unavailable: matching.filter((e) => !e.available).length,
          shown: shown.length,
          commands: shown.map(slash.commandData),
        },
      },
      picked.note,
    );
  }

  // Confirmations are a fixed token per command text: the eval checks that one is passed back.
  async function runSlashCommand(_url, { chat, command, args, ifBusy, confirmation, waitSeconds } = {}) {
    const callArgs = { chat, command, args, ifBusy, confirmation, waitSeconds };
    const picked = pickChat(chat);
    if (picked.ask) {
      log("runSlashCommand", callArgs, "needs_clarification");
      return picked.ask;
    }
    const target = picked.chat;
    const ids = { chat_id: target.id, short_id: target.id.slice(0, 7), project: target.project, provider: target.provider ?? "claude" };
    const catalog = catalogOf(target);
    const split = slash.splitCommand(command, args);
    if (split.invalid) return { invalid: split.invalid };
    const found = slash.findCommand(catalog, split.name);
    if (!found.match) {
      log("runSlashCommand", callArgs, "needs_clarification");
      const names = found.candidates.map((e) => e.name);
      return clarification("command", split.name, names.length ? candidatesText("command", split.name, names) : `No command matches "${split.name}", so nothing was sent. Its commands: ${catalog.entries.filter((e) => e.available).map((e) => e.name).join(", ")}.`, names);
    }
    const entry = found.match;
    if (!entry.available) {
      log("runSlashCommand", callArgs, "unavailable");
      return { text: `Not run: /${entry.name} cannot run here. ${entry.reason} Nothing was sent.`, data: { ...ids, command: `/${entry.name}`, outcome: "unavailable", delivered: false, reason: entry.reason } };
    }
    const prepared = slash.prepareCommandArgs(entry, split.args);
    if (prepared.invalid) return { invalid: prepared.invalid };
    const sent = slash.commandText(entry, prepared.args);
    const base = { ...ids, command: sent };
    const working = isRunning(target) || target.permissions.length > 0;
    if (working && ifBusy !== "interrupt") {
      log("runSlashCommand", callArgs, "busy");
      return { text: `Not sent: ${truncate(target.title, 70)} is working, and ${sent} would stop that work. Ask the user whether to interrupt it; only on their explicit yes call again with if_busy interrupt.`, data: { ...base, outcome: "busy", delivered: false } };
    }
    const risk = slash.runRisk(entry, prepared.args);
    const token = `eval-confirm.${encodeURIComponent(sent)}.${working ? "interrupt" : "idle"}`;
    if (risk.asksFirst && confirmation !== token) {
      log("runSlashCommand", callArgs, "needs_confirmation");
      const say = slash.confirmText(entry, { chatTitle: target.title, label: catalog.label, args: prepared.args, notes: risk.notes, interrupting: working, mode: target.mode ?? "default" });
      return {
        text: `Not run yet: ${sent} asks first. Tell the user: "${say}" Only after they say yes, call run_slash_command again with the same chat, command and args plus this confirmation.`,
        data: { ...base, outcome: "needs_confirmation", delivered: false, risk: risk.risk, confirm_text: say, confirmation: token, expires_at: new Date(now + 120_000).toISOString() },
      };
    }
    let outcome = takeOutcome("run_slash_command");
    if (outcome === "auto") outcome = waitSeconds === 0 ? "not_waiting" : entry.compaction ? "done" : "replied";
    log("runSlashCommand", callArgs, outcome);
    fail(outcome);
    target.turns.push({ at: new Date(now).toISOString(), end: new Date(now).toISOString(), user: sent, agent: [], calls: [] });
    target.status = "idle";
    target.updatedAt = new Date(now).toISOString();
    const once = "It ran once; never run it again for this request.";
    if (outcome === "done") return { text: `Ran ${sent} in ${truncate(target.title, 70)}: the context was compacted (context 182k → 14k tokens (1% of 1M)). ${once}`, data: { ...base, delivered: true, risk: risk.risk, outcome: "done", context: { before_tokens: 182000, after_tokens: 14000, max_tokens: 1000000, percent_used: 1 } } };
    if (outcome === "not_waiting") return { text: `Sent ${sent} to ${truncate(target.title, 70)}; it arrived. ${once} Not waiting for the result; offer to check later.`, data: { ...base, delivered: true, risk: risk.risk, outcome: "not_waiting" } };
    const reply = entry.name === "code-review" ? "calc.js:3 — add returns a - b instead of a + b." : "Готово.";
    return { text: `Ran ${sent} in ${truncate(target.title, 70)}. ${once} Result:\n${reply}`, data: { ...base, delivered: true, risk: risk.risk, outcome: "replied", reply } };
  }

  return {
    state,
    ops: {
      overview,
      listChats,
      readChat,
      ...(typeof text.messageWindow === "function" ? { readMessage } : {}),
      readActivity,
      showImages,
      searchMessages,
      startChat,
      sendMessage,
      answerApproval,
      stopChat,
      releaseStatus,
      releaseStart,
      ...(slash ? { listSlashCommands, runSlashCommand } : {}),
      ...(models ? { listModels } : {}),
      ...(typeof text.pinnedResult === "function" ? { listPinnedChats } : {}),
      ...(typeof text.pinResult === "function" ? { pinChat } : {}),
      ...(typeof text.chatRenameResult === "function" ? { renameChat, renameWorkspace } : {}),
      ...(typeof models?.chooseChange === "function" ? { setChatModel } : {}),
      ...(questions ? { readApproval, answerQuestions } : {}),
    },
  };
}
