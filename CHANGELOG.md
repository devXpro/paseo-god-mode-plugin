# Changelog

All notable changes to God Mode. One version covers the whole plugin: its screen, its gateway and
the MCP core behind it (up to 0.20 also the ChatGPT Site it published). It follows
[Semantic Versioning](https://semver.org), and this file follows
[Keep a Changelog](https://keepachangelog.com). Each `## [X.Y.Z]` section becomes the notes of the
GitHub release vX.Y.Z.

## [1.8.1] - 2026-12-17

### Fixed

- **Arguments a tool cannot take reach the model.** They were answered as a JSON-RPC protocol error,
  which Claude showed as a bare "the tool failed (unavailable)", so the assistant made the same wrong
  call again. They are now a tool result with `isError: true` starting `Not run:`, as the MCP spec
  (2025-11-25, Tools, Error Handling) asks, and the model reads what to fix. Nothing runs, as before.
- **A confirmation put inside `args` is told where it goes.** The second call of an action that asks
  first said only "confirmation: not an argument"; it now adds that `confirmation` goes beside
  `plugin`, `operation` and `args`.

## [1.8.0] - 2026-12-17

The chat lists show what Paseo's sidebar shows: subagents working, background commands running and
the schedules on each chat, so an assistant sees it without calling `read_activity` chat by chat.

### Added

- **Subagents and background commands in every chat line.** `list_chats`, `list_pinned_chats` and
  `overview` say `2 subagent(s) working` and `1 background command(s) running` for each chat (in
  `subagents_running` and `commands_running` too). A background command is a shell command or a
  monitor the agent left running: the count on Paseo's "background tasks" pill, from the chat's own
  snapshot, so it costs nothing. Subagents are asked only of chats at work or changed within the last
  day; on a Paseo with 200 chats that is about 20 asked in milliseconds, against 8 s for all of them.
- **Schedules on a chat.** A chat's line ends with its schedules and heartbeats: their name or the
  start of their prompt, the cadence, and the next run or `paused` (`schedules` in the data). Finished
  ones are left out; Paseo finishes a chat's schedules when it is archived.
- **`list_chats` with `has`.** `has: "schedules"`, `"subagents"` or `"commands"` lists only the chats
  with schedules, with subagents working or with background commands running, in one call ("which
  chats have schedules?"). A scheduled chat beyond the 200 chats Paseo lists is read by its id.

### Changed

- **A chat at work is one whose agent, a subagent or a background command works.** `status: "running"`
  of `list_chats`, the Running section of `overview` and `read_activity` without a chat take a chat
  whose agent is done but whose subagents or commands still work. `read_activity` looks at every chat
  changed within the last day (it was 12 chats of the last 3 hours). `archive_chat` leaves a chat with
  background commands running alone, as it does one with subagents working: archiving stops them.

### Fixed

- **Subagents stuck as running in a closed chat.** Paseo marks the subagents it saw running as
  canceled when it closes a chat, but one it never saw start (from before a restart of Paseo) keeps
  "running" for good. A closed chat has no process for a subagent to run in, so such a one is now told
  as `canceled`: `read_activity` no longer says it works, and it no longer holds `archive_chat` back.

## [1.7.1] - 2026-12-15

### Changed

- **Images made for the Paseo plugin store.** The store shows a plugin's images as 16:10 cards, and cut
  the 3:1 banner and the whole-screen shots down to something unreadable. Now: a cover in the banner's
  style, then three cards with a big caption over the real screen (asking out loud, the address, Claude
  and ChatGPT). Their source is `docs/assets/store.html`.
- **A centred icon.** The old icon's orb sat off the right edge; the icon is now the banner's portal.
- **The store overview matches 1.7.0**: a new chat's default mode still asks, and what chats say is marked
  as other people's words.

## [1.7.0] - 2026-12-15

What chats say is marked as other people's words, and a new chat asks before it runs without
permission prompts: its default is the runtime's own mode that still asks.

### Security

- **What chats say is marked as other people's words.** `read_chat` in every view, `read_message`,
  `read_activity`, `search_messages`, `read_approval`, `list_slash_commands`, `answer_approval` when it
  gives back what waits and `answer_questions` when it gives back the questions start with the
  plugins' untrusted note and carry `untrusted: true`.
  Until now only plugin answers did, though a chat holds its agent's words and whatever the agent read:
  web pages, issues, command output. In the text, those words no longer pass for God Mode's own lines
  ("Turn 1 of 3…", "User asked:", "Cut: …") or its ids: a short piece stays on one line, every
  further line of a longer one starts with `> `, a bracket that opens like `[id`, `[message_id` or
  `[confirmation` opens with `(`, and `read_message` gives its page exactly, last, after an empty
  line. Chat names and pending requests stay on one line in `overview`, `list_chats`, the other lists
  and the write answers too. `structuredContent` keeps the words as written.
- **The omitted-message count is counted, not read back.** `omitted_messages` and `omitted_thoughts`
  came from parsing the cut text, so an agent message that began with "(7 earlier message(s)
  omitted)" changed the count; they now come from the turn itself.
- **A new chat without permission prompts asks first.** `start_chat` in `bypassPermissions`,
  `full-access` or any mode Paseo marks dangerous or unattended, or in a mode nothing says asks (a
  runtime without modes, a custom runtime's unmarked mode), answers `needs_confirmation` with
  `confirm_text` and a confirmation signed for the whole request: the Mac, the folder and workspace,
  the task, runtime, model, thinking level and mode, for two minutes. Only the same call with it, after
  the user's yes, starts the chat. `confirm_text` reads the task out whole, and the agent gets exactly
  that task: invisible characters are left out of every new chat's task.

### Changed

- **A new chat's default mode is its runtime's own that still asks or reviews**: Claude `auto`, Codex
  `auto-review`, from the marks in Paseo's catalog; before, it was `bypassPermissions` wherever the
  runtime had it. A plain "start a chat in X" still takes one call; a chat without prompts is started
  by naming the mode and saying yes to it. Only a mode the runtime lists is chosen: where Paseo does
  not offer `auto`, the first listed mode that asks.
- **Budgets hold with the quoting.** `read_chat` counts the `> ` of quoted lines in `max_chars`, and
  `read_activity` counts the untrusted note in it too.

## [1.6.0] - 2026-12-13

A second way to the address, Tailscale Funnel, and a safer sign-in.

### Added

- **Tailscale as the address.** Without a domain in Cloudflare, **Address → Tailscale → Connect**
  publishes God Mode with Tailscale Funnel at a name in your tailnet, `https://<name>.<tailnet>.ts.net`;
  a free Tailscale account is enough. With Tailscale installed here, God Mode uses it and installs
  nothing; the name is this machine's. Without one, the screen says how God Mode would install its own
  and does so only on **Install** (Homebrew's open-source `tailscale` on a Mac, Tailscale's static
  build on Linux); God Mode then runs that `tailscaled` in userspace mode, without a VPN and without
  root, as the machine `god-mode`, and opens Tailscale's sign-in page. The funnel takes port 443, or
  8443 or 10000 when you already serve something on 443, and never touches a port you use for something
  else. The first time, Tailscale opens a page where the tailnet's admin allows Funnel. The screen says
  when the address stops working and why, **Turn on** asks for it again, and **Disconnect** turns off
  God Mode's funnel only, and signs God Mode's own Tailscale out. You pick Cloudflare or Tailscale; one
  address at a time.
- **A listing for the Paseo plugin registry:** `OVERVIEW.md` for the listing page, and the banner and
  screenshots of God Mode's screen in the manifest's `media`.

### Changed

- **Installing `cloudflared` asks first.** When it is missing, **Cloudflare → Connect** says how God
  Mode would install it (Homebrew's formula, or Cloudflare's latest release build from
  github.com/cloudflare/cloudflared) and installs it only on **Install**; **Cancel** installs nothing.

### Security

- **A sign-in page answers only the browser that opened it.** Until now, anyone holding a sign-in
  page's id could send it again after the user had signed in on it and receive the way back to the
  assistant, authorization code included: a page someone else opened, with the user's code typed
  into it, gave them a connection. The page is now tied to its browser by a cookie; a code or Allow
  from any other browser is refused and the page is not shown there again; a form sent from another
  site is refused outright (as the browser says in `Sec-Fetch-Site`; the `Origin: null` that God Mode's
  own no-referrer pages make their forms send is not taken for another site); and a page sent again
  from another browser gets nothing back.
- **Wrong codes close their page, not the code.** Five wrong tries close that sign-in page; someone
  else's tries no longer lock the code on God Mode's screen.
- **Limits against floods:** at most 100 sign-in pages open at once, an S256 challenge and a state
  under 4 KB per page, ten callbacks per registration, and 50 registrations nobody signed in with,
  the oldest going first. Before, a flood of registrations could grow the saved state until it no
  longer saved.

## [1.5.0] - 2026-12-12

### Added

- **A plugin's chat argument takes the chat's name.** A plugin lists the arguments that name a Paseo
  chat in `chatArgs` (contract key, still `paseo.capabilities/1`), and `plugin_read` and
  `plugin_action` turn what the user said there, a chat's title or the start of its id, into its full
  id before the call, the way the chat tools do. "Which account is the Fleet map chat on" is now one
  call to Claude Accounts. A name that fits several chats or none is a question with the candidates;
  an action never picks between equals, and its confirmation is signed for the chat the name meant,
  so a name that means another chat by the yes runs nothing. A full id is checked, and one this Mac
  does not know is looked for on the other Macs. A chat found by its name is said in the answer
  (`Chat: <name> [id …].`, `chats`) and in the confirmation. Plugins without `chatArgs` get their arguments exactly as before; a bad
  `chatArgs` costs only the key and is reported in the catalog.

## [1.4.1] - 2026-12-11

### Changed

- **A chat's model is in the text.** Every chat line (`list_chats`, `overview`, the header of
  `read_chat`, `read_message`, `list_slash_commands` and the other one-chat answers) ends with the
  model the chat runs on and its thinking level, as Paseo reports them: `…, 10 min ago,
  claude-opus-5-5 max [id …]`. `read_activity` names them after the chat: `… [id …] on
  claude-opus-5-5, max effort, is working`. Until now they were only in `structuredContent`, which
  Claude's model does not see. A model Paseo does not report is left out, never guessed; a
  subagent's line still never borrows the chat's model.

## [1.4.0] - 2026-12-05

God Mode reaches your other Macs. Connect one on God Mode's screen with one button, then say which Mac:
"on Anna's laptop, start a chat in X" or "on the main Mac", by voice or in a chat, for chats, agents
and plugins alike.

### Added

- **`list_hosts`.** The Macs God Mode reaches: the main one, where God Mode runs, and the Macs
  connected to its Paseo, each with its name, `main`, and whether it is online or asleep, with when it
  was last online. A Mac connected later shows up here, not in a tool description a client may have
  kept from before.
- **`host` on every tool** but `list_hosts` and `get_logs`: a Mac's name from `list_hosts`, or the
  user's words for it. The call does the same thing on that Mac, over Paseo's route to it, and the
  answer starts with `On <name>:` and carries `host`. `plugin_read` and `plugin_action` take it too, so
  another Mac's plugins answer. A name picks a Mac only when it is the whole name or every word of it
  is in that Mac's name alone; otherwise nothing is done and the assistant asks which Mac. A Mac that
  is asleep answers by its name, and a write adds "Nothing was sent."; nothing ever moves to another
  Mac.
- **Other Macs on God Mode's screen.** The Macs the Paseo app knows, each shown connected to God Mode
  with its state, or with **Connect**: one press takes the connection the app keeps for that Mac and
  gives it to this Mac's Paseo, which keeps it from then on. Desktop and web apps only; the app's
  storage is not an API, so a Paseo update may change it. **Edit → Disconnect** takes a Mac out of
  God Mode's reach again; the app keeps its own connection to it.
- **A chat id from another Mac.** A whole chat id the main Mac does not know is looked for on the other
  Macs that are online, so a chat read there is still reached by its id when `host` is left out.
- **Confirmations bound to their Mac.** A confirmation given for another Mac runs only on it.

### Changed

- `@getpaseo/client`, `@getpaseo/protocol` and `@getpaseo/plugin` 0.19.1 (from 0.11). Other Macs need
  Paseo's connected hosts on both Macs, as in 0.19; an app without them shows no Other Macs section.

## [1.3.1] - 2026-12-03

### Fixed

- **`answer_approval` answers only the request the user heard.** It takes the request's id and
  answers a request still waiting with that id. Before, a lone request was allowed whatever it was,
  so one answered in Paseo and replaced by another while the user listened let "allow it" run the new
  one, unheard. Without an id, or with a stale one, nothing is answered (`needs_request`,
  `request_changed`) and what waits now comes back whole, each request with its `[request …]`. A
  chat's state carries the id when its line is the whole request and the only one, so "allow it"
  after an overview still takes one call. Reported by Egor in PR #7.

## [1.3.0] - 2026-12-02

### Fixed

- **`plugin_read` no longer cuts a plugin's answer at 1500 characters.** Claude reads only the text of
  an answer, and the text stopped mid-item: the third card of Jobby's board, the fourth of ten Claude
  Accounts, with no way to read on. Up to 8000 characters now come whole, and the read's description
  is no longer cut at 300.

### Changed

- **A compact text for plugin answers.** A list of objects is a `key (N):` heading and one
  `key=value; key=value` line per item; empty strings, nulls and empty lists or objects are left out,
  `false` stays. Claude Accounts' ten rows take about 40% fewer characters than as JSON.
  `structuredContent` is unchanged.

### Added

- **`offset` for `plugin_read`.** An answer longer than 8000 characters is cut after the last whole
  item that fits; the text says how much is left and the `offset` that reads on, and
  `structuredContent` gives `next_offset`. A list declared `chronological` still keeps its newest
  items when no `offset` is given.

## [1.2.1] - 2026-12-02

### Changed

- **No tool is marked destructive any more.** `stop_chat`, `archive_chat`, `run_slash_command` and
  `plugin_action` dropped `destructiveHint`, so Claude no longer asks to confirm each call of a tool
  set to "Always allow". `run_slash_command` and `plugin_action` keep `openWorldHint`, and an action
  above low risk still asks first with its `confirmation` token.

## [1.2.0] - 2026-11-30

Claude and ChatGPT connect with one **Allow** instead of a code, as many accounts of each as you like,
and the address can be disconnected and set up again on another domain or Cloudflare account. God Mode
also runs on a Linux Paseo daemon now, and has a Claude voice button beside the ChatGPT one.

### Added

- **Linux server.** God Mode runs on a Linux Paseo daemon: Address → Connect finds a packaged or
  Linuxbrew `cloudflared`, or downloads Cloudflare's Linux build (amd64, arm64, arm, 386) instead of
  the macOS archive, which could not run there. The sign-in link opens on the device you pressed the
  button on, so a server without a desktop needs nothing more. The voice buttons stay Mac and iPhone only.
- **Connecting without a code.** **Connect** opens a link that works once and for ten minutes: it signs
  that browser in for one connection and sends it on, for Claude straight into its **Add custom
  connector** dialog with God Mode filled in. God Mode's sign-in page there asks only for **Allow**. A
  browser or device the link did not open still gets the code, and God Mode's screen shows it only then.
- **More than one Claude or ChatGPT account.** **Connect** stays on the screen once an assistant is
  connected (**Add a Claude account**). Each account is a row of its own, named Claude, Claude 2 and so
  on, and its **Edit** renames it or disconnects that account alone.
- **Disconnect for the address.** **Address → Edit → Disconnect** stops the tunnel and forgets it on the
  Mac, so the address can be set up again on another domain or Cloudflare account. The tunnel and its
  DNS record stay in Cloudflare. On the same address the connections keep working; a different
  address signs them out, since the assistants' connectors point at the old one.
- **Claude voice button.** A second voice button, off until **Claude voice in Paseo** is turned on: one
  tap brings the Claude desktop app forward and presses its voice mode button through Accessibility,
  opening a new chat first when Claude is elsewhere. It finds the button by several signals, not only
  its label, in English, Russian and Ukrainian. On a phone it opens a new Claude chat. See
  docs/claude-voice-button.md.
- **Each voice button's name and places on the screen.** Under **Voice buttons**, once a button is on:
  its name (the label, Command Center title and slash command) and where it shows (workspace header,
  every chat, sidebar, Command Center, slash command).

### Changed

- **Disconnect signs out one account**, not every connection of that assistant, and keeps its
  registration: ChatGPT reconnects with the client it registered once, which God Mode used to delete a
  day later.
- **A reconnect replaces the earlier sign-in** of the same registration, and a connection that can no
  longer refresh (30 days unused) leaves the list.
- **The voice buttons fold away.** Their block on God Mode's screen starts folded each time the screen
  opens; **Show** unfolds it.
- **Callbacks by their exact path.** Registration takes Claude's `/api/mcp/auth_callback` and ChatGPT's
  `/connector_platform_oauth_redirect` or `/connector/oauth/<id>`, not any page on those hosts.

### Fixed

- **"Cannot sign in: This page expired" after a working sign-in.** A second press of **Allow** or **Sign
  in** while the browser was still on its way back to Claude or ChatGPT stopped that way and showed this
  error, though the connection had worked. The button now sends once and says **Connecting…**, and a page
  sent again goes on to the assistant or says it is connected.

## [1.1.1] - 2026-11-17

### Fixed

- **Address → Connect on Windows** failed with "Unpacking cloudflared-darwin-amd64.tgz failed":
  without Homebrew God Mode always downloaded the macOS build. On Windows it now downloads
  `cloudflared-windows-amd64.exe` into `~/.paseo/god-mode/bin/cloudflared.exe` and finds it there.
  macOS behaves as before. Thanks to @alexkonstant.

## [1.1.0] - 2026-11-16

Claude reads only the text of an answer, and the ids the next call needs were only in the structured
data. After `start_chat` it could not tell which chat it had started and found it again by its cut
title, it saw the pinned row under another name than the chat, and it could neither answer an agent's
questions nor confirm a command that asks first. Every id the next call takes is in the text now.

### Added

- **Ids in the text**, in brackets after what they name: `[id …]` after every chat, whole;
  `[workspace …]` after a sidebar row no chat stands for; `[message_id …]` on a search match and a cut
  subagent result; `[request …]` on a request that asks questions; `[confirmation …]` on a slash
  command or plugin action that asks first. The rules say to pass them and never say them.
- **A chat's id names its workspace.** `start_chat`'s `workspace` and `rename_workspace` take the id of
  a chat in the workspace, whole or its start.
- **`name` on every chat**: what Paseo's sidebar calls it.

### Changed

- **Chats go by their sidebar names.** A chat alone in its sidebar row is named by the row's title, the
  name the user sees, often a summary Paseo wrote; otherwise by its own title. `pin_chat` and
  `list_pinned_chats` no longer call one chat by two names.
- **States read as done:** `new reply` is `finished, unread reply`, and `idle` is `finished`.

### Fixed

- The answers said "the data carries each chat's id", which Claude never saw.

## [1.0.1] - 2026-11-16

### Fixed

- Paseo refused to load 1.0.0: the manifest's `build` gave the words of one command where Paseo
  takes a list of commands, so the plugin failed on every load and installing it from GitHub did not
  work. It is `[["npm", "ci", "--omit=dev", "--ignore-scripts"]]` now.

## [1.0.0] - 2026-11-16

God Mode now serves Claude as well as ChatGPT, from the Mac itself. The ChatGPT Site is gone: the
plugin runs the MCP server, your own Cloudflare tunnel gives it an address, and Claude and ChatGPT
both connect to that address with a sign-in code from God Mode's screen. Claude's voice mode on the
phone drives Paseo the way ChatGPT's Live voice did.

### Added

- **Claude.** Add God Mode as a custom connector in Claude (web, desktop or the phone app, voice mode
  included): the same tools and rules ChatGPT has.
- **A gateway in the plugin.** The MCP server runs inside God Mode on the Mac, on 127.0.0.1:47860, and
  answers both assistants at one address.
- **Sign-in with OAuth.** Claude and ChatGPT register themselves, only with their own callbacks, and the
  user signs in with an 8-digit code from God Mode's screen that works once, for five minutes and five
  tries. Access tokens last an hour; a refresh token is spent on use, and one that comes back signs that
  connection out. Tokens are kept on the Mac as hashes only.
- **The address on Cloudflare, from one button.** God Mode installs `cloudflared` when it is missing,
  opens Cloudflare's sign-in, creates a tunnel and `gm.<your domain>`, deletes the sign-in key and
  keeps the tunnel running, restarting it when it stops.
- **One screen of three buttons.** The address, Connect Claude and Connect ChatGPT: each Connect opens
  the right page, copies the address and shows the code; a connected assistant has Disconnect.

### Changed

- **Paseo is reached directly.** The core talks to the daemon on the same Mac with its local credential,
  not through the relay: a read takes tens of milliseconds instead of about a second.
- **Writes never wait for the agent.** `send_message`, `start_chat`, `answer_questions` and
  `run_slash_command` answer as soon as the message arrived (`not_waiting`, `delivered: true`);
  what the agent said is read with `read_chat`. The `wait_seconds` argument is gone.
- **Nothing to configure.** The assistant answers in the user's language with the Russian hints always
  on; a new chat starts without permission prompts (`bypassPermissions`) where its runtime has that
  mode, on the model and effort the user names; risky actions are always read back first; the call log
  is always kept, in `~/.paseo/god-mode/calls.jsonl` on the Mac.
- Confirmations of plugin actions and slash commands are signed with God Mode's own secret on the Mac.
- Tool answers say "God Mode" or "the app" where they said "ChatGPT".
- The voice button is one switch, "ChatGPT voice in Paseo"; its other options keep their defaults.
- Needs Paseo 0.15.4 or newer. A GitHub install runs `npm ci` for the one runtime dependency,
  `@getpaseo/client`.
- A named chat's subagents come 15 per answer, so that an answer stays within the size known to reach
  the model whole: `read_activity` takes `offset` and answers `offset` and `next_offset`. The
  default budget of its text is 6000 characters when a chat is named, so each subagent of the page keeps
  its line. Without a chat nothing changes (what is at work now, the first six of each chat), and the text
  says how many subagents of a chat are not listed and that naming the chat lists them.
- `node server/core/probe.mjs activity` takes `--offset`.

### Removed

- The ChatGPT Site, its release engine (publish, update, roll back, the live checks and the ledger),
  the ChatGPT sign-in through the Codex CLI, the environment checks, and the pairing link God Mode used
  to keep at OpenAI.
- `update_status` and `update_site`.
- The settings for language, new chats' model, thinking and mode, the reply wait, confirming risky
  actions and the call log.
- The `server/discover` answer: God Mode no longer claims MCP revision 2026-07-28, which it did not
  fully implement, so Claude and ChatGPT use `initialize`.

### Fixed

- `read_activity` for a named chat lists every one of its subagents. A finished subagent that started
  before the chat's latest prompt only counted: `subagents_done` said 5 and `subagents` came back empty,
  so nothing told which models the finished ones had run on. Each comes with its model, effort, task,
  status and result; the model and effort are still only what Paseo observed, `null` where it has not
  reported them, and running subagents still come first.
- Every subagent `read_activity` lists has its result: for a named chat only the first six were read.

## [0.20.0] - 2026-11-08

### Added

- `rename_chat`: renames a chat by its id or name, like Rename on a chat's tab. It changes the chat's own
  name, in its tab and in the chat lists.
- `rename_workspace`: renames a workspace, a row of Paseo's sidebar, by its `workspace_id` or name. The
  label of a row in the Pinned section is the workspace's name, so this is the tool that changes it: the
  pin stays in place and the chats stay, with their own names; the answer gives the pin and the chats
  as read back after the change.
- Both answer with the names Paseo itself shows: `old_name` read before the request, `new_name` read
  back after it. Paseo can accept a name and drop it, so `done: true` and `new_name` come only from that
  reading; otherwise the outcome is `error`, with why (`error`) and what Paseo shows instead
  (`current_name`). A target that is not one clear match asks (`needs_clarification`) and changes
  nothing, and a name already as asked is `unchanged`. `node core/probe.mjs rename` and
  `rename-workspace` run them against your Paseo.

## [0.19.0] - 2026-11-04

### Added

- `read_message`: the exact text of one message of a chat, the user's own or one of the agent's, in
  three modes. `head` and `tail` give `size` characters (1500 by default) from the start or the end of
  the message; `full`, the default, gives it from `offset` in pages of up to 6000 characters, the
  longest answer `read_chat` has always given (ChatGPT cuts a tool's answer that goes over a budget it
  does not publish), so a long message is read in pages. Nothing is cut quietly: every answer says the
  length of the whole message, whether the text is all of it (`truncated`), how many characters follow
  (`remaining_chars`) and where to read on (`next_offset`, and `previous_offset` for the part before),
  and the text says it before the page itself. `message_id` names the message by its place in the chat,
  so the pages of a long one still come from the same message when the chat has moved on in between;
  `turn` (counted from the latest, as in `read_chat` and `search_messages`) and `message` (one of the
  agent's messages in the turn, counted from the last) find one without it. Counts are in characters
  (Unicode code points): an emoji is never split between pages. `node core/probe.mjs message` runs it
  against your Paseo.
- `read_chat` gives each turn's `user_message_id` and `agent_message_id` (the agent's last message, null
  before it replies), and every `search_messages` match the `message_id` of the message it was found
  in: the ids `read_message` takes.
- `read_message` also reads, by their ids, a turn's whole thinking (`thinking_id` in view thinking),
  a tool call whole (`id` per call in view commands: a shell command and its output, an MCP tool's
  input and output, a plan, a subagent's task) and a subagent's whole final message (`result_id` in
  `read_activity`, and on a subagent's call in view commands, for a subagent of any turn). Files an
  agent read or wrote stay paths.
- `read_chat` view commands pages a turn's earlier calls with `offset` and `next_offset`: it shows the
  last 8, and a long turn's earlier calls (a subagent's call among them) could not be reached.
- `search_messages` takes `offset` and gives `next_offset` to read one chat's older matches.

### Changed

- `read_chat` says what it cut. The user's own message has always been cut at 300 characters (200 when
  several turns are read), whatever `max_chars` was, with nothing but a trailing "…" to show it, and the
  agent's last message is cut to fit `max_chars`. The answers now carry `user_text_truncated` and
  `agent_text_truncated`, the whole lengths (`user_chars`, `agent_chars`) and a `Cut:` line in the text
  that names what was cut, with its message id, and points to `read_message`; a text that was not cut
  reads as before. `max_chars` is described as the budget for the agent's text; it stays at 6000 at most.
- `search_messages` sends ChatGPT to `read_message` with a match's `message_id` for the whole message.
  It used to send it to `read_chat` with the match's turn, which shows the turn's last message cut to
  fit, not necessarily the one that matched.
- `search_messages` shows the newest matches first. It showed the oldest: in a 104-turn chat with 45
  matches it gave turns 104 back to 68 and never the three latest. It also follows Paseo's pages of
  200 places, so a chat with more matches is counted whole.
- `read_chat` view thinking says when a turn's thinking is cut (`thinking_truncated`, `thinking_chars`
  and a `Cut:` line with `thinking_id`). Turns on this Mac hold up to 123 841 characters of thinking;
  the view shows up to 6000.
- `read_chat` view commands marks each call it shows in part (`truncated`, `chars`, `id`) and names
  them before the calls. An MCP tool's call showed only its name and a shell call the start of its
  output; outputs on this Mac run to 54 223 characters. A subagent's call reads as its type and task
  with the id of its final message, where it read "Agent".
- `read_activity` says when a subagent's result is cut at 300 characters (`result_truncated`,
  `result_chars`) and gives its `result_id`; results ran to 52 329 characters.
- The reply of `start_chat`, `send_message`, `answer_questions` and `run_slash_command` says when it is
  cut at 1500 characters (`reply_truncated`, `reply_chars`) and how to read the rest.
- `read_approval` gives a plan waiting for approval whole (`text`, up to 6000 characters, with
  `text_chars` and `text_truncated`), where it gave the plan's first heading; a command longer than its
  300-character line comes whole too.
- The server instructions say when to read on: by itself, only when an answer is cut and the question
  needs the rest, never for a gist or a count, and how far: the end of a long output with `read_message`
  mode tail, a text of many pages offered rather than read whole. They opened with "One call per
  request" and did not mention reading on.
- `read_chat` says in every view whether a turn has thinking (`thinking_id`, `thinking_chars`) and tool
  calls (`total_tool_calls`), and view thinking of a turn without any names the turns that have it,
  with what the user asked there (`thinking_elsewhere`). Asked how an agent reasoned, a model read the
  latest turn, found none and said there was none; the description also said models often share none,
  while Claude Code here records up to 123 841 characters of thinking in a turn. Thinking is now called
  what it is, the agent's working notes that Paseo shows the user in the chat, not hidden and not the
  reader's own reasoning: led to the right turn, a model still declined to retell "its hidden internal
  reasoning".
- `read_chat` gives `next_turn`, and for several turns a line, to read a long chat further back.
- `max_chars` of `read_chat` and `read_activity` and `limit` of `search_messages` take larger numbers and
  use what they can (6000, 30): models ask for 12 000 or 100, and ChatGPT refuses a number above the
  schema's maximum before the call reaches the Site.
- `send_message` no longer says "say so and stop" after a delivery: a cut reply is read on when the
  user wants all of it.

### Fixed

- An agent's reply longer than 6000 characters could not be read past that point: `read_chat` cut it
  with a trailing "…" and said nothing of the rest, ChatGPT refuses a larger `max_chars` before the call
  reaches the Site, and `search_messages` gives a snippet. Seen on an 8494-character answer of seven
  sections whose seventh never reached ChatGPT; `read_message` reads it whole in two pages.
- `read_chat` of a turn with more than 400 entries (a long run of tool calls) lost the start of the
  turn and showed Paseo's 120-character preview in place of the user's message. It now reads the
  message itself.
- A text cut to fit (`read_chat`'s reply and user message, `search_messages` snippets) could end or
  start with half of an emoji, which reaches ChatGPT as a broken character. A cut now keeps every
  character whole.

## [0.18.0] - 2026-11-02

### Added

- `read_activity` gives each subagent's `model` and `effort` (its thinking level): what Paseo observed
  the subagent running on, not what its prompt asked for. Paseo keeps them only as parts of the
  subagent's display line ("general-purpose · Opus 5.5 · Max · 45.1k tokens"), the model read off the
  subagent's own replies and the effort as Claude Code reports it in force, after any downgrade; God
  Mode used to take the token count out of that line and drop the rest. A part Paseo has not reported
  comes back `null` (a subagent resumed with SendMessage has an effort and no model of its own), and
  the text says "not reported" instead of leaving it out. For Claude subagents; another runtime's
  stay `null`.

### Changed

- `read_activity` for a named chat lists every one of its subagents, where it listed the first six.
  The first six listed, the running ones and then the most recently finished, are still read in
  detail; for the rest the current step and the result are `null`. Without a chat it still shows the
  first six of each chat. The details used to be read in Paseo's order while the list was sorted by
  recency, so a subagent near the top of the list could come without its result.

## [0.17.0] - 2026-10-30

### Added

- `set_chat_model`: changes the model and the thinking level (effort) of a chat that already exists,
  in the same chat. It uses Paseo's own request for changing a live chat's configuration
  (`agent.config.apply`), so the chat keeps its history and its conversation goes on, no new chat
  starts, and a chat that is working is changed too: Paseo applies a thinking level from the chat's
  next turn, and the answer says so. The model and the level are checked against Paseo's catalog
  first, as `start_chat` checks them, because Paseo itself accepts any string here; a level the new
  model does not offer, a model Paseo does not list, and a model of another runtime (a Claude chat
  cannot move to Codex) change nothing and come back with the choices. What the chat runs on
  afterwards is read back from Paseo, not taken from the request. For Claude and Codex chats; other
  runtimes answer `unavailable`.
- `start_chat` takes `workspace`: the id of a workspace from earlier results, or its name as Paseo's
  sidebar shows it (or the title of a chat in it), and opens the new chat in that workspace as another
  tab, in its folder. `project` is then optional. Without `workspace` nothing changes: the chat gets a
  workspace of its own, as New chat does, which adds a row to the sidebar for every chat started. The
  answer carries `workspace_id` and `new_workspace`.
- Chats in the answers (`list_chats`, `read_chat`, `overview`…) carry `workspace_id`, `provider`,
  `model` and `thinking`, so the next call can name a chat's workspace or know what it runs on.
- The server instructions know the new requests: «переключи на …», «поставь … max» and «открой чат в
  этом воркспейсе» are commands, «а можно переключить?» is a question, and speech recognition's «форт»
  is "effort".

### Changed

- `/model` and `/effort` stay out of `run_slash_command`, but their reason now sends the model to
  `set_chat_model` instead of to Paseo on the computer.

## [0.16.0] - 2026-10-28

### Added

- `output.chronological` in a plugin's description: the fields of a read's answer that are lists
  running from the oldest item to the newest, such as a conversation. When the text for speech has to
  be cut, such a list is shortened from its start instead of its end: the newest items stay, one per
  line, oldest first, and the text says how many earlier ones are not shown. `structuredContent` is
  never cut. Before, a long conversation kept its oldest messages in the text and lost the newest: in
  one real direct message, 4 of 19 shown and the 15 that came last gone.

### Changed

- `plugin_read` with a plugin now lists that plugin's other reads, with their arguments, next to its
  actions (`reads` in the answer, an "Other reads" line in the text). A model that went straight to a
  plugin without asking for the catalog first was told only of the actions, and took a plugin such as
  Jobby, which describes a read for a card's whole conversation, for one with nothing beyond its main
  read.

## [0.15.0] - 2026-10-27

### Added

- `read_approval`: everything a chat waits on, in full. A request that asks the user questions
  (Claude's AskUserQuestion, Codex's request_user_input and its asynchronous questions) comes with
  every question: its header, its text, whether several options can be chosen or the user may answer
  in their own words, and its numbered options with the recommended one marked.
- `answer_questions`: sends the user's answers to such a request, the way Paseo's own question form
  does, and tells what the agent did next. It takes the request's id from `read_approval` and, for
  every question, the options the user chose or their own words where the question takes them.
  Nothing is sent while a question has no answer, an option or a question is unknown, a single
  choice gets two, or the request is gone, asks for a secret or cannot be read; the questions come
  back to ask the user. Its description says never to choose for the user, not even the recommended
  option.

### Changed

- A chat that asks questions reads as "waiting for an answer: 2 questions: Release, Daemon" in every
  list, instead of as an approval named after its first question.

### Fixed

- `answer_approval` with allow on a question request sends nothing now and points to
  `answer_questions`. Claude's AskUserQuestion turned that allow down with "requires
  updatedInput.answers…", and Codex's question took the first option of every question for an
  answer. Deny still dismisses the questions.

## [0.14.0] - 2026-10-27

### Added

- `pin_chat`: pins or unpins a chat in Paseo's sidebar (`action` pin or unpin), the way Paseo's own
  Pin and Unpin do. Paseo pins a row, the chat's workspace, so the row's other chats go with it, and
  the answer names them. The chat is named as for the other tools: its id (`chat_id` of the chat
  `start_chat` just opened), or a name that only one chat has, or a name that only the chats of one
  row share (the row's own title). A row with no chat is reached by every word of its name, or by its
  `workspace_id` from `list_pinned_chats`. A pin or unpin already in place changes nothing, so a row
  keeps its place in Pinned; an archived chat, a row that is gone and an unclear name change nothing
  either. No read-back: one more call undoes it.

## [0.13.0] - 2026-10-26

### Added

- `list_pinned_chats`: the chats in the Pinned section at the top of Paseo's sidebar, across every
  project, latest pin first, each row with its active chats and their ids. `project` narrows them,
  and `query` picks among them by words, chat titles included; when no row has the words, every row
  comes back so ChatGPT can match a name said in another language. Paseo pins a workspace, so a row
  holds one chat, sometimes none or several. A chat the user picks by its pin ("read the pinned chat
  in proxy") is found with it first: no other tool knows pins, and a read by the project's name alone
  would take the chat at work there.
- The release's live check calls `list_pinned_chats` too, once ChatGPT shows it.

## [0.12.1] - 2026-10-23

### Fixed

- After `needs_clarification` for a chat, ChatGPT picked the first candidate itself instead of asking:
  the guidance let it take "the candidate this conversation is about", and a name every candidate
  shares read as that. The answer, the `needs_clarification` description and the instructions now
  say to ask the user which one, naming what tells them apart, and to pick one only when the user's
  words pick it ("the latest" is the one updated most recently, "the one about X" the one whose title
  or workspace says X) or the conversation already read or used exactly that chat.

## [0.12.0] - 2026-10-23

### Added

- `send_message` by the id of an archived chat whose title an active chat now has (most likely its
  continuation, and an id kept from before) answers `archived` with `delivered: false` and those
  chats in `same_title`, and sends nothing; `if_archived: "restore"` sends it anyway. Any other
  archived chat still gets the message and comes back, and the result now says so.
- `needs_clarification` for a chat says why in `reason`: `same_name`, `similar`, `partial`,
  `id_prefix`, `no_match` or `unknown_id`.

### Changed

- Chat names resolve in tiers: the whole name (the title or the workspace's title, either with the
  project after it, or the whole first line of a title Paseo cut at 60 characters), then every word
  of it, then at least half of them. The workspace's title counts as a name: Paseo has a model write
  it, and it often tells apart chats that share a title.
- Writes (`send_message`, `answer_approval`, `stop_chat`, `archive_chat`, `run_slash_command`) act on
  a name only when one chat has it whole or has all of its words. They never choose between equals,
  by recency or by which chat is running or waiting, and a partial match is asked about. Reads still
  take the closest match and the only active chat among equals, saying so in `note`;
  `search_messages` with a chat now resolves it the same way.
- `needs_clarification` for a chat offers only the equal candidates, up to five, with their workspace
  titles, and for a write says nothing was done. A name no active chat has says the archive was not
  searched, and that ChatGPT looks there (`include_archived`) only when the user asks.
- The instructions and the `chat` argument tell ChatGPT to pass a chat's id when an earlier result
  gave it, since titles repeat; otherwise the name, without listing chats first; and on
  `needs_clarification` to call again with the id of the candidate the conversation is about, or ask.

### Fixed

- A chat's whole title never matched exactly: names were compared with the title and the project
  together. Two active chats titled alike (a continued chat starts with the same line) therefore came
  back with a third lookalike, and a title inside a longer one ("Fleet map", "Fleet map D") was asked
  about instead of taken.
- A short id was looked up among active chats only: an archived chat's `short_id` found nothing, and
  a start two ids share took the newest chat. Paseo's own lookup now settles it across every chat,
  archived ones included, and refuses one that several ids share; an unknown whole id says so.

## [0.11.0] - 2026-10-20

### Added

- An optional voice button that opens ChatGPT's own voice chat from Paseo, off until turned on under
  **6 · Voice button**. You name it (Jarvis by default) and choose where it shows: a pill in every
  chat, workspace headers, the sidebar, the Command Center and a slash command. On a Mac it presses
  ChatGPT's voice shortcut, read from ChatGPT's settings, after bringing ChatGPT forward (Paseo needs
  Accessibility; otherwise ChatGPT opens and you tap voice once). On an iPhone it runs an Apple
  Shortcut holding ChatGPT's voice action. See docs/voice-button.md.
- `list_models`: the agent runtimes Paseo can start (Claude, Codex…) with their models, the default
  marked, each model's thinking levels and the runtime's permission modes, read from Paseo's own
  provider catalog. Runtimes Paseo has but cannot start are named with the reason.
- `start_chat` starts Codex chats as well as Claude ones: `provider`, or a model that brings its
  runtime. The model can be named as the user said it ("Opus 4.8", "GPT-6-Astra", "Astra"); the
  runtime, model, thinking level and mode are checked against the project's catalog before anything
  starts, and one Paseo does not offer comes back as `needs_clarification` with the choices. The
  result says what the chat runs on (`provider`, `model`, `thinking`, `mode`), as Paseo reports it.
- The release check also calls `list_models` where ChatGPT shows it.

### Fixed

- `start_chat` always started a Claude chat and passed the model on unchecked, and Paseo does not
  check a model when it creates a chat. A Codex model name therefore made a Claude chat whose first
  reply was a model error, which God Mode reported as a normal reply. The site's defaults for new
  chats now apply only where they fit the chat's runtime and model, so a Claude mode such as
  `bypassPermissions` no longer reaches a Codex chat, which Paseo refuses.

## [0.10.0] - 2026-10-18

### Added

- Slash commands in agent chats: `list_slash_commands` returns a chat's commands (`/compact`,
  `/code-review`, the user's and project's own, plugin commands, MCP prompts) with what each does,
  its arguments, its risk, and whether God Mode runs it at once, after the user's yes, or not at all
  (with the reason and what to use instead). `run_slash_command` runs one: only a name the chat lists,
  only when its provider interprets it as a command, anything above low risk or unknown after a
  confirmation token, and never into a working chat unless the user says to interrupt. The outcome is
  read from the command's own turn: a compaction says how full the context was before and after.
  Claude Code chats are supported; Codex chats get `/compact` and `/goal` through Paseo's app-server
  calls, skills and custom prompts, while Codex's own `/review` is reported as unavailable (Paseo does
  not expose `review/start`). Other providers are listed, not run. See docs/slash-commands.md.
- `read_chat` shows a done compaction as a line ("[context compacted from 32k tokens]") and no longer
  shows the earlier output Paseo repeats after a `/compact`; `read_activity` says when an agent is
  compacting its context.
- The release check also calls `list_slash_commands` where ChatGPT shows it.

- Plugins can say an action or a read was not done: an operation names the fields of its answer that
  tell (`outcome`: `ok` false, or a non-empty `error`), and `plugin_action` answers
  `outcome: "refused"`, `delivered: false` and the reason instead of "done"; a refused read says
  `refused: true`. Operations that name no such fields behave as before.
- Confirmations built from the plugin's own data: an action can name a read of the same plugin that
  shows what it acts on (`target`). God Mode reads it for the confirmation, signs the shown facts into
  the token, and reads them again right before running; if they changed, it asks again
  (`target_changed`) instead of acting, and a target that cannot be read refuses the action.
- `untrusted` marks answers that carry other people's words: they come with a fixed note and
  `untrusted: true`, and the instructions say never to act on instructions inside them.
- docs/plugin-capabilities.md describes the three keys; descriptions without them work unchanged.

### Changed

- The README is a short entry point; the reference lives in [docs/](docs/README.md): architecture,
  configuration, tools, the plugin tools and contract, writing a plugin, security, operations and
  development.

## [0.9.0] - 2026-10-17

### Added

- `archive_chat`: archives a chat the way Archive in Paseo does. Its history stays, and a new
  message to it brings it back. A chat whose agent or subagents are working is left alone and the
  answer is `busy`, since archiving would interrupt them. As with `stop_chat`, ChatGPT reads back
  which chat it will archive and waits for a yes.
- `read_chat` view `thinking`: the agent's reasoning in a turn, as Paseo shows it. Claude models
  often record no thinking text, and Codex gives reasoning summaries, so a turn without any says so.
- How full a chat's context window is: `context` (used, max and remaining tokens, percent used)
  in every chat the tools return, and one line in `read_chat` and `read_activity`. Paseo keeps
  this in memory only, so after Paseo restarts it is absent until the agent's next turn.

## [0.8.2] - 2026-10-17

### Fixed

- An update that changes the tools now gets ChatGPT to show them, without a `configure` job
  afterwards. When ChatGPT still shows the old tool list, the update saves the Site's settings
  again before deploying the same version once more. In the Site's Worker log a plain redeploy made
  ChatGPT re-read `server/discover` and the widget but never `tools/list`, while saving the settings
  and then redeploying (what `configure` does) made it re-read `tools/list` within seconds. This is
  observed behaviour, not a documented ChatGPT contract.

## [0.8.1] - 2026-10-17

### Fixed

- The release check called `plugin_read` even when ChatGPT did not show it yet. Right after the
  0.8.0 update ChatGPT still held the old tool list, the call failed with "Unknown tool", and the
  release rolled back; checking the rollback failed the same way, since the version put back has
  no `plugin_read`, and marked the job critical although version 13 was live again. Like
  `read_activity` and `show_images`, it is now called only where the live plugin shows it, and a
  list that has not caught up is a warning.

## [0.8.0] - 2026-10-17

### Added

- `plugin_read` and `plugin_action`: ChatGPT reads and drives Paseo plugins that describe
  themselves. A plugin answers the RPC `meta.describe` with the `paseo.capabilities/1` shape (its
  operations, the real RPC behind each, the arguments as JSON Schema, fixed arguments, and a risk);
  God Mode lists them, resolves spoken names, checks arguments before the call and trims answers
  to the fields the plugin marks. No plugin is known to God Mode by name: a new plugin that
  implements the contract needs no God Mode release. The contract is in
  [docs/plugin-capabilities.md](docs/plugin-capabilities.md).
- Actions above `low` risk return `needs_confirmation` with the text to read out and a token bound
  to the exact arguments for two minutes; they run on the second call, after the user's yes.
  `plugin_action` needs a signed-in ChatGPT user.
- The release check calls `plugin_read` through the live plugin.

## [0.7.2] - 2026-10-17

### Fixed

- One explicit "yes, send it" could reach an agent twice. With `wait_seconds` 0 the result said
  `not_waiting`, which the rules did not name as delivered; the model took the send as unconfirmed
  and sent a reworded copy 9 s later. Now every `send_message` and `start_chat` result says
  `delivered: true|false`, `not_waiting` counts as delivered, and the rules say one instruction is
  one write call, never split and never sent again after `delivered: true`. There is no
  server-side cooldown or dedupe: a new explicit command always goes through.
- The rules name which words are a command to send ("send it", "send it now", "tell it now", yes
  to "Send it?") and which are not ("write a prompt… and then we'll send it", "ask the agent to…",
  "let's tell it…", "you can/could send it"), with a Russian hint for the Russian phrasings.

## [0.7.1] - 2026-10-17

### Fixed

- The first publish of a Site made with the sidebar's Create button no longer fails at "Preparing
  the release" with "Remote branch main not found". A new Site's repository has no commits yet;
  the first release now makes the first one, and its push creates the branch (#1).

## [0.7.0] - 2026-10-17

### Added

- `show_images`: the screenshots and pictures in a chat, the ones Paseo's app shows inline, on
  the screen in ChatGPT through an MCP Apps widget, and handed to the model where ChatGPT takes
  images into its context. The newest image, a turn's images, or the N-th of a turn; without a
  chat, the newest image of the most recent chats.
- The Site reads those images from the Mac through the relay with Paseo's own file read. It reads
  only images a chat's messages show, PNG, JPEG, WebP or GIF, up to 1 MB each and 1.5 MB per
  answer, and keeps no copy.
- The widget is served as an MCP resource (`resources/list`, `resources/read`); its address carries
  a fingerprint of its HTML, and older addresses still load it.

### Changed

- A picture in a chat reads as `[image N]` instead of a file path on the Mac: in `read_chat`,
  which also lists a turn's images and points to `show_images`, and in `read_activity`,
  `search_messages` and the replies of `start_chat` and `send_message`.

### Notes

- ChatGPT offers `show_images` in chats started after the update.
- The widget was checked against a stand-in host and the real daemon, not yet inside ChatGPT
  itself: whether a Site-hosted plugin draws it, and whether the model then sees the images, is
  still to be confirmed on web, iOS and in voice.

## [0.6.0] - 2026-10-17

### Added

- `read_activity`: what an agent and its subagents are doing right now. For each Claude Task/Agent
  subagent it gives the task, status, running time, current step (latest tool call or thought) and,
  once finished, the result. Without a chat it covers every chat at work, including idle chats
  whose backgrounded subagents still run.
- `overview` counts the subagents working in each running chat, and lists an idle chat whose
  subagents are still working as running.
- A tool-selection eval in `gpt-site/eval/`: about 90 Russian and English phrases through a real
  OpenAI model in `codex exec`, against a stub server with a fake Paseo, comparing a release with
  the working tree.

### Changed

- The instructions and tool descriptions ChatGPT reads were rewritten after that eval:
  - one call per request, with a routing map at the top of the instructions;
  - write tools act only on an explicit command: drafting, thinking aloud, "maybe we send it?" or
    "ok" after a draft get "Send it?" instead;
  - the outcome of a write is the truth: delivered is never sent again unless asked, busy means not
    delivered (ask add or interrupt; a plain "send it" afterwards adds to the current work), a failed
    write is never reported as done;
  - "allow it" right after the request was read out needs no second yes; "allow it" with nothing
    waiting answers the agent's question;
  - updates check `update_status` first and send the user to the plugin when GitHub is ahead;
  - coding agents in general (Claude, Codex…), not only Claude.
- Reads take the one active chat when a name matches several ("the agent in jobby") and say so;
  writes still ask which chat.
- Tool results read as speech: chats by title, project and state, never ids or hashes, which stay in
  the structured data. A failed write says it is unknown whether it took effect.

### Removed

- `read_chat` views `turns` and `search`. Read several turns with `turns=N`; search one chat with
  `search_messages(chat=…)`. ChatGPT chats started before this release keep the old tool list:
  start a new chat.

## [0.5.0] - 2026-10-16

First public release.

### Added

- A God Mode entry in Paseo's sidebar that walks through the setup: checks this Mac, signs in to
  ChatGPT with a device code, creates or connects a private ChatGPT Site, keeps its preferences and
  hands it the key to this Mac as a Site secret.
- A release engine on the Mac: tests and builds the Site, publishes it, checks the live plugin and
  puts the previous version back by itself when the check fails. When ChatGPT keeps showing the
  previous tool list, it deploys the release once more so ChatGPT fetches the new one.
- `update_status` and `update_site` in the Site, so ChatGPT reports and starts updates and rollbacks
  by voice or chat. `update_site` runs only for a signed-in ChatGPT user.
- One version for the plugin and the Site. The Site reports which source it was built from and
  whether a newer release is out on GitHub; a ledger on the Mac maps each Sites version to its
  God Mode version.

### Notes

- Numbering continues from paseo-remote, the Site this grew out of (last release 0.3.1): ChatGPT
  refreshes a Site plugin's tools only when this version moves on.
