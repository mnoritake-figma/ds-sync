# ds-sync：Code Connect のマッピングを一括取得し、静的に監査する照合役

Figma のデザインシステムの部品と、各リポジトリの **Code Connect のテンプレート**と、**実装コード**の 3 つがずれていないかを、**ルールだけで**突き合わせる仕組みです。判定に MCP も LLM も使わず、Node.js のコマンドとして動き、トークンは個人に紐づかないものを使います。照合は `node sync/ds-sync.mjs run` の 1 コマンドで決定的に動き（変化が無ければすぐ終わる）、エージェントのスキル（[12.3](#123-エージェントのスキルで使う)）から起動する想定です。定期的に回したいときは、そのスキルを定期的に動かします。動かせる状態かは `node sync/ds-sync.mjs doctor` で確かめます。実行環境は macOS（Swift を照合するなら Xcode）を前提にしています。

このリポジトリは、ds-sync を**別のプロジェクトにそのまま持っていくための配布用**です。照合のコード（`sync/`）、エージェントのスキル（`skills/`）、各リポジトリに置くもののひな形（`templates/`）が入っています。導入先ごとに決める値（Figma のファイル、対象のリポジトリ、結果の出し先、トークン、照合の状態の置き場所）は、ひな形の [`sync/platforms.example.json`](sync/platforms.example.json) と [`PROJECT.md`](PROJECT.md) に書きます。

この README は、**ds-sync を導入する人**と、**その人が中身を読ませる LLM** の両方に向けて書いています。何を・どの順に・どのファイルでしているかを、カスタマイズに必要な粒度で説明します。

> **LLM に読ませるとき**：この README と `sync/platforms.json`（まだ無ければ `sync/platforms.example.json`）、`sync/lib/` の全ファイルを渡し、「この README の『カスタマイズの勘所』に沿って、〇〇を変えたい。触るファイルと変更点を挙げて」と頼むと、変更の場所を特定しやすくなります。判定の中身を変えるときは、`sync/test/` も一緒に渡し、テストの期待値も直すよう頼んでください。照合を実行させるときは、`skills/` のスキルと [9. 実行のしかたとトークン](#9-実行のしかたとトークン) を渡してください。

---

## 目次

0. [このリポジトリの中身と、導入先のどこに置くか](#0-このリポジトリの中身と導入先のどこに置くか)
1. [何を解決するか](#1-何を解決するか)
2. [用語](#2-用語)
3. [全体の流れ](#3-全体の流れ)
4. [入力と出力のファイル](#4-入力と出力のファイル)
5. [コマンドと環境変数](#5-コマンドと環境変数)
6. [処理の中身（ファイルごと）](#6-処理の中身ファイルごと)
7. [判定のルール（要対応になるもの）](#7-判定のルール要対応になるもの)
8. [許容リスト](#8-許容リスト)
9. [実行のしかたとトークン](#9-実行のしかたとトークン)
10. [初回セットアップ](#10-初回セットアップ)
11. [カスタマイズの勘所](#11-カスタマイズの勘所)
12. [テスト・エージェントのスキル](#12-テストエージェントのスキル)
13. [限界と推定している点](#13-限界と推定している点)
14. [設計の判断（なぜこうしたか）](#14-設計の判断なぜこうしたか)
15. [CI で使う場合の補足](#15-ci-で使う場合の補足)

---

## 0. このリポジトリの中身と、導入先のどこに置くか

```
.
├─ README.md                     この説明
├─ PROJECT.md                    導入先の値を書くひな形（人が読むための台帳）
├─ sync/                         照合のコード → 照合役の場所（リポジトリのルート）に sync/ として置く
│  ├─ ds-sync.mjs                コマンドの入り口
│  ├─ lib/                       処理の本体（6）
│  ├─ scripts/                   補助（各リポジトリの取得・許容リストの案・公開ログの読み取り）
│  ├─ platforms.example.json     設定のひな形 → sync/platforms.json にコピーして値を書く
│  ├─ package.json・package-lock.json
│  └─ test/                      fixture だけで動くテスト（導入先の DS に依存しない）
├─ skills/                       エージェントのスキル（12.3）
├─ templates/                    各プラットフォームのリポジトリに置くもののひな形
│  ├─ allowlist.json             許容リスト → 各リポジトリに置く（8）
│  └─ swift/scripts/             SwiftUI のリポジトリに置く：
│                                  symbol-graph.sh（公開 API を書き出す。Mac で人が実行する）
│                                  swift-code-connect.cjs（テンプレートだけを読む Code Connect の CLI の入り口）
└─ .gitignore
```

含めていないもの：

- `sync/platforms.json`：導入先の値なので、`platforms.example.json` をコピーして作る（[10.2](#102-導入先の値を決めて書く)）。
- `sync/state/`（snapshot・report・publish-index）：初回の照合で作られる。前回との比較に使うので、導入先が残し方を決める（[10.5](#105-照合の状態stateの残し方を決める)）。
- 定期実行・PR のマージの判定の仕組み（CI のワークフローなど）：いつ照合し、結果を何に使うかは導入先が決める。CI に載せるときの補足は [15](#15-ci-で使う場合の補足)。
- ライセンス：導入する組織で決めて足す。

**照合役（hub）**は、`sync/` を置いて照合を実行する場所です。git のリポジトリにしておくと、照合の状態（`sync/state/`）の履歴が残り、ある時点の状態を基準にした比較（`pr-check --baseline-ref`）もできます。置き方は 2 通りあります。

| 置き方 | すること | 向いているとき |
|---|---|---|
| A. 照合役だけのリポジトリにする（おすすめ） | このリポジトリを複製して照合役にする（`sync/` と `skills/` はそのまま）。各プラットフォームのリポジトリは `.platforms/<id>` に取ってくる | プラットフォームが複数あり、どれにも寄せたくない |
| B. 既存の DS のリポジトリ（例：React）に同居させる | そのリポジトリのルートに `sync/`（と `skills/`）をコピーする。`platforms.json` のそのプラットフォームに `"dir": "."` を書く | リポジトリを増やしたくない |

どちらでも、`sync/` は**リポジトリのルート直下**に置きます（基準の読み方（`git show <ref>:sync/state/…`）と、`.platforms/` の場所が `sync/` の場所を前提にしているため）。

## 1. 何を解決するか

| 課題 | ds-sync のやり方 |
|---|---|
| MCP で部品を 1 つずつ問い合わせると、トークンを大量に使い、LLM の判断なので結果が揺れる | Code Connect のマッピングの正はリポジトリのテンプレートなので、**公式 CLI でまとめて読む**。Figma の部品は **REST API でまとめて取る**。判定は**ルール**で行うので、同じ入力なら必ず同じ結果になる |
| REST API を使うと個人のトークンになる | **プランアクセストークン**（Figma の組織・プランに属するトークン）を、照合を動かす環境の環境変数に置く |
| エージェントが判定すると、結果が揺れ、個人名義の書き込みになる | エージェントはコマンドを起動して要約を読むだけで、判定はルールが行う。Notion・Issue への書き込みは、個人に紐づかないトークン（インテグレーション・GitHub App など）で行う |
| テンプレートの書き方（三項演算子、対応表の直書きなど）で検知が漏れる | テンプレートを構文で読まず、**Figma の全状態で実際に実行して記録する** |
| どこまでが「わざと」の差分か分からない | **許容リスト**に理由付きで書く。書いていない差分はすべて「ずれ」（迷ったら止める） |

前提にしている考え方は 3 つです。

- **決定的であること**：LLM に判断させない。入力（Figma の定義・テンプレート・コード・許容リスト）が同じなら、結果も同じ。
- **迷ったら止めること**：読めない・実行できない・対応が分からないものは、すべて「ずれ」にする。止めないのは、許容リストに理由があるものだけ。
- **正を 1 か所に置くこと**：マッピングの正はリポジトリのテンプレート、Figma の正は Figma のファイル、コードの正は型（コンパイラ）。ds-sync はどれも書き換えず、比べて知らせるだけ（Code Connect の公開は別のワークフロー）。

## 2. 用語

| 用語 | 意味 |
|---|---|
| 照合役（hub） | `sync/` を置き、照合を実行して結果（`sync/state/`）を残す場所（リポジトリ） |
| 部品 | Figma の component（または component set）。ノード ID（例 `12:345`）で識別する |
| property | Figma の component property。VARIANT / BOOLEAN / TEXT / INSTANCE_SWAP / SLOT |
| テンプレート | Code Connect のパーサー不使用のテンプレート（`*.figma.ts` など）。`figma.code\`…\`` でコード例の文字列を返す JavaScript |
| プラットフォーム | 照合する 1 リポジトリ（React・React Native・SwiftUI など）。`sync/platforms.json` に並べる |
| 状態 | Figma の property の値の 1 つの組み合わせ（例 `Size=Small, State=Hover, Has Icon=true`） |
| snapshot | Figma から取った部品の定義とレイヤーの記録（`sync/state/figma-snapshot.json`） |
| report | 照合の結果（`sync/state/report.json`）。次の照合・`pr-check` の基準にもなる |
| 要対応 / ずれ | 許容リストに無い不一致（issue）がある状態 |
| 参考（note） | 要対応にはしないが、Notion に「参考:」として出す情報 |
| 許容リスト | 「ずれではあるが、わざとそうしている」項目と理由の台帳 |
| ラチェット | 基準（前回の照合結果）より不一致が**増えた**ときだけ失敗にする見方（`pr-check`・`run --fail-on-new-drift`） |

## 3. 全体の流れ

```
きっかけ（導入先が決める）
  エージェントのスキルを動かす（手で／定期的に）、または人が node sync/ds-sync.mjs run を打つ
                                                              ▼
node sync/ds-sync.mjs run（照合役で。macOS で動かす想定）
  0. 続けられるか   ：platforms.json・依存・FIGMA_TOKEN（だめなら終了コード 2。詳しくは doctor）
  1. 変化を見る     ：Figma の公開日時（REST 2 回）と、各リポジトリの commit を、前回の記録と比べる
                      → どちらも変わっていなければ「変化なし」で終わる（--full なら必ず進む。初回は必ず進む）
  2. 取ってくる     ：--repo で渡していない・dir を書いていないリポジトリを .platforms/<id> に（main。依存も入れる）
  3. snapshot       ：Figma REST で部品の property 定義と入れ子のレイヤーを取得 → sync/state/figma-snapshot.json
  4. check          ：各プラットフォームについて
                      テンプレートを集める（公式 CLI の parseRawFile）
                      → Figma の全状態で実行して記録（node:vm ＋ figma のモック）
                      → コードの API を読む（TypeScript の型チェッカー / Swift の symbol graph）
                      → ルールで比較し、許容リストを当てる → sync/state/report.json
  5. notion         ：NOTION_TOKEN・NOTION_DATA_SOURCE_ID があれば、変わった行だけ更新（--no-notion で飛ばす）
  6. 要約           ：件数、前回から増えたずれ・解消したずれ、Notion を書いたか → 標準出力と sync/state/run-summary.json
  ※ commit・push はしない。sync/state の残し方は導入先が決める（10.5）

必要なときに（任意）
  issues      ：要対応を各リポジトリの Issue にする（同じ不一致は二重に作らない。解消したら閉じる）
  pr-check    ：あるブランチ・作業中の変更で、基準（前回の照合結果）より不一致が増えたか（ラチェット）
  parse-check ：公式 CLI の parse の結果と、ds-sync が読んだテンプレートが一致するか（公開されるものの確認）

各プラットフォームのリポジトリで人がすること（ds-sync の外）
  Code Connect の公開：figma connect publish（公開のログは scripts/ui-mappings.mjs で読める）
  SwiftUI：Swift の部品（公開 API）を変えたら、Mac で scripts/symbol-graph.sh を実行して api/<Module>.symbols.json を作り直し、commit
```

## 4. 入力と出力のファイル

### 4.1 `sync/platforms.json`（設定の中心）

`sync/platforms.example.json` をコピーして作ります。`<…>` の形の値が残っていると、ds-sync はどのコマンドも始めずに止まります（`lib/config.mjs`）。

```jsonc
{
  "fileKey": "Figma のファイルキー",                 // https://www.figma.com/design/<ここ>/…
  "fileUrl": "https://www.figma.com/design/<fileKey>", // Notion・Issue のリンクに使う
  "skipPages": ["Icons"],                            // 任意。照合から外す Figma のページ（既定は ["Icons"]）
  "platforms": [
    {
      "id": "react",                     // 内部の ID。--repo <id>=<dir>、pr-check の --platform、report のキー
      "name": "React",                   // 表示名。Notion の列名にもなる
      "repo": "owner/repo",              // そのリポジトリ（取得・Issue の起票先）
      "figmaConfig": "figma.config.json",// Code Connect の設定（include・label・language など）
      "allowlist": "ds-sync.allow.json", // 許容リストの場所（リポジトリからの相対パス）
      "codeCheck": "typescript",         // コード側の読み方。"typescript" か "swift-symbolgraph"
      "symbolGraph": "api/X.symbols.json",// swift-symbolgraph のときだけ。commit してある symbol graph
      "dir": "."                         // 任意。照合役のリポジトリの中にあるとき、その場所（照合役のルートから。置き方 B なら "."）
    }
  ]
}
```

- `$` で始まるキーはコメントとして読み飛ばします。
- 各プラットフォームのリポジトリを読む場所は、次の順で決まります（`lib/config.mjs` の `platformDirs`）。
  1. コマンドの `--repo <id>=<dir>`（今のディレクトリから。最優先）
  2. `platforms.json` の `"dir"`（照合役のルートから。照合役と同じリポジトリにテンプレートがあるなら `"."`）
  3. CI で、`repo` が動いているリポジトリと同じなら、照合役のルート（[15](#15-ci-で使う場合の補足)）
  4. それ以外は `.platforms/<id>`（照合役のルートから。`run` と `checkout-platforms.mjs` がここに取ってくる）

  `dir` を書いたプラットフォーム（と 3 のもの）は取ってきません。
- 別の設定ファイルで試すときは、環境変数 `DS_SYNC_CONFIG` にそのパスを渡します（テストはこれで fixture の設定を読む）。

### 4.2 各リポジトリにあるもの

| ファイル | 役割 |
|---|---|
| `figma.config.json` | Code Connect の設定。`include` に一致するファイルがテンプレートとして集められる |
| テンプレート（`*.figma.ts` など） | 先頭のコメントの `url=`（Figma のノード）・`component=`（コードの部品名）・`source=`（コードのファイル）と、`export default` の本体。ds-sync はこれを CLI で読む。**コード側まで照合するのは**、`source=` が `https://github.com/<platforms.json の repo>/blob/<ブランチ>/<パス>` の形でそのファイルがあり、コード例の一番外側の要素が `component=` の部品のときだけ（それ以外は Figma ↔ テンプレートだけを照合する） |
| 許容リスト | [8. 許容リスト](#8-許容リスト)。ひな形は `templates/allowlist.json` |
| Swift の場合：symbol graph（`api/<Module>.symbols.json`） | Mac で `templates/swift/scripts/symbol-graph.sh` を実行し、`swift package dump-symbol-graph` を絞ったもの。Swift の部品を変えたら作り直して commit する。ds-sync はこれを読むだけ |

### 4.3 `sync/state/figma-snapshot.json`（形式 2）

```jsonc
{
  "fileKey": "…", "source": "rest", "format": 2, "fetchedAt": "ISO 時刻",
  "components": {
    "12:345": {
      "name": "Tag",
      "key": "公開キー",
      "props": { "Scheme": { "type": "VARIANT", "options": ["Brand", "Danger", …] }, "Label": { "type": "TEXT" }, … },
      "hash": "property 定義（と名前）だけのハッシュ。見た目の変更では変わらない",
      "published": true,                       // false = ライブラリ未公開（テンプレートが指しているので読んだ）
      "variants": ["Scheme=Brand, State=Default", …],     // component set のとき
      "layers": [ { "type": "INSTANCE", "name": "Icon", "component": "12:400", "componentName": "Icon", "variants": […]? },
                  { "type": "TEXT", "name": "Label" } ],
      "layersHash": "layers と variants のハッシュ",
      "renamedFrom": "古い名前（ノード ID が同じで名前が変わったとき）"
    }
  }
}
```

- `props` の正規化と `hash` は `lib/figma.mjs` の `normalizeProperties`・`makeComponent`。色・余白・既定値は含めない。
- `layers` は、部品ごと・variant ごとに「名前で探せるレイヤー」（インスタンスとテキスト）。フレームの中は探し、入れ子のインスタンスの中には入らない（`layersOf`）。
- 対象は、公開済みの部品と、公開していなくてもテンプレートが指している部品。`platforms.json` の `skipPages`（既定は Icons）のページの部品は除く。

### 4.4 `sync/state/report.json`

```jsonc
{
  "checkedAt": "ISO 時刻", "snapshotSource": "rest", "snapshotFetchedAt": "…",
  "platforms": {
    "react": {
      "platform": "react", "label": "React", "cliVersion": "1.4.9",
      "counts": { "in_sync": 40, "drift": 2, "unmapped": 5, "orphan": 0 },   // 数は例
      "results": {
        "12:345": {
          "name": "Button", "status": "in_sync",           // in_sync | drift | unmapped | orphan
          "template": "src/figma/…/Button.figma.ts", "component": "Button",
          "issues": [ { "kind": "code_prop_unmapped", "prop": "tone", … } ],   // 要対応
          "allowed": [ { "prop": "href", "side": "code", "category": "code-only", "reason": "…" } ],
          "notes": [ { "kind": "figma_prop_unjudged", "prop": "Icon", "reason": "single_value" } ],
          "run": { "mode": "all" | "pairwise", "states": 144, "total": 144, "failed": 0 },
          "fingerprint": "issues の指紋（Issue の更新の判定に使う）"
        }
      }
    }
  }
}
```

`status` の意味：`in_sync`＝一致、`drift`＝要対応、`unmapped`＝そのプラットフォームにテンプレートが無い、`orphan`＝テンプレートの指すノードが Figma に無い。

### 4.5 `sync/state/publish-index.json`

`{ ノード ID: 最後に公開した日時 }`。`run`（と `poll`）が前回と比べ、変化が無ければ照合を飛ばします。

### 4.6 `sync/state/run-index.json`・`run-summary.json`

`run` が書きます。`run-index.json` は前回の run の各リポジトリの commit（と `platforms.json` の中身のハッシュ `$config`）で、次の run の「変化なし」の判定に使います。`run-summary.json` は直近の run の要約（照合したか・理由・件数・前回から増えたずれ（`added`）と解消したずれ（`resolved`）・Notion を書いたか・snapshot の取得日時）で、エージェントやほかの道具が読む形です。

### 4.7 state や platforms.json が無いとき

導入した直後の振る舞いです。初回セットアップ（[10](#10-初回セットアップ)）はこの順序に沿っています。

| 無いもの | コマンド | 振る舞い |
|---|---|---|
| `sync/platforms.json` | `doctor` 以外 | 「`platforms.example.json` をコピーして値を書く」と出して終了コード 2 |
| `platforms.json` に `<…>` が残っている | `doctor` 以外 | 残っている項目を並べて終了コード 2（`doctor` は要対応として 1） |
| `publish-index.json`・`run-index.json` | `run`・`poll` | 初回として照合まで進む。記録を書く |
| `figma-snapshot.json` | `snapshot` | `FIGMA_TOKEN` があれば作る。無ければ「初回は `FIGMA_TOKEN` が要る」と出して止まる（`run` は始める前に止まる） |
| `figma-snapshot.json` | `check`・`notion` | 「先に snapshot を実行」と出して止まる |
| `report.json` | `notion`・`issues` | 「先に check を実行」と出して止まる |
| `--baseline-ref` の commit の `sync/state` | `pr-check` | 「一度照合して `sync/state` をその ref に commit するか、`--baseline-ref` を外す」と出して止まる |
| report に、そのプラットフォームの結果が無い（プラットフォームを足した直後） | `pr-check`・`run` | 基準が空なので、今ある要対応がすべて「増えた」扱いになる。足したら先に一度 `run` する |

## 5. コマンドと環境変数

`node sync/ds-sync.mjs <command> [options]`

| コマンド | すること | 主なオプション |
|---|---|---|
| `doctor` | 動かせる状態かを確かめ、項目ごとに OK / 要対応 / 飛ばした と直し方を出す（[9.1](#91-実行のしかた)）。必須の項目が要対応なら終了コード 1 | `--repo <id>=<dir>`、`--offline`（通信しない） |
| `run` | 変化を見て、あれば 取得 → snapshot → check →（notion）→ 要約。commit はしない（[9.1](#91-実行のしかた)） | `--full`（必ず照合）、`--no-notion`、`--fail-on-new-drift`（増えたずれがあれば 1）、`--repo <id>=<dir>` |
| `poll` | Figma の公開日時を前回と比べ、標準出力の最後の行に `changed=true` / `changed=false` | — |
| `snapshot` | Figma REST から snapshot を作る（トークンが無く、前回の snapshot があれば何もしない） | `--repo <id>=<dir>`（テンプレートが指すノードも読むため。省くと 4.1 の順で探す）、`--from-captures <file,…>`（REST の代わりに保存済みの応答から作る） |
| `check` | 全プラットフォームを照合し、report を書く。場所が無いプラットフォームは飛ばす | `--repo <id>=<dir>`、`--snapshot <file>`（state を触らずに別の snapshot で照合）、`--dry-run` |
| `pr-check` | 1 プラットフォームを照合し、基準の report より増えた不一致があれば終了コード 1 | `--platform <id>`、`--dir <dir>`、`--baseline-repo <dir>`、`--baseline-ref <ref>`（無ければ作業ツリーの state） |
| `parse-check` | 公式 CLI の `figma connect parse` の結果と、ds-sync が読んだテンプレートが一致するか（数・重複・ラベル・リンク先・JS の一致） | `--platform <id>`、`--dir <dir>`、`--parsed <file>` |
| `notion` | report を Notion のデータソースに書く | — |
| `issues` | report の要対応を Issue にする・閉じる | `--platform <id>` |

終了コード：0 = 正常（`check`・`run` はずれがあっても 0）、1 = `pr-check`・`parse-check`・`run --fail-on-new-drift` の不一致、または実行中の失敗、2 = 設定・環境の誤り（platforms.json が無い・ひな形のまま、依存が無い、`run` で FIGMA_TOKEN が無い）。

補助のスクリプト（`sync/scripts/`）：

| スクリプト | すること |
|---|---|
| `checkout-platforms.mjs [--out <dir>] [--install] [--codecheck <kind>] [--pair-branch <b>]` | `platforms.json` のリポジトリ（`dir` を書いたものを除く）を `.platforms/<id>`（`--out` で変えられる）に main の浅い clone で取ってくる。標準出力の最後の行に、ds-sync.mjs に渡せる `--repo` の引数を出す。`--install` は package-lock.json があれば `npm ci`。`--pair-branch` は、同じ名前のブランチがあればそれを取る（照合役と各リポジトリを同時に変えるときの確認用） |
| `draft-allowlist.mjs [--repo <id>=<dir> …]` | 今のずれから許容リストの案を `sync/proposals/` に作る（[8](#8-許容リスト)） |
| `ui-mappings.mjs <publish.log> [--repo <owner/name>]` | 公開のログから「Figma の画面で付けた接続」を拾って一覧にする（トークンと `--repo` があれば Issue にもする） |

| 環境変数 | 使うコマンド | 中身 |
|---|---|---|
| `FIGMA_TOKEN` | run・poll・snapshot・doctor | Figma の REST API 用トークン（読み取り：`file_content:read`・`library_content:read`） |
| `NOTION_TOKEN`・`NOTION_DATA_SOURCE_ID` | run・notion・doctor | Notion のインテグレーションのトークンと、データソースの ID |
| `DS_SYNC_GITHUB_TOKEN`（または `GITHUB_TOKEN`） | issues・ui-mappings | Issue を起票するトークン（Issues: Read and write） |
| `CHECKOUT_TOKEN` | run・checkout-platforms・doctor | 他の private リポジトリを読むトークン（無ければ `GITHUB_TOKEN`、それも無ければ git の設定のまま。パスワードの入力は待たずに失敗する） |
| `DS_SYNC_BASELINE_REPO`・`DS_SYNC_BASELINE_REF` | pr-check | 基準を読むリポジトリと ref（オプションの代わり） |
| `DS_SYNC_STATE_LIMIT` | check | 全組み合わせで回す状態数の上限（既定 256。超えたらペアワイズ） |
| `DS_SYNC_CONFIG` | すべて | `sync/platforms.json` の代わりに読む設定ファイル（テスト・手元の確認用） |
| `DS_SYNC_STATE_DIR` | すべて | `sync/state/` の代わりに使う状態のフォルダ（テスト・試しの照合用） |

CI で動かすときだけ使う環境変数は [15](#15-ci-で使う場合の補足)。

## 6. 処理の中身（ファイルごと）

```
sync/
├─ ds-sync.mjs              コマンドの入り口（doctor / run / poll / snapshot / check / pr-check / parse-check / notion / issues）。
│                           続けられるか（設定・依存）を見てから、コマンドを読み込む
├─ platforms.example.json   設定のひな形（4.1）。sync/platforms.json にコピーして使う
├─ lib/
│  ├─ config.mjs            platforms.json を読む（DS_SYNC_CONFIG・ひな形の値の検出・各リポジトリの場所）
│  ├─ doctor.mjs            doctor と、run の始める前の確認（Node の標準と git だけで動く）
│  ├─ runner.mjs            run：変化の判定（decide）・取得・照合・Notion・要約（run-summary）
│  ├─ commands.mjs          poll・snapshot・check・pr-check・parse-check・notion・issues の本体
│  ├─ baseline.mjs          pr-check の基準（ある commit の sync/state を git show で読む）
│  ├─ checkout.mjs          各リポジトリの取得（浅い clone）と、commit の読み取り（ls-remote・log）
│  ├─ figma.mjs             Figma REST：公開一覧・snapshot・レイヤー・ハッシュ・差分・改名の引き継ぎ
│  ├─ templates.mjs         テンプレートを集める・実行して manifest を作る・許容リストを読む
│  ├─ run/
│  │  ├─ cli.mjs            公式 CLI（@figma/code-connect）の parseRawFile と React のヘルパーを読み込む
│  │  ├─ states.mjs         Figma の property 定義から状態を列挙（全組み合わせ / ペアワイズ）
│  │  ├─ figma-mock.mjs     テンプレートが使う figma API のモック。読み取りを記録する
│  │  ├─ execute.mjs        node:vm の別コンテキストで、1 状態 1 秒まで実行する
│  │  └─ read-output.mjs    出力のコード例を公開のパーサーで読む（TSX / tree-sitter-swift）
│  ├─ code/
│  │  ├─ index.mjs          コード側の入り口。codeCheck の種類ごとに reader を選ぶ
│  │  ├─ typescript.mjs     TypeScript の型チェッカーで props を読む（React・RN）
│  │  ├─ swift-symbolgraph.mjs  symbol graph から init の引数・enum の case を読む（SwiftUI）
│  │  └─ imports.mjs        テンプレートの imports が実在するか（TS のモジュール解決 / Swift のモジュール名）
│  ├─ check.mjs             判定（ルール）・文言・ラチェット（issueKey・regressions）
│  ├─ parse-check.mjs       CLI の parse の結果との突き合わせ
│  ├─ notion.mjs            Notion の行を作る・更新する・片付ける
│  ├─ issues.mjs            Issue の起票・更新・クローズ
│  └─ ui-mappings.mjs       publish のログから「Figma の画面で付けた接続」を拾って Issue にする
├─ scripts/
│  ├─ checkout-platforms.mjs  platforms.json のリポジトリを .platforms/<id> に取ってくる（run が中で同じことをする）
│  ├─ draft-allowlist.mjs   今のずれから許容リストの案を作る
│  └─ ui-mappings.mjs       publish のログを読む補助（公開した後に人が動かす）
├─ state/                   snapshot・report・publish-index・run-index・run-summary（照合が作る。残し方は導入先が決める。配布物には無い）
└─ test/                    テスト（12. テスト）
```

### 6.1 Figma の読み取り（`lib/figma.mjs`）

1. `fetchPublished`：`GET /v1/files/:key/component_sets` と `GET /v1/files/:key/components` の 2 回で、公開済みの部品と公開日時を取る。set の中の variant は除き、set として数える。`skipPages` のページは除く。
2. `fetchSnapshot`：公開済みの部品と、テンプレートが指す未公開の部品を、`GET /v1/files/:key/nodes?ids=…` で 20 件ずつ（depth なし＝レイヤーまで）読む。
3. 部品ごとに `makeComponent`（property の正規化とハッシュ）、`variantKeysOf`（variant の一覧）、`layersOf`（名前で探せるレイヤー）を作る。
4. `carryRenames`：前回の snapshot と比べ、ノード ID が同じで名前が変わったものに `renamedFrom` を付ける。
5. `diffSnapshots`：前回との差分（追加・削除・property の変化・レイヤーの変化（`structure`）・改名）を Summary に出す。

### 6.2 テンプレートを集める（`lib/templates.mjs`・`lib/run/cli.mjs`）

1. `collectTemplates`：`figma.config.json` の `include`・`exclude` でファイルを集め、公式 CLI の `parseRawFile` で読む。`figma connect parse` と同じ処理なので、**Figma に公開される内容と同じもの**が得られる（ヘッダーの url・component・source、`documentUrlSubstitutions` の置換、実行する JavaScript）。
2. `nodeIdOf`：url からノード ID を取り出す。同じノードを指すテンプレートが 2 つあれば `duplicate_template`。
3. `buildManifest`：各テンプレートを全状態で実行し（6.3〜6.5）、コード側の API（6.6）と合わせて、判定に渡す形（manifest）にする。

### 6.3 状態を作る（`lib/run/states.mjs`）

- `figmaDimensions`：snapshot の property 定義から「次元」を作る。VARIANT は全選択肢、BOOLEAN は true・false、TEXT は空文字と空でない文字、INSTANCE_SWAP は代表の 1 つ、SLOT は中身ありと空。テンプレートが入れ子のレイヤーの property を読んだら（`findInstance(…).getEnum`）、その対応表のキーも次元に加える。
- `enumerateStates`：全組み合わせが上限（`DS_SYNC_STATE_LIMIT`、既定 256）以下なら全部。超えたら、どの 2 つの値の組も 1 回は通るペアワイズに、「全部オン」「全部オフ」から 1 つずつ変えた状態を足す。`run.mode` に記録する。
- 「出力に効いているか」（`figma_prop_unused`）を判定するため、ある property の値**だけ**が違う状態の組を必ず作る（ペアワイズのときは、覆う状態から 1 つずつ変えた状態も回す）。

### 6.4 実行とモック（`lib/run/execute.mjs`・`lib/run/figma-mock.mjs`）

- `runnableSource`・`compileTemplate`：CLI のテストにある実行の約束（`require('figma')` だけ使える、最後の `export default` を `return` にした関数）に合わせて JavaScript を組み立て、`node:vm` の `Script` にする。JavaScript として読めなければ、その部品の `template_error`（ほかの部品は続ける）。
- `executeTemplate`：別の V8 コンテキストで、1 状態 1 秒まで実行する。例外・時間切れ・モックに無い API（`MockUnsupported`）は `template_error`。
- `makeFigma`：テンプレートが使う `figma` オブジェクトを作る。`figma.selectedInstance` の `getEnum`・`getBoolean`・`getString`・`getInstanceSwap`・`getSlot`、`findInstance`・`findText`・`findConnectedInstances`・`findLayers`、`figma.properties.children`、`figma.code`、`figma.helpers.*` など。
  - **読み取りを記録する**：メソッド・property 名・そのときの値・対応表のキー・キーがあったか。「Figma の property を読んでいるか」「対応表に Figma の値がすべてあるか」は、この記録で判定する。
  - renderProp などのヘルパーは、CLI の `dist/react/parser_template_helpers.js` の関数をそのまま使う（作り直さない）。
  - 入れ子のレイヤーは snapshot の `layers` から探し、見つかったインスタンスで読む property は、その部品の snapshot の定義で確かめる。

### 6.5 出力を読む（`lib/run/read-output.mjs`）

- `figma.code` の結果（コード例の文字列）を、React・RN は TypeScript の `createSourceFile`（TSX）、SwiftUI は tree-sitter-swift で読む。
- 状態ごとに、一番外側の要素（呼び出し）の名前、書いた props（引数ラベル）と値、子要素があるかを記録する。読めなければ `template_output_unreadable`。

### 6.6 コード側（`lib/code/*`）

- 対象は、`source=` がそのプラットフォームの `repo` の GitHub の URL で、ファイルがあり、出力の一番外側の要素が `component=` のテンプレート（`lib/templates.mjs` の `buildManifest`）。`source=` が別のリポジトリを指していると、コードは照合しない。
- `index.mjs` の `READERS` が、`platforms.json` の `codeCheck` で reader を選ぶ。どの reader も同じ形を返す：`{ [templateId]: { status, props: { [名前]: Set<値> | null }, required, functions, own, signatures, … } }`。
- `typescript.mjs`：テンプレートの `source=` のファイルを TypeScript のプログラムとして読み、`component=` の部品の props の型を型チェッカーで解決する。props ごとに、省略できるか、受け付ける値（文字列・数値・boolean の union）、関数型か、リポジトリで宣言したものか（node_modules から継承したものでないか）、union のメンバー（判別共用体）を読む。型を読むには、そのリポジトリの依存（`npm ci`）が入っている必要がある（入っていなければ `code_unresolved` の参考になり、誤検出はしない）。
- `swift-symbolgraph.mjs`：symbol graph から、部品の型の public な `init` の引数ラベル・既定値の有無（宣言の ` = …`）・引数の型（enum ならその case、typealias はたどる、クロージャか）を読む。
- `imports.mjs`：テンプレートの `imports` を、React・RN はリポジトリと同じモジュール解決（package.json の types / main、`figma.config.json` の `importPaths`、tsconfig の `paths`）で探し、名前がその export にあるかを型チェッカーで確かめる。Swift はモジュール名を確かめる。

### 6.7 判定（`lib/check.mjs`）

`checkPlatform({ snapshot, manifest })` が部品ごとに判定し、`issues`・`allowed`・`notes` に振り分けます。ルールは [7](#7-判定のルール要対応になるもの)。`describeIssue` が日本語の文言を作り、Notion と Issue に使います。

### 6.8 ラチェット（`check.mjs` の `issueKey`・`regressions`、`commands.mjs` の `prCheckCommand`）

- `issueKey`：不一致を見分ける値。種類・prop・値・side・欠けた状態（`when`）・メッセージを含む。同じ種類でも別の prop なら別物。
- `regressions(baseline, current)`：基準になく、今の照合にあるものを返す。1 件でもあれば pr-check は終了コード 1。
- 基準（report と snapshot）は `--baseline-ref` の commit から `git show` で読む（読めなければ止める。作業ツリーの report には戻らない）。`--baseline-ref` が無ければ、作業ツリーの `sync/state` を基準にする（CI での既定は [15](#15-ci-で使う場合の補足)）。
- `run` の「増えたずれ」「解消したずれ」も、同じ `regressions` で前回の report と比べる（`lib/runner.mjs` の `compareReports`）。

### 6.9 出力（`notion.mjs`・`issues.mjs`・`ui-mappings.mjs`・`parse-check.mjs`）

- **Notion**：1 行 = 1 部品。列は [9.3](#93-notion-に作るデータ項目出し先に-notion-を使うとき)。同期キー（行の内容のハッシュ）が変わった行だけ更新する。人が書く列（担当・メモ）には触らない。
- **Issue**：要対応の部品ごとに、そのプラットフォームのリポジトリに 1 件（ラベル `ds-sync`）。本文の目印 `<!-- ds-sync:<id> -->` で既存の Issue を探し、指紋（fingerprint）が変われば本文を更新、解消したら閉じる。
- **ui-mappings**：`figma connect publish` は、Figma の画面で手作業で付けた接続を上書きせず警告だけ出す。その警告を読み、部品をまとめて Issue にする（アイコンは `*.figma.batch.json` で見分ける）。
- **parse-check**：CLI の parse の結果と、ds-sync が読んだテンプレートの数・重複・ラベル・言語・リンク先・実行する JavaScript が一致するかを見る（公開されるものと照合したものが同じであることの確認）。

## 7. 判定のルール（要対応になるもの）

**Figma ↔ テンプレート**

| 種類 | 条件 |
|---|---|
| `unaccounted` | Figma の property を、テンプレートがどの状態でも読んでいない（許容リストに無い） |
| `figma_prop_unused` | 読んではいるが、その値だけが違う状態どうしで、出力（コード・入れ子の参照・imports・metadata）が一度も変わらない |
| `missing_prop` | テンプレートが読む property が Figma に無い（入れ子のインスタンスで読んだものは、その部品の定義で確かめ、`layer` を付ける） |
| `type_mismatch` | 読み方の種類が違う（VARIANT を getString で読む など） |
| `option_added` / `option_removed` | Variant の値とテンプレートの対応表が合わない |
| `missing_layer` | テンプレートが名前で探すレイヤーが、どの状態にも無い（一部の variant にだけあるもの、slot の中身は除く） |
| `component_renamed` | ノード ID が同じで Figma の部品名が変わった（許容リストの `$renamed` で解消） |
| `orphan` | テンプレートの指すノードが Figma に無い |

**テンプレート ↔ コード**

| 種類 | 条件 |
|---|---|
| `code_prop_unmapped` | コンポーネント自身が宣言した props（Swift は public init の引数）を、どの状態でも渡していない。関数型・`key`・`ref`・node_modules から継承したもの・型が undefined だけのものは数えない |
| `code_required_missing` | 省略できない props を、ある状態で渡していない（TEXT が空の状態は除く）。欠けた状態を `when` に残す |
| `code_prop_missing` | 渡している prop がコードに無い（似た名前の prop があれば候補を付ける） |
| `code_value_missing` | 渡している値をコードが受け付けない |
| `code_root_mismatch` | コード例の一番外側の要素が、テンプレートの部品と違う（許容リストの `$roots` に無い） |
| `import_missing` | imports の名前・モジュールが無い |
| `code_export_missing` / `source_missing` | 部品の書き出し・リンク先のファイルが無い |

**テンプレートそのもの・許容リスト**

| 種類 | 条件 |
|---|---|
| `template_error` | 実行できない状態がある（読めない JavaScript、例外、時間切れ、モックに無い API） |
| `template_output_unreadable` | 出力のコード例を構文として読めない |
| `duplicate_template` | 同じノードを指すテンプレートが複数ある |
| `stale_allow` | 許容した項目が、Figma・コードにもう無い。キーがどの部品にも当たらない。`$roots` の要素をもう出していない |
| `allow_pending_resolved` | 「Figma の対応待ち」の props に対応する property が Figma にできた |
| `allow_invalid` | 許容リストの書き方の誤り |
| `template_removed`（pr-check・run の増えたずれのみ） | 基準では接続していた部品のテンプレートが消えた |

**参考（要対応にしない）**：`code_value_extra`（コードの方が値が多い）、`code_unresolved`（依存が入っていない）、`code_prop_function_skipped`、`code_prop_other_signature`（使っていない union のメンバー・init）、`code_required_unjudged`（`{...props}` の展開などで判定しなかった状態）、`code_not_compared`、`import_unresolved`、`allow_unneeded`、`figma_prop_unjudged`（判定しなかった Figma の property。全状態で例外、値が 1 つだけ、比べる組が無い）。

**誤報を避けるための決まり**

- 一部の状態だけで例外になる部品は、最後まで動いた状態で判定する。全状態で失敗したときだけ「使っていない」の判定を止める（その部品は `template_error` で要対応）。
- union の props（init が複数）は、テンプレートが書いた props を受け取れる形のうち、渡していない props が一番少ない形で判定する。
- 必須の判定は、状態ごとに union のメンバーか init のどれか 1 つで呼べれば一致。

## 8. 許容リスト

各プラットフォームのリポジトリに置き、場所を `platforms.json` の `allowlist` に書きます。最初は `templates/allowlist.json`（中身は `$comment` だけ）をコピーして空のまま照合し、直せないずれだけを足します。部品ごとに書き、キーは Figma の部品名・テンプレートの component 名・ノード ID のどれでも構いません。

```jsonc
{
  "$comment": "自由なコメント（$ で始まるキーは読み飛ばす）",
  "Tag": {
    "State": "Hover は実行時の状態で表すため（Figma の property を扱わない理由）",
    "$code": {
      "testID": { "category": "code-only", "reason": "テスト用の ID" },
      "size": { "category": "pending-figma", "reason": "Figma に Size がまだ無い", "figmaProperty": "Size" },
      "style": "文字列だけなら code-only"
    },
    "$roots": { "Chip": "ラベルが無いときは Chip だけを出すため" },
    "$renamed": "古い Figma の部品名（改名を確認したとき）"
  }
}
```

- **区分**：`code-only`（コードにしか無く、Figma に出す予定もない）、`pending-figma`（Figma の対応待ち。`figmaProperty`、省略時は似た名前の property が Figma にできたら `allow_pending_resolved`）。
- **全部品に効く書き方は無い**：`"*"` などは効かず、`stale_allow` になる。テンプレートから引数が消えたことを隠さないため。
- **許容リストそのものも監査する**：古い項目・当たらないキー・誤った区分はずれになる。
- `node sync/scripts/draft-allowlist.mjs [--repo <id>=<dir> …]` で、今のずれから案（理由の下書き・区分、人が見るべき点は `$review`）を `sync/proposals/` に作れる。案は各リポジトリに書き込まないので、人が見て写す。よく出る props の理由（`KNOWN`）と、許容せずテンプレートで直すもの（`TEMPLATE_FIXES`）の表は、汎用の例だけが入っているので、導入先の DS に合わせて育てる。

## 9. 実行のしかたとトークン

### 9.1 実行のしかた

**前提**：macOS でエージェント（または人）が照合役のルートからコマンドを動かします。Node.js 20 以上（推奨 22）と git が要ります。Swift のプラットフォームを照合するなら、symbol graph を作るために Xcode（Swift）と jq も要ります（照合そのものは、commit 済みの symbol graph を読むだけ）。

ふだんは 2 つのコマンドだけを使います（エージェントのスキルもこの 2 つを動かす）。

```sh
npm ci --prefix sync --ignore-scripts   # 初回と、sync/package-lock.json を変えたとき
node sync/ds-sync.mjs doctor            # 動かせる状態か（設定・依存・各リポジトリ・環境変数・通信・state）を一覧にする
node sync/ds-sync.mjs run               # 変化があれば照合し、要約を出す（変化が無ければすぐ終わる）
```

**`doctor [--repo <id>=<dir> …] [--offline]`** は、次を確かめて項目ごとに「OK / 要対応 / 飛ばした」と直し方を出します。必須の項目が要対応なら終了コード 1。トークンは**有無だけ**を出し、値は出しません。

| 項目 | 確かめること |
|---|---|
| Node.js | 20 以上か |
| platforms.json | あるか、ひな形の値が残っていないか、必須の項目（fileKey・各プラットフォームの id・name・repo・figmaConfig・codeCheck、swift-symbolgraph なら symbolGraph） |
| 依存 | `npm ci --prefix sync` で入るもの（@figma/code-connect・typescript・tree-sitter・tree-sitter-swift） |
| 各リポジトリ | `--repo`・`dir`・`.platforms/<id>` のどれかが手元にあるか。あれば figma.config.json・許容リスト・（Swift なら）symbol graph・（TypeScript なら）node_modules。無ければ `git ls-remote` で取得できるか |
| 環境変数 | FIGMA_TOKEN（必須）、NOTION_TOKEN と NOTION_DATA_SOURCE_ID（両方あるか、両方ないか） |
| 通信（`--offline` で飛ばす） | Figma の REST API にトークンで届くか（公開済みの一覧を 1 回読む）、Notion のデータソースが読めるか。プロキシや許可リストで止められていれば、その旨と「実行環境で api.figma.com・api.notion.com への通信を許可する」を出す |
| 照合の状態 | `sync/state/` に前回の結果があるか（無ければ「次の run が初回の照合になる」。要対応にはしない） |

**`run [--full] [--no-notion] [--fail-on-new-drift] [--repo <id>=<dir> …]`** は、[3](#3-全体の流れ) の 0〜6 を順に行います。

- **変化の見方**：Figma はライブラリの公開日時（`state/publish-index.json`）、各リポジトリは commit（`state/run-index.json`。取ってくるものは `git ls-remote` の main、手元のものは `sync/state` を除いてそのフォルダに触れた最後の commit）と `platforms.json` の中身を、前回の run の値と比べます。どれも同じなら照合しません。公開していない Figma の編集と、手元の commit していない変更は「変化」に入らないので、ときどき（例：月に 1 回、テンプレートや許容リストを手で変えた後）は `--full` で回します。
- **要約**：プラットフォームごとの件数、前回の report と比べて新しく増えたずれ（`regressions`）と解消したずれ、Notion を更新したか、使った snapshot の取得日時を、標準出力と `state/run-summary.json`（機械で読む形）に出します。前回の report が無い初回は、今あるずれをすべて「増えた」として数えます。
- **終了コード**：照合を終えたら、ずれがあっても 0（記録が役目）。`--fail-on-new-drift` を付けたときだけ、増えたずれがあれば 1。設定・環境の誤り（platforms.json・依存・FIGMA_TOKEN）は 2。照合の途中の失敗（通信・clone など）は 1。
- **書くもの**：`sync/state/`（figma-snapshot・report・publish-index・run-index・run-summary）と `.platforms/`。**commit・push はしない**（[10.5](#105-照合の状態stateの残し方を決める)）。
- **定期的に回す**：スキルを定期的に動かします（実行環境のスケジュールの機能を使う）。変化が無ければ Figma の API を 2 回呼ぶだけで終わるので、短い間隔でも負担は小さいです。間隔は導入先が決め、[PROJECT.md](PROJECT.md) に書きます。

`run` の中身を 1 つずつ動かすこともできます（[5](#5-コマンドと環境変数)。`poll` → `snapshot` → `check` → `notion`。取ってくるのは `node sync/scripts/checkout-platforms.mjs --install`）。

**変更を確かめる（任意）**：ブランチや作業中の変更で、前回の照合より不一致が増えていないかを見ます（マージの判定に使うかどうかは導入先が決める）。

```sh
# 比べる側（ブランチ）を checkout したディレクトリを --dir に。基準は照合役の作業ツリーの sync/state
node sync/ds-sync.mjs pr-check --platform <id> --dir <checkout したディレクトリ>
# 基準を、照合役のリポジトリのある commit の sync/state にする（state を commit している場合）
node sync/ds-sync.mjs pr-check --platform <id> --dir <dir> --baseline-ref <ref（例：main）>
```

**公開される内容を確かめる（任意）**：各プラットフォームのリポジトリで、公式 CLI の parse の結果と ds-sync が読んだテンプレートを突き合わせます。

```sh
npx figma connect parse --outFile .code-connect/parsed.json --exit-on-unreadable-files   # SwiftUI は node scripts/swift-code-connect.cjs connect parse …
node <照合役>/sync/ds-sync.mjs parse-check --platform <id> --dir .
```

**Code Connect の公開**は ds-sync の外で、各リポジトリで人が `figma connect publish` します。公開のログ（`… 2>&1 | tee publish.log`）を `node <照合役>/sync/scripts/ui-mappings.mjs publish.log` に渡すと、Figma の画面で付けた接続（publish が上書きしないもの）を一覧にします（`--repo <owner/name>` とトークンがあれば Issue にもする）。

**SwiftUI の symbol graph**：Swift の部品（公開 API）を変えたら、Swift のリポジトリで（Mac で）`scripts/symbol-graph.sh <Module>`（`templates/swift/scripts/` からコピーしたもの）を実行して `api/<Module>.symbols.json` を作り直し、commit します。照合役はそのファイルを読むだけなので、作り直すまでは古い API で照合されます。

### 9.2 トークン（実行環境の環境変数。すべて個人に紐づかないもの）

エージェントを動かす環境（またはコマンドを打つシェル）の環境変数に置きます。実行環境のシークレットの機能があればそれを使い、ファイルに書くなら commit しません（`.env` は `.gitignore` 済み）。ds-sync はトークンの値を出力しません。

| 環境変数 | 中身 | 使うもの | 要否 |
|---|---|---|---|
| `FIGMA_TOKEN` | Figma のプランアクセストークン（REST API 用、読み取り：`file_content:read`・`library_content:read`） | run・poll・snapshot・doctor | 必須 |
| `NOTION_TOKEN`・`NOTION_DATA_SOURCE_ID` | Notion のインテグレーションのトークンと、データソースの ID | run・notion・doctor | Notion を使うとき（無ければ書かない） |
| `DS_SYNC_GITHUB_TOKEN` | 各リポジトリの Issues: Read and write（`GITHUB_TOKEN` でもよい） | issues・ui-mappings | Issue を使うとき（無ければ何もしない） |
| `CHECKOUT_TOKEN` | private リポジトリの Contents: Read | run・checkout-platforms・doctor（ls-remote） | 任意（無ければ `GITHUB_TOKEN`、それも無ければ git の設定（手元の認証）のまま。予約実行で止まらないよう、パスワードの入力は待たずに失敗する） |
| `FIGMA_ACCESS_TOKEN` | Figma のプランアクセストークン（Figma CLI 用。Code Connect の公開・取り消し） | 各リポジトリでの `figma connect publish`（ds-sync の外） | 公開する人・環境 |

REST API 用のプランアクセストークンは Code Connect の書き込みができないので、公開用に Figma CLI 用のものが別に要ります。GitHub のトークンは、GitHub App のインストールトークンや組織のマシンユーザーのものなど、個人に紐づかないものにします。実行環境から外への通信が許可リストで絞られているなら、api.figma.com・api.notion.com・github.com（と npm のレジストリ）を許可します（`doctor` で確かめられる）。

### 9.3 Notion に作るデータ項目（出し先に Notion を使うとき）

ds-sync は、**列がそろったデータベースがすでにある**前提で、行を足したり更新したりするだけです（データベースそのものは作りません）。導入先で、次の列を持つデータベースを 1 つ作り、インテグレーションを接続してください。列の名前は一字一句この通りにします（`lib/notion.mjs` の `rowFor` と書き込み部分がこの名前を使う。`sync/test/outputs.mjs` がこの列で書くことを確かめている）。

| 列の名前 | 種類 | 中身 | 書く人 |
|---|---|---|---|
| `名前` | タイトル | 部品の名前（Figma の部品名） | ds-sync |
| `Node ID` | テキスト | Figma のノード ID（例 `12:345`）。**行を見分けるキー**。許容リストのキーが当たらないときは `allowlist:<キー>` | ds-sync |
| `Figma` | URL | Figma のその部品へのリンク | ds-sync |
| プラットフォームの表示名（`platforms.json` の `name`。例 `React`） | セレクト | `一致`・`要対応`・`未対応`・`Figma から削除` の 4 つの選択肢を作っておく | ds-sync |
| `差分の内容` | テキスト | 要対応の中身と「参考:」の行（1900 文字まで） | ds-sync |
| `許容した差分` | テキスト | 許容リストで許容した項目と理由 | ds-sync |
| `最終確認` | 日付 | その行の中身が最後に変わった照合の日時（中身が変わらない照合では更新しない） | ds-sync |
| `同期キー` | テキスト | 行の中身のハッシュ。変わった行だけ更新するために使う。**人は編集しない** | ds-sync |
| `担当` | ユーザー（任意） | 対応する人 | 人 |
| `メモ` | テキスト（任意） | 自由なメモ | 人 |

- プラットフォームを足したら、その表示名のセレクトの列も足す。
- 人が書く列（`担当`・`メモ`）や、ほかに足した列には、ds-sync は触らない。
- Notion の API は `Notion-Version: 2025-09-03` を使い、データソースの ID（`NOTION_DATA_SOURCE_ID`）で読み書きする。データベースの ID ではなく、そのデータベースのデータソースの ID を使う。
- インテグレーションは、データベースの親ページに接続する（「接続」から追加）。
- 許容リストのキーが当たらなくなった行（`allowlist:…`）は、キーが直るとゴミ箱に移す。

## 10. 初回セットアップ

上から順に進めます。各段の値は [PROJECT.md](PROJECT.md) に書き残しておくと、後で読む人（と LLM）が助かります。

**前提**：照合は macOS で、エージェント（または人）が照合役のルートから動かします。Node.js 20 以上（推奨 22）と git。Swift のプラットフォームを照合するなら Xcode（Swift）と jq（symbol graph を作るスクリプトが使う）。

### 10.1 照合役を用意する

1. 置き方（[0](#0-このリポジトリの中身と導入先のどこに置くか) の A か B）を決める。
   - **A**：このリポジトリを複製して照合役のリポジトリにする。
   - **B**：既存のリポジトリのルートに `sync/` と `skills/` をコピーする（`node_modules/` は持っていかない）。
2. 依存を入れて、テストが通ることを確かめる：`npm ci --prefix sync --ignore-scripts` → `npm test --prefix sync`。`sync/package.json` の `@figma/code-connect` は、各リポジトリと同じバージョンに固定する（変えたら `npm install --prefix sync` で lock も更新する）。

### 10.2 導入先の値を決めて書く

3. `cp sync/platforms.example.json sync/platforms.json` して書く（[4.1](#41-syncplatformsjson設定の中心)）：Figma の `fileKey`・`fileUrl`、照合から外すページ（`skipPages`）、プラットフォームごとの `id`・`name`・`repo`・`figmaConfig`・`allowlist`・`codeCheck`（SwiftUI なら `symbolGraph`）。使わないプラットフォームは消す。照合役のリポジトリの中にテンプレートがあるプラットフォーム（置き方 B）には `"dir": "."`（照合役のルートからの場所）を書く。それ以外は `run` が `.platforms/<id>` に取ってくる。
4. `PROJECT.md` に、決めた値（対象・照合の間隔・結果の出し先・トークン・state の残し方）を書く。

### 10.3 各プラットフォームのリポジトリに置くもの

5. `figma.config.json`（Code Connect の設定）とテンプレートを置き、`@figma/code-connect` を devDependencies に入れる（`sync/package.json` と同じバージョン）。コード側まで照合するには、テンプレートの `source=` を `https://github.com/<platforms.json の repo>/blob/<ブランチ>/<パス>` の形にする（[4.2](#42-各リポジトリにあるもの)）。
6. 許容リストを置く：`templates/allowlist.json` を `platforms.json` の `allowlist` の場所にコピーする（最初は空のまま）。
7. **SwiftUI** のリポジトリは、`templates/swift/scripts/` の `symbol-graph.sh`（実行権限を付ける）と `swift-code-connect.cjs` を `scripts/` に置く。Mac で `scripts/symbol-graph.sh <Module>` を実行し、できた `api/<Module>.symbols.json` を main に commit する。**以後、Swift の部品（公開 API）を変えたら、そのたびに Swift のリポジトリでこのスクリプトを実行して symbol graph を作り直し、commit する**（照合役はこのファイルを読むだけ）。Code Connect の parse・publish は `npx figma connect …` の代わりに `node scripts/swift-code-connect.cjs connect …` で行う。

### 10.4 外部のサービスとトークンを用意する

8. **Figma**：プランアクセストークンを 2 つ作る。REST API 用（`file_content:read`・`library_content:read`）を、照合を動かす環境の `FIGMA_TOKEN` に。Figma CLI 用（Code Connect の書き込み）を、公開する人・環境の `FIGMA_ACCESS_TOKEN` に。
9. **Notion**（使うとき）：インテグレーションを作り、[9.3](#93-notion-に作るデータ項目出し先に-notion-を使うとき) の列を持つデータベースを作って、その親ページにインテグレーションを接続する。トークンを `NOTION_TOKEN`、データソースの ID を `NOTION_DATA_SOURCE_ID` に入れる。
10. **GitHub**：各リポジトリが private なら、照合を動かす環境から clone できるようにする（`CHECKOUT_TOKEN`、または git の認証）。Issue を使うなら `DS_SYNC_GITHUB_TOKEN` を入れる。
11. 通信が許可リストで絞られている環境なら、api.figma.com・api.notion.com・github.com（と npm のレジストリ）を許可する。

### 10.5 照合の状態（state）の残し方を決める

12. `sync/state/` は、次の照合が前回と比べる（`run` の「変化なし」の判定と増えたずれ、`snapshot` の差分と改名の引き継ぎ、`pr-check` のラチェット）ために残します。**照合役のリポジトリに commit して残すか、実行環境に残すかを導入先が決め**、`PROJECT.md` に書きます（`run` は commit も push もしない）。

| 残し方 | すること | よいところ・注意 |
|---|---|---|
| 照合役のリポジトリに commit する（おすすめ） | `run` の後に `git add sync/state && git commit`（スキルの手順に入れる。push するかも導入先が決める） | 履歴が残り、別の環境・別の人が動かしても同じ基準になる。`pr-check --baseline-ref <ref>` で、ある commit の state を基準にできる |
| 実行環境に残す | エージェントを動かす環境の作業フォルダに置いたままにする（commit しない） | 手軽。環境が消えると state も消える（`run` は初回扱いで全部を照合し直し、`pr-check` は基準が無い。Notion は同期キーで差分を更新するので困らない）。`pr-check` は `--baseline-ref` を付けずに作業ツリーの state を基準にする |

### 10.6 エージェントのスキルを置く

13. `skills/` のスキルを、照合を動かすエージェントが読める場所に置く（[12.3](#123-エージェントのスキルで使う)）。

### 10.7 初回の照合

14. `node sync/ds-sync.mjs doctor` を動かし、「要対応」を直し方に沿って直す（必須の項目がすべて OK になるまで）。
15. `node sync/ds-sync.mjs run` を動かす。初回は前回の記録が無いので、変化の有無に関わらず全部を照合し、`sync/state/` を作る（今あるずれはすべて「増えた」として要約に出る）。Notion の環境変数があれば全部の行ができる。
16. 出たずれを見て、テンプレート・Figma・コードを直す。直せないものだけ、`node sync/scripts/draft-allowlist.mjs`（場所の決まりは run と同じ）の案を見て、理由付きで各リポジトリの許容リストに写す。**許容リストは最小に**する。直したら `run --full` で照合し直す。
17. 10.5 で決めたやり方で `sync/state` を残す。
18. 定期的に回すなら、スキルを定期的に動かす設定をする（[9.1](#91-実行のしかた)）。
19. プラットフォームを足したときは、`platforms.json` と Notion の列を足して `run`（`platforms.json` が変わったので照合まで進む）。そのプラットフォームで `pr-check` を使うのは、その後にする（基準にそのプラットフォームの結果が無いと、今あるずれがすべて「増えた」扱いになる）。
20. 導入先の DS に対する、ずれ方のパターンのテストを書く（[12.2](#122-導入先で書くずれ方のパターンのテスト)）。

## 11. カスタマイズの勘所

| やりたいこと | 触る場所 |
|---|---|
| プラットフォームを増やす（同じ言語） | `sync/platforms.json` に足す（`run` が `.platforms/<id>` に取ってくる。照合役の中にあるなら `dir`）。そのリポジトリに figma.config.json・許容リストを置き、Notion の列も足す |
| 新しい言語（Kotlin・Vue など）に対応する | `lib/code/<言語>.mjs` に reader を作り、`lib/code/index.mjs` の `READERS`（と imports なら `IMPORT_READERS`）に登録する。返す形は 6.6 と同じにする。出力の読み取りは `lib/run/read-output.mjs` にその言語のパーサーを足す。テンプレートのヘルパーが言語ごとにあるなら `lib/run/figma-mock.mjs` の `figma.helpers` に足す。`doctor` の確かめる項目は `lib/doctor.mjs` |
| ルールを足す・厳しさを変える | `lib/check.mjs` の `checkPlatform`（判定）・`describeIssue`（文言）・`issueKey`（ラチェットの見分け）。参考扱いにするなら `notes` に入れる。`test/run-templates.mjs`（と導入先のパターンのテスト）に、直す前に落ち直した後に通るテストを足す |
| 状態の数を変える | `DS_SYNC_STATE_LIMIT`、または `lib/run/states.mjs` の `figmaDimensions`（TEXT の代表値など） |
| モックの挙動を変える（Figma の実行系の推定を直す） | `lib/run/figma-mock.mjs`。推定している点は README の 13 に書き、テストを足す |
| Figma の別ファイル・別ページを除く | `platforms.json` の `fileKey`・`skipPages` |
| 照合の間隔 | スキルを動かすスケジュール（実行環境の機能）。ときどき `run --full` を混ぜる |
| 「変化あり」の見方を変える | `lib/runner.mjs` の `decide`（と、各リポジトリの commit の読み方は `lib/checkout.mjs` の `localHead`・`remoteHead`） |
| run の要約・記録の形 | `lib/runner.mjs`（`state/run-summary.json`） |
| Notion を使わない・列を変える | 使わないなら環境変数を入れない（`run` は書かない）か `--no-notion`。列は `lib/notion.mjs` の `rowFor` と書き込み部分（`test/outputs.mjs` の期待も直す） |
| Issue の起票先・ラベル・本文 | `lib/issues.mjs`（`LABEL`、本文の目印と指紋）。トリアージ用のラベルを足すなら、起票の `labels` に足す |
| 変更の判定（ラチェット）の基準の読み方 | `lib/baseline.mjs` の `readBaseline`・`baselineRef`、`lib/commands.mjs` の `prCheckCommand` |
| 許容リストの案の質を上げる | `scripts/draft-allowlist.mjs` の `KNOWN`・`TEMPLATE_FIXES` に、導入先の DS でよく出る props の理由を足す |
| LLM の仕分けを足す（任意） | `run` の要約の後段（スキル）に足す。入力は `state/run-summary.json` か report の `issues` だけ、出力はコメントと許容リストの案だけにし、**判定（report・終了コード）に影響させない** |

## 12. テスト・エージェントのスキル

### 12.1 含まれているテスト（fixture だけで動く）

`npm ci --prefix sync --ignore-scripts` の後、`npm test --prefix sync` で全部を回します。`sync/platforms.json` も他のリポジトリも通信も要りません（設定は `test/fixtures/platforms.json` を `DS_SYNC_CONFIG` で読み、状態は一時フォルダに書く）。

| ファイル | 中身 |
|---|---|
| `test/run-templates.mjs` | fixture（`test/fixtures/run-repo`、REST の応答の形の `rest-nodes.json`）で、テンプレートの書き方・判定の種類・許容リスト・ラチェット・PR の基準の読み方・入れ子のレイヤー・imports・改名・設定ファイルが無い／ひな形のままのときの止まり方を確かめる |
| `test/outputs.mjs` | ネットワークを使わずに（fetch を差し替えて）、Figma REST（snapshot・短い間隔の確認・`skipPages`）、Notion の行（9.3 の列・同期キー）、Issue の起票・更新・クローズ、公開ログの読み取りを確かめる |
| `test/swift-code.mjs` | Swift の symbol graph の読み取り（fixture の `SampleDS.symbols.json`） |
| `test/commands.mjs` | `doctor`（設定・依存・環境変数・通信の見分け・各リポジトリ）と `run`（初回は全部見る・変化が無ければ止まる・`--full`・Figma の公開や commit の変化・増えたずれと解消したずれ・Notion・終了コード）。fetch と git を差し替え、状態は一時フォルダに書く。トークンの値が出力に出ないことも確かめる。`notion`・`issues` をコマンドとして呼び、読み込めることも確かめる |
| `test/checkout.mjs` | 各リポジトリの取得（git を差し替える）：成功したら置き換わる・失敗しても前回の取得分が残る・`--pair-branch`、git の認証（パスワードの入力を待たない、`CHECKOUT_TOKEN` を `GITHUB_TOKEN` より先に使う、トークンを平文で引数に出さない） |

ルールを変えたら、**直す前のコードで落ち、直した後で通る**テストを必ず足してください。

### 12.2 導入先で書く、ずれ方のパターンのテスト

fixture のテストは「ds-sync の仕組みが正しいか」を見ます。「**自分の DS で、起きうるずれを ds-sync が拾うか（拾いすぎないか）**」は、導入先で、自分のリポジトリに対するテストとして書きます（自分の部品名やノード ID を使うので、このリポジトリには含めていません）。

**考え方**

- **基準は今のリポジトリの状態にして、「増えたもの」だけを見る**：`pr-check`・`run` の「増えたずれ」と同じ見方です。今あるずれ（許容しきれていないものなど）に左右されず、1 つのパターンで起こしたずれだけを確かめられます。
- **1 つのパターンで 1 か所だけ変える**：Figma 側（snapshot の property・選択肢・レイヤー名）、テンプレート側、コード側（型・enum・init）、許容リスト側、運用（テンプレートを消す・ノードが消える）のどれか 1 つ。
- **期待は「種類（kind）と prop」で書く**：文言は変わりうるので比べない。
- **拾いすぎないことも確かめる**：API が変わらないリファクタ（型を別ファイルに移す、外部ラベルと内部名を分ける、など）では、増えた不一致が 0 件であること。
- **テストはコピーの上で変える**：各リポジトリを一時ディレクトリにコピーして書き換え、元のリポジトリには触らない。TypeScript の型を読むので `node_modules` はリンクで渡す。SwiftUI のコード側のパターンは、書き換えた後に Mac で `scripts/symbol-graph.sh` を回してから照合する。
- **起きたことのあるずれから足す**：実際にあった見逃し・誤報は、まずパターンにして落ちることを確かめてから直す。

挙げておくとよいパターンの例：

| 側 | 変え方 | 期待 |
|---|---|---|
| Figma | Variant に選択肢を足す／消す | `option_added` / `option_removed` |
| Figma | property を改名する | `missing_prop`（旧名）と `unaccounted`（新名） |
| Figma | 入れ子のレイヤーの名前を変える | `missing_layer` |
| Figma | 部品名を変える（ノード ID は同じ） | `component_renamed` |
| テンプレート | 対応表から値を 1 つ消す | `option_added` |
| テンプレート | 読んだ property を出力に使わない | `figma_prop_unused` |
| テンプレート | imports のモジュール名を打ち間違える | `import_missing` |
| コード | props の名前を変える／値を消す | `code_prop_missing` / `code_value_missing` |
| コード | 省略できない props を足す | `code_required_missing` |
| 許容リスト | もう無い prop を許容したままにする | `stale_allow` |
| リファクタ | 型を別ファイルに移す（API は同じ） | 増えた不一致 0 件 |

**雛形**（`sync/test/patterns.mjs` として置き、照合役のルートで `node sync/test/patterns.mjs`。一度 `run` した後の `sync/state` と、各リポジトリ（`dir` か、`run` が取ってきた `.platforms/<id>`）を使う。照合のコードを変えたときに、手で・スキルから動かす）

```js
// 導入先の DS に対する、ずれ方のパターンのテスト。node sync/test/patterns.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkPlatform, regressions } from "../lib/check.mjs";
import { loadConfig, platformDirs } from "../lib/config.mjs";
import { buildManifest } from "../lib/templates.mjs";

const sync = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const config = loadConfig();
const snapshot = JSON.parse(fs.readFileSync(path.join(sync, "state", "figma-snapshot.json"), "utf8"));
const dirs = platformDirs(config, { hubRoot: path.resolve(sync, "..") }); // dir か .platforms/<id>
const repoOf = (id) => dirs[id];
const check = (id, dir, snap) =>
  checkPlatform({ snapshot: snap, manifest: buildManifest({ repoDir: dir, platform: config.platforms.find((p) => p.id === id), snapshot: snap }) });

let failed = 0;
/** id のリポジトリのコピーと snapshot の写しを変え、今の状態から「増えた不一致」の kind:prop を比べる。 */
function pattern(name, id, { figma, repo } = {}, expect = []) {
  const src = repoOf(id);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ds-pattern-"));
  fs.cpSync(src, dir, { recursive: true, filter: (f) => !/[\\/](node_modules|\.git|\.platforms)$/.test(f) });
  if (fs.existsSync(path.join(src, "node_modules"))) fs.symlinkSync(path.join(src, "node_modules"), path.join(dir, "node_modules"));
  const base = check(id, dir, snapshot);
  const snap = structuredClone(snapshot);
  figma?.(snap);
  repo?.({
    replace(rel, from, to) {
      const f = path.join(dir, rel);
      const text = fs.readFileSync(f, "utf8");
      if (!text.includes(from)) throw new Error(`setup: "${from}" が ${rel} に無い`);
      fs.writeFileSync(f, text.replace(from, to));
    },
  });
  const got = regressions(base, check(id, dir, snap)).flatMap((x) => x.issues.map((i) => `${i.kind}:${i.prop ?? ""}`)).sort();
  try {
    assert.deepEqual(got, [...expect].sort());
    console.log(`ok   ${name}`);
  } catch {
    failed++;
    console.log(`FAIL ${name}\n     期待 ${JSON.stringify(expect)}\n     結果 ${JSON.stringify(got)}`);
  }
  fs.rmSync(dir, { recursive: true, force: true });
}

const TAG = "12:345"; // 自分の DS の部品のノード ID

pattern("Figma: Tag の Size に XL を足す", "react", { figma: (s) => s.components[TAG].props.Size.options.push("XL") }, ["option_added:Size"]);
pattern("コード: Tag の size から small を消す", "react", {
  repo: ({ replace }) => replace("src/Tag.tsx", 'size?: "small" | "medium"', 'size?: "medium"'),
}, ["code_value_missing:size"]);
pattern("リファクタ: props の型を別名にする（受け付ける値は同じ）", "react", {
  repo: ({ replace }) => replace("src/Tag.tsx", 'size?: "small" | "medium"', "size?: TagSize"), // TagSize の宣言も足す
}, []);

process.exit(failed ? 1 : 0);
```

### 12.3 エージェントのスキルで使う

`skills/ds-sync/SKILL.md` は、エージェントが照合役を動かすときの手順書です。照合と判定は `sync/` のコマンドが行い、エージェントはコマンドを起動して結果を読み、説明と直し方の案を出すだけです（合否は決めない）。

**置き場所**：照合を動かすエージェントが読める場所に置きます。例：Claude Code なら、照合役のリポジトリの `.claude/skills/ds-sync/SKILL.md` にコピーします。スキルを登録できるほかのエージェントでも、この 1 ファイルを登録すれば使えます。

**2 つの使い方**

| 使い方 | 起動のしかた | エージェントがすること |
|---|---|---|
| 定期の照合 | スキルを定期的に動かす（エージェントの予約実行など。間隔は導入先が決める） | `doctor` で実行環境を確かめ、`run` を 1 回呼ぶ（全部見る日は `run --full`）。`state/run-summary.json` から報告を作る。`sync/state/` は導入先の決めた方法で残す（[10.5](#105-照合の状態stateの残し方を決める)）。人には質問しない |
| 手元の確認と修正 | 「ずれていないか見て」「この要対応を説明して」「直して」などと頼む | `DS_SYNC_STATE_DIR` で一時フォルダを使って `check` し（定期の照合の state を書き換えない）、ずれの種類ごとに直す場所を示す。人が選んだ場所を直し、もう一度照合する。main と比べるときは `pr-check` |

**決めておくこと**（[PROJECT.md](PROJECT.md) に書く）

- 定期の照合で、エージェントに `sync/state/` の commit・push を任せるか（任せない場合の残し方）。
- 全部見る日（`run --full`）をいつにするか。
- Notion への書き込みを定期の照合の役目にするか（しない場合は `run --no-notion`）。

**エージェントに任せないこと**（スキルに書いてある）：合否の判断、トークンの受け渡し（実行環境の環境変数に人が入れる）、許可の無い commit・push・公開・Issue の起票、`figma connect unpublish`（版によって `--dry-run` でも実際に取り消すため）。

第 2 段階の見直し（対応表の意味、許容リストの理由が今も成り立つか、など）は、スキルの中で「参考」として分けて出します。要対応の件数・Notion の照合結果の列には混ぜません。

## 13. 限界と推定している点

**検知しないもの**

- コード例の型そのもの（tsc・swift build にはかけない。名前と値だけを比べる）、式の中身（`onPress={() => {}}` は「渡している」とだけ数える）
- 既定値の変更、見た目だけの変更（色・余白・配置）
- slot の中身にしか無いレイヤー、関数で探すレイヤー（`findConnectedInstances`・`findLayers` の条件）
- ペアワイズで回す部品で、多くの property がそろったときだけ起きる違い
- 全状態で例外になっている部品の、ほかのずれ（`template_error` が出続けるので見逃しにはならない）
- ライブラリに公開していない Figma の編集と、手元の commit していない変更は、`run` の「変化あり」に入らない。`run --full` で拾う（`--full` を回す間隔を延ばすほど、気づくのが遅れる）

**モックで推定している点**（Figma 側の実行系は公開されていない）

- `figma.code` に埋め込んだ `undefined`・`null`・`false` は何も出さない
- 対応表に無い値の `getEnum`・`getBoolean` は `undefined` を返す
- 空の slot の返し方、レイヤーの探し方（フレームの中は探す、入れ子のインスタンスの中は `traverseInstances` のときだけ）
- `figma.helpers.react.*` と CLI の `_fcc_*` の対応

## 14. 設計の判断（なぜこうしたか）

- **テンプレートは構文で読まず実行する**：構文解析では、三項演算子・変数・対応表の直書き・入れ子などの書き方ごとに取りこぼしが出続ける。実行すれば書き方に依らず、結果（出した props と値、読んだ property）だけを見られる。
- **出力の型チェックをしない**：コード例は Dev Mode で見せる文字列で、確かめたいのは名前と値のずれ。型チェックは遅く（Swift は macOS が要る）、仮の値による誤報も出る。
- **コード側はコンパイラの道具を使う**：自作の解析はしない。IDE と同じ型チェッカー・symbol graph を使う。
- **迷ったら止める・許容は理由付き**：見逃しより、理由を書いて許容する手間の方が安い。許容リストをレビューし、許容リスト自体も監査する。
- **基準は前回の照合結果から**：ラチェットの基準は照合役が残した `sync/state`（`--baseline-ref` ならその commit のもの）で、比べる側の変更の中で書き換えても判定は緩まない。
- **LLM は合否を決めない**：決定的な判定（report・終了コード）を保ったまま、エージェントは起動・要約の読み上げ・仕分けや直し方の案だけに使う。
- **起動と判定の使い方は導入先が決める**：ds-sync は照合と記録・書き出しまで。いつ回すか（スキルを手で・定期的に）、結果をマージの判定に使うか、state をどう残すかは、導入先の運用に合わせて決める。そのために `run` は 1 コマンドで決定的に動き、commit も push もしない。
- **変化が無ければ照合しない**：定期的に回しても、変化が無ければ Figma の API を 2 回呼ぶだけで終わる。変化の見方（公開日時と commit）で拾えない編集があるので、`--full` を残した。
- **導入先の値はコードに書かない**：Figma のファイル・リポジトリ・外すページは `platforms.json` に集め、ひな形の値のまま動かないようにした（間違ったファイルを照合して、それを基準にしないため）。

## 15. CI で使う場合の補足

配布物には CI のワークフローを入れていません。CI（GitHub Actions など）に載せるときは、次の点だけ押さえれば、同じコマンドがそのまま動きます。

- トークンは CI の secret から環境変数（9.2）に渡す。macOS 以外のランナーでも照合はできる（Swift の symbol graph は commit 済みのものを読むだけ）。
- GitHub Actions では、`GITHUB_STEP_SUMMARY` があれば結果をジョブの Summary にも書き、`GITHUB_OUTPUT` があれば `poll` の `changed=…`・`checkout-platforms.mjs` の `repo_args=…` も書く。無ければ標準出力だけ。
- `GITHUB_REPOSITORY` と同じ `repo` のプラットフォームは、照合役の checkout から読む（`dir` を書いたのと同じ扱い）。`issues` は `DS_SYNC_GITHUB_TOKEN` が無ければ `GITHUB_TOKEN` を使い、そのリポジトリにだけ起票する。
- `pr-check` は `GITHUB_ACTIONS` のとき、`--baseline-ref` が無ければ、照合役自身の PR なら `origin/$GITHUB_BASE_REF`、別リポジトリの PR から照合役を取ってきて動かすなら照合役の `origin/main` を基準にする（基準の commit が読めなければ止まる）。照合のコードも基準の側（main）のものを使うと、PR の中で判定を緩められない。
- `sync/state` を CI で commit するなら、そのジョブに書き込みの権限を与え、`.gitignore` で無視しない（無視すると `git add` できない）。
