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
  type TailscaleView,
  type TunnelView,
  connectRpc,
  disconnectRpc,
  renameConnectionRpc,
  statusRpc,
  tailscaleDisconnectRpc,
  tailscaleSetupRpc,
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
const funnelBusy = (tailscale?: TailscaleView) => tailscale !== undefined && ["installing", "checking", "signing-in", "approving"].includes(tailscale.setup.step);
const nameProblem = (name: string) => (!name.trim() ? "Give the connection a name." : name.trim().length > MAX_NAME ? `At most ${MAX_NAME} characters.` : null);

function ago(iso: string): string {
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`;
}

/** God Mode's screen: the address (Cloudflare or Tailscale), then one button each for Claude and ChatGPT. */
export function HomeScreen({ theme, host }: PluginSurfaceProps) {
  const status = useRpc(statusRpc);
  // While a Connect waits for its sign-in, the screen asks more often, so the new account shows up soon.
  const [waitingUntil, setWaitingUntil] = useState(0);
  const query = useQuery({
    queryKey: STATUS_KEY,
    queryFn: () => status({}),
    refetchInterval: (q) => (settingUp(q.state.data?.tunnel) || funnelBusy(q.state.data?.tailscale) || Date.now() < waitingUntil ? 2000 : 10_000),
  });
  const waiting = () => setWaitingUntil(Date.now() + 10 * 60_000);
  const data = query.data;
  const base = data?.tunnel.url ?? data?.tailscale.url ?? null;
  const address = base ? `${base}/mcp` : null;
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
      <AddressSection tunnel={data?.tunnel} tailscale={data?.tailscale} />
      <AssistantSection name="Claude" address={address} connections={data?.connections ?? []} codeWanted={data?.codeWanted ?? false} onWaiting={waiting} />
      <AssistantSection name="ChatGPT" address={address} connections={data?.connections ?? []} codeWanted={data?.codeWanted ?? false} onWaiting={waiting} />
      {MACS_SUPPORTED ? <MacsSection mainId={host.id} /> : null}
      <VoiceButtonStep theme={theme} />
      {data ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, textAlign: "center" }}>God Mode {data.version}</Text> : null}
    </ScrollView>
  );
}

/**
 * The address Claude and ChatGPT reach this Mac at, one at a time: Cloudflare on the user's own domain,
 * or Tailscale Funnel on the tailnet's ts.net name. Before either is set up, both offer Connect.
 */
function AddressSection({ tunnel, tailscale }: { tunnel?: TunnelView; tailscale?: TailscaleView }) {
  let body;
  if (tunnel?.url) body = <CloudflareAddress tunnel={tunnel} />;
  else if (tailscale?.url) body = <TailscaleAddress tailscale={tailscale} />;
  else {
    body = (
      <>
        <CloudflareSetup tunnel={tunnel} blocked={funnelBusy(tailscale)} />
        <TailscaleSetup tailscale={tailscale} blocked={settingUp(tunnel)} />
      </>
    );
  }
  return (
    <SettingsSection title="Address">
      <SettingsCard>{body}</SettingsCard>
    </SettingsSection>
  );
}

const NEW_ADDRESS_SIGNS_OUT = "A different address later signs Claude and ChatGPT out.";

/** The Cloudflare address in use: its state; Edit opens Disconnect. */
function CloudflareAddress({ tunnel }: { tunnel: TunnelView }) {
  const client = useQueryClient();
  const toast = useToast();
  const unplug = useRpc(tunnelDisconnectRpc);
  const [open, setOpen] = useState(false);
  const stop = useMutation({
    mutationFn: () => unplug({}),
    onSuccess: ({ hostname }) => {
      setOpen(false);
      toast.show(hostname ? `Disconnected. ${hostname} and its tunnel stay in Cloudflare.` : "Disconnected.");
      void client.invalidateQueries({ queryKey: STATUS_KEY });
    },
  });
  const host = tunnel.hostname ?? tunnel.url ?? "";
  const state = tunnel.connected ? "Working" : tunnel.running ? "Connecting…" : "Stopped";
  return (
    <>
      <SettingsAction
        label={`${host} · ${state}`}
        hint="Claude and ChatGPT reach this Mac here, through Cloudflare."
        error={tunnel.running ? null : "cloudflared is not running; God Mode starts it again on its own."}
        actionLabel={open ? "Done" : "Edit"}
        onPress={() => setOpen(!open)}
      />
      {open ? (
        <SettingsAction
          label="Disconnect Cloudflare"
          hint={`Stops the tunnel and forgets it on this Mac: Claude and ChatGPT cannot reach God Mode until you connect an address again. The tunnel and the ${host} record stay in your Cloudflare account; delete them there if you no longer need them. ${NEW_ADDRESS_SIGNS_OUT}`}
          actionLabel={stop.isPending ? "Disconnecting…" : "Disconnect"}
          disabled={stop.isPending}
          onPress={() => stop.mutate()}
          error={stop.isError ? errorText(stop.error) : null}
        />
      ) : null}
    </>
  );
}

/** Connect for Cloudflare: says first how cloudflared would be installed, if it is missing, and installs it only on Install. */
function CloudflareSetup({ tunnel, blocked }: { tunnel?: TunnelView; blocked: boolean }) {
  const client = useQueryClient();
  const begin = useRpc(tunnelSetupRpc);
  // How God Mode would install cloudflared, while the user decides; null otherwise.
  const [installer, setInstaller] = useState<string | null>(null);
  const start = useMutation({
    mutationFn: (install: boolean) => begin({ install }),
    onSuccess: (setup) => {
      setInstaller(setup.step === "needs-install" ? (setup.installer ?? "") : null);
      if (setup.loginUrl) void openExternalUrl(setup.loginUrl);
      void client.invalidateQueries({ queryKey: STATUS_KEY });
    },
  });
  const step = tunnel?.setup.step ?? "idle";
  if (step === "installing") return <SettingsRow label="Cloudflare" hint="Installing cloudflared…" />;
  if (step === "signing-in") {
    return (
      <SettingsAction
        label="Cloudflare"
        hint="Sign in, pick your domain and press Authorize."
        actionLabel="Open again"
        onPress={() => tunnel?.setup.loginUrl && void openExternalUrl(tunnel.setup.loginUrl)}
      />
    );
  }
  if (step === "creating") return <SettingsRow label="Cloudflare" hint="Creating the address…" />;
  if (installer !== null) {
    return (
      <>
        <SettingsAction
          label="Install cloudflared?"
          hint={`${installer} Then you sign in to Cloudflare.`}
          actionLabel={start.isPending ? "Installing…" : "Install"}
          disabled={start.isPending}
          onPress={() => start.mutate(true)}
          error={start.isError ? errorText(start.error) : null}
        />
        <SettingsAction label="Not now" hint="Nothing is installed." actionLabel="Cancel" disabled={start.isPending} onPress={() => setInstaller(null)} />
      </>
    );
  }
  return (
    <SettingsAction
      label="Cloudflare"
      hint="Your own domain in Cloudflare, such as gm.example.com. Press Connect, sign in, pick the domain, press Authorize. For another Cloudflare account, sign out of dash.cloudflare.com first."
      actionLabel={start.isPending ? "Starting…" : "Connect"}
      disabled={blocked || start.isPending}
      onPress={() => start.mutate(false)}
      error={tunnel?.setup.error ?? (start.isError ? errorText(start.error) : null)}
    />
  );
}

/** A Tailscale step in progress, while connecting and while turning on again; null when none is. */
function TailscaleProgress({ setup }: { setup: TailscaleView["setup"] }) {
  if (setup.step === "installing") return <SettingsRow label="Tailscale" hint="Installing Tailscale…" />;
  if (setup.step === "checking") return <SettingsRow label="Tailscale" hint="Setting up Tailscale…" />;
  if (setup.step === "signing-in") {
    return (
      <SettingsAction
        label="Sign in to Tailscale"
        hint="Tailscale's page adds God Mode's machine to your tailnet. Sign in there, then come back here."
        actionLabel="Open"
        onPress={() => setup.loginUrl && void openExternalUrl(setup.loginUrl)}
      />
    );
  }
  if (setup.step === "approving") {
    return (
      <SettingsAction
        label="Allow Funnel"
        hint="Allow Funnel on Tailscale's page, then come back here."
        actionLabel="Open"
        onPress={() => setup.approveUrl && void openExternalUrl(setup.approveUrl)}
      />
    );
  }
  return null;
}

/** The Tailscale address in use: its state, Turn on for an address that stopped working, and Disconnect under Edit. */
function TailscaleAddress({ tailscale }: { tailscale: TailscaleView }) {
  const client = useQueryClient();
  const toast = useToast();
  const begin = useRpc(tailscaleSetupRpc);
  const unplug = useRpc(tailscaleDisconnectRpc);
  const [open, setOpen] = useState(false);
  const again = useMutation({
    mutationFn: () => begin({}),
    onSuccess: (setup) => {
      const link = setup.loginUrl ?? setup.approveUrl;
      if (link) void openExternalUrl(link);
      void client.invalidateQueries({ queryKey: STATUS_KEY });
    },
  });
  const stop = useMutation({
    mutationFn: () => unplug({}),
    onSuccess: ({ hostname, left, own }) => {
      setOpen(false);
      if (own) toast.show("Disconnected. Remove the machine god-mode in Tailscale's admin console if you no longer need it.");
      else toast.show(left && hostname ? `Disconnected. Tailscale could not be asked: turn off the funnel for ${hostname} in Tailscale.` : "Disconnected.");
      void client.invalidateQueries({ queryKey: STATUS_KEY });
    },
  });
  const busy = funnelBusy(tailscale);
  const host = (tailscale.url ?? "").replace(/^https:\/\//, "");
  const disconnectHint = tailscale.own
    ? `Turns off God Mode's funnel, signs God Mode's own Tailscale out and deletes it on this Mac: Claude and ChatGPT cannot reach God Mode until you connect an address again. The machine god-mode stays listed in your Tailscale admin console; remove it there if you no longer need it. ${NEW_ADDRESS_SIGNS_OUT}`
    : `Turns off God Mode's funnel in Tailscale and forgets the address on this Mac: Claude and ChatGPT cannot reach God Mode until you connect an address again. Tailscale itself stays as it is. ${NEW_ADDRESS_SIGNS_OUT}`;
  return (
    <>
      <SettingsAction
        label={`${host} · ${tailscale.connected ? "Working" : "Not working"}`}
        hint={tailscale.own ? "Claude and ChatGPT reach this Mac here, through Tailscale Funnel on God Mode's own Tailscale." : "Claude and ChatGPT reach this Mac here, through Tailscale Funnel."}
        error={tailscale.connected ? null : tailscale.problem}
        actionLabel={open ? "Done" : "Edit"}
        onPress={() => setOpen(!open)}
      />
      <TailscaleProgress setup={tailscale.setup} />
      {!tailscale.connected && !busy ? (
        <SettingsAction
          label="Turn the address on again"
          hint="God Mode asks Tailscale for this address again."
          actionLabel={again.isPending ? "Turning on…" : "Turn on"}
          disabled={again.isPending}
          onPress={() => again.mutate()}
          error={tailscale.setup.error ?? (again.isError ? errorText(again.error) : null)}
        />
      ) : null}
      {open ? (
        <SettingsAction
          label="Disconnect Tailscale"
          hint={disconnectHint}
          actionLabel={stop.isPending ? "Disconnecting…" : "Disconnect"}
          disabled={stop.isPending}
          onPress={() => stop.mutate()}
          error={stop.isError ? errorText(stop.error) : null}
        />
      ) : null}
    </>
  );
}

/**
 * Connect for Tailscale: uses the Tailscale installed here; without one, says first how God Mode would
 * install its own and installs it only on Install. Opens Tailscale's pages to sign in and to allow Funnel.
 */
function TailscaleSetup({ tailscale, blocked }: { tailscale?: TailscaleView; blocked: boolean }) {
  const client = useQueryClient();
  const begin = useRpc(tailscaleSetupRpc);
  // How God Mode would install its own Tailscale, while the user decides; null otherwise.
  const [installer, setInstaller] = useState<string | null>(null);
  const start = useMutation({
    mutationFn: (install: boolean) => begin({ install }),
    onSuccess: (setup) => {
      setInstaller(setup.step === "needs-install" ? (setup.installer ?? "") : null);
      const link = setup.loginUrl ?? setup.approveUrl;
      if (link) void openExternalUrl(link);
      void client.invalidateQueries({ queryKey: STATUS_KEY });
    },
  });
  if (tailscale && funnelBusy(tailscale)) return <TailscaleProgress setup={tailscale.setup} />;
  if (installer !== null) {
    return (
      <>
        <SettingsAction
          label="Install Tailscale?"
          hint={installer}
          actionLabel={start.isPending ? "Installing…" : "Install"}
          disabled={start.isPending}
          onPress={() => start.mutate(true)}
          error={start.isError ? errorText(start.error) : null}
        />
        <SettingsAction label="Not now" hint="Nothing is installed." actionLabel="Cancel" disabled={start.isPending} onPress={() => setInstaller(null)} />
      </>
    );
  }
  return (
    <SettingsAction
      label="Tailscale"
      hint="No domain needed: a name in your tailnet, such as god-mode.tail1234.ts.net, public through Tailscale Funnel. God Mode uses the Tailscale installed here; without one it runs its own, after asking. The first time, you sign in to Tailscale and allow Funnel."
      actionLabel={start.isPending ? "Starting…" : "Connect"}
      disabled={blocked || start.isPending}
      onPress={() => start.mutate(false)}
      error={tailscale?.setup.error ?? (start.isError ? errorText(start.error) : null)}
    />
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
