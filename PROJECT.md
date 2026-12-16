# 導入先の設定（ひな形）

汎用の説明は [README.md](README.md) にあります。このファイルは、**導入先ごとに決める値**を書くためのひな形です。照合役のリポジトリ（のルートか `sync/`）にコピーし、`<…>` を導入先の値に置き換えてください。照合の動きを変える値は `sync/platforms.json` と、照合を動かす環境の環境変数にあり、このファイルはそれを人（と LLM）が読むための台帳です。

## 1. 対象

| 項目 | 値 | 設定する場所 |
|---|---|---|
| Figma のファイル | `<fileKey>`（`<ファイル名>`） | `sync/platforms.json` の `fileKey`・`fileUrl` |
| 照合から外す Figma のページ | `<例：Icons>` | `sync/platforms.json` の `skipPages` |
| 照合役のリポジトリ | `<owner/repo>`（`sync/` を置く。置き方 `<A：照合役だけ / B：既存のリポジトリに同居>`） | — |
| 照合を動かす環境 | `<例：macOS で動かすエージェント（スキル）>`（Swift を照合するなら Xcode も） | — |

| プラットフォーム（`id`） | リポジトリ | 表示名（`name`） | 場所（`dir`。無ければ `.platforms/<id>`） | テンプレートの場所 | コードの読み方（`codeCheck`） | 許容リスト |
|---|---|---|---|---|---|---|
| `<例：react>` | `<owner/repo>` | `<React>` | `<例：. / なし>` | `<src/figma/**>` | `typescript` | `<ds-sync.allow.json>` |
| `<例：swift>` | `<owner/repo>` | `<SwiftUI>` | `<なし>` | `<code-connect/**>` | `swift-symbolgraph`（`symbolGraph`：`api/<Module>.symbols.json`） | `<ds-sync.allow.json>` |

## 2. 照合のしかたと間隔

| 項目 | 値 |
|---|---|
| 起動のしかた | `<例：エージェントのスキルを毎日 9:00 に動かす / 手で動かす>` |
| 必ず照合する（`run --full`）間隔 | `<例：月に 1 回、テンプレートや許容リストを変えた後>` |
| 結果の使い方 | `<例：要約を Slack に流す / Notion を見る / マージの判定には使わない>` |
| `pr-check` を使うか | `<使う（どの場面で） / 使わない>` |

`run` は、変化が無ければ Figma の REST API を 2 回呼ぶだけで終わります。ライブラリを公開していない編集と、commit していない変更は「変化」に入らないので、`--full` の間隔を延ばすほど気づくのが遅れます。

## 3. 結果の出し先

| 出し先 | 使う / 使わない | 値 |
|---|---|---|
| `run` の要約（標準出力・`sync/state/run-summary.json`） | 使う | `<要約をどこに渡すか>` |
| Notion のデータソース | `<使う / 使わない>` | データソースの ID（`NOTION_DATA_SOURCE_ID`）。列は README の 9.3 |
| GitHub Issue | `<使う / 使わない>` | `node sync/ds-sync.mjs issues` を手順に入れる。起票先：`<各リポジトリ>`。ラベル `ds-sync` |
| LLM の仕分け（任意） | `<使う / 使わない>` | 判定には影響させない |

## 4. 照合の状態（`sync/state/`）の残し方

| 項目 | 値 |
|---|---|
| 残し方 | `<照合役のリポジトリに commit する / 実行環境に残す>`（README の 10.5） |
| commit するなら | `<だれが・いつ（run の後にスキルが）・push するか>` |

## 5. 環境変数（トークン）

すべて、個人に紐づかないもの（組織・プランのトークン、インテグレーション、GitHub App など）を使い、照合を動かす環境の環境変数（シークレットの機能）に置きます。

| 環境変数 | 中身 | 置く場所 | 状態 |
|---|---|---|---|
| `FIGMA_TOKEN` | Figma のプランアクセストークン（REST API 用。`file_content:read`・`library_content:read`） | 照合を動かす環境 | `<設定済み / 未設定>` |
| `NOTION_TOKEN`・`NOTION_DATA_SOURCE_ID` | Notion のインテグレーションとデータソース | 照合を動かす環境（Notion を使うとき） | `<…>` |
| `CHECKOUT_TOKEN`（任意） | private リポジトリの Contents: Read | 照合を動かす環境（git の認証で足りるなら不要） | `<…>` |
| `DS_SYNC_GITHUB_TOKEN`（任意） | 各リポジトリの Issues: Read and write | 照合を動かす環境（Issue を使うとき） | `<…>` |
| `FIGMA_ACCESS_TOKEN` | Figma のプランアクセストークン（Figma CLI 用。Code Connect の公開・取り消し） | 公開する人・環境 | `<…>` |

## 6. 許容リストの方針

- 許容リストは最小にする。Figma かコードを直して対応させられるものは直す。
- 残すものは、部品ごとに理由を書く。追加はレビューする。
- `<導入先で決めた例外の方針があれば書く>`

## 7. 導入先に固有の事情（あれば）

- `<例：コードを生成スクリプトで作っている場合、生成物を手で直さない、など>`
- `<例：Swift の部品を変えたら、だれが symbol graph を作り直して commit するか>`
- `<例：導入先で書いたずれ方のパターンのテスト（sync/test/patterns.mjs）の対象>`
