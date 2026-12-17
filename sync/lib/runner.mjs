// `ds-sync.mjs run`: one command that does a whole check, for an agent's skill or a scheduler.
//   1. what changed since the last run: Figma's publish times (poll) and the commit of each
//      platform's repository (state/run-index.json); nothing changed (and no --full) → stop
//   2. fetch the platforms that are not given with --repo (.platforms/<id>)
//   3. snapshot → check → (notion)
//   4. a summary (stdout and state/run-summary.json): counts, drift that is new since the last report,
//      drift that went away, whether Notion was written, which snapshot was used
// It does not commit or push: how state/ is kept is up to the installation.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { describeIssues, regressions } from "./check.mjs";
import { checkoutPlatforms, fetchable, gitRunner, localHead, remoteHead } from "./checkout.mjs";
import * as cmd from "./commands.mjs";
import { platformDirs } from "./config.mjs";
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

/**
 * The whole run. Returns the exit code (0: checked or nothing to do; 1: --fail-on-new-drift and new
 * drift). `git` and the global fetch can be replaced (tests).
 */
export async function runCommand({ config, args = [], env = process.env, git = gitRunner(env), stateDir } = {}) {
  cmd.init({ config, args, stateDir });
  const flag = (n) => args.includes(`--${n}`);
  const hubRoot = cmd.hubRoot;
  const ranAt = new Date().toISOString();

  // 1. what changed
  const prevPublish = cmd.readJson(cmd.publishIndexPath);
  const prevRun = cmd.readJson(cmd.runIndexPath);
  const previousReport = cmd.readJson(cmd.reportPath);
  const hasState = !!previousReport && fs.existsSync(cmd.snapshotPath);
  const published = await fetchPublished({ fileKey: config.fileKey, token: env.FIGMA_TOKEN, skipPages: config.skipPages });
  const nextPublish = publishIndex(published);
  const given = new Set(args.flatMap((a, i) => (a === "--repo" ? [String(args[i + 1]).split("=")[0]] : [])));
  const toFetch = fetchable(config, { env }).filter((p) => !given.has(p.id));
  const fetchIds = new Set(toFetch.map((p) => p.id));
  const dirs = platformDirs(config, { args, hubRoot, env });
  const heads = Object.fromEntries(config.platforms.map((p) => [p.id, fetchIds.has(p.id) ? remoteHead(p, { git }) : localHead(dirs[p.id], { git })]));
  heads.$config = configHash(config); // platforms.json changed → check again
  const decision = decide({ full: flag("full"), hasState, prevPublish, nextPublish, prevHeads: prevRun?.heads, heads });

  if (!decision.go) {
    cmd.summary(`### ds-sync run\n${decision.reason}。照合は飛ばしました（--full で必ず照合する）。`);
    cmd.writeJson(cmd.runSummaryPath, { ranAt, checked: false, reason: decision.reason, previousCheckedAt: previousReport?.checkedAt ?? null });
    return 0;
  }

  // 2. fetch the repositories that are not given
  const fetched = checkoutPlatforms(toFetch, { outDir: path.join(hubRoot, ".platforms"), install: true, git, log: (l) => console.error(l) });
  for (const f of fetched) heads[f.id] = localHead(f.dir, { git }) ?? heads[f.id];

  // 3. snapshot → check → notion
  const { snapshot } = await cmd.snapshotCommand();
  const report = cmd.checkCommand();
  let notion;
  if (flag("no-notion")) notion = { written: false, reason: "--no-notion" };
  else if (!env.NOTION_TOKEN || !env.NOTION_DATA_SOURCE_ID) notion = { written: false, reason: "NOTION_TOKEN か NOTION_DATA_SOURCE_ID が無い" };
  else {
    const { syncNotion } = await import("./notion.mjs");
    notion = { written: true, ...(await syncNotion({ config, report, snapshot })) };
  }

  // 4. summary
  const platforms = {};
  const added = [];
  const resolved = [];
  for (const [id, r] of Object.entries(report.platforms)) {
    const name = config.platforms.find((p) => p.id === id)?.name ?? id;
    platforms[id] = r.counts;
    const diff = compareReports(previousReport?.platforms?.[id], r);
    for (const x of diff.added) added.push({ platform: id, platformName: name, id: x.id, name: x.name, issues: x.issues.map(kindProp), lines: describeIssues(x.issues) });
    for (const x of diff.resolved) resolved.push({ platform: id, platformName: name, id: x.id, name: x.name, issues: x.issues.map(kindProp) });
  }
  const firstReport = !previousReport;
  const lines = [
    "### ds-sync run",
    `- 照合した理由: ${decision.reason}`,
    `- Figma のスナップショット: ${snapshot?.fetchedAt ?? "（取得日時なし）"}（${snapshot?.source ?? "?"}）`,
    `- 前回の照合: ${previousReport?.checkedAt ?? "なし（初回。今あるずれをすべて「増えた」として数える）"}`,
    `- Notion: ${notion.written ? `更新した（追加 ${notion.created} / 更新 ${notion.updated} / 変化なし ${notion.skipped} / 片付け ${notion.removed}）` : `書かなかった（${notion.reason}）`}`,
    "",
    `#### 前回から増えたずれ（${added.length} 件）`,
    ...(added.length ? added.flatMap((x) => [`- ${x.platformName}: ${x.name} (${x.id})`, ...x.lines.map((l) => `  - ${l}`)]) : ["なし"]),
    "",
    `#### 前回から解消したずれ（${resolved.length} 件）`,
    ...(resolved.length ? resolved.map((x) => `- ${x.platformName}: ${x.name} (${x.id}): ${x.issues.join("、")}`) : ["なし"]),
  ];
  cmd.summary(lines.join("\n"));
  cmd.writeJson(cmd.runSummaryPath, {
    ranAt,
    checked: true,
    reason: decision.reason,
    changes: { figma: decision.figma, repos: decision.repos.filter((id) => id !== "$config") },
    checkedAt: report.checkedAt,
    snapshotFetchedAt: snapshot?.fetchedAt ?? null,
    previousCheckedAt: previousReport?.checkedAt ?? null,
    firstReport,
    counts: platforms,
    added,
    resolved,
    notion,
  });
  // Written last: a run that failed before here is not remembered as done.
  cmd.writeJson(cmd.publishIndexPath, nextPublish);
  cmd.writeJson(cmd.runIndexPath, { ranAt, heads });
  return flag("fail-on-new-drift") && added.length ? 1 : 0;
}
