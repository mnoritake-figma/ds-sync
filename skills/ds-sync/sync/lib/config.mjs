// Where ds-sync keeps what belongs to one installation, and platforms.json (its setup).
//
// The skill's folder (this sync/ and SKILL.md) holds only code: it is replaced when the skill is
// updated. Everything else lives in the work folder, DS_SYNC_HOME (default ~/ds-sync):
//   $DS_SYNC_HOME/platforms.json     the setup              (DS_SYNC_CONFIG overrides)
//   $DS_SYNC_HOME/state/             snapshot, report, …    (DS_SYNC_STATE_DIR overrides)
//   $DS_SYNC_HOME/.platforms/<id>    the fetched repositories
//   $DS_SYNC_HOME/proposals/         allowlist drafts (scripts/draft-allowlist.mjs)
// `~` is expanded in all of these (and in "dir" and --repo). Relative DS_SYNC_* paths are taken from
// the current directory (doctor makes them 要対応, the other commands warn: relativeLocations); a
// relative "dir" in platforms.json from the work folder.
// Settings are read when a command runs, not when a module is imported, so the tests can import the
// commands without a work folder.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** This skill's sync/ folder (where ds-sync.mjs and platforms.example.json are). */
export const syncDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DEFAULT_HOME = "~/ds-sync";

/** `~` and `~/…` → the user's home folder (HOME of `env`, so the tests can use a temporary one). */
export function expandHome(p, env = process.env) {
  if (typeof p !== "string") return p;
  if (p !== "~" && !p.startsWith("~/")) return p;
  return path.join(env.HOME || os.homedir(), p.slice(1));
}

/** The work folder, as given (for messages: "~/ds-sync" stays readable) and resolved. */
export const homeSpec = (env = process.env) => env.DS_SYNC_HOME || DEFAULT_HOME;
export const homeDir = (env = process.env) => path.resolve(expandHome(homeSpec(env), env));
export const configPath = (env = process.env) => path.resolve(env.DS_SYNC_CONFIG ? expandHome(env.DS_SYNC_CONFIG, env) : path.join(homeDir(env), "platforms.json"));
export const stateDirOf = (env = process.env) => path.resolve(env.DS_SYNC_STATE_DIR ? expandHome(env.DS_SYNC_STATE_DIR, env) : path.join(homeDir(env), "state"));
export const platformsDirOf = (env = process.env) => path.join(homeDir(env), ".platforms");
export const proposalsDirOf = (env = process.env) => path.join(homeDir(env), "proposals");

/** Where the full description is: the README of the repository this skill is distributed from. */
export const README_URL = "https://github.com/mnoritake-figma/ds-sync";
/** "配布元の README（URL）の 4.1": a reference to a section of it, for messages (the skill's folder has no README). */
export const readme = (section) => `配布元の README（${README_URL}）の ${section}`;
/** The skill's own templates (allowlist.json, swift/scripts/), next to SKILL.md. */
export const templatesDir = path.join(syncDir, "..", "templates");

/** Why a run writes nothing to Notion when it lacks the token or the data source (run and notion say the same). */
export const NOTION_MISSING = "NOTION_TOKEN か、データソースの ID（platforms.json の notion.dataSourceId か NOTION_DATA_SOURCE_ID）が無い";

/** The location settings this file reads, with the value given. */
export const LOCATION_VARIABLES = ["DS_SYNC_HOME", "DS_SYNC_CONFIG", "DS_SYNC_STATE_DIR", "DS_SYNC_TOKENS_FILE"];
/**
 * The location settings given as a relative path (neither absolute nor `~`): they are taken from the
 * current directory, so a scheduled run started somewhere else would read and write another place.
 * Returns [{ name, value }].
 */
export function relativeLocations(env = process.env) {
  return LOCATION_VARIABLES.filter((n) => env[n] && !path.isAbsolute(env[n]) && env[n] !== "~" && !env[n].startsWith("~/")).map((name) => ({ name, value: env[name] }));
}
/** The warning run and the other commands print for relativeLocations (doctor makes it 要対応). */
export const relativeLocationsMessage = (list) =>
  `${list.map((x) => `${x.name}=${x.value}`).join("、")} が相対パスです。起動した場所（今は ${process.cwd()}）からの場所として読むので、予約実行では別の場所を読み書きすることがあります。絶対パスか ~ で始まるパスにしてください。`;

/** How to make the work folder (doctor and the error of a missing platforms.json). */
export const setupHint = (env = process.env) =>
  env.DS_SYNC_CONFIG
    ? `cp ${path.join(syncDir, "platforms.example.json")} ${env.DS_SYNC_CONFIG}`
    : `mkdir -p ${homeSpec(env)} && cp ${path.join(syncDir, "platforms.example.json")} ${homeSpec(env).replace(/\/+$/, "")}/platforms.json`;

/** Values still in the template's `<…>` form (copied from platforms.example.json and not filled in). */
function placeholders(value, at = "") {
  if (typeof value === "string") return /<[^<>]+>/.test(value) ? [`${at}: ${value}`] : [];
  if (Array.isArray(value)) return value.flatMap((v, i) => placeholders(v, `${at}[${i}]`));
  if (value && typeof value === "object")
    return Object.entries(value)
      .filter(([k]) => !k.startsWith("$"))
      .flatMap(([k, v]) => placeholders(v, at ? `${at}.${k}` : k));
  return [];
}

/** How the code side of a platform is read ("codeCheck"; the readers are in lib/code/index.mjs). */
export const CODE_CHECK_KINDS = ["typescript", "swift-source"];
/** Kinds that were removed, and what to write instead. */
const REMOVED_CODE_CHECKS = {
  "swift-symbolgraph": {
    message: '"swift-source" にしてください（Swift のソースをビルドせずに直接読むので、symbol graph は要りません）',
    fix: 'platforms.json の codeCheck を "swift-source" にする（"symbolGraph" の項目は使わないので消してよい）',
  },
};
/** A mistake in platforms.json: the commands stop with 2 (a setup error), doctor shows `fix`. */
const configError = (message, fix) => Object.assign(new Error(message), { exitCode: 2, fix });

export function loadConfig(env = process.env) {
  const file = configPath(env);
  if (!fs.existsSync(file)) {
    throw new Error(
      `${file} がありません。作業フォルダを作り、ひな形をコピーして導入先の値（Figma のファイルキー・リポジトリ）を書いてください: ${setupHint(env)}（${readme("10（初回セットアップ）")}）。`,
    );
  }
  const config = JSON.parse(fs.readFileSync(file, "utf8"));
  const left = placeholders(config);
  if (left.length) throw new Error(`${file} に、ひな形の値（<…>）が残っています:\n- ${left.join("\n- ")}`);
  if (!config.fileKey || !Array.isArray(config.platforms) || !config.platforms.length) {
    throw new Error(`${file} に fileKey と platforms（1 つ以上）を書いてください（${readme("4.1")}）。`);
  }
  for (const p of config.platforms) {
    for (const k of ["id", "name", "repo", "codeCheck"]) if (!p[k]) throw new Error(`${file}: platforms の ${p.id ?? "(id なし)"} に ${k} がありません。`);
    const removed = REMOVED_CODE_CHECKS[p.codeCheck];
    if (removed) throw configError(`${file}: platforms の ${p.id} の codeCheck "${p.codeCheck}" は使えなくなりました。${removed.message}（${readme("4.1")}）。`, removed.fix);
    if (!CODE_CHECK_KINDS.includes(p.codeCheck))
      throw configError(`${file}: platforms の ${p.id} の codeCheck "${p.codeCheck}" を読めません。${CODE_CHECK_KINDS.map((k) => `"${k}"`).join(" か ")} にしてください（${readme("4.1")}）。`, `codeCheck を ${CODE_CHECK_KINDS.map((k) => `"${k}"`).join(" か ")} にする（${readme("4.1")}）`);
  }
  return config;
}

/** Has the platform a local folder written in platforms.json ("dir")? checkout-platforms.mjs and run do not fetch these. */
export const hasDir = (p) => typeof p.dir === "string";

/**
 * Where each platform's repository is read from, in this order:
 *   1. `--repo <id>=<dir>` on the command line (relative to the current directory)
 *   2. `"dir"` in platforms.json (absolute, or relative to the work folder; e.g. a clone you already have)
 *   3. `$DS_SYNC_HOME/.platforms/<id>` (where run and checkout-platforms.mjs fetch it)
 */
export function platformDirs(config, { args = [], env = process.env } = {}) {
  const home = homeDir(env);
  const given = {};
  args.forEach((a, i) => {
    if (a !== "--repo") return;
    const [id, ...rest] = String(args[i + 1] ?? "").split("=");
    if (!id || !rest.length) throw new Error(`--repo は <id>=<dir> の形で渡す: ${args[i + 1]}`);
    given[id] = path.resolve(expandHome(rest.join("="), env));
  });
  const dirs = {};
  for (const p of config.platforms) {
    if (given[p.id]) dirs[p.id] = given[p.id];
    else if (hasDir(p)) dirs[p.id] = path.resolve(home, expandHome(p.dir, env));
    else dirs[p.id] = path.join(platformsDirOf(env), p.id);
  }
  for (const [id, dir] of Object.entries(given)) dirs[id] ??= dir;
  return dirs;
}

/**
 * The Notion data source to write to: NOTION_DATA_SOURCE_ID, else "notion": { "dataSourceId" } in
 * platforms.json (written by `ds-sync.mjs notion-setup`; an ID, not a secret). null when neither.
 */
export function notionDataSourceId(config, env = process.env) {
  return env.NOTION_DATA_SOURCE_ID || config?.notion?.dataSourceId || null;
}
