// checkoutPlatforms and gitRunner, without network: git is replaced by a function (or a fake git on
// PATH), everything happens in a temporary folder.
//   node <skill folder>/sync/test/checkout.mjs（npm test --prefix <skill folder>/sync で全部）
import "./isolate.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkoutPlatforms, gitRunner, needsFetch } from "../lib/checkout.mjs";
import { runCommand } from "../lib/runner.mjs";

const envBefore = process.env.GIT_TERMINAL_PROMPT;
const sync = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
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

const TOKEN = "ghs_CHECKOUT-secret-value-0123456789";
const b64 = (t) => Buffer.from(t).toString("base64");
/** Every form of a token that must not be printed: the value, base64 of "x-access-token:<value>" (the header) and base64 of the value. */
const forms = (t) => [t, b64(`x-access-token:${t}`), b64(t), b64(`x-access-token:${t}`).replace(/=+$/, ""), b64(t).replace(/=+$/, "")];
const leaks = (text, t = TOKEN) => forms(t).filter((f) => String(text).includes(f));
/**
 * A git on PATH that writes its arguments (one per line, ARG=…) and the git settings it got through the
 * environment (ENV …) into `record`, and prints them too; `fail`: also prints the token's header and
 * value to stderr (as a careless git or proxy might) and exits 128.
 */
function fakeGitBin({ record, fail = false }) {
  const bin = tmp("bin");
  fs.writeFileSync(
    path.join(bin, "git"),
    [
      "#!/bin/sh",
      `rec=${JSON.stringify(record)}`,
      'for a in "$@"; do echo "ARG=$a" >> "$rec"; echo "ARG=$a"; done',
      'echo "ENV PROMPT=$GIT_TERMINAL_PROMPT COUNT=$GIT_CONFIG_COUNT" >> "$rec"',
      'echo "ENV KEY_0=$GIT_CONFIG_KEY_0" >> "$rec"; echo "ENV VALUE_0=$GIT_CONFIG_VALUE_0" >> "$rec"',
      'echo "ENV KEY_1=$GIT_CONFIG_KEY_1" >> "$rec"; echo "ENV VALUE_1=$GIT_CONFIG_VALUE_1" >> "$rec"',
      'echo "PROMPT=$GIT_TERMINAL_PROMPT"',
      ...(fail ? ['echo "fatal: unable to access: $GIT_CONFIG_VALUE_0 ($CHECKOUT_TOKEN)" >&2', "exit 128"] : []),
      "",
    ].join("\n"),
  );
  fs.chmodSync(path.join(bin, "git"), 0o755);
  return bin;
}
/** `env` without the git settings given through the environment (the shell running the tests may have some). */
function withoutGitConfig(env) {
  for (const k of Object.keys(env)) if (/^GIT_TRACE|^GIT_CONFIG_(COUNT|KEY_|VALUE_)/.test(k)) delete env[k];
  return env;
}
/** The environment of a child process: no real HOME, keychain, token file or git settings of the user. */
function childEnv(extra = {}) {
  const home = tmp("home");
  const env = { ...process.env, HOME: home, DS_SYNC_HOME: path.join(home, "ds-sync"), DS_SYNC_KEYCHAIN: "0", DS_SYNC_TOKENS_FILE: path.join(home, "no-tokens.env"), GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: path.join(home, "no-gitconfig"), ...extra };
  return withoutGitConfig(env);
}

scenario("gitRunner：パスワードの入力を待たない（GIT_TERMINAL_PROMPT=0）、トークンは引数に無く（平文も base64 も）、環境の GIT_CONFIG_VALUE_0 で渡す。CHECKOUT_TOKEN を GITHUB_TOKEN より先に使う", () => {
  if (process.platform === "win32") return;
  const record = path.join(tmp("rec"), "git.log");
  const bin = fakeGitBin({ record });
  const base = withoutGitConfig({ ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, GIT_TERMINAL_PROMPT: "1" });
  for (const k of ["CHECKOUT_TOKEN", "GITHUB_TOKEN"]) delete base[k];
  const plain = gitRunner(base)(["ls-remote", "x"]);
  assert.match(plain, /PROMPT=0/);
  assert.match(fs.readFileSync(record, "utf8"), /COUNT=$/m, "トークンが無ければ設定を足さない");
  fs.rmSync(record);

  const both = gitRunner({ ...base, CHECKOUT_TOKEN: TOKEN, GITHUB_TOKEN: "ghs_GITHUB-secret-value" })(["ls-remote", "https://github.com/example/x.git"]);
  const rec = fs.readFileSync(record, "utf8");
  const args = rec.split("\n").filter((l) => l.startsWith("ARG="));
  assert.deepEqual(args, ["ARG=ls-remote", "ARG=https://github.com/example/x.git"], "引数は渡したものだけ");
  assert.deepEqual(leaks(args.join("\n")), [], "トークンが引数に出ている");
  assert.deepEqual(leaks(args.join("\n"), "ghs_GITHUB-secret-value"), []);
  assert.ok(!args.join("\n").includes("extraheader"));
  assert.match(rec, /ENV PROMPT=0 COUNT=1/);
  assert.match(rec, /ENV KEY_0=http\.https:\/\/github\.com\/\.extraheader/);
  assert.ok(rec.includes(`ENV VALUE_0=AUTHORIZATION: basic ${b64(`x-access-token:${TOKEN}`)}`), "ヘッダーが環境の GIT_CONFIG_VALUE_0 に無い（CHECKOUT_TOKEN を先に使う）");
  assert.deepEqual(leaks(both), [], "git の出力（引数）にトークンが出ている");
  fs.rmSync(record);

  // 呼び出し側の環境と混ぜても、GIT_TERMINAL_PROMPT=0 とヘッダーは消えない。呼び出し側の GIT_CONFIG_* は残し、その後ろに足す
  const merged = gitRunner({ ...base, CHECKOUT_TOKEN: TOKEN, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.quotepath", GIT_CONFIG_VALUE_0: "false" })(["status"], {
    cwd: bin,
    env: { GIT_TERMINAL_PROMPT: "1", GIT_CONFIG_COUNT: "0" },
  });
  assert.match(merged, /PROMPT=0/);
  const rec2 = fs.readFileSync(record, "utf8");
  assert.match(rec2, /ENV PROMPT=0 COUNT=1/);
  assert.match(rec2, /ENV KEY_0=http\.https:\/\/github\.com\/\.extraheader/, "呼び出し側の GIT_CONFIG_COUNT=0 で上書きしても、ヘッダーは入る");
  fs.rmSync(record);
  gitRunner({ ...base, CHECKOUT_TOKEN: TOKEN, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.quotepath", GIT_CONFIG_VALUE_0: "false" })(["status"]);
  const rec3 = fs.readFileSync(record, "utf8");
  assert.match(rec3, /ENV PROMPT=0 COUNT=2/);
  assert.match(rec3, /ENV KEY_0=core\.quotepath/);
  assert.match(rec3, /ENV KEY_1=http\.https:\/\/github\.com\/\.extraheader/);
  assert.equal(process.env.GIT_TERMINAL_PROMPT, envBefore, "process.env を書き換えている");
});

scenario("gitRunner：失敗したときの例外は、サブコマンド・URL・終了コード・stderr だけ（コマンドラインも環境も入れず、stderr のトークンは伏せる）", () => {
  if (process.platform === "win32") return;
  const record = path.join(tmp("rec"), "git.log");
  const bin = fakeGitBin({ record, fail: true });
  const env = withoutGitConfig({ ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, CHECKOUT_TOKEN: TOKEN });
  let err;
  try {
    gitRunner(env)(["clone", "--quiet", "--depth", "1", "--branch", "main", "https://github.com/example/private.git", path.join(bin, "out")]);
  } catch (e) {
    err = e;
  }
  assert.ok(err, "失敗が投げられていない");
  assert.match(err.message, /^git clone が失敗した（https:\/\/github\.com\/example\/private\.git、終了コード 128）: fatal: unable to access: AUTHORIZATION: basic \*\*\* \(\*\*\*\)$/);
  assert.deepEqual(leaks(`${err.message}\n${err.stack}\n${err.stderr}\n${JSON.stringify(err)}`), [], "例外にトークンが出ている");
  assert.ok(!err.message.includes("--depth") && !err.stack.includes("--depth"), "コマンドラインが入っている");
  assert.ok(!("cause" in err), "元の例外（コマンドラインつき）を持たない");
  // git が無い
  const none = tmp("empty-bin");
  assert.throws(() => gitRunner({ ...process.env, PATH: none })(["--version"]), /git が見つからない/);
});

scenario("トークンを付けた run（コマンド）と checkout-platforms.mjs が git で失敗しても、標準出力・標準エラーにトークンが出ない（平文も base64 も）", () => {
  if (process.platform === "win32") return;
  const record = path.join(tmp("rec"), "git.log");
  const bin = fakeGitBin({ record, fail: true });
  const cfgDir = tmp("cfg");
  const cfg = path.join(cfgDir, "platforms.json");
  fs.writeFileSync(cfg, JSON.stringify({ fileKey: "SampleFileKey000000000", platforms: [{ id: "web", name: "Web", repo: "example/private-ds", figmaConfig: "figma.config.json", codeCheck: "typescript" }] }));
  // The child's Figma REST: nothing published (no network).
  const stub = path.join(cfgDir, "no-network.mjs");
  fs.writeFileSync(stub, 'globalThis.fetch = async (url) => String(url).startsWith("https://api.figma.com/") ? new Response(JSON.stringify({ meta: { component_sets: [], components: [] } }), { headers: { "content-type": "application/json" } }) : Promise.reject(new Error(`通信しない: ${url}`));\n');
  const env = childEnv({ PATH: `${bin}${path.delimiter}${process.env.PATH}`, DS_SYNC_CONFIG: cfg, DS_SYNC_STATE_DIR: tmp("state"), FIGMA_TOKEN: "figd_fake", CHECKOUT_TOKEN: TOKEN });
  const run = spawnSync(process.execPath, ["--import", pathToFileURL(stub).href, path.join(sync, "ds-sync.mjs"), "run"], { encoding: "utf8", env });
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stderr, /git clone が失敗した（https:\/\/github\.com\/example\/private-ds\.git、終了コード 128）/);
  assert.deepEqual(leaks(run.stdout + run.stderr), [], `run の出力にトークンが出ている:\n${run.stderr}`);
  const out = spawnSync(process.execPath, [path.join(sync, "scripts", "checkout-platforms.mjs")], { encoding: "utf8", env });
  assert.equal(out.status, 1, out.stdout + out.stderr);
  assert.match(out.stderr, /::error::git clone が失敗した/);
  assert.deepEqual(leaks(out.stdout + out.stderr), [], `checkout-platforms の出力にトークンが出ている:\n${out.stderr}`);
  // 偽の git が受け取ったもの：引数にトークンは無く、環境の GIT_CONFIG_VALUE_0 にある
  const rec = fs.readFileSync(record, "utf8");
  const args = rec.split("\n").filter((l) => l.startsWith("ARG="));
  assert.ok(args.includes("ARG=clone") && args.includes("ARG=ls-remote"), rec);
  assert.deepEqual(leaks(args.join("\n")), [], "git の引数にトークンがある");
  const values = rec.split("\n").filter((l) => l.startsWith("ENV VALUE_0="));
  assert.ok(values.length >= 2 && values.every((l) => l === `ENV VALUE_0=AUTHORIZATION: basic ${b64(`x-access-token:${TOKEN}`)}`), rec);
  assert.ok(!fs.existsSync(path.join(env.DS_SYNC_HOME, ".run.lock")), "失敗してもロックは消す");
});

scenario("本物の git でも：取ってくる先をローカルの bare リポジトリ（main が無い）に向けて clone を失敗させ、出力にトークンが出ない", () => {
  if (process.platform === "win32" || spawnSync("git", ["--version"]).status !== 0) return;
  const home = tmp("realgit");
  const bare = path.join(home, "remote", "example", "private-ds.git");
  fs.mkdirSync(bare, { recursive: true });
  assert.equal(spawnSync("git", ["init", "--quiet", "--bare", bare]).status, 0);
  // https://github.com/ → file://<home>/remote/ (no network): a git setting of this test only
  const gitconfig = path.join(home, "gitconfig");
  fs.writeFileSync(gitconfig, `[url "${pathToFileURL(path.join(home, "remote")).href}/"]\n\tinsteadOf = https://github.com/\n`);
  const cfg = path.join(home, "platforms.json");
  fs.writeFileSync(cfg, JSON.stringify({ fileKey: "SampleFileKey000000000", platforms: [{ id: "web", name: "Web", repo: "example/private-ds", figmaConfig: "figma.config.json", codeCheck: "typescript" }] }));
  const env = { ...childEnv({ DS_SYNC_CONFIG: cfg, CHECKOUT_TOKEN: TOKEN }), GIT_CONFIG_GLOBAL: gitconfig };
  const out = spawnSync(process.execPath, [path.join(sync, "scripts", "checkout-platforms.mjs")], { encoding: "utf8", env });
  assert.equal(out.status, 1, out.stdout + out.stderr);
  assert.match(out.stderr, /::error::git clone が失敗した（https:\/\/github\.com\/example\/private-ds\.git、終了コード 128）/);
  assert.deepEqual(leaks(out.stdout + out.stderr), [], out.stderr);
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
  const name = "run は同じ作業フォルダで同時に動かない（ロックは $DS_SYNC_HOME/.run.lock、pid と開始時刻）：動いている run があれば 2、古いロック（プロセスが無い・開始から時間が経ちすぎた）は引き継ぎ、終わったら消す";
  try {
    const home = tmp("lock-home"); // never the real HOME's work folder
    const env = { DS_SYNC_KEYCHAIN: "0", DS_SYNC_HOME: home, HOME: home };
    const lock = path.join(home, ".run.lock");
    const errors = [];
    const realError = console.error;
    console.error = (...a) => errors.push(a.join(" "));
    const run = (extra = {}) => runCommand({ config: { fileKey: "SampleFileKey000000000", platforms: [] }, args: [], env: { ...env, ...extra }, stateDir: tmp("lock-state") });
    try {
      // a live process (this one), started just now
      fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }));
      assert.equal(await run(), 2);
      assert.match(errors.join("\n"), /別の run（pid \d+、.+ に開始）が動いています/);
      assert.ok(fs.existsSync(lock), "動いている run のロックを消してはいけない");
      // DS_SYNC_STATE_DIR だけが違う run も止まる（.platforms を共有するため）
      assert.equal(await run({ DS_SYNC_STATE_DIR: tmp("other-state") }), 2);
      // the older form (the pid alone) of a live process: held too
      fs.writeFileSync(lock, String(process.pid));
      assert.equal(await run(), 2);
      // a stale lock (no such process) is taken over; the run then reaches Figma (which a test may not call), and the lock is released
      fs.writeFileSync(lock, JSON.stringify({ pid: 999999999, startedAt: new Date().toISOString() }));
      await assert.rejects(() => run(), /テストが通信しようとした/);
      assert.ok(!fs.existsSync(lock), "終わったらロックを消す");
      // pid の再利用：プロセスはあるが、開始から DS_SYNC_LOCK_MAX_HOURS（既定 6 時間）を過ぎたロックは古い
      fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, startedAt: new Date(Date.now() - 7 * 3600 * 1000).toISOString() }));
      await assert.rejects(() => run(), /テストが通信しようとした/);
      assert.match(errors.join("\n"), /古いロックを引き継ぎます.*時間を過ぎた/);
      fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, startedAt: new Date(Date.now() - 2 * 3600 * 1000).toISOString() }));
      assert.equal(await run(), 2, "2 時間前に始まった run は既定（6 時間）では動いている扱い");
      await assert.rejects(() => run({ DS_SYNC_LOCK_MAX_HOURS: "1" }), /テストが通信しようとした/, "DS_SYNC_LOCK_MAX_HOURS=1 なら古い");
      assert.ok(!fs.existsSync(lock));
    } finally {
      console.error = realError;
    }
    results.push(`ok   ${name}`);
  } catch (e) {
    results.push(`FAIL ${name}\n     ${String(e.message).split("\n").join("\n     ")}`);
    process.exitCode = 1;
  }
})();

console.log(results.join("\n"));
const failed = results.filter((r) => r.startsWith("FAIL")).length;
console.log(`\n${results.length} 件中、期待どおり ${results.length - failed}`);
