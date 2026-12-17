// Fetching the platforms' repositories (main, shallow) into $DS_SYNC_HOME/.platforms/<id>, and reading
// the commit a repository is at. Used by scripts/checkout-platforms.mjs and by `ds-sync.mjs run`.
// Only Node built-ins and git: `doctor` uses this before the dependencies are installed.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { hasDir } from "./config.mjs";

/** The oldest git that reads settings from the environment (GIT_CONFIG_COUNT / GIT_CONFIG_KEY_n / GIT_CONFIG_VALUE_n). */
export const MIN_GIT = [2, 31];
/** "git version 2.43.0 (Apple Git-146)" → [2, 43], or null. */
export function parseGitVersion(text) {
  const m = String(text ?? "").match(/(\d+)\.(\d+)/);
  return m ? [Number(m[1]), Number(m[2])] : null;
}
export const gitIsRecentEnough = (v) => !!v && (v[0] > MIN_GIT[0] || (v[0] === MIN_GIT[0] && v[1] >= MIN_GIT[1]));

/** The token git uses for github.com (CHECKOUT_TOKEN, else GITHUB_TOKEN), or "". */
const checkoutToken = (env) => env.CHECKOUT_TOKEN || env.GITHUB_TOKEN || "";

/**
 * The values that must never be printed: the token, and the forms it takes on the way to git
 * (base64 of "x-access-token:<token>", which is the header, and base64 of the token alone).
 */
export function secretForms(env = process.env) {
  const token = checkoutToken(env);
  if (!token) return [];
  const b64 = (s) => Buffer.from(s).toString("base64");
  const forms = [b64(`x-access-token:${token}`), b64(token)];
  return [...new Set([...forms, ...forms.map((f) => f.replace(/=+$/, "")), token])].filter((s) => s.length >= 4);
}

/** `text` with every secret form replaced (longest first, so the header goes before the token inside it). */
export function redact(text, secrets) {
  let out = String(text ?? "");
  for (const s of [...secrets].sort((a, b) => b.length - a.length)) out = out.replaceAll(s, "***");
  return out;
}

/**
 * The environment git runs with: the caller's, then GIT_TERMINAL_PROMPT=0 (never wait for a
 * password) and, with a token, the header for https://github.com/ as a setting given through the
 * environment (GIT_CONFIG_COUNT, git 2.31 or later). The header is never an argument (an argument is
 * visible to `ps` and ends up in the message of a failed command). Settings the caller already gives
 * through GIT_CONFIG_COUNT are kept: the header is added after them.
 */
export function gitEnv(env = process.env, extra = {}) {
  const merged = { ...env, ...extra, GIT_TERMINAL_PROMPT: "0" };
  const token = checkoutToken(env);
  if (!token) return merged;
  const n = Math.max(0, Number.parseInt(merged.GIT_CONFIG_COUNT ?? "0", 10) || 0);
  merged[`GIT_CONFIG_KEY_${n}`] = "http.https://github.com/.extraheader";
  merged[`GIT_CONFIG_VALUE_${n}`] = `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`;
  merged.GIT_CONFIG_COUNT = String(n + 1);
  return merged;
}

/** The git subcommand of an argument list (after -C <dir> / -c <setting> and other options). */
function subcommandOf(args) {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "-C" || args[i] === "-c") i++;
    else if (!String(args[i]).startsWith("-")) return String(args[i]);
  }
  return "?";
}

/** The remote of an argument list (a URL), without any user name or password in it. */
function remoteOf(args) {
  const url = args.find((a) => /^[a-z][\w+.-]*:\/\//i.test(String(a)));
  return url ? String(url).replace(/\/\/[^/@]*@/, "//") : null;
}

/**
 * An error of a git command, rewritten so it holds neither the command line nor the environment:
 * the subcommand, the remote (URL), the exit code and git's stderr (with the token's forms hidden).
 * execFileSync's own error has the whole command line in its message and stack.
 */
export function gitError(e, args, secrets = []) {
  const sub = subcommandOf(args);
  const url = remoteOf(args);
  const stderr = redact(String(e?.stderr ?? "").trim(), secrets).slice(0, 2000);
  const code = e?.code === "ENOENT" ? null : (e?.status ?? e?.signal ?? e?.code ?? "?");
  const message =
    e?.code === "ENOENT"
      ? "git が見つからない（git を入れ、PATH を確かめる）"
      : `git ${sub} が失敗した（${url ? `${url}、` : ""}終了コード ${code}）${stderr ? `: ${stderr}` : ""}`;
  const err = new Error(message);
  err.name = "GitError";
  Object.assign(err, { git: sub, remote: url, status: e?.status ?? null, stderr });
  return err;
}

/**
 * git with the token for private repositories (CHECKOUT_TOKEN or GITHUB_TOKEN), if any: the token
 * goes to git through the environment (gitEnv), and a failure is thrown as gitError (no command
 * line, no environment, no token). Every git that may use the token goes through this: checkout,
 * run, doctor (ls-remote) and scripts/checkout-platforms.mjs.
 */
export function gitRunner(env = process.env) {
  const secrets = secretForms(env);
  return (a, { env: extra, ...opts } = {}) => {
    try {
      return execFileSync("git", a, { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", ...opts, env: gitEnv(env, extra) });
    } catch (e) {
      throw gitError(e, a, secrets);
    }
  };
}

export const repoUrl = (p) => `https://github.com/${p.repo}.git`;

/** The platforms checkout fetches: those without a local "dir", with a valid id and repo. */
export function fetchable(config, { onlyKind } = {}) {
  return config.platforms.filter((p) => {
    if (!p.repo || hasDir(p)) return false; // dir を書いたものは手元にある
    if (onlyKind && p.codeCheck !== onlyKind) return false;
    if (!/^[\w.-]+\/[\w.-]+$/.test(p.repo) || !/^[\w.-]+$/.test(p.id)) throw Object.assign(new Error(`platforms.json の repo か id の形が違う: ${p.id} ${p.repo}`), { exitCode: 2 });
    return true;
  });
}

/** Commit of main on the remote (git ls-remote), or null when it cannot be read. */
export function remoteHead(p, { git = gitRunner(), ref = "main" } = {}) {
  try {
    const line = git(["ls-remote", repoUrl(p), `refs/heads/${ref}`]).trim();
    return line ? line.split(/\s+/)[0] : null;
  } catch {
    return null;
  }
}

/**
 * Commit a local checkout is at, for "has anything changed since the last run": the last commit
 * that touched the folder. null when the folder is not in a git repository.
 */
export function localHead(dir, { git = gitRunner() } = {}) {
  try {
    return git(["-C", dir, "log", "-1", "--format=%H", "--", "."]).trim() || null;
  } catch {
    return null;
  }
}

/**
 * Whether a fetched copy (outDir/<id>) must be fetched again before a check: it is missing, the
 * remote's main could not be read (null: the copy may be old), it is at another commit than the
 * remote's main, or someone changed files in it (git status is not clean, or not a git checkout).
 * Returns the reason (a short sentence), or null when the copy can be used as it is.
 */
export function needsFetch(dir, remote, { git = gitRunner() } = {}) {
  if (!fs.existsSync(dir)) return "手元に無い";
  if (!remote) return "GitHub の main の commit を読めない";
  const local = localHead(dir, { git });
  if (local !== remote) return local ? `commit が違う（手元 ${local.slice(0, 7)}）` : "手元の commit を読めない";
  try {
    if (git(["-C", dir, "status", "--porcelain", "--untracked-files=no"]).trim()) return "手元の中身が変えられている（git status）";
  } catch {
    return "手元の中身を確かめられない（git status）";
  }
  return null;
}

/** Remove outDir/<id>.tmp-*(a clone that was cut off before it replaced the old copy). */
export function removeLeftovers(outDir, ids) {
  if (!fs.existsSync(outDir)) return [];
  const removed = fs.readdirSync(outDir).filter((n) => ids.some((id) => n.startsWith(`${id}.tmp-`)));
  for (const n of removed) fs.rmSync(path.join(outDir, n), { recursive: true, force: true });
  return removed;
}

/**
 * Clone each platform (fresh, shallow) into outDir/<id>. `pairBranch`: a branch of that name if the
 * repository has one (for trying a change across repositories), else main. `install`: npm ci when
 * the repository has a package-lock.json (the TypeScript reader needs its types).
 * Before anything is fetched, the temporary folders an interrupted run left (outDir/<id>.tmp-*)
 * are removed.
 * Returns [{ id, name, repo, dir, ref }].
 */
export function checkoutPlatforms(platforms, { outDir, install = false, pairBranch = "", git = gitRunner(), log = () => {} } = {}) {
  const out = [];
  for (const n of removeLeftovers(outDir, platforms.map((p) => p.id))) log(`前回の取得の一時フォルダを消した: ${path.join(outDir, n)}`);
  for (const p of platforms) {
    const url = repoUrl(p);
    let ref = "main";
    if (pairBranch && /^[\w./-]+$/.test(pairBranch)) {
      try {
        if (git(["ls-remote", "--heads", url, pairBranch]).trim()) ref = pairBranch;
      } catch {
        /* 読めなければ main */
      }
    }
    const dir = path.join(outDir, p.id);
    fs.mkdirSync(outDir, { recursive: true });
    log(`取ってくる: ${p.repo}（${ref}）→ ${dir}`);
    // Clone next to the old copy first, so a failed clone keeps the previous checkout.
    const tmp = `${dir}.tmp-${process.pid}`;
    fs.rmSync(tmp, { recursive: true, force: true });
    try {
      git(["clone", "--quiet", "--depth", "1", "--branch", ref, url, tmp]);
    } catch (e) {
      fs.rmSync(tmp, { recursive: true, force: true });
      throw e;
    }
    fs.rmSync(dir, { recursive: true, force: true });
    fs.renameSync(tmp, dir);
    if (install && fs.existsSync(path.join(dir, "package-lock.json"))) {
      execFileSync("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: dir, stdio: ["ignore", "ignore", "inherit"] });
    }
    out.push({ id: p.id, name: p.name ?? p.id, repo: p.repo, dir, ref });
  }
  return out;
}
