// `ds-sync.mjs notion-setup`: create the Notion database ds-sync writes to (README 9.3), under a page
// the person chose and connected their integration to, and write its data source's ID into
// platforms.json ("notion": { "dataSourceId" }). The columns come from lib/notion.mjs (notionColumns),
// the same definition syncNotion writes. `--add-columns` adds the columns an existing data source
// lacks (after a platform was added). The token is NOTION_TOKEN, read like every token (lib/tokens.mjs).
//   node <skill>/sync/ds-sync.mjs notion-setup --parent <page URL or ID> [--force] [--title <name>]
//   node <skill>/sync/ds-sync.mjs notion-setup --add-columns
import fs from "node:fs";
import { configPath, notionDataSourceId } from "./config.mjs";
import { HUMAN_COLUMNS, notionColumns } from "./notion.mjs";
import { setTokensHint } from "./tokens.mjs";

const API = "https://api.notion.com/v1";
const VERSION = "2025-09-03";
export const DEFAULT_TITLE = "ds-sync（Code Connect の照合）";

/** What a person does in Notion before notion-setup can work. */
export const NOTION_STEPS = [
  "Notion の「インテグレーション」（https://www.notion.so/profile/integrations）で、内部インテグレーションを作る（機能：コンテンツを読む・更新する・挿入する）",
  "そのトークンを、自分のターミナルで set-tokens.sh を実行して NOTION_TOKEN として保存する",
  "データベースを置く親ページを Notion で作り、ページの右上の「…」→「接続」からそのインテグレーションを追加する",
  "親ページの URL（「リンクをコピー」）を、notion-setup の --parent に渡す",
];

/**
 * A mistake in what the person asked for (no --parent, already set up, no token, …): ds-sync.mjs
 * prints the message (the reason and how to fix it) without a stack trace and exits with 2, like
 * every other setup error (README 5).
 */
export class SetupError extends Error {
  constructor(message) {
    super(message);
    this.name = "SetupError";
    this.exitCode = 2;
  }
}

/** A page ID from a Notion URL or an ID (32 hex digits, with or without dashes), as a dashed UUID. */
export function pageIdOf(input) {
  const hex = String(input ?? "").split(/[?#]/)[0].replaceAll("-", "").match(/[0-9a-f]{32}(?![0-9a-f])/gi)?.pop();
  if (!hex) throw new SetupError(`親ページの URL か ID が読めません: ${input}（Notion のページの「リンクをコピー」の URL を渡す）`);
  const h = hex.toLowerCase();
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

async function call(fetchImpl, token, method, path, body) {
  const res = await fetchImpl(`${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Notion-Version": VERSION, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (res.ok) return JSON.parse(text);
  const hint =
    res.status === 401
      ? "NOTION_TOKEN（インテグレーションのトークン）が受け付けられません。"
      : res.status === 403 || res.status === 404
        ? "ページかデータソースが見えません。親ページの「…」→「接続」に、そのインテグレーションを追加したかを確かめてください。"
        : "";
  throw new Error(`Notion ${method} ${path} -> HTTP ${res.status}。${hint}${text.slice(0, 300)}`);
}

/**
 * Write notion.dataSourceId into platforms.json, keeping everything else: the "$…" comments, the order
 * of the keys (an existing "notion" stays where it is, a new one goes last), the indentation the file
 * uses (2 spaces, as the template, when it cannot be told), and a newline at the end.
 */
export function writeDataSourceId(file, id) {
  const text = fs.readFileSync(file, "utf8");
  const raw = JSON.parse(text);
  raw.notion = { ...(raw.notion ?? {}), dataSourceId: id };
  const indent = text.match(/^[{[][ \t]*\r?\n([ \t]+)\S/)?.[1] ?? "  ";
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const body = JSON.stringify(raw, null, indent).replaceAll("\n", eol);
  fs.writeFileSync(file, body + eol);
}

/**
 * Returns { created?: { databaseId, dataSourceId }, added?: [names] }. Throws with what to do next.
 * `fetch` can be replaced (tests).
 */
export async function notionSetup({ config, args = [], env = process.env, fetch: fetchImpl = globalThis.fetch, log = console.log }) {
  const opt = (n) => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1] : undefined);
  const flag = (n) => args.includes(`--${n}`);
  const token = env.NOTION_TOKEN;
  if (!token) throw new SetupError(`NOTION_TOKEN がありません。${setTokensHint()}。Notion の準備:\n- ${NOTION_STEPS.join("\n- ")}`);
  const columns = notionColumns(config);
  const existing = notionDataSourceId(config, env);

  if (flag("add-columns")) {
    if (!existing) throw new SetupError("データソースがまだありません。先に notion-setup --parent <親ページの URL> で作ってください。");
    const ds = await call(fetchImpl, token, "GET", `/data_sources/${existing}`);
    const have = new Set(Object.keys(ds.properties ?? {}));
    const missing = Object.keys(columns).filter((n) => !have.has(n));
    const wrongType = Object.keys(columns).filter((n) => have.has(n) && ds.properties[n].type !== columns[n].type);
    if (missing.length) await call(fetchImpl, token, "PATCH", `/data_sources/${existing}`, { properties: Object.fromEntries(missing.map((n) => [n, columns[n]])) });
    log(missing.length ? `列を足しました: ${missing.join("・")}` : "足りない列はありません。");
    if (wrongType.length) log(`::warning::種類が違う列があります（ds-sync は直さない。Notion で直すか消して --add-columns）: ${wrongType.map((n) => `${n}（${ds.properties[n].type} → ${columns[n].type}）`).join("・")}`);
    return { added: missing };
  }

  if (existing && !flag("force")) {
    throw new SetupError(`データソースは設定済みです（${existing}${env.NOTION_DATA_SOURCE_ID ? "。NOTION_DATA_SOURCE_ID" : "。platforms.json の notion.dataSourceId"}）。作り直すなら --force、プラットフォームを足したなら --add-columns。`);
  }
  if (!opt("parent") || opt("parent").startsWith("--")) throw new SetupError(`--parent <親ページの URL か ID> を渡してください。Notion の準備:\n- ${NOTION_STEPS.join("\n- ")}`);
  const parent = pageIdOf(opt("parent"));
  const db = await call(fetchImpl, token, "POST", "/databases", {
    parent: { type: "page_id", page_id: parent },
    title: [{ type: "text", text: { content: opt("title") ?? DEFAULT_TITLE } }],
    initial_data_source: { properties: columns },
  });
  const dataSourceId = db.data_sources?.[0]?.id;
  if (!dataSourceId) throw new Error(`データベースはできましたが、データソースの ID が応答にありません（データベース ${db.id}）。Notion の API の版（${VERSION}）を確かめてください。`);
  const file = configPath(env);
  writeDataSourceId(file, dataSourceId);
  log(
    [
      `Notion のデータベースを作りました（データベース ${db.id}、データソース ${dataSourceId}）。`,
      `${file} の notion.dataSourceId に書きました（秘密ではない ID）。`,
      `列: ${Object.keys(columns).join("・")}（${HUMAN_COLUMNS.join("・")} は人が書く列。ds-sync は書かない）`,
      ...(env.NOTION_DATA_SOURCE_ID ? ["::warning::環境変数 NOTION_DATA_SOURCE_ID があるので、それが優先されます。新しいデータベースを使うなら外してください。"] : []),
    ].join("\n"),
  );
  return { created: { databaseId: db.id, dataSourceId } };
}
