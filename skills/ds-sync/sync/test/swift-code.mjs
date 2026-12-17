// Swift code ↔ template checks, read through the compiler's symbol graph.
//
// The symbol graph reader against a fixture in the compiler's output format (fixtures/SampleDS.symbols.json):
// typealiases, optional types, external labels, unlabelled arguments, closures, arrays, cases with
// associated values, a type with no public init. Runs anywhere (no Swift needed).
//
// To check your own Swift repository the way a developer changes it (edit the code, rebuild the
// symbol graph on macOS with scripts/symbol-graph.sh, and see that ds-sync reports the change),
// write pattern tests for your design system: see README 12.
//   node <skill folder>/sync/test/swift-code.mjs（npm test --prefix <skill folder>/sync で全部）
import "./isolate.mjs";
import { checkRequired } from "../lib/check.mjs";
import { readSwiftSymbolGraph } from "../lib/code/swift-symbolgraph.mjs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const rows = [];
const record = (name, ok, detail) => {
  rows.push({ name, ok });
  console.log(`${ok ? "ok  " : "NG  "} ${name}${ok || !detail ? "" : `\n     got ${JSON.stringify(detail)}`}`);
};
const plain = (props) => props && Object.fromEntries(Object.entries(props).map(([k, v]) => [k, v ? [...v].sort() : null]));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ── reader ──────────────────────────────────────────────────────────────────────────
console.log("■ symbol graph の読み取り（fixture）");
{
  const target = (name) => ({ id: name, file: fileURLToPath(import.meta.url), name });
  const r = readSwiftSymbolGraph(here, ["SampleTag", "SampleChip", "SampleBadge", "Nope"].map(target), { symbolGraph: "fixtures/SampleDS.symbols.json" });
  const tag = plain(r.SampleTag.props);
  record("init の引数ラベル（外部ラベル scheme、内部名 s）を読む", "scheme" in tag && !("s" in tag), tag);
  record("enum の case を読む", same(tag.scheme, ["brand", "danger", "neutral", "positive", "warning"]), tag.scheme);
  record("typealias をたどり、省略可能（?）でも case を読む", same(tag.state, ["default", "hover"]), tag.state);
  record("入れ子の型（SampleTag.VariantValue）と、関連値つきの case（custom(_:) → custom）", same(tag.variant, ["custom", "primary", "secondary"]), tag.variant);
  record("配列・クロージャ・他モジュールの型は「値は問わない」", tag.textContent === null && tag.action === null && tag.children === null, tag);
  record("init が複数あれば引数を合わせる（init(_:size:) の size）、ラベルなしは数えない", "size" in tag && !("_" in tag), tag);
  record("public な init が無い型は、受け取る引数なし", r.SampleChip.status === "ok" && same(plain(r.SampleChip.props), {}), r.SampleChip);
  record("型の typealias（SampleBadge = SampleTag）をたどる", same(plain(r.SampleBadge.props), tag), r.SampleBadge);
  record("宣言が無い型は no-export", r.Nope.status === "no-export", r.Nope);
  // 省略できない引数（init の宣言の ` = …` から読む）
  const sigs = r.SampleTag.signatures ?? [];
  const main = sigs.find((x) => x.params.includes("removable"));
  const short = sigs.find((x) => x.params.includes("size"));
  record("init ごとに、既定値の無い引数を読む（label だけが必須）", same(main?.required, ["label"]), sigs);
  record("ラベルなしで既定値の無い引数を数える（init(_:size:) の 1 個）", short?.requiredPositional === 1 && same(short?.required, []), short);
  // 必須の判定は、テンプレートを実行して読んだ呼び出し（状態ごと）に対して行う。ここでは 1 状態ぶんを手で作る
  const call = (labels, extra = {}) => ({ state: {}, call: { root: "SampleTag", args: labels.map((prop) => ({ prop, value: { kind: "literal", value: true } })), children: false, spread: false, positional: 0, trailingClosures: 0, problems: [], ...extra } });
  const judge = (labels, extra = {}, code = r.SampleTag) => {
    const issues = [];
    const notes = [];
    const runs = [call(labels, extra)];
    checkRequired({ component: "SampleTag", run: { dims: [], runs }, calls: runs, code, issues, notes });
    return { issues, notes };
  };
  record("必須の label を渡していれば一致", judge(["label", "scheme"]).issues.length === 0);
  const noLabel = judge(["removable", "scheme"]).issues;
  record("必須の label を渡していなければ要対応", noLabel[0]?.kind === "code_required_missing" && noLabel[0]?.prop === "label", noLabel);
  record("別の init（位置引数＋size）で呼べるなら一致", judge(["size"], { positional: 1 }).issues.length === 0, judge(["size"], { positional: 1 }));
  const closure = judge([], { trailingClosures: 1 });
  record("後置クロージャで渡す引数が読み切れない状態は判定せず、参考に残す", closure.issues.length === 0 && closure.notes[0]?.kind === "code_required_unjudged", closure);
  const old = readSwiftSymbolGraph(here, [target("SampleTag")], { symbolGraph: "fixtures/SampleDS.symbols.json" });
  delete old.SampleTag.signatures; // 既定値の情報が無い古い symbol graph
  record("既定値の情報が無い古い symbol graph では判定しない（照合側は signatures が無ければ呼ばない）", !old.SampleTag.signatures?.length);
  // コードの props（init の引数ラベル）の種類
  record("クロージャ型の引数（action）は関数として読む", r.SampleTag.info?.action?.function === true && r.SampleTag.info?.label?.function === false, r.SampleTag.info);
  const missing = readSwiftSymbolGraph(here, [target("SampleTag")], { symbolGraph: "fixtures/none.json" });
  record("symbol graph が無ければ unresolved（理由つき）", missing.SampleTag.status === "unresolved" && !!missing.SampleTag.reason, missing.SampleTag);
}

const failed = rows.filter((r) => !r.ok).length;
console.log(`\n${rows.length} 件中、期待どおり ${rows.length - failed}`);
process.exit(failed ? 1 : 0);
