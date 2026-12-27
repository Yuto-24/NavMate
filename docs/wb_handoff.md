# W&B サービスへの飛行条件の引継ぎ（#750 連携契約 v1 案）

NavMate で作成した 1 飛行分のフライト・燃料・発着気象条件を専用ファイルとして端末へ保存し、SR22-Weight-Balance で読み込むための連携仕様案である。機体固有の値、搭乗者・手荷物、内部 ID、Project 名はファイルに含めない。機体・搭乗者・手荷物は受信先で利用者が確認する。受信機能は [SR22-Weight-Balance #21](https://github.com/Yuto-24/SR22-Weight-Balance/issues/21) で扱う。

- **両方式併存（#378 / 2026-12-27）** Excel 出力とサービス連携を併存させる。
- **共通入力の前提（#381）** W&B 条件の保存と共通入力は [local_persistence.md](./local_persistence.md#wb条件の保存と共通入力381) に従う。

## BOFの扱い（承認済み）

2026-12-28 01:35 JST の本人承認（#750 作業指示）に基づき、受信側に渡す BOF は NAV LOG 表示値に一本化する。[#381 共通入力](https://github.com/Yuto-24/NavMate/pull/753) の `flight.bof.gal` をそのまま `navBofUsGal` として渡す。呼出側での値の選択、追加の丸め、内部計算値の転送は行わない。

BOF は区間ごとの丸めを反映した `CLIMB + CRUISE + DESCENT + TGL + ADDITIONAL` の合計で、予備燃料と地上消費を除く。FOB は地上消費前の値とし、地上消費は `taxiRunupUsGal` で別に一度だけ扱う。

## 未決事項

今回の承認は BOF に限る。受渡し方式、必須項目（機体・搭乗者・手荷物の入力要否を含む）、風向の磁方位との対応や風の扱い、計画時刻と予報選択の扱いは未決である。以下のファイル形式と受信手順は提案である。

## ファイル契約 v1（案）

- **ファイル名と形式** `navmate-sr22-flight.json`（UTF-8 JSON）。
- **合成例** [wb-handoff-v1.json](../web/e2e/fixtures/wb-handoff-v1.json) を参照する。
- **必須と厳格検証** 全キーを必須とし、欠落・余分なキー・未知の `format`・未知の `version`・型違い・範囲外・不正な `source` の組み合わせはすべて拒否する。
- **単位固定** 単位はキー名で固定し、単位指定キーは設けない。

### フィールド一覧と単位

| キー | 型・形式 | 制約・単位 | 備考 |
| --- | --- | --- | --- |
| `format` | string | `"navmate.sr22-flight"` 固定 | 未知値は拒否 |
| `version` | integer | `1` 固定 | 未知版は拒否 |
| `flightDate` | string | `YYYY-MM-DD` | 飛行日 |
| `etdJst` | string | ISO 8601（JST `+09:00`、秒付き） | 計画出発時刻 |
| `etaUtc` | string | ISO 8601（UTC `Z`、ミリ秒精度） | ミリ秒未満切り捨て |
| `eteSeconds` | number | `> 0`（秒、小数秒可） | 消費燃料の算出には不使用 |
| `fobUsGal` | number | `> 0` かつ `<= 200`、小数 6 桁まで | 地上控除前 FOB（US gal） |
| `navBofUsGal` | number | `>= 0`、`0.1` 刻み（US gal） | 区間丸め合計（`RESERVE`・地上消費除外） |
| `taxiRunupUsGal` | number | `1.5` または `0`（US gal） | 地上消費 |
| `departure` / `arrival` | object | 発着各 1 オブジェクト | `icao` と条件 5 項目を保持 |
| `*.icao` | string | ICAO コード（英大文字 4 文字） | 発着空港 |
| `*.runway` | `{ value, source }` | `01`〜`36` + 任意 `L`/`C`/`R` または `null` | 滑走路番号 |
| `*.oatC` | `{ value, source }` | 有限数値（℃）または `null` | 外気温 |
| `*.windFromDeg` | `{ value, source }` | `0`〜`360`（° FROM）または `null` | 参考値 |
| `*.windKt` | `{ value, source }` | `>= 0`（kt）または `null` | 参考値 |
| `*.qnhInHg` | `{ value, source }` | `0.01`〜`99.99`（inHg、小数 2 桁まで）または `null` | 正の QNH（×100 で 4 桁相当） |

### 時刻換算の例

- `etdJst` が `2026-09-16T12:00:00+09:00`（12:00 JST）で `eteSeconds` が `3079.30752590058` 秒のとき、`etaUtc` はミリ秒未満を切り捨てて `2026-09-16T03:51:19.307Z` とする。

### 発着別 `source`・変風・欠測の扱い

`departure` と `arrival` は互いに独立し、発着それぞれの項目ごとに `source` を記録する。

| 項目 | 値あり（`value !== null`）の `source` | 欠測（`value === null`）の `source` |
| --- | --- | --- |
| `runway` | `manual` | `missing` |
| `qnhInHg` | `manual` | `missing` / `inapplicable`（`inapplicable` は QNH のみ許可） |
| `oatC` | `manual` / `navlog` / `ftd` | `missing` |
| `windFromDeg` / `windKt` | `manual` / `taf` / `ftd` | `missing` |

- **変風（`VRB` 等）** 風向が一意に定まらない場合は数値へ変換せず `windFromDeg` を `null`、`source` を `missing` とする。
- **欠測と静穏の区別** 未入力・未取得は `0` 等で埋めず `value` を `null`、`source` を `missing` とする。静穏風（`0 kt`）は `windKt` に `0` を記録し欠測と区別する。

## 受信側 `INPUT` 対応と誤適用防止（別 PR 向け案）

受信側の [INPUT](https://github.com/Yuto-24/SR22-Weight-Balance/blob/093052f898a2ade60bece735d69989498afb3970/web/app.js) と [燃料計算](https://github.com/Yuto-24/SR22-Weight-Balance/blob/093052f898a2ade60bece735d69989498afb3970/web/balance.js) に対する第 1 レグの対応案を示す。この版に取込機能はない。

| JSON キー | 受信側 `INPUT` | 適用・誤適用防止ルール |
| --- | --- | --- |
| `flightDate` | `date` | 出発日の JST 日付を使う。ETD の日付と一致し、ETD に ETE を加えた時刻が ETA と一致することを確認する |
| `fobUsGal` | `fuel` | 地上控除前 FOB（US gal、`6 lb/gal`）として対応する |
| `navBofUsGal` | `burnMode`（`nav`）・`burn` | `burnMode` を `nav` にし `burn` へ適用する。`eteSeconds` で消費を求めない。受信側は 1 飛行ごとに 0.1 US gal 単位で切り上げる |
| `taxiRunupUsGal` | `taxi`（`yes` / `no`） | `1.5` は `yes`（`9 lb` 控除）、`0` は `no`（`0 lb` 控除）とし 1 回のみ控除する（二重控除を禁止） |
| `etdJst` / `etaUtc` / `eteSeconds` | 該当欄なし（予報時刻と独立） | 予報選択時刻へ自動適用せず、現行に無い計画時刻欄を推測補完しない |
| `departure.icao` / `arrival.icao` | `dep` / `dest` | 未対応空港は誤適用せず利用者へ確認を求める |
| `*.runway` | `depRWY`・`destRWY` | 未対応滑走路や欠測は前の飛行の値で補わず利用者へ確認を求める |
| `*.qnhInHg` | `depQnh`・`destQnh`（4 桁） | ×100 の 4 桁へ変換する（`29.78` → `2978`）。欠測・`inapplicable` は確認を求める |
| `*.oatC` | `depTemp`・`destTemp`（℃） | 有限数値を適用し、欠測時は確認を求める |
| `*.windFromDeg` / `*.windKt` | 風（磁方位 `DDDSS`） | TAF は真方位であり `manual`・`ftd` も方位基準宣言が無いため、磁方位 `DDDSS` へ自動変換・自動適用せず参考値にとどめる（変風・欠測時も同様） |

- **ファイル全体の拒否** 未知の `format`・未知の `version`・必須キー欠落・余分なキー・型や範囲の異常を検知した場合は、一部だけ取り込まずファイル全体を拒否する。
- **除外項目の確認** 機体・搭乗者・手荷物・マスターは受信側で利用者が必ず確認・選択する。
- 読み込み失敗・検証失敗・キャンセル時に、既存の入力値、機体、搭乗者、手荷物、後続レグを破壊せず保護する。
- 利用者による内容確認の前にフォームへ適用せず、失敗・中断後も再試行できる状態を維持する。

### 燃料残量の検算例

合成例では FOB が 90 US gal、BOF の内部計算値が 16.020205… US gal、NAV LOG 表示値が 16.0 US gal である。`navBofUsGal` に `16` を渡し、燃料を `6 lb/gal` で換算すると、残燃料は次のとおりとなる。

- `taxiRunupUsGal` が `1.5`（受信側 `taxi` は `yes`、`9 lb` を 1 回控除）のとき、残燃料は `72.5 gal`（`90 - 1.5 - 16`）。
- `taxiRunupUsGal` が `0`（受信側 `taxi` は `no`、`0 lb` 控除）のとき、残燃料は `74 gal`（`90 - 0 - 16`）。

## 出力前照合・再試行・保証範囲（案）

- **出力直前の再照合** ファイル生成の直前に [#381 共通入力](./local_persistence.md#wb条件の保存と共通入力381) と最新状態を照合し、次のいずれかに該当すれば出力を中断する。
  1. 画面表示や直前の計算結果が最新条件と一致しない（古い計算結果の防止）。
  2. 未反映の編集が残っている。
  3. 認証状態が変化している。
  4. 対象 Project の保存トークン不一致など同期競合・保存競合がある。
  5. マスター（機体・プロフィール・教官・手荷物）の更新で前提が変化している、またはマスター・搭乗者・内部 ID・Project 情報などの禁止情報が出力対象へ混入している。
- **再試行** 照合で中断した場合は、保存・再読込・再計算または再ログイン後に再度出力を実行する。端末保存の失敗やキャンセル時も同じ出力操作から再試行でき、毎回出力直前の再照合を実行する。
- **漏出防止と保証範囲** 飛行条件の値を URL・ログ・外部通信へ出力しない。出力ファイルは端末上に残存し、NavMate が保証するのは出力時点の条件との一致のみとする（端末保存の完了や受信側への反映完了は保証しない）。
