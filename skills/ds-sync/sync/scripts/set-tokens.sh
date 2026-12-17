#!/bin/bash
# ds-sync のトークンを macOS のキーチェーン（ログインキーチェーン）に保存する。
# 自分のターミナルで実行する（エージェントには実行させない。値をエージェントに渡さないため）。
#
#   bash <スキルのフォルダ>/sync/scripts/set-tokens.sh                 項目ごとに、保存するかを聞いて保存する
#   bash <スキルのフォルダ>/sync/scripts/set-tokens.sh --status        保存されているかだけを出す（値は出さない）
#   bash <スキルのフォルダ>/sync/scripts/set-tokens.sh --delete <名前> 1 つ消す（例：--delete NOTION_TOKEN）
#
# 値の入力は security 自身に任せる（add-generic-password の -w を最後に付けると、security が画面に出さずに
# 入力を求める。man security の推奨のやり方）。値はこのスクリプトの変数にも、コマンドラインの引数にも、
# シェルの履歴・ファイル・ログにも残らない。
# 保存先：サービス名 ds-sync、アカウント名＝環境変数の名前。ds-sync は環境変数が無いときにここを読む。
set -euo pipefail

SERVICE="ds-sync"
NAMES=(FIGMA_TOKEN NOTION_TOKEN CHECKOUT_TOKEN DS_SYNC_GITHUB_TOKEN)

describe() {
  case "$1" in
    FIGMA_TOKEN)
      echo "必須。Figma の REST API 用のプランアクセストークン（照合が Figma の部品の定義を読む）"
      echo "    作る場所：Figma のプランの管理者が、管理画面でプランアクセストークンを作る（個人のトークンではなく、組織・プランに属するもの）"
      echo "    権限：file_content:read・library_content:read（読み取りだけ）" ;;
    NOTION_TOKEN)
      echo "任意（Notion に書くとき）。Notion の内部インテグレーションのトークン"
      echo "    作る場所：https://www.notion.so/profile/integrations で内部インテグレーションを作り、そのシークレットをコピーする"
      echo "    権限：コンテンツを読む・更新する・挿入する。データベースを置く親ページの「接続」にこのインテグレーションを足す" ;;
    CHECKOUT_TOKEN)
      echo "任意（private のリポジトリで、この Mac の git の認証を使わないとき）。各リポジトリを読む GitHub のトークン"
      echo "    作る場所：GitHub の組織のマシンユーザーの fine-grained token、GitHub App など（個人に紐づかないもの）"
      echo "    権限：対象のリポジトリの Contents: Read" ;;
    DS_SYNC_GITHUB_TOKEN)
      echo "任意（Issue を使うとき）。各リポジトリに Issue を起票する GitHub のトークン"
      echo "    作る場所：CHECKOUT_TOKEN と同じ（個人に紐づかないもの）"
      echo "    権限：対象のリポジトリの Issues: Read and write" ;;
  esac
}

die() { echo "$*" >&2; exit 2; }
known() { local n; for n in "${NAMES[@]}"; do [ "$n" = "$1" ] && return 0; done; return 1; }
# Presence only: without -w, security prints the item's attributes, never the password (and they go to /dev/null).
saved() { security find-generic-password -s "$SERVICE" -a "$1" >/dev/null 2>&1; }

[ "$(uname -s)" = "Darwin" ] || die "macOS のキーチェーンに保存するスクリプトです（この OS では使えない）。macOS 以外では、照合を動かす環境の環境変数にトークンを入れてください。"
command -v security >/dev/null 2>&1 || die "security コマンドが見つかりません（macOS に標準で入っているはず）。"

case "${1:-}" in
  --status)
    echo "ds-sync のトークン（キーチェーン、サービス名 $SERVICE）。値は表示しません。"
    for n in "${NAMES[@]}"; do
      if saved "$n"; then echo "  $n: 保存あり"; else echo "  $n: 無し"; fi
    done
    exit 0 ;;
  --delete)
    n="${2:-}"
    known "$n" || die "消す名前を指定してください: ${NAMES[*]}"
    if saved "$n"; then
      security delete-generic-password -s "$SERVICE" -a "$n" >/dev/null 2>&1
      echo "$n を消しました。"
    else
      echo "$n は保存されていません。"
    fi
    exit 0 ;;
  "") ;;
  *) die "使い方: bash $0 [--status | --delete <名前>]" ;;
esac

# Interactive only: the agent's shell has no terminal, so it cannot run this part (that is intended).
if [ ! -t 0 ] || [ ! -t 1 ]; then
  die "このスクリプトは、自分のターミナル（Terminal.app など）で実行してください。エージェントには実行させず、トークンの値もエージェントに渡さないでください。"
fi

cat <<'EOF'
ds-sync のトークンを、この Mac のキーチェーン（ログインキーチェーン）に保存します。
- 項目ごとに「保存しますか」と聞きます。y で保存（上書き）、Enter で飛ばします（今の値はそのまま）。
- y のあと、security が値の入力を求めます。トークンを貼り付けて Enter（画面には出ません。確認のため 2 回聞かれることがあります）。
- トークンをチャット（エージェント）に貼らないでください。貼ってしまったら、そのトークンは無効にして作り直してください。

EOF

changed=0
for n in "${NAMES[@]}"; do
  if saved "$n"; then now="保存あり"; else now="無し"; fi
  echo "■ $n（今：$now）"
  describe "$n"
  read -r -p "  保存しますか？ [y/N] " answer
  case "$answer" in
    y|Y|yes|YES)
      # -w is the last option: security asks for the value itself, without echo (it is never in argv).
      if security add-generic-password -U -s "$SERVICE" -a "$n" -l "ds-sync $n" -w; then
        if saved "$n"; then echo "  → 保存しました（値は表示しません）。"; changed=1; else echo "  → 保存を確かめられませんでした。もう一度実行してください。"; fi
      else
        echo "  → 保存しませんでした（security が失敗した）。"
      fi ;;
    *) echo "  → 飛ばしました。" ;;
  esac
  echo
done

if [ "$changed" = 1 ]; then
  echo "保存しました（値は表示しません）。エージェントには値を伝えないでください。"
else
  echo "何も保存していません。"
fi
echo "確かめるには：bash $0 --status、または node $(cd "$(dirname "$0")/.." && pwd)/ds-sync.mjs doctor（有無だけを出す）"
