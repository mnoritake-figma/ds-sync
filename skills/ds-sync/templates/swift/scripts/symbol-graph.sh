#!/usr/bin/env bash
# Swift パッケージの公開 API を、Swift コンパイラの symbol graph として api/<モジュール名>.symbols.json に書き出す。
# ds-sync はこの JSON を読んで、テンプレートが呼ぶ init の引数と enum の case を照合する
# （ds-sync の作業フォルダ（~/ds-sync）の platforms.json の symbolGraph に、このファイルの場所を書く）。
# SwiftUI は macOS にしか無いので、Mac で実行し（人か、Mac で動くエージェント）、できたファイルを main に
# commit する（公開 API を変えたとき。commit は人の許可を得て）。ds-sync のスキルはこのファイルを読むだけなので、
# 照合そのものは macOS 以外でも動く。このスクリプトのひな形は ds-sync のスキルの templates/swift/scripts/ にある。
#
#   scripts/symbol-graph.sh <モジュール名>     （または環境変数 SWIFT_MODULE）
#
# 必要なもの: swift（Xcode）、jq
set -euo pipefail
cd "$(dirname "$0")/.."

module="${1:-${SWIFT_MODULE:-}}"
if [ -z "$module" ]; then
  echo "モジュール名を引数か SWIFT_MODULE で渡す（例: scripts/symbol-graph.sh MyDesignSystem）" >&2
  exit 2
fi
case "$module" in (*[!A-Za-z0-9_]*) echo "モジュール名の形が違う: $module" >&2; exit 2;; esac

swift package dump-symbol-graph --minimum-access-level public --skip-synthesized-members

src="$(find .build -path '*symbolgraph*' -name "${module}.symbols.json" -print | head -n 1)"
if [ -z "$src" ]; then
  echo "${module}.symbols.json が見つからない（swift package dump-symbol-graph の出力と、モジュール名を確認）" >&2
  exit 1
fi

# 照合に要る部分（型・init・enum の case・typealias）だけを残し、並びを固定する。
# init は宣言全体（declarationFragments）も残す。引数の既定値（` = …`）はそこにしか出ず、
# 「省略できない引数をテンプレートが渡しているか」を確かめるのに要る。
# ドキュメントコメント、可用性、ソースの場所（実行環境ごとの絶対パス）などは落とす。
out="api/${module}.symbols.json"
mkdir -p api
jq -S '
  {
    metadata: { formatVersion: .metadata.formatVersion, generator: .metadata.generator },
    module: { name: .module.name },
    symbols: [
      .symbols[]
      | select(.kind.identifier | IN("swift.struct", "swift.class", "swift.enum", "swift.actor", "swift.typealias", "swift.enum.case", "swift.init"))
      | {
          kind: { identifier: .kind.identifier },
          identifier: { precise: .identifier.precise },
          pathComponents,
          accessLevel
        }
        + (if .kind.identifier == "swift.init" then { functionSignature: { parameters: (.functionSignature.parameters // []) }, declarationFragments } else {} end)
        + (if .kind.identifier == "swift.typealias" then { declarationFragments } else {} end)
    ] | sort_by(.identifier.precise)
  }
' "$src" > "$out"
echo "$out: $(jq '.symbols | length' "$out") symbols"
