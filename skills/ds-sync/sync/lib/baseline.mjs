// The baseline a change is compared with (pr-check), when it is read from git: the report and the
// snapshot as they are in a commit of a repository where someone keeps the state under git. The
// default needs none of this: pr-check compares with the state in the work folder.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { readme } from "./config.mjs";

/**
 * Optional, for those who keep the state in git:
 *   --baseline-ref <ref> / DS_SYNC_BASELINE_REF    e.g. origin/main
 *   --baseline-repo <dir> / DS_SYNC_BASELINE_REPO  the git repository holding the state (default: the work folder)
 *   --baseline-path <path> / DS_SYNC_BASELINE_PATH the state folder inside that repository (default: where
 *                                                  the state folder is, when it is in that repository; else "state")
 * Reading it from a commit means a change cannot loosen its own gate by editing the report in its tree.
 * A remote branch that is not fetched yet (shallow checkout) is fetched once, read-only.
 */
const git = (repo, ...a) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
const toplevel = (dir) => {
  try {
    return git(dir, "rev-parse", "--show-toplevel").trim();
  } catch {
    return null;
  }
};

export function baselineRef({ env = process.env } = {}) {
  return env.DS_SYNC_BASELINE_REF || null;
}

/** The state folder's path inside the repository: given, else where stateDir is in it, else "state". */
export function baselinePath({ repo, stateDir, given }) {
  if (given) return given.replace(/^\/+|\/+$/g, "");
  const top = toplevel(repo);
  if (top && stateDir) {
    // Compare real paths: a folder reached through a symbolic link (e.g. /var → /private/var on
    // macOS) would otherwise look like it is outside the repository.
    const real = (p) => {
      try {
        return fs.realpathSync(p);
      } catch {
        return path.resolve(p);
      }
    };
    const rel = path.relative(real(top), real(stateDir));
    if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) return rel.split(path.sep).join("/");
  }
  return "state";
}

export function readBaseline({ ref, repo, platform, statePath = "state" }) {
  try {
    git(repo, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`);
  } catch {
    const m = /^origin\/(.+)$/.exec(ref);
    if (!m) throw new Error(`基準のコミット ${ref} が ${repo} に無い`);
    git(repo, "fetch", "--no-tags", "--depth=1", "origin", `+refs/heads/${m[1]}:refs/remotes/origin/${m[1]}`);
  }
  const show = (rel) => {
    let text;
    try {
      text = git(repo, "show", `${ref}:${statePath}/${rel}`);
    } catch {
      throw new Error(
        `基準の ${statePath}/${rel} が ${ref}（${repo}）にありません。state を置いたリポジトリでの場所が違うなら --baseline-path で渡すか、--baseline-ref を付けずに作業フォルダの state を基準にしてください（${readme("9.1")}）。`,
      );
    }
    return JSON.parse(text);
  };
  return { report: show("report.json")?.platforms?.[platform], snapshot: show("figma-snapshot.json") };
}
