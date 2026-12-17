// Fetching the platforms' repositories (main, shallow) into $DS_SYNC_HOME/.platforms/<id>, and reading
// the commit a repository is at. Used by scripts/checkout-platforms.mjs and by `ds-sync.mjs run`.
// Only Node built-ins and git: `doctor` uses this before the dependencies are installed.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { hasDir } from "./config.mjs";

/** git with the token for private repositories (CHECKOUT_TOKEN or GITHUB_TOKEN), if any. */
export function gitRunner(env = process.env) {
  const token = env.CHECKOUT_TOKEN || env.GITHUB_TOKEN || "";
  const auth = token ? ["-c", `http.extraheader=AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`] : [];
  return (a, opts = {}) => execFileSync("git", [...auth, ...a], { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", env: { ...env, GIT_TERMINAL_PROMPT: "0" }, ...opts });
}

export const repoUrl = (p) => `https://github.com/${p.repo}.git`;

/** The platforms checkout fetches: those without a local "dir", with a valid id and repo. */
export function fetchable(config, { onlyKind } = {}) {
  return config.platforms.filter((p) => {
    if (!p.repo || hasDir(p)) return false; // dir を書いたものは手元にある
    if (onlyKind && p.codeCheck !== onlyKind) return false;
    if (!/^[\w.-]+\/[\w.-]+$/.test(p.repo) || !/^[\w.-]+$/.test(p.id)) throw new Error(`platforms.json の repo か id の形が違う: ${p.id} ${p.repo}`);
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
