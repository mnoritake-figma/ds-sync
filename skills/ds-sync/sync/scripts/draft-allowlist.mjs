#!/usr/bin/env node
// Draft allowlist entries for the code-side gaps (code_prop_unmapped) the current checkouts
// report, so a person can review them instead of writing 300 entries by hand. Writes one JSON
// file; nothing is written into the platform repositories.
//   node <skill folder>/sync/scripts/draft-allowlist.mjs [--repo <id>=<dir> ...] [--out <file>]
//   The repositories: --repo, else "dir" in platforms.json, else $DS_SYNC_HOME/.platforms/<id> (as run).
//   The snapshot: the state folder ($DS_SYNC_HOME/state, or DS_SYNC_STATE_DIR).
//   Writes $DS_SYNC_HOME/proposals/allowlist-draft.json and allowlist-review.md (--out changes the file).
//
// Each entry is in the allowlist's own format ("$code": { prop: { category, reason } }) under
// the Figma component name, plus "$review" when the guess needs a person's eye. Required props
// that are missing in some state are listed apart: an allowlist cannot excuse them, nor the props
// a template should map (TEMPLATE_FIXES). A prop that recurs across components (KNOWN) gets the
// same reason, but one entry per component, so a template that stops passing one is still caught
// elsewhere. The entries a person must decide on are written as a table too: allowlist-review.md.
//
// KNOWN and TEMPLATE_FIXES below hold only a few generic examples: fill them with the props of
// your own design system as you learn their reasons (the draft is only as good as these tables).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { checkPlatform } from "../lib/check.mjs";
import { expandHome, loadConfig, platformDirs, proposalsDirOf, stateDirOf, syncDir } from "../lib/config.mjs";
import { buildManifest } from "../lib/templates.mjs";

const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1] : d);
let config;
try {
  config = loadConfig();
} catch (e) {
  console.error(`::error::${e.message}`);
  process.exit(2);
}
const snapshotFile = path.join(stateDirOf(), "figma-snapshot.json");
if (!fs.existsSync(snapshotFile)) {
  console.error(`Figma のスナップショット（${snapshotFile}）がありません。先に node ${path.join(syncDir, "ds-sync.mjs")} snapshot（か run）を実行してください（DS_SYNC_STATE_DIR を使うなら同じ値を付けて）。`);
  process.exit(2);
}
const snapshot = JSON.parse(fs.readFileSync(snapshotFile, "utf8"));
const dirs = platformDirs(config, { args });
const out = path.resolve(opt("out") ? expandHome(opt("out")) : path.join(proposalsDirOf(), "allowlist-draft.json"));
const head = (dir) => {
  try {
    return execFileSync("git", ["-C", dir, "rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
  } catch {
    return null;
  }
};

const normalize = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const bare = (s) => normalize(s).replace(/^(is|has|show)(?=[a-z])/, "");

// Reasons for props that recur across components. category: code-only | pending-figma.
// Keys: "<prop>" (every platform), "<platform id>:<prop>", or "<platform id>:<Figma name>:<prop>".
// `review`: what a person should still check. Replace these examples with your own.
const KNOWN = {
  href: { category: "code-only", reason: "リンクとして使うときの URL。Figma の部品にはリンク先の property が無い" },
  type: { category: "code-only", reason: "フォーム送信の種類（button / submit）。見た目に関係しない" },
  name: { category: "code-only", reason: "フォームの送信名。見た目に関係しない" },
  alt: { category: "code-only", reason: "画像の代替テキスト（アクセシビリティ用）。Figma の部品には無い" },
  testID: { category: "code-only", reason: "テスト用の ID" },
  className: { category: "code-only", reason: "見た目の上書き用のクラス名。Figma の property には対応しない", review: "上書きを使わないなら型から外す" },
  errorMessage: { category: "pending-figma", reason: "エラー表示の文言。Figma のこの部品にはエラーの property がまだ無い" },
  children: { category: "code-only", reason: "子要素を受け取れるが、Figma のこの部品は子を持たない（自己終了タグで出す）" },
  // e.g. "swift:accessibilityID": { category: "code-only", reason: "…" },
  // e.g. "react:Card:align": { category: "code-only", reason: "…" },
};

// Props a template should map rather than allow: Figma has what they stand for.
// Key: "<platform id>:<Figma name>:<prop>", value: how to fix the template.
const TEMPLATE_FIXES = {
  // e.g. "react:Card:disabled": "入れ子の Button の State（Disabled）から disabled を渡す",
};

function draftFor(platform, fig, prop, t) {
  const known = KNOWN[`${platform}:${fig.name}:${prop}`] ?? KNOWN[`${platform}:${prop}`] ?? KNOWN[prop];
  const similar = Object.keys(fig.props).find((p) => normalize(p) === normalize(prop) || bare(p) === bare(prop));
  const entry = known ? { category: known.category, reason: known.reason } : { category: "code-only", reason: `（要記入）コードの ${t.component} にだけある prop` };
  const review = [];
  if (!known) review.push("理由を書く。Figma に対応させるなら pending-figma");
  if (known?.review) review.push(known.review);
  if (entry.category === "pending-figma") review.push("Figma でこの property を足す予定があるか確かめる（予定が無ければ code-only）");
  // Figma already has a property of that name: probably a template omission, not a code-only prop
  if (similar) review.push(`Figma に同じ名前の ${similar} がある。テンプレートで渡すべきかもしれない（許容しない方がよい）`);
  return review.length ? { ...entry, $review: review.join(" / ") } : entry;
}

const draft = {
  $comment:
    "ds-sync の許容リストの案（下書き）。各リポジトリの許容リストにはまだ書いていない。理由と区分（code-only: コードのみ / pending-figma: Figma の対応待ち）を確かめてから、platforms.json の allowlist のファイルに写す。$review は人が見るべき点。",
  $generatedFrom: { snapshotFetchedAt: snapshot.fetchedAt, commits: {} },
};
const notAllowlistable = {};
const templateFixes = [];
const skippedOrphans = []; // templates whose node is not in Figma: nothing to allow, listed in the review
for (const p of config.platforms) {
  if (!dirs[p.id] || !fs.existsSync(dirs[p.id])) continue;
  draft.$generatedFrom.commits[p.id] = head(dirs[p.id]);
  const manifest = buildManifest({ repoDir: dirs[p.id], platform: p, snapshot });
  const r = checkPlatform({ snapshot, manifest });
  const entries = {};
  for (const [id, x] of Object.entries(r.results)) {
    const fig = snapshot.components[id];
    if (!fig) {
      // orphan: the template points at a node that is not in Figma (nothing to allow; the template is fixed or removed)
      if (x.status === "orphan") skippedOrphans.push({ platform: p.name, id, name: x.name, template: x.template });
      continue;
    }
    for (const i of x.issues ?? []) {
      const fix = TEMPLATE_FIXES[`${p.id}:${fig.name}:${i.prop}`];
      if (i.kind === "code_prop_unmapped" && fix) {
        templateFixes.push({ platform: p.name, component: fig.name, prop: i.prop, fix });
      } else if (i.kind === "code_prop_unmapped") {
        ((entries[fig.name] ??= { $code: {} }).$code)[i.prop] = draftFor(p.id, fig, i.prop, manifest.templates[id]);
      } else if (i.kind === "figma_prop_unused") {
        (entries[fig.name] ??= {})[i.prop] = {
          reason: `（要記入）テンプレートは ${i.prop} を読むが、コード例には出していない`,
          $review: "対応する prop を出すべきか（テンプレートを直す）、出さないのが正しいか（許容する）を決める",
        };
      } else if (i.kind === "code_required_missing") {
        (notAllowlistable[p.id] ??= []).push({ component: fig.name, code: i.component, prop: i.prop, when: i.when, states: `${i.states}/${i.of}` });
      }
    }
  }
  const sorted = Object.fromEntries(Object.entries(entries).sort(([a], [b]) => a.localeCompare(b)));
  draft[p.id] = { file: p.allowlist, count: Object.values(sorted).reduce((n, e) => n + Object.keys(e.$code ?? {}).length + Object.keys(e).filter((k) => !k.startsWith("$")).length, 0), entries: sorted };
}
draft.$templateFixes = {
  $comment: "許容せず、テンプレートで対応するもの（Figma 側に対応する property がある）。",
  items: templateFixes,
};
draft.$notAllowlistable = {
  $comment: "許容リストでは消せないもの（必須の prop が、ある Figma の状態で渡らない）。テンプレートかコードを直すか、その状態が起きないことを確かめる。",
  ...notAllowlistable,
};
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(draft, null, 2) + "\n");

// The entries a person has to decide on, as one table to show (allowlist-review.md).
const CATEGORY = { "code-only": "コードのみ", "pending-figma": "Figma の対応待ち" };
const cell = (v) => String(v ?? "").replaceAll("|", "\\|").replaceAll("\n", " ");
const review = [];
for (const p of config.platforms) {
  for (const [component, e] of Object.entries(draft[p.id]?.entries ?? {})) {
    for (const [prop, x] of Object.entries(e)) {
      if (prop.startsWith("$") || !x.$review) continue;
      review.push([p.name, component, `${prop}（Figma の property）`, "（Figma 側の許容）", x.reason, x.$review]);
    }
    for (const [prop, x] of Object.entries(e.$code ?? {})) {
      if (!x.$review) continue;
      review.push([p.name, component, prop, CATEGORY[x.category] ?? x.category, x.reason, x.$review]);
    }
  }
}
const required = Object.entries(notAllowlistable).flatMap(([pid, list]) =>
  list.map((x) => [config.platforms.find((p) => p.id === pid).name, x.component, x.prop, Object.entries(x.when.any ?? x.when.some ?? {}).map(([k, v]) => `${k}=${v.join("|")}`).join(" / ") || "どの状態でも", x.states]),
);
const md = [
  "# 許容リストの案のうち、人の判断が要るもの",
  "",
  `\`${path.basename(out)}\` のうち、区分や理由を機械で決めきれなかった項目です（ds-sync の \`scripts/draft-allowlist.mjs\` が作る。Figma のスナップショット: ${snapshot.fetchedAt}）。決まったら、案の \`$review\` を消して各リポジトリの許容リストに写します。`,
  "",
  "区分: コードのみ（code-only）＝コードにしか無く、Figma に出す予定もない／Figma の対応待ち（pending-figma）＝Figma に property ができたらテンプレートで渡す。",
  "",
  `## 許容リストの項目（${review.length} 件）`,
  "",
  "| プラットフォーム | 部品（Figma） | prop | 区分の案 | 理由の下書き | 人の判断が要る理由 |",
  "|---|---|---|---|---|---|",
  ...review.map((r) => `| ${r.map(cell).join(" | ")} |`),
  "",
  `## 許容せず、テンプレートで対応するもの（${templateFixes.length} 件）`,
  "",
  "Figma 側に対応する property があるので、許容リストの案から外しました。",
  "",
  "| プラットフォーム | 部品（Figma） | prop | 直し方 |",
  "|---|---|---|---|",
  ...templateFixes.map((r) => `| ${[r.platform, r.component, r.prop, r.fix].map(cell).join(" | ")} |`),
  "",
  `## 許容リストでは消せないもの（${required.length} 件）`,
  "",
  "必須の prop が、ある Figma の状態で渡らない（code_required_missing）。テンプレートかコードを直します。",
  "",
  "| プラットフォーム | 部品（Figma） | prop | 欠ける状態 | 状態の数 |",
  "|---|---|---|---|---|",
  ...required.map((r) => `| ${r.map(cell).join(" | ")} |`),
  "",
  `## 案に入れなかった orphan（${skippedOrphans.length} 件）`,
  "",
  "テンプレートが指すノードが Figma に無い（orphan）ので、許容リストの案は作りません。テンプレートの url を直すか、テンプレートを消します。",
  "",
  "| プラットフォーム | 部品の名前 | ノード ID | テンプレート |",
  "|---|---|---|---|",
  ...skippedOrphans.map((r) => `| ${[r.platform, r.name, r.id, r.template].map(cell).join(" | ")} |`),
  "",
].join("\n");
fs.writeFileSync(path.join(path.dirname(out), "allowlist-review.md"), md);
console.log(`${out}: ${config.platforms.map((p) => `${p.id} ${draft[p.id]?.count ?? "-"} 件`).join(" / ")}${skippedOrphans.length ? `（orphan ${skippedOrphans.length} 件は案に入れず、allowlist-review.md に一覧: ${skippedOrphans.map((x) => x.name).join("、")}）` : ""}`);
