// Where ds-sync reads its tokens, in this order (the first that has a value wins):
//   1. the environment variable
//   2. the token file (default ~/.config/ds-sync/tokens.env, or DS_SYNC_TOKENS_FILE), where
//      scripts/set-tokens.sh saves them by default: `NAME=value` lines, outside the work folder
//   3. (macOS only) the login keychain, where `set-tokens.sh --store keychain` saves them
//      (service "ds-sync", account = the variable's name)
// This is the only place that reads a token from the file or the keychain. Values are never printed:
// callers get the value to use and where it came from ("env" | "file" | "keychain").
//   DS_SYNC_TOKENS_FILE  the token file (`~` is expanded)
//   DS_SYNC_KEYCHAIN=0   do not look in the keychain (CI, tests); =1 look even when not on macOS (tests)
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { expandHome, homeDir, syncDir } from "./config.mjs";

export const SERVICE = "ds-sync";
export const DEFAULT_TOKENS_FILE = "~/.config/ds-sync/tokens.env";

/** The tokens set-tokens.sh knows (the same text as README 9.2). */
export const TOKENS = {
  FIGMA_TOKEN: { required: true, what: "Figma の REST API 用のプランアクセストークン（file_content:read・library_content:read）" },
  NOTION_TOKEN: { required: false, what: "Notion のインテグレーションのトークン（Notion に書くとき）" },
  CHECKOUT_TOKEN: { required: false, what: "private のリポジトリを読むトークン（Contents: Read。Mac の git の認証を使うなら不要）" },
  DS_SYNC_GITHUB_TOKEN: { required: false, what: "各リポジトリに Issue を起票するトークン（Issues: Read and write。Issue を使うとき）" },
};

/** How each source is shown (doctor). */
export const SOURCE_LABEL = { env: "環境変数", file: "ファイル", keychain: "キーチェーン" };

/** The token file, as given (for messages: "~/.config/ds-sync/tokens.env" stays readable) and resolved. */
export const tokensFileSpec = (env = process.env) => env.DS_SYNC_TOKENS_FILE || DEFAULT_TOKENS_FILE;
export const tokensFilePath = (env = process.env) => path.resolve(expandHome(tokensFileSpec(env), env));

/** How a person saves the tokens: in their own terminal, never through the agent. */
export const setTokensHint = () =>
  `自分のターミナルで bash ${path.join(syncDir, "scripts", "set-tokens.sh")} を実行して保存する（既定はファイル ${DEFAULT_TOKENS_FILE} に保存。キーチェーンなら --store keychain。値はエージェントに渡さない。環境変数に入れてもよい）`;

// An `env` passed without DS_SYNC_KEYCHAIN follows the process's (so DS_SYNC_KEYCHAIN=0 holds for every caller).
export const useKeychain = (env) => {
  const v = env.DS_SYNC_KEYCHAIN ?? process.env.DS_SYNC_KEYCHAIN;
  return v === "0" ? false : v === "1" || process.platform === "darwin";
};

/** Where a missing token was looked for (for "無い（…にも無い）"). */
export const lookedIn = (env = process.env, keychain = useKeychain(env)) => (keychain ? "環境変数にもファイルにもキーチェーンにも" : "環境変数にもファイルにも");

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

/** `security` itself; tests pass a function instead. Returns stdout, throws with `status` on failure. */
const realSecurity = (args) => execFileSync("security", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/**
 * One token: { value, source: "env" | "file" | "keychain" | null, problem? }.
 * `problem` is set when the file or the keychain could not be read (permissions, locked, no `security`),
 * not when the token is simply missing (no line, or keychain exit status 44).
 * `file: false` skips the file (tests of the keychain alone).
 */
export function readToken(name, { env = process.env, file = true, keychain = useKeychain(env), security = realSecurity } = {}) {
  if (env[name]) return { value: env[name], source: "env" };
  let problem;
  if (file) {
    const f = readTokensFile(env);
    if (f.values[name]) return { value: f.values[name], source: "file" };
    problem = f.problem;
  }
  if (!keychain) return { value: null, source: null, ...(problem ? { problem } : {}) };
  try {
    const value = security(["find-generic-password", "-s", SERVICE, "-a", name, "-w"]).replace(/\r?\n$/, "");
    return value ? { value, source: "keychain" } : { value: null, source: null, ...(problem ? { problem } : {}) };
  } catch (e) {
    if (e.status === 44) return { value: null, source: null, ...(problem ? { problem } : {}) }; // errSecItemNotFound
    const locked = /interaction is not allowed|locked/i.test(String(e.stderr ?? "")) || e.status === 36 || e.status === 51;
    return { value: null, source: null, problem: problem ?? (locked ? "キーチェーンがロックされていて読めない（Mac にログインしてキーチェーンを開く）" : `キーチェーンを読めない（security の終了コード ${e.status ?? e.code ?? "?"}）`) };
  }
}

/**
 * Fill the tokens that are not in `env` from the file and the keychain (so every command reads them
 * the same way, from the environment). Returns { name: source } for each token, without values.
 * When the token file is not safe to keep (readable by others, …), `warn` is told (it does not stop).
 */
export function applyTokens(env = process.env, { warn = (m) => console.error(`::warning::${m}`), ...options } = {}) {
  const check = checkTokensFile(env);
  if (check.problems.length) warn(`トークンのファイルを直してください: ${check.problems.join("、")}（直し方: ${check.fixes.join("、")}）。値は表示しません。`);
  const sources = {};
  for (const name of Object.keys(TOKENS)) {
    const t = readToken(name, { env, ...options });
    if (t.value && !env[name]) env[name] = t.value;
    sources[name] = t.source;
  }
  return sources;
}
