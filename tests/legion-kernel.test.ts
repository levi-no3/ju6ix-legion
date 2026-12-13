import test from "node:test";
import assert from "node:assert/strict";
import {
  brand,
  cloneJson,
  Context,
  createDeadline,
  deepEqual,
  deepFreeze,
  ScopedLayers,
  Schema,
  scopeKey,
  scopeLayer,
  Service,
  sha256Hex,
  TimeoutError,
  unbrand,
  withTimeout,
} from "../src/legion/kernel/index.js";

test("context plugins provide scoped services, bubble events, and dispose", async () => {
  const ctx = new Context();
  const events: string[] = [];
  ctx.on("ping", (value) => events.push(`root:${value}`));
  const fiber = ctx.plugin((pluginCtx: Context) => {
    pluginCtx.provide("answer", 42);
    pluginCtx.on("ping", (value) => events.push(`child:${value}`));
    pluginCtx.effect(() => () => { events.push("cleanup"); });
  });

  assert.equal(fiber.active, true);
  assert.equal(fiber.ctx.get("answer"), 42);
  fiber.ctx.emit("ping", "one");
  assert.deepEqual(events, ["child:one", "root:one"]);

  await fiber.dispose();
  assert.equal(fiber.disposed, true);
  assert.equal(fiber.ctx.get("answer"), undefined);
  assert.ok(events.includes("cleanup"));
  ctx.emit("ping", "two");
  assert.equal(events.at(-1), "root:two");
  await ctx.dispose();
});

test("service classes receive validated config and lifecycle hooks", async () => {
  const ctx = new Context();
  let disposed = false;
  class Counter extends Service<{ start: number }> {
    static provide = "counter";
    static Config = Schema.object({ start: Schema.number().default(3) });
    value = 0;

    start(): void {
      this.value = 1;
    }

    dispose(): void {
      disposed = true;
    }
  }

  const fiber = ctx.plugin(Counter);
  const counter = fiber.ctx.get<Counter>("counter");
  assert.ok(counter);
  assert.equal(counter.value, 1);
  await fiber.dispose();
  assert.equal(disposed, true);
  await ctx.dispose();
});

test("schema validation applies defaults and produces JSON schema", () => {
  const schema = Schema.object({
    name: Schema.string().default("anon"),
    count: Schema.number().default(2),
  });
  assert.deepEqual(schema.parse({}), { name: "anon", count: 2 });
  assert.deepEqual(schema.validate({ name: 4, count: 3 }), { ok: true, value: { name: "4", count: 3 } });
  const json = schema.toJSONSchema();
  assert.equal(json.type, "object");
  assert.ok(json.properties?.name);
});

test("scope layers, deadlines, values, brands, and crypto utilities work", async () => {
  const layers = new ScopedLayers<string>();
  const disposeBase = layers.push(scopeLayer("base", [["a", "1"], ["b", "1"]]));
  const disposeTop = layers.push(scopeLayer("top", [["a", "2"]]));
  assert.equal(layers.get("a"), "2");
  assert.equal(layers.get("b"), "1");
  assert.deepEqual(layers.listScopes(), ["base", "top"]);
  disposeTop();
  assert.equal(layers.get("a"), "1");
  disposeBase();
  assert.equal(layers.size, 0);
  assert.equal(scopeKey("  tool  "), "tool");

  const deadline = createDeadline(5);
  assert.equal(deadline.expired, false);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(deadline.expired, true);
  assert.equal(await withTimeout(Promise.resolve("ok"), 50), "ok");
  await assert.rejects(() => withTimeout(new Promise(() => {}), 5, "probe"), TimeoutError);

  const frozen = deepFreeze({ nested: { value: 1 } });
  assert.equal(Object.isFrozen(frozen.nested), true);
  assert.deepEqual(cloneJson(frozen), { nested: { value: 1 } });
  assert.equal(deepEqual(frozen, { nested: { value: 1 } }), true);
  const id = brand<string, "SessionId">("abc");
  assert.equal(unbrand(id), "abc");
  assert.equal(sha256Hex("abc").length, 64);
});
