# アプリ公開工程の棚卸し（Issue #339）

**現行の再build・停止制御・公開gateを維持し、安全な診断と停止検知を先に改善する。**
build-onceは成立条件を定義できるが、削減可能な時間と成果物再利用の安全性を裏付ける証拠が不足している。
共通concurrencyだけでは、失敗したrunの終了後や別hostからの公開を保護できない。
この文書は調査結果と後続実装の分割案であり、公開・再開・設定変更の承認ではない。

調査日は2026-11-08（JST）。コードの基準は
[`b764d27b`](https://github.com/Yuto-24/NavMate/tree/b764d27b4c46dcd50b46909bebe17a91630d4fc5)。
[Issue #339 アプリ公開工程の棚卸し](https://github.com/Yuto-24/NavMate/issues/339)の完了条件を扱う。
現在の本番状態やv2.1.3公開後の復旧完了は、この調査では判定していない。

## 根拠と観測できたコスト

- [app_release.py](../scripts/static_ops/app_release.py): `prepare` / `publish`、`Operator.build` / `verify`、`Journal`。
- [build_app_release.sh](../scripts/static_ops/build_app_release.sh): 隔離環境内の候補依存関係・build・検証。
- [release_automation.py](../scripts/static_ops/release_automation.py): Actions用の排他確認・Release選択・report。
- [アプリ公開workflow](../.github/workflows/static-app-release.yml)と[MSM公開workflow](../.github/workflows/static-production.yml)。
- [PR #305 正式Releaseの自動公開](https://github.com/Yuto-24/NavMate/pull/305): 手動経路との排他、fresh rebuild、単調なversion更新、失敗時の停止維持を導入した判断。
- [公開実行41296549132のjob](https://github.com/Yuto-24/NavMate/actions/runs/41296549132/job/124818496178): GitHub jobs APIのstep時刻と公開ログを読み取りで確認。

| 対象実行の工程 | 開始→終了（2026-11-01 UTC） | 経過時間・結果 |
| --- | --- | --- |
| job全体 | 10:13:47→11:00:02 | 46分15秒、failure |
| prepare | 10:14:19→10:37:17 | 22分58秒、success |
| publish | 10:37:17→10:59:57 | 22分40秒、failure |

公開ログのprepareは`OK/build-test`、publishは`BLOCKED/canonical-verification`。
publish時のautomation・workflow・productionのmutationは`CONFIRMED`、approved_shaは`UNCHANGED`だった。
`production=CONFIRMED`はuploadコマンドの正常終了を意味し、canonical一致や復旧完了を意味しない。
Issue本文はv2.1.3の実配信確認を報告しているが、このrunのログだけで同じ受入を再証明できない。

この値は1回のstep全体の時間であり、MSM生成・依存導入・build・E2E・upload・照合の内訳は未計測。
`Journal.stage`には時刻がなく、子プロセス出力は`command`にcaptureされる。
prepared/freshのRun差、provider HTTP status、canonical内の失敗箇所も取得できたログでは不明。
publish時間をそのまま再buildの削減量とみなさず、過去の403やAnalytics挿入差分と原因を同一視しない。

## 現行工程と重複する検証の役割

| 工程 | 実行内容と目的 | 重複・コストの判断 |
| --- | --- | --- |
| prepare snapshot | source/current/tooling SHA、設定、canonical、Pages ID/設定/idle、live Rules・schema互換性を固定 | 可変の外部状態を読む。publish側の再読取は必要 |
| prepare build-test | 候補clone、現行feed復元、実MSM再取得・decode、隔離buildとE2E、独立inventory/private-material検査 | 公開前レビューの成立性を確かめる。全体22分58秒に含まれる |
| plan保存 | SHA、snapshot、prepare終了後の時刻、release/feed report digestを保存 | dist自体を単一の不変bundleとして認証する契約ではない |
| publish preflight | reviewed plan hash、30分以内のplan、snapshot、prepared inventory/reportと現在のfeed鮮度を再検証 | 待機中の改変・期限切れ・設定driftを拒否。古いprepareはfresh build前に停止する |
| pause / quiescence | automation=falseとworkflow disableをread-backし、停止後のsnapshotを比較 | 停止中に公開可能な状態を作る。新旧deployment IDの扱いは下記参照 |
| fresh-build-test | `fresh/`で`Operator.build`全体を再実行 | prepared distはuploadしない。上流Run・保持feed・時刻が変わり得るため同一計算とは限らない |
| pre-upload | fresh inventory/coverage、trusted Wrangler、停止状態・Pages ID/設定・Rulesを再確認 | 外部状態とuploadするbytesの最終照合。待機後にも必要 |
| upload | 最小upload directoryから既存Pagesへ公開 | コマンド成功と実配信の一致を分離する |
| canonical-verification | candidate release/catalog、root/manifest、missing asset、Pages identityを照合。変数・Rules・排他も再確認 | 配信がまだ旧版・部分反映・変換済みの場合に承認SHAを進めない |
| approved-sha / resume | SHAを更新・read-backし、`verify`を再実行、workflowをenable、元がtrueのautomationだけ復元 | SHA更新の前後で2回照合。再開前にも配信一致を要求する |

`Operator.build`は両段階で、現行feedの保持asset復元、25時間admissionとRun末尾までの
`--full-run`生成、Docker image build、候補wheel/pip/npm/Chromium導入、release/data/schema検査、
typecheck、static build、artifact tests、production E2Eを行う。
最後にtrusted toolingがfreshness hintを封入し、独立inventoryとupload contextを検証する。
Docker layerの再利用はあり得るが、実際のcache hitや各工程の時間は未計測。
同じSHAでもbase image tagや依存導入、feed bytesが同一とは証明されていない。

`unchanged`はpause前には同じsourceのMSM更新によるPages IDの変化を許容する。
pause後のfresh buildとupload準備ではdeployment IDも固定する。
`validate_feed`は生成30分以内・catalog寿命6時間・残存2時間以上・現在から24時間coverage・
7日以内のRun・全NPZのbytes/hash/decode/Runを要求する。planの30分条件だけでは代替できない。
本書の7日保持の記載は2026-11-08時点の説明として残しています。現行の保持ルールと運用については [MSM feed運用](static_production.md#msm-feedの手動更新) を参照してください。

#### E2E 成功後の成果物検査（v2.9.1）

2026-12-11 JST の [v2.9.1 公開 attempt 2](https://github.com/Yuto-24/NavMate/actions/runs/48583055702/job/149338040542)（候補 `1d529c70`）は、E2E 成功後に `build-test` で停止した。公開ログだけでは失敗したコマンドを特定できない。

合成成果物で、ビルド直後の検査は通るが、湿域データがあるとホストによる `freshness.json` 追加と公開用ディレクトリへのコピー後に旧 Node 検査が台帳を誤って拒否することを再現した。台帳は順序ではなく、ファイル名・サイズ・SHA-256 の一致を検査する。E2E 後の障害を調べるときは、ビルド直後の検査だけでなく、ホストが鮮度情報を加えた後の検査まで通す。当時の本番候補そのものを使った再現ではない。

### canonical検証の実際の範囲

アプリの`Operator.verify`は次を順に実行し、SHA更新後にも同じ列を繰り返す。

1. `wait_for_candidate.py`を最大300秒（外側commandは330秒）で実行。
   既定経路はrelease JSON全体の一致と、candidate inventoryに対するcatalog bytes/hash・鮮度を検査する。
2. `monitor`でcatalogを再取得し、残存時間・生成時刻などを確認する。
3. `/`と`/local/manifest.json`のheaders・本文、存在しないassetの404を検査する。
   rootだけは確認済みAnalytics単一挿入の厳密な例外がある。
4. Pagesの成功deploymentのcommitとproject設定digestを確認する。

**release内の全inventory一致と、全ファイルをHTTPで再取得して照合することは異なる。**
アプリ経路は`--verify-payloads`を渡しておらず、配信NPZ全件の取得・decodeは行わない。
MSM workflowは[Issue #362の公開後検証](https://github.com/Yuto-24/NavMate/pull/363)で追加された
`--verify-payloads`を使用する。この差をアプリ経路にも適用済みとは扱わない。
[既存runbook](static_operations.md#wsl-からのアプリ更新-prepare--publish)の「release 全 inventory」は
この区別を明記していないため、本調査では上記コード上の範囲を採用する。
アプリへのpayload検証追加は別の動作変更として判断する。

## 2026-11-22: 承認済みアプリとAIP検査の配布形式不一致

MSM更新では、承認済みアプリを固定したまま、mainの独立した検査ツールを使う。
[PR #480](https://github.com/Yuto-24/NavMate/pull/480)でAIP参照データの生成と必須検査を追加した後、
本番v2.5.2の成果物には `mapReference` がなく、
[更新Run 44915593724](https://github.com/Yuto-24/NavMate/actions/runs/44915593724/job/136880657554)から
[確認した8回目のRun 44972955614](https://github.com/Yuto-24/NavMate/actions/runs/44972955614/job/137056739574)まで、
候補のブラウザテスト成功後に `Missing or mismatched AIP reference manifest` で停止した。
旧アプリの生成処理と新しい検査ツールの組合せが原因であり、気象Runの再取得では解消しない。

修正ではMSM workflowが `--expected-commit` に承認済みSHAを渡し、検査器が成果物のSHAと照合する。
旧形式を受け入れる対象は、確認済みのv2.5.2
(`ab26080419f1a375db786b045c43aca828b02d7c`) のcleanな本番成果物に限定する。
`mapReference` とAIPファイルが両方存在しない場合だけ互換対象とし、壊れた参照や残存ファイルは拒否する。
通常のbuild・アプリ公開検査はAIPを必須とし、inventory・Localのハッシュ・気象の検査も維持する。
未公開のmainにも同じ版番号が残るため、版番号や成果物自身の申告だけでは旧形式と判定しない。

`test:static-artifact` で、旧形式を実CLIへ渡す更新経路、期待SHAの不一致、
同じ版番号の新コミットからのAIP全欠落、壊れた参照、気象失効を検証する。
ローカルの互換性検証と、本番MSMの公開・鮮度回復は別の結果として扱う。
この記録は上記障害に対する観測と修正範囲であり、本番復旧の受入記録ではない。

## source CI再利用（Issue #460）

2026-11-21の実装判断。通常の新アプリ昇格では、アプリSHAの成功CIを確認してからbuildへ進む。
CIが未成功・取得不能の場合は昇格だけを保留する。Localは配信中SHAの天気更新を先に処理し、
Staticはfeed停止前のpreflightで終了する。停止後に別の障害が起きた場合の復旧条件は既存どおり。
承認済みの手動公開・復旧例外と、GitHub Release publisherは変更しない。

| 検査 | 再利用条件／再実行する理由 |
| --- | --- |
| 独立したWeb型検査 | 同じアプリSHA・package/lock・Node/npmの完全な版・OS種別/CPU構成を照合して再利用。検査定義もtoolingと一致する必要がある |
| 配布物検査器の単体テスト | 上記に加えGitの版も照合。fixtureを検査するsourceテストであり、実際の配布候補の検査とは異なる |
| Pythonのrelease・data・schema・Localのversion検査 | インストール済みPython依存関係や生成物の同等性を今回のWeb inventoryでは保証しないため再実行 |
| Static build内のtsc、fresh rebuild | 配布前に生成するファイルを含むため維持。独立したtypecheckを省略してもbuild内のtscは実行する |
| 候補Static E2E・実成果物hash/manifest/identity・実feed | 生成bytes・Run・coverage・freshnessを対象に常に実行 |
| 設定・Rules・停止制御・競合・公開前後照合 | 変化し得る外部状態を対象に常に実行 |

GitHubの `test.yml` からアプリSHAに一致する最新push Runを選び、最新attemptの
`release-sources`・`pytest`・`web`・`local-browser`・`account-sync`・`ci-required`の成功と、
Webのinstall・型検査・単体テストstepの実行成功を確認する。PRのgreenやtooling SHAで代用しない。
最新attemptに必要なjobがない場合も昇格を保留するため、失敗jobだけの再実行で一部のjobしか
記録されないときは、同じSHAの全jobがそろうattemptが必要になる。

省略には、そのRun/attemptの `source-ci-web-*` artifactを追加で照合する。
GitHub側のdigest、artifact内のSHA/Run/attempt、workflowと記録スクリプトのhashを確認し、
候補の通常の `npm ci` 後に実行環境を比較する。artifact内のコードを実行せず、小さいJSONだけ読む。
記録の作成時と再利用時にはGitの作業ツリーも照合し、同じHEADでもsourceが変更されていれば再利用しない。
workflow変更後に古いLocal updaterを使う場合、定義が一致するまで検査を再実行する。
artifactの欠落・期限切れ・取得不能・環境差は再実行への切替条件であり、無条件な省略にはしない。

Staticの既存timingには `source-ci`、`source-typecheck-reused`、
`source-artifact-tests-reused`を追加した。再利用markerの時間は省略した検査の所要時間ではない。
残る `source-validation`・`static-build`・`artifact-tests`・`e2e` と分けて読む。
Localは `source_ci` にRun/attemptと確認時間、`source_checks` に省略対象、
`validation_phase` に残る検査・build・E2Eの時間と成否を記録する。
省略による差分を比較する際は、同じ候補・環境で再利用あり／なしを比較し、
feed取得やcache条件の違いを短縮効果に含めない。

オフライン回帰は、CI欠落・cancel・通信障害下の配信保持と配信中SHAの天気更新、
切替直前のCI失効、環境不一致による再実行、実際のbuild shellの省略／再実行分岐を対象とする。
合成証拠によるテストを本番受入や実測短縮率として扱わない。
統合後のLocal観測は次節に記録し、Static本番の受入とは分ける。

同日の隔離Local updater imageで、同じsourceとimage内のlock済み依存関係を使って各1回測定した。
独立typecheckは0.363秒、配布物検査器の単体テストは0.795秒、再利用入力の照合はそれぞれ
0.078秒／0.071秒だった。GitHub通信・fresh build・feed取得・E2Eを含まないsourceコマンドの測定であり、
公開全体の短縮ではない。build内のtscは残り、artifact取得のコストも増えるため、
この測定だけでは更新全体が速くなったとは結論しない。

同日に既存main SHA `5bdbb1e4` の[成功Run 44779930976](https://github.com/Yuto-24/NavMate/actions/runs/44779930976)
を実APIで一度照合し、Run/attempt・必要job/stepの成功を確認した。この旧Runには新しいWeb inventoryが
ないため再利用不可となり、ローカル検査へ戻る判定も確認した。新inventoryのHosted受渡しは
2026-11-21時点では未確認だった。


### Local実運用受入と時間比較（2026-11-23 JST）

Local Updater自身による実inventory取得、条件を満たす型検査の再利用、実配信への更新を確認した。
Static本番の受入は未実施であり、[#460 source CI再利用](https://github.com/Yuto-24/NavMate/issues/460)はOpenを維持する。

対象はアプリ・toolingとも `069d096aba2b994c58077176ae255da57fffac9d`、
[push CI Run 45033033871](https://github.com/Yuto-24/NavMate/actions/runs/45033033871)のattempt 1。
artifact `14758527958` のZIP digestは
`7bc7262940a836144b3b48488351265abaafeedda591b6d512843aa690f47d24`だった。
稼働していたUpdaterは再利用処理の導入前のイメージだったため、同じSHAから再buildした。
既存の `compose.local.yaml`・`compose.local-shared.yaml` と両env file、配信・state volumeを維持した。
利用者が承認した既存gh認証は、受入プロセスの標準入力から一時的に渡し、
ファイル・イメージ・Compose設定へ保存せず、候補buildへも引き継がなかった。

Node `v24.22.3`・npm `11.19.1`・Linux/x64・package/lock・検査定義が一致し、
`source_checks.reused` に `typecheck` が記録された。
GitはCIの `2.56.1` に対してLocalが `2.39.5` だったため、`test:static-artifact` は再実行した。
一部の検査が再利用できることを、全検査の省略理由にはしていない。

実配信への更新は、現在と同じSHAを既存の `Updater.attempt("main", ...)` で再buildしたもの。
新SHAを自然検出する周期の観測ではない。全体240.239秒で、候補E2Eは11件成功した。
取得時と切替直前にsource CIを確認し、feed・実成果物・identity/configurationの検査を通過して
配信ポインタを切り替えた。HTTPで `release.json` の配信bytes一致、`index.html`・
`local/manifest.json`・MSM catalogのhash一致を確認した。Runは `20261122090000`、
MSMの失効時刻は2026-11-23 06:41 JST。全229ファイルのHTTP再取得や実端末の保存・同期受入は行っていない。

#### 同じ入力からの比較

比較は同じUpdaterイメージ、候補SHA、設定、気象Runと予報開始時刻
`2026-11-22T15:00:00Z`を使い、両実行を始める前に同じpip/npm/MSM cacheと配信物をコピーした。
既存の排他lockを保持し、比較用のstate・配信先で既存の更新処理を順番に実行した。
気象producerには既存の `--start`・`--expected-run` を両側に追加し、Runが変化したら失敗させた。
配信中の実候補は比較で切り替えない。コピーの準備時間は更新時間に含めない。

再利用なし側でも実CI・inventoryの取得照合は同じように実行し、比較用の呼出し側でinventoryを
`None`にして既存の再実行分岐を選んだ。再利用あり側は取得結果をそのまま使った。
これは検査省略の効果を比較するための制御であり、CI取得自体を持たない旧版との比較ではない。

両側とも候補E2E 11件、配布物検査器35件と残る全gateを通過した。
初期MSM cacheは両側とも21,460,280,781 bytes。生成後の気象asset集合
（Run・SHA-256・bytesのソート済みリスト）のdigestも両側で
`7bef49da8abf02d1310682bab5cb855e4869fc83b51be028cd1bcbf325e3ae1d`と一致した。
catalogの生成・失効時刻は各更新の実時刻であり、時刻を偽装した比較ではない。

| 工程（秒） | 再利用あり | 再利用なし |
| --- | ---: | ---: |
| source CI取得・切替直前の再確認 | 5.680 | 5.469 |
| 再利用入力の照合 | 0.328 | — |
| 独立typecheck | 省略 | 0.415 |
| Pythonのrelease・data・schema・version検査 | 1.239 | 1.091 |
| 気象生成 | 18.437 | 16.841 |
| 気象再検査（build前・切替前） | 19.238 | 19.288 |
| fresh build（内蔵tscを含む） | 6.416 | 6.215 |
| 配布物検査器の単体テスト | 1.367 | 2.516 |
| 候補E2E | 132.977 | 133.078 |
| 実候補のcheck:static | 0.515 | 0.515 |
| その他（install・clone・copy・切替・cache整理等） | 11.889 | 10.066 |
| 更新全体 | **198.086** | **195.494** |

再利用あり→なしの順で各1回測定した結果、全体は再利用あり側が2.592秒長かった。
独立typecheckの省略は成立したが、今回の観測から更新全体の短縮は確認できない。
初期のアプリcacheは揃えた一方、OSのpage cache・外部通信時間・ホスト負荷は固定していない。
気象生成、install、E2E等にも実行差があるため、全体差を検査再利用だけの因果効果や恒常的な
性能差と解釈しない。実配信への240.239秒の更新は比較前のcache条件が異なり、この比較対には含めない。

計測は既存の `source_ci`・`validation_phase` と、比較用呼出し側で測った `run`・`attempt` の経過時間を用いた。
比較準備の最初の呼出しはコピー側の配信ポインタ形式が不正でbuild前に拒否された。
ポインタを既存形式へ修正して未使用cacheから再開し、この失敗を表の成功更新時間には含めていない。

#### 常設運用と次回正式リリースの残件

受入用の認証は検証後に外し、元のCompose 2ファイルだけで通常Updaterを再起動した。
設定hashは更新前と一致し、新イメージ `622627b9c7c0` でhealth成功・エラーなしを確認した。
認証なしの自然なweather確認は `web_inventory: false`・`weather_unchanged` で終了した。
これは新Runの生成を伴う更新成功の証拠ではない。常時再利用するには、運用手順どおりActions read専用の
認証情報をUpdater専用env fileへ設定する必要がある。認証がない通常運転では、
artifactを取得できない検査を再実行する。今回の一時認証を常設設定として扱わない。

次回の正式リリースでは、Static側でそのアプリSHAのinventory受渡しと実際の再利用判定を確認する。
同時にfresh build、候補E2E、実feed・成果物hash/identity、設定・Rules・停止制御・競合、
公開前後の照合を維持し、prepare/publish全体と残る各工程の時間を記録する。
今回Static本番のRelease・公開設定は変更しておらず、これらの受入が終わるまでIssueをCloseしない。

## build-onceの判断

**現時点では採用を保留し、再buildを維持する。** 単に`fresh`を`prepared`へ置換しない。
成立させるには、レビュー対象とupload対象が同一の変更不可bundleであることを、trusted toolingで
独立に確かめる必要がある。必要な対応関係はsource SHA/version、tooling SHA、build環境identity、
公開設定digest、dist全inventory、feed report digest、Run/coverage/生成・失効時刻である。
候補コードが作った自己申告やdigestだけでは、隔離境界やartifactの検査を代用しない。

| prepare後の変化 | build-once案でも必要な扱い |
| --- | --- |
| 変化なし・待機あり | bundleを再hashし、現在時刻でfeedを再検証。snapshot、Rules、排他、公開対象、upload直前・公開後gateを維持 |
| planが30分超、改変、source/tooling/設定/Rules/schemaの変化 | 再利用不可。新しいprepare・digestと適切な人手レビュー／stable-release policy判定が必要 |
| catalog生成30分超、残存2時間未満、coverage不足 | 再生成が必要。timestampやfreshness hintだけの更新は禁止。feedを変えれば同じbundleではなくなる |
| 上流に新Run | 現行appは同Run再取得を許すが、fresh buildでは新Runを選ぶ可能性がある。既存bundleを使う場合のRun採用基準を明示して合意するまで現行維持 |
| 同SHAのMSM公開が進行 | 最新保持feedとdeployment identityを再評価。古いbundleが新しい予報を巻き戻す扱いを決める必要がある |
| pause後のdeployment変化・別operatorの介入 | uploadを止めて再棚卸し。再利用や追加retryで競合を隠さない |

アプリ部分だけ再利用してfeedを再生成する案も、現状では統合distの再封入と検証が必要。
どのE2Eを再実行するかは、変更された入力とテストが保証する契約から決める。

## MSMの配信分離を見送る判断（2026-12-28）

[Issue #270 MSM配信分離の評価](https://github.com/Yuto-24/NavMate/issues/270)では、2026-12-28 08:31 JSTの本人承認（Slack #270）により、MSMの配信分離を見送り、現行の一体配信を維持する。2026-12-27の[隔離比較](#msm配信の隔離比較2026-12-27)では分離案の10工程の合計が平均約9.23秒短く、ローカルHTTP PUTの受信本文が約1.48 MB（0.415%）少なかった。ただし各案2回の計測であり、本番での短縮効果と実転送量は未測定のため、別配信の経路、世代整合性、復旧、無料枠管理の追加負担を正当化できない。

アプリ側のAIP検査条件が変わるとMSM更新も止まるリスクは、一体配信のまま軽減できる。[Issue #749 定期公開時のAIP意味検査再利用](https://github.com/Yuto-24/NavMate/issues/749)は終了し、[PR #752 定期公開時のAIP意味検査再利用の実装](https://github.com/Yuto-24/NavMate/pull/752)は`main`へマージ済みである。アプリは引き続き再ビルドする。定期公開と自動補完公開では、アプリの同一性とActionsの検査証跡を確認できた場合に限り、`main`側のAIP意味検査の合格結果のみを再利用する（[検査結果の再利用条件](static_operations.md#reusing-aip-verification-on-scheduled-publishes)）。証跡不備があれば再検査し、不合格時は停止する。MSM検証は継続する。

以下の観測と隔離比較はPR #752の適用前に行った。実配信での検査結果の再利用は別Issueで確認する。

## MSMの配信分離の評価（2026-12-26）

この時点では配信分離の採否を保留した。直近8回の公開で静的ビルドは総所要時間の約1.67%、気象以外のファイルは変更容量の1.87%だった。一体配信の観測値だけでは、分離した場合の削減量や障害時の挙動を判断できない。両案の実測は翌12月27日の[MSM配信の隔離比較](#msm配信の隔離比較2026-12-27)を参照する。

[Issue #270（MSMデータのアプリ本体からの配信分離の評価）](https://github.com/Yuto-24/NavMate/issues/270) の調査基準は 2026-12-26 UTC の `main` `cb9bd03718a74014cba8d28d7ed196cf928f195f`、アプリ版数 `2.10.2`、`STATIC_APPROVED_SHA` `f969adaf8c325379e156136cfab62cc18863fde4`。

### 直近7日間の実行実績

2026-12-19 13時25分00秒 UTC から 2026-12-26 13時25分00秒 UTC までの7日間に `static-production.yml`（`attempt 1`、期間中はツールの版数混在あり）は79回起動した。内訳は次のとおりである。

- 公開確認完了（`Verify canonical deployment and fresh catalog` 成功）が46回
- 生成ジョブのスキップが22回（[Run 51934187348](https://github.com/Yuto-24/NavMate/actions/runs/51934187348) など）
- アップロード前の失敗が11回

Actions runs API とジョブメタデータから集計した所要時間は、公開確認が完了した46回のみを対象として最小 1,240秒、中央値 1,707秒（28分27秒）、最近傍順位法による p95 が 2,213秒、最大 2,217秒だった。この所要時間は Run の `created_at` から `updated_at` までの秒数であり、Run 作成から `preflight` ジョブ開始までの待機時間を含む。

公開成功46回における主要工程の個別中央値は、復元と生成が 711秒、ブラウザ試験や依存関係の導入を含む隔離ビルドとテストが 320.5秒、E2E後の検証・再確認ゲートとステージングの合算が 413.5秒、ゲート込みのアップロードが 65秒、正規URLの公開確認が 47秒である。

### 直近8回の公開差分とビルド比率

同じ承認済みアプリSHAで公開確認まで完了した直近8回について、基準となる直前公開 [Run 51781689087](https://github.com/Yuto-24/NavMate/actions/runs/51781689087) を含む9回分の `release.json` を Wrangler ログ上の URL から取得した。
パス別の SHA-256 が直前デプロイから変化した新規・更新ファイルを集計した。`freshness.json` 追加前のビルド時点合計と混同しないよう公開済みスナップショットを基準とし、自身を一覧に含めない `release.json` 自体は差分から除外している。

非MSMの変更量は `STATIC_APPROVED_SHA` が同一でも毎回8ファイル・11,661,068 B（8回合計 93,288,544 B）だった。MSM（`weather/msm/` 配下、WXを含む）の8回合計変更量 4,887,930,460 B と比べると、非MSMは変更バイト総量の 1.87% にとどまる。

下表の `build:static` 概算秒数は `build:static` 開始から `test:static-artifact` 開始までの npm タイムスタンプ差であり、気象データの同梱処理を含む。

| Actions Run | 全体（秒） | `build:static` 概算（秒） | MSM変更量（B） | Wrangler 送信（件） | 再利用（件） |
| --- | ---: | ---: | ---: | ---: | ---: |
| [51805568070](https://github.com/Yuto-24/NavMate/actions/runs/51805568070) | 1,419 | 24.13 | 640,072,988 | 170 | 897 |
| [51824792347](https://github.com/Yuto-24/NavMate/actions/runs/51824792347) | 1,369 | 26.89 | 596,678,001 | 123 | 1,007 |
| [51847306511](https://github.com/Yuto-24/NavMate/actions/runs/51847306511) | 1,681 | 26.97 | 519,810,216 | 119 | 891 |
| [51869484996](https://github.com/Yuto-24/NavMate/actions/runs/51869484996) | 1,534 | 23.65 | 642,419,211 | 168 | 842 |
| [51888534927](https://github.com/Yuto-24/NavMate/actions/runs/51888534927) | 1,705 | 27.02 | 648,025,775 | 170 | 897 |
| [51907919452](https://github.com/Yuto-24/NavMate/actions/runs/51907919452) | 2,024 | 25.71 | 582,876,261 | 125 | 885 |
| [51928485880](https://github.com/Yuto-24/NavMate/actions/runs/51928485880) | 1,407 | 24.25 | 525,059,283 | 119 | 891 |
| [51949641848](https://github.com/Yuto-24/NavMate/actions/runs/51949641848) | 1,703 | 35.76 | 732,988,725 | 174 | 893 |

8回の総所要時間 12,842秒のうち、`build:static` 概算は合計約 214.4秒（1.67%）、隔離ビルドとテスト工程全体は合計 2,372秒（18.47%）だった。分離後も気象データとアプリの互換性検査が必要で、この時間をすべて短縮できるとは限らない。

Wrangler の処理件数は8回合計で新規 1,168件、再利用 7,203件だった。

最終回（[Run 51949641848](https://github.com/Yuto-24/NavMate/actions/runs/51949641848)）の `release.json`（SHA-256 `a8be8e2883b785c60322a3df9b8b0c900f9abfde914a262307cbd75a5ed9f53a`、単体 212,079 B）は 1,067ファイル・4,241,310,310 B（うちMSM 893ファイル・4,209,853,049 B）を記録している。直近8回の最大ファイル数は `release.json` 込みで 1,131件、最大単一ファイルは WX NPZ の 20,563,803 B である。

### 失敗の内訳と公開後の挙動

7日間のアップロード前失敗11回はいずれも気象データの取得・検証に関わる工程で起きた。

- 事前確認が9回（新しいRunがなく残り2時間未満または失効が5回、公開済み最新Runの全ファイルを上流で確認できなかったものが3回、[Run 51240607360](https://github.com/Yuto-24/NavMate/actions/runs/51240607360) のタイムアウト1回）
- 復元と生成での HTTP 520 が1回（[Run 51356624191](https://github.com/Yuto-24/NavMate/actions/runs/51356624191)）
- 公開直前の上流ファイル一覧の検証失敗が1回（[Run 50554024311](https://github.com/Yuto-24/NavMate/actions/runs/50554024311)）

公開成功同士の `updated_at` 最大間隔は [Run 50601963378](https://github.com/Yuto-24/NavMate/actions/runs/50601963378) から [Run 50709595667](https://github.com/Yuto-24/NavMate/actions/runs/50709595667) までの 17時間11分27秒だった。その途中の 12月20日 20時19分 UTC に実行された `static-monitor`（[Run 50675033313](https://github.com/Yuto-24/NavMate/actions/runs/50675033313)）が 14時31分 UTC 期限の失効を検知した。公開間隔から利用者の計算が停止した時間は判断できない。

公開前の失敗では既存配布がそのまま維持される。公開後の確認失敗では配信先がすでに切り替わっている可能性があるため、自動では切り戻さない。

### 測定の限界と無料枠の条件

今回の集計には次の限界がある。

- 所要時間には Run 作成から `preflight` ジョブ開始までの待機時間が含まれ、Run が作成されるより前の遅延は測定対象外となる
- Wrangler の実転送バイト数やブラウザへの配信トラフィック量は未計測
- 過去の個別デプロイ URL は時間経過で失効する場合がある
- Cloudflare 実アカウントの契約枠・実績・残量（[Issue #281（無料枠と課金状態の無人監視）](https://github.com/Yuto-24/NavMate/issues/281)）は未確認である

公式仕様上の無料枠は次のとおりである。

- [Cloudflare Pages の制限](https://developers.cloudflare.com/pages/platform/limits/)における Free プランの上限は 20,000ファイル、1ファイル 25 MiB、月500ビルドであり、今回の最大値はファイル数で上限の5.7%、単一ファイルサイズで78.4%だった
- [Direct Upload の仕様](https://developers.cloudflare.com/pages/get-started/direct-upload/)からは、CI からの直接アップロードが月500ビルド枠を消費するか否かを断定できない。[無料枠の運用条件](static_production.md#無料枠の運用条件)の計画値は3時間間隔31日の248回にアプリ更新20回を加えた月268回である
- 静的配信自体は無料・無制限であり、この経路に Functions を加えると [Pages Functions の料金仕様](https://developers.cloudflare.com/pages/functions/pricing/)により Workers Free の日次 100,000件枠を共有する
- [GitHub Actions の課金仕様](https://docs.github.com/en/billing/concepts/product-billing/github-actions)上、公開リポジトリの標準 `ubuntu-latest` は無料である

### 配信分離の価値と必要な運用要素

配信分離の価値は、11月22日にアプリ側の AIP 検査の不一致でMSM更新が8回停止した事例（[PR #487（AIP不整合による公開阻害への対処）](https://github.com/Yuto-24/NavMate/pull/487)）のようなアプリ固有故障の切り離しと、気象更新時の再ビルド削減にある。なお [PR #717（アプリ配備時の公開済み気象データ再利用）](https://github.com/Yuto-24/NavMate/pull/717) はアプリ配備時に条件を満たす気象データを再利用する。定期MSM更新では引き続きアプリを再ビルドする。

分離後も以下の条件を満たすには、二つの配信先にまたがる運用が必要になる。

- 同一 origin 上の `/weather/msm/` を保つ配信経路
- アプリ公開と気象更新の独立した承認、承認済みアプリ SHA の固定
- アプリと予報データ形式の互換性管理
- `catalog`・NPZ・鮮度情報の一括切替と、Run・ハッシュ・期限・coverage の検証
- 双方の監視・復旧・切り戻し手順と、追加経路を含む費用管理

今回の失敗11件で止まった気象の取得・検証は分離後も残る。最大のWXファイルも同じ上限の配信先に移すだけでは小さくならない。

## MSM配信の隔離比較（2026-12-27）

アプリとMSMを毎回まとめて構築するA案と、検査済みアプリを固定してMSMと統合台帳だけを更新するB案を比較した。B案では構築時間が平均5.986秒短くなり、アプリ7件分の送信を省けた。AIP検査条件の変更時にB案で更新を継続できるかは、固定アプリの初回検査結果を再利用できるかに依存する。

### 試験条件

- 対象リビジョンは2026-12-27の本番承認済みアプリ `f969adaf`（v2.10.2）と `main` `68770e69`。
- 公開データ取得後にDockerの `--network none` で隔離し、同一ローカルイメージ（Python 3.12.16、Node 24.24.0、アプリと同一のnpm lock、オフライン化したブラウザ依存、ダミー設定）と同一マシンでA1、B1、B2、A2の順に実行した。各回で同じ検査済み初期アプリへ戻し、アップロード先もloopbackに限定した。
- 連続する二つの公開に対応するActions Run [52074907902](https://github.com/Yuto-24/NavMate/actions/runs/52074907902) と [52107041504](https://github.com/Yuto-24/NavMate/actions/runs/52107041504) のデータから、12月27日03 UTCの予報だけを含む初期状態と、03・06 UTCの予報を含む更新後の状態を作った。風NPZは49件から98件へ増やし、対応WXもコピーした。元の生成時刻と失効時刻を維持し、`catalog.assets` だけ抽出した。
- 復元は `operations.restore` と `restore_wx` を実行し、ダウンロード済みの新feedをそのまま使って再生成は省いた。`validate_feed` は生成レポート相当の入力（新Run 06、`full_run`、`valid_start` 12 UTC、判定基準時刻12:20 UTC）を再構成して計3回実行し、ハッシュ、領域、24時間分と予報終端までのカバー範囲を検査した。公開先の読み戻しは実時刻で行った。
- Actions待ち、最新Run探索、上流GRIB取得・変換、依存導入、初回構築は計測外とした。
- 各回で既存Playwright `static-production.spec.ts` から、実予報による計算・保存・再読込・取得失敗時のNAV LOG保持の1ケースをChromiumで実行した。全E2Eは含めていない。

### 同じ処理を使った範囲

両案で共通の検査と更新経路を揃え、差分をアプリの扱いと生成手順に絞った。

- 両案とも `publication_gate` の成果物検査、`freshness.write`、`preflight_feed.require_newer_candidate`、`local_runtime.pointer`、`freshness.canonical` を共通実行した。風NPZは全件再取得を行い、WXの全件再取得は対象外とした。読み出し先はloopback HTTPへ差し替え、本番の認証情報、TLS、CDNの検証は対象外とした。
- A案は毎回 `npm run build:static` と `68770e69` の `check-static.mjs` を実行し、一体の成果物をステージングした。
- B案は初回検証済みの固定アプリをハードリンク参照し、`f969adaf` の `scripts/prepare_local.py` から気象部分のみを実行した。アプリSHA、設定、非気象ファイル台帳を初期版と照合し、AIPの意味検査は初回のみ、毎回はバイト検査とした。`/release.json` は気象台帳込みで更新し、鮮度情報と同一世代に保つ試験専用の仮定を置いた。
- 比較計測中は両案とも全体を1ディレクトリとして提示した。B案の独立ルートに関する別試験は後述する。

### 工程時間とアップロード容量

実測の詳細は[計測値](evidence/issue-270/isolated-ab.json)を参照する。表の単位は秒、参照の切替のみミリ秒で示す。合計は各工程の表示用の丸め前に秒単位で集計した。

| 工程 | A1 | B1 | B2 | A2 |
| --- | ---: | ---: | ---: | ---: |
| 旧予報の復元 | 0.418 | 0.456 | 0.310 | 0.289 |
| 生成済み予報の検査 | 13.689 | 13.016 | 13.175 | 13.111 |
| アプリのビルドまたは気象の組み立て | 7.194 | 1.098 | 0.956 | 6.831 |
| Chromiumでの計算・保存・復旧確認 | 15.216 | 12.758 | 12.654 | 12.790 |
| 鮮度情報付与・台帳照合・予報の再検査 | 15.447 | 14.237 | 13.461 | 14.048 |
| 配置準備と再検査 | 15.580 | 14.814 | 15.354 | 15.539 |
| 直前の配置内容と新Runの確認 | 1.243 | 1.167 | 1.165 | 1.193 |
| 差分の選別・送信・受信時照合 | 0.564 | 0.432 | 0.409 | 0.453 |
| 参照の切替（ms） | 0.190 | 0.140 | 0.110 | 0.120 |
| 公開先の読み戻し | 0.645 | 0.360 | 0.323 | 0.346 |
| 合計 | 69.996 | 58.338 | 57.807 | 64.601 |

10工程の合計所要時間はA案平均が67.299秒、B案平均が58.073秒で、平均差は9.226秒となった。実行順を反転した2組を比較すると1回目の差は11.658秒、2回目の差は6.794秒であり、ビルドまたは気象の組み立て工程の平均差5.986秒（A案平均7.013秒、B案平均1.027秒）とは区別する。ブラウザ確認や共通検証の工程にも実行ごとのばらつきが含まれるため、本番全体の短縮時間はこの差からは分からない。

アップロード容量はローカルHTTP PUTの受信本文合計で計測し、直前と同一パスかつバイト数とSHA-256が一致する項目は再送せず、新規および変更分のみを送信した。両案とも全回で `weather/msm/` （WXおよび鮮度情報を含む）の116件、400,145,648バイトがパスとSHA-256で一致した。

毎回の送信は気象分354,979,086 Bと統合 `release.json` 54,587 Bを含んだ。A案は118件で356,512,746 B、B案は111件で355,033,673 Bだった。A案のみアプリ7件（HTML、JS、wheel、ローカル台帳）1,479,073 Bを追加送信しており、B案の送信容量は0.415%少なかった。Wranglerのプロトコルや再利用判定、ヘッダ、圧縮、本番転送、ブラウザ取得量は未測定である。

### AIP検査の故障と復旧

時間計測の後、A1とB1の成果物を用いて故障および復旧の追加実験を行った。A案は全体を一括配信し、B案は固定アプリと独立した別ディレクトリへ `/release.json` と `/weather/msm/` だけを配置して同一のローカルoriginで振り分けた。B案で03 UTCから06 UTCへの更新に成功し、既存のChromium試験でも実予報を用いたNAV LOG計算、保存と再読込、予報取得失敗時の保持がすべて成功した。

| 試験内容 | 結果 | 限界と未決事項 |
| --- | --- | --- |
| AIP検査条件の厳格化（[PR #487 AIP検査の互換性修正](https://github.com/Yuto-24/NavMate/pull/487) を参考に、最新 `check-static` 検査器のコピーへ `mapReference.format===2` 必須を追加） | 当該検査器はA案・B案とも拒否した。A案はこの検査が必須のため公開前で停止した。B案は初回合格済みの固定アプリを照合する分担とすれば新検査器に依存せず更新を継続できた。B案でも毎回同じ検査を行う構成なら停止する。 | AIP検査条件の変更が安全上必要な場合に、初回認定をいつ失効させるかは未決。 |
| 改ざんと不正データの検出 | AIP実ファイルの改変は両案とも台帳照合で拒否した。風カタログの `schema_version=9`、区画1件欠落、NPZ同サイズ1バイト破損、期限超過、同一Run、逆行も両案で拒否した。B案は承認SHAと設定の差替えも拒否した。 | 将来追加されるすべての形式に対する互換性は保証されない。 |
| 切替時の並行取得と世代跨ぎ（ローカル参照を100回入れ替え、`release.json`、`catalog.json`、`freshness.json` を並行で各80 GET） | 両案とも240件すべてで旧または新の完全なバイト列を返した。ただし複数のHTTPリクエストをまたぐ原子性はなく、旧catalog取得後の切替で旧先頭NPZは両案とも404となった。旧03 UTCの風49件は更新後の同じ03 UTCでもハッシュがすべて異なり、旧catalogと新releaseの照合は拒否された。 | 旧世代をディスクに残しても配信継続にはならない。必要な保持方針は未合意で、CDN環境も未検証。 |
| 公開後欠損の検出と切戻し（切替後にNPZ1件を欠損させ404を検出） | 切替済みのまま停止した。試験時刻12:20 UTCに対し旧配信の期限13:28 UTCは残り2時間未満のため監視条件により復旧先から除外された。両案とも欠落前の検査済み06 UTC世代へ明示的に参照を戻し、全風NPZ照合に合格した。 | 自動復旧と本番操作は行っていない。 |

### 保守と無料枠

本番で既存処理を再利用する場合の変更候補を整理した。本番改修や設定変更は行っていない。

- A案の追加変更は0件となる。
- B案の変更候補は3件ある。固定アプリの認定、検査分担、公開と切戻しの排他を担う `.github/workflows/static-production.yml`、`scripts/static_ops/publication_gate.py`、`scripts/static_ops/app_release.py` が対象となる。
- B案の再利用と回帰確認候補は4件ある。統合台帳と鮮度、全件確認と復元に使う `scripts/static_ops/freshness.py`、`scripts/static_ops/operations.py`、`scripts/static_ops/check_candidate.py` と、鮮度情報を扱う `services/msm-trigger/worker.ts` が対象となる。
- 同一originでの `/weather/msm/` と `/release.json` の振分け、監視と復旧、権限や設定の運用費用が別途必要になり、実装総数は未定である。

無料枠の消費は配信経路の仮定ごとに確認した。

- Cloudflare Pagesの `_redirects` だけで別ドメインをproxyできない（[Cloudflare Pages Redirects](https://developers.cloudflare.com/pages/configuration/redirects/#proxying)）。
- A案の静的リクエストは無料無制限となる。
- B案でFunctions経由を使う構成は仮の一例であり、この場合はWorkersと日10万件の枠を共有する（[Cloudflare Pages Functions Pricing](https://developers.cloudflare.com/pages/functions/pricing/)）。
- 今回の `freshness.canonical` 1回は `release.json`、`catalog.json`、`freshness.json`、風NPZ 98件で計101 GETとなる。
- [本番の公開例（2026-12-26、Run 51949641848）](https://github.com/Yuto-24/NavMate/actions/runs/51949641848)の735件では738 GETとなり、この確認を1日24回、全件Functions経由と仮定すると日17,712 GETになる。
- 監視、再試行、利用者アクセス、他用途の消費は別途発生し、実残量は不明である。
- 両案で同じPagesを使う場合、単一ファイルの上限は25 MiBのまま。月間の配置回数からビルド枠の実消費は判定できない。

### 独立調査との照合

同じ依頼文と条件で独立調査を5件（並列3件、続いて2件）実施した。実測は担当者が各案2回行った。5件はいずれも、7日間の失敗11件が気象側に集中したことと再ビルドの時間比率から一体配信の維持を推奨した。統合台帳と気象の同時切替が必要である点、AIP再検査を残せば障害伝播も残る点は共通していた。

同一originの実現方法とWXの形式互換性は調査ごとに検討範囲が異なった。今回はローカルHTTPで配信先を振り分け、両案とも固定対象のアプリ版が同梱する従来形式のWXに揃えた。`main` 側の地域別WXを含む生成物をそのまま配信する場合の互換性は未検証である。

## 共通concurrencyで置換できる範囲

**現在のconcurrencyを維持し、variable停止・workflow disableは削除しない。**
同じrepositoryの両workflowは`static-production`、`cancel-in-progress: false`、`queue: max`を使う。
最大100件のpendingを保持し、超過分はcancelされる。待機開始順とdispatch順は同じとは限らないため、
順序に依存せず開始後にsource/versionを再判定する。
根拠は[GitHubのconcurrency仕様](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency)。

| 起動経路・状態 | 現行の保護と置換の限界 |
| --- | --- |
| 同group内のapp/feed Actions | workflow全体を直列化。ActionsOperatorは自身が実行中のtrusted workflowであることを確認し、後続pendingを許す |
| schedule・手動dispatch・外部triggerから同feed workflowへ | group内では直列化される。外部feed_refreshは追加opt-in・回数制限もある。group外の直接uploadは対象外 |
| manual feed dispatch | job条件は通常のworkflow_dispatchをautomation=falseでも許す。variableだけを停止装置とみなせない |
| 既存queued/waiting run | disableは既存runのcancelではない。Actions経路は共有lease後方で待たせ、manual Operatorは両workflowの全未完了runを拒否する |
| 同git common directoryのlocal呼出し | `flock`で直列化。ただしActions leaseを取得しない。手動公開の作業窓とremote idle確認も必要 |
| 別clone/host、Dashboard、直接Wrangler | shared group・flockの外。Pages inventoryのGETもatomic lockではない。既存の排他的作業窓が必要 |
| upload後の失敗でActions run終了 | leaseが解放されてもcanonicalと承認SHAが一致するとは限らない。後続の整合性gateと停止維持が必要 |

自動経路だけ停止操作を省く案も、失敗後のlease解放・pending run・手動dispatch・承認SHA切替の
全経路を検証しなければ採用できない。concurrencyは直列化であり、失敗状態の永続的な隔離ではない。
別hostまで保証するremote lockの新設も、今回の調査から直ちに必要とは結論しない。

## 部分失敗と整合性を伴う復旧条件

以下は既存[復旧runbook](static_operations.md)を具体化した判断表。
`CONFIRMED`は個々の操作の確認済み、`UNKNOWN`はtimeout等で成功した可能性がある状態。
`RUNNING/ATTEMPTED`の残留も未完了として扱い、journalだけからremote stateを確定しない。
復旧操作は別途承認し、書き込みの前後で対象を再読取する。

| 停止位置 | 想定される状態 | 必要な再読取と復旧条件 |
| --- | --- | --- |
| pause前 | このscriptのremote mutationなし | canonical/current SHA、Pages、設定、外部Rules操作を確認。原因を直し新規prepare |
| pause / disable / quiescence / build / pre-upload | variableかworkflowだけ停止した可能性。通常productionは旧版 | 両停止状態、両workflowのrun、Pages idle、旧canonical/承認SHA/設定/Rules/予報を確認。一致と排他を確認して元の状態へ戻すか、新規prepareを選ぶ |
| upload / canonical-verification | 新版・旧版・不明のいずれもあり得る。承認SHAは旧版の可能性 | Pages ID/commitと新旧release inventory、root/manifest、catalog/必要なpayload、Rules/設定を照合。取得不能・不一致なら停止を維持。新配信の必要な公開gateを満たすまで承認SHAを進めない |
| approved-sha | 新配信確認済みでもSHA更新はUNKNOWNになり得る | canonicalと実際のvariableを照合し、必要なSHA更新だけ承認の上で実施・read-back。盲目的な再publishはしない |
| resume | 新SHAでもworkflowまたはautomationだけ復帰した可能性 | workflow state、automation、実行中/待機run、canonical/承認SHA・設定・Rules・予報を再確認。整合する場合だけ不足する再開操作を実施 |
| timeout / cancellation / SIGKILL | 最後に記録された段階よりremoteが進んだ可能性 | 段階を問わず上記remote情報を再読取。再開済みの可能性も含めて確認し、追加書き込みを推測で行わない |

uploadを試みた後は、整合性確認なしの再開、自動rollback、同じstoreでのpublish再試行を行わない。
元のautomation=falseは意図的な停止として保持する。read-backで成功を確認できない操作はUNKNOWNのまま残す。
予報が期限切れならその事実を明示し、現在のgateを満たす予報復旧を別途承認する。
「停止中だから再開」では復旧条件を満たさない。

### 停止放置を防ぐ方針

採用候補は**自動再開ではなく、独立した読み取り専用の検知と担当者への復旧導線**。
現行`static-monitor`は別concurrencyでcatalog鮮度を監視するが、workflow disableやvariable停止そのものは検知しない。
app側の`always()` reportもrunner消失や強制終了では保存を保証できない。

後続実装では、app/feedの最終run・停止状態・canonical/承認SHAの整合性と観測時刻をまとめる。
進行中の正常なapp公開、期限・担当者を持つ意図的な停止、終了/timeout後の残留停止を区別する。
判別不能はUNKNOWN、読取失敗を正常扱いしない。想定時間は現行50分step/120分jobの上限を参考にし、
schedule遅延を含む通知時刻の保証とはしない。停止状態が変わらない間の重複通知を避ける。
通知先・担当者・運用上の期限は実装時の承認事項で、今回メッセージ送信や設定追加は行わない。
監視から既存runbookの上表へ進め、復旧後は次の自然なMSM更新が同じapp SHAで完了したことを別に確認する。

## 診断ログの最小契約案

**固定enumと型・長さを制限したallowlistを境界にし、例外文字列やprovider出力をそのまま転送しない。**
現行はstageとmutation履歴を保存する一方、subcheckと工程時間がない。
`command`は失敗を固定メッセージへ変換し、Actionsの一般例外も固定文になるため、詳細原因が落ちる。
Actionsのreportは`reason`を選ぶが、`execute`の例外経路ではreasonを設定していない。

| 公開してよい項目の案 | 制限・用途 |
| --- | --- |
| schema_version、run ID/attempt、source/tooling SHA | 正しい型・桁数のみ。秘密URLやローカルpathをIDに転用しない |
| phase、stage、check、outcome、error_code | 固定enum。未知の例外は`INTERNAL_ERROR`。受信文字列をcodeに使わない |
| started_at、finished_at、duration_ms | UTCと単調時計による経過時間。中断時は終了不明を明示し、時刻を捏造しない |
| target | `/`、`release.json`、`local/manifest.json`、catalog/freshness、固定missing-probe名、検証済みinventory内のhash名NPZに限定。query、fragment、host、絶対path、任意文字列は出さない |
| HTTP status、attempt_count | HTTP statusは整数。transport/TLS/redirect/timeoutは固定分類で分離。Locationやheader全文は出さない |
| expected/observed bytes・SHA-256、Run、coverage・失効時刻 | 検証対象artifactの値だけ。認証情報や設定の秘密値をhash化して公開しない。異常型は値を捨てる |
| upload命令、provider deployment、canonical、approved SHA、workflow、automationの各結果 | 各々NOT_ATTEMPTED/PASS/FAIL/UNKNOWN等で記録。upload正常終了から他をPASSにしない |

canonicalのcheckを少なくとも`release_identity`、`catalog_identity`、`catalog_freshness`、
`root_headers`、`root_content`、`manifest_headers`、`manifest_content`、`missing_asset`、
`pages_identity`に分ける。SHA更新後のverifyはphaseで区別する。
失敗条件はHTTP/TLS/redirect/timeout、schema、bytes/hash、freshness、identity、headersを区別する。
NPZ decode/Runの診断はその検証を実行した経路だけに付け、未実施を成功として表示しない。

既存の`serving-root.body/json`はprivateに限定する。raw bodyは最大8 MiB+1 byte、
JSONにはETag等の生headerが含まれるため、ファイル全体を公開artifactへ移さない。
allowlistの項目を新しいデータ構造に構築し直し、candidateのファイル・例外・自由記述の丸ごとコピーを避ける。

### 保持・取得方法と現行との差

| 層 | 現行 | 後続案 |
| --- | --- | --- |
| Actions summary | mode/SHA/status/stage/changes/reason。runに紐づく。保持期間の実設定は未確認 | 安全なcheck別結果と復旧runbookへのリンクを出す |
| runner終了後の診断 | private runner-temp storeはartifact化されず、終了後取得できない場合がある | 上記allowlistだけの小さいJSONを、run ID/attempt付きのActions artifactとして14日保持する案。公開repoのartifactを秘密保管先と扱わず、容量上限・無料枠・取得権限を確認して別PRで採否を決める |
| 制限付き証拠 | plan/status、Rules receipt、root body等を0700 store/0600ファイルに保存 | 手動では既存の制限付き保管先で案件・担当者・削除期限を記録。Actionsのprivate storeを保存する新基盤は今回は採らない。必要なら保存先・権限・保持期限の承認後に実装 |

sanitized artifactはrun画面またはActions artifacts APIから取得する。期限後や保存失敗時は取得不能と明示し、
現在のprovider状態の再読取は可能でも、当時のHTTP応答や原因を復元できたとは扱わない。
公開summary/log自体の保持はrepository設定に従うため、artifactの14日案と同一視しない。

2026-11-10 の #339 調査時点では、`Journal.finish()` が `rules_receipt` 等を含む journal 全体を stdout へ出していたため、`report` の allowlist だけでは step log 側の公開範囲を制限できない問題があった。後続修正（`f0de81a8`、現行 `scripts/static_ops/app_release.py`）で full journal は非公開保持に改められ、stdout には `status`・`review_sha256`・`plan_sha256` のみを出力する。診断改善時は引き続き stdout/stderr/summary/artifact を同じ境界で検査する。

### 秘密情報を出さない回帰確認

- HTTP body、header/ETag/Location、URL userinfo/query、例外、subprocess stdout/stderr、
  Rules receipt、環境変数へ異なるsentinelを注入し、stdout/stderr/summary/公開JSONの全てで不在を検査する。
- 不正path、長大値、CR/LF、制御文字、偽のSHA/Run、未知enumは拒否または固定値へ縮退する。
  whitelistに似た秘密URLも表示しない。ログ出力を成立させるための追加HTTP取得は行わない。
- canonicalの各check失敗、timeout・中断、read-back失敗をmockで注入し、分類・UNKNOWN・
  承認SHA未更新・無条件resumeなしを確認する。最終状態を上書きして失敗証拠を消さない。
- 既存`test_native_command_failure_output_is_never_exposed`、root serving tests、
  mutation前後の失敗テストと`test_release_automation.py`を再利用し、不足する境界だけ追加する。
  本番への故障注入・公開は不要。

## 後続の最小実装単位（#339 棚卸し提案）

以下は #339 棚卸しに基づく提案単位であり、採否は個別にレビュー・検証して判断する（#440 の確認記録・工程計測、#454 の Pages 履歴 25 件ページネーション修正は実装済み）。

| 優先 | 単位 | 必須の回帰確認・判断条件 |
| --- | --- | --- |
| 1 | appの安全なsubcheck分類・工程時刻と、全出力経路のallowlist化 | 秘密sentinel不在、既存の停止・retry回数・順序・upload条件が不変。既存journalの詳細はprivateに保つ |
| 2 | sanitized診断の保持 | サイズ・保持期間・取得方法・無料枠を確認。保存失敗や強制終了でも公開成功を偽らず、privateファイルが混入しない |
| 3 | read-only停止検知とrunbookへの導線 | 意図的停止・正常公開中・残留停止・UNKNOWNをfixtureで区別。自動再開せず、通知先と権限を別途承認 |
| 保留 | build-once | 同等の成功例・失敗例で工程時間とprepared/fresh Run・digest差を計測し、再利用条件と効果を評価。artifact改変・期限切れ・driftを拒否する試験が先 |
| 保留 | Actions経路の停止制御削減 | queued/外部/手動/local/別host・各mutationの部分失敗を含む競合モデルが成立してから判断 |

source固定、予報鮮度・整合性、canonical照合、Rules/schema互換性、無料枠の条件は維持する。
この調査結果を根拠に既存gateを削除・緩和せず、merge・本番公開・停止復旧はそれぞれの承認と証拠で判断する。

## 2026-11-17: Pages履歴取得の通信上限によるpreflight停止

以下は [#454 Pages履歴取得の修正](https://github.com/Yuto-24/NavMate/pull/454) 時点の記録。
App Release の925件上限は、[2026-11-23の修正](#2026-11-23-pages履歴件数に応じた完全走査)で置き換えた。

**v2.4.0の[公開Run 43944939018](https://github.com/Yuto-24/NavMate/actions/runs/43944939018)は、
Pagesの全履歴取得と前後照合に必要なリクエスト数が、Clientの40回上限を超えて停止した。**
Release選択は成功したが、prepareのpreflightで止まり、build・pause・uploadには進んでいない。
保存された確認記録は`stage=preflight`、`status=BLOCKED`、`evidence_status=UNAVAILABLE`で、
`ProbeError`がActionsの汎用例外メッセージに置換されたため、原因がログに残らなかった。

### 原因の証拠と修正

- [既存のGET専用診断](https://github.com/Yuto-24/NavMate/actions/runs/44012448492)で、
  同じPages棚卸しが約17秒で`request_budget_exhausted`になることを再現した。
  180秒の時間制限ではなく、通信回数の境界に当たっていた。
- [件数だけの限定診断](https://github.com/Yuto-24/NavMate/actions/runs/44013440036)では、
  履歴773件を20件指定で39ページ、25件指定で31ページと返した。
  50件指定と[先行する100件指定](https://github.com/Yuto-24/NavMate/actions/runs/44013052933)は
  HTTP 400だった。公式APIの`per_page`には数値上限が記載されていないため、
  [API仕様](https://developers.cloudflare.com/api/resources/pages/subresources/projects/subresources/deployments/methods/list/)
  だけから100件を受理すると判断せず、実際に受理された25件を使う。
- [25件指定の全件診断](https://github.com/Yuto-24/NavMate/actions/runs/44013843187)は774件を取得し、
  `pagination_complete`、`project_unchanged`、`production_in_inventory`がtrue、
  `in_flight_present`がfalse、本番commitが当時の承認済みv2.3.2と一致した。
  失敗開始時刻より前に作成された履歴も769件残っていた。これは当時の削除済み履歴まで復元した
  総数ではないが、旧方式で最低39ページ必要だったことを裏付ける。
  app経路は最初のProject取得と棚卸し前後のProject取得を加えて最低42回必要だった。

`pages_target`だけを25件／ページに変更し、共通の他用途は20件のまま維持する。
全ページの件数・ID重複・metadata変動検査、Projectの前後照合は省略しない。
app経路の774件は31ページと3回のProject取得で34回に収まる。
観測結果には検証済みの`inventory_count`を追加し、取得ページ数の推定値は出さない。
appのPages棚卸しが予算超過した場合は固定メッセージで分類し、他のprovider例外本文は出さない。
限定診断のコード・固定日時・履歴の一時集計は最終実装に残さない。

### 回帰検証と適用限界

773件のprepareを実Client・合成GET応答で検証する。旧20件指定は40回で止まり、build・plan生成・
provider書込みに到達しない。25件指定はprepare内の2回のsnapshotで各34回となり、plan生成まで進む。
最終ページの進行中／不明デプロイ、重複・欠落・途中のmetadata変動、Project変動も引き続き拒否する。
任意の例外文字列を注入し、固定分類以外が出力されないことを確認する。

40リクエスト・180秒・1応答8 MiBの上限は変更していない。
app経路の通信回数上限内に収まる履歴は最大925件であり、926件で引き続き停止する回帰も置く。
この修正は無制限の履歴増加を許すものではない。将来この境界へ近づいた場合は`inventory_count`を
確認し、履歴保持の見直し等を別途検討する。履歴削除・上限緩和・末尾ページ省略による公開は行わない。
Rules・schema・認証・排他・鮮度・承認SHA更新の条件も変更しない。

診断workflowは公開許可を出さない設計のため、観測が完了しても外側の`BLOCKED`とexit 1を維持する。
成否は上記の個別観測で判断する。GET診断の成功と、PRのCI・レビュー、本番公開・受入は別の証拠である。

## 2026-11-23: Pages履歴件数に応じた完全走査

App Release の Pages 照合は、最初のページで検証した総ページ数に応じて通信数と時間を確保する。
全履歴の照合を維持し、925件という固定の件数境界を取り除く。一般の疎通診断・quota収集の
40 GET / 180秒の枠は変更しない。

### 再発の原因とAPI上の制約

[v2.6.0の失敗job](https://github.com/Yuto-24/NavMate/actions/runs/45144067320/job/137595636526)は、
tooling/source `6b94850507c381b5645a26d914fdc6e8fe597f81` でRelease選択後に停止した。
prepare開始からエラーまで約23.4秒であり、180秒の期限ではなく40通信の枠に達したと実装から
特定できる。plan生成・本番公開には進んでいない。失敗時の正確な履歴件数はログに残っていない。
旧方式は25件／ページに加えてProjectを初回・走査前・走査後に取得するため、925件で
37 + 3 = 40 GET、926件で38 + 3 = 41 GETとなる。ページング自体にも40ページの上限があった。
旧枠を使う合成応答テストで925件成功・926件停止を再現した。

[公式の一覧API](https://developers.cloudflare.com/api/resources/pages/subresources/projects/subresources/deployments/methods/list/)
にあるqueryは `env`・`page`・`per_page` で、状態・更新時刻による絞り込みや、過去の完了履歴の
不変性は保証されていない。最新Project、先頭ページ、本番環境だけの取得や、古さによる打切りでは、
古いpreviewを含む進行中・待機中・不明のデプロイを除外できないため、全履歴走査を維持する。
`per_page` の数値上限は仕様に明記されていない。上記#454の実API観測を根拠に25件を継続する。

### 取得計画と安全確認

最初のページの成功応答・整数の件数・ページサイズ・総件数と総ページ数の関係・ページ内件数を
検証し、総ページ数 `N` を一度だけ固定する。残り `N-1` ページと最後のProject取得の `N` 回を
予約し、総通信数を `N+3` とする。途中の件数変動で計画を延長せず、不一致として停止する。
後続GETは開始間隔を0.5秒以上とし、各応答15秒・8 MiB、残り全体 `N × 15.5` 秒の枠で実行する。
最初のページまでの固定回数の取得には従来の40 GET / 180秒枠を使う。

全ページの件数・ID重複・Project所属の検査、初回・前後のProject全JSON一致、現在の本番IDが
一覧に含まれること、進行中・待機中・不明レコードの拒否を維持する。本番SHA・branch・環境・
成功状態・Functions・設定の検査、公開直前の再読、Rules・schema・排他・鮮度・承認SHAの条件も
継続する。APIエラー、応答欠落、HTTP 403/429、timeoutを正常とせず、自動retryは行わない。
[Cloudflareのレート制限](https://developers.cloudflare.com/fundamentals/api/reference/limits/)は
ユーザー等の共有枠で1,200回／5分。0.5秒間隔は単独走査の速度抑制であり、他clientの消費分を
保証するものではない。429なら観測失敗として停止する。

### 検証範囲と残る限界

実Clientと合成HTTP応答で、1・25・26・773・925・926・1,000・1,001・10,001件の準備を検証する。
10,001件では仮想時計による1回の走査が旧180秒を超える条件も通す。末尾のpreviewの進行中・
待機中・不明状態、先頭と旧境界以後のページの欠落・重複・所属異常・件数変動・API障害、
走査中の新規追加と最後のProject・本番・設定の変更は拒否する。

走査は履歴に比例する時間とメモリを必要とする。既存workflowの期限やplan/feedの鮮度条件は
残るため、あらゆる規模で完走を保証するものではない。APIはatomic snapshotやlockを保証せず、
同数の入替えや既読レコードの状態変更がProjectにも差を残さない場合は検出を保証できない。
既存の排他的な公開窓は引き続き必要である。
修正版の実API走査・本番公開は未実施。履歴削除やRelease再実行は行っていない。

## Issue #440: 共通公開処理の期限表示と工程計測

2026-11-15の実装では、共通の `app_release.py` と `build_app_release.sh` に
工程計測と小さな確認記録を追加した。上記の2026-11-08の「未計測」は当時の観測であり、
新しいtoolingの機能とは区別する。公開判定、fresh build、停止・再開の順序は維持する。
使い方と認証・保持・承認の境界は
[手動Releaseの確認記録](static_operations.md#手動releaseの確認記録と時間予算)を正本とする。

### 計測の範囲

| 記録 | 区間・結果 | 限界 |
| --- | --- | --- |
| 共通journalの `timings` | preflight、build-test、pause、quiescence、pre-upload、Pages upload、canonical照合、承認後canonical再照合など | 親工程は子工程を含む。合計して二重計上しない |
| 共通buildの子工程 | MSM復元、MSM取得・decode、Docker image、pip/npm/Chromium導入、source検証、static build、artifact tests、E2E | container由来の値はallowlistで整形した参考計測。artifactの完全性や検証成功を代替しない |
| #431 driverの追加計測 | 暗号化保存、publish側の成果物取得・復号 | 固定toolingのbuild内部は未計測のまま。固定SHAやbuildを差し替えない |
| workflowの最終summary | 依存導入と、暗号化Artifact／小さな確認記録それぞれのupload | 当該Run/attemptのjobs APIを1回読む。取得不能・未完了・skipは成功や0秒にしない |
| operator記録 | 人による取得・復号・レビュー・承認・dispatchの開始終了 | 自動計測外。UTC時刻と対象Run/attempt・plan digestを非公開の作業記録へ残す |

UTCの開始・終了とmonotonic clockの経過秒を記録する。外側workflowの時刻はGitHubの
秒単位時刻を使う。失敗は `BLOCKED`、捕捉できる中断は `INTERRUPTED`、強制終了で
完了記録がない区間は `RUNNING` のまま残す。`RUNNING` は成功を意味しない。
runner消失でファイル自体を回収できない場合は未観測とする。
小さなArtifact自身のupload時間は、そのArtifactの内容には含められないため最終summaryに残す。

### 既存Runの測定と採否

2026-11-15、GitHub jobs APIから既存成功Runのstep開始・終了を読み取り、差を計算した。
新しいコードによる本番prepare/publishや、故障注入は実施していない。

| 区間 | [prepare 43612102980](https://github.com/Yuto-24/NavMate/actions/runs/43612102980) | [publish 43613428915](https://github.com/Yuto-24/NavMate/actions/runs/43613428915) |
| --- | --- | --- |
| 対象job全体 | 604秒 | 626秒 |
| runner上の固定tooling依存導入 | 22秒 | 19秒 |
| driver実行（暗号化保存等を含む） | 570秒 | 594秒 |
| 暗号化Artifact upload | 2秒 | 4秒 |

Issueのworkflow全体609秒／633秒とは計測境界が異なる。driver内部のMSM・build・E2E・
暗号化の内訳やoperatorの取得時間は、これらの過去Runのstep時刻だけでは分からない。
約20分をそのまま削減可能時間とは扱わない。

- **採用：小さな確認記録の先行取得。** 共通のローカル出力と#431の別Artifactにより、
  最大64 KiBの期限・診断を先に確認できる。約350 MBの暗号文を期限確認のためだけに
  取得する必要を減らす。元planと実成果物のレビュー・公開前検証は引き続き必要。
  operator側の短縮秒数は未計測であり、期限内公開を保証しない。
- **保留：upload最適化。** 上記uploadは2秒／4秒。容量や失敗率への効果を別に確認せず、
  upload高速化を主な時間短縮策とはしない。
- **保留：build-once・成果物再利用。** 内訳とprepared/freshの同一性の証拠が不足し、
  同じSHAでもfeed・時刻・外部状態が変わる。Issueの対象外であり実装しない。
- **保留：依存cache変更。** 既存Runのrunner依存導入は22秒／19秒だが、container内部とは別。
  新計測で冷温差・失敗例と効果を確認してから、再現性を保てる範囲を別途判断する。


## Migration evidence source identity (Issue #514)

Verified locally on 2026-11-24 for the new Actions evidence path; this is not a
production migration approval. The operational entry remains
[schema_transition.md](schema_transition.md#github上の移行証跡と承認).

- A successful aggregate CI job cannot establish that the migration suite ran.
  Require successful completion of the `contracts`, `migration-chromium`,
  `migration-ipad-webkit`, and `webkit` jobs and their corresponding steps
  within the same attempt, with pinned execution inputs including
  `web/package.json`. The dependency lock alone does not prevent an npm
  script from becoming a successful no-op. Negative coverage lives in
  `tests/unit/test_migration_release.py`.
- The frozen pre-AIP adapters import shared helpers from the candidate through the
  Vite harness. Pinning just those three adapter blobs is insufficient: compare the
  emitted JavaScript across their runtime dependency closure and pin the SDK lock.
  Type-only additions need not invalidate identical execution behavior.
- The actual-version probe used 2.5.2 commit
  `ab26080419f1a375db786b045c43aca828b02d7c` and 2.6.0 commit
  `6b94850507c381b5645a26d914fdc6e8fe597f81` in separate installed Docker images.
  Saved, distinct Draft, Latest and historical LastCalculation survived. CUT display
  values are rederived on open and stripped by the existing durable serializer;
  compare the complete durable records through that serializer, not raw display state.
  These observations cover synthetic records, not production accounts/devices.
- Review withdrawal must be checked at mutation boundaries after long builds/readback,
  including GitHub Release creation and weather resume. A digest verified only when
  dispatch starts does not establish continuing approval. Tests preserve failure state
  rather than replaying uncertain Release creation or resuming weather.

### PR #517 review corrections (2026-11-24)

The release routing audit also applies to `release: published` and `replay-release`:
compare the selected tag's database version in the shared automatic snapshot gate.
A version-like argument in an unrelated call is not evidence of the IndexedDB version.
The recognizer accepts only the existing writer forms; new forms require review.

The actual-version probe must compare the candidate-restored Draft in full. Generate
the distinct synthetic draft through the old application's restore path before saving
its baseline: hand-editing planning inputs leaves a derived status that the old
application itself changes. Do not discard fields from the candidate comparison to
hide that fixture inconsistency. Browser dependency checks also reject alternative
extension siblings in both pinned trees, and Docker probes override image ENTRYPOINT.

Evidence: PR #517 review regression tests in `test_release_preflight.py`,
`test_release_automation.py`, `test_migration_release.py`, and
`check_migration_browser.test.mjs`. These local checks do not establish production
migration acceptance or hosted CI completion.
