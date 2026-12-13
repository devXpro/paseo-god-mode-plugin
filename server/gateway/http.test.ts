// The gateway over real HTTP on a free port, the way Claude's and ChatGPT's backends walk it:
// 401 → discovery → registration → the sign-in page and code → PKCE token → /mcp → refresh.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createCallLog } from "./calllog.ts";
import { SUBMIT_ONCE, createGatewayServer } from "./http.ts";
import { OAuth, emptyState } from "./oauth.ts";

const PUBLIC = "https://gm.example.com";
const CLAUDE = "https://claude.ai/api/mcp/auth_callback";

async function gateway() {
  const oauth = new OAuth(emptyState(), () => {});
  const calls: { message: unknown; assistant: string }[] = [];
  const server = createGatewayServer(
    {
      oauth,
      publicUrl: () => PUBLIC,
      mcp: async (message, assistant) => {
        calls.push({ message, assistant });
        const m = message as { id?: number; method: string };
        return m.id === undefined ? null : { jsonrpc: "2.0", id: m.id, result: { method: m.method, assistant } };
      },
    },
    0,
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const local = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { oauth, calls, local, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

/** The cookie a sign-in page ties itself to the browser with, as the browser sends it back. */
const tie = (r: Response) => {
  const set = r.headers.get("set-cookie") ?? "";
  assert.match(set, /^__Host-gm_browser=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=600; Secure; HttpOnly; SameSite=Lax$/);
  return set.split(";")[0] as string;
};

const form = (url: string, fields: Record<string, string>, headers: Record<string, string> = {}) =>
  fetch(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", ...headers }, body: new URLSearchParams(fields).toString(), redirect: "manual" });

test("an assistant connects end to end, calls /mcp, refreshes, and a reused refresh signs it out", async (t) => {
  const g = await gateway();
  t.after(g.close);

  let r = await fetch(`${g.local}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }) });
  assert.equal(r.status, 401);
  const www = r.headers.get("www-authenticate") ?? "";
  assert.match(www, /^Bearer resource_metadata="https:\/\/gm\.example\.com\/\.well-known\/oauth-protected-resource\/mcp", scope="god-mode"$/);

  const prm = await (await fetch(`${g.local}/.well-known/oauth-protected-resource/mcp`)).json();
  assert.deepEqual([prm.resource, prm.authorization_servers], [`${PUBLIC}/mcp`, [PUBLIC]]);
  const as = await (await fetch(`${g.local}/.well-known/oauth-authorization-server`)).json();
  assert.deepEqual([as.issuer, as.registration_endpoint, as.code_challenge_methods_supported], [PUBLIC, `${PUBLIC}/register`, ["S256"]]);
  assert.equal(as.client_id_metadata_document_supported, undefined, "no CIMD: both assistants register");

  r = await fetch(`${g.local}/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ redirect_uris: ["https://evil.example/cb"] }) });
  assert.equal(r.status, 400);
  r = await fetch(`${g.local}/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "Claude", redirect_uris: [CLAUDE], token_endpoint_auth_method: "client_secret_post" }) });
  const client = await r.json();
  assert.equal(r.status, 201);

  const verifier = randomBytes(32).toString("base64url");
  const authorize = new URL(`${g.local}/authorize`);
  for (const [k, v] of Object.entries({ response_type: "code", client_id: client.client_id, redirect_uri: CLAUDE, code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", state: "xyz", resource: `${PUBLIC}/mcp` })) {
    authorize.searchParams.set(k, v);
  }
  r = await fetch(authorize);
  const browser = tie(r);
  const pageHtml = await r.text();
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("x-frame-options"), "DENY");
  assert.match(pageHtml, /<b>Claude<\/b> \(claude\.ai\) wants to control Paseo on your Mac/);
  const pageId = pageHtml.match(/name="page" value="([^"]+)"/)?.[1] as string;

  r = await form(`${g.local}/authorize`, { page: pageId, code: "12345678" }, { cookie: browser });
  assert.equal(r.status, 401, "no code was asked for yet");
  assert.match(await r.text(), /No sign-in code is open/);
  const { code } = g.oauth.newCode();
  r = await form(`${g.local}/authorize`, { page: pageId, code }, { cookie: browser, "sec-fetch-site": "same-origin", origin: PUBLIC });
  assert.equal(r.status, 302);
  const back = new URL(r.headers.get("location") as string);
  assert.deepEqual([back.origin + back.pathname, back.searchParams.get("state"), back.searchParams.get("iss")], [CLAUDE, "xyz", PUBLIC]);

  const exchange = { grant_type: "authorization_code", code: back.searchParams.get("code") as string, redirect_uri: CLAUDE, code_verifier: verifier };
  const basic = { authorization: `Basic ${Buffer.from(`${client.client_id}:${client.client_secret}`).toString("base64")}` };
  r = await form(`${g.local}/token`, exchange);
  assert.equal(r.status, 401, "a confidential client must authenticate");
  r = await form(`${g.local}/token`, exchange, basic);
  const tokens = await r.json();
  assert.equal(r.status, 200);

  const mcp = (token: string, body: unknown) =>
    fetch(`${g.local}/mcp`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  r = await mcp(tokens.access_token, { jsonrpc: "2.0", id: 2, method: "tools/list" });
  assert.deepEqual(await r.json(), { jsonrpc: "2.0", id: 2, result: { method: "tools/list", assistant: "Claude" } });
  r = await mcp(tokens.access_token, { jsonrpc: "2.0", method: "notifications/initialized" });
  assert.equal(r.status, 202);
  r = await mcp(tokens.access_token, [{ jsonrpc: "2.0", id: 3, method: "ping" }, { jsonrpc: "2.0", method: "notifications/x" }]);
  assert.deepEqual((await r.json()).map((m: { id: number }) => m.id), [3], "a batch answers its requests only");
  assert.equal((await fetch(`${g.local}/mcp`)).status, 405);

  r = await form(`${g.local}/token`, { grant_type: "refresh_token", refresh_token: tokens.refresh_token }, basic);
  const next = await r.json();
  assert.equal(r.status, 200);
  r = await form(`${g.local}/token`, { grant_type: "refresh_token", refresh_token: tokens.refresh_token }, basic);
  assert.equal(r.status, 400);
  r = await mcp(next.access_token, { jsonrpc: "2.0", id: 4, method: "ping" });
  assert.equal(r.status, 401, "a reused refresh token signs the connection out");
  assert.match(r.headers.get("www-authenticate") ?? "", /error="invalid_token"/);
  assert.deepEqual(g.calls.map((c) => c.assistant), ["Claude", "Claude", "Claude", "Claude"]);
});

test("Connect's link signs the browser in and sends it on; there the sign-in page asks only for Allow", async (t) => {
  const g = await gateway();
  t.after(g.close);

  const { token } = g.oauth.newLink("Claude");
  let r = await fetch(`${g.local}/connect/${token}`, { redirect: "manual" });
  assert.equal(r.status, 302);
  assert.equal(
    r.headers.get("location"),
    "https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=God%20Mode&connectorUrl=https%3A%2F%2Fgm.example.com%2Fmcp",
    "Claude's add-connector dialog with God Mode filled in",
  );
  const set = r.headers.get("set-cookie") ?? "";
  assert.match(set, /^__Host-gm_signin=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=600; Secure; HttpOnly; SameSite=Lax$/);
  const cookie = set.split(";")[0] as string;
  r = await fetch(`${g.local}/connect/${token}`, { redirect: "manual" });
  assert.equal(r.status, 400, "the link is spent");
  assert.equal(r.headers.get("set-cookie"), null);
  const chatgpt = g.oauth.newLink("ChatGPT");
  r = await fetch(`${g.local}/connect/${chatgpt.token}`, { redirect: "manual" });
  assert.equal(r.headers.get("location"), "https://chatgpt.com/plugins");

  r = await fetch(`${g.local}/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ redirect_uris: [CLAUDE] }) });
  const client = await r.json();
  const verifier = randomBytes(32).toString("base64url");
  const authorize = new URL(`${g.local}/authorize`);
  for (const [k, v] of Object.entries({ response_type: "code", client_id: client.client_id, redirect_uri: CLAUDE, code_challenge: createHash("sha256").update(verifier).digest("base64url"), state: "abc" })) {
    authorize.searchParams.set(k, v);
  }
  assert.equal(g.oauth.codeWanted(), false, "Paseo shows no code while no page asks for one");
  r = await fetch(authorize);
  let page = await r.text();
  assert.match(page, /name="code"/, "a browser the link did not open gets the code");
  assert.match(page, /not opened from Paseo/);
  assert.equal(g.oauth.codeWanted(), true, "and from then on Paseo shows the code");

  r = await fetch(authorize, { headers: { cookie: `other=1; ${cookie}` } });
  const browser = tie(r);
  page = await r.text();
  assert.match(page, /<b>Claude<\/b> \(claude\.ai\) wants to control Paseo on your Mac/);
  assert.match(page, /<button type="submit">Allow<\/button>/);
  assert.doesNotMatch(page, /name="code"/);
  const pageId = page.match(/name="page" value="([^"]+)"/)?.[1] as string;

  r = await form(`${g.local}/authorize`, { page: pageId, allow: "1" }, { cookie: browser });
  assert.equal(r.status, 401, "Allow from a browser without the sign-in cookie is refused");
  assert.match(await r.text(), /sign-in from Paseo ran out/);
  r = await form(`${g.local}/authorize`, { page: pageId, allow: "1" }, { cookie: `${cookie}; ${browser}` });
  assert.equal(r.status, 302);
  assert.match(r.headers.get("set-cookie") ?? "", /^__Host-gm_signin=; Path=\/; Max-Age=0;/, "the spent sign-in's cookie is cleared");
  assert.equal(g.oauth.codeWanted(), false, "a sign-in puts the code away again");
  const back = new URL(r.headers.get("location") as string);
  assert.deepEqual([back.origin + back.pathname, back.searchParams.get("state"), back.searchParams.get("iss")], [CLAUDE, "abc", PUBLIC]);
  r = await form(`${g.local}/token`, { grant_type: "authorization_code", code: back.searchParams.get("code") as string, redirect_uri: CLAUDE, client_id: client.client_id, code_verifier: verifier });
  assert.equal(r.status, 200);
  assert.deepEqual(g.oauth.connections().map((c) => c.name), ["Claude"]);

  r = await fetch(authorize, { headers: { cookie } });
  assert.match(await r.text(), /name="code"/, "one Connect, one connection");
});

test("the button presses once, and a second press of an approved page goes on to the assistant or says connected", async (t) => {
  const g = await gateway();
  t.after(g.close);
  const r0 = await fetch(`${g.local}/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ redirect_uris: [CLAUDE] }) });
  const client = await r0.json();
  const verifier = randomBytes(32).toString("base64url");
  const authorize = new URL(`${g.local}/authorize`);
  for (const [k, v] of Object.entries({ response_type: "code", client_id: client.client_id, redirect_uri: CLAUDE, code_challenge: createHash("sha256").update(verifier).digest("base64url"), state: "twice" })) {
    authorize.searchParams.set(k, v);
  }
  let r = await fetch(authorize);
  const browser = tie(r);
  const page = await r.text();
  const csp = r.headers.get("content-security-policy") ?? "";
  const script = page.match(/<script>([^<]*)<\/script>/)?.[1] as string;
  assert.equal(script, SUBMIT_ONCE, "the page carries the one script");
  assert.ok(csp.includes(`script-src 'sha256-${createHash("sha256").update(script).digest("base64")}'`), "and its CSP allows exactly that script");
  assert.doesNotMatch(csp, /unsafe-inline'[^;]*script|script-src[^;]*unsafe/, "and nothing inline besides it");
  const pageId = page.match(/name="page" value="([^"]+)"/)?.[1] as string;

  const { code } = g.oauth.newCode();
  r = await form(`${g.local}/authorize`, { page: pageId, code }, { cookie: browser });
  const first = r.headers.get("location");
  assert.equal(r.status, 302);
  r = await form(`${g.local}/authorize`, { page: pageId, code }, { cookie: browser });
  assert.equal(r.status, 302, "a second press before the assistant took the code: the same way back");
  assert.equal(r.headers.get("location"), first);
  r = await form(`${g.local}/authorize`, { page: pageId, allow: "1" });
  assert.notEqual(r.status, 302, "but never to another browser: the way back carries the code");
  assert.equal(r.headers.get("location"), null);

  const back = new URL(first as string);
  r = await form(`${g.local}/token`, { grant_type: "authorization_code", code: back.searchParams.get("code") as string, redirect_uri: CLAUDE, client_id: client.client_id, code_verifier: verifier });
  assert.equal(r.status, 200);
  r = await form(`${g.local}/authorize`, { page: pageId, allow: "1" }, { cookie: browser });
  assert.equal(r.status, 200, "once the assistant took it: no error");
  const done = await r.text();
  assert.match(done, /<h1>Connected<\/h1>/);
  assert.match(done, /Claude is connected to God Mode\. You can close this tab\./);
  assert.doesNotMatch(done, /Cannot sign in|expired/);

  r = await form(`${g.local}/authorize`, { page: "never-was", allow: "1" });
  assert.match(await r.text(), /Cannot sign in/, "a page that never was is still an error");
});

test("a sign-in form from another site is refused, and a page somebody else opened never signs the user in", async (t) => {
  const g = await gateway();
  t.after(g.close);
  const client = await (await fetch(`${g.local}/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ redirect_uris: [CLAUDE] }) })).json();
  const authorize = new URL(`${g.local}/authorize`);
  for (const [k, v] of Object.entries({ response_type: "code", client_id: client.client_id, redirect_uri: CLAUDE, code_challenge: createHash("sha256").update("their verifier").digest("base64url") })) {
    authorize.searchParams.set(k, v);
  }
  // Somebody opens a sign-in page with their own PKCE, then sends the user's browser a form for it.
  let r = await fetch(authorize);
  const theirs = tie(r);
  const pageId = (await r.text()).match(/name="page" value="([^"]+)"/)?.[1] as string;
  r = await form(`${g.local}/authorize`, { page: pageId, allow: "1" }, { "sec-fetch-site": "cross-site" });
  assert.equal(r.status, 403, "a browser says the form came from another site");
  assert.doesNotMatch(await r.text(), /name="code"/, "and no code field shows up on God Mode's own address");
  r = await form(`${g.local}/authorize`, { page: pageId, allow: "1" }, { origin: "https://evil.example" });
  assert.equal(r.status, 403);
  r = await form(`${g.local}/authorize`, { page: pageId, allow: "1" }, { origin: "null", "sec-fetch-site": "cross-site" });
  assert.equal(r.status, 403, "Origin: null says nothing; Sec-Fetch-Site still names another site");
  // A browser that sends neither header is still not the one that opened the page.
  const { code } = g.oauth.newCode();
  r = await form(`${g.local}/authorize`, { page: pageId, code });
  assert.equal(r.status, 400);
  const refused = await r.text();
  assert.match(refused, /opened in another browser/);
  assert.doesNotMatch(refused, /name="code"/);
  // The user's own page in their own browser signs in with the same code; re-sending it from elsewhere gets nothing.
  r = await fetch(authorize);
  const mine = tie(r);
  const myPage = (await r.text()).match(/name="page" value="([^"]+)"/)?.[1] as string;
  // God Mode's pages are served with Referrer-Policy: no-referrer, so a browser sends their own forms with Origin: null.
  r = await form(`${g.local}/authorize`, { page: myPage, code }, { cookie: mine, "sec-fetch-site": "same-origin", origin: "null" });
  assert.equal(r.status, 302, "God Mode's own page signs in, as a browser sends it");
  r = await form(`${g.local}/authorize`, { page: myPage, allow: "1" }, { cookie: theirs });
  assert.notEqual(r.status, 302);
  assert.equal(r.headers.get("location"), null, "the way back with the code stays with the user's browser");
});

test("a body too large is refused, and an unknown path is a 404", async (t) => {
  const g = await gateway();
  t.after(g.close);
  const big = await fetch(`${g.local}/register`, { method: "POST", headers: { "content-type": "application/json" }, body: "x".repeat(1_100_000) });
  assert.equal(big.status, 413);
  assert.equal((await fetch(`${g.local}/nothing`)).status, 404);
});

test("the call log keeps calls per assistant and answers get_logs newest first", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "god-mode-log-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let clock = Date.parse("2026-11-16T12:00:00Z");
  const log = createCallLog(join(dir, "calls.jsonl"), () => new Date((clock += 1000)));
  const claude = log.as("Claude");
  await claude.record({ tool: "list_chats", args: "{}", ok: true, durationMs: 120, output: "3 chats", error: null });
  await log.as("ChatGPT").record({ tool: "send_message", args: '{"chat":"fleet"}', ok: false, durationMs: 40, output: "", error: "Paseo is offline" });
  const all = await claude.recent({ limit: 10, errorsOnly: false });
  assert.equal(all.split("\n")[0], '2026-11-16 12:00:02 UTC ChatGPT send_message FAILED 40 ms {"chat":"fleet"}');
  assert.match(all, /12:00:01 UTC Claude list_chats ok 120 ms \{\}\n  -> 3 chats$/);
  assert.equal((await claude.recent({ limit: 10, errorsOnly: true })).split("\n").length, 2, "one failed call, two lines");
  assert.equal(await claude.recent({ limit: 10, errorsOnly: false, tool: "read_chat" }), "No calls logged yet.");
});
