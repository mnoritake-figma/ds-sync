// The commands of ds-sync.mjs. Loaded only after the dependencies are known to be installed
// (ds-sync.mjs checks them first), since the checker imports @figma/code-connect and TypeScript.
import fs from "node:fs";
import path from "node:path";
import { baselinePath, baselineRef, readBaseline } from "./baseline.mjs";
import { checkPlatform, describeIssue, describeIssues, regressions, STATUS } from "./check.mjs";
import { expandHome, homeDir, notionDataSourceId, platformDirs, stateDirOf } from "./config.mjs";
import { carryRenames, diffSnapshots, fetchPublished, fetchSnapshot, publishIndex, SNAPSHOT_FORMAT, snapshotFromCaptures } from "./figma.mjs";
import { checkParsed } from "./parse-check.mjs";
import { buildManifest, collectTemplates } from "./templates.mjs";

let config;
// $DS_SYNC_HOME/state/ by default; DS_SYNC_STATE_DIR (or init({ stateDir })) puts the state elsewhere
// (tests, a check by hand that must not touch the scheduled run's state). Created when first written.
export let stateDir, snapshotPath, reportPath, publishIndexPath, runIndexPath;
function setStateDir(dir) {
  stateDir = path.resolve(dir);
  snapshotPath = path.join(stateDir, "figma-snapshot.json");
  reportPath = path.join(stateDir, "report.json");
  publishIndexPath = path.join(stateDir, "publish-index.json");
  runIndexPath = path.join(stateDir, "run-index.json");
}
setStateDir(stateDirOf());

let args = [];
/** The settings and the command line the commands read. */
export function init(context) {
  config = context.config;
  args = context.args ?? [];
  setStateDir(context.stateDir ?? stateDirOf());
}
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i === -1 ? fallback : args[i + 1];
};
const flag = (name) => args.includes(`--${name}`);
export const readJson = (p) => (fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, "utf8")) : null);
export const writeJson = (p, v) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(v, null, 2) + "\n");
};
// The human-readable result goes to stdout (and, in GitHub Actions, to the job summary too).
export const summary = (md) => {
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + "\n");
  console.log(md);
};
// A machine-readable result (`changed=true`): the last line of stdout, and GITHUB_OUTPUT when set.
const output = (key, value) => {
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
  console.log(`${key}=${value}`);
};

/** Where each platform's repository is: --repo, then "dir" in platforms.json, then $DS_SYNC_HOME/.platforms/<id> (lib/config.mjs). */
export const repoDirs = () => platformDirs(config, { args });

export async function snapshotCommand() {
  const previous = readJson(snapshotPath);
  const token = process.env.FIGMA_TOKEN;
  let next;
  if (opt("from-captures")) {
    next = snapshotFromCaptures({ fileKey: config.fileKey, files: opt("from-captures").split(",") });
  } else if (token) {
    // Node ids every platform's templates point at, so unpublished targets are read too.
    const dirs = repoDirs();
    const templateIds = config.platforms
      .filter((p) => dirs[p.id] && fs.existsSync(dirs[p.id]))
      .flatMap((p) => Object.keys(collectTemplates({ repoDir: dirs[p.id], platform: p }).templates));
    next = await fetchSnapshot({ fileKey: config.fileKey, token, skipPages: config.skipPages, templateIds: [...new Set(templateIds)] });
  } else if (previous) {
    summary("::notice::FIGMA_TOKEN が無いので、保存済みのスナップショットをそのまま使います。");
    return { snapshot: previous, diff: null };
  } else {
    throw new Error(`FIGMA_TOKEN が無く、保存済みのスナップショット（${snapshotPath}）もありません。初回は FIGMA_TOKEN（Figma の REST API 用のトークン）を設定して実行してください。`);
  }
  carryRenames(previous, next);
  const diff = diffSnapshots(previous, next);
  const changed = diff.added.length + diff.removed.length + diff.changed.length + diff.structure.length;
  // The first snapshot with nested layers (format 2) is written even when nothing else changed;
  // it is not reported as a change of every component (diffSnapshots compares layers only when
  // both sides have them).
  const upgraded = next.source === "rest" && (previous?.format ?? 1) !== SNAPSHOT_FORMAT;
  const name = (id) => next.components[id]?.name ?? previous?.components?.[id]?.name ?? id;
  const lines = [
    `### Figma スナップショット（${next.source}）`,
    `部品 ${Object.keys(next.components).length} 件（うちライブラリ未公開 ${Object.values(next.components).filter((c) => c.published === false).length} 件）。前回からの変化: 追加 ${diff.added.length} / 削除 ${diff.removed.length} / 変更 ${diff.changed.length}（うち改名 ${diff.renamed.length}） / 入れ子のレイヤーの変更 ${diff.structure.length}`,
    ...(upgraded ? [`- 形式 ${previous?.format ?? 1} → ${SNAPSHOT_FORMAT}: 入れ子のレイヤーを記録し始めた（この実行ではレイヤーの変化を数えない）`] : []),
    ...diff.added.map((id) => `- 追加: ${name(id)} (${id})`),
    ...diff.removed.map((id) => `- 削除: ${name(id)} (${id})`),
    ...diff.changed.map((id) => `- 変更: ${name(id)} (${id})${diff.renamed.includes(id) ? `（名前: ${previous.components[id].name} → ${name(id)}）` : ""}`),
    ...diff.structure.map((id) => `- 入れ子のレイヤーの変更: ${name(id)} (${id})`),
  ];
  summary(lines.join("\n"));
  // Publishing a component that was not published (or a new key) is not a change to report, but
  // the file must say so: check reads the file (report's `unpublished`).
  const published = (snap) => JSON.stringify(Object.entries(snap?.components ?? {}).map(([id, c]) => [id, c.published ?? null, c.key ?? null]).sort());
  const publishedChanged = !!previous && next.source === "rest" && previous.source === "rest" && published(previous) !== published(next);
  if (changed || upgraded || !previous || publishedChanged) writeJson(snapshotPath, next);
  output("changed", changed > 0 || !previous);
  return { snapshot: next, diff };
}

/**
 * The cheap check that replaces a webhook: compare the publish time of every published component
 * with the last run (state/publish-index.json). Prints `changed=true|false` as its last line (and to
 * GITHUB_OUTPUT when set); a caller can skip snapshot and check when false.
 */
export async function pollCommand() {
  const token = process.env.FIGMA_TOKEN;
  if (!token) {
    summary("::notice::FIGMA_TOKEN が無いので、公開の有無を確かめられません。照合は続けます。");
    return output("changed", true);
  }
  const published = await fetchPublished({ fileKey: config.fileKey, token, skipPages: config.skipPages });
  const previous = readJson(publishIndexPath);
  const next = publishIndex(published);
  const names = Object.fromEntries(published.map((p) => [p.id, p.name]));
  const ids = new Set([...Object.keys(next), ...Object.keys(previous ?? {})]);
  const changed = [...ids].filter((id) => previous?.[id] !== next[id]);
  if (previous && !changed.length) {
    summary(`### 公開の確認\n前回から公開に変化はありません（公開済み ${published.length} 件）。`);
    return output("changed", false);
  }
  const label = (id) => (!(id in next) ? "公開をやめた" : !previous?.[id] ? "新しく公開" : "公開し直した");
  summary(
    [
      "### 公開の確認",
      previous ? `前回から ${changed.length} 件の公開に変化があります。` : "初回の記録です。",
      ...(previous ? changed.slice(0, 50).map((id) => `- ${label(id)}: ${names[id] ?? id} (${id}) ${next[id] ?? ""}`) : []),
    ].join("\n"),
  );
  writeJson(publishIndexPath, next);
  output("changed", true);
}

export function checkAll() {
  // --snapshot <file>: check against another snapshot (e.g. a copy in /tmp), with --dry-run
  const snapshot = readJson(opt("snapshot") ? path.resolve(opt("snapshot")) : snapshotPath);
  if (!snapshot) throw new Error("スナップショットがありません。先に snapshot を実行してください。");
  const dirs = repoDirs();
  const platforms = {};
  for (const p of config.platforms) {
    if (!dirs[p.id] || !fs.existsSync(dirs[p.id])) {
      console.warn(`skip ${p.id}: ${dirs[p.id]} が無い（--repo ${p.id}=<dir> か platforms.json の dir で場所を渡す）`);
      continue;
    }
    const started = Date.now();
    platforms[p.id] = checkPlatform({ snapshot, manifest: buildManifest({ repoDir: dirs[p.id], platform: p, snapshot }) });
    console.warn(`${p.id}: ${((Date.now() - started) / 1000).toFixed(1)} 秒`);
  }
  // An allowlist that is not where platforms.json says: the check goes on with an empty one, so
  // every allowed difference shows as 要対応. Say so in the output (the report is unchanged).
  const noAllowlist = config.platforms.filter((p) => platforms[p.id] && p.allowlist && !fs.existsSync(path.join(dirs[p.id], p.allowlist)));
  if (noAllowlist.length) {
    summary(noAllowlist.map((p) => `::warning::${p.name}: 許容リスト ${p.allowlist} が ${dirs[p.id]} に無いので、空として照合した（許容したはずの差分も要対応に出る。platforms.json の allowlist を確かめる）`).join("\n"));
  }
  return { snapshotSource: snapshot.source, snapshotFetchedAt: snapshot.fetchedAt, platforms };
}

export function printReport(report, title) {
  const rows = Object.entries(report.platforms).map(([id, r]) => {
    const name = config.platforms.find((p) => p.id === id).name;
    return `| ${name} | ${r.counts.in_sync} | ${r.counts.drift} | ${r.counts.unmapped} | ${r.counts.orphan} |`;
  });
  const lines = [
    `### ${title}`,
    `| プラットフォーム | ${STATUS.in_sync} | ${STATUS.drift} | ${STATUS.unmapped} | ${STATUS.orphan} |`,
    "|---|---|---|---|---|",
    ...rows,
  ];
  for (const [id, r] of Object.entries(report.platforms)) {
    const drift = Object.entries(r.results).filter(([, x]) => x.status === "drift" || x.status === "orphan");
    if (r.unreadable?.length) lines.push("", `**${config.platforms.find((p) => p.id === id).name}: 読めないテンプレート**`, ...r.unreadable.map((u) => `- ${u.template}: ${u.error}`));
    if (!drift.length) continue;
    lines.push("", `**${config.platforms.find((p) => p.id === id).name}**`);
    for (const [nid, x] of drift) {
      lines.push(`- ${x.name} (${nid})`, ...describeIssues(x.issues).map((line) => `  - ${line}`));
    }
  }
  summary(lines.join("\n"));
}

export function checkCommand() {
  const report = checkAll();
  report.checkedAt = new Date().toISOString();
  printReport(report, "Code Connect の照合結果");
  if (!flag("dry-run")) writeJson(reportPath, report);
  return report;
}

export function prCheckCommand() {
  const id = opt("platform");
  const p = config.platforms.find((x) => x.id === id);
  if (!p) throw new Error(`unknown platform ${id}`);
  const repoDir = path.resolve(expandHome(opt("dir", ".")));
  // Default: the state in the work folder (the last run). Optional: the state in a commit of a
  // repository where the state is kept under git (--baseline-ref, lib/baseline.mjs).
  const ref = opt("baseline-ref") ?? baselineRef();
  let baseline;
  let snapshot;
  if (ref) {
    const repo = path.resolve(expandHome(opt("baseline-repo", process.env.DS_SYNC_BASELINE_REPO || homeDir())));
    const statePath = baselinePath({ repo, stateDir, given: opt("baseline-path", process.env.DS_SYNC_BASELINE_PATH) });
    ({ report: baseline, snapshot } = readBaseline({ ref, repo, platform: id, statePath }));
    summary(`基準: ${ref} の ${statePath}（${repo}）`);
  } else {
    const report = readJson(reportPath);
    snapshot = readJson(snapshotPath);
    if (!report || !snapshot) throw new Error(`基準にする照合の結果が ${stateDir} にありません。先に run（か snapshot と check）で一度照合してください。`);
    baseline = report.platforms?.[id];
    summary(`基準: ${stateDir} の照合結果（${report.checkedAt ?? "日時なし"}）`);
  }
  const current = checkPlatform({ snapshot, manifest: buildManifest({ repoDir, platform: p, snapshot }) });
  const fresh = regressions(baseline, current);
  printReport({ platforms: { [id]: current } }, `${p.name}: この PR の時点の照合結果`);
  if (fresh.length) {
    summary(
      ["", "#### main より増えた不一致", ...fresh.flatMap((f) => [`- ${f.name} (${f.id})`, ...describeIssues(f.issues).map((line) => `  - ${line}`)])].join("\n"),
    );
    process.exitCode = 1;
  } else summary("\nmain より増えた不一致はありません。");
}

/** `figma connect parse` output vs the repository: what will be published is what ds-sync checks. */
export function parseCheckCommand() {
  const id = opt("platform");
  const p = config.platforms.find((x) => x.id === id);
  if (!p) throw new Error(`unknown platform ${id}`);
  const repoDir = path.resolve(expandHome(opt("dir", ".")));
  const parsedPath = path.resolve(opt("parsed", path.join(repoDir, ".code-connect", "parsed.json")));
  const docs = readJson(parsedPath);
  if (!Array.isArray(docs)) throw new Error(`parse の結果が読めない: ${parsedPath}`);
  const { problems, counts } = checkParsed({ docs, manifest: collectTemplates({ repoDir, platform: p }), platform: p, fileKey: config.fileKey, repoDir });
  summary(`### ${p.name}: 公開される接続の確認\nparse ${counts.docs} 件（テンプレート ${counts.templates} 本、アイコン ${counts.icons} 件）`);
  if (problems.length) {
    summary(problems.map((x) => `- ${x}`).join("\n"));
    process.exitCode = 1;
  } else summary("問題なし");
}

export const commands = {
  "parse-check": parseCheckCommand,
  poll: pollCommand,
  snapshot: snapshotCommand,
  check: checkCommand,
  "pr-check": prCheckCommand,
  notion: async () => (await import("./notion.mjs")).syncNotion({ config, report: savedReport(), snapshot: readJson(snapshotPath), dataSourceId: notionDataSourceId(config) }),
  issues: async () => (await import("./issues.mjs")).syncIssues({ config, report: savedReport(), only: opt("platform") }),
};

export function savedReport() {
  const report = readJson(reportPath);
  if (!report) throw new Error(`照合結果（${reportPath}）がありません。先に check を実行してください。`);
  return report;
}
