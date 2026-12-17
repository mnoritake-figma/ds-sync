// Where the settings, the state, the fetched repositories and the allowlist drafts go: everything is
// decided by the work folder (DS_SYNC_HOME, default ~/ds-sync), with DS_SYNC_CONFIG / DS_SYNC_STATE_DIR
// on top. HOME is a temporary folder (isolate.mjs): the real ~/ds-sync is never read or written.
//   node <skill folder>/sync/test/home.mjs（npm test --prefix <skill folder>/sync で全部）
import "./isolate.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { configPath, expandHome, homeDir, platformDirs, platformsDirOf, proposalsDirOf, relativeLocations, stateDirOf, templatesDir } from "../lib/config.mjs";
import { testHome } from "./isolate.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const sync = path.resolve(here, "..");
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `ds-${name}-`));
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

scenario("DS_SYNC_HOME が無ければ ~/ds-sync。設定・状態・取ってきたリポジトリ・許容リストの案の場所が、そこから決まる", () => {
  const home = tmp("h");
  const env = { HOME: home };
  assert.equal(homeDir(env), path.join(home, "ds-sync"));
  assert.equal(configPath(env), path.join(home, "ds-sync", "platforms.json"));
  assert.equal(stateDirOf(env), path.join(home, "ds-sync", "state"));
  assert.equal(platformsDirOf(env), path.join(home, "ds-sync", ".platforms"));
  assert.equal(proposalsDirOf(env), path.join(home, "ds-sync", "proposals"));
  assert.ok(!fs.existsSync(path.join(home, "ds-sync")), "場所を決めるだけでフォルダは作らない");
});

scenario("DS_SYNC_HOME を指定すれば、そこに。~ を展開し、相対パスは今のディレクトリから", () => {
  const home = tmp("h");
  assert.equal(homeDir({ HOME: home, DS_SYNC_HOME: "~/work/ds" }), path.join(home, "work", "ds"));
  assert.equal(stateDirOf({ HOME: home, DS_SYNC_HOME: "~" }), path.join(home, "state"));
  assert.equal(homeDir({ HOME: home, DS_SYNC_HOME: "rel/ds" }), path.resolve("rel/ds"));
  assert.equal(platformsDirOf({ HOME: home, DS_SYNC_HOME: "/abs/ds" }), path.join("/abs/ds", ".platforms"));
  assert.equal(expandHome("~user/x", { HOME: home }), "~user/x", "~user の形は展開しない");
  assert.equal(expandHome("a/~/b", { HOME: home }), "a/~/b");
});

scenario("DS_SYNC_CONFIG・DS_SYNC_STATE_DIR があれば、作業フォルダの中のものより優先する（~ も展開する）。ほかの場所は作業フォルダのまま", () => {
  const home = tmp("h");
  const env = { HOME: home, DS_SYNC_HOME: "/abs/ds", DS_SYNC_CONFIG: "~/other/platforms.json", DS_SYNC_STATE_DIR: "~/scratch/state" };
  assert.equal(configPath(env), path.join(home, "other", "platforms.json"));
  assert.equal(stateDirOf(env), path.join(home, "scratch", "state"));
  assert.equal(platformsDirOf(env), "/abs/ds/.platforms");
  assert.equal(proposalsDirOf(env), "/abs/ds/proposals");
});

scenario("各リポジトリの場所: --repo（今のディレクトリから）＞ dir（絶対パス・~・作業フォルダからの相対パス）＞ 作業フォルダの .platforms/<id>", () => {
  const home = tmp("h");
  const env = { HOME: home, DS_SYNC_HOME: path.join(home, "ds") };
  const cfg = { platforms: [{ id: "a", repo: "o/a", dir: "/src/a" }, { id: "b", repo: "o/b" }, { id: "c", repo: "o/c", dir: "repos/c" }, { id: "d", repo: "o/d", dir: "~/code/d" }, { id: "e", repo: "o/e", dir: "." }] };
  assert.deepEqual(platformDirs(cfg, { env }), {
    a: "/src/a",
    b: path.join(home, "ds", ".platforms", "b"),
    c: path.join(home, "ds", "repos", "c"),
    d: path.join(home, "code", "d"),
    e: path.join(home, "ds"),
  });
  assert.equal(platformDirs(cfg, { args: ["check", "--repo", "a=/x/a"], env }).a, "/x/a", "--repo は dir より優先");
  assert.equal(platformDirs(cfg, { args: ["--repo", "b=rel/b"], env }).b, path.resolve("rel/b"), "--repo の相対パスは今のディレクトリから");
  assert.equal(platformDirs(cfg, { args: ["--repo", "b=~/b"], env }).b, path.join(home, "b"));
  assert.throws(() => platformDirs(cfg, { args: ["--repo", "c"], env }), /<id>=<dir>/);
  assert.deepEqual(platformDirs(cfg, { env: { ...env, GITHUB_REPOSITORY: "o/b" } }).b, path.join(home, "ds", ".platforms", "b"), "動いているリポジトリかどうかは見ない");
});

scenario("許容リストの案（draft-allowlist.mjs）: 作業フォルダの state の snapshot を読み、作業フォルダの proposals/ に書く（DS_SYNC_HOME が無ければ ~/ds-sync）", () => {
  const home = tmp("h");
  const work = path.join(home, "ds-sync");
  fs.mkdirSync(path.join(work, "state"), { recursive: true });
  const cfg = JSON.parse(fs.readFileSync(path.join(here, "fixtures", "platforms.json"), "utf8"));
  cfg.platforms = [{ ...cfg.platforms.find((p) => p.id === "fixture"), dir: path.join(here, "fixtures", "run-repo") }];
  fs.writeFileSync(path.join(work, "platforms.json"), JSON.stringify(cfg));
  fs.writeFileSync(path.join(work, "state", "figma-snapshot.json"), JSON.stringify({ fileKey: cfg.fileKey, format: 2, fetchedAt: "2026-01-01T00:00:00Z", components: {} }));
  const env = { ...process.env, HOME: home };
  delete env.DS_SYNC_HOME;
  const r = spawnSync(process.execPath, [path.join(sync, "scripts", "draft-allowlist.mjs")], { encoding: "utf8", env, cwd: tmp("cwd") });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(fs.readdirSync(path.join(work, "proposals")).sort(), ["allowlist-draft.json", "allowlist-review.md"]);
  assert.ok(!fs.existsSync(path.join(sync, "proposals")), "スキルのフォルダには書かない");
  // snapshot に部品が無いので、テンプレートはすべて orphan：案には入れず、件数と部品の名前を review.md に出す
  const review = fs.readFileSync(path.join(work, "proposals", "allowlist-review.md"), "utf8");
  const n = fs.readdirSync(path.join(here, "fixtures", "run-repo", "templates")).length;
  assert.match(review, new RegExp(`## 案に入れなかった orphan（${n} 件）`));
  assert.match(review, /\| Fixture \| Action \| 2:1 \|/);
  assert.match(r.stdout, new RegExp(`orphan ${n} 件は案に入れず`));
  // snapshot が無ければ、場所と作り方を出して止まる
  fs.rmSync(path.join(work, "state"), { recursive: true });
  const none = spawnSync(process.execPath, [path.join(sync, "scripts", "draft-allowlist.mjs")], { encoding: "utf8", env });
  assert.equal(none.status, 2);
  assert.match(none.stderr, new RegExp(`${path.join(work, "state", "figma-snapshot.json")}）がありません`));
});

scenario("スキルのフォルダだけで足りる：各リポジトリに置くもののひな形（許容リスト・Swift のスクリプト）はスキルの templates/ にある", () => {
  assert.equal(templatesDir, path.resolve(sync, "..", "templates"));
  for (const f of ["allowlist.json", "swift/scripts/symbol-graph.sh", "swift/scripts/swift-code-connect.cjs"]) assert.ok(fs.existsSync(path.join(templatesDir, f)), f);
  assert.ok(fs.statSync(path.join(templatesDir, "swift/scripts/symbol-graph.sh")).mode & 0o100, "symbol-graph.sh に実行権限が無い");
  JSON.parse(fs.readFileSync(path.join(templatesDir, "allowlist.json"), "utf8"));
});

scenario("場所の環境変数の相対パス：絶対パスと ~ は相対ではない", () => {
  assert.deepEqual(relativeLocations({ DS_SYNC_HOME: "ds", DS_SYNC_CONFIG: "/abs/p.json", DS_SYNC_STATE_DIR: "~/s", DS_SYNC_TOKENS_FILE: "./t.env" }), [
    { name: "DS_SYNC_HOME", value: "ds" },
    { name: "DS_SYNC_TOKENS_FILE", value: "./t.env" },
  ]);
  assert.deepEqual(relativeLocations({ DS_SYNC_HOME: "~" }), []);
});

scenario("テストは本物の ~/ds-sync に触らない（HOME・DS_SYNC_HOME は一時フォルダ）", () => {
  assert.equal(process.env.HOME, testHome);
  assert.ok(process.env.DS_SYNC_HOME.startsWith(testHome));
  assert.ok(!fs.existsSync(path.join(sync, "state")) && !fs.existsSync(path.join(sync, ".platforms")), "スキルのフォルダに state・.platforms がある");
});

console.log(results.join("\n"));
const failed = results.filter((r) => r.startsWith("FAIL")).length;
console.log(`\n${results.length} 件中、期待どおり ${results.length - failed}`);
