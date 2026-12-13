import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Context } from "../src/legion/kernel/index.js";
import { AttachmentStore, detectImageInfo, isTextMime } from "../src/legion/attachments/index.js";

function pngBytes(width: number, height: number): Buffer {
  const buffer = Buffer.alloc(33);
  buffer[0] = 0x89;
  buffer.write("PNG", 1, "ascii");
  buffer.write("IHDR", 12, "ascii");
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
}

test("attachment store round-trips content-addressed blobs", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "ju6ix-attach-"));
  t.after(async () => { await fs.rm(directory, { recursive: true, force: true }); });
  const store = new AttachmentStore(new Context(), { directory, maxBytes: 1024 });
  const first = await store.put("hello café", { name: "note.txt", mimeType: "text/plain" });
  const again = await store.put("hello café", { name: "copy.txt", mimeType: "text/plain" });
  assert.equal(first.id, again.id);
  assert.equal(first.size, Buffer.byteLength("hello café", "utf8"));
  assert.equal((await store.read(first.id)).toString("utf8"), "hello café");
  assert.equal(await store.readText(first.id), "hello café");
  assert.match(await store.toDataUrl(first.id), /^data:text\/plain;base64,/);
  assert.equal((await store.list()).length, 1);
  assert.equal((await store.get(first.id))?.name, "note.txt");
  await store.delete(first.id);
  assert.equal(await store.get(first.id), undefined);
  assert.equal((await store.list()).length, 0);
});

test("attachment store enforces size limits and text checks", async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "ju6ix-attach-limit-"));
  t.after(async () => { await fs.rm(directory, { recursive: true, force: true }); });
  const store = new AttachmentStore(new Context(), { directory, maxBytes: 4 });
  await assert.rejects(() => store.put("12345", { name: "big.txt" }), /exceeds/);
  const binary = await store.put(Buffer.from([0, 1, 2]), { name: "raw.bin", mimeType: "application/octet-stream" });
  await assert.rejects(() => store.readText(binary.id), /not text/);
  assert.equal(isTextMime("text/plain"), true);
  assert.equal(isTextMime("application/json"), true);
  assert.equal(isTextMime("image/png"), false);
});

test("image info detects png, gif, jpeg and webp headers", async (t) => {
  assert.deepEqual(detectImageInfo(pngBytes(640, 480)), { mimeType: "image/png", width: 640, height: 480 });
  const gif = Buffer.alloc(10);
  gif.write("GIF89a", 0, "ascii");
  gif.writeUInt16LE(320, 6);
  gif.writeUInt16LE(200, 8);
  assert.deepEqual(detectImageInfo(gif), { mimeType: "image/gif", width: 320, height: 200 });
  const webp = Buffer.alloc(30);
  webp.write("RIFF", 0, "ascii");
  webp.write("WEBP", 8, "ascii");
  webp.write("VP8X", 12, "ascii");
  webp.writeUIntLE(799, 24, 3);
  webp.writeUIntLE(599, 27, 3);
  assert.deepEqual(detectImageInfo(webp), { mimeType: "image/webp", width: 800, height: 600 });
  assert.equal(detectImageInfo(Buffer.from("not an image")), undefined);

  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "ju6ix-attach-img-"));
  t.after(async () => { await fs.rm(directory, { recursive: true, force: true }); });
  const store = new AttachmentStore(new Context(), { directory });
  const record = await store.put(pngBytes(10, 20), { name: "dot.png", mimeType: "image/png" });
  assert.deepEqual(await store.imageInfo(record.id), { mimeType: "image/png", width: 10, height: 20 });
});
