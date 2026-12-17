// The parts of ds-sync that talk to other services, without network (fetch is replaced):
// Figma REST (snapshot and the short-interval check), the Notion writer, the Issue writer and the
// publish log reader. Runs on fixtures only (no platforms.json, no other repository).
//   node <skill folder>/sync/test/outputs.mjs（npm test --prefix <skill folder>/sync で全部）
import "./isolate.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkPlatform } from "../lib/check.mjs";
import { makeComponent } from "../lib/figma.mjs";
import { buildManifest } from "../lib/templates.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = path.join(here, "fixtures", "run-repo");
const config = JSON.parse(fs.readFileSync(path.join(here, "fixtures", "platforms.json"), "utf8"));
const platform = config.platforms.find((p) => p.id === "fixture");
const clone = (v) => JSON.parse(JSON.stringify(v));

const component = (name, props) => ({
  ...makeComponent({ name, properties: Object.fromEntries(Object.entries(props).map(([n, p]) => [n, { name: n, type: p.type, variantOptions: p.options }])) }),
  published: true,
});
const V = (...options) => ({ type: "VARIANT", options });
const B = { type: "BOOLEAN" };
const T = { type: "TEXT" };
/** The fixture repository's components (as in run-templates.mjs), plus one with no template. */
const snapshot = {
  fileKey: config.fileKey,
  source: "test",
  components: {
    "1:1": component("Inline Enum", { Size: V("Small", "Medium", "Large") }),
    "1:2": component("Ternary Var", { "Has Label": B, Label: T }),
    "1:3": component("Boolean No False", { "Has Icon": B }),
    "1:4": component("Nested Map", { Kind: V("Info", "Error"), Level: V("Low", "High") }),
    "1:5": component("And Attribute", { Dismissible: B }),
    "1:6": component("Spread", { Size: V("Small", "Medium"), Opaque: B }),
    "2:1": component("Action", { Label: T }),
    "3:1": component("Throws", { Size: V("Small", "Medium") }),
    "3:2": component("Broken", {}),
    "9:1": { ...component("Not Connected", { Size: V("Small") }), published: false },
  },
};
const result = checkPlatform({ snapshot, manifest: buildManifest({ repoDir: fixture, platform, snapshot }) });
const report = { checkedAt: "2026-01-01T00:00:00Z", platforms: { fixture: result } };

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
async function withFetch(fake, env, fn) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = fake;
  const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  try {
    return await fn();
  } finally {
    globalThis.fetch = realFetch;
    for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  }
}

await scenario("Notion: README 9.3 の列に書く。同期キーが同じ行は書き換えず、変わった行だけ更新し、無い行は足し、当たらなくなった許容リストの行は片付ける", async () => {
  const { rowFor, syncNotion } = await import("../lib/notion.mjs");
  const ids = [...new Set([...Object.keys(snapshot.components), ...Object.keys(result.results)])];
  const STALE = "1:1";
  const MISSING = "2:1";
  const rows = ids
    .filter((id) => id !== MISSING)
    .map((id, n) => ({
      id: `page-${n}`,
      properties: {
        "Node ID": { rich_text: [{ plain_text: id }] },
        同期キー: { rich_text: [{ plain_text: id === STALE ? "stale" : rowFor({ id, config, report, snapshot }).key }] },
      },
    }));
  rows.push({ id: "page-old-key", properties: { "Node ID": { rich_text: [{ plain_text: "allowlist:Old Key" }] }, 同期キー: { rich_text: [] } } });
  const calls = [];
  await withFetch(
    async (url, init) => {
      calls.push({ call: `${init.method} ${new URL(url).pathname}`, body: init.body ? JSON.parse(init.body) : null });
      const body = url.includes("/query") ? { results: rows, has_more: false } : {};
      return new Response(JSON.stringify(body), { status: 200 });
    },
    { NOTION_TOKEN: "test", NOTION_DATA_SOURCE_ID: "ds" },
    () => syncNotion({ config, report, snapshot }),
  );
  const stalePage = rows.find((r) => r.properties["Node ID"].rich_text[0].plain_text === STALE).id;
  assert.deepEqual(
    calls.map((c) => c.call),
    ["POST /v1/data_sources/ds/query", `PATCH /v1/pages/${stalePage}`, "POST /v1/pages", "PATCH /v1/pages/page-old-key"],
  );
  // 列の名前と種類（README 9.3 の表と同じであること）
  const props = calls[1].body.properties;
  const platformColumns = config.platforms.map((p) => p.name);
  assert.deepEqual(Object.keys(props).sort(), ["名前", "Node ID", "Figma", "差分の内容", "許容した差分", "最終確認", "同期キー", ...platformColumns].sort());
  assert.deepEqual(props["React Native"], { select: null }, "結果の無いプラットフォームの列は空にする");
  assert.ok(props.名前.title, "名前はタイトル");
  assert.ok(props["Node ID"].rich_text && props.差分の内容.rich_text && props.許容した差分.rich_text && props.同期キー.rich_text, "テキストの列");
  assert.equal(props.Figma.url, `${config.fileUrl}?node-id=1-1`);
  assert.deepEqual(props.最終確認, { date: { start: report.checkedAt } });
  assert.deepEqual(props.Fixture, { select: { name: "要対応" } }, "プラットフォームの表示名の列はセレクト（一致・要対応・未対応・Figma から削除）");
  assert.deepEqual(calls[2].body.parent, { type: "data_source_id", data_source_id: "ds" });
  assert.deepEqual(calls[3].body, { in_trash: true });
  // テンプレートの無い部品は「未対応」、ライブラリに未公開なら差分の内容の先頭に出す
  const none = rowFor({ id: "9:1", config, report, snapshot });
  assert.equal(none.props.Fixture, "未対応");
  assert.match(none.details[0], /ライブラリに未公開/);
});

await scenario("Notion: トークンかデータソースの ID が無ければ、何も呼ばずに飛ばす", async () => {
  const { syncNotion } = await import("../lib/notion.mjs");
  let called = 0;
  await withFetch(async () => (called++, new Response("{}")), { NOTION_TOKEN: "", NOTION_DATA_SOURCE_ID: "" }, () => syncNotion({ config, report, snapshot }));
  assert.equal(called, 0);
});

await scenario("Issue: 要対応の部品ごとに起票し、同じ不一致では二重に起票せず、変われば本文を更新し、一致したら閉じる（ラベル ds-sync）", async () => {
  const { syncIssues } = await import("../lib/issues.mjs");
  const ID = "1:1";
  assert.equal(result.results[ID].status, "drift");
  const pick = (r) => ({ platforms: { fixture: { ...r, results: { [ID]: r.results[ID] } } } });
  const changed = clone(result);
  changed.results[ID].fingerprint = "changed";
  const fixed = clone(result);
  fixed.results[ID] = { ...fixed.results[ID], status: "in_sync", issues: [] };
  const issues = [];
  await withFetch(
    async (url, init) => {
      const { pathname } = new URL(url);
      if (init.method === "GET") return new Response(JSON.stringify(issues.filter((i) => i.state === "open")), { status: 200 });
      if (init.method === "POST" && pathname.endsWith("/issues")) issues.push({ number: issues.length + 1, state: "open", ...JSON.parse(init.body) });
      if (init.method === "PATCH") Object.assign(issues[Number(pathname.split("/").pop()) - 1], JSON.parse(init.body));
      return new Response("{}", { status: 200 });
    },
    { DS_SYNC_GITHUB_TOKEN: "test" },
    async () => {
      await syncIssues({ config, report: pick(result) });
      await syncIssues({ config, report: pick(result) });
      assert.equal(issues.length, 1, "同じ不一致で 2 件目を作らない");
      assert.deepEqual(issues[0].labels, ["ds-sync"]);
      assert.match(issues[0].body, new RegExp(`<!-- ds-sync:fixture:${ID} -->`));
      assert.match(issues[0].body, /Size/);
      await syncIssues({ config, report: pick(changed) });
      assert.match(issues[0].body, /ds-sync-fingerprint:changed/);
      await syncIssues({ config, report: pick(fixed) });
      assert.equal(issues[0].state, "closed");
    },
  );
});

await scenario("Issue: 指紋の無い行（orphan）は、本文が同じなら動かすたびに書き換えず、変われば（テンプレートの場所など）書き換える", async () => {
  const { syncIssues } = await import("../lib/issues.mjs");
  const orphan = { platforms: { fixture: { ...result, results: { "8:8": { name: "Gone", status: "orphan", template: "src/Gone.figma.ts", issues: [{ kind: "orphan" }] } } } } };
  const issues = [];
  let patches = 0;
  await withFetch(
    async (url, init) => {
      const { pathname } = new URL(url);
      if (init.method === "GET") return new Response(JSON.stringify(issues.filter((i) => i.state === "open")), { status: 200 });
      if (init.method === "POST" && pathname.endsWith("/issues")) issues.push({ number: issues.length + 1, state: "open", ...JSON.parse(init.body) });
      if (init.method === "PATCH") (patches++, Object.assign(issues[Number(pathname.split("/").pop()) - 1], JSON.parse(init.body)));
      return new Response("{}", { status: 200 });
    },
    { DS_SYNC_GITHUB_TOKEN: "test" },
    async () => {
      await syncIssues({ config, report: orphan });
      assert.equal(issues.length, 1);
      assert.match(issues[0].body, /<!-- ds-sync-fingerprint: -->/);
      await syncIssues({ config, report: orphan });
      await syncIssues({ config, report: orphan });
      assert.equal(issues.length, 1);
      assert.equal(patches, 0, "同じ orphan の Issue を書き換えた");
      const moved = clone(orphan);
      moved.platforms.fixture.results["8:8"].template = "src/moved/Gone.figma.ts";
      await syncIssues({ config, report: moved });
      assert.equal(patches, 1, "テンプレートの場所が変われば書き換える");
      assert.match(issues[0].body, /src\/moved\/Gone\.figma\.ts/);
    },
  );
});

await scenario("REST: 未公開でもテンプレートが指す部品は読み、ノードが無いものだけを落とす", async () => {
  const { fetchSnapshot } = await import("../lib/figma.mjs");
  const set = (name, props) => ({ type: "COMPONENT_SET", name, componentPropertyDefinitions: props });
  const nodes = {
    "3:12": { document: set("Button", { "Label#1:0": { type: "TEXT" }, Size: { type: "VARIANT", variantOptions: ["Small", "Medium"] } }) },
    "7:31": { document: set("Tooltip", { Placement: { type: "VARIANT", variantOptions: ["Top", "Bottom"] } }) },
    "9:999": null, // deleted in Figma
  };
  const requested = [];
  const snap = await withFetch(
    async (url, init) => {
      assert.equal(init.headers["X-Figma-Token"], "t");
      const u = new URL(url);
      if (u.pathname.endsWith("/component_sets")) return new Response(JSON.stringify({ meta: { component_sets: [{ node_id: "3:12", key: "k-button", containing_frame: { pageName: "Buttons" } }] } }));
      if (u.pathname.endsWith("/components")) return new Response(JSON.stringify({ meta: { components: [] } }));
      const ids = u.searchParams.get("ids").split(",");
      requested.push(...ids);
      return new Response(JSON.stringify({ nodes: Object.fromEntries(ids.map((id) => [id, nodes[id] ?? null])) }));
    },
    {},
    () => fetchSnapshot({ fileKey: "f", token: "t", templateIds: ["3:12", "7:31", "9:999"] }),
  );
  assert.deepEqual(requested.sort(), ["3:12", "7:31", "9:999"]);
  assert.deepEqual(Object.keys(snap.components), ["3:12", "7:31"]);
  assert.equal(snap.components["3:12"].published, true);
  assert.equal(snap.components["7:31"].published, false);
  assert.deepEqual(snap.components["3:12"].props.Label, { type: "TEXT" });
  assert.deepEqual(snap.components["3:12"].props.Size.options, ["Medium", "Small"]);
});

await scenario("短い間隔の確認: 公開日時が変わった部品だけを拾い、照合から外すページ（skipPages）とセットの中のバリアントは数えない", async () => {
  const { fetchPublished, publishIndex } = await import("../lib/figma.mjs");
  let updated = "2026-01-01";
  const meta = () => ({
    component_sets: [
      { node_id: "3:12", key: "a", name: "Button", updated_at: updated, containing_frame: { pageName: "Buttons" } },
      { node_id: "9:1", key: "i", name: "Icon Set", updated_at: "x", containing_frame: { pageName: "Icons" } },
      { node_id: "9:2", key: "j", name: "Illustration", updated_at: "x", containing_frame: { pageName: "Illustrations" } },
    ],
    components: [
      { node_id: "3:13", key: "v", name: "Variant=Primary", updated_at: "x", containing_frame: { containingStateGroup: { nodeId: "3:12" } } },
      { node_id: "7:31", key: "t", name: "Tooltip", updated_at: "2026-01-01", containing_frame: { pageName: "Tooltip" } },
    ],
  });
  const fake = async (url) => {
    const m = meta();
    return new Response(JSON.stringify({ meta: url.endsWith("/component_sets") ? { component_sets: m.component_sets } : { components: m.components } }));
  };
  await withFetch(fake, {}, async () => {
    const first = publishIndex(await fetchPublished({ fileKey: "f", token: "t" }));
    assert.deepEqual(Object.keys(first), ["3:12", "7:31", "9:2"], "既定では Icons のページだけを外す");
    const custom = publishIndex(await fetchPublished({ fileKey: "f", token: "t", skipPages: ["Icons", "Illustrations"] }));
    assert.deepEqual(Object.keys(custom), ["3:12", "7:31"], "platforms.json の skipPages で外すページを変えられる");
    assert.deepEqual(publishIndex(await fetchPublished({ fileKey: "f", token: "t" })), first);
    updated = "2026-02-01";
    const next = publishIndex(await fetchPublished({ fileKey: "f", token: "t" }));
    assert.deepEqual(Object.keys(next).filter((id) => next[id] !== first[id]), ["3:12"]);
  });
});

await scenario("公開ログ: 画面で付けた接続を拾い、IconButton をアイコンと取り違えない", async () => {
  const { parseUiMappingWarning, syncUiMappingIssue } = await import("../lib/ui-mappings.mjs");
  const log = fs.readFileSync(path.join(here, "fixtures", "publish-ui-warning.log"), "utf8");
  const found = parseUiMappingWarning(log);
  assert.equal(found.label, "React");
  assert.deepEqual(found.nodes.map((n) => n.nodeId), ["46:533", "46:508", "46:483", "45:133", "45:683"]);
  assert.equal(parseUiMappingWarning("Successfully uploaded to Figma, for React:\n-> Button https://x?node-id=3-12\n"), null);
  const issues = [];
  await withFetch(
    async (url, init) => {
      if (init.method === "GET") return new Response(JSON.stringify(issues.filter((i) => i.state === "open")));
      if (init.method === "POST" && url.endsWith("/issues")) issues.push({ number: issues.length + 1, state: "open", ...JSON.parse(init.body) });
      if (init.method === "PATCH") Object.assign(issues[Number(url.split("/").pop()) - 1], JSON.parse(init.body));
      return new Response("{}", { status: 200 });
    },
    { GITHUB_TOKEN: "test" },
    async () => {
      const icons = new Set(["45:683"]);
      assert.equal(await syncUiMappingIssue({ repo: "o/r", label: "React", found, icons }), "opened");
      assert.match(issues[0].body, /### 部品（4 件）[\s\S]*IconButton[\s\S]*### アイコン（1 件）\nIconActivity/);
      assert.equal(await syncUiMappingIssue({ repo: "o/r", label: "React", found, icons }), "updated");
      assert.equal(issues.length, 1);
      assert.equal(await syncUiMappingIssue({ repo: "o/r", label: "React", found: null, icons }), "closed");
      assert.equal(issues[0].state, "closed");
    },
  );
});

console.log(results.join("\n"));
const failed = results.filter((r) => r.startsWith("FAIL")).length;
console.log(`\n${results.length} 件中、期待どおり ${results.length - failed}`);
