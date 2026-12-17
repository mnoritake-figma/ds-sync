---
name: ds-sync
description: Figma のライブラリの部品・Code Connect のテンプレート・実装コードのずれを、ds-sync の照合役で確かめ、結果を Notion に書き、ずれの意味と直し方の案を示すスキル。定期的な照合として動かすとき、「Code Connect がずれていないか見て」「照合して Notion を更新して」「この要対応を説明して」「テンプレートを直して」「許容リストの案を作って」と言われたとき、テンプレートや部品の props を変えたあとに使う。
---

# ds-sync — 照合役を動かし、ずれを記録・説明して直す

## このスキルの役目と、やらないこと

照合役（`sync/ds-sync.mjs`）の判定はすべてルールで、コードが決める。このスキルは、その照合役を
**起動し、結果を記録し、人が直せる形にする**ためのもの。CI（GitHub Actions など）は前提にしない。
定期的に照合したい場合は、このスキルを定期的に動かす（間隔は導入先が決める）。

- **合否を決めない**。要対応かどうかは照合役の出力だけで決まる。エージェントの判断で「これは問題ない」と
  ずれを消さない。消してよいのは、テンプレート・コード・Figma を直したときと、人が理由を確かめて
  許容リストに書いたときだけ。
- **外に影響する操作は、人の許可を取ってから行う**：commit・push・PR・マージ、Figma のライブラリの公開、
  Code Connect の publish・unpublish、Issue の起票。例外は 2 つだけで、どちらも導入先がこのスキルの役目として
  決めた場合に限る：定期の照合での Notion への書き込みと、`sync/state/` だけの commit・push（「A. 定期の照合」の 3）。
  手元の確認で Notion に書くのは、人に頼まれたときだけ。
- **トークンを扱わない**。`FIGMA_TOKEN`・`NOTION_TOKEN` などは、導入先が実行環境の環境変数に入れる。
  チャットで受け取らない。ファイルに書かない。ログに出さない。無ければ、そのコマンドは飛ばし、
  無かったことを報告する。
- `figma connect unpublish` は実行しない。`--dry-run` を付けても実際に公開を取り消す版がある
  （@figma/code-connect 1.4.9 で確認）。取り消しは人が行う。

## 前提

- macOS で動かす。Swift を照合する場合は Xcode と jq も要る（symbol graph を作るスクリプトが使う）。
- Node.js 20 以上と git。照合役のリポジトリのルートで作業する（`sync/` がある場所）。
- Swift のコードは、Swift のリポジトリに commit された symbol graph から読む。Swift の部品の公開 API を
  変えたときは、Swift のリポジトリで symbol graph を作るスクリプトを実行して作り直してから照合する
  （作り直したファイルの commit は人の許可を得てから）。定期の照合では作り直さず、commit 済みのものを使う。
- `npm ci --prefix sync --ignore-scripts` が済んでいる（済んでいなければ実行してよい）。
- `sync/platforms.json` がある。無ければ作業を止め、`sync/platforms.example.json` から作るよう人に伝える。
- 照合するプラットフォームのリポジトリが手元にある。場所は `--repo <id>=<dir>` で渡す。省略すると
  `platforms.json` の `dir`、無ければ `.platforms/<id>` を見る。取ってくるには
  `node sync/scripts/checkout-platforms.mjs`。
- 上の条件がそろっているかは `node sync/ds-sync.mjs doctor` で確かめられる（`--offline` で通信の確認を飛ばす）。
- 詳しい仕様は `README.md`。判定の種類は「判定のルール」、許容リストは「許容リスト」、
  Notion の列は「Notion に作るデータ項目」の章。

## どちらの使い方かを決める

- **定期の照合**：予約実行から起動されたとき、または「照合して Notion を更新して」と頼まれたとき。
  → 「A. 定期の照合」。人に質問しない（答える人がいないため）。決めたことは報告に書く。
- **手元の確認・修正**：ずれを確かめたい、説明してほしい、直してほしいと頼まれたとき。
  → 「B. 手元の確認と修正」。

## A. 定期の照合

手順はコマンドにまとめてある。エージェントは**この 2 つを順に呼ぶだけ**にし、途中の手順
（poll・リポジトリの取得・snapshot・check・notion）を自分で組み立てない。

1. **実行環境を確かめる**：`node sync/ds-sync.mjs doctor`
   - 終了コード 1 なら照合しない。「要対応」の項目と直し方をそのまま報告して終える
     （トークンが無い、api.figma.com・api.notion.com に届かない、リポジトリを取得できない、など）。
2. **照合する**：`node sync/ds-sync.mjs run`
   - 公開の変化とリポジトリの変更を前回と比べ、変化が無ければ「変化なし」で終わる。変化があれば、
     リポジトリの取得 → Figma の状態の取得 → 照合 → Notion への書き込みまでを 1 回で行う。
   - 導入先が「全部見る」日を決めている場合（例：半年に 1 回）は `run --full`。
   - 終了コード 0 は「照合を終えた」（ずれがあっても 0）。1 は途中の失敗（通信・リポジトリの取得など）、
     2 は設定・環境の誤り。1・2 のときは出力の理由をそのまま報告し、Notion や state を手で直そうとしない。
   - 結果は `sync/state/run-summary.json` にも書かれる。報告はこのファイルから作る。
3. **状態を残す**：`sync/state/` は次の照合の比較に使う。残し方は導入先の決めたとおりにする
   （照合役のリポジトリに commit する、実行環境に残す、など）。commit・push は、導入先がこのスキルの
   役目として許可している場合だけ行い、`sync/state/` 以外は含めない。
4. **報告する**：「報告の形」のとおり。前回と比べて新しく増えたずれを先に書く。

## B. 手元の確認と修正

### 1. 何を確かめるかを決める

依頼から次を読み取る。分からなければ一度だけ聞く。

- 対象：全プラットフォームか、1 つのプラットフォームか。特定の部品か。
- 比べる相手：今の状態そのものか、main と比べて増えたずれか。
- Figma の状態：手元の snapshot（`sync/state/figma-snapshot.json`）で足りるか、最新のライブラリで見たいか。

### 2. Figma の状態を用意する

- 定期の照合で残している `sync/state/` を書き換えないため、手元の確認は**作業用の状態のフォルダ**で行う：
  `sync/state/` を一時フォルダに複製し（無ければ空のフォルダ）、以降のコマンドに
  `DS_SYNC_STATE_DIR=<その一時フォルダ>` を付ける。
- 既定は、複製した snapshot をそのまま使う（Figma に問い合わせない）。
- 最新で見たいときは、同じ `DS_SYNC_STATE_DIR` を付けて `node sync/ds-sync.mjs snapshot` を実行する
  （`FIGMA_TOKEN` が要る）。

### 3. 照合する

- 全体：`DS_SYNC_STATE_DIR=<一時フォルダ> node sync/ds-sync.mjs check --repo <id>=<dir> …`
  - 結果の要約（プラットフォームごとの件数と、要対応の部品ごとの説明）が標準出力に出る。
  - `allowed`（許容した差分）や `notes`（参考）まで見たいときは、一時フォルダの `report.json` を読む。
  - 手元の、まだ commit していない変更も照合される（`run` は commit で変化を見るので、手元の確認には
    使わない）。
- main と比べて増えたずれだけを見る：
  `node sync/ds-sync.mjs pr-check --platform <id> --dir <dir> --baseline-repo <照合役のリポジトリ> --baseline-ref origin/main`
  - 終了コード 1 は「増えたずれがある」。出力に増えたものが並ぶ。
- テンプレートの構文と、公開される内容の一致：プラットフォームのリポジトリで `npx figma connect parse` の
  結果を保存し、`node sync/ds-sync.mjs parse-check --platform <id> --dir <dir> --parsed <file>`。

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
  案は `DS_SYNC_STATE_DIR=<一時フォルダ> node sync/scripts/draft-allowlist.mjs --repo <id>=<dir> …` で作れる
  （各リポジトリには書き込まない。`sync/proposals/` に出る）。
  `$review` が付いた項目は人に確かめる。

### 5. 直して、もう一度照合する

- 直すのは、人が選んだ場所だけ。テンプレートとコードの変更は作業用のブランチで行い、commit と push は
  許可を取ってから。
- 直したら手順 3 を繰り返し、そのずれが消えたこと、新しいずれが増えていないことを確かめる。
  main に入れる前は `pr-check` で、main より増えていないことを確かめる。
- テンプレートを Figma に公開する（`npx figma connect publish`）のは、人の許可を得てから。

## 第 2 段階の見直し（任意・合否には使わない）

A・B のどちらでも、ルールでは決められない点を参考として添えてよい。結果は「参考」と明記し、
要対応の件数や合否に混ぜない。Notion の照合結果の列にも書かない。

- 対応表の意味が合っているか（例：Figma の `Danger` をコードの `destructive` に対応させるのは自然か）。
- 許容リストの理由が今も成り立っているか。`pending-figma` が長く残っていないか。
- Figma の property 名とコードの props 名の付け方がそろっているか（次に直すときの提案として）。
- コード例として、利用者がそのまま使えるか（不要な props を出していないか）。

## 報告の形

最初に一言で結論（要対応の件数と、前回または main より増えたかどうか）。続けて、要対応の部品ごとに次の表。

| 部品 | プラットフォーム | 種類 | 内容 | 直す場所 | 案 |
|---|---|---|---|---|---|

- 「内容」は照合役の出力の文言を元にする。言い換えて意味を変えない。
- 第 2 段階の見直しは、表の下に「参考」として分けて書く。
- 実行したコマンド、使った snapshot の取得日時（`snapshotFetchedAt`）、Notion を更新したか、
  `sync/state/` をどう扱ったか（残した・commit した・手元の確認では一時フォルダを使った）を最後に添える。
- トークンが無くて飛ばしたコマンドがあれば、そのことを書く。
