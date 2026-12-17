// checkoutPlatforms and gitRunner, without network: git is replaced by a function (or a fake git on
// PATH), everything happens in a temporary folder.
//   node <skill folder>/sync/test/checkout.mjs（npm test --prefix <skill folder>/sync で全部）
import "./isolate.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkoutPlatforms, gitRunner, needsFetch } from "../lib/checkout.mjs";
import { runCommand } from "../lib/runner.mjs";

const envBefore = process.env.GIT_TERMINAL_PROMPT;
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `ds-${name}-`));
const platform = { id: "swift", name: "Swift", repo: "example/sample-ds-swift" };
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
/** A git that "clones" by writing marker files into the target folder (the last argument). */
const fakeGit = ({ fail = false, files = ["NEW"] } = {}) => (args) => {
  if (args[0] !== "clone") return "";
  const target = args[args.length - 1];
  fs.mkdirSync(target, { recursive: true });
  for (const f of files) fs.writeFileSync(path.join(target, f), f);
  if (fail) throw new Error("clone failed (fake)");
  return "";
};
const leftovers = (outDir) => fs.readdirSync(outDir).filter((n) => n.includes(".tmp-"));

scenario("取得に成功すると .platforms/<id> が新しい中身に置き換わり、一時フォルダは残らない", () => {
  const outDir = tmp("out");
  fs.mkdirSync(path.join(outDir, "swift"));
  fs.writeFileSync(path.join(outDir, "swift", "OLD"), "old");
  const r = checkoutPlatforms([platform], { outDir, git: fakeGit() });
  assert.deepEqual(r.map((x) => [x.id, x.ref, x.dir]), [["swift", "main", path.join(outDir, "swift")]]);
  assert.deepEqual(fs.readdirSync(path.join(outDir, "swift")).sort(), ["NEW"]);
  assert.deepEqual(leftovers(outDir), []);
});

scenario("取得に失敗すると前回の .platforms/<id> がそのまま残り、一時フォルダも残らない", () => {
  const outDir = tmp("out");
  fs.mkdirSync(path.join(outDir, "swift"));
  fs.writeFileSync(path.join(outDir, "swift", "KEEP"), "keep");
  assert.throws(() => checkoutPlatforms([platform], { outDir, git: fakeGit({ fail: true, files: ["PARTIAL"] }) }), /clone failed/);
  assert.deepEqual(fs.readdirSync(path.join(outDir, "swift")), ["KEEP"]);
  assert.deepEqual(leftovers(outDir), []);
});

scenario("前回の取得が無いときに失敗しても、何も残らない", () => {
  const outDir = tmp("out");
  assert.throws(() => checkoutPlatforms([platform], { outDir, git: fakeGit({ fail: true }) }), /clone failed/);
  assert.deepEqual(fs.readdirSync(outDir), []);
});

scenario("取得を始める前に、前の取得が途中で止まって残した <id>.tmp-* を消す（ほかの id・ほかのフォルダには触らない）", () => {
  const outDir = tmp("out");
  for (const d of ["swift.tmp-123", "swift.tmp-456", "swift", "react.tmp-789", "swiftui"]) fs.mkdirSync(path.join(outDir, d));
  fs.writeFileSync(path.join(outDir, "swift", "OLD"), "old");
  const logged = [];
  let leftAtClone = null;
  const git = (args) => {
    if (args[0] === "clone") leftAtClone = fs.readdirSync(outDir).filter((n) => /^swift\.tmp-(123|456)$/.test(n));
    return fakeGit()(args);
  };
  checkoutPlatforms([platform], { outDir, git, log: (l) => logged.push(l) });
  assert.deepEqual(leftAtClone, [], "clone の前に消していない");
  assert.deepEqual(fs.readdirSync(outDir).sort(), ["react.tmp-789", "swift", "swiftui"]);
  assert.ok(logged.some((l) => l.includes("swift.tmp-123")));
  // 取ってくる先がまだ無くても動く
  const fresh = path.join(tmp("out"), "not-yet", ".platforms");
  checkoutPlatforms([platform], { outDir: fresh, git: fakeGit() });
  assert.deepEqual(fs.readdirSync(fresh), ["swift"]);
});

scenario("--pair-branch は同じ名前のブランチがあればそれを取り、無ければ main", () => {
  const outDir = tmp("out");
  const calls = [];
  const git = (args) => {
    calls.push(args.join(" "));
    if (args[0] === "ls-remote") return args.includes("feat/x") ? "abc\trefs/heads/feat/x\n" : "";
    return fakeGit()(args);
  };
  assert.equal(checkoutPlatforms([platform], { outDir, git, pairBranch: "feat/x" })[0].ref, "feat/x");
  assert.equal(checkoutPlatforms([platform], { outDir, git, pairBranch: "feat/none" })[0].ref, "main");
  assert.ok(calls.some((c) => c.startsWith("clone") && c.includes("--branch feat/x")));
});

scenario("gitRunner：パスワードの入力を待たない（GIT_TERMINAL_PROMPT=0）、トークンは引数に出さず、CHECKOUT_TOKEN を GITHUB_TOKEN より先に使う", () => {
  if (process.platform === "win32") return;
  const bin = tmp("bin");
  const fake = path.join(bin, "git");
  fs.writeFileSync(fake, '#!/bin/sh\necho "PROMPT=$GIT_TERMINAL_PROMPT"\nfor a in "$@"; do echo "ARG=$a"; done\n');
  fs.chmodSync(fake, 0o755);
  const base = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, GIT_TERMINAL_PROMPT: "1" };
  delete base.CHECKOUT_TOKEN;
  delete base.GITHUB_TOKEN;
  const plain = gitRunner(base)(["ls-remote", "x"]);
  assert.match(plain, /PROMPT=0/);
  assert.ok(!plain.includes("extraheader"));
  const both = gitRunner({ ...base, CHECKOUT_TOKEN: "checkout-secret", GITHUB_TOKEN: "github-secret" })(["ls-remote", "x"]);
  const header = both.split("\n").find((l) => l.includes("extraheader"));
  const encoded = header.split("basic ")[1];
  assert.equal(Buffer.from(encoded, "base64").toString(), "x-access-token:checkout-secret");
  assert.ok(!both.includes("checkout-secret") && !both.includes("github-secret"), "トークンが平文で引数に出ている");
  const withCwd = gitRunner(base)(["status"], { cwd: bin });
  assert.match(withCwd, /PROMPT=0/);
  assert.equal(process.env.GIT_TERMINAL_PROMPT, envBefore, "process.env を書き換えている");
});

scenario("取り直しの判定：追跡していないファイル（npm ci の node_modules など）だけなら取り直さない", () => {
  const dir = tmp("copy");
  const calls = [];
  const git = (args) => {
    calls.push(args.join(" "));
    if (args.includes("log")) return "abc1234\n";
    if (args.includes("status")) return args.includes("--untracked-files=no") ? "" : "?? node_modules/\n";
    return "";
  };
  assert.equal(needsFetch(dir, "abc1234", { git }), null);
  assert.ok(calls.some((c) => c.includes("status --porcelain --untracked-files=no")));
  const dirty = (args) => (args.includes("log") ? "abc1234\n" : args.includes("status") ? " M src/Button.tsx\n" : "");
  assert.match(needsFetch(dir, "abc1234", { git: dirty }), /git status/);
});

await (async () => {
  const name = "run は同じ状態のフォルダで同時に動かない：動いている run があれば 2、残った古いロックは引き継ぎ、終わったら消す";
  try {
    const stateDir = tmp("lock");
    const lock = path.join(stateDir, ".run.lock");
    fs.writeFileSync(lock, String(process.pid)); // a live process (this one)
    const errors = [];
    const realError = console.error;
    console.error = (...a) => errors.push(a.join(" "));
    let code;
    try {
      code = await runCommand({ config: { platforms: [] }, args: [], env: { DS_SYNC_KEYCHAIN: "0" }, stateDir });
    } finally {
      console.error = realError;
    }
    assert.equal(code, 2);
    assert.match(errors.join("\n"), /別の run/);
    assert.ok(fs.existsSync(lock), "動いている run のロックを消してはいけない");
    // a stale lock (no such process) is taken over; the run then fails on the missing token, and the lock is released
    fs.writeFileSync(lock, "999999999");
    await assert.rejects(() => runCommand({ config: { fileKey: "SampleFileKey000000000", platforms: [] }, args: [], env: { DS_SYNC_KEYCHAIN: "0" }, stateDir }));
    assert.ok(!fs.existsSync(lock), "終わったらロックを消す");
    results.push(`ok   ${name}`);
  } catch (e) {
    results.push(`FAIL ${name}\n     ${String(e.message).split("\n").join("\n     ")}`);
    process.exitCode = 1;
  }
})();

console.log(results.join("\n"));
const failed = results.filter((r) => r.startsWith("FAIL")).length;
console.log(`\n${results.length} 件中、期待どおり ${results.length - failed}`);
