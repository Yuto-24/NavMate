# Knowledge index

Read [the workflow](README.md) before adding or applying lessons. For the full map of specifications, runbooks, and evidence, see [the documentation hub](../README.md). Search by the task, affected paths, tool, or error; inspect applicability before reuse.

## Existing canonical sources
- [共有リンクの期限テスト](../testing.md#共有リンクの期限テスト) Firestore Emulator の project ID 分離と期限・削除猶予テストの注意点、[workerd 上の共有 API 結合テスト](../testing.md#workerd-上の共有-api-結合テスト320)の一覧ページ分割・削除・通信回数と CPU 計測の範囲（#320）
- Cloudflare の無料枠監視では Pages の原則30日保持（直近100件と現行版を除く）による月初欠落の可能性と Workers Caching の cache hit 課金計上を考慮する（[無料枠の監視記録 #281](../static_operations.md#free-tier-monitoring-evidence-2026-12-27-jst-cb9bd037)）。
- [公開用の無料枠監視サマリー](../static_operations.md#public-quota-summary-281)（#281）。Actions がステップの環境変数をログに出すため、Cloudflare の対象を 1 件に絞り、ID をマスクして設定値と照合する。Google の課金確認が失敗した場合の使用量は表示専用とする。手動実行での認証と各 API の取得結果の違い、Google の 403 を固定分類で示す条件、`UNKNOWN` の理由コード、判定に使わない日次件数の表示条件を記載。
- [Cloudflare の観測と停止理由](../static_operations.md#cloudflare-observations-in-the-public-summary)（#281）。Workers の参考値と無料枠消費数の違い、Pages の監視側40回・800件の制限を公式APIの通信枠に合わせて見直す理由、プロジェクト一覧のデプロイ情報と通常一覧の重複・矛盾の扱い。
- [無料枠監視の収集](../static_operations.md#native-collection-implemented-so-far)（#745）。参考情報を先に取得すると Cloudflare の診断に必要な通信回数や時間が不足する。Firestore の保存量は同一マイクロ秒内の時刻差も検出する。非公開端末での[利用量の確認手順](../static_operations.md#local-quota-inspection-281)に Monitoring の対象ラベルと単位省略時の照合方法を記載。[手動の追加集計](../static_operations.md#manual-quota-details)では、操作記録に欠測がある場合も Service Runtime の日次枠を独立に照合できる。
- [GitHub 個人の月次利用量の照合](../static_operations.md#github-personal-billing-verification-281)（#281）。Plan 読み取り限定の fine-grained PAT で両 API に到達した。集計の単位は `gigabyte-hours`、明細では `GigabyteHours`。明細がない項目は `UNKNOWN` を維持する。
- [読み取り専用の課金確認手順 (#281)](../static_operations.md#read-only-billing-checks-281) は、GitHub の Compute 残枠や割引源、Cloudflare の確定請求額、Firestore の月間転送量について、自動取得で断定できない範囲と手動確認の手順をまとめています。
- [タブの復元](../application_contract.md#frontend-application-session--lifecycle-119)の判定根拠となる、Chrome のタブ破棄後再表示で `back_forward` かつ `document.wasDiscarded=true` を検出。経路確定前の5地点は修正前に0地点、修正後に5地点でした。
- [自動保存中の入力と画面反映前の中断](../testing.md#計算に関係する既存ケースの担当表)（#719）。旧 ID の画面に新 ID の保存結果を渡すときは、入力欄の表示と保存した確定値を分けて検証する。Worker への要求を保留する手動検査で再現できる。
- [Local MAPのズーム](../../web/src/components/MapViewport.tsx)アニメーションを有効に戻しただけでは、ズーム中にLeaflet 1.9.4の`remove()`を呼んでも250ms後のズーム完了処理が残り、`_leaflet_pos` の例外が発生した。Leaflet更新時は新規とアカウント切替での中断を[#328の回帰試験](../../web/e2e/auth.spec.ts)で再確認する。
- [ETD時計のフォーカス離脱](../web-design/tokens_and_implementation.md#etd時計のフォーカス離脱): フォーカスで開くnative popoverは、別入力欄への移動でも明示的に閉じる。iPhone WebKitで計算ボタンの遮蔽を再現し、時計内移動を保った修正を検証。
- [Agent workflow](../agent_workflow.md)
- [PR本文更新によるCIキャンセル](../testing.md#pr本文更新によるciキャンセル): PR #478。本文編集もCIを起動し、先行Runのcancelledが集約失敗へ波及する。テスト本体の失敗と分け、本文を先に更新して最後にpushする。
- [再実行で回復したジョブの調べ方](../testing.md#再実行で回復したジョブの調べ方)では、キャンセル前の失敗、確認ダイアログ、保存した計算結果の鮮度、アカウント切替、同じ Project の開き直しの調査例をまとめています。
- [多数のassertionによるPlaywrightの記録負荷](../testing.md#多数のassertionによるplaywrightの記録負荷): PR #494。iPad WebKitの格子検証で約5万4千件のassertion記録が累積しtimeout。Playwright 1.62.1の親step検索を確認し、検証内容を保って反復単位の `test.step()` で区切る。
- [スクロール中の位置測定と時計の停止](../testing.md#スクロール中の位置測定と時計の停止): PR #489・#517。位置の同時測定と固定時刻からの時計制御。停止先はテスト上限より先、処理中のWorker期限より手前に置く。
- [同期済み Project の個別復旧](../account_sync.md#端末内の1件を再取得する)（#621）。架空データで同版スキップによる読込不能の継続を確認。復旧後の一覧更新を別件の送信完了まで待つと、送信失敗で警告が残る。実機で最初に端末レコードが読めなくなった原因は未特定。
- [認証 E2E の起動待ちと入力競合](../testing.md#計算に関係する既存ケースの担当表)（#782）。一覧更新のための再読み込みで起動待ちが発生するため、準備には「新規」を使い、復元確認の再読み込みは残す。名前の入力中に競合ダイアログがフォーカスを奪う問題とは分けて調べる。
- [同期テストのSEA保存待ち](../testing.md#browser-worker-count): PR #493・#517。地形の自動保存が別端末との意図しない競合を生む。外部地形をfixtureに固定し、SEA保存後に引き渡す。集約失敗や操作timeoutは個別jobのtraceと書込内容で切り分ける。
- [DESCENT時間とGoogle Earth受入](../testing.md#descent時間とgoogle-earth受入issue-173): #173。時間不足だけでなく超過も検証し、RJFM帰路の保存運用時間と一般EOCのsnap例外を維持する。数値・KML構造検証とEarth実表示受入を分ける。
- [EOC高度連続性とsnap時間差](../testing.md#eocの高度連続性とsnap時間差issue-470): #470。前段の実効CRUISE時間による高度到達と、snapによる描画時間差を分離。旧Goldenの高度不連続、保存済みsnap根拠の照合、30秒以内の描画補正の検証境界。
- [再利用イメージのPython Reference版ずれ](../testing.md#再利用イメージの-python-reference-と-local-wheel): Issue #418。PYTHONPATHだけではdistribution metadataは更新されず、古い版番号が計算fingerprintに入る。Local wheelと現行パッケージを揃える。旧環境での変更前UIの失敗だけから既存不具合と断定しない。
- [Large Account Sync payloads](../firebase_account_operations.md#3-large-payload-gzip-v1-rollout-and-compatibility): Legacy移行のバッチ容量制限とFirestoreの1文書上限は別。Project・checkpoint・Last Calculationを欠落なく保存する可逆圧縮（[仕様正本](../account_sync.md#large-project-payloads)）、旧クライアントの停止、NavMate先行更新、再試行記録の互換性。ローカル合成データで検証し、本番反映・再移行は別途承認。
- [Local StaticのMSMキャッシュ](../local_static_docker.md#msm取得キャッシュの容量管理): 2026-11-17の1環境で約44 GB。Legacyの20 GiB・7日の整理と#257のWorktree対策は別経路。取得cacheと配信Runの保持を分け、updaterの排他区間で整理する。開発用backup・終了時の資源整理は[Worktree手順](../development_worktrees.md#作業終了時の整理)を参照。
- [AIP出典拡張の手動公開](../schema_transition.md#aip出典拡張の手動公開indexeddb-23): 出典定義・union・固定description以外のschema差分を拒否する。DB2→3で同一保存領域の旧タブを停止し、別端末はCASと未同期データの保持・回復を検証する。過去のForecast証跡は流用しない。 Firestore標準画面の初回設定・承認・撤回・保持は[運用手順](../migration_evidence_operations.md)、同一transactionのbatchGetと応答不明の検証は[合成データの検証記録](../evidence/issue-514-firestore/validation.json)を参照。
- [Forecast schema 4 → 5 transition](../forecast_schema_transition.md): Issue #423（2026-11-15 v2.3.2 完了）。旧版生成データ、旧タブとの共存、同一端末 Latest 置換の了承範囲、手動公開の証拠と制約。WSL helper、remote tag照合、受理済み記録を再生成しない運用。
- [Releaseの期限・受渡し・再実行の知見](../schema431_actions_prepare.md#操作窓を始める前の確認): planとprepared feedの別々の30分条件、取得・レビューの事前準備、v2.3.2の公開結果と検証限界。2026-11-15、tooling `64225b82` / driver `2394d59d`で確認。未実装の改善はリンク先Issueへ。
- [Independent CI shards](../testing.md#independent-ci-shards) では、旧来の Python 2 分割も計測時間ベースであったが、重いファイル内は分割できず重みの陳腐化も偏りにつながるため、実測と収集照合が重要である。#784 の CI 短縮に伴う Local 回帰のケース単位分割、移行と `schema4` 検証の複数ジョブへの分配、および #795 の後続処理の時間も含めた `PWTEST_SHARD_WEIGHTS` の件数比の調整と検証手順をまとめている。計測方式を切り替える際は同一ケースで各ファイルの行カバレッジの一致を確認する。
- [移行テストの Vite キャッシュ分離](../testing.md#independent-ci-shards)では、Local と Legacy の同時起動時に `pyodide.js` が `504 Outdated Optimize Dep` になる原因と対策を扱う。
- [CI変更影響と所要時間](../evidence/ci/impact-selection-20261110.md): Issue #421。PR #428を出発点に、2026-11-17の通常PR・main実測、Localと同期本体の律速を確認。Rulesetにci-requiredを登録し再取得済み。同一通常PR差分のHostedは20分43秒→11分05秒、5分未達の律速はPython。独立runnerの生成物依存とcomponent fixtureのreload依存を修正。2026-11-18のmain Run 44239461740は29 job成功、必須checkまで10分09秒・runner合計111分24秒。#459の変更後比較は別途必要（共有検査・Python分配の基準は[分配証跡](../evidence/ci/independent-shards-20261101.md#issue-459-shared-checks-and-current-timings)）。
- [現行保証とLegacyテストの境界](../testing.md#issue-458-現行保証の担当とlegacy専用テストの廃止): Issue #458。当時は共有facade・数値・移行・予備APIを維持し、旧通常adapter / queueだけを廃止。KML・GSI・同期componentの移管先と、通知・Static回復のCI担当を記録。
- [Existing evidence](../evidence/)（[2026-11-18 MSM Worker復旧記録](../evidence/issue-123/msm-worker-recovery-2026-11-18.md)を含む）
- [Static browser acceptance](../static_web_browser_acceptance.md#observation-startup-after-reload-2026-11-14): PR #438のiPhone WebKit traceで確認した、reload後のPyodide初期化と結果検証の待機上限の不一致。起動待ちと保存結果の完全一致検証を分ける。起動性能の改善は#422。
- [起動性能と配布データの境界](../evidence/performance/startup-422-20261118.md): Issue #422。異なる時刻の単純比較を避け、前後を交互に測定。当時は未使用AIP原本の配布除外に合わせ、予備APIのデータ照合対象も揃えた。計算に必要な原本PDFは維持する。統合後はLast Calculationを持つProjectでも再測定。配布前のヘルパー読込は古いインストールと未生成のpackage metadataの両方に依存しないことを確認する。
- [MSMの配信分離を見送る判断（2026-12-28）](../app_publication_audit.md#msmの配信分離を見送る判断2026-12-28)（現行の一体配信を維持する判断記録。過去の[MSM配信の隔離比較（2026-12-27）](../app_publication_audit.md#msm配信の隔離比較2026-12-27)も同文書に収録）
- [App publication audit](../app_publication_audit.md): prepare/publish重複、排他、部分失敗、診断境界。#440で共通の期限表示・確認記録・工程計測を追加。2026-11-15の既存Runのstep計測ではArtifact uploadは2秒／4秒。build-onceは保留。
- [自動公開の候補再利用（#805）](../automatic_app_releases.md#publication-and-failure-behavior)では、計画の SHA-256 の受け渡し、読み取り専用コピーの全件検査、計画と気象の期限、同一初期時刻の原本差し替えを検出できない条件を整理する。
- [E2E 成功後の成果物検査](../app_publication_audit.md#e2e-成功後の成果物検査v291): v2.9.1 の公開障害を調査し、湿域データ入りの合成成果物を鮮度情報の追記後に検査すると、台帳のキー順だけで失敗することを再現。
- [承認済みアプリとAIP検査の配布形式不一致](../app_publication_audit.md#2026-11-22-承認済みアプリとaip検査の配布形式不一致): 2026-11-22観測。旧アプリ自身のテスト成功だけでは、新toolingとの互換性を保証しない。確認済み旧SHAに限定したMSM更新と、新コミットのAIP欠落拒否を検証する。
- [定期・自動補完公開での AIP 意味検査再利用](../static_operations.md#reusing-aip-verification-on-scheduled-publishes)（対象範囲、ビルド時刻固定、Actions 証跡突合と契約版運用）
- [Source CI再利用の境界](../app_publication_audit.md#source-ci再利用issue-460): #460。アプリSHAのpush CI・必要suiteと、環境が一致するWeb検査inventoryを別々に照合。CI待ちは新アプリ昇格だけを保留し、配信中SHAの天気更新は検査を再実行して継続。Static build内のtscと候補artifact E2Eは再利用対象外。 [2026-11-23のLocal受入](../app_publication_audit.md#local実運用受入と時間比較2026-11-23-jst)では、Updater自身の更新と実取得が必要だった。Node/npm一致でもGit版が異なり、型検査だけ再利用した。
- [Pages履歴件数に応じた完全走査](../app_publication_audit.md#2026-11-23-pages履歴件数に応じた完全走査): App Releaseの40通信・925件上限による再発を、検証した総ページ数に応じた有限予算で修正。状態filterがないため全件照合を維持。25件指定、API異常時停止、排他的公開窓の前提は継続。10,001件まで合成応答で検証、修正版の本番受入は未実施。
- [Schema #431 Actions prepare/publish](../schema431_actions_prepare.md): 固定toolingを維持した証拠転送、自己Runの識別、planへの個別承認と暗号化記録。30分期限内に公開へ進めるよう、公開経路を先に準備する。2026-11-13に確認した診断欠落、保存案内テストの文言不一致と候補の再審査、privateなcheckoutからDockerコピーへ引き継がれる権限不整合。2026-11-14の保持feed容量と転送上限の不整合、保存失敗時の診断引継ぎ。
- [MSM 補完起動 Worker](../msm_external_trigger.md): `autonavlog-msm-trigger` 仕様、段階CLI、`ops.mjs` による `.state/wrangler.json` 上書きと `observability` 差分、2026-11-18 復旧観測。

- [#322 AIP取得と差分検証の記録](../evidence/aip-update-322.md)（2026-12-27）公表AIPの自動取得、地図5レイヤー・AD2差分照合、隔離再計算の実測記録と再実行に使える手順
- [AIP形式間照合と配布境界](../testing.md#aip地図参照データissue-311): Issue #311。KMLの5件差は高度帯・管制主体の統合表現。Hiroshima・Sapporoには水平形状差もあり、Shapefileを採用して差を保持する。地図用データは計算用ZIPとfingerprintの外に同梱する。
- [出発 VOR の対応局と根拠](../airport-vor-departure.md#対応局と根拠)（#725）。新千歳の AD 2.19 には鵡川と千歳が併記されるため、ENR 4.1 と出発図を照合。NAV LOG の固定列を変えないため、出発 VOR としての利用可否を分けている。
- [MAP background imagery](../map_background.md): Issue #243の配信元・出典、倍率と欠損時の表示、端末保存の境界。
- [SEA計算と取得の切り分け](../sea.md): Issue #526の直角端面・共有扇形・巡航だけの表示と旧値の保持条件。[先行評価の保存待ち・保存失敗の模擬と通知確認・端末キャッシュ・境界誤差](../testing.md#sea先行評価と差分再利用issue-526)、ネイティブfetchのreceiverとViteのmanifest更新後起動失敗は[検証記録](../testing.md#sea取得とlocal開発サーバーの切り分けissue-314)を参照。
- [Terrain inputs](../terrain_inputs.md): Issue #313のDEM10B PNG復号、画素被覆、欠損と標高基準（実タイル確認の限界と検証コマンドは [testing.md](../testing.md#地形入力gsi-dem10b--地形点-kmlの検証)）。

- [W&B 専用の MSLP 由来推定 QNH 参考値（#380）](../evidence/issue-380/msm-mslp.md) — 上流 API 検証、配信・原本照合、2026 年 16 空港 5,376 対の実データ拡大検証と未承認提案
- [WX cloud/RH feasibility](../wx_profile_feasibility.md): Issue #374。指定KML経路のMSM/GSM実GPV、雲高推定の限界、portableの追加コストとAPI境界。2026-11-09確認、Safari実機は未検証。

## Reusable entries

Entries below preserve scoped observations, not repository-wide rules.

| ID / entry | Trigger and scope | Status | Last verified / evidence |
| --- | --- | --- | --- |
| [MSM-VERIFY-BUDGET](entries/msm-verification-budget.md) | 全件検証が30秒ごとに再開する／保持payloadの整合性エラー | provisional | 2026-11-17、Run 43893765453と対象回帰テスト。本番未検証 |
| [MSM-TRIGGER-OPS-DRIFT](entries/msm-trigger-worker-ops-drift.md) | `ops.mjs` による `.state/wrangler.json` 上書き、`observability` 差分、`.state` 欠落、OAuth 401/403、CA 不足、`FRESH` と dispatch の区別 | provisional | 2026-11-18、Worker 再配置と自然 Cron 1 tick 観測。`DISPATCH_ACCEPTED` 経路は未実証 |

Use [TEMPLATE.md](TEMPLATE.md); keep details in their canonical document and link here. Do not turn this index into a transcript or broad file inventory.

- [移行証跡の実行元と承認の再確認](../app_publication_audit.md#migration-evidence-source-identity-issue-514): #514。集約CI成功とnpm lockだけでは移行テスト実行を保証しない。旧fixtureが参照する共有実行コード、実版データの保存時正規化、長時間処理後の承認撤回を確認する。
