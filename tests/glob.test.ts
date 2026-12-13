import test from "node:test";
import assert from "node:assert/strict";
import { expandBraces, globToRegExp, matchesGlob } from "../src/tools/glob.js";

test("double star matches nested paths", () => {
  const regex = globToRegExp("src/**/*.ts");
  assert.equal(regex.test("src/a.ts"), true);
  assert.equal(regex.test("src/deep/a.ts"), true);
  assert.equal(regex.test("src/a.js"), false);
  assert.equal(regex.test("other/a.ts"), false);
});

test("single star does not cross directories", () => {
  const regex = globToRegExp("src/*.ts");
  assert.equal(regex.test("src/a.ts"), true);
  assert.equal(regex.test("src/deep/a.ts"), false);
});

test("basename patterns match at any depth", () => {
  assert.equal(matchesGlob("*.ts", "src/deep/a.ts"), true);
  assert.equal(matchesGlob("*.ts", "src/deep/a.js"), false);
  assert.equal(matchesGlob("a?.txt", "dir/ab.txt"), true);
});

test("brace expansion produces alternatives", () => {
  assert.deepEqual(expandBraces("src/*.{ts,tsx}"), ["src/*.ts", "src/*.tsx"]);
  assert.equal(matchesGlob("src/*.{ts,tsx}", "src/a.tsx"), true);
  assert.equal(matchesGlob("src/*.{ts,tsx}", "src/a.js"), false);
});

test("character classes and special characters are handled", () => {
  assert.equal(globToRegExp("file[0-9].txt").test("file3.txt"), true);
  assert.equal(globToRegExp("file[0-9].txt").test("filex.txt"), false);
  assert.equal(globToRegExp("a+b.ts").test("a+b.ts"), true);
  assert.equal(globToRegExp("a+b.ts").test("aab.ts"), false);
});

test("windows separators are normalized", () => {
  assert.equal(matchesGlob("src/**/*.ts", "src\\deep\\a.ts"), true);
});
