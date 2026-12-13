import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Context } from "../src/legion/kernel/index.js";
import {
  AuthorizationDeclinedError,
  AuthorizationService,
  CredentialStore,
  LocalCredentialStore,
  createOAuthPkceFlow,
  credentialKey,
  credentialKeyId,
  credentialKeyScope,
  credentialRef,
  maskSecret,
  parseCredentialKey,
} from "../src/legion/auth/index.js";

test("credential refs and keys are validated and branded", () => {
  assert.equal(credentialRef("DEEPSEEK_API_KEY"), "DEEPSEEK_API_KEY");
  assert.throws(() => credentialRef("not-a-ref"), /must match/);
  const key = credentialKey("llm-pi-ai", "openai-codex");
  assert.equal(key, "llm-pi-ai/openai-codex");
  assert.equal(credentialKeyScope(key), "llm-pi-ai");
  assert.equal(credentialKeyId(key), "openai-codex");
  assert.equal(parseCredentialKey("llm-pi-ai/openai-codex"), key);
  assert.equal(maskSecret("sk-1234567890"), "sk-...890");
});

test("credential store resolves stored values before environment and hides secrets in listings", async () => {
  const ctx = new Context();
  const store = new CredentialStore(ctx, { env: { ENV_ONLY: "from-env" } });
  const ref = credentialRef("ENV_ONLY");
  assert.deepEqual(await store.resolve(ref), { value: "from-env", source: "env" });
  await store.set(ref, "stored");
  assert.deepEqual(await store.resolve(ref), { value: "stored", source: "store" });
  assert.equal((await store.describe(ref)).configured, true);
  await store.unset(ref);
  assert.deepEqual(await store.resolve(ref), { value: "from-env", source: "env" });

  const key = credentialKey("llm", "demo");
  await store.setRecord(key, { kind: "api-key", key: "secret-key" });
  assert.equal((await store.getRecord(key))?.kind, "api-key");
  assert.equal(await store.resolveApiKey(key), "secret-key");
  assert.deepEqual(await store.listRecords(), [{ key, kind: "api-key" }]);
  assert.equal(JSON.stringify(await store.listRecords()).includes("secret-key"), false);
  await store.deleteRecord(key);
  assert.equal(await store.getRecord(key), undefined);
});

test("authorization flows commit records and report outcomes", async () => {
  const ctx = new Context();
  const store = new CredentialStore(ctx, { env: {} });
  const auth = new AuthorizationService(ctx, store);
  const key = credentialKey("llm", "demo");
  const notices: string[] = [];
  let prompted = "";
  const dispose = auth.registerFlow({
    key,
    label: "Demo login",
    methods: [{ id: "code", label: "Enter a code" }],
    async run(session) {
      session.notify({ message: "Continue", code: "ABC" });
      prompted = await session.prompt({ message: "Code?", secret: true });
      await session.commit({ kind: "api-key", key: prompted });
    },
  });
  assert.equal(auth.list().length, 1);
  const outcome = await auth.authorize({
    key,
    interaction: {
      notify: (notice) => notices.push(notice.message),
      prompt: async () => "committed-secret",
    },
  });
  assert.equal(outcome.status, "authorized");
  assert.equal(prompted, "committed-secret");
  assert.equal(await store.resolveApiKey(key), "committed-secret");
  assert.deepEqual(notices, ["Continue"]);
  dispose();
  assert.equal(auth.list().length, 0);
});

test("declined authorization settles as cancelled", async () => {
  const ctx = new Context();
  const store = new CredentialStore(ctx, { env: {} });
  const auth = new AuthorizationService(ctx, store);
  const key = credentialKey("llm", "declined");
  auth.registerFlow({
    key,
    label: "Declined",
    methods: [{ id: "code", label: "Code" }],
    async run() {
      throw new AuthorizationDeclinedError();
    },
  });
  const outcome = await auth.authorize({
    key,
    interaction: { notify: () => {}, prompt: async () => "" },
  });
  assert.equal(outcome.status, "cancelled");
});

test("local credentials persist atomically and resolve OAuth tokens", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "ju6ix-credentials-"));
  const filePath = path.join(directory, "credentials.json");
  t.after(async () => {
    await fs.rm(directory, { recursive: true, force: true });
  });
  const ctx = new Context();
  const store = new LocalCredentialStore(ctx, { filePath, env: {} });
  await store.set(credentialRef("LOCAL_KEY"), "local-value");
  const key = credentialKey("llm", "oauth-demo");
  await store.setRecord(key, {
    kind: "oauth",
    accessToken: "access",
    refreshToken: "refresh",
    expiresAt: Date.now() + 60_000,
  });
  const reloaded = new LocalCredentialStore(ctx, { filePath, env: {} });
  assert.deepEqual(await reloaded.resolve(credentialRef("LOCAL_KEY")), {
    value: "local-value",
    source: "store",
  });
  assert.equal(await reloaded.resolveAccessToken(key), "access");
  await reloaded.setRecord(key, { kind: "oauth", accessToken: "expired", expiresAt: Date.now() - 1 });
  assert.equal(await reloaded.resolveAccessToken(key), undefined);
  const text = await fs.readFile(filePath, "utf8");
  assert.match(text, /local-value/);
  if (process.platform !== "win32") {
    const mode = (await fs.stat(filePath)).mode & 0o777;
    assert.equal(mode & 0o077, 0);
  }
});

test("PKCE authorization flow exchanges a code and commits OAuth tokens", async () => {
  const ctx = new Context();
  const store = new CredentialStore(ctx, { env: {} });
  const auth = new AuthorizationService(ctx, store);
  const key = credentialKey("llm", "pkce");
  let opened = "";
  let body = "";
  const fakeFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    body = String(init?.body ?? "");
    return new Response(JSON.stringify({
      access_token: "oauth-access",
      refresh_token: "oauth-refresh",
      expires_in: 3600,
      token_type: "Bearer",
    }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  auth.registerFlow(createOAuthPkceFlow({
    key,
    label: "PKCE demo",
    clientId: "client",
    authorizationEndpoint: "https://auth.example/authorize",
    tokenEndpoint: "https://auth.example/token",
    redirectUri: "http://127.0.0.1/callback",
    scopes: ["openid", "offline_access"],
    fetch: fakeFetch,
  }));
  const outcome = await auth.authorize({
    key,
    interaction: {
      notify: (notice) => {
        opened = notice.url ?? "";
      },
      prompt: async () => "authorization-code",
    },
  });
  assert.equal(outcome.status, "authorized");
  assert.match(opened, /code_challenge=/);
  assert.match(opened, /code_challenge_method=S256/);
  assert.match(body, /grant_type=authorization_code/);
  assert.match(body, /code_verifier=/);
  const record = await store.getRecord(key);
  assert.equal(record?.kind, "oauth");
  assert.equal(await store.resolveAccessToken(key), "oauth-access");
});
