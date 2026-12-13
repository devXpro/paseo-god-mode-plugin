import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { test } from "node:test";
import {
  ACCESS_TTL_MS,
  BROWSER_TTL_MS,
  MAX_CALLBACKS,
  MAX_NAME,
  MAX_PAGES,
  MAX_TRIES,
  MAX_UNUSED_CLIENTS,
  OAuth,
  type OAuthState,
  PAGE_TTL_MS,
  REFRESH_TTL_MS,
  SIGN_IN_TTL_MS,
  assistantFor,
  emptyState,
} from "./oauth.ts";

const ISSUER = "https://gm.example.com";
const CLAUDE = "https://claude.ai/api/mcp/auth_callback";
const CHATGPT = "https://chatgpt.com/connector_platform_oauth_redirect";
/** The secret in the cookie of the user's browser, and of somebody else's. */
const BROWSER = "the-users-browser";
const OTHER = "somebody-elses-browser";

function setup() {
  let now = Date.parse("2026-11-16T12:00:00Z");
  const saved: OAuthState[] = [];
  const state = emptyState();
  const oauth = new OAuth(state, (s) => saved.push(structuredClone(s)), () => now);
  return { oauth, state, saved, advance: (ms: number) => (now += ms) };
}

const pkce = () => {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
};

/** The sign-in page, the code and the token exchange for a registered client, as an assistant walks them. */
function signIn(oauth: OAuth, clientId: string, redirect: string, secret?: string) {
  const { verifier, challenge } = pkce();
  const page = oauth.openPage({ response_type: "code", client_id: clientId, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: "S256", state: "s1" }, BROWSER);
  assert.ok("pageId" in page);
  const { code } = oauth.newCode();
  const signed = oauth.submitCode(page.pageId, code, ISSUER, BROWSER);
  assert.ok("redirect" in signed);
  const grant = new URL(signed.redirect).searchParams.get("code") as string;
  const reply = oauth.token({ grant_type: "authorization_code", code: grant, redirect_uri: redirect, client_id: clientId, code_verifier: verifier, ...(secret ? { client_secret: secret } : {}) });
  return { reply, redirect: signed.redirect };
}

/** Registration, then the sign-in. */
function connect(oauth: OAuth, redirect = CLAUDE, method = "none") {
  const registered = oauth.register({ redirect_uris: [redirect], token_endpoint_auth_method: method });
  const clientId = registered.body.client_id as string;
  const secret = registered.body.client_secret as string | undefined;
  return { clientId, secret, ...signIn(oauth, clientId, redirect, secret) };
}

test("callbacks name the assistant; anything else is no one", () => {
  assert.equal(assistantFor(CLAUDE), "Claude");
  assert.equal(assistantFor("https://claude.com/api/mcp/auth_callback"), "Claude");
  assert.equal(assistantFor(CHATGPT), "ChatGPT");
  assert.equal(assistantFor("http://claude.ai/api/mcp/auth_callback"), null, "https only");
  assert.equal(assistantFor("https://evil.example/cb"), null);
  assert.equal(assistantFor("not a url"), null);
});

test("only the exact callback paths count, not any page on the assistant's host", () => {
  assert.equal(assistantFor("https://chat.openai.com/connector_platform_oauth_redirect"), "ChatGPT");
  assert.equal(assistantFor("https://chatgpt.com/connector/oauth/abc_DEF-123"), "ChatGPT", "ChatGPT's per-connector callback");
  for (const uri of [
    "https://claude.ai/",
    "https://claude.ai/api/mcp/auth_callback/x",
    "https://claude.ai/redirect?to=https://evil.example",
    "https://chatgpt.com/connector/oauth/",
    "https://chatgpt.com/connector/oauth/a/b",
    `${CHATGPT}?next=https://evil.example`,
    `${CLAUDE}#x`,
    "https://claude.ai:8443/api/mcp/auth_callback",
    "https://someone@claude.ai/api/mcp/auth_callback",
    "https://evil.claude.ai.example/api/mcp/auth_callback",
  ]) {
    assert.equal(assistantFor(uri), null, uri);
  }
});

test("registration takes only Claude's or ChatGPT's callbacks, and a secret only when asked for", () => {
  const { oauth } = setup();
  assert.equal(oauth.register({ redirect_uris: ["https://evil.example/cb"] }).status, 400);
  assert.equal(oauth.register({ redirect_uris: [CLAUDE, CHATGPT] }).status, 400, "one assistant per registration");
  assert.equal(oauth.register({}).status, 400);
  const open = oauth.register({ redirect_uris: [CLAUDE] });
  assert.equal(open.status, 201);
  assert.equal(open.body.client_name, "Claude");
  assert.equal(open.body.client_secret, undefined);
  const closed = oauth.register({ redirect_uris: [CHATGPT], token_endpoint_auth_method: "client_secret_post" });
  assert.equal(closed.body.client_name, "ChatGPT");
  assert.match(String(closed.body.client_secret), /^[A-Za-z0-9_-]{43}$/);
});

test("the sign-in page needs a registered client, its own callback and an S256 challenge", () => {
  const { oauth } = setup();
  const clientId = oauth.register({ redirect_uris: [CLAUDE] }).body.client_id as string;
  const base = { response_type: "code", client_id: clientId, redirect_uri: CLAUDE, code_challenge: pkce().challenge, code_challenge_method: "S256" };
  assert.ok("error" in oauth.openPage({ ...base, client_id: "gm_nobody" }, BROWSER));
  assert.ok("error" in oauth.openPage({ ...base, redirect_uri: CHATGPT }, BROWSER));
  assert.ok("error" in oauth.openPage({ ...base, code_challenge_method: "plain" }, BROWSER));
  assert.ok("error" in oauth.openPage({ ...base, code_challenge: undefined }, BROWSER));
  assert.ok("error" in oauth.openPage({ ...base, code_challenge: "x".repeat(7000) }, BROWSER), "an S256 challenge is 43 characters");
  assert.ok("error" in oauth.openPage({ ...base, state: "s".repeat(5000) }, BROWSER), "a state of kilobytes is refused");
  const page = oauth.openPage(base, BROWSER);
  assert.ok("pageId" in page && page.assistant === "Claude" && page.host === "claude.ai");
});

test("the code from Paseo signs in once; wrong codes close their page, not the code; an old or missing code never works", () => {
  const { oauth, advance } = setup();
  const clientId = oauth.register({ redirect_uris: [CLAUDE] }).body.client_id as string;
  const { challenge } = pkce();
  const open = (browser = BROWSER) => {
    const page = oauth.openPage({ response_type: "code", client_id: clientId, redirect_uri: CLAUDE, code_challenge: challenge }, browser);
    assert.ok("pageId" in page);
    return page.pageId;
  };
  const noCode = oauth.submitCode(open(), "12345678", ISSUER, BROWSER);
  assert.ok("error" in noCode && /Press Connect/.test(noCode.error), "nothing works before the user asks for a code");
  const { code } = oauth.newCode();
  const stranger = open(OTHER);
  for (let i = 1; i < MAX_TRIES; i += 1) {
    const wrong = oauth.submitCode(stranger, "00000000", ISSUER, OTHER);
    assert.ok("error" in wrong && wrong.again);
  }
  const last = oauth.submitCode(stranger, "00000000", ISSUER, OTHER);
  assert.ok("error" in last && !last.again && /Too many wrong codes/.test(last.error), "the last wrong try closes the page");
  assert.ok("error" in oauth.submitCode(stranger, code, ISSUER, OTHER), "after that even the right code is refused there");
  assert.ok("redirect" in oauth.submitCode(open(), code, ISSUER, BROWSER), "a stranger's wrong codes do not lock the user out");
  const fresh = oauth.newCode();
  advance(SIGN_IN_TTL_MS + 1);
  assert.ok("error" in oauth.submitCode(open(), fresh.code, ISSUER, BROWSER), "a code is good for five minutes");
  const good = oauth.newCode();
  const signed = oauth.submitCode(open(), ` ${good.code.slice(0, 4)} ${good.code.slice(4)} `, ISSUER, BROWSER);
  assert.ok("redirect" in signed, "spaces in the typed code do not matter");
  const back = new URL(signed.redirect);
  assert.equal(`${back.origin}${back.pathname}`, CLAUDE);
  assert.equal(back.searchParams.get("iss"), ISSUER);
  assert.ok(back.searchParams.get("code"));
  assert.ok("error" in oauth.submitCode(open(), good.code, ISSUER, BROWSER), "and only once");
});

test("the code exchange checks the client, its secret and PKCE, and opens a connection", () => {
  const { oauth } = setup();
  const done = connect(oauth);
  assert.equal(done.reply.status, 200);
  assert.equal(done.reply.body.token_type, "Bearer");
  assert.equal(done.reply.body.expires_in, ACCESS_TTL_MS / 1000);
  assert.equal(oauth.authenticate(done.reply.body.access_token as string)?.assistant, "Claude");
  assert.deepEqual(oauth.connections().map((c) => c.assistant), ["Claude"]);
  // A confidential client must bring its secret; PKCE has to match whatever the client is.
  const registered = oauth.register({ redirect_uris: [CHATGPT], token_endpoint_auth_method: "client_secret_post" });
  const { verifier, challenge } = pkce();
  const page = oauth.openPage({ response_type: "code", client_id: registered.body.client_id as string, redirect_uri: CHATGPT, code_challenge: challenge }, BROWSER);
  assert.ok("pageId" in page);
  const signed = oauth.submitCode(page.pageId, oauth.newCode().code, ISSUER, BROWSER);
  assert.ok("redirect" in signed);
  const grant = new URL(signed.redirect).searchParams.get("code") as string;
  const form = { grant_type: "authorization_code", code: grant, client_id: registered.body.client_id as string, code_verifier: verifier };
  assert.equal(oauth.token(form).status, 401, "no secret");
  assert.equal(oauth.token({ ...form, client_secret: "wrong" }).status, 401);
  assert.equal(oauth.token({ ...form, client_secret: registered.body.client_secret as string, code_verifier: "wrong" }).status, 400);
  const ok = oauth.token({ ...form, client_secret: registered.body.client_secret as string });
  assert.equal(ok.status, 200, "the grant survives a failed PKCE try only until it is used");
  assert.equal(oauth.token({ ...form, client_secret: registered.body.client_secret as string }).status, 400, "a grant is used once");
});

test("a refresh rotates; an old refresh token coming back signs that connection out", () => {
  const { oauth, advance } = setup();
  const { clientId, reply } = connect(oauth);
  const first = reply.body.refresh_token as string;
  const next = oauth.token({ grant_type: "refresh_token", refresh_token: first, client_id: clientId });
  assert.equal(next.status, 200);
  assert.notEqual(next.body.refresh_token, first);
  advance(1000);
  assert.ok(oauth.authenticate(next.body.access_token as string));
  const reused = oauth.token({ grant_type: "refresh_token", refresh_token: first, client_id: clientId });
  assert.deepEqual(reused, { status: 400, body: { error: "invalid_grant" } });
  assert.equal(oauth.authenticate(next.body.access_token as string), null, "the whole family is gone");
  assert.deepEqual(oauth.connections(), []);
  assert.equal(oauth.token({ grant_type: "refresh_token", refresh_token: next.body.refresh_token as string, client_id: clientId }).status, 400);
});

test("access tokens expire; connections are listed newest first and signed out one by one or all at once", () => {
  const { oauth, advance, state } = setup();
  const claude = connect(oauth, CLAUDE);
  advance(1000);
  const chatgpt = connect(oauth, CHATGPT);
  assert.deepEqual(oauth.connections().map((c) => c.assistant), ["ChatGPT", "Claude"]);
  oauth.authenticate(claude.reply.body.access_token as string);
  assert.deepEqual(oauth.connections().map((c) => c.assistant), ["Claude", "ChatGPT"], "last used first");
  const chatgptId = oauth.connections().find((c) => c.assistant === "ChatGPT")?.id as string;
  oauth.revoke(chatgptId);
  assert.equal(oauth.authenticate(chatgpt.reply.body.access_token as string), null);
  assert.ok(oauth.authenticate(claude.reply.body.access_token as string));
  advance(ACCESS_TTL_MS + 1);
  assert.equal(oauth.authenticate(claude.reply.body.access_token as string), null, "an hour, then a refresh");
  oauth.revoke("all");
  assert.deepEqual([oauth.connections(), Object.keys(state.tokens), Object.keys(state.clients)], [[], [], []]);
});

test("registrations nobody signed in with go after a day; tokens are stored only as hashes", () => {
  const { oauth, state, saved, advance } = setup();
  const done = connect(oauth);
  oauth.register({ redirect_uris: [CLAUDE] });
  assert.equal(Object.keys(state.clients).length, 2);
  advance(25 * 60 * 60_000);
  oauth.register({ redirect_uris: [CLAUDE] });
  assert.equal(Object.keys(state.clients).length, 2, "the unused one went, the signed-in one and the new one stay");
  assert.ok(state.clients[done.clientId]);
  const stored = JSON.stringify(saved.at(-1));
  assert.ok(!stored.includes(done.reply.body.access_token as string));
  assert.ok(!stored.includes(done.reply.body.refresh_token as string));
});

test("a link from Connect signs one browser in, and its Allow approves one connection without a code", () => {
  const { oauth, advance } = setup();
  const clientId = oauth.register({ redirect_uris: [CLAUDE] }).body.client_id as string;
  const { verifier, challenge } = pkce();
  const open = () => {
    const page = oauth.openPage({ response_type: "code", client_id: clientId, redirect_uri: CLAUDE, code_challenge: challenge, state: "s9" }, BROWSER);
    assert.ok("pageId" in page);
    return page.pageId;
  };
  const { token } = oauth.newLink("Claude");
  const opened = oauth.openLink(token);
  assert.ok(opened);
  assert.equal(opened.assistant, "Claude", "the link knows where to send the browser");
  assert.equal(oauth.openLink(token), null, "a link works once");
  assert.ok(oauth.signedIn(opened.session));
  assert.equal(oauth.signedIn(undefined), false);
  assert.equal(oauth.signedIn("forged"), false);
  assert.ok("error" in oauth.approve(open(), undefined, ISSUER, BROWSER), "Allow without the sign-in does nothing");

  const approved = oauth.approve(open(), opened.session, ISSUER, BROWSER);
  assert.ok("redirect" in approved);
  const back = new URL(approved.redirect);
  assert.deepEqual([`${back.origin}${back.pathname}`, back.searchParams.get("state"), back.searchParams.get("iss")], [CLAUDE, "s9", ISSUER]);
  const reply = oauth.token({ grant_type: "authorization_code", code: back.searchParams.get("code") as string, redirect_uri: CLAUDE, client_id: clientId, code_verifier: verifier });
  assert.equal(reply.status, 200);
  assert.deepEqual(oauth.connections().map((c) => c.name), ["Claude"]);

  assert.equal(oauth.signedIn(opened.session), false, "Allow spends the sign-in");
  const second = oauth.approve(open(), opened.session, ISSUER, BROWSER);
  assert.ok("error" in second && second.again, "another connection needs another Connect, or the code");

  const late = oauth.newLink("ChatGPT");
  advance(BROWSER_TTL_MS + 1);
  assert.equal(oauth.openLink(late.token), null, "a link is good for ten minutes");
  const idle = oauth.openLink(oauth.newLink("ChatGPT").token);
  assert.ok(idle);
  advance(BROWSER_TTL_MS + 1);
  assert.ok("error" in oauth.approve(open(), idle.session, ISSUER, BROWSER), "and the browser it signed in for ten more");
});

test("connections are named Claude, Claude 2…; a rename stays through a reconnect, which replaces the old sign-in", () => {
  const { oauth, advance } = setup();
  const first = connect(oauth, CLAUDE);
  advance(1000);
  const second = connect(oauth, CLAUDE, "client_secret_post");
  advance(1000);
  connect(oauth, CHATGPT);
  assert.deepEqual(oauth.connections().map((c) => c.name).sort(), ["ChatGPT", "Claude", "Claude 2"]);

  const id = oauth.connections().find((c) => c.name === "Claude 2")?.id as string;
  oauth.rename(id, "  Work\n\taccount ");
  assert.equal(oauth.connections().find((c) => c.id === id)?.name, "Work account", "one line, trimmed");
  oauth.rename(id, "x".repeat(MAX_NAME + 10));
  assert.equal(oauth.connections().find((c) => c.id === id)?.name, "x".repeat(MAX_NAME));
  oauth.rename(id, "Work");
  assert.throws(() => oauth.rename(id, " \n "), /Give the connection a name/);
  assert.throws(() => oauth.rename("nobody", "Home"), /no such connection/);

  advance(1000);
  const again = signIn(oauth, second.clientId, CLAUDE, second.secret);
  assert.equal(again.reply.status, 200);
  const claude = oauth.connections().filter((c) => c.assistant === "Claude");
  assert.deepEqual(claude.map((c) => c.name).sort(), ["Claude", "Work"], "still two Claude accounts, one of them renamed");
  assert.equal(oauth.authenticate(second.reply.body.access_token as string), null, "the earlier sign-in of that registration is gone");
  assert.ok(oauth.authenticate(again.reply.body.access_token as string));
  assert.ok(oauth.authenticate(first.reply.body.access_token as string), "the other account is untouched");
});

test("Disconnect keeps the registration, so the assistant signs in again with it", () => {
  const { oauth, state, advance } = setup();
  const chatgpt = connect(oauth, CHATGPT);
  oauth.revoke(oauth.connections()[0]?.id as string);
  assert.deepEqual(oauth.connections(), []);
  assert.equal(oauth.authenticate(chatgpt.reply.body.access_token as string), null);
  advance(25 * 60 * 60_000);
  oauth.register({ redirect_uris: [CLAUDE] });
  assert.ok(state.clients[chatgpt.clientId], "a registration that signed in survives the cleanup of unused ones");
  const again = signIn(oauth, chatgpt.clientId, CHATGPT);
  assert.equal(again.reply.status, 200, "ChatGPT reconnects with the client it registered once");
  assert.deepEqual(oauth.connections().map((c) => c.name), ["ChatGPT"]);
});

test("a connection that can no longer refresh leaves the list", () => {
  const { oauth, state, advance } = setup();
  const idle = connect(oauth, CLAUDE);
  advance(10 * 24 * 60 * 60_000);
  connect(oauth, CHATGPT);
  advance(REFRESH_TTL_MS - 10 * 24 * 60 * 60_000 + 1);
  assert.deepEqual(oauth.connections().map((c) => c.name), ["ChatGPT"], "Claude's refresh token ran out after 30 idle days");
  assert.ok(Object.values(state.tokens).every((t) => t.clientId !== idle.clientId), "its tokens are gone");
  assert.ok(state.clients[idle.clientId], "its registration stays for a reconnect");
});

test("a new address signs every connection out; the same address keeps them", () => {
  const { oauth, state } = setup();
  oauth.moveTo("https://gm.example.com");
  const done = connect(oauth, CLAUDE);
  oauth.moveTo("https://gm.example.com");
  assert.equal(oauth.connections().length, 1);
  oauth.moveTo("https://gm.other.org");
  assert.deepEqual(oauth.connections(), []);
  assert.equal(oauth.authenticate(done.reply.body.access_token as string), null);
  assert.deepEqual(state.clients, {}, "the assistants add the new address afresh");
  assert.equal(state.address, "https://gm.other.org");
});

test("connections from before names and addresses keep working; the oldest is named first", () => {
  const { oauth, state, advance } = setup();
  const older = connect(oauth, CLAUDE);
  advance(1000);
  const newer = connect(oauth, CLAUDE);
  const legacy: OAuthState = structuredClone(state);
  for (const client of Object.values(legacy.clients)) {
    delete client.name;
    delete client.signedInAt;
  }
  delete legacy.address;
  const restarted = new OAuth(legacy, () => {}, () => Date.parse("2026-11-16T12:00:05Z"));
  assert.deepEqual(
    Object.fromEntries(restarted.connections().map((c) => [c.name, legacy.families[c.id]?.clientId])),
    { Claude: older.clientId, "Claude 2": newer.clientId },
  );
  assert.ok(restarted.authenticate(older.reply.body.access_token as string));
  restarted.moveTo("https://gm.example.com");
  assert.equal(restarted.connections().length, 2, "the first address the gateway reports signs nobody out");
});

test("the code is wanted only once a page asks for it, until a sign-in or ten minutes", () => {
  const { oauth, advance } = setup();
  assert.equal(oauth.codeWanted(), false);
  oauth.wantCode();
  assert.equal(oauth.codeWanted(), true);
  advance(10 * 60_000 + 1);
  assert.equal(oauth.codeWanted(), false, "ten minutes, as long as the page itself");
  oauth.wantCode();
  connect(oauth, CLAUDE);
  assert.equal(oauth.codeWanted(), false, "a sign-in puts it away");
});

test("a page approved a moment ago and sent again goes the same way back, then reads as connected", () => {
  const { oauth, advance } = setup();
  const clientId = oauth.register({ redirect_uris: [CHATGPT] }).body.client_id as string;
  const { verifier, challenge } = pkce();
  const page = oauth.openPage({ response_type: "code", client_id: clientId, redirect_uri: CHATGPT, code_challenge: challenge }, BROWSER);
  assert.ok("pageId" in page);
  assert.equal(oauth.repeat(page.pageId, BROWSER), null, "nothing to repeat before an approval");
  const signed = oauth.submitCode(page.pageId, oauth.newCode().code, ISSUER, BROWSER);
  assert.ok("redirect" in signed);
  assert.deepEqual(oauth.repeat(page.pageId, BROWSER), { redirect: signed.redirect });
  assert.equal(oauth.repeat(page.pageId, OTHER), null, "never for another browser: the way back carries the code");
  assert.equal(oauth.repeat(page.pageId, undefined), null);
  const grant = new URL(signed.redirect).searchParams.get("code") as string;
  assert.equal(oauth.token({ grant_type: "authorization_code", code: grant, client_id: clientId, code_verifier: verifier }).status, 200);
  assert.deepEqual(oauth.repeat(page.pageId, BROWSER), { connected: "ChatGPT" });
  advance(5 * 60_000 + 1);
  oauth.newLink("ChatGPT");
  assert.equal(oauth.repeat(page.pageId, BROWSER), null, "only for five minutes");
});

test("a sign-in page answers only the browser that opened it, with a code or with Allow", () => {
  const { oauth } = setup();
  const clientId = oauth.register({ redirect_uris: [CLAUDE] }).body.client_id as string;
  // Somebody else opens a page with their own PKCE, then gets it in front of the user.
  const theirs = oauth.openPage({ response_type: "code", client_id: clientId, redirect_uri: CLAUDE, code_challenge: pkce().challenge }, OTHER);
  assert.ok("pageId" in theirs);
  const { code } = oauth.newCode();
  const typed = oauth.submitCode(theirs.pageId, code, ISSUER, BROWSER);
  assert.ok("error" in typed && !typed.again && /another browser/.test(typed.error), "the user's right code does nothing there");
  assert.equal(oauth.pageInfo(theirs.pageId, BROWSER), null, "and the page is not shown again with a code field");
  assert.ok("error" in oauth.submitCode(theirs.pageId, code, ISSUER, undefined), "a browser without the cookie is another browser");
  const opened = oauth.openLink(oauth.newLink("Claude").token);
  assert.ok(opened);
  assert.ok("error" in oauth.approve(theirs.pageId, opened.session, ISSUER, BROWSER), "nor does the user's Allow");
  assert.ok(oauth.signedIn(opened.session), "and the refused Allow does not spend the user's sign-in");
  assert.ok(oauth.pageInfo(theirs.pageId, OTHER), "the page still belongs to the browser that opened it");
  assert.ok("redirect" in oauth.submitCode(theirs.pageId, code, ISSUER, OTHER), "where only the code would sign in");
});

test("sign-in pages are capped: past the cap a new one waits for old ones to expire", () => {
  const { oauth, advance } = setup();
  const clientId = oauth.register({ redirect_uris: [CLAUDE] }).body.client_id as string;
  const query = { response_type: "code", client_id: clientId, redirect_uri: CLAUDE, code_challenge: pkce().challenge };
  for (let i = 0; i < MAX_PAGES; i += 1) assert.ok("pageId" in oauth.openPage(query, OTHER));
  const full = oauth.openPage(query, BROWSER);
  assert.ok("error" in full && /Too many sign-ins/.test(full.error));
  advance(PAGE_TTL_MS + 1);
  assert.ok("pageId" in oauth.openPage(query, BROWSER), "expired pages make room");
});

test("a registration names at most a few callbacks, and unused registrations are capped, oldest first", () => {
  const { oauth, state, advance } = setup();
  const many = Array.from({ length: MAX_CALLBACKS + 1 }, (_, i) => `https://chatgpt.com/connector/oauth/c${i}`);
  assert.equal(oauth.register({ redirect_uris: many }).status, 400);
  assert.equal(oauth.register({ redirect_uris: many.slice(0, MAX_CALLBACKS) }).status, 201);
  const kept = connect(oauth, CLAUDE);
  advance(1000);
  const first = oauth.register({ redirect_uris: [CLAUDE] }).body.client_id as string;
  for (let i = 0; i < MAX_UNUSED_CLIENTS + 20; i += 1) {
    advance(1000);
    oauth.register({ redirect_uris: [CHATGPT] });
  }
  const unused = Object.entries(state.clients).filter(([id]) => id !== kept.clientId);
  assert.equal(unused.length, MAX_UNUSED_CLIENTS, "a flood of registrations keeps the state small");
  assert.equal(state.clients[first], undefined, "the oldest unused registration went first");
  assert.ok(state.clients[kept.clientId], "a registration that signed in is never dropped for the cap");
});
