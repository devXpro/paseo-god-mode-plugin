# Architecture

God Mode is a Paseo plugin that is also an MCP server. Its server half runs a small **gateway** on the
Mac; the user's own **Cloudflare tunnel** or **Tailscale Funnel** gives that gateway a public address; **Claude** and
**ChatGPT** connect to the address over OAuth; the **core** behind the gateway turns their tool calls
into requests to the Paseo daemon on the same Mac.

```mermaid
flowchart LR
    claude(["Claude"]) -->|"HTTPS · MCP · OAuth"| edge["Cloudflare: gm.your-domain<br/>or Tailscale Funnel: mac.tailnet.ts.net"]
    chatgpt(["ChatGPT"]) -->|"HTTPS · MCP · OAuth"| edge
    edge -->|"dialled out by cloudflared<br/>or by Tailscale"| gateway["Gateway<br/>127.0.0.1:47860"]
    subgraph mac["Your Mac — Paseo"]
        gateway --> core["MCP core<br/>tools and rules"]
        core -->|"local WebSocket,<br/>local credential"| daemon["Paseo daemon"]
        daemon --> agents["Agents and chats"]
        daemon --> plugins["Paseo plugins<br/>(meta.describe)"]
        screen["God Mode's screen<br/>in the sidebar"] --- gateway
    end
    daemon -->|"connected hosts"| others["Your other Macs<br/>(their Paseo)"]
```

## Components

| Part | Where | What it does |
| --- | --- | --- |
| Screen | `client/home.tsx`, `index.client.tsx` | The sidebar row and the screen: the address, a row per Claude and ChatGPT account, Connect for each assistant, the voice buttons, the other Macs with their Connect. |
| Plugin server | `index.server.ts` | Starts the gateway and the address with the plugin and answers the screen's RPCs. One address at a time: Cloudflare or Tailscale. |
| Gateway | `server/gateway/http.ts`, `service.ts` | HTTP on 127.0.0.1:47860: OAuth discovery and endpoints, the link Connect opens, the sign-in page, `/mcp`. |
| OAuth | `server/gateway/oauth.ts` | Registrations, sign-in pages tied to the browser that opened them, the links from Connect and the browsers they signed in, the sign-in code, tokens (stored as hashes), refresh rotation, named connections. |
| Call log | `server/gateway/calllog.ts` | One JSON line per tool call in `~/.paseo/god-mode/calls.jsonl`, read by `get_logs`. |
| Cloudflare | `server/tunnel/cloudflared.ts` | Installs `cloudflared` once the user agrees, signs in, creates the tunnel and its hostname, keeps it running until Disconnect. |
| Tailscale | `server/tunnel/tailscale.ts` | Turns a Tailscale funnel to the gateway on and off and checks that it is on: in the user's Tailscale, or in God Mode's own `tailscaled` in userspace mode, which it installs once the user agrees, runs and signs in. |
| Tools and rules | `server/core/mcp.mjs` | Instructions, tool metadata, dispatch, deadlines, logging hooks. |
| Paseo operations | `server/core/paseo.mjs`, `local.mjs` | One local connection per call: chats, turns, activity, images, writes, models, slash commands, plugins; the route to another Mac. |
| Plugin contract | `server/core/capabilities.mjs` | Checks `meta.describe` answers, resolves names, checks arguments, trims answers, signs confirmations. |
| Slash commands | `server/core/slash.mjs` | Which of a chat's commands run, at what risk and how. |
| Models | `server/core/models.mjs` | Paseo's runtime catalog: matching what the user named, defaults that fit, what `list_models` shows. |
| Text | `server/core/text.mjs` | Name matching and the short text the assistant reads or speaks. |
| Images widget | `server/core/widget.mjs` | The MCP Apps view `show_images` uses. |
| Voice button | `client/voice-button*.tsx`, `server/voice-button/` | The optional button that opens ChatGPT's voice chat. |
| Contracts | `shared/` | The RPC contracts between the screen and the plugin server, the version, and the app's stored connection to another Mac (`macs.ts`). |

The core is plain JavaScript without server APIs, so it runs in the plugin and under `node --test`.

## Connecting an assistant

```mermaid
sequenceDiagram
    participant A as Claude or ChatGPT
    participant G as Gateway
    participant U as You
    participant S as God Mode's screen
    U->>S: Connect: the address is copied, a code appears
    U->>G: the browser opens the link: a cookie for one connection
    G-->>U: on to the assistant (Claude: its add-connector dialog, filled in)
    U->>A: add the connector
    A->>G: POST /mcp (no token)
    G-->>A: 401 + where the OAuth metadata is
    A->>G: protected resource and authorization server metadata
    A->>G: POST /register (its own callback only)
    A->>U: sign-in page from the gateway (in that browser)
    U->>G: Allow (in another browser: the code from the screen)
    G-->>A: back to the assistant's callback with an authorization code
    A->>G: POST /token (code + PKCE verifier)
    G-->>A: access token (1 h) and refresh token
```

- Registration is accepted only with Claude's (`claude.ai`, `claude.com`) or ChatGPT's (`chatgpt.com`,
  `chat.openai.com`) callbacks, at their exact paths, and the callback names the connection: Claude or
  ChatGPT.
- The link from Connect works once and for ten minutes; the browser it opened can approve one
  connection with Allow for ten minutes. Any other browser needs the code: 8 digits, shown under
  Connect once such a page asks for it, good once, for five minutes; a page closes after five wrong
  tries. Without either nobody can sign in. A sign-in page answers only the browser that opened it.
- Each account is one registration and one sign-in, named Claude, Claude 2… on the screen; a new
  sign-in of the same registration replaces the old one.
- The assistant refreshes its token by itself; a refresh token is spent on use, and one that comes
  back revokes everything issued from that sign-in.

## One tool call

```mermaid
sequenceDiagram
    participant A as Claude or ChatGPT
    participant G as Gateway
    participant C as Core
    participant D as Paseo daemon
    A->>G: POST /mcp tools/call read_chat {chat: "fleet map"} + Bearer token
    G->>G: token → which assistant
    G->>C: the JSON-RPC message
    C->>D: connect on 127.0.0.1 with the local credential
    C->>D: list chats, resolve "fleet map", read the turn
    D-->>C: timeline
    C-->>G: text + structuredContent
    G-->>A: the result
```

- Every call connects, works and closes; a read takes tens of milliseconds.
- A call has 30 seconds in all. Writes never wait for the agent: they return as soon as the message
  arrived, and `read_chat` tells what the agent said.
- The daemon's address comes from `~/.paseo/paseo.pid` (or `PASEO_LISTEN`), its credential from
  `~/.paseo/local-credential`; both are read on every call.
- With `host`, the same call goes on to another Mac through this daemon: [Other Macs](#other-macs).

## A plugin action that asks first

```mermaid
sequenceDiagram
    participant A as Claude or ChatGPT
    participant C as Core
    participant P as Plugin (via the daemon)
    A->>C: plugin_action {plugin, operation, args}
    C->>P: plugin.list + meta.describe (each running plugin)
    C->>P: target read (if the action has a target)
    C-->>A: needs_confirmation: confirm_text, target, token
    Note over A: the assistant reads confirm_text to the user and waits for yes
    A->>C: plugin_action {same args, confirmation}
    C->>P: meta.describe, target read again
    alt facts unchanged and token fits
        C->>P: the action's RPC
        C-->>A: done, or refused with the reason
    else facts changed
        C-->>A: needs_confirmation again (target_changed)
    end
```

Details: [plugin-tools.md](plugin-tools.md); guarantees: [security.md](security.md).

## Other Macs

God Mode runs on one Mac, the main one, and reaches the others through its Paseo: Paseo's connected
hosts are the daemons the main Mac's daemon keeps a connection to, through Paseo's relay or directly,
listed in `~/.paseo/hosts.json`.

```mermaid
sequenceDiagram
    participant S as God Mode's screen
    participant C as Core
    participant D as Paseo daemon (main Mac)
    participant H as Paseo daemon (other Mac)
    S->>S: Connect: the app's stored connection to that Mac
    S->>D: hosts.add (connection, name, source key)
    D->>H: connects, and stays connected
    Note over C,H: later, a tool call with host
    C->>D: connect, list the hosts, pick the Mac by its name
    C->>D: open a route to that Mac
    C->>H: the same requests as on the main Mac, through the route
    H-->>C: answers
    C-->>C: the answer, marked with the Mac's name
```

- **Connect and Disconnect.** The screen lists the Macs the Paseo app on that device knows, and whether each is
  connected to God Mode: registered in the main daemon's connected hosts, found by its server id or by
  God Mode's source key. Connect reads the connection the app keeps for that Mac from the app's
  storage (`@paseo:daemon-registry` in localStorage), turns it into the connection string
  `paseo host add` takes (`shared/macs.ts`) and adds it to the main daemon; pressing it again finds the
  same registration. From then on the main daemon keeps the connection, with the app closed too. The
  app's storage is not an API: Connect reads it as Paseo 0.19 keeps it, and an update may change it.
  Apps from before Paseo's host API show no Other Macs section, and apps without localStorage
  (iPhone, Android) show the Macs and their state but no Connect. Disconnect, under a connected
  Mac's Edit, removes that registration from the main daemon: Claude and ChatGPT stop reaching the
  Mac, and the app keeps its own connection to it, so Connect brings it back.
- **A call with `host`.** The core connects to the main daemon as for any call and reads its hosts
  (`hosts.list`, which names the main Mac too). It picks the Mac by its name
  ([rules](tools.md#conventions)); the main Mac is used directly. For another Mac it opens a route
  through the main daemon (`hosts.route.open`, 5 seconds at most) and runs the same operations with a
  second client over it, then closes both. A Mac that is not online fails at once, with its name and
  state.
- **What the other Mac sees.** The main daemon connects to it as a paired app would, so God Mode has
  the same owner access there as on the main Mac; confirmations are bound to the Mac they were given
  on ([security](security.md#other-macs)).

## The address

The Address section runs the whole setup from the plugin server, in one of two ways.

**Cloudflare:**

1. finds `cloudflared` (Homebrew's, or a copy in `~/.paseo/god-mode/bin/`); if it is missing, answers
   how it would install it and installs it only when the screen asks again after the user's Install;
2. starts `cloudflared tunnel login` with no browser on the Mac and opens its link on the device where
   the button was pressed;
3. when Cloudflare hands over the sign-in key, creates the tunnel `god-mode`, routes `gm.<domain>` to
   it and writes `~/.paseo/god-mode/tunnel/config.yml`, which publishes that one hostname to
   127.0.0.1:47860 and nothing else;
4. deletes the sign-in key (`~/.cloudflared/cert.pem`) and runs `cloudflared` for as long as the
   plugin runs, restarting it with a growing pause when it stops.

**Tailscale:**

1. finds the user's Tailscale: the app's command line, or one whose `tailscaled` answers on its usual
   socket. Without one, it answers how it would install its own and installs it only when the screen
   asks again after Install (Homebrew on a Mac, Tailscale's static build on Linux), runs
   `tailscaled --tun=userspace-networking` with its state and socket in `~/.paseo/god-mode/tailscale/`,
   and signs it in with `tailscale up --hostname=god-mode`, whose sign-in link the screen opens;
2. reads the machine's tailnet name from `tailscale status --json`, then `tailscale funnel status --json`,
   and picks port 443, 8443 or 10000: the one it had, or the first that serves nothing else;
3. runs `tailscale funnel --bg --yes --https=<port> http://127.0.0.1:47860`. The first time, Tailscale
   prints a link to allow Funnel and waits; the screen opens it on the device where the button was
   pressed;
4. writes `~/.paseo/god-mode/tailscale.json`. Tailscale keeps the funnel on from then on; the screen's
   status asks it every few seconds whether the funnel still serves the gateway. God Mode's own
   `tailscaled` runs as long as the plugin, restarted with a growing pause when it stops. Disconnect
   runs `tailscale funnel --https=<port> off`, and for God Mode's own also `tailscale logout`, then
   deletes its state.

## Where the model's guidance lives

| Layer | Content |
| --- | --- |
| Server instructions | The domain, which tool for which request, the write rules, the language, dictation hints. ChatGPT reads them up front; Claude gets them only with a tool result, as advice. |
| Tool and argument descriptions | "Use this when…", what each argument takes, read or write, the rules that matter for that tool. Both assistants read these before calling. |
| Lines in results | The next step: ask which chat, still working, nothing was sent. |
| Plugin descriptions | Each plugin's own titles, descriptions and `confirmText`, through `plugin_read` and `plugin_action`. |

ChatGPT gives its model a result's text and its structured data; Claude's model sees the text. The
text for the model is English; the assistant answers in the user's language.

## Repository layout

```text
index.server.ts, index.client.tsx   the plugin's entry points
client/                             the screen and the voice button
server/gateway/                     HTTP, OAuth, the call log, the service that starts them
server/tunnel/                      the address: cloudflared (install, sign-in, create, run) and Tailscale Funnel
server/core/                        the MCP core: tools, rules, Paseo operations (plain JS, node --test)
server/voice-button/                launching ChatGPT's voice chat on a Mac
shared/                             RPC contracts, the version, the app's connection to another Mac
eval/                               the tool-selection eval
docs/                               this documentation
```

Paseo builds a plugin's modules only from `client/`, `server/` and `shared/`.
