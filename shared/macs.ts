// Connecting another Mac to God Mode: the connection Paseo's app keeps for a host, turned into the
// connection string of Paseo's connected hosts (`paseo host add`). The app's registry is not an API:
// it is its localStorage entry, read as it is in Paseo 0.19, and an update may change it.

/** The app's list of hosts in localStorage (desktop and web clients only). */
export const APP_REGISTRY_KEY = "@paseo:daemon-registry";

/** The source key God Mode registers a Mac under: Connect pressed again finds the same registration. */
export const sourceKeyOf = (serverId: string) => `god-mode:${serverId}`;

type Fields = Record<string, unknown>;
const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;

// One of the app's connections as a connection string, or null for a kind God Mode does not carry
// over (a local socket, a host reached through another daemon). The daemon's password is the host's:
// the app keeps it beside the connections (older registries kept it in a direct connection).
function connectionString(connection: Fields, serverId: string, hostPassword: string | undefined): string | null {
  const password = hostPassword ?? (text(connection.password) ? connection.password : undefined);
  if (connection.type === "relay" && text(connection.relayEndpoint) && text(connection.daemonPublicKeyB64)) {
    const url = new URL(`relay://${connection.relayEndpoint}/${encodeURIComponent(serverId)}`);
    url.searchParams.set("key", connection.daemonPublicKeyB64);
    if (connection.useTls === true) url.searchParams.set("ssl", "true");
    if (text(connection.minimumSecurityMode)) url.searchParams.set("security", connection.minimumSecurityMode);
    if (password) url.searchParams.set("password", password);
    return url.toString();
  }
  if (connection.type === "directTcp" && text(connection.endpoint)) {
    const url = new URL(`tcp://${connection.endpoint}`);
    if (connection.useTls === true) url.searchParams.set("ssl", "true");
    if (password) url.searchParams.set("password", password);
    return url.toString();
  }
  return null;
}

/**
 * The connection string for the Mac `serverId`, from the app's registry as stored: the app's preferred
 * connection first, then any other it keeps. Null when the registry has none God Mode can use.
 */
export function hostConnection(registry: string | null, serverId: string): string | null {
  let hosts: unknown;
  try {
    hosts = JSON.parse(registry ?? "");
  } catch {
    return null;
  }
  if (!Array.isArray(hosts)) return null;
  const entry = hosts.find((h): h is Fields => h !== null && typeof h === "object" && (h as Fields).serverId === serverId);
  const connections = Array.isArray(entry?.connections) ? entry.connections.filter((c): c is Fields => c !== null && typeof c === "object") : [];
  const preferred = connections.filter((c) => c.id === entry?.preferredConnectionId);
  const password = text(entry?.password) ? entry.password : undefined;
  for (const connection of [...preferred, ...connections]) {
    const value = connectionString(connection, serverId, password);
    if (value) return value;
  }
  return null;
}
