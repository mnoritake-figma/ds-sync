// doctor and run, without network: fetch and git are replaced, the state goes to a temporary folder.
// Checks the decisions (stop when nothing changed / look at everything the first time / --full),
// the summary, the exit codes, and that token values never reach the output.
//   node sync/test/commands.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const sync = path.resolve(here, "..");
const hubRoot = path.resolve(sync, "..");
const SECRET = "figd_SECRET-VALUE-do-not-print";
const NOTION_SECRET = "ntn_SECRET-VALUE-do-not-print";
const fixtureDir = path.relative(hubRoot, path.join(here, "fixtures", "run-repo"));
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

await scenario("doctor: すべてそろっていれば必須の要対応は 0 件。トークンの値は出さない", async () => {
  const env = { DS_SYNC_CONFIG: configFile(config), FIGMA_TOKEN: SECRET, NOTION_TOKEN: NOTION_SECRET, NOTION_DATA_SOURCE_ID: "ds-1", DS_SYNC_STATE_DIR: tmp("state") };
  const r = await doctor({ syncDir: sync, hubRoot, env, fetch: okFetch, git: () => "" });
  const text = formatDoctor(r);
  assert.equal(r.failed, 0, text);
  assert.equal(item(r, "Figma の REST API").status, "ok");
  assert.equal(item(r, "Notion の API").status, "ok");
  assert.match(item(r, "照合の状態").detail, /初回の照合になる/);
  assert.ok(!text.includes(SECRET) && !text.includes(NOTION_SECRET), "トークンの値が出ている");
});

await scenario("doctor: platforms.json が無い・FIGMA_TOKEN が無い・依存が無いときは要対応（直し方つき）", async () => {
  const env = { DS_SYNC_CONFIG: path.join(tmp("none"), "platforms.json") };
  const r = await doctor({ syncDir: tmp("sync"), hubRoot, env, offline: true, git: () => "" });
  assert.equal(item(r, "platforms.json").status, "ng");
  assert.match(item(r, "platforms.json").fix, /platforms\.example\.json/);
  assert.equal(item(r, "依存").status, "ng");
  assert.match(item(r, "依存").fix, /npm ci --prefix sync/);
  assert.equal(item(r, "FIGMA_TOKEN").status, "ng");
  assert.equal(item(r, "Figma の REST API").status, "skip");
  assert.ok(r.failed >= 3);
  assert.deepEqual(preflight({ syncDir: tmp("sync2"), env }).length, 3, "run が止まる理由は 3 つ");
});

await scenario("doctor: 届かない（プロキシ・許可リスト）・トークンが違う・Notion の ID が片方だけ、を見分ける", async () => {
  const env = { DS_SYNC_CONFIG: configFile(config), FIGMA_TOKEN: SECRET, NOTION_TOKEN: NOTION_SECRET };
  const down = await doctor({ syncDir: sync, hubRoot, env, fetch: async () => Promise.reject(Object.assign(new Error("fetch failed"), { cause: { code: "ENOTFOUND" } })), git: () => "" });
  assert.match(item(down, "Figma の REST API").detail, /届かない（ENOTFOUND）/);
  assert.match(item(down, "Figma の REST API").fix, /api\.figma\.com・api\.notion\.com への通信を許可/);
  assert.equal(item(down, "NOTION_TOKEN").status, "ng", "片方だけ");
  const proxy = await doctor({ syncDir: sync, hubRoot, env, fetch: async () => new Response("<html>blocked</html>", { status: 403, headers: { "content-type": "text/html" } }), git: () => "" });
  assert.match(item(proxy, "Figma の REST API").detail, /プロキシか許可リスト/);
  const calls = [];
  const denied = await doctor({ syncDir: sync, hubRoot, env, fetch: async (url, init) => (calls.push(Object.keys(init.headers)[0]), json({ status: 403, err: "Invalid token" }, 403)), git: () => "" });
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
      { id: "swift", name: "SwiftUI", repo: "example/swift", figmaConfig: "figma.config.json", allowlist: "allow.json", codeCheck: "swift-symbolgraph", symbolGraph: "api/X.symbols.json", dir: fixtureDir },
      { id: "remote", name: "Remote", repo: "example/remote", figmaConfig: "figma.config.json", codeCheck: "typescript" },
      { id: "gone", name: "Gone", repo: "example/gone", figmaConfig: "figma.config.json", codeCheck: "typescript" },
    ],
  };
  const git = (a) => (a[0] === "ls-remote" && a[1].includes("example/remote") ? "abc123\trefs/heads/main\n" : "");
  const r = await doctor({ syncDir: sync, hubRoot, env: { DS_SYNC_CONFIG: configFile(cfg), FIGMA_TOKEN: SECRET }, fetch: okFetch, git });
  assert.equal(item(r, "リポジトリ fixture").status, "ok");
  assert.equal(item(r, "リポジトリ swift").status, "ng");
  assert.match(item(r, "リポジトリ swift").detail, /api\/X\.symbols\.json が無い/);
  assert.match(item(r, "リポジトリ swift").fix, /symbol-graph\.sh/);
  assert.equal(item(r, "リポジトリ remote").status, "ok");
  assert.match(item(r, "リポジトリ remote").detail, /取得できる/);
  assert.equal(item(r, "リポジトリ gone").status, "ng");
  const offline = await doctor({ syncDir: sync, hubRoot, env: { DS_SYNC_CONFIG: configFile(cfg), FIGMA_TOKEN: SECRET }, offline: true, git: () => assert.fail("--offline で git を呼んだ") });
  assert.equal(item(offline, "リポジトリ gone").status, "skip");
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
    if (u.pathname.endsWith("/component_sets")) return json({ meta: { component_sets: [{ node_id: "1:1", key: "k", name: "Inline Enum", updated_at: state.updated, containing_frame: { pageName: "Components" } }] } });
    if (u.pathname.endsWith("/components")) return json({ meta: { components: [] } });
    const ids = u.searchParams.get("ids").split(",");
    const all = nodes();
    return json({ nodes: Object.fromEntries(ids.map((id) => [id, all[id] ?? null])) });
  };
}

await scenario("run: 初回は全部見て記録し、変化が無ければ止まり、--full・Figma の公開・commit の変化で照合し直す。増えたずれと解消したずれを要約する", async () => {
  const stateDir = tmp("run-state");
  const figma = { sizes: ["Small", "Medium", "Large"], updated: "2026-01-01", calls: 0 };
  let head = "c1";
  const git = (a) => (a.includes("log") ? `${head}\n` : assert.fail(`想定外の git: ${a.join(" ")}`));
  const realFetch = globalThis.fetch;
  globalThis.fetch = figmaFake(figma);
  const go = (args = []) => withEnv({ FIGMA_TOKEN: SECRET, NOTION_TOKEN: undefined, NOTION_DATA_SOURCE_ID: undefined }, () => capture(() => runCommand({ config, args, env: process.env, git, stateDir })));
  const summary = () => JSON.parse(fs.readFileSync(path.join(stateDir, "run-summary.json"), "utf8"));
  try {
    // 1 回目: 前回の記録が無いので全部見る
    let [code, text] = await go();
    assert.equal(code, 0, text);
    let s = summary();
    assert.equal(s.checked, true);
    assert.match(s.reason, /初回/);
    assert.equal(s.firstReport, true);
    assert.ok(s.added.length > 0, "初回は今あるずれを増えたものとして数える");
    assert.deepEqual(s.notion, { written: false, reason: "NOTION_TOKEN か NOTION_DATA_SOURCE_ID が無い" });
    assert.match(text, /Notion: 書かなかった/);
    for (const f of ["figma-snapshot.json", "report.json", "publish-index.json", "run-index.json"]) assert.ok(fs.existsSync(path.join(stateDir, f)), f);
    assert.ok(!text.includes(SECRET), "トークンの値が出ている");
    // 2 回目: 何も変わっていない → 照合しない（Figma は公開の一覧の 2 回だけ）
    figma.calls = 0;
    [code, text] = await go();
    assert.equal(code, 0);
    assert.equal(summary().checked, false);
    assert.match(text, /変化なし/);
    assert.equal(figma.calls, 2);
    // --full: 変化が無くても照合する。前回と同じなので増えたずれは 0 件
    [code, text] = await go(["--full"]);
    assert.equal(summary().checked, true);
    assert.deepEqual(summary().added, []);
    // リポジトリの commit が変わった → 照合する
    head = "c2";
    await go();
    assert.deepEqual(summary().changes.repos, ["fixture"]);
    // Figma で Size に XL を足して公開した → 照合し、増えたずれ（option_added）を出す。--fail-on-new-drift なら 1
    figma.sizes = ["Small", "Medium", "Large", "XL"];
    figma.updated = "2026-02-01";
    [code, text] = await go(["--fail-on-new-drift"]);
    assert.equal(code, 1);
    s = summary();
    assert.deepEqual(s.changes.figma, ["1:1"]);
    assert.deepEqual(s.added.map((x) => [x.id, x.issues]), [["1:1", ["option_added:Size"]]]);
    assert.match(text, /前回から増えたずれ（1 件）\n- Fixture: Inline Enum \(1:1\)/);
    // Figma で XL を消した → XL を含む option_added は解消したずれに出る（比べるのは直前の report）
    figma.sizes = ["Small", "Medium", "Large"];
    figma.updated = "2026-03-01";
    await go();
    assert.deepEqual(summary().resolved.map((x) => [x.id, x.issues]), [["1:1", ["option_added:Size"]]]);
  } finally {
    globalThis.fetch = realFetch;
  }
});

await scenario("run: Notion の環境変数があれば書き、--no-notion なら書かない", async () => {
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
  } finally {
    globalThis.fetch = realFetch;
  }
});

console.log(results.join("\n"));
const failed = results.filter((r) => r.startsWith("FAIL")).length;
console.log(`\n${results.length} 件中、期待どおり ${failed ? results.length - failed : results.length}`);
