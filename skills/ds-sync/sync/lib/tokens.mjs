// Where ds-sync reads its tokens, in this order (the first that has a value wins):
//   1. the environment variable
//   2. the token file (default ~/.config/ds-sync/tokens.env, or DS_SYNC_TOKENS_FILE), where
//      scripts/set-tokens.sh saves them: `NAME=value` lines, outside the work folder
// This is the only place that reads a token from the file. Values are never printed: callers get the
// value to use and where it came from ("env" | "file").
//   DS_SYNC_TOKENS_FILE  the token file (`~` is expanded)
import fs from "node:fs";
import path from "node:path";
import { expandHome, homeDir, syncDir } from "./config.mjs";

export const DEFAULT_TOKENS_FILE = "~/.config/ds-sync/tokens.env";

/** The tokens set-tokens.sh knows (the same text as README 9.2). */
export const TOKENS = {
  FIGMA_TOKEN: { required: true, what: "Figma の REST API 用のプランアクセストークン（file_content:read・library_content:read）" },
  NOTION_TOKEN: { required: false, what: "Notion のインテグレーションのトークン（Notion に書くとき）" },
  CHECKOUT_TOKEN: { required: false, what: "private のリポジトリを読むトークン（Contents: Read。実行環境の git の認証を使うなら不要）" },
  DS_SYNC_GITHUB_TOKEN: { required: false, what: "各リポジトリに Issue を起票するトークン（Issues: Read and write。Issue を使うとき）" },
};

/** How each source is shown (doctor). */
export const SOURCE_LABEL = { env: "環境変数", file: "ファイル" };

/** The token file, as given (for messages: "~/.config/ds-sync/tokens.env" stays readable) and resolved. */
export const tokensFileSpec = (env = process.env) => env.DS_SYNC_TOKENS_FILE || DEFAULT_TOKENS_FILE;
export const tokensFilePath = (env = process.env) => path.resolve(expandHome(tokensFileSpec(env), env));

/** How a person saves the tokens: in their own terminal, never through the agent. */
export const setTokensHint = () =>
  `自分のターミナルで bash ${path.join(syncDir, "scripts", "set-tokens.sh")} を実行して保存する（既定はファイル ${DEFAULT_TOKENS_FILE} に保存する。値はエージェントに渡さない。環境変数に入れてもよい）`;

/** Where a missing token was looked for (for "無い（…無い）"). */
export const LOOKED_IN = "環境変数にもファイルにも";

/**
 * The token file's text → { NAME: value }. `NAME=value` lines; lines starting with `#` and empty
 * lines are skipped; the name and the value are trimmed, and quotes around the whole value are removed
 * (`NAME="a b"` → `a b`). Only the first `=` splits, so a value may contain `=`. Not shell syntax:
 * nothing is expanded, and the file is never `source`d.
 */
export function parseTokensFile(text) {
  const values = {};
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const name = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) continue;
    let value = line.slice(eq + 1).trim();
    if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.at(-1) === value[0]) value = value.slice(1, -1);
    values[name] = value;
  }
  return values;
}

const inside = (dir, p) => {
  const rel = path.relative(dir, p);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

/**
 * Is the token file safe to keep? { path, spec, exists, problems: [sentence], fixes: [command] }.
 * Problems: the file or its folder can be read by others (group / other read bit), the file is not the
 * user's own, or it is inside the work folder or the skill's folder (where an agent reads files). The
 * values are not read here.
 */
export function checkTokensFile(env = process.env, { uid = typeof process.getuid === "function" ? process.getuid() : null } = {}) {
  const file = tokensFilePath(env);
  const spec = tokensFileSpec(env);
  const result = { path: file, spec, exists: false, problems: [], fixes: [] };
  let st;
  try {
    st = fs.statSync(file);
  } catch (e) {
    if (e.code !== "ENOENT" && e.code !== "ENOTDIR") result.problems.push(`トークンのファイル ${spec} を確かめられない（${e.code ?? e.message}）`);
    return result;
  }
  result.exists = true;
  const specDir = path.dirname(spec);
  if (!st.isFile()) {
    result.problems.push(`${spec} がファイルではない`);
    return result;
  }
  if (uid !== null && st.uid !== uid) {
    result.problems.push(`${spec} の持ち主が自分ではない`);
    result.fixes.push(`自分のファイルとして作り直す（bash ${path.join(syncDir, "scripts", "set-tokens.sh")}）`);
  }
  if (st.mode & 0o044) {
    result.problems.push(`${spec} を本人以外も読める（権限 ${(st.mode & 0o777).toString(8)}）`);
    result.fixes.push(`chmod 600 ${spec}`);
  }
  try {
    const dst = fs.statSync(path.dirname(file));
    if (dst.mode & 0o044) {
      result.problems.push(`${specDir} を本人以外も読める（権限 ${(dst.mode & 0o777).toString(8)}）`);
      result.fixes.push(`chmod 700 ${specDir}`);
    }
  } catch {
    /* the folder of a file that exists: unreadable only in odd setups */
  }
  for (const [dir, what] of [
    [homeDir(env), "作業フォルダ（DS_SYNC_HOME）"],
    [syncDir, "スキルのフォルダ"],
  ]) {
    if (inside(path.resolve(dir), file)) {
      result.problems.push(`${spec} が${what}の中にある（エージェントが読むフォルダ）`);
      result.fixes.push(`作業フォルダの外（既定 ${DEFAULT_TOKENS_FILE}）に移し、DS_SYNC_TOKENS_FILE を直す`);
    }
  }
  return result;
}

/** The token file's values: { values, problem? } (values is {} when there is no file). */
function readTokensFile(env) {
  try {
    return { values: parseTokensFile(fs.readFileSync(tokensFilePath(env), "utf8")) };
  } catch (e) {
    if (e.code === "ENOENT" || e.code === "ENOTDIR") return { values: {} };
    return { values: {}, problem: `トークンのファイル ${tokensFileSpec(env)} を読めない（${e.code ?? e.message}）` };
  }
}

/**
 * One token: { value, source: "env" | "file" | null, problem? }.
 * `problem` is set when the token file could not be read (permissions, not a file), not when the
 * token is simply missing (no file, or no line with a value).
 */
export function readToken(name, { env = process.env } = {}) {
  if (env[name]) return { value: env[name], source: "env" };
  const f = readTokensFile(env);
  if (f.values[name]) return { value: f.values[name], source: "file" };
  return { value: null, source: null, ...(f.problem ? { problem: f.problem } : {}) };
}

/**
 * Fill the tokens that are not in `env` from the token file (so every command reads them
 * the same way, from the environment). Returns { name: source } for each token, without values.
 * When the token file is not safe to keep (readable by others, …), `warn` is told (it does not stop).
 */
export function applyTokens(env = process.env, { warn = (m) => console.error(`::warning::${m}`) } = {}) {
  const check = checkTokensFile(env);
  if (check.problems.length) warn(`トークンのファイルを直してください: ${check.problems.join("、")}（直し方: ${check.fixes.join("、")}）。値は表示しません。`);
  const sources = {};
  for (const name of Object.keys(TOKENS)) {
    const t = readToken(name, { env });
    if (t.value && !env[name]) env[name] = t.value;
    sources[name] = t.source;
  }
  return sources;
}
