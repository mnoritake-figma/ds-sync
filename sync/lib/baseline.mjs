// The baseline a change is compared with (pr-check): the report and the snapshot as they are in a
// commit of the hub's repository (git show), or nothing (the caller then uses the working tree).
import { execFileSync } from "node:child_process";

/**
 * The baseline a pull request is compared with: the report and the snapshot as they are in the
 * base branch's commit, never in the PR's own tree (a PR could otherwise loosen its own gate by
 * editing sync/state/report.json or the snapshot).
 *   --baseline-ref <ref> / DS_SYNC_BASELINE_REF   e.g. origin/main
 *   --baseline-repo <dir> / DS_SYNC_BASELINE_REPO the git checkout holding sync/ (default: this one)
 * In GitHub Actions without a ref: origin/<GITHUB_BASE_REF> when the PR is in this repository,
 * origin/main of this checkout when it was checked out next to another repository's PR (a platform's gate).
 * A remote branch that is not fetched yet (shallow checkout) is fetched once, read-only.
 * Outside GitHub Actions without a ref, the working tree is used (with a warning).
 */
const git = (repo, ...a) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
const toplevel = (dir) => {
  try {
    return git(dir, "rev-parse", "--show-toplevel").trim();
  } catch {
    return null;
  }
};

export function baselineRef({ repo, dir, env = process.env }) {
  if (env.DS_SYNC_BASELINE_REF) return env.DS_SYNC_BASELINE_REF;
  if (!env.GITHUB_ACTIONS) return null;
  const samePr = toplevel(repo) && toplevel(repo) === toplevel(dir);
  if (samePr && env.GITHUB_BASE_REF) return `origin/${env.GITHUB_BASE_REF}`;
  if (!samePr) return "origin/main";
  return null;
}

export function readBaseline({ ref, repo, platform, syncPath = "sync" }) {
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
      text = git(repo, "show", `${ref}:${syncPath}/${rel}`);
    } catch {
      throw new Error(
        `基準の ${syncPath}/${rel} が ${ref}（${repo}）にありません。一度 snapshot と check まで照合し、sync/state をその ref に commit してから使うか、--baseline-ref を付けずに作業ツリーの sync/state を基準にしてください（README の「初回の照合」）。`,
      );
    }
    return JSON.parse(text);
  };
  return { report: show("state/report.json")?.platforms?.[platform], snapshot: show("state/figma-snapshot.json") };
}
