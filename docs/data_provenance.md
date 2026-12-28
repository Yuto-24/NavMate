# データ来歴

この文書は、NavMateに同梱するデータについて、公開可能な範囲の来歴と制限を記録します。航空大学校の内部運用資料については、参照・検証した事実と採用済みNavMate Policyだけを示し、章節、ページ、原文要約、hashなど原資料の内容を復元しやすくする対応情報は収録しません。詳細は[出典・provenance方針](source_policy.md)を参照してください。

## SR22 G6性能データ

実行時の性能入力は`data/performance`に同梱するCSVです。

現行SR22 G6データはCirrus Design SR22 Airplane Flight Manual / Pilot's Operating Handbook, P/N 13772-006 Reissue Aを基礎としています。Revision A1のLOEP上、使用しているSection 5の性能頁5-30〜5-34はReissue Aです。

- 上昇原表の節点を再抽出し、同梱CSVとの全行比較を行っています。
- 巡航原表159行を再抽出し、同梱CSVとの全行比較を行っています。
- 実行時には`data/performance/manifest.json`のSHA-256で同梱CSVを検証します。
- POH由来の直接値と、NavMateによる補間・外挿Policyは区別してCalculation metadataへ保持します。
- `VERIFIED`は転記内容とmanifest整合を示すもので、対象機への適用性、運航承認、校内承認を意味しません。

## 空港・Route参照データ

`data/reference/default`は、空港、Route point、Check Pointの既定参照値を保持します。

空港の位置・標高等については公開AIP等の出典を保持します。一方、内部運用資料を参照して検証した場周高度等については、`AutoNavLog validated reference policy`として保持し、元資料のページ、hash、詳細な対応関係は収録しません。

地図と経路入力には、[国土交通省の空港一覧](https://www.mlit.go.jp/koku/15_bf_000310.html)（2026年9月1日現在）の拠点空港と地方管理空港のうち、供用中の81空港を収録します。[供用休止中の礼文空港（RJCR）](https://www.mlit.go.jp/koku/content/001975769.pdf#page=1)は含めません。既存14空港の行は変更していません。

追加67空港の標点・標高は、[気象庁の航空気候情報2025年版](https://www.jma.go.jp/jma/kishou/know/kouku/2_kannsoku/28_kikohyo/kikohyomain.html)で確認しました。未掲載の7空港と、航空気候情報の座標が飛行場標点と一致しない福岡はAIP Japanの各空港 AD 2.2を採用しています。個別の資料・版は `airports.csv` の出典欄に記録しています。場周高度が未登録の場合は[計算規則](calculation_rules.md#visual-arrival)に従い、FEから場周高度を求めます。NOTAM・MSMの配信対象は変わりません。

参照値はProjectへsnapshotとして保存されます。後からmasterが更新されても、既存Projectの計算結果を暗黙に別の参照値へ切り替えません。

## 磁気偏差

通常の磁気偏差には[NOAAのWMM2025](https://www.ncei.noaa.gov/products/world-magnetic-model)を使います。[配布ファイル](https://www.ncei.noaa.gov/sites/default/files/2024-12/WMM2025COF.zip)の `WMM2025.COF` を同梱し、端末内で計算します。出発VORの公示偏差は別途、下記の局データから取得します。

## NAV LOGのVOR/DME基準局

VOR/DME 基準局カタログは、JCAB AIP AD 2 / ENR 4.1から転記した、
RJFM ARPから540 km圏内の基準局データです。カタログ全体の基準サイクル（2026-08-06）に加え、
個別局ごとに異なる確認サイクルを保持している場合はその局だけの確認サイクルを示します。
NAV LOGの選択欄も選択局のサイクルを表示します。
各局に元PDF名・1始まりのPDFページ番号・偏差の出典を保持します。
この単一カタログをWebとPythonで共用します。出発専用局の公示偏差も同じカタログで管理し、出発専用局はVOR/DME一覧に含めません。
空港ごとの対応局と公示偏差の出典は[転記値と出典記録](evidence/airport-vor-departure.json)に記録しています（`OYE`は保存済み`RJOB__AD2_20260806.pdf` p.7、AD 2.19〔ページ有効日 2025-03-20〕にて`VOR (8°W/2016) OYE`、座標`344501.38N/1335006.20E`を2026-11-15に確認）。配布と保守の詳細は[出発VORの磁気基準](airport-vor-departure.md#第1-legの磁気基準)を参照してください。

天草（AKE）は同サイクルの`AD2_Combine/RJDA__20251201.pdf`、PDF 6ページの
RJDA AD2-6 / AD 2.19（ページ適用日2018-01-04）で照合しました。
113.45 MHz、32°28′48.85″N / 130°09′39.48″E、VOR局偏差7°W（2016）を採用し、
空港全体のMAG VARは使いません。元PDFのSHA-256は
`71673449f5c131d7065cb5c87b5e41953755788cc7736416c1dc181fafa19e51`です。
これは既存サイクル内の欠落補正であり、データセット全体の更新ではありません。

清水（SUC）は利用者提供のJCAB AIP `ENR_20261001.pdf`、PDF 541ページの
ENR 4.1-21（ページ適用日2026-10-01）で照合しました。公式資料の入口は
[SWIM portal](https://top.swim.mlit.go.jp/swim)です。元PDFのSHA-256は
`5f30504f557ab31bbac5a1d0369da6e71b58cd6abc1af938f70a0100df87331a`です。
元PDF画像の独立照合と本文抽出の照合に基づき、SHIMIZU VOR（SUC、115.2 MHz、H24）の
32°45′21.49″N / 132°59′47.93″E、VOR局偏差7°W（2020）を採用します。
同PDFの航空路表はSHIMIZU VORTAC（SUC）と記載しており、既存の施設種別は`VORTAC`です。

ENR 4.1-21はVORとTACANを別行で掲載しています。TACAN行の座標
32°45′21.47″N / 132°59′45.05″E、453.8 m / 1489 ftのDME標高、
CH-99X / 1186 MHz、TACAN AZM unusableの000°–020° / 160°–180° / 290°–310°は、
VOR座標・周波数・局偏差に混ぜません。現行schemaと距離計算の意味は従来どおりで、
VOR座標からTOへのWGS84地表距離を表示し、別のTACANアンテナ位置やslant rangeは計算しません。

SUCだけに2026-10-01の確認サイクルおよび出典の記録（適用日・節・元PDFのSHA-256）を保持します。
既存32局を2026-10-01確認済みと扱うものではありません。
この追加はAIPの当該ページに基づく参照データ更新であり、ライブNOTAM / SUPの確認、
現在の供用状態や電波受信可能性の保証は含みません。

## RJFM参照パック

`data/reference/rjfm`は、RJFM専用の経路・空域・案内Policyに必要な固定参照値を保持します。

参照パックには次を含みます。

- AIP等の公開資料から確認したRJFM / RWY / MZEの参照値
- 国土交通省の公開告示から確認した宮崎特別管制区の参照値
- 国土交通省・国土地理院が公開する民間訓練試験空域の表示用参照
- NavMateが採用するUMK / OVER FIELD / OMARUの参照座標と不確実性
- RJFM北行き専用Policyと利用者決定に基づく実装値

内部運用資料から確認した情報については、資料を参照して検証した事実だけを記録し、元資料の章節、ページ、ファイルhash、規則との対応表は公開しません。

UMK / OVER FIELD / OMARUの同梱座標は`UNVERIFIED_MAP_DIGITIZATION`として扱い、推定誤差を保持します。一致するKML座標がある場合は、同梱値より利用者のKMLを優先します。

RJFM参照パックはmanifestのpayload SHA-256で検証します。参照データの内容が変更された場合は採用参照値の違いを検出し、以前の計算結果と区別して扱います。

## 公開資料

AIP、国土交通省告示、国土地理院API等、公開資料については、再現性と更新確認のためURL、取得日、適用日、SHA-256等を保持する場合があります。

国土地理院の民間訓練試験空域GeoJSONはWeb表示時にライブ取得します。変化するGeoJSON本文はversioned payloadのhash対象外で、NAV LOGやPCA制約の計算入力には使用しません。

## 気象

MSMの上空風・気温と地上気温にはForecast Run、元URL、source hash、補間方法、格子・気圧面traceを保存します。

目的地風はAviationWeather.govのTAFを出典とします。採用したTAFは目的空港情報として表示しますが、VREPから目的空港までの航法計算はCALM固定です。

## Project と計算結果の保存

Project は入力、手動値、選択した参照データを最新の作業中下書きとして保存し、明示保存時にはチェックポイントを更新します。

最後にブロッカーなしで完了した計算結果は Project ごとに 1 件だけ保持し、計算時の計画スナップショット、計算結果、Forecast Run 等の来歴とともに保存します。履歴を無制限に蓄積する方式ではありません。

## AIP地図表示用データ（2026-10-29有効）

SWIM portalのAIPファイルダウンロードサービスから配布されたKML・Shapefileのレイヤー構成、ハッシュと有効日を [`docs/reference/aip_map_geodata_20261029.md`](reference/aip_map_geodata_20261029.md) および [`data/reference/aip/20261029/source_manifest.json`](../data/reference/aip/20261029/source_manifest.json) へ記録しています。元ZIP 3個はRepositoryへ改変せず登録済みで、manifestのSHA-256と一致します（2026-10-29確認）。MAP向けruntimeデータは #311 の正規化手順でStatic artifactに同梱します。MAP表示と操作の受入は #312 が担当します。公示訓練空域は `Civil_training_and_testing_areas` を採用し、学校独自の空域境界を二重登録しません。既存のRJFM計算用境界は表示用ソースの登録だけで変更しません。

- TCA（ターミナル・コントロール・エリア）表示データ（静的アプリ同梱・ZIP/fingerprint 対象外）: [reference/tca.md](reference/tca.md)
