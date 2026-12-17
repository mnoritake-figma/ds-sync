# 導入先の設定（ひな形）

汎用の説明は [README.md](README.md) にあります。このファイルは、**導入先ごとに決めたこと**を書く台帳のひな形です。

- 配布元のリポジトリの直下にあります。作業フォルダ（`DS_SYNC_HOME`、既定 `~/ds-sync`）にコピーし（配布元を clone したフォルダで `cp PROJECT.md ~/ds-sync/`）、`<…>` を導入先の値に置き換えて使います。
- 照合の動きを決める値は、作業フォルダの `platforms.json` と、照合を動かす環境の環境変数・トークンのファイルにあります。このファイルは、それを人と LLM が読むための台帳です。ds-sync のコマンドは読みません。スキル（エージェント）は、作業フォルダにあれば読み、全部見る日（`run --full`）や `doctor` の `--offline`、Notion・Issue をスキルの役目にするかなどに従います（起動の間隔は予約実行の設定で決まる）。
- 作業フォルダを作り直すときは、ここに書いた値から `platforms.json` を書き直せます。
- トークンなどの秘密の値は書きません。

## 1. 対象

| 項目 | 値 | 設定する場所 |
|---|---|---|
| Figma のファイル | `<fileKey>`（`<ファイル名>`） | `platforms.json` の `fileKey`・`fileUrl`（`fileUrl` は Notion・Issue のリンクに使う。書かないとリンクが壊れる） |
| 照合から外す Figma のページ | `<例：Icons>` | `platforms.json` の `skipPages`（既定 `["Icons"]`。テンプレートが指す部品は、外したページにあっても読む） |
| 照合を動かす環境 | `<例：<だれの・どのマシン>で動かすエージェント>`（Node.js 20 以上と git 2.31 以上があればよい。OS は問わない） | — |
| スキルのフォルダ | `<例：~/.claude/skills/ds-sync>`（配布元のリポジトリの `skills/ds-sync/` をコピーしたもの。版：`<commit か日付>`） | — |
| 作業フォルダ | `<例：~/ds-sync（既定）>` | 環境変数 `DS_SYNC_HOME`（既定以外のとき。絶対パスか `~` で書く） |
| 照合を動かす OS のユーザー | `<例：ds-sync 専用のユーザー>`（`set-tokens.sh` を実行するユーザーと、予約実行のユーザーを同じにする。トークンのファイルは `~` から決まる。このユーザーを人と共有しない） | — |
| `@figma/code-connect` の版 | `<例：1.4.9>`（スキルの `sync/package.json` と各リポジトリで同じ版にそろえる。上げる人：`<…>`。README の 10.2・10.4） | 各 `package.json` |
| 既定から変えた、秘密でない環境変数 | `<例：なし / DS_SYNC_TOKENS_FILE=… / DS_SYNC_STATE_LIMIT=… / DS_SYNC_LOCK_MAX_HOURS=…>`（`NOTION_DATA_SOURCE_ID` を置くと `platforms.json` より優先する） | 照合を動かす環境（README の 5） |

| プラットフォーム（`id`） | リポジトリ（`repo`） | 表示名（`name`） | 場所（`dir`） | Code Connect の設定（`figmaConfig`） | コードの読み方（`codeCheck`） | 許容リスト（`allowlist`） |
|---|---|---|---|---|---|---|
| `<例：react>` | `<owner/repo>` | `<React>` | `<例：なし / ~/src/react-ds>` | `<figma.config.json>`（`include`：`<src/figma/**>`） | `typescript` | `<例：ds-sync.allow.json>` |
| `<例：swift>` | `<owner/repo>` | `<SwiftUI>` | `<なし>` | `<figma.config.json>`（`include`：`<code-connect/**>`） | `swift-source`（`minimumAccessLevel`：`<既定 public / internal>`） | `<ds-sync.allow.json>` |

- `id` は英数字・`_`・`.`・`-`、`repo` は `owner/name` の形で書きます。`dir` を書かないと、`run` が GitHub の `main` を作業フォルダの `.platforms/<id>` に取ってきます（ホストとブランチは決め打ち。変えるなら README の 4.1）。
- `dir` を書いたプラットフォームは、そのフォルダに触れた最後の commit で変化を判定します。commit していない編集は「変化」に入りません。ds-sync はそのフォルダを pull も checkout もせず、そのときの作業ツリーをそのまま照合し、その結果が次の基準になります。`dir` を使うなら、だれがその clone を main に保つかを決めます：`<例：使わない / 照合を動かす人が毎朝 pull する>`
- `allowlist` には、各リポジトリに実際にある許容リストの場所（リポジトリからの相対パス）を書きます。書かないと許容リストを読みません。書いた場所にファイルが無いと、照合は空の許容リストとして進みます（止まらない）。そのとき `run`・`check` は標準出力に「許容リスト <場所> が … に無いので、空として照合した」と出し、`doctor` は任意の項目として知らせます（終了コードは 0 のまま）。許容したはずのずれが要対応に出たら、まずこの場所を確かめます。

## 2. 照合のしかたと間隔

| 項目 | 値 |
|---|---|
| 起動のしかた | `<例：エージェントの予約実行でスキルを毎時動かす / 手で動かす>` |
| 必ず照合する（`run --full`）とき：定期 | `<例：毎月 1 日の最初の起動 / --full の予約実行を別に作る>`（エージェントは前回 `--full` した日を知らないので、日付だけで決められる形で書く） |
| 必ず照合する（`run --full`）とき：人が動かす | `<例：テンプレートや許容リストを手で変えた後。スキルを更新した後。run が失敗して直した後>` |
| 結果の使い方 | `<例：要約を Slack に流す / Notion を見る / マージの判定には使わない>` |
| `pr-check` を使うか | `<使う（どの場面で） / 使わない>` |
| 定期の照合の `doctor` | `<通信の確認も含める（既定） / --offline にする（通信を減らす。届かない・トークンが違うは run の失敗で分かる）>` |

- `run` は、変化が無ければ Figma の REST API を 2 回と、取ってくるリポジトリごとに `git ls-remote` を 1 回呼ぶだけで終わり、作業フォルダのファイルは何も書き換えません（動いている間の `.run.lock` だけは作って消す）。定期の照合ではその前に `doctor` も動くので、通信の確認を含めると Figma の REST API は 1 回の起動で合わせて 3 回です（Notion を使うなら Notion の API も 1 回。README の 9.1）。
- 「変化」に入るのは、Figma のライブラリの公開日時、各リポジトリの commit、`platforms.json` の中身だけです。次のものは入らないので、`--full` で照合します。間隔を延ばすほど、気づくのが遅れます。
  - ライブラリを公開していない Figma の編集
  - commit していない変更
  - スキルの更新（判定のルールの変更）
  - 照合から外したページ（`skipPages`）にあって、テンプレートが指している部品の公開（公開日時の記録は、外したページを除いた一覧から作るため）
- スキルを更新して判定のルールが変わったら、`run --full` で基準の state を作り直します。作り直さないと、次の `run` と `pr-check` が、変わったルールの分を「増えた」と出します（README の 6.8）。

## 3. 結果の出し先

| 出し先 | 使う / 使わない | 値 |
|---|---|---|
| `run` の要約（標準出力。スキルが報告にする） | 使う | `<報告をどこに渡すか>` |
| Notion のデータソース | `<使う / 使わない>` | 親ページ：`<URL>`。データソースの ID は `notion-setup` が `platforms.json` の `notion.dataSourceId` に書く。列は README の 9.3。人が書く列（担当・メモ）は ds-sync が触らない |
| Notion への書き込みを、定期の照合でのスキルの役目にするか | `<する / しない（定期の照合は run --no-notion）>` | スキルは、外に影響する操作を人の許可なしに行わない。例外は、導入先がスキルの役目として決めた、定期の照合での Notion への書き込みだけ（SKILL.md） |
| GitHub Issue | `<使う / 使わない>` | `node <スキルのフォルダ>/sync/ds-sync.mjs issues`（`--platform <id>` で絞れる）。起票先は各プラットフォームの `repo`（変えるなら `lib/issues.mjs`）。ラベル `ds-sync`。同じ部品は二重に立てず、要対応が消えたら閉じる（README の 6.9・11.2） |
| Issue を起票するのはだれか | `<人が許可して手で動かす / 定期の照合の後にスキルが動かす>` | スキルが動かすなら、SKILL.md の例外に Issue の起票を足す（README の 11.2）。スキルを更新するとフォルダごと入れ替わるので、そのたびに足し直す |
| LLM による見直し（第 2 段階。配布物には無い。足すなら README の 11.1） | `<足す / 足さない>` | 判定には影響させない（report・Notion に書かず、ルールの結果を上書きしない） |

- Figma からもテンプレートからも消えた部品の Notion の行と Issue は、ds-sync が片付けません。`<例：月に 1 回、人が見て閉じる・消す>`

## 4. 照合の状態

照合の状態は作業フォルダの `state/` に残り、commit しません（README の 0）。`run` の「増えたずれ」と `pr-check` は、ここにある前回の照合結果（`state/report.json`）を基準にします。

- 作業フォルダが消えると、次の `run` は初回の扱いになります（全部を照合し、今あるずれはすべて「増えた」扱い。Notion は同期キーで差分を更新するので困らない）。
- 手で動かす `check` は、`--dry-run` を付けないと `state/report.json` を書き換え、基準が変わります。`snapshot` も `state/figma-snapshot.json` を書き換え、`pr-check` が使う Figma の状態が変わります。`poll` も Figma の公開日時の記録を書き換えるので、その後の `run` が「変化なし」で止まることがあります。定期の照合の作業フォルダで手で試すときは、`--dry-run` を付けるか、`DS_SYNC_STATE_DIR` で別の状態のフォルダを使います。
- `run` が照合の後（Notion への書き込み）で失敗すると（終了コード 1）、照合結果（`state/report.json`）はもう書き換わっています。次の `run` はその結果と比べるので、失敗した回に出たずれは「増えたずれ」に出ません。また、何も変化していない回だと、次の `run` は「変化なし」で止まり、Notion を書き直しません。直したら `run --full` で書き直し、要対応の一覧（Notion か `state/report.json`）を見ます（README の 3）。取得・snapshot・照合の途中で失敗したときは、照合結果は前回のままです。

| 項目 | 値 |
|---|---|
| 作業フォルダを消す・移すときの決まり | `<例：照合を動かすマシンを替えたら作業フォルダを作り直し、一度 run --full する>` |
| `run` が失敗したときの決まり | `<例：要約の失敗の理由を見て直し、run --full で書き直してから、Notion の要対応を確かめる>` |
| Notion のデータソースの ID（秘密ではない） | `<ID>`（`platforms.json` の `notion.dataSourceId` にしか残らないので、ここにも写す。作業フォルダを作り直して `notion-setup` をやり直すと、別のデータベースができる） |

## 5. 環境変数（トークン）

すべて、個人に紐づかないもの（組織・プランのトークン、インテグレーション、GitHub App など）を使います。照合を動かすマシンで、人が自分のターミナルで `bash <スキルのフォルダ>/sync/scripts/set-tokens.sh` を実行してトークンのファイル（既定 `~/.config/ds-sync/tokens.env`。作業フォルダの外）に保存するか、環境変数（シークレットの機能）に置きます（README の 9.2）。エージェントには値を渡しません。値はこのファイルに書きません。

| 名前 | 中身 | 置く場所（ファイル / 環境変数） | 状態 |
|---|---|---|---|
| `FIGMA_TOKEN` | Figma のプランアクセストークン（REST API 用。`file_content:read`・`library_content:read`） | `<ファイル / 環境変数>` | `<設定済み / 未設定>` |
| `NOTION_TOKEN` | Notion の内部インテグレーションのトークン（Notion を使うとき） | `<ファイル / 環境変数>` | `<…>` |
| `CHECKOUT_TOKEN`（任意） | private リポジトリの Contents: Read（無ければ `GITHUB_TOKEN`、それも無ければ git の設定のまま。照合を動かすユーザーの git が HTTPS で読めるなら不要。`doctor` はファイルに置いた値を使わない） | `<ファイル / 環境変数>` | `<…>` |
| `DS_SYNC_GITHUB_TOKEN`（任意） | 各リポジトリの Issues: Read and write（Issue を使うとき。無ければ `GITHUB_TOKEN`） | `<ファイル / 環境変数>` | `<…>` |
| `FIGMA_ACCESS_TOKEN` | Figma のプランアクセストークン（Figma CLI 用。Code Connect の公開）。ds-sync は使わない | 公開する人・環境：`<…>` | `<…>` |

- トークンのファイルから読むのは `FIGMA_TOKEN`・`NOTION_TOKEN`・`CHECKOUT_TOKEN`・`DS_SYNC_GITHUB_TOKEN` の 4 つだけです。`GITHUB_TOKEN` と `NOTION_DATA_SOURCE_ID`（秘密ではない。普通は `platforms.json` の `notion.dataSourceId` を使う）は環境変数からしか読みません。

## 6. 許容リストの方針

- 許容リストは最小にする。Figma かコードを直して対応させられるものは直す。
- 残すものは、部品ごとに理由を書く。追加はレビューする。案は `draft-allowlist.mjs` で作業フォルダの `proposals/` に作り、人が見て各リポジトリに写す（README の 8）。
- `<導入先で決めた例外の方針があれば書く>`

## 7. 導入先に固有の事情（あれば）

- `<例：コードを生成スクリプトで作っている場合、生成物を手で直さない、など>`
- `<例：SwiftUI はアプリの中の部品なので minimumAccessLevel を internal にした、など>`
- `<例：導入先で書いたずれ方のパターンのテスト（作業フォルダの tests/patterns.mjs）の対象>`
