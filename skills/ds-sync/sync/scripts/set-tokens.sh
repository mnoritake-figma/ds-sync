#!/bin/bash
# ds-sync のトークンを保存する。保存先は 2 通り：
#   ファイル（既定）   ~/.config/ds-sync/tokens.env（環境変数 DS_SYNC_TOKENS_FILE で変えられる）。権限 600、フォルダ 700
#   キーチェーン       macOS のログインキーチェーン（サービス名 ds-sync、アカウント名＝環境変数の名前）
# 自分のターミナルで実行する（エージェントには実行させない。値をエージェントに渡さないため）。
#
#   bash <スキルのフォルダ>/sync/scripts/set-tokens.sh                          ファイルに保存する（項目ごとに値を聞く）
#   bash <スキルのフォルダ>/sync/scripts/set-tokens.sh --store keychain         キーチェーンに保存する（macOS）
#   bash <スキルのフォルダ>/sync/scripts/set-tokens.sh --status                 ファイルとキーチェーンに、各トークンがあるかだけを出す
#   bash <スキルのフォルダ>/sync/scripts/set-tokens.sh --delete <名前>          ファイルから 1 つ消す（--store keychain ならキーチェーンから）
# 保存と --delete は端末が無いと止まる（エージェントのシェルからは保存も削除もできない）。--status は端末が無くても動く。
#
# ファイルのとき：値は read -s（画面に出さない）で受け取り、すぐに printf（bash の組み込み）でファイルに書いて
# 変数から消す。値はコマンドラインの引数（ps で見えるもの）にも、外部のコマンドの引数にも、シェルの履歴・ログにも
# 載らない。同じ名前の行は置き換える（一時ファイル（600）に書いてから mv。ほかの行は残す）。空の入力なら飛ばす。
# キーチェーンのとき：値の入力は security 自身に任せる（add-generic-password の -w を最後に付けると、security が
# 画面に出さずに入力を求める。man security の推奨のやり方）。値はこのスクリプトの変数にも残らない。
# ds-sync は「環境変数 → ファイル → キーチェーン」の順に読む（sync/lib/tokens.mjs）。
# DS_SYNC_KEYCHAIN=0 ならキーチェーンを見ない（ds-sync と同じ）。
set -euo pipefail

SERVICE="ds-sync"
NAMES=(FIGMA_TOKEN NOTION_TOKEN CHECKOUT_TOKEN DS_SYNC_GITHUB_TOKEN)
DEFAULT_FILE="~/.config/ds-sync/tokens.env"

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

USAGE="使い方: bash $0 [--store file|keychain] [--status | --delete <名前>]"
die() { echo "$*" >&2; exit 2; }
known() { local n; for n in "${NAMES[@]}"; do [ "$n" = "$1" ] && return 0; done; return 1; }

# ---- arguments
store="file"; action="save"; target=""
while [ $# -gt 0 ]; do
  case "$1" in
    --store) [ $# -ge 2 ] || die "$USAGE"; store="$2"; shift 2 ;;
    --store=*) store="${1#--store=}"; shift ;;
    --status) action="status"; shift ;;
    --delete) [ $# -ge 2 ] || die "消す名前を指定してください: ${NAMES[*]}"; action="delete"; target="$2"; shift 2 ;;
    -h|--help) echo "$USAGE"; exit 0 ;;
    *) die "$USAGE" ;;
  esac
done
case "$store" in file|keychain) ;; *) die "--store は file か keychain です。$USAGE" ;; esac

# ---- the file: the path as given (for messages) and resolved (~ expanded, relative to here)
FILE_SPEC="${DS_SYNC_TOKENS_FILE:-$DEFAULT_FILE}"
case "$FILE_SPEC" in
  "~") FILE="$HOME" ;;
  "~/"*) FILE="$HOME/${FILE_SPEC#\~/}" ;;
  /*) FILE="$FILE_SPEC" ;;
  *) FILE="$PWD/$FILE_SPEC" ;;
esac
DIR="$(dirname "$FILE")"
DIR_SPEC="$(dirname "$FILE_SPEC")"

# Permission bits as octal (GNU stat first: BSD stat -f means something else there).
mode_of() { stat -c %a "$1" 2>/dev/null || stat -f %Lp "$1" 2>/dev/null || echo "?"; }
# Readable by group or others? (the 2nd or 3rd octal digit has the read bit 4)
loose() { local m; m="$(mode_of "$1")"; [ "$m" = "?" ] && return 1; m="${m: -3}"; (( (8#$m & 8#044) != 0 )); }
# Presence only: a line "NAME=<something>" (the same as ds-sync: trimmed, quotes around the value removed).
# grep gets the file's path and a pattern with the name, never a value; its output goes to /dev/null.
in_file() {
  [ -f "$FILE" ] || return 1
  grep -Eq "^[[:space:]]*$1[[:space:]]*=[[:space:]]*(\"[^\"]|'[^']|[^[:space:]\"'])" "$FILE" 2>/dev/null
}
# Every line except the ones for NAME, into a new file (used for replace and delete).
without() { grep -Ev "^[[:space:]]*$1[[:space:]]*=" "$FILE" || [ $? -eq 1 ]; }

# ---- the keychain
keychain_off_reason() {
  [ "${DS_SYNC_KEYCHAIN:-}" = "0" ] && { echo "DS_SYNC_KEYCHAIN=0 なので見ない"; return 0; }
  [ "$(uname -s)" = "Darwin" ] || [ "${DS_SYNC_KEYCHAIN:-}" = "1" ] || { echo "macOS ではないので使えない"; return 0; }
  command -v security >/dev/null 2>&1 || { echo "security コマンドが無い"; return 0; }
  return 1
}
# Presence only: without -w, security prints the item's attributes, never the password (and they go to /dev/null).
in_keychain() { security find-generic-password -s "$SERVICE" -a "$1" >/dev/null 2>&1; }

# The agent's shell has no terminal: saving and deleting are for a person in their own terminal only
# (--status, which shows presence only, works anywhere).
need_terminal() {
  if [ ! -t 0 ] || [ ! -t 1 ]; then
    die "このスクリプトは、自分のターミナル（Terminal.app など）で実行してください。エージェントには実行させず、トークンの値もエージェントに渡さないでください。"
  fi
}

need_keychain() {
  local why
  if why="$(keychain_off_reason)"; then
    die "キーチェーンは使えません（$why）。ファイルに保存するなら --store を付けずに実行してください。"
  fi
}

# ---- --status
if [ "$action" = "status" ]; then
  echo "ds-sync のトークン。値は表示しません（ds-sync は 環境変数 → ファイル → キーチェーン の順に読む）。"
  echo
  if [ -f "$FILE" ]; then
    note="権限 $(mode_of "$FILE")"
    if [ ! -O "$FILE" ]; then note="$note。持ち主が自分ではない。作り直してください"; fi
    if loose "$FILE"; then note="$note。本人以外も読める：chmod 600 $FILE_SPEC"; fi
    if loose "$DIR"; then note="$note。フォルダを本人以外も読める：chmod 700 $DIR_SPEC"; fi
    echo "ファイル（$FILE_SPEC。$note）"
  else
    echo "ファイル（$FILE_SPEC。まだ無い）"
  fi
  for n in "${NAMES[@]}"; do
    if in_file "$n"; then echo "  $n: 保存あり"; else echo "  $n: 無し"; fi
  done
  echo
  if why="$(keychain_off_reason)"; then
    echo "キーチェーン（$why）"
  else
    echo "キーチェーン（サービス名 $SERVICE）"
    for n in "${NAMES[@]}"; do
      if in_keychain "$n"; then echo "  $n: 保存あり"; else echo "  $n: 無し"; fi
    done
  fi
  exit 0
fi

# ---- --delete
if [ "$action" = "delete" ]; then
  known "$target" || die "消す名前を指定してください: ${NAMES[*]}"
  if [ "$store" = "keychain" ]; then
    need_keychain
    need_terminal
    if in_keychain "$target"; then
      security delete-generic-password -s "$SERVICE" -a "$target" >/dev/null 2>&1
      echo "$target をキーチェーンから消しました。"
    else
      echo "$target はキーチェーンに保存されていません。"
    fi
    exit 0
  fi
  need_terminal
  if ! in_file "$target" && ! grep -Eq "^[[:space:]]*$target[[:space:]]*=" "$FILE" 2>/dev/null; then
    echo "$target はファイル（$FILE_SPEC）に保存されていません。"
    exit 0
  fi
  [ -O "$FILE" ] || die "$FILE_SPEC の持ち主が自分ではないので書き換えません。"
  umask 077
  tmp=""
  trap '[ -n "$tmp" ] && rm -f "$tmp"' EXIT
  tmp="$(mktemp "$DIR/.tokens.env.XXXXXX")"
  without "$target" > "$tmp"
  chmod 600 "$tmp"
  mv -f "$tmp" "$FILE"; tmp=""
  echo "$target をファイル（$FILE_SPEC）から消しました。"
  exit 0
fi

# ---- save. Interactive only: the agent's shell has no terminal, so it cannot run this part (that is intended).
need_terminal

if [ "$store" = "keychain" ]; then
  need_keychain
  cat <<'EOF'
ds-sync のトークンを、この Mac のキーチェーン（ログインキーチェーン）に保存します。
- 項目ごとに「保存しますか」と聞きます。y で保存（上書き）、Enter で飛ばします（今の値はそのまま）。
- y のあと、security が値の入力を求めます。トークンを貼り付けて Enter（画面には出ません。確認のため 2 回聞かれることがあります）。
- トークンをチャット（エージェント）に貼らないでください。貼ってしまったら、そのトークンは無効にして作り直してください。

EOF
  changed=0
  for n in "${NAMES[@]}"; do
    if in_keychain "$n"; then now="保存あり"; else now="無し"; fi
    echo "■ $n（今：$now）"
    describe "$n"
    read -r -p "  保存しますか？ [y/N] " answer
    case "$answer" in
      y|Y|yes|YES)
        # -w is the last option: security asks for the value itself, without echo (it is never in argv).
        if security add-generic-password -U -s "$SERVICE" -a "$n" -l "ds-sync $n" -w; then
          if in_keychain "$n"; then echo "  → 保存しました（値は表示しません）。"; changed=1; else echo "  → 保存を確かめられませんでした。もう一度実行してください。"; fi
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
  exit 0
fi

# ---- save to the file
umask 077
if [ -e "$FILE" ]; then
  [ -f "$FILE" ] || die "$FILE_SPEC がファイルではありません。"
  [ -O "$FILE" ] || die "$FILE_SPEC の持ち主が自分ではないので書き換えません。消すか、DS_SYNC_TOKENS_FILE で別の場所にしてください。"
  if loose "$FILE"; then chmod 600 "$FILE"; echo "（$FILE_SPEC を本人以外も読めたので、権限を 600 にしました）"; fi
fi
if [ ! -d "$DIR" ]; then
  mkdir -p "$DIR"
  chmod 700 "$DIR"
fi

cat <<EOF
ds-sync のトークンを、ファイル $FILE_SPEC に保存します（権限 600。フォルダ $DIR_SPEC は 700）。
- 項目ごとに値を聞きます。トークンを貼り付けて Enter（画面には出ません）。何も入れずに Enter なら飛ばします（今の値はそのまま）。
- トークンをチャット（エージェント）に貼らないでください。貼ってしまったら、そのトークンは無効にして作り直してください。
- このファイルは平文です。作業フォルダの外に置き、Mac なら FileVault（ディスクの暗号化）を使ってください。

EOF

tmp=""
trap '[ -n "$tmp" ] && rm -f "$tmp"' EXIT
changed=0
for n in "${NAMES[@]}"; do
  if in_file "$n"; then now="保存あり"; else now="無し"; fi
  echo "■ $n（今：$now）"
  describe "$n"
  value=""
  read -rs -p "  値（画面には出ません。Enter だけなら飛ばす）: " value || value=""
  echo
  if [ -z "$value" ]; then
    unset value
    echo "  → 飛ばしました。"
    echo
    continue
  fi
  tmp="$(mktemp "$DIR/.tokens.env.XXXXXX")"
  {
    if [ -f "$FILE" ]; then without "$n"; else echo "# ds-sync のトークン（set-tokens.sh が書く）。エージェントに読ませない・値を見せない。権限は 600 のままにする。"; fi
    printf '%s=%s\n' "$n" "$value"
  } > "$tmp"
  unset value
  chmod 600 "$tmp"
  mv -f "$tmp" "$FILE"; tmp=""
  if in_file "$n"; then echo "  → 保存しました（値は表示しません）。"; changed=1; else echo "  → 保存を確かめられませんでした。もう一度実行してください。"; fi
  echo
done
if loose "$DIR"; then echo "注意：フォルダ $DIR_SPEC を本人以外も読めます。chmod 700 $DIR_SPEC で直してください。"; fi

if [ "$changed" = 1 ]; then
  echo "保存しました（値は表示しません）。エージェントには値を伝えないでください。このファイル（$FILE_SPEC）をエージェントに読ませないでください。"
else
  echo "何も保存していません。"
fi
echo "確かめるには：bash $0 --status、または node $(cd "$(dirname "$0")/.." && pwd)/ds-sync.mjs doctor（有無だけを出す）"
