# W&B 専用の MSLP 由来推定 QNH 参考値（#380）

## 結論と位置づけ

2026-12-27 23時頃（JST）、[#738（MSLP 近似誤差検証）](https://github.com/Yuto-24/NavMate/pull/738) マージ後の #380（W&B QNH 参考候補）継続方針として、計画段階の近似誤差は現時点で無視できる程度と本人が判断した。

2026-12-27 JST（NavMate `77e6893b`）の拡大検証（2026 年 16 空港・5,376 対）では、全体の平均絶対差が `0.0341 inHg`（Excel 相当 `34.44 ft`）、最大絶対差が `0.1967 inHg`（`200 ft`、松本 RJAF）だった。詳細は [再現手順](reproduction.md)、[照合表](samples.csv)、[集計](summary.csv) を参照する。

2026-12-28 JST の本人指示で、W&B 予想 QNH 参考値を上流の正式版へ接続する承認を得た。上流 [PR #29 MSLP 単独照会](https://github.com/Yuto-24/jma-gpv-weather/pull/29) は `7729ee1b` でマージ済み。[PR #30 配布準備](https://github.com/Yuto-24/jma-gpv-weather/pull/30) は `56d82de99bd8e3e4806dc78af208ecc36438548e` でマージされ、main CIも成功した。[0.9.0 wheel](../../../vendor/README.md) を正式マージツリーから再現ビルドし、検証済み候補との全バイト一致を確認した。

[PR #753 W&B 共通入力](https://github.com/Yuto-24/NavMate/pull/753)（`a4247fd8`）の画面はまだ `main` 未収録のため、一時統合で検証した。固定 Run の取得済み MSM による W&B の出発 ETD・到着 ETA の QNH 欄のみを対象とした。追加通信や NAV LOG の変更、対象地域・丸め方に関する製品仕様の追加判断、本番反映は行っていない。

同じ `main`（`c0a82fe5`）取込環境と保存済み `msm-portable` を用い、Python で 0.9.0 候補と既存 vendor 0.8.0 を比較した。最新 21Z・固定 18Z の正常、`assets` 空、先頭バイト破損の計 6 ケースで、計算値・取得要求列・エラーはいずれも一致した。変化したのは `forecast_provenance.package_version` と Project の `calculated_against_fingerprint` のみで、[既存規則](../../../src/autonavlog/application/project_fingerprints.py#L239)（FTD では MSM 版は判定対象外）に沿っている。

0.8.0 の両 Run の作業状態を候補版の `bootstrap` で復元すると旧結果と選択 Run が残り、`RECALCULATION_REQUIRED` となる。再計算は利用者操作のみ。0.9.0 候補の作業状態を読み込み直すと計算は有効だが、 MSM データを保持しない新規 Worker では W&B の予想 QNH は未取得となり、手入力できる。これは候補版の局所照会契約の検証結果である。

[旧 PR #755 の最終実装](https://github.com/Yuto-24/NavMate/commit/ee03b4391832e652b67bb3f3c54abb46329e0de5) では、最終成功計算の `forecast_metadata.wb_mslp_samples_v1` に、固定 Run・空港・位置・対象時刻が一致する出発・到着の MSLP 予報値を保存する。Worker 再起動後に保存値を復元しても、即時照会は `null` を返す。保存値の再利用は #381（共通入力）で扱う。

初回調査（NavMate `cb9bd037`）では、[Issue #380（W&B 専用の MSLP 由来推定 QNH 参考値）](https://github.com/Yuto-24/NavMate/issues/380) に向け、公開 API の仕様を確認し、配信ファイル・原本・観測を比較した。

- [#378 W&B・離着陸性能 Excel](https://github.com/Yuto-24/NavMate/issues/378) では、[#43 NAV LOG の PA=MSL 前提](https://github.com/Yuto-24/NavMate/issues/43)・Blocker・既存 Run 選択は変更しない。

## 上流ライブラリの公開 API 検証

- 対象は Issue 起票時の 0.6.0（NavMate `d8a70b31` の vendor）と、初回調査時の `pyproject.toml`・`vendor/README.md` の 0.8.0 である。2026-12-27 時点の上流 `main`（`e73d734b`）は 0.8.0 ビルド元 `dcfc7aad` とコードが同一である。両版とも MSLP を単独で照会する公開 API は存在しない。
- [EstimatedQnhQuery](https://github.com/Yuto-24/jma-gpv-weather/blob/e73d734b26ae308a6f6637bff211dc52749e1333/src/jma_gpv_weather/msm/dataset.py#L80-L116) はモデル地形 Pzs を必須とし、`diagnostic_mslp_pa` は算出成功時にのみ返る任意の診断値である。
- 0.8.0 の公開 API（`MsmPreparedData.from_bytes` と `MsmClient.prepare_run`）で、地形なし・2026-12-26 12:30 UTC・北緯 31.877 東経 131.449 を条件に 2026-12-26 の実配信 2 件を照会した。地上気温は取得できたが、既存の推定 QNH 照会は 2 件とも `MODEL_TERRAIN_UNAVAILABLE` で失敗した。

## 候補 wheel オフライン検証と実測結果（上流 PR #29）

2026-12-28 JST、NavMate `76d2b5b0` で既存 vendor wheel（同名同版 `0.8.0`、MSLP 単独照会なし）、上流 [Draft PR #29 MSLP 単独照会](https://github.com/Yuto-24/jma-gpv-weather/pull/29) の前回候補（`1db7a7149013beb84a149ccb049a9c2f2ee688db`）、同修正候補（`617a043a9e95f2fa8eb4fdfb128cb065989cd103`）の 3 版をデスクトップ Python 3.12 と Node 24・Pyodide 0.27.7 で比較した。環境と手順の詳細は [再現手順](reproduction.md) を参照。

検証には保存済みの実データ `tests/fixtures/msm-portable` の 2 Run（従来の範囲切出しで `region` 指定なし、全国配信の保証なし）を用い、`LocalApplication` へ `workingRecovery` を同条件で投入した。最新 `21Z` と固定 `18Z`（`descent_rate_fpm=1000`）の正常系、`assets` 空、同サイズ先頭バイト破損を 3 版それぞれで実行した。

正常時の `CalculationOutcome` 全体・`Project`・取得要求列（最新は `catalog` と `21Z`、固定は `catalog`・`18Z`・`21Z` 更新候補で `18Z` 採用）と異常応答（欠損 `WEATHER_PREPARED_UNAVAILABLE`、破損 `WEATHER_PAYLOAD_INTEGRITY_FAILED`、直前成功保持、GSM 切替なし）は各環境内で 3 版とも完全一致した。

環境間の既存微小差（`CalculationOutcome` 数値最大絶対差 `9.10e-13` 未満、固定 Run の `fuel` 文字列末尾差）は 3 版で不変だった。外部気象通信は行っていない。

同一再生出力の採用秒（#381 相当）からミリ秒 ETA を算出し、`wbMslpTarget` → 公開 `MslpQuery` → `WbMslpSample` → `wbQnhHalfUpCandidate` で 2026-09-15 Run の翌 16 日 UTC 宮崎 `RJFM` → 佐賀 `RJFS` を照会した。W&B 照会単独の取得は発生せず、下表の 4 件は両環境で値・使用時刻・出典が全桁一致し、同じ `29.95` でも Run 別の元 Pa と出典を区別した。

| Run (2026-09-15) | 要求時刻 (UTC) | 空港 | MSLP (Pa) | W&B 参考値 (inHg) | 使用時刻 (UTC) |
| --- | --- | --- | --- | --- | --- |
| 21Z | `2026-09-16T03:00:00.000Z` | RJFM | `101403.44571036019` | `29.94` | `03` のみ |
| 21Z | `2026-09-16T03:50:57.629Z` | RJFS | `101412.63791714243` | `29.95` | `03`・`04` |
| 18Z | `2026-09-16T03:00:00.000Z` | RJFM | `101368.71670645394` | `29.93` | `03` のみ |
| 18Z | `2026-09-16T03:51:00.523Z` | RJFS | `101408.65748432341` | `29.95` | `03`・`04` |

境界系は不一致 Run（`RUN_MISMATCH`）、松本（保存範囲外、`LOCATION_NOT_PREPARED`）、`07` UTC（時間外、`TIME_OUTSIDE_COVERAGE`）、`wx-moisture/msm.npz` の MSLP 未収録（`DATA_NOT_PREPARED`）で理由コードを保持し `missing`/`null` を返し、別 Run の成功結果流用は `TARGET_MISMATCH` とした。

既存 4 ファイル（`test_local_forecast`・`test_msm_continuity`・`test_wx_moisture`・`test_wx_profile`）は 3 版各 63 件成功し、NavMate の `local-weather-unit.spec.ts` は 21 件成功した。上流 `tests/test_mslp.py` は前回候補と修正候補の双方で 22 件成功した（合成の途中欠測・非有限・出典不足等を含む）。修正候補の上流 `tests/test_mslp_provenance.py` の 11 件（重複系 4 件・キャッシュ 7 件）は前回候補で全件失敗し、修正候補で全件成功した。

出典重複の検証では保存済み 2 Run の複製へ `04 UTC` のみ架空の `Lsurf` 出典を追加した合成条件を用い、重複時と出典を絞った後の両ケースを [`verify.mjs`](verify.mjs) に収録した。前回候補は重複を含む条件で両 Run の到着に `29.95 inHg` を返す。修正候補は `03 UTC` のみを用いる出発の `29.94`・`29.93 inHg` を維持し、`03 UTC` と `04 UTC` を用いる到着のみ値および出典 URL・ハッシュを返さず `SOURCE_UNAVAILABLE` となり、NavMate 側で `missing`・`null` になる。`prepare_run` で出典候補を元の 1 件へ絞って NPZ を保存・再読込した後も同じ挙動になる。

旧正規化キャッシュの検証では別途の合成データを用い、Python 上で前回候補により `00-15` の同名原本 `100100 Pa` を正規化した後、同じキャッシュ上で `seed` により原本のみを `100900 Pa` へ更新した。前回候補の `prepare` は新原本ハッシュへ旧値 `100100 Pa` を誤帰属する。修正候補を別プロセスで同じキャッシュへ適用して再度 `prepare` すると、原本の再取得なしで正規化キャッシュ再構築後と再利用後の双方で新原本ハッシュと `100900 Pa` の一致を確認した。

修正候補を使った Pyodide で W&B 換算まで確認し、旧正規化キャッシュ由来の NPZ で `100100 Pa`（`29.56 inHg`）、再構築した正規化キャッシュ由来の NPZ で `100900 Pa`（`29.80 inHg`）を得た。修正が効くのは生成側であり、既に誤帰属した旧 NPZ は再生成が必要となる。実配信で発生したかは未確認である。

## 2026-12-27 実測・原本照合と配信容量の確認

2026-12-27 14 UTC 台（#738 とは別日時）に、最新の MSM 配信カタログと実データ 2 区画を用いて MSLP の収録状況、原本一致、配信容量を確認した。確認対象とした [catalog.json](https://navmate.yuto24.com/weather/msm/catalog.json) は 2026-12-27 12:18:29 UTC に生成され、有効期限は同日 18:18:29 UTC であった。最新掲載 Run `20261227060000` のうち、今回実際に取得したのは宮崎（区画 16）と松本（区画 24）の 2 区画のみであり、いずれもファイルサイズ・SHA-256・Run を照合済みである。両区画とも 85×85 格子で構成され、MSLP は 2026-12-27 12 UTC〜2026-12-28 21 UTC（+6〜+39h）の毎時 34 面を保持し、全値が有限値であった。

公開 API `0.8.0`（`MsmPreparedData.from_bytes`、`MsmClient.prepare_run`）で両空港の 2026-12-27 15:30 UTC を照会したところ、地上気温は `available` であった一方、`EstimatedQnhQuery` は `Pzs` 不在のため `MODEL_TERRAIN_UNAVAILABLE` を返した。調査限定の確認として、`data/reference/default` の `airports.csv` に記載された空港緯度経度の周囲 4 格子を用い、15 UTC と 16 UTC の各面で双線形補間したうえで時刻線形補間を算出した（実運用観測との比較ではない）。

| 空港 | 区画 | サイズ（bytes） | SHA-256 | 補間 MSLP（Pa） | 参考換算値 |
| --- | --- | --- | --- | --- | --- |
| 宮崎（RJFM） | 16 | 4,119,628 | `3affa0281cfbd62263791b6a2e3198744dd8f71879e0977e2067411e31104f53` | 102434.56709195503 | 30.25 inHg（3025） |
| 松本（RJAF） | 24 | 4,636,659 | `9af796a8fcbf39b884e23816c246c91c6eeb79d8e09df178ab496e4526fc3b29` | 102050.4936929932 | 30.14 inHg（3014） |

両区画が記録する原本 [RISH](https://database.rish.kyoto-u.ac.jp/arch/jmadata/data/gpv/original/2026/12/27/Z__C_RJTD_20261227060000_MSM_GPV_Rjp_Lsurf_FH00-15_grib2.bin) は SHA-256 `0f618c3c1722fc5c8e38fd18ff591e8b0b590b6656230aeb5f28156045d56bdf` で一致した。`pygrib` 2.1.8 を用い、同一 Run の 12〜21 UTC に重複する 10 面について GRIB2 の `category` 3・`number` 1・`meanSea` を緯度経度対応格子で照合した結果、全 144,500 値が完全一致した。

通常の非 WX Static 配信のカタログ記載合計は 14 Run × 49 区画の 686 ファイルで 2,924,790,929 bytes、最新掲載 Run `20261227060000` の全 49 区画合計は 151,816,862 bytes（最大区画 4,791,526 bytes）であった。全国全区画の収録保証はなく、MSLP 単独のための取得処理も未実装である。取得済み区画を再利用する案であればファイル増分は 0 bytes に抑えられ、上流外部 API の取得追加や頻度変更も不要となる。一方、キャッシュ外の区画を新たに取得する案では同一配信サイトから上記規模の通信量と容量増が生じるため、全域・全時刻の保証要否、新規通信条件、容量増の許容範囲は今後の判断が必要である。

静的配信の 2 区画について、NavMate の `LocalForecastWeather.catalog` と `accept` で読込に成功した（Python による確認でブラウザ未検証）。また、既存 `samples.csv` の 2025・2026 年分の全 5,824 個の Pa について独立して確認したところ、既存 Python `Decimal` の式（Pa × 100 ÷ 3386.389 の最後に `ROUND_HALF_UP`）と新 TS 関数 `wbQnhHalfUpCandidate` の `hundredths` が全件一致した（換算のみの確認であり、気象精度・出典や実接続の照合ではない）。

## 気象庁仕様と配信ファイル・原本の照合

今回確認した非 WX 配信ファイルには MSLP が含まれ、重複時刻で RISH 原本と完全一致した。ただし配信仕様上の収録保証はなく、実配信の収録開始時刻は Run の初期時刻より遅いため、理論範囲だけでは収録可否を判定できない。

- [気象庁仕様書 no12601](https://www.data.jma.go.jp/suishin/shiyou/pdf/no12601) では、MSM Lsurf の海面更正気圧は GRIB2 category 3・number 1・`meanSea`・単位 Pa で毎時提供される。領域は北緯 22.4〜47.6・東経 120〜150、格子間隔は緯度 0.05 度・経度 0.0625 度、予報時間は 00/12 UTC が +78h、その他が +39h である。
- 上流の `grib.py` は本要素を認識し、`msm/prepared.py` も許容する。NavMate 側 `scripts/prepare_msm_feed.py`（31–35 行・115–125 行）は風と気温を必須としつつ、通常の非 WX 経路では地上の認識要素も保持して 49 区画へ分割する。なお製品側から内部配列やデコーダへ直接依存する実装は採らない。
- 公開カタログ [catalog.json](https://navmate.yuto24.com/weather/msm/catalog.json)（生成 2026-12-26 12:48:41 UTC、15 Run × 49 区画、実ファイルは同ディレクトリ内の `<SHA256>.npz`・保持期限あり）の宮崎区画 16 と `tests/fixtures/msm-portable` を 0.6.0・0.8.0 の両版で SHA-256 照合のうえ確認した。

| 対象 | 版・Run | 収録時刻と面数 | 格子と MSLP 状態 | SHA256 または補足 |
| --- | --- | --- | --- | --- |
| `tests/fixtures/msm-portable` | 0.5.0 製（2026-09-15 18/21 UTC Run） | 09/16 03–06 UTC（各 4 面） | 55×37 全有限 | 既存フィクスチャ |
| `tests/fixtures/wx-moisture/msm.npz` | 0.8.0 で確認 | — | MSLP なし | 地上要素は `sp` のみ（気圧面要素あり） |
| 配信 宮崎区画 16 | `20261226090000` | 12/26 12–12/28 00 UTC（37 面） | 85×85 全有限 | `69896ec01f6330bfc4202fa84647d7820eb12ebd58778589f315d6f8062e7afa` |
| 配信 宮崎区画 16 | `20261226000000` | 12/26 12–12/29 06 UTC（67 面） | 85×85 全有限 | `11d6874d89a7e3d2af82c2610070e1a761690800d874626360c2491b691234a6` |

- [RISH 原本アーカイブ](https://database.rish.kyoto-u.ac.jp/arch/jmadata/data/gpv/original/2026/12/26/) から両 Run の `Z__C_RJTD_{Run}_MSM_GPV_Rjp_Lsurf_FH00-15_grib2.bin` を取得し、配信記録の SHA-256 との一致を確認した。
- `pygrib` 2.1.8 で 09 UTC Run（`20261226090000`）の区画 16 と重複する 13 時刻（12/26 12〜12/27 00 UTC）を照合し、全格子の MSLP が配信値と完全一致することを確認した。

## METAR 観測 QNH との実データ拡大検証

### 対象地点とデータ構成

対象は 2026 年各月 15 日の 00〜06 UTC（JST 09〜15 時）7 正時、16 空港、12 日間の計 1,344 観測である。初期時刻は当日 00 UTC、前日 18 UTC、前日 00 UTC、3 日前 00 UTC の 4 Run（計 48 Run）を突き合わせ、欠落・重複ゼロの 5,376 対を得た。

- 九州 7 空港は RJFM・RJFK・RJFU・RJFT・RJFG・RJFO・RJFS とした。
- 全国比較の 9 空港（RJAF・RJBB・RJCC・RJEC・RJOA・RJOB・RJSF・RJTT・ROAH）には算出方式のみを適用した。
- `FH0` は解析値であり実運用の予報ではない。配信遅延のため `+1h` などの短い予報時間も常に利用できるとは限らない。
- 統計は空港・時刻ごとに等重みで集計した。同一観測を 4 Run で重複参照しているため、5,376 対は独立試行数ではない。

同一条件・同一プロンプトの 5 体の調査では、空港・UTC 時刻ペアと同一観測に対する複数 Run 比較、METAR Q 群の切捨て影響と国内記事 A 群比較の切り分け、Pzs 未提供では既存推定値が得られない点で一致した。部分標本の差異は全件再集計で解消し、2026 年全件の独立検算で丸め前 bias `+0.666 hPa`・MAE `1.153 hPa` の一致を確認した。

### 比較方法と前提

基準方式は九州 WX の [surface.py](https://github.com/Yuto-24/kyushu-nav-weather/blob/6cd8607388b68651bfeb2bfcd3d61dbb88b1429c/production/airport_forecast/surface.py#L13-L39) および[forecast.py](https://github.com/Yuto-24/kyushu-nav-weather/blob/6cd8607388b68651bfeb2bfcd3d61dbb88b1429c/production/airport_forecast/forecast.py#L70-L77)を再現した。空港座標の周辺 4 格子を双線形補間し、MSLP（Pa）を `3386.389` で除して `0.01 inHg` まで四捨五入（`ROUND_HALF_UP`）する。W&B Web の [kyushu.js](https://github.com/Yuto-24/SR22-Weight-Balance/blob/093052f898a2ade60bece735d69989498afb3970/web/kyushu.js#L106-L145) は JSON の 4 桁の文字列を使用する。実配信 JSON は未検証である。

- 誤差は「九州 WX 式丸め後 − 観測 Q 群（`hPa ÷ 33.86389`、観測側は inHg 端数保持）」とした。`bias` は符号付き平均、`MAE` は平均絶対差、`p50`/`p90`/`p95`/`max` は絶対差（線形補間）である。
- Excel 相当の気圧高度差（ft）は `10 × (観測 Q を inHg × 100 で四捨五入 − 予報整数)` とし、観測側を固定した。負値は推定入力のほうが低い気圧高度を示す。
- MSLP と QNH ではモデル仮温度と標準大気の更正が異なる（[数値予報解説資料集 R7](https://www.jma.go.jp/jma/kishou/books/nwpkaisetu/R7/4_5.pdf#page=2)）。格子標高・予報誤差・気温・気圧場の単独寄与は分離できない。
- METAR の Q 群は 1 hPa 未満を切り捨てるため、推定値 − Q 群の差には `0` 以上 `0.02953 inHg` 未満の押し上げが生じる（[数値予報報告・別冊第61号](https://www.jma.go.jp/jma/kishou/books/nwpreport/61/chapter2.pdf#page=7)、[中部航空地方気象台](https://www.data.jma.go.jp/chubu-airport/ymyx/product.html)）。国内記事の A 群は別集計とした。
- `jma-gpv-weather` 0.8.0 の既存 `EstimatedQnhQuery` を Pzs なしで `tests/fixtures/msm-portable`（2026-09-15 18/21 UTC の 2 Run、有効 09/16 03〜06 UTC、RJFK・RJFM・RJFO・RJFS・RJFT の 40 件）に実行したところ、全 40 件が `MODEL_TERRAIN_UNAVAILABLE` となった。同一条件の地上気温は 40 件すべて成功した。2 NPZ は SHA 照合のうえ RISH 同 Run 原本と MSLP 全 8 面 55×37 全格子の一致を確認した（丸め前対 Q の MAE は `0.0280 inHg`、主集計外）。代替地形や補正式は設けていない。

### 全体と主要な層別結果

全体の絶対差 `100 ft` 以上は `155 / 5,376` 件で、うち松本（RJAF）が `70` 件を占めた。`0.16 inHg` 以上は `11` 件あり、すべて松本だった。全 16 空港・全季節の数値は [集計](summary.csv) と [照合表](samples.csv) を参照する。

| 区分 | n | bias | MAE | p50 | p90 | p95 | 最大 | Excel最大 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 全体（all） | 5376 | +0.0196 | 0.0341 | 0.0290 | 0.0680 | 0.0838 | 0.1967 | 200 |
| 解析値除く（nonzero） | 5184 | +0.0197 | 0.0343 | 0.0290 | 0.0690 | 0.0838 | 0.1967 | 200 |
| FH0（解析値） | 192 | +0.0178 | 0.0284 | 0.0247 | 0.0503 | 0.0737 | 0.1362 | 140 |
| FH1-6 | 1152 | +0.0172 | 0.0299 | 0.0271 | 0.0557 | 0.0671 | 0.1867 | 190 |
| FH6-12 | 1344 | +0.0146 | 0.0302 | 0.0262 | 0.0590 | 0.0746 | 0.1781 | 180 |
| FH24-30 | 1344 | +0.0147 | 0.0308 | 0.0261 | 0.0607 | 0.0738 | 0.1967 | 200 |
| FH72-78 | 1344 | +0.0319 | 0.0458 | 0.0410 | 0.0861 | 0.1033 | 0.1867 | 190 |
| 九州 7 空港（kyushu） | 2352 | +0.0218 | 0.0295 | 0.0275 | 0.0557 | 0.0657 | 0.1243 | 120 |
| 低標高（100 ft 以下） | 2688 | +0.0294 | 0.0317 | 0.0285 | 0.0580 | 0.0708 | 0.1590 | 160 |
| 高標高（1000 ft 以上） | 1008 | +0.0018 | 0.0484 | 0.0425 | 0.0934 | 0.1142 | 0.1967 | 200 |
| 対象降水あり（wet） | 820 | +0.0186 | 0.0342 | 0.0252 | 0.0827 | 0.0929 | 0.1461 | 150 |
| 低温（cold） | 116 | +0.0634 | 0.0634 | 0.0642 | 0.1028 | 0.1033 | 0.1138 | 110 |
| 高温（hot） | 392 | -0.0022 | 0.0347 | 0.0241 | 0.0750 | 0.1174 | 0.1967 | 200 |
| 冬（DJF） | 1344 | +0.0421 | 0.0430 | 0.0390 | 0.0799 | 0.0875 | 0.1513 | 150 |
| 夏（JJA） | 1344 | -0.0048 | 0.0326 | 0.0252 | 0.0667 | 0.0939 | 0.1967 | 200 |
| 松本 RJAF（通年） | 336 | -0.0176 | 0.0673 | 0.0610 | 0.1234 | 0.1489 | 0.1967 | 200 |
| 松本 RJAF（冬 DJF） | 84 | +0.0642 | 0.0645 | 0.0608 | 0.1013 | 0.1104 | 0.1513 | 150 |
| 松本 RJAF（夏 JJA） | 84 | -0.1028 | 0.1039 | 0.1091 | 0.1681 | 0.1779 | 0.1967 | 200 |

bias〜最大の単位は inHg、Excel最大は Excel 相当の気圧高度（PA）絶対差（ft）である。全件の PA 差は平均 −20.02 ft、MAE 34.44 ft、絶対差の中央値 30 ft、p90 70 ft、p95 80 ft、最大 200 ft だった。FH1–6（当日 00 UTC）と FH6–12（前日 18 UTC）の +6h は有効時刻が異なる。低温（観測 0 ℃以下）、高温（30 ℃以上）、降水（METAR の対象符号）、標高（100 ft 以下・1,000 ft 以上）は分析用の区分であり、判定閾値や運用時の入力ではない。

空港別の MAE は松本（RJAF、`0.0673 inHg`）が最大で、次いで RJSF（`0.0454`）、旭川（RJEC、`0.0421`）となった。最小は RJFG（`0.0209 inHg`）だった。

### 最大差の分解と別日補足

最大差は 2026-07-15 02 UTC・松本（32 ℃、Q1007）の `+26h` で `-0.19669 inHg`（PA 差 `+200 ft`）だった。同一観測に対し `+2h`/`+8h`/`+74h` でも `-0.1867`/`-0.1767`/`-0.1867 inHg` と大きな負差が続いた。丸め前の最大は同日 01 UTC の `+25h`（`-0.19548 inHg`）である。松本ではいずれも 2026 年の冬（12・1・2 月）が bias +0.0642 inHg、夏（6・7・8 月）が −0.1028 inHg で、年間標本の平均 −0.0176 inHg に相殺される。

一方、2026-05-15 05 UTC・新千歳（RJCC、標高 69 ft）の `+77h` は `+0.1590 inHg`（`-160 ft`）だったが、`+5h` では `+0.0190 inHg` にとどまった。丸め前の当日 00 UTC Run と同時刻の各 Run の平均絶対差は `+6` 帯 `0.01027`、`+24` 帯 `0.01305`、`+72` 帯 `0.02723 inHg` だった。観測値要因は相殺されるものの、予報誤差単独の寄与とは言えない。

p95 は広島（1,086 ft）0.0723 inHg、福島（1,220 ft）0.0982 inHg、松本（2,157 ft）0.1489 inHg だが、低標高の新千歳でも長い予報で −160 ft に達し、短い予報でも松本の乖離は残るため、標高単独での全国線引きはできない。

A 群補足の別日として確認した 2025-07-15（同条件 448 対、主集計外）では、最大が旭川 00 UTC の `+72h` で `-0.20857 inHg`（`+210 ft`、同時刻 `FH0` は `-0.0086 inHg`）となった。九州 7 空港でも主集計外の 2025-07-15（72〜78h）は MAE 0.11405 inHg・最大 0.17998 inHg となり、長時間予報の自動採用は提案しない。通年の最悪値は保証できない。

### 整数化規則と A 群直接比較

主集計で Q 群との MAE は切捨て `0.03162 inHg` が四捨五入 `0.03411 inHg` より小さかった。しかし Q 群の切捨て影響を見込んだ `+0.5 hPa` の感度比較では、四捨五入が bias `+0.00485`・MAE `0.02830 inHg`、切捨てが bias `-0.00011`・MAE `0.02747 inHg` へ接近する。予報整数化単独の MAE は四捨五入 `0.00249` に対し切捨て `0.00500 inHg` で、切捨てでは 2,666 件が PA `+10 ft` ずれ、残りは同じになる。

A 群の直接比較（RJCC・RJFK・RJTT・ROAH の各 7 時刻、各日 28 観測・112 対）の MAE（四捨五入 / 切捨て）は、2026-01-15 が `0.02170 / 0.01795 inHg`、別日 2025-07-15 が `0.04830 / 0.05036 inHg` だった。松本には A 群がなく、気象条件や季節の偏りも残る。以上から四捨五入の維持を提案する（未承認）。

### 九州 7 空港限定案（#738、2026-12-27 見直し前の初期提案）

初期候補は九州 7 空港・前日 18 UTC Run（`+6〜12h`）の W&B 編集可能な参考値に限定する提案である（588 対、MAE `0.02515`、p95 `0.05083`、最大 `0.08036 inHg`、PA 絶対差最大 `80 ft`）。参考として九州 7 空港の `+24〜30h` は MAE `0.02906`・p95 `0.0702`・最大 `0.09083 inHg`、`+72〜78h` は MAE `0.03894`・p95 `0.07613`・最大 `0.12425 inHg` だった。

松本を含む高標高空港、長い予報時間、未検証時間帯は手入力を提案する。いずれも本人の承認待ちであり、承認済みの制限や安全閾値とはしない。

## 旧 4 空港の単発比較（参考のみ、集計外）

原本 MSLP と観測 METAR Q 群の差は 4 空港で `+1.710〜+5.445 hPa` となり、高標高の RJAF で差が大きかった。1 事例の参考比較であり、標高単独の評価や適用限界・精度保証の根拠には使えない。

- 正式な QNH は空港の現地観測から算出されるため、実運航では別途確認が必要である（[気象庁の解説](https://www.data.jma.go.jp/naha-airport/kansoku/baro/baro.html)）。また高標高ほど海面更正時の温度影響が大きくなる（[NWS Boulder 気圧定義](https://www.weather.gov/bou/pressure_definitions)）。
- 比較は 2026-12-26 00 UTC Run の +9h（同日 09 UTC）に該当する RISH 原本を用いた。09 UTC はサンプル配信（12/26 12 UTC 以降）に含まれないため、原本のみを使用している。
- 原本から `data/reference/default/airports.csv` の空港座標へ周辺 4 点で双線形補間した MSLP と、同日 09 UTC の [AviationWeather METAR API](https://aviationweather.gov/api/data/metar) の Q 群を比較した。

| ICAO | 標高 ft | MSLP hPa | METAR Q 群 | 差 hPa（MSLP−Q） |
| --- | --- | --- | --- | --- |
| RJFM | 19 | 1021.710 | Q1020 | +1.710 |
| RJFT | 632 | 1023.771 | Q1022 | +1.771 |
| RJFK | 891 | 1022.093 | Q1020 | +2.093 |
| RJAF | 2157 | 1014.445 | Q1009 | +5.445 |

本比較には予報誤差・格子解像度・通報分解能の影響も含まれる。

## ワークシート参照関係と単位換算

- [#382 W&B 確認・Excel 出力](https://github.com/Yuto-24/NavMate/issues/382) の非公開原本について、入力形式と参照関係を確認した。
- `INPUT!C17` と `INPUT!C23` は `inHg × 100` の数値を受け取る（例 `2978` は `29.78 inHg`）。
- `DATA!O5` と `DATA!O9` は基準 `2992` からの差 `1` あたり `10 ft` で扱う。
- 丸め前の単位換算式は [NIST 圧力単位換算](https://www.nist.gov/pml/owm/metric-si/unit-conversion/pressure-and-gas-flow-unit-conversions) に基づく `hPa ÷ 33.86389 × 100` を用いる。inHg の小数第 2 位まで四捨五入した参考値を 100 倍した整数で扱う。

## 上流 jma-gpv-weather 向け最小要件案

上流 [#28 MSLP 単独照会](https://github.com/Yuto-24/jma-gpv-weather/issues/28) と [PR #29 MSLP 単独照会](https://github.com/Yuto-24/jma-gpv-weather/pull/29) の公開 `MslpQuery`・`MsmPreparedData.query_mslp` を検証に利用した。NavMate 側は非公開配列を参照しない。

| 観点 | 最小要件と受入条件案 |
| --- | --- |
| 公開 API | MSM の固定 Run・位置・時刻を指定し、モデル地形 Pzs 不要で MSLP を直接照会できる独立した公開 API を設ける |
| 返却項目 | 値（Pa）、モデル、Run、要求時刻と実使用時刻、出典、欠損状態を返す |
| 時間処理 | 正時は当該 1 面のみ使用する。端数時刻は直前・直後の毎時 2 面で補間し、必要時刻を飛ばした補間や外挿は行わない（例 04 時欠測を 03 時・05 時で補わない） |
| 実行環境 | desktop と portable / Pyodide で同等の結果を返す |
| 異常・欠損系 | 旧データ（MSLP 未収録）・領域外・NaN・時刻欠損を明示的に返す |
| 互換性と独立性 | 既存の風・気温照会に MSLP を必須化せず、上流 [#6 MSM Pzs](https://github.com/Yuto-24/jma-gpv-weather/issues/6) にも依存しない |

上流 [PR #30 配布準備](https://github.com/Yuto-24/jma-gpv-weather/pull/30) の正式マージから再現した [0.9.0 wheel](../../../vendor/README.md) に固定し、移植時にも SHA-256 の一致を確認した。

## NavMate 側の利用条件

### 確定済みの利用条件

- 参照対象は有効な計算結果の MSM Run、出発時刻（ETD）、到着時刻（[ETD に最終区間の採用累積秒を加算した時刻](../../../src/autonavlog/web/facade.py#L1107-L1114)）とする。
- FTD と GSM は対象外であり、欠損や不一致は出発・到着ごとに未取得とし、標準値での代用・別モデルへの切替・再計算・Run の自動更新は行わない。
- 画面では MSLP 由来の非公式な推定 QNH 参考値であること、モデル、Run、有効時刻、取得元を明示し、手動修正を許可する。
- 手入力を優先し、編集と下書きの保存は [#381 W&B 共通入力](https://github.com/Yuto-24/NavMate/issues/381)、確認と Excel 出力は [#382 W&B 確認・Excel 出力](https://github.com/Yuto-24/NavMate/issues/382) で扱う。

### #381（W&B 共通入力）接続契約

- **接続先**　[`web/src/weightBalanceQnh.ts`](../../../web/src/weightBalanceQnh.ts) を #381（W&B 共通入力）の Draft PR [#753](https://github.com/Yuto-24/NavMate/blob/a4247fd85d5ae654f4b7cce5509f17c465746c3d/web/src/weightBalanceInput.ts) の `buildWbInput` 内 `conditions(end)` へ一時接続した。
- **対象・時刻**　`wbMslpTarget(project, flight, end, airport)` は #381 の `flightValues` 検証済み `flight`（未計算・失敗・古い場合は `null`）から固定 MSM Run・空港 ID と座標、および出発 `project.planned_departure_time_jst` または到着 `flight.etaUtc`（ETD + 最終採用累積秒）を UTC ISO ミリ秒（端数も維持）で指定する。
- **出典・照合**　上流の `values["mslp_pa"]`（`mslpPa`）、`provenance.initial_time_utc`、`provenance.trace` のモデル・座標・`valid_time_utc`・`used_times_utc`（正時 1 面または前後毎時 2 面昇順）、照会元の空港 ID を `WbMslpSample` へ対応づける。`sample.validTimeUtc` と `usedTimesUtc` は UTC の ISO ミリ秒 Z へ正規化し、`.629Z` 等は保持して正時は `.000Z` とする。Lsurf 原本の `source_hashes` とは別に、区画別に照合した NPZ の `assetSha256` を使う。既存 [`local_forecast.py`](../../../src/autonavlog/weather/local_forecast.py#L155) の `prepared_assets[str(run)]` は最後の区画の SHA しか保持しないためである。
- **返却**　元 Pa を `33.86389 Pa` 単位で `roundHalfUp` し `source`（`mslp-estimate`）・`value`（inHg）・`hundredths`（Excel 用整数）・`sample` を返す。末尾 0 を含む小数 2 桁表示に精度保証はない。FTD／GSM は `inapplicable`、欠測・不一致は `missing`（`value` は `null`、`reason` 付き、片側独立）。
- **手入力**　``number(`${end}.qnhInHg`, candidate.value, candidate.source)`` の再利用と `Source` 拡張・自動候補別保持で手入力優先と解除復帰を両立する。保存は `edits` のみ、#382（Excel 出力）および [#750 SR22-Weight-Balance 連携](https://github.com/Yuto-24/NavMate/issues/750) との共用を想定する。

一時領域で #753（`8552c213`）の `buildWbInput` 内 `conditions(end)` へ仮接続し、strict 型検査と Node 実行を通過した。`calculated-msm.json` と `msm-portable` 実 fixture（Run `20260915180000`・9/16 03 UTC 宮崎 `101368.71670645394 Pa`→`29.93`）で手入力 `29.77` 優先・解除復帰・欠測／stale 保持・不正値手動 `null`・到着欠損・Project と結果の不変を確認した。

### 確認済み方針

2026-12-29 の #380 再開時の本人指示により、参考値は inHg の小数第 2 位まで四捨五入し、追加取得は行わない。地域制限も新たに設けない。

### 旧提案（合意前の記録）

1. 対象範囲は固定 MSM Run の取得済み区画の実収録範囲全体を推奨する。九州 7 空港のみではそれ以外が手入力となる。なお全国全時刻の収録は保証しない。
2. 製品採用時の丸めは九州 WX 準拠の四捨五入を推奨する。切捨てでは四捨五入に対し差 0 か −0.01 inHg（Excel 気圧高度で 0 か +10 ft）となる。
3. 新規通信なしを推奨し、キャッシュ外の区画は手動入力とする。新規通信を許すと同サイトから追加ダウンロードとなる（今回のカタログの最新 Run で最大 1 区画 4,791,526 bytes）。
