---
name: ds-sync
description: Figma のライブラリの部品・Code Connect のテンプレート・実装コードのずれを、ds-sync の照合で確かめ、結果を Notion に書き、ずれの意味と直し方の案を示すスキル。定期的な照合として動かすとき、「ds-sync をセットアップして」「Code Connect がずれていないか見て」「照合して Notion を更新して」「この要対応を説明して」「テンプレートを直して」「許容リストの案を作って」と言われたとき、テンプレートや部品の props を変えたあとに使う。まだ何も設定していない人が使ったときは、初回セットアップを案内する。
---

# ds-sync — 照合を動かし、ずれを記録・説明して直す

## 場所の決まり

- **スキルのフォルダ**：この SKILL.md があるフォルダ（例：`~/.claude/skills/ds-sync`）。以下 `<skill>` と書く。
  照合のコードは `<skill>/sync/` にあり、コマンドはすべて `node <skill>/sync/ds-sync.mjs …` の形で動かす。
  各プラットフォームのリポジトリに置くもののひな形（許容リスト・Swift のスクリプト）は `<skill>/templates/` にある。
  スキルを更新するとこのフォルダは入れ替わるので、ここには導入先の値も照合の状態も置かない（書き込まない）。
- **作業フォルダ**：環境変数 `DS_SYNC_HOME`（無ければ `~/ds-sync`）。導入先の値と状態はすべてここにある。
  - `platforms.json`：導入先の設定（Figma のファイル・対象のリポジトリ・Notion のデータソースの ID）
  - `state/`：前回の照合の結果（snapshot・report・publish-index・run-index）。次の照合の比較に使う
  - `.platforms/<id>`：`run` が GitHub から取ってきた各プラットフォームのリポジトリ
  - `.run.lock`：`run` が動いている間だけある（同時に動かさないため）。エージェントは作らない・消さない
  - `proposals/`：許容リストの案
  - `PROJECT.md`（あれば）：導入先が決めたこと（照合の間隔、Notion を使うか、など）の台帳

## このスキルの役目と、やらないこと

照合（`<skill>/sync/ds-sync.mjs`）の判定はすべてルールで、コードが決める。このスキルは、その照合を
**起動し、結果を記録し、人が直せる形にする**ためのもの。CI（GitHub Actions など）は前提にしない。
定期的に照合したい場合は、このスキルを定期的に動かす（間隔は導入先が決める）。

- **合否を決めない**。要対応かどうかは照合の出力だけで決まる。エージェントの判断で「これは問題ない」と
  ずれを消さない。消してよいのは、テンプレート・コード・Figma を直したときと、人が理由を確かめて
  許容リストに書いたときだけ。
- **外に影響する操作は、人の許可を取ってから行う**：commit・push・PR・マージ、Figma のライブラリの公開、
  Code Connect の publish・unpublish、Issue の起票。例外は、導入先がこのスキルの役目として決めた場合の
  定期の照合での Notion への書き込みだけ。手元の確認で Notion に書くのは、人に頼まれたときだけ。
- **トークンを扱わない**。`FIGMA_TOKEN`・`NOTION_TOKEN` などは、**人が自分のターミナルで**
  `bash <skill>/sync/scripts/set-tokens.sh` を実行して保存する（既定はトークンのファイル
  `~/.config/ds-sync/tokens.env`。`--store keychain` なら macOS のキーチェーン。環境変数に入れてもよい）。
  ds-sync が自分で「環境変数 → ファイル → キーチェーン」の順に読む。エージェントはこのスクリプトを実行しない
  （端末が無いと止まる作りでもある）。
  - **トークンのファイル（既定 `~/.config/ds-sync/tokens.env`、`DS_SYNC_TOKENS_FILE` で変えた場所も）を読まない・
    開かない・表示しない・コピーしない**（`cat`・`grep`・`source`・エディタ・ファイルを読む道具のどれでも）。
    権限を直すときも中身は見ない（直し方の `chmod` は人に伝える）。
  - **キーチェーンの値を `security` で読まない**（`find-generic-password -w` などを実行しない）。
  - トークンをチャットで受け取らない。ファイルに書かない。ログに出さない。チャットに貼られたら使わず、
    そのトークンを無効にして作り直し、set-tokens.sh で保存するよう伝える。
  - 有無は `doctor` で確かめる（「設定あり（環境変数／ファイル／キーチェーン）」と、有無と読んだ場所だけが出る）。
    doctor の結果を見るときも値は扱わない。無ければ、そのコマンドは飛ばし、無かったことを報告する。
- `figma connect unpublish` は実行しない。`--dry-run` を付けても実際に公開を取り消す版がある
  （@figma/code-connect 1.4.9 で確認）。取り消しは人が行う。

## 前提

- macOS で動かす（毎回同じ Mac で動かす想定。作業フォルダの state がそこに残る）。
- Node.js 20 以上と git（2.31 以上）。Swift のコードは既定（`codeCheck: "swift-source"`）ではソースを直接読むので、Xcode も symbol graph も要らない。
  `swift-symbolgraph` にした場合だけ、Xcode と jq が要る（symbol graph を作るスクリプトが使う）。
- 依存がスキルのフォルダに入っている：`npm ci --prefix <skill>/sync --ignore-scripts`
  （入っていなければ実行してよい。スキルを更新してフォルダが入れ替わったときも入れ直す）。
- 作業フォルダに `platforms.json` がある。無ければ「C. 初回セットアップ」（定期の照合なら、要対応を報告して止まる）。
- トークンは環境変数か、トークンのファイル（既定 `~/.config/ds-sync/tokens.env`）か、macOS のキーチェーン
  （どちらも set-tokens.sh が保存したもの）にある。定期の照合でキーチェーンを読むには、その Mac にログインしていて
  キーチェーンが開いている必要がある（ファイルと環境変数なら要らない）。
- 照合するプラットフォームのリポジトリは、`run` が `.platforms/<id>` に取ってくる（GitHub の main。前回の
  取得分と commit が同じなら取り直さない）。手元に clone してあるものを使うなら、`platforms.json` の `dir`
  （絶対パスか、作業フォルダからの相対パス）か、コマンドの `--repo <id>=<dir>` で渡す。
- `codeCheck` が `swift-symbolgraph` の場合だけ：Swift のコードは、Swift のリポジトリに commit された symbol graph から読む。Swift の部品の公開 API を
  変えたときは、Swift のリポジトリで symbol graph を作るスクリプトを実行して作り直してから照合する
  （作り直したファイルの commit は人の許可を得てから）。定期の照合では作り直さず、commit 済みのものを使う。
- 上の条件がそろっているかは `node <skill>/sync/ds-sync.mjs doctor` で確かめられる（`--offline` で通信の確認を飛ばす）。
- 詳しい仕様は、このスキルの配布元のリポジトリ（https://github.com/mnoritake-figma/ds-sync）の `README.md`。判定の種類は「判定のルール」、
  許容リストは「許容リスト」、Notion の列は「Notion に作るデータ項目」の章。

## どの使い方かを決める

- **定期の照合**：予約実行から起動されたとき、または「照合して Notion を更新して」と頼まれたとき。
  → 「A. 定期の照合」。人に質問しない（答える人がいないため）。決めたことは報告に書く。
  作業フォルダや platforms.json が無い、doctor に要対応がある、のときも、セットアップを始めずに要対応を報告して止まる。
- **手元の確認・修正**：ずれを確かめたい、説明してほしい、直してほしいと頼まれたとき。
  → 「B. 手元の確認と修正」。
- **初回セットアップ**：「セットアップして」と頼まれたとき。または人とやり取りしている場面で、作業フォルダか
  platforms.json が無い、`doctor` に要対応がある、とき。→ 「C. 初回セットアップ」。

## A. 定期の照合

手順はコマンドにまとめてある。エージェントは**この 2 つを順に呼ぶだけ**にし、途中の手順
（poll・リポジトリの取得・snapshot・check・notion）を自分で組み立てない。

1. **実行環境を確かめる**：`node <skill>/sync/ds-sync.mjs doctor`（導入先が `PROJECT.md` で、通信を減らすために
   `doctor --offline` にすると決めていればそれを使う）
   - 終了コード 1 なら照合しない。「要対応」の項目と直し方をそのまま報告して終える
     （作業フォルダが無い、トークンが無い、api.figma.com・api.notion.com に届かない、リポジトリを取得できない、など）。
2. **照合する**：`node <skill>/sync/ds-sync.mjs run`
   - Figma の公開と、各リポジトリの main の commit を前回と比べ、変化が無ければ「変化なし」で終わる
     （このときは作業フォルダのファイルを何も書き換えない）。変化があれば、commit が変わったリポジトリだけを
     取り直し → Figma の状態の取得 → 全プラットフォームの照合 → Notion への書き込みまでを 1 回で行う。
   - 導入先が「全部見る」日を決めている場合（例：月に 1 回）は `run --full`。
   - 終了コード 0 は「照合を終えた」（ずれがあっても 0）。1 は途中の失敗（通信・リポジトリの取得など）、
     2 は設定・環境の誤りか、**別の run が動いている**（作業フォルダの `.run.lock`。「別の run（pid …）が動いています」と出る）。
     1・2 のときは出力の理由をそのまま報告し、Notion や state を手で直そうとしない。ロックで止まったときは、
     ロックを消さずに「別の run が動いていたので照合しなかった」と報告して終える（古いロックは次の run が自分で引き継ぐ）。
   - 結果は標準出力だけに出る（照合した理由、リポジトリごとの「取り直した／前回の取得分を使った」、件数、
     前回から増えたずれ・解消したずれ、Notion を更新したか、snapshot の取得日時）。報告はこの出力から作る。
3. **state はそのまま**：state は作業フォルダの `state/` に残り、次の照合の比較に使われる。
   エージェントは state を commit・移動・削除しない。
4. **報告する**：「報告の形」のとおり。前回と比べて新しく増えたずれを先に書く。

## B. 手元の確認と修正

### 1. 何を確かめるかを決める

依頼から次を読み取る。分からなければ一度だけ聞く。

- 対象：全プラットフォームか、1 つのプラットフォームか。特定の部品か。
- 比べる相手：今の状態そのものか、前回の照合（定期の照合の結果）より増えたずれか。
- Figma の状態：前回の照合の snapshot で足りるか、最新のライブラリで見たいか。

### 2. Figma の状態を用意する

- 定期の照合で残している作業フォルダの `state/` を書き換えないため、手元の確認は**作業用の状態のフォルダ**で行う：
  作業フォルダの `state/` を一時フォルダに複製し（無ければ空のフォルダ）、以降のコマンドに
  `DS_SYNC_STATE_DIR=<その一時フォルダ>` を付ける。
- 既定は、複製した snapshot をそのまま使う（Figma に問い合わせない）。
- 最新で見たいときは、同じ `DS_SYNC_STATE_DIR` を付けて `node <skill>/sync/ds-sync.mjs snapshot` を実行する
  （`FIGMA_TOKEN` が要る）。

### 3. 照合する

- 全体：`DS_SYNC_STATE_DIR=<一時フォルダ> node <skill>/sync/ds-sync.mjs check --repo <id>=<dir> …`
  - 結果の要約（プラットフォームごとの件数と、要対応の部品ごとの説明）が標準出力に出る。
  - `allowed`（許容した差分）や `notes`（参考）まで見たいときは、一時フォルダの `report.json` を読む。
  - 手元の、まだ commit していない変更も照合される（`run` は commit で変化を見るので、手元の確認には
    使わない）。
- 前回の照合より増えたずれだけを見る：
  `node <skill>/sync/ds-sync.mjs pr-check --platform <id> --dir <dir>`
  - 基準は作業フォルダの `state/`（前回の照合の結果）。読むだけで書き換えない。
  - 終了コード 1 は「増えたずれがある」。出力に増えたものが並ぶ。
- テンプレートの構文と、公開される内容の一致：プラットフォームのリポジトリで `npx figma connect parse` の
  結果を保存し、`node <skill>/sync/ds-sync.mjs parse-check --platform <id> --dir <dir> --parsed <file>`。

### 4. 結果を読み、直す場所を決める

要対応の 1 件ごとに、**どこを直すか**を次の表で決める。迷うものは、決めつけずに選択肢として出す。

| 種類 | よくある原因 | 直す場所の第一候補 |
|---|---|---|
| `unaccounted` | Figma に property が増えたのに、テンプレートが読んでいない | テンプレート（読む）。扱わない理由があれば許容リスト（property 名に理由） |
| `figma_prop_unused` | 読んでいるが、出力に効いていない | テンプレート（出力に反映）。見た目だけの property なら許容リスト |
| `missing_prop` / `type_mismatch` | Figma で property の名前・種類が変わった | テンプレート（新しい名前・読み方に） |
| `option_added` / `option_removed` | Variant の値が増えた・減った | テンプレートの対応表。コードに値が無ければコードも |
| `missing_layer` | Figma のレイヤー名が変わった・消えた | テンプレート（探す名前）か Figma（名前を戻す） |
| `component_renamed` | Figma の部品名が変わった | 確かめたうえで許容リストの `$renamed` |
| `orphan` | テンプレートの指すノードが Figma に無い | テンプレートの url を直すか、テンプレートを消す |
| `code_prop_unmapped` | コードに props が増えたのに、テンプレートが渡していない | テンプレート（渡す）。Figma に無い項目なら Figma に足すか、許容リストの `$code`（`code-only` / `pending-figma`） |
| `code_required_missing` | 必須の props を、ある状態で渡していない（`when` にその状態） | テンプレート。コードを省略可にすべきならコード |
| `code_prop_missing` / `code_value_missing` | コードの props・値の名前が変わった | テンプレート（候補が出ていればそれ）か、コード |
| `code_root_mismatch` | 出力の一番外側の要素が別の部品 | テンプレート。意図したものなら許容リストの `$roots` |
| `import_missing` | import の名前・モジュールが無い | テンプレートの imports、または `figma.config.json` の `importPaths` |
| `template_error` / `template_output_unreadable` | 実行できない・出力が構文として読めない | テンプレート |
| `stale_allow` / `allow_pending_resolved` / `allow_invalid` | 許容リストが古い・解消済み・書き方の誤り | 許容リスト（消す・直す） |

- Figma を直すべきものは、デザイナーに渡せる形で書く（部品名、ノード ID、何をどう変えるか）。
  エージェントは Figma のライブラリを公開しない。
- 許容リストに足すのは、**意図して書かない**と人が言えるものだけ。理由（`reason`）を必ず付け、
  区分（`code-only` か `pending-figma`）を選ぶ。全部品に効く書き方（`"*"` など）は使えない。
  案は `DS_SYNC_STATE_DIR=<一時フォルダ> node <skill>/sync/scripts/draft-allowlist.mjs --repo <id>=<dir> …` で作れる
  （各リポジトリには書き込まない。作業フォルダの `proposals/` に出る）。
  `$review` が付いた項目は人に確かめる。

### 5. 直して、もう一度照合する

- 直すのは、人が選んだ場所だけ。テンプレートとコードの変更は作業用のブランチで行い、commit と push は
  許可を取ってから。
- 直したら手順 3 を繰り返し、そのずれが消えたこと、新しいずれが増えていないことを確かめる。
  main に入れる前は `pr-check` で、前回の照合より増えていないことを確かめる。
- テンプレートを Figma に公開する（`npx figma connect publish`）のは、人の許可を得てから。

## C. 初回セットアップ

まだ何も設定していない人を、`doctor` が通って初回の照合が終わるところまで案内する。人とやり取りしながら進める
（定期の照合として起動されたときはここに入らない）。各段で、エージェントが実行してよいものと、人に頼むものを分ける。

1. **前提と依存**：macOS か、Node.js 20 以上と git（2.31 以上）があるかを確かめる（`node --version`・`git --version`）。
   Swift のプラットフォームを `swift-symbolgraph` で照合するなら Xcode と jq も（`xcode-select -p`・`jq --version`。既定の `swift-source` なら要らない）。足りなければ入れ方を伝える。
   依存を入れる：`npm ci --prefix <skill>/sync --ignore-scripts`（エージェントが実行してよい）。
2. **作業フォルダ**：
   `mkdir -p "${DS_SYNC_HOME:-$HOME/ds-sync}" && cp -n <skill>/sync/platforms.example.json "${DS_SYNC_HOME:-$HOME/ds-sync}/platforms.json"`
   （エージェントが実行してよい。`cp -n` なので、既にある platforms.json は上書きしない。別の場所にしたいと言われたら、
   その場所を絶対パスか `~` で始まるパスで `DS_SYNC_HOME` として実行環境に入れてもらう。相対パスは doctor が要対応にする）。
3. **platforms.json を書く**：人に聞いて、エージェントが書く（秘密ではない値だけ）。まとめて聞ける質問の道具があれば使う。
   - Figma のライブラリのファイルの URL → `https://www.figma.com/design/<fileKey>/…` から `fileKey` を取り出し、
     `fileUrl` は `https://www.figma.com/design/<fileKey>`。照合から外すページ（既定 `["Icons"]`）。
   - プラットフォームごとに：GitHub のリポジトリ（`owner/name`）、表示名（Notion の列名になる）、コードの読み方
     （React・React Native は `typescript`、SwiftUI は `swift-source`）、`figma.config.json` の場所、
     許容リストの場所（既定 `ds-sync.allow.json`）。Swift を `swift-symbolgraph` で読むときだけ symbol graph の場所（`api/<Module>.symbols.json`）。
     手元に clone してあるものを使うなら `dir`。使わないプラットフォームはひな形から消す。
   - `<…>` が残っていないことを確かめる（残っていると ds-sync は止まる）。
4. **各リポジトリを確かめる**：`node <skill>/sync/ds-sync.mjs doctor --offline` で、手元にあるリポジトリのファイルが
   そろっているかを見る（手元に無いリポジトリは「飛ばした」になる。GitHub から取得できるかは、`--offline` を外した
   `doctor` が `git ls-remote` で見る）。初回の run の前に各リポジトリの中身を確かめるには、
   `node <skill>/sync/scripts/checkout-platforms.mjs` で作業フォルダの `.platforms/<id>` に取ってくる（エージェントが
   実行してよい。読むだけの浅い clone で、run も同じ場所を使う）か、人に手元の clone の場所を聞いて platforms.json の
   `dir` で指す。手元にあるリポジトリ（`dir`、または取ってきたもの）について、次を確かめる。
   - テンプレートが「パーサーを使わない形式」（`figma.code` を返す JavaScript／TypeScript）か。
   - 先頭のコメントの `source=` が `https://github.com/<platforms.json の repo>/blob/<ブランチ>/<パス>` の形か
     （違うとコード側を照合しない）。`figma.config.json` の `include` にテンプレートが入っているか。
   - 許容リストがあるか（無ければ `<skill>/templates/allowlist.json` をコピーする案を出す）。Swift を `swift-symbolgraph` で読むなら symbol graph が
     commit されているか（無ければ `<skill>/templates/swift/scripts/` の `symbol-graph.sh` と `swift-code-connect.cjs` を
     そのリポジトリの `scripts/` に写し、Mac で `scripts/symbol-graph.sh <Module>` を実行して作る案を出す）。
   - 足りないものは、直し方と変更の案を示す。リポジトリへの commit・push・PR は人の許可を得てから。
5. **トークン**：作り方を案内し、**人に自分のターミナルで** `bash <skill>/sync/scripts/set-tokens.sh` を
   実行してもらう（既定はファイル `~/.config/ds-sync/tokens.env` に保存。キーチェーンに保存したい人は `--store keychain`）。
   コマンドは、スキルのフォルダの実際のパスにして伝える。
   - ファイルは平文なので、ディスクの暗号化（Mac なら FileVault）を勧める。ファイルはエージェントが読まないことも伝える。
   - Figma：プランアクセストークン（REST API 用。権限 `file_content:read`・`library_content:read`）。必須。
   - Notion（使うなら）：内部インテグレーション（https://www.notion.so/profile/integrations）のトークン。
   - private のリポジトリで Mac の git の認証を使わないなら `CHECKOUT_TOKEN`（Contents: Read）、Issue を使うなら
     `DS_SYNC_GITHUB_TOKEN`（Issues: Read and write）。どれも個人に紐づかないものにする。
   - 「トークンはチャットに貼らないでください」と伝える。貼られたら使わず、そのトークンを無効にして作り直してもらう。
   - 終わったら `doctor --offline` で有無だけを確かめる（「設定あり（ファイル）」か「設定あり（キーチェーン）」と出る）。
     「トークンのファイル」が要対応（本人以外が読める）なら、doctor が出した `chmod` を人に実行してもらう。
6. **Notion**（使うなら）：人に、データベースを置く親ページを Notion で作り、ページの「…」→「接続」にそのインテグレーションを
   足してもらう。親ページの URL を聞いて、`node <skill>/sync/ds-sync.mjs notion-setup --parent <URL>` を実行する
   （エージェントが実行してよい。列がそろったデータベースを作り、データソースの ID を platforms.json に書く）。
   既にあると言われたら作らない（`--force` は人が作り直しを望んだときだけ）。
7. `node <skill>/sync/ds-sync.mjs doctor`（通信の確認も含む）が通るまで、3〜6 を繰り返す。届かない（プロキシ・許可リスト）と
   出たら、実行環境の通信の設定を人に頼む。
8. **初回の照合**：`node <skill>/sync/ds-sync.mjs run`。初回は全部のリポジトリを取ってきて全部を照合し、今あるずれは
   すべて「増えた」として数えることを伝えたうえで、「報告の形」で結果を説明する。直す・許容するは「B」の 4・5 の進め方で。
9. **定期実行**：スキルを「定期の照合」として動かす設定を案内する（エージェントの予約実行など。間隔は人が決める。
   例：毎時）。トークンをキーチェーンに保存した場合は、予約実行の中ではキーチェーンが開いている必要がある
   （その Mac にログインしたままにする）ことを伝える（ファイルなら要らない）。
   決めたこと（間隔、全部見る日、Notion を使うか）は、作業フォルダに `PROJECT.md`（配布元のひな形）を置いて書く案を出す。

## 第 2 段階の見直し（任意・合否には使わない）

A・B のどちらでも、ルールでは決められない点を参考として添えてよい。結果は「参考」と明記し、
要対応の件数や合否に混ぜない。Notion の照合結果の列にも書かない。

- 対応表の意味が合っているか（例：Figma の `Danger` をコードの `destructive` に対応させるのは自然か）。
- 許容リストの理由が今も成り立っているか。`pending-figma` が長く残っていないか。
- Figma の property 名とコードの props 名の付け方がそろっているか（次に直すときの提案として）。
- コード例として、利用者がそのまま使えるか（不要な props を出していないか）。

## 報告の形

最初に一言で結論（要対応の件数と、前回より増えたかどうか）。続けて、要対応の部品ごとに次の表。

| 部品 | プラットフォーム | 種類 | 内容 | 直す場所 | 案 |
|---|---|---|---|---|---|

- 「内容」は照合の出力の文言を元にする。言い換えて意味を変えない。
- 第 2 段階の見直しは、表の下に「参考」として分けて書く。
- 実行したコマンド、照合した理由（または照合しなかった理由）、使った snapshot の取得日時、
  取り直したリポジトリ、Notion を更新したか、手元の確認では一時フォルダの state を使ったことを最後に添える。
- トークンが無くて飛ばしたコマンドがあれば、そのことを書く（直し方は set-tokens.sh を人が実行すること）。
