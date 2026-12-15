God Mode lets Claude or ChatGPT control Paseo. You talk to the assistant, by voice in its phone app or in a chat, and it tells you what your agents are doing, reads what a chat said or ran, starts chats in any project on the model you name, sends follow-ups, answers an agent's approvals and questions, stops or archives chats, runs slash commands and uses your other Paseo plugins.

It works while you are away from the computer, as long as the machine running Paseo is awake and online.

## How it works

God Mode runs an MCP server inside the plugin, on 127.0.0.1 of the machine running Paseo. Claude and ChatGPT reach it at a public HTTPS address that you set up from God Mode's screen, in one of two ways:

- **Cloudflare:** a tunnel on a domain in your own Cloudflare account, such as gm.example.com. The free plan is enough.
- **Tailscale:** Tailscale Funnel on a name in your tailnet, such as god-mode.tail1234.ts.net. No domain is needed, only a free Tailscale account. God Mode uses the Tailscale installed here; without one, it runs its own.

Claude and ChatGPT add that address as a custom connector and sign in with OAuth. God Mode talks to the Paseo daemon on the same machine with its local credential, which never leaves the machine.

## Setup

1. Open God Mode in the sidebar and connect the address. For Cloudflare, sign in, pick your domain and press Authorize. For Tailscale, sign in to Tailscale and, the first time, allow Funnel for your tailnet.
2. Press Connect under Claude or ChatGPT. Claude opens its Add custom connector dialog with God Mode filled in. For ChatGPT (Plus or Pro, on chatgpt.com), the address is copied: add it as a custom MCP server with OAuth. Then press Allow on God Mode's page.
3. Ask: "What are my agents doing?"

Each further Claude or ChatGPT account is one more Connect, and each gets a row on God Mode's screen where you rename or disconnect it.

God Mode needs Paseo 0.15.4 or newer on macOS, Windows or Linux. On Linux everything works except the voice buttons. The optional voice buttons put a button in Paseo that opens ChatGPT's or Claude's voice chat, on a Mac or an iPhone.

## What it installs

God Mode asks before it installs anything. The screen says what it would install and from where, and installs it only when you press Install; Cancel installs nothing.

- **Cloudflare** needs cloudflared, Cloudflare's tunnel program: Homebrew's cloudflared formula, or Cloudflare's latest release build from github.com/cloudflare/cloudflared, downloaded into God Mode's data folder.
- **Tailscale**, when none is installed here: Homebrew's open-source tailscale formula on a Mac, or Tailscale's latest static Linux build from pkgs.tailscale.com. God Mode runs this tailscaled itself in userspace mode, without a VPN and without root, as the machine god-mode in your tailnet, and signs it in through Tailscale's own page. A Mac without Homebrew, and Windows, need the Tailscale app instead.

With a Tailscale already installed, God Mode installs nothing and only turns its funnel on and off, leaving any other port you publish alone.

## Data and permissions

- **Control of the machine.** God Mode can do what a paired Paseo app can do: start agents in any project, send them instructions and answer their approvals. A new chat starts in its runtime's own mode that still asks (Claude auto, Codex auto-review); one without permission prompts starts only when you name that mode and say yes to it. Treat a connection to God Mode as control of the machine.
- **What leaves the machine.** What the assistant reads (chat text, agent output, plugin answers, screenshots you ask for) goes to Anthropic or OpenAI, as with any connector. Cloudflare decrypts the traffic at its edge; Tailscale Funnel relays it still encrypted to your machine. Plugin answers are trimmed, and values that look secret are redacted.
- **Other people's words.** What chats say (an agent's messages and whatever it read, such as web pages or command output) reaches the assistant marked as other people's words, never as God Mode's own lines.
- **Sign-in.** Only Claude's and ChatGPT's own callbacks can register, and you approve each account once: with Allow in the browser God Mode's Connect opened, or with a short code from its screen. A sign-in page answers only the browser that opened it. Tokens are kept on the machine as hashes, and Disconnect signs an account out at once.
- **Confirmations.** Approvals, stops, archiving, slash commands that change things, and plugin actions above low risk are read back to you before they run.
- **Other machines.** Connect another machine's Paseo on God Mode's screen, and the assistant works there too, always through this machine.
- **God Mode's own Tailscale** keeps its machine key in ~/.paseo/god-mode/tailscale, readable only by you. Like any Tailscale, it talks to Tailscale's coordination and relay servers and sends Tailscale its usual diagnostic logs.
- **On disk.** God Mode keeps its state in ~/.paseo/god-mode: the sign-in state as hashes, a log of the last 2000 tool calls, and the address.

## Limits

- When the machine running Paseo sleeps or goes offline, nothing answers and nothing runs.
- Claude and ChatGPT keep a chat's tool list: after an update, start a new chat.
- A different address, Cloudflare to Tailscale included, signs Claude and ChatGPT out; connect them again.
- Disconnecting a Cloudflare address leaves the tunnel and its DNS record in your Cloudflare account, and disconnecting God Mode's own Tailscale leaves the signed-out machine god-mode in your Tailscale admin console; remove them there.
