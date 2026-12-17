// Where ds-sync reads its tokens: the environment variable first, then (macOS only) the login
// keychain, where scripts/set-tokens.sh saves them (service "ds-sync", account = the variable's name).
// This is the only place that reads a token from the keychain. Values are never printed: callers get
// the value to use and where it came from.
//   DS_SYNC_KEYCHAIN=0  do not look in the keychain (CI, tests); =1 look even when not on macOS (tests)
import { execFileSync } from "node:child_process";
import path from "node:path";
import { syncDir } from "./config.mjs";

export const SERVICE = "ds-sync";

/** The tokens set-tokens.sh knows (the same text as README 9.2). */
export const TOKENS = {
  FIGMA_TOKEN: { required: true, what: "Figma の REST API 用のプランアクセストークン（file_content:read・library_content:read）" },
  NOTION_TOKEN: { required: false, what: "Notion のインテグレーションのトークン（Notion に書くとき）" },
  CHECKOUT_TOKEN: { required: false, what: "private のリポジトリを読むトークン（Contents: Read。Mac の git の認証を使うなら不要）" },
  DS_SYNC_GITHUB_TOKEN: { required: false, what: "各リポジトリに Issue を起票するトークン（Issues: Read and write。Issue を使うとき）" },
};

/** How a person saves the tokens: in their own terminal, never through the agent. */
export const setTokensHint = () => `自分のターミナルで bash ${path.join(syncDir, "scripts", "set-tokens.sh")} を実行して保存する（値はエージェントに渡さない。環境変数に入れてもよい）`;

const useKeychain = (env) => (env.DS_SYNC_KEYCHAIN === "0" ? false : env.DS_SYNC_KEYCHAIN === "1" || process.platform === "darwin");

/** `security` itself; tests pass a function instead. Returns stdout, throws with `status` on failure. */
const realSecurity = (args) => execFileSync("security", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/**
 * One token: { value, source: "環境変数" | "キーチェーン" | null, problem? }.
 * `problem` is set when the keychain could not be read (locked, no `security`), not when the item is
 * simply missing (exit status 44).
 */
export function readToken(name, { env = process.env, keychain = useKeychain(env), security = realSecurity } = {}) {
  if (env[name]) return { value: env[name], source: "環境変数" };
  if (!keychain) return { value: null, source: null };
  try {
    const value = security(["find-generic-password", "-s", SERVICE, "-a", name, "-w"]).replace(/\r?\n$/, "");
    return value ? { value, source: "キーチェーン" } : { value: null, source: null };
  } catch (e) {
    if (e.status === 44) return { value: null, source: null }; // errSecItemNotFound
    const locked = /interaction is not allowed|locked/i.test(String(e.stderr ?? "")) || e.status === 36 || e.status === 51;
    return { value: null, source: null, problem: locked ? "キーチェーンがロックされていて読めない（Mac にログインしてキーチェーンを開く）" : `キーチェーンを読めない（security の終了コード ${e.status ?? e.code ?? "?"}）` };
  }
}

/**
 * Fill the tokens that are not in `env` from the keychain (so every command reads them the same way,
 * from the environment). Returns { name: source } for each token, without values.
 */
export function applyTokens(env = process.env, options = {}) {
  const sources = {};
  for (const name of Object.keys(TOKENS)) {
    const t = readToken(name, { env, ...options });
    if (t.value && !env[name]) env[name] = t.value;
    sources[name] = t.source;
  }
  return sources;
}
