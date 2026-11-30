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
  step: z.enum(["idle", "installing", "signing-in", "creating", "done", "failed"]),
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
  }),
});

/** The Cloudflare button: installs cloudflared if needed and returns the sign-in link to open. */
export const tunnelSetupRpc = defineRpc({
  name: "god-mode.tunnel.setup",
  input: z.object({}),
  output: setup,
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
