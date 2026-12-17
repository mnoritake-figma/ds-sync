// Fetching the platforms' repositories (main, shallow) into <hub>/.platforms/<id>, and reading the
// commit a repository is at. Used by scripts/checkout-platforms.mjs and by `ds-sync.mjs run`.
// Only Node built-ins and git: `doctor` uses this before the dependencies are installed.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { inHub } from "./config.mjs";

/** git with the token for private repositories (CHECKOUT_TOKEN or GITHUB_TOKEN), if any. */
export function gitRunner(env = process.env) {
  const token = env.CHECKOUT_TOKEN || env.GITHUB_TOKEN || "";
  const auth = token ? ["-c", `http.extraheader=AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`] : [];
  return (a, opts = {}) => execFileSync("git", [...auth, ...a], { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", env: { ...env, GIT_TERMINAL_PROMPT: "0" }, ...opts });
}

export const repoUrl = (p) => `https://github.com/${p.repo}.git`;

/** The platforms checkout fetches: not in the hub (dir / the running repository), with a valid id and repo. */
export function fetchable(config, { env = process.env, onlyKind } = {}) {
  const self = (env.GITHUB_REPOSITORY ?? "").toLowerCase();
  return config.platforms.filter((p) => {
    if (!p.repo || p.repo.toLowerCase() === self || inHub(p, env)) return false; // 照合役自身は手元にある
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
 * Commit a local checkout is at, for "has anything changed since the last run". The last commit
 * that touched the folder, leaving out sync/state (the run's own output, which may be committed to
 * the same repository). null when the folder is not in a git repository.
 */
export function localHead(dir, { git = gitRunner() } = {}) {
  try {
    return git(["-C", dir, "log", "-1", "--format=%H", "--", ".", ":(top,exclude)sync/state"]).trim() || null;
  } catch {
    return null;
  }
}

/**
 * Clone each platform (fresh, shallow) into outDir/<id>. `pairBranch`: a branch of that name if the
 * repository has one (for trying a change across repositories), else main. `install`: npm ci when
 * the repository has a package-lock.json (the TypeScript reader needs its types).
 * Returns [{ id, name, repo, dir, ref }].
 */
export function checkoutPlatforms(platforms, { outDir, install = false, pairBranch = "", git = gitRunner(), log = () => {} } = {}) {
  const out = [];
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
