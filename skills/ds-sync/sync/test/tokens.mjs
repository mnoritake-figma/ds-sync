// Where tokens are read (the environment, then the macOS keychain) and that their values never reach
// any output. The keychain is a fake: a function in-process, or a fake `security` (and `uname`) on PATH
// for the CLI and set-tokens.sh. The real keychain is never touched (isolate.mjs sets DS_SYNC_KEYCHAIN=0).
//   node <skill folder>/sync/test/tokens.mjs（npm test --prefix <skill folder>/sync で全部）
import "./isolate.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { doctor, formatDoctor } from "../lib/doctor.mjs";
import { applyTokens, readToken } from "../lib/tokens.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const sync = path.resolve(here, "..");
const FIGMA = "figd_FAKE-KEYCHAIN-VALUE-do-not-print";
const NOTION = "ntn_FAKE-KEYCHAIN-VALUE-do-not-print";
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `ds-${name}-`));
const results = [];
const scenario = async (name, fn) => {
  try {
    await fn();
    results.push(`ok   ${name}`);
  } catch (e) {
    results.push(`FAIL ${name}\n     ${String(e.message).split("\n").join("\n     ")}`);
    process.exitCode = 1;
  }
};
/** A keychain in memory, answering like `security find-generic-password -s ds-sync -a <name> -w`. */
const fakeSecurity = (items, calls = []) => (args) => {
  calls.push(args);
  const name = args[args.indexOf("-a") + 1];
  assert.equal(args[args.indexOf("-s") + 1], "ds-sync");
  if (items === "locked") throw Object.assign(new Error("locked"), { status: 36, stderr: "User interaction is not allowed." });
  if (!(name in items)) throw Object.assign(new Error("not found"), { status: 44, stderr: "The specified item could not be found in the keychain." });
  return `${items[name]}\n`;
};
/** A folder with fake `security` and `uname` for the scripts; `security` keeps its items in a folder and logs its arguments. */
function fakeBin({ items = {}, os: osName = "Darwin" } = {}) {
  const bin = tmp("bin");
  const store = path.join(bin, "store");
  fs.mkdirSync(store);
  for (const [k, v] of Object.entries(items)) fs.writeFileSync(path.join(store, k), v);
  fs.writeFileSync(path.join(bin, "uname"), `#!/bin/sh\necho ${osName}\n`);
  fs.writeFileSync(
    path.join(bin, "security"),
    `#!/bin/sh
echo "$*" >> "${bin}/calls.log"
cmd="$1"; shift
name=""; want=""
while [ $# -gt 0 ]; do case "$1" in -a) name="$2"; shift 2;; -s) shift 2;; -w) want=1; shift;; *) shift;; esac; done
case "$cmd" in
  find-generic-password) [ -f "${store}/$name" ] || exit 44; [ -n "$want" ] && cat "${store}/$name"; exit 0;;
  delete-generic-password) [ -f "${store}/$name" ] || exit 44; rm "${store}/$name"; exit 0;;
  *) exit 1;;
esac
`,
  );
  fs.chmodSync(path.join(bin, "uname"), 0o755);
  fs.chmodSync(path.join(bin, "security"), 0o755);
  return { bin, store, calls: () => (fs.existsSync(path.join(bin, "calls.log")) ? fs.readFileSync(path.join(bin, "calls.log"), "utf8") : "") };
}

await scenario("トークンは環境変数が先、無ければキーチェーン（サービス ds-sync・アカウントは変数名）。DS_SYNC_KEYCHAIN=0 なら見ない", () => {
  const security = fakeSecurity({ FIGMA_TOKEN: FIGMA });
  assert.deepEqual(readToken("FIGMA_TOKEN", { env: { FIGMA_TOKEN: "from-env" }, keychain: true, security }), { value: "from-env", source: "環境変数" });
  assert.deepEqual(readToken("FIGMA_TOKEN", { env: {}, keychain: true, security }), { value: FIGMA, source: "キーチェーン" }, "末尾の改行は除く");
  assert.deepEqual(readToken("NOTION_TOKEN", { env: {}, keychain: true, security }), { value: null, source: null }, "無い（終了コード 44）は問題にしない");
  assert.deepEqual(readToken("FIGMA_TOKEN", { env: {}, keychain: false, security: () => assert.fail("キーチェーンを見た") }), { value: null, source: null });
  assert.equal(readToken("FIGMA_TOKEN", { env: { DS_SYNC_KEYCHAIN: "0" }, security: () => assert.fail("キーチェーンを見た") }).value, null);
  const locked = readToken("FIGMA_TOKEN", { env: {}, keychain: true, security: fakeSecurity("locked") });
  assert.equal(locked.value, null);
  assert.match(locked.problem, /ロックされていて読めない/);
});

await scenario("applyTokens: 環境変数に無いものだけをキーチェーンから補い、どこから来たかだけを返す（値は返さない）", () => {
  const env = { NOTION_TOKEN: "env-notion" };
  const sources = applyTokens(env, { keychain: true, security: fakeSecurity({ FIGMA_TOKEN: FIGMA, NOTION_TOKEN: NOTION }) });
  assert.deepEqual(sources, { FIGMA_TOKEN: "キーチェーン", NOTION_TOKEN: "環境変数", CHECKOUT_TOKEN: null, DS_SYNC_GITHUB_TOKEN: null });
  assert.equal(env.FIGMA_TOKEN, FIGMA);
  assert.equal(env.NOTION_TOKEN, "env-notion", "環境変数を上書きしない");
  assert.ok(!JSON.stringify(sources).includes(FIGMA));
});

await scenario("doctor: どこから読んだか（環境変数／キーチェーン）だけを出し、無ければ set-tokens.sh の実行のしかたを出す。値は出さない", async () => {
  const work = tmp("work");
  fs.writeFileSync(path.join(work, "platforms.json"), JSON.stringify({ fileKey: "K", fileUrl: "https://www.figma.com/design/K", platforms: [{ id: "a", name: "A", repo: "o/a", figmaConfig: "figma.config.json", codeCheck: "typescript", dir: work }], notion: { dataSourceId: "ds-from-config" } }));
  const env = { HOME: tmp("h"), DS_SYNC_HOME: work };
  const calls = [];
  const seen = [];
  const fetch = async (url, init) => (seen.push(JSON.stringify([url, init.headers])), new Response("{}", { status: 200, headers: { "content-type": "application/json" } }));
  const r = await doctor({ syncDir: sync, env, keychain: true, security: fakeSecurity({ FIGMA_TOKEN: FIGMA, NOTION_TOKEN: NOTION }, calls), fetch, git: () => "" });
  const text = formatDoctor(r);
  assert.match(text, /OK\s+FIGMA_TOKEN: 設定あり（キーチェーン）/);
  assert.match(text, /OK\s+Notion: トークン 設定あり（キーチェーン）・データソース（platforms.json の notion.dataSourceId）/);
  assert.ok(!text.includes(FIGMA) && !text.includes(NOTION), "値が出ている");
  assert.ok(seen.some((s) => s.includes("data_sources/ds-from-config")), "platforms.json のデータソースで確かめる");
  assert.ok(seen.some((s) => s.includes(FIGMA)), "キーチェーンのトークンで Figma に届くか確かめる");
  const none = formatDoctor(await doctor({ syncDir: sync, env, offline: true, keychain: true, security: fakeSecurity({}), git: () => "" }));
  assert.match(none, /要対応\s+FIGMA_TOKEN: 無い（環境変数にもキーチェーンにも無い）\n\s+→ .*自分のターミナルで bash .*scripts\/set-tokens\.sh を実行して保存する/);
  assert.match(none, /要対応\s+Notion: データソースはある.*NOTION_TOKEN が無い/);
  const locked = formatDoctor(await doctor({ syncDir: sync, env, offline: true, keychain: true, security: fakeSecurity("locked"), git: () => "" }));
  assert.match(locked, /FIGMA_TOKEN: キーチェーンがロックされていて読めない/);
});

await scenario("CLI: 環境変数が無ければ、本物の security と同じ呼び方でキーチェーンから読む（doctor --offline）。値は出さない", () => {
  const fake = fakeBin({ items: { FIGMA_TOKEN: FIGMA } });
  const env = { ...process.env, PATH: `${fake.bin}${path.delimiter}${process.env.PATH}`, DS_SYNC_KEYCHAIN: "1", DS_SYNC_CONFIG: path.join(here, "fixtures", "platforms.json") };
  const r = spawnSync(process.execPath, [path.join(sync, "ds-sync.mjs"), "doctor", "--offline"], { encoding: "utf8", env });
  assert.match(r.stdout, /OK\s+FIGMA_TOKEN: 設定あり（キーチェーン）/, r.stdout + r.stderr);
  assert.ok(!(r.stdout + r.stderr).includes(FIGMA));
  assert.match(fake.calls(), /find-generic-password -s ds-sync -a FIGMA_TOKEN -w/);
});

await scenario("set-tokens.sh: --status は保存の有無だけ、--delete は 1 つ消す。値を引数にも出力にも出さない", () => {
  const fake = fakeBin({ items: { FIGMA_TOKEN: FIGMA } });
  const env = { ...process.env, PATH: `${fake.bin}${path.delimiter}${process.env.PATH}` };
  const script = path.join(sync, "scripts", "set-tokens.sh");
  const status = spawnSync("bash", [script, "--status"], { encoding: "utf8", env });
  assert.equal(status.status, 0, status.stderr);
  assert.match(status.stdout, /FIGMA_TOKEN: 保存あり\n {2}NOTION_TOKEN: 無し\n {2}CHECKOUT_TOKEN: 無し\n {2}DS_SYNC_GITHUB_TOKEN: 無し/);
  assert.ok(!status.stdout.includes(FIGMA));
  assert.doesNotMatch(fake.calls(), / -w/, "--status で値を読んだ");
  const del = spawnSync("bash", [script, "--delete", "FIGMA_TOKEN"], { encoding: "utf8", env });
  assert.equal(del.status, 0, del.stderr);
  assert.ok(!fs.existsSync(path.join(fake.store, "FIGMA_TOKEN")));
  assert.equal(spawnSync("bash", [script, "--delete", "SOMETHING"], { encoding: "utf8", env }).status, 2, "知らない名前は消さない");
  assert.ok(!fake.calls().includes(FIGMA), "値が security の引数に出た");
});

await scenario("set-tokens.sh: 端末が無い（エージェントのシェルなど）と保存を始めずに止まる。macOS 以外でも止まる", () => {
  const fake = fakeBin();
  const script = path.join(sync, "scripts", "set-tokens.sh");
  const noTty = spawnSync("bash", [script], { encoding: "utf8", input: "y\n", env: { ...process.env, PATH: `${fake.bin}${path.delimiter}${process.env.PATH}` } });
  assert.equal(noTty.status, 2);
  assert.match(noTty.stderr, /自分のターミナル（Terminal\.app など）で実行してください。エージェントには実行させず/);
  assert.doesNotMatch(fake.calls(), /add-generic-password/);
  const linux = fakeBin({ os: "Linux" });
  const other = spawnSync("bash", [script, "--status"], { encoding: "utf8", env: { ...process.env, PATH: `${linux.bin}${path.delimiter}${process.env.PATH}` } });
  assert.equal(other.status, 2);
  assert.match(other.stderr, /macOS のキーチェーンに保存するスクリプト/);
});

console.log(results.join("\n"));
const failed = results.filter((r) => r.startsWith("FAIL")).length;
console.log(`\n${results.length} 件中、期待どおり ${results.length - failed}`);
