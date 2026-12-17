# ds-sync：Code Connect のマッピングを一括取得し、静的に監査する照合

Figma のデザインシステムの部品と、各リポジトリの **Code Connect のテンプレート**と、**実装コード**の 3 つがずれていないかを、**ルールだけで**突き合わせる仕組みです。判定に MCP も LLM も使わず、Node.js のコマンドとして動き、トークンは個人に紐づかないものを使います。ds-sync は**エージェントのスキル**として追加して使います（[12.3](#123-エージェントのスキルで使う)）。照合は `node <スキルのフォルダ>/sync/ds-sync.mjs run` の 1 コマンドで決定的に動き（変化が無ければすぐ終わる）、スキルから起動します。定期的に回したいときは、そのスキルを定期的に動かします。動かせる状態かは `node <スキルのフォルダ>/sync/ds-sync.mjs doctor` で確かめます。実行環境は、Node.js 20 以上と git（2.31 以上）があればよく（macOS・Linux など）、毎回同じマシンで動かします。Swift のコードもビルドせずにソースから読むので、Swift のツールチェーンも要りません。

このリポジトリは、ds-sync を**別のプロジェクトにそのまま持っていくための配布用**です。エージェントのスキル（`skills/ds-sync/`。照合のコードはその中の `sync/`、各リポジトリに置くもののひな形は `templates/`）が入っています。スキルのフォルダだけを写せば、ひな形も含めて足ります。導入先ごとに決める値（Figma のファイル、対象のリポジトリ、結果の出し先）は、**作業フォルダ**（環境変数 `DS_SYNC_HOME`、既定 `~/ds-sync`）に置く `platforms.json`（ひな形は [`skills/ds-sync/sync/platforms.example.json`](skills/ds-sync/sync/platforms.example.json)）に書きます。トークンは環境変数か、作業フォルダの外のファイルに置きます（[9.2](#92-トークン個人に紐づかないもの環境変数かファイル)）。決めたことは [`PROJECT.md`](PROJECT.md) を作業フォルダにコピーして書き残します。

この README は、**ds-sync を導入する人**と、**その人が中身を読ませる LLM** の両方に向けて書いています。何を・どの順に・どのファイルでしているかを、カスタマイズに必要な粒度で説明します。以下、`<skill>` はスキルのフォルダ（例：`~/.claude/skills/ds-sync`）、`~/ds-sync` は作業フォルダ（`DS_SYNC_HOME`）を指します。

> **この配布物について**：ds-sync は、Figma・Code Connect・各リポジトリの照合を組み立てるための**参考例**です。導入先の環境での動作や、照合の結果の正しさを保証するものではありません。導入先で中身を確かめ、テストを足し、必要に応じて変えて使ってください。

> **LLM に読ませるとき**：この README と作業フォルダの `platforms.json`（まだ無ければ `skills/ds-sync/sync/platforms.example.json`）、`skills/ds-sync/sync/lib/` の全ファイルを渡し、「この README の『カスタマイズの勘所』に沿って、〇〇を変えたい。触るファイルと変更点を挙げて」と頼むと、変更の場所を特定しやすくなります。判定の中身を変えるときは、`skills/ds-sync/sync/test/` も一緒に渡し、テストの期待値も直すよう頼んでください。照合を実行させるときは、スキル（`skills/ds-sync/SKILL.md`）と [9. 実行のしかたとトークン](#9-実行のしかたとトークン) を渡してください。

---

## 目次

0. [中身と置き場所（スキルのフォルダ・作業フォルダ・各プラットフォームのリポジトリ）](#0-中身と置き場所スキルのフォルダ作業フォルダ各プラットフォームのリポジトリ)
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

## 0. 中身と置き場所（スキルのフォルダ・作業フォルダ・各プラットフォームのリポジトリ）

このリポジトリの中身：

```
.
├─ README.md                     この説明
├─ PROJECT.md                    導入先で決めたことを書く台帳のひな形 → 作業フォルダにコピーして使う
├─ skills/
│  └─ ds-sync/                   エージェントのスキル。このフォルダを丸ごとスキルとして登録する（12.3）
│     ├─ SKILL.md                エージェントへの手順書
│     ├─ templates/              各プラットフォームのリポジトリに置くもののひな形
│     │  ├─ allowlist.json       許容リスト → 各リポジトリに置く（8）
│     │  └─ swift/scripts/       SwiftUI のリポジトリに置く：
│     │                            swift-code-connect.cjs（テンプレートだけを読む Code Connect の CLI の入り口。parse・publish に使う）
│     └─ sync/                   照合のコード
│        ├─ ds-sync.mjs          コマンドの入り口
│        ├─ lib/                 処理の本体（6）
│        ├─ scripts/             補助（トークンの保存・各リポジトリの取得・許容リストの案・公開ログの読み取り）
│        ├─ platforms.example.json  設定のひな形 → 作業フォルダに platforms.json としてコピーして値を書く
│        ├─ package.json・package-lock.json
│        └─ test/                fixture だけで動くテスト（導入先の DS に依存しない）
└─ .gitignore
```

導入すると、ものは次の 3 か所に分かれます。照合の状態は作業フォルダに置き、commit しません。

| 置き場所 | 中身 | だれが書くか | 更新・消えたとき |
|---|---|---|---|
| **スキルのフォルダ**（`<skill>`。例：`~/.claude/skills/ds-sync`） | `skills/ds-sync/` をそのままコピーしたもの（SKILL.md・`templates/`・`sync/`）と、`npm ci` で入れた `sync/node_modules` | 人（スキルの追加・更新） | 更新ではフォルダごと入れ替える（依存は入れ直す）。導入先の値も状態も置かないので、入れ替えても何も失わない |
| **作業フォルダ**（`DS_SYNC_HOME`、既定 `~/ds-sync`） | `platforms.json`（導入先の設定）、`state/`（照合の状態）、`.platforms/<id>`（取ってきた各リポジトリ）、`proposals/`（許容リストの案）、`PROJECT.md`（台帳。任意） | 人（`platforms.json`・`PROJECT.md`）と ds-sync（それ以外） | 下の「作業フォルダが消えたとき」 |
| **各プラットフォームのリポジトリ**（GitHub） | Code Connect のテンプレートと `figma.config.json`、許容リスト、（Swift なら）スキルの `templates/swift/scripts/` から写した `swift-code-connect.cjs` | 各リポジトリの開発者 | ds-sync はファイルを書き込まない（読むだけ。`issues`・`ui-mappings` を使うと、そのリポジトリに Issue を立てる） |

トークンは、この 3 か所のどこにも置きません。置き場所は、環境変数か、作業フォルダの外のファイル（既定 `~/.config/ds-sync/tokens.env`）です（[9.2](#92-トークン個人に紐づかないもの環境変数かファイル)）。

作業フォルダの中身：

```
~/ds-sync/                       DS_SYNC_HOME（既定）
├─ platforms.json                導入先の設定（4.1。Notion のデータソースの ID も notion-setup がここに書く）。DS_SYNC_CONFIG があればそちらを読む
├─ PROJECT.md                    導入先で決めたことの台帳（任意）
├─ state/                        照合の状態（4.3〜4.6）。DS_SYNC_STATE_DIR があればそちらを使う
│  ├─ figma-snapshot.json
│  ├─ report.json
│  ├─ publish-index.json
│  └─ run-index.json
├─ .platforms/<id>/              run が取ってきた各リポジトリ（GitHub の main の浅い clone と node_modules）
├─ .run.lock                     run が動いている間だけある（同時に動かさないため。9.1）
└─ proposals/                    許容リストの案（draft-allowlist.mjs の出力）
```

- `state/`・`.platforms/` は、`run`・`check` などが必要に応じて作ります。作業フォルダそのものと `platforms.json` は人が作ります（[10.3](#103-作業フォルダを作って-platformsjson-を書く)。無ければ `doctor` が作り方を出す）。
- 手元に clone してあるリポジトリを使うなら、`platforms.json` のそのプラットフォームに `dir`（絶対パスか、作業フォルダからの相対パス）を書きます（取ってこない）。
- **作業フォルダが消えたとき**（別のマシンに移った、消した）：次の `run` は初回の扱いになります。前回の記録が無いので全部を照合し、今あるずれはすべて「前回から増えた」として出ます。Notion は行ごとの同期キーで差分を更新するので、行が重複したり消えたりはしません（中身が同じ行は書き換えない）。困るのは「前回から増えた」の数が 1 回だけ大きく出ることと、`pr-check` の基準が次の `run` まで無いことだけです。`platforms.json` は作り直します（`PROJECT.md` に値を書いておくと楽）。

含めていないもの：

- 定期実行の仕組み：いつ照合するかは導入先が決め、エージェントの予約実行などでスキルを動かします（[10.7](#107-定期的に回す)）。CI に載せるときの補足は [15](#15-ci-で使う場合の補足)。
- ライセンス：導入する組織で決めて足す。

## 1. 何を解決するか

| 課題 | ds-sync のやり方 |
|---|---|
| MCP で部品を 1 つずつ問い合わせると、トークンを大量に使い、LLM の判断なので結果が揺れる | Code Connect のマッピングの正はリポジトリのテンプレートなので、**公式 CLI でまとめて読む**。Figma の部品は **REST API でまとめて取る**。判定は**ルール**で行うので、同じ入力なら必ず同じ結果になる |
| REST API を使うと個人のトークンになる | **プランアクセストークン**（Figma の組織・プランに属するトークン）を使う。置き場所は、実行環境の環境変数か、作業フォルダの外のファイル（既定 `~/.config/ds-sync/tokens.env`）（[9.2](#92-トークン個人に紐づかないもの環境変数かファイル)） |
| エージェントが判定すると、結果が揺れ、個人名義の書き込みになる | エージェントはコマンドを起動して要約を読むだけで、判定はルールが行う。Notion・Issue への書き込みは、個人に紐づかないトークン（インテグレーション・GitHub App など）で行う |
| テンプレートの書き方（三項演算子、対応表の直書きなど）で検知が漏れる | テンプレートを構文で読まず、**Figma の全状態で実際に実行して記録する** |
| どこまでが「わざと」の差分か分からない | **許容リスト**に理由付きで書く。書いていない差分はすべて「ずれ」（迷ったら止める） |

前提にしている考え方は 3 つです。

- **決定的であること**：LLM に判断させない。入力（Figma の定義・テンプレート・コード・許容リスト）が同じなら、結果も同じ。
- **迷ったら止めること**：読めない・実行できない・対応が分からないものは、すべて「ずれ」にする。止めないのは、許容リストに理由があるものだけ。
- **正を 1 か所に置くこと**：マッピングの正はリポジトリのテンプレート、Figma の正は Figma のファイル、コードの正はソースの宣言（TypeScript は型チェッカー、Swift は tree-sitter-swift で読む init の宣言）。ds-sync はどれも書き換えず、比べて知らせるだけ（Code Connect の公開は別のワークフロー）。

## 2. 用語

| 用語 | 意味 |
|---|---|
| スキルのフォルダ | `skills/ds-sync/` をエージェントのスキルとして置いた場所（`<skill>`）。照合のコード（`<skill>/sync/`）がある。導入先の値は置かない |
| 作業フォルダ | `DS_SYNC_HOME`（既定 `~/ds-sync`）。`platforms.json`・`state/`・`.platforms/`・`proposals/` を置く |
| 部品 | Figma の component（または component set）。ノード ID（例 `12:345`）で識別する |
| property | Figma の component property。VARIANT / BOOLEAN / TEXT / INSTANCE_SWAP / SLOT |
| テンプレート | Code Connect のパーサー不使用のテンプレート（`*.figma.ts` など）。`figma.code\`…\`` でコード例の文字列を返す JavaScript |
| プラットフォーム | 照合する 1 リポジトリ（React・React Native・SwiftUI など）。作業フォルダの `platforms.json` に並べる |
| 状態 | Figma の property の値の 1 つの組み合わせ（例 `Size=Small, State=Hover, Has Icon=true`） |
| snapshot | Figma から取った部品の定義とレイヤーの記録（`state/figma-snapshot.json`） |
| report | 照合の結果（`state/report.json`）。次の照合・`pr-check` の基準にもなる |
| 要対応 / ずれ | 許容リストに無い不一致（issue）がある状態 |
| 参考（note） | 要対応にはしないが、Notion に「参考:」として出す情報 |
| 許容リスト | 「ずれではあるが、わざとそうしている」項目と理由の台帳 |
| ラチェット | 基準（前回の照合結果）より不一致が**増えた**ときだけ失敗にする見方（`pr-check`・`run --fail-on-new-drift`） |

## 3. 全体の流れ

```
きっかけ（導入先が決める）
  エージェントのスキルを動かす（手で／定期的に）、または人が node <skill>/sync/ds-sync.mjs run を打つ
                                                              ▼
node <skill>/sync/ds-sync.mjs run（作業フォルダ DS_SYNC_HOME の platforms.json を読む）
  0. 続けられるか   ：platforms.json・依存・FIGMA_TOKEN、ほかの run が動いていないか（ロック）
                      （だめなら終了コード 2。詳しくは doctor）
  1. 変化を見る     ：Figma の公開日時（REST 2 回）、各リポジトリの commit（取ってくるものは GitHub の main を
                      git ls-remote で、dir・--repo のものはそのフォルダに触れた最後の commit を git log で）、
                      platforms.json の中身のハッシュを、前回の記録（state/）と比べる
                      → どれも変わっていなければ「変化なし」で終わる。ファイルは何も書き換えない
                        （--full なら必ず進む。初回は必ず進む）
  2. 取ってくる     ：--repo・dir で渡していないリポジトリのうち、手元の .platforms/<id> が無い・commit が main と違う・
                      main の commit を読めない・中身が変えられている（git status）ものだけを取り直す（main。依存も入れる）。
                      それ以外は前回の取得分（と node_modules）をそのまま使う
  3. snapshot       ：Figma REST で部品の property 定義と入れ子のレイヤーを取得 → state/figma-snapshot.json
  4. check          ：全部のプラットフォームについて（取り直さなかったものも。Figma の変化は全部に効くため）
                      テンプレートを集める（公式 CLI の parseRawFile）
                      → Figma の全状態で実行して記録（node:vm ＋ figma のモック）
                      → コードの API を読む（TypeScript の型チェッカー / Swift はソースを tree-sitter-swift で。ビルドしない）
                      → ルールで比較し、許容リストを当てる → state/report.json
  5. notion         ：NOTION_TOKEN とデータソースの ID（platforms.json か NOTION_DATA_SOURCE_ID）があれば、変わった行だけ更新（--no-notion で飛ばす）
  6. 要約           ：照合した理由、リポジトリごとの取り直した／前回の取得分を使った、件数、
                      前回から増えたずれ・解消したずれ、Notion を書いたか、snapshot の取得日時 → 標準出力
                      （snapshot と check の出力のあとに続く。GITHUB_STEP_SUMMARY があればそのファイルにも足す）
  7. 記録           ：最後に state/publish-index.json と state/run-index.json を書く
  ※ state は作業フォルダに残る（次の run の比較に使う）。commit・push はしない
  ※ 書く順番：figma-snapshot.json は 3、report.json は 4 で書き、変化の記録は 7 で書く。5・6 で失敗すると
    （終了コード 1）、次の run は変化ありとして照合し直すが、比べる相手の report.json はもう失敗した回のもの
    なので、失敗した回に出たずれは次の run の「増えたずれ」に出ない（--fail-on-new-drift でも拾えない）。
    手で動かした check（--dry-run なし）・snapshot・poll も state を書き換え、run と pr-check の基準を変える

必要なときに（任意）
  issues      ：要対応を各リポジトリの Issue にする（同じ不一致は二重に作らない。解消したら閉じる）
  pr-check    ：あるブランチ・作業中の変更で、基準（前回の照合結果）より不一致が増えたか（ラチェット）
  parse-check ：公式 CLI の parse の結果と、ds-sync が読んだテンプレートが一致するか（公開されるものの確認）

各プラットフォームのリポジトリで人がすること（ds-sync の外）
  Code Connect の公開：figma connect publish（SwiftUI は node scripts/swift-code-connect.cjs connect publish。
                      公開のログは <skill>/sync/scripts/ui-mappings.mjs で読める）
```

## 4. 入力と出力のファイル

### 4.1 `platforms.json`（設定の中心）

作業フォルダに `<skill>/sync/platforms.example.json` をコピーして作ります（`~/ds-sync/platforms.json`。環境変数 `DS_SYNC_CONFIG` があればそのファイルを読む）。`<…>` の形の値が残っていると、ds-sync はどのコマンドも始めずに止まります（`lib/config.mjs`）。

```jsonc
{
  "fileKey": "Figma のファイルキー",                 // https://www.figma.com/design/<ここ>/…
  "fileUrl": "https://www.figma.com/design/<fileKey>", // Notion・Issue のリンクに使う
  "skipPages": ["Icons"],                            // 任意。公開済みの一覧から外す Figma のページ（テンプレートが指す部品は読む。4.3）（既定は ["Icons"]）
  "platforms": [
    {
      "id": "react",                     // 内部の ID。--repo <id>=<dir>、pr-check の --platform、report のキー
      "name": "React",                   // 表示名。Notion の列名にもなる
      "repo": "owner/repo",              // そのリポジトリ（取得・Issue の起票先）
      "figmaConfig": "figma.config.json",// Code Connect の設定（include・label・language など）
      "allowlist": "ds-sync.allow.json", // 許容リストの場所（リポジトリからの相対パス）
      "codeCheck": "typescript",         // コード側の読み方。React・RN は "typescript"、SwiftUI は "swift-source"（ソースをビルドせずに直接読む）
      "minimumAccessLevel": "public",    // swift-source のときだけ。任意。読む init のアクセスレベルの下限（既定 public。アプリの中の部品なら internal）
      "dir": "~/src/react-ds"            // 任意。手元に clone してあるときの場所（絶対パスか、作業フォルダからの相対パス。~ も使える）
    }
  ],
  "notion": { "dataSourceId": "…" }      // 任意。Notion のデータソースの ID（notion-setup が書く。秘密ではない。環境変数 NOTION_DATA_SOURCE_ID が優先）
}
```

- 必須のキーは `fileKey`、`platforms`（1 つ以上）、各プラットフォームの `id`・`name`・`repo`・`codeCheck` です（`lib/config.mjs`。無ければ終了コード 2）。`figmaConfig` は省くと `figma.config.json` を読みます（`doctor` もそのファイルを確かめる）。`allowlist` は省くと許容リストを読みません。書いた場所にファイルが無いと、照合は空の許容リストとして進みます（止まらない）。そのとき `check`・`run` は標準出力に `::warning::<名前>: 許容リスト <場所> が … に無いので、空として照合した` と出し、`doctor` は任意の項目として「許容リストが無い（空として照合する。許容したはずの差分も要対応に出る）」と出します（終了コードは変えない）。`doctor` は `figmaConfig` のファイルがあるかと `minimumAccessLevel` の値も確かめます。`fileUrl` は確かめませんが、Notion と Issue のリンクに使うので、書かないとリンクが壊れます。
- `id` は英数字・`_`・`.`・`-`、`repo` は `owner/name` の形にします。`dir` の無いプラットフォームは `run` と `doctor` のたびに確かめ（`lib/checkout.mjs` の `fetchable`）、違えば `run` は終了コード 2（設定の誤り）で止まり、`doctor` は platforms.json の要対応にします。取ってくるのは GitHub（`https://github.com/<repo>.git`）の `main` に決め打ちです。ブランチを変えるなら `lib/checkout.mjs`（`remoteHead`・`checkoutPlatforms` の ref）を変えます。ホストを変えるなら、ほかにも github.com を決め打ちしている箇所（`lib/checkout.mjs` の `repoUrl`・`gitEnv` の extraheader、`lib/templates.mjs` と `lib/parse-check.mjs` の `source=` が自分のリポジトリかの判定、`lib/issues.mjs`・`scripts/ui-mappings.mjs` の api.github.com）を変えます。
- `$` で始まるキーはコメントとして読み飛ばします。
- `codeCheck` は `typescript` か `swift-source` のどちらかです。ほかの値は設定の誤りとして、`doctor` は要対応に、ほかのコマンドは終了コード 2 で止まり、直し方（「`typescript` か `swift-source` にする」）を出します。
- 各プラットフォームのリポジトリを読む場所は、次の順で決まります（`lib/config.mjs` の `platformDirs`）。
  1. コマンドの `--repo <id>=<dir>`（今のディレクトリから。最優先）
  2. `platforms.json` の `"dir"`（絶対パスか、作業フォルダからの相対パス。`~` は展開する）
  3. それ以外は作業フォルダの `.platforms/<id>`（`run` と `checkout-platforms.mjs` がここに取ってくる）

  `dir` を書いたプラットフォームは取ってきません（手元のフォルダをそのまま読む）。変化の判定は、そのフォルダに触れた最後の commit（`git log -1 -- .`）だけを見るので、commit していない編集では `run` は「変化なし」で止まります（`run --full` で照合する）。取ってきた `.platforms/<id>` も、取り直すかの判定（`needsFetch`）は追跡しているファイルの変更だけを見ます（追跡していないファイルは数えない）。
- 別の設定ファイルで試すときは、環境変数 `DS_SYNC_CONFIG` にそのパスを渡します（テストはこれで fixture の設定を読む）。

### 4.2 各リポジトリにあるもの

| ファイル | 役割 |
|---|---|
| `figma.config.json` | Code Connect の設定。`include` に一致するファイルがテンプレートとして集められる |
| テンプレート（`*.figma.ts` など） | 先頭のコメントの `url=`（Figma のノード）・`component=`（コードの部品名）・`source=`（コードのファイル）と、`export default` の本体。ds-sync はこれを CLI で読む。**コードの props まで照合するのは**、`source=` が `https://github.com/<platforms.json の repo>/blob/<ブランチ>/<パス>` の形でそのファイルがあり、コード例の一番外側の要素が `component=` の部品の状態だけ。`source=` が無いか別のリポジトリを指していれば、コードの props は照合しない（imports は確かめる）。自分のリポジトリを指していてファイルが無ければ `source_missing`。`/blob/<ブランチ>/` のブランチは 1 段として読むので、`/` を含むブランチ名では場所がずれる。公式 CLI の `isRawTemplate` がパーサーを使う方式と判定したファイル（`figma.connect(...)` で書いたものなど）は黙って飛ばす（その部品は `unmapped`。`parse-check` はそれを「テンプレート方式（パーサー不使用）になっていない」とし、数も合わなくなるので終了コード 1。ds-sync はパーサーを使わない方式のテンプレートだけを前提にしている） |
| 許容リスト | [8. 許容リスト](#8-許容リスト)。ひな形はスキルの [`templates/allowlist.json`](skills/ds-sync/templates/allowlist.json) |
| Swift の場合：`scripts/swift-code-connect.cjs` | Code Connect の parse・publish の入り口（スキルの [`templates/swift/scripts/`](skills/ds-sync/templates/swift/scripts/) から写す。[10.4](#104-各プラットフォームのリポジトリに置くもの)）。ds-sync の照合そのものは使わない（Swift のコード側は、リポジトリのソース（`Package.swift`・`Sources/`）をそのまま読む） |

### 4.3 `state/figma-snapshot.json`（形式 2）

以下 4.6 まで、`state/` は作業フォルダの `state/`（`DS_SYNC_STATE_DIR` があればそのフォルダ）です。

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
      "renamedFrom": ["古い名前", …]           // ノード ID が同じで名前が変わったとき。古い順
    }
  }
}
```

- `props` の正規化と `hash` は `lib/figma.mjs` の `normalizeProperties`・`makeComponent`。色・余白・既定値は含めない。
- `layers` は、部品ごと・variant ごとに「名前で探せるレイヤー」（インスタンスとテキスト）。フレームの中は探し、入れ子のインスタンスの中には入らない（`layersOf`）。
- 対象は、公開済みの部品と、公開していなくてもテンプレートが指している部品。`platforms.json` の `skipPages`（既定は Icons）のページの部品は、公開済みの一覧から除く。ただし、テンプレートが指していれば skipPages のページの部品も読み、そのとき公開済みでも `published: false`（Notion の「ライブラリに未公開」）になる。
- `renamedFrom` は次の snapshot にも引き継ぐ。許容リストの `$renamed` で確認済みにするまで `component_renamed` が出続け、元の名前に戻すと消える。
- ファイルは変化があったとき（部品の追加・削除、`hash`（名前と property）か `layersHash` の変化）、形式が上がったとき、初回だけ書き直すので、`fetchedAt` は最後に変化があった日時になる。REST で取った snapshot どうしでは、`published`・`key` だけが変わったとき（未公開の部品を公開しただけ）も書き直す（変化としては数えない）。`--from-captures` で作った snapshot には `format`・`layers` が無く、`fetchedAt` は null（レイヤーの判定はしない）。

### 4.4 `state/report.json`

```jsonc
{
  "checkedAt": "ISO 時刻", "snapshotSource": "rest", "snapshotFetchedAt": "…",
  "platforms": {
    "react": {
      "platform": "react", "label": "React",             // label は figma.config.json の codeConnect.label
      "cliVersion": "1.4.9",
      "counts": { "in_sync": 40, "drift": 2, "unmapped": 5, "orphan": 0 },   // 数は例
      "iconConnections": 120,                            // *.figma.batch.json の components の数（接続の中身は照合しない）
      "duplicates": [],                                  // 同じノードを指すテンプレートのノード ID
      "unreadable": [ { "template": "…", "error": "…" } ],   // 読めないテンプレート（あるときだけ）
      "results": {
        "12:345": {
          "name": "Button", "status": "in_sync",           // in_sync | drift | unmapped | orphan
          "unpublished": true,                             // ライブラリ未公開のとき（あるときだけ）
          "template": "src/figma/…/Button.figma.ts", "component": "Button",
          "issues": [ { "kind": "code_prop_unmapped", "prop": "tone", … } ],   // 要対応
          "allowed": [ { "prop": "href", "side": "code", "category": "code-only", "reason": "…" } ],
          "notes": [ { "kind": "figma_prop_unjudged", "prop": "Icon", "reason": "single_value" } ],   // あるときだけ
          "run": { "mode": "all" | "pairwise", "states": 144, "total": 144, "failed": 0, "warnings": […] },  // warnings はモックの警告（あるときだけ）
          "fingerprint": "hash({ id, Figma の部品の hash, issues })。要対応が無ければ null"
        },
        "allowlist:OldName": { "name": "許容リスト: OldName", "status": "drift", "allowlistKey": "OldName", "issues": [ { "kind": "stale_allow", "side": "key", … } ], … },  // どの部品にも当たらない許容リストのキー
        "99:1": { "name": "Tag", "status": "orphan", "template": "…", "issues": [ { "kind": "orphan" } ] }   // テンプレートの指すノードが Figma に無い（fingerprint なし）
      }
    }
  }
}
```

`status` の意味：`in_sync`＝一致、`drift`＝要対応、`unmapped`＝そのプラットフォームにテンプレートが無い、`orphan`＝テンプレートの指すノードが Figma に無い。

### 4.5 `state/publish-index.json`

`{ ノード ID: 最後に公開した日時 }`。`run`（と `poll`）が前回と比べ、変化が無ければ照合を飛ばします。`poll` もこのファイルを書くので、run と run の間に手で `poll` を動かすと Figma の変化を先に記録してしまい、各リポジトリに変化が無ければ次の `run` は「変化なし」で止まります（そのときは `run --full`）。

### 4.6 `state/run-index.json`

`run` が書きます。前回の run の各リポジトリの commit（と `platforms.json` の中身のハッシュ `$config`）で、次の run の「変化なし」の判定に使います。run の要約は標準出力に出します（[9.1](#91-実行のしかた)）。

### 4.7 state や platforms.json が無いとき

導入した直後の振る舞いです。初回セットアップ（[10](#10-初回セットアップ)）はこの順序に沿っています。

| 無いもの | コマンド | 振る舞い |
|---|---|---|
| 作業フォルダ | `doctor` | 要対応として、作り方（`mkdir -p ~/ds-sync && cp <skill>/sync/platforms.example.json ~/ds-sync/platforms.json`）を出す |
| `platforms.json` | `doctor` 以外 | 同じ作り方を出して終了コード 2 |
| `platforms.json` に `<…>` が残っている | `doctor` 以外 | 残っている項目を並べて終了コード 2（`doctor` は要対応として 1） |
| `platforms.json` の `codeCheck` が `typescript`・`swift-source` 以外 | `doctor` 以外 | 直し方（「`typescript` か `swift-source` にする」）を出して終了コード 2（`doctor` は要対応として 1） |
| `state/`・`.platforms/` | `run`・`check` など | 必要に応じて作る |
| `publish-index.json`・`run-index.json` | `run`・`poll` | 初回として照合まで進む。記録を書く |
| `figma-snapshot.json` | `snapshot` | `FIGMA_TOKEN` があれば作る。無ければ「初回は `FIGMA_TOKEN` が要る」と出して止まる（`run` は始める前に止まる） |
| `figma-snapshot.json` | `check`・`notion` | 「先に snapshot を実行」と出して止まる |
| `report.json` | `notion`・`issues` | 「先に check を実行」と出して止まる |
| `report.json`・`figma-snapshot.json` | `pr-check` | 「先に run で一度照合する」と出して止まる |
| `--baseline-ref` の commit の state | `pr-check` | 「state を置いたリポジトリでの場所が違うなら `--baseline-path` を渡すか、`--baseline-ref` を外す」と出して止まる |
| report に、そのプラットフォームの結果が無い（プラットフォームを足した直後） | `pr-check`・`run` | 基準が空なので、今ある要対応がすべて「増えた」扱いになる。足したら先に一度 `run` する |

## 5. コマンドと環境変数

`node <skill>/sync/ds-sync.mjs <command> [options]`（どのディレクトリから動かしてもよい。設定と状態は作業フォルダから読む）

| コマンド | すること | 主なオプション |
|---|---|---|
| `doctor` | 動かせる状態かを確かめ、項目ごとに OK / 要対応 / 飛ばした と直し方を出す（[9.1](#91-実行のしかた)）。必須の項目が要対応なら終了コード 1 | `--repo <id>=<dir>`、`--offline`（通信しない） |
| `run` | 変化を見て、あれば 取得（変わったリポジトリだけ）→ snapshot → check →（notion）→ 要約（標準出力）。変化が無ければ何も書かない。commit はしない（[9.1](#91-実行のしかた)） | `--full`（必ず照合）、`--no-notion`、`--fail-on-new-drift`（増えたずれがあれば 1）、`--repo <id>=<dir>` |
| `poll` | Figma の公開日時を前回と比べ、標準出力の最後の行に `changed=true` / `changed=false` | — |
| `snapshot` | Figma REST から snapshot を作る（トークンが無く、前回の snapshot があれば何もしない） | `--repo <id>=<dir>`（テンプレートが指すノードも読むため。省くと 4.1 の順で探す）、`--from-captures <file,…>`（REST の代わりに保存済みの応答から作る） |
| `check` | 全プラットフォームを照合し、report を書く。場所が無いプラットフォームは飛ばす | `--repo <id>=<dir>`、`--snapshot <file>`（読む snapshot を替える）、`--dry-run`（report を書かない）。`--dry-run` を付けないと `state/report.json` を上書きし、run の「増えたずれ」と pr-check の基準が変わる |
| `pr-check` | 1 プラットフォームを照合し、基準（既定は作業フォルダの state の report）より増えた不一致があれば終了コード 1。比べる側も基準の snapshot で照合する（Figma には問い合わせない）。`--platform` が無い・知らない値、基準が無いときも終了コード 1 で、「増えた」とは標準出力の文で見分ける | `--platform <id>`、`--dir <dir>`。任意で `--baseline-ref <ref>`・`--baseline-repo <dir>`・`--baseline-path <path>`（state を git で管理している場合。[9.1](#91-実行のしかた)） |
| `parse-check` | 公式 CLI の `figma connect parse` の結果と、ds-sync が読んだテンプレートが一致するか（[6.9](#69-出力notionmjsissuesmjsui-mappingsmjsparse-checkmjs)） | `--platform <id>`、`--dir <dir>`（既定は今のディレクトリ）、`--parsed <file>`（既定は `<dir>/.code-connect/parsed.json`） |
| `notion` | report を Notion のデータソースに書く | — |
| `notion-setup` | Notion の親ページの下に、9.3 の列のデータベースを作り、データソースの ID を `platforms.json` の `notion.dataSourceId` に書く（[9.3](#93-notion-に作るデータ項目出し先に-notion-を使うとき)）。既にあれば作らずに止まる | `--parent <親ページの URL か ID>`、`--force`（作り直す）、`--add-columns`（足りない列だけ足す）、`--title <名前>` |
| `issues` | report の要対応を Issue にする・閉じる | `--platform <id>` |

終了コード：0 = 正常（`check`・`run` はずれがあっても 0）、1 = `pr-check`・`parse-check`・`run --fail-on-new-drift` の不一致、または実行中の失敗（通信・clone など）、2 = 設定・環境の誤り。2 になるのは次のとき：

- platforms.json が無い・ひな形のまま・必須の項目が無い・`codeCheck` が `typescript` か `swift-source` でない、依存が無い
- `run` で、`dir` の無いプラットフォームの `id`・`repo` の形が違う
- `run` で FIGMA_TOKEN が無い・読めない（トークンのファイルを読めない、など）
- `run` で、同じ作業フォルダの別の run が動いている（ロック `$DS_SYNC_HOME/.run.lock` がある。[9.1](#91-実行のしかた)）、またはロックを取れなかった
- `notion-setup` の頼み方の誤り（`--parent` が無い・読めない、既に設定済み、NOTION_TOKEN が無い）。stack trace は出さず、理由と直し方だけを出す

場所の環境変数（`DS_SYNC_HOME`・`DS_SYNC_CONFIG`・`DS_SYNC_STATE_DIR`・`DS_SYNC_TOKENS_FILE`）は、**絶対パスか `~` で始まるパス**にします。相対パスは起動した場所（今のディレクトリ）からの場所として読むので、予約実行と手で動かしたときで別の場所を読み書きしてしまいます。相対パスなら `doctor` は要対応にし、`run` などのコマンドは警告を出します（止めはしない）。

補助のスクリプト（`<skill>/sync/scripts/`）：

| スクリプト | すること |
|---|---|
| `checkout-platforms.mjs [--out <dir>] [--install] [--codecheck <kind>] [--pair-branch <b>]` | `platforms.json` のリポジトリ（`dir` を書いたものを除く）を作業フォルダの `.platforms/<id>`（`--out` で変えられる）に main の浅い clone で取ってくる（`run` と違い、毎回すべて取り直す）。標準出力の最後の行に、ds-sync.mjs に渡せる `--repo` の引数を出す。`--install` は package-lock.json があれば `npm ci`。`--pair-branch` は、同じ名前のブランチがあればそれを取る（ds-sync と各リポジトリを同時に変えるときの確認用） |
| `draft-allowlist.mjs [--repo <id>=<dir> …] [--out <file>]` | 今のずれから許容リストの案を作業フォルダの `proposals/` に作る（[8](#8-許容リスト)） |
| `ui-mappings.mjs <publish.log> [--repo <owner/name>]` | 公開のログから「Figma の画面で付けた接続」を拾って一覧にする（トークンと `--repo` があれば Issue にもする） |
| `set-tokens.sh [--status \| --delete <名前>]` | **人が自分のターミナルで**実行し、トークンをファイル（既定 `~/.config/ds-sync/tokens.env`、権限 600）に保存する（[9.2](#92-トークン個人に紐づかないもの環境変数かファイル)）。`--status` は保存の有無だけを出す。`bash <skill>/sync/scripts/set-tokens.sh` |

トークン（`FIGMA_TOKEN`・`NOTION_TOKEN`・`CHECKOUT_TOKEN`・`DS_SYNC_GITHUB_TOKEN`）は、**環境変数 → トークンのファイル**の順に読みます（ファイルから読むのはこの 4 つだけ。`GITHUB_TOKEN`・`NOTION_DATA_SOURCE_ID` は環境変数からしか読まない）（ファイルは `set-tokens.sh` が保存したもの。[9.2](#92-トークン個人に紐づかないもの環境変数かファイル)）。

| 環境変数 | 使うコマンド | 中身 |
|---|---|---|
| `FIGMA_TOKEN` | run・poll・snapshot・doctor | Figma の REST API 用トークン（読み取り：`file_content:read`・`library_content:read`） |
| `NOTION_TOKEN` | run・notion・notion-setup・doctor | Notion のインテグレーションのトークン |
| `NOTION_DATA_SOURCE_ID` | run・notion・doctor | 任意。Notion のデータソースの ID（無ければ `platforms.json` の `notion.dataSourceId`） |
| `DS_SYNC_GITHUB_TOKEN`（または `GITHUB_TOKEN`） | issues・ui-mappings | Issue を起票するトークン（Issues: Read and write） |
| `CHECKOUT_TOKEN` | run・checkout-platforms・doctor | 他の private リポジトリを読むトークン（無ければ `GITHUB_TOKEN`、それも無ければ git の設定のまま。パスワードの入力は待たずに失敗する）。git には引数ではなく環境変数で渡す（[9.2](#92-トークン個人に紐づかないもの環境変数かファイル)。git 2.31 以上） |
| `DS_SYNC_HOME` | すべて | 作業フォルダ（既定 `~/ds-sync`。`~` を展開する。絶対パスか `~` で書く）。設定（`platforms.json`）・状態（`state/`）・取ってきたリポジトリ（`.platforms/`）・許容リストの案（`proposals/`）の場所がこれで決まる |
| `DS_SYNC_BASELINE_REF`・`DS_SYNC_BASELINE_REPO`・`DS_SYNC_BASELINE_PATH` | pr-check | 任意。state を git で管理しているときの、基準の ref・リポジトリ・その中の state の場所（オプションの代わり） |
| `DS_SYNC_TOKENS_FILE` | すべて・set-tokens.sh | トークンのファイル（既定 `~/.config/ds-sync/tokens.env`。`~` を展開する）。作業フォルダの外に置く（[9.2](#92-トークン個人に紐づかないもの環境変数かファイル)） |
| `DS_SYNC_LOCK_MAX_HOURS` | run | ロックを「動いている」とみなす時間（既定 6）。開始からこれより経ったロックは、その pid のプロセスがあっても古いとして引き継ぐ（pid の再利用に備える）。照合が 6 時間より長くかかるなら延ばす |
| `DS_SYNC_STATE_LIMIT` | テンプレートを実行するもの（run・check・pr-check・draft-allowlist.mjs） | 全組み合わせで回す状態数の上限（既定 256。超えたらペアワイズ。0・負の数・数でない値は 256。正の値はそのまま使う。起動したときに読む） |
| `DS_SYNC_CONFIG` | すべて | 作業フォルダの `platforms.json` の代わりに読む設定ファイル（テスト・別の設定で試すとき） |
| `DS_SYNC_STATE_DIR` | すべて | 作業フォルダの `state/` の代わりに使う状態のフォルダ（手元の確認で、定期の照合の state を書き換えないため。テスト） |

CI で動かすときだけ使う環境変数は [15](#15-ci-で使う場合の補足)。

## 6. 処理の中身（ファイルごと）

```
<skill>/sync/
├─ ds-sync.mjs              コマンドの入り口（doctor / run / poll / snapshot / check / pr-check / parse-check / notion / issues / notion-setup）。
│                           続けられるか（設定・依存）を見てから、コマンドを読み込む
├─ platforms.example.json   設定のひな形（4.1）。作業フォルダに platforms.json としてコピーして使う
├─ lib/
│  ├─ config.mjs            場所の決まり（DS_SYNC_HOME・DS_SYNC_CONFIG・DS_SYNC_STATE_DIR・~ の展開・各リポジトリの場所）と、platforms.json を読む（ひな形の値・codeCheck の誤りの検出）
│  ├─ doctor.mjs            doctor と、run の始める前の確認（Node の標準と git だけで動く）
│  ├─ tokens.mjs            トークンを読む 1 か所（環境変数 → ファイル）と、ファイルの権限の確認
│  ├─ runner.mjs            run：同時に動かさない（ロック）・変化の判定（decide）・取得（変わったものだけ）・照合・Notion・要約（標準出力）
│  ├─ commands.mjs          poll・snapshot・check・pr-check・parse-check・notion・issues の本体
│  ├─ baseline.mjs          pr-check の基準を git から読むとき（任意。ある commit の state を git show で読む）
│  ├─ checkout.mjs          各リポジトリの取得（浅い clone。取り直すかの判定 needsFetch、一時フォルダの掃除）と、commit の読み取り（ls-remote・log）。トークンを使う git はすべて gitRunner を通す（トークンは環境変数で渡し、エラーの文にコマンドラインを含めない）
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
│  │  ├─ swift-source.mjs   Swift のソースを tree-sitter-swift で読み、init の引数・enum の case を読む（SwiftUI。ビルドしない）
│  │  └─ imports.mjs        テンプレートの imports が実在するか（TS のモジュール解決 / Swift は Package.swift・Sources/ のモジュール名）
│  ├─ check.mjs             判定（ルール）・文言・ラチェット（issueKey・regressions）
│  ├─ parse-check.mjs       CLI の parse の結果との突き合わせ
│  ├─ notion.mjs            Notion の列の定義（notionColumns）と、行を作る・更新する・片付ける
│  ├─ notion-setup.mjs      notion-setup：その列のデータベースを作り、データソースの ID を platforms.json に書く
│  ├─ issues.mjs            Issue の起票・更新・クローズ
│  └─ ui-mappings.mjs       publish のログから「Figma の画面で付けた接続」を拾って Issue にする
├─ scripts/
│  ├─ checkout-platforms.mjs  platforms.json のリポジトリを作業フォルダの .platforms/<id> に取ってくる（run が中で同じことをする）
│  ├─ draft-allowlist.mjs   今のずれから許容リストの案を作る
│  ├─ ui-mappings.mjs       publish のログを読む補助（公開した後に人が動かす）
│  └─ set-tokens.sh         トークンをファイルに保存する（人が自分のターミナルで動かす）
└─ test/                    テスト（12. テスト）
（state・.platforms・proposals はここには置かない。作業フォルダに置く（0））
```

### 6.1 Figma の読み取り（`lib/figma.mjs`）

1. `fetchPublished`：`GET /v1/files/:key/component_sets` と `GET /v1/files/:key/components` の 2 回で、公開済みの部品と公開日時を取る。set の中の variant は除き、set として数える。`skipPages` のページは除く（テンプレートが指すものは 2 で読む）。
   - 通信（`get`）：トークンは最初 `X-Figma-Token` で送り、401・403 なら `Authorization: Bearer` に切り替える（以後そのまま）。429・5xx は `retry-after`（無ければ 5 秒。最大 60 秒）だけ待って送り直す。合わせて最大 4 回。Notion（`lib/notion.mjs` の `call`）は 429・5xx で `retry-after`（無ければ 2 秒。上限なし）だけ待ち、合わせて最大 5 回。
2. `fetchSnapshot`：公開済みの部品と、テンプレートが指す未公開の部品を、`GET /v1/files/:key/nodes?ids=…` で 20 件ずつ（depth なし＝レイヤーまで）読む。
3. 部品ごとに `makeComponent`（property の正規化とハッシュ）、`variantKeysOf`（variant の一覧）、`layersOf`（名前で探せるレイヤー）を作る。
4. `carryRenames`：前回の snapshot と比べ、ノード ID が同じで名前が変わったものに `renamedFrom` を付ける。
5. `diffSnapshots`：前回との差分（追加・削除・property の変化・レイヤーの変化（`structure`）・改名）を Summary に出す。

### 6.2 テンプレートを集める（`lib/templates.mjs`・`lib/run/cli.mjs`）

1. `collectTemplates`：`figma.config.json` の `include`・`exclude` でファイルを集め、公式 CLI の `parseRawFile` で読む。`figma connect parse` と同じ処理なので、**Figma に公開される内容と同じもの**が得られる（ヘッダーの url・component・source、`documentUrlSubstitutions` の置換、実行する JavaScript）。
   - ファイルの選び方は CLI の glob ではなく ds-sync の簡単なもの（`globToRegExp`。`*` と `**` だけ）。`figma.config.json` のあるフォルダから探し、`node_modules` とドットで始まるフォルダは見ない。
   - 読むのは `.ts`・`.tsx`・`.js` だけ。`*.figma.batch.json`（アイコン）は接続の数を数えるだけで中は読まない。CLI の `isRawTemplate` が偽のファイル（パーサーを使う方式）は黙って飛ばす（その部品は `unmapped`）。
   - `parseRawFile` が失敗したもの、node-id の無い url のものは `unreadable` に入る。要対応の数には入らず（その部品は `unmapped`）、check の出力の「読めないテンプレート」と、ラチェットの `template_unreadable`（[6.8](#68-ラチェットcheckmjs-の-issuekeyregressionscommandsmjs-の-prcheckcommand)）にだけ出る。
2. `nodeIdOf`：url からノード ID を取り出す。同じノードを指すテンプレートが 2 つあれば `duplicate_template`（照合するのは、ファイルを名前順に並べて最後のもの）。
3. `buildManifest`：各テンプレートを全状態で実行し（6.3〜6.5）、コード側の API（6.6）と合わせて、判定に渡す形（manifest）にする。

### 6.3 状態を作る（`lib/run/states.mjs`）

- `figmaDimensions`：snapshot の property 定義から「次元」を作る。VARIANT は全選択肢、BOOLEAN は true・false、TEXT は空文字と空でない文字、INSTANCE_SWAP は代表の 1 つ、SLOT は中身ありと空。テンプレートが入れ子のレイヤーの property を読んだら、`getEnum` なら対応表のキー（2 つ以上のとき）、`getBoolean` なら true・false を次元に加えて回し直す（`execute.mjs` の `executeTemplate`。最初の 1 回を含めて合わせて最大 3 回（`MAX_ROUNDS`）。3 回目で見つかった入れ子の次元は回さない）。
- `enumerateStates`：全組み合わせが上限（`DS_SYNC_STATE_LIMIT`、既定 256）以下なら全部。超えたら、どの 2 つの値の組も 1 回は通るペアワイズに、「全部オン」「全部オフ」から 1 つずつ変えた状態を足す。`run.mode` に記録する。
- 「出力に効いているか」（`figma_prop_unused`）を判定するため、ある property の値**だけ**が違う状態の組を必ず作る（ペアワイズのときは、覆う状態から 1 つずつ変えた状態も回す）。

### 6.4 実行とモック（`lib/run/execute.mjs`・`lib/run/figma-mock.mjs`）

- `runnableSource`・`compileTemplate`：CLI のテストにある実行の約束（`require('figma')` だけ使える、最後の `export default` を `return` にした関数）に合わせて JavaScript を組み立て、`node:vm` の `Script` にする。JavaScript として読めなければ、その部品の `template_error`（ほかの部品は続ける）。
- `executeTemplate`：別の V8 コンテキストで、1 状態 1 秒まで実行する。例外・時間切れ・モックに無い API（`MockUnsupported`）は `template_error`。
- `makeFigma`：テンプレートが使う `figma` オブジェクトを作る。`figma.selectedInstance` の `getEnum`・`getBoolean`・`getString`・`getInstanceSwap`・`getSlot`、`findInstance`・`findText`・`findConnectedInstances`・`findLayers`、`figma.properties.children`、`figma.code`、`figma.helpers.react.*` など。
  - モックに無いもの：`figma.helpers.swift.renderChildren`・`figma.helpers.kotlin.renderChildren`・`figma.value`・`selectedInstance.executeTemplate()`・`getPropertyValue` で INSTANCE_SWAP・SLOT を読むこと・`figma.properties.children` に配列以外を渡すことは `MockUnsupported`（`template_error`）。InstanceHandle に無い名前を読むと、警告（`run.warnings`）を残して `undefined` を返す。SwiftUI のテンプレートで新しい API を使うなら、先にモックに足す（`lib/run/figma-mock.mjs`）。
  - **読み取りを記録する**：メソッド・property 名・そのときの値・対応表のキー・キーがあったか。「Figma の property を読んでいるか」「対応表に Figma の値がすべてあるか」は、この記録で判定する。
  - renderProp などのヘルパーは、CLI の `dist/react/parser_template_helpers.js` の関数をそのまま使う（作り直さない）。
  - 入れ子のレイヤーは snapshot の `layers` から探し、見つかったインスタンスで読む property は、その部品の snapshot の定義で確かめる。

### 6.5 出力を読む（`lib/run/read-output.mjs`）

- `figma.code` の結果（コード例の文字列）を、React・RN は TypeScript の `createSourceFile`（TSX）、SwiftUI は tree-sitter-swift で読む。どちらで読むかは `codeCheck` ではなく、テンプレートの `language`（`swift` かどうか）で決まる。
- 読む前に、入れ子のインスタンス・slot・読めなかった部分を目印（`FCC_INSTANCE`・`FCC_SLOT`・`FCC_ERROR`。JSX では `<FCC_INSTANCE />`、Swift では識別子）に置き換える（`renderSections`）。
- 状態ごとに、一番外側の要素（呼び出し）だけを読み、`{ root, args: [{ prop, value }], children, spread, positional, trailingClosures, problems }` を記録する（`readOutput`）。読めなければ `template_output_unreadable`。
  - `root`：要素（呼び出し）の名前。`args`：書いた props（Swift は引数ラベル）と値。`children`：子要素があるか。`spread`：`{...props}` の展開があるか。`positional`：ラベルの無い引数の数（Swift）。`trailingClosures`：後置クロージャの数（Swift）。
  - 値は 3 つに分ける。`literal`（文字列・数値・真偽値・Swift の `.case`。値だけの `prop` は `true`）、`absent`（`prop={undefined}`・`{null}`・`nil`：書いてあるが値が無い）、`expression`（それ以外。関数・JSX・変数・目印を含む文字列・Swift の文字列の補間）。

### 6.6 コード側（`lib/code/*`）

- 対象は、`source=` がそのプラットフォームの `repo` の GitHub の URL で、ファイルがあり、出力の一番外側の要素が `component=` のテンプレート（`lib/templates.mjs` の `buildManifest`）。`source=` が別のリポジトリを指していると、コードは照合しない。
- `index.mjs` の `READERS` が、`platforms.json` の `codeCheck` で reader を選ぶ。どの reader も同じ形を返す（新しい言語の reader もこの形にする）：
  - `status`：`ok`・`missing`（ファイルが無い）・`no-export`（部品の書き出しが無い）・`unresolved`（読み切れない。`reason` つき）・`not-component`（呼び出せない書き出し）。`ok` 以外は、`no-export` が `code_export_missing`、`unresolved` が参考の `code_unresolved` になり、ほかはコードを照合しない。
  - `props`：`{ [名前]: Set<受け付ける値> | null }`。`null` は値を問わない。
  - `info`：`{ [名前]: { own, function } }`。`own` はリポジトリで宣言したものか、`function` は関数型（コールバック・クロージャ）か。
  - `signatures`：呼び出しの形（union のメンバー・init）ごとの `{ params, required, own, requiredPositional?, indexed? }`。`params` は受け取る props、`required` は省略できない props、`own` は `code_prop_unmapped` の対象になる props、`requiredPositional` は既定値の無いラベルなしの引数の数（Swift）。`signatures` が無いか空なら、必須の判定をしない（Swift で init の宣言の一部が読めないとき、TypeScript で部品が props を受け取らないとき）。
  - `indexed`：`[key: string]` のような添字の型を持つか。持つと、書いた prop がコードに無くても `code_prop_missing` にしない。
- `typescript.mjs`：テンプレートの `source=` のファイルを TypeScript のプログラムとして読み、`component=` の部品の props の型を型チェッカーで解決する。props ごとに、省略できるか（`?` が無いもの。`key`・`ref` は除く）、受け付ける値（文字列と真偽値のリテラルの union だけを集める。`string`・`number` や数値のリテラル、オブジェクトなどが 1 つでも混ざれば「値を問わない」）、関数型か（undefined・null を除いた全部のメンバーが呼び出せる型）、リポジトリで宣言したものか（node_modules から継承したものでないか）、union のメンバー（判別共用体）を読む。型を読むには、そのリポジトリの依存（`npm ci`）が入っている必要がある（入っていなければ `code_unresolved` の参考になり、誤検出はしない）。
- `swift-source.mjs`（SwiftUI）：ビルドせずに（Swift のツールチェーンは要らない）、tree-sitter-swift で読む。読むのは、テンプレートの `source=` のファイルと、同じモジュールの中で `struct`・`class`・`enum`・`actor`・`protocol`・`extension`・`typealias` の後に部品（とたどる型）の名前を書いたファイル（文字列で探してから読む）。モジュールは、`Sources/<Target>` の下ならそのフォルダ、そうでなければリポジトリ全体。`.build`・`Pods`・`Carthage`・`DerivedData`・`node_modules`・`*Tests`・ドットで始まるフォルダなどは見ない。部品の型の `init`（`minimumAccessLevel` 以上。既定 public。型の extension・同じモジュールのプロトコルの extension の init も含む）ごとに、引数ラベル・既定値の有無（宣言の ` = …`）・引数の型（enum ならその case。入れ子の型・typealias はたどる。クロージャか）を読む。コンパイラが書く init（struct の memberwise init、enum の `init?(rawValue:)`、同じモジュールの親クラスから受け継ぐ init）も組み立てる。読めないもの（マクロ、別のモジュールの型・親クラス、extension しか無い型、`#if` の中の保存プロパティ、tree-sitter のエラー）は `code_unresolved` の参考にし、要対応にしない（[13](#13-限界と推定している点)）。中身と限界はファイルの先頭のコメント。
- `imports.mjs`：テンプレートの `imports` を、React・RN はリポジトリと同じモジュール解決（package.json の types / main、`figma.config.json` の `importPaths`、tsconfig の `paths`）で探し（`importPaths` は platforms.json の `figmaConfig` ではなく、リポジトリ直下の `figma.config.json` から読む）、名前がその export にあるかを型チェッカーで確かめる。Swift はモジュール名が `Package.swift` の product・target か `Sources/` のフォルダ名か Apple のフレームワークかを確かめる（どれも無いリポジトリでは参考の `import_unresolved`）。

### 6.7 判定（`lib/check.mjs`）

`checkPlatform({ snapshot, manifest })` が部品ごとに判定し、`issues`・`allowed`・`notes` に振り分けます。ルールは [7](#7-判定のルール要対応になるもの)。`describeIssue`（1 件）・`describeIssues`（一覧。重なった kind を 1 行にまとめる）が日本語の文言を作り、標準出力・Notion・Issue に使います。

### 6.8 ラチェット（`check.mjs` の `issueKey`・`regressions`、`commands.mjs` の `prCheckCommand`）

- `issueKey`：不一致を見分ける値。`kind`・`side`・`prop`・`props`・`values`・`figmaProp`・`message`・`template`・`when` をつなぎ、あるときだけ `layer`・`in`・`method`・`root`・`module`・`from` を足す。これ以外のフィールドはすべて入らない（例：`candidates`・`states`・`of`・`sample`・`component`・`sometimes`・`to`・`renamedTo`・`file`・`reason`・type_mismatch の Figma 側の型 `figma`）。そのため、Figma 側の型だけが変わった `type_mismatch` は「増えた」にならない。同じ種類でも別の prop・別の欠けた状態なら別物。issue に新しいフィールドを足してキーに含めるときは、`extra` と同じく「あるときだけ足す」にする（そうしないと、古い基準と比べたとき全部が「増えた」になる）。
- `regressions(baseline, current)`：基準になく、今の照合にあるものを返す。1 件でもあれば pr-check は終了コード 1。
  - 見るのは今の `drift`・`orphan` の部品の issues。
  - 基準で `in_sync` か `drift` だった部品が `unmapped` になると、`template_removed` として返す。
  - 基準に無く、新しく読めなくなったテンプレート（`unreadable`）は、`id: "-"` の `template_unreadable` として返す。
- 判定のルール（`check.mjs`）を変えても、`run` は「変化あり」にしない（比べるのは Figma の公開日時・各リポジトリの commit・platforms.json だけ）。ルールを変えたら `run --full` で基準の state を作り直す。そうしないと、pr-check と次の run が、変えたルールの分を「増えた」と出す。
- 基準（report と snapshot）は、既定で作業フォルダの `state/`（前回の照合の結果）から読む。比べる側（ブランチ）のツリーの中身は基準にならないので、変更の中で判定を緩められない。state が無ければ止める。
- state を git で管理している場合だけ、`--baseline-ref` の commit から `git show` で読める（`lib/baseline.mjs`。読めなければ止める。作業フォルダの state には戻らない）。[9.1](#91-実行のしかた) の補足。
- `run` の「増えたずれ」「解消したずれ」も、同じ `regressions` で前回の report と比べる（`lib/runner.mjs` の `compareReports`）。

### 6.9 出力（`notion.mjs`・`issues.mjs`・`ui-mappings.mjs`・`parse-check.mjs`）

- **Notion**：1 行 = 1 部品（snapshot の部品と report の結果を合わせたもの）。行は `Node ID` の列で見分ける。列は [9.3](#93-notion-に作るデータ項目出し先に-notion-を使うとき)。同期キー（行の内容のハッシュ）が変わった行だけ更新する。人が書く列（担当・メモ）には触らない。Figma からもテンプレートからも消えた部品の行は残る（ゴミ箱に移すのは、解消した `allowlist:` の行だけ）。
- **Issue**：要対応の部品（`drift`・`orphan`、どの部品にも当たらない許容リストのキーの `allowlist:<キー>` の行）ごとに、そのプラットフォームのリポジトリに 1 件（ラベル `ds-sync`。`--platform <id>` で絞れる）。本文に 2 つの目印を入れる。
  - `<!-- ds-sync:<プラットフォームの id>:<ノード ID か allowlist:キー> -->`：既存の Issue を探す。
  - `<!-- ds-sync-fingerprint:<fingerprint> -->`：本文にこの指紋が無ければ本文を書き換える。指紋は `hash({ id, Figma の部品の hash, issues })`（`allowlist:` の行は `hash({ key, issues })`）なので、Figma の部品の property の定義が変わるだけでも書き換わる。`orphan` の行には指紋が無いので、本文そのものを比べ、変わったとき（名前・テンプレートの場所など）だけ書き換える。
  - 要対応が消えたら（と、`allowlist:` の行が消えたら）コメントを付けて閉じる。report から消えた部品（Figma から消え、テンプレートも無い）の Issue は閉じない。
- **ui-mappings**：`figma connect publish` は、Figma の画面で手作業で付けた接続を上書きせず警告だけ出す。その警告を読み、部品をまとめて Issue にする（アイコンは `*.figma.batch.json` で見分ける）。
- **parse-check**：CLI の parse の結果（`figma connect parse` の JSON）と、ds-sync が読んだテンプレートを突き合わせる（公開されるものと照合したものが同じであることの確認）。見るのは、数（テンプレート＋アイコン）、別の Figma ファイルを指していないか、重複、ラベル、言語、パーサーを使わない方式か（`isParserless`）、リンク先のファイルがあるか、実行する JavaScript が同じか、parse の結果に出てこないテンプレートが無いか。1 つでも違えば終了コード 1。

## 7. 判定のルール（要対応になるもの）

**Figma ↔ テンプレート**

| 種類 | 条件 |
|---|---|
| `unaccounted` | Figma の property を、テンプレートがどの状態でも読んでいない（許容リストに無い） |
| `figma_prop_unused` | 読んではいるが、その値だけが違う状態どうしで、出力（コード・入れ子の参照・imports・metadata）が一度も変わらない |
| `missing_prop` | テンプレートが読む property が Figma に無い（入れ子のインスタンスで読んだものは、そのインスタンスの部品が snapshot にあるときだけ、その部品の定義で確かめ、`layer` を付ける。`findText` で読んだものは除く） |
| `type_mismatch` | 読み方の種類が違う（VARIANT を getString で読む など） |
| `option_added` / `option_removed` | Variant の値とテンプレートの対応表が合わない |
| `missing_layer` | テンプレートが名前で探すレイヤーが、どの状態にも無い（一部の variant にだけあるものは除く。SLOT の property を持つ部品、Figma に無い variant の組み合わせの状態、レイヤーを記録していない snapshot では判定しない） |
| `component_renamed` | ノード ID が同じで Figma の部品名が変わった（許容リストの `$renamed` で解消） |
| `orphan` | テンプレートの指すノードが Figma に無い |

**テンプレート ↔ コード**

| 種類 | 条件 |
|---|---|
| `code_prop_unmapped` | コンポーネント自身が宣言した props（Swift は `minimumAccessLevel` 以上の init の引数。既定 public）を、どの状態でも渡していない。関数型・`key`・`ref`・node_modules から継承したもの・型が undefined だけのものは数えない |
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
| `template_output_unreadable` | 出力のコード例を構文として読めない（対応表に Figma の値が無く `getEnum` が外れた状態は数えない。`option_added` が理由を言うため） |
| `duplicate_template` | 同じノードを指すテンプレートが複数ある |
| `stale_allow` | 許容した項目が、Figma・コードにもう無い。キーが、そのプラットフォームでテンプレートのある部品のどれにも当たらない（`allowlist:<キー>` の行になる。テンプレートの無い Figma の部品の名前も当たらない）。`$roots` の要素をもう出していない。キーが部品の古い名前（`renamedFrom`）で当たっている（許容は効かせたまま、`renamedTo` を付けて知らせる） |
| `allow_pending_resolved` | 「Figma の対応待ち」の props に対応する property が Figma にできた |
| `allow_invalid` | 許容リストの書き方の誤り |
| `template_removed`（pr-check・run の増えたずれのみ） | 基準では接続していた部品のテンプレートが消えた |
| `template_unreadable`（pr-check・run の増えたずれのみ） | 基準に無く、新しく読めなくなったテンプレート（`parseRawFile` の失敗・node-id の無い url）。照合では要対応の数に入らず、その部品は `unmapped` になる |

**参考（要対応にしない）**：`code_value_extra`（コードの方が値が多い）、`code_unresolved`（依存が入っていない。Swift のソースで読めないもの＝マクロ・別のモジュールの型など）、`code_prop_function_skipped`、`code_prop_other_signature`（使っていない union のメンバー・init）、`code_required_unjudged`（`{...props}` の展開などで判定しなかった状態）、`code_not_compared`、`import_unresolved`、`allow_unneeded`、`figma_prop_unjudged`（判定しなかった Figma の property。全状態で例外、値が 1 つだけ、比べる組が無い）。

**誤報を避けるための決まり**

- 一部の状態だけで例外になる部品は、最後まで動いた状態で判定する。全状態で失敗したときは、「使っていない」の判定（参考の `figma_prop_unjudged` に回す）と、出力・一番外側の要素・imports・コード側の判定をすべて止める（その部品は `template_error` で要対応）。
- union の props（init が複数）は、テンプレートが書いた props を受け取れる形のうち、渡していない props が一番少ない形で判定する。
- 必須の判定は、状態ごとに union のメンバーか init のどれか 1 つで呼べれば一致。

**テンプレート ↔ コードの比べ方（`check.mjs` の `checkRoot`・`checkCode`・`checkRequired`・`checkUnmapped`）**

入力は、状態ごとの出力の読み取り（[6.5](#65-出力を読むlibrunread-outputmjs)）と、reader の結果（[6.6](#66-コード側libcode)）です。コードと比べるのは、出力の一番外側の要素が `component=` の部品になっている状態だけです。

1 の `checkRoot` は、コードを読むかどうかに関係なく、`component=` があり動いた状態があれば必ず走ります（`source=` が別のリポジトリを指していても `code_root_mismatch` は出る）。2〜6 はコードを読めたときだけです。

コードを比べないとき：`source=` が自分のリポジトリのファイルを指していなければ、コードは読まない（どの状態も別の要素を出しているときだけ、参考の `code_not_compared`。`$code` の許容はそのまま「許容した差分」にする）。リンク先のファイルが無ければ `source_missing`、部品の書き出しが無ければ `code_export_missing`、読み切れなければ参考の `code_unresolved`、呼び出せない書き出し（`not-component`）なら何も出さない。この 4 つのときは、`$code` の許容は「許容した差分」にも `stale_allow` にもならない。

1. **一番外側の要素**（`checkRoot`）：`component=` と違う要素を出す状態は、要素ごとに `code_root_mismatch`（`when` つき）。許容リストの `$roots` にある要素は除く。
2. **書いた prop**：コードの `props` に無ければ `code_prop_missing`（`indexed` のときは出さない）。候補（`candidates`）は、リポジトリで宣言した props のうち、どの状態でも書いていないもので、名前が近いもの（`similarName`：大文字小文字と英数字以外を無視して比べ、`is`・`has`・`show` の接頭辞を外して同じ、3 文字以上で一方が他方を含む、または編集距離が長い方の 4 分の 1 以下（最低 1））。
3. **書いた値**：値が `literal` のときだけ、コードの受け付ける値（`props[名前]`）と比べる。受け付ける値が `null`（値を問わない）なら比べない。Swift は enum の case（`.case`）だけを比べる（文字列・数値は `ExpressibleBy…Literal` の型でも受け付けるため）。受け付けなければ `code_value_missing`。
4. **コードの方が多い値**：Figma の VARIANT と同じ名前（大文字小文字・`_`・`-`・空白を無視）の prop で、全部の状態でリテラルを書いているときだけ、書いていない文字列の値を参考の `code_value_extra` にする。
5. **必須**（`checkRequired`）：2 で `code_prop_missing` が 1 つでも出た部品は判定しない。TEXT の property が空の状態は除く。`{...props}` の展開か後置クロージャがある状態は判定せず、参考の `code_required_unjudged` にまとめる。残りの状態ごとに、書いた props を全部受け取れる形（`indexed` の形は何でも受け取れる）のうち、必須（`required`）を全部渡していて、ラベルなしの引数が `requiredPositional` 以上あるものがあれば一致。受け取れる形が 1 つも無い状態（union の別々のメンバーの props を混ぜて書いたなど）は判定しない（何も出さない）。受け取れる形はあるが、どれも必須が足りなければ、足りない数が一番少ない形の不足分を、prop ごとに `code_required_missing` にする（欠けた状態の条件を `when`、その数を `states`/`of`、例を `sample` に入れる）。`absent` の値は「渡していない」、子要素があれば `children` を渡したと数える。ほかの状態では書いているのに一部で欠けるものには `sometimes` を付ける（renderProp は false・空文字・undefined を出さないため）。ラベルなしの引数が足りないときは prop の名前の代わりに `(ラベルなしの引数)` と出す。
6. **渡していない props**（`checkUnmapped`）：どれかの状態で書いた props（`absent` と `children` を含む）を「使った」とする。使う形は、書いた props を全部受け取れる形（無ければ全部の形）のうち、関数型でない未使用の `own` が一番少ないもの。その形の `own` のうち使っていないものを、関数型なら参考の `code_prop_function_skipped` に、許容リストの `$code` にあれば「許容した差分」に、それ以外は `code_prop_unmapped` にする。ほかの形にだけある未使用の props は参考の `code_prop_other_signature`。`$code` に書いた prop をコードが宣言していなければ `stale_allow`。
7. **表示のまとめ方**（`describeIssues`）：同じ部品・同じ prop で `code_required_missing` と `code_prop_unmapped` が両方出たときは、人向けの文言（check・pr-check・run の標準出力、Notion、Issue）では 1 行にまとめる。`report.json` とラチェットには両方とも残る。

## 8. 許容リスト

各プラットフォームのリポジトリに置き、場所を `platforms.json` の `allowlist` に書きます。最初はスキルの `templates/allowlist.json`（`<skill>/templates/allowlist.json`。中身は `$comment` だけ）をコピーして空のまま照合し、直せないずれだけを足します。部品ごとに書き、キーは Figma の部品名・テンプレートの component 名・ノード ID のどれでも構いません。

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
    "$renamed": "古い Figma の部品名（改名を確認したとき。配列でもよい）"
  }
}
```

- **読み方**（`lib/templates.mjs` の `parseAllowlist`）：部品のキーの中で、`$code`・`$roots`・`$renamed` 以外の `$` で始まるキーは読み飛ばし（`$Code` のような打ち間違いも黙って飛ばす）、それ以外は Figma の property の許容として読む。理由は文字列か `{ "reason": "…" }`。`$code` の中の各 prop の値が文字列なら `code-only`。
- **当て方**（`check.mjs` の `checkPlatform`）：その部品に当たるキー（Figma の部品名・テンプレートの component 名・ノード ID・Figma の古い名前）の中身を全部合わせて使う。古い名前で当たったキーは、許容を効かせたまま `stale_allow`（`renamedTo` つき）で知らせる。
- **Figma 側の許容**は、`unaccounted` と `figma_prop_unused` の両方を消す。テンプレートがその property を使うようになっても、要らなくなったとは知らせない（`allow_unneeded` は `$code` だけ）。その property が Figma から消えたら `stale_allow`。
- **`allow_invalid`** になるのは、区分の誤り、`$roots` がオブジェクトでない、`$renamed` が文字列（か文字列の配列）でない、の 3 つ。許容リストが JSON として読めないと、照合全体が例外で止まる（終了コード 1）。

- **区分**：`code-only`（コードにしか無く、Figma に出す予定もない）、`pending-figma`（Figma の対応待ち。`figmaProperty` の property、省略時は同じ名前（大文字小文字・空白・記号を無視、先頭の `is`・`has`・`show` を外して同じ）の property が Figma にできたら `allow_pending_resolved`）。
- **全部品に効く書き方は無い**：`"*"` などは効かず、`stale_allow` になる。テンプレートから引数が消えたことを隠さないため。
- **許容リストそのものも監査する**：古い項目・当たらないキー・誤った区分はずれになる。
- `node <skill>/sync/scripts/draft-allowlist.mjs [--repo <id>=<dir> …]` で、今のずれから案（理由の下書き・区分、人が見るべき点は `$review`）を作業フォルダの `proposals/`（`allowlist-draft.json` と、人の判断が要るものの表 `allowlist-review.md`）に作れる。案は各リポジトリに書き込まないので、人が見て写す。よく出る props の理由（`KNOWN`）と、許容せずテンプレートで直すもの（`TEMPLATE_FIXES`）の表は、汎用の例だけが入っているので、導入先の DS に合わせて育てる。

## 9. 実行のしかたとトークン

### 9.1 実行のしかた

**前提**：エージェント（または人）がスキルのフォルダのコマンドを動かします。実行環境は、Node.js 20 以上（推奨 22）と git（2.31 以上）があればよく、OS は問いません。毎回同じマシンで動かします（作業フォルダの state がそこに残る）。Swift のコードはソースを直接読むので、Swift のツールチェーンは要りません。

ふだんは 2 つのコマンドだけを使います（エージェントのスキルもこの 2 つを動かす）。どのディレクトリから動かしても同じです（設定と状態は作業フォルダから読む）。

```sh
npm ci --prefix <skill>/sync --ignore-scripts   # 初回と、スキルを更新した（フォルダを入れ替えた）とき
node <skill>/sync/ds-sync.mjs doctor            # 動かせる状態か（作業フォルダ・設定・依存・各リポジトリ・環境変数・通信・state）を一覧にする
node <skill>/sync/ds-sync.mjs run               # 変化があれば照合し、要約を出す（変化が無ければすぐ終わる）
```

作業フォルダを既定（`~/ds-sync`）以外にするなら、どのコマンドにも同じ `DS_SYNC_HOME=<フォルダ>` を付けます（エージェントの実行環境の環境変数に入れておく）。

**`doctor [--repo <id>=<dir> …] [--offline]`** は、次を確かめて項目ごとに「OK / 要対応 / 飛ばした」と直し方を出します。必須の項目が要対応なら終了コード 1。トークンは**有無だけ**を出し、値は出しません。

| 項目 | 確かめること |
|---|---|
| Node.js | 20 以上か |
| git | 2.31 以上か（`CHECKOUT_TOKEN` を引数ではなく環境変数で git に渡すため。[9.2](#92-トークン個人に紐づかないもの環境変数かファイル)） |
| 場所の環境変数 | `DS_SYNC_HOME`・`DS_SYNC_CONFIG`・`DS_SYNC_STATE_DIR`・`DS_SYNC_TOKENS_FILE` が相対パスなら要対応（絶対パスか `~` にする。[5](#5-コマンドと環境変数)） |
| 作業フォルダ | `DS_SYNC_HOME`（既定 `~/ds-sync`）があるか。無ければ作り方（`mkdir -p ~/ds-sync && cp <skill>/sync/platforms.example.json ~/ds-sync/platforms.json`）を出す |
| platforms.json | あるか、ひな形の値が残っていないか、必須の項目（fileKey・各プラットフォームの id・name・repo・codeCheck）、`dir` の無いプラットフォームの `id`・`repo` の形、`codeCheck` が `typescript` か `swift-source` か、`minimumAccessLevel` が Swift のアクセスレベルか |
| 依存 | `npm ci --prefix <skill>/sync` で入るもの（@figma/code-connect・typescript・tree-sitter・tree-sitter-swift） |
| 各リポジトリ | `--repo`・`dir`・`.platforms/<id>` のどれかが手元にあるか。あれば figma.config.json・許容リスト・（TypeScript なら）node_modules。無ければ `git ls-remote` で取得できるか |
| トークン | FIGMA_TOKEN（必須）があるか、どこから読んだか（環境変数／ファイル）。無ければ set-tokens.sh の実行のしかたを出す。トークンのファイルを本人以外が読める（ファイルかフォルダにグループ・その他の読み取り権限がある）・持ち主が本人でない・作業フォルダの中にあるときは要対応（直し方 `chmod 600`・`chmod 700`）。ファイルがあっても読めないときはその旨。Notion はトークンとデータソースの ID（環境変数か platforms.json）の両方があるか、両方ないか（片方だけなら直し方：set-tokens.sh か notion-setup）。CHECKOUT_TOKEN・DS_SYNC_GITHUB_TOKEN は有無だけ |
| 通信（`--offline` で飛ばす） | Figma の REST API にトークンで届くか（公開済みの一覧を 1 回読む）、Notion のデータソースが読めるか。プロキシや許可リストで止められていれば、その旨と「実行環境で api.figma.com・api.notion.com への通信を許可する」を出す |
| 照合の状態 | 作業フォルダの `state/` に前回の結果があるか（無ければ「次の run が初回の照合になる」。要対応にはしない） |

**`run [--full] [--no-notion] [--fail-on-new-drift] [--repo <id>=<dir> …]`** は、[3](#3-全体の流れ) の 0〜7 を順に行います。

- **変化の見方**：Figma はライブラリの公開日時（`state/publish-index.json`）、各リポジトリは commit（`state/run-index.json`。取ってくるものは `git ls-remote` の GitHub の main、`dir`・`--repo` で渡した手元のものはそのフォルダに触れた最後の commit）と `platforms.json` の中身を、前回の run の値と比べます。どれも同じなら照合せず、**作業フォルダのファイルを何も書き換えません**（動いている間の `.run.lock` だけは作って消す）。公開していない Figma の編集と、手元の commit していない変更は「変化」に入らないので、ときどき（例：月に 1 回、テンプレートや許容リストを手で変えた後）は `--full` で回します。
- **取ってくるもの**：照合に進むと決まったら、取ってくる対象（`dir`・`--repo` で渡していないもの）のうち、次のどれかに当たるものだけを `.platforms/<id>` に取り直します（GitHub の main の浅い clone。package-lock.json があれば `npm ci`）。当たらないものは前回の取得分（と node_modules）をそのまま使います。`--full` でも同じです（commit が同じなら中身も同じため）。
  - 手元の `.platforms/<id>` が無い
  - 手元の commit が GitHub の main の commit と違う（例：React は変化なし、Swift だけ新しい commit → Swift だけ取り直す）
  - GitHub の main の commit を読めなかった（手元が古いかもしれないため）
  - 手元の中身が変えられている（追跡しているファイルに変更がある。`git status --porcelain --untracked-files=no`。`npm ci` で増える node_modules などの追跡していないファイルは数えない）

  取り直しに失敗したら、その run はエラー（終了コード 1）で止まり、前回の取得分は残ります。取り直しの前に、前の run が途中で止まって残した一時フォルダ（`.platforms/<id>.tmp-*`）を消します。**照合は、取り直したかどうかに関わらず全部のプラットフォームで行います**（Figma 側の変化は全部に効き、Notion の行もプラットフォームごとの列を持つため）。

- **同時に動かさない**：`run` は、作業フォルダに `.run.lock`（`$DS_SYNC_HOME/.run.lock`。`.platforms/` の横）を作ってから始め、終わったら消します。ロックには pid と開始時刻を書きます。作業フォルダに置くのは、`DS_SYNC_STATE_DIR` だけが違う run 同士でも、同じ `.platforms/` を取り直し合わないためです。予約実行と手で動かした `run` が重なったときは、あとから始めた方が「別の run（pid …、… に開始）が動いています」と出して終了コード 2 で止まります。次の場合は古いロックとみなして引き継ぎます：前の run が強制終了されてロックだけが残っている（その pid のプロセスが無い）、または開始から `DS_SYNC_LOCK_MAX_HOURS`（既定 6 時間）を過ぎている（pid が別のプロセスに再利用されていても止まり続けないため）。2 つの run が同時に古いロックを引き継ごうとした、読む直前に消えた、という取り合いでは、もう一度試し、それでも取れなければ終了コード 2 で止まります（1 にはしない）。
- **要約**：標準出力に出します（エージェントのスキルはこの出力から報告を作る）。照合した理由（変化があった Figma の部品・commit が変わったリポジトリ）、プラットフォームごとの「取り直した／前回の取得分を使った（commit の先頭 7 文字）」、照合の日時、使った snapshot の取得日時、前回の照合の日時、プラットフォームごとの件数、Notion を更新したか、前回の report と比べて新しく増えたずれ（`regressions`）と解消したずれ。前回の report が無い初回は、今あるずれをすべて「増えた」として数えます。照合しなかった回は、その理由と前回の照合の日時だけを出します。
- **終了コード**：照合を終えたら、ずれがあっても 0（記録が役目）。`--fail-on-new-drift` を付けたときだけ、増えたずれがあれば 1。設定・環境の誤り（platforms.json・依存・FIGMA_TOKEN）と、別の run が動いている（ロック）は 2。照合の途中の失敗（通信・clone など）は 1。git が失敗したときのエラーの文は、サブコマンド・対象の URL・終了コード・git の stderr だけで、コマンドラインも環境変数も含みません（stderr にトークンが出ていれば伏せる）。
- **書くもの**：作業フォルダの `state/`（figma-snapshot・report・publish-index・run-index）と `.platforms/`（と、動いている間だけ `.run.lock`）。state は作業フォルダに残り、次の run の比較に使います。**commit・push はしない**。
- **定期的に回す**：スキルを定期的に動かします（[10.7](#107-定期的に回す)）。変化が無ければ、`run` は Figma の REST API を 2 回（公開済みの component set と component の一覧）と、取ってくるリポジトリごとに `git ls-remote` を 1 回呼ぶだけで終わります。スキルの定期の照合はその前に `doctor` も呼ぶので、その分（Figma の REST API 1 回、Notion を使うなら Notion の API 1 回。手元に無いリポジトリがあればその `git ls-remote`）が足され、1 回の起動で Figma の REST API は合わせて 3 回です（トークンが `X-Figma-Token` で受け付けられず `Authorization: Bearer` で送り直すときは、その分増える）。通信を減らしたいなら、定期の照合の `doctor` を `--offline` にする選択肢もあります（通信と取得できるかの確認を飛ばす。そのときは届かない・トークンが違うといった問題は `run` の失敗（終了コード 1）で分かる）。どちらでも短い間隔で負担は小さいです。間隔と、`doctor` を `--offline` にするかは導入先が決め、[PROJECT.md](PROJECT.md) に書きます。

`run` の中身を 1 つずつ動かすこともできます（[5](#5-コマンドと環境変数)。`poll` → `snapshot` → `check` → `notion`。取ってくるのは `node <skill>/sync/scripts/checkout-platforms.mjs --install`）。

**変更を確かめる（任意）**：ブランチや作業中の変更で、前回の照合より不一致が増えていないかを見ます（マージの判定に使うかどうかは導入先が決める）。

```sh
# 比べる側（ブランチ）を checkout したディレクトリを --dir に。基準は作業フォルダの state（前回の照合の結果）
node <skill>/sync/ds-sync.mjs pr-check --platform <id> --dir <checkout したディレクトリ>
```

> **補足：state を git で管理している場合**（任意）。ds-sync は state を commit しませんが、作業フォルダ（か state のフォルダ）を自分で git のリポジトリにして commit しているなら、ある commit の state を基準にできます。
>
> ```sh
> node <skill>/sync/ds-sync.mjs pr-check --platform <id> --dir <dir> --baseline-ref <ref（例：main）> \
>   [--baseline-repo <state を置いたリポジトリ（既定は作業フォルダ）>] [--baseline-path <そのリポジトリの中の state の場所>]
> ```
>
> `--baseline-path` を省くと、使っている state のフォルダ（作業フォルダの `state/` か `DS_SYNC_STATE_DIR`）がそのリポジトリの中にあればその位置、無ければ `state` を読みます。基準の commit・ファイルが読めなければ止まります（作業フォルダの state には戻らない）。`origin/<branch>` がまだ取ってきていなければ、読み取りだけで 1 回 fetch します。環境変数 `DS_SYNC_BASELINE_REF`・`DS_SYNC_BASELINE_REPO`・`DS_SYNC_BASELINE_PATH` でも渡せます。

**公開される内容を確かめる（任意）**：各プラットフォームのリポジトリで、公式 CLI の parse の結果と ds-sync が読んだテンプレートを突き合わせます。

```sh
npx figma connect parse --outFile .code-connect/parsed.json --exit-on-unreadable-files   # SwiftUI は node scripts/swift-code-connect.cjs connect parse …
node <skill>/sync/ds-sync.mjs parse-check --platform <id> --dir .
```

**Code Connect の公開**は ds-sync の外で、各リポジトリで人が `figma connect publish`（SwiftUI は `node scripts/swift-code-connect.cjs connect publish`）します。公開のログ（`… 2>&1 | tee publish.log`）を `node <skill>/sync/scripts/ui-mappings.mjs publish.log` に渡すと、Figma の画面で付けた接続（publish が上書きしないもの）を一覧にします（`--repo <owner/name>` とトークンがあれば Issue にもする）。

**SwiftUI のコード**：ds-sync は Swift のリポジトリの main のソースをそのまま読みます（ビルドしない）。Swift の部品を変えて main に入れれば、次の `run` でその commit から照合されます。

### 9.2 トークン（個人に紐づかないもの。環境変数かファイル）

**読む順**：ds-sync はトークンを **環境変数 → トークンのファイル** の順に読み、最初に値があったものを使います（`lib/tokens.mjs` の 1 か所で決める）。トークンの値は出力しません（`doctor` も「設定あり（環境変数／ファイル）」と、有無と読んだ場所だけ）。

**トークンのファイル**：`~/.config/ds-sync/tokens.env`（環境変数 `DS_SYNC_TOKENS_FILE` で変えられる。`~` を展開する）。人が**自分のターミナル**で `set-tokens.sh` を実行して保存します（エージェントには実行させず、トークンの値もエージェント（チャット）に渡さない）。

- ファイルは**平文**です。ディスクの暗号化を使ってください。
- 権限はファイル 600・フォルダ 700 にします（set-tokens.sh はそう作る。緩いと `doctor` が要対応、`run` などは警告を出す）。
- **作業フォルダ（`DS_SYNC_HOME`）やスキルのフォルダの外**に置きます（エージェントが読むフォルダなので。中にあると `doctor` が要対応）。バックアップ・同期のフォルダに入れないでください。

環境変数（実行環境のシークレットの機能など）に入れてもよく、そのときは環境変数が優先します。

```sh
bash <skill>/sync/scripts/set-tokens.sh                         # ファイルに保存する。項目ごとに値を聞く。Enter だけなら飛ばす（今の値を残す）
bash <skill>/sync/scripts/set-tokens.sh --status                # 各トークンがファイルにあるかだけを出す（値は出さない）
bash <skill>/sync/scripts/set-tokens.sh --delete NOTION_TOKEN   # ファイルから 1 つ消す
```

- 項目ごとに、何のトークンか・どこで作るか・要る権限（下の表と同じ）を表示します。
- **保存のしかた**：`umask 077` で、無ければフォルダを 700・ファイルを 600 で作ります。値は `read -s`（画面に出さない）で受け取り、すぐに `printf`（bash の組み込み）でファイルに書いて変数から消します。値はコマンドラインの引数（`ps` で見えるもの）にも、外部のコマンドの引数にも、シェルの履歴・ログにも載りません。同じ名前の行があれば置き換え（ほかの行は残す。一時ファイル（600）に書いてから `mv`）、空の入力なら今の値を残します。持ち主が本人でないファイルは書き換えません。
- **ds-sync が git に渡すとき**：`CHECKOUT_TOKEN`（無ければ `GITHUB_TOKEN`）は、git のコマンドラインの引数（`ps` で見えるもの）には載せず、環境変数（`GIT_CONFIG_COUNT`・`GIT_CONFIG_KEY_n=http.https://github.com/.extraheader`・`GIT_CONFIG_VALUE_n=AUTHORIZATION: basic …`。git 2.31 以上が読む）で、github.com への接続にだけ付けます。clone などが失敗したときのエラーの文にも、コマンドラインと環境変数は入れません（git の stderr にトークンが出ていれば、平文も base64 も伏せる）。環境変数は同じユーザーのプロセスからは読めるので（`ps eww` など）、照合を動かす実行環境のユーザー（OS のアカウント）を人と共有しないでください。
- 端末が無いところ（エージェントのシェルなど）では、保存も `--delete` も始めずに止まります（エージェントには保存も削除もさせない）。`--status` は有無だけを出すので、端末が無くても動きます。
- **ファイルの形式**：`NAME=value` の行。`#` で始まる行と空行は読み飛ばし、名前と値の前後の空白と、値全体を囲む引用符（`"…"`・`'…'`）は外します。最初の `=` で分けるので、値に `=` を含めてもよい。シェルの文法ではありません（ds-sync が自分で読む。`source` しない。変数の展開もしない）。手で書いてもよいですが、権限を 600 にしてください。
- エージェントには、このファイルを読ませない・開かせない・表示させない・コピーさせないでください（スキルにもそう書いてある）。
- 間違えてチャットにトークンを貼ったら、そのトークンは無効にして作り直し、このスクリプトで保存し直します。
- 予約実行でも、ファイルと環境変数はそのまま読めます（ログインの状態などに左右されない）。

| 名前 | 中身 | 使うもの | 要否 |
|---|---|---|---|
| `FIGMA_TOKEN` | Figma のプランアクセストークン（REST API 用、読み取り：`file_content:read`・`library_content:read`） | run・poll・snapshot・doctor | 必須 |
| `NOTION_TOKEN` | Notion の内部インテグレーションのトークン（https://www.notion.so/profile/integrations で作る。機能：コンテンツを読む・更新する・挿入する） | run・notion・notion-setup・doctor | Notion を使うとき（無ければ書かない） |
| `DS_SYNC_GITHUB_TOKEN` | 各リポジトリの Issues: Read and write（`GITHUB_TOKEN` でもよい） | issues・ui-mappings | Issue を使うとき（無ければ何もしない） |
| `CHECKOUT_TOKEN` | private リポジトリの Contents: Read | run・checkout-platforms・doctor（ls-remote） | 任意（無ければ `GITHUB_TOKEN`、それも無ければ git の設定（手元の認証）のまま。照合を動かすユーザーの git が HTTPS でそのリポジトリを読めるなら要らない。予約実行で止まらないよう、パスワードの入力は待たずに失敗する）。`doctor` の `git ls-remote` は環境変数の `CHECKOUT_TOKEN` だけを使い、トークンのファイルの値は使わない（`run`・`checkout-platforms.mjs` はファイルの値も使う） |
| `FIGMA_ACCESS_TOKEN` | Figma のプランアクセストークン（Figma CLI 用。Code Connect の公開・取り消し） | 各リポジトリでの `figma connect publish`（ds-sync の外。set-tokens.sh・トークンのファイルの対象外） | 公開する人・環境 |

Notion のデータソースの ID（`NOTION_DATA_SOURCE_ID`）は秘密ではないので、トークンとは別に、`notion-setup` が `platforms.json` の `notion.dataSourceId` に書きます（環境変数があればそちらが優先）。

REST API 用のプランアクセストークンは Code Connect の書き込みができないので、公開用に Figma CLI 用のものが別に要ります。GitHub のトークンは、GitHub App のインストールトークンや組織のマシンユーザーのものなど、個人に紐づかないものにします。実行環境から外への通信が許可リストで絞られているなら、api.figma.com・api.notion.com・github.com（と npm のレジストリ）を許可します（`doctor` で確かめられる）。

### 9.3 Notion に作るデータ項目（出し先に Notion を使うとき）

照合（`run`・`notion`）は、**列がそろったデータベースがある**前提で、行を足したり更新したりするだけです。データベースは `notion-setup` で一度だけ作ります。

1. Notion で内部インテグレーションを作り（https://www.notion.so/profile/integrations。機能：コンテンツを読む・更新する・挿入する）、そのトークンを `set-tokens.sh` で `NOTION_TOKEN` として保存する（[9.2](#92-トークン個人に紐づかないもの環境変数かファイル)）。
2. データベースを置く親ページを Notion で作り、ページの右上の「…」→「接続」から、そのインテグレーションを追加する。
3. 親ページの URL（「リンクをコピー」）を渡して実行する：
   ```sh
   node <skill>/sync/ds-sync.mjs notion-setup --parent <親ページの URL>
   ```
   親ページの下に、下の表の列を持つデータベース（API `2025-09-03`。1 つのデータソースを持つ）を作り、そのデータソースの ID を `platforms.json` の `"notion": { "dataSourceId": "…" }` に書きます。既に ID があれば作らずに止まります（作り直すなら `--force`）。プラットフォームを足したら `notion-setup --add-columns` で、足りない列（そのプラットフォームの状態の列）だけを足します。

列の名前と種類は、`lib/notion.mjs` の `notionColumns` の 1 か所で決まり、`notion-setup` はそこから作ります（`test/notion-setup.mjs` が、照合の書く列とこの定義が一字一句同じことを確かめている）。手でデータベースを作る場合も、名前は一字一句この通りにし、データソースの ID を `platforms.json` か `NOTION_DATA_SOURCE_ID` に入れます。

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

- プラットフォームを足したら、その表示名のセレクトの列も足す（`notion-setup --add-columns`）。
- 人が書く列（`担当`・`メモ`）や、ほかに足した列には、ds-sync は触らない。
- Notion の API は `Notion-Version: 2025-09-03` を使い、データソースの ID（`platforms.json` の `notion.dataSourceId` か `NOTION_DATA_SOURCE_ID`）で読み書きする。データベースの ID ではなく、そのデータベースのデータソースの ID を使う。
- インテグレーションは、データベースの親ページに接続する（「接続」から追加）。
- 許容リストのキーが当たらなくなった行（`allowlist:…`）は、キーが直るとゴミ箱に移す。

## 10. 初回セットアップ

**いちばん簡単なやり方：エージェントに頼む**

1. スキルを追加する（[10.1](#101-スキルを追加する)。ここだけは人が行う）。
2. エージェントに「**ds-sync をセットアップして**」と頼む。

エージェントはスキルの「C. 初回セットアップ」に沿って、依存を入れ（10.2）、作業フォルダと `platforms.json` を作り（10.3。Figma のファイルの URL・各リポジトリ・読み方などを質問して書く）、各リポジトリに要るものを確かめ（10.4）、トークンと Notion の準備を案内し（10.5）、`doctor` が通ったら初回の照合と定期実行の設定まで進めます（10.6・10.7）。**人がすること**は次だけです。

- トークンを作り、**自分のターミナルで** `bash <skill>/sync/scripts/set-tokens.sh` を実行して保存する（既定はファイル `~/.config/ds-sync/tokens.env`。エージェントやチャットには値を渡さない。[9.2](#92-トークン個人に紐づかないもの環境変数かファイル)）。
- Notion を使うなら、インテグレーションを作り、データベースを置く親ページに接続して、その URL をエージェントに伝える（データベースはエージェントが `notion-setup` で作る）。
- 各リポジトリに足りないもの（許容リスト・Swift の `swift-code-connect.cjs` など）を直す変更の commit・push を許可する（エージェントは許可なく commit・push しない）。
- 定期実行の間隔を決め、エージェントの予約実行などを設定する。

手で行う場合は、以下を上から順に進めます。決めた値は [PROJECT.md](PROJECT.md) を作業フォルダにコピーして書き残しておくと、後で読む人（と LLM）が助かります（作業フォルダを作り直すときにも使える）。

**前提**：照合は、毎回同じマシンでエージェント（または人）が動かします。Node.js 20 以上（推奨 22）と git（2.31 以上）があればよく、OS は問いません。Swift のプラットフォームを照合するときも、Swift のツールチェーンは要りません（ソースを直接読む）。

### 10.1 スキルを追加する

1. このリポジトリの `skills/ds-sync/` を、フォルダごとエージェントのスキルとして置く（[12.3](#123-エージェントのスキルで使う)）。例：Claude Code なら、このリポジトリのルートで
   ```sh
   mkdir -p ~/.claude/skills
   cp -R skills/ds-sync ~/.claude/skills/
   ```
   `~/.claude/skills/ds-sync/SKILL.md` ができます（コピー先を `~/.claude/skills/` にするので、`ds-sync/ds-sync/` と入れ子にならない）。以下、置いた場所を `<skill>` と書きます。
   **スキルを更新するとき**は、古いフォルダを消してから同じように写し、10.2 をやり直します（消さずに写すと、新しい版で消えたファイルが残る。導入先の値と状態は作業フォルダにあるので消えない）：
   ```sh
   rm -rf ~/.claude/skills/ds-sync
   mkdir -p ~/.claude/skills
   cp -R skills/ds-sync ~/.claude/skills/
   ```

### 10.2 依存を入れる

2. スキルのフォルダの中に依存を入れ、テストが通ることを確かめる：
   ```sh
   npm ci --prefix <skill>/sync --ignore-scripts
   npm test --prefix <skill>/sync
   ```
   `<skill>/sync/package.json` の `@figma/code-connect` は、各リポジトリと同じバージョンに固定します（変えるときは配布元のリポジトリで `npm install --prefix skills/ds-sync/sync` して lock も更新し、スキルを入れ替える）。

### 10.3 作業フォルダを作って platforms.json を書く

3. 作業フォルダを作り、設定のひな形を置く（既定の場所なら次のとおり。別の場所にするなら、そのパスを環境変数 `DS_SYNC_HOME` に入れる）：
   ```sh
   mkdir -p ~/ds-sync && [ -e ~/ds-sync/platforms.json ] || cp <skill>/sync/platforms.example.json ~/ds-sync/platforms.json
   ```
   （既に platforms.json があればコピーしない）
4. `~/ds-sync/platforms.json` を書く（[4.1](#41-platformsjson設定の中心)）：Figma の `fileKey`・`fileUrl`、照合から外すページ（`skipPages`）、プラットフォームごとの `id`・`name`・`repo`・`figmaConfig`・`allowlist`・`codeCheck`（React・RN は `typescript`、SwiftUI は `swift-source`。アプリの中の部品で public でない init を読むなら `minimumAccessLevel` も）。使わないプラットフォームは消す。各リポジトリは `run` が `~/ds-sync/.platforms/<id>` に GitHub の main を取ってくる。手元に clone してあるものを使うなら、そのプラットフォームに `"dir"`（絶対パスか、作業フォルダからの相対パス）を書く。
5. `PROJECT.md` を作業フォルダにコピーし、決めた値（対象・照合の間隔・結果の出し先・トークン）を書く（任意）。

### 10.4 各プラットフォームのリポジトリに置くもの

6. `figma.config.json`（Code Connect の設定）とテンプレートを置き、`@figma/code-connect` を devDependencies に入れる（`<skill>/sync/package.json` と同じバージョン）。コード側まで照合するには、テンプレートの `source=` を `https://github.com/<platforms.json の repo>/blob/<ブランチ>/<パス>` の形にする（[4.2](#42-各リポジトリにあるもの)）。すでにテンプレートがあるリポジトリなら、そのまま使えます。
7. 許容リストを置く：`<skill>/templates/allowlist.json` を `platforms.json` の `allowlist` の場所にコピーする（最初は空のまま）。
8. **SwiftUI** のリポジトリは、`<skill>/templates/swift/scripts/swift-code-connect.cjs` を `scripts/` に置き、Code Connect の parse・publish を `npx figma connect …` の代わりに `node scripts/swift-code-connect.cjs connect …` で行う（パーサー不使用のテンプレートだけを読む公式の入り口。`@figma/code-connect` を devDependencies に入れる）。Swift のコードは、ds-sync がリポジトリのソースを直接読みます。

### 10.5 外部のサービスとトークンを用意する

9. **トークンを作る**：Figma のプランアクセストークンを 2 つ作る。REST API 用（`file_content:read`・`library_content:read`）が ds-sync の `FIGMA_TOKEN`。Figma CLI 用（Code Connect の書き込み）は、公開する人・環境の `FIGMA_ACCESS_TOKEN`（ds-sync は使わない）。Notion を使うなら内部インテグレーションのトークン（`NOTION_TOKEN`）。各リポジトリが private で、実行環境の git の認証で clone できないなら `CHECKOUT_TOKEN`、Issue を使うなら `DS_SYNC_GITHUB_TOKEN`。
10. **トークンを保存する**：自分のターミナルで `bash <skill>/sync/scripts/set-tokens.sh` を実行し、聞かれた項目に貼り付ける（既定は `~/.config/ds-sync/tokens.env` にファイル 600・フォルダ 700 で入る。[9.2](#92-トークン個人に紐づかないもの環境変数かファイル)）。値はエージェントに渡さず、このファイルもエージェントに読ませない。ディスクの暗号化を使う。`bash <skill>/sync/scripts/set-tokens.sh --status` で保存の有無を確かめられる。
11. **Notion**（使うとき）：親ページを作ってインテグレーションを接続し、`node <skill>/sync/ds-sync.mjs notion-setup --parent <親ページの URL>` でデータベースを作る（[9.3](#93-notion-に作るデータ項目出し先に-notion-を使うとき)。データソースの ID は `platforms.json` に書かれる）。
12. 通信が許可リストで絞られている環境なら、api.figma.com・api.notion.com・github.com（と npm のレジストリ）を許可する。

### 10.6 初回の照合

13. `node <skill>/sync/ds-sync.mjs doctor` を動かし、「要対応」を直し方に沿って直す（必須の項目がすべて OK になるまで）。
14. `node <skill>/sync/ds-sync.mjs run` を動かす。初回は前回の記録が無いので、変化の有無に関わらず各リポジトリを取ってきて全部を照合し、作業フォルダの `state/` を作る（今あるずれはすべて「増えた」として要約に出る）。Notion のトークンとデータソースの ID があれば全部の行ができる。
15. 出たずれを見て、テンプレート・Figma・コードを直す。直せないものだけ、`node <skill>/sync/scripts/draft-allowlist.mjs`（場所の決まりは run と同じ。案は `~/ds-sync/proposals/` に出る）の案を見て、理由付きで各リポジトリの許容リストに写す。**許容リストは最小に**する。直したら `run --full` で照合し直す。
16. プラットフォームを足したときは、`platforms.json` と Notion の列を足して `run`（`platforms.json` が変わったので照合まで進む）。そのプラットフォームで `pr-check` を使うのは、その後にする（基準にそのプラットフォームの結果が無いと、今あるずれがすべて「増えた」扱いになる）。
17. 導入先の DS に対する、ずれ方のパターンのテストを書く（[12.2](#122-導入先で書くずれ方のパターンのテスト)。任意）。

### 10.7 定期的に回す

18. エージェントの予約実行などで、スキルを定期的に動かす（例：毎時。スキルは `doctor` → `run` を呼ぶ）。定期的に動かすのはこのスキルだけで、ほかに仕組みは要りません。`run` は変化が無ければ何も書かずにすぐ終わり、変化があれば変わったリポジトリだけを取り直して照合します。取ってきたリポジトリは `.platforms/<id>` に 1 つずつ置き換わるだけなので、回すほど増えていくことはありません。state は作業フォルダに残ります（commit しない）。全部見る日（`run --full`）と間隔は `PROJECT.md` に書きます。

## 11. カスタマイズの勘所

| やりたいこと | 触る場所 |
|---|---|
| プラットフォームを増やす（同じ言語） | 作業フォルダの `platforms.json` に足す（`run` が `.platforms/<id>` に取ってくる。手元の clone を使うなら `dir`）。そのリポジトリに figma.config.json・許容リストを置き、Notion の列も足す |
| 新しい言語（Kotlin・Vue など）に対応する | `lib/code/<言語>.mjs` に reader を作り、`lib/code/index.mjs` の `READERS`（と imports なら `IMPORT_READERS`）と、`lib/config.mjs` の `CODE_CHECK_KINDS`（platforms.json の `codeCheck` として受け付ける値）に登録する。返す形は 6.6 と同じにする。出力の読み取りは `lib/run/read-output.mjs` にその言語のパーサーを足す。テンプレートのヘルパーが言語ごとにあるなら `lib/run/figma-mock.mjs` の `figma.helpers` に足す。`doctor` の確かめる項目は `lib/doctor.mjs` |
| ルールを足す・厳しさを変える | `lib/check.mjs` の `checkPlatform`（判定）・`describeIssue`（文言）・`issueKey`（ラチェットの見分け）。参考扱いにするなら `notes` に入れる。`test/run-templates.mjs`（と導入先のパターンのテスト）に、直す前に落ち直した後に通るテストを足す。ルールを変えても `run` は「変化あり」にしないので、変えたら `run --full` で基準の state を作り直す（[6.8](#68-ラチェットcheckmjs-の-issuekeyregressionscommandsmjs-の-prcheckcommand)） |
| 状態の数を変える | `DS_SYNC_STATE_LIMIT`、または `lib/run/states.mjs` の `figmaDimensions`（TEXT の代表値など） |
| モックの挙動を変える（Figma の実行系の推定を直す） | `lib/run/figma-mock.mjs`。推定している点は README の 13 に書き、テストを足す |
| Figma の別ファイル・別ページを除く | `platforms.json` の `fileKey`・`skipPages`（`skipPages` は公開済みの一覧から外すだけで、テンプレートが指す部品は読む。外すなら `lib/figma.mjs` の `fetchSnapshot`） |
| 照合の間隔 | スキルを動かすスケジュール（実行環境の機能）。ときどき `run --full` を混ぜる |
| 「変化あり」の見方を変える | `lib/runner.mjs` の `decide`（と、各リポジトリの commit の読み方は `lib/checkout.mjs` の `localHead`・`remoteHead`） |
| どのリポジトリを取り直すか | `lib/checkout.mjs` の `needsFetch` |
| トークンの読み方・保存先 | `lib/tokens.mjs`（環境変数 → ファイル。ファイルの場所は `DS_SYNC_TOKENS_FILE`）と `scripts/set-tokens.sh` |
| git へのトークンの渡し方・git のエラーの文 | `lib/checkout.mjs` の `gitEnv`（環境変数で渡す）・`gitError`（コマンドラインを含めない・伏せる）・`gitRunner`（トークンを使う git（取得・run・doctor の ls-remote・checkout-platforms.mjs）はすべてこれを通す） |
| 作業フォルダ・設定・状態の場所 | 環境変数 `DS_SYNC_HOME`・`DS_SYNC_CONFIG`・`DS_SYNC_STATE_DIR`（決まりは `lib/config.mjs`） |
| run の要約の形 | `lib/runner.mjs`（標準出力） |
| Notion を使わない・列を変える | 使わないなら NOTION_TOKEN を入れない（`run` は書かない）か `--no-notion`。列は `lib/notion.mjs` の `notionColumns`（作る列）と `rowFor`・書き込み部分（書く列）をそろえて直す（`test/notion-setup.mjs`・`test/outputs.mjs` の期待も直す） |
| Issue の起票先・ラベル・本文 | `lib/issues.mjs`（`LABEL`、本文の目印と指紋）。トリアージ用のラベルを足すなら、起票の `labels` に足す |
| 変更の判定（ラチェット）の基準の読み方 | `lib/commands.mjs` の `prCheckCommand`（既定は作業フォルダの state）、git から読むときは `lib/baseline.mjs` の `readBaseline`・`baselinePath` |
| 許容リストの案の質を上げる | `scripts/draft-allowlist.mjs` の `KNOWN`・`TEMPLATE_FIXES` に、導入先の DS でよく出る props の理由を足す |
| LLM による見直し（第 2 段階）を足す | 配布物には入っていない。足すときの勘所は [11.1](#111-llm-による見直し第-2-段階を足す場合) |
| 要対応を GitHub の Issue に書く | `issues` コマンド（配布物にあるが、`run` からは呼ばない）。勘所は [11.2](#112-要対応を-github-の-issue-に書く) |
| 直し方の PR を自動で作る | 配布物には入っていない。足すときの勘所は [11.3](#113-直し方の-pr-を自動で作る) |
| この先に足せるもの | [11.4](#114-次の発展) |

### 11.1 LLM による見直し（第 2 段階）を足す場合

配布物には入っていません。ds-sync の判定はルールだけで行い、LLM による見直しは、必要なら導入先が足します（スキルの後段や、`state/report.json` を読む別のスクリプトとして）。足すときの勘所：

- **対象**：ルールが「判定しなかった（参考）」に回したもの（`code_unresolved`・`code_required_unjudged`・`figma_prop_unjudged`・`import_unresolved` など。[7](#7-判定のルール要対応になるもの)）と、意味の判断が要るもの。例：
  - 使っていない Figma の property（`unaccounted`・`figma_prop_unused`）を、意図して出していないのか（許容リストに理由を書く案）
  - 似た名前の候補が付いた `code_prop_missing` が、改名なのか削除なのか
  - init（union のメンバー）が複数あるとき（`code_prop_other_signature`）、テンプレートがどれを使うつもりか
  - コードの方が値が多いとき（`code_value_extra`）、Figma に足すべきか
- **ルールの結果を上書きしない**：report・Notion には書かず、要対応の件数・`status`・終了コード・ラチェット（`pr-check`）に混ぜません。出力は別の場所（スキルの要約の「参考」の節、別のファイル、許容リストの案）にし、許容リストに写すかは人が決めます。
- **揺れないようにする**：入力（`issueKey`・テンプレートとコードの該当箇所・Figma の定義）のハッシュをキーに結果を残し、同じ入力なら前の結果を使い回します（入力が変わったものだけを見直す）。

### 11.2 要対応を GitHub の Issue に書く

配布物の `node <skill>/sync/ds-sync.mjs issues` は、`state/report.json` の要対応を、部品ごと・プラットフォームごとに 1 件の Issue にします（`lib/issues.mjs`）。`run` からは呼ばないので、使うときは導入先が手順に足します。

- **いつ呼ぶか**：`run` が照合を終えた後（照合しなかった回は呼ばなくてよい）。スキルの「A. 定期の照合」の後ろに足すか、別の予約実行にする。スキルの決まりでは Issue の起票は人の許可が要るので、定期の照合で起票させるなら、導入先がそれをスキルの役目として `PROJECT.md` に書き、SKILL.md の例外にも足す。
- **トークン**：個人に紐づかないもの（GitHub App、組織のマシンユーザーの fine-grained token）を `DS_SYNC_GITHUB_TOKEN` にする（権限は対象のリポジトリの Issues: Read and write）。個人のトークンにすると、Issue が個人の名前で立つ。
- **二重に立てない・自動で閉じる**：本文の目印（`<!-- ds-sync:<プラットフォームの id>:<ノード ID> -->`）で既存の Issue を探し、本文の `<!-- ds-sync-fingerprint:… -->` と指紋（`fingerprint`。Figma の部品の hash も含む）が違うときだけ本文を書き換える。要対応が消えたら閉じる（report から消えた部品の Issue は閉じない。[6.9](#69-出力notionmjsissuesmjsui-mappingsmjsparse-checkmjs)）。この仕組みを変えるときは `lib/issues.mjs` とテスト（`test/outputs.mjs`）を一緒に直す。
- **中身**：本文は `describeIssue`（`lib/check.mjs`）の文言。直し方の案（どこを直すか）を足すなら、スキルの「B. 4」の表の考え方を本文に入れる。ラベル（`ds-sync`）や担当の割り当ては `lib/issues.mjs` の起票の部分で変える。
- **Notion と使い分ける**：Notion は部品ごとの状態の一覧、Issue は直す作業の単位。両方を使う場合、Notion の「メモ」に Issue の URL を人が書くと行き来しやすい。

### 11.3 直し方の PR を自動で作る

配布物には入っていません。要対応のうち、直し方が機械的に決まるものだけを対象にすると、誤った PR を減らせます。

- **対象にしやすいもの**：
  - `option_added` / `option_removed`：テンプレートの対応表に Variant の値を足す・消す
  - `code_prop_missing` で、似た名前の候補（`candidates`）が 1 つだけ出ているもの（`missing_prop` には候補が付かない。同じ部品で `missing_prop` と `unaccounted` が対になって出たものは改名の候補として扱える）：テンプレートの名前を候補に直す（改名の確認は人のレビューで）
  - `stale_allow` / `allow_pending_resolved`：許容リストから古い項目を消す
  - `import_missing` で、正しいモジュールが分かるもの
- **対象にしないもの**：`unaccounted`・`code_prop_unmapped`（意図して書かないのかは人が決める）、`template_error`、Figma を直すべきもの（Figma の変更は PR にできない）。
- **作り方**：作業用のブランチ（例：`ds-sync/<部品>-<種類>`）で 1 部品ずつ直し、そのブランチで `check`（と `pr-check`）を回して、そのずれが消え、新しいずれが増えていないことを確かめてから PR にする。PR は下書き（draft）で作り、**マージはしない**（人がレビューしてマージする）。同じ要対応で PR を二重に作らないよう、`issueKey` をブランチ名か PR の本文の目印に入れる。
- **トークン**：PR を作るのも個人に紐づかないもの（GitHub App など）にする（Contents: Read and write、Pull requests: Read and write）。各リポジトリのブランチ保護と CODEOWNERS で、レビューを必須にしておく。
- **LLM を使う場合**：直し方の案を LLM に作らせるときも、PR にする前に `check` で確かめる（ルールで消えたことが確かめられないものは PR にしない）。

### 11.4 次の発展

配布物には入っていませんが、次のように育てられます。

- **PR のゲート**：各リポジトリの CI で `pr-check` を必須のチェックにすると、前回の照合よりずれを増やす変更をマージ前に止められる（[15](#15-ci-で使う場合の補足)）。基準の state をどこから読むかを決める（`--baseline-repo`・`--baseline-ref`）。
- **Figma の公開をきっかけに動かす**：一定の間隔で `run` する代わりに、Figma の Webhook（ライブラリの公開のイベント）を受けて `run` を動かすと、公開から照合までの時間が短くなる。受け口（サーバー）は導入先が用意する。
- **Code Connect の公開を自動にする**：テンプレートが main に入ったら、各リポジトリの CI で `figma connect publish` を動かす（Figma CLI 用のトークンは CI の secret に置く）。公開した内容と照合した内容が同じことは `parse-check` で確かめられる。
- **ルールで決められる範囲を広げる**：後置クロージャ（`@ViewBuilder content` など）の必須の判定、enum でない値（struct の `static let`）の照合、部品を差し替える property（INSTANCE_SWAP）で値が 1 つしかないものの比べ方。後置クロージャは参考の `code_required_unjudged`、値が 1 つしかない INSTANCE_SWAP は参考の `figma_prop_unjudged` に回っている。enum でない型（struct の `static let` など）の引数は「値を問わない」として、何も出さずに受け付けている（参考にも出ない。[13](#13-限界と推定している点)）。
- **ほかの言語**：Jetpack Compose・Vue などの reader を足す（[11](#11-カスタマイズの勘所) の表）。
- **知らせ方**：`run` の要約を Slack などに送る（増えたずれ・解消したずれだけ）。
- **ずれの傾向を見る**：Notion のデータベースにビュー（要対応だけ・プラットフォームごと・担当ごと）を作る。ルールで決まった割合（判定しなかったものの割合）を記録して、ルールを足す目安にする。

## 12. テスト・エージェントのスキル

### 12.1 含まれているテスト（fixture だけで動く）

`npm ci --prefix <skill>/sync --ignore-scripts` の後、`npm test --prefix <skill>/sync` で全部を回します（配布元のリポジトリでは `npm ci --prefix skills/ds-sync/sync --ignore-scripts` → `npm test --prefix skills/ds-sync/sync`）。以下のファイルは `<skill>/sync/test/` にあります。作業フォルダの `platforms.json` も他のリポジトリも通信も要りません（設定は `test/fixtures/platforms.json` を `DS_SYNC_CONFIG` で読み、状態は一時フォルダに書く）。どのテストも `HOME`・`DS_SYNC_HOME`・`DS_SYNC_TOKENS_FILE` を一時フォルダに差し替え、シェルのトークン（`GITHUB_TOKEN` を含む）を消して動くので（`test/isolate.mjs`）、本物の `~/ds-sync`・`~/.config/ds-sync` を読み書きしません。

| ファイル | 中身 |
|---|---|
| `test/tokens.mjs` | トークンの読み方：ファイルの形式（コメント・空行・引用符・`=` を含む値）、読む順（環境変数 → ファイル。空の値は無いのと同じ）、ファイルが無いのと読めないのの見分け、ファイルの権限・持ち主・置き場所が悪いと `doctor` が要対応・`run` が警告、`doctor` が読んだ場所だけを出し値を出さないこと、`set-tokens.sh` の保存（擬似端末で入力。ファイル 600・フォルダ 700、同じ名前の置き換え、空の入力で今の値を残す。python3 が無ければ飛ばす）・`--status`（端末が無くてもよい）・`--delete`（擬似端末で。端末が無いと止まる）・端末が無いと保存を始めない |
| `test/notion-setup.mjs` | `notion-setup`：照合の書く列と作る列（`notionColumns`）が名前・種類まで一致すること、親ページの URL から ID を取り出す、送る定義、`platforms.json` に ID を書く（ほかの値・キーの並び・字下げ・末尾の改行を残す）、既にあると止まる・`--force`・`--add-columns`、トークンが無い・接続していないときの案内、頼み方の誤りは stack trace なしで終了コード 2（fetch を差し替え） |
| `test/home.mjs` | 場所の決まり：`DS_SYNC_HOME`（既定 `~/ds-sync`）で設定・状態・`.platforms`・`proposals` の場所が決まること、`~` の展開、`DS_SYNC_CONFIG`・`DS_SYNC_STATE_DIR` が優先すること、`dir` の絶対パス・相対パス（作業フォルダから）・`~`、`--repo` が最優先、場所の環境変数の相対パスの見分け、許容リストの案が作業フォルダの `proposals/` に出ること（案に入れなかった orphan の件数と部品の名前も）、ひな形（`templates/`）がスキルのフォルダにあること |
| `test/run-templates.mjs` | fixture（`test/fixtures/run-repo`、REST の応答の形の `rest-nodes.json`）で、テンプレートの書き方・判定の種類・許容リスト・ラチェット・`pr-check` の基準（作業フォルダの state、任意で git の commit と `--baseline-path`）・入れ子のレイヤー・imports・改名・設定ファイルが無い／ひな形のままのときの止まり方を確かめる |
| `test/outputs.mjs` | ネットワークを使わずに（fetch を差し替えて）、Figma REST（snapshot・短い間隔の確認・`skipPages`）、Notion の行（9.3 の列・同期キー）、Issue の起票・更新・クローズ、公開ログの読み取りを確かめる |
| `test/swift-code.mjs` | Swift のソースの読み取り（`swift-source`。fixture の `swift-source/`）：`Sources/SampleDS` を読んだ結果が、テストに書いた期待値と一致すること（外部ラベル・enum の case・typealias・入れ子の型・関連値つきの case・配列やクロージャ・init が複数・public な init が無い型・別のファイルの extension の init・既定値の有無と必須の判定）、`Sources/SampleKit` でソースから組み立てるもの（memberwise init・`#if`・マクロ・継承・プロトコルの extension・`init?(rawValue:)`）と読めないものを判定しないこと、imports のモジュール名（`Package.swift`・`Sources/`）、`codeCheck` の種類が設定を読む側と reader で同じこと |
| `test/commands.mjs` | `doctor`（作業フォルダの有無と作り方・git の版・場所の環境変数の相対パス・設定（`codeCheck` の誤り）・依存・環境変数・通信の見分け・各リポジトリ）、run の前の確認（トークンのファイルを読めないときはその旨）と `run`（初回は全部見る・変化が無ければ止まって state のファイルを 1 つも書き換えない・`--full`・Figma の公開や commit の変化・要約は標準出力・state に書くファイル・増えたずれと解消したずれ・作業フォルダに `state/`・`.platforms/` を作る・変わったリポジトリだけを取り直す（手元に無い・commit が違う・main を読めない・中身が変えられている）・Notion・終了コード）。fetch と git を差し替え、状態は一時フォルダに書く。トークンの値が出力に出ないことも確かめる。`notion`・`issues` をコマンドとして呼び、読み込めることも確かめる |
| `test/checkout.mjs` | 各リポジトリの取得（git を差し替える）：成功したら置き換わる・失敗しても前回の取得分が残る・取得の前に `<id>.tmp-*` の残りを消す・`--pair-branch`、git の認証（パスワードの入力を待たない、`CHECKOUT_TOKEN` を `GITHUB_TOKEN` より先に使う、トークンは引数に無く（平文も base64 も）環境の `GIT_CONFIG_VALUE_n` にある、呼び出し側の環境と混ぜても消えない）、git が失敗したときの例外（サブコマンド・URL・終了コード・伏せた stderr だけ）、偽の git と、ローカルの bare リポジトリに向けた本物の git で `run`（コマンド）と `checkout-platforms.mjs` を失敗させても出力にトークンが出ないこと、`run` のロック（作業フォルダに置く、動いている run があれば 2、古いロック（プロセスが無い・開始から時間が経ちすぎた）は引き継ぐ） |
| `test/shell.mjs` | スキルのシェルのスクリプトを文字として読み、macOS 標準の bash 3.2 でも読める書き方か（`$NAME` のすぐ後ろに ASCII でない文字を書かず `${NAME}` にしている）を確かめる |

ルールを変えたら、**直す前のコードで落ち、直した後で通る**テストを必ず足してください。

`code_export_missing`・`source_missing`・`duplicate_template`・`template_removed`・`template_unreadable` を起こすテストは、まだ含まれていません。これらの判定を変えるときは、先にテストを足してください。

### 12.2 導入先で書く、ずれ方のパターンのテスト

fixture のテストは「ds-sync の仕組みが正しいか」を見ます。「**自分の DS で、起きうるずれを ds-sync が拾うか（拾いすぎないか）**」は、導入先で、自分のリポジトリに対するテストとして書きます（自分の部品名やノード ID を使うので、このリポジトリには含めていません）。

**考え方**

- **基準は今のリポジトリの状態にして、「増えたもの」だけを見る**：`pr-check`・`run` の「増えたずれ」と同じ見方です。今あるずれ（許容しきれていないものなど）に左右されず、1 つのパターンで起こしたずれだけを確かめられます。
- **1 つのパターンで 1 か所だけ変える**：Figma 側（snapshot の property・選択肢・レイヤー名）、テンプレート側、コード側（型・enum・init）、許容リスト側、運用（テンプレートを消す・ノードが消える）のどれか 1 つ。
- **期待は「種類（kind）と prop」で書く**：文言は変わりうるので比べない。
- **拾いすぎないことも確かめる**：API が変わらないリファクタ（型を別ファイルに移す、外部ラベルと内部名を分ける、など）では、増えた不一致が 0 件であること。
- **テストはコピーの上で変える**：各リポジトリを一時ディレクトリにコピーして書き換え、元のリポジトリには触らない。TypeScript の型を読むので `node_modules` はリンクで渡す。SwiftUI のコード側のパターンも、ソースを書き換えてそのまま照合できる（ビルドは要らない）。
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
| コード | props の名前を変える／値を消す | 名前：旧名の `code_prop_missing` と新名の `code_prop_unmapped`（名前が近ければ候補に新名が付く。新名が関数型なら参考の `code_prop_function_skipped`）／値：`code_value_missing` |
| コード | 省略できない props を足す | `code_required_missing` と `code_prop_unmapped`（関数型なら前者だけ。表示は 1 行にまとめるが、`regressions` には両方出る） |
| 許容リスト | もう無い prop を許容したままにする | `stale_allow` |
| リファクタ | 型を別ファイルに移す（API は同じ） | 増えた不一致 0 件 |

**雛形**（作業フォルダに `tests/patterns.mjs` として置き、`node ~/ds-sync/tests/patterns.mjs <skill>` で動かす。スキルのフォルダは更新で入れ替わるので、そこには置かない。一度 `run` した後の作業フォルダの `state/` と、各リポジトリ（`dir` か、`run` が取ってきた `.platforms/<id>`）を使う。照合のコードを変えたときに、手で・スキルから動かす）

```js
// 導入先の DS に対する、ずれ方のパターンのテスト。node ~/ds-sync/tests/patterns.mjs <スキルのフォルダ>
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const skill = path.resolve(process.argv[2] ?? "");
const lib = (f) => import(pathToFileURL(path.join(skill, "sync", "lib", f)).href);
const { checkPlatform, regressions } = await lib("check.mjs");
const { loadConfig, platformDirs, stateDirOf } = await lib("config.mjs");
const { buildManifest } = await lib("templates.mjs");

const config = loadConfig(); // 作業フォルダの platforms.json（DS_SYNC_HOME・DS_SYNC_CONFIG に従う）
const snapshot = JSON.parse(fs.readFileSync(path.join(stateDirOf(), "figma-snapshot.json"), "utf8"));
const dirs = platformDirs(config); // dir か .platforms/<id>
const repoOf = (id) => dirs[id];
const check = (id, dir, snap) =>
  checkPlatform({ snapshot: snap, manifest: buildManifest({ repoDir: dir, platform: config.platforms.find((p) => p.id === id), snapshot: snap }) });

let failed = 0;
/** id のリポジトリのコピーと snapshot の写しを変え、今の状態から「増えた不一致」の kind:prop を比べる。 */
function pattern(name, id, { figma, repo } = {}, expect = []) {
  const src = repoOf(id);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ds-pattern-"));
  fs.cpSync(src, dir, { recursive: true, filter: (f) => !/[\\/](node_modules|\.git)$/.test(f) });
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

`skills/ds-sync/` は、エージェントのスキルとしてそのまま登録できるフォルダです。`SKILL.md` がエージェントの手順書で、照合と判定は同じフォルダの `sync/` のコマンドが行います。エージェントはコマンドを起動して結果を読み、説明と直し方の案を出すだけです（合否は決めない）。

**置き場所**：照合を動かすエージェントのスキルの場所に、`skills/ds-sync/` をフォルダごとコピーします（中に `sync/` があるので、`SKILL.md` だけでは動かない）。例：Claude Code なら `~/.claude/skills/ds-sync/`（[10.1](#101-スキルを追加する)）。スキルを登録できるほかのエージェントでも、このフォルダを登録すれば使えます。その後、依存をスキルのフォルダの中に入れます（`npm ci --prefix <skill>/sync --ignore-scripts`）。スキルのフォルダには導入先の値も状態も置かないので、更新するときはフォルダを入れ替えて依存を入れ直すだけです。導入先の値と状態は作業フォルダ（`DS_SYNC_HOME`、既定 `~/ds-sync`）にあります（[0](#0-中身と置き場所スキルのフォルダ作業フォルダ各プラットフォームのリポジトリ)）。

**3 つの使い方**

| 使い方 | 起動のしかた | エージェントがすること |
|---|---|---|
| 定期の照合 | スキルを定期的に動かす（エージェントの予約実行など。間隔は導入先が決める） | `doctor` で実行環境を確かめ、`run` を 1 回呼ぶ（全部見る日は `run --full`）。`run` の標準出力から報告を作る。state は作業フォルダに残る（エージェントは commit も移動もしない）。人には質問しない |
| 初回セットアップ | 「ds-sync をセットアップして」と頼む（作業フォルダが無い・doctor に要対応があるときも） | 依存・作業フォルダ・`platforms.json` を用意し、各リポジトリを確かめ、トークンは人に `set-tokens.sh` を実行してもらい、Notion は `notion-setup`。`doctor` が通ったら初回の `run` と定期実行の案内（[10](#10-初回セットアップ)） |
| 手元の確認と修正 | 「ずれていないか見て」「この要対応を説明して」「直して」などと頼む | 作業フォルダの `state/` を一時フォルダに複製し、`DS_SYNC_STATE_DIR` でその一時フォルダを使って `check` し（作業フォルダの state を書き換えない。複製する state が無ければ先に `snapshot`）、ずれの種類ごとに直す場所を示す。人が選んだ場所を直し、もう一度照合する。前回の照合と比べるときは `pr-check` |

**決めておくこと**（作業フォルダの [PROJECT.md](PROJECT.md) に書く）

- 照合の間隔と、全部見る日（`run --full`）をいつにするか。
- Notion への書き込みを定期の照合の役目にするか（しない場合は `run --no-notion`）。
- 作業フォルダを既定（`~/ds-sync`）以外にするなら、その場所（実行環境の `DS_SYNC_HOME`）。

**エージェントに任せないこと**（スキルに書いてある）：合否の判断、トークンの受け渡し（人が自分のターミナルで `set-tokens.sh` を実行してファイルに入れるか、環境変数に入れる。エージェントはトークンのファイルを読まない）、許可の無い commit・push・公開・Issue の起票、`figma connect unpublish`（版によって `--dry-run` でも実際に取り消すため）。

LLM による第 2 段階の見直しは、配布物には入っていません。導入先が足すときは、ルールの結果を上書きせず、要対応の件数・Notion の照合結果の列には混ぜません（[11.1](#111-llm-による見直し第-2-段階を足す場合)）。

## 13. 限界と推定している点

**検知しないもの**

- コード例の型そのもの（tsc・swift build にはかけない。名前と値だけを比べる）、式の中身（`onPress={() => {}}` は「渡している」とだけ数える）
- 既定値の変更、見た目だけの変更（色・余白・配置）
- SLOT の property を持つ部品のレイヤー（slot の中身かもしれないので判定しない）、関数で探すレイヤー（`findConnectedInstances`・`findLayers` の条件）
- ペアワイズで回す部品で、多くの property がそろったときだけ起きる違い
- 全状態で例外になっている部品の、ほかのずれ（`template_error` が出続けるので見逃しにはならない）
- パーサーを使う方式のテンプレート（`figma.connect(...)` で書いたものなど）の中身。その部品は `unmapped` になり、`parse-check` はそれを問題にして終了コード 1 で終わる（ds-sync はパーサーを使わない方式だけを前提にしている）
- 呼び出せない書き出し（クラスのコンポーネントなど。reader の `not-component`）の props。何も出さない
- Swift で、enum でない型（struct の `static let` など）の引数の値。「値を問わない」として受け付ける（参考にも出ない）
- TypeScript で、数値のリテラルの union（`1 | 2 | 3`）の値。「値を問わない」として受け付ける
- ライブラリに公開していない Figma の編集、照合から外したページ（`skipPages`）にあってテンプレートが指す部品の公開（公開日時の記録は外したページを除いた一覧から作る）、手元の commit していない変更は、`run` の「変化あり」に入らない。`run --full` で拾う（`--full` を回す間隔を延ばすほど、気づくのが遅れる）

**Swift のソースで読めないもの**（`swift-source`。どれも判定せず `code_unresolved` の参考に倒し、要対応にしない）

- マクロ：マクロの付いた型、本体にマクロのある型（init を足すことがあるため）
- 別のモジュールの型・親クラス：別のモジュールのクラスを継承したクラス（受け継ぐ init が分からない）、別のモジュールの型を指す typealias。引数の型が別のモジュールの型なら、その引数は「値は問わない」として読む
- extension しか無い型（宣言が別のモジュールにある）
- 初期値のある `private`・`fileprivate` の `var`（`private var count = 0`・省略可能な `private var note: String?`・`lazy`）だけが memberwise init の公開範囲を狭める場合（狭めるかどうかが Swift の版で変わる）。初期値のある `private`・`fileprivate` なプロパティラッパー（`@State private var on = false`）と、初期値のある `let`（`private let id = 1`）は、memberwise init に入らず公開範囲も狭めないものとして読む
- `#if` の中の保存プロパティ（memberwise init を組み立てられない）。`#if` の中の init は、どの枝のものも候補にする（どれかで呼べれば一致）
- tree-sitter が構文として読めない部分

**Swift のソースで推定している点**：コンパイラが書く init（struct の memberwise init、class の既定の init、enum の `init?(rawValue:)`、同じモジュールの親クラスから受け継ぐ init）は、Swift の決まりに沿って ds-sync が組み立てる。型の名前は、入れ子の型 → 同じモジュールの順に探す（コンパイラの名前解決をすべては再現しない）。読む init は `minimumAccessLevel`（既定 public）以上のもの。

**モックで推定している点**（Figma 側の実行系は公開されていない）

- `figma.code` に埋め込んだ `undefined`・`null`・`false` は何も出さない
- 対応表に無い値の `getEnum`・`getBoolean` は `undefined` を返す
- 空の slot の返し方、レイヤーの探し方（フレームの中は探す、入れ子のインスタンスの中は `traverseInstances` のときだけ）
- `figma.helpers.react.*` と CLI の `_fcc_*` の対応

## 14. 設計の判断（なぜこうしたか）

- **テンプレートは構文で読まず実行する**：構文解析では、三項演算子・変数・対応表の直書き・入れ子などの書き方ごとに取りこぼしが出続ける。実行すれば書き方に依らず、結果（出した props と値、読んだ property）だけを見られる。
- **出力の型チェックをしない**：コード例は Dev Mode で見せる文字列で、確かめたいのは名前と値のずれ。型チェックは遅く（Swift はツールチェーンでのビルドが要る）、仮の値による誤報も出る。
- **コード側は、ビルドせずにソースを読む**：TypeScript は IDE と同じ型チェッカーを使う。Swift はソースを tree-sitter-swift（出力のコード例を読むのにも使っている公開のパーサー）で読み、init の宣言を拾う。ビルドが要らないので、ds-sync は Node.js と git だけで単体で動き（OS を選ばない）、照合のためにアプリ全体をビルドすることも、Swift の部品を変えるたびに何かを作って commit することも要らない。各リポジトリの main のソースが、そのまま照合の対象になる。読み切れないもの（マクロ・別のモジュールの型など。[13](#13-限界と推定している点)）は判定せずに参考に倒すので、誤報にはならない。
- **迷ったら止める・許容は理由付き**：見逃しより、理由を書いて許容する手間の方が安い。許容リストをレビューし、許容リスト自体も監査する。
- **基準は前回の照合結果から**：ラチェットの基準は作業フォルダの `state/`（前回の照合の結果。`--baseline-ref` ならその commit のもの）で、比べる側の変更の中で書き換えても判定は緩まない。
- **LLM は合否を決めない**：決定的な判定（report・終了コード）を保ったまま、エージェントは起動・要約の読み上げ・直し方の案だけに使う。意味の判断が要るものを LLM に見直させる第 2 段階は、配布物に入れず導入先が足す（[11.1](#111-llm-による見直し第-2-段階を足す場合)）。
- **起動と判定の使い方は導入先が決める**：ds-sync は照合と記録・書き出しまで。いつ回すか（スキルを手で・定期的に）、結果をマージの判定に使うかは、導入先の運用に合わせて決める。そのために `run` は 1 コマンドで決定的に動き、commit も push もしない。
- **コードと状態を分ける**：照合のコードはスキルのフォルダ（更新で入れ替わる）、導入先の値と状態は作業フォルダ（`DS_SYNC_HOME`）に置く。state を commit しないので、定期的に回しても commit が増えない。state が消えても、次の run が初回として全部を照合し直すだけで済む（Notion は同期キーで差分を更新する）。
- **変化が無ければ何も書かない・変わったものだけ取り直す**：変化の無い run は state のファイルを 1 つも書き換えず、取り直すのは commit が変わったリポジトリだけ。照合は Figma 側の変化が全部に効くので、全プラットフォームで行う。
- **変化が無ければ照合しない**：定期的に回しても、変化が無ければ `run` は Figma の API を 2 回（定期の照合で `doctor` も動かすなら合わせて 3 回）と `git ls-remote` を呼ぶだけで終わる。変化の見方（公開日時と commit）で拾えない編集があるので、`--full` を残した。
- **導入先の値はコードに書かない**：Figma のファイル・リポジトリ・外すページは `platforms.json` に集め、ひな形の値のまま動かないようにした（間違ったファイルを照合して、それを基準にしないため）。

## 15. CI で使う場合の補足

ds-sync は、同じマシンでエージェントのスキルとして動かすことを前提にしています。配布物には CI のワークフローを入れていません。CI（GitHub Actions など）に載せるときは、次の点を押さえれば同じコマンドが動きます。

- スキルのフォルダ（`skills/ds-sync/`）をジョブの中に置き、`npm ci --prefix <そこ>/sync --ignore-scripts` する。作業フォルダは `DS_SYNC_HOME` でジョブの中のフォルダを指し、`platforms.json` をそこに置く（または `DS_SYNC_CONFIG`）。
- トークンは CI の secret から環境変数（9.2）に渡す（トークンのファイルは使わない）。どの OS のランナーでも照合できる（Swift もソースを直接読むので、ビルドは要らない）。
- ジョブが終わると作業フォルダは消えるので、そのままでは毎回が初回の扱いになる（全部を照合し、今あるずれはすべて「増えた」。Notion は同期キーで差分を更新するので困らない）。前回と比べたいなら、`state/` を CI のキャッシュなどでジョブの間に引き継ぐ。
- GitHub Actions では、`GITHUB_STEP_SUMMARY` があれば結果をジョブの Summary にも書き、`GITHUB_OUTPUT` があれば `poll` の `changed=…`・`checkout-platforms.mjs` の `repo_args=…` も書く。無ければ標準出力だけ。
- 照合するリポジトリ自身の checkout を使うなら、`platforms.json` のそのプラットフォームの `dir` にその場所（絶対パス）を書くか、`--repo <id>=<dir>` で渡す（動いているリポジトリかどうかを ds-sync は見ない）。
- `issues` は `DS_SYNC_GITHUB_TOKEN` が無ければ `GITHUB_TOKEN` を使い、そのとき起票は `GITHUB_REPOSITORY` のリポジトリにだけ行う（`GITHUB_TOKEN` は動いているリポジトリにしか書けないため）。
- `pr-check` の基準は、引き継いだ `state/`（既定）か、state を commit しているリポジトリの `--baseline-ref`（[9.1](#91-実行のしかた) の補足）。どちらも無ければ止まる。
