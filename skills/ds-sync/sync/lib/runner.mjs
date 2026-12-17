// `ds-sync.mjs run`: one command that does a whole check, for an agent's skill or a scheduler.
//   1. what changed since the last run: Figma's publish times (poll) and the commit of each
//      platform's repository (state/run-index.json); nothing changed (and no --full) → stop
//   2. fetch the platforms that are not given with --repo or "dir" ($DS_SYNC_HOME/.platforms/<id>),
//      only those whose copy is missing, not at the remote's main, or changed by hand (needsFetch)
//   3. snapshot → check → (notion)
//   4. a summary, on stdout only: why it checked, counts, drift that is new since the last report,
//      drift that went away, whether Notion was written, which snapshot was used
// The state (snapshot, report, publish-index, run-index) stays in the work folder; a run that finds
// nothing changed writes no file at all. It does not commit or push anything.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { describeIssues, regressions, STATUS } from "./check.mjs";
import { checkoutPlatforms, fetchable, gitRunner, localHead, needsFetch, remoteHead } from "./checkout.mjs";
import * as cmd from "./commands.mjs";
import { homeDir, NOTION_MISSING, notionDataSourceId, platformDirs, platformsDirOf } from "./config.mjs";
import { fetchPublished, publishIndex } from "./figma.mjs";

/**
 * Whether to check. `hasState`: the previous snapshot and report exist. A repository whose commit
 * cannot be read (null) counts as changed.
 */
export function decide({ full = false, hasState, prevPublish, nextPublish, prevHeads, heads }) {
  const figma = [...new Set([...Object.keys(nextPublish ?? {}), ...Object.keys(prevPublish ?? {})])].filter((id) => prevPublish?.[id] !== nextPublish?.[id]).sort();
  const repos = Object.keys(heads).filter((id) => heads[id] === null || prevHeads?.[id] !== heads[id]).sort();
  if (full) return { go: true, reason: "--full（変化に関わらず照合する）", figma, repos };
  if (!hasState || !prevPublish || !prevHeads) return { go: true, reason: "初回（前回の記録が無い）", figma, repos, first: true };
  if (figma.length || repos.length) return { go: true, reason: [figma.length ? `Figma の公開 ${figma.length} 件` : "", repos.length ? repos.map((id) => (id === "$config" ? "platforms.json" : `リポジトリ ${id}`)).join("・") : ""].filter(Boolean).join("、") + " に変化", figma, repos };
  return { go: false, reason: "前回から変化なし（Figma の公開も、各リポジトリの commit も同じ）", figma, repos };
}

/** fetchedAt of the saved snapshot, without failing on an unreadable file (for the "nothing changed" summary). */
function readSnapshotAt() {
  try {
    return cmd.readJson(cmd.snapshotPath)?.fetchedAt ?? null;
  } catch {
    return null;
  }
}

const configHash = (config) => crypto.createHash("sha1").update(JSON.stringify(config)).digest("hex").slice(0, 12);
const kindProp = (i) => `${i.kind}${i.prop ? `:${i.prop}` : ""}`;

/** New and resolved drift of one platform between two reports (resolved: in the previous one, gone now). */
export function compareReports(previous, current) {
  const added = regressions(previous, current);
  const resolved = previous
    ? regressions(current, previous)
        .map((x) => ({ ...x, issues: x.issues.filter((i) => i.kind !== "template_removed") }))
        .filter((x) => x.issues.length)
    : [];
  return { added, resolved };
}

/** How long a lock counts as held, from its start (DS_SYNC_LOCK_MAX_HOURS, default 6): after that it is stale even if its pid is alive (pids are reused). */
export const DEFAULT_LOCK_MAX_HOURS = 6;
const lockMaxMs = (env) => {
  const h = Number(env.DS_SYNC_LOCK_MAX_HOURS ?? process.env.DS_SYNC_LOCK_MAX_HOURS);
  return (Number.isFinite(h) && h > 0 ? h : DEFAULT_LOCK_MAX_HOURS) * 3600 * 1000;
};
/** The lock's text → { pid, startedAt (ms) }. An older lock holds only the pid: its start is the file's time. */
function parseLock(text, mtimeMs) {
  try {
    const j = JSON.parse(text);
    if (j && typeof j === "object") return { pid: Number(j.pid), startedAt: Date.parse(j.startedAt) || mtimeMs };
  } catch {
    /* the older form: the pid alone */
  }
  return { pid: Number(String(text).trim()), startedAt: mtimeMs };
}
const alive = (pid) => {
  if (!(pid > 0)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
};

/**
 * Take the lock: { ok: true, text } or { ok: false, message }. A lock whose process is gone, or that
 * was started longer ago than DS_SYNC_LOCK_MAX_HOURS, is stale and taken over. When another run
 * removes or takes over the same lock at the same moment (ENOENT / EEXIST), it tries again; when it
 * still cannot, it does not go on (the caller stops with 2, never 1).
 */
export function acquireLock(lock, { env = process.env, now = Date.now } = {}) {
  const text = JSON.stringify({ pid: process.pid, startedAt: new Date(now()).toISOString() });
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      fs.writeFileSync(lock, text, { flag: "wx" });
      return { ok: true, text };
    } catch (e) {
      if (e.code !== "EEXIST") return { ok: false, message: `ロック ${lock} を作れません（${e.code ?? e.message}）。作業フォルダを書けるかを確かめてください。` };
    }
    let held;
    let raw;
    try {
      raw = fs.readFileSync(lock, "utf8");
      held = parseLock(raw, fs.statSync(lock).mtimeMs);
    } catch (e) {
      if (e.code === "ENOENT") continue; // the other run finished just now: try again
      return { ok: false, message: `ロック ${lock} を読めません（${e.code ?? e.message}）。` };
    }
    const age = now() - held.startedAt;
    if (alive(held.pid) && age < lockMaxMs(env)) {
      return { ok: false, message: `別の run（pid ${held.pid}、${new Date(held.startedAt).toISOString()} に開始）が動いています。終わってから動かしてください（${lock}）。` };
    }
    // Stale: move it aside first, so that of two runs taking it over at once only one removes it.
    const aside = `${lock}.stale-${process.pid}-${attempt}`;
    try {
      fs.renameSync(lock, aside);
    } catch (e) {
      if (e.code === "ENOENT") continue; // someone else took it over: look again
      return { ok: false, message: `古いロック ${lock} を片付けられません（${e.code ?? e.message}）。` };
    }
    const moved = fs.readFileSync(aside, "utf8");
    fs.rmSync(aside, { force: true });
    if (moved !== raw) {
      // Not the lock judged stale: another run took it over in between. Put it back and stop.
      try {
        fs.writeFileSync(lock, moved, { flag: "wx" });
      } catch {
        /* a third run has it: it stays */
      }
      return { ok: false, message: `別の run が同時に古いロックを引き継ぎました。終わってから動かしてください（${lock}）。` };
    }
    console.error(`古いロックを引き継ぎます（pid ${held.pid}、${new Date(held.startedAt).toISOString()} に開始。${alive(held.pid) ? `${Math.round(age / 3600000)} 時間を過ぎた` : "そのプロセスは無い"}）。`);
  }
  return { ok: false, message: `ロック ${lock} を取れませんでした（ほかの run と取り合いになった）。もう一度動かしてください。` };
}

/**
 * The whole run. Returns the exit code (0: checked or nothing to do; 1: --fail-on-new-drift and new
 * drift, or a failure while running; 2: another run holds the lock). `git` and the global fetch can be
 * replaced (tests).
 * One run at a time per work folder: the lock is $DS_SYNC_HOME/.run.lock (next to .platforms/, which
 * two runs would share even with different DS_SYNC_STATE_DIR). It holds the pid and the start time.
 */
export async function runCommand(options = {}) {
  const env = options.env ?? process.env;
  const home = homeDir(env);
  const lock = path.join(home, ".run.lock");
  try {
    fs.mkdirSync(home, { recursive: true });
  } catch (e) {
    console.error(`作業フォルダ ${home} を作れません（${e.code ?? e.message}）。`);
    return 2;
  }
  const taken = acquireLock(lock, { env });
  if (!taken.ok) {
    console.error(taken.message);
    return 2;
  }
  try {
    return await runUnlocked(options);
  } finally {
    // Remove it only if it is still this run's (not one a later run took over as stale).
    try {
      if (fs.readFileSync(lock, "utf8") === taken.text) fs.rmSync(lock, { force: true });
    } catch {
      /* already gone */
    }
  }
}

async function runUnlocked({ config, args = [], env = process.env, git = gitRunner(env), stateDir } = {}) {
  cmd.init({ config, args, stateDir });
  const flag = (n) => args.includes(`--${n}`);
  const ranAt = new Date().toISOString();

  // 1. what changed
  const prevPublish = cmd.readJson(cmd.publishIndexPath);
  const prevRun = cmd.readJson(cmd.runIndexPath);
  const previousReport = cmd.readJson(cmd.reportPath);
  const hasState = !!previousReport && fs.existsSync(cmd.snapshotPath);
  const published = await fetchPublished({ fileKey: config.fileKey, token: env.FIGMA_TOKEN, skipPages: config.skipPages });
  const nextPublish = publishIndex(published);
  const given = new Set(args.flatMap((a, i) => (a === "--repo" ? [String(args[i + 1]).split("=")[0]] : [])));
  const toFetch = fetchable(config).filter((p) => !given.has(p.id));
  const fetchIds = new Set(toFetch.map((p) => p.id));
  const dirs = platformDirs(config, { args, env });
  const heads = Object.fromEntries(config.platforms.map((p) => [p.id, fetchIds.has(p.id) ? remoteHead(p, { git }) : localHead(dirs[p.id], { git })]));
  heads.$config = configHash(config); // platforms.json changed → check again
  const decision = decide({ full: flag("full"), hasState, prevPublish, nextPublish, prevHeads: prevRun?.heads, heads });

  if (!decision.go) {
    // Nothing is written: the state of the last check stays as it is.
    cmd.summary(
      [
        "### ds-sync run",
        `- 照合しなかった: ${decision.reason}（--full で必ず照合する）`,
        `- 前回の照合: ${previousReport?.checkedAt ?? "なし"}`,
        `- Figma のスナップショット: ${readSnapshotAt() ?? "（なし）"}`,
      ].join("\n"),
    );
    return 0;
  }

  // 2. fetch again only the copies that are not at the remote's main (or missing, or changed by hand);
  //    the others, with their node_modules, are used as they are. Every platform is checked.
  const outDir = platformsDirOf(env);
  const refetch = toFetch.map((p) => ({ p, why: needsFetch(path.join(outDir, p.id), heads[p.id], { git }) }));
  const fetched = checkoutPlatforms(
    refetch.filter((x) => x.why).map((x) => x.p),
    { outDir, install: true, git, log: (l) => console.error(l) },
  );
  for (const f of fetched) heads[f.id] = localHead(f.dir, { git }) ?? heads[f.id];
  const why = Object.fromEntries(refetch.map((x) => [x.p.id, x.why]));
  const short = (c) => (c ? String(c).slice(0, 7) : "commit なし");
  const sources = config.platforms.map((p) => {
    const name = p.name ?? p.id;
    if (!fetchIds.has(p.id)) return `  - ${name}: 手元の ${dirs[p.id]} を使った（${short(heads[p.id])}）`;
    return why[p.id] ? `  - ${name}: 取り直した（${short(heads[p.id])}。${why[p.id]}）` : `  - ${name}: 前回の取得分を使った（${short(heads[p.id])}）`;
  });

  // 3. snapshot → check → notion
  const { snapshot } = await cmd.snapshotCommand();
  const report = cmd.checkCommand();
  let notion;
  if (flag("no-notion")) notion = { written: false, reason: "--no-notion" };
  else if (!env.NOTION_TOKEN || !notionDataSourceId(config, env)) notion = { written: false, reason: NOTION_MISSING };
  else {
    const { syncNotion } = await import("./notion.mjs");
    notion = { written: true, ...(await syncNotion({ config, report, snapshot, dataSourceId: notionDataSourceId(config, env) })) };
  }

  // 4. summary
  const counts = [];
  const added = [];
  const resolved = [];
  for (const [id, r] of Object.entries(report.platforms)) {
    const name = config.platforms.find((p) => p.id === id)?.name ?? id;
    counts.push(`  - ${name}: ${Object.entries(STATUS).map(([k, label]) => `${label} ${r.counts[k] ?? 0}`).join(" / ")}`);
    const diff = compareReports(previousReport?.platforms?.[id], r);
    for (const x of diff.added) added.push({ platformName: name, id: x.id, name: x.name, issues: x.issues.map(kindProp), lines: describeIssues(x.issues) });
    for (const x of diff.resolved) resolved.push({ platformName: name, id: x.id, name: x.name, issues: x.issues.map(kindProp) });
  }
  const names = Object.fromEntries(published.map((p) => [p.id, p.name]));
  const repos = decision.repos.filter((id) => id !== "$config");
  const lines = [
    "### ds-sync run",
    `- 照合した理由: ${decision.reason}`,
    ...(decision.figma.length && !decision.first ? [`- 公開に変化があった部品: ${decision.figma.slice(0, 20).map((id) => `${names[id] ?? snapshot?.components?.[id]?.name ?? id} (${id})`).join("、")}${decision.figma.length > 20 ? ` ほか ${decision.figma.length - 20} 件` : ""}`] : []),
    ...(repos.length && !decision.first ? [`- commit が変わったリポジトリ: ${repos.join("、")}`] : []),
    `- 照合の日時: ${report.checkedAt}`,
    `- Figma のスナップショット: ${snapshot?.fetchedAt ?? "（取得日時なし）"}（${snapshot?.source ?? "?"}）`,
    `- 前回の照合: ${previousReport?.checkedAt ?? "なし（初回。今あるずれをすべて「増えた」として数える）"}`,
    "- リポジトリ:",
    ...sources,
    "- 件数:",
    ...counts,
    `- Notion: ${notion.written ? `更新した（追加 ${notion.created} / 更新 ${notion.updated} / 変化なし ${notion.skipped} / 片付け ${notion.removed}）` : `書かなかった（${notion.reason}）`}`,
    "",
    `#### 前回から増えたずれ（${added.length} 件）`,
    ...(added.length ? added.flatMap((x) => [`- ${x.platformName}: ${x.name} (${x.id}): ${x.issues.join("、")}`, ...x.lines.map((l) => `  - ${l}`)]) : ["なし"]),
    "",
    `#### 前回から解消したずれ（${resolved.length} 件）`,
    ...(resolved.length ? resolved.map((x) => `- ${x.platformName}: ${x.name} (${x.id}): ${x.issues.join("、")}`) : ["なし"]),
  ];
  cmd.summary(lines.join("\n"));
  // Written last: a run that failed before here is not remembered as done.
  cmd.writeJson(cmd.publishIndexPath, nextPublish);
  cmd.writeJson(cmd.runIndexPath, { ranAt, heads });
  return flag("fail-on-new-drift") && added.length ? 1 : 0;
}
