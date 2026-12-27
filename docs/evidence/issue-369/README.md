# #369 MSFS 2020 SR22自動飛行予習の技術調査報告

## 結論と未確認事項

[#369 機体制御・気象再現](https://github.com/Yuto-24/NavMate/issues/369) の技術調査により [#368 MSFS自動飛行予習](https://github.com/Yuto-24/NavMate/issues/368) に必要な計画・制御・気象の境界を整理したが、MSFS内の飛行追従と動的気象再現はいずれも未実証である。

`FlightSimulator.exe` `1.40.4.0`（Steamビルド `26825002`）稼働中の接続試験は全8回とも `SimConnect_Open` が `0x80004005`（`E_FAIL`）で失敗した。`RECV_OPEN` 未受信のため `Sim` や `Pause_EX1` は未取得で、操縦制御や気象再現も未検証である。2026-12-26の停止時観測（`1.39.12.0`）は負の対照として残し、2026-12-28 01時26分〜02時03分 JST（NavMate `5af2bb11`）の実測を追加した。詳細は[起動後の接続試験](./probes.md#live-1404)を参照。

同じ指示による独立調査 5 件を比較したところ、本体と対象機の利用権を既に持つ環境では Windows x64 外部プロセスと公式 SimConnect の組み合わせが候補となる一方、実測前は許容差も無料の動的気象再現も未確定である点で一致した。

気象再現は、無料の外部公開APIだけで計画通過時刻または位置に応じた風・気温の動的更新を行う手段が未立証である。公式SimConnectの旧気象APIは非推奨であり、標準 `.WPR` プリセットの事前生成や手動切替は要件未達と判定する。ゲーム内JavaScriptリスナー経由の一時プリセット更新を無料候補として抽出したが、実環境への反映遅延や高度別気温の再現性は未検証である。

親要件の範囲縮小、有料アドオン前提化、自動離着陸の追加はいずれも未承認であり、実測結果を得た後に必要な場合のみ判断を仰ぐ。検証コードは [再現手順](./probes.md) に分離した。

## 検証環境と試験根拠

更新前の検証基準日は2026-12-26、対象リポジトリは NavMate `cb9bd03718a74014cba8d28d7ed196cf928f195f` である。ローカル環境で確認した構成要素と根拠を以下に示す。

- Windows Steam x64版 `FlightSimulator.exe` 1.39.12.0 の導入を確認した。Steamマニフェストの `buildid` 21580682 と `TargetBuildID` 26825002 が異なり、未取得の更新があった。本体未起動のため購入権の実行時照合や実行時 `TITLE`、SDK版、機体挙動は未確認である。当時は更新先が未確定だったが、[Sim Update 17（1.40.4.0）公式リリースノート](https://www.flightsimulator.com/release-notes-sim-update-17-1-40-4-0-now-available-msfs-2020/) にはSR22Tの自動始動・停止時のミクスチャ位置修正とSimConnectの一部メッセージ停止修正がある。更新後の実測は[起動後の接続試験](./probes.md#live-1404)を参照。
- 同梱 `SimConnect.dll`（x64、SHA256 `de5c30fc84ff3d3e2c06d629f23a1736aa20367c56f979eb9414ea708756fd56`）のエクスポート表から `SimConnect_Open`、`SimConnect_AddToDataDefinition`、`SimConnect_RequestDataOnSimObject`、`SimConnect_MapClientEventToSimEvent`、`SimConnect_TransmitClientEvent_EX1`、`SimConnect_WeatherSetObservation` 等の存在を確認した。本体停止中に64bit PowerShellから接続のみを実行し、`0x80004005`（`E_FAIL`、ハンドルなし）が返る負の対照を確認した（本体停止に伴う期待結果でありAPI故障とは断定しない）。[公式SDKリリースノート（0.24.5）](https://docs.flightsimulator.com/html/Introduction/Release_Notes.htm) は文書確認のみである。
- 機体パッケージ `asobo-aircraft-sr22`（0.2.19、`minimum_game_version` 1.38.2、作成 Working Title Simulations）で、`aircraft.cfg` の `title=SR22T Working Title`、`systems.cfg` の `autopilot_available=1`、`flight_director_available=1`、`autothrottle_available=0`、`use_no_default_bank=1`、`use_no_default_pitch=1`、`panel/PANEL.CFG` の WTG1000 PFD/MFD 構成を確認した。本機は [Premium Deluxe収録機](https://news.xbox.com/en-us/2022/12/07/microsoft-flight-simulator-celebrates-10-million-pilots/) であり、[Sim Update 14（1.35.21.0）](https://www.flightsimulator.com/sim-update-14/) で独自エンジンモデルとPerspective+ NXi相当へ改修されたSR22T G6である。NavMateの [性能表](../../data_provenance.md) が前提とするSR22 G6と性能を同一視できない。必要な権利の既有時は追加課金なしの候補だが、Standard単体や新規導入での無料利用とは断言しない。
- 計器・UIパッケージ `workingtitle-instruments-g1000`（1.4.2）および `fs-base-ui`（0.1.10）を Node 24.24.0 の模擬環境で静的分析・実行した。
- NavMate側の計画投影は [vertical_profile.py](../../../src/autonavlog/application/vertical_profile.py) の `project_vertical_profile` と [sources.zip](../issue-173/acceptance/sources.zip) 内の旧合成FTD 3件（`general-ftd`、RJFM帰路500 fpm、同1,000 fpm）で照合した。現行出力は全19セグメントが一致した。旧 `markers` になかった `ground_course_deg` 追加のみを除き全体が一致したが、元JSONとの完全一致とは扱わない。3件すべてで `vertical_descent_duration_seconds` 欠落時に `ValueError` となることを確認した。

## 機体制御の調査結果とMSFS上の試験案

### 静的確認と模擬実行の結果

導入済みWTG1000のJavaScript実装のうち `MFD.js` の `GarminAPStateManager` と `GarminAPConfig` は静的確認のみ行った。模擬試験は `garminsdk.js` の下記ハンドラと `msfssdk.js` を含む各directorのメソッド単位で実行し、一般的なSDK説明との相違は導入済み実装を優先して整理した。

- 模擬試験では `AP_HDG_HOLD_ON`、`FLIGHT_LEVEL_CHANGE_ON`、`AP_VS_ON`、`AP_ALT_HOLD_ON` の4入力を試した。送出先の `sendApModeEvent` をモックして引数 `HEADING`、`FLC`、`VS`、`ALT` での呼出を観測しただけであり、MSFS上でのモード有効化は未確認である。
- `APFLCDirector.activate` がFLC作動時に現在IAS 126から `K:AP_SPD_VAR_SET`（126）を発行する挙動は模擬試験で確認した。選択IASによるピッチ駆動は静的確認のみである。汎用SDK文書の出力調整説明とは異なるが、オートスロットルを持たないSR22Tでの実効性は未検証である。
- `APVSDirector.activate` は `AP_VS_VAR_SET_ENGLISH`（slot 1、模擬入力 `-180`）を発行する。モード有効化より先に目標値を送ると初期化で上書きされる可能性があるため、モード有効化後の目標設定と実測確認が必要である。また `MFD.js` の `alt-sel-compat` により `AP_ALT_VAR_SET_ENGLISH` が増減イベントへ変換され得る点に注意を要する。
- `THROTTLE1_SET` は当該APキーハンドラではAPイベントを発行しない。別経路でのエンジン出力応答はMSFS上での確認が必要である。巡航時の `%PWR` をスロットルレバー開度率と同一視してはならない。

### 接続・初期条件・モード別制御試験案

MSFS上の試験は [SimConnect SDK](https://docs.flightsimulator.com/html/Programming_Tools/SimConnect/SimConnect_SDK.htm) および [公式Visual Studioサンプル](https://docs.flightsimulator.com/html/Samples_And_Tutorials/Samples/VisualStudio/SimConnect_Samples.htm) に準拠し、[`SimConnect_Open`](https://docs.flightsimulator.com/html/Programming_Tools/SimConnect/API_Reference/General/SimConnect_Open.htm) 後の `SIMCONNECT_RECV_OPEN` 受信を確認してから開始する。ユーザー機（`SIMCONNECT_OBJECT_ID_USER`）に対し `AddToDataDefinition` と `RequestDataOnSimObject` で状態を取得し、`MapClientEventToSimEvent` と `TransmitClientEvent` または複数引数を扱う `TransmitClientEvent_EX1` で操作を送る（[API Reference](https://docs.flightsimulator.com/html/Programming_Tools/SimConnect/SimConnect_API_Reference.htm)）。イベントの送信成功のみを成立根拠とせず、非同期の `SIMCONNECT_RECV_EXCEPTION`、G1000上のFMA表示、各AP保持変数、シム内の機体応答をすべて分離して記録する。飛行中の座標や速度の強制上書きは制御成功と認めない。

- **初期配置と固定条件** 離着陸は対象外とし、試験では飛行中の機体を手動で計画位置と安定状態へ合わせて開始する。初期配置の自動化は切り分けて扱い、対象計画のスナップショットを固定した上で利用者の明示操作により制御を開始し、VREPは引継ぎ終点とする。実行時 `TITLE` と機体版、総重量と燃料量および重心（CG）、混合比、周辺機器の接続状態、操縦支援設定（アシスト全オフ）、QNH規正、シミュレーション速度1倍速、風と気温の固定条件を記録する。
- **経路追従と高度変更順序** 横誘導は `HDG` モードと `HEADING_BUG_SET`（[Autopilot Events](https://docs.flightsimulator.com/html/Programming_Tools/Event_IDs/Aircraft_Autopilot_Flight_Assist_Events.htm)）を用い、WGS84上の物理経路からの横ずれと実航跡に基づいて補正する。変針点通過は、進行中Leg終端の直交線を許容横幅内で順方向に交差したこととLeg順序で判定する。高度はその地点の計画高度と別途照合する。次Legで目標高度が変わるときは、前Legの高度で変針点を通過した後に切り替え、早期の高度変更はゼロ件を条件とする。EOC後の同じ降下が次のLegへ続くときは、降下目標への到達を通過条件にせず、同じ降下目標と降下率を維持する。`CP` は地上目標の正横点であり、`RCA`（巡航高度到達）および `EOC`（降下開始）とともに変針指令ではない。
- **フェーズ別候補イベントと実測変数**
  - **上昇（MAX POWER / 110 KIAS）** `THROTTLE1_SET`（[Engine Events](https://docs.flightsimulator.com/html/Programming_Tools/Event_IDs/Aircraft_Engine_Events.htm)）最大、`AP_ALT_VAR_SET_ENGLISH`、`FLIGHT_LEVEL_CHANGE_ON` の後に `AP_SPD_VAR_SET`（110）を送る操作を検証する。
  - **巡航** `AP_ALT_HOLD_ON`（または選択高度捕捉）と `THROTTLE1_SET` で高度と速度を維持する。IASとTASの同時制御は行わず、計画の採用TASおよび出力条件をシム上の実測値と比較する。
  - **降下（500 / 1,000 fpm、IAS一定）** 降下開始時の安定IASは試験基準としてのみ記録する。`AP_ALT_VAR_SET_ENGLISH`、`AP_VS_ON` の後に `AP_VS_VAR_SET_ENGLISH`（`-500` または `-1000`）を設定し、`THROTTLE1_SET` 閉ループでIASを維持する操作を検証する。
  - **水平減速（level-off後120 KIAS）** 目標高度保持状態で `THROTTLE1_SET` を絞り `AIRSPEED INDICATED` が120 ktへ整定するまでの時間と高度偏差を測定する。
  - **監視変数と飽和打切り** [エンジン変数](https://docs.flightsimulator.com/html/Programming_Tools/SimVars/Aircraft_SimVars/Aircraft_Engine_Variables.htm)、[機体変数](https://docs.flightsimulator.com/html/Programming_Tools/SimVars/Aircraft_SimVars/Aircraft_Misc_Variables.htm)、[システム変数](https://docs.flightsimulator.com/html/Programming_Tools/SimVars/Aircraft_SimVars/Aircraft_System_Variables.htm)、[AP変数](https://docs.flightsimulator.com/html/Programming_Tools/SimVars/Aircraft_SimVars/Aircraft_AutopilotAssistant_Variables.htm)から、スロットルレバー位置、RPM、吸気圧（Manifold Pressure）、エンジン出力、`AUTOPILOT VERTICAL HOLD VAR`（ft/min）を監視する。上昇時の最大出力指示とは区別し、最大出力到達はレバー位置だけでなくRPM・吸気圧・出力も含めて判定し、全開・全閉の飽和継続で目標IASを保持不能な場合や手動入力競合時は閉ループ増減を打ち切る。

### 単位換算・停止条件・時刻比較・測定統計

- **単位と基準面** シム既定単位は要求単位指定または受信側換算を徹底する。既定 `rad` の緯度・経度・機首角は `deg = rad * 180 / π`、既定 `m` の `PRESSURE ALTITUDE` は `ft = m * 3.28084`、既定 `ft/s` の `VERTICAL SPEED` は `fpm = fps * 60` へ換算し、`PLANE ALTITUDE`（MSL）と `INDICATED ALTITUDE` は既定 `ft` として扱う。計画上のPA=MSL前提とシム側の3高度を区別する。方位は真方位・磁方位・実航跡・機首方位（`MAGVAR` 含む）を分け、速度は `AIRSPEED INDICATED`（IAS）・CAS・`AIRSPEED TRUE`（TAS）・`GROUND VELOCITY`（GS）を区別する。
- **終了・停止・再開条件** 終点VREP到達で正常終了する。中止操作、手動介入、SimConnect切断、[`SimConnect_SubscribeToSystemEvent`](https://docs.flightsimulator.com/html/Programming_Tools/SimConnect/API_Reference/Events_And_Data/SimConnect_SubscribeToSystemEvent.htm) の `SimStop`・`AircraftLoaded`、および一時停止中を示す `Pause_EX1` 受信時は直ちに制御と気象更新を止め、古い入力や送信キューを破棄する。停止時のAP解除要否、残留Power・一時気象、切断中の状態不明を記録し、不明時の自動再開は行わずシム再確認後の明示操作のみで再開する。手動引継ぎ時はAP状態と物理レバー位置を照合し、手動入力が効くことを確認する。
- **時刻軸の比較** JSTの計画時刻はUTCへ換算し、[環境変数](https://docs.flightsimulator.com/html/Programming_Tools/Environment_Variables.htm)の `SIMULATION TIME` で比較する。計画出発UTC＋累積ETEの「計画通過時刻」、計画出発UTC＋開始点の保存累積秒＋有効稼働中の `SIMULATION TIME` 差分（一時停止除外）による「シム経過時刻」、現在位置に対応する「計画位置対応時刻」のずれを評価する。位置ずれを理由に元の計画値は書き換えない。
- **許容差と統計指標** 許容差は計測粒度と同一条件の反復データから候補値を事前固定し、基準飛行を含む別試行で評価する。GS 120 kt・VS 1,000 fpmでは1秒に水平0.033 NM・垂直16.7 ft進む。500 fpmと1,000 fpmで同じ幅の誤差帯を非重複にするには片側幅250 fpm未満が必要だが、製品の許容差は未確定である。評価指標は定常区間におけるIAS・VS・高度・横偏差の目標値との差の絶対値のp95と最大値、過渡オーバーシュート、整定時間、地点通過時刻差とする。短距離Leg・強横風・高重量・高密度高度等の性能限界と早期高度変更ゼロ件を併せて判定する。

## 気象再現の調査結果とMSFS上での試験案

### 方式別の到達度分類

気象は計画時刻対応、位置対応のみ、要件未達の3段階に分け、風と気温の双方を対象とする。計画時刻対応と位置対応のみはいずれもMSFS上の実測で未確認であり、固定気象や手動切替は要件未達とする。参照するAmbient風・気温（[`AMBIENT` 各変数](https://docs.flightsimulator.com/html/Programming_Tools/SimVars/Miscellaneous_Variables.htm)）はSDK上に書き込み可の明記がなく、観測専用として扱う。

- **公式SimConnect旧Weather API（不採用／非推奨）** `SimConnect.dll` にシンボルは残るが、[SimConnect API](https://docs.flightsimulator.com/html/Programming_Tools/SimConnect/SimConnect_API_Reference.htm)で非推奨のため採用しない（非推奨表記のみで不動作とは断定しない）。[DevSupport回答](https://devsupport.flightsimulator.com/t/simconnect-weather-preset-api/5216/4)でも当時の回答としてSimConnectからの気象プリセット操作API不在が示されている。
- **標準 `.WPR` ファイル事前生成・手動切替（要件未達）** [Weather Definitions](https://docs.flightsimulator.com/html/Content_Configuration/Flights_And_Missions/Weather_Definitions.htm)上、`.WPR` は `MSLTemperature`（単位 `K`、JS側の `dvMSLGLTemperature` とは別名）と風層（高度 `m`・風速 `kt`、`IsAltitudeAMGL=False` でMSL基準）を持つが、上空OATの独立指定可否は未確認である。[Real-Time-Weather](https://github.com/svp318/MSFS2020-Real-Time-Weather)等の事前生成事例はあるものの、起動後の動的反映制約があり、固定プリセット・手動選択・Live Weatherはいずれも親要件を満たさない。
- **商用アドオン Active Sky FS（未採用・未確認）** [Active Sky FS](https://hifisimtech.com/asfs/) は調査時の掲載価格24.99 EUR、オンライン登録・同時1ログイン制約があり、Preset modeの動的制御を謳うが、NavMateの任意計画気象入力の可否や配布条件が未確認かつ有料前提となるため採用しない。
- **ゲーム内JSパネル＋一時プリセット更新（無料の検証候補・MSFS環境未検証）** [JS_LISTENER_WEATHER](https://docs.flightsimulator.com/html/Programming_Tools/JavaScript/Coherent_Listeners/JS_LISTENER_WEATHER.htm)と導入済み `WeatherEditionMenu.js`（`generateNewPresetData`）から `Weather.js`（`updateTempWeatherPreset`）への呼び出し経路を模擬環境で確認した。引数タプル `(dvAngleRad, dvSpeed, dvAltitude, dvMSLGLTemperature)` に渡した `(π/2, 10, 0, 15)` の成功と `(3π/2, 20, 0, 5)` の拒否はモックが呼び出し順で強制した応答である。コールバックの受け渡しのみを確認しており、実際の単位や入力有効性は未確認である。静的調査で確認した25 ms通常タイマー（環境更新完了は非保証）・強制0 ms・保留処理・風雲層上限・Live/Readonly変更不可制約を踏まえ、公式配布物非改変の自作JSパネル連携、利用条件、対応ビルド、遅延、上空OAT、終了時の元状態復元をMSFS上で検証する。

### MSFS上での気象試験案

MSFS上では `AMBIENT WIND DIRECTION`（真北基準・度）、`AMBIENT WIND VELOCITY`（kt）、`AMBIENT TEMPERATURE`（℃）を連続記録し、以下で判定する。なお時刻対応であっても、現在位置と無関係に別区間の気象を時計の進行だけで先送り適用してはならない。

- **独立変数分離試験** ①同一位置・同一高度で計画時刻のみ進める試験（計画時刻対応の判定）、②時刻固定で位置のみ移動する試験（位置対応の判定）、③同一地点で高度のみ変える試験（`.WPR` 風層 `m` と海面気温 `K` に対する上空OAT差の検証）を実施する。
- **往復・境界・異常系試験** 同一時刻条件での複数地点 `A → B → A` 移動によるA地点気象への復帰（履歴残留の有無）、真北基準風向の最短角差（359°↔0°境界を含む）・静穏（0 kt）時の風向評価除外・風ベクトル差および気温誤差、要求送信から `AMBIENT` 変化までの遅延、更新失敗やLive Weatherロック時の検知・停止・元状態復元を判定する。

## NavMate計画データとの境界

出力は [repository.py](../../../src/autonavlog/storage/repository.py) の `LastCalculationRecord`、[facade.py](../../../src/autonavlog/web/facade.py)、[App.tsx](../../../web/src/App.tsx) の `platform.files.save` を起点とする。常設サーバーは置かず、古さの識別手段やスキーマ版を持つJSONファイル等を候補として [#370 計画データ出力](https://github.com/Yuto-24/NavMate/issues/370) で定義する。計算時点の `project` / `outcome`、`calculation_fingerprint`、計算時に選択されたRunとモデルを使用する。編集中の作業Projectや新規取得予報を混入させず、現行の計算式や保存モデルも変更しない。

- **セクション識別と派生点** [calculation.py](../../../src/autonavlog/domain/calculation.py) の `sections` は同一 `section_id` が複数回出現し得るため、物理Legと `sequence`・`section_id` の組で一意化し、座標・`phase` を保持しつつ親子行の重複集計を除外する。`RCA` / `EOC` 等は `derived_points` と [vertical_profile.py](../../../src/autonavlog/application/vertical_profile.py) の保存済み `DescentProfile` に従い、描画用の900 / 500 fpm補間やsnap補正を操縦指令値に転用せず、データ欠損時は欠損理由を明示する。
- **速度・方位の定義差** [calculation_service.py](../../../src/autonavlog/application/calculation_service.py) の通り、NavMate計算上のCAS 111 / 121 ktと操縦目標の110 / 120 KIASを混同しない。磁気偏角はフィールド `variation_deg_east` の説明文が「東正」である一方、[variation.py](../../../src/autonavlog/nav/variation.py) の実装および [calculation_rules.md](../../calculation_rules.md) は「西正（`MC = TC + VAR`）」で統一されているため実装優先で西正とし、VOR初Legの補正表示用TCは経路誘導に使わず実空間の幾何学コースを誘導基準とする。
- **採用気象と照会時刻** 各区間の気象は `adopted()` の採用値を参照し、連続気象場とはみなさない。気象値・由来・FTD／予報／手入力の区分・風と気温の出典・代表点情報を分離して保持する。気象照会は物理Leg中点と代表高度、および前反復などから定まる照会時刻で行う。保存データに照会時刻がない場合は不明とし、単なるETE中点と混同しない。`general-ftd` では `sequence` 2, 3 の自動取得風 `270° / 30 kt` が手入力 `190° / 12 kt` に置換されている。降下区間の `sequence` 4, 5 は基準Legの風 `270° / 30 kt` を共有し、気温のみ区間別に `1.1316 ℃` と `5.094 ℃` を持つ。`VISUAL_ARRIVAL` の `CALM` と目的地TAF分離も維持する。
- **軌跡未定義区間と減速時間の扱い** `general-ftd` はEOC 7,500→2,500 ftに降下300秒＋水平減速60秒を持つが、一般経路でも「EOC 1分前」設定がOFFなら別途減速0秒となる。一方、[RJFM進入ガイダンス](../../rjfm_inbound_guidance.md)に関わる帰路 `UMK → ARITA`（4,500→1,500 ft、4.1873 NM、GS 137.317 kt）は設定と無関係に常に減速0秒である。直線距離÷GSの109.78秒に対し降下が360秒（500 fpm）または180秒（1,000 fpm）かかるため、直線換算平均GSは41.87 / 83.75 kt相当となり水平軌跡が一意に定まらない。また帰路は小丸手前に別のEOCが置かれる場合もあり、西側延長は帰路の参考案内である。往路 `RJFM → UMK` はPOHのUMK到達時間を優先する。減速0秒区間に減速時間を補ったり未定義の水平軌跡を補ったりせず、データ契約上で明示的に区別する。

## 親Issue・後続Issueの受入条件と残件

| 対象Issue | 整理した技術境界と受入条件への反映事項 | 未検証・後続で解決すべき残件 |
| :--- | :--- | :--- |
| [#368 MSFS自動飛行予習](https://github.com/Yuto-24/NavMate/issues/368)（親） | 製品仕様の決定や未承認の縮小・有料化・自動離着陸は行わず、計画データ出力・機体制御・気象再現を分離して成立境界を管理する。 | MSFS更新後の統合測定による追従許容差と動的気象の成否確認に基づく最終範囲判断。 |
| [#370 計画データ出力](https://github.com/Yuto-24/NavMate/issues/370) | 計算時点のProjectとLast Calculationを固定して版付き出力候補とし、西正偏角・誘導用幾何学コース・採用気象・RJFM等の非一意条件を含める。 | 古い計算・未計算・旧版・欠損時の扱いおよびProject保存への影響有無の検証。 |
| [#371 自動飛行制御](https://github.com/Yuto-24/NavMate/issues/371) | 空中安定開始、目標値の送出順序、区間遷移、飽和時打切り、一時停止・手動介入時の即時停止と明示再開を検証対象とする。 | 既知気象下での複数Leg・各飛行フェーズ追従および手動操縦への移管挙動の飛行実測。 |
| [#372 計画気象再現](https://github.com/Yuto-24/NavMate/issues/372) | #371と接続・緊急停止を共用し、計画時刻対応を第一目標・位置のみ対応を次点候補として風・気温再現を検証する。 | 飛行中の気象反映遅延・上空気温精度、適用失敗時の検知、終了後の気象残留と復元確認。 |
