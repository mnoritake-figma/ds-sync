// platforms.json (the setup of one installation) and where it is read from.
//   sync/platforms.json, or the file named by DS_SYNC_CONFIG (tests, trying another setup locally).
// It is read when a command runs, not when a module is imported, so the tests can import the
// commands without a platforms.json in the checkout.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const syncDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const configPath = (env = process.env) => path.resolve(env.DS_SYNC_CONFIG || path.join(syncDir, "platforms.json"));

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

export function loadConfig(env = process.env) {
  const file = configPath(env);
  if (!fs.existsSync(file)) {
    throw new Error(
      `${file} がありません。sync/platforms.example.json を sync/platforms.json にコピーし、導入先の値（Figma のファイルキー・リポジトリ）を書いてください（README の「初回セットアップ」）。`,
    );
  }
  const config = JSON.parse(fs.readFileSync(file, "utf8"));
  const left = placeholders(config);
  if (left.length) throw new Error(`${file} に、ひな形の値（<…>）が残っています:\n- ${left.join("\n- ")}`);
  if (!config.fileKey || !Array.isArray(config.platforms) || !config.platforms.length) {
    throw new Error(`${file} に fileKey と platforms（1 つ以上）を書いてください（README の 4.1）。`);
  }
  for (const p of config.platforms) {
    for (const k of ["id", "name", "repo", "codeCheck"]) if (!p[k]) throw new Error(`${file}: platforms の ${p.id ?? "(id なし)"} に ${k} がありません。`);
  }
  return config;
}

/**
 * Is the platform's repository the checkout holding sync/ (or a folder in it)? `"dir"` in
 * platforms.json, or, in GitHub Actions, the platform whose `repo` is the running repository.
 * checkout-platforms.mjs does not fetch these.
 */
export function inHub(p, env = process.env) {
  const self = (env.GITHUB_REPOSITORY ?? "").toLowerCase();
  return typeof p.dir === "string" || (!!self && p.repo?.toLowerCase() === self);
}

/**
 * Where each platform's repository is read from, in this order:
 *   1. `--repo <id>=<dir>` on the command line (relative to the current directory)
 *   2. `"dir"` in platforms.json (relative to the hub's root, e.g. "." when the templates are in the hub itself)
 *   3. the hub's root, when the platform's `repo` is the running repository (GitHub Actions)
 *   4. `.platforms/<id>` under the hub's root (where checkout-platforms.mjs puts it)
 * `hubRoot` is the directory holding sync/.
 */
export function platformDirs(config, { args = [], hubRoot, env = process.env } = {}) {
  const given = {};
  args.forEach((a, i) => {
    if (a !== "--repo") return;
    const [id, ...rest] = String(args[i + 1] ?? "").split("=");
    if (!id || !rest.length) throw new Error(`--repo は <id>=<dir> の形で渡す: ${args[i + 1]}`);
    given[id] = path.resolve(rest.join("="));
  });
  const dirs = {};
  for (const p of config.platforms) {
    if (given[p.id]) dirs[p.id] = given[p.id];
    else if (typeof p.dir === "string") dirs[p.id] = path.resolve(hubRoot, p.dir);
    else if (inHub(p, env)) dirs[p.id] = path.resolve(hubRoot);
    else dirs[p.id] = path.resolve(hubRoot, ".platforms", p.id);
  }
  for (const [id, dir] of Object.entries(given)) dirs[id] ??= dir;
  return dirs;
}
