import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createSession } from "../src/sessions.js";
import { editFileTool, listDirTool, readFileTool, writeFileTool } from "../src/tools/fs.js";
import { globTool, grepTool } from "../src/tools/search.js";
import { shellTool } from "../src/tools/shell.js";
import { todoWriteTool } from "../src/tools/todo.js";
import type { ToolContext } from "../src/types.js";

async function setup(t: any): Promise<{ cwd: string; ctx: ToolContext }> {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "harness-test-"));
  t.after(() => fs.rm(cwd, { recursive: true, force: true }));
  const ctx: ToolContext = {
    cwd,
    session: createSession("ollama", "fake-model", cwd),
    signal: new AbortController().signal,
  };
  return { cwd, ctx };
}

test("read, write, edit, and list tools work on real files", async (t) => {
  const { cwd, ctx } = await setup(t);
  const write = await writeFileTool.execute(
    { path: "nested/a.txt", content: "alpha\nbeta\n" },
    ctx,
  );
  assert.match(write.content, /Created/);

  const read = await readFileTool.execute({ path: "nested/a.txt" }, ctx);
  assert.match(read.content, /1\| alpha/);
  assert.match(read.content, /2\| beta/);

  const page = await readFileTool.execute({ path: "nested/a.txt", offset: 2, limit: 1 }, ctx);
  assert.match(page.content, /2\| beta/);
  assert.doesNotMatch(page.content, /alpha/);

  await editFileTool.execute(
    { path: "nested/a.txt", old_string: "beta", new_string: "gamma" },
    ctx,
  );
  assert.equal(await fs.readFile(path.join(cwd, "nested/a.txt"), "utf8"), "alpha\ngamma\n");

  const list = await listDirTool.execute({ path: ".", depth: 3 }, ctx);
  assert.match(list.content, /nested\//);
  assert.match(list.content, /a\.txt/);
});

test("edit_file handles duplicates and CRLF files", async (t) => {
  const { cwd, ctx } = await setup(t);
  const duplicate = path.join(cwd, "dup.txt");
  await fs.writeFile(duplicate, "x\nx\n", "utf8");
  await assert.rejects(
    () => editFileTool.execute({ path: "dup.txt", old_string: "x", new_string: "y" }, ctx),
    /occurs 2 times/,
  );

  const crlf = path.join(cwd, "crlf.txt");
  await fs.writeFile(crlf, "one\r\ntwo\r\n", "utf8");
  await editFileTool.execute(
    { path: "crlf.txt", old_string: "one\ntwo", new_string: "three\nfour" },
    ctx,
  );
  assert.equal(await fs.readFile(crlf, "utf8"), "three\r\nfour\r\n");
});

test("glob and grep skip heavy folders", async (t) => {
  const { cwd, ctx } = await setup(t);
  await fs.mkdir(path.join(cwd, "src"), { recursive: true });
  await fs.mkdir(path.join(cwd, "node_modules"), { recursive: true });
  await fs.writeFile(path.join(cwd, "src", "a.ts"), "const needle = 1;\n", "utf8");
  await fs.writeFile(path.join(cwd, "src", "b.js"), "needle\n", "utf8");
  await fs.writeFile(path.join(cwd, "node_modules", "skip.ts"), "needle\n", "utf8");

  const globbed = await globTool.execute({ pattern: "src/**/*.ts", path: "." }, ctx);
  assert.match(globbed.content, /src\/a\.ts/);
  assert.doesNotMatch(globbed.content, /b\.js/);
  assert.doesNotMatch(globbed.content, /node_modules/);

  const found = await grepTool.execute({ pattern: "needle", path: ".", include: "*.ts" }, ctx);
  assert.match(found.content, /src\/a\.ts:1:/);
  assert.doesNotMatch(found.content, /node_modules/);
});

test("todo and shell tools work", async (t) => {
  const { ctx } = await setup(t);
  const todo = await todoWriteTool.execute(
    {
      todos: [
        { content: "one", status: "in_progress" },
        { content: "two", status: "done" },
      ],
    },
    ctx,
  );
  assert.equal(ctx.session.todos.length, 2);
  assert.equal(ctx.session.todos[1].status, "completed");
  assert.match(todo.display ?? "", /\[x\] two/);

  const command = process.platform === "win32" ? "Write-Output hi" : "printf 'hi\\n'";
  const shell = await shellTool.execute({ command }, ctx);
  assert.equal(shell.isError, false);
  assert.match(shell.content, /hi/);
});

test("shell preserves UTF-8 and reports failed cmdlets", async (t) => {
  const { ctx } = await setup(t);
  const unicode = "cafÃ© â€” naÃ¯ve â€” æ—¥æœ¬èªž ðŸ˜€";
  const command = process.platform === "win32" ? `Write-Output '${unicode}'` : `printf '%s\\n' '${unicode}'`;
  const success = await shellTool.execute({ command }, ctx);
  assert.equal(success.isError, false);
  assert.match(success.content, /cafÃ©/);
  assert.match(success.content, /æ—¥æœ¬èªž/);
  assert.match(success.content, /ðŸ˜€/);
  const missing = process.platform === "win32" ? "Get-Content C:\\\\nope\\\\missing.txt" : "cat /nope/missing.txt";
  const failed = await shellTool.execute({ command: missing }, ctx);
  assert.equal(failed.isError, true);
});

test("UTF-16 text is readable and grep reports skipped binary files", async (t) => {
  const { cwd, ctx } = await setup(t);
  const nl = String.fromCharCode(10);
  const expected = "caf" + String.fromCharCode(0xe9) + " " + String.fromCharCode(0x65e5, 0x672c, 0x8a9e);
  const text = ["alpha", expected, "needle", ""].join(nl);
  const le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]);
  await fs.writeFile(path.join(cwd, "le.txt"), le);
  await fs.writeFile(path.join(cwd, "le-nobom.txt"), Buffer.from(text, "utf16le"));
  const beBody = Buffer.from(text, "utf16le");
  beBody.swap16();
  await fs.writeFile(path.join(cwd, "be.txt"), Buffer.concat([Buffer.from([0xfe, 0xff]), beBody]));
  await fs.writeFile(path.join(cwd, "utf8bom.txt"), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, "utf8")]));
  await fs.writeFile(path.join(cwd, "blob.txt"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x00]));
  for (const name of ["le.txt", "le-nobom.txt", "be.txt", "utf8bom.txt"]) {
    const read = await readFileTool.execute({ path: name }, ctx);
    assert.ok(read.content.includes(expected));
    assert.ok(!read.content.includes(String.fromCharCode(0xfeff)));
  }
  await assert.rejects(() => readFileTool.execute({ path: "blob.txt" }, ctx), /binary/);
  const found = await grepTool.execute({ pattern: "needle", path: ".", include: "*.txt" }, ctx);
  assert.match(found.content, /le[.]txt/);
  assert.match(found.summary || "", /binary/);
  const absent = await grepTool.execute({ pattern: "not-there", path: ".", include: "*.txt" }, ctx);
  assert.match(absent.content, /Skipped 1 binary/);
});
