// The shell scripts of the skill, read as text (no shell is run): they must also work with the
// bash 3.2 that macOS ships. bash 3.2 reads the bytes of a multibyte character written right
// after `$NAME` as part of the name (`$FILE。` → the variable `FILE。`), which fails under `set -u`.
// Such places must be written `${NAME}`.
//   node <skill folder>/sync/test/shell.mjs（npm test --prefix <skill folder>/sync で全部）
import "./isolate.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const skill = path.resolve(here, "..", "..");
const scripts = [];
const walk = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name.startsWith(".")) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name.endsWith(".sh") || /^#!.*\bbash\b/.test(fs.readFileSync(p, "utf8").split("\n")[0])) scripts.push(p);
  }
};
walk(skill);

const results = [];
const scenario = (name, fn) => {
  try {
    fn();
    results.push(`ok   ${name}`);
  } catch (e) {
    results.push(`FAIL ${name}\n     ${String(e.message).split("\n").join("\n     ")}`);
    process.exitCode = 1;
  }
};

scenario("シェルのスクリプトが見つかる（set-tokens.sh を含む）", () => {
  assert.ok(scripts.some((p) => p.endsWith(path.join("scripts", "set-tokens.sh"))), scripts.join("\n"));
});

scenario("bash 3.2 でも読める：$NAME のすぐ後ろに ASCII でない文字を書かない（${NAME} にする）", () => {
  const bad = [];
  for (const p of scripts) {
    fs.readFileSync(p, "utf8").split("\n").forEach((line, i) => {
      if (/\$[A-Za-z_][A-Za-z0-9_]*[^\x00-\x7F]/.test(line)) bad.push(`${path.relative(skill, p)}:${i + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(bad, []);
});

console.log(results.join("\n"));
const failed = results.filter((r) => r.startsWith("FAIL")).length;
console.log(`\n${results.length} 件中、期待どおり ${results.length - failed}`);
