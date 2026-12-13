// OAuth 2.1 for one user and two assistants. Claude and ChatGPT register themselves (dynamic client
// registration, accepted only with their own callbacks). The user approves a sign-in with one click in
// a browser that God Mode's Connect button in Paseo opened, or, in any other browser, with a short code
// that God Mode's screen shows. A sign-in page answers only the browser that opened it, so its way back,
// which carries the authorization code, never goes to anyone else. Every token is kept as a hash. A
// refresh token is spent on use; one that comes back again revokes everything issued from the same sign-in.
import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

export type Assistant = "Claude" | "ChatGPT";

export const SCOPE = "god-mode";
export const ACCESS_TTL_MS = 60 * 60_000;
export const REFRESH_TTL_MS = 30 * 24 * 60 * 60_000;
export const SIGN_IN_TTL_MS = 5 * 60_000;
/** Wrong codes one sign-in page takes before it is closed. The code itself stays good for the user's own page. */
export const MAX_TRIES = 5;
/** How long the link from Connect, and then the browser it signed in, can approve a connection. */
export const BROWSER_TTL_MS = 10 * 60_000;
export const MAX_NAME = 40;
export const PAGE_TTL_MS = 10 * 60_000;
/** Sign-in pages open at once. A flood waits for them to expire instead of growing memory or guessing the code. */
export const MAX_PAGES = 100;
/** Callbacks one registration may name: Claude registers one, ChatGPT one or two. */
export const MAX_CALLBACKS = 10;
/** Registrations nobody signed in with that are kept; past this the oldest go, so a flood cannot grow the state. */
export const MAX_UNUSED_CLIENTS = 50;
const GRANT_TTL_MS = 5 * 60_000;
// A registration nobody signed in with is dropped after a day: every connect attempt registers anew.
const UNUSED_CLIENT_MS = 24 * 60 * 60_000;
// An S256 challenge is the base64url of a SHA-256: 43 characters, nothing else.
const S256_CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const MAX_STATE = 4096;
const MAX_SCOPE = 512;
const FOREIGN_PAGE = "This sign-in page was opened in another browser. Start connecting again from Claude or ChatGPT, in this browser.";
const PAGE_LOCKED = "Too many wrong codes on this page. Start connecting again from Claude or ChatGPT.";

export type AuthMethod = "none" | "client_secret_post" | "client_secret_basic";

export interface Client {
  assistant: Assistant;
  redirectUris: string[];
  authMethod: AuthMethod;
  secretHash: string | null;
  createdAt: string;
  /** The first sign-in. A registration that signed in is kept after Disconnect: its assistant reconnects with it. */
  signedInAt?: string;
  /** The connection's name on God Mode's screen, given at the first sign-in. */
  name?: string;
}

export interface Token {
  kind: "access" | "refresh";
  clientId: string;
  family: string;
  scope: string;
  expiresAt: number;
  used?: boolean;
}

/** One sign-in: the tokens issued from it and their refreshes. */
export interface Family {
  clientId: string;
  assistant: Assistant;
  createdAt: string;
  lastUsedAt: string;
}

export interface OAuthState {
  clients: Record<string, Client>;
  tokens: Record<string, Token>;
  families: Record<string, Family>;
  /** The public address the connections were made at. */
  address?: string;
}

export interface Connection {
  id: string;
  assistant: Assistant;
  name: string;
  connectedAt: string;
  lastUsedAt: string;
}

export interface Reply {
  status: number;
  body: Record<string, unknown>;
}

interface Page {
  clientId: string;
  redirectUri: string;
  state: string | undefined;
  challenge: string;
  scope: string;
  expiresAt: number;
  /** The hash of the browser that opened the page: no other browser can submit it. */
  browser: string;
  /** Wrong codes typed on this page. */
  tries: number;
}

export const emptyState = (): OAuthState => ({ clients: {}, tokens: {}, families: {} });

const sha = (value: string) => createHash("sha256").update(value).digest("base64url");
const random = (bytes = 32) => randomBytes(bytes).toString("base64url");
const same = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/**
 * Which assistant a callback belongs to, or null for anything else. Only the exact callbacks count:
 * Claude's on claude.ai or claude.com, ChatGPT's two on chatgpt.com or chat.openai.com.
 */
export function assistantFor(uri: string): Assistant | null {
  try {
    const url = new URL(uri);
    if (url.protocol !== "https:" || url.port || url.username || url.password || url.search || url.hash) return null;
    if ((url.hostname === "claude.ai" || url.hostname === "claude.com") && url.pathname === "/api/mcp/auth_callback") return "Claude";
    if (
      (url.hostname === "chatgpt.com" || url.hostname === "chat.openai.com") &&
      (url.pathname === "/connector_platform_oauth_redirect" || /^\/connector\/oauth\/[A-Za-z0-9_-]{1,128}$/.test(url.pathname))
    ) {
      return "ChatGPT";
    }
    return null;
  } catch {
    return null;
  }
}

/** A connection name as the user typed it: one line, trimmed, at most MAX_NAME characters; null if empty. */
export function cleanName(name: string): string | null {
  const clean = name.replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim().slice(0, MAX_NAME).trim();
  return clean || null;
}

export class OAuth {
  private signIn: { code: string; expiresAt: number } | null = null;
  /** Until when a sign-in page that asks for the code is open somewhere: only then does Paseo show the code. */
  private codeAskedUntil = 0;
  private readonly pages = new Map<string, Page>();
  private readonly grants = new Map<string, Page>();
  /** Links from Connect, by hash: where to send the browser, until when. */
  private readonly links = new Map<string, { assistant: Assistant; expiresAt: number }>();
  /** Browsers a link signed in, by the hash of their cookie: until when they can approve. */
  private readonly browsers = new Map<string, number>();
  /** Pages already approved, for a second press of the button in the same browser: where the first one went, and its grant. */
  private readonly done = new Map<string, { redirect: string; grant: string; assistant: Assistant; expiresAt: number; browser: string }>();
  private readonly state: OAuthState;
  private readonly save: (state: OAuthState) => void;
  private readonly now: () => number;

  constructor(state: OAuthState, save: (state: OAuthState) => void, now: () => number = Date.now) {
    this.state = state;
    this.save = save;
    this.now = now;
    // Connections from before names and kept registrations: each gets both, oldest first.
    for (const family of Object.values(state.families).sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
      const client = state.clients[family.clientId];
      if (!client) continue;
      client.signedInAt ??= family.createdAt;
      client.name ??= this.freeName(client.assistant, family.clientId);
    }
    this.prune();
  }

  /** A fresh sign-in code for the screen in Paseo. It replaces the previous one. */
  newCode(): { code: string; expiresAt: string } {
    const code = String(randomInt(10_000_000, 100_000_000));
    this.signIn = { code, expiresAt: this.now() + SIGN_IN_TTL_MS };
    return { code, expiresAt: new Date(this.signIn.expiresAt).toISOString() };
  }

  /** The secret of a link that Connect opens in the browser: good once, for BROWSER_TTL_MS. */
  newLink(assistant: Assistant): { token: string; expiresAt: string } {
    this.sweep();
    const token = random();
    const expiresAt = this.now() + BROWSER_TTL_MS;
    this.links.set(sha(token), { assistant, expiresAt });
    return { token, expiresAt: new Date(expiresAt).toISOString() };
  }

  /** Spends a link: a session for the browser's cookie and the assistant to send it to, or null. */
  openLink(token: string): { session: string; assistant: Assistant } | null {
    const key = sha(token);
    const link = this.links.get(key);
    this.links.delete(key);
    if (!link || link.expiresAt < this.now()) return null;
    const session = random();
    this.browsers.set(sha(session), this.now() + BROWSER_TTL_MS);
    return { session, assistant: link.assistant };
  }

  /** A sign-in page in a browser the link did not open asks for the code: Paseo's screen shows it from now on. */
  wantCode(): void {
    this.codeAskedUntil = this.now() + PAGE_TTL_MS;
  }

  /** Whether some sign-in page asked for the code and nobody has signed in since. */
  codeWanted(): boolean {
    return this.codeAskedUntil >= this.now();
  }

  /** Whether a cookie belongs to a browser that a link signed in and that has not approved yet. */
  signedIn(session: string | undefined): boolean {
    const until = session ? this.browsers.get(sha(session)) : undefined;
    return until !== undefined && until >= this.now();
  }

  register(meta: unknown): Reply {
    const body = (meta ?? {}) as { redirect_uris?: unknown; token_endpoint_auth_method?: unknown };
    const uris = Array.isArray(body.redirect_uris) ? body.redirect_uris.map(String) : [];
    if (uris.length > MAX_CALLBACKS) {
      return { status: 400, body: { error: "invalid_redirect_uri", error_description: `At most ${MAX_CALLBACKS} callbacks per registration.` } };
    }
    const assistants = new Set(uris.map(assistantFor));
    if (!uris.length || assistants.has(null) || assistants.size !== 1) {
      return { status: 400, body: { error: "invalid_redirect_uri", error_description: "Only Claude's and ChatGPT's callbacks are accepted." } };
    }
    const assistant = [...assistants][0] as Assistant;
    const asked = String(body.token_endpoint_auth_method ?? "none");
    const authMethod: AuthMethod = asked === "client_secret_post" || asked === "client_secret_basic" ? asked : "none";
    const secret = authMethod === "none" ? null : random();
    const id = `gm_${random(12)}`;
    this.dropUnusedClients();
    this.state.clients[id] = { assistant, redirectUris: uris, authMethod, secretHash: secret ? sha(secret) : null, createdAt: new Date(this.now()).toISOString() };
    this.save(this.state);
    return {
      status: 201,
      body: {
        client_id: id,
        client_id_issued_at: Math.floor(this.now() / 1000),
        ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
        client_name: assistant,
        redirect_uris: uris,
        token_endpoint_auth_method: authMethod,
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        scope: SCOPE,
      },
    };
  }

  /**
   * The sign-in page for an authorization request, or why there is none. `browser` is the secret in the
   * cookie of the browser asking: only that browser can submit the page.
   */
  openPage(query: Record<string, string | undefined>, browser: string): { pageId: string; assistant: Assistant; host: string } | { error: string } {
    const client = query.client_id ? this.state.clients[query.client_id] : undefined;
    if (!client) return { error: "This connection is not registered. Remove it in the app and add it again." };
    if (!query.redirect_uri || !client.redirectUris.includes(query.redirect_uri)) return { error: "This callback was not registered for the connection." };
    if (query.response_type !== "code" || !S256_CHALLENGE.test(query.code_challenge ?? "") || (query.code_challenge_method ?? "S256") !== "S256") {
      return { error: "The request needs response_type=code and an S256 PKCE challenge." };
    }
    if ((query.state ?? "").length > MAX_STATE || (query.scope ?? "").length > MAX_SCOPE) return { error: "The request is too long." };
    this.sweep();
    if (this.pages.size >= MAX_PAGES) return { error: "Too many sign-ins are open at once. Try again in ten minutes." };
    const pageId = random(16);
    this.pages.set(pageId, {
      clientId: query.client_id as string,
      redirectUri: query.redirect_uri,
      state: query.state,
      challenge: query.code_challenge as string,
      scope: query.scope || SCOPE,
      expiresAt: this.now() + PAGE_TTL_MS,
      browser: sha(browser),
      tries: 0,
    });
    return { pageId, assistant: client.assistant, host: new URL(query.redirect_uri).hostname };
  }

  /** Who a page signs in, for showing it again in the browser that opened it; null for any other browser. */
  pageInfo(pageId: string, browser: string | undefined): { assistant: Assistant; host: string } | null {
    const page = this.pages.get(pageId);
    if (!page || page.expiresAt < this.now() || !this.openedBy(page.browser, browser)) return null;
    const client = this.state.clients[page.clientId];
    return client ? { assistant: client.assistant, host: new URL(page.redirectUri).hostname } : null;
  }

  /** The code the user typed: on success, where to send the browser back with an authorization code. */
  submitCode(pageId: string, code: string, issuer: string, browser: string | undefined): { redirect: string } | { error: string; again: boolean } {
    const page = this.pages.get(pageId);
    if (!page || page.expiresAt < this.now()) return { error: "This page expired. Start connecting again.", again: false };
    if (!this.openedBy(page.browser, browser)) return { error: FOREIGN_PAGE, again: false };
    if (page.tries >= MAX_TRIES) return { error: PAGE_LOCKED, again: false };
    const signIn = this.signIn;
    if (!signIn || signIn.expiresAt < this.now()) return { error: "No sign-in code is open. Press Connect in God Mode in Paseo for a new one.", again: true };
    if (!same(code.replace(/\D/g, ""), signIn.code)) {
      page.tries += 1;
      const left = MAX_TRIES - page.tries;
      return left > 0 ? { error: `Wrong code. ${left} ${left === 1 ? "try" : "tries"} left.`, again: true } : { error: PAGE_LOCKED, again: false };
    }
    this.signIn = null;
    return this.grant(pageId, page, issuer);
  }

  /** Allow, in a browser a link from Connect signed in: the same as a right code, and it spends that sign-in. */
  approve(pageId: string, session: string | undefined, issuer: string, browser: string | undefined): { redirect: string } | { error: string; again: boolean } {
    const page = this.pages.get(pageId);
    if (!page || page.expiresAt < this.now()) return { error: "This page expired. Start connecting again.", again: false };
    if (!this.openedBy(page.browser, browser)) return { error: FOREIGN_PAGE, again: false };
    if (!session || !this.signedIn(session)) {
      return { error: "The sign-in from Paseo ran out. Enter the code God Mode shows in Paseo, or press Connect there again.", again: true };
    }
    this.browsers.delete(sha(session));
    return this.grant(pageId, page, issuer);
  }

  /**
   * A page approved a moment ago and submitted again from the browser that approved it (a second press
   * while the browser was leaving): the same way back while the assistant has not taken its grant, then
   * that it is connected. Null otherwise, and always for another browser: the way back carries the code.
   */
  repeat(pageId: string, browser: string | undefined): { redirect: string } | { connected: Assistant } | null {
    const page = this.done.get(pageId);
    if (!page || page.expiresAt < this.now() || !this.openedBy(page.browser, browser)) return null;
    return this.grants.has(page.grant) ? { redirect: page.redirect } : { connected: page.assistant };
  }

  token(form: Record<string, string | undefined>, basic?: { id: string; secret: string }): Reply {
    const clientId = basic?.id ?? form.client_id ?? "";
    const secret = basic?.secret ?? form.client_secret;
    const client = this.state.clients[clientId];
    if (!client || (client.secretHash && !(secret && same(sha(secret), client.secretHash)))) return { status: 401, body: { error: "invalid_client" } };
    if (form.grant_type === "authorization_code") {
      const key = sha(form.code ?? "");
      const grant = this.grants.get(key);
      if (!grant || grant.expiresAt < this.now() || grant.clientId !== clientId) return { status: 400, body: { error: "invalid_grant" } };
      if (form.redirect_uri && form.redirect_uri !== grant.redirectUri) return { status: 400, body: { error: "invalid_grant", error_description: "redirect_uri mismatch" } };
      if (sha(form.code_verifier ?? "") !== grant.challenge) return { status: 400, body: { error: "invalid_grant", error_description: "PKCE verification failed" } };
      this.grants.delete(key);
      const at = new Date(this.now()).toISOString();
      client.signedInAt ??= at;
      client.name ??= this.freeName(client.assistant, clientId);
      // One sign-in per registration: signing in again (a reconnect) replaces the earlier one.
      for (const [id, family] of Object.entries(this.state.families)) if (family.clientId === clientId) this.drop(id);
      const family = random(9);
      this.state.families[family] = { clientId, assistant: client.assistant, createdAt: at, lastUsedAt: at };
      return this.issue(clientId, grant.scope, family);
    }
    if (form.grant_type === "refresh_token") {
      const record = this.state.tokens[sha(form.refresh_token ?? "")];
      if (!record || record.kind !== "refresh" || record.clientId !== clientId || record.expiresAt < this.now()) return { status: 400, body: { error: "invalid_grant" } };
      if (record.used) {
        this.revoke(record.family);
        return { status: 400, body: { error: "invalid_grant" } };
      }
      record.used = true;
      return this.issue(clientId, record.scope, record.family);
    }
    return { status: 400, body: { error: "unsupported_grant_type" } };
  }

  /** Who an access token belongs to, or null. */
  authenticate(bearer: string): { assistant: Assistant; family: string } | null {
    const record = this.state.tokens[sha(bearer)];
    if (!record || record.kind !== "access" || record.expiresAt < this.now()) return null;
    const family = this.state.families[record.family];
    if (!family) return null;
    family.lastUsedAt = new Date(this.now()).toISOString();
    return { assistant: family.assistant, family: record.family };
  }

  /** The live connections, last used first. One whose refresh token ran out can never refresh again: it is gone. */
  connections(): Connection[] {
    if (this.prune()) this.save(this.state);
    return Object.entries(this.state.families)
      .map(([id, f]) => ({ id, assistant: f.assistant, name: this.state.clients[f.clientId]?.name ?? f.assistant, connectedAt: f.createdAt, lastUsedAt: f.lastUsedAt }))
      .sort((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt));
  }

  /** Renames a connection: the name stays with its registration, so a reconnect keeps it. */
  rename(id: string, name: string): void {
    const family = this.state.families[id];
    const client = family ? this.state.clients[family.clientId] : undefined;
    if (!client) throw new Error("There is no such connection.");
    const clean = cleanName(name);
    if (!clean) throw new Error("Give the connection a name.");
    client.name = clean;
    this.save(this.state);
  }

  /**
   * Signs out one connection, or every one with "all". One connection keeps its registration, so its
   * assistant can sign in again with it; "all" drops the registrations too.
   */
  revoke(id: string): void {
    const families = id === "all" ? Object.keys(this.state.families) : [id];
    for (const family of families) this.drop(family);
    if (id === "all") this.state.clients = {};
    this.save(this.state);
  }

  /**
   * The public address Claude and ChatGPT reach God Mode at. Connections made at another address point at
   * one that no longer leads here, so a new address signs every connection out; the same address keeps them.
   */
  moveTo(address: string): void {
    if (this.state.address === address) return;
    const before = this.state.address;
    this.state.address = address;
    if (before !== undefined) this.revoke("all");
    else this.save(this.state);
  }

  /** Persists last-used times; the gateway calls it now and then rather than on every request. */
  flush(): void {
    this.save(this.state);
  }

  private grant(pageId: string, page: Page, issuer: string): { redirect: string } {
    this.pages.delete(pageId);
    this.codeAskedUntil = 0;
    const grant = random();
    const expiresAt = this.now() + GRANT_TTL_MS;
    this.grants.set(sha(grant), { ...page, expiresAt });
    const back = new URL(page.redirectUri);
    back.searchParams.set("code", grant);
    if (page.state !== undefined) back.searchParams.set("state", page.state);
    back.searchParams.set("iss", issuer);
    const assistant = this.state.clients[page.clientId]?.assistant;
    if (assistant) this.done.set(pageId, { redirect: back.toString(), grant: sha(grant), assistant, expiresAt, browser: page.browser });
    return { redirect: back.toString() };
  }

  /** Whether the browser asking is the one a page was opened in. */
  private openedBy(hash: string, browser: string | undefined): boolean {
    return browser !== undefined && same(hash, sha(browser));
  }

  private issue(clientId: string, scope: string, family: string): Reply {
    const access = random();
    const refresh = random();
    const now = this.now();
    this.state.tokens[sha(access)] = { kind: "access", clientId, family, scope, expiresAt: now + ACCESS_TTL_MS };
    this.state.tokens[sha(refresh)] = { kind: "refresh", clientId, family, scope, expiresAt: now + REFRESH_TTL_MS };
    this.prune();
    this.save(this.state);
    return { status: 200, body: { access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL_MS / 1000, refresh_token: refresh, scope } };
  }

  /** A sign-in and its tokens. */
  private drop(family: string): void {
    for (const [key, token] of Object.entries(this.state.tokens)) if (token.family === family) delete this.state.tokens[key];
    delete this.state.families[family];
  }

  /**
   * Drops expired tokens, then every sign-in with nothing left to call or refresh with: no live access
   * token and no unspent refresh token. Says whether anything went.
   */
  private prune(): boolean {
    const now = this.now();
    let changed = false;
    for (const [key, token] of Object.entries(this.state.tokens)) {
      if (token.expiresAt < now) {
        delete this.state.tokens[key];
        changed = true;
      }
    }
    const alive = new Set(Object.values(this.state.tokens).filter((t) => t.kind === "access" || !t.used).map((t) => t.family));
    for (const family of Object.keys(this.state.families)) {
      if (!alive.has(family)) {
        this.drop(family);
        changed = true;
      }
    }
    return changed;
  }

  /** "Claude", then "Claude 2", "Claude 3"…: the first name no other live connection of that assistant has. */
  private freeName(assistant: Assistant, clientId: string): string {
    const taken = new Set(
      Object.values(this.state.families)
        .filter((f) => f.assistant === assistant && f.clientId !== clientId)
        .map((f) => this.state.clients[f.clientId]?.name),
    );
    for (let n = 1; ; n += 1) {
      const name = n === 1 ? assistant : `${assistant} ${n}`;
      if (!taken.has(name)) return name;
    }
  }

  /** Forgets pages, grants, links and signed-in browsers that ran out. */
  private sweep(): void {
    const now = this.now();
    for (const [key, page] of this.pages) if (page.expiresAt < now) this.pages.delete(key);
    for (const [key, grant] of this.grants) if (grant.expiresAt < now) this.grants.delete(key);
    for (const [key, link] of this.links) if (link.expiresAt < now) this.links.delete(key);
    for (const [key, until] of this.browsers) if (until < now) this.browsers.delete(key);
    for (const [key, page] of this.done) if (page.expiresAt < now) this.done.delete(key);
  }

  /** Before a new registration: unused ones older than a day go, and the oldest of the rest past the limit. */
  private dropUnusedClients(): void {
    const used = new Set(Object.values(this.state.families).map((f) => f.clientId));
    const cutoff = this.now() - UNUSED_CLIENT_MS;
    const unused = Object.entries(this.state.clients)
      .filter(([id, client]) => !used.has(id) && !client.signedInAt)
      .sort(([, a], [, b]) => a.createdAt.localeCompare(b.createdAt));
    const over = unused.length - (MAX_UNUSED_CLIENTS - 1);
    unused.forEach(([id, client], index) => {
      if (index < over || Date.parse(client.createdAt) < cutoff) delete this.state.clients[id];
    });
  }
}
