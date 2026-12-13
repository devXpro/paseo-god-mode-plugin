// RPC contracts between God Mode's screen in Paseo and its plugin server.
import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const PLUGIN_ID = "god-mode";

const assistant = z.enum(["Claude", "ChatGPT"]);
export type AssistantName = z.output<typeof assistant>;

const connection = z.object({
  id: z.string(),
  assistant,
  name: z.string(),
  connectedAt: z.string(),
  lastUsedAt: z.string(),
});
export type ConnectionView = z.output<typeof connection>;

const setup = z.object({
  step: z.enum(["idle", "needs-install", "installing", "signing-in", "creating", "done", "failed"]),
  /** For needs-install: how God Mode would install cloudflared, shown before the user agrees. */
  installer: z.string().optional(),
  loginUrl: z.string().optional(),
  expiresAt: z.string().optional(),
  url: z.string().optional(),
  error: z.string().optional(),
});
export type SetupView = z.output<typeof setup>;

const tunnel = z.object({
  hostname: z.string().nullable(),
  url: z.string().nullable(),
  running: z.boolean(),
  connected: z.boolean(),
  setup,
});
export type TunnelView = z.output<typeof tunnel>;

const funnelSetup = z.object({
  step: z.enum(["idle", "needs-install", "installing", "checking", "signing-in", "approving", "done", "failed"]),
  /** For needs-install: how God Mode would install a Tailscale of its own, shown before the user agrees. */
  installer: z.string().optional(),
  /** For signing-in: Tailscale's sign-in page for God Mode's own Tailscale. */
  loginUrl: z.string().optional(),
  /** For approving: Tailscale's page where the tailnet's admin allows Funnel. */
  approveUrl: z.string().optional(),
  expiresAt: z.string().optional(),
  url: z.string().optional(),
  error: z.string().optional(),
});
export type FunnelSetupView = z.output<typeof funnelSetup>;

/** The address through Tailscale Funnel: https://<machine>.<tailnet>.ts.net. */
const tailscale = z.object({
  hostname: z.string().nullable(),
  url: z.string().nullable(),
  /** Tailscale runs and is signed in. */
  running: z.boolean(),
  /** God Mode's funnel is on. */
  connected: z.boolean(),
  problem: z.string().nullable(),
  /** The address runs on God Mode's own Tailscale (the machine god-mode), not on the user's. */
  own: z.boolean(),
  setup: funnelSetup,
});
export type TailscaleView = z.output<typeof tailscale>;

/** Whether the gateway runs, the public address the assistants use, and who is connected. */
export const statusRpc = defineRpc({
  name: "god-mode.status",
  input: z.object({}),
  output: z.object({
    version: z.string(),
    running: z.boolean(),
    port: z.number(),
    error: z.string().nullable(),
    publicUrl: z.string().nullable(),
    connections: z.array(connection),
    /** A sign-in page in a browser the link from Connect did not open asks for the code: show it. */
    codeWanted: z.boolean(),
    tunnel,
    tailscale,
  }),
});

/**
 * The Cloudflare button: returns the sign-in link to open. Without cloudflared it first answers
 * needs-install with how it would install it, and installs only when asked again with install: true.
 */
export const tunnelSetupRpc = defineRpc({
  name: "god-mode.tunnel.setup",
  input: z.object({ install: z.boolean().optional() }),
  output: setup,
});

/**
 * The Tailscale button: turns on God Mode's funnel. Without any Tailscale it first answers needs-install
 * with how God Mode would install its own, and installs it only when asked again with install: true. A
 * step that waits for the user answers with its link: signing in, or allowing Funnel.
 */
export const tailscaleSetupRpc = defineRpc({
  name: "god-mode.tailscale.setup",
  input: z.object({ install: z.boolean().optional() }),
  output: funnelSetup,
});

/**
 * The Tailscale address's Disconnect: turns the funnel off; with God Mode's own Tailscale also signs it out
 * and deletes it (`own`). `left` says the funnel in the user's Tailscale may still be on.
 */
export const tailscaleDisconnectRpc = defineRpc({
  name: "god-mode.tailscale.disconnect",
  input: z.object({}),
  output: z.object({ hostname: z.string().nullable(), left: z.boolean(), own: z.boolean() }),
});

/** The address's Disconnect: stops the tunnel and forgets it on this Mac; answers the hostname it published. */
export const tunnelDisconnectRpc = defineRpc({
  name: "god-mode.tunnel.disconnect",
  input: z.object({}),
  output: z.object({ hostname: z.string().nullable() }),
});

/**
 * Connect for Claude or ChatGPT: a link (good once, for ten minutes) that signs the browser in and sends
 * it to the assistant, the address to paste there, and a five-minute code for a browser the link did not open.
 */
export const connectRpc = defineRpc({
  name: "god-mode.connect",
  input: z.object({ assistant }),
  output: z.object({ url: z.string(), link: z.string(), code: z.string(), expiresAt: z.string() }),
});

/** Signs out one connection, or every one with id "all". */
export const disconnectRpc = defineRpc({
  name: "god-mode.disconnect",
  input: z.object({ id: z.string() }),
  output: z.object({ connections: z.array(connection) }),
});

/** Renames one connection on God Mode's screen. */
export const renameConnectionRpc = defineRpc({
  name: "god-mode.connection.rename",
  input: z.object({ id: z.string(), name: z.string() }),
  output: z.object({ connections: z.array(connection) }),
});
