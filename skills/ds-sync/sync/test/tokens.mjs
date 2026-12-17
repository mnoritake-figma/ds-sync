// Where tokens are read (the environment, then the token file, then the macOS keychain), that the
// token file is checked (permissions, owner, place), and that the values never reach any output.
// The token file is always in a temporary folder (DS_SYNC_TOKENS_FILE). The keychain is a fake: a
// function in-process, or a fake `security` (and `uname`) on PATH for the CLI and set-tokens.sh. The
// real keychain is never touched (isolate.mjs sets DS_SYNC_KEYCHAIN=0). set-tokens.sh's questions are
// answered through a pseudo-terminal (python3's pty; skipped when there is no python3).
//   node <skill folder>/sync/test/tokens.mjs（npm test --prefix <skill folder>/sync で全部）
import "./isolate.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { doctor, formatDoctor } from "../lib/doctor.mjs";
import { applyTokens, checkTokensFile, parseTokensFile, readToken, tokensFilePath } from "../lib/tokens.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const sync = path.resolve(here, "..");
const script = path.join(sync, "scripts", "set-tokens.sh");
const FIGMA = "figd_FAKE-KEYCHAIN-VALUE-do-not-print";
const NOTION = "ntn_FAKE-KEYCHAIN-VALUE-do-not-print";
const FILE_FIGMA = "figd_FAKE-FILE-VALUE=with=equals-do-not-print";
const FILE_NOTION = "ntn_FAKE-FILE-VALUE-do-not-print";
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `ds-${name}-`));
const mode = (p) => fs.statSync(p).mode & 0o777;
const results = [];
const scenario = async (name, fn) => {
  try {
    const r = await fn();
    results.push(r === "skip" ? `skip ${name}` : `ok   ${name}`);
  } catch (e) {
    results.push(`FAIL ${name}\n     ${String(e.message).split("\n").join("\n     ")}`);
    process.exitCode = 1;
  }
};
/** A token file in a new temporary folder: folder 700, file 600 unless told otherwise. */
function tokenFile(text, { fileMode = 0o600, dirMode = 0o700 } = {}) {
  const dir = path.join(tmp("cfg"), "ds-sync");
  fs.mkdirSync(dir);
  const file = path.join(dir, "tokens.env");
  fs.writeFileSync(file, text);
  fs.chmodSync(file, fileMode);
  fs.chmodSync(dir, dirMode);
  return { dir, file };
}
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
const withPath = (bin, env) => ({ ...env, PATH: `${bin}${path.delimiter}${process.env.PATH}` });

// Answers set-tokens.sh's value questions through a pseudo-terminal: one answer per "値（" prompt.
const PTY_DRIVER = `
import json, os, pty, select, sys, time
args = json.loads(sys.argv[1]); answers = json.loads(sys.argv[2])
pid, fd = pty.fork()
if pid == 0:
    os.execvp(args[0], args)
out = b""; sent = 0; deadline = time.time() + 30
while time.time() < deadline:
    r, _, _ = select.select([fd], [], [], 0.2)
    if not r:
        continue
    try:
        data = os.read(fd, 4096)
    except OSError:
        break
    if not data:
        break
    out += data
    while sent < len(answers) and out.count("値（".encode()) > sent:
        os.write(fd, (answers[sent] + "\\n").encode()); sent += 1
_, status = os.waitpid(pid, 0)
sys.stdout.buffer.write(out)
sys.exit(os.waitstatus_to_exitcode(status))
`;
const python = ["python3"].find((p) => spawnSync(p, ["-I", "-c", "import pty"], { stdio: "ignore" }).status === 0);
const inTerminal = (args, answers, env) => spawnSync(python, ["-I", "-c", PTY_DRIVER, JSON.stringify(args), JSON.stringify(answers)], { encoding: "utf8", env, timeout: 60_000 });

await scenario("ファイルの読み方：NAME=value の行。# の行と空行は飛ばし、名前と値の前後の空白、値を囲む引用符を外す。= を含む値はそのまま", () => {
  const values = parseTokensFile(
    [
      "# ds-sync のトークン",
      "",
      "   ",
      "  # インデントしたコメント",
      `FIGMA_TOKEN=${FILE_FIGMA}`,
      `  NOTION_TOKEN =  "${FILE_NOTION}"  `,
      "CHECKOUT_TOKEN='single quoted'",
      "DS_SYNC_GITHUB_TOKEN=\"\"",
      "QUOTE_INSIDE=a\"b\"",
      "ONLY_OPEN=\"abc",
      "NO_EQUALS_LINE",
      "=no-name",
      "1BAD=x",
      "CRLF=v\r",
      "HASH=abc#not-a-comment",
    ].join("\n"),
  );
  assert.deepEqual(values, {
    FIGMA_TOKEN: FILE_FIGMA,
    NOTION_TOKEN: FILE_NOTION,
    CHECKOUT_TOKEN: "single quoted",
    DS_SYNC_GITHUB_TOKEN: "",
    QUOTE_INSIDE: 'a"b"',
    ONLY_OPEN: '"abc',
    CRLF: "v",
    HASH: "abc#not-a-comment",
  });
  assert.deepEqual(parseTokensFile("A=1\nA=2\n"), { A: "2" }, "同じ名前は後の行");
});

await scenario("読む順：環境変数 → ファイル → キーチェーン。空の値は無いのと同じ。DS_SYNC_KEYCHAIN=0 ならキーチェーンを見ない", () => {
  const { file } = tokenFile(`FIGMA_TOKEN=${FILE_FIGMA}\nNOTION_TOKEN=\n`);
  const env = { DS_SYNC_TOKENS_FILE: file };
  const security = fakeSecurity({ FIGMA_TOKEN: FIGMA, NOTION_TOKEN: NOTION });
  assert.deepEqual(readToken("FIGMA_TOKEN", { env: { ...env, FIGMA_TOKEN: "from-env" }, keychain: true, security }), { value: "from-env", source: "env" }, "環境変数がファイルより先");
  assert.deepEqual(readToken("FIGMA_TOKEN", { env, keychain: true, security }), { value: FILE_FIGMA, source: "file" }, "ファイルがキーチェーンより先");
  assert.deepEqual(readToken("NOTION_TOKEN", { env, keychain: true, security }), { value: NOTION, source: "keychain" }, "ファイルの値が空ならキーチェーン");
  assert.deepEqual(readToken("CHECKOUT_TOKEN", { env, keychain: true, security }), { value: null, source: null }, "無い（終了コード 44）は問題にしない");
  assert.deepEqual(readToken("FIGMA_TOKEN", { env: {}, keychain: true, security }), { value: FIGMA, source: "keychain" }, "ファイルが無ければキーチェーン（末尾の改行は除く）");
  assert.deepEqual(readToken("NOTION_TOKEN", { env, keychain: false, security: () => assert.fail("キーチェーンを見た") }), { value: null, source: null });
  assert.equal(readToken("NOTION_TOKEN", { env: { ...env, DS_SYNC_KEYCHAIN: "0" }, security: () => assert.fail("キーチェーンを見た") }).value, null);
  assert.equal(readToken("NOTION_TOKEN", { env, security: () => assert.fail("キーチェーンを見た") }).value, null, "env に DS_SYNC_KEYCHAIN が無ければプロセスの DS_SYNC_KEYCHAIN=0 に従う");
  const locked = readToken("NOTION_TOKEN", { env, keychain: true, security: fakeSecurity("locked") });
  assert.equal(locked.value, null);
  assert.match(locked.problem, /ロックされていて読めない/);
  assert.equal(tokensFilePath({ HOME: "/h" }), path.join("/h", ".config", "ds-sync", "tokens.env"), "既定は ~/.config/ds-sync/tokens.env");
  assert.equal(tokensFilePath({ HOME: "/h", DS_SYNC_TOKENS_FILE: "~/x/t.env" }), path.join("/h", "x", "t.env"), "DS_SYNC_TOKENS_FILE の ~ を展開する");
});

await scenario("applyTokens: 環境変数に無いものだけをファイル・キーチェーンから補い、どこから来たか（env／file／keychain）だけを返す", () => {
  const { file } = tokenFile(`FIGMA_TOKEN=${FILE_FIGMA}\n`);
  const env = { DS_SYNC_TOKENS_FILE: file, NOTION_TOKEN: "env-notion" };
  const warnings = [];
  const sources = applyTokens(env, { keychain: true, security: fakeSecurity({ FIGMA_TOKEN: FIGMA, CHECKOUT_TOKEN: "kc-checkout" }), warn: (m) => warnings.push(m) });
  assert.deepEqual(sources, { FIGMA_TOKEN: "file", NOTION_TOKEN: "env", CHECKOUT_TOKEN: "keychain", DS_SYNC_GITHUB_TOKEN: null });
  assert.equal(env.FIGMA_TOKEN, FILE_FIGMA);
  assert.equal(env.NOTION_TOKEN, "env-notion", "環境変数を上書きしない");
  assert.deepEqual(warnings, [], "権限が 600・700 なら警告しない");
  assert.ok(!JSON.stringify(sources).includes(FILE_FIGMA));
});

await scenario("ファイルの権限：本人以外が読める（ファイル・フォルダ）、持ち主が違う、作業フォルダの中にある、を見つける。run などは警告だけ（止めない）", () => {
  const ok = tokenFile(`FIGMA_TOKEN=${FILE_FIGMA}\n`);
  assert.deepEqual(checkTokensFile({ DS_SYNC_TOKENS_FILE: ok.file }).problems, []);
  assert.equal(checkTokensFile({ DS_SYNC_TOKENS_FILE: path.join(ok.dir, "none.env") }).exists, false);
  const loose = tokenFile(`FIGMA_TOKEN=${FILE_FIGMA}\n`, { fileMode: 0o644, dirMode: 0o755 });
  const c = checkTokensFile({ DS_SYNC_TOKENS_FILE: loose.file });
  assert.equal(c.problems.length, 2, c.problems.join("\n"));
  assert.match(c.problems[0], /本人以外も読める（権限 644）/);
  assert.deepEqual(c.fixes, [`chmod 600 ${loose.file}`, `chmod 700 ${loose.dir}`]);
  assert.match(checkTokensFile({ DS_SYNC_TOKENS_FILE: ok.file }, { uid: 123456789 }).problems.join(), /持ち主が自分ではない/);
  const work = tmp("work");
  const inWork = path.join(work, "tokens.env");
  fs.writeFileSync(inWork, "", { mode: 0o600 });
  fs.chmodSync(work, 0o700);
  assert.match(checkTokensFile({ DS_SYNC_HOME: work, DS_SYNC_TOKENS_FILE: inWork }).problems.join(), /作業フォルダ（DS_SYNC_HOME）の中にある/);
  const env = { DS_SYNC_TOKENS_FILE: loose.file };
  const warnings = [];
  const sources = applyTokens(env, { keychain: false, warn: (m) => warnings.push(m) });
  assert.equal(sources.FIGMA_TOKEN, "file", "警告しても読む");
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /トークンのファイルを直してください: .*chmod 600 .*chmod 700/);
  assert.ok(!warnings[0].includes(FILE_FIGMA), "警告に値が出た");
});

const workWithConfig = () => {
  const work = tmp("work");
  fs.writeFileSync(path.join(work, "platforms.json"), JSON.stringify({ fileKey: "K", fileUrl: "https://www.figma.com/design/K", platforms: [{ id: "a", name: "A", repo: "o/a", figmaConfig: "figma.config.json", codeCheck: "typescript", dir: work }], notion: { dataSourceId: "ds-from-config" } }));
  return work;
};

await scenario("doctor: どこから読んだか（環境変数／ファイル／キーチェーン）だけを出し、無ければ set-tokens.sh の実行のしかたを出す。値は出さない", async () => {
  const work = workWithConfig();
  const { file } = tokenFile(`FIGMA_TOKEN=${FILE_FIGMA}\n`);
  const env = { HOME: tmp("h"), DS_SYNC_HOME: work, DS_SYNC_TOKENS_FILE: file };
  const seen = [];
  const fetch = async (url, init) => (seen.push(JSON.stringify([url, init.headers])), new Response("{}", { status: 200, headers: { "content-type": "application/json" } }));
  const r = await doctor({ syncDir: sync, env, keychain: true, security: fakeSecurity({ FIGMA_TOKEN: FIGMA, NOTION_TOKEN: NOTION }), fetch, git: () => "" });
  const text = formatDoctor(r);
  assert.match(text, /OK\s+トークンのファイル: .*tokens\.env（本人だけが読める。値は表示しない）/);
  assert.match(text, /OK\s+FIGMA_TOKEN: 設定あり（ファイル）/);
  assert.match(text, /OK\s+Notion: トークン 設定あり（キーチェーン）・データソース（platforms.json の notion.dataSourceId）/);
  assert.ok(![FIGMA, NOTION, FILE_FIGMA].some((v) => text.includes(v)), "値が出ている");
  assert.ok(seen.some((s) => s.includes("data_sources/ds-from-config")), "platforms.json のデータソースで確かめる");
  assert.ok(seen.some((s) => s.includes(FILE_FIGMA)), "ファイルのトークンで Figma に届くか確かめる");
  const fromEnv = formatDoctor(await doctor({ syncDir: sync, env: { ...env, FIGMA_TOKEN: "env-value" }, offline: true, keychain: false, git: () => "" }));
  assert.match(fromEnv, /OK\s+FIGMA_TOKEN: 設定あり（環境変数）/);
  const noFile = { ...env, DS_SYNC_TOKENS_FILE: path.join(tmp("none"), "tokens.env") };
  const none = formatDoctor(await doctor({ syncDir: sync, env: noFile, offline: true, keychain: true, security: fakeSecurity({}), git: () => "" }));
  assert.match(none, /OK\s+トークンのファイル: .* は無い/);
  assert.match(none, /要対応\s+FIGMA_TOKEN: 無い（環境変数にもファイルにもキーチェーンにも無い）\n\s+→ .*自分のターミナルで bash .*scripts\/set-tokens\.sh を実行して保存する（既定はファイル ~\/\.config\/ds-sync\/tokens\.env に保存/);
  assert.match(none, /要対応\s+Notion: データソースはある.*NOTION_TOKEN が無い/);
  const noKeychain = formatDoctor(await doctor({ syncDir: sync, env: noFile, offline: true, keychain: false, git: () => "" }));
  assert.match(noKeychain, /FIGMA_TOKEN: 無い（環境変数にもファイルにも無い）/);
  const locked = formatDoctor(await doctor({ syncDir: sync, env: noFile, offline: true, keychain: true, security: fakeSecurity("locked"), git: () => "" }));
  assert.match(locked, /FIGMA_TOKEN: キーチェーンがロックされていて読めない/);
});

await scenario("doctor: ファイルやフォルダを本人以外が読めるなら要対応（直し方 chmod 600・chmod 700）。トークンは読めていても", async () => {
  const work = workWithConfig();
  const { file, dir } = tokenFile(`FIGMA_TOKEN=${FILE_FIGMA}\n`, { fileMode: 0o640, dirMode: 0o755 });
  const r = await doctor({ syncDir: sync, env: { HOME: tmp("h"), DS_SYNC_HOME: work, DS_SYNC_TOKENS_FILE: file }, offline: true, keychain: false, git: () => "" });
  const text = formatDoctor(r);
  assert.match(text, new RegExp(`要対応\\s+トークンのファイル: .*本人以外も読める（権限 640）.*\\n\\s+→ chmod 600 ${file} と chmod 700 ${dir}`));
  assert.match(text, /OK\s+FIGMA_TOKEN: 設定あり（ファイル）/);
  assert.ok(r.failed >= 1);
  assert.ok(!text.includes(FILE_FIGMA));
});

await scenario("CLI: 環境変数が無ければ、ファイル、次に本物の security と同じ呼び方でキーチェーンから読む（doctor --offline）。値は出さない", () => {
  const fake = fakeBin({ items: { FIGMA_TOKEN: FIGMA, NOTION_TOKEN: NOTION } });
  const { file } = tokenFile(`NOTION_TOKEN=${FILE_NOTION}\n`);
  const env = withPath(fake.bin, { ...process.env, DS_SYNC_KEYCHAIN: "1", DS_SYNC_TOKENS_FILE: file, DS_SYNC_CONFIG: path.join(here, "fixtures", "platforms.json") });
  const r = spawnSync(process.execPath, [path.join(sync, "ds-sync.mjs"), "doctor", "--offline"], { encoding: "utf8", env });
  assert.match(r.stdout, /OK\s+FIGMA_TOKEN: 設定あり（キーチェーン）/, r.stdout + r.stderr);
  assert.ok(![FIGMA, NOTION, FILE_NOTION].some((v) => (r.stdout + r.stderr).includes(v)));
  assert.match(fake.calls(), /find-generic-password -s ds-sync -a FIGMA_TOKEN -w/);
  assert.doesNotMatch(fake.calls(), /-a NOTION_TOKEN/, "ファイルにあるものはキーチェーンを見ない");
});

await scenario("CLI: 権限が緩いファイルなら、run などは警告を出して続ける（値は出さない）", () => {
  const { file } = tokenFile(`FIGMA_TOKEN=${FILE_FIGMA}\n`, { fileMode: 0o644 });
  const env = { ...process.env, DS_SYNC_TOKENS_FILE: file, DS_SYNC_CONFIG: path.join(tmp("none"), "platforms.json") };
  const r = spawnSync(process.execPath, [path.join(sync, "ds-sync.mjs"), "run"], { encoding: "utf8", env });
  assert.match(r.stderr, /::warning::トークンのファイルを直してください: .*本人以外も読める（権限 644）.*chmod 600/, r.stderr);
  assert.doesNotMatch(r.stderr, /FIGMA_TOKEN（Figma の REST API 用のプランアクセストークン）がありません/, "ファイルのトークンを読んでいない");
  assert.ok(!(r.stdout + r.stderr).includes(FILE_FIGMA));
});

await scenario("set-tokens.sh: --status はファイルとキーチェーンそれぞれの有無だけ（端末が無くてもよい）、--delete は --store に応じて 1 つ消す（端末が無ければ止まる）。値を引数にも出力にも出さない", () => {
  if (!python) return "skip";
  const fake = fakeBin({ items: { FIGMA_TOKEN: FIGMA } });
  const { file } = tokenFile(`# memo\nNOTION_TOKEN=${FILE_NOTION}\nCHECKOUT_TOKEN=""\nOTHER=keep\n`);
  const env = withPath(fake.bin, { ...process.env, DS_SYNC_KEYCHAIN: "1", DS_SYNC_TOKENS_FILE: file });
  const status = spawnSync("bash", [script, "--status"], { encoding: "utf8", env });
  assert.equal(status.status, 0, status.stderr);
  assert.match(status.stdout, /ファイル（.*tokens\.env。権限 600）\n {2}FIGMA_TOKEN: 無し\n {2}NOTION_TOKEN: 保存あり\n {2}CHECKOUT_TOKEN: 無し\n {2}DS_SYNC_GITHUB_TOKEN: 無し/);
  assert.match(status.stdout, /キーチェーン（サービス名 ds-sync）\n {2}FIGMA_TOKEN: 保存あり\n {2}NOTION_TOKEN: 無し/);
  assert.ok(![FIGMA, FILE_NOTION].some((v) => status.stdout.includes(v)));
  assert.doesNotMatch(fake.calls(), / -w/, "--status で値を読んだ");
  const before = fs.readFileSync(file, "utf8");
  const noTty = spawnSync("bash", [script, "--delete", "NOTION_TOKEN"], { encoding: "utf8", env });
  assert.equal(noTty.status, 2, "端末が無いのに消した");
  assert.match(noTty.stderr, /自分のターミナル（Terminal\.app など）で実行してください/);
  assert.equal(fs.readFileSync(file, "utf8"), before);
  const noTtyKc = spawnSync("bash", [script, "--store", "keychain", "--delete", "FIGMA_TOKEN"], { encoding: "utf8", env });
  assert.equal(noTtyKc.status, 2);
  assert.ok(fs.existsSync(path.join(fake.store, "FIGMA_TOKEN")), "端末が無いのにキーチェーンから消した");
  assert.doesNotMatch(fake.calls(), /delete-generic-password/);
  const del = inTerminal(["bash", script, "--delete", "NOTION_TOKEN"], [], env);
  assert.equal(del.status, 0, del.stdout);
  assert.match(del.stdout, /NOTION_TOKEN をファイル（.*）から消しました/);
  assert.equal(fs.readFileSync(file, "utf8"), `# memo\nCHECKOUT_TOKEN=""\nOTHER=keep\n`, "ほかの行は残す");
  assert.equal(mode(file), 0o600);
  assert.ok(fs.existsSync(path.join(fake.store, "FIGMA_TOKEN")), "--store が無ければキーチェーンは消さない");
  const delKc = inTerminal(["bash", script, "--store", "keychain", "--delete", "FIGMA_TOKEN"], [], env);
  assert.equal(delKc.status, 0, delKc.stdout);
  assert.ok(!fs.existsSync(path.join(fake.store, "FIGMA_TOKEN")));
  assert.equal(spawnSync("bash", [script, "--delete", "SOMETHING"], { encoding: "utf8", env }).status, 2, "知らない名前は消さない");
  assert.equal(spawnSync("bash", [script, "--store", "vault"], { encoding: "utf8", env }).status, 2, "知らない保存先");
  assert.ok(![FIGMA, FILE_NOTION].some((v) => fake.calls().includes(v)), "値が security の引数に出た");
  const loose = tokenFile("FIGMA_TOKEN=x\n", { fileMode: 0o644, dirMode: 0o755 });
  const looseStatus = spawnSync("bash", [script, "--status"], { encoding: "utf8", env: { ...env, DS_SYNC_TOKENS_FILE: loose.file } });
  assert.match(looseStatus.stdout, /権限 644。本人以外も読める：chmod 600 .*。フォルダを本人以外も読める：chmod 700/);
});

await scenario("set-tokens.sh: 端末が無いと保存を始めずに止まる。macOS 以外ではキーチェーンは使えないが、ファイルは使える", () => {
  const fake = fakeBin();
  const file = path.join(tmp("cfg"), "ds-sync", "tokens.env");
  const env = withPath(fake.bin, { ...process.env, DS_SYNC_KEYCHAIN: "1", DS_SYNC_TOKENS_FILE: file });
  const noTty = spawnSync("bash", [script], { encoding: "utf8", input: `${FILE_FIGMA}\n`, env });
  assert.equal(noTty.status, 2);
  assert.match(noTty.stderr, /自分のターミナル（Terminal\.app など）で実行してください。エージェントには実行させず/);
  assert.ok(!fs.existsSync(file), "端末が無いのにファイルを作った");
  const noTtyKc = spawnSync("bash", [script, "--store", "keychain"], { encoding: "utf8", input: "y\n", env });
  assert.equal(noTtyKc.status, 2);
  assert.doesNotMatch(fake.calls(), /add-generic-password/);
  const linux = fakeBin({ os: "Linux" });
  const linuxEnv = withPath(linux.bin, { ...process.env, DS_SYNC_TOKENS_FILE: file });
  delete linuxEnv.DS_SYNC_KEYCHAIN;
  const kc = spawnSync("bash", [script, "--store", "keychain", "--delete", "FIGMA_TOKEN"], { encoding: "utf8", env: linuxEnv });
  assert.equal(kc.status, 2);
  assert.match(kc.stderr, /キーチェーンは使えません（macOS ではないので使えない）/);
  const status = spawnSync("bash", [script, "--status"], { encoding: "utf8", env: linuxEnv });
  assert.equal(status.status, 0, status.stderr);
  assert.match(status.stdout, /ファイル（.*まだ無い）[\s\S]*キーチェーン（macOS ではないので使えない）/);
  assert.equal(linux.calls(), "", "macOS 以外で security を呼んだ");
  const off = spawnSync("bash", [script, "--status"], { encoding: "utf8", env: { ...env, DS_SYNC_KEYCHAIN: "0" } });
  assert.match(off.stdout, /キーチェーン（DS_SYNC_KEYCHAIN=0 なので見ない）/);
});

await scenario("set-tokens.sh（ファイル、擬似端末で入力）：フォルダ 700・ファイル 600 で作る。同じ名前は置き換え、空の入力は今の値を残す。値は画面に出ない", () => {
  if (!python) return "skip";
  const fake = fakeBin({ os: "Linux" });
  const dir = path.join(tmp("cfg"), "ds-sync");
  const file = path.join(dir, "tokens.env");
  const env = withPath(fake.bin, { ...process.env, DS_SYNC_TOKENS_FILE: file });
  const first = inTerminal(["bash", script], [FILE_FIGMA, FILE_NOTION, "", ""], env);
  assert.equal(first.status, 0, first.stdout + first.stderr);
  assert.equal(mode(dir), 0o700, "フォルダの権限");
  assert.equal(mode(file), 0o600, "ファイルの権限");
  assert.deepEqual(parseTokensFile(fs.readFileSync(file, "utf8")), { FIGMA_TOKEN: FILE_FIGMA, NOTION_TOKEN: FILE_NOTION });
  assert.match(first.stdout, /保存しました（値は表示しません）。エージェントには値を伝えないでください。このファイル（.*）をエージェントに読ませないでください/);
  assert.ok(![FILE_FIGMA, FILE_NOTION].some((v) => first.stdout.includes(v)), "値が画面に出た");
  assert.deepEqual(fs.readdirSync(dir), ["tokens.env"], "一時ファイルが残った");
  fs.appendFileSync(file, "# 自分のメモ\nOTHER=keep\n");
  const second = inTerminal(["bash", script, "--store", "file"], ["figd_SECOND", "", "", ""], env);
  assert.equal(second.status, 0, second.stdout + second.stderr);
  const text = fs.readFileSync(file, "utf8");
  assert.deepEqual(parseTokensFile(text), { NOTION_TOKEN: FILE_NOTION, OTHER: "keep", FIGMA_TOKEN: "figd_SECOND" }, "置き換えと、空の入力で残すこと");
  assert.equal(text.match(/FIGMA_TOKEN=/g).length, 1, "同じ名前の行が 2 つある");
  assert.match(text, /# 自分のメモ/);
  assert.equal(mode(file), 0o600);
  assert.ok(!second.stdout.includes("figd_SECOND"));
  assert.equal(readToken("FIGMA_TOKEN", { env: { DS_SYNC_TOKENS_FILE: file }, keychain: false }).source, "file", "ds-sync がそのまま読める");
  const skipAll = inTerminal(["bash", script], ["", "", "", ""], env);
  assert.equal(skipAll.status, 0);
  assert.match(skipAll.stdout, /何も保存していません/);
  assert.equal(fs.readFileSync(file, "utf8"), text, "全部飛ばしたのに変わった");
  assert.equal(fake.calls(), "", "ファイルのときに security を呼んだ");
});

console.log(results.join("\n"));
const failed = results.filter((r) => r.startsWith("FAIL")).length;
console.log(`\n${results.length} 件中、期待どおり ${results.length - failed}${results.some((r) => r.startsWith("skip")) ? "（skip は python3 が無いので飛ばしたもの）" : ""}`);
