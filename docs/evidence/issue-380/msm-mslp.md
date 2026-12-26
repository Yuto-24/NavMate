# W&B 専用の MSLP 由来推定 QNH 参考値（#380）

## 結論と位置づけ

現行の上流ライブラリ `jma-gpv-weather` にはモデル地形（Pzs）不要で海面更正気圧（MSLP）を直接照会できる公開 API がないため、自動補完の実装には上流改修が必要である。

2026-12-27 JST 時点（NavMate `cb9bd037`）で、[Issue #380（W&B 専用の MSLP 由来推定 QNH 参考値）](https://github.com/Yuto-24/NavMate/issues/380) に向け、公開 API の仕様を確認し、配信ファイル・原本・観測を比較した。

- [#378 W&B・離着陸性能 Excel](https://github.com/Yuto-24/NavMate/issues/378) では、[#43 NAV LOG の PA=MSL 前提](https://github.com/Yuto-24/NavMate/issues/43)・Blocker・既存 Run 選択は変更しない。
- NavMate の製品コードと配信データは未変更であり、UI や API の仮実装は行わない。
- 上流 `jma-gpv-weather` の Issue 起票と改修は未実施であり、仕様協議と実装は別チャットで進める。

## 上流ライブラリの公開 API 検証

- 対象は Issue 起票時の 0.6.0（NavMate `d8a70b31` の vendor）と、現行 `pyproject.toml`・`vendor/README.md` の 0.8.0 である。上流 `main`（`e73d734b`）は 0.8.0 ビルド元 `dcfc7aad` とコードが同一である。両版とも MSLP を単独で照会する公開 API は存在しない。
- [EstimatedQnhQuery](https://github.com/Yuto-24/jma-gpv-weather/blob/e73d734b26ae308a6f6637bff211dc52749e1333/src/jma_gpv_weather/msm/dataset.py#L80-L116) はモデル地形 Pzs を必須とし、`diagnostic_mslp_pa` は算出成功時にのみ返る任意の診断値である。
- 0.8.0 の公開 API（`MsmPreparedData.from_bytes` と `MsmClient.prepare_run`）で、地形なし・2026-12-26 12:30 UTC・北緯 31.877 東経 131.449 を条件に後述の実配信 2 件を照会した。地上気温は取得できたが、既存の推定 QNH 照会は 2 件とも `MODEL_TERRAIN_UNAVAILABLE` で失敗した。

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

## METAR 観測 QNH との参考比較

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
- 丸め前の単位換算式は [NIST 圧力単位換算](https://www.nist.gov/pml/owm/metric-si/unit-conversion/pressure-and-gas-flow-unit-conversions) に基づく `hPa ÷ 33.86389 × 100` を用いる。整数化規則は未合意である。

## 上流 jma-gpv-weather 向け最小要件案

上流にはモデル地形（Pzs）不要かつ欠測時刻を飛ばした補間・外挿なしの独立した公開 MSLP 照会 API を提案する。

| 観点 | 最小要件と受入条件案 |
| --- | --- |
| 公開 API | MSM の固定 Run・位置・時刻を指定し、モデル地形 Pzs 不要で MSLP を直接照会できる独立した公開 API を設ける |
| 返却項目 | 値（Pa）、モデル、Run、要求時刻と実使用時刻、出典、欠損状態を返す |
| 時間処理 | 正時は当該 1 面のみ使用する。端数時刻は直前・直後の毎時 2 面で補間し、必要時刻を飛ばした補間や外挿は行わない（例 04 時欠測を 03 時・05 時で補わない） |
| 実行環境 | desktop と portable / Pyodide で同等の結果を返す |
| 異常・欠損系 | 旧データ（MSLP 未収録）・領域外・NaN・時刻欠損を明示的に返す |
| 互換性と独立性 | 既存の風・気温照会に MSLP を必須化せず、上流 [#6 MSM Pzs](https://github.com/Yuto-24/jma-gpv-weather/issues/6) にも依存しない |

## NavMate 側の確定利用条件と未確定事項

### 確定済みの利用条件

- 参照対象は有効な計算結果の MSM Run、出発時刻（ETD）、到着時刻（[ETD に最終区間の採用累積秒を加算した時刻](../../../src/autonavlog/web/facade.py#L1077-L1085)）とする。
- FTD 指定時、取得失敗、未配信、Run 不一致、範囲外は未取得と明示し、手入力に委ねる。標準値代用、別モデル切替、計算再実行、Run 更新は行わない。
- 画面では MSLP 由来の非公式な推定 QNH 参考値であること、モデル、Run、有効時刻、取得元を明示し、手動修正を許可する。
- 保存は [#381 W&B 保存](https://github.com/Yuto-24/NavMate/issues/381)、確認と Excel 出力は [#382 W&B 確認・Excel 出力](https://github.com/Yuto-24/NavMate/issues/382) で扱う。

### 未確定事項

- 自動補完の適用範囲（追加検証済み空港への限定か、MSM 領域内の全域か）
- 丸め前換算値から `inHg × 100` への整数化規則（切り捨てか四捨五入か）
