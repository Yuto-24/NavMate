# [#322 AIP更新の自動化](https://github.com/Yuto-24/NavMate/issues/322) に向けた空港台帳の照合と SWIM の提供条件

2026-12-27 時点の `origin/main`（`cb9bd037`）を対象とした。

EFF20261029 の地図用データ（S2002）の飛行場標点（ARP）127 件に対し、現行台帳の 81 空港すべてを ICAO で一意に照合できた。残る 46 件は地図のみに存在する。緯度・経度を小数 6 桁で比較すると、AIP 由来の 22 空港は一致した。一方、気象庁由来の 59 空港には座標差があり、最大差は壱岐（RJDB）の 1,354.66 m であった。地図の ARP には標高属性も含まれていない。この座標差は異種資料間の違いであり、誤りや更新とは断定できない。

EFF20261029 の S2002 `3_AIP`（KML・Shapefile）原本 3 ZIP について、SHA-256・サイズ・CRC を確認した。`data/reference/aip/20261029/source_manifest.json` には公表通知日 10/22 が記録されているが、取得日時は未収録である。

壱岐の台帳は `33.7428333333, 129.7983333333`（[気象庁 RJDB 航空気候表](https://www.jma.go.jp/jma/kishou/know/kouku/2_kannsoku/28_kikohyo/RJDB.pdf#page=1)）、SHP 側は約 `33.749167, 129.785833` であった。桁の丸めは今回の照合に限る。

既存の `read_shape_layer` と `read_kml_layer` で ARP の Shapefile と KML の全 127 件を `ICAO_ID` により一意に照合したところ、`equals_exact` の許容差 `1e-9` 度で全件の形状が一致した。59 空港の座標差は 2 形式の座標差では説明できない。

## アプリ側の出典と格納先

| 項目 | 出典と利用 | 格納先 |
| --- | --- | --- |
| 空港台帳 | 81 空港（AIP AD 2.2 を含む 22、気象庁 59）。地図・経路・到着計算で利用する（場周高度は別方針）。 | `data/reference/default/airports.csv` |
| AIP 原本・地図生成 | EFF20261029 S2002 `3_AIP`（KML・Shapefile）原本と静的生成。[#480 地図の正規化](https://github.com/Yuto-24/NavMate/pull/480)では日付と照合例外を固定。配布検査は 25 レイヤー、Shapefile 5,276 件、KML 5,271 件を前提とする。 | `data/reference/aip/20261029/source_manifest.json`、`scripts/reference/build_aip_runtime.py`、`web/scripts/static-artifact.mjs` |
| 地図・経路 NOTAM | ARP と無線施設を参照する。 | `web/src/notamFacility.ts` |
| VREP | [#510 公表座標への移行](https://github.com/Yuto-24/NavMate/pull/510)を含む [#509 空域表示と VREP](https://github.com/Yuto-24/NavMate/pull/509) で `Visual_REP` 528 件を採用。公表座標と方位・距離を保持する。旧 115 件以外の ID と地図地物の ID は版と行番号に依存し、版をまたぐ照合には使えない。 | `data/reference/vrep.json` |
| RJFM 出発案内 | AD 2.12 の滑走路端座標・方位・標高と AD 2.19 の MZE を格納する。 | `data/reference/rjfm/rjfm-reference.json` |
| RJFM 帰路案内 | ENR 4.1 の MZE と ENR 5.3-21 の KS4-3 計算境界を格納する（表示用とは別）。 | `data/reference/rjfm-inbound-guidance/rjfm-inbound-guidance-reference.json` |
| VOR 局 | AD2・ENR 4.1 を出典とし、NAV LOG で利用する。 | `src/autonavlog/nav/data/vor_stations.json` |

## SWIM サービス別の仕様と提供条件

M2001・P2005 の概要ページに記載の説明書 1.1.0 とデータ製品仕様書（DPS）1.3.0 は、PDF 本体と版が異なる。

### S2002（ファイル提供）

[S2002 サービス詳細](https://top.swim.mlit.go.jp/swim/servicedetails/document/S2002)の説明書 1.1.1（10/22）§§4–6、§6(2)c 特則、§6(2)c.3、および利用ガイド §7 を確認した。ポータルアカウントの作成と利用開始のみで審査なく利用でき、ブラウザでファイルを選択して取得する。§6(2)c.3 には SHP・KML・AIXM の記載があるが、AIXM ファイルを入手できるかは未確認である。

### M2001・P2005（メッセージ転送・Pub/Sub 配信）

[M2001 サービス詳細](https://top.swim.mlit.go.jp/swim/servicedetails/document/M2001)（初回全件メッセージ転送）と [P2005 サービス詳細](https://top.swim.mlit.go.jp/swim/servicedetails/document/P2005)（更新 Pub/Sub）のサービス説明書 1.2.0（11/30）§4 と §6(4)b 特則を確認した。利用対象は管制機関・運航者・空港管理者・提供者が必要と認める航空交通管理関係者に限られる。利用には対象証明、申請書、審査、受信システムが必要であり、当プロジェクトの利用資格は未確認である。

### 費用・規約・再配布条件

[SWIM FAQ](https://top.swim.mlit.go.jp/swim/help) #52 によると、現時点の利用料は無償だが利用環境は自己負担である。同 FAQ #104 には AMQP push の記載がある。利用条件の全体は [SWIM 利用規約](https://top.swim.mlit.go.jp/swim/terms.html)の別紙 2 と各特則に定められている。

M2001・P2005 §6(4)b と S2002 §6(2)c の各特則は、第三者向け公衆送信等を行う場合の条件を定めている。運航用なら最新・正確な情報を維持する必要があり、保証できない場合は最新の正しい情報ではない可能性を明示する。非運航用であっても運航に使われ得る場合は、運航不可を明示しなければならない。

各特則が対象とするコンテンツは出典明記が不要であり、国や情報サービス提供者等が制作したと誤認させなければ加工表示も不要である。ただし、アプリ内の既存出典はそのまま維持する。DPS 3.2 には航空用途限定の記載があり、用途適合・特則表示・個別法令・第三者権利は公開前に確認を要する。

### 受信仕様と AIXM フォーマット

共通編 2.2.3・3.2 では、AMQP 1.0 キュー認証と利用者単位の複数サービス共通受信キューが規定されている。無通信が 1 時間続いた後の再接続と、受信メッセージのコミットが必要である。

個別 API 1.0.3（12/17）§3.1 と別紙によると、配信ペイロードは ZIP＋Base64 形式の AIXM 5.1.1 である。初回は全地物が配信される。差分では前回発行以降に変更された地物の全 BASELINE と全 PERMDELTA が送られるため、差分内の欠落を削除とみなしてはならない。

DPS 1.4.0（12/3）§§3・8・9 によると、更新は AIRAC 28 日周期であり、ID 末尾は作成時刻を表す。運用では発行・取得・発効の日時を区別して扱う必要がある。日本別紙 ⑨ では `DesignatedPoint` に VREP の明記がない。日本別紙 ⑩ には進入管制区の下限が未記載の場合は 700 ft で登録され、実際と異なる場合があると記載されている。実受信、欠配時の再送、必要な項目の収録範囲は未確認である。

## 初期差分確認と PR 準備の手順

差分確認コマンドはリポジトリ直下の Docker `test` stage（依存導入済み）で実行する。いずれの実行でも結果は標準出力のみへ書き出し、入力の更新や外部通信は行わない。入力の検証に失敗した場合は非ゼロで終了する。なお、台帳の `created_at_utc` は作成日時であり、発行・取得・発効の日時とは区別する。

### 登録 ARP との照合

`python -m scripts.reference.diff_airports data/reference/default --registered-arp` を実行する。既存の build 処理で一時領域に正規化したデータを用いて照合を行う。

出力の `matched` に含まれる `catalog` と `arp` は緯度・経度の順で並び、`distance_m` は WGS84 で算出する。`map_only` と `missing_arp` は更新判定の対象としない。

### 参照 pack 間の差分確認

`python -m scripts.reference.diff_airports BEFORE AFTER` を実行する。引数には 2 つのディレクトリを指定する。同じ `dataset_id` を持ち、`id` が ICAO と一致する完全な参照 pack（`reference-manifest.json` と 3 CSV、既存の `open_pack` による検査を含む）が対象である。P2005 の配信データを直接入力することはできない。

出力 JSON の `changes` には、座標・標高の追加・変更・削除と出典が出力される。`other_fields` には名前・出典・場周高度などの変更列名が出力される。`csv_representation_only` は行順や表記などバイトのみが変更された場合を示す。

`changes_sha256` は、出力から読み取った `changes` の値（オブジェクト）だけを対象に再照合するためのハッシュである。`encoded` による直列化では、Python の `json.dumps` に `ensure_ascii=False`、`sort_keys=True`、`separators=(",", ":")`、`allow_nan=False` を指定する。続いて末尾に LF 1 個を付加して UTF-8 にエンコードし、そのバイト列から SHA-256 の 16 進表記を求める。表示用の `indent=2` で整形された JSON をそのままハッシュしても一致しない。

### PR 準備の確認事項

初期差分 PR を準備するときは、出典を確認する。併せて取得日時・公表日時・発効日時、変更による影響範囲、検証結果、未確認事項を記録する。Project と計算結果は維持する。

`dataset_id`、新旧それぞれの `revision` と `airports_sha256`、差分の `changes_sha256` で既存 PR を検索し、同じ差分の重複を防ぐ。新たに PR を作成する場合はこれらの値を本文に記録する。同じ版で内容が異なる場合は個別に確認し、ハッシュだけで自動採用しない。

## 未決事項

- 同日訂正、飛行予定日に有効な版がない場合、受信漏れがある場合の扱い
- 気象庁由来の 59 件の座標差の扱いと、VREP・地図地物の版をまたぐ照合方法
