import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Context } from "../src/legion/kernel/index.js";
import { SandboxPolicyService } from "../src/legion/sandbox/index.js";
import { SecretRedactor } from "../src/legion/sandbox/index.js";

test("sandbox policy gates executables, destructive commands, network, and roots", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ju6ix-sandbox-"));
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), "ju6ix-sandbox-outside-"));
  t.after(async () => {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(outside, { recursive: true, force: true });
  });
  const policy = new SandboxPolicyService(new Context(), {
    allowedExecutables: ["git", "echo"],
    deniedExecutables: ["rm"],
    network: "loopback",
  });
  assert.equal(policy.assessCommand("git status").allowed, true);
  assert.equal(policy.assessCommand("rm -rf .").allowed, false);
  assert.equal(policy.assessCommand("curl https://example.com").allowed, false);
  assert.equal(policy.assessCommand("git push --force").allowed, false);
  assert.equal(policy.assessUrl("http://127.0.0.1:8080/").allowed, true);
  assert.equal(policy.assessUrl("https://example.com/").allowed, false);
  assert.equal((await policy.assessPath(root, "..\\..\\Windows\\win.ini")).allowed, false);
  assert.equal((await policy.assessPath(root, outside)).allowed, false);
  assert.equal((await policy.assessPath(root, ".env")).allowed, true);
  assert.equal((await policy.assessPath(root, ".env")).requiresApproval, true);

  policy.setPolicy({ allowDestructive: true, network: "allow", allowOutsideRoots: [outside] });
  assert.equal(policy.assessCommand("git push --force").allowed, true);
  assert.equal(policy.assessUrl("https://example.com/").allowed, true);
  assert.equal((await policy.assessPath(root, outside)).allowed, true);
});

test("secret redactor removes registered values from text and objects", () => {
  const redactor = new SecretRedactor(new Context());
  redactor.addSecret("super-secret");
  redactor.addSecret("abc");
  assert.equal(redactor.redact("token=super-secret other=abc"), "token=[redacted] other=abc");
  assert.deepEqual(
    redactor.redactDeep({ token: "super-secret", nested: ["super-secret", 1] }),
    { token: "[redacted]", nested: ["[redacted]", 1] },
  );
  redactor.dispose();
  assert.equal(redactor.hasSecrets(), false);
});
