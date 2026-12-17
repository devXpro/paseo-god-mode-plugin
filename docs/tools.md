# The tools

God Mode's gateway on the Mac is an MCP server, and Claude and ChatGPT connect to the same one.
These are its 26 tools, as `tools/list` returns them. Each answer is text for the assistant to read
or speak, plus the same facts as `structuredContent` matching the tool's `outputSchema`. ChatGPT
gives its model both; Claude's model sees only the text. Claude also shows its model the server
instructions only after the first tool call, attached to a result, so the rules that matter are in
the tool descriptions. Those live in [`server/core/mcp.mjs`](../server/core/mcp.mjs).

## Reference

Kind is taken from the tool's annotations. `*` marks a required argument. Every tool but `list_hosts`
and `get_logs` also takes `host`, the Mac it acts on (Other Macs, under [Conventions](#conventions)).

| Tool | Kind | Arguments | What it is for |
| --- | --- | --- | --- |
| `overview` | read | `hours` | What is going on: chats waiting for an approval, running chats (the agent, a subagent or a background command at work) with their running subagents, background commands and schedules, chats finished with an unread reply, and the projects. |
| `list_hosts` | read | none | The user's Macs God Mode reaches: the main one, where God Mode runs, and the Macs connected to its Paseo, each with its name, `main`, and whether it is online or asleep. The names are what `host` takes. |
| `list_chats` | read | `project`, `status` (running, waiting, new, all), `has` (schedules, subagents, commands), `query`, `include_archived`, `limit` | Find chats by title, project or state that are not in the conversation yet. Each chat says how many subagents and background commands are working in it and which schedules are on it; `has` keeps only the chats with schedules, with subagents working or with background commands running. |
| `list_pinned_chats` | read | `project`, `query` | The chats in the Pinned section at the top of Paseo's sidebar, across every project, latest pin first, each with its subagents and background commands at work and its schedules; also the way to a chat the user picks by its pin. |
| `read_chat` | read | `chat`*, `view` (text, commands, thinking), `turn`, `turns`, `max_chars`, `offset` (commands) | What a chat said (the latest turn, or the last N at once), the commands it ran, or the agent's reasoning. A digest: it says what it cut and points to `read_message`; view commands pages a turn's earlier calls by `offset`. |
| `read_message` | read | `chat`*, `role` (user, agent), `turn`, `message`, `mode` (head, tail, full), `size`, `offset`, `message_id` | The exact text of one message: all of it, only its start (`head`) or only its end (`tail`), in pages when it is long. See [Reading one message](#conventions). |
| `read_activity` | read | `chat`, `offset` (with `chat`), `max_chars` | What an agent and its subagents are doing now, and how full its context window is; each subagent with its model and thinking effort, as Paseo observed them (null when it has not reported them). Naming a chat lists all of its subagents, the finished ones of earlier turns too, 15 per answer (`next_offset` gives the `offset` of the next ones); without `chat`, every chat at work, the first six subagents of each, finished ones only from its latest turn. A finished subagent's result is cut at 300 characters; its `result_id` reads the whole final message with `read_message`. |
| `show_images` | read | `chat`, `turn`, `image`, `count` | The pictures and screenshots in a chat, shown on the user's screen in a widget and, where the app allows, given to the model. |
| `search_messages` | read | `query`*, `project`, `chat`, `include_archived`, `scan`, `limit`, `offset` | Where something was said, across the most recent chats or in one, newest first (`offset` reads one chat's older matches); each match with the `message_id` that `read_message` reads it whole by. |
| `list_models` | read | `provider` | The agent runtimes Paseo can start (Claude, Codex…), each with its models, their thinking levels and its permission modes, from Paseo's own catalog. |
| `start_chat` | write | `prompt`*, `project`, `workspace`, `provider`, `model`, `thinking`, `mode`, `confirmation` | Start one new chat with the task as its first message, like New chat, in a project (with a workspace of its own) or as another tab of a workspace that exists, on the runtime and model asked for, checked against Paseo's catalog first. A project or a workspace is given. A mode without permission prompts asks first (Models, under [Conventions](#conventions)). |
| `send_message` | write | `chat`*, `text`*, `if_busy` (steer, interrupt), `if_archived` (restore) | Send one message to an existing chat. |
| `read_approval` | read | `chat`* | Everything a chat waits on, in full: a request that asks questions comes with every question and its numbered options, the recommended one marked. A plan, or a command longer than its line, comes whole (`text`), up to 6000 characters. |
| `answer_approval` | write | `chat`*, `decision`* (allow, deny), `request` | Allow or deny the request the user heard, by its id (`[request …]`); without a waiting id nothing is answered (`needs_request`, `request_changed`) and what waits now comes back. A request that asks questions takes `answer_questions`. |
| `answer_questions` | write | `chat`*, `request`*, `answers`* (`question`, `options`, `text`) | Send the user's answers to the questions a chat asks (Claude's AskUserQuestion, Codex's questions), the way Paseo's question form does. |
| `stop_chat` | write | `chat`* | Stop what a chat is doing now. |
| `archive_chat` | write | `chat`* | Archive a chat that is not working; a new message brings it back. |
| `pin_chat` | write, idempotent | `action`* (pin, unpin), `chat`, `workspace_id` | Pin or unpin a chat's row in Paseo's sidebar; a row with no chat by its name or `workspace_id`. |
| `rename_chat` | write, idempotent | `chat`*, `new_name`* | Rename a chat: its tab and its name in the chat lists. Not the label of its sidebar row, which is the workspace's name. |
| `rename_workspace` | write, idempotent | `workspace`*, `new_name`* | Rename a workspace, a row of Paseo's sidebar, by its `workspace_id` or its name: the label in the Pinned section changes, the pin stays, and its chats stay with their own names. |
| `set_chat_model` | write, idempotent | `chat`*, `model`, `thinking` | Change the model and the thinking level (effort) of a chat that exists, in that chat: its history stays and no new chat starts. |
| `list_slash_commands` | read | `chat`*, `query`, `limit` | A chat's slash commands, each with what it does and whether God Mode runs it at once, after a yes, or not at all. See [slash-commands.md](slash-commands.md). |
| `run_slash_command` | write, open world | `chat`*, `command`*, `args`, `if_busy` (interrupt), `confirmation` | Run one of a chat's slash commands (`/compact`, `/code-review`, your own); anything above low risk asks first, a working chat waits for the user's word. See [slash-commands.md](slash-commands.md). |
| `plugin_read` | read | `plugin`, `operation`, `args`, `offset` | What the user's Paseo plugins offer, and one of their reads. See [plugin-tools.md](plugin-tools.md). |
| `plugin_action` | write, open world | `plugin`*, `operation`*, `args`, `confirmation` | One action of a plugin; anything above low risk asks first. See [plugin-tools.md](plugin-tools.md). |
| `get_logs` | read | `limit`, `errors_only`, `tool` | God Mode's own call log, for troubleshooting: recent calls with timing, outcome and errors, from `~/.paseo/god-mode/calls.jsonl` on the Mac; it does not need Paseo. |

## Conventions

- **Names or ids.** Tools that take a `chat` accept its id from earlier results (the whole id, its
  `short_id` or `#short_id`) or the name the user said, resolved in the same call, so no `list_chats`
  first. Paseo titles a chat with the first line of its first message cut at 60 characters, so a chat
  that continues another one usually has the same title: an id is the surer reference. A name is
  matched against the chat's title, its workspace's title (what Paseo's sidebar shows) and its
  project, with or without the project after it (`Fleet map (proxy)`), in tiers: the whole name
  (also the whole first line of a cut title), then every word of it, then at least half of them.
  One chat at the best tier is used. A write never takes a partial match and never picks between
  equals, by recency or by state; a read takes the closest match and, among equals, the only chat
  at work, and says so in `note`. Otherwise the answer is `needs_clarification` with `reason`
  (`same_name`, `similar`, `partial`, `id_prefix`, `no_match`, `unknown_id`) and up to five
  candidates with their ids, workspace, state and age, and nothing was done; the assistant then asks
  which one, unless the user's words pick it ("the latest", "the one about X") or the conversation
  already read or used exactly that chat. Names resolve among active chats only: the archive is searched only when the user asks (`include_archived` of
  `list_chats` and `search_messages`), and an archived chat is then reached by its id. Projects are
  matched by name too, and a project that matches nothing lists all of them.
- **Other Macs.** God Mode runs on one Mac, the main one, and reaches every other Mac connected to that
  Mac's Paseo (Paseo's connected hosts; God Mode's screen connects and disconnects them, see
  [architecture.md](architecture.md#other-macs)). `list_hosts` names them, the main one first, each with
  `main` and its `status`: `online`; `offline`, usually asleep, with when it was last online;
  `connecting`, Paseo trying to reach it; `error`, with Paseo's message; `disabled`, switched off in
  Paseo. Every other tool but `get_logs` takes `host`, a Mac's name from `list_hosts` or the user's words
  for it, and does the same thing on that Mac, with its chats, projects, plugins and catalog, over
  Paseo's route to it; left out, the call goes to the main Mac. A name picks a Mac when it is the whole
  name, or when every word of it is in the name of that Mac alone, as words match in chat names
  ("Anna" is in "Anna’s MacBook Pro"); never by half of its words. A name that fits several Macs (a
  word they share, like "Mac") or none changes nothing and comes back as `needs_clarification` with kind
  `host` and the Macs to choose from, so the assistant maps the user's words ("Anna's laptop") to one
  of them or asks. An answer from another Mac starts with `On <name>: ` and carries `host`. A Mac that is
  not online answers with an error that names it and its state, and a write adds "Nothing was sent."; a
  Mac that just woke is reached again once Paseo has reconnected to it, within about 30 seconds. A call
  is never moved to another Mac, with one exception that cannot pick the wrong chat: a whole chat id the
  main Mac does not know (`unknown_id`) is looked for on the other Macs that are online, and the Mac that
  has the chat answers. A confirmation (`plugin_action`, `run_slash_command`) is signed for the Mac it
  was given on and runs only there. Once the user moves to another Mac, the assistant passes its `host`
  on every call until they name another.
- **Reading one message.** `read_chat` is a digest: it cuts the user's own message at 300 characters
  (200 when several turns are read), fits the agent's reply to `max_chars` with the `> ` of its quoted
  lines counted (6000 at most is used)
  and says what it cut: `user_text_truncated`, `agent_text_truncated` and `omitted_messages`, with
  the whole lengths in `user_chars` and `agent_chars`, and a `Cut:` line in the text that names the cut message by its id
  and points to `read_message`. Each turn carries `user_message_id` and `agent_message_id` (the agent's
  last message; null before it replies), and each `search_messages` match the `message_id` of the
  message it was found in. `read_message` gives the exact text of one message, in three modes. `head`
  and `tail` return `size` characters from the start or the end of it (1500 by default). `full`, the
  default, returns the message from `offset` in pages of 6000 characters at most, the longest answer
  `read_chat` has always given: ChatGPT cuts a tool's answer that goes over a budget it does not
  publish, so a page stays within a size known to reach the model whole. Whatever is left is never
  dropped quietly: `truncated` is true, `remaining_chars` counts what follows the text and `next_offset`
  is where to read on, and `previous_offset` is where the part just before it begins; the text says the
  same before the page itself, so a client that cuts the answer short still leaves the way on. A message
  is the user's (`role: user`, the one that starts a turn) or one of the agent's (`role: agent`;
  `message` counts the turn's agent messages from the last, so 1 is the final one). `turn` counts from the
  latest, as in `read_chat` and in the matches of `search_messages`. Counts and offsets are in characters
  (Unicode code points), so an emoji is never split between two pages. Every answer carries `message_id`
  (`user-166`, `agent-1117`: where the message sits in the chat's timeline). To read on, pass it with
  `offset` and leave `role`, `turn` and `message` out: the next page then comes from the same message
  even when the chat has moved on, which "the turn counted from the latest" would not survive. The user's
  message is found by its place in the timeline, so a turn of any length gives it whole; an agent's images
  read as `[image N]`, numbered through the turn as in `read_chat`. A turn or a message that does not
  exist comes back as `missing`, and an offset past the end as an empty `text` with the message's length,
  never as a shorter text passed off as the whole.
- **Long texts and lists.** Nothing long is cut without saying so, and every cut text has an id that
  `read_message` reads whole, in the same pages of 6000 characters: a message (`agent_message_id`,
  `user_message_id`, a search match's `message_id`), a turn's thinking (`thinking_id`, with
  `thinking_chars` and `thinking_truncated`, in view thinking), a tool call (`id`, `chars`, `truncated`
  per call in view commands: a shell command and its output, an MCP tool's input and output, a plan,
  a subagent's task), and a subagent's final message (`result_id`, in `read_activity` and on a subagent's
  call in view commands; it reads a subagent of any turn). Files an agent read or wrote stay paths. Lists
  page where a list hid content: `read_chat` gives `next_turn` to read a long chat further back; view commands shows a turn's last 8 calls and `offset`/`next_offset`
  the earlier ones; `search_messages` shows the newest matches first, follows Paseo's pages of 200 to
  count them all, and `offset`/`next_offset` reads one chat's older ones. Paseo itself keeps at most
  64 KiB of a shell output or tool text, the start of it. Every turn in every view says whether it has
  thinking (`thinking_id`, `thinking_chars`) and tool calls (`total_tool_calls`), and view thinking of a
  turn without any names the turns that have it (`thinking_elsewhere`, from the chat's latest 400
  entries). The model is told to read on by itself only when the question needs the cut part, and not
  for a gist or a count; budgets and limits above what is used (`max_chars` 6000, `limit` 30) are
  accepted and cut to it, since an app may refuse a number above the schema's maximum before the
  call (ChatGPT does).
- **Pinned chats.** Paseo pins a workspace, not a chat: each row of its Pinned section is a
  workspace with its chats, usually one, sometimes none (its chat was archived, or it holds only
  terminals) or several. `list_pinned_chats` returns every row with its active chats, latest pin
  first; an order dragged by hand stays on that device and never reaches God Mode, and the
  sidebar's project and label filters do not apply. "Pinned" is not a name, so a chat the user picks
  by its pin ("read the pinned chat in proxy") is found with `list_pinned_chats` first and then
  reached by its id. `query` takes the rows with every word of it among their names, branches,
  projects and chat titles, else those with at least half; when no row has them, every row comes
  back with `query_match: "none"`, so the assistant can match a name said in another language itself.
- **Pinning.** `pin_chat` pins or unpins the row of a chat with Paseo's own pin request, so its other
  chats go with it and the answer names them (`chats`). The chat is named as for the other tools; a
  name that only the chats of one row share, such as the row's title, names that row, since there is
  nothing to choose. A row with no chat (its chat was archived, or it holds only terminals) is reached
  by every word of its name when no chat has the name and only that row has the words, or by its
  `workspace_id` from `list_pinned_chats`; exactly one of `chat` and `workspace_id` is given. A pin or unpin already
  in place answers `already_pinned` or `not_pinned` and changes nothing: pinning again would move the
  row to the top of Pinned. An archived chat (`archived`), a chat with no row (`no_row`), an unclear
  name and an unknown `workspace_id` change nothing either. No read-back: one more call undoes it.
  Which chat is open on a screen is not known to God Mode (Paseo keeps it for its notifications and
  gives it to no client), so "the chat I have open" needs its name.
- **Questions an agent asks.** Claude's AskUserQuestion and Codex's questions (request_user_input,
  and its asynchronous ones) wait in Paseo as a request of kind `question`, and such a chat reads as
  "waiting for an answer". `read_approval` gives the request's id and every question: its number and
  header, its text, whether several options can be chosen (`multi_select`) or the user may answer in
  their own words (`own_words`), and its numbered options, the one the agent recommends marked
  `recommended`. `answer_questions` takes that id and one entry per question, `{question, options,
  text}`: the question by number or header, the options by number or label (a label also without
  its "(Recommended)"), own words in `text`. As in Paseo's form, every question needs its answer,
  one option unless several are allowed, and own words only where they are taken; then it sends
  allow with the request's input and the answers keyed by header, labels joined with ", ", and
  returns as soon as they arrived. Anything missing, unknown or twice comes back as
  `invalid_answers` with the problems and the questions, and nothing is sent; so do a request that is gone (`gone`), one that
  asks no questions (`not_questions`), and one God Mode cannot fill (`unsupported`: a secret, an
  unreadable form, two questions with one header). `answer_approval` sends nothing for allow on a
  question request; deny dismisses it. The rules for the assistant: read the questions and their
  options to the user, send only what they chose, never the recommended option on their behalf.
- **Models.** `start_chat` takes a model by its id or by its name as the user said it ("Opus 4.8",
  "GPT-6-Astra", or "Astra" alone), and the model brings its runtime. A model, thinking level or mode
  the project's runtime does not offer returns `needs_clarification` with the choices, and nothing
  starts. Model and thinking level come from what the user says, else the runtime's defaults. A new
  chat gets the mode the user names, else its runtime's own mode that still asks or reviews before
  the agent acts (Claude `auto`, Codex `auto-review`), as Paseo's catalog marks its modes; where the
  runtime's default does not ask (Oh My Pi's `full`, or a default set to bypass), the first mode
  Paseo marks guarded that does more than plan, and only a mode the runtime lists (without `auto` in
  the list, Claude gets the first listed mode that asks). The mode is always passed to Paseo, so the
  one checked is the one the chat gets. A mode without permission prompts (`bypassPermissions`, `full-access`, `allow-all`, any
  mode Paseo marks dangerous or unattended) and a mode nothing says asks (a runtime without modes,
  such as Pi, or a custom runtime's unmarked mode) start nothing at first: the answer is
  `needs_confirmation` with `confirm_text` and a `confirmation`, signed for the whole request (the
  Mac, the folder and workspace, the task, runtime, model, thinking level and mode) for two minutes,
  as for plugin actions. `confirm_text` reads the task out whole, and the agent gets exactly that
  task: invisible characters are left out of every new chat's task. Only after the user's yes the
  same call with `confirmation` starts it; a changed request starts nothing and asks again.
- **Renames.** A chat's name and a sidebar row's name are two names: a row, the Pinned section included,
  shows its workspace's name, so `rename_workspace` changes that label and `rename_chat` only the chat's
  own tab and listing. They send the requests of Paseo's own Rename (`update_agent`, `workspace.title.set`)
  and then read the name back from Paseo: `done: true` and `new_name` come only from what Paseo shows
  afterwards, because a name it accepted can still be dropped. `rename_workspace` also reads back the
  row's pin and chats (`pinned`, `pinned_at`, `chats`); the request changes neither. Both resolve their
  target like every write: one clear match or `needs_clarification`, active chats and live rows only,
  and an archived chat's id answers `archived`. `error` says why it did not happen, `current_name` what
  Paseo shows instead; a blank `new_name` is refused before anything runs.
- **A chat's model and thinking level.** `set_chat_model` changes them in the chat itself with Paseo's own
  request for it, in one request (the model first, since a level means something only against the model
  that offers it). The chat keeps its history and its runtime, and a chat that is working is changed
  too: Paseo applies a thinking level from the chat's next turn, a Codex model likewise, a Claude model
  from the agent's next call to it, and the answer says so (`busy`, `notice`). `model` and `thinking`
  are checked like `start_chat`'s, against the catalog of the chat's folder, because Paseo takes any string
  here: a model or level it does not list, a level the new model lacks that the chat runs at, and a model of
  another runtime (a Claude chat cannot move to Codex; `other_runtime`, and a chat on that model is a new
  one with `start_chat`) change nothing and come back with the choices. A model with no levels at all drops
  the chat's level. What the chat runs on afterwards (`after`) is read back from Paseo; `partial` and
  `error` say what it still runs on. Only Claude and Codex chats: other runtimes answer `unavailable`.
  `/model` and `/effort` stay out of `run_slash_command`; their reason names this tool.
- **Another tab in a workspace.** `start_chat` with `workspace` opens the chat in a workspace that exists,
  in its folder, instead of making one. A workspace is the id of a chat in it (every answer gives a
  chat's, `start_chat`'s own included, for a second chat beside the first), its `workspace_id`, or its
  name as the sidebar shows it, or the title of a chat in it, with or without the project after it. Like a chat's name it must be
  whole, or every word of it, and fit one workspace: twins, a partial name and no match change nothing and
  come back with the most recent workspaces, told apart by their chats. Without `workspace`, the chat gets
  a workspace of its own, as before.
- **Ids in the text.** Claude's model reads only the text, so every id the next call takes is there,
  in brackets after what it names: `[id …]` after each chat (its whole id), `[workspace …]` after a
  sidebar row no chat stands for (or when the question is which row), `[message_id …]` where a part was
  cut, `[request …]` on a request that asks questions, `[confirmation …]` on an action that asks
  first. The descriptions tell the model to pass them and never say them; `structuredContent` keeps
  every id as before.
- **Other people's words.** What a chat said, ran, thought or asks holds its agent's words and
  whatever the agent read (web pages, issues, files, command output). The answers that carry it
  (`read_chat` in every view, `read_message`, `read_activity`, `search_messages`, `read_approval`,
  `list_slash_commands`, `answer_approval` when it gives back what waits, `answer_questions` when it
  gives back the questions) start with the plugins'
  untrusted note, a sentence on where the chat's words are, and carry `untrusted: true`. In the text
  those words never pass for God Mode's own lines or ids: a short piece (a chat's or workspace's name,
  a request, a subagent's task, step and result, a search snippet, a question and its options) stays
  on one line, a longer one (a message after `User asked:` or `Agent replied:`, an error, the commands
  and their output, the thinking, a plan) has every further line start with `> `, and a bracket that
  opens like God Mode's (`[id`, `[message_id`, `[confirmation`…) opens with `(` there instead.
  `read_message` gives its page exactly as the chat has it, last, after an empty line, so its
  offsets and lengths stay true. Lists (`overview`, `list_chats`, `list_pinned_chats`) keep names and
  requests on one line the same way without the note, to stay short; the instructions say chat names
  and requests are other people's words too. `structuredContent` keeps the words as written, and the
  count of omitted messages comes from the turn, never from its text. The mark is a signal to the
  model, not a filter ([security.md](security.md#other-peoples-words)).
- **Names as the sidebar shows them.** A chat alone in its sidebar row goes by the row's title, the
  name the user sees, often a summary Paseo wrote; otherwise by its own title, the start of its first
  message (Paseo keeps 60 characters of it). A chat's `name` field holds that name.
- **States a model reads as done.** A chat line says `running`, `waiting for approval: …`,
  `waiting for an answer: …`, `finished, unread reply` (done since the user last looked), `error`
  or `finished`. A chat whose agent is done says what still works in it, as Paseo's sidebar does:
  `2 subagent(s) working`, `1 background command(s) running` (a shell command or monitor the agent
  left running; Paseo's "background tasks"). Such a chat counts as running for `status: "running"`,
  `overview` and `read_activity`. The lists ask only chats at work or changed within the last day for
  their subagents, since Paseo's chat list does not count them and asking a chat it has not loaded
  takes seconds. A closed chat has no subagent working: one Paseo never saw finish, from before a
  restart of Paseo, is told as `canceled`.
- **Schedules on a chat.** The lists end a chat's line with its schedules (Paseo's schedules and
  heartbeats that prompt that chat): `2 schedule(s): "Morning digest" (cron 0 9 * * * Europe/Warsaw,
  next in 3 h 0 min); "Check the CI…" (every 10 min, paused)`. A finished schedule is left out, and
  Paseo finishes a chat's schedules when the chat is archived; one that starts a new chat on each run
  belongs to no chat and is not shown.
- **Writes say whether they arrived.** `start_chat`, `send_message`, `answer_questions` and
  `run_slash_command` answer `delivered: true` when the message reached the agent;
  `send_message` and `run_slash_command` answer `busy` with `delivered: false` when the chat was
  working and nothing was sent. `send_message` to an archived chat whose title an active chat now
  has (most likely its continuation, and the id kept from before) answers `archived` with
  `delivered: false` and the active chats in `same_title`; `if_archived: "restore"` sends it anyway
  and brings the archived chat back. Any other archived chat gets the message, which restores it.
- **No waiting.** `start_chat`, `send_message`, `answer_questions` and `run_slash_command` return as
  soon as the message arrived, with `outcome: "not_waiting"` and `delivered: true`, and the text says
  to check later with `read_chat`. They never report what the agent did next.
- **Errors.** See [Errors and outcomes](security.md#errors-and-outcomes).

## Settings that change what the tools do

None. The assistant answers in the user's language, risky actions always ask first, and every call
is logged to `~/.paseo/god-mode/calls.jsonl`, which `get_logs` reads. See
[configuration.md](configuration.md).

Everything else, from the architecture to plugins, security and operations: [the documentation](README.md).
