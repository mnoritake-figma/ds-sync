// doctor and run, without network: fetch and git are replaced, the work folder (DS_SYNC_HOME) and the
// state are temporary folders. Checks the decisions (stop when nothing changed / look at everything the
// first time / --full), the summary on stdout, that a run with nothing to do writes nothing, the exit
// codes, and that token values never reach the output.
//   node <skill folder>/sync/test/commands.mjs（npm test --prefix <skill folder>/sync で全部）
import "./isolate.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { testHome } from "./isolate.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const sync = path.resolve(here, "..");
const SECRET = "figd_SECRET-VALUE-do-not-print";
const NOTION_SECRET = "ntn_SECRET-VALUE-do-not-print";
const fixtureDir = path.join(here, "fixtures", "run-repo"); // "dir": an absolute path
const config = {
  fileKey: "SampleFileKey000000000",
  fileUrl: "https://www.figma.com/design/SampleFileKey000000000",
  platforms: [{ id: "fixture", name: "Fixture", repo: "example/fixture", figmaConfig: "figma.config.json", allowlist: "allow.json", codeCheck: "typescript", dir: fixtureDir }],
};
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `ds-${name}-`));
const configFile = (cfg) => {
  const f = path.join(tmp("config"), "platforms.json");
  fs.writeFileSync(f, JSON.stringify(cfg));
  return f;
};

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
/** Run fn with console output captured; returns [result, text]. */
async function capture(fn) {
  const out = [];
  const { log, error, warn } = console;
  console.log = console.error = console.warn = (...a) => out.push(a.join(" "));
  try {
    return [await fn(), out.join("\n")];
  } finally {
    Object.assign(console, { log, error, warn });
  }
}
async function withEnv(env, fn) {
  const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(env)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  }
}
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

// ── doctor ────────────────────────────────────────────────────────────────────────────────
const { doctor, formatDoctor, preflight } = await import("../lib/doctor.mjs");
const okFetch = async (url) => (String(url).includes("api.figma.com") ? json({ meta: { component_sets: [{}, {}] } }) : json({ object: "data_source" }));
const item = (r, name) => r.items.find((i) => i.name.startsWith(name));
const items = (r, name) => r.items.filter((i) => i.name.startsWith(name));

await scenario("doctor: すべてそろっていれば必須の要対応は 0 件。トークンの値は出さない", async () => {
  const env = { DS_SYNC_CONFIG: configFile(config), FIGMA_TOKEN: SECRET, NOTION_TOKEN: NOTION_SECRET, NOTION_DATA_SOURCE_ID: "ds-1", DS_SYNC_STATE_DIR: tmp("state") };
  const r = await doctor({ syncDir: sync, env, fetch: okFetch, git: () => "" });
  const text = formatDoctor(r);
  assert.equal(r.failed, 0, text);
  assert.equal(item(r, "Figma の REST API").status, "ok");
  assert.equal(item(r, "Notion の API").status, "ok");
  assert.match(item(r, "照合の状態").detail, /初回の照合になる/);
  assert.ok(!text.includes(SECRET) && !text.includes(NOTION_SECRET), "トークンの値が出ている");
});

await scenario("doctor: platforms.json が無い・FIGMA_TOKEN が無い・依存が無いときは要対応（直し方つき）", async () => {
  const env = { DS_SYNC_CONFIG: path.join(tmp("none"), "platforms.json") };
  const r = await doctor({ syncDir: tmp("sync"), env, offline: true, git: () => "" });
  assert.equal(item(r, "platforms.json").status, "ng");
  assert.match(item(r, "platforms.json").fix, /platforms\.example\.json/);
  assert.equal(item(r, "依存").status, "ng");
  assert.match(item(r, "依存").fix, /npm ci --prefix \S*ds-sync-\S* --ignore-scripts/);
  assert.equal(item(r, "FIGMA_TOKEN").status, "ng");
  assert.equal(item(r, "Figma の REST API").status, "skip");
  assert.ok(r.failed >= 3);
  assert.deepEqual(preflight({ syncDir: tmp("sync2"), env }).length, 3, "run が止まる理由は 3 つ");
});

await scenario("doctor: 作業フォルダが無ければ作り方（mkdir と platforms.example.json のコピー）を出し、あれば OK。state は作業フォルダの state/", async () => {
  // DS_SYNC_HOME が無いときの既定は ~/ds-sync（HOME はテスト用の一時フォルダ）
  const home = tmp("home");
  const none = await doctor({ syncDir: sync, env: { HOME: home, FIGMA_TOKEN: SECRET }, offline: true, git: () => "" });
  assert.equal(item(none, "作業フォルダ").status, "ng");
  assert.match(item(none, "作業フォルダ").detail, new RegExp(`${path.join(home, "ds-sync")} が無い（DS_SYNC_HOME の既定）`));
  assert.equal(item(none, "作業フォルダ").fix, `作業フォルダを作って設定のひな形を置く: mkdir -p ~/ds-sync && cp ${path.join(sync, "platforms.example.json")} ~/ds-sync/platforms.json（配布元の README（https://github.com/mnoritake-figma/ds-sync）の 10.3）`);
  assert.match(item(none, "platforms.json").detail, new RegExp(`${path.join(home, "ds-sync", "platforms.json")} がありません`));
  // その手順のとおりに作ると、作業フォルダは OK。platforms.json はひな形の値が残っていると言う
  fs.mkdirSync(path.join(home, "ds-sync"));
  fs.copyFileSync(path.join(sync, "platforms.example.json"), path.join(home, "ds-sync", "platforms.json"));
  const made = await doctor({ syncDir: sync, env: { HOME: home, FIGMA_TOKEN: SECRET }, offline: true, git: () => "" });
  assert.equal(item(made, "作業フォルダ").status, "ok");
  assert.match(item(made, "platforms.json").detail, /ひな形の値（<…>）が残っています/);
  assert.equal(item(made, "照合の状態").detail, `${path.join(home, "ds-sync", "state")} に前回の結果が無い（次の run が初回の照合になる）`);
  // DS_SYNC_HOME を指定したら、その中を見る
  const other = tmp("other-home");
  fs.writeFileSync(path.join(other, "platforms.json"), JSON.stringify(config));
  const given = await doctor({ syncDir: sync, env: { HOME: home, DS_SYNC_HOME: other, FIGMA_TOKEN: SECRET }, offline: true, git: () => "" });
  assert.equal(item(given, "作業フォルダ").status, "ok");
  assert.equal(item(given, "platforms.json").status, "ok");
  assert.equal(given.failed, 0, formatDoctor(given));
});

await scenario("doctor: git は 2.31 以上（トークンを環境変数で渡すため）。古ければ要対応", async () => {
  const env = { DS_SYNC_CONFIG: configFile(config), FIGMA_TOKEN: SECRET };
  const ok = await doctor({ syncDir: sync, env, offline: true, git: () => "", gitVersion: "git version 2.39.5 (Apple Git-154)" });
  assert.equal(item(ok, "git").status, "ok");
  assert.equal(ok.failed, 0, formatDoctor(ok));
  const old = await doctor({ syncDir: sync, env, offline: true, git: () => "", gitVersion: "git version 2.30.9" });
  assert.equal(item(old, "git").status, "ng");
  assert.match(item(old, "git").detail, /2\.31 以上が要る/);
  assert.equal(old.failed, 1);
  // 指定しなければ、手元の git の版を読む
  assert.ok(item(await doctor({ syncDir: sync, env, offline: true, git: () => "" }), "git"));
});

await scenario("doctor: 場所の環境変数（DS_SYNC_HOME など）が相対パスなら要対応。run などは警告", async () => {
  const env = { DS_SYNC_CONFIG: configFile(config), FIGMA_TOKEN: SECRET };
  for (const name of ["DS_SYNC_HOME", "DS_SYNC_CONFIG", "DS_SYNC_STATE_DIR", "DS_SYNC_TOKENS_FILE"]) {
    const r = await doctor({ syncDir: sync, env: { ...env, [name]: "relative/place" }, offline: true, git: () => "", gitVersion: "git version 2.43.0" });
    assert.equal(item(r, "場所の環境変数").status, "ng", name);
    assert.match(item(r, "場所の環境変数").detail, new RegExp(`${name}=relative/place が相対パス`));
    assert.match(item(r, "場所の環境変数").fix, /絶対パスか ~/);
  }
  const tilde = await doctor({ syncDir: sync, env: { ...env, DS_SYNC_STATE_DIR: "~/state", DS_SYNC_TOKENS_FILE: "~/t.env" }, offline: true, git: () => "", gitVersion: "git version 2.43.0" });
  assert.equal(items(tilde, "場所の環境変数").length, 0, "~ で始まるパスは相対ではない");
  const stateDir = tmp("cli-rel");
  fs.writeFileSync(path.join(stateDir, "report.json"), JSON.stringify({ checkedAt: "2000-01-01T00:00:00Z", platforms: {} }));
  fs.writeFileSync(path.join(stateDir, "figma-snapshot.json"), JSON.stringify({ fileKey: config.fileKey, format: 2, components: {} }));
  const cli = spawnSync(process.execPath, [path.join(sync, "ds-sync.mjs"), "notion"], { encoding: "utf8", cwd: path.dirname(stateDir), env: { ...process.env, DS_SYNC_CONFIG: configFile(config), DS_SYNC_STATE_DIR: path.basename(stateDir) } });
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stderr, /::warning::DS_SYNC_STATE_DIR=ds-cli-rel-\w+ が相対パスです/);
});

await scenario("run の前の確認（preflight）: トークンのファイルを読めなければ「無い」ではなく、読めないと出す", async () => {
  const env = { DS_SYNC_CONFIG: configFile(config) };
  const a = preflight({ syncDir: sync, env: { ...env, DS_SYNC_TOKENS_FILE: tmp("dir-as-file") } }).join("\n");
  assert.match(a, /FIGMA_TOKEN.*を読めません: トークンのファイル .* を読めない（EISDIR）/);
  assert.ok(!/がありません/.test(a), a);
  const b = preflight({ syncDir: sync, env: { ...env, DS_SYNC_TOKENS_FILE: path.join(tmp("none"), "tokens.env") } }).join("\n");
  assert.match(b, /FIGMA_TOKEN.*がありません（環境変数にもファイルにも無い）/);
  const c = preflight({ syncDir: sync, env: { ...env, FIGMA_TOKEN: SECRET } }).join("\n");
  assert.doesNotMatch(c, /FIGMA_TOKEN/, c);
});

await scenario("doctor: 届かない（プロキシ・許可リスト）・トークンが違う・Notion の ID が片方だけ、を見分ける", async () => {
  const env = { DS_SYNC_CONFIG: configFile(config), FIGMA_TOKEN: SECRET, NOTION_TOKEN: NOTION_SECRET };
  const down = await doctor({ syncDir: sync, env, fetch: async () => Promise.reject(Object.assign(new Error("fetch failed"), { cause: { code: "ENOTFOUND" } })), git: () => "" });
  assert.match(item(down, "Figma の REST API").detail, /届かない（ENOTFOUND）/);
  assert.match(item(down, "Figma の REST API").fix, /api\.figma\.com・api\.notion\.com への通信を許可/);
  assert.equal(item(down, "Notion").status, "ng", "片方だけ");
  const proxy = await doctor({ syncDir: sync, env, fetch: async () => new Response("<html>blocked</html>", { status: 403, headers: { "content-type": "text/html" } }), git: () => "" });
  assert.match(item(proxy, "Figma の REST API").detail, /プロキシか許可リスト/);
  const calls = [];
  const denied = await doctor({ syncDir: sync, env, fetch: async (url, init) => (calls.push(Object.keys(init.headers)[0]), json({ status: 403, err: "Invalid token" }, 403)), git: () => "" });
  assert.match(item(denied, "Figma の REST API").detail, /トークンが受け付けられない/);
  assert.deepEqual(calls, ["X-Figma-Token", "Authorization"], "プランアクセストークンのため Bearer でも試す");
  const text = [down, proxy, denied].map(formatDoctor).join("\n");
  assert.ok(!text.includes(SECRET) && !text.includes(NOTION_SECRET));
});

await scenario("doctor: 各リポジトリは手元にあればファイルを確かめ、無ければ git ls-remote で取得できるかを見る", async () => {
  const cfg = {
    ...config,
    platforms: [
      ...config.platforms,
      { id: "swift", name: "SwiftUI", repo: "example/swift", figmaConfig: "Missing.config.json", allowlist: "allow.json", codeCheck: "swift-source", dir: fixtureDir },
      { id: "remote", name: "Remote", repo: "example/remote", figmaConfig: "figma.config.json", codeCheck: "typescript" },
      { id: "gone", name: "Gone", repo: "example/gone", figmaConfig: "figma.config.json", codeCheck: "typescript" },
    ],
  };
  const git = (a) => (a[0] === "ls-remote" && a[1].includes("example/remote") ? "abc123\trefs/heads/main\n" : "");
  const r = await doctor({ syncDir: sync, env: { DS_SYNC_CONFIG: configFile(cfg), FIGMA_TOKEN: SECRET }, fetch: okFetch, git });
  assert.equal(item(r, "リポジトリ fixture").status, "ok");
  assert.equal(item(r, "リポジトリ swift").status, "ng");
  assert.match(item(r, "リポジトリ swift").detail, /Missing\.config\.json が無い/);
  assert.match(item(r, "リポジトリ swift").fix, /figma\.config\.json を置く/);
  assert.equal(item(r, "リポジトリ remote").status, "ok");
  assert.match(item(r, "リポジトリ remote").detail, /取得できる/);
  assert.equal(item(r, "リポジトリ gone").status, "ng");
  const offline = await doctor({ syncDir: sync, env: { DS_SYNC_CONFIG: configFile(cfg), FIGMA_TOKEN: SECRET }, offline: true, git: () => assert.fail("--offline で git を呼んだ") });
  assert.equal(item(offline, "リポジトリ gone").status, "skip");
});

await scenario("codeCheck が typescript・swift-source 以外なら設定の誤り：doctor は要対応（直し方つき）、ほかのコマンドは 2 で止まる", async () => {
  const typo = { ...config, platforms: [...config.platforms, { id: "swift", name: "SwiftUI", repo: "example/swift", figmaConfig: "figma.config.json", codeCheck: "swift", dir: fixtureDir }] };
  const env = { DS_SYNC_CONFIG: configFile(typo), FIGMA_TOKEN: SECRET };
  const r = await doctor({ syncDir: sync, env, offline: true, git: () => "" });
  assert.equal(item(r, "platforms.json").status, "ng");
  assert.match(item(r, "platforms.json").detail, /swift の codeCheck "swift" を読めません。"typescript" か "swift-source" にしてください/);
  assert.match(item(r, "platforms.json").fix, /codeCheck を "typescript" か "swift-source" にする/);
  assert.ok(r.failed >= 1);
  for (const command of ["run", "check"]) {
    const cli = spawnSync(process.execPath, [path.join(sync, "ds-sync.mjs"), command], { encoding: "utf8", env: { ...process.env, ...env, DS_SYNC_STATE_DIR: tmp("state") } });
    assert.equal(cli.status, 2, `${command}: ${cli.stdout}${cli.stderr}`);
    assert.match(cli.stderr, /::error::.*codeCheck "swift" を読めません。"typescript" か "swift-source" にしてください/);
  }
  const fixed = { ...config, platforms: [...config.platforms, { ...typo.platforms[1], codeCheck: "swift-source" }] };
  const f = await doctor({ syncDir: sync, env: { DS_SYNC_CONFIG: configFile(fixed), FIGMA_TOKEN: SECRET }, offline: true, git: () => "" });
  assert.equal(item(f, "platforms.json").status, "ok");
});

await scenario("doctor・run（コマンド）: 続けられないときは理由を出して止まり（run は 2）、トークンの値は出さない", async () => {
  const env = { ...process.env, DS_SYNC_CONFIG: configFile(config), DS_SYNC_STATE_DIR: tmp("state") };
  delete env.FIGMA_TOKEN;
  const run = spawnSync(process.execPath, [path.join(sync, "ds-sync.mjs"), "run"], { encoding: "utf8", env });
  assert.equal(run.status, 2, run.stdout + run.stderr);
  assert.match(run.stderr, /FIGMA_TOKEN/);
  const doc = spawnSync(process.execPath, [path.join(sync, "ds-sync.mjs"), "doctor", "--offline"], { encoding: "utf8", env: { ...env, FIGMA_TOKEN: SECRET } });
  assert.equal(doc.status, 0, doc.stdout + doc.stderr);
  assert.match(doc.stdout, /OK\s+FIGMA_TOKEN: 設定あり/);
  assert.ok(!(doc.stdout + doc.stderr).includes(SECRET));
});

await scenario("notion・issues（コマンド）: モジュールを読み込めて、トークンが無ければ飛ばして 0 で終わる", async () => {
  const stateDir = tmp("cli-out");
  fs.writeFileSync(path.join(stateDir, "report.json"), JSON.stringify({ checkedAt: "2000-01-01T00:00:00Z", platforms: {} }));
  fs.writeFileSync(path.join(stateDir, "figma-snapshot.json"), JSON.stringify({ fileKey: config.fileKey, format: 2, components: {} }));
  const env = { ...process.env, DS_SYNC_CONFIG: configFile(config), DS_SYNC_STATE_DIR: stateDir };
  for (const k of ["NOTION_TOKEN", "NOTION_DATA_SOURCE_ID", "DS_SYNC_GITHUB_TOKEN", "GITHUB_TOKEN"]) delete env[k];
  for (const cmd of ["notion", "issues"]) {
    const r = spawnSync(process.execPath, [path.join(sync, "ds-sync.mjs"), cmd], { encoding: "utf8", env });
    assert.equal(r.status, 0, `${cmd}: ${r.stdout}${r.stderr}`);
    assert.ok(!/Cannot find module/.test(r.stderr), `${cmd}: ${r.stderr}`);
  }
});

// ── run ───────────────────────────────────────────────────────────────────────────────────
const { decide, runCommand } = await import("../lib/runner.mjs");

await scenario("run の判定: 初回は全部見る、変化が無ければ止まる、Figma の公開かリポジトリの commit が変われば照合する、--full は必ず", () => {
  const base = { hasState: true, prevPublish: { "1:1": "a" }, nextPublish: { "1:1": "a" }, prevHeads: { web: "c1" }, heads: { web: "c1" } };
  assert.equal(decide({ ...base, hasState: false }).go, true);
  assert.equal(decide({ ...base, prevHeads: undefined }).first, true);
  assert.equal(decide(base).go, false);
  assert.deepEqual(decide({ ...base, nextPublish: { "1:1": "b" } }).figma, ["1:1"]);
  assert.deepEqual(decide({ ...base, heads: { web: "c2" } }).repos, ["web"]);
  assert.equal(decide({ ...base, heads: { web: null } }).go, true, "commit が読めなければ変化ありとみなす");
  assert.equal(decide({ ...base, full: true }).go, true);
});

/** A Figma REST that serves the fixture's components; `options` of Inline Enum and the publish time can change. */
function figmaFake(state) {
  const set = (name, props) => ({
    document: { type: "COMPONENT_SET", name, children: [], componentPropertyDefinitions: Object.fromEntries(Object.entries(props).map(([n, p]) => [n, { type: p[0], ...(p[1] ? { variantOptions: p[1] } : {}) }])) },
  });
  const nodes = () => ({
    "1:1": set("Inline Enum", { Size: ["VARIANT", state.sizes] }),
    "1:2": set("Ternary Var", { "Has Label": ["BOOLEAN"], Label: ["TEXT"] }),
    "1:3": set("Boolean No False", { "Has Icon": ["BOOLEAN"] }),
    "1:4": set("Nested Map", { Kind: ["VARIANT", ["Info", "Error"]], Level: ["VARIANT", ["Low", "High"]] }),
    "1:5": set("And Attribute", { Dismissible: ["BOOLEAN"] }),
    "1:6": set("Spread", { Size: ["VARIANT", ["Small", "Medium"]], Opaque: ["BOOLEAN"] }),
    "2:1": set("Action", { Label: ["TEXT"] }),
    "3:1": set("Throws", { Size: ["VARIANT", ["Small", "Medium"]] }),
    "3:2": set("Broken", {}),
  });
  return async (url) => {
    state.calls++;
    const u = new URL(url);
    if (u.pathname.endsWith("/component_sets"))
      return json({
        meta: {
          component_sets: [
            { node_id: "1:1", key: "k", name: "Inline Enum", updated_at: state.updated, containing_frame: { pageName: "Components" } },
            ...(state.alsoPublished ?? []).map((id) => ({ node_id: id, key: `k-${id}`, name: id, updated_at: state.updated, containing_frame: { pageName: "Components" } })),
          ],
        },
      });
    if (u.pathname.endsWith("/components")) return json({ meta: { components: [] } });
    const ids = u.searchParams.get("ids").split(",");
    const all = nodes();
    return json({ nodes: Object.fromEntries(ids.map((id) => [id, all[id] ?? null])) });
  };
}

/** Every file under dir with its content and mtime, to see that nothing was written. */
const fileState = (dir) =>
  fs.existsSync(dir)
    ? Object.fromEntries(
        fs.readdirSync(dir, { recursive: true }).sort().map((f) => {
          const full = path.join(dir, f);
          const st = fs.statSync(full);
          return [f, st.isDirectory() ? "dir" : `${st.mtimeMs} ${fs.readFileSync(full, "utf8")}`];
        }),
      )
    : null;

await scenario("run: 初回は全部見て記録し、変化が無ければ止まって何も書かず、--full・Figma の公開・commit の変化で照合し直す。結果は標準出力だけ", async () => {
  const stateDir = tmp("run-state");
  const figma = { sizes: ["Small", "Medium", "Large"], updated: "2026-01-01", calls: 0 };
  let head = "c1";
  const git = (a) => (a.includes("log") ? `${head}\n` : assert.fail(`想定外の git: ${a.join(" ")}`));
  const realFetch = globalThis.fetch;
  globalThis.fetch = figmaFake(figma);
  const go = (args = []) => withEnv({ FIGMA_TOKEN: SECRET, NOTION_TOKEN: undefined, NOTION_DATA_SOURCE_ID: undefined }, () => capture(() => runCommand({ config, args, env: process.env, git, stateDir })));
  try {
    // 1 回目: 前回の記録が無いので全部見る
    let [code, text] = await go();
    assert.equal(code, 0, text);
    assert.match(text, /照合した理由: 初回/);
    assert.match(text, /前回の照合: なし（初回。今あるずれをすべて「増えた」として数える）/);
    assert.match(text, /件数:\n {2}- Fixture: 一致 \d+ \/ 要対応 \d+ \/ 未対応 \d+ \/ Figma から削除 \d+/);
    assert.match(text, /Figma のスナップショット: \d{4}-\d\d-\d\dT/);
    assert.doesNotMatch(text, /前回から増えたずれ（0 件）/, "初回は今あるずれを増えたものとして数える");
    assert.match(text, /Notion: 書かなかった（NOTION_TOKEN か、データソースの ID/);
    assert.deepEqual(fs.readdirSync(stateDir).sort(), ["figma-snapshot.json", "publish-index.json", "report.json", "run-index.json"], "state に書くのはこの 4 つだけ（要約は標準出力）");
    assert.ok(!text.includes(SECRET), "トークンの値が出ている");
    // 2 回目: 何も変わっていない → 照合しない（Figma は公開の一覧の 2 回だけ）。state のファイルは 1 つも書き換えない
    const before = fileState(stateDir);
    await new Promise((r) => setTimeout(r, 20)); // 書き換えれば mtime が変わるだけの間をあける
    figma.calls = 0;
    [code, text] = await go();
    assert.equal(code, 0);
    assert.match(text, /照合しなかった: 前回から変化なし/);
    assert.match(text, /前回の照合: \d{4}-/);
    assert.equal(figma.calls, 2);
    assert.deepEqual(fileState(stateDir), before, "変化が無い run が state を書き換えた");
    // --full: 変化が無くても照合する。前回と同じなので増えたずれは 0 件
    [code, text] = await go(["--full"]);
    assert.match(text, /照合した理由: --full/);
    assert.match(text, /前回から増えたずれ（0 件）\nなし/);
    // リポジトリの commit が変わった → 照合する
    head = "c2";
    [, text] = await go();
    assert.match(text, /照合した理由: リポジトリ fixture に変化/);
    assert.match(text, /commit が変わったリポジトリ: fixture/);
    // Figma で Size に XL を足して公開した → 照合し、増えたずれ（option_added）を出す。--fail-on-new-drift なら 1
    figma.sizes = ["Small", "Medium", "Large", "XL"];
    figma.updated = "2026-02-01";
    [code, text] = await go(["--fail-on-new-drift"]);
    assert.equal(code, 1);
    assert.match(text, /公開に変化があった部品: Inline Enum \(1:1\)/);
    assert.match(text, /前回から増えたずれ（1 件）\n- Fixture: Inline Enum \(1:1\): option_added:Size\n {2}- /);
    // Figma で XL を消した → XL を含む option_added は解消したずれに出る（比べるのは直前の report）
    figma.sizes = ["Small", "Medium", "Large"];
    figma.updated = "2026-03-01";
    [, text] = await go();
    assert.match(text, /前回から解消したずれ（1 件）\n- Fixture: Inline Enum \(1:1\): option_added:Size/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

await scenario("run: 作業フォルダ（DS_SYNC_HOME）に state/ と .platforms/<id> を作り、取得の一時フォルダの残りを消す", async () => {
  const home = process.env.DS_SYNC_HOME;
  assert.ok(home.startsWith(testHome), "テストの作業フォルダは一時フォルダの中");
  fs.rmSync(home, { recursive: true, force: true });
  const remote = { ...config, platforms: [{ ...config.platforms[0], dir: undefined }] };
  delete remote.platforms[0].dir;
  // 前の run が途中で止まって残した一時フォルダ
  fs.mkdirSync(path.join(home, ".platforms", "fixture.tmp-99999"), { recursive: true });
  const figma = { sizes: ["Small", "Medium", "Large"], updated: "2026-01-01", calls: 0 };
  const calls = [];
  const git = (a) => {
    calls.push(a[0]);
    if (a[0] === "ls-remote") return "r1\trefs/heads/main\n";
    if (a[0] === "clone") return fs.cpSync(fixtureDir, a[a.length - 1], { recursive: true }), "";
    if (a.includes("log")) return "r1\n";
    return "";
  };
  const realFetch = globalThis.fetch;
  globalThis.fetch = figmaFake(figma);
  try {
    const [code, text] = await withEnv({ FIGMA_TOKEN: SECRET, NOTION_TOKEN: undefined, NOTION_DATA_SOURCE_ID: undefined }, () => capture(() => runCommand({ config: remote, env: process.env, git })));
    assert.equal(code, 0, text);
    assert.ok(calls.includes("clone"));
    assert.deepEqual(fs.readdirSync(path.join(home, ".platforms")), ["fixture"], "一時フォルダが残っている");
    assert.ok(fs.existsSync(path.join(home, ".platforms", "fixture", "figma.config.json")));
    assert.ok(fs.existsSync(path.join(home, "state", "report.json")), "state は作業フォルダの state/ に書く");
    assert.match(text, /件数:\n {2}- Fixture: 一致 [1-9]/, "取ってきたリポジトリで照合した");
  } finally {
    globalThis.fetch = realFetch;
  }
});

await scenario("run: 取り直すのは、手元に無い・commit が GitHub の main と違う・main を読めない・中身が変えられている リポジトリだけ（ほかは前回の取得分を使い、照合は全部）", async () => {
  const home = tmp("refetch-home");
  const outDir = path.join(home, ".platforms");
  const two = { ...config, platforms: ["react", "swift"].map((id) => ({ ...config.platforms[0], id, name: id === "react" ? "React" : "Swift", repo: `example/${id}`, dir: undefined })) };
  for (const p of two.platforms) delete p.dir;
  const remote = { react: "aaaaaaa1", swift: "bbbbbbb1" };
  const unreadable = new Set();
  const cloned = [];
  // git の差し替え: clone は fixture を写して commit を印に残す。log はその印、status は .fake-dirty の中身
  const git = (a) => {
    if (a[0] === "ls-remote") {
      const id = /example\/(\w+)\.git/.exec(a[1])[1];
      if (unreadable.has(id)) throw new Error("ls-remote failed (fake)");
      return `${remote[id]}\trefs/heads/main\n`;
    }
    if (a[0] === "clone") {
      const target = a[a.length - 1];
      const id = path.basename(target).split(".tmp-")[0];
      cloned.push(id);
      fs.cpSync(fixtureDir, target, { recursive: true });
      fs.writeFileSync(path.join(target, ".fake-head"), remote[id] ?? "unknown");
      return "";
    }
    const dir = a[a.indexOf("-C") + 1];
    if (a.includes("log")) return fs.readFileSync(path.join(dir, ".fake-head"), "utf8") + "\n";
    if (a.includes("status")) return fs.existsSync(path.join(dir, ".fake-dirty")) ? " M src/Badge.tsx\n" : "";
    return assert.fail(`想定外の git: ${a.join(" ")}`);
  };
  const figma = { sizes: ["Small", "Medium", "Large"], updated: "2026-01-01", calls: 0 };
  const realFetch = globalThis.fetch;
  globalThis.fetch = figmaFake(figma);
  const go = async (args = []) => {
    cloned.length = 0;
    const [code, text] = await withEnv({ DS_SYNC_HOME: home, FIGMA_TOKEN: SECRET, NOTION_TOKEN: undefined, NOTION_DATA_SOURCE_ID: undefined }, () => capture(() => runCommand({ config: two, args, env: process.env, git })));
    assert.equal(code, 0, text);
    assert.match(text, /件数:\n {2}- React: .*\n {2}- Swift: /, "照合は全部のプラットフォームで行う");
    return { text, cloned: [...cloned].sort() };
  };
  try {
    // 初回: どちらも手元に無いので取る
    let r = await go();
    assert.deepEqual(r.cloned, ["react", "swift"]);
    assert.match(r.text, /- React: 取り直した（aaaaaaa。手元に無い）/);
    // React は変化なし、Swift の main に新しい commit → Swift だけ取り直す
    fs.mkdirSync(path.join(outDir, "react", "node_modules", "kept"), { recursive: true });
    remote.swift = "bbbbbbb2";
    r = await go();
    assert.deepEqual(r.cloned, ["swift"]);
    assert.match(r.text, /- React: 前回の取得分を使った（aaaaaaa）\n {2}- Swift: 取り直した（bbbbbbb。commit が違う（手元 bbbbbbb））/);
    assert.ok(fs.existsSync(path.join(outDir, "react", "node_modules", "kept")), "取り直さないものは node_modules もそのまま");
    // --full でも commit が同じなら取り直さない
    r = await go(["--full"]);
    assert.deepEqual(r.cloned, []);
    // 手元の中身が変えられている（git status が空でない）→ 取り直す
    fs.writeFileSync(path.join(outDir, "swift", ".fake-dirty"), "x");
    r = await go(["--full"]);
    assert.deepEqual(r.cloned, ["swift"]);
    assert.match(r.text, /Swift: 取り直した（bbbbbbb。手元の中身が変えられている（git status））/);
    // 手元の commit が main と違う（main は同じでも）→ 取り直す
    fs.writeFileSync(path.join(outDir, "react", ".fake-head"), "ccccccc9");
    r = await go(["--full"]);
    assert.deepEqual(r.cloned, ["react"]);
    // GitHub の main を読めない（remoteHead が null）→ 取り直す（手元が古いかもしれない）
    unreadable.add("react");
    r = await go();
    assert.deepEqual(r.cloned, ["react"]);
    assert.match(r.text, /React: 取り直した（.*GitHub の main の commit を読めない）/);
    unreadable.clear();
    // 手元のコピーが消えた → 取り直す
    fs.rmSync(path.join(outDir, "swift"), { recursive: true });
    r = await go(["--full"]);
    assert.deepEqual(r.cloned, ["swift"]);
  } finally {
    globalThis.fetch = realFetch;
  }
});

await scenario("run: Notion のトークンとデータソース（環境変数か platforms.json）があれば書き、--no-notion なら書かない", async () => {
  const stateDir = tmp("run-notion");
  const figma = { sizes: ["Small", "Medium", "Large"], updated: "2026-01-01", calls: 0 };
  const notionCalls = [];
  const figmaFetch = figmaFake(figma);
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (!String(url).includes("api.notion.com")) return figmaFetch(url, init);
    notionCalls.push(`${init.method} ${new URL(url).pathname}`);
    return json(String(url).includes("/query") ? { results: [], has_more: false } : {});
  };
  const git = () => "c1\n";
  try {
    const go = (args) => withEnv({ FIGMA_TOKEN: SECRET, NOTION_TOKEN: NOTION_SECRET, NOTION_DATA_SOURCE_ID: "ds-1" }, () => capture(() => runCommand({ config, args, env: process.env, git, stateDir })));
    let [, text] = await go(["--no-notion"]);
    assert.equal(notionCalls.length, 0);
    assert.match(text, /Notion: 書かなかった（--no-notion）/);
    [, text] = await go(["--full"]);
    assert.ok(notionCalls.includes("POST /v1/data_sources/ds-1/query"));
    assert.match(text, /Notion: 更新した（追加 \d+/);
    assert.ok(!text.includes(SECRET) && !text.includes(NOTION_SECRET));
    // データソースの ID は、環境変数が無ければ platforms.json の notion.dataSourceId（notion-setup が書く）
    notionCalls.length = 0;
    const withId = { ...config, notion: { dataSourceId: "ds-from-config" } };
    [, text] = await withEnv({ FIGMA_TOKEN: SECRET, NOTION_TOKEN: NOTION_SECRET, NOTION_DATA_SOURCE_ID: undefined }, () => capture(() => runCommand({ config: withId, args: ["--full"], env: process.env, git, stateDir })));
    assert.ok(notionCalls.includes("POST /v1/data_sources/ds-from-config/query"), notionCalls.join(","));
    assert.match(text, /Notion: 更新した/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

await scenario("pr-check の基準の場所：作業フォルダにシンボリックリンク越しに来ても（macOS の /var → /private/var など）、リポジトリの中の場所として読む", async () => {
  const { baselinePath } = await import("../lib/baseline.mjs");
  const real = tmp("baseline-real");
  spawnSync("git", ["init", "-q", real]);
  fs.mkdirSync(path.join(real, "work", "state"), { recursive: true });
  const link = path.join(tmp("baseline-link"), "repo");
  fs.symlinkSync(real, link);
  assert.equal(baselinePath({ repo: real, stateDir: path.join(link, "work", "state") }), "work/state");
  assert.equal(baselinePath({ repo: link, stateDir: path.join(real, "work", "state") }), "work/state");
});

await scenario("doctor: figmaConfig を書いていなくても要対応にしない（照合は figma.config.json を読む）。id・repo の形が違えば例外で落ちずに要対応、run は 2", async () => {
  const noConfig = { ...config, platforms: [{ ...config.platforms[0], figmaConfig: undefined }] };
  const r = await doctor({ syncDir: sync, env: { DS_SYNC_CONFIG: configFile(noConfig), FIGMA_TOKEN: SECRET }, offline: true, git: () => "" });
  assert.equal(item(r, "platforms.json").status, "ok", item(r, "platforms.json").detail);
  assert.equal(item(r, "リポジトリ fixture").status, "ok", "既定の figma.config.json を確かめる");
  const bad = { ...config, platforms: [...config.platforms, { id: "bad id", name: "Bad", repo: "example/bad", codeCheck: "typescript" }] };
  const env = { DS_SYNC_CONFIG: configFile(bad), FIGMA_TOKEN: SECRET };
  const b = await doctor({ syncDir: sync, env, offline: true, git: () => "" });
  assert.ok(items(b, "platforms.json").some((i) => i.status === "ng" && /repo か id の形が違う: bad id/.test(i.detail)));
  assert.ok(b.failed >= 1);
  const stateDir = tmp("bad-id-state");
  const realFetch = globalThis.fetch;
  globalThis.fetch = figmaFake({ sizes: ["Small", "Medium", "Large"], updated: "2026-01-01", calls: 0 });
  try {
    const [code, text] = await withEnv({ FIGMA_TOKEN: SECRET, DS_SYNC_CONFIG: env.DS_SYNC_CONFIG }, () =>
      capture(() => runCommand({ config: bad, args: [], env: process.env, git: () => "c1\n", stateDir }).catch((e) => e)),
    );
    assert.equal(code?.exitCode, 2, `run が 2 で止まる（設定の誤り）: ${text}`);
  } finally {
    globalThis.fetch = realFetch;
  }
});

await scenario("check: 許容リストのファイルが platforms.json の場所に無ければ、空として照合したことを標準出力に出す（report は変えない）", async () => {
  const missing = { ...config, platforms: [{ ...config.platforms[0], allowlist: "no-such-allow.json" }] };
  const stateDir = tmp("noallow-state");
  const snapshotFile = path.join(stateDir, "figma-snapshot.json");
  const realFetch = globalThis.fetch;
  globalThis.fetch = figmaFake({ sizes: ["Small", "Medium", "Large"], updated: "2026-01-01", calls: 0 });
  try {
    const [, text] = await withEnv({ FIGMA_TOKEN: SECRET, NOTION_TOKEN: undefined, NOTION_DATA_SOURCE_ID: undefined }, () => capture(() => runCommand({ config: missing, args: [], env: process.env, git: () => "c1\n", stateDir })));
    assert.match(text, /::warning::Fixture: 許容リスト no-such-allow\.json が .* に無いので、空として照合した/);
    assert.ok(fs.existsSync(snapshotFile));
    const [, ok] = await withEnv({ FIGMA_TOKEN: SECRET, NOTION_TOKEN: undefined, NOTION_DATA_SOURCE_ID: undefined }, () => capture(() => runCommand({ config, args: ["--full"], env: process.env, git: () => "c1\n", stateDir })));
    assert.doesNotMatch(ok, /空として照合した/, "ファイルがあれば出さない");
  } finally {
    globalThis.fetch = realFetch;
  }
});

await scenario("snapshot: 未公開だった部品を公開しただけ（property は同じ）でも、ファイルの published を書き直す（check の report の unpublished が残らない）", async () => {
  const stateDir = tmp("publish-only-state");
  const figma = { sizes: ["Small", "Medium", "Large"], updated: "2026-01-01", calls: 0 };
  const realFetch = globalThis.fetch;
  globalThis.fetch = figmaFake(figma);
  const go = (args = []) => withEnv({ FIGMA_TOKEN: SECRET, NOTION_TOKEN: undefined, NOTION_DATA_SOURCE_ID: undefined }, () => capture(() => runCommand({ config, args, env: process.env, git: () => "c1\n", stateDir })));
  const read = (f) => JSON.parse(fs.readFileSync(path.join(stateDir, f), "utf8"));
  try {
    await go();
    assert.equal(read("figma-snapshot.json").components["1:2"].published, false);
    assert.equal(read("report.json").platforms.fixture.results["1:2"].unpublished, true);
    figma.alsoPublished = ["1:2"];
    const [, text] = await go();
    assert.match(text, /公開に変化があった部品: 1:2/);
    assert.equal(read("figma-snapshot.json").components["1:2"].published, true);
    assert.equal(read("report.json").platforms.fixture.results["1:2"].unpublished, undefined);
  } finally {
    globalThis.fetch = realFetch;
  }
});

await scenario("DS_SYNC_STATE_LIMIT：0・負の数・数でない値は既定の 256（正の値はそのまま）", async () => {
  for (const [value, want] of [["", 256], ["0", 256], ["-5", 256], ["abc", 256], ["16", 16], ["0.5", 0.5]]) {
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", `const { STATE_LIMIT } = await import(${JSON.stringify(path.join(sync, "lib", "run", "states.mjs"))}); console.log(STATE_LIMIT);`], { encoding: "utf8", env: { ...process.env, DS_SYNC_STATE_LIMIT: value } });
    assert.equal(Number(r.stdout.trim()), want, `${JSON.stringify(value)}: ${r.stderr}`);
  }
});

console.log(results.join("\n"));
const failed = results.filter((r) => r.startsWith("FAIL")).length;
console.log(`\n${results.length} 件中、期待どおり ${failed ? results.length - failed : results.length}`);
