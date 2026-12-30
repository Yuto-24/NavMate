# テストの責任とCI

PR・main の CI ルーティング（`test.yml` / `scripts/ci_changes.py`）、#458 以降の現行テスト担当境界、Browser E2E の標準入口（`test:e2e`）、テスト配置規則、および過去の性能・shard 計測基準を定めます。

## PR と main の CI

`test.yml` は PR、main / release/1.x / release/2.x への push、手動実行で起動します。
PR は変更影響に応じた**完全な suite 単位**で選択し、push と手動実行は文書変更も含め全検証します。
既存の concurrency とキャンセル条件は維持します。

`release-sources` は常に実行し、変更判定・集約の回帰、VERSION / CHANGELOG と
PR の Release 契約を検証します。PRのrelease契約は、checkoutした合成mergeの第2親が
PR headと一致することを確認し、第1親（実際に検証したbase）と比較します。
このジョブはアプリの依存関係や Docker build を必要としません。

| PR の変更入力 | 必須 suite（release-sources は常時） |
| --- | --- |
| `AGENTS.md`、通常ファイルとして残る `README.md`、通常ファイルの `.github/pull_request_template.md`、`docs/` の文書・証跡のみ | source 検証のみ |
| 通常ファイルとして残る `VERSION` / `CHANGELOG.md` | release-build |
| 燃料計画表の表示値生成（`web/src/fuelPlanDisplay.ts`）と専用テスト（`web/e2e/fuel-plan-display.spec.ts`）の片方または両方 | web、local-browser |
| 地図背景・NAV LOG の SEA 表示とその専用テスト | web、local-browser。短いE2Eのみで認証ジョブは不要 |
| 担当が特定できる地図・SEA・認証・保存・同期の専用 Web テスト | 担当 suite を選択。Local の詳細ケースは main・手動実行で検証 |
| 上記以外の `web/src/` 内の `.ts` / `.tsx` / `.css` | web、local-browser、account-sync |
| `src/autonavlog/` 内の `.py` | pytest、runtime、web、local-browser、account-sync、static-tooling-install |
| `services/taf-proxy/worker.mjs` | taf-proxy、web、local-browser |
| `services/msm-trigger/worker.ts` / `entrypoint.ts` | msm-trigger |
| `services/msm-trigger/` または `services/taf-proxy/` 直下の専用テスト（`*.test.mjs`） | そのサービスのジョブ |
| その他のテスト、共有 fixture、CI、依存関係、ビルド設定、Rules、データ、未分類のパス | 全 suite |

Worker 専用テストの限定選択は、ファイル名が半角英数字かアンダースコアで始まり、残りが半角英数字・アンダースコア・ピリオド・ハイフンの場合に適用します。テストの削除や検証項目の縮小を含む PR では、同じ振る舞いをどのテストで保証するかレビューで確認します。

燃料計画表では、専用テストが表示値と元データの保持を、ブラウザテストが表と PNG 出力を検証します。
SEA 計算と地形取得は端末間で保存結果を照合する検査にも影響します。その他の Web ソースは画面と共有状態の依存が広いため、認証・同期に影響しないと分類できない変更では、認証・同期を省きません。
Python はブラウザの計算エンジンと配信ツールにも組み込まれるため、golden / regression を
含む pytest 全体と、それらの利用側の検証を維持します。現行保証のassertionと必要なbrowser profileを維持し、担当suiteは下表で定めます。
pytestの分配とブラウザの分割方法は後述します。

`docs/` のMarkdown・JSON・テキスト・画像などの通常ファイルはsource検証のみとします。
実行コード、未知の拡張子、実装やテストが参照する一部の資料は全suite対象です。

`VERSION` / `CHANGELOG.md`と文書・証跡だけのPRは、常時の`release-sources`と`release-build`、
最終集約の`ci-required`を実行します。`release-build`は既存のリリースノートテストと
Web build（生成JSON・TypeScript・Vite）、Python 3.12でのsdist/wheel buildを行い、
生成wheelの版番号とWeb成果物の同梱を確認します。Docker、ブラウザE2E、全pytest、
同期emulator、実MSMは起動しません。PRのRelease契約とVERSION/CHANGELOGの整合性は
従来どおり検査するため、限定分類されたことだけでリリース準備を有効とは扱いません。

push・手動実行・未知差分は`release-build`を含む全suiteを維持します。
全検証時には既存web/pytestと一部buildが重複しますが、今回は分類と必須checkを小さく拡張し、
工程全体の重複整理は[#459](https://github.com/Yuto-24/NavMate/issues/459)で扱います。

複合変更は選択の和集合です。PR の共通祖先から head までを Git で比較し、rename は削除と
追加の両方を評価します。ファイル件数上限はありません。未知パス、空差分、判定エラー、
通常ファイル以外・実行権限の変更、`VERSION` / `CHANGELOG.md`の削除は全検証へ戻ります。
`CHANGELOG.md`はリリース検証へ分類し、`KNOWN_ISSUES.md`は引き続き全suite対象です。
どちらも画面生成の入力なので文書省略の対象外です。判定ジョブの失敗・出力欠落でも各 suite を
起動し、最終集約は判定失敗を成功に変換しません。

`ci-required` は常に完了結果を集約します。判定の成功、全 suite の出力、選択された suite の
success、非選択 suite の skipped を照合し、失敗・キャンセル・必須 suite の skip は失敗にします。
既存チェック名は維持し、summary は実行成功と意図的 skip を区別します。
GitHub 上でマージを制限するには `ci-required` を必須チェックに登録する必要があります。
2026-11-17 に有効な Ruleset `20705217` へ `ci-required` を登録し、main の適用ルールで確認しました。
発行元は GitHub Actions（integration ID `15368`）に限定しています。既存ルールとbypass設定は維持し、
新たな「baseの最新化必須」は追加していません。従来branch protection APIは `Branch not protected`（404）でした。
実測と残る受入条件は [Issue #421 の証跡](evidence/ci/impact-selection-20261110.md) を参照してください。

### PR本文更新によるCIキャンセル

PRのpushと本文編集はどちらもCIを開始し、同じPRの後発実行が先行実行をキャンセルします。
その場合、先行実行のpytest・local-browser・account-sync集約は `RESULT: cancelled` を失敗として扱います。
この赤表示はテスト本体の失敗と区別し、対象SHA・Run・個別ログを確認してください。
本文変更とpushを両方行うときは、検証結果を含む本文を先に更新し、最後にpushします。
これにより、最新コミットのCIを直後の本文編集で中断することを避けます。
必須チェックの判定を緩めたり、中断された実行を成功と扱ったりはしません。

2026-11-21、[PR #478の先行実行](https://github.com/Yuto-24/NavMate/actions/runs/44771724479)で確認しました。
分類検査294件は成功していましたが、その直後にキャンセルされ、3つの集約チェックとci-requiredが失敗しました。
同じSHAの[後発実行](https://github.com/Yuto-24/NavMate/actions/runs/44771757051)とは別の結果です。

判定・集約をアプリ依存なしで検証するコマンド:

```bash
python -m pytest --noconftest tests/integration/check_ci_changes.py \
  tests/integration/check_ci_gate.py tests/unit/test_account_sync_ci.py
```

Release と runtime のソース契約は次で検証できます（アプリ依存は不要）:

```bash
python -m pytest --noconftest tests/integration/check_release_merge.py \
  tests/unit/test_release_ci.py tests/unit/test_supported_runtime_contract.py \
  tests/unit/test_version.py::test_version_is_the_only_release_version_source
```

### 再実行で回復したジョブの調べ方

GitHub Actions の実行一覧は最新の attempt の結果を表示します。同じ run ID の各 attempt について、失敗した個別ジョブ名と step を比較します。上書きキャンセルされた run でも、中断より前に失敗したテストのログと trace が残ることがあります。

- 保存・削除の確認で止まった場合は、trace の `dialog` イベントにある確認文と、保存操作直後の入力値を照合します。2026年12月10日（JST）の削除テストでは、名前欄に自動名と手入力名が連結され、期待と異なる確認文をテストが拒否していました。[削除ジョブ](https://github.com/Yuto-24/NavMate/actions/runs/48349085307/job/148464909757)
- 同じ run の宮崎帰路テストでは、復元時に旧規則 V3 の保存入力が V4 に正規化され、保存した計算結果が古いと正しく判定されました。現行結果を表示するテストの記録は、変更前の入力から現行の計算器で再計算して更新し、再読み込み後も案内が表示されることを確認します。[帰路テスト](https://github.com/Yuto-24/NavMate/actions/runs/48349085307/job/148464909904)
- アカウントを切り替えると端末の計算環境も起動し直します。切替直後には元の画面がまだ見えるため、移行先の保存方式を起動時の待機時間内に確認します。[共有保存ジョブ](https://github.com/Yuto-24/NavMate/actions/runs/48348587960/job/148462799512)
- [#293 自動名移行の失敗](https://github.com/Yuto-24/NavMate/actions/runs/52596461677/job/162751305701)では、同じ Project を開き直す前から作業セッションの ID、画面の名前、NAV LOG が揃っていました。これらの値だけでは読み込み完了を判定できません。「開く」ボタンにフォーカスが残る操作では、読み込み成功時にメニューが閉じるのを待ってから次の操作に進みます。

点検時の観測値（2026-11-17 02:38〜12-17 02:38 JST）では、`test.yml` で作成された 669 Run の初回結果が成功 339、失敗 121、キャンセル 209 でした。
再実行で成功した 35 Run のうち 30 Run は初回が `failure`、5 Run は初回が `cancelled` で、後者のうち 2 Run では個別ジョブの失敗も起きていました。
同一 Run 内でコード変更がなくても、再実行の成功だけでは原因も修正効果も判断できません。

週次運用では、`browser-regression.yml` の `schedule` 実行時に `ci-reliability` が直前に完了した日曜〜土曜（UTC）の `test.yml` Run を作成日基準で集計します。
Actions のジョブ概要には初回成功率（初回成功/(初回成功+初回失敗)）、初回失敗→成功、初回キャンセル→成功に加え、再実行で成功した各 Run の初回、途中で失敗またはキャンセルした個別 job、成功回へのリンクを出力し、job ログの JSON には step も記録します。
週次集計は参考情報であり、通常の必須判定は変わりません。
ローカルでは対象リポジトリで認証済みの `gh` と Python 3.12 を使い、`python3 scripts/ci_reliability.py` を実行できます。
集計では原因を自動確定しないため、まず初回ログと trace を保存し、変更前後を同条件で比較します。

具体的な失敗例として、[#2079](https://github.com/Yuto-24/NavMate/actions/runs/49277334494/attempts/1) と [#2081](https://github.com/Yuto-24/NavMate/actions/runs/49280744922/attempts/2) では、`Project storage save/conflict` のログが記録され、`TGL=3` を入力した後にタブの保存値が `0` になる事象が観測されました。
ローカル検証では、自動保存中に無効入力が後続の同内容保存を誘発し、IndexedDB 反映後から `sessionStorage` 更新前までの間に再読み込みが重なると版がずれる機序を再現できました。
ただし、当時の Run における保存発生源がすべて同じ機序だったとは断定できません。

現在のテストでは地形の評価完了を分離して debounce 発火を制御し、同内容の保存が 1 回に収まること、無効入力が保持されること、再読み込み後に有効な入力を保存できることまで確認しています。
現在の実装は同一 Project で先行成功後の補完後 payload が完全一致する保存だけをまとめており、別の変更や他タブとの競合判定は維持しています。

## Python CI の依存バージョン（#654）

runtime、pytest、アカウント同期の各ジョブは、Python 3.12 で
[`ci/python-constraints.txt`](../ci/python-constraints.txt) の版を使います。
インストールする範囲は環境ごとに異なります。runtime はアプリと同梱の気象 wheel、
pytest はさらに `test` 依存、同期は Local ビルド用の setuptools と wheel も使います。
ジョブが実際に使った版は、テスト前の `pip list --format=freeze` のログで確認できます。

依存を更新するときは、Linux x86-64 のリポジトリ直下で次を実行し、
直接・間接依存の差分を確認します。uv（生成時は 0.11.21）は更新時だけ必要です。
アプリの版は `VERSION`、気象 wheel は `vendor/` で管理します。

```bash
set -eo pipefail
pins=$(printf '%s\n' vendor/jma_gpv_weather-*.whl 'setuptools>=69' wheel pip |
  uv pip compile --python-version 3.12 --extra test --no-header --no-annotate \
    --no-emit-package jma-gpv-weather pyproject.toml - |
  sed '/^$/,$d')
printf '%s\n' "$pins" > ci/python-constraints.txt
git diff -- ci/python-constraints.txt
```

更新後は各環境でキャッシュを使わずに2回インストールし、同じ環境の版一覧を比較します。
runtime の起動と `/healthz`、Docker の全 pytest と共通検査、同期の `contracts` と
移行証跡の検査で新しい組み合わせを確認します。

## 共有リンクの期限テスト

Firestore Emulator を試用環境と自動テストで同じ project ID のまま同時使用すると、時計を将来へ進める全件清掃テストが旧仕様の「期限なし・削除連動オフ」の試用データまで削除する事象が起きました。
`tests/unit/test_project_share.py` では試験ごとに異なる `demo-share-` 接頭辞の project ID を割り当てます。
`SHARE_TEST_EMULATOR` の接続先は loopback に限定し、試験では未閲覧時の発行から 60 日、最終有効閲覧から 60 日、固定期限、閲覧処理中の削除猶予の終了による失効を検証します。

元Projectの削除連動は、旧版の `deleteWithProject: false` 送信と、`linkedSource` のない旧レコードも対象です。合成データで次の動作を確認します。

- 通常編集では発行済みの内容を維持し、削除の取消猶予中は閲覧・取込ができます。削除確定後は一覧から消え、閲覧・取込ができません。取込済みの独立Projectは残ります。
- Firestore Emulatorで元文書を物理削除し、同じIDで再作成しても旧URLは復活しません。新規発行分と旧レコードが混在する一覧と削除処理を確認します。
- 発行・閲覧と削除の競合、容量上限での削除、途中で停止した削除の再試行を検証します。使用量は削除が確定した分だけ戻り、別のアカウントにある同じIDの共有は残ります。

### 共有APIと無料枠の隔離試験

1. 作業ルートで `trial_dir=$(mktemp -d)` を実行する
2. `workerd test services/project-share/trial.capnp -d sqlite="$trial_dir"` で同時予約と上限超過を検証する。
3. `workerd serve services/project-share/trial.capnp -d sqlite="$trial_dir"` を起動する（127.0.0.1 のポート 17957 のみ待受）
4. `scripts/share_trial.py` の `trial_shares` へ、`demo-` で始まる専用ID、ループバックの Firestore Emulator、readiness、ミリ秒時計を渡して `share_router` へ接続する
5. 新しい試験専用の Emulator を使い、`nextCheck` や `listOrder` のない旧試用データは混在させない
6. 単体テストは予算判定をテスト用の関数に差し替えるため、workerd は不要。環境変数 `SHARE_TEST_EMULATOR` に Emulator の `127.0.0.1:ポート` を設定し、`PYTHONPATH=src:. python -m pytest tests/unit/test_project_share.py` を実行する

SQLite DO は太平洋時間の日付ごとに、読み取り・書き込み・削除と、2文書および標準の単一フィールド索引を含む発行量の見積もりを事前に予約する。検索はページ上限で予約し、失敗分は戻さない。試験用の値は本番の上限や保存容量の残量を示さない。

### workerd 上の共有 API 結合テスト（#320）

JS Worker、内部 Python DO、日次予算を予約する SQLite DO をローカルで接続する。署名用公開鍵とアカウント照会は模擬実装を使う。試用 UI と別の隔離環境で実行する。

1. Git で取得したリポジトリに Node.js 22、Wrangler、uvx、workerd（検証時は 2026-11-02）、Java、テスト用 Python 環境を用意する。作業ルートで未作成のディレクトリへバンドルを生成する。

   ```bash
   trial_dir=$(mktemp -d)
   python3 services/project-share/bundle.py "$trial_dir/bundle"
   mkdir "$trial_dir/sql"
   ```

2. ネットワークを隔離し、専用の Firestore Emulator を `127.0.0.1:17832`、プロジェクト ID `demo-autonavlog-sync` で起動する。
3. 空の専用ディレクトリと事前取得済みの Pyodide キャッシュを指定して workerd を起動する。

   ```bash
   workerd serve "$trial_dir/bundle/edge.capnp" -d disk="$trial_dir/sql" \
     --pyodide-bundle-disk-cache-dir "$PYODIDE_CACHE"
   ```

4. 同じ隔離環境で `PYTHONPATH=src:. python -m pytest -q services/project-share/test_edge.py` を実行する。模擬認証はポート 17833、共有 API は 17967 を使用する。

検証はFirestore Emulator専用の新しい空データベースで行います。日次発行量の上限10 MB（10,000,000 B）は太平洋時間の暦日ごとに適用します。発行前に予約した分は、確定応答を失った場合も当日は返却しません。使用容量の上限256 MiBは本文と管理情報、標準の単一フィールド索引を含む見積で算出し、管理情報と本文、使用量台帳を同一トランザクションで確定します。削除確定時のみ該当分を返却します。

処理枠は発行・閲覧・一覧と終了・削除で分離して保護します。期限切れの整理は常時毎分の空検索をやめ、1時間ごとに期限対象を最大4件処理し、4件処理した場合のみ1分後に続行します。期限判定は閲覧ごとに行います。

想定3倍試験では発行42件、閲覧420件、一覧先頭ページと取込直前照合と手動終了を各42件実行します。実運用での動作保証は含みません。

workerd 全体の CPU 時間には入口と複数の DO の処理が含まれるため、ホストの実測だけでは Free プランでの各 DO の実効上限を判断できない。

`tests/unit/test_project_share.py` は異なる Project の共有1,000件を用意し、先頭16件の元 Project が削除済みでも、続く984件を取得できることを確認します。
[Workers Free の外部通信上限](https://developers.cloudflare.com/workers/platform/limits/#subrequests) と照合する際は、Python DO の1回の実行ごとに Firestore への HTTP 通信を数えます。入口の認証と予算用 DO への内部呼び出しは別に集計します。
`services/project-share/test_edge.py` は workerd を通して、複数ページにまたがる一覧の順序と、Account 削除時に管理情報と本文が両方消えることを確認します。

### 共有 API と Firestore の認証境界（#320）

上記の workerd 結合テストと同じバンドルを使い、外部接続とソケットのないローカル環境で `FIRESTORE.fetch` の応答処理を検証します。新たな空ディレクトリを作成して次のコマンドを実行します。

```bash
mkdir "$trial_dir/binding-sql"
workerd test "$trial_dir/bundle/binding-test.capnp" -d disk="$trial_dir/binding-sql" --pyodide-bundle-disk-cache-dir "$PYODIDE_CACHE"
```

`test_binding.mjs` で Firestore の応答を模擬します。合成データで取込直前の確認に成功すると、Python DO の `check` が200を返します。401、403、307 を各1回受けた場合は、アプリ側へ503と空の JSON オブジェクト `{}` を返し、提供元の詳細は返しません。HTTP の `Authorization` と `Cookie` が Worker から送られないことも確認します。

[開発用の設定例](../services/project-share/firestore.dev.example.json) は仮のプロジェクト番号を使った [Workload Identity Federation（WIF）](https://developers.cloudflare.com/workers/configuration/federated-credentials/google-cloud/) の設定の一部です。Wrangler 4.156.2 は `federated_credentials` を認識せず、4.177.0 のドライランでは認識しました。ローカル試験では実際のトークン交換や Free プランでの動作・費用は確認できません。

### 共有データの Cloudflare 保存案を比較する（#320）

共有データを Cloudflare Free に置く案を、既存の Firebase 構成や権限を変えずに比較する独立試験です。Node 22.23.2 と Miniflare 5.20261102.0-beta がある環境で、リポジトリのルートから実行します。

`NODE_PATH="/path/to/node_modules" node --test services/project-share/alternatives/cloudflare.test.cjs`

`NODE_PATH` には `miniflare` を含む `node_modules` を指定してください。ローカルの workerd 上で外向き通信を拒否し、42,065 B と 991,328 B の合成 JSON で D1 と SQLite Durable Objects に同じ SQL を実行します。発行、閲覧、失効、期限を迎えた共有の削除、失敗時のロールバックを確認します。

本人確認の結果と元の状態は合成入力です。削除通知が届かず古い `ACTIVE` を信じると、削除後も閲覧できる反例を確認します。集計値は本番の課金や CPU、日次制限を再現しません。

### D1 と Firestore の有効性照会を組み合わせた試験（#320）

ローカルの D1 と Firestore Emulator の合成試験です。外部ネットワークを切った隔離環境で専用 demo プロジェクトのみ使い、既存試用環境は流用しません。

上記手順の Node 22、Miniflare 5.20261102.0-beta（`NODE_PATH` 指定）、JRE 21、Firestore Emulator 1.20.2 を使います。リポジトリのルートで空の一時ディレクトリを `trial_dir` に、Emulator の JAR のパスを `FIRESTORE_EMULATOR_JAR` に指定します。試験用の Rules は一時コピーだけに加えます。

```bash
sed '/match \/databases.*documents {/r services/project-share/alternatives/validity.rules.inc' firebase/firestore.rules > "$trial_dir/demo.rules"
java -jar "$FIRESTORE_EMULATOR_JAR" --host 127.0.0.1 --port 17832 --project_id demo-navmate-share-guard --rules "$trial_dir/demo.rules"
```

稼働中に別端末の同じ環境から Node を実行し、終了後に専用 Emulator を止めます。

```bash
FIRESTORE_EMULATOR_HOST=127.0.0.1:17832 node --test services/project-share/alternatives/validity.test.cjs
```

所有者の合成認証は Rules 試験専用です。実トークンの署名検証、計算結果の確認、個人情報の除去は既存実装が担います。共有キーとは別の乱数で非公開レコードを管理し、[batchGet](https://firebase.google.com/docs/firestore/reference/rest/v1/projects.databases.documents/batchGet) で実体のない `live` と `ended` の経路を個別に照会します。HTTP 200 で指定したパスの `missing` と `readTime` が返ることを確認します。403 だけで削除を確定しません。

試験は失効が間に合わない反例も再現すると成功します。`live` の許可後、D1 の閲覧確定前に元 Project の削除猶予が終わるか Account の削除が始まると、進行中の閲覧で本文を返し、無閲覧期限も延びます。削除通知も次の照会もない場合の本文残存と、旧世代 ID を再利用した場合の共有復活も確認します。出力値は合成データの応答本文のバイト数とローカルの SQL 集計です。

### Firebase Auth 専用 UID と Firestore だけを使う試験（#320）

外部通信のない使い捨て環境だけで実行します。試験中に専用 Emulator 内の Rules を読み込み直すため、他環境は流用できません。

Node 22、firebase-tools 15.10.1、JRE 21 を用意し、Miniflare 5.20261102.0-beta を含む `node_modules` のパスを `NODE_PATH` に、Firestore Emulator 1.20.2 の jar を `FIRESTORE_EMULATOR_JAR` に設定します。

リポジトリルートから空の作業用 `trial_dir` に `firebase.json` を作成し、Auth Emulator を起動します。

```bash
printf '%s\n' '{"emulators":{"auth":{"host":"127.0.0.1","port":19099},"ui":{"enabled":false}}}' > "$trial_dir/firebase.json"
(cd "$trial_dir" && firebase emulators:start --project demo-share-uid --only auth)
```

別の端末でリポジトリルートから Firestore Emulator を起動します。

```bash
java -jar "$FIRESTORE_EMULATOR_JAR" --host 127.0.0.1 --port 17832 --project_id demo-share-uid --rules firebase/firestore.rules
```

両方が起動したら、同じ環境の別端末から実行します。終了後に両方の Emulator を停止し、専用環境を破棄します。

```bash
FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:19099 FIRESTORE_EMULATOR_HOST=127.0.0.1:17832 node --test services/project-share/alternatives/worker-uid.test.cjs
```

Auth Emulator で作成した合成ユーザーの更新トークンから ID トークンを取得し、ローカルの workerd から Firestore Emulator の REST API に接続します。試験用の `share-state.rules.inc` と `worker-uid.rules.inc` を Emulator 内だけで合成します。専用 UID は元 Account や Project を直接取得できず、既存の Python API の認証だけを差し替えると原本取得が拒否されます。

固定期限と元 Project の削除猶予をそれぞれまたいだ閲覧の確定拒否、1,000 件の一覧と削除、既存の共有予算での予約を確認します。専用 UID は所有者の絞り込みなしで共有管理情報を列挙できます。所有者ごとの認可と公開情報の検査は Worker に残ります。匿名閲覧の HTTP API 全体や実サービスの課金額を検証する試験ではありません。

### Spark の分離と同一プロジェクトでの比較（#320）

同一の Spark 内で本文と管理情報を分けた場合と、本文を別プロジェクトに置いた場合を比較します。試験中に Rules を差し替えるため、外部通信を遮断した使い捨て環境で、空の Emulator だけを使います。

直前の専用 UID 試験と同じ手順で、`demo-share-uid` の Auth（19099）と Firestore（17832）を起動し、`NODE_PATH` などの設定を引き継ぎます。追加の Auth と Firestore は `demo-share-vault` として、それぞれ別の端末でリポジトリルートから起動します。

```bash
vault_dir=$(mktemp -d)
printf '%s\n' '{"emulators":{"auth":{"host":"127.0.0.1","port":19199},"hub":{"port":14600},"logging":{"port":14700},"ui":{"enabled":false}}}' > "$vault_dir/firebase.json"
(cd "$vault_dir" && firebase emulators:start --project demo-share-vault --only auth)
```

```bash
java -jar "$FIRESTORE_EMULATOR_JAR" --host 127.0.0.1 --port 17932 --project_id demo-share-vault --rules firebase/firestore.rules
```

4つの Emulator が起動したら別端末から実行します。終了後はすべて停止して専用環境を破棄します。

```bash
FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:19099 FIRESTORE_EMULATOR_HOST=127.0.0.1:17832 SHARE_AUTH_EMULATOR_HOST=127.0.0.1:19199 SHARE_STORE_EMULATOR_HOST=127.0.0.1:17932 node --test services/project-share/alternatives/spark.test.cjs
```

実測はローカル workerd 経由の REST と2つの専用 UID による合成検証の範囲に限ります。発行拒否時の保存済み暗号本文の回収、手動終了印後の中断と再開、旧端末の同期前後での連動挙動、および 429 と 503 の模擬応答を確認しました。未送信のオフライン削除は同期まで検出できません。発行結果が不明な場合や回収自体の失敗は未解決です。実課金、実認証、API 全体、無人掃除、原子的な物理削除、上限到達中の手動終了は未実測であり、実運用での動作は保証しません。

予算予約の比較では、毎分の空検索1,440回では両構成とも試用の共有予算（4,000読/日）を超過するため、期限順に次の予定時刻で起動する方式とし、復旧用の空検索を1日24回と仮定しました。この試験では予約の可否を確認します。無人実行のタイマーや各操作への予約の組み込みは対象外です。

#### 既存 Spark での容量と発行結果の回復

既存 Spark 内で容量と発行結果を管理する案を、上記の `spark.test.cjs` の3番目の合成試験で確認します。Node 22.23.2 を使い、Firestore Emulator の JAR 実行時は JVM オプション `-Xmx2g -XX:ActiveProcessorCount=2` を推奨します。この比較試験は保存上限256 MiB・日次発行量10 MBの承認前に行ったものです。

先行2試験では本文を先に保存するため、途中で失敗すると本文だけが残る場合があります。先行試験の累積発行量の予約は削除後も戻りません。3番目の試験では、管理情報、暗号化した本文、使用量の合計を同じ commit で更新します。使用量の更新時刻を条件にして競合や遅れた再送を拒否し、削除完了時にだけ容量を戻します。

発行の応答を失った場合は、別に保持したリクエスト ID で本人の一覧から同じリンクを特定します。未閲覧のまま60日を過ぎた共有は期限順に検索して削除します。発行から59日後の有効閲覧で期限が延びた場合は、試験用 Rules の判定時刻を最終閲覧から60日の直前と到達時点に切り替えて確認します。

Node 22.23.2 で `web/src/syncPayload.ts` の圧縮処理を確認しました。100万 B の反復行は124,780 B に圧縮でき、復元結果が一致しました。ランダムな Base64 入りの本文は元の100万 B のままです。容量試験には後者を使い、日次枠は別に評価します。実際の Project のサイズ分布は不明です。

通常利用と終了処理の予算を別々に予約します。認証済み所有者と共有を事前に紐づけたローカル SQLite DO に停止を記録し、Firestore の 429 を模擬します。停止後は閲覧・取込を拒否し、復旧後の終了要求を試験から再実行します。DO で確認できない場合も本文を返さず、停止を記録できない場合は成功と扱いません。実認証、HTTP API 全体、各操作への予算の適用、無人再試行、実課金量は対象外です。

Google Cloud Metrics Explorer の `api/response_sizes` は通信制御分を除く非圧縮応答ペイロード分布です（[Understand performance monitoring](https://docs.cloud.google.com/firestore/native/docs/understand-performance-monitoring)）。課金転送はシリアル化形式、地域、宛先などで決まります（[Firestore pricing](https://firebase.google.com/docs/firestore/pricing)）。

### 共有一覧の必要なページだけを取得（#320）

以下は処理枠を分ける前の比較試験です。空の専用 Emulator に元 Project と連動する共有を合成データで1,000件用意します。試験用の SQLite DO で日次4,000回のうち3,120回の読み取りを予約し、残り880回で「共有中のリンク」を開きます。

- 新しい順に最大16件を表示し、「さらに読み込む」を押したときだけ続きの1ページを取得します。元 Project が同じ場合は累計733件（残り3回）、すべて異なる場合は412件（残り2回）で止まります。非連動の共有を含めると件数は変わります。
- 503での表示保持と同じ位置からの再試行、429での表示保持と1件の手動終了を確認します。枠不足で次の終了に失敗しても項目は残り、404では再取得するまでURLを破棄します。通常保存と同期も確認します。
- 別の空の環境で同一発行時刻の1,000件のうち先頭16件を期限切れにし、別の発行者の20件を加えます。空のページから続きを取得し、ページ末尾の1件を終了して、残る983件を重複・欠落なく取得できることを確認します。取得中に閉じる操作と、削除中の Account での一覧取得拒否も確認します。

## 必須ブラウザテストを追加するとき

まず、その仕様が壊れたときに失敗する最小のテストを選びます。例えば SEA の行割当、巡航区間との重なり、地形キャッシュ消去・保存拒否時の処理は、固定入力を使う `test:application` で確認できます。旧版ストレージアダプターの出典とハッシュも同じスイートで検証します。

実ブラウザでは、配布版の経路作成から計算・保存・再読込までの操作や、実 IndexedDB の更新競合を確認します。同期の仕様分岐（削除、再接続、競合解決など）は Chromium で一通り確認します。WebKit は別端末で保存済みの計算を開き、オフライン編集から再接続して競合を解決する代表フローを担当します。同期ダイアログの失敗分岐は emulator を使わない Chromium の DOM テストで確認します。

同じケースにエンジンや端末幅を追加する場合は、追加先で初めて見つかる故障と、それを検出する操作・期待結果を担当表に記録してください。例えば狭い画面で NAV LOG の右側の列に到達できるかは、390 px の画面で計算済みの表を開いて横スクロールすれば確認できます。経路入力から保存・復元までの一連の操作は Chromium と WebKit で各1回とします。実機のジェスチャーや OS によるバックグラウンド復帰は[実機受入](static_web_browser_acceptance.md)で確認します。

保存・復元テストは NAV LOG の計算値と入力欄を比較します。地形取得で独立に変わる SEA 欄は比較から除きます。保存レコード全体の照合や PNG に表示する値の検証には、地形評価済みの固定データを使います。実際の地形取得と NAV LOG の行への反映は SEA 専用テストが担当します。

画面幅を変える検査では、対象の操作に関係する位置と寸法を確認します。例えば PNG 出力では出力ボタンの配置を、アカウント画面ではダイアログとヘッダーの操作部の配置を確認します。地図・操作ペイン・NAV LOG の並び順は、画面全体のレイアウトを扱うテストが担当します。

必須 E2E を追加するとき、または既存ケースを CI の grep・project・端末指定で新たに必須にするときは、次の問いに答え、この節の担当表にケース名と記録を追記してください。PR の検証結果から、その記録を参照してください。

**下位テストがすべて通っても、このブラウザ操作で初めて見つかる故障は何か**

操作、壊れた場合にユーザーが観測する結果、関連する下位テストを具体的に書いてください。実計算を起動する場合は、その応答がどのブラウザ境界を通る必要があるかも記録します。例えば有田の降下時間・燃料は Python Integration で検証できます。ブラウザで確かめるのは、KML を確定すると固定高度の行に編集入力が出ず、保存後にも選択した降下率が復元されることです。

### 計算に関係する既存ケースの担当表

| ケース・操作 | ブラウザで検出する故障 | 計算結果の準備・下位テスト |
| --- | --- | --- |
| NAV LOG の横スクロール | 狭幅で表を横に動かせず、画面外の列を読めない | 390 px の Chromium で計算済みの Saved を開く |
| Local MAPでChromiumの時計を制御し、ズーム中に新規とアカウント切替を繰り返す（#328） | 古い地図の処理による例外と、次の地図でズームできなくなる故障 | 実計算なし。既存アカウント切替の下位テストではLeafletとReactの地図破棄時に動くタイマーの順序を確認できない |
| #243 背景地図の切替、#418 NAV LOG のツールバーと固定列 | 背景切替で計算が走る、横スクロールで列や操作部に届かなくなる | 計算済みの固定データを使用。地図は切替前後の表示値と Worker の計算回数を比較し、配置は 390・1100・1440 px で確認する |
| #350 有田、#418 VOR 列、#312 地図レイヤー、保存済み MSM Advisory | 固定高度を編集できてしまう、列を追加すると基準局選択が戻る、表示切替が保存内容を変える、警告が画面から消える | 経路確定または固定した Saved。降下は `test_issue_235_return_policy.py`、実データの帰路案内は `test_rjfm_inbound_web.py` |
| #503 特別管制区（既存の `#312 #502 airspace pane` と `PCA overlay uses GSI altitude limits`） | 経路選択前にPCAが描画されない、OFFにしても図形が残る、再編集・再読み込みで設定が戻る、宮崎のツールチップで配信高度と運用判定値を取り違える | 那覇の区域名・面・下限SFC・上限10000FTは `test:application` の `gsi-airspace-unit.spec.ts` で同梱データを直接検査する。那覇固有のホバー操作は受入時に確認し、独立した必須E2Eには含めない |
| TCA #504 | 既存 #312/#502（PC・iPad相当）でTCA独立切替・再読込・保存計算維持・全画面・他空域および地図非干渉・出典・標準2.8px／衛星3.25px太実線のみを検証 | 単体で14区域170線の座標固定・端点・重複・除外・分界と別保有13区域81区画の根拠を検証 |
| #314・#485・#526 SEA | 画面切替後に古い地形応答が新しい進捗を消す、巡航外の CP に SEA が表示される、保存失敗の通知が再取得後も残る | 計算済みの区間と固定した地形応答。行割当・地形評価は `test:application`。プロジェクト切替前後の地形要求を個別に保留・解放。2026-12-15 の利用者決定により、Local で発生しない旧 HTTP の SEA 応答順序の再現は廃止 |
| #621 個別再取得（Chromium 同期コンポーネント） | 対象を押して失敗すると警告が消える、または成功時に別の行まで消える | 2件のうち安全な行だけで再取得し、失敗後の再操作と残る行を実 DOM で確認。既存の永続化テストでは、別件の警告を表示したまま正常な Project を開き、デスクトップで「NAV LOGを作る」ボタン全体が初期表示範囲に収まることを確認。版の照合・保護条件・競合は同期ユニットテストで確認 |
| #782 認証 E2E（`New orders pending sync` 5件）での同期競合の解消と「新規」 | 「新規」の成否に応じた作業中のプロジェクト ID と表示・下書きが一致しない。別経路の競合を解消すると編集中の経路が切り替わる | 固定の FTD 計算結果を保存し、「新規」で古い画面が破棄されてから一覧を開く。名前の入力が反映された後に競合を通知する。下位テストだけでは実画面と保存先の一致を確認できない |
| #530・#540・#355・#293・#280、認証・同期・移行 | タブの復元で別作業を開く、復旧後に保存内容を失う、別端末が異なる Last Calculation を開く | FTD/MSM の固定結果を使用。保存・再読込、IndexedDB、SDK 転送は実際に操作。旧版固有のレコードは旧形式の fixture を使用 |
| #774 保存済み Project 一覧（`@local-main`）で往復・同一空港・同名を含む5件を表示し、幅320pxでタブ・見出し・行・削除ボタンの寸法を確認する。初期表示が「名称」降順で全組展開されることを確認し、1組を閉じて6通りの順序を ID で確認し、名称に添える日付が「更新日時」のときだけ更新日時に切り替わることを確かめる | 更新日時の降順で最新が先頭にならない、日時順で別の組の行が混ざらない・隠れる、名称順で開閉状態が戻らない、読込・削除の対象やフォーカスがずれる | 旧版を含む合成データを IndexedDB に用意する。Legacy で空港と計画日の欠測、`sync-unit.spec.ts` で同期した明示保存と自動保存の出発・到着空港と計画日の出所を確認する |
| `moves autosave to last edited tab and allows manual save`（`@local-main`）で、B が自動保存されたあとに A を再読み込みし、A の燃料を変更して両タブを個別に保存する | A を再読み込みしただけで B の自動保存が上書きされる、個別保存で B の再編集中の地点が消える、A の計算結果が別の経路に結びつく | `persistence-unit.spec.ts` で自動保存の置き換え失敗時のロールバックを検証。ブラウザでは FTD の計算結果が Worker から A の NAV LOG に反映され、復元と個別保存を経ても A に対応することを確認 |
| #719 自動保存が別タブに移った後の再編集（`persistence.spec.ts` の `@local-manual`） | 燃料を90から78に変更し、保存中に空欄にすると90に戻る。端末保存の直後に中断しても、再読み込みで90に戻る | Worker への `updateProject` を保留し、画面の空欄と確定値78を別々に確認。`adoptSavedProject` を保留して画面反映前の中断を再現。`sync-unit.spec.ts` では未ログイン時と同期時の復元・再試行、旧経路の削除と新経路の一括送信を検証 |
| #534、FTD Golden、配布候補の受入 | ブラウザの入力が同梱 Worker に届かない、進捗・エラーが UI に戻らない、オフライン計算で API に依存する、生成結果を保存できない | 配布版で実計算。数値の期待値は Python 側の Golden・Integration と共有 |
| #651 経路線（既存の #176 KML 取込） | 長い区間の測地線が作成・確定・再編集でずれる、経由点の削除やキャンセルで古い線が残る | 同じ表示範囲で、既知の WGS84 中点が実際に線上にあるかを確認する。短区間と日付変更線の分割は `map-route-unit.spec.ts` |
| MAP 作成・#523、再計算、Run 更新、予報フォールバック、TAF | MAP で確定した経路と CP が出力 KML から欠落する、更新後も古い結果を保存する、キャッシュ消去後に端末内 Worker が予報を選択できない | 入力変更から実際の結果の反映・保存までを確認。CP の燃料・ETE は `test_calculation_checkpoints.py`。保存済み Run の初期状態には固定結果を使用 |
| #55 NAV LOGのWX断面図 | 不足DEM10Bタイルの未取得や過剰取得・タイマー定期再取得の発生、横断欠測の誤補間、凡例内のSEA区間DEM最高標高や欠測・未確定・`*`表記の不一致、旧結果への現行SEA根拠混入、PNGへの一覧混入や旧結果判別漏れ、FTDでの予報湿域取得 | WX・地形・platformの単体テストとChromium画面検証で、既存キャッシュ優先と不足タイル限定取得、再読込・経路変更時の再評価、横断欠測の空欄表示、現行結果と旧結果それぞれの画面凡例照合とPNG短文凡例出力、FTD・MSM・再計算失敗時の挙動を確認 |
| #375 shows Planning ground during SEA evaluation | SEA評価中に受領済みの経路直下地形がPlanningのWX断面へ順次描画されない表示退行 | 新千歳→女満別で後続DEM応答を保留し、NAV LOGに地形が表示された時点でPlanningのWX断面にも受領済み区間の直下地形が描画されることを検証。評価進行中の描画時期は下位試験では検証できない |
| #375 restores Planning and NAV LOG WX independently after ETD edit and reload | 後発のPlanning照会がNAV LOG側の照会をキャンセルし、NAV LOGの風・湿域が消える | 新千歳→女満別の固定MSMの風・地域別湿域を実Workerで読み込んで計算し、ETD再編集・再読込後の時刻別表示とLast Calculation維持を検証。取得とキャッシュは `local-weather-unit.spec.ts`、ReactとWorker間の同時照会は実ブラウザで確認 |
| #376 WX updates live Planning inputs, uses FTD and returns to preview when inputs change | 高度・ETD の編集後も計算済みの高度線が残る。390 px で地図・断面・入力欄の順序が崩れる、または 1100／1440 px で断面が操作欄と重なる | Chromium の画面から FTD を計算し、Worker の応答から描画した高度線・凡例を確認する。時刻と風の補間は `wx-route-profile-unit.spec.ts` |
| #376 WX FORECAST samples real MSM at multiple heights before altitude or NAV LOG | 高度未入力で予報風を読めない、または計算後に NAV LOG が選んだ Run や通過時刻が断面に反映されない。計算後、読み上げ用の表が参照できない、または 1440／390 px 幅で表がページ末尾のスクロール範囲を広げる（#626） | 固定 MSM 配信を Chromium で読み、Worker への要求と画面の風・時刻を照合する。経路途中の標高タイルを欠落させ、通常の断面で地形が途切れることも確認する。高度別の抽出は `test_wx_profile.py` |
| #376 WX cancels obsolete fetches and does not block FORECAST NAV LOG | ETD を変更しても次の WX 取得が始まらない、または取得待ちで NAV LOG 計算が止まる | Chromium で旧カタログ要求を保留し、新しい取得と NAV LOG の表示を確認する。予報の選択・応答は `test_wx_profile.py` |
| #376 WX cross-section handles partial regional moisture failure, refetch, and FTD | 地域40の湿域NPZ取得失敗時に地域39の塗りまで消える、再取得後も回復しない、FTDへ切替後も湿域が残る | Chromiumで新千歳→女満別を計算し、実Workerで部分失敗からの再取得とFTD切替を検証（下位は `local-weather-unit.spec.ts` と `test_wx_moisture.py`） |

2026-12-15 に `test.yml` の `main` で必須のブラウザ・同期関連スイートを同一の `--grep` / `--project` 条件で `--list` 集計し、棚卸しを実施しました（端末別の展開を含む収集数）。`sync` の 2 プロジェクトを 1 スイートとして数える対象の 15 スイートは 265 件から 263 件となり、`Local` が 95→94 件、`notification` が 20→19 件に変わりました。残りの内訳は `auth` 12、`unreleased` 12、`sync-component` 9、`storage-upgrade` 42、`firestore` 7、`migration` 12、`terrain` 12、`taf` 1、`static` 2、`dev-shared` 6、`sync` 12、`clipboard` 20、`browser-acceptance` 3 です。ブラウザを起動しない `test:application` は別枠で、305 件から 309 件になりました。

[旧サーバーへの予備計算切替の撤去（#627）](https://github.com/Yuto-24/NavMate/pull/627)で外れた `forecast-backup` は今回の集計に含めていません。あわせて任意の `focused-ux`、`navlog-scroll`、SEA・地図詳細、NOTAM、`no-legacy`、旧版の各スイートも別途調査しました。

[main CI の失敗](https://github.com/Yuto-24/NavMate/actions/runs/49352788750)を受けて、次のように検証を分けました。

| 境界 | 主な責務・検証対象 |
| --- | --- |
| アプリケーション層（`test:application`） | SEA 書き込みと計算の直列化、直近の計算結果の保持、進捗の受け渡し、#418 の VOR 空港列選択、お知らせの既読移行判定 |
| 実 Worker・キャッシュ | MSM のカタログ、気象データ、計算応答を順に保留・解放。入力の自動保存が済むと `updateProject` を省略できるため、保存中の表示は #160 で編集の保存を保留して確認 |
| IndexedDB・復元 | 地形評価済みのデータで別タブの更新後に削除を拒否し、再読み込み後に削除できることを確認。復元時はブラウザの再読み込み判定後に仮想時計を導入し、Worker への再送を監視 |
| 画面操作・ブラウザ API | SEA 再取得時の通知、TAF のタイムアウトと復旧、クリップボード操作、地形画像のデコード |
| 認証・同期・配布版 | SDK・Rules、スキーマ更新、端末間の同期、配布物の起動と保存・復元 |

表示・保存テスト用の `web/e2e/fixtures/calculated-*.json` は採取済みの WorkingCalculation です。FTD は `issue_43_golden.kml`、MSM は `msm-portable` の固定 Run と最新 Run、inbound は帰路案内のある `issue_125_inbound.kml`、visual-cp は `sea-route.kml` の最終進入区間に2点を置いた状態です。テスト時は現在の保存形式・入力 fingerprint に合わせ、復元経路を通して開きます。数値の正しさの判定には元入力と下位テストの期待値を使います。VOR の方位・距離は `vor-unit.spec.ts` で通常表示と丸めを検証します。性能要件を持つテストでは、その要件の制限時間を個別に検証します。

## Issue #458: 現行保証の担当とLegacy専用テストの廃止

[#458 現行テストの責任整理](https://github.com/Yuto-24/NavMate/issues/458)では、
旧通常利用のためだけの検証を廃止し、現行の保証を小さい境界へ移す。
ブラウザの実Worker/Pyodide、保存・reload、同期SDK/Rules、配布候補の検証は担当を維持する。
以下は2026-11-18時点の対応で、件数はパラメーター展開後の収集結果。同期の現在の実行対象は[必須ブラウザテストを追加するとき](#必須ブラウザテストを追加するとき)を参照。

| 保証・対象 | 担当する層とsuite | 実行イベント・維持する境界 |
| --- | --- | --- |
| 数値golden、inbound、KML、Shared facade / Issue #94保存 | Python Unit / Integration、`pytest` | 対象PR・main。実solver、期待値、atomicity、owner隔離を保持。`_LocalFacade`が旧名のfacadeを継承するため、`web`という名前だけでは削除しない |
| Connected KMLの6件 | `test_local_connected_lines.py`のLocal Integration | 対象PR・main。旧`test_web_connected_lines.py`から候補・座標・数値assertionを移し、HTTP session / pollingを外す |
| Localの入力エラー、内部失敗とlast-good / draft | `test_local_calculation.py` | 対象PR・main。Legacy HTTPとの一致比較を、明示的なLocalのcode・message・validation形状・安全性・保存値の検証に変更 |
| TGL、MC丸め、燃料/時間合計、GSI tile構造 | `test:application` | 対象PR・main。forms / display-rounding / fuel-plan-displayと、`web.spec.ts`から抽出したGSI 3件を実行。ブラウザ・サーバー不要 |
| 認証初期化待ち・reload・別account拒否、同期dialogのrefresh失敗・draft guard | `test:sync-component`、24実行 | 対象PR・mainのLocal auth runner。既存HTML harnessと実DOM/dialogを使い、Chromium・iPad WebKit・iPhone WebKitを保持。Firestore / Pythonは不要 |
| 代表的な同期、競合、削除、アカウント切替 | `test:sync`、30実行 | 対象PR・mainの既存6 runners。実SDK、Firestore emulator、Local保存・計算の結合を保持。移管24件との合計は従来の54実行 |
| Clipboard activation / fallback / pending / 確定後制限 | Clipboard suite、20実行 | main・手動実行。ChromiumとWebKitを保持。Localでも選択していた同一Chromium 4件はClipboard側だけに集約 |
| 通知の期限、独立した失敗保持、retry、focus / scroll | `test:notification`、18件 | main・手動実行のLocal auth runner。390 / 1100 / 1440pxと既存入力を保持。account / sync harnessはcomponent、App harnessは実Local Application / Pyodideを使うためLocal assetsが必要 |
| Local FTD / 固定MSM、保存・reload、Worker障害、重要な操作導線 | `test:local`と既存acceptance / focused UX等 | main・手動実行。数値比較、実Worker、IndexedDB、既存ブラウザ・端末profileを保持。Unitの同じ入力と重複扱いにしない |
| manifest不一致の拒否とreload復旧 | `test:static`の既存caseをLocal shard 1でも選択 | main・手動実行ではfixture buildの実Workerと保存値復元。配布時は同じcaseを実候補artifactに対して実行 |
| 気象取得失敗の通知とNAV LOG / Last Calculation保持 | `local-weather.spec.ts` の初回失敗・編集再計算・cold/warm/eviction | main・手動実行では固定catalog / NPZと503を使う。外部MSMを取得せず、実Worker・ブラウザcache・保存結果を検証 |
| migration / rescue、残存FastAPI runtime | Python・migration Browser・runtime suite | 移行・Rulesとruntimeは対象PR・main。移行本人識別、owner隔離、旧データ、起動・非root・Python 3.12を保持。旧画面の停止や救済期間終了を推測しない |
| Static / Local Updaterの配布候補と運用 | 既存tooling / artifact tests、公開前後・Updater検査 | 配布時。fresh rebuild、実feed・設定・Rules、候補Static E2Eを保持。source CI再利用は[#460](https://github.com/Yuto-24/NavMate/issues/460)の担当 |

### 廃止・移管したアサーション

- `application.spec.ts`のLegacyApplication専用8件を廃止。対象は旧HTTP session生成・retry・
  HTTP error正規化・job polling・tab handle・透明なsession更新。丸めoptionsの混在ケースは
  Localの`true/false`送信を残す。Local失敗時のno-fallback、共有UI契約、durable保存のassertionは維持する。
- `startup.spec.ts`の旧API起動retryを廃止。現行の失敗codeと実Worker再起動・復旧は
  `session.spec.ts`の`#355 startup reload replaces a failed Worker`が担当する。
- `test_calculation_jobs.py`の3件、`test_web_app.py`の旧job重複409 / snapshot prune race、
  `test_local_calculation.py`の旧HTTP丸めjobを廃止。
- Connected KMLは4候補の名前・順序・距離`124.66 / 151.42 / 112.03 / 129.01`、
  container / segment / join gap、重複除去後4座標、500点受理・501点拒否、fallback、
  小丸の一意性と座標、名前によらないphysical legsとTTL `97.5`をLocalで保持する。
- Local errorは不正UUID・必須項目・壊れたKML/Base64、内部ValidationErrorと機密値の抑制、
  失敗後のfuel `90 / 75`、last-goodの`status`以外の値を維持する。旧HTTPを期待値の生成元にしない。
- GSI 3件は既存の入力と全assertionをそのまま`gsi-airspace-unit.spec.ts`へ移す。
  Polygon / LineString、2D / 有限3D、欠落・重複・不正metadata等を保持し、共通fixtureを
  `helpers/gsiAirspace.ts`に分離する。旧画面の`beforeEach`から独立させるための分離である。

`test_rjfm_inbound_web.py`は実数値とreference読込失敗を同じruntimeで確認するため維持する。
特に破損referenceをruntimeが捕捉して計算を継続する境界は、Local constructorへの単純置換と同じではない。
数値計算の高コストはHTTP wrapperだけを外しても消えない。

残る`web.spec.ts`、`rjfm-inbound.spec.ts`、`information*.spec.ts`、`clipboard-import.spec.ts`は
現行UIの詳細と旧transportが混在する。固有の表示・入力assertionを消さず、明示的な
`test:legacy`に保持する。通常CIでは元から選択されていない比較用suiteであり、
現行の必須保証は上表のLocal / component / Integrationを担当とする。これらのファイル全体を
旧専用と判断したわけではない。今後の個別移管では旧入力・assertionの対応を再確認する。

CI jobの共通準備やPython分配は[#459 PR/mainの重複・分配改善](https://github.com/Yuto-24/NavMate/issues/459)で扱う。
今回の件数減少やnative実行時間だけからHosted CIの短縮率を主張しない。

### Browser検証の実行入口

`test:e2e`は`test:local`の別名。main の必須 CI と同じ選択にするには `--grep-invert '@sea-detail|@map-detail'` を加える。既定のPlaywright configもLocal向けとし、
Composeの自動起動を廃止する。Local suiteは配信済みbuildを使い、harness suiteは既存Viteを起動する。

```bash
AUTONAVLOG_TEST_FIXTURES=1 npm --prefix web run build:local
python -m http.server 4174 --bind 127.0.0.1 --directory web/dist-local
# 別terminalで実行。reference用Pythonはアプリの依存を導入した3.12を指定する。
AUTONAVLOG_LOCAL_URL=http://127.0.0.1:4174 AUTONAVLOG_REFERENCE_PYTHON=python3 npm --prefix web run test:e2e -- --grep-invert '@sea-detail|@map-detail'
npm --prefix web run test:sync-component
npm --prefix web run test:notification
```

`test:local:full`はLocal configの全ケースを収集する手動の拡張確認。

Local E2E を追加する際は `playwright.local.config.ts` の `testMatch` 対象に含め、Playwright の `test` 第2引数の `tag` に下表のタグのいずれか 1 つを必ず指定する（説明文や Issue 番号の記載は自由）。画面幅や失敗種別などでケースを分ける場合は、その引数値に応じてタグを決定する。

| タグ | 実行対象・用途 |
| --- | --- |
| `@local-main` | `main`・`release/1.x`・`release/2.x` への push・手動 CI で5分割して実行 |
| `@local-smoke` | 上記のうち PR でも実行 |
| `@sea-detail` | 週次・手動 `browser-regression` |
| `@map-detail` | 週次・手動 `browser-regression` |
| `@local-clipboard` | `main`・`release/1.x`・`release/2.x` への push・手動 CI の別枠（Chromium・WebKit） |
| `@local-manual` | Local CI 対象外。Local 全件の手動確認時に実行（`@static-artifact` 併記時は別途 Static 配信検証で実行） |

Static 配信検証には `@static-artifact` を追加する。そのうち Local shard 1 でも実行するケースには `@local-static` も付ける。

`test:local` は `@local-main`・`@local-smoke`・`@sea-detail`・`@map-detail` の合計、`test:local:full` は全件を実行する。タグ割り当ての確認は `node web/scripts/check-account-sync-partition.mjs` で行い、必須化の判断は既存の担当表を参照する。

手動計算のキャンセルは `local-weather.spec.ts` で実 Worker の計算済み応答を保留して検証する。キャンセル後の編集、遅延応答の破棄、再読込後の入力・前回結果、次の再計算までを確認する。

固定 MSM の catalog が 503 を返すと、初回計算と NAV LOG 編集後の再計算で取得失敗を表示する。Local のブラウザ検証は予備 API への通信を拒否し、旧予備計算の出典、編集後の入力、保存済み Project、Last Calculation と再読込後の stale 状態を確認する。
移管前の混在UIを調べる場合だけ、既存の[Worktree手順](development_worktrees.md)で隔離した
Legacy runtimeを用意し、`AUTONAVLOG_WEB_URL=<隔離URL> npm --prefix web run test:legacy`を使う。
`test:legacy`自体はComposeを起動せず、通常PR/mainやStatic公開の成功条件には使わない。

### NOTAMの検証境界

空港取得 Worker 本体または専用テストを変更した PR と main への push では、全 suite の一部として `notam-airport` を実行します。
Miniflare と架空の SWIM 応答を使い、1 空港の取得失敗後も後続の空港を処理すること、同じ Cron 枠で二重取得しないこと、期限切れの保存結果を正常応答として返さないことを検証します。

S2019の取得条件と共有キャッシュは架空応答のPythonテスト、説明ルールとAIXM・本文座標による経路判定、多数のFIR通知、KML構造はアプリケーション単体テストで検証する。隔離試用のブラウザテストは、未確定の経路では取得せず、経路確定後はNAV LOG作成前から通知を表示し、各グループを開閉しても「広域等」が見え、個別の通知を開くと原文が見えること、取得中・成功・失敗を区別すること、計算後は飛行時間を時単位で外側に丸めてさらに前後1時間を加えた取得範囲へ切り替え、明らかな時間外を表示しないことを検証する。地図に未選択のNOTAMが表示されること、選択の強調・一覧との往復・KML出力は同じ試用フローで確認する。スマートフォン幅では「空域表示」の下の通知をページのスクロールで順に開き、地図の下端をドラッグして高さを変えた後も固定された地図と見比べられること、NAV LOG まで進むと地図の固定が外れることを検証する。Static配布物の候補検査（`test:static`）は `release.json` の設定を読み、有効化された空港・FIRの同一オリジンGETだけを架空応答で処理し、未設定の対象やその他の `/api/` 要求は引き続き拒否する。通常のNAV LOG計算やKMLの既存回帰は既存テストに残す。Google Earthの実画面は自動構造検証とは別に確認する。[NOTAMの検証手順](../services/notam-s2019/README.md)

## テストを追加する場所

検証したい仕様を先に決め、その仕様を失敗させられる最も小さい境界を使います。
ディレクトリ名だけで速さを判断しません。数値solverのunit testも高コストです。

- `tests/unit/`: 計算式、丸め、表示投影、入力検証、探索予算、保存adapterのatomicityなど。
  表示テストでは必要なdomain modelを直接構築し、fixture作成だけの
  `CalculationService.calculate()`は使いません。tmp_pathで本物の保存adapterを検証する
  既存テストもこの層にあります。mutableなProjectやsessionを広いfixture scopeで共有しません。
- `tests/integration/`: 計算serviceと性能・気象adapterの接続、RCA/EOC分割、結果の集計、
  facadeと保存・readinessの連携。主要golden、距離・時刻・燃料、既知バグの再発防止は
  実際の計算経路を通します。表示だけの詳細値はunitへ寄せます。
- HTTP integration: status code、cookie、JSON変換、job、owner境界、API経由の復元と
  代表的な計算フローを保証します。同じ入力の正常計算を準備だけのために重複させる場合は、
  同一フローへアサーションを統合できるか確認します。異なる入力条件や失敗経路は残します。
- `tests/contract/`: WeatherProviderとのrequest ID、run固定、単位、型、provenanceの変換境界。
  MSM契約テストはstub clientを使い、実MSMの取得可否を保証するものではありません。
  実データの受入れは[real_msm_acceptance.md](real_msm_acceptance.md)を参照してください。

探索上限などの制御テストでは、下位の距離探索を「実行可能・収束済み」の結果で置換し、
回数上限と失敗時の数値抑制を検証できます。返すべき失敗結果そのものをstubしてはいけません。
風・境界・DME・収束の実数値回帰をそのstubへ置き換えないでください。

Issue番号付きのテストは、名前だけを理由に削除・改名しません。
`test_issue_43_golden.py`は数値回帰、Issue #94の2ファイルは永続化の異なる境界の仕様です。
統合時は旧テストの入力・アサーションの行き先をレビューで確認します。

## EOCの高度連続性とsnap時間差（Issue #470）

EOCの不整合を調べるときは、前段の高度変更が未完了なのか、snapだけによる時間差なのかを
分けます。仕様は[計算規則](calculation_rules.md#descent--eoc)を正本とします。

- 前Legの計画高度だけでなく、RCA以後の実効CRUISEのGS・時間で到達高度を追跡します。
  DESCENTのGSで前段の高度変更時間を判定すると、手入力TASやphase別の風で誤判定します。
  `test_calculation.py`の`issue_470`ケースは67.3秒対120秒、到達時間の境界、複数Leg、保存後の
  共通プロファイルを検証します。#73の現在Leg優先は、高度変更が完了するケースで維持します。
- 既存Goldenの7,500→2,800 ftにも同じ問題があり、#470ではEOCが玉名より手前へ移ります。
  `test_issue_43_golden.py`は移動後のZone順・CP正横・CAS・表示集計を検証します。
- 0.4 NMの前方snapにより504秒の計画が492秒になるケースはNAV LOGの成功を維持します。
  `test_eoc_integration_snap_threshold_preserves_profile_metadata`と`test_vertical_profile.py`で、
  保存されたsnap位置と時間差の一致、30秒の境界、描画の減速60秒、旧結果の無補正を検証します。
  この描画上の許容値は運用上の近似で、実際の旋回軌跡や機体性能を検証したものではありません。

## DESCENT時間とGoogle Earth受入（Issue #173）

DESCENT区間合計と保存済み垂直降下・減速時間の不整合は、過不足の両方向を検証します。
`test_vertical_profile.py`では減速0秒／60秒、区間分割、浮動小数点誤差とsnap例外を、
`test_local_calculation.py`では不整合な保存結果を復元してもNAV LOGを変更せず、
明示的な再計算まで共通プロファイルを出力しないことを確認します。
RJFM帰路は距離÷GSではなく保存運用時間を使うため、一般EOCと同じ時計で再計算してはいけません。
既存の`test_issue_235_return_policy.py`で360秒／180秒・減速0秒・実経路・保存復元を確認します。

[Google Earth受入資料](evidence/issue-173/README.md)に生成条件、元データ、期待値と未確認事項を記録します。
構造・数値の自動検証はGoogle Earthの実表示受入を代替しません。
CP正横±3 NMの保存snapshot・実KML比較と試用手順は
[Issue #520の受入資料](evidence/issue-520/README.md)を参照してください。

## 同じ条件で比較する

Dockerのtest stageがサポートするCI検査環境です（[README](../README.md)）。
開発用Python環境で計測する場合も、前後でPython、依存関係、coverageオプション、
実行順とCPU負荷を揃えます。並列の重い検査は避けてください。

```bash
pytest --cov=autonavlog --cov-report=term --cov-report=json:/tmp/coverage.json \
  --durations=30 --junitxml=/tmp/pytest.xml
```

変更前後のJSON/XMLは別名で保持します。総時間だけでなく遅いテスト、
モジュール別時間、失敗・skip、実行されたsource行の差を比較します。
coverageの丸め表示だけでは低下を見落とすため、covered_linesとmissing_linesも確認します。
件数の減少やunitへの移動だけを成果としません。

GitHub Actionsのpytest jobにはDocker build、ruff、mypy、pytest、データ・schema検証、
package buildが含まれます。job全体、`docker run` step、pytest自身のログ時間を区別し、
異なるマシンのローカル時間と直接比較しません。hosted CIは実際の完了状態を記録します。

## Issue #142 の棚卸し（2026-09-09・歴史的記録）

基準はmain `a32a649`。WSL Ubuntu / Python 3.12.3 / pytest 8.4.2 /
pytest-cov 6.3.0、coverage付きの逐次実行で754件が331.44秒で成功しました。
unit 578件、integration 173件、contract 3件です。

上位のcall時間は次の通りです。

- inbound solverの非grid最適解とcoarse scan比較: 77.06秒。
- 同solverの予報風: 56.60秒。
- 同solverの方位上限290度・下限250度: 52.09秒・49.10秒。
- 本番参照を使うinbound HTTP数値回帰: 37.78秒。
- 方位探索予算をcoarse gridで使い切るケース: 10.32秒。

最初の5件（約272.63秒）は数値回帰として維持します。
`tests/unit/test_rjfm_inbound_guidance.py`全体が約259.44秒を占め、
通常の計算integrationを機械的に削る方針は取りません。

優先調査箇所の判断:

- `test_calculation.py`: 58件・計1.49秒。集計2件はフル計算で作ったSectionResultの
  距離・時間を上書きしていました。`unit/test_navlog_display.py`へ移し、
  型付きの最小入力を直接作ります。RCA/EOC、manual override、気象反復、goldenは維持します。
- `test_web_app.py`: 26件・計8.59秒。FTD正常計算とlast-good復元が同じ入力で重複。
  `test_ftd_calculation_and_last_good_restore_without_cookie_or_server_session`へ
  全アサーションを統合し、1回の実計算でprovider選択、JSON、cookieなし・再起動復元を確認します。
  owner分離、job競合、入力validation、失敗時draft保持などは別のAPI契約として残します。
- Issue #94: 保存adapterの27件は計0.61秒、facadeの18件は計3.93秒。
  Latest置換、破損marker、書込失敗は見かけ上重なりますが、adapterはファイル・atomicity、
  facadeはsession commit・owner・readinessとの連携を保証します。
  HTTP復元もcookieやアプリ再構築を通す代表ケースとして残します。
- `test_release_ci.py`: 25件・計0.02秒。`test_release_preparation.py`: 28件・計0.18秒。
  前者はdiff分類・fragment要否、後者は実ファイル書換え・check無変更・rollbackを保証し、
  同じ仕様の重複としては扱いません。
- 方位探索予算テスト: 数値距離探索を分離し、9回のcoarse評価で停止すること、
  実行可能な候補があっても未収束なら数値を返さないことを直接検証します。
  実距離探索・幾何・予報風と本番参照の回帰は残します。

上記モジュールの合計はJUnitのsetup/call/teardown時間、上位一覧はpytestのcall時間です。
テスト・文書だけの整理のため、Release: not-required契約に従い、VERSION更新はありません。

変更前のhosted CIは[mainのrun 34330643488](https://github.com/Yuto-24/AutoNavLog/actions/runs/34330643488)。
pytest自身は754件・594.46秒、docker run stepは616秒、pytest jobは674秒でした。

変更後は753件・321.46秒で成功し、単発の同条件比較では9.98秒（3.01%）短縮しました。
探索予算テストは10.324秒→0.011秒、集計2件は合計0.039秒→0.002秒、
統合したFTD HTTPフローは合計0.899秒→0.399秒でした（JUnit時間）。
件数差の1件はHTTP統合によるもので、元のアサーションは維持しています。
複数回の統計的ベンチマークではなく、他の数値探索時間には実行ごとの揺れがあります。

coverageは前後とも10,144 / 11,334行（89.5006%、表示90%）、missing 1,190行。
全sourceファイルのexecuted_lines集合を比較し、失われた行・追加行とも0でした。
branch coverageや実データの正しさまでこの数値だけで証明するものではないため、
主要golden・数値回帰も削除せず全suiteで実行しています。

## Issue #154: inbound solver の関数 profile（2026-09-11・歴史的記録）

基準はmain `aab2dab`（#142 / #151と#152のRelease契約移行を含む）。
Python 3.12.3 / pytest 8.4.2 / pytest-cov 6.3.0 / coverage 7.15.4 /
GeographicLib 2.1、同じWSL host・依存関係で逐次実行しました。
重い検査を並行実行せず、coverage付き全suiteの時間と、coverageなしの段階タイマーを
分離しています。関数時間は計測オーバーヘッドを含み、性能比較の秒数とは別です。

### 支配的な処理

対象5件の段階タイマーによる累積時間（秒、変更前→変更後）。親子関数の時間は重複するため加算しません。

- 非grid解とcoarse scan: solver 25.477 → 18.410、route metrics 23.140 → 16.052、
  区間距離15.334 → 8.183、clearance 4.960 → 4.993、
  sampling 1.875 → 1.896、DME再構築1.846 → 1.874、
  風補正0.060 → 0.060。方位66件・距離2,574件。
- 予報風: solver 18.727 → 13.494、route metrics 17.041 → 11.770、
  区間距離11.229 → 5.972、clearance 3.689 → 3.649、
  sampling 1.391 → 1.408、DME再構築1.340 → 1.373、
  風補正0.063 → 0.064。方位54件・距離1,937件。
- 下限250度: solver 16.212 → 11.635、route metrics 14.731 → 10.143、
  区間距離9.737 → 5.165、clearance 3.160 → 3.148、
  sampling 1.196 → 1.201、DME再構築1.177 → 1.196、
  風補正0.039 → 0.038。方位42件・距離1,649件。
- 上限290度: solver 17.249 → 12.353、route metrics 15.667 → 10.775、
  区間距離10.370 → 5.482、clearance 3.363 → 3.350、
  sampling 1.268 → 1.279、DME再構築1.266 → 1.266、
  風補正0.041 → 0.041。方位45件・距離1,762件。
- 本番参照HTTP: solver 10.080 → 9.102、route metrics 7.983 → 6.997、
  区間距離2.316 → 1.447、clearance 2.116 → 2.043、
  sampling 2.466 → 2.415、DME再構築1.736 → 1.744、
  風補正0.053 → 0.052。方位39件・距離1,889件。

非gridケースは本探索1回（方位57件・距離2,239件）と独立したcoarse比較9回です。
変更前の本探索22.096秒、coarse比較計3.381秒。HTTPは自動1,500 ft計画のNO_SOLUTION
（1.024→1.002秒）と手動2,500 ft計画のAVAILABLE（9.056→8.100秒）の2 solveです。
HTTP call全体は10.569→9.601秒、solver以外のAPI・計画更新・polling等は約0.49→0.50秒。
HTTPテストの削除やstub化で解消する問題ではなく、両計画の実計算とstatus/JSON/数値を残します。
samplingの段階タイマーは候補経路の生成が対象で、request入口の直接route検査はsolver総時間に含みます。

全15 solveで、入力・全出力field・各段階の呼出し回数・評価したbearing/distanceの順序hashが
前後完全一致しました。各段階の累積時間がその呼出しのsolver時間以下であることも確認済みです。
段階計測はcoverageなしで5件が88.40→65.65秒。coverage付き全suiteとは別の実測です。

主因は、方位→距離→raw/rounded経路→最大0.5 NM区間という反復により、
`_route_distances`が膨大な回数の`geodesic_leg`を呼ぶことです。初期の合成ケースcProfileでは
非grid本探索だけで約38万回の`geodesic_leg`を実行していました。
距離だけを使うのに、毎回WGS84 inverseの後でLineを構築し、Positionで中点も算出して破棄します。
段階タイマーでは合成4件の区間距離再計算はsolver時間の約60%、変更後は約44%です。

### 変更判断と維持する保証

`_route_distances`だけを既存の距離・初期方位用WGS84 inverse関数へ変更します。
同じinverseの`s12 / 1852`を使い、中点のLine/Positionと不要な結果object構築だけを省きます。
中点が必要な通常の`geodesic_leg`やroute samplingは変更しません。

- 方位の5度coarse grid、直接方位候補・近傍細分化、最大64評価、0.001度収束、
  距離17 seed・最大96評価・0.001 NM収束、DME丸め、最大240 NMを維持。
  予算を使い切ったときのCONVERGENCE_FAILUREと数値抑制も維持します。
- samplingを粗くせず、各chordのinverse・0.5 NM制約・240 NM制約・local domain検証・
  numeric guard・境界接触/交差/clearanceを維持。
  sampling距離を理論上の等分値で代用せず、実際の座標間距離を検証し続けます。
- bearing/distanceの同一候補は既に探索内dictで再評価を避けています。
  coarse比較の独立9 solveは非grid最適解に対するoracleなので残します。
  解の検出を弱める探索予算削減や早期打切りは採用しません。
- immutableなpolygon準備は再利用候補ですが、合成ケースでは0.05〜0.09秒、
  HTTPでも約0.25秒で支配的ではありません。今回はcacheを追加しません。
  同じ丸めDMEでもraw距離によって二分探索のbracketが変わり、最終座標は必ずしも同一では
  ありません。DME値だけをkeyにした丸め結果cacheは同値性を保証できません。
  requestを跨ぐcacheも風・高度・boundary/revisionの取り違えやメモリ保持を増やすため不要です。

### 再現する方法

同じcheckoutでpackage metadataも整合させてください（例: `uv pip install --python .venv/bin/python --no-deps -e .`）。
今回の初回試行は古い1.7.0 metadataによるversion testだけが失敗し、数値回帰は成功しました。
その試行を正式な成功baselineとせず、metadataを現行ソースに合わせて取り直しています。

全suiteは上記「同じ条件で比較する」のcoverage/JUnitコマンドをbefore/afterの別名で実行します。
profilingは別プロセスで次のように実行します。outputは新しいdirectoryを指定します。
比較する両revisionで同じ計測スクリプトを使用してください。今回の再計測では、変更前の
幾何module全文を`git show aab2dab:src/autonavlog/application/rjfm_inbound_geometry.py`で読み、
一時プロセス内でmodule namespaceへロードしてから同じスクリプトを実行しました。
他のsolver/test/依存は同一で、worktreeのソースは書き戻していません。

```bash
.venv/bin/python scripts/profile_rjfm_inbound.py --output /tmp/inbound-profile-before
```

`solutions.json`でtest/request/resultとsolver時間、段階ごとのcalls/seconds、
評価したbearing/distance列のSHA-256を確認できます。`test-times.json`はpytest call全体です。
元の関数を実行するwrapperのタイマー・カウンターをthread-localに保持し、HTTP workerでも
外側solverと各段階を同じthreadで計測します。各段階は親子で重複するため加算しません。
計測器の多重設定・solverの再入はエラーにし、終了後にinstrumentationを解除します。
前後でtest/request/result・各段階の呼出し回数・evaluation_traceを完全一致で比較します。
計測時間そのものをテストの合否条件にはしません。

初回のcProfileは合成4件のボトルネック発見に役立ちましたが、HTTP workerのprofileに
非再帰solverが再入扱いになる異常があり、独立レビューで指摘されました。
そのHTTP関数内訳を採用せず、最終的な5件の比較は上記タイマーで取り直しています。

### coverage付き全suiteの比較

成功baselineは731件・316.24秒、変更後は736件・261.00秒で、55.24秒（17.47%）短縮。
単発の同一host比較であり、安定した短縮率の保証ではありません。
対象5件のJUnit時間（setup/call/teardownの合計）は次のとおりです。

- 非grid解とcoarse比較: 76.100 → 61.009秒。
- 予報風: 56.208 → 44.385秒。
- 下限250度: 48.315 → 38.172秒。
- 上限290度: 51.758 → 40.808秒。
- 本番参照HTTP: 37.983 → 35.413秒。

coverageは前後とも10,144 / 11,334行（89.5006%）、missing 1,190行。
幾何moduleも235 / 248行・missing 13行で同一です。変更による行番号移動を対応付けて
全sourceのexecuted_linesを比較し、変更していない行のcoverage欠落は0でした。
新しい距離取得呼出しも実行されています。branch coverageや実データの正しさそのものを
この比率だけで証明するものではありません。
既存golden・数値回帰・toleranceは維持し、追加5件はゼロ長・半NM・RJFM周辺・緯度上限/下限で
旧WGS84距離との完全一致と中点計算がないことを確認します。

### 同PRでのRouteNodeRole整理

通常のルート作成・OMARU追加は`ROUTE_POINT`を使い、`TURN_POINT`を生成する本番経路はありませんでした。
削除前にこの環境の保存領域を読み取り確認し、稼働volumeのJSON 490件、他の保存volume 4つの
JSON計133件、ローカル保存フォルダのJSON 149件で、role/point_roleに該当する実例は0件でした。
他環境や外部に持ち出したデータまで調査したという意味ではありません。
この結果と削除方針に基づきenum/schema/設計書から除去し、互換変換やmigrationは追加しません。
専用のroleテストはなく、参照していたgolden・EOC・性能補間・参照データ保存テストは別仕様の
保証なので、入力roleだけを`ROUTE_POINT`へ置き換え、数値assertを維持します。
上記の性能比較はこの整理より前の測定であり、enum削除による高速化を主張するものではありません。

## Destination TAF Proxy (#145)

`npm --prefix services/taf-proxy ci`後に`npm --prefix services/taf-proxy test`と
`npm --prefix services/taf-proxy run check`を実行する。Node unitに加え、公式workerdで
module export、CORS、cache、native rate binding、redirect拒否を検証する。
Miniflareの`dispatchFetch()`応答は到着直後に本文を一度だけ読み、status / headers / 読み取った本文を
検証用の値として返す。未読Responseを`Promise.all`で集めてから順に読むと、Miniflareが共有する
Undici側の元ResponseのGCでstreamがcancelされ、最初のJSON読取でも`Body is unusable`になり得る。
CIでは`MINIFLARE_ASSERT_BODIES_CONSUMED=true`で即時読取を検査する。並列100件の応答内容と
上流呼出回数の検証を減らしたり、例外を無視したりして回避しない。
`npm --prefix web run test:application`はBrowser network adapterのquota / timeout / size検査も含む。
Python `tests/integration/test_local_calculation.py`はTAFの成否による航法値不変を確認する。

Static Browser回帰は`AUTONAVLOG_TEST_FIXTURES=1 VITE_TAF_PROXY_URL=https://taf.example/taf npm --prefix web run build:local`で
buildし、静的配信後に`npm --prefix web run test:taf`を実行する（必要なら`AUTONAVLOG_LOCAL_URL`）。
このsuiteはProxy通信をfixtureへ置換し、成功→quota→timeout→停止→reload→復旧と
IndexedDB Project / Last Calculation保持を確認する。通常の`test:local`はTAF未設定buildで実行する。
実upstream smoke、Free tier見積りと本番release gateは[TAF Proxy運用](taf_proxy.md)を参照する。

## Browser CI runners

`local-browser-tests`と`account-sync-tests`は`ubuntu-24.04`を明示し、`ubuntu-latest`のOS移行で
Playwrightの依存導入が急に変わらないようにする。`local-browser-tests`の25分上限、認証・Local保存・
計算・NAV LOG・ブラウザ受入・TAFの検証と、`account-sync-tests`の20分上限、Firestore Rules・同期・
移行の検証は維持する。両jobはブラウザ入り公式コンテナを使用し、runnerごとのbrowser/OS追加導入は行わない。
キャンセル時はcheck annotationと失敗stepを確認する。imageや依存の取得でtimeoutした場合、
後続のテストは未実行であり、テスト失敗やconcurrencyによる中止とは区別する。

過去の CI では、[#2043](https://github.com/Yuto-24/NavMate/actions/runs/49004999723/job/150730547850) で端末移行テストの WebKit 実行時に外部 CDN の名前解決が失敗し、#2081 の初回実行では `pydantic_core` の取得に 27 秒かかりました。
現在は `AUTONAVLOG_TEST_FIXTURES=1` を付けて `prepare:local` を実行すると、npm に固定した Pyodide 本体、ロック済みの依存、SHA-256 照合済みの wheel（`defusedxml` と `geographiclib` を含む）が `public-local/test-pyodide` に用意されます。
この仕組みは通常ビルドと Static ビルドでは無効であり、テストブラウザ起動時の CDN 依存を準備段階へ移しています。
準備段階にはネットワークが必要なため、依存を更新した際は `web/scripts/prepare-test-pyodide.mjs` と `web/src/local.worker.ts` の整合に加え、外部通信を遮断した状態での起動も確認します。

また、[#2108](https://github.com/Yuto-24/NavMate/actions/runs/49851555817/job/153612081235) で観測された Ubuntu ミラーの不整合を受け、現在のテスト用 Java は `test.yml` に固定した Temurin JRE 21 のアーカイブを検証してから展開しています。
更新時は URL と SHA-256 を併せて更新します。
なお、#2090 で発生したイメージ取得遅延（16 分 55 秒）はこれらとは別の事象です。

WebKit での旧端末初期準備については、[#2045](https://github.com/Yuto-24/NavMate/actions/runs/49043247104/job/150854476805)、#1824、#1632 で旧端末の初回送信後に 2 回目の書き込みが失敗しました。
現在は初期書き込みで実 SDK の commit と acknowledge、および送信待ちが空になることを検証し、同じ版を再取得する不要な Listen を分離しています。
WebKit 内部エラーの根本原因は未確定のため、再発時は trace で IndexedDB の操作モードや例外名と通信状況を照合します。

### Browser worker count

現行の分割と保証は[Independent CI shards](#independent-ci-shards)を参照する。
フル回帰の Local と通知は 2 ワーカーで実行し、ファイル内のテストケースも並行実行を許可する。
`NAV LOG scroll`、`browser acceptance`、`focused UX`、`clipboard` は 2 ワーカーで実行しつつ、各ファイル内の実行順序を維持する。
`NAV LOG scroll` と `focused UX` は週次の `browser-regression` で実行し、`acceptance` はTAF確認へ進む。
Auth は 3 ランナー、Chromium 同期は 5 ランナーで1ワーカーずつ動かし、`--fully-parallel` でケース単位に分割する。
WebKit 同期の代表ケースは 1 件で、ワーカーの上限は 2。`contracts` の `storage-upgrade` はファイル内の順序を保って 2 ワーカーで実行する。
WebKit の `schema4-transition.spec.ts`、`Firestore Rules`、移行は各 1 ワーカーで実行する。
共有開発環境テストではサーバー起動前にリリースノートを生成する。

同期と移行には、経路全体と巡航部分の地形評価済み記録を持つ固定の計算結果を使います。保存・競合解決・別端末からの読込は実際の SDK とストレージを通します。
[PR #493のCI](https://github.com/Yuto-24/NavMate/actions/runs/45040943412/job/137265089639)では、保存後のSEA更新と別端末の読込が重なり、同期の競合保護によって読込が拒否された。
2026-11-24、[PR #517のiPhone同期CI](https://github.com/Yuto-24/NavMate/actions/runs/45228943720/job/137883294565)でも、
意図したFUEL編集の競合を解消した直後に別の競合が開き、削除ボタンが隠れたままタイムアウトしました。
trace内のFirestore書込を比較すると、後続更新の内容差分はDraftの`metadata.sea`追加とtoken・更新時刻でした。
当時は取得ステータスの開始から消滅を待って保存していましたが、全体ステータスはIssue #526で廃止しました。
2026-11-26、[PR #531の同期CI](https://github.com/Yuto-24/NavMate/actions/runs/45670923920/job/139405983099)の
`#465 legacy CUT`では、保存後のSEA更新により別端末の「開く」に未保存変更の確認が出て、Playwrightの既定動作で取り消されました。
FUEL編集で再計算前のSEA評価が始まると、最初の同期完了後にも別の書込みが続くことがあります
（[PR #572のiPhone同期CI](https://github.com/Yuto-24/NavMate/actions/runs/46205365057/job/141223410734)）。
「両方残す」を検証する2つのテストでは、固定データの明示保存と別端末からの読込を終えた後、地形の再評価だけを止めます。
競合保護・削除Undo・アカウント分離の検証は維持します。取得開始そのものの検証は
[SEA先行評価の検証手順](#sea先行評価と差分再利用issue-526)を参照してください。
`web`でLocalと同期のexact-once分配を検査し、各集約checkは全matrix entryの成功を要求する。
失敗・skip・cancelした群を成功扱いにしない。retry、timeout、既存assertionは維持する。
ローカルのPlaywright configの既定値は1 workerのままとする。

旧構成の比較は[同期worker計測](evidence/ci/account-sync-workers-20261101.md)と
[project分割](evidence/ci/account-sync-project-shards-20261101.md)に残す。

ARITA テスト #350 では、以前の[Issue #408のtrace調査](evidence/ci/arita-calculation-wait-20261109.md)における 60 秒待ちを現在は適用していません。
PR #586 以降は、専用降下区間の固定高度と保存後の再読み込みに加え、幅 1440px で記録済み計算結果による RJFM 帰路案内が表示されることを確認しています。

同期テストの初回ログインは、テスト用`authTest`の存在だけでなく、初期画面の
「アカウント」ボタン表示を待つ。この表示は匿名Applicationのworker bootstrap完了後で、
実際の利用者が認証操作を始められる時点に対応する。初期化前のVite再読込とログインが
重なった失敗を[PR #326のCI](https://github.com/Yuto-24/AutoNavLog/actions/runs/41266357658/job/124729915595)で確認した。
認証は1回だけ実行し、認証エラーは伝播させる。初期UI前の再読込と認証失敗を回帰テストで検査し、
ログイン後の期待accountとの一致確認も維持する。任意の時点で起こる再読込を防ぐ保証ではない。
初期化待ちの回帰2件を3ブラウザに追加した時点では計39件だった。上記の時間比較は追加前の33件に限る。
現在のSDK E2Eとbrowser componentの分担は[Issue #458の対応表](#issue-458-現行保証の担当とlegacy専用テストの廃止)を参照する。

2026-10-29、main `3ea6481d9fb02f7893edc3adb89c57d30e7dd40b`の同一Local artifactで、
1 worker、次に2 workersを逐次計測した。WSL / Node 24.19.0 / Python 3.12.3 /
Playwright 1.62.1、`CI=1`、子プロセスとHTTP serverを含め`taskset -c 0-3`で4 logical CPUsに
固定した。重い別検査はこの計測と同時に起動していない。時間は各コマンドの起動から終了までのwall time。

| Suite | Tests | 1 worker | 2 workers |
| --- | ---: | ---: | ---: |
| `test:local`の既存CI選択 | 21 | 216.5 s | 124.4 s |
| `playwright.navlog-scroll.config.ts` | 3 | 23.9 s | 15.7 s |
| `playwright.browser-acceptance.config.ts` | 6 | 95.7 s | 56.0 s |
| 合計 | 30 | 336.1 s | 196.1 s |

両方で同じfile/title/projectの30件がretry 0で成功し、skip、unexpected、flakyは0件。
ソース・依存・ビルド・実行順を固定し、worker数以外にはreport/outputの保存先だけを分けた。
合計140.1秒（41.7%）短縮した1組のローカル観測であり、hosted CI全体の短縮率や
異なるrunnerの性能を保証する値ではない。比較元mainの
[run 40789264289](https://github.com/Yuto-24/AutoNavLog/actions/runs/40789264289)では、
この3群のPlaywright報告時間は約620秒、`local-browser` job全体は1057秒だった。
依存導入・認証・TAFは今回の短縮対象外で、hosted CIの成否と実時間はPRで別途確認する。

再計測時は`AUTONAVLOG_TEST_FIXTURES=1 npm --prefix web run build:local`を一度だけ実行し、
同じ`web/dist-local`を専用HTTP serverで配信する。`AUTONAVLOG_LOCAL_URL`と
`AUTONAVLOG_REFERENCE_PYTHON`を両方のrunで揃え、上記3コマンドにそれぞれ
`--workers=1` / `--workers=2`を渡す（`npm run test:local`では引数の前に`--`を置く）。
`--reporter=line,json`とrun/suite別の`PLAYWRIGHT_JSON_OUTPUT_FILE`、`--output`を指定すると、
実行されたfile/title/project、result/retry、suite時間を機械的に比較できる。
テスト数・結果が一致しない観測を短縮の根拠にしない。

### Browser-job pip cache

`local-browser-tests` と `account-sync-tests` は `actions/cache@v4` で
`PIP_CACHE_DIR` の HTTP 応答・built wheel を保存する。venv / site-packages は保存しない。
コンテナ内では setup-python の pip cache が要求する `lsb_release` がないため、
cache を独立した step で管理する。OS ライブラリの追加導入で回避しない。

key は runner OS / architecture、Playwright image 版、解決した Python 版、
pyproject / vendor wheel / test.yml の hash。cache hit 時も同じ pip install を実行し、
現在の checkout をビルド・導入する。cache miss / eviction は通常取得に戻り、成功 job で保存する。
`local-browser-tests` では一括コンパイルを省く `pip install --no-compile` と `npm ci` を並行実行し、両方の成功を必須とする。
依存は完全には固定していないため、cache は lockfile やオフライン導入の代わりにはならない。

2026-10-29、同じcheckoutと既存installコマンドを使い、WSL / CPython 3.12.3 /
pip 24.0の新規venvで逐次計測した。専用`PIP_CACHE_DIR`でcold 41.71秒、warm 17.21秒、
別の空cacheでの消失再現43.33秒。3環境の52 package（pipを含む）の名前・版が一致した。
最終wheel payload処理開始からアプリwheel build開始までの区間は空cache 10.737秒、
warm 0.257秒。warmでは外部wheelの再取得0件、cache容量は約107 MiBだった。
同一パス・同一アプリ版のfixtureでソースを変更し、古いapp wheelがcacheに存在する状態でも
新しいmarkerが導入された。実checkoutのcold/warmログでもアプリwheelは毎回ビルドされた。

再計測時は新規venvと専用cacheを使い、次の既存コマンドを同じソースで実行する。
`PIP_LOG`をrun別に指定すると取得区間の時刻を確認できる。

```bash
python -m pip install "setuptools>=69" wheel vendor/jma_gpv_weather-0.8.0-py3-none-any.whl ".[test]"
```

cold/warmの`pip list --format=json`、wheel取得ログ、アプリbuildログを照合する。
GitHub側ではsetup-pythonのrestoreとpost saveを含めて測る。上記ローカル値にはActionsの
転送・圧縮コストを含まない。通常時のhosted downloadは約2秒の既存観測もあるため、
この比較からhosted CIの平均短縮や、過去の遅延の再発頻度は主張しない。
採用目的は約100 MBの外部wheel再取得への依存を減らすことである。


### PR の短いE2Eと main の詳細E2E

PRでLocalブラウザ検証が選択された場合は、Chromium 1台で起動、経路確定、NAV LOG計算、
Project保存、再読み込み後の復元までを確認します。認証・同期に関係する変更、または関連を
否定できない変更では、既存の認証・同期検査も必須です。詳細E2EをPR後に移すため、
詳細ケースでしか見つからない不具合は、mainへのマージ後に検知します。
公開用の検証と `ci-required` の必須登録は変更しません。

### Independent CI shards

`main` やリリースブランチへの push と手動実行では、Local 回帰を専用の 11 ジョブに分割する。
各ジョブが同条件の Local ビルドを作成し、`--fully-parallel --workers=2 --shard=N/11` で実行する。
`@sea-detail` と `@map-detail` は従来どおり除外し、新規ケースも自動収集する。
shard 1 のみ terrain と Static の保存注意・manifest 不一致・再読込を実行する。
`clipboard` と `acceptance` はそれぞれ専用ジョブで実行する。`acceptance` の後は TAF 用に再ビルドして TAF を実行する。
フル回帰は 36 ジョブから 45 ジョブに増やし、PR の smoke の範囲は維持する。
認証スイートは対象時に `test:auth` のgrep条件を保ったまま3分割し、同期コンポーネント検証は `shard 1` のみで行う。
`push` と手動実行のときだけ、通知確認（`test:notification`）は専用ランナー、未公開変更の確認（`test:unreleased`）は認証 shard 3 で実行する。
Vite の準備が成功し、実行がキャンセルされていなければ、認証試験が失敗しても未公開情報を検証する。認証の失敗はジョブの結果に残る。
Authと通知はViteで動かすためLocal準備とリリースノート生成だけを行い、他のランナーは各自でビルドする。

[#578 リリース必須CIの分離](https://github.com/Yuto-24/NavMate/issues/578) の初回変更では、`focused-ux` と
`@sea-detail` を [browser-regression](../.github/workflows/browser-regression.yml) に移しました。
毎週月曜 05:41 JST と手動実行で検証し、失敗時は該当ジョブのログと成果物を確認できます。
`@sea-detail` は2画面幅の参考 SEA 取得・再計算、および完全／部分 DEM の再利用・詳細診断です。
巡航区間外の SEA を空欄にする代表ケースと、地形データの専用検証は `test.yml` に残します。
NAV LOG の PNG、計算後のスクロール、固定列と行の配置は、3端末とも同じケースを別枠の `navlog` で実行します。
地図では、遠距離の取込直後と編集時の表示範囲、長押しズーム、写真欠損時の背景切替とズーム限界を `map-detail` へ移します。
VOR Tracking Mode のラベル操作と配置は390 px・1440 pxを `map-detail` で確認します。1100 pxでは計算・保存・復元まで通すため、main の必須Localテストに残します。
クリップボードの実際のユーザー操作権限、失敗後の入力保護、二重操作の防止、経路確定後の上書き防止は必須に残します。
main 系の新アプリ公開では同一 SHA の `test.yml` の main push と最新 attempt の必須成功を照合します。保守リリースは既存の信頼済み push 条件を使います。
`browser-regression` の結果は `ci-required` や source CI の公開判定には含めません。

Chromium 同期を `--fully-parallel --workers=1 --shard=N/5`、WebKit 同期を `@webkit-sync` の 1 ランナーで実行する。
CI の移行・契約検証は既存の `contracts`、`migration-chromium`、`migration-ipad-webkit`、`webkit` の 4 ジョブへ分配して実行する。
`contracts` では同一の Firestore エミュレータ上で Firestore Rules、Project 共有の `pytest`、`storage-upgrade`（Chromium 全件および `schema4-transition.spec.ts` を除く WebKit）を実行し、後続の別エミュレータで Firestore 移行証跡の試験を行う。
`migration-chromium` は Chromium の migration 全件、`migration-ipad-webkit` は `@migration-errors` を除く iPad WebKit の migration を担当する。
テスト用の Legacy HTTP ハーネスを起動するのは `migration-chromium` と `migration-ipad-webkit` の 2 ジョブに限る。
`webkit` では同一の Firestore エミュレータ上で、Playwright の Desktop Safari 設定による同期検証に続けて、iPad WebKit migration の `@migration-errors` 2 件と `storage-upgrade` の WebKit 側 `schema4-transition.spec.ts` 7 件を順次実行する。
ここで実行する `@migration-errors` 2 件は初回状態取得と有効化のエラーを対象とし、各試験が API 応答を制御する。
公開証跡としては、これら 4 ジョブとそれぞれの実行ステップが同一 attempt 内で漏れなく成功していることを必須とする。
移行テストで Pyodide を事前最適化するときは、Local と Legacy の Vite キャッシュを分ける。
[PR #731 の移行テスト](https://github.com/Yuto-24/NavMate/actions/runs/51907658152)では、後から起動した Legacy が Local のキャッシュを置き換え、`pyodide.js` が `504 Outdated Optimize Dep` となり、メニューの表示待ちがタイムアウトした。
ローカルで `scripts/run_account_sync_suite.sh` に `contracts` のみを渡した場合は従来どおり3セットを一括実行する。
`dev-shared` では各テストの前にテスト用エミュレータのFirestoreのみを初期化する。
そのため `@dev-account-switch` と残りのテストを別々のAuth・Firestoreエミュレータへ分け、各1ワーカーで動かす。
`web` ジョブ側でPlaywrightの実際の収集結果を照合して分割前後の不足や重複を拒否しつつ、既存の集約条件を維持する。

shard 配分と重み付けは、`storage-upgrade` と Local 回帰の偏りを平準化するために設定している。
2026-12-29 JST 時点の計測では、[PR #783（認証 E2E 修正）](https://github.com/Yuto-24/NavMate/actions/runs/52339079124) の `storage-upgrade` 42 件が 6.5 分、うち `schema4` 14 件が各ケース開始時刻差から約 165 秒だった。
[main #771（ETD 時刻入力）](https://github.com/Yuto-24/NavMate/actions/runs/52444111392) では Local の `persistence.spec.ts` が 9.1 分だった。
Playwright 1.62.1 の内部変数 `PWTEST_SHARD_WEIGHTS` は件数比を指定するもので、後続処理を含む所要時間を基に Local を `13:13:11:10:6:9:8:10:5:10:10`、認証を `6:3:5`、Chromium 同期を `1:2:3:2:3` としている。
[Chromium 同期を4分割した計測](https://github.com/Yuto-24/NavMate/actions/runs/52720403613)では、端末間の競合とアカウント削除の2件が同じランナーで計約180秒かかった。この2件を別々のランナーに割り当て、各ランナーが専用の Firestore エミュレータを使う。
テストの入替や Playwright のバージョン更新時は `node web/scripts/check-account-sync-partition.mjs` で実収集の重複と漏れを検証し、各 shard の件数と後続処理を含むジョブ全体の所要時間も再確認する。

`pytest` は独立した5つのDockerランナーへ分割し、Python 3.12環境・インストール済みパッケージ・sourceの `public` と生成した `static` を各自で検証する。
`Ruff`、`mypy`、`release`、`data`、`schema`、配布物ビルドの共通検査は `shard 1` のみが担当し、引数なしのローカル実行では全件を検証する。
Docker内はNode 22だが、`release-sources` と `release-build` ではPR契約とNode 24環境での配布物を別途検証する。

GitHub Actions の Python 3.12 Docker による pytest 5分割ジョブのみ `COVERAGE_CORE=sysmon` を指定し、`coverage.py`（[公式設定](https://coverage.readthedocs.io/en/latest/config.html#run-core)）の行計測を軽量化している。
Python 3.12 の `sysmon` は分岐計測に非対応である。
計測方式を変更する際は、同一ケースで `coverage json` の `executed_lines`・`missing_lines`・`excluded_lines` をファイル単位で比較して一致を確認する。

[5分割の初回計測](https://github.com/Yuto-24/NavMate/actions/runs/52717148688)では shard 1 の検査工程171秒のうち pytest が約151秒だった。全ランナーが shard 1 の共通検査分を20秒として同じ配分を計算する。
分割時は実測秒の長いものから割当合計秒が最小のランナーへ順に割り当て、通常はファイル単位で実行順を維持する。
`tests/unit/test_rjfm_inbound_guidance.py` だけは独立ケースを `pytest` のnode IDごとに配分し、未計測の新規ファイルも中央値を用いて全件を対象に含める。
重み付けデータは非分割Docker全件実行のJUnit XMLから `python scripts/pytest_timing_weights.py report.xml > scripts/pytest_file_durations.json` で更新する。

集約時は収集一覧の一致、スキップを含めた全収集ケースの割当が必ず1回であること、5つのカバレッジが揃っていることを必須とし、合成時にパスを補正する。
所要時間はRun作成から `ci-required` 成功までの経過時間と合計ランナー秒を区別する。
初回成功やPRと `push` を分けて比較し、準備時間・待ち時間・分散コストの増加に注意する。
旧ベースラインの計測履歴は [evidence](evidence/ci/independent-shards-20261101.md) に記録している。

### Playwright の準備

Local browser と Account Sync は、`web/package.json` / lockfile と同じ Playwright 版の
公式 `mcr.microsoft.com/playwright:v1.62.1-noble` job container を使用します。
ブラウザと OS ライブラリは同梱済みで、各 job の `playwright install --with-deps` を省きます。
Node、Python、Java、npm / pip の導入と現在の checkout のビルドは引き続き実行します。
版の不一致は source 検証で検出します。更新時には package / lockfile と image を揃えてください。
ローカル向けのブラウザ導入スクリプトはそのまま利用できます。

公式 image の説明は [Playwright Docker](https://playwright.dev/docs/docker) を参照してください。
コンテナ取得と npm / pip / Firebase emulator の外部取得は残ります。コンテナ利用だけから
高速化を断定せず、Hosted Run の Initialize containers、依存導入、テスト本体を分けて比較します。

#### 多数のassertionによるPlaywrightの記録負荷

2026-11-23（JST）、[PR #494のiPad WebKitテスト](https://github.com/Yuto-24/NavMate/actions/runs/45041039018/job/137265396511)で、
NAV LOGの格子検証を27回繰り返す `#412` テストが180秒の上限に達しました。
traceには54,622件のassertionがあり、個別assertionの失敗はありませんでした。
起動は約10秒で完了していました。
同じ1,957件の検証でも、1回目は約1.17秒、26回目は約12.13秒を要しました。

Playwright 1.62.1では、明示的な親stepがないassertionを記録する際に、既存stepを再帰的に検索します。
このテストでは格子検証1回ごとに `test.step()` で親を設定し、検索の累積を避けます。
全セルの検証、画面幅・スクロール位置、許容値、180秒の上限は変更しません。

同じhelperへ合成gridを渡す比較では、54,423件の検証が53.0秒から18.7秒になりました。
2pxの位置ずれを与えると、従来どおり1pxの許容値を超えて失敗することも確認しました。
この比較はブラウザを使わず、記録処理と失敗の伝播を検証したものです。

この知見は当該traceとPlaywright 1.62.1の実装に基づく観測です。
別のtimeoutへ適用する前に、起動・操作待ちとassertionの記録時間を切り分けてください。
修正後のHosted CI成功を示すものではありません。

2026-12-14 の[週次 Run 4](https://github.com/Yuto-24/NavMate/actions/runs/49251163882/job/151521305979) では、親 step を導入済みであっても、#412 を含むテストで Chromium と iPad WebKit が各 97,381 回の `expect` を伴う実行中に 180 秒でタイムアウトしました。
ただし、`expect` の記録負荷が時間切れの唯一の原因とは断定できません。
なお、iPhone 側の事象は起動段階の問題であり、この記録負荷とは別です。
現在は格子内の反復検査を `node:assert` に移して不一致位置を残し、Playwright は構造や操作の確認に利用しています。
全セル対象、1px 許容、180 秒上限の条件はそのまま維持しています。

#### スクロール中の位置測定と時計の停止

2026-11-22、[PR #489のCI](https://github.com/Yuto-24/NavMate/actions/runs/44998138669)で、
既存ブラウザテストの2つの同期問題を確認しました。

- `navlog-scroll.spec.ts` のiPhone WebKitでは、`Date.now() + 200` の取得完了から
  `clock.pauseAt()` の開始まで約600 msかかり、停止先が過去になって失敗しました。
  固定時刻から時計を開始し、テストの制限時間より十分先の固定時刻で停止します。
  トーストの表示・再計算・期限の検証中は停止を保ち、`runFor()`で必要な時間だけ進めます。
- `sea.spec.ts` の1440 pxでは、再計算直後に個別の `boundingBox()` で取得したMAPと
  操作パネルの上端に22 pxの差が出ました。自動スクロール中の `Promise.all()` は
  同じ時点の座標取得を保証しません。既存の `expectPlanningLayout` と同じく、
  1回の `page.evaluate()` 内で比較対象を測り、位置・順序の許容範囲は維持します。

この記録はテストの同期方法に関する観測です。修正後のHosted CI成功を示すものではありません。

2026-11-24、[PR #517のiPhone NAV LOG CI](https://github.com/Yuto-24/NavMate/actions/runs/45228943720/job/137883294426)では、
1時間先への時計移動後に自動保存が失敗しました。処理中の`LocalClient`リクエストには10分の期限があり、
応答待ちを残した時計の再現検証でも1時間先への移動によるWorker終了を確認しました。
停止先は3分のテスト上限より長く、10分の処理期限より短い5分先にします。
通知の5秒寿命と`runFor()`による検証は維持し、時計の移動が別の期限を発火させないかも確認します。

#### 再利用イメージの Python Reference と Local wheel

既存イメージを使う場合も、Reference を実行する Python に現行 checkout のパッケージを
インストールしてください。`PYTHONPATH` の差し替えだけでは不十分です。
`src/autonavlog/version.py` は `importlib.metadata.version("autonavlog")` を参照し、
その版番号は計算入力 fingerprint に含まれます。Reference の版番号、root `VERSION`、
ブラウザへ配布する Local wheel の版を照合します。

2026-11-18 の Issue #418 検証では、再利用イメージに残った 2.3.2 の metadata と
Local wheel 2.5.0 の不一致により、保存した MSM Advisory が NAV LOG には表示されても
準備状況の `.issue-advisory` に現れず、`local-weather.spec.ts` のテストが失敗しました。
現行 wheel を Reference 側にもインストールすると、アプリ・テストの変更なしで同ケースが成功しました。
同じ古い検証環境で変更前 UI も失敗したことだけから、既存不具合とは判断できません。
開始時 main の [CI Run 44263317171](https://github.com/Yuto-24/NavMate/actions/runs/44263317171)
では当該ケースを含む Local suite が成功しています。

### 地形入力（GSI DEM10B / 地形点 KML）の検証

- `npm --prefix web run test:application -- terrain-unit.spec.ts`：PNG 復号、領域境界、凹 polygon、欠損・未取得・不正入力、通信およびキャッシュ契約を検証します（`dem-signed.png` は独立した合成 RGB fixture です）。
- `npm --prefix web run test:terrain`：Chromium / WebKit 上で PNG 数値復号、KML の有効・不正・標高基準未確認・障害物除外、境界判定、外部通信抑止を検証します。
- 実データ限定確認（2026-11-09）：`dem_png/14/14174/6668.png`（HTTP 200、102,668 bytes、CORS `Access-Control-Allow-Origin: *`、SHA-256 `c30fad6bc8ca2ce64e4d6cb297425ba507ac0f3bec709bebfc7713387da396b4`）について、Python 標準ライブラリの独立復号と Chromium / WebKit で全 65,536 画素（うち欠損 2,942 画素）の一致を確認済み。これは 1 タイルの取得・復号確認であり、経路全域の被覆や SEA の正確さを保証するものではありません。仕様は [terrain_inputs.md](terrain_inputs.md) を参照してください。

#### SEA取得とLocal開発サーバーの切り分け（Issue #314）

2026-11-23、[PR #500のCI](https://github.com/Yuto-24/NavMate/actions/runs/45051172253)
（head `89841438`）では、表全体の比較中に実DEM取得が完了し、SEAが未確定から `5400*` に変わって
ヘッダー試験が失敗しました。共有Projectの試験も、404固定応答の後に全範囲の評価が続き、30秒の待機で失敗しました。
SEAの表示・欠損判定は `sea.spec.ts` で検証し、ヘッダー試験のDEM応答は固定します。
当時は取得中の全体ステータスで開始・終了を待機しました。#526では取得が経路確定直後へ移り、
全体ステータスを廃止したため、その時点では取得予算60秒と保存処理を含めた90秒の専用待機を使いました。現在はヘッダーと計算値の比較から SEA 欄を除いています。

同日の[後続CI](https://github.com/Yuto-24/NavMate/actions/runs/45055975910)
（head `318c921f`）では、iPadの名称変更前後の表比較でも同じSEA変化が発生したため、
`navlog-scroll`にもDEM応答の固定と取得完了待機を適用しました。
Googleアカウント切替の試験は、SEA待機を含む一連の操作の終盤で全体120秒に達しました。
複数端末での切替・同期・削除を確認するこの1ケースだけ全体240秒とし、
一般のexpectタイムアウト、他ケースの予算、既存の検証項目は維持します。

2026-11-21、SEAの固定DEMブラウザ試験で次を確認しました。

- DEM要求が一度も送信されず未確定になる場合は、取得クラスの既定fetch呼出しも調べます。
  ブラウザ標準fetchをクラスのメンバーとして直接呼ぶと、receiverが変わり
  `Illegal invocation`で通信前に失敗しました。既定fetchをラッパーで呼ぶ修正を行い、
  `terrain-browser.spec.ts`で実リクエストの発生と404の欠損分類をChromium/WebKitで検証しています。
  注入した偽fetchだけではこの問題を検出できません。
- Local wheelとmanifestを生成し直した後、起動済みViteが古いmanifestハッシュを保持し、
  正常な整合性チェックによって起動が止まる場合がありました。生成物の一致を確認し、
  開発サーバーを再起動した後に失敗ケースだけを再実行します。整合性検証は無効化しません。
- `sea.spec.ts`は1100 px/1440 pxの操作領域位置、旧手動値の保持・非採用、固定DEM、
  自動SEAに対する低高度Caution、地形KML入力と診断一覧の非表示、診断情報の保持を検証します。外部GSIの経路全域被覆や
  実機・本番での受入を証明するものではありません。
- 2026-11-22、#485の本表統合では、同名CPでもsectionと投影終点で各SEAを対応させます。RCA/EOCの計算境界は
  SEAを分割しません。最終VISUAL_ARRIVALは既存の計算子行を省く一方でSEAはCPで分割されるため、
  当時はTOとSEAだけの行を補いました。#526では巡航外のSEAを空欄とするため、最終進入のSEA専用行も表示しません。
  `sea-display.spec.ts`と`sea.spec.ts`で複数CP、巡航との重なり、再読込を検証します。
- 自動SEAの対応範囲は取得時だけでなく、更新入力・保存レコードの採用時にも検証します。
  緯度・距離・日付変更線・零長区間の不適合では自動値を未確定とし、手動値は保持します。
- 地形KMLの取込UIを廃止したため、ファイル読込中の取込・解除操作を検査する旧caseは廃止します。
  内部のKML入力契約は`test:terrain`、保存済み地形点の計算は`test_sea.py`で検証します。
  `notification-layout.spec.ts`ではProject切替時に取得済みProjectへ戻し、
  古い取得の完了が新しい取得の進行表示を消さないことを検証します。
- SEAは保存済みProjectのmetadataと画面の区間・自動値を照合します。入力交換用JSONには含みません。未再計算の入力変更後を
  検証するときは自動保存の反映も待ち、フォームの即時表示と保存済み状態を混同しません。
  PNG通知の配置検査はPNG文言で絞り、同じ領域にあるSEAの取得中表示を誤検出しないようにします。
- 開発用HTML harnessを使うテストは、そのページを配信するVite付きsuiteへ置きます。
  2026-11-22に確認した[PR #482のCI失敗](https://github.com/Yuto-24/NavMate/actions/runs/44911160660/job/136867138319)では、
  Local suiteが`dist-local`を静的配信する一方、SEAの競合テストがビルドに含まれない
  `notification-harness`へアクセスして起動待ちになりました。該当テストを既存の
  `test:notification`へ移し、製品buildにテストページを追加せずCIの実行対象を維持します。
  Local suiteの再現には、開発サーバーではなくCIと同じ静的配信を使用します。
- CSPの通信可否はViteだけでは確かめられません。2026-11-21のPR #482修正では、隔離Composeの
  FastAPIが配信するCSP下でDEM宛fetchが発生し、CSP違反がないことをChromiumで確認しました。
  応答は固定fixtureであり、GSI実データの受入とは分けて扱います。

#### SEAの統合受入（Issue #295）

2026年12月27日（JST）時点で、[公開版の識別情報](https://navmate.yuto24.com/release.json) が示す公開版 `v2.10.2`（`f969adaf`）は、同じ版番号の `main`（`cb9bd037`）とは別のコミットです。 [#527 低高度Cautionの配置](https://github.com/Yuto-24/NavMate/issues/527) の [PR #643 表示位置](https://github.com/Yuto-24/NavMate/pull/643) は [v2.9.0の変更履歴](../CHANGELOG.md#290) に掲載され、公開済みです。

注意表示の位置について、現行の [SEA仕様](sea.md) とコードは一致しています。公開版では、主表と注記の下かつ燃料表の上に表示されます。[PR #727 注意表示の再配置](https://github.com/Yuto-24/NavMate/pull/727) を反映した `main` では、縦並びなら同じ位置になり、横並びなら燃料表の右かつ地形再取得の上に並びます。

| 確認項目 | mainでの照合結果 | 根拠・対応テスト |
| --- | --- | --- |
| 巡航範囲と境界 | 左右変針で前後両区間が巡航なら、外側扇形内の最高点を両区間に採用して各`2000 ft`とし、片側だけなら扇形を除外して`1100 ft`となることを確認しました。同じLegにEOCを挟む同名CPが2つある例ではCP1とEOCが未確定でCP2が空欄になり、境界に接触するだけの例と巡航がない例も空欄でした。 | [#531 先行評価](https://github.com/Yuto-24/NavMate/pull/531)、[#572 巡航範囲](https://github.com/Yuto-24/NavMate/pull/572)、`test_sea.py`、`sea-display.spec.ts`、`sea.spec.ts` |
| 幅・換算・欠損 | 左右`3 NM`（`5556 m`）の境界上と`1 cm`内側は計算に含め、`1 cm`外側は除外しました。最高標高`30.48 m`（`100 ft`）はSEA`1100 ft`へ換算し、DEMと有効なKMLの高い方を採用することと、KMLが無い場合や基準不適合の場合の扱いも確認しました。 合成条件で、有効なDEM標高がゼロ件なら海域でも必ず未確定となることを確認しました。全範囲を評価して有効なDEM標高と欠損が混在する場合のみ、原則`*`が付きますが、欠損画素がすべて確認済みの対象海水域にあり、かつSEAが`1000 ft`以上なら`*`は付かないことも確認しました。 | [#411 地形入力](https://github.com/Yuto-24/NavMate/pull/411)、[#482 区間計算](https://github.com/Yuto-24/NavMate/pull/482)、[#500 部分欠損](https://github.com/Yuto-24/NavMate/pull/500)、[#599 海域例外](https://github.com/Yuto-24/NavMate/pull/599)、`test_sea.py`、`terrain-unit.spec.ts`、`terrain-browser.spec.ts` |
| 表示・PNG・再取得 | 自動計算の値だけを表示し、旧手動値は使いませんでした。PNGにはCanvas描画の`11000*`と注記が出ますが注意は出ません。高度変更で古い注意は消え、再計算後の再取得で`1100*`が`4000*`に変わり、計画高度`2500 ft`の注意を対象区間名と両高度で照合できました。 | [#486 主表統合](https://github.com/Yuto-24/NavMate/pull/486)、[#492 自動値・低高度の注意](https://github.com/Yuto-24/NavMate/pull/492)、`sea-display.spec.ts`、`sea.spec.ts` |
| 取得失敗と保存復元 | 1タイルがHTTP`503`、残りが`404`の条件で、`503`を未取得、`404`を欠損として区別し検証しました。取得失敗後に保存して新規作成から開き直しても、計画高度・風・ETE・燃料・Last Calculationは変わらず再計算できました。SEAの手入力や高度承認は不要です。 | `sea.spec.ts` |
| 前提と限界の記載 | 使用データ、対象範囲、障害物の除外、実運航前の原資料との最終照合を明記しています。 | [SEA仕様](sea.md)、[地形入力仕様](terrain_inputs.md) |

両版を別々にローカルでビルドし、ネットワークを遮断したDocker上で、合成経路・FTD・固定DEMを使って `sea.spec.ts` を実行しました（公開タグ版ではPyodideのCDNリクエストをテスト用のローカル応答に置き換えています）。iPadやiPhoneのWebKitプロファイルで確認したのはPNG試験（`navlog-png.spec.ts`）だけです。実機、公開サイトでの操作、実DEMを使った経路全域の確認はまだ行っていません。

手動で再現するときは、現行 `main` で上の [Browser検証の実行入口](#browser検証の実行入口) を準備してから、`npm --prefix web run test:local:full -- sea.spec.ts` を実行します（`@sea-detail` は週次・手動の実行対象であり、PR CIには含まれません）。

#### SEA先行評価と差分再利用（Issue #526）

評価範囲・表示・保存の仕様は[区間別SEA](sea.md)を正本とします。
`test_sea.py`は直角端面・左右の変針扇形・CP編集と旧方式の移行を、`terrain-unit.spec.ts`は
画素の閉境界、共通領域の再利用、差分と全評価の一致、有限再試行・中断・容量上限を検証します。
`sea-display.spec.ts`は巡航境界への接触、複数巡航部分、巡航なしを区別します。

経路確定後から地形評価が始まるため、NAV LOG表示後に取得開始の全体メッセージを待ちません。
計算後は「地形を再取得」ボタンが有効になるまで待ち、全区間の保存完了を確認します。
開始そのものを検証するcaseではDEM応答を保留し、要求発生と対象セルのスピナーを確認してから解放します。
セルのスピナーは巡航対象だけなので、全経路の完了判定には使いません。
`sessionStorage`の復元fixtureを書き換える場合も背景保存の完了を待ちます。
未完了のスナップショットを差し替えると、その後の区間別保存と競合して復元が拒否されます。
[帯広到着の KML 復元試験](https://github.com/Yuto-24/NavMate/actions/runs/52717148688/job/163153781665)では、計算ボタンを押した後に自動保存が失敗しました。原因は特定できていません。試験の準備では DEM を欠測に固定し、2区間の記録と到着区間の評価結果が保存されてから復元用データを変更します。出発区間は SEA の評価対象区間長の上限（250 NM）を超えるため、両区間の評価成功を待つと先へ進めません。

先行評価と強制再取得を扱う #526 のテストでは、`updateSea` の完了直後に保存失敗を模擬しますが、地形評価（[通知ジョブ](https://github.com/Yuto-24/NavMate/actions/runs/52270460999/job/161647885725)）だけで 5 秒を超えることがあります。
そのため、保存失敗を模擬した時点を Promise で待ち、再取得時の通知の検証はその後に開始します。
また、別の通知が 5 秒で消える前に確認できるよう、再取得は最終区間の保存直前で止めます。

中間評価は専用IndexedDB `navmate.terrain.strips-turns.v2` に、8 MiB・2,048領域を上限として保存します。
Project用DBや同期データには含めず、生の標高タイルは永続化しません。
2026-11-26のLinux / Playwright 1.62.1では、初期案のCacheStorageがWebKitの再読込試験で保持されず、
専用IndexedDB案ではChromium・Desktop WebKit・iPad/iPhoneプロファイルで保持・消失・保存拒否を検証できました。
これは当該試験環境の観測であり、一般的なSafariの不具合やiOS実機での受入を示すものではありません。

同日の独立レビューで、1 NMの分割位置と端点が数値誤差だけずれたときに重複頂点が生じる問題を確認しました。
端点から1e-6 m以内の内部境界だけを省き、実際のCP・経路端点は丸めず保持します。
回帰テストは5方位の端点・CPの両側と実際の1 mm移動を区別します。

変更前後の手動性能測定は次の手順で再現できます。Pythonのテスト依存、webのnpm依存、Playwrightブラウザが必要です。

```sh
PYTHONPATH=src:. python scripts/benchmark_sea.py --baseline 227ecfcb --output /tmp/sea-benchmark
node web/scripts/benchmark-sea.mjs /tmp/sea-benchmark
```

同じ2 Leg・8 CPの経路と合成DEMで、初回・CP移動・CP削除を各ブラウザ構成で変更前後各1回測定します。
旧実装の全画素評価は1操作が長いため、単回の観測に限定します。統計的な速度保証や実機への一般化は行いません。
対象は地形評価の時間、タイル提供要求数、評価画素数、保持容量、Chromiumで観測したJSヒープです。
通信遅延・PNG復号・Pythonの領域生成・Project保存は含みません。WebKitのJSヒープとiOS実機の資源負荷は未測定です。
2026-11-26の測定結果・ソース識別・検証範囲は[SEA性能検証記録](evidence/sea-526-performance/README.md)を参照してください。

#### SEA診断情報の確認と再利用

画面から地形KML入力と診断一覧を削除しても、次の保存・取得経路は維持します。
表示方針と情報の用途は[区間別SEA](sea.md#診断情報の保持と再利用)を正本とします。

| 保存場所・参照先 | 内容 |
| --- | --- |
| `Project.metadata.sea.policy` | 評価方式の識別子 |
| `Project.metadata.sea.records[intervalKey].terrain` | `complete`、`maximum_m`、`required` / `valid` / `missing` / `not_acquired` / `invalid`、`provenance` |
| 各`terrain.provenance` | 検証できたタイルの`url`、`acquiredAt`、`sha256`、`source`、`unit`、`horizontalReference`、`verticalReference` |
| `Project.metadata.sea.records[intervalKey]` | 上記地形情報に加え、`manual_ft`と保存済みKMLの区間最高値`kml_maximum_m` |
| `Project.metadata.sea.kml` | 旧画面で取り込んだ地形点、採否、確認根拠・出典。KMLのXML原文は保存しない |
| `Project.metadata.sea.legacy` | 前方半円方式から移行した際に保持する旧診断情報。新方式の自動値には採用しない |
| `WebState.sea` | 現経路の区間識別・座標、地形情報、自動値・手動値・表示値・警告、KML出典の抜粋。保存データから`sea_plan()`で生成する |

永続データの正本はProjectのmetadataです。SEA更新は通常のProject保存を通り、画面非表示にしても
再読込で失われません。区間形状が変われば対応しないrecordは除外され、再取得では現在の記録が
更新されます。取得履歴を蓄積するログではありません。

SEAの計算状態は`WebState.sea`から確認します。`outcome`内の項目ではありません。
三点メニューのJSON出力は保存済みProjectの計画入力用で、自動SEAや地形取得の診断情報を含みません。

調査では、対象区間の`key`を対応させ、`terrain`の被覆・画素数と`automatic_ft` / `manual_ft` /
`value_ft` / `warning`を確認します。再取得前後を比較したい場合は更新前の出力も残し、
タイルのURL・取得日時・ハッシュを照合します。将来の不具合報告機能では、この既存データから
対象区間分を抽出できます。報告用の収集・送信機能は未実装です。Project JSONには経路座標なども含むため、
そのまま匿名化済みの報告データとして扱わず、報告に不要なProject・個人・気象情報は含めない設計にします。

再利用時には次の限界を保ちます。

- `web/src/sea.ts`は欠損を含め全範囲を評価し、中断時には未評価領域が残ります。
  画素数は画素の評価範囲を計画済みの部分領域の加算です。その領域内で中断後に取得できなかった画素も
  `required`・`not_acquired`へ含み、未計画の領域は含みません。部分領域間で重なる画素もあるため、
  一意な面積や区間全体の取得率へそのまま換算しません。
- 保存する`provenance`は復号・検証できたタイルの情報です。失敗タイルごとのHTTP状態・理由、
  PNG原本、全画素標高、検査済み領域のポリゴン一覧はProjectへ保存しません。
- SHA-256は取得した内容の識別に使います。GSIの正式な版番号・完全性証明ではなく、
  ハッシュだけから原タイルを復元したり、当時の取得失敗を再現したりはできません。

## AIP地図参照データ（Issue #311）

`npm --prefix web run prepare:local` は既存のLocal wheel/data生成後、
`scripts/reference/build_aip_runtime.py` を実行する。Python 3.12と `.[test]` の
固定版pyshp・Shapelyを使用し、ブラウザ/PyodideやLegacy runtimeには追加しない。
`web/public-local/reference/aip/` の25 GeoJSON・照合記録・manifestは生成物でありGitへ登録しない。
再生成は `prepare:local` から行うと旧生成物を除去できる。

`tests/unit/test_aip_runtime.py` は実原本3 ZIPの検証、全件のgeometry検査、再生成のバイト一致、
欠損高度・未知条件の保持、進入管制空域の形式間差、KS4の非重複、計算fingerprintの不変性を確認する。
離陸飛行経路の非ゼロZ座標と欠損Mを原本順のXY・部分境界とともに保持することも照合する。
破損原本・不正/空/重複geometry・未知CRSを拒否する合成入力も含む。
`npm --prefix web run test:static-artifact` は欠落・改変・アプリとの版数差・件数差を拒否する。
Python suiteを選択する提出前検証は通常どおりDocker test stageの全検査を実行する。

飛行制限空域のhover検証は `map-background.spec.ts` で実形状へのマウス操作、原本属性の表示、
クリックによる地点追加・ドラッグによる地図移動を確認する。2026-11-23には、Leaflet Tooltipの
絶対配置と `overflow-wrap: anywhere` により内容が1文字幅に縮み、文字列と可視性の検証だけでは
検出できなかった。`width: max-content` と最大幅を併用し、回帰検証では表示寸法も確認する。

EFF20261029の注意点は[正規化・照合記録](reference/aip_map_geodata_20261029.md#形式間照合eff20261029原本2026-11-21確認)
を参照する。特にKMLの件数差は一律の重複除去では解消できず、Hiroshima・Sapporoには
水平形状差もある。照合記録の原本内indexは0始まりで、緯度経度の一致比較許容値は1e-9度。
比較許容値は出力geometryの丸めや航空上の境界誤差を意味しない。
生成物は出典内位置と元属性を保持し、計算用KS4-3の境界・誤差モデルは置換しない。

## E2Eの必要性の見直し（Issue #795）

2026-12-29の[棚卸し](evidence/ci/784-e2e-20261229.csv)は659定義を、ブラウザ固有268、ブラウザ試験だが準備工程を代替可能42、下位層に移せる候補2、結合204、単体143に分類した。ブラウザ候補312のうち、42は試験の準備方法の見直しであり、ブラウザ操作そのものの削除根拠ではない。

| 対象 | 変更 | 保持する保証 |
| --- | --- | --- |
| 通知の障害分離 | 状態遷移を単体試験へ、ブラウザ2ケースを1ケースに統合 | 実操作による取込失敗・新規作成失敗・地図の出典リンクを開く際の失敗と再試行の独立性 |
| 未公開リリース情報 | 表示内容の状態を単体試験へ、画面幅×状態の12ケースを7ケースに縮小 | 3画面幅、取得済み・空・取得不可・本番の全状態、実リンクとキーボード操作 |
| フルCIの未公開情報 | 通知ジョブから既存認証shard 3へ移動 | PRの既存smoke範囲、全CIの実行条件 |

旧7分割時の Local shard 5 の16ケースは、新しい shard 7〜9 にすべて残す。実ブラウザのIndexedDB・再読込・複数タブ・Worker起動失敗と回復、ファイル選択・ダウンロード・クリップボード、地図設定とSEAの動作確認は下位試験のみでは代替できない。既存データを用意するだけの初回起動は、IndexedDB に直接データを入れる手順に置き換える。画面からの読込・再保存・失敗時の復元は実ブラウザで検証する。

棚卸しの定義数とフル回帰の収集件数は別に数える。[12分割の計測](https://github.com/Yuto-24/NavMate/actions/runs/52714752794)では、クリップボードと端末別受入の前に置いた Local 試験がそれぞれ82秒、69秒かかった。両ジョブから Local 試験を分離し、専用ジョブに再配分した。

今回の変更で Playwright の収集はブラウザ試験が276件から270件、アプリケーション試験が383件から385件になる。分割を変えるときは実収集を照合し、全ジョブの成功と `ci-required` 完了までの時間を GitHub Actions で確認する。
