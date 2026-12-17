// Where tokens are read (the environment, then the token file), that the token file is checked
// (permissions, owner, place), and that the values never reach any output. The token file is always
// in a temporary folder (DS_SYNC_TOKENS_FILE). set-tokens.sh's questions are answered through a
// pseudo-terminal (python3's pty; skipped when there is no python3).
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

await scenario("読む順：環境変数 → ファイル。空の値は無いのと同じ。ファイルが無いのは問題にせず、読めないファイルは「読めない」と分ける", () => {
  const { file } = tokenFile(`FIGMA_TOKEN=${FILE_FIGMA}\nNOTION_TOKEN=\n`);
  const env = { DS_SYNC_TOKENS_FILE: file };
  assert.deepEqual(readToken("FIGMA_TOKEN", { env: { ...env, FIGMA_TOKEN: "from-env" } }), { value: "from-env", source: "env" }, "環境変数がファイルより先");
  assert.deepEqual(readToken("FIGMA_TOKEN", { env }), { value: FILE_FIGMA, source: "file" }, "環境変数に無ければファイル");
  assert.deepEqual(readToken("FIGMA_TOKEN", { env: { ...env, FIGMA_TOKEN: "" } }), { value: FILE_FIGMA, source: "file" }, "空の環境変数は無いのと同じ");
  assert.deepEqual(readToken("NOTION_TOKEN", { env }), { value: null, source: null }, "ファイルの値が空なら無い");
  assert.deepEqual(readToken("CHECKOUT_TOKEN", { env }), { value: null, source: null }, "行が無ければ無い（問題にしない）");
  assert.deepEqual(readToken("FIGMA_TOKEN", { env: { DS_SYNC_TOKENS_FILE: path.join(tmp("none"), "tokens.env") } }), { value: null, source: null }, "ファイルが無いのは問題にしない");
  const notAFile = readToken("FIGMA_TOKEN", { env: { DS_SYNC_TOKENS_FILE: tmp("dir-as-file") } });
  assert.equal(notAFile.value, null);
  assert.match(notAFile.problem, /トークンのファイル .* を読めない（EISDIR）/);
  assert.equal(tokensFilePath({ HOME: "/h" }), path.join("/h", ".config", "ds-sync", "tokens.env"), "既定は ~/.config/ds-sync/tokens.env");
  assert.equal(tokensFilePath({ HOME: "/h", DS_SYNC_TOKENS_FILE: "~/x/t.env" }), path.join("/h", "x", "t.env"), "DS_SYNC_TOKENS_FILE の ~ を展開する");
});

await scenario("applyTokens: 環境変数に無いものだけをファイルから補い、どこから来たか（env／file）だけを返す", () => {
  const { file } = tokenFile(`FIGMA_TOKEN=${FILE_FIGMA}\nNOTION_TOKEN=file-notion\nCHECKOUT_TOKEN=file-checkout\n`);
  const env = { DS_SYNC_TOKENS_FILE: file, NOTION_TOKEN: "env-notion" };
  const warnings = [];
  const sources = applyTokens(env, { warn: (m) => warnings.push(m) });
  assert.deepEqual(sources, { FIGMA_TOKEN: "file", NOTION_TOKEN: "env", CHECKOUT_TOKEN: "file", DS_SYNC_GITHUB_TOKEN: null });
  assert.equal(env.CHECKOUT_TOKEN, "file-checkout");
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
  const sources = applyTokens(env, { warn: (m) => warnings.push(m) });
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

await scenario("doctor: どこから読んだか（環境変数／ファイル）だけを出し、無ければ set-tokens.sh の実行のしかたを出す。値は出さない", async () => {
  const work = workWithConfig();
  const { file } = tokenFile(`FIGMA_TOKEN=${FILE_FIGMA}\nNOTION_TOKEN=${FILE_NOTION}\n`);
  const env = { HOME: tmp("h"), DS_SYNC_HOME: work, DS_SYNC_TOKENS_FILE: file };
  const seen = [];
  const fetch = async (url, init) => (seen.push(JSON.stringify([url, init.headers])), new Response("{}", { status: 200, headers: { "content-type": "application/json" } }));
  const r = await doctor({ syncDir: sync, env, fetch, git: () => "" });
  const text = formatDoctor(r);
  assert.match(text, /OK\s+トークンのファイル: .*tokens\.env（本人だけが読める。値は表示しない）/);
  assert.match(text, /OK\s+FIGMA_TOKEN: 設定あり（ファイル）/);
  assert.match(text, /OK\s+Notion: トークン 設定あり（ファイル）・データソース（platforms.json の notion.dataSourceId）/);
  assert.ok(![FILE_FIGMA, FILE_NOTION].some((v) => text.includes(v)), "値が出ている");
  assert.ok(seen.some((s) => s.includes("data_sources/ds-from-config")), "platforms.json のデータソースで確かめる");
  assert.ok(seen.some((s) => s.includes(FILE_FIGMA)), "ファイルのトークンで Figma に届くか確かめる");
  const fromEnv = formatDoctor(await doctor({ syncDir: sync, env: { ...env, FIGMA_TOKEN: "env-value" }, offline: true, git: () => "" }));
  assert.match(fromEnv, /OK\s+FIGMA_TOKEN: 設定あり（環境変数）/);
  assert.match(fromEnv, /OK\s+Notion: トークン 設定あり（ファイル）/, "環境変数に無いものはファイルから");
  const noFile = { ...env, DS_SYNC_TOKENS_FILE: path.join(tmp("none"), "tokens.env") };
  const none = formatDoctor(await doctor({ syncDir: sync, env: noFile, offline: true, git: () => "" }));
  assert.match(none, /OK\s+トークンのファイル: .* は無い/);
  assert.match(none, /要対応\s+FIGMA_TOKEN: 無い（環境変数にもファイルにも無い）\n\s+→ .*自分のターミナルで bash .*scripts\/set-tokens\.sh を実行して保存する（既定はファイル ~\/\.config\/ds-sync\/tokens\.env に保存/);
  assert.match(none, /要対応\s+Notion: データソースはある.*NOTION_TOKEN が無い/);
  const unreadable = formatDoctor(await doctor({ syncDir: sync, env: { ...env, DS_SYNC_TOKENS_FILE: tmp("dir-as-file") }, offline: true, git: () => "" }));
  assert.match(unreadable, /要対応\s+FIGMA_TOKEN: トークンのファイル .* を読めない（EISDIR）\n\s+→ ファイルの持ち主と権限を確かめる/);
});

await scenario("doctor: ファイルやフォルダを本人以外が読めるなら要対応（直し方 chmod 600・chmod 700）。トークンは読めていても", async () => {
  const work = workWithConfig();
  const { file, dir } = tokenFile(`FIGMA_TOKEN=${FILE_FIGMA}\n`, { fileMode: 0o640, dirMode: 0o755 });
  const r = await doctor({ syncDir: sync, env: { HOME: tmp("h"), DS_SYNC_HOME: work, DS_SYNC_TOKENS_FILE: file }, offline: true, git: () => "" });
  const text = formatDoctor(r);
  assert.match(text, new RegExp(`要対応\\s+トークンのファイル: .*本人以外も読める（権限 640）.*\\n\\s+→ chmod 600 ${file} と chmod 700 ${dir}`));
  assert.match(text, /OK\s+FIGMA_TOKEN: 設定あり（ファイル）/);
  assert.ok(r.failed >= 1);
  assert.ok(!text.includes(FILE_FIGMA));
});

await scenario("CLI: 環境変数が無ければファイルから読む（doctor --offline）。環境変数があればそちらを使う。値は出さない", () => {
  const { file } = tokenFile(`FIGMA_TOKEN=${FILE_FIGMA}\nNOTION_TOKEN=${FILE_NOTION}\n`);
  const env = { ...process.env, DS_SYNC_TOKENS_FILE: file, DS_SYNC_CONFIG: path.join(here, "fixtures", "platforms.json") };
  const r = spawnSync(process.execPath, [path.join(sync, "ds-sync.mjs"), "doctor", "--offline"], { encoding: "utf8", env });
  assert.match(r.stdout, /OK\s+FIGMA_TOKEN: 設定あり（ファイル）/, r.stdout + r.stderr);
  assert.ok(![FILE_FIGMA, FILE_NOTION].some((v) => (r.stdout + r.stderr).includes(v)));
  const e = spawnSync(process.execPath, [path.join(sync, "ds-sync.mjs"), "doctor", "--offline"], { encoding: "utf8", env: { ...env, FIGMA_TOKEN: "figd_ENV-VALUE-do-not-print" } });
  assert.match(e.stdout, /OK\s+FIGMA_TOKEN: 設定あり（環境変数）/, e.stdout + e.stderr);
  assert.ok(!(e.stdout + e.stderr).includes("figd_ENV-VALUE-do-not-print"));
});

await scenario("CLI: 権限が緩いファイルなら、run などは警告を出して続ける（値は出さない）", () => {
  const { file } = tokenFile(`FIGMA_TOKEN=${FILE_FIGMA}\n`, { fileMode: 0o644 });
  const env = { ...process.env, DS_SYNC_TOKENS_FILE: file, DS_SYNC_CONFIG: path.join(tmp("none"), "platforms.json") };
  const r = spawnSync(process.execPath, [path.join(sync, "ds-sync.mjs"), "run"], { encoding: "utf8", env });
  assert.match(r.stderr, /::warning::トークンのファイルを直してください: .*本人以外も読める（権限 644）.*chmod 600/, r.stderr);
  assert.doesNotMatch(r.stderr, /FIGMA_TOKEN（Figma の REST API 用のプランアクセストークン）がありません/, "ファイルのトークンを読んでいない");
  assert.ok(!(r.stdout + r.stderr).includes(FILE_FIGMA));
});

await scenario("set-tokens.sh: --status はファイルの各トークンの有無だけ（端末が無くてもよい）、--delete は 1 つ消す（端末が無ければ止まる）。値を出力に出さない", () => {
  if (!python) return "skip";
  const { file } = tokenFile(`# memo\nFIGMA_TOKEN=${FILE_FIGMA}\nNOTION_TOKEN=${FILE_NOTION}\nCHECKOUT_TOKEN=""\nOTHER=keep\n`);
  const env = { ...process.env, DS_SYNC_TOKENS_FILE: file };
  const status = spawnSync("bash", [script, "--status"], { encoding: "utf8", env });
  assert.equal(status.status, 0, status.stderr);
  assert.match(status.stdout, /ファイル（.*tokens\.env。権限 600）\n {2}FIGMA_TOKEN: 保存あり\n {2}NOTION_TOKEN: 保存あり\n {2}CHECKOUT_TOKEN: 無し\n {2}DS_SYNC_GITHUB_TOKEN: 無し\n?$/);
  assert.ok(![FILE_FIGMA, FILE_NOTION].some((v) => status.stdout.includes(v)));
  const before = fs.readFileSync(file, "utf8");
  const noTty = spawnSync("bash", [script, "--delete", "NOTION_TOKEN"], { encoding: "utf8", env });
  assert.equal(noTty.status, 2, "端末が無いのに消した");
  assert.match(noTty.stderr, /自分のターミナル（端末）で実行してください/);
  assert.equal(fs.readFileSync(file, "utf8"), before);
  const del = inTerminal(["bash", script, "--delete", "NOTION_TOKEN"], [], env);
  assert.equal(del.status, 0, del.stdout);
  assert.match(del.stdout, /NOTION_TOKEN をファイル（.*）から消しました/);
  assert.equal(fs.readFileSync(file, "utf8"), `# memo\nFIGMA_TOKEN=${FILE_FIGMA}\nCHECKOUT_TOKEN=""\nOTHER=keep\n`, "ほかの行は残す");
  assert.equal(mode(file), 0o600);
  assert.ok(![FILE_FIGMA, FILE_NOTION].some((v) => del.stdout.includes(v)));
  const again = inTerminal(["bash", script, "--delete", "NOTION_TOKEN"], [], env);
  assert.equal(again.status, 0, again.stdout);
  assert.match(again.stdout, /NOTION_TOKEN はファイル（.*）に保存されていません/);
  assert.equal(spawnSync("bash", [script, "--delete", "SOMETHING"], { encoding: "utf8", env }).status, 2, "知らない名前は消さない");
  assert.equal(spawnSync("bash", [script, "--bogus"], { encoding: "utf8", env }).status, 2, "知らないオプション");
  const loose = tokenFile("FIGMA_TOKEN=x\n", { fileMode: 0o644, dirMode: 0o755 });
  const looseStatus = spawnSync("bash", [script, "--status"], { encoding: "utf8", env: { ...env, DS_SYNC_TOKENS_FILE: loose.file } });
  assert.match(looseStatus.stdout, /権限 644。本人以外も読める：chmod 600 .*。フォルダを本人以外も読める：chmod 700/);
  const missing = spawnSync("bash", [script, "--status"], { encoding: "utf8", env: { ...env, DS_SYNC_TOKENS_FILE: path.join(tmp("cfg"), "ds-sync", "tokens.env") } });
  assert.equal(missing.status, 0, missing.stderr);
  assert.match(missing.stdout, /ファイル（.*まだ無い）/);
});

await scenario("set-tokens.sh: 端末が無いと保存を始めずに止まり、ファイルを作らない", () => {
  const file = path.join(tmp("cfg"), "ds-sync", "tokens.env");
  const env = { ...process.env, DS_SYNC_TOKENS_FILE: file };
  const noTty = spawnSync("bash", [script], { encoding: "utf8", input: `${FILE_FIGMA}\n`, env });
  assert.equal(noTty.status, 2);
  assert.match(noTty.stderr, /自分のターミナル（端末）で実行してください。エージェントには実行させず/);
  assert.ok(!fs.existsSync(path.dirname(file)), "端末が無いのにフォルダを作った");
  assert.ok(!(noTty.stdout + noTty.stderr).includes(FILE_FIGMA));
});

await scenario("set-tokens.sh（ファイル、擬似端末で入力）：フォルダ 700・ファイル 600 で作る。同じ名前は置き換え、空の入力は今の値を残す。値は画面に出ない", () => {
  if (!python) return "skip";
  const dir = path.join(tmp("cfg"), "ds-sync");
  const file = path.join(dir, "tokens.env");
  const env = { ...process.env, DS_SYNC_TOKENS_FILE: file };
  const first = inTerminal(["bash", script], [FILE_FIGMA, FILE_NOTION, "", ""], env);
  assert.equal(first.status, 0, first.stdout + first.stderr);
  assert.equal(mode(dir), 0o700, "フォルダの権限");
  assert.equal(mode(file), 0o600, "ファイルの権限");
  assert.deepEqual(parseTokensFile(fs.readFileSync(file, "utf8")), { FIGMA_TOKEN: FILE_FIGMA, NOTION_TOKEN: FILE_NOTION });
  assert.match(first.stdout, /保存しました（値は表示しません）。エージェントには値を伝えないでください。このファイル（.*）をエージェントに読ませないでください/);
  assert.ok(![FILE_FIGMA, FILE_NOTION].some((v) => first.stdout.includes(v)), "値が画面に出た");
  assert.deepEqual(fs.readdirSync(dir), ["tokens.env"], "一時ファイルが残った");
  fs.appendFileSync(file, "# 自分のメモ\nOTHER=keep\n");
  const second = inTerminal(["bash", script], ["figd_SECOND", "", "", ""], env);
  assert.equal(second.status, 0, second.stdout + second.stderr);
  const text = fs.readFileSync(file, "utf8");
  assert.deepEqual(parseTokensFile(text), { NOTION_TOKEN: FILE_NOTION, OTHER: "keep", FIGMA_TOKEN: "figd_SECOND" }, "置き換えと、空の入力で残すこと");
  assert.equal(text.match(/FIGMA_TOKEN=/g).length, 1, "同じ名前の行が 2 つある");
  assert.match(text, /# 自分のメモ/);
  assert.equal(mode(file), 0o600);
  assert.ok(!second.stdout.includes("figd_SECOND"));
  assert.equal(readToken("FIGMA_TOKEN", { env: { DS_SYNC_TOKENS_FILE: file } }).source, "file", "ds-sync がそのまま読める");
  const skipAll = inTerminal(["bash", script], ["", "", "", ""], env);
  assert.equal(skipAll.status, 0);
  assert.match(skipAll.stdout, /何も保存していません/);
  assert.equal(fs.readFileSync(file, "utf8"), text, "全部飛ばしたのに変わった");
});

console.log(results.join("\n"));
const failed = results.filter((r) => r.startsWith("FAIL")).length;
console.log(`\n${results.length} 件中、期待どおり ${results.length - failed}${results.some((r) => r.startsWith("skip")) ? "（skip は python3 が無いので飛ばしたもの）" : ""}`);
