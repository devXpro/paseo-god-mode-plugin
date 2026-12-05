import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { getPaseoClient, openExternalUrl, useHosts, useRpc } from "@getpaseo/plugin/client";
import type { HostSummary } from "@getpaseo/protocol/hosts";
import { ScrollView, copyText, useToast } from "@getpaseo/plugin/client/react-native";
import { SettingsAction, SettingsCard, SettingsInput, SettingsRow, SettingsSection } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import {
  type AssistantName,
  type ConnectionView,
  type TunnelView,
  connectRpc,
  disconnectRpc,
  renameConnectionRpc,
  statusRpc,
  tunnelDisconnectRpc,
  tunnelSetupRpc,
} from "../shared/contracts.ts";
import { APP_REGISTRY_KEY, hostConnection, sourceKeyOf } from "../shared/macs.ts";
import { VoiceButtonStep } from "./voice-button-section.tsx";

const STATUS_KEY = ["god-mode", "status"];
const MACS_KEY = ["god-mode", "macs"];
const CODE_TTL_MS = 5 * 60_000;
const MAX_NAME = 40;

const ASSISTANTS: Record<AssistantName, { connect: string; steps: string }> = {
  Claude: {
    connect: "Opens Claude with God Mode filled in.",
    steps: "In Claude: Add, then Connect, then Allow on God Mode's page.",
  },
  ChatGPT: {
    connect: "Copies the address and opens ChatGPT.",
    steps: "In ChatGPT: Add → Add custom MCP server → name it God Mode → paste the address as the Server URL → OAuth → Create, then Allow on God Mode's page.",
  },
};

const errorText = (error: unknown) => String((error as Error)?.message ?? error);
const settingUp = (tunnel?: TunnelView) => tunnel !== undefined && ["installing", "signing-in", "creating"].includes(tunnel.setup.step);
const nameProblem = (name: string) => (!name.trim() ? "Give the connection a name." : name.trim().length > MAX_NAME ? `At most ${MAX_NAME} characters.` : null);

function ago(iso: string): string {
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`;
}

/** God Mode's screen: one button for the address on Cloudflare, one each for Claude and ChatGPT. */
export function HomeScreen({ theme, host }: PluginSurfaceProps) {
  const status = useRpc(statusRpc);
  // While a Connect waits for its sign-in, the screen asks more often, so the new account shows up soon.
  const [waitingUntil, setWaitingUntil] = useState(0);
  const query = useQuery({
    queryKey: STATUS_KEY,
    queryFn: () => status({}),
    refetchInterval: (q) => (settingUp(q.state.data?.tunnel) || Date.now() < waitingUntil ? 2000 : 10_000),
  });
  const waiting = () => setWaitingUntil(Date.now() + 10 * 60_000);
  const data = query.data;
  const address = data?.tunnel.url ? `${data.tunnel.url}/mcp` : null;
  return (
    <ScrollView contentContainerStyle={{ padding: 20, gap: 22 }}>
      <View style={{ gap: 4 }}>
        <Text style={{ color: theme.colors.foreground, fontSize: 30, fontWeight: "800", letterSpacing: -0.6 }}>God Mode</Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 15 }}>Talk to Claude or ChatGPT. Every Paseo agent obeys.</Text>
      </View>
      {query.isError ? (
        <SettingsCard>
          <SettingsRow label="God Mode does not answer" error={errorText(query.error)} />
        </SettingsCard>
      ) : null}
      {data && !data.running ? (
        <SettingsCard>
          <SettingsRow label="God Mode is stopped" error={data.error ?? "Reload the plugin."} />
        </SettingsCard>
      ) : null}
      <AddressSection tunnel={data?.tunnel} />
      <AssistantSection name="Claude" address={address} connections={data?.connections ?? []} codeWanted={data?.codeWanted ?? false} onWaiting={waiting} />
      <AssistantSection name="ChatGPT" address={address} connections={data?.connections ?? []} codeWanted={data?.codeWanted ?? false} onWaiting={waiting} />
      {MACS_SUPPORTED ? <MacsSection mainId={host.id} /> : null}
      <VoiceButtonStep theme={theme} />
      {data ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, textAlign: "center" }}>God Mode {data.version}</Text> : null}
    </ScrollView>
  );
}

function AddressSection({ tunnel }: { tunnel?: TunnelView }) {
  const client = useQueryClient();
  const toast = useToast();
  const begin = useRpc(tunnelSetupRpc);
  const unplug = useRpc(tunnelDisconnectRpc);
  const [open, setOpen] = useState(false);
  const start = useMutation({
    mutationFn: () => begin({}),
    onSuccess: (setup) => {
      if (setup.loginUrl) void openExternalUrl(setup.loginUrl);
      void client.invalidateQueries({ queryKey: STATUS_KEY });
    },
  });
  const stop = useMutation({
    mutationFn: () => unplug({}),
    onSuccess: ({ hostname }) => {
      setOpen(false);
      toast.show(hostname ? `Disconnected. ${hostname} and its tunnel stay in Cloudflare.` : "Disconnected.");
      void client.invalidateQueries({ queryKey: STATUS_KEY });
    },
  });
  const step = tunnel?.setup.step ?? "idle";
  let body;
  if (tunnel?.url) {
    const host = tunnel.hostname ?? tunnel.url;
    const state = tunnel.connected ? "Working" : tunnel.running ? "Connecting…" : "Stopped";
    body = (
      <>
        <SettingsAction
          label={`${host} · ${state}`}
          hint="Claude and ChatGPT reach this Mac here."
          error={tunnel.running ? null : "cloudflared is not running; God Mode starts it again on its own."}
          actionLabel={open ? "Done" : "Edit"}
          onPress={() => setOpen(!open)}
        />
        {open ? (
          <SettingsAction
            label="Disconnect Cloudflare"
            hint={`Stops the tunnel and forgets it on this Mac: Claude and ChatGPT cannot reach God Mode until you connect an address again. The tunnel and the ${host} record stay in your Cloudflare account; delete them there if you no longer need them. A different address later signs Claude and ChatGPT out.`}
            actionLabel={stop.isPending ? "Disconnecting…" : "Disconnect"}
            disabled={stop.isPending}
            onPress={() => stop.mutate()}
            error={stop.isError ? errorText(stop.error) : null}
          />
        ) : null}
      </>
    );
  } else if (step === "installing") {
    body = <SettingsRow label="Cloudflare" hint="Installing cloudflared…" />;
  } else if (step === "signing-in") {
    body = (
      <SettingsAction
        label="Cloudflare"
        hint="Sign in, pick your domain and press Authorize."
        actionLabel="Open again"
        onPress={() => tunnel?.setup.loginUrl && void openExternalUrl(tunnel.setup.loginUrl)}
      />
    );
  } else if (step === "creating") {
    body = <SettingsRow label="Cloudflare" hint="Creating the address…" />;
  } else {
    body = (
      <SettingsAction
        label="Cloudflare"
        hint="Needs a domain in your Cloudflare account. Press Connect, sign in, pick the domain, press Authorize. For another Cloudflare account, sign out of dash.cloudflare.com first."
        actionLabel={start.isPending ? "Starting…" : "Connect"}
        disabled={start.isPending}
        onPress={() => start.mutate()}
        error={tunnel?.setup.error ?? (start.isError ? errorText(start.error) : null)}
      />
    );
  }
  return (
    <SettingsSection title="Address">
      <SettingsCard>{body}</SettingsCard>
    </SettingsSection>
  );
}

/** One assistant: a row per connected account, and Connect for one more. The code shows only once a page asks for it. */
function AssistantSection({
  name,
  address,
  connections,
  codeWanted,
  onWaiting,
}: { name: AssistantName; address: string | null; connections: ConnectionView[]; codeWanted: boolean; onWaiting: () => void }) {
  const toast = useToast();
  const connect = useRpc(connectRpc);
  // The open Connect: its fallback code, and the moment it was pressed by the gateway's clock.
  const [pending, setPending] = useState<{ code: string; expiresAt: string; since: number } | null>(null);
  // By name, not by last use: rows that move while you aim at Edit are no good.
  const mine = connections.filter((c) => c.assistant === name).sort((a, b) => a.name.localeCompare(b.name));
  const arrived = pending !== null && mine.some((c) => Date.parse(c.connectedAt) >= pending.since);

  useEffect(() => {
    if (!arrived) return;
    setPending(null);
    toast.show(`${name} connected`);
  }, [arrived, name, toast]);

  const start = useMutation({
    mutationFn: () => connect({ assistant: name }),
    onSuccess: async (result) => {
      setPending({ code: result.code, expiresAt: result.expiresAt, since: Date.parse(result.expiresAt) - CODE_TTL_MS });
      onWaiting();
      try {
        await copyText(result.url);
        if (name === "ChatGPT") toast.show("Address copied. Paste it in ChatGPT.");
      } catch {
        // The Address row below has its own Copy; the browser opens either way.
      }
      void openExternalUrl(result.link);
    },
  });
  const freshCode = useMutation({
    mutationFn: () => connect({ assistant: name }),
    onSuccess: (result) => setPending((open) => (open ? { ...open, code: result.code, expiresAt: result.expiresAt } : open)),
  });
  const copy = async (text: string, what: string) => {
    await copyText(text);
    toast.show(`${what} copied`);
  };

  const expired = pending ? Date.parse(pending.expiresAt) < Date.now() : false;
  return (
    <SettingsSection title={name}>
      <SettingsCard>
        {mine.map((c) => (
          <ConnectionRow key={c.id} connection={c} assistant={name} />
        ))}
        <SettingsAction
          label={mine.length ? `Add a ${name} account` : `Connect ${name}`}
          hint={address ? ASSISTANTS[name].connect : "Set up the address first."}
          actionLabel={start.isPending ? "…" : "Connect"}
          disabled={!address || start.isPending}
          onPress={() => start.mutate()}
          error={start.isError ? errorText(start.error) : null}
        />
        {pending && address ? (
          <>
            <SettingsRow label="Finish in the browser" hint={ASSISTANTS[name].steps} />
            <SettingsAction label="Address" hint={address} actionLabel="Copy" onPress={() => void copy(address, "Address")} />
            {codeWanted ? (
              <SettingsAction
                label={expired ? "Code expired" : `Code ${pending.code}`}
                hint="God Mode's page in another browser or on another device asks for it. Good for five minutes and one sign-in."
                actionLabel={expired ? "New code" : "Copy"}
                disabled={freshCode.isPending}
                onPress={() => (expired ? freshCode.mutate() : void copy(pending.code, "Code"))}
              />
            ) : null}
          </>
        ) : null}
      </SettingsCard>
    </SettingsSection>
  );
}

/** A connected account: its name and use; Edit opens the name and Disconnect for this account only. */
function ConnectionRow({ connection, assistant }: { connection: ConnectionView; assistant: AssistantName }) {
  const client = useQueryClient();
  const disconnect = useRpc(disconnectRpc);
  const rename = useRpc(renameConnectionRpc);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const close = () => {
    setOpen(false);
    setDraft(null);
  };
  const end = useMutation({
    mutationFn: () => disconnect({ id: connection.id }),
    onSuccess: () => {
      close();
      void client.invalidateQueries({ queryKey: STATUS_KEY });
    },
  });
  const save = useMutation({
    mutationFn: (name: string) => rename({ id: connection.id, name }),
    onSuccess: () => {
      close();
      void client.invalidateQueries({ queryKey: STATUS_KEY });
    },
  });
  const problem = draft === null ? null : nameProblem(draft);
  const done = () => {
    if (draft !== null && !problem && draft.trim() !== connection.name) save.mutate(draft.trim());
    else if (!problem) close();
  };
  return (
    <>
      <SettingsAction
        label={connection.name}
        hint={`Connected ${ago(connection.connectedAt)} · used ${ago(connection.lastUsedAt)}`}
        actionLabel={open ? (save.isPending ? "Saving…" : "Done") : "Edit"}
        disabled={save.isPending}
        onPress={() => (open ? done() : setOpen(true))}
        error={save.isError ? errorText(save.error) : null}
      />
      {open ? (
        <>
          <SettingsInput label="Name" hint="How this account shows here." initialValue={connection.name} placeholder={assistant} onChangeText={setDraft} error={problem} />
          <SettingsAction
            label="Disconnect"
            hint={`Signs this account out of God Mode at once. ${assistant} keeps the connector: to use it again, press Connect here, then reconnect God Mode in ${assistant}.`}
            actionLabel={end.isPending ? "Disconnecting…" : "Disconnect"}
            disabled={end.isPending}
            onPress={() => end.mutate()}
            error={end.isError ? errorText(end.error) : null}
          />
        </>
      ) : null}
    </>
  );
}

// Paseo before 0.19 gives a plugin neither the app's hosts nor a host's API: the section is left out.
const MACS_SUPPORTED = typeof useHosts === "function" && typeof getPaseoClient === "function";

function macState(mac: HostSummary): string {
  switch (mac.status) {
    case "online":
      return "online";
    case "connecting":
      return "connecting…";
    case "disabled":
      return "switched off in Paseo";
    case "error":
      return "not reachable";
    default:
      return `asleep or offline${mac.lastOnlineAt ? `, last online ${ago(mac.lastOnlineAt)}` : ""}`;
  }
}

/**
 * The user's other Macs: the ones Paseo here knows and the ones connected to God Mode. Connect hands
 * God Mode's Paseo the connection this app keeps for that Mac (desktop and web only: the phone apps do
 * not let a plugin read it), and Claude and ChatGPT reach that Mac through this one from then on.
 * Disconnect removes it from God Mode's Paseo again; this app keeps its own connection to the Mac.
 */
function MacsSection({ mainId }: { mainId: string }) {
  const client = useQueryClient();
  const toast = useToast();
  const known = useHosts();
  const query = useQuery({
    queryKey: MACS_KEY,
    queryFn: () => getPaseoClient(mainId).hosts.list(),
    refetchInterval: (q) => (q.state.data?.hosts.some((h) => h.status === "connecting") ? 3000 : 10_000),
  });
  const connect = useMutation({
    mutationFn: async (mac: { serverId: string; label: string }) => {
      const storage = globalThis.localStorage;
      const connection = storage ? hostConnection(storage.getItem(APP_REGISTRY_KEY), mac.serverId) : null;
      if (!connection) throw new Error("Paseo here keeps no connection to this Mac that God Mode can use.");
      return getPaseoClient(mainId).hosts.add({ connection, label: mac.label, sourceKey: sourceKeyOf(mac.serverId) });
    },
    onSuccess: (_, mac) => {
      toast.show(`${mac.label} is connected to God Mode`);
      void client.invalidateQueries({ queryKey: MACS_KEY });
    },
  });
  const canConnect = typeof globalThis.localStorage?.getItem === "function";
  const self = query.data?.self.serverId ?? mainId;
  const registered = query.data?.hosts ?? [];
  // A registration has no server id until its Mac first answers; God Mode's source key names it till then.
  const isMac = (r: HostSummary, serverId: string) => r.serverId === serverId || r.source.key === sourceKeyOf(serverId);
  const others = known.filter((h) => h.serverId !== self);
  const rows = [
    ...others.map((h) => ({ key: h.serverId, serverId: h.serverId, label: h.label, known: true, registration: registered.find((r) => isMac(r, h.serverId)) ?? null })),
    ...registered
      .filter((r) => r.serverId !== self && !others.some((h) => isMac(r, h.serverId)))
      .map((r) => ({ key: r.registrationId, serverId: r.serverId, label: r.label ?? r.serverId ?? "A Mac", known: false, registration: r as HostSummary | null })),
  ].sort((a, b) => a.label.localeCompare(b.label));
  return (
    <SettingsSection title="Other Macs">
      <SettingsCard>
        {query.isError ? <SettingsRow label="Other Macs" error={errorText(query.error)} /> : null}
        {query.isSuccess && rows.length === 0 ? (
          <SettingsRow label="No other Mac" hint="Add your other Mac to Paseo first (Add host); then connect it to God Mode here." />
        ) : null}
        {rows.map((row) => {
          if (row.registration) {
            return <ConnectedMacRow key={row.key} mainId={mainId} label={row.label} known={row.known} registration={row.registration} />;
          }
          if (!canConnect || !row.serverId) {
            return <SettingsRow key={row.key} label={row.label} hint="Not connected to God Mode. Connect it on God Mode's screen in Paseo on this Mac." />;
          }
          const serverId = row.serverId;
          const mine = connect.variables?.serverId === serverId;
          return (
            <SettingsAction
              key={row.key}
              label={row.label}
              hint="Not connected to God Mode: Claude and ChatGPT cannot reach it yet."
              actionLabel={mine && connect.isPending ? "Connecting…" : "Connect"}
              disabled={connect.isPending}
              onPress={() => connect.mutate({ serverId, label: row.label })}
              error={mine && connect.isError ? errorText(connect.error) : null}
            />
          );
        })}
      </SettingsCard>
    </SettingsSection>
  );
}

/** A Mac connected to God Mode: its state; Edit opens Disconnect, which takes it out of God Mode's reach only. */
function ConnectedMacRow({ mainId, label, known, registration }: { mainId: string; label: string; known: boolean; registration: HostSummary }) {
  const client = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const unlink = useMutation({
    mutationFn: () => getPaseoClient(mainId).hosts.remove(registration.registrationId),
    onSuccess: () => {
      setOpen(false);
      toast.show(`${label} is disconnected from God Mode`);
      void client.invalidateQueries({ queryKey: MACS_KEY });
    },
  });
  return (
    <>
      <SettingsAction
        label={label}
        hint={`Connected to God Mode · ${macState(registration)}`}
        error={registration.status === "error" ? (registration.error?.message ?? "Paseo reports an error.") : null}
        actionLabel={open ? "Done" : "Edit"}
        onPress={() => setOpen(!open)}
      />
      {open ? (
        <SettingsAction
          label="Disconnect"
          hint={`Claude and ChatGPT stop reaching ${label} at once. ${
            known ? "It stays in Paseo, and Connect brings it back." : "Paseo here does not know this Mac, so Connect cannot bring it back."
          }`}
          actionLabel={unlink.isPending ? "Disconnecting…" : "Disconnect"}
          disabled={unlink.isPending}
          onPress={() => unlink.mutate()}
          error={unlink.isError ? errorText(unlink.error) : null}
        />
      ) : null}
    </>
  );
}
