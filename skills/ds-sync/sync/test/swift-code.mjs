// Swift code ↔ template checks: the source reader (swift-source, tree-sitter-swift, the default)
// and the symbol graph reader (swift-symbolgraph).
//
// The symbol graph reader against a fixture in the compiler's output format (fixtures/SampleDS.symbols.json):
// typealiases, optional types, external labels, unlabelled arguments, closures, arrays, cases with
// associated values, a type with no public init. The source reader against the same API written as
// Swift source (fixtures/swift-source/Sources/SampleDS): both readers must return the same. Then
// what only the source reader has to work out itself (fixtures/swift-source/Sources/SampleKit):
// the memberwise init, #if, macros, inherited inits, protocol extensions. Runs anywhere (no Swift needed).
//
// To check your own Swift repository the way a developer changes it (edit the code, rebuild the
// symbol graph on macOS with scripts/symbol-graph.sh, and see that ds-sync reports the change),
// write pattern tests for your design system: see README 12.
//   node <skill folder>/sync/test/swift-code.mjs（npm test --prefix <skill folder>/sync で全部）
import "./isolate.mjs";
import { checkRequired } from "../lib/check.mjs";
import { readSwiftSymbolGraph } from "../lib/code/swift-symbolgraph.mjs";
import { readSwiftSource } from "../lib/code/swift-source.mjs";
import { checkSwiftImports } from "../lib/code/imports.mjs";
import fs from "node:fs";
import os from "node:os";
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

// ── source reader ───────────────────────────────────────────────────────────────────
console.log("\n■ ソースの読み取り（swift-source、fixture）");
{
  const repo = path.join(here, "fixtures", "swift-source");
  const ds = (name, file = "SampleTag.swift") => ({ id: name, file: path.join(repo, "Sources", "SampleDS", file), name });
  const names = ["SampleTag", "SampleChip", "SampleBadge", "Nope"];
  const graph = readSwiftSymbolGraph(here, names.map((n) => ds(n)), { symbolGraph: "fixtures/SampleDS.symbols.json" });
  const source = readSwiftSource(repo, names.map((n) => ds(n)), {});
  // signatures are compared without their order (the symbol graph lists inits in its own order)
  const shape = (r) => JSON.stringify(r, (k, v) => (v instanceof Set ? [...v].sort() : k === "signatures" ? v.map((x) => JSON.stringify(x)).sort() : v));
  for (const n of names) record(`symbol graph と同じ結果（${n}）`, shape(source[n]) === shape(graph[n]), { source: JSON.parse(shape(source[n])), graph: JSON.parse(shape(graph[n])) });
  const tag = plain(source.SampleTag.props);
  record("別のファイルの extension の init（init(_:size:)）も読む", "size" in tag && source.SampleTag.signatures.some((x) => x.requiredPositional === 1), source.SampleTag.signatures);
  record("public でない init（init(internalOnly:)）は読まない", !("internalOnly" in tag), tag);
  record("source= のファイルに無い型も、名前で探して読む（SampleChip は別のファイル）", readSwiftSource(repo, [ds("SampleChip", "TagState.swift")], {}).SampleChip.status === "ok");
  record("source= のファイルが無ければ missing", readSwiftSource(repo, [ds("SampleTag", "Nope.swift")], {}).SampleTag.status === "missing");
  record("public でない型は no-export", readSwiftSource(repo, [ds("InternalOnly", "TagState.swift")], {}).InternalOnly.status === "no-export");

  const kit = (name) => ({ id: name, file: path.join(repo, "Sources", "SampleKit", "SampleField.swift"), name });
  const names2 = ["SampleField", "SampleCard", "SampleSecret", "SamplePlatformButton", "SampleConditionalStored", "SampleMacroView", "SampleSubControl", "SampleUIKitControl", "SampleStyled", "SampleExternalAlias", "SampleSize"];
  const k = readSwiftSource(repo, names2.map(kit), { minimumAccessLevel: "internal" });
  const sig = (r, first) => r.signatures?.find((x) => x.params[0] === first);
  const field = sig(k.SampleField, "title") && k.SampleField.signatures.find((x) => x.params.length > 1);
  record("memberwise init: 保存プロパティの順、let の既定値あり・static・計算プロパティ・引数つきのプロパティラッパー（@Environment）は引数にならない", same(field?.params, ["title", "placeholder", "count", "text", "focused", "observed"]), field);
  record("memberwise init: 既定値の無いもの（let・@Binding）だけが必須。var の既定値あり・省略可能（?）は省ける", same(field?.required, ["title", "text"]), field);
  record("extension の init があっても memberwise init は残る", k.SampleField.signatures.length === 2 && same(sig(k.SampleField, "title")?.required, ["title"]), k.SampleField.signatures);
  record("型の中に init があれば memberwise init は無い", same(plain(k.SampleCard.props), { heading: null, size: ["large", "medium", "small"] }) && k.SampleCard.signatures.length === 1, k.SampleCard);
  record("private の保存プロパティがあれば memberwise init は private（internal 以上としては無い）", same(plain(k.SampleSecret.props), {}), k.SampleSecret);
  const memberwisePublic = readSwiftSource(repo, [kit("SampleField")], {}).SampleField;
  record("memberwise init は internal 以下なので、既定（public）では数えない", same(plain(memberwisePublic.props), {}) || memberwisePublic.status === "no-export", memberwisePublic);
  record("#if の両方の枝の init を候補にする", k.SamplePlatformButton.signatures.length === 2 && same(plain(k.SamplePlatformButton.props).hover, ["none", "pointer"]), k.SamplePlatformButton);
  record("#if の中の保存プロパティがあれば memberwise init は判定しない（unresolved）", k.SampleConditionalStored.status === "unresolved" && /#if/.test(k.SampleConditionalStored.reason), k.SampleConditionalStored);
  record("マクロの付いた型は判定しない（unresolved）", k.SampleMacroView.status === "unresolved" && /マクロ/.test(k.SampleMacroView.reason), k.SampleMacroView);
  record("同じモジュールのクラスを継承し、指定イニシャライザを書いていないクラスは、親の init（指定・convenience）を受け継ぐ", same(plain(k.SampleSubControl.props), { title: null, style: ["large", "medium", "small"] }) && k.SampleSubControl.signatures.length === 2, k.SampleSubControl);
  record("別のモジュールのクラスを継承したクラスは判定しない（unresolved）", k.SampleUIKitControl.status === "unresolved", k.SampleUIKitControl);
  record("準拠したプロトコルの extension の init も候補にする", !!sig(k.SampleStyled, "style") && !!sig(k.SampleStyled, "plain"), k.SampleStyled);
  record("別のモジュールの型を指す typealias は判定しない（unresolved）", k.SampleExternalAlias.status === "unresolved", k.SampleExternalAlias);
  record("raw value のある enum には init?(rawValue:) がある", same(k.SampleSize.signatures?.[0]?.required, ["rawValue"]), k.SampleSize);

  // imports: the module names come from Package.swift and Sources/, without a symbol graph
  const t = (nodeId, imports) => ({ nodeId, run: { runs: [{ exported: { imports } }] } });
  const imports = checkSwiftImports(repo, [t("1", ["import SwiftUI", "import SampleDS", "import SampleKit"]), t("2", ["import SampleDSS"])], { codeCheck: "swift-source" });
  record("imports: symbol graph が無くても Package.swift・Sources/ のモジュール名で確かめる", same(Object.keys(imports), ["2"]) && imports["2"].problems[0]?.module === "SampleDSS", imports);
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), "ds-swift-bare-"));
  const unknown = checkSwiftImports(bare, [t("1", ["import SwiftUI", "import Anything"])], { codeCheck: "swift-source" });
  record("imports: モジュール名を知る手がかりが無ければ、要対応にせず参考（import_unresolved）", unknown["1"]?.problems.length === 0 && same(unknown["1"]?.unresolved, ["Anything"]), unknown);
}

const failed = rows.filter((r) => !r.ok).length;
console.log(`\n${rows.length} 件中、期待どおり ${rows.length - failed}`);
process.exit(failed ? 1 : 0);
