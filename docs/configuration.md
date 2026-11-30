# Setup

God Mode has no settings to tune: one address and a connection for each Claude or ChatGPT account.
This page covers what each button on its screen does, what it needs, and what God Mode keeps on the
Mac.

## What you need

- A Mac, a Windows PC or a Linux server running **Paseo 0.15.4** or newer with plugins on. It has to
  be awake and online while Claude or ChatGPT uses God Mode. On a Linux server everything but the voice
  buttons works: the address, Claude and ChatGPT, and every tool; see [Linux server](#linux-server).
- A domain in your own **Cloudflare** account. The free plan is enough; Cloudflare Registrar sells
  domains at cost. Keep that account to yourself and protect it with two-factor sign-in: whoever can
  edit its DNS or tunnels controls the address (see [security](security.md#the-tunnel-and-cloudflare)).
- **Claude** with custom connectors (add them on claude.ai or in the desktop app; the phone app picks
  them up, voice mode included), and/or **ChatGPT** Plus or Pro with custom MCP servers
  (chatgpt.com/plugins, on the web).
- For an install from GitHub, Node.js with npm: Paseo runs `npm ci` for God Mode's one runtime
  dependency. Homebrew is optional (see below).

## The address

**Address → Connect** on God Mode's screen:

1. God Mode looks for `cloudflared` (Homebrew's, on Linux also a package's in `/usr/local/bin` or
   `/usr/bin`, or its own copy in `~/.paseo/god-mode/bin/`). If it is missing, it installs it with
   `brew install cloudflared`, or without Homebrew (and always on Windows) downloads Cloudflare's
   release build for the system: `cloudflared-linux-amd64` or `-arm64` on Linux.
2. Cloudflare's sign-in page opens on the device where you pressed the button. Sign in, pick the
   domain, press **Authorize**. The link is good for about ten minutes; press Connect again for a new one.
3. God Mode creates a tunnel named `god-mode`, points `gm.<your domain>` at it, deletes the sign-in
   key and starts the tunnel. The screen then shows `gm.<your domain> · Working`.

The tunnel runs as long as Paseo runs, and God Mode restarts it when it stops. If you already made a
tunnel by hand, God Mode uses it as long as `~/.paseo/god-mode/tunnel.json` and the files in
`~/.paseo/god-mode/tunnel/` describe it.

### Disconnecting the address

**Address → Edit → Disconnect** stops the tunnel and forgets it on the Mac, its credentials included.
Claude and ChatGPT cannot reach God Mode until you connect an address again.

- The tunnel and the `gm.<your domain>` record stay in your Cloudflare account: God Mode deleted its
  Cloudflare sign-in key after the setup, so it cannot remove them. Delete them in the Cloudflare
  dashboard (the tunnel among your tunnels, the record among the domain's DNS records) if you no
  longer need them.
- **Address → Connect** sets up a new tunnel, on the same domain or another one. For another
  Cloudflare account, sign out of dash.cloudflare.com first.
- On the same address the connections keep working. A different address signs them all out, because
  the connectors in Claude and ChatGPT point at the old one: remove them there and connect again.

## Connecting Claude

**Claude → Connect** opens Claude's **Add custom connector** dialog (claude.ai/customize/connectors)
with the name **God Mode** (Claude shows this name to the model) and the address
(`https://gm.<your domain>/mcp`) filled in, in the browser of the device where you pressed it. The
address is copied as well. There:

1. **Add**. Leave the detected options: sign in now, register automatically.
2. **Connect**: God Mode's page opens. Press **Allow**.

The connector is then available in Claude on the web, on the desktop and in the phone app, voice mode
included. In Claude's connector settings you choose whether God Mode's tools ask before they run.

## Connecting ChatGPT

**ChatGPT → Connect** copies the address and opens chatgpt.com/plugins. There:

1. **Add → Add custom MCP server**, name it **God Mode**, paste the address as the **Server URL**,
   choose **OAuth**, **Create**.
2. God Mode's page opens: press **Allow**.

ChatGPT's voice mode uses the plugins of your account, God Mode included.

## Allow, the code and more accounts

- **Allow instead of a code.** Connect opens a link that works once and for ten minutes. It signs that
  browser in for one connection, so God Mode's page there asks only for **Allow**. Press Connect again
  for each further connection.
- **The code** is for any other browser or device: there the page asks for it, and only then does it
  show under Connect on God Mode's screen: 8 digits, once, for five minutes and five tries. If it ran
  out, press **New code** and enter the new one.
- **More accounts.** **Add a Claude account** (or a ChatGPT one) works like Connect: add the connector
  while that account is signed in. Each account gets a row, named Claude, Claude 2 and so on: neither
  assistant tells God Mode which account it is, so **Edit** renames it.
- **Disconnect**, under an account's **Edit**, signs that account out at once. The assistant keeps the
  connector: to use it again, press Connect on God Mode's screen, then reconnect God Mode in Claude or
  ChatGPT. Removing the connector in Claude or ChatGPT does not sign it out on the Mac; use Disconnect
  for that. An account that has not been used for 30 days leaves the list by itself.

## Linux server

God Mode runs the same on a Linux server with the Paseo daemon, for example a VPS kept apart from your
own computer. Nothing opens a browser on the server: press **Address → Connect** in Paseo on your Mac
or phone, and Cloudflare's sign-in link opens there. God Mode downloads `cloudflared` into its data
directory unless one is already installed (a `.deb`/`.rpm` from Cloudflare, or Linuxbrew). The voice
buttons need a Mac or an iPhone, so on a Linux daemon they report that they are not supported.

## What God Mode keeps on the Mac

Everything is in `~/.paseo/god-mode/` (under `PASEO_HOME` if Paseo uses another home), readable only by
you:

| File | What it holds |
| --- | --- |
| `oauth.json` | Registered connections, their names and their tokens, as SHA-256 hashes. |
| `secret` | The key confirmations of plugin actions and slash commands are signed with. |
| `calls.jsonl` | The call log: the latest 2000 tool calls, read by `get_logs`. |
| `tunnel.json` | The tunnel's address, hostname and id. |
| `tunnel/config.yml`, `tunnel/credentials.json` | The tunnel's configuration and credentials (`cloudflared` runs with them). |
| `tunnel/cloudflared.log` | What `cloudflared` printed. |
| `voice-button.json` | The voice button's settings. |
| `bin/cloudflared` (`cloudflared.exe` on Windows) | Only when God Mode downloaded `cloudflared` itself. |

God Mode reads Paseo's own `paseo.pid` and `local-credential` in `~/.paseo/` to reach the daemon, and
never copies them.

## The voice button

One switch, **ChatGPT voice in Paseo**: a button in Paseo that opens ChatGPT's own voice chat. See
[voice-button.md](voice-button.md). The **Voice buttons** block starts folded each time the screen
opens; **Show** unfolds it.
