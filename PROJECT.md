# 導入先の設定（ひな形）

汎用の説明は [README.md](README.md) にあります。このファイルは、**導入先ごとに決めたこと**を書く台帳のひな形です。作業フォルダ（`DS_SYNC_HOME`、既定 `~/ds-sync`）にコピーし（`cp PROJECT.md ~/ds-sync/`）、`<…>` を導入先の値に置き換えて使います。照合の動きを変える値は作業フォルダの `platforms.json` と、照合を動かす環境の環境変数にあり、このファイルはそれを人（と LLM）が読むための台帳です（ds-sync は読まない）。作業フォルダを作り直すときは、ここに書いた値から `platforms.json` を書き直せます。

## 1. 対象

| 項目 | 値 | 設定する場所 |
|---|---|---|
| Figma のファイル | `<fileKey>`（`<ファイル名>`） | `platforms.json` の `fileKey`・`fileUrl` |
| 照合から外す Figma のページ | `<例：Icons>` | `platforms.json` の `skipPages` |
| 照合を動かす環境 | `<例：macOS（<だれの・どの Mac>）で動かすエージェント>`（Linux でもよい。トークンをキーチェーンに置けるのは macOS だけ） | — |
| スキルのフォルダ | `<例：~/.claude/skills/ds-sync>`（配布元のリポジトリの `skills/ds-sync/` をコピーしたもの。版：`<commit か日付>`） | — |
| 作業フォルダ | `<例：~/ds-sync（既定）>` | 環境変数 `DS_SYNC_HOME`（既定以外のとき） |

| プラットフォーム（`id`） | リポジトリ | 表示名（`name`） | 場所（`dir`。無ければ作業フォルダの `.platforms/<id>`） | テンプレートの場所 | コードの読み方（`codeCheck`） | 許容リスト |
|---|---|---|---|---|---|---|
| `<例：react>` | `<owner/repo>` | `<React>` | `<例：なし / ~/src/react-ds>` | `<src/figma/**>` | `typescript` | `<ds-sync.allow.json>` |
| `<例：swift>` | `<owner/repo>` | `<SwiftUI>` | `<なし>` | `<code-connect/**>` | `swift-source`（`minimumAccessLevel`：`<既定 public / internal>`） | `<ds-sync.allow.json>` |

## 2. 照合のしかたと間隔

| 項目 | 値 |
|---|---|
| 起動のしかた | `<例：エージェントの予約実行でスキルを毎時動かす / 手で動かす>` |
| 必ず照合する（`run --full`）間隔 | `<例：月に 1 回、テンプレートや許容リストを変えた後>` |
| 結果の使い方 | `<例：要約を Slack に流す / Notion を見る / マージの判定には使わない>` |
| `pr-check` を使うか | `<使う（どの場面で） / 使わない>` |
| 定期の照合の `doctor` | `<通信の確認も含める（既定） / --offline にする（通信を減らす。届かない・トークンが違うは run の失敗で分かる）>` |

`run` は、変化が無ければ Figma の REST API を 2 回と `git ls-remote` を呼ぶだけで終わり、作業フォルダのファイルは何も書き換えません（動いている間の `.run.lock` だけは作って消す）。定期の照合ではその前に `doctor` も動くので、通信の確認を含めると Figma の REST API は 1 回の起動で合わせて 3 回です（Notion を使うなら Notion の API も 1 回。README の 9.1）。ライブラリを公開していない編集と、commit していない変更は「変化」に入らないので、`--full` の間隔を延ばすほど気づくのが遅れます。

## 3. 結果の出し先

| 出し先 | 使う / 使わない | 値 |
|---|---|---|
| `run` の要約（標準出力。スキルが報告にする） | 使う | `<報告をどこに渡すか>` |
| Notion のデータソース | `<使う / 使わない>` | 親ページ：`<URL>`。データソースの ID は `notion-setup` が `platforms.json` の `notion.dataSourceId` に書く。列は README の 9.3 |
| GitHub Issue | `<使う / 使わない>` | `node <スキルのフォルダ>/sync/ds-sync.mjs issues` を手順に入れる。起票先：`<各リポジトリ>`。ラベル `ds-sync` |
| LLM による見直し（第 2 段階。配布物には無い。足すなら README の 11.2） | `<足す / 足さない>` | 判定には影響させない（report・Notion に書かず、ルールの結果を上書きしない） |

## 4. 照合の状態

照合の状態は作業フォルダの `state/` に残り、commit しません（README の 0）。作業フォルダが消えると、次の `run` は初回の扱いになります（全部を照合し、今あるずれはすべて「増えた」扱い。Notion は同期キーで差分を更新するので困らない）。

| 項目 | 値 |
|---|---|
| 作業フォルダを消す・移すときの決まり | `<例：Mac を替えたら作業フォルダを作り直し、一度 run --full する>` |

## 5. 環境変数（トークン）

すべて、個人に紐づかないもの（組織・プランのトークン、インテグレーション、GitHub App など）を使います。照合を動かすマシンで、人が自分のターミナルで `bash <スキルのフォルダ>/sync/scripts/set-tokens.sh` を実行してトークンのファイル（既定 `~/.config/ds-sync/tokens.env`。作業フォルダの外）に保存するか、`--store keychain` でキーチェーンに保存するか、環境変数（シークレットの機能）に置きます（README の 9.2）。値はこのファイルに書きません。

| 名前 | 中身 | 置く場所（ファイル / キーチェーン / 環境変数） | 状態 |
|---|---|---|---|
| `FIGMA_TOKEN` | Figma のプランアクセストークン（REST API 用。`file_content:read`・`library_content:read`） | 照合を動かす環境 | `<設定済み / 未設定>` |
| `NOTION_TOKEN` | Notion の内部インテグレーションのトークン | 照合を動かす環境（Notion を使うとき） | `<…>` |
| `CHECKOUT_TOKEN`（任意） | private リポジトリの Contents: Read | 照合を動かす環境（git の認証で足りるなら不要） | `<…>` |
| `DS_SYNC_GITHUB_TOKEN`（任意） | 各リポジトリの Issues: Read and write | 照合を動かす環境（Issue を使うとき） | `<…>` |
| `FIGMA_ACCESS_TOKEN` | Figma のプランアクセストークン（Figma CLI 用。Code Connect の公開・取り消し） | 公開する人・環境 | `<…>` |

## 6. 許容リストの方針

- 許容リストは最小にする。Figma かコードを直して対応させられるものは直す。
- 残すものは、部品ごとに理由を書く。追加はレビューする。
- `<導入先で決めた例外の方針があれば書く>`

## 7. 導入先に固有の事情（あれば）

- `<例：コードを生成スクリプトで作っている場合、生成物を手で直さない、など>`
- `<例：SwiftUI はアプリの中の部品なので minimumAccessLevel を internal にした、など>`
- `<例：導入先で書いたずれ方のパターンのテスト（作業フォルダの tests/patterns.mjs）の対象>`
