// `ds-sync.mjs doctor`: is this environment ready to run the checker? Each item is OK / 要対応 /
// 飛ばした, with how to fix it. Only Node built-ins and git, so it runs before `npm ci` too.
// Token values are never printed: only whether they are set, and what the services answered.
import fs from "node:fs";
import path from "node:path";
import { fetchable, gitIsRecentEnough, gitRunner, MIN_GIT, parseGitVersion, remoteHead } from "./checkout.mjs";
import { configPath, homeDir, homeSpec, loadConfig, notionDataSourceId, platformDirs, readme, relativeLocations, setupHint, stateDirOf, templatesDir } from "./config.mjs";
import { checkTokensFile, lookedIn, readToken, setTokensHint, SOURCE_LABEL, TOKENS, useKeychain } from "./tokens.mjs";

export const REQUIRED_DEPENDENCIES = ["@figma/code-connect", "typescript", "tree-sitter", "tree-sitter-swift"];
const NOTION_VERSION = "2025-09-03";
const NETWORK_FIX = "実行環境で api.figma.com・api.notion.com への通信を許可する（プロキシ・許可リストの設定）";

/** Packages of the skill's sync/package.json that are not installed under its sync/node_modules. */
export function missingDependencies(syncDir) {
  return REQUIRED_DEPENDENCIES.filter((name) => !fs.existsSync(path.join(syncDir, "node_modules", ...name.split("/"), "package.json")));
}

/** How to install them (in the skill's folder). */
export const installHint = (syncDir) => `npm ci --prefix ${syncDir} --ignore-scripts`;

/**
 * What `run` needs before it starts (the rest of doctor only warns): settings, dependencies, FIGMA_TOKEN.
 * Returns the problems as sentences (empty when it can go on).
 */
export function preflight({ syncDir, env = process.env, keychain, security }) {
  const problems = [];
  try {
    loadConfig(env);
  } catch (e) {
    problems.push(e.message);
  }
  const missing = missingDependencies(syncDir);
  if (missing.length) problems.push(`依存が入っていません（${missing.join("・")}）。${installHint(syncDir)} を実行してください。`);
  if (!env.FIGMA_TOKEN) {
    // Missing, or there but unreadable (a locked keychain, a token file without permission): say which.
    const t = readToken("FIGMA_TOKEN", { env, ...(keychain === undefined ? {} : { keychain }), ...(security ? { security } : {}) });
    if (t.problem) problems.push(`FIGMA_TOKEN（Figma の REST API 用のプランアクセストークン）を読めません: ${t.problem}。`);
    else problems.push(`FIGMA_TOKEN（Figma の REST API 用のプランアクセストークン）がありません（${lookedIn(env, keychain ?? useKeychain(env))}無い）。${setTokensHint()}。`);
  }
  return problems;
}

const short = (text) => String(text ?? "").replace(/\s+/g, " ").slice(0, 160);

/** One reachability check: { ok, status, json, error } without throwing. */
async function probe(fetchImpl, url, init) {
  try {
    const res = await fetchImpl(url, init);
    const type = res.headers?.get?.("content-type") ?? "";
    const body = await res.text();
    let json = null;
    try {
      json = JSON.parse(body);
    } catch {
      /* not JSON: often a proxy's page */
    }
    return { ok: res.ok, status: res.status, json, body: short(body), jsonLike: /json/.test(type) || json !== null };
  } catch (e) {
    return { ok: false, status: 0, error: short(e.cause?.code ?? e.message) };
  }
}

/**
 * The checks. `fetch` and `git` can be replaced (tests). `offline`: no network at all (Figma, Notion,
 * git ls-remote). Returns { items: [{ status: "ok" | "ng" | "skip", name, detail, fix?, required }], failed }.
 */
export async function doctor({ syncDir, args = [], env = process.env, offline = false, fetch: fetchImpl = globalThis.fetch, git = gitRunner(env), gitVersion, nodeVersion = process.versions.node, keychain, security } = {}) {
  const items = [];
  const add = (status, name, detail, { fix, required = true } = {}) => items.push({ status, name, detail, ...(fix ? { fix } : {}), required });

  // Node.js
  const major = Number(String(nodeVersion).split(".")[0]);
  if (major >= 20) add("ok", "Node.js", `v${nodeVersion}`);
  else add("ng", "Node.js", `v${nodeVersion}（20 以上が要る）`, { fix: "Node.js 20 以上（推奨 22）を入れる" });

  // git: 2.31 or later reads the token's header from the environment (lib/checkout.mjs gitEnv)
  let gitText = gitVersion;
  if (gitText === undefined) {
    try {
      gitText = gitRunner(env)(["--version"]).trim();
    } catch (e) {
      gitText = null;
      add("ng", "git", e.message, { fix: "git（2.31 以上）を入れる（Mac なら xcode-select --install）" });
    }
  }
  if (gitText !== null) {
    const v = parseGitVersion(gitText);
    if (gitIsRecentEnough(v)) add("ok", "git", String(gitText).replace(/^git version /, "v"));
    else add("ng", "git", `${gitText || "版を読めない"}（${MIN_GIT.join(".")} 以上が要る。トークンを引数ではなく環境変数で git に渡すため）`, { fix: `git を ${MIN_GIT.join(".")} 以上に更新する（Mac なら Xcode のコマンドラインツールか Homebrew の git）` });
  }

  // where things are: a relative DS_SYNC_* is read from the current directory, which differs between a
  // scheduled run and a person's shell
  const relative = relativeLocations(env);
  if (relative.length) add("ng", "場所の環境変数", `${relative.map((x) => `${x.name}=${x.value}`).join("、")} が相対パス（起動した場所 ${process.cwd()} からの場所になり、予約実行では別の場所を読み書きする）`, { fix: `絶対パスか ~ で始まるパスにする（${readme("5")}）` });

  // the work folder (DS_SYNC_HOME): platforms.json, state/, .platforms/, proposals/
  const home = homeDir(env);
  if (fs.existsSync(home)) add("ok", "作業フォルダ", `${home}（DS_SYNC_HOME${env.DS_SYNC_HOME ? "" : " の既定"}）`);
  else if (env.DS_SYNC_CONFIG) add("ok", "作業フォルダ", `${home} は無い（run・check が state/・.platforms/ を必要に応じて作る）`);
  else add("ng", "作業フォルダ", `${home} が無い（DS_SYNC_HOME${env.DS_SYNC_HOME ? "" : " の既定"}）`, { fix: `作業フォルダを作って設定のひな形を置く: ${setupHint(env)}（${readme("10.3")}）` });

  // platforms.json
  let config = null;
  try {
    config = loadConfig(env);
    const missing = [];
    for (const p of config.platforms) {
      if (!p.figmaConfig) missing.push(`${p.id}: figmaConfig`);
      if (p.codeCheck === "swift-symbolgraph" && !p.symbolGraph) missing.push(`${p.id}: symbolGraph`);
      if (p.codeCheck === "swift-source" && p.minimumAccessLevel && !["private", "fileprivate", "internal", "package", "public", "open"].includes(p.minimumAccessLevel)) missing.push(`${p.id}: minimumAccessLevel（Swift のアクセスレベル）`);
    }
    if (missing.length) add("ng", "platforms.json", `足りない項目: ${missing.join("、")}`, { fix: `${readme("4.1")} を見て書き足す` });
    else add("ok", "platforms.json", `${configPath(env)}（プラットフォーム ${config.platforms.length} 件: ${config.platforms.map((p) => p.id).join("・")}）`);
  } catch (e) {
    add("ng", "platforms.json", e.message.split("\n").map((l) => l.trim()).filter(Boolean).join(" "), { fix: `${fs.existsSync(configPath(env)) ? "" : `${setupHint(env)} でひな形を置き、`}<…> を導入先の値にする（${readme("10.3")}）` });
  }

  // dependencies
  const missingDeps = missingDependencies(syncDir);
  if (missingDeps.length) add("ng", "依存", `入っていない: ${missingDeps.join("・")}`, { fix: installHint(syncDir) });
  else add("ok", "依存", REQUIRED_DEPENDENCIES.join("・"));

  // each platform's repository
  if (config) {
    let dirs;
    try {
      dirs = platformDirs(config, { args, env });
    } catch (e) {
      add("ng", "--repo", e.message);
      dirs = {};
    }
    const given = new Set(args.flatMap((a, i) => (a === "--repo" ? [String(args[i + 1]).split("=")[0]] : [])));
    const remote = new Set(fetchable(config).map((p) => p.id));
    for (const p of config.platforms) {
      const name = `リポジトリ ${p.id}（${p.repo}）`;
      const dir = dirs[p.id];
      if (dir && fs.existsSync(dir)) {
        const missing = [];
        const figmaConfig = p.figmaConfig ?? "figma.config.json";
        if (!fs.existsSync(path.join(dir, figmaConfig))) missing.push(figmaConfig);
        if (p.codeCheck === "swift-symbolgraph" && p.symbolGraph && !fs.existsSync(path.join(dir, p.symbolGraph))) missing.push(p.symbolGraph);
        if (missing.length) add("ng", name, `${dir} に ${missing.join("・")} が無い`, { fix: p.codeCheck === "swift-symbolgraph" ? `figma.config.json を置く。symbol graph は Mac で scripts/symbol-graph.sh（スキルの ${path.join(templatesDir, "swift", "scripts")} からそのリポジトリに写したもの）を実行して作り、commit する（${readme("10.4")}）。codeCheck を swift-source にすれば symbol graph は要らない` : `figma.config.json を置く（${readme("10.4")}）` });
        else add("ok", name, `手元: ${dir}`);
        if (p.allowlist && !fs.existsSync(path.join(dir, p.allowlist)))
          add("ng", `許容リスト ${p.id}`, `${p.allowlist} が無い（空として照合する）`, { fix: `スキルの ${path.join(templatesDir, "allowlist.json")} をその場所にコピーする`, required: false });
        if (p.codeCheck === "typescript" && fs.existsSync(path.join(dir, "package.json")) && !fs.existsSync(path.join(dir, "node_modules")))
          add("ng", `依存 ${p.id}`, "node_modules が無い（コード側の型を読めず、参考の code_unresolved になる）", { fix: `${dir} で npm ci --ignore-scripts（run が取ってくるリポジトリには自動で入る）`, required: false });
      } else if (given.has(p.id) || !remote.has(p.id)) {
        add("ng", name, `${dir ?? "（場所なし）"} が無い`, { fix: given.has(p.id) ? "--repo に渡した場所を確かめる" : `platforms.json の dir を確かめる（絶対パスか、作業フォルダ ${homeSpec(env)} からの相対パス）` });
      } else if (offline) {
        add("skip", name, `手元に無い（${dir}）。--offline なので取得できるかは確かめない`);
      } else if (remoteHead(p, { git })) {
        add("ok", name, `手元に無いが取得できる（run が ${dir} に取ってくる）`);
      } else {
        add("ng", name, `手元に無く、git ls-remote で読めない`, { fix: "repo の名前と、git の認証（または環境変数 CHECKOUT_TOKEN）を確かめる。届かないなら github.com への通信を許可する" });
      }
    }
  }

  // tokens (presence and where from only: the environment, the token file or the macOS keychain, via set-tokens.sh)
  const tokenOptions = { env, ...(keychain === undefined ? {} : { keychain }), ...(security ? { security } : {}) };
  const tokens = Object.fromEntries(Object.keys(TOKENS).map((n) => [n, readToken(n, tokenOptions)]));
  const where = (t) => `設定あり（${SOURCE_LABEL[t.source]}）`;
  const tokenFile = checkTokensFile(env);
  if (tokenFile.problems.length) add("ng", "トークンのファイル", `${tokenFile.problems.join("、")}（値は表示しない）`, { fix: tokenFile.fixes.join(" と ") });
  else if (tokenFile.exists) add("ok", "トークンのファイル", `${tokenFile.spec}（本人だけが読める。値は表示しない）`);
  else add("ok", "トークンのファイル", `${tokenFile.spec} は無い（set-tokens.sh で作れる。環境変数かキーチェーンを使うなら不要）`, { required: false });
  const figma = tokens.FIGMA_TOKEN;
  const usesKeychain = keychain ?? useKeychain(env);
  if (figma.value) add("ok", "FIGMA_TOKEN", where(figma));
  else
    add("ng", "FIGMA_TOKEN", figma.problem ?? `無い（${lookedIn(env, usesKeychain)}無い）`, {
      fix: !figma.problem ? `${TOKENS.FIGMA_TOKEN.what}を作り、${setTokensHint()}` : /キーチェーン/.test(figma.problem) ? "Mac にログインした状態で動かす（キーチェーンが開いている必要がある）" : `ファイルの持ち主と権限を確かめる（chmod 600 ${tokenFile.spec}）`,
    });
  const notionToken = tokens.NOTION_TOKEN;
  const dataSourceId = config ? notionDataSourceId(config, env) : env.NOTION_DATA_SOURCE_ID || null;
  const idFrom = env.NOTION_DATA_SOURCE_ID ? "NOTION_DATA_SOURCE_ID" : "platforms.json の notion.dataSourceId";
  const notion = (notionToken.value ? 1 : 0) + (dataSourceId ? 1 : 0);
  if (notion === 2) add("ok", "Notion", `トークン ${where(notionToken)}・データソース（${idFrom}）`);
  else if (notion === 0) add("skip", "Notion", `${notionToken.problem ?? "トークンもデータソースも無い"}（Notion には書かない）`, { required: false });
  else if (!notionToken.value)
    add("ng", "Notion", `データソースはある（${idFrom}）が、NOTION_TOKEN が${notionToken.problem ? `読めない（${notionToken.problem}）` : "無い"}`, { fix: `インテグレーションのトークンを ${setTokensHint()}` });
  else add("ng", "Notion", `トークンはある（${SOURCE_LABEL[notionToken.source]}）が、データソースが無い`, { fix: `Notion で親ページを作ってインテグレーションを接続し、node ${path.join(syncDir, "ds-sync.mjs")} notion-setup --parent <親ページの URL> でデータベースを作る（${readme("9.3")}）` });
  const others = ["CHECKOUT_TOKEN", "DS_SYNC_GITHUB_TOKEN"].map((n) => `${n} ${tokens[n].value ? where(tokens[n]) : "無い"}`);
  add("ok", "そのほかのトークン（任意）", `${others.join("、")}（CHECKOUT_TOKEN は private のリポジトリで git の認証を使わないとき、DS_SYNC_GITHUB_TOKEN は Issue を使うとき）`, { required: false });

  // network
  if (offline) {
    add("skip", "Figma の REST API", "--offline なので確かめない");
    add("skip", "Notion の API", "--offline なので確かめない");
  } else {
    if (!config || !figma.value) add("skip", "Figma の REST API", "platforms.json か FIGMA_TOKEN が無いので確かめない");
    else {
      const url = `https://api.figma.com/v1/files/${encodeURIComponent(config.fileKey)}/component_sets`;
      let r = await probe(fetchImpl, url, { headers: { "X-Figma-Token": figma.value } });
      if ((r.status === 401 || r.status === 403) && r.jsonLike) r = await probe(fetchImpl, url, { headers: { Authorization: `Bearer ${figma.value}` } });
      if (r.ok) add("ok", "Figma の REST API", `届く（公開済みの component set ${r.json?.meta?.component_sets?.length ?? "?"} 件）`);
      else if (r.status === 0) add("ng", "Figma の REST API", `届かない（${r.error}）`, { fix: NETWORK_FIX });
      else if (!r.jsonLike) add("ng", "Figma の REST API", `HTTP ${r.status}（Figma 以外からの応答。プロキシか許可リストで止められている可能性）`, { fix: NETWORK_FIX });
      else if (r.status === 401 || r.status === 403) add("ng", "Figma の REST API", `HTTP ${r.status}（トークンが受け付けられない）`, { fix: "トークンの種類（REST API 用）と権限（file_content:read・library_content:read）、ファイルがそのトークンの組織・プランにあるかを確かめる" });
      else if (r.status === 404) add("ng", "Figma の REST API", "HTTP 404（ファイルが見つからない）", { fix: "platforms.json の fileKey を確かめる" });
      else add("ng", "Figma の REST API", `HTTP ${r.status} ${r.body}`, { fix: "時間をおいて確かめ直す" });
    }
    if (notion !== 2) add("skip", "Notion の API", "NOTION_TOKEN かデータソースが無いので確かめない", { required: false });
    else {
      const r = await probe(fetchImpl, `https://api.notion.com/v1/data_sources/${encodeURIComponent(dataSourceId)}`, {
        headers: { Authorization: `Bearer ${notionToken.value}`, "Notion-Version": NOTION_VERSION },
      });
      if (r.ok) add("ok", "Notion の API", "データソースを読める");
      else if (r.status === 0) add("ng", "Notion の API", `届かない（${r.error}）`, { fix: NETWORK_FIX });
      else if (!r.jsonLike) add("ng", "Notion の API", `HTTP ${r.status}（Notion 以外からの応答。プロキシか許可リストで止められている可能性）`, { fix: NETWORK_FIX });
      else if (r.status === 401) add("ng", "Notion の API", "HTTP 401（トークンが受け付けられない）", { fix: "NOTION_TOKEN（インテグレーションのトークン）を確かめる" });
      else if (r.status === 404 || r.status === 403) add("ng", "Notion の API", `HTTP ${r.status}（データソースが見えない）`, { fix: `データソースの ID（notion-setup が platforms.json に書いたもの、か NOTION_DATA_SOURCE_ID）がデータベースではなくデータソースの ID か、インテグレーションをデータベースの親ページに接続したかを確かめる（${readme("9.3")}）` });
      else add("ng", "Notion の API", `HTTP ${r.status} ${r.body}`, { fix: "時間をおいて確かめ直す" });
    }
  }

  // state
  const stateDir = stateDirOf(env);
  const report = path.join(stateDir, "report.json");
  if (fs.existsSync(report)) {
    let at = "?";
    try {
      at = JSON.parse(fs.readFileSync(report, "utf8")).checkedAt ?? "?";
    } catch {
      /* unreadable: run rewrites it */
    }
    add("ok", "照合の状態（state）", `${stateDir}（前回の照合 ${at}）`);
  } else add("ok", "照合の状態（state）", `${stateDir} に前回の結果が無い（次の run が初回の照合になる）`);

  return { items, failed: items.filter((i) => i.status === "ng" && i.required).length };
}

const LABEL = { ok: "OK      ", ng: "要対応  ", skip: "飛ばした" };

export function formatDoctor({ items, failed }) {
  const lines = ["### ds-sync doctor", ""];
  for (const i of items) {
    lines.push(`${LABEL[i.status]} ${i.name}: ${i.detail}${i.status === "ng" && !i.required ? "（任意）" : ""}`);
    if (i.fix) lines.push(`         → ${i.fix}`);
  }
  lines.push("", failed ? `必須の項目のうち ${failed} 件が要対応です。` : "必須の項目はそろっています。");
  return lines.join("\n");
}
