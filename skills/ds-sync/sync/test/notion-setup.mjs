// notion-setup: the database it creates has exactly the columns syncNotion writes (same definition,
// lib/notion.mjs notionColumns), the data source's ID goes into platforms.json, and an existing setup
// is not replaced without --force. fetch is replaced: nothing reaches Notion.
//   node <skill folder>/sync/test/notion-setup.mjs（npm test --prefix <skill folder>/sync で全部）
import "./isolate.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { notionDataSourceId } from "../lib/config.mjs";
import { notionSetup, pageIdOf, writeDataSourceId } from "../lib/notion-setup.mjs";
import { HUMAN_COLUMNS, notionColumns, syncNotion } from "../lib/notion.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const sync = path.resolve(here, "..");
const TOKEN = "ntn_FAKE-do-not-print";
const PAGE = "0123456789abcdef0123456789abcdef";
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
const config = {
  $comment: "残すコメント",
  fileKey: "K",
  fileUrl: "https://www.figma.com/design/K",
  platforms: [
    { id: "react", name: "React", repo: "o/react", figmaConfig: "figma.config.json", codeCheck: "typescript" },
    { id: "swift", name: "SwiftUI", repo: "o/swift", figmaConfig: "figma.config.json", codeCheck: "swift-symbolgraph", symbolGraph: "api/X.symbols.json" },
  ],
};
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
/** A Notion that records the requests. */
function fakeNotion(handlers = {}) {
  const calls = [];
  const fetch = async (url, init) => {
    const u = new URL(url);
    const call = { method: init.method, path: u.pathname, headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined };
    calls.push(call);
    const h = handlers[`${init.method} ${u.pathname.replace(/\/v1/, "")}`];
    return h ? h(call) : json({});
  };
  return { fetch, calls };
}
const work = (cfg = config) => {
  const dir = tmp("work");
  fs.writeFileSync(path.join(dir, "platforms.json"), JSON.stringify(cfg, null, 2));
  return { dir, file: path.join(dir, "platforms.json"), env: { HOME: tmp("h"), DS_SYNC_HOME: dir, NOTION_TOKEN: TOKEN } };
};
const quiet = () => {};

await scenario("列の定義: syncNotion が書く列（名前と種類）は notionColumns と一字一句同じ。担当・メモは作るが書かない", async () => {
  const written = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith("/query")) return json({ results: [], has_more: false });
    if (init.method === "POST") written.push(JSON.parse(init.body).properties);
    return json({});
  };
  const saved = { log: console.log };
  console.log = quiet;
  process.env.NOTION_TOKEN = TOKEN; // syncNotion reads the token from the environment (applyTokens fills it)
  try {
    const report = { checkedAt: "2026-01-01T00:00:00Z", platforms: { react: { results: { "1:1": { name: "Tag", status: "drift", issues: [{ kind: "unaccounted", prop: "Size" }], allowed: [], notes: [] } } }, swift: { results: {} } } };
    const snapshot = { components: { "1:1": { name: "Tag", hash: "h", props: {} } } };
    await syncNotion({ config, report, snapshot, dataSourceId: "ds-1" });
  } finally {
    globalThis.fetch = realFetch;
    console.log = saved.log;
    delete process.env.NOTION_TOKEN;
  }
  assert.equal(written.length, 1);
  const columns = notionColumns(config);
  const machine = Object.keys(columns).filter((n) => !HUMAN_COLUMNS.includes(n));
  assert.deepEqual(Object.keys(written[0]).sort(), machine.sort(), "書く列と作る列が違う");
  for (const [name, value] of Object.entries(written[0])) {
    const type = Object.keys(value).find((k) => ["title", "rich_text", "url", "date", "select", "people"].includes(k));
    assert.equal(type, columns[name].type, `${name} の種類`);
  }
  assert.deepEqual(columns.React.select.options.map((o) => o.name), ["一致", "要対応", "未対応", "Figma から削除"], "README 9.3 の 4 つの選択肢");
  assert.deepEqual(Object.keys(columns).slice(-2), ["担当", "メモ"]);
});

await scenario("notion-setup: 親ページの下に、その列のデータベースを作り（API 2025-09-03）、データソースの ID を platforms.json に書く（ほかの値は残す）", async () => {
  const { file, env } = work();
  const notion = fakeNotion({ "POST /databases": () => json({ object: "database", id: "db-1", data_sources: [{ id: "ds-new", name: "ds-sync" }] }) });
  const out = [];
  const r = await notionSetup({ config, args: ["--parent", `https://www.notion.so/team/DS-Sync-Home-${PAGE}?pvs=4`], env, fetch: notion.fetch, log: (l) => out.push(l) });
  assert.deepEqual(r, { created: { databaseId: "db-1", dataSourceId: "ds-new" } });
  assert.equal(notion.calls.length, 1);
  const [call] = notion.calls;
  assert.equal(call.path, "/v1/databases");
  assert.equal(call.headers["Notion-Version"], "2025-09-03");
  assert.deepEqual(call.body.parent, { type: "page_id", page_id: "01234567-89ab-cdef-0123-456789abcdef" });
  assert.deepEqual(call.body.initial_data_source.properties, notionColumns(config), "列の定義が notion.mjs と違う");
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual(saved.notion, { dataSourceId: "ds-new" });
  assert.equal(saved.$comment, "残すコメント");
  assert.deepEqual(saved.platforms, config.platforms);
  assert.equal(notionDataSourceId(saved, {}), "ds-new", "ds-sync は platforms.json の ID を読む");
  assert.equal(notionDataSourceId(saved, { NOTION_DATA_SOURCE_ID: "ds-env" }), "ds-env", "環境変数が優先");
  assert.ok(!out.join("\n").includes(TOKEN) && !JSON.stringify(call.body).includes(TOKEN), "トークンの値が出ている");
});

await scenario("notion-setup: 既にデータソースがあれば作らずに止まり（通信もしない）、--force なら作り直す", async () => {
  const cfg = { ...config, notion: { dataSourceId: "ds-old" } };
  const { file, env } = work(cfg);
  const notion = fakeNotion({ "POST /databases": () => json({ id: "db-2", data_sources: [{ id: "ds-2" }] }) });
  await assert.rejects(notionSetup({ config: cfg, args: ["--parent", PAGE], env, fetch: notion.fetch, log: quiet }), /設定済みです（ds-old.*--force.*--add-columns/);
  assert.equal(notion.calls.length, 0);
  await notionSetup({ config: cfg, args: ["--parent", PAGE, "--force"], env, fetch: notion.fetch, log: quiet });
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).notion.dataSourceId, "ds-2");
});

await scenario("notion-setup --add-columns: 既存のデータソースに無い列（足したプラットフォームなど）だけを足す", async () => {
  const cfg = { ...config, notion: { dataSourceId: "ds-old" } };
  const { env } = work(cfg);
  const have = Object.fromEntries(Object.entries(notionColumns(cfg)).filter(([n]) => n !== "SwiftUI"));
  const notion = fakeNotion({ "GET /data_sources/ds-old": () => json({ properties: have }) });
  const r = await notionSetup({ config: cfg, args: ["--add-columns"], env, fetch: notion.fetch, log: quiet });
  assert.deepEqual(r.added, ["SwiftUI"]);
  const patch = notion.calls.find((c) => c.method === "PATCH");
  assert.equal(patch.path, "/v1/data_sources/ds-old");
  assert.deepEqual(patch.body, { properties: { SwiftUI: notionColumns(cfg).SwiftUI } });
});

await scenario("notion-setup: トークンが無い・親ページが無い・見えない（接続していない）ときは、Notion での準備と set-tokens.sh を案内して止まる", async () => {
  const { env } = work();
  await assert.rejects(notionSetup({ config, args: ["--parent", PAGE], env: { ...env, NOTION_TOKEN: "" }, fetch: () => assert.fail("通信した"), log: quiet }), /NOTION_TOKEN がありません。自分のターミナルで bash .*set-tokens\.sh.*\n- Notion の「インテグレーション」/);
  await assert.rejects(notionSetup({ config, args: [], env, fetch: () => assert.fail("通信した"), log: quiet }), /--parent <親ページの URL か ID>.*\n- /);
  const hidden = fakeNotion({ "POST /databases": () => json({ object: "error", status: 404, message: "Could not find page" }, 404) });
  await assert.rejects(notionSetup({ config, args: ["--parent", PAGE], env, fetch: hidden.fetch, log: quiet }), /HTTP 404。.*「接続」に、そのインテグレーションを追加したか/);
  assert.throws(() => pageIdOf("https://www.notion.so/no-id-here"), /親ページの URL か ID が読めません/);
  assert.equal(pageIdOf("01234567-89ab-cdef-0123-456789abcdef"), "01234567-89ab-cdef-0123-456789abcdef");
});

await scenario("CLI: notion-setup はトークンが無ければ通信せずに止まる（設定の誤りなので終了コード 2）", () => {
  const { dir } = work();
  const env = { ...process.env, DS_SYNC_HOME: dir };
  delete env.NOTION_TOKEN;
  const r = spawnSync(process.execPath, [path.join(sync, "ds-sync.mjs"), "notion-setup", "--parent", PAGE], { encoding: "utf8", env });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /NOTION_TOKEN がありません/);
});

await scenario("notion-setup: platforms.json を書き直すとき、2 スペースの字下げ・末尾の改行・キーの並びを保つ（notion が既にあればその位置のまま）", async () => {
  const dir = tmp("indent");
  const file = path.join(dir, "platforms.json");
  const ordered = { $comment: "c", fileKey: "K", notion: { dataSourceId: "old", note: "残す" }, platforms: [{ id: "a" }], skipPages: ["Icons"] };
  fs.writeFileSync(file, JSON.stringify(ordered, null, 2) + "\n");
  writeDataSourceId(file, "new-id");
  assert.equal(fs.readFileSync(file, "utf8"), JSON.stringify({ ...ordered, notion: { dataSourceId: "new-id", note: "残す" } }, null, 2) + "\n");
  // notion が無ければ最後に足す。改行の無いファイルにも末尾の改行を付ける
  const noNotion = { fileKey: "K", platforms: [], zLast: 1 };
  fs.writeFileSync(file, JSON.stringify(noNotion, null, 2));
  writeDataSourceId(file, "id2");
  const text = fs.readFileSync(file, "utf8");
  assert.equal(text, JSON.stringify({ ...noNotion, notion: { dataSourceId: "id2" } }, null, 2) + "\n");
  assert.deepEqual(Object.keys(JSON.parse(text)), ["fileKey", "platforms", "zLast", "notion"]);
  // ほかの字下げ（タブ・4 スペース）のファイルは、その字下げのまま
  for (const indent of ["\t", "    "]) {
    fs.writeFileSync(file, JSON.stringify(noNotion, null, indent) + "\n");
    writeDataSourceId(file, "id3");
    assert.equal(fs.readFileSync(file, "utf8"), JSON.stringify({ ...noNotion, notion: { dataSourceId: "id3" } }, null, indent) + "\n", JSON.stringify(indent));
  }
});

await scenario("notion-setup（コマンド）: 人の操作の誤り（--parent が無い・既に設定済み・トークンが無い）は、stack trace を出さずに理由と直し方を出して終了コード 2", async () => {
  const run = (cfg, args, extra = {}) => {
    const w = work(cfg);
    const env = { ...process.env, HOME: w.env.HOME, DS_SYNC_HOME: w.dir, NOTION_TOKEN: TOKEN, ...extra };
    delete env.NOTION_DATA_SOURCE_ID;
    return spawnSync(process.execPath, [path.join(sync, "ds-sync.mjs"), "notion-setup", ...args], { encoding: "utf8", env });
  };
  const noParent = run(config, []);
  assert.equal(noParent.status, 2, noParent.stderr);
  assert.match(noParent.stderr, /::error::--parent <親ページの URL か ID> を渡してください。Notion の準備:/);
  const done = run({ ...config, notion: { dataSourceId: "ds-1" } }, ["--parent", PAGE]);
  assert.equal(done.status, 2, done.stderr);
  assert.match(done.stderr, /データソースは設定済みです（ds-1。platforms\.json の notion\.dataSourceId）。作り直すなら --force/);
  const noToken = run(config, ["--parent", PAGE], { NOTION_TOKEN: "" });
  assert.equal(noToken.status, 2, noToken.stderr);
  const badUrl = run(config, ["--parent", "https://www.notion.so/no-id-here"]);
  assert.equal(badUrl.status, 2, badUrl.stderr);
  for (const r of [noParent, done, noToken, badUrl]) {
    assert.doesNotMatch(r.stderr, /\n\s+at /, `stack trace が出ている:\n${r.stderr}`);
    assert.ok(!(r.stdout + r.stderr).includes(TOKEN));
  }
});

console.log(results.join("\n"));
const failed = results.filter((r) => r.startsWith("FAIL")).length;
console.log(`\n${results.length} 件中、期待どおり ${results.length - failed}`);
