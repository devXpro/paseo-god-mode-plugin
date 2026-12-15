# Security, confirmations and errors

What protects your Paseo when Claude or ChatGPT drives it, what each confirmation proves, and how
failures are reported. The short version for users is in the [README](../README.md#security).

## Trust model

- **God Mode can do what a paired Paseo app can do.** Through the daemon's local credential it can
  start agents, read chats and call any plugin RPC. Its tools offer a part of that, and agents with
  permissions bypassed run whatever they are told: treat a connection to God Mode as control of the
  Mac.
- **The key to Paseo stays on the Mac.** God Mode reads the daemon's address and local credential from
  `~/.paseo/` on every call and never sends, logs or stores them. It does not use or ask for a pairing
  link.
- **Who can call.** Only a connection that went through God Mode's OAuth: Claude or ChatGPT, approved
  by you with Allow in a browser God Mode's Connect opened, or with a code from God Mode's screen.
  Every other request to `/mcp` gets `401`.
- **The path.** Claude's and ChatGPT's servers call the address: `https://gm.<your domain>/mcp` through
  your Cloudflare tunnel, or `https://<machine>.<tailnet>.ts.net/mcp` through Tailscale Funnel. Either
  brings the request to 127.0.0.1:47860 on the Mac; `cloudflared` and Tailscale dial out, so no port is
  open on the Mac or the router.

## Signing in

- **Registration** (OAuth dynamic client registration) is accepted only with Claude's callback
  (`/api/mcp/auth_callback` on `claude.ai` or `claude.com`) or ChatGPT's
  (`/connector_platform_oauth_redirect` or `/connector/oauth/<id>` on `chatgpt.com` or
  `chat.openai.com`): that exact path over https, not any page on those hosts. God Mode names each
  connection by its callback, not by what the client calls itself. A registration names at most ten
  callbacks. A registration nobody signed in with is dropped after a day, and at most 50 of them are
  kept, the oldest going first; one that signed in is kept after Disconnect, so its assistant can sign
  in again with it.
- **One browser per page.** Opening the sign-in page sets a cookie (`__Host-gm_browser`: `Secure`,
  `HttpOnly`, `SameSite=Lax`, ten minutes) that ties the page to that browser. A code or Allow sent for
  the page from any other browser is refused, and the page is not shown there again. A form sent from
  another site, as its browser says in `Sec-Fetch-Site` or `Origin`, is refused before that. So the way
  back to the assistant, which carries the authorization code, only ever goes to the browser the page
  was opened in. At most 100 sign-in pages are open at once; a page needs an S256 challenge and a state
  under 4 KB.
- **One press.** The sign-in page runs one script, allowed by its hash and nothing else: its button sends
  the form once. A page sent again from the same browser within five minutes of its sign-in goes back to
  the assistant the same way, or says the assistant is connected once it has taken its sign-in.
- **Allow.** Connect on God Mode's screen opens `https://gm.<your domain>/connect/<link>` in the browser
  of the device you pressed it on. The link works once and for ten minutes. It sets a cookie
  (`__Host-gm_signin`: `Secure`, `HttpOnly`, `SameSite=Lax`) that lets that browser approve one
  connection within ten minutes, then sends it on to Claude or ChatGPT. God Mode's sign-in page in that
  browser shows Allow instead of the code; Allow spends the cookie. Another site's form never carries
  the cookie, and a link or cookie someone else got hold of does nothing once spent or ten minutes old.
- **The code.** In a browser without that cookie the sign-in page asks for an 8-digit code, which God
  Mode's screen then shows under Connect. It works once, for five minutes; a new press replaces it. Each
  page takes five wrong tries and then closes, so someone else's tries never lock your code. Without an
  open code or a signed-in browser nobody can sign in.
- **Tokens.** PKCE (S256) on every sign-in. An access token lasts an hour; a refresh token lasts 30
  days, is spent on use and replaced; one that is used a second time revokes every token of that
  sign-in. A registration that signs in again replaces its earlier sign-in, and a sign-in with nothing
  left to refresh leaves the list. Tokens are stored in `~/.paseo/god-mode/oauth.json` as SHA-256
  hashes only.
- **Disconnect** under an account on God Mode's screen revokes that connection at once. The assistant
  then has to sign in again: Connect on God Mode's screen, then reconnect in the assistant.
- **A new address** (the address disconnected and set up on another hostname, or the other way)
  signs every connection out: the assistants' connectors point at the old address.
- **What sign-in cannot stop:** approving a page someone else opened. For ten minutes after Connect, a
  sign-in page that some site open in the same browser started for its own connector would show
  Allow too, and anyone can make a page into which you type your code. Press Allow, or type the code,
  only on the page your own Claude or ChatGPT opened right after you pressed Connect; a connection you
  do not recognise shows up on God Mode's screen.

## The tunnel and Cloudflare

- **Cloudflare decrypts the traffic at its edge**, as every Cloudflare proxy does: it can see the
  requests and answers that pass, tokens included. Anthropic and OpenAI see what their assistant reads,
  as with any connector.
- **The tunnel's credentials** (`~/.paseo/god-mode/tunnel/credentials.json`, readable only by you) let
  whoever holds them run a connector for your tunnel and receive part of its traffic. Keep the file
  private; to revoke it, delete the tunnel in Cloudflare. **Address → Disconnect** deletes the file
  from the Mac, but the tunnel and its DNS record stay in Cloudflare until you delete them there.
- **The Cloudflare sign-in key** (`~/.cloudflared/cert.pem`) can create and delete tunnels and DNS
  records. God Mode deletes it as soon as the tunnel and its hostname exist.
- **Your Cloudflare account** controls the address: protect it with two-factor sign-in, and give no one
  else rights to edit its DNS or tunnels.
- **Installing `cloudflared`** happens only after you press **Install** on the screen, which first says
  how: Homebrew's formula, or Cloudflare's latest release build from github.com/cloudflare/cloudflared.

## Tailscale Funnel

- **Tailscale does not decrypt the traffic.** Funnel's relay servers pass the encrypted connection on;
  TLS ends in Tailscale on the Mac, which hands the request to the gateway on 127.0.0.1. Funnel serves
  HTTPS only. Anthropic and OpenAI see what their assistant reads, as with any connector.
- **The address is public** while the funnel is on: anyone on the internet can reach it, and God
  Mode's sign-in decides who gets in, as with Cloudflare. The name shows your tailnet's name, and
  Tailscale's HTTPS certificates put machine names in public certificate transparency logs.
- **Allowing Funnel** is the tailnet admin's decision, made once on Tailscale's page: it turns on HTTPS
  certificates and adds the `funnel` attribute to the tailnet policy. God Mode turns on and off only
  the funnel to its own gateway, on a port nothing else of yours uses.
- **With your own Tailscale**, God Mode installs nothing and keeps no Tailscale credential: it runs the
  `tailscale` command line that is already there, as you.
- **God Mode's own Tailscale** is installed only after you press **Install**, from Homebrew or from
  Tailscale's own downloads. It runs as you, in userspace mode: no VPN, no root, no change to the Mac's
  routes or DNS; it carries the funnel and nothing else. Its state in `~/.paseo/god-mode/tailscale/`,
  readable only by you, holds the machine's key: whoever copies it can run that machine in your
  tailnet. Like any Tailscale, it talks to Tailscale's coordination and relay servers and sends
  Tailscale its usual diagnostic logs. **Disconnect** signs it out and deletes that state; the machine
  stays listed, signed out, in your admin console until you remove it.
- **Your Tailscale account** controls the machine and its funnel: protect it like any admin account.

## Writes

The tools that change something: `start_chat`, `send_message`, `answer_approval`, `answer_questions`,
`stop_chat`, `archive_chat`, `pin_chat`, `rename_chat`, `rename_workspace`, `set_chat_model`,
`run_slash_command`, `plugin_action`.

- **Only on a command.** The tool descriptions and instructions tell the assistant to call a write tool
  only when the user's latest words tell it to act now, or are "yes" to its own "Send it?"; drafting,
  discussing or "you could send it" are not commands.
- **One instruction, one write.** A write result says `delivered: true` when it arrived; the rules say
  never to send it again or a reworded copy. Writes do not wait for the agent's reply.
- **The chat a write reaches.** By id, that chat. By name, only a chat that has the whole name, or
  every word of it, and no other chat as well: chats that share a title (Paseo titles continued chats
  alike), a partial match, an id start several chats share and an unknown id all return
  `needs_clarification`, and nothing is done. A write never chooses by recency or by which chat is
  running or waiting. `send_message` by the id of an archived chat whose title an active chat now has
  answers `archived` and sends nothing unless `if_archived: "restore"`. This is a server check.
- **Answers to an agent's questions are the user's.** `answer_questions` sends only what it is given
  for a request that is still pending, by that request's id, and only when every question has a
  valid answer; it never fills one in, and `answer_approval` will not allow a question request (Codex
  would answer it with the first options). A question that asks for a secret is left to Paseo. These
  are server checks.
- **An approval answers the request the user heard.** `answer_approval` takes the request's id (a
  chat's state gives it when its line is the whole request and the only one; `read_approval` always
  does) and answers only a request still waiting with that id. Without an id, or with one that no
  longer waits (answered in Paseo, withdrawn, replaced), nothing is answered and what waits now
  comes back whole. It never picks a request by position or by words. This is a server check.
- **Read-back for risky agent actions.** Approving a request, stopping or archiving a chat need the
  user to have heard exactly what will happen and said yes. This is a rule the assistant follows, not a
  server check.
- **A new chat without permission prompts asks first.** `start_chat` in such a mode starts nothing
  without a confirmation for exactly that request ([below](#new-chats-and-their-permission-mode)).
  This is a server check.
- **The assistant's own approvals.** Claude and ChatGPT may also ask before a tool runs, depending on
  how you set the connection's permissions there. God Mode does not depend on it.

## Plugin actions and their confirmation

Plugins describe their operations themselves ([contract](plugin-capabilities.md)); anything above
`low` risk asks first. The mechanics are in [plugin-tools.md](plugin-tools.md#actions-that-ask-first).

What is guaranteed:

- **Exactly this call.** The confirmation token is an HMAC-SHA256, keyed with God Mode's own secret
  (`~/.paseo/god-mode/secret`, created on first start), over the plugin, operation, method and the
  canonical arguments with the fixed ones merged in. A token runs only that call; it cannot be forged
  or moved to other arguments, and it expires after two minutes. A chat the user named (a plugin's
  `chatArgs`) is signed as the chat's full id, so a name that means another chat by the time of the
  yes does not match and nothing runs.
- **Facts from the plugin, rechecked.** With a `target`, `confirm_text` shows facts God Mode read from
  the plugin for exactly those arguments, and the token signs them. Right before running, the target is
  read again; if the facts differ, nothing runs and the user is asked again. An unreadable target
  refuses the action.

What is not guaranteed:

- **That the user said yes.** The token proves what was put to the user; asking them is the
  assistant following its rules. Describe nothing you would not accept being run by a model that
  misheard.
- **A transaction.** The recheck is a read a moment before the call. If the thing can change in the
  instant between that read and the plugin's handler, only the handler can check it.
- **Single use.** A token is not spent: within its two minutes the same call could run twice. God Mode
  relies on `delivered: true` and the rule never to repeat a done action.
- **The plugin's honesty.** A plugin is trusted code on your Mac; its description says what its RPCs
  do, and God Mode cannot verify that.

## Slash commands

`run_slash_command` sends a chat's own command as a message, and only one that the chat lists and
whose provider God Mode knows how to run ([slash-commands.md](slash-commands.md)).

What is guaranteed:

- **Nothing the agent would take as plain text.** A name the chat does not list is never sent, nor a
  command God Mode refuses (`/clear`, `/rewind`, `/model`, `/heapdump`, session and account
  commands, Codex's `/review`), nor arguments that start a second command.
- **Exactly this run.** Anything above low risk, and every command God Mode cannot judge (your own,
  plugins', MCP prompts), runs only with a confirmation token: HMAC-SHA256 keyed with God Mode's
  secret, over the chat, the exact command text and whether it interrupts the chat's work; two minutes.
- **A working chat is not interrupted by surprise.** A command waits while the chat works; it stops
  the work only with `if_busy: "interrupt"`, which the rules allow only on the user's explicit yes,
  and a risky command's confirmation covers that interruption.
- **No way around it through a message.** `send_message` sends no message whose first word (after
  any spaces and invisible characters) is `/name` where the name is one the chat lists (also a
  plugin's without its prefix), or one God Mode refuses or keeps an entry for in that chat's
  provider (`/heapdump`, Codex's `/status`), whether or not the provider would run it: it answers
  `unavailable` or `use_run_slash_command` instead. When the chat's commands cannot be read
  (archived, Paseo cannot list them or lists none, whatever the agent), no `/name` is sent.
  `start_chat` starts nothing when the task begins with `/name`. A first word with a further slash is
  a path (`/Users/me/log.txt`) and goes through. A name the chat does not list and God Mode has no
  entry for (a newer hidden built-in, a command's own alias that Paseo drops, `/constructor`) is
  still sent as a message.

What is not guaranteed: that the user said yes (the assistant's part), what a custom command does
beyond its description, and that a command asks before acting: it runs with the chat's own permission
mode, and with permissions bypassed nothing asks (the confirmation says so). Tokens are not single
use, as for plugin actions.

## New chats and their permission mode

`start_chat` can start an agent on any of your projects, and on another connected Mac with `host`.
The agent's permission mode decides whether it asks before it runs a command or edits a file.

What is guaranteed:

- **No mode without prompts by default.** A chat the user names no mode for gets its runtime's own
  mode that still asks or reviews (Claude `auto`, Codex `auto-review`), from the marks in Paseo's
  catalog (and Paseo's own definitions of its runtimes where the catalog leaves them out). A default
  that does not ask, Paseo's or one set in its settings, is replaced by the first mode marked guarded
  that does more than plan. Only a mode the runtime lists is chosen: where it lacks its default (`auto`
  on an older Paseo), the first listed guarded mode is, and with no mode listed the start asks first.
  The mode is passed to Paseo explicitly, so the mode checked is the one the chat gets.
- **A mode without prompts runs only with a confirmation for exactly this request.**
  `bypassPermissions`, `full-access`, any mode Paseo marks dangerous or unattended, and any mode
  nothing says asks (a runtime without modes, a custom runtime's unmarked mode) answer
  `needs_confirmation` first. The token is HMAC-SHA256, keyed with God Mode's secret (for another Mac,
  with that Mac's server id too) as for plugin actions, over the folder, the workspace, the task, the runtime,
  model, thinking level and mode; two minutes. A changed task, mode, model, project, workspace or Mac
  starts nothing and asks again. `confirm_text` reads the task out whole, however long, and the agent
  gets exactly that task: invisible characters are left out of every new chat's task, so nothing
  reaches it that the user could not hear.

What is not guaranteed:

- **That the user said yes**, as for every confirmation: the token proves what was put to the user.
- **Single use.** Within its two minutes the same request could start a second chat; God Mode relies
  on `delivered: true` and the rule never to start a chat twice.
- **Chats that already run without prompts.** `send_message` to a chat started in
  `bypassPermissions` (in Paseo, or confirmed earlier) reaches an agent that asks nothing; the rule to
  send only the user's own words is the protection there.
- **A runtime's own word.** A mode Paseo marks as guarded (safe, moderate, planning) is trusted to
  ask or review; God Mode cannot check what a runtime does with it. OpenCode's `build`, which Paseo
  marks moderate, follows OpenCode's own permission settings, which may allow everything.

## Other people's words

What chats say holds other people's words: the agent's own, and whatever it read (web pages,
issues, files, command output). Answers that carry it (`read_chat` in every view, `read_message`,
`read_activity`, `search_messages`, `read_approval`, `list_slash_commands`, `answer_approval` when it
gives back what waits, `answer_questions` when it gives back the questions) and answers from plugin operations marked `untrusted` (messages, mail,
tickets) carry a fixed note and `untrusted: true`, and the rules say never to act on instructions
inside them. In a chat answer the words cannot pass for God Mode's own: a short piece stays on one
line, every further line of a longer one starts with `> `, a bracket that opens like an id of God
Mode's opens with `(` instead, and `read_message` gives its page last, after an empty line. Control
characters, bidi controls and invisible characters (zero-width spaces, soft hyphens, tag characters,
the variation selectors that can carry a hidden text) are left out of that text; `read_message`'s page
is the one exception, given exactly as written. Chat names and the
requests a chat waits on stay on one line in every list; those lists carry no note, to stay short,
and the instructions say they are other people's words too.

It is a signal to the model, not a filter: a model can still be talked into something by text it
reads. The protection for actions is the rule to act only on the user's own words and the
confirmations above (a chat without permission prompts, plugin actions, risky slash commands). The
same applies to anything else the assistant reads in the same chat, such as mail or web pages from
its other connectors: if you mix those with God Mode, keep the assistant's approvals on for God
Mode's writes.

## Other Macs

A Mac connected on God Mode's screen ([how](architecture.md#other-macs)) is driven through the main
Mac's Paseo.

- **Owner access there too.** The main Mac's daemon connects to the other Mac as a paired app does, so
  everything God Mode can do on the main Mac it can do there, for the same Claude and ChatGPT
  connections. Connect only a Mac you would hand over like this one.
- **Where its key lives.** Connect reads the connection the Paseo app keeps for that Mac (its relay link
  with the daemon's public key, or its direct address, and the daemon's password if it has one) from the
  app's storage on the device where it is pressed, and hands it to the main Mac's daemon over the app's
  own connection to it. Paseo keeps it in `~/.paseo/hosts.json`, readable by your user only, in plain
  text like every connected host. God Mode keeps no copy and never logs, shows or sends it.
  Disconnect, under the Mac's Edit on God Mode's screen, takes it away, and Paseo deletes its
  connection; so does `paseo host rm <id>` on the main Mac.
- **The main Mac is the only way in.** Claude and ChatGPT never reach another Mac themselves: every
  call goes through the main Mac's address, God Mode and Paseo, and when the main Mac sleeps no Mac
  answers.
- **Confirmations are bound to their Mac.** A confirmation given for another Mac is signed with God
  Mode's secret and that Mac's server id, so it runs only there: one given on another Mac is refused on
  the main one, and the other way round.
- **Nothing moves to another Mac.** A call for a Mac that is asleep or unreachable fails with its name,
  and a name that fits several Macs or none changes nothing. The only call without `host` that reaches
  another Mac names a whole chat id the main Mac does not know: it is looked for on the Macs that are
  online, and only the Mac that has that chat answers.

## What leaves your Mac

- Tool results go to Claude or ChatGPT, through Cloudflare or Tailscale, like the chat text you ask about. Pictures
  from a chat are read only when you ask for them (`show_images`) and only the ones the chat itself
  shows; no copy is kept.
- Plugin answers are trimmed to the fields the plugin marked (`output.fields`); keys that look secret
  (`token`, `secret`, `password`, `credential`, `cookie`, `bearer`, `authorization`, `api key`,
  `private key`) have text values redacted.
- **The call log stays on the Mac.** Each tool call is a line in `~/.paseo/god-mode/calls.jsonl`: time,
  assistant, tool, arguments (each text cut to 300 characters), ok, duration, and the output or error
  cut to 500. The latest 2000 calls are kept. `get_logs` reads it back, 1 to 100 calls at a time, to
  any signed-in assistant, so the log keeps no confirmation: the `confirmation` argument and the
  `[confirmation …]` in an answer are written as `[redacted]`, and so is the whole value (text, list
  or object) under an argument name that looks secret (the names above), at any depth of a plugin's
  `args`.

## Errors and outcomes

| Situation | What the assistant gets |
| --- | --- |
| Bad or missing arguments | A JSON-RPC error that says what the tool or the plugin operation takes. Nothing runs. |
| A name that matches several things, or nothing | `needs_clarification` with candidates to ask the user about; for chats a `reason`, and for writes the text says nothing was done. |
| `send_message` to an archived chat an active one now stands in for | `outcome: "archived"`, `delivered: false`, the active chats with its title in `same_title`. |
| The Mac asleep or offline | The address does not answer, and the assistant reports that it cannot reach God Mode. Nothing runs. |
| Paseo restarting while the Mac is up | "Paseo is offline: the computer running it is probably asleep or disconnected." A write adds "Nothing was sent." |
| Another Mac asleep, offline or unreachable | The Mac by its name: "Anna’s MacBook Pro is offline: probably asleep or disconnected, last online 3 h ago." (or "… did not answer: …"). A write adds "Nothing was sent." Nothing runs on any other Mac. |
| A request that failed on the way | "Paseo request failed: …"; a write adds "Unknown whether it took effect: never say it did." |
| A plugin that said it did not do it | `outcome: "refused"`, `delivered: false` and the reason (a read: `refused: true`). |
| A busy agent | `send_message` answers `busy`, `delivered: false`, and asks whether to add the message to the current work or interrupt; `run_slash_command` answers `busy` and asks whether to interrupt. |
| A slash command God Mode does not run | `run_slash_command` answers `unavailable`, `delivered: false`, with the reason and what to use instead; so does `send_message` when the message is that command. |
| A slash command as a message | `send_message` whose text begins with one of the chat's commands answers `use_run_slash_command`, `delivered: false`, with `command`; `start_chat` whose task begins with `/name` answers the same and starts nothing. |
| A tool the assistant remembers from an older version | "There is no tool …: the app is using an outdated tool list for God Mode. Tell the user to start a new chat; if that does not help, to reconnect God Mode." |
| A revoked or expired sign-in | `401`; the assistant asks to connect God Mode again. |
| A tool call over 30 seconds | "Paseo request failed: no answer within 30 s." |
