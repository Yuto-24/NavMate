# 変更履歴

NavMate のRelease履歴です。公開日時はGitHub Releaseを正本とします。

## 2.12.0

### 利用者向け

#### 改善
- 全国14区域の TCA 外周と周波数分界を、民間進入管制空域と見分けやすい青系の太い実線で表示するようにしました（AIP の図上近似を含み、高度別の内部線は対象外です）。
- 巡航区間ごとの最高標高地点を地図に表示し、山形のマークや NAV LOG の SEA から標高・出典・確定した SEA を確認できるようにしました。地点座標を保存していない旧 Project では「地形を再取得」が必要です。
- 保存済み Project の一覧を名称・計画日・更新日時の順で並び替えられるようにしました。初期表示の名称順では往復の空港ペアごとにまとめ、個別に開閉できます。
- 保存済みの往路を計算した状態から復路を作成し、出発時刻と残燃料を引き継げるようにしました。
- 飛行計画の ETD 欄に有効な時刻を直接入力するか、時計で分を選択すると即時確定して時計を閉じるようにしました。時計内の時・分の数値入力は「確定」で反映します。

### 開発者向け
- 地図の空域表示に全国14区域の TCA 図上近似を追加（#504、後続の #781 で外周・周波数分界・配色を更新） ([#736](https://github.com/Yuto-24/NavMate/pull/736))
- Project の閲覧専用 URL 共有の未公開試作基盤を追加（#320、通常配信では無効） ([#746](https://github.com/Yuto-24/NavMate/pull/746))
- NAV LOG の SEA 数値から最高標高地点を地図表示 ([#759](https://github.com/Yuto-24/NavMate/pull/759))
- MSM 配信の失敗工程と公開カタログの鮮度を Actions Summary に表示する ([#765](https://github.com/Yuto-24/NavMate/pull/765))
- 飛行計画の時刻ピッカーで分選択・有効な直接入力時に即時確定して閉じるように改善 ([#771](https://github.com/Yuto-24/NavMate/pull/771))
- 通知 E2E 2 件のロケータ競合と SEA 先行評価の保存失敗テストを修正 ([#775](https://github.com/Yuto-24/NavMate/pull/775))
- Static Monitor の公開サマリーに NavMate の無料枠使用量と課金確認状態を追加 ([#776](https://github.com/Yuto-24/NavMate/pull/776))
- 復路 Project 作成で計算済み往路から時刻・残燃料を引き継ぐ ([#777](https://github.com/Yuto-24/NavMate/pull/777))
- 保存済み Project の並び替えを追加 ([#778](https://github.com/Yuto-24/NavMate/pull/778))
- 全国14区域の TCA 外周・周波数分界を更新し、配色を変更（#504、高度分割は後続の #797 で対応予定） ([#781](https://github.com/Yuto-24/NavMate/pull/781))
- 認証 E2E の準備中の再読み込みを省き、名前の入力後に同期競合を通知する ([#783](https://github.com/Yuto-24/NavMate/pull/783))
- GitHub Actions の E2E 再配分と pytest 計測高速化（#784） ([#785](https://github.com/Yuto-24/NavMate/pull/785))
- 無料枠監視の取得不能理由と照合済みの Firestore 日次件数を公開サマリーに表示する ([#786](https://github.com/Yuto-24/NavMate/pull/786))
- NAV LOG 下部の3ボタンの順序と配置を E2E で検証するよう修正 ([#787](https://github.com/Yuto-24/NavMate/pull/787))
- 無料枠監視の公開サマリーに Google の HTTP 403 の原因分類を表示する ([#788](https://github.com/Yuto-24/NavMate/pull/788))
- Firestore 監視の HTTP 403 応答に2つの固定分類を追加 ([#793](https://github.com/Yuto-24/NavMate/pull/793))
- Project の開き直しと地形の自動保存を待つよう E2E を修正（#798） ([#799](https://github.com/Yuto-24/NavMate/pull/799))
- Cloud Monitoring の 403 を公式文例との完全一致で分類 ([#800](https://github.com/Yuto-24/NavMate/pull/800))

## 2.11.0

### 利用者向け

#### 改善
- 場周高度が未登録の67空港でも、飛行場標高から場周高度を算出して NAV LOG を作成できるようになりました。
- 新千歳・帯広など52空港で、出発空港を選ぶだけで VOR Tracking Mode を利用できるようになりました。
- 磁気偏差を各区間の位置・高度・飛行日から自動計算するようにし、WMM2025 の期間外は適用日を表示するようにしました。
- 燃料不足の状態でも保存・再計算できるようになり、不足量を燃料表の見出しで確認できるようになりました。
- 巡航高度が自動 SEA を下回る区間と両方の高度をまとめて表示するようにしました。
- VREP 高度の手動指定時に理由の入力を不要とし、CP 重複時は確定時に通知、巡航区間が確保できない場合は改善方法を案内するようにしました。
- 降下開始高度と VREP 高度が同じで「EOC 1分前」が OFF、かつ降下の時間と距離ともゼロのときに限り、使用しない降下の風・気温が欠測していても計算が止まらないようにしました。
- NAV LOG の Fuel Plan 直下に、最後の正常計算と一致する高度・気象・地形断面図を全幅表示し、不足する国土地理院 DEM10B タイルのみを補完した左右 3 NM 横断最高地形と現行 SEA 区間根拠の照合表示、および短い凡例・出典付きの単体 PNG 画像保存を追加しました。
- 全国の気象（MSM）湿度データを WX 鉛直断面図で表示できるようになり、表示に必要な地域分だけ分けて読み込むことで、一部の取得に失敗しても風データや NAV LOG の作成に影響しないようにしました。
- Planning の WX 断面で、SEA 評価の終了を待たずに取得済みの直下地形を順次表示するようにしました。
- 検証済みの全国 WX 湿域データの再利用により配信準備時間を短縮し、整合しない地域を配信対象から除外するようにしました。
- 経路作成・再編集の地図で、空港と対応する VREP を同じ色の縁で表示し、地点を選ぶ前から見分けやすくしました。空港台帳に対応先のない VREP は新規候補から外し、保存済みの経路や下書きの地点はそのまま残します。
- 経路の作成・再編集で、行間の矢印から隣り合う中間地点の順番を入れ替えられるようになり、出発・到着空港を除く地点は名前の横の鉛筆アイコンから地点名を変更できるようになりました。
- CP 追加中に、地図右上の閉じるボタン（×）から追加を取り消せるようになりました。
- 経路作成・再編集の「経路をクリア」「経路を確定」ボタンを大きくし、文字を読みやすくしました。
- 共通 UI 部品と寸法ルールを統一し、飛行計画・経路・NOTAM・WX 断面図のレイアウト調整および WX 風の整数表示に対応しました。
- 計画欄の全高表示、スマホ下部バーの折りたたみ、計算不可からの修正導線、NOTAM 有効期間と取得範囲の区別、EOC 1分前の既定 ON 化、NAV LOG・PNG 出力・Google Earth 注意・地図出典の表示を整理しました。
- 経路確定後のタイムライン表示を省スペース化し、左に高度（VREP から到着空港までは「進入↘」）、右に TC・MC・Dist を配置しました。
- 巡航高度の選択肢を 13,500 ft 以下に整理し、任意値選択時の淡黄色ハイライトと各種高度数値のカンマ付き表示に対応しました。
- 空港基準点からの距離ごとに高度制限が異なる場合でも、本文で指定された飛行予定区域の外周を NOTAM 地図に描画できるようになりました。あわせて空港別・経路沿い・広域等の図形表示を統一し、除外区域のくり抜き、WGS84 の優先表示、放球地点の併記にも対応しました。
- 終点の E/W だけが欠けた単一の閉区域は、始点との一致などを確認できた場合に補完し、地図・経路判定・KML に反映するようにしました。
- 右上の三点メニューから、保存済み Project の計画入力を 1 件または複数件まとめて JSON で書き出し・読み込みできるようになりました（NAV LOG の計算は不要です）。
- Chrome がタブを破棄したあとも、同じタブに一時データが残っていれば経路確定前の地点・確定済みの入力値・直前の計算結果から作業を再開できるようになりました。
- 複数タブで別々の経路を編集したとき、最後に編集を確定した経路が自動保存され、各タブから個別に保存できるようになりました。別タブに自動保存が移った後も元のタブで作業を続けられ、保存時に燃料の確定値や場周高度の再計算結果が引き継がれるとともに、「経路を編集」を 1 回押すだけで開けるようになりました。
- 端末への保存完了後から画面反映前までに中断した場合でも、同じタブを再読み込みすると端末の保存状態をもとに確定値を復元できるようになりました。
- 同期が途中で中断した場合でも、旧経路の削除と新しい経路の反映をまとめて再試行してデータの食い違いを防げるようになり、アプリ更新後に同一保存領域で旧版タブが残っていても意図しない上書きを防ぎます（旧版タブは再読み込み後に利用できます）。
- アカウント同期の待機中に発生するローカル保存データの不要な全件読み直しを抑えました。

#### 修正
- iPad の Chrome で保存済み Project を選び、フォルダをタップしたときにメニューだけが閉じて読み込めないことがある不具合を修正しました。
- 通常の WX 断面図（FORECAST）で、条件を満たす場合に気温＋5℃の線が赤い細実線で表示されない不具合を修正しました。
- 出発時刻を変更して再計算せずにページを再読み込みしても、NAV LOG の WX 断面に前回計算時の風と湿域が残るように修正しました。
- 経路作成 MAP で表示倍率を変えたとき、空港・VREP・地点数を示す円の中心がずれて見える問題を解消しました。
- Local 版の MAP で拡大・縮小時の標準アニメーションを復元し、経路やマーカーが地図に追従するようにしました。ズーム中に「新規」やアカウント切替を行っても、次の地図を操作できます。
- 別経路の同期競合で「両方残す」を選んだ際に、編集中の経路が切り替わらないように修正しました。
- 保存中に TGL などを無効な値に入力し直したあと、直ちに再読み込みすると次の入力を保存できなくなる場合がある問題を軽減しました。
- お知らせ内の地図出典と地図下端の出典リンクで、フォーカス輪郭が欠ける表示を修正しました。

### 開発者向け

- 空港NOTAM検索の照合処理を `s2019.normalize_airport` に集約 ([#688](https://github.com/Yuto-24/NavMate/pull/688))
- アカウント同期の待機中に全Projectの読み直しを削減 ([#689](https://github.com/Yuto-24/NavMate/pull/689))
- 保存済みProjectのJSON交換を三点メニューにまとめ、複数件の入出力に対応 ([#691](https://github.com/Yuto-24/NavMate/pull/691))
- Planning の WX FORECAST 内部で WGS84 Inverse の重複計算を削減 ([#706](https://github.com/Yuto-24/NavMate/pull/706))
- Chromeのタブ破棄後に経路を復元し、複数タブで別々の経路を保存できるようにする ([#718](https://github.com/Yuto-24/NavMate/pull/718))
- 別タブに自動保存が移った後も元のタブで作業を続けられるようにする ([#724](https://github.com/Yuto-24/NavMate/pull/724))
- NOTAM地図で飛行予定区域の外周描画を改善し、図形表示を統一 ([#726](https://github.com/Yuto-24/NavMate/pull/726))
- 場周高度未登録の67空港での計算に対応し、磁気偏差の自動算出と燃料不足時の保存を可能にする ([#727](https://github.com/Yuto-24/NavMate/pull/727))
- WX（MSM）湿度データの配信・表示を九州から全国へ拡大 ([#728](https://github.com/Yuto-24/NavMate/pull/728))
- 地域別MSM風データに対応する湿度データを全国格子化し最新Run優先で配信 ([#729](https://github.com/Yuto-24/NavMate/pull/729))
- 新千歳・帯広など52空港で VOR Tracking Mode を利用可能にする（#725） ([#731](https://github.com/Yuto-24/NavMate/pull/731))
- NAV LOGのFuel Plan直下にWX断面表示とPNG単体保存を追加 ([#739](https://github.com/Yuto-24/NavMate/pull/739))
- WX断面で再読込後のNAV LOGの風・湿域を維持し、Planningの直下地形を順次表示する ([#763](https://github.com/Yuto-24/NavMate/pull/763))

- 経路確定後のタイムライン短縮と高度入力表示の整理 ([#696](https://github.com/Yuto-24/NavMate/pull/696))
- 高度入力欄を数値型に固定し、フォーカス時の入力値連結を修正 ([#700](https://github.com/Yuto-24/NavMate/pull/700))
- [2/2] 計画表示・NOTAM・EOC既定値・NAV LOG・出力まわりの改善 ([#701](https://github.com/Yuto-24/NavMate/pull/701))
- [1/2] 共通UI基盤・ガイド整備と計画／経路／NOTAM／WX画面の再配置 ([#702](https://github.com/Yuto-24/NavMate/pull/702))
- CP追加を地図上の閉じるボタン（×）で取り消せるようにする ([#709](https://github.com/Yuto-24/NavMate/pull/709))
- iPadのChromeで保存済みProjectがフォルダの1タップで開けない問題を修正 ([#710](https://github.com/Yuto-24/NavMate/pull/710))
- 経路作成MAPで空港と対応するVREPを同色の縁で示す ([#711](https://github.com/Yuto-24/NavMate/pull/711))
- 通常のWX断面図で気温＋5℃線が表示されない不具合を修正 ([#712](https://github.com/Yuto-24/NavMate/pull/712))
- 経路作成MAPでマーカーの円の中心を揃える ([#715](https://github.com/Yuto-24/NavMate/pull/715))
- Local版MAPの拡大・縮小アニメーションを復元し、地図破棄時の例外を防止 ([#716](https://github.com/Yuto-24/NavMate/pull/716))
- 経路作成・再編集の「経路をクリア」「経路を確定」を大きくし、取込欄の文字スタイルを共通化 ([#730](https://github.com/Yuto-24/NavMate/pull/730))
- 経路の作成・再編集で中間地点を入れ替え、鉛筆から地点名を変更できるようにする ([#733](https://github.com/Yuto-24/NavMate/pull/733))

- Pagesの配備一覧のタイムアウトだけを再試行 ([#695](https://github.com/Yuto-24/NavMate/pull/695))
- CloudflareとGitHubの無料枠を最新の公式ページで照合できるようにする ([#707](https://github.com/Yuto-24/NavMate/pull/707))
- アプリ配備時に新しい予報がなければ配信済みの MSM 予報を再利用する ([#717](https://github.com/Yuto-24/NavMate/pull/717))
- MSMの一体配信を維持する判断と比較記録 ([#732](https://github.com/Yuto-24/NavMate/pull/732))
- 公式AIP新旧版取得から参照台帳生成・検証と隔離差分PR作成までを自動化する開発者向け処理を追加 ([#744](https://github.com/Yuto-24/NavMate/pull/744))
- 無料枠監視でキャッシュ使用量を保持し、Workers の日次推計と GitHub の月次集計を追加 ([#745](https://github.com/Yuto-24/NavMate/pull/745))
- 定期MSM更新で検証済みの同一アプリのAIP検査結果を再利用する (#749) ([#752](https://github.com/Yuto-24/NavMate/pull/752))
- Pyodide固定wheel取得のCDN失敗時に公式GitHub release archiveへフォールバック ([#770](https://github.com/Yuto-24/NavMate/pull/770))
- 同一気象Runの検証済み全国湿域を再利用しカタログ生成を高速化 ([#772](https://github.com/Yuto-24/NavMate/pull/772))

- Local E2E のテスト名を変えても CI の実行対象から外れないようにする ([#690](https://github.com/Yuto-24/NavMate/pull/690))
- E2Eの検証範囲を整理し、保存・気象取得・SEA更新の待機を安定させる ([#692](https://github.com/Yuto-24/NavMate/pull/692))
- Firebase Rulesの確認でGoogleユーザー認証の割り当てプロジェクトを指定できるようにする ([#693](https://github.com/Yuto-24/NavMate/pull/693))
- MSM取得失敗時の公開前ブラウザ試験を安定化 ([#694](https://github.com/Yuto-24/NavMate/pull/694))
- CIの安定化と並列化による高速化 ([#697](https://github.com/Yuto-24/NavMate/pull/697))
- 旧予報のMSM Advisoryの文字色を表示欄ごとに検証する ([#704](https://github.com/Yuto-24/NavMate/pull/704))
- NAV LOG 出力ボタンの右寄せをスマホ幅でも検証する ([#705](https://github.com/Yuto-24/NavMate/pull/705))
- AIP空域表示設定のE2Eテストで経路確定完了を待つように修正 ([#714](https://github.com/Yuto-24/NavMate/pull/714))
- 新千歳から女満別のWX断面回帰テストを追加 (#376) ([#734](https://github.com/Yuto-24/NavMate/pull/734))
- W&B 専用 MSLP 推定 QNH の実データ拡大検証と再現証跡を追加 (#380) ([#738](https://github.com/Yuto-24/NavMate/pull/738))
- SEAの回帰テスト追加と統合受入の記録 ([#747](https://github.com/Yuto-24/NavMate/pull/747))
- アカウント削除と再登録のルールテスト修正とコメント訂正 ([#758](https://github.com/Yuto-24/NavMate/pull/758))
- 新千歳発WX断面E2Eテストの計画高度ラベルをCHE出発に合わせる ([#760](https://github.com/Yuto-24/NavMate/pull/760))
- WX回帰試験・試用確認の出発Leg計画高度ラベル判定をVOR Tracking Modeに対応 ([#761](https://github.com/Yuto-24/NavMate/pull/761))
- KML復元テストで地形情報の反映による上書きを防止 ([#762](https://github.com/Yuto-24/NavMate/pull/762))

- docs: Gemini agy への NavMate 未コミット差分共有範囲を AGENTS.md に追記 ([#713](https://github.com/Yuto-24/NavMate/pull/713))
- docs: UI試用中のCI待機を不要にする ([#751](https://github.com/Yuto-24/NavMate/pull/751))
- docs: PR前の試用環境を既存実アプリの通常操作で提示する規則を追記 ([#766](https://github.com/Yuto-24/NavMate/pull/766))

## 2.10.2

### 利用者向け

#### 改善
- 衛星・空中写真で、特別管制区（PCA）の境界と選択ボックスの色を落ち着いた赤色に変更しました。
- NOTAM が有効な環境で、経路沿いの通知の絞り込みを改善し、「広域等」を開閉式にしたほか、「臨時訓練空域」「経路・交通流制御」「Q項円の外縁または全放球区域が経路から50 NM超」を追加しました。
- NOTAM の高度の下限が FL130 以上と明示される通知を画面上で非表示にし、下限が不明な通知や高度の記載に矛盾がある通知は引き続き表示します。
- 遠方の NOTAM の灰色表示と、未選択通知・複数区域・帯と円・除外区域・測地系併記の地図描画に対応しました（漂流先は描画せず、KMLは従来通り参考図形を使いません）。

### 開発者向け

- [#685](https://github.com/Yuto-24/NavMate/pull/685) 衛星・空中写真表示における特別管制区（PCA）の境界および選択ボックスの色を落ち着いた赤色へ変更。
- [#686](https://github.com/Yuto-24/NavMate/pull/686) 経路沿いの NOTAM の分類と高度判定、複数区域や除外区域の地図描画を改善。

## 2.10.1

### 利用者向け

#### 修正
- 2.10.0の変更をWeb本番に届けるためのリリースです。2.10.0から機能や操作は変わりません。

### 開発者向け

- [#683](https://github.com/Yuto-24/NavMate/pull/683)：配備を止めていたブラウザテストの入力と確認手順を修正。経路作成から計算・保存・再読込までの確認は維持。

## 2.10.0

### 利用者向け

#### 追加
- 地図と経路入力で、全国の81空港を出発・到着に選べるようになりました。
- 全国の経路で MSM の風・気温を使って NAV LOG を計算できるようになりました。経路に必要な範囲だけを取得します（予報期間の終了後は、端末にデータが残っていないと同じ予報で再計算できません）。

#### 改善
- ヘッダー左上の NavMate アイコンやロゴから、そのまま新規作業を始められるようにしました。
- NOTAM が有効な環境で、経路に関係しない通知を絞り込み、本文の円や区域を地図に表示するようにしました。一覧の見出しも見やすく整理しています。
- 地図の空域境界は表示を ON にしたものから読み込み、一部を読み込めないときもほかの空域はそのまま表示します。

#### 修正
- クラウドに読み込めないプロジェクトがあっても、ほかの正常なプロジェクトは端末間で同期を続けられるようにしました。

### 開発者向け

- [#678](https://github.com/Yuto-24/NavMate/pull/678)：地図と経路入力に全国の供用中81空港（国交省 A・B 区分、休止中の礼文空港を除く）を追加
- [#674](https://github.com/Yuto-24/NavMate/pull/674)：日本域を49区画に分割した MSM 配信と、経路に必要な区画の取得・キャッシュ再利用に対応
- [#677](https://github.com/Yuto-24/NavMate/pull/677)：経路 NOTAM の除外判定、本文区域の地図描画、見出し整理、AIP 再試行、KML 出力条件を改善
- [#671](https://github.com/Yuto-24/NavMate/pull/671)・[#672](https://github.com/Yuto-24/NavMate/pull/672)・[#662](https://github.com/Yuto-24/NavMate/pull/662)：ヘッダーブランドからの新規作業開始、ON 空域のオンデマンド取得と失敗分離、クラウド上で本文を読めないプロジェクトの個別隔離と同期継続
- [#679](https://github.com/Yuto-24/NavMate/pull/679)：Local Static 版の Docker Compose 定義を `compose.yaml` に統合し、Firebase 共有と NOTAM の有効化を環境設定で選択可能に変更
- [#667](https://github.com/Yuto-24/NavMate/pull/667)・[#675](https://github.com/Yuto-24/NavMate/pull/675)・[#676](https://github.com/Yuto-24/NavMate/pull/676)・[#681](https://github.com/Yuto-24/NavMate/pull/681)：旧固定移行用の手動 CI 経路を削除し、空港 NOTAM Worker の Miniflare 回帰テスト追加、Python CI 依存の固定、PR テンプレートの文書判定を追加
- [#673](https://github.com/Yuto-24/NavMate/pull/673)・[#680](https://github.com/Yuto-24/NavMate/pull/680)：PR 前試用の対象範囲と、UI 設計・表示文言・人間向け文章の作成フローを整理

## 2.9.2

### 利用者向け

#### 修正
- v2.9.1 で止まっていた本番公開をやり直すためのリリースです。v2.9.1 から機能や操作方法は変わりません。

### 開発者向け

- [#669](https://github.com/Yuto-24/NavMate/pull/669)：成果物の内容が一致している場合に、台帳のキー順だけを理由に公開前検証が失敗する問題を修正しました。

## 2.9.1

### 利用者向け

#### 修正
- v2.9.0の変更を本番に届けるためのリリースです。v2.9.0から機能や操作方法は変わりません。

### 開発者向け

- [#664](https://github.com/Yuto-24/NavMate/pull/664)：MSM使用時のブラウザテストで、予報取得とNAV LOG計算の応答を取り違えないように修正しました。アプリの動作は v2.9.0 と同じです。

## 2.9.0

### 利用者向け

#### 追加
- 飛行計画の「WX 断面図」で、NAV LOG の計算前から経路上の予報風を高度別に確認できます。地形を重ねて表示し、湿域の予報がある区間では湿った空気の分布も確認できます。
- NOTAM の取得が有効な環境では、NAV LOG の計算前から出発・到着空港の通知や経路沿いの通知を地図と見比べられます。経路沿いの通知は左右各 5 NM で絞り込み、位置を特定できない通知は「広域等」に表示します。
- NAV LOG の計算を途中でキャンセルし、入力内容と前回の計算結果を残したまま編集を続けられます。

#### 改善
- 起動直後からヘッダーを表示し、準備が完了しても地図の位置がずれないようにしました。ログイン後はプロジェクトの同期状況が分かり、同期中も端末にあるプロジェクトを開けます。
- 端末で読めなくなったプロジェクトは、同期済みのクラウド版がある場合に、その1件だけを復旧できるようになりました。
- 登録 VREP の日本語名を、経路一覧、NAV LOG、保存した PNG、SEA の警告で確認できます。
- 巡航高度が参考 SEA を下回る区間を、NAV LOG の表のすぐ下に黄色い警告枠でまとめて表示します。
- 小丸経由で宮崎に戻る NAV LOG では、有田までの巡航・降下と、有田から宮崎空港までの到着区間を分けて確認できます。小丸までの巡航高度が 4,500 ft を超える場合は、小丸に 4,500 ft で到達するための降下開始点を NAV LOG と Google Earth 用の出力で確認できます。
- 特別管制区の境界を細くし、衛星・空中写真で経路線と見分けやすくしました。

#### 修正
- 経路の作成・編集中も確定後と同じ線を地図に表示し、確定時に線の位置がずれないようにしました。
- WX 断面図を画面の高さに合わせ、NAV LOG の末尾に大きな空白ができる問題を修正しました。
- 予報の取得に失敗した場合は、原因を表示し、入力内容と前回の NAV LOG を残したまま再計算できます。
- 空港座標が不正なプロジェクトの保存・同期を防ぎ、ほかのプロジェクトは引き続き同期できるようにしました。
- Google Earth からの貼り付けでクリップボードを読めなかった場合は、空の手動入力欄を表示します。

### 開発者向け

- [#622](https://github.com/Yuto-24/NavMate/pull/622)・[#628](https://github.com/Yuto-24/NavMate/pull/628)・[#630](https://github.com/Yuto-24/NavMate/pull/630)・[#646](https://github.com/Yuto-24/NavMate/pull/646) は、WX 断面図、表示領域、地形と湿域の配信・表示を追加・調整
- [#602](https://github.com/Yuto-24/NavMate/pull/602)・[#623](https://github.com/Yuto-24/NavMate/pull/623)・[#638](https://github.com/Yuto-24/NavMate/pull/638) は、空港・経路沿いの NOTAM 表示、配信設定、スマートフォンでの地図連動を追加
- [#629](https://github.com/Yuto-24/NavMate/pull/629)・[#632](https://github.com/Yuto-24/NavMate/pull/632)・[#634](https://github.com/Yuto-24/NavMate/pull/634)・[#637](https://github.com/Yuto-24/NavMate/pull/637) は、既定無効の空港 NOTAM 定期取得基盤、空港数制限の撤廃、空港単位の障害分離、北海道の対象空港追加
- [#635](https://github.com/Yuto-24/NavMate/pull/635)・[#636](https://github.com/Yuto-24/NavMate/pull/636)・[#641](https://github.com/Yuto-24/NavMate/pull/641)・[#643](https://github.com/Yuto-24/NavMate/pull/643) は、宮崎帰投時の区間分割と降下計算、登録 VREP の日本語名、SEA の警告表示を更新
- [#627](https://github.com/Yuto-24/NavMate/pull/627)・[#640](https://github.com/Yuto-24/NavMate/pull/640) は、旧サーバーへの予備計算切替を撤去し、端末内計算の中止を追加
- [#620](https://github.com/Yuto-24/NavMate/pull/620)・[#625](https://github.com/Yuto-24/NavMate/pull/625)・[#645](https://github.com/Yuto-24/NavMate/pull/645) は、保存前の空港座標検証、同期済みプロジェクトの個別復旧、起動時の表示と初回同期の案内を改善
- [#639](https://github.com/Yuto-24/NavMate/pull/639)・[#657](https://github.com/Yuto-24/NavMate/pull/657)・[#660](https://github.com/Yuto-24/NavMate/pull/660) は、KML の貼り付け、特別管制区の境界表示、下書き経路の描画を修正
- [#642](https://github.com/Yuto-24/NavMate/pull/642)・[#644](https://github.com/Yuto-24/NavMate/pull/644)・[#647](https://github.com/Yuto-24/NavMate/pull/647)・[#656](https://github.com/Yuto-24/NavMate/pull/656) は、保存・同期・復元・地図操作の CI を整理
- [#631](https://github.com/Yuto-24/NavMate/pull/631)・[#661](https://github.com/Yuto-24/NavMate/pull/661) は、基本仕様の事前承認とレビュー運用を明文化

## 2.8.0

### 利用者向け

#### 追加
- 飛行段階の手動入力をなくし、UIがすっきりしました。もう迷うことはありません。
- 最大264時間先（約11日先！）までNAV LOGを計算できるようになりました。ずっと先のフライトも今から予習できます。
- Google Earth用のKMLで、上昇・巡航・降下を前方視点で通し再生できる航路ツアーを追加しました。チェックポイントの正横には1・2・3 NMの距離目盛りも並び、飛ぶ前から完璧なイメトレができます。
- 地図の右上に、経路全体が見える倍率へ一発で戻せるアイコンを追加しました。拡大しすぎて海の上で迷子になっても、ワンタップで帰ってこられます。
- 特別管制区を地図に表示できるようになりました。境界や高度範囲が一目でわかります。
- NAV LOGに出発・到着空港のVOR/DMEを固定表示するようにしました。該当欄がずれたり消えたりせず、いつでも確認できます。

#### 改善
- 「CPを追加」ボタンを白地・オレンジ枠に変更し、パッと見つけやすくしました。
- 計画地図の経路線が、計算上の経路にぴったり沿うようになりました。計画地図でも、チェックポイントの正横に1・2・3 NMの距離目盛りが表示されます。
- 宮崎周辺で標高データの欠損がすべて海域と確認できた場合は、1,000 ft以上の区間SEAを参考記号なしでスッキリ表示します。

#### 修正
- NAV LOGのWINDで、風向と風速を片方だけ手入力できるようにしました。
- 最終VREPから到着空港までの気温が予報の下限を少し下回る場合も、上空のデータから補正するようにしました。
- 数値欄はEnterか欄を離れたときに確定し、再計算中も入力値がそのまま残るようにしました。
- 保存済みの経路を開いただけの場合や編集を元に戻した場合は、「新規」「読込」で破棄確認を出さないようにしました。

### 開発者向け

- [#610](https://github.com/Yuto-24/NavMate/pull/610)・[#584](https://github.com/Yuto-24/NavMate/pull/584)・[#598](https://github.com/Yuto-24/NavMate/pull/598)・[#599](https://github.com/Yuto-24/NavMate/pull/599)・[#593](https://github.com/Yuto-24/NavMate/pull/593)・[#595](https://github.com/Yuto-24/NavMate/pull/595)・[#594](https://github.com/Yuto-24/NavMate/pull/594)：飛行段階の自動決定、最終VREPの気温補正とWIND入力、NAV LOGのVOR/DME、海域由来のDEM欠損の扱い、地図の測地線・CP距離目盛りと全体表示、破棄確認の条件を変更
- [#608](https://github.com/Yuto-24/NavMate/pull/608)・[#606](https://github.com/Yuto-24/NavMate/pull/606)：Google Earth用KMLの航路ツアーとCP距離目盛り
- [#601](https://github.com/Yuto-24/NavMate/pull/601)・[#592](https://github.com/Yuto-24/NavMate/pull/592)：地理院配信の特別管制区と宮崎PCAの除外範囲
- [#597](https://github.com/Yuto-24/NavMate/pull/597)・[#604](https://github.com/Yuto-24/NavMate/pull/604)・[#605](https://github.com/Yuto-24/NavMate/pull/605)：GSMの定期配信、期限前の補完更新、MSM更新でのRISH空一覧とUTC日付またぎの扱い
- [#600](https://github.com/Yuto-24/NavMate/pull/600)：変換不要のProjectスキーマ変更を、実版の読み戻し検証で通常公開へ通す判定を追加
- [#596](https://github.com/Yuto-24/NavMate/pull/596)：Local Updaterのログで、main更新の保留と失敗を区別
- [#590](https://github.com/Yuto-24/NavMate/pull/590)・[#591](https://github.com/Yuto-24/NavMate/pull/591)・[#603](https://github.com/Yuto-24/NavMate/pull/603)・[#607](https://github.com/Yuto-24/NavMate/pull/607)・[#609](https://github.com/Yuto-24/NavMate/pull/609)・[#612](https://github.com/Yuto-24/NavMate/pull/612)・[#613](https://github.com/Yuto-24/NavMate/pull/613)：ブラウザ・計算テストを現行仕様に合わせて安定化し、保存済みProjectの復元検証と必須CIの時間を整理

## 2.7.3

### 利用者向け

#### 修正
- 一部の保存済みプロジェクトを読み込めない場合も、ほかのプロジェクトは同期できます。

### 開発者向け

- [#588](https://github.com/Yuto-24/NavMate/pull/588)：不正なプロジェクトを上書きせず、正常なデータだけ同期
- [#576](https://github.com/Yuto-24/NavMate/pull/576)：公開前に失敗したリリースCIの復旧を改善
- [#579](https://github.com/Yuto-24/NavMate/pull/579)・[#577](https://github.com/Yuto-24/NavMate/pull/577)・[#581](https://github.com/Yuto-24/NavMate/pull/581)・[#582](https://github.com/Yuto-24/NavMate/pull/582)・[#583](https://github.com/Yuto-24/NavMate/pull/583)・[#585](https://github.com/Yuto-24/NavMate/pull/585)・[#586](https://github.com/Yuto-24/NavMate/pull/586)：詳細なブラウザ回帰を分離し、保存・参考SEAなどの検証を安定化
- [#580](https://github.com/Yuto-24/NavMate/pull/580)：旧サーバーを再開しない方針を文書化

## 2.7.2

### 利用者向け

#### 修正
- 参考SEAの計算範囲を巡航区間に限定し、EOCまでの値をEOC行に表示します。
- 目的地のTAFを待たずにNAV LOGを表示・保存できます。到着予定時刻に使える参考風が届いたら、表示と保存結果に反映します。

### 開発者向け

- [#572](https://github.com/Yuto-24/NavMate/pull/572)：SEAの評価範囲と表示行を巡航に合わせ、経路形状を変えない編集では取得済みの地形評価を保持。アプリ内の2.7.0のお知らせを訂正
- [#570](https://github.com/Yuto-24/NavMate/pull/570)：目的地TAFの非同期反映とキャッシュ更新

## 2.7.1

### 利用者向け

#### 修正
- 旧版サーバーが停止中でも、Googleでログインできるようにしました。
- 最終VREPから到着空港までの飛行高度が予報の下限を下回る場合も、地上気温を使ってNAV LOGを作成できます。
- iPhoneで日付と出発時刻の入力欄が重ならないようにしました。

### 開発者向け

- [#573](https://github.com/Yuto-24/NavMate/pull/573)：旧版サーバー停止時のログインと最終区間の気象計算を修正
- [#569](https://github.com/Yuto-24/NavMate/pull/569)：iPhoneの日付・時刻入力欄の重なりを解消

## 2.7.0

### 利用者向け

#### 改善
- 計算用データの準備中でも、地図で新規経路の地点を追加できます。「経路を確定」を押した後、準備が残っている場合だけ進捗を表示します。
- NAV LOG の計算中は、入力の保存、気象データの準備、結果の反映が進むごとにゲージを更新します。
- 経路確定後に地形の評価を始め、参考 SEA は評価が終わった区間から表示します。チェックポイントを編集しても、変更の影響がない範囲は再評価しません。保存済みプロジェクトを開いた後も、評価中に地図や計画を操作できます。
- SEA の評価範囲を見直しました。区間の境界は経路に直角とし、変針の外側を含めます。SEA と注意表示は巡航にかかる区間だけが対象です。
- プロジェクトの保存・計算・JSON 出力で、変更していない他のプロジェクトの再検証を省きます。
- プロジェクト用 JSON は経路の確定前に取り込めます。NAV LOG 末尾の出力から保存した JSON は、既存のプロジェクトを上書きせず、新規プロジェクトとして取り込めます。JSON と PNG の保存名にプロジェクト名と出力時刻（JST）が入ります。

#### 修正
- 出発空港 → VREP → 到着空港の2レグ経路で、第1レグ内の上昇・巡航・降下と RCA・EOC を自動計算できるようにしました。
- 小丸の参照座標と、小丸経由の往路・帰路で自動補完する UMK の座標を更新しました。手入力や KML で指定した座標は維持します。
- 地図の凡例とツールチップから「中心除外 9 km」の表示を削除しました。データの内容は変わりません。

### 開発者向け

- [#560](https://github.com/Yuto-24/NavMate/pull/560)・[#565](https://github.com/Yuto-24/NavMate/pull/565)：新規経路の先行入力と、確定操作後の準備表示
- [#539](https://github.com/Yuto-24/NavMate/pull/539)・[#559](https://github.com/Yuto-24/NavMate/pull/559)：端末内計算の進捗表示
- [#531](https://github.com/Yuto-24/NavMate/pull/531)・[#549](https://github.com/Yuto-24/NavMate/pull/549)・[#557](https://github.com/Yuto-24/NavMate/pull/557)：地形評価の再利用と保存時の再検証削減
- [#512](https://github.com/Yuto-24/NavMate/pull/512)・[#519](https://github.com/Yuto-24/NavMate/pull/519)：Project JSON の交換と出力操作
- [#532](https://github.com/Yuto-24/NavMate/pull/532)・[#533](https://github.com/Yuto-24/NavMate/pull/533)・[#538](https://github.com/Yuto-24/NavMate/pull/538)：経路の参照座標と2レグの自動計算
- [#546](https://github.com/Yuto-24/NavMate/pull/546)：開発用 Local Docker のお知らせに、稼働中のビルドに含まれる未リリース変更を表示
- [#547](https://github.com/Yuto-24/NavMate/pull/547)・[#554](https://github.com/Yuto-24/NavMate/pull/554)・[#555](https://github.com/Yuto-24/NavMate/pull/555)・[#561](https://github.com/Yuto-24/NavMate/pull/561)・[#562](https://github.com/Yuto-24/NavMate/pull/562)：PR の変更に応じた CI 選択、Actions Summary の理由表示、詳細な Local E2E の main 検証
- [#513](https://github.com/Yuto-24/NavMate/pull/513)・[#515](https://github.com/Yuto-24/NavMate/pull/515)・[#517](https://github.com/Yuto-24/NavMate/pull/517)・[#518](https://github.com/Yuto-24/NavMate/pull/518)・[#563](https://github.com/Yuto-24/NavMate/pull/563)：公開前の履歴・互換性確認、手動移行経路、Firestore の移行証跡とアクセス分離の検証

## 2.6.0

### 利用者向け

#### 追加
- 地図にAIP空域を表示し、カテゴリごとに切り替えられるようにしました。飛行制限空域の名称や高度も確認できます。
- 区間ごとの参考SEAを地形データから自動算出し、NAV LOGに表示します。手入力はできません。地形データが一部欠ける場合は参考値に * を付けます。計算後、巡航高度がSEAを下回る場合は注意を表示します。
- Projectの入力内容のみをJSONで書き出し、別の新しいProjectとして取り込めるようにしました。
- NAV LOGと燃料表を転記しやすい1枚のPNGとして保存できます。

#### 改善
- VREP候補をAIP公表座標528地点に更新しました。保存済みProjectを開いた際、一致を確認できた旧地点を更新し、再計算を求めます。同じ保存領域を使う旧タブは更新後の読み書きを停止します。
- NAV LOGの表示と出力、ETD入力、通知を整理しました。四捨五入とRAD反方位表示は初期状態でONです。
- KML取込で出発空港のみ判定できた場合も、地図で到着空港を追加して経路を確定できます。

#### 修正
- 保存された降下時間とDESCENT区間の時間が一致しない場合、3D KMLの出力を制限するよう修正しました。
- 小丸経由のRJFM帰投で、通常の経路延長に伴う直線降下距離不足の警告を廃止しました。

### 開発者向け

- [PR #509 AIP VREPと保存互換性](https://github.com/Yuto-24/NavMate/pull/509)：一致を確認した旧地点を更新し、IndexedDBの更新で旧タブの読み書きを停止します。Static本番公開には専用の手動移行経路と、旧版・候補・設定に対応する互換性証跡の審査が必要です。
- [PR #491 AIP空域表示](https://github.com/Yuto-24/NavMate/pull/491)、[PR #505 空域操作](https://github.com/Yuto-24/NavMate/pull/505)、[PR #507 配色](https://github.com/Yuto-24/NavMate/pull/507)：地図の空域表示と操作を追加・整理しました。
- [PR #482 区間別SEA](https://github.com/Yuto-24/NavMate/pull/482)、[PR #492 自動SEAと巡航注意](https://github.com/Yuto-24/NavMate/pull/492)、[PR #500 地形欠損時の参考値](https://github.com/Yuto-24/NavMate/pull/500)、[PR #508 取得中表示](https://github.com/Yuto-24/NavMate/pull/508)：自動算出と欠損・処理中の表示を整備しました。
- [PR #501 Project JSON](https://github.com/Yuto-24/NavMate/pull/501)、[PR #498 KML取込](https://github.com/Yuto-24/NavMate/pull/498)：入力の新規取込と経路編集を改善しました。
- [PR #478 NAV LOG PNG](https://github.com/Yuto-24/NavMate/pull/478)、[PR #479 出力・ETD・通知](https://github.com/Yuto-24/NavMate/pull/479)：出力と画面操作を改善しました。
- [PR #493 DESCENT検証](https://github.com/Yuto-24/NavMate/pull/493)、[PR #489 RJFM案内](https://github.com/Yuto-24/NavMate/pull/489)：降下時間の整合性と帰投時の警告を修正しました。
- [PR #481 Source CI再利用](https://github.com/Yuto-24/NavMate/pull/481)、[PR #499 公開起動条件](https://github.com/Yuto-24/NavMate/pull/499)：公開時の検査再利用と起動条件を改善しました。
- v2.5.2以降のmain変更を含みます。本番公開・移行・実機受入は別途確認が必要です。

## 2.5.2

### 利用者向け

#### 修正
- VOR Tracking Modeの第1 Legで、通常の磁気偏差（VAR）を維持し、表示TCを補正してMCが出発VORのCRSに合うよう修正しました。該当する保存済みの計算結果は再計算が必要です。

### 開発者向け

- [PR #475 VOR TrackingのTC補正](https://github.com/Yuto-24/NavMate/pull/475)：第1 Physical LegのVARを通常値に戻し、TCを補正してMCを出発VORのCRSに合わせます。風計算と30° CUTは物理方位を維持します。保存済みの対象計算は再計算対象です。
- [PR #474 リリース準備のCI選択](https://github.com/Yuto-24/NavMate/pull/474)：文書・リリース準備の変更に応じたCI検査を選択します。
- v2.5.1以降のmain変更を含みます。

## 2.5.1

### 利用者向け

#### 改善
- Local起動の待機時間を短縮し、認証やLegacy移行を含む起動中の進捗と工程を表示します。

#### 修正
- VOR/DME列の追加や自動選択で、他の列の自動割当が変わる問題を修正しました。KGEの局名もKAJIKIに訂正しました。
- NAV LOGの30° CUTを旋回間の直進維持時間に修正しました。保存済みの計算結果にも新しい定義を適用します。
- EOC前の高度変更が完了しない経路で、必要に応じて前のLegから連続した降下を計算するよう修正しました。計算済みの経路は再計算が必要です。

### 開発者向け

- [PR #468 起動性能と進捗表示](https://github.com/Yuto-24/NavMate/pull/468)：起動用データの配布と依存読込を見直し、移行を含む進捗を表示します。
- [PR #466 VOR/DME自動割当](https://github.com/Yuto-24/NavMate/pull/466)：既存の自動局を保持し、KGEの局名を訂正します。
- [PR #469 30° CUT](https://github.com/Yuto-24/NavMate/pull/469)：直進維持時間を表示し、保存済み結果を復元時に更新します。旧クライアントとの保存互換性を維持します。
- [PR #472 EOC高度連続性](https://github.com/Yuto-24/NavMate/pull/472)：高度連続性を検証し、スナップ由来の30秒以内の差を描画降下率で吸収します。旧計算結果は再計算対象です。
- v2.5.0以降のmain変更を含みます。

## 2.5.0

### 利用者向け

#### 改善
- 経路作成・再編集と飛行計画を、一つの地図と操作ペインで行えるようにしました。
- CPの追加、24時間形式のETD入力、地図の出典表示、準備状況の自動折り畳みを改善しました。
- 通常の通知を5秒で閉じる表示に統一しました。未解決の失敗は、その他・アカウント画面から再確認できます。

#### 修正
- 大きなProjectのアカウント同期で、入力内容や計算結果を削らず圧縮して保存できるようにしました。

### 開発者向け

- [PR #456 経路計画UIと通知の統合](https://github.com/Yuto-24/NavMate/pull/456)：地図と操作ペイン、CP操作、ETD入力、準備状況、通知と失敗の再表示を整理しました。[PR #457 静的公開E2Eの修正](https://github.com/Yuto-24/NavMate/pull/457)で、通知の検証を現在のToastに合わせています。
- [PR #455 大きなProjectの同期・Legacy引継ぎ修正](https://github.com/Yuto-24/NavMate/pull/455)：保存payloadを可逆圧縮し、既存の未圧縮JSONも読み取ります。NavMateを先に公開し、Legacy runtimeはその後に更新します。旧クライアントは圧縮済みProjectを読み書きできないため、Localデータと同期待ち編集を保持して更新してください。旧版へのロールバックだけでは圧縮済みデータを読み込めません。
- [PR #453 Local Staticの容量管理](https://github.com/Yuto-24/NavMate/pull/453)：MSM取得キャッシュに容量・保持期間の上限と自動整理を追加しました。updaterへの適用にはホストcheckoutの更新とimageの再build・再作成が必要です。
- [PR #454 Pages履歴取得の修正](https://github.com/Yuto-24/NavMate/pull/454)：公開前の履歴取得で通信回数の上限に達する問題と診断を改善しました。既存の公開・認証・互換性検証は維持します。
- v2.4.0以降のmain変更を含みます。Firestore Rules、indexes、Project schemaはv2.4.0と同一です。保存payloadの圧縮形式追加は、これらの契約ファイルとは別の互換性変更です。

## 2.4.0

### 利用者向け

#### 追加
- 計算済みの経路を、高度情報付きのKMLとしてGoogle Earthへエクスポートできるようにしました。出力には最後に成功した計算結果を使います。

#### 改善
- VOR Tracking Modeの第1レグで、出発VORの公示偏差に基づくCRSをMCとして使用するようにしました。MHとWCAの関係は維持します。

#### 修正
- 再計算に失敗した場合、NAV LOGとエクスポートする計算結果が直前の正常な計算に対応するよう修正しました。

### 開発者向け

- [PR #447 Google Earth向けKML出力](https://github.com/Yuto-24/NavMate/pull/447)：計算時点の高度プロファイルをKMLに出力し、未計算の編集を混入させないようにしました。RCA・EOC・LEVEL OFF・VREPと到着空港標高を反映します。
- [PR #444 VOR公示偏差の共通化](https://github.com/Yuto-24/NavMate/pull/444)：Python/Webの参照データを統一し、VOR Trackingの第1 LegのMCに出発局の公示偏差を適用します。既存の保存schemaは維持します。
- [PR #450 MSM公開後検証の修正](https://github.com/Yuto-24/NavMate/pull/450)：全件検証の時間配分を修正し、復元不一致の診断を追加しました。不一致の根本原因解消を保証するものではありません。
- [PR #448 CIの分割](https://github.com/Yuto-24/NavMate/pull/448)：Local・同期ブラウザ回帰を分割し、従来の必須チェックを維持しながらPR CIを短縮しました。
- [PR #446 手動Releaseの期限と診断記録](https://github.com/Yuto-24/NavMate/pull/446)：plan/catalog期限の確認、レビュー用記録と工程計測を追加しました。公開ゲートや個別承認条件は変更しません。
- このリリースはv2.3.2以降のmain変更を含みます。Firestore Rules、indexes、Project schemaや本番運用への適合性は公開前に別途確認します。

## 2.3.2

### 利用者向け

#### 変更
- 機能・操作方法はv2.3.1と同じです。

### 開発者向け

- [PR #435 保存案内の静的公開E2E修正](https://github.com/Yuto-24/NavMate/pull/435)：現在の保存案内に合わせて検査し、通常CIでも同じ検査を実行します。
- [PR #432 Actionsでの手動prepare](https://github.com/Yuto-24/NavMate/pull/432)、[PR #433 承認済みplanの手動公開](https://github.com/Yuto-24/NavMate/pull/433)、[PR #434 暗号化した失敗診断](https://github.com/Yuto-24/NavMate/pull/434)を含みます。既存の認証・公開ゲートを維持します。
- [PR #428 変更影響に応じたCI選択](https://github.com/Yuto-24/NavMate/pull/428)、[PR #429 本番状態の読取照合](https://github.com/Yuto-24/NavMate/pull/429)、[PR #430 既存WIF認証への接続](https://github.com/Yuto-24/NavMate/pull/430)を含みます。
- v2.3.1からアプリ本体、Project schema、保存・同期処理、Firestore Rules・indexes、依存関係に変更はありません。本番公開には、新候補に対する移行証拠の再審査と手動prepareが必要です。

## 2.3.1

### 利用者向け

#### 修正
- 過去のプロジェクトで出発日または出発予定時刻を変更すると、古い気象予報が固定されたままNAV LOGを作成できなくなる問題を修正しました。変更後の日時に対応する予報を選んで計算します。

### 開発者向け

- [PR #425 DATE/ETD変更時のForecast Run再選択](https://github.com/Yuto-24/NavMate/pull/425)：日時変更時だけ保存済みForecast model/Runの固定を解除し、既存のMSM優先・GSMフォールバックで再選択します。レグ・高度変更時のRun保持、保存済み計算結果、予報データの検証条件は維持します。
- v2.3.0からの製品変更はPR #425のみです。Project schema、Firestore Rules、indexes、気象配信処理は変更しません。

## 2.3.0

### 利用者向け

#### 追加
- 確定した経路を地図で編集できるようにしました。
- 地図を衛星・空中写真に切り替えられるようにしました。
- NAV LOGに30° CUTの参考秒数を追加しました。

#### 改善
- KML/KMZの地点名を引き継ぎ、取り込んだ経路を地図で編集できるようにしました。
- プロジェクト名に経由地点名を自動で反映します。手動で付けた名前は変わりません。
- ヘッダーを1段に整理し、プロジェクト操作とその他の操作をメニューにまとめました。
- 計算完了の通知が約5秒で閉じるようにしました。
- 入力を変えずに再計算すると、利用できる新しい気象予報に更新します。
- 使用中の気象予報が、確認できた最新予報より9時間以上古い場合に注意を表示します。

#### 修正
- 保存済みプロジェクトを開くと、最後に保存した状態に戻るようにしました。
- 入力を変更した後に再計算できなくなる問題を修正しました。
- 小丸経由で宮崎空港へ戻る経路の降下区間と高度入力を修正しました。
- 別端末でアカウントを削除した際に、ログアウトするようにしました。
- 起動に失敗した際、再読み込みでやり直せるようにしました。

### 開発者向け

- main `2d79f815` を基準に2.3.0を準備。経路再編集（PR #283）、地点名保持（PR #384）、自動命名（PR #388）、衛星画像（PR #407）、30° CUT（PR #406）、ヘッダー（PR #417）を含みます。
- 計算通知（PR #405）、保存状態の復元（PR #367）、再計算（PR #403）、帰投区間（PR #399）、削除後の認証終了（PR #395）、起動再試行（PR #402）を含みます。
- MSM継続・予報更新（PR #385）に、公開版2.2.2の一覧欠落修正（PR #397）を移植。GSMフォールバック（PR #217）と予備サーバー計算（PR #346）は既存の設定・公開条件に従います。
- 利用者の依頼により、お知らせと既存2.x履歴の利用者向け文面を簡潔に編集。mainに欠けていた2.2.1／2.2.2の履歴を補完し、開発者向け記録は公開タグから維持します。既存GitHub Release本文・タグは変更しません。

## 2.2.2

### 利用者向け

#### 修正
- 気象データの一覧を一部取得できなくても、利用できる保存済みデータで計算を続けられるようにしました。

### 開発者向け

- [Issue #396 日別一覧欠落時のLocal計算](https://github.com/Yuto-24/NavMate/issues/396): 一部の日別一覧が欠けても、保存済みの実在する一覧からMSM候補を評価します。NPZのhash・size・Run/source identityと実計算の日時・経路・高度・必要値の検証を維持します。
- 不完全な一覧では最新Runを確認済みと記録しません。固定RunとLast Calculationの保持、配信情報の生成時刻・期限、Project schema・Firestore Rulesは変更しません。

## 2.2.1

### 利用者向け

#### 追加
- 使用中の気象予報が、確認できた最新予報より9時間以上古い場合に注意を表示します。

#### 修正
- 気象データの配信が止まっても、利用できる保存済みデータで計算を続けられるようにしました。
- 入力を変えずに再計算すると、利用できる新しい気象予報に更新します。

### 開発者向け

- [PR #390 MSM継続とRun更新を2.x保守版へ移植する](https://github.com/Yuto-24/NavMate/pull/390)で、[PR #385 MSM失効後のLocal継続と成功計算基準のRun更新](https://github.com/Yuto-24/NavMate/pull/385)と必要なMSM処理を本番v2.2.0へ移植しました。
- Project schema 4、既存の保存形式、jma-gpv-weather 0.5.0、Firestore Rules・indexesを維持します。GSM・server backup・経路編集・Project自動命名・mainの画面構成変更は含めません。
- [PR #389 2.x保守ブランチからの公開を既存検証に接続する](https://github.com/Yuto-24/NavMate/pull/389)でrelease/2.xからの公開を追加しました。公開元の祖先確認、CI、互換性、公開後の照合を維持します。

## 2.2.0

### 利用者向け

#### 追加
- 出発地のVORを経路の起点にする「VOR Tracking Mode」を追加しました。切り替え後は再計算してください。

#### 改善
- ボタンを「Google Earth からペースト」に変更しました。
- 新田CENTERの経路で不足していたUMKや有田を補完しました。
- 新田CENTER復路のUMK→有田で、降下率に応じた時間と燃料を計算します。保存済みの結果は再計算してください。
- EOC直後の降下区間にもTOATを表示します。
- 新規作業を始める際の準備処理を軽くしました。
- 詳細な参照情報をまとめ、画面の説明を短くしました。

#### 変更
- 四捨五入モードは、その作業中だけ適用します。風向は計算に反映し、DMEとTOATは表示だけを丸めます。

#### 修正
- 地図上で地点名を編集できるようにしました。日本語変換中のEnterでは編集を終了しません。

### 開発者向け
- [PR #228 地図地点名編集](https://github.com/Yuto-24/AutoNavLog/pull/228): IME確定イベントを制御し、インライン編集確定の誤発火を抑止
- [PR #229 EOC直後TOAT表示](https://github.com/Yuto-24/AutoNavLog/pull/229): EOC直後の降下レグで前区間と同一値でもTOATを表示する判定ロジックへ更新
- [PR #302 準備ランタイム再利用](https://github.com/Yuto-24/AutoNavLog/pull/302): 新規作業開始時に準備フェーズのインスタンスを再利用し初期化負荷を低減
- [PR #316 セッション限定丸め処理](https://github.com/Yuto-24/AutoNavLog/pull/316): 丸め設定をセッション内に限定し、風向（計算値）とDME・TOAT（表示用）を分離適用
- [PR #321 新田CENTER補完・復路降下モデル](https://github.com/Yuto-24/AutoNavLog/pull/321): 新田CENTER補完、親子レグ整合、降下時流量12gph・追加60秒水平飛行なし・手動入力値保持・国富仮想延伸時の物理距離不変を実装（根拠資料: [issue-235-inbound-umk-local.md](https://github.com/Yuto-24/AutoNavLog/blob/a11ca7a/docs/evidence/issue-235-inbound-umk-local.md)）
- [PR #323 内部識別情報の詳細欄集約](https://github.com/Yuto-24/AutoNavLog/pull/323): 画面案内を簡素化し、参照情報・性能バージョン・FTD内部識別子をアコーディオン内へ移動
- [PR #329 VOR Tracking Mode](https://github.com/Yuto-24/AutoNavLog/pull/329): 出発地に対応するVORを持つ全14の登録空港に対応しました。空港標高・離陸/上昇性能および到着条件は変更ありません。
- [PR #334 KML貼り付け導線の整理](https://github.com/Yuto-24/AutoNavLog/pull/334): 既存のKML貼り付け操作の入口を整理し、ボタン文言を「Google Earth からペースト」へ変更（ファイル読み込みも引き続き利用可能）

## 2.1.3

### 利用者向け

#### 修正
- 選択できる日時なのに、気象データの不足で計算できない問題を修正しました。
- 選択日時の気象予報を利用できない場合に、その理由を表示します。

### 開発者向け

- #333のMSM収録範囲修正をv2.1.2へ最小限で反映しました。最新の短期Runに加え、必要な場合は最長の予報範囲を持つRunを準備します。一律の予報時間延長ではありません。
- Run・SHA・取得元の整合性検査、公開時の鮮度制限、保存済み計算結果の保持を維持します。収録範囲が足りない有効キャッシュを破損扱いで再取得しません。
- v2.1.2以降の無関係なmain機能は含めません。既存タグ、保存データの構造、Firestore Rules、indexesは変更しません。

## 2.1.2

### 利用者向け

#### 修正
- v1.23.2の保存データを、2.1系でも使えるようにしました。

### 開発者向け

- #317で1.xへ反映済みの公開テスト修正を2.1系にも反映しました。経路取込み画面への遷移と、起動失敗を意図的に起こす検証の前提を整えます。
- v2.1.1の本番反映は公開前のbuild/test段階で停止したため、新しい不変タグで修正候補を公開します。既存タグは移動しません。

## 2.1.1

### 利用者向け

#### 修正
- v1.23.2で保存したデータを、2.1系でも読み込み・保存できるようにしました。

### 開発者向け

- v2.1.0を基準に、Project保存とアカウント削除処理のIndexedDBアクセスをversion 2へ統一しました。既存レコードを作り直さず、旧version 1の書込み制限を維持します。
- 保存済みProject・作業中データ・計算結果の保持と、匿名／アカウント別DBの再読込みを検証します。Project schema、Firestore Rules、indexesは変更しません。
- v2.1.0以降の新機能は含めません。公開対象はv2.1.1タグが指す候補commitです。

## 2.1.0

### 利用者向け

#### 追加
- 地図でVREPを選び、経路に追加できるようにしました。

#### 改善
- 空港とVREPのアイコンを見分けやすくしました。

### 開発者向け

- #169: Add the approved 115 derived VREP positions for 16 of the 17 scoped airports; Kanoya has no entries in the supplied AD2. Keep raw bearings, distances, ARPs and source provenance in the repository catalog.
- Cluster unselected airports and VREPs together during new route creation. Preserve selected occurrences and selection-time reference snapshots through Project persistence; never refresh saved coordinates from the catalog.
- Confirmed-route re-edit acceptance remains dependent on unmerged #175 / #283. No integration of #282 / #283 and no production deployment are included.

## 2.0.0

### 利用者向け

#### 変更

- AutoNavLog → NavMate

### 開発者向け

- #199 / #187 / #240: Display branding and user-adopted application icon only. Add favicon, Apple touch icon and web manifest; preserve the approved PNG source and deterministic derivatives.
- Base this release on main 1.22.9. PR #282 / #283 features are explicitly excluded and remain separate unmerged work.
- Preserve legacy import, persisted identifiers, Project schema, Firebase configuration, production Rules and domain. Production publication remains a separately reviewed gate.

## 1.22.9

### 利用者向け

#### 追加

- 2026年10月29日有効のAIP地図データ原本ZIPファイル3つを出典およびSHA-256付きで同梱しましたが、地図表示や計算への取り込みはまだ実装されていません。

### 開発者向け

- #279: AIPのKML・Shapefile・Documentsの元ZIPを改変せず登録し、サイズ・SHA-256と出典を記録。MAP向けruntimeの正規化・表示は#149で継続。
- 地物数はShapefileの5,276件を基準とし、KMLの5,271件との進入管制空域2レイヤーの差分をmanifestと資料に明記。

## 1.22.8

### 利用者向け

#### 修正

- 通常の Codex worktree では MSM の自動 prewarm を無効化する。

### 開発者向け

- #257: worktree の MSM prewarm を明示的な opt-in とし、restart policy を no に設定。オンデマンド MSM と通常 runtime の既定動作は維持。
- worktree 全体の Volume・キャッシュ使用量を診断するスクリプトと安全な整理手順を追加。cleanup 失敗時は再試行用の生成設定を保持。

## 1.22.7

### 利用者向け

#### 改善

- 画面の案内・保存状態・エラーを分かりやすい日本語に統一し、目的地TAFの取得失敗と予報なしを区別する。

### 開発者向け

- #246: Geminiで検討したUI文言を反映し、状態別表示と操作・レイアウトの回帰テストを更新。

## 1.22.6

### 利用者向け

#### 修正

- 共有IPからの目的地TAF同時取得時に発生していた制限による拒否を防ぐため、有効なキャッシュを先に返し、同一空港へのリクエストをまとめるよう変更しました。

### 開発者向け

- TAF Proxyのmiss開始時に既存client / upstream / station制限を適用し、同一ICAOの取得とcache保存待ちをisolate内で集約。正常300秒・空結果60秒の絶対期限、同時数4件、fail closed、retryなしを維持。
- 学校IPの100人warm / cold、8空港、複数isolate、TTL / AMD / 空結果 / 429 / timeout / 不正payloadをfixtureで検証。Worker設定・本番公開は変更しない。

## 1.22.5

### 利用者向け

#### 改善

- NAV LOG JSONのダウンロード・コピー操作をNAV LOG下部へ移動する

### 開発者向け

- #220: JSON export操作をNavLogTableの後ろへ移し、上余白を追加。既存のハンドラー、通知、disabled状態、計算後のscroll / focusを維持。

## 1.22.4

### 利用者向け

#### 修正

- Planning画面が表示された後に、DATEへのスクロール・フォーカスを確実に1回実行する。

### 開発者向け

- MAP経路確定後の単発rAFがPlanningのmount前に実行されるとfocus要求を失うraceを修正。確定Projectに紐付けた要求を保持し、DOM commit後またはrAFで一度だけ消費します。
- 既存の1100/1440px MAP経路テストでReact描画とanimation frameの順序を制御し、DATEのviewport・focusと既存の保存・再開・計算を検証します。固定sleep、assertionの削除、テスト件数の追加は行いません。
- 保存済みProjectの地図表示の検証は、viewport復元effectがlocalStorageへ反映されるまで同じ一致条件を待ちます。

## 1.22.3

### 利用者向け

#### 追加

- 清水 VORを基準局候補に追加する

### 開発者向け

- #233: JCAB AIP ENR 4.1-21（EFF 2026-10-01、ENR_20261001.pdf p.541）に基づき、清水SUCをVORTAC基準局へ追加。VOR座標と局偏差7°W（2020）を採用し、TACAN座標・標高・方位制限とは区別します。
- 基準局ごとの確認サイクル、ページ適用日、節、原PDF SHA-256を保持し、選択局のAIPサイクルを表示します。既存32局は2026-08-06サイクルを維持します。

## 1.22.2

### 利用者向け

#### 修正

- 本番公開時の検証処理を CI 上で確実に実行できるよう修正しました（アプリケーションの操作や計算ロジックへの影響はありません）。

### 開発者向け

- Docker のテストステージへ `.github/workflows/static-production.yml` を追加し、既存のワークフロー順序検証テストを Docker CI 環境でも実行可能にしました。

## 1.22.1

### 利用者向け

#### 修正

- iPad SafariでMAPを長押ししたとき、地図内のZoomコントロール、帰属表示（Leaflet / OpenStreetMap）、RJFM空域の凡例などの文字が選択されて標準のコンテキストUIが表示される問題を抑えます。

### 開発者向け

- 選択とcalloutの抑制をMAP枠内に限定し、MAP外の文字選択、帰属リンク、既存のMAP gesture設定と通常のzoom操作を維持します。

## 1.22.0

### 利用者向け

#### 改善

- オンラインで認証済みの利用者がNavMateアカウントと同期データを削除できるようにしました。端末内のコピーも削除し、別端末には次回オンライン確認時に反映します。
- 削除後に同じGoogleアカウントで再登録すると、新しいNavMateアカウントとして始まります。Googleアカウント自体は変更しません。

### 開発者向け

- 永続的な削除状態とアカウント世代の所有境界をFirestore Rulesに追加しました。旧端末による再同期と削除前のLegacyデータの再取込を防ぎます。
- Remote / Local削除、途中失敗からの再試行、別端末の後続削除、再登録を検証するテストと運用説明を追加しました。

## 1.21.0

### 利用者向け

#### 追加

- KMLなしで、MAPの空港と任意地点から経路を作成できます。Route Stripで地点順序を確認・削除し、経路確定後に飛行計画とNAV LOG計算へ進めます。
- 未確定経路を同じタブの再読み込みで復元し、ProjectごとのMAP表示範囲を端末内に保持します。

### 開発者向け

- Map Routeを既存のApplication確定処理・Project・Calculation contractへ接続しました。
- Codex WorktreeはホストのNode.jsがなくてもDockerで依存関係を準備し、CPU上限をDocker環境に合わせます。

## 1.20.4

### 利用者向け

#### 修正

- Safariで経路を貼り付ける際、ブラウザ標準の確認操作を案内し、キャンセルや読み取り失敗後に手動貼り付けまたはファイル選択へ進めるようにしました。

### 開発者向け

- 既存のPlatform Capability経由でClipboardを読み取り、確認待ち・キャンセルを模したテストとChromiumの回帰を検証しました。

## 1.20.3

### 利用者向け

#### 修正

- Safariで初回NAV LOG計算後に結果位置へ自動スクロールされない不具合を修正しました。

### 開発者向け

- NAV LOGのDOM反映後にスクロールし、ChromiumとiPhone・iPad WebKitの初回計算・再計算をbrowser testで確認します。

## 1.20.2

### 利用者向け

#### 修正

- NAV LOGのVOR/DME基準局候補に天草（AKE）が含まれていなかった不具合を修正しました。手動選択・自動候補選定とradial / 距離表示に利用できます。

### 開発者向け

- 既存のAIPサイクルのRJDA AD 2.19から、AKEの座標・周波数・VOR局偏差と出典を追加しました。
- AKEの収録値、自動候補選定、手動選択とTO座標に対する計算の回帰検証を追加しました。

## 1.20.1

### 利用者向け

#### 修正

- MSMの微風で風向がない場合に、TAS・ETE・燃料計算が停止する不具合を修正しました。
- RJFM固定RCAの上昇計算が、UMK以降の不要な上昇高度の気象に依存して失敗する不具合を修正しました。POH上昇時間・燃料と区間ごとの表示風は維持します。

### 開発者向け

- Legacy / Local共通MSMアダプターで有効なCALMを計算用0 ktへ正規化し、元値をメタデータに保持します。
- 検証済みRJFM固定RCAを距離探索より先に適用し、境界以降のCLIMB気象要求を省きます。

## 1.20.0

### 利用者向け

#### 改善

- Static Web向けの正式配布構成を追加しました。端末内の保存・計算とGoogle Account同期を、アプリケーションサーバーなしで利用できます。
- 更新前後のアプリと計算データが混在した場合は処理を止め、再読み込みを案内します。

### 開発者向け

- production static build、artifact容量・hash検証、Pages向けcache設定、手動deploy / rollback手順を追加しました。
- JSにLocal manifestのSHA-256を固定し、runtime・wheel・reference / performance dataを同一buildへ結び付けます。公開承認とproduction実環境の受入は別gateです。

## 1.19.0

### 利用者向け

#### 改善

- Legacyのアカウント画面からGoogleアカウントを紐付けられます。紐付けだけではLegacyの利用は変わりません。
- NavMate初回ログイン時にProjectと整合する計算結果を自動で引き継ぎ、進捗を表示します。移行中だけLegacyの操作を停止し、成功後はNavMateへ自動転送します。
- 引継ぎ失敗時はLegacyを継続利用でき、重複や同期先の上書きを防ぎながら再試行できます。

### 開発者向け

- 署名付きCloudflare Accessと検証済みGoogle identityによる一対一のlink、永続状態モデル、owner単位の更新ロック、Firestore CASと移行receiptを追加しました。
- 初回利用のApplication起動を移行完了まで待機し、既存の計算中モーダルを再利用します。設定・運用・検証手順は `docs/legacy_migration.md` を参照してください。

## 1.18.0

### 利用者向け

#### 改善

- Googleログイン済みのLocalモードで、Projectと最後の計算結果を同じアカウントの端末間で自動同期します。
- 通信できない間も端末内への保存を継続し、接続復帰後に同期します。競合時には内容を選択でき、削除後は約10秒間「元に戻す」を利用できます。
- 未ログイン中のProjectをログイン先へ取り込みます。Latestが重なる場合は、端末内の作業を名前付きで保存するか破棄するか選べます。
- スマートフォン幅で保存・削除ボタンが重ならないよう、ヘッダーの操作を別の行へ配置します。

### 開発者向け

- AccountSyncRepositoryとFirestore adapter、durable outbox、競合のatomicな解決、期限付き削除状態、認証済みGoogle identityを検証するSecurity Rulesを追加しました。
- Firestoreの設定、同期contract、検証状況は `docs/account_sync.md` を参照してください。

## 1.17.0

### 利用者向け

#### 改善

- Localモードで実MSMの配信データを取得し、端末内で予報気象のNAV LOGを計算できるようにしました。
- 気象データを端末内cacheから再利用し、取得失敗やcache破損時も保存済みProjectと最後の正常計算を保持します。
- 保存済みMSM Runを固定したまま、新しい互換Runの存在を通知します。

### 開発者向け

- MSM production依存を `jma-gpv-weather 0.5.0` の公開APIへ移行しました。静的prepared-data供給、Local Weather Adapter、期限・整合性検証とquota evictionを追加し、Weather取得失敗時のLegacy fallbackを禁止しています。
- 再現可能なBrowser回帰と実データacceptanceを分離しました。静的feedの運用と実機Safariのmerge gateは `docs/local_weather.md` を参照してください。

## 1.16.1

### 利用者向け

#### 改善

- Repository公開に向けて、内部運用資料の出典表示と来歴情報を整理しました。NAV LOGの計算値や計算方法は変更していません。

### 開発者向け

- 航空大学校の内部運用資料について、現行source treeから章節・ページ・原文要約・ファイルhash・実装値との詳細対応を除き、AutoNavLogの採用Policyと公開可能なprovenanceを分離しました。
- 空港masterとRJFM参照パックから内部資料の詳細対応に加え、原図を再構成できるpixel・page・affine transform・control point metadataを除きました。RJFM参照値・計算Policyの数値は維持したまま参照パックrevisionとfingerprintを更新しています。

## 1.16.0

### 利用者向け

#### 改善

- Googleログインを設定したLocalモードで、アカウントごとにProjectと最後の計算結果を端末内へ保存できるようにしました。未ログインの利用も継続できます。
- ログアウト・認証失効後はアカウントの保存データを非表示にし、同じアカウントで再ログインすると開けるようにしました。端末間の同期は今後対応します。

### 開発者向け

- Firebase AuthenticationをAuthProvider境界へ隔離し、メールアドレスに依存しない内部account_idとAccount単位のRepository / Sessionを導入しました。

## 1.15.0

### 利用者向け

#### 改善

- Localモードの目的地TAFを無料Serverless Proxy経由で取得できるようにしました。TAFが取得できない場合もNAV LOGの航法計算と端末内保存を継続します。

### 開発者向け

- Cloudflare Workers用のTAF専用ProxyとBrowser取得adapterを追加しました。取得先・query・CORS originを制限し、rate・size・timeout・同時取得数の上限と短期cacheを設けています。
- Free tierの見積り、deploy設定、失敗時の確認手順とrelease checklistを文書化しました。

## 1.14.0

### 利用者向け

#### 改善

- LocalモードでもKMZを読み込み、複数のKMLが入っている場合は使用する文書を選択できるようにしました。
- 表示中のNAV LOG計算結果をファイルとしてダウンロード、またはクリップボードへコピーできるようにしました。

### 開発者向け

- BrowserのFile・Clipboard・外部URL・通信状態・保存先アクセスをPlatform Capability境界へ集約しました。Application / Session / Local Repositoryの既存責務を維持し、Importerへは内容とメタデータを渡します。

## 1.13.0

### 利用者向け

#### 改善

- LocalモードのProjectと最後の正常計算を端末内へ保存し、ブラウザ再起動後も一覧から開けるようにしました。
- 自動保存と名前付きの保存を分け、未保存の作業は端末内のLatestとして1件保持します。
- 保存容量不足や一部データの破損を通知し、既存のProjectと計算結果を保護します。
- 自動再計算が失敗した後も、同一タブの再読み込みから自動保存を継続できるようにしました。

### 開発者向け

- IndexedDB Local Repository、Project単位のschema migration、atomicなLatest置換と競合検出を追加しました。Session復元とWeather cacheを独立させ、Local失敗時にLegacyへfallbackしません。

## 1.12.0

### 利用者向け

#### 改善

- 同じタブの再読み込み後に、作業中の経路・入力途中の値・NAV LOG編集と直前の計算結果へ戻れるようにしました。計算中の再読み込みでは計算を再開しません。
- 再読み込み前の計算や別タブの未保存編集が、保存済みデータを後から上書きしないようにしました。
- 別タブの未保存作業を分離し、「新規」で閉じた作業は再読み込み後に復元しません。

### 開発者向け

- Legacy / Local共通のFrontend Application Sessionを追加しました。タブ内の一時的なreload recoveryと永続Project保存を分離し、Local Persistenceは引き続き#124の責務です。

## 1.11.7

### 利用者向け

#### 改善

- 内部処理を改善しました。AutoNavLogの通常の使い方に変更はありません。

### 開発者向け

- UIを共通のApplication操作へ接続し、Legacy HTTPとLocal Browserの通信方式・失敗情報の変換をAdapterへ分離しました。既存の編集・自動保存・再計算とPython Coreを維持し、Local永続化は含みません。
- request入力検証と内部処理の失敗を分離し、Legacy/Localの内部エラーを同じcodeと固定メッセージへ正規化しました。

## 1.11.6

### 利用者向け

#### 改善

- 内部処理を改善しました。AutoNavLogの通常の使い方に変更はありません。

### 開発者向け

- Pyodide Local Calculationで固定MSM由来データによるFORECASTを実行可能にしました。FTDと同じCalculation Coreを使用し、既存Run固定・RJFM例外・手動入力・Check PointをPython Referenceと比較します。
- Local wheelの正式インストールとassetハッシュ検証を追加し、Pyodide同梱PydanticでRJFM状態を厳格に復元できるようにしました。通常経路の切替、MSM/TAF本番取得、Local永続化は含みません。

## 1.11.5

### 利用者向け

#### 改善

- 内部処理を改善しました。AutoNavLogの使い方に変更はありません。

### 開発者向け

- 開発・検証用のPyodide Local PoCを追加。FTD気象を使い、KML取込からNAV LOG表示までブラウザ内で実行できます。入力は再読込で失われます。

## 1.11.4

### 利用者向け

#### 修正

- 地図に「403 Access blocked」が表示される問題に対応するため、OpenStreetMapの標準タイル取得先を更新しました。

### 開発者向け

- Issue #163で、OSM TileLayerのURLを公式指定の `https://tile.openstreetmap.org/{z}/{x}/{y}.png` に変更しました。CSPの画像許可先も同ホストへ合わせ、既存LeafletのreferrerPolicyでタイル要求にoriginのRefererを送ります。既存のattributionは維持しています。

## 1.11.3

### 利用者向け

#### 改善

- RJFMへの到着ルートの計算を速くしました。

### 開発者向け

- Issue #154で数値回帰5件をprofileし、境界検証の各区間で使わない測地線中点の計算を除去しました。探索条件・golden・数値toleranceは維持し、計測手順と結果を`docs/testing.md`へ記録しました。
- 通常の生成経路も確認対象の保存済みデータも使用していなかった`RouteNodeRole.TURN_POINT`を削除し、テスト入力を`ROUTE_POINT`へ統合しました。互換変換は追加していません。

## 1.11.2

### 利用者向け

#### 改善

- リリース管理を整理しました。AutoNavLogの使い方に変更はありません。

### 開発者向け

- Issue #152で、root `VERSION` と `CHANGELOG.md` をRelease情報の唯一の原本にし、PRのRelease契約とGitHub Release生成をこの形式へ移行しました。

## 1.11.1

### 利用者向け

#### 改善

- 内部処理を改善しました。AutoNavLogの使い方に変更はありません。

### 開発者向け

- Issue #141で、PRブランチのpushとpull requestによる同一commitの重複CIを解消し、同じPRまたはbranchの古い実行を自動cancelするようにしました。

## 1.11.0

### 利用者向け

#### 改善

- 「KMLを貼り付け」を押すだけで、コピーした経路を読み込めるようになりました。読み取れない場合は入力欄に貼り付けて取り込めます。

### 開発者向け

- Issue #85で、KML貼り付け操作からClipboard APIで直接取り込み、読取不可時の手動入力と取り込みエラーからの再試行に対応しました。

## 1.10.0

### 利用者向け

#### 追加

- 画面上部のInformationアイコンから、お知らせと過去の更新内容を確認できるようになりました。
- 新しいお知らせがあるとアイコンに印が付きます。利用前に知っておきたい不具合の追加や内容変更は、黄色の印でお知らせします。
- 画面が狭いときも、プロジェクト名と保存・読込などの操作を2行以内にまとめて表示します。

### 開発者向け

- Issue #130で、InformationにRELEASE_NOTESとKNOWN_ISSUESを表示し、可視内容のhashで既読を管理します。Known Issueの追加・本文更新は通常更新と区別して通知します。
- Headerを明示的な最大2行レイアウトにし、Information・保存・新規を狭い幅でアイコン表示にします。
- change fragment、厳格な情報ソース検証、Docker release-toolsとprepare_release.pyによる一括リリース準備を導入します。

## 1.9.5

### 利用者向け

#### 修正

- 降下を始める位置が変わったとき、計算に使う速度が正しく更新されるようにしました。
- 手入力した速度が、別の区間の計算にも使われてしまう問題を修正しました。

### 開発者向け

- Issue #136で、EOC直前の実効CRUISE Calculation ZoneのCASを、以後のDESCENT全体の
  共通CASとして自己整合的に採用するようにしました。
- Issue #137で、RCA/EOCで分割されたPhysical Legの手動TASをeffective Flight Phase別に
  保存・適用し、CLIMB、CRUISE、DESCENT間へoverrideが漏れないようにしました。

## 1.9.4

### 利用者向け

#### 改善

- 内部処理を改善しました。AutoNavLogの使い方に変更はありません。

### 開発者向け

- Issue #79で、backendの静的検査、テスト、データ・schema検証、配布buildをDockerのtest stageで
  実行するCIへ移行しました。本番runtime imageはtest依存と検査用ファイルを含めず、既定のMSM
  起動設定で`/healthz`へ応答することもCIで確認します。

## 1.9.3

### 利用者向け

#### 修正

- 保存した飛行計画の日付や出発時刻を変えたとき、新しい時間帯に合う気象予報で計算するようにしました。

### 開発者向け

- Issue #133で、保存済みProjectのDATEまたはETDを変更したときは、旧日時に固定された
  Forecast Runを解除して、更新後の飛行時間帯に適合するRunを再選択するようにしました。
  日時・気象設定を変更しない編集では既存のForecast Runを維持します。

## 1.9.2

### 利用者向け

#### 改善

- NAV LOGの横スクロール中も区間名を確認できるようにし、総距離・総時間・燃料計画を見やすく整理しました。
- 地上の無線施設を基準に位置を確認するための選択欄を改善し、同じ施設が重複して選ばれるのを防ぎました。
- 宮崎空港へ到着する経路で、一部の地点の高度を自動設定するようにしました。手入力した高度はそのまま使います。

### 開発者向け

- Issue #103で、宮崎到着のARITA／有田・SHIRAHAMA／白浜のV-REP自動高度を1500 ft MSLにしました。名称または基準点から0.5 NM以内で識別し、手動高度は維持します。
- Issue #93・#104で、NAV LOGの数値列幅を縮小し、横スクロール時にFROM/TO列を固定しました。
- Issue #91で、VOR/DME基準局の自動・手動選択の重複を防ぎ、変更・解除した局を候補へ即時反映するようにしました。
- Issue #132で、TTL DIST・TTL TIMEと目的地風を主表上部のSummaryにまとめ、TIME / FUEL PLANを主表の下の独立したセクションへ移しました。既存の計算値・表示丸めを維持します。

## 1.9.1

### 利用者向け

#### 修正

- 取り込んだ経路の宮崎空港や「小丸」を正しく認識し、地点名を保ったまま表示するようにしました。

### 開発者向け

- Issue #129で、RJFM認識を座標ベースにし、OMARU参照に明示された「小丸」Pointを
  取込名のまま単一の経路ノードとして保持するよう修正しました。

## 1.9.0

### 利用者向け

#### 追加

- 入力中の飛行計画を自動保存し、最新の計画を一覧から開けるようにしました。名前を付けて保存した計画も残ります。
- 最後に正常に計算できたNAV LOGを保存し、画面を開き直しても確認できるようにしました。入力を変更した後は、変更前の計算結果であることを表示します。
- 次に使うとき、最後に作成・選択した飛行計画を開くようにしました。

### 開発者向け

- Issue #94で、serverが受理したProject入力を最新draftとして自動保存し、明示保存していない
  Projectも一覧・読込・削除できるようにしました。計算前の飛行条件・高度・PHASE編集も300 ms後に
  保存し、不正な編集中フィールドは直前の正常値を維持します。明示保存・計算は入力検証とdraft保存の
  完了後だけ開始し、自動保存失敗は画面へ表示します。
- autosave-only Projectはownerごとに最新1件だけを`Latest`として一覧表示し、新しいProjectの
  autosave成功後に旧draftを自動削除します。明示保存したProjectは名前付きcheckpointとして残り、
  通常autosaveではrevisionを変更しません。named volumeを維持した更新・container再作成後も、
  最新draftとowner状態を復元します。
- Projectごとに最後に正常完了したNAV LOG、計算時点のProject、目的地風、Forecast Run・来歴を
  1件だけ保存し、reload、Cookie消失、server再起動後にも復元します。入力変更後は直前のNAV LOGを
  stale表示で維持し、失敗・中断・Blockerのある計算では置き換えません。
- ownerごとに最後に明示作成・選択したProjectを復元し、owner identityを生のまま保存pathへ含めない
  分離を追加しました。

## 1.8.3

### 利用者向け

#### 修正

- 宮崎の訓練空域の地図に、実際にはない境界線が表示される問題を修正しました。

### 開発者向け

- Issue #114で、RJFMの民間訓練試験空域KS4は、GSI GeoJSONのPolygonを塗りつぶし、明示されたLineStringを
  実境界線として分離して検証・表示するよう修正しました。タイル境界で分割されたPolygonの
  切断端を境界線として誤表示せず、取得失敗や形式不一致時は両レイヤーを非表示にします。

## 1.8.2

### 利用者向け

#### 改善

- 性能表に必要な値がない場合の計算方法を見直しました。速度・所要時間・燃料の計算結果が変わることがあります。
- 性能表の範囲を超える条件で計画したとき、確認が必要な区間を「準備状況」で分かりやすく表示するようにしました。

### 開発者向け

- 巡航性能表で65% PWRを挟む行がないPA/ISA cornerは、表端へclampせず最寄り2行から65%へ
  線形外挿します。これはAutoNavLogの実装Policyであり、該当LegのKTAS、GPH、ETE、燃料が
  変わることがあります。
- 表端の高度・ISA採用は準備状況の確認事項へ残し、その画面ではCalculation conditionと
  interpolation cornerを分離して表示します。来歴は軸共通のprovenanceとして保持し、
  Readiness APIにはboundary詳細と人間可読なLeg/Zone位置を加算的に公開します。
- 65% PWR外挿そのものはWarningにせず、支持する2行・係数・65%の解決値を計算metadataへ
  残して監査できるようにしました。

## 1.8.1

### 利用者向け

#### 追加

- 宮崎空港を到着地にした場合も、周辺の訓練空域などを地図に表示するようにしました。

### 開発者向け

- RJFM到着空港でも訓練領域（PCA/民間訓練試験空域）を地図上に表示するための判定を拡張しました。
  到着RJFMを選ぶ既存Projectの表示互換性を維持しつつ、表示範囲を拡張しました。

## 1.8.0

### 利用者向け

#### 修正

- NAV LOGの細かい区間の表示距離を足すと、全体の表示距離に一致するようにしました。
- 距離を正しく確認できない場合は、推測した値ではなく「未取得」と表示するようにしました。

### 開発者向け

- 分割されたNAV LOGのDIST表示では、Physical Legの採用距離を先に0.5 NM単位へ丸め、
  子Calculation Zoneへ最大剰余法で配賦するよう修正しました。親ZONE/CUM DISTと子DISTの
  表示算術を一致させつつ、計算結果のexact距離、ETE、燃料、REMは変更しません。
- 採用距離と子Zone距離が欠損または不整合の場合、DISTを推測表示せず`未取得`として扱います。

## 1.7.1

### 利用者向け

#### 改善

- 宮崎空港へ戻る経路の計算を速くしました。

#### 修正

- Safariで地図を指2本で拡大・縮小したとき、ページ全体まで拡大される問題を修正しました。

### 開発者向け

- Safari で地図内の pinch gesture がページ全体の拡大へ渡らないよう、経路地図 frame と
  Leaflet surface に限定して `touch-action: none` を適用し、frame の scroll chaining を
  `overscroll-behavior: contain` で抑制しました。ページ全体の zoom 制限や JavaScript の
  gesture 抑制は追加していません。
- RJFM帰路の production reference で使う境界判定と測地 sampling を、探索予算、0.5 NM
  sampling、guard/model-error、数値結果を変えずに高速化しました。

## 1.7.0

### 利用者向け

#### 追加

- 宮崎空港へ戻る一部の経路で、降下の計画と経路を延長するための案内に対応しました。

#### 修正

- 降下が複数の区間にまたがる場合の計算を修正しました。
- 降下を始めた後の風や速度を表示し、巡航時からの変化を確認しやすくしました。

### 開発者向け

- RJFM帰路で物理座標のOMARU→UMK→最終VREPを認識した場合、OMARU→UMKを4,500 ft固定・編集不可にし、UMKをEOCとして扱う運用降下profileを追加しました。物理DIST/TC/MC/CUM DISTは変更せず、UMK→VREPのETEと12 GPH燃料だけを選択降下率による運用時間へ置き換えます。
- UMK後の西方経路延長solverとMZE DME案内を追加しました。丸め前後のTurn Point、DME、追加距離、予測ETE、KS4-3余裕を現在の計算結果だけに表示し、案内失敗・参照検証失敗はNAV LOGを止めないwarning-only扱いにします。同梱したAIP Japan ENR 5.3-21の一次水平境界は、元PDF SHA-256、PDFページ、公開DMS頂点、決定的なWGS84 arc正規化、最大モデル誤差を検証してからsolverに渡します。

- EOCが前の物理Legへ移動する場合も、EOCからVREPまではDESCENT基準Legの風を共通適用し、
  各LegのTCに応じてWCA、MH、GS、EOC位置、ETEを再計算するよう修正しました。
- EOC直後のDESCENT Zoneでは、風の切替を明確にするためWIND、WCA、MH、GSを明示表示するよう
  修正しました。物理Leg途中と変針点へsnapしたEOCの両方に適用し、以後の通常継承は維持します。

## 1.6.3

### 利用者向け

#### 修正

- タッチアンドゴーの回数を消して入力し直せるようにしました。
- NAV LOGの燃料合計・残量や時間が、画面に表示された内訳の足し引きと一致するようにしました。
- 画面に表示された進行方向に合う巡航高度が、候補に出るようにしました。

### 開発者向け

- TGLを編集中は空欄にできる文字列Draftとし、確定時に0～20の整数として検証してから
  APIへ数値で送るよう修正しました。モバイルを含む数値入力の全消去・再入力を共通設計として
  文書化しました。
- NAV LOGの親SECT FUELを丸め済み子表示値の合計、REMを表示値の逐次減算で構成し、
  Fuel PlanのFuel・Timeも表示済み内訳から再構成するよう修正しました。内部exact値は維持します。
- 巡航高度候補をNAV LOGへ表示する1°half-up後のMCで判定し、179.5°と359.5°の境界で
  表示方位と候補系列が一致するよう修正しました。

## 1.6.2

### 利用者向け

#### 修正

- NAV LOGに表示する地上の無線施設からの方位と距離を、各区間の到着点に合わせて修正しました。

### 開発者向け

- NAV LOGのVOR radialとDME距離を、各行のFROM地点ではなくTO地点を基準に
  算出・表示するよう修正しました。複数のVOR/DME列もすべてTO地点を基準にします。

## 1.6.1

### 利用者向け

#### 修正

- チェックポイントに対応する経路の候補に、適切でない区間が表示される問題を修正しました。

### 開発者向け

- チェックポイントの関連Leg候補を、abeam点がLeg線分内部にあり、横ずれが10 NM以内となる
  区間だけに限定しました。Leg端点から10 NM以内という理由だけでは候補に表示しません。

## 1.6.0

### 利用者向け

#### 変更

- 「チェックポイントを追加」を押すと、そのまま地図から位置を選べるようにしました。
- 位置を選ぶ間は地図を強調し、名前の入力が必要な場合も分かりやすく案内するようにしました。

### 開発者向け

- 「チェックポイントを追加」を押すと、地図から座標を選ぶモードを自動で開始するようにしました。
- 座標選択中は地図以外を暗くし、クリック対象の地図を強調表示するようにしました。
- 地図上の地点を選んだ後、未入力の名称欄を赤く強調し、入力が必要な理由を
  「チェックポイントの名称・未入力（入力必須）」と案内するようにしました。

## 1.5.1

### 利用者向け

#### 修正

- 計画高度に対する不要な警告を減らしました。
- 注意が必要な高度は黄色で表示し、計算を止めるエラーと区別しやすくしました。

### 開発者向け

- 経路表のALTが3,000 ft以下の場合、MC候補外でも警告しないようにしました。
- 3,000 ftを超える任意値は、Blockingと区別できる黄色の警告表示に変更しました。

## 1.5.0

### 利用者向け

#### 追加

- 降下の速さを2種類から選び、降下を始める位置・所要時間・燃料に反映できるようにしました。

#### 変更

- 以前に保存した飛行計画は、標準の降下設定で読み込みます。

### 開発者向け

- Project単位で計画降下率を500 fpm（標準）または1000 fpmから選択できるようにしました。
  選択値はEOC、降下時間、ETE、燃料、降下高度表示へ一貫して反映します。

- Project schemaをv4へ更新しました。旧Projectは計画降下率500 fpmとして読み込みます。

## 1.4.3

### 利用者向け

#### 変更

- サポートする起動方法を、指定の方法に統一しました。

#### 修正

- 到着に向けた目標高度の変更を保存し、NAV LOGや時間・燃料の再計算に反映するようにしました。

### 開発者向け

- 経路表で変更したVREP高度を手動の到着計画高度として保存し、NAV LOGと
  DESCENT／EOC、時間・距離・燃料の再計算へ一貫して反映するようにしました。
- VREP高度を変更していない場合は、距離と場周経路高度から求める従来の自動高度を維持します。

- Colab廃止後も残っていたGoogle Drive向け正式配布workflow、Driveアップロード処理、
  配布tree用manifest生成と専用テストを削除しました。
- 空港・性能のruntime data検査はDrive配布から切り離し、通常CIで継続して検査します。
- サポート対象runtimeを Docker / Docker Compose のみにし、containerのPythonを3.12に
  固定しました。hostへinstallして直接実行する方法はサポート対象外です。
- backend CI、Python package metadata、Ruffの解析対象をPython 3.12へ統一しました。

## 1.4.2

### 利用者向け

#### 修正

- 降下がひとつの区間に収まらない場合も、手前の区間を含めて降下の開始位置・高度・所要時間を計算するようにしました。
- 計画どおりに降下できない場合、見直す必要がある箇所を表示するようにしました。

### 開発者向け

- EOCはDESCENT基準Legから連続した500 fpm降下として逆算し、同Leg内に収まらない場合は
  経路始点側のLegを順に追加して再計算するようにしました。変針点ごとの高度制約は課しません。
- 経路をまたぐ降下ではLegごとのDESCENT風・TC・TASからGSを求め、VREPでlevel offした後の
  減速時間を60秒ちょうど1回だけ加えます。中間変針点のPAはEOCからの経過時間で推定表示します。
- 追加した前Legの計画高度が次Legより低い場合と、経路始点からでも不足する場合に、見直す対象を
  明示したBlockerを表示します。

## 1.4.1

### 利用者向け

#### 変更

- 経路表の地点名を広く表示し、上昇・巡航・降下の設定は「変更」を押したときだけ編集する形にしました。
- 上昇や降下に使う区間を選び直しやすくし、時間や燃料の計算にも影響することを案内するようにしました。
- 降下を始める位置の計算を見直し、必要な高度に到達できない場合は計算を止めるようにしました。

### 開発者向け

- 経路表の `PHASE` 列を通常時は非操作表示にし、列幅を縮小して `POINT` 列へ表示領域を戻しました。
- `PHASE` 列の「変更」を押した場合だけ通常区間を編集できるようにし、`CLIMB` / `DESCENT` を
  別 Leg に選ぶと既存の同 Phase を自動で `CRUISE` へ戻す基準 Leg 方式へ変更しました。
- RJFM北行き例外の固定区間と `VISUAL_ARRIVAL` は、PHASE変更モードでも固定のままとしました。
- PHASE変更中は、RCA・EOC・性能・時間・燃料計算へ影響することを経路表の直上へ表示します。
- EOCはDESCENT基準Leg自身の高度から探索を開始し、Leg内ならそこで確定、物理変針点上で
  一致する場合だけ前方Legへ再帰するよう修正しました。各変針点高度を満たせない短いLegは
  Blockerとし、Legごとの風・GSとprofile全体で1回だけのlevel off後60秒減速を使用します。

## 1.4.0

### 利用者向け

#### 変更

- ブラウザーで使う画面に一本化し、従来のColab版とGoogle Driveへの飛行計画保存を終了しました。
- A4転記補助表の出力と計算結果の保存を終了しました。飛行計画の入力内容は引き続き保存できます。
- 降下中の高度表示を見直し、目標高度に到達した後の減速を反映するようにしました。

### 開発者向け

- 配布と実行経路を Web 版へ一本化し、Colab Notebook、Preview bundle、Colab UI、Google Drive
  Project 保存を廃止しました。
- A4 転記補助 HTML と、その出力 API・画面操作・専用 presentation code を廃止しました。
- 計算結果 Snapshot の保存 API と schema を廃止し、保存対象を Project 入力へ整理しました。
- Project schema を v3 に更新し、子要素の重複 `project_id`、未使用の SEA・loss・notes・
  `along_track_fraction` を読込時に破棄します。
- 計算結果から、表示専用の重複未丸め値、未使用の ETO、反復履歴を削除しました。
- 降下高度プロファイルを「降下後に level off し、その後 1 分減速」として独立させました。
  総降下時間と EOC の位置は従来どおりです。
- 同期計算 API を廃止し、進捗を扱える calculation job API に一本化しました。

## 1.3.2

### 利用者向け

#### 追加

- NAV LOGに、地上の無線施設からの方位や距離を確認する欄を追加できるようにしました。宮崎空港から北へ出発する際の旋回案内も見直しました。

#### 変更

- チェックポイントの追加欄を地図の下に移し、保存前と保存後の地点を色で区別できるようにしました。経路の選択が必要な場面も分かりやすくしました。
- 機体の装備を選び、巡航速度の計算に反映できるようにしました。

### 開発者向け

- NAV LOG の VOR/DME 列を左側へ必要な数だけ追加し、列ごとに基準局を選択・削除できるようにしました。
- VOR/DME 基準局の候補を、出発飛行場、到着飛行場、経路に近い5局（出発飛行場から近い順）、その他の識別符号順で表示するようにしました。
- UMKまたはOMARUを通るRJFM北方面出発ガイダンスに旋回開始MZE DMEを表示し、4 DME未満の案内文と警告判定を廃止しました。
- ファイル取込後に経路選択が必須のとき、選択欄をブロッキング状態として赤く強調するようにしました。

- MAPとの往復を減らすため、チェックポイント追加パネルをMAPの下・経路表の上へ移動しました。
- 地図からチェックポイント座標を選ぶと、保存前は紫色の仮CP、保存後は茶色の確定CPとしてMAP上で区別できるようにしました。
- MAPの空域注記から、境界付近で管轄機関への確認を促す文を削除しました。
- チェックポイントから10 NM以内のLegを対応候補とし、1件なら自動選択、複数件なら関連Leg欄を表示するようにしました。
- RUN UPの下へノーズフェアリングの装備選択を追加しました。ノーズフェアリングありではPOH巡航速度、なしでは`-10 kt`とし、A/C ONの`-2 kt`を個別に適用します。ノーズフェアリングは既定OFFのため、A/CもONなら合計`-12 kt`です。

## 1.3.1

### 利用者向け

#### 修正

- 長い地点名や狭い画面で、入力欄やボタンがはみ出したり重なったりする問題を修正しました。
- チェックポイントの確定ボタンを、新規作成時は「追加」、編集時は「保存」と表示するようにしました。
- 訓練用の固定気象で、最初に入力される風の設定を見直しました。

### 開発者向け

- 長い関連Leg名を持つチェックポイント追加フォームが経路パネルからはみ出し、追加・保存ボタンが見えなくなる表示崩れを修正しました。
- チェックポイント新規作成時の確定ボタンを「追加」、編集中は「保存」と表示し、操作結果が経路パネルへ反映されることを明確にしました。
- 横幅の狭い入力パネルではFROMとTOを縦並びにし、長い空港名がパネル外へはみ出さないようにしました。
- 横幅の狭い入力パネルではDATEとETDも縦並びにし、日付入力と時刻入力の枠が重ならないようにしました。
- FTD固定気象の初期値を、地上風360°・15 kt、5,000 ft風270°・30 ktに変更しました。

## 1.3.0

### 利用者向け

#### 改善

- 内部処理を改善しました。AutoNavLogの使い方に変更はありません。

### 開発者向け

- AutoNavLog の現行バージョンを `1.3.0` に更新し、Python・Web・配布 workflow のバージョン表記を揃えました。

## 1.2.1

### 利用者向け

#### 修正

- 画面の版番号が、実際に使っている版と一致するようにしました。
- 燃料や訓練回数、機体の設定の入力欄を整理しました。
- NAV LOGの合計距離・時間が、表示された区間の合計と一致するようにしました。

### 開発者向け

- 実行時の版番号をインストール済みPackage Metadataから取得するようにし、`/healthz` とWeb画面左上の版表示が `pyproject.toml` と一致するようにしました。
- 飛行計画入力で `FUEL gal` と `TGL`、`RUN UP あり` と `A/C ON` をそれぞれ横並びにし、チェックボックスとラベルを同一行へ整理しました。
- NAV LOGの親行 `ZONE / CUM` DIST・ETEを、表示済みの子区間を0.5 NM・0.5分単位で合算する表示へ修正しました。計算・監査用の未丸め値は変更していません。

## 1.2.0

### 利用者向け

#### 追加

- 取り込んだ経路から、出発地と到着地の空港を自動設定するようにしました。
- 出発前のエンジン確認とエアコンの使用有無を選べるようにし、必要な時間・燃料・速度に反映しました。燃料表には飛行に使う燃料の合計を追加しました。

#### 変更

- 気圧の入力をなくし、気象設定を整理しました。風向の入力も統一し、狭い画面では入力からNAV LOGまで順に進めるようにしました。

### 開発者向け

- KML候補の始点・終点から5 NM以内の空港をFROM/TOとして自動決定し、Webでは読取専用で表示するようにしました。
- RUN UPの有無とA/C ON/OFFを計画入力へ追加しました。RUN UPありは10分・1.5 galとして燃料計画へ反映します。
- FUEL表へBOF Fuelを追加しました。BOFは `CLIMB + CRUISE + DESCENT + TGL + ADDITIONAL` で、RUN UPとRESERVEは含みません。

- QNHの入力・取得・推定・表示・帳票出力を廃止し、標準気象モードをMSMへ統一しました。
- POH巡航表から自動採用したKTASへ、ノーズフェアリングなしの `-10 KTAS` と、A/C ON時の追加 `-2 KTAS` を適用するようにしました。手入力TAS/GPHには補正を重ねません。
- 風向入力を001〜360の整数に統一し、内部では北を0°へ正規化しつつ画面・帳票では360として表示します。
- 経路表のROLE列を削除しました。内部roleと地図上の表現は維持しています。
- 1,240 px以下の画面を「入力 → 経路・MAP → 準備状況 → NAV LOG → ガイダンス」の縦順へ統一しました。

- Project schemaをv2へ更新しました。旧Project/SnapshotのQNH fieldは読込時に破棄し、RUN UP・A/Cは既定ONとして移行します。
- 旧データの風向0°は北360°として読み込み、再保存時は新しい入力契約へ揃えます。

## 1.1.0

### 利用者向け

#### 変更

- 宮崎空港から北へ向かう経路の高度設定と旋回案内を見直し、NAV LOGを確認した後に案内を読めるようにしました。
- 宮崎空港周辺の空域を地図に追加し、狭い画面でも入力から計算結果まで順に確認できるようにしました。
- 出発地と目的地の気温の取得方法を見直しました。取得できない場合は「未取得」と表示します。

### 開発者向け

- RJFMから大分方面への北行き例外で、NAV LOG上の `RJFM → OMARU` を1つの親Legとし、
  `UMK/RCA 5,500 ft` をその内部境界として表示するようにしました。経路表とRoute Graphは
  UMK・OMARUを個別に保持します。
- RJFMからUMKのALT・Phaseを `UMK 5,500 ft HIT / CLIMB`、UMKからOMARUを
  `5,500 ft / CRUISE`に固定しました。固定区間の入力欄は表示せず、OMARUから先は編集できます。
- RWY09の延長旋回は左、RWY27の初期旋回と延長旋回は右にしました。旋回案内の保存形式は
  `turn_direction`、`full_turns`、`partial_turn_deg` の方向非依存の名前に変更しました。
- RJFM案内カードをNAV LOG主表・FUEL表の下へ移し、現在の計算結果だけで表示するように
  しました。MAPのRJFM経路線と凡例はそのまま表示します。
- 画面幅1,240 px以下を「入力 → 経路・MAP → 準備状況 → NAV LOG → RJFM案内」の1列順にし、
  操作中の上下往復を減らしました。
- RJFM案内カードをNorth Up上の出発方位に合わせてRWY27を左、RWY09を右へ配置し、
  表示項目を旋回開始高度とNAV LOG直線Legとの差へ整理しました。旋回モデルの前提は
  カード共通説明として表示します。
- RJFMのMAPへ宮崎特別管制区（PCA）境界、9 km中心除外円、国土地理院の民間訓練試験空域
  KS4を追加しました。KS4はライブの表示専用レイヤーで、NAV LOG計算やPCA判定には使いません。
- 出発地・目的地のTOATは、空港標高を上空気圧面へ外挿せず、MSM地上気温から取得するように
  しました。取得できない場合は従来どおり未取得を明示します。
- 開発用Composeの既定bind addressを `0.0.0.0` に変更しました。Cloudflare Tunnel用originは
  起動時に `127.0.0.1` を明示してloopbackへ限定します。

- 旧Projectの `full_left_turns` と `partial_left_turn_deg` は読込時に左旋回として移行します。
  旧参照パックの案内結果は現行計算とは扱わず、新しい参照パックで再計算します。

## 1.0.0

### 利用者向け

#### 追加

- 初回の正式版です。訓練用に風を指定して計算できるようにしました。
- 地図や緯度・経度からチェックポイントを追加・編集・削除できるようにしました。パソコンでは地図の高さも変更できます。

#### 変更

- モバイルでは地図の確認と経路確定を地図のすぐ下に置き、入力後に上へ戻らず進めるようにしました。

### 開発者向け

- AutoNavLogの初回正式版です。従来のNAV2計算・安全ゲートに加え、FTD訓練と
  Web上のCheck Point計画、端末幅に応じた地図操作を正式版の対象に含めます。
- FTD 固定気象を追加しました。地上風と 5,000 ft の風を入力すると、0〜5,000 ft は
  風ベクトルを線形補間し、気温は各高度の標準大気で計算します。
- Web 地図または緯度・経度から Check Point を追加し、名称、関連 Leg、座標の編集と削除を
  行えるようにしました。abeam 点、Leg 内距離、累積距離、横ずれも計算前に確認できます。
- PC の3列表示で、地図の下端をドラッグまたはキーボード操作して高さを変更できるように
  しました。

- モバイルでは、地図の確認と経路確定を地図直下に配置しました。飛行計画の入力後、上へ
  戻らず下方向へ進めます。

## 0.3.1

### 利用者向け

#### 追加

- 保存済みの経路の削除、飛行計画の名前の変更、計算中の進み具合の表示に対応しました。

#### 変更

- 燃料を消して入力し直せるようにしました。また、説明書から起動・更新方法などを探しやすくしました。

#### 修正

- 保存した飛行計画のフォルダーを開くボタンが、必要な場面で表示されない問題を修正しました。

### 開発者向け

- 保存済みの経路を画面から削除できるようにしました。自動削除の処理も追加しています。
- NAV LOG の計算中に進捗を表示するオーバーレイを追加しました。
- Project 名を作成後に変更できるようにしました。

- 燃料欄を編集中、一時的に空欄にできるようにしました。空欄のままでは計算できません。
- README の順序と表現を見直し、起動、更新、安全上の制限を探しやすくしました。

- 保存済み Project のフォルダーを開くボタンが、表示すべき場面で隠れる問題を修正しました。

## 0.3.0

### 利用者向け

#### 追加

- ブラウザーから経路の取り込み、飛行計画の入力・保存、NAV LOGの計算、A4転記補助表の出力ができるようにしました。
- 気象情報を使った計算と、目的地の天気予報の表示に対応しました。

#### 修正

- 降下を始める位置や、計算に使う気温・機体性能の選び方を修正し、目的地の予報が有効か確認するようにしました。

### 開発者向け

- Docker で動く React/FastAPI 版を追加しました。
- KML/KMZ の取込、飛行計画の入力、NAV LOG 計算、Project 保存、A4 転記補助表の出力を
  Web 画面から行えるようにしました。
- MSM と METAR を使う QNH 推定、目的地 TAF の参考表示、Cloudflare Access による利用者識別を
  追加しました。
- 旧 Colab 版の自己検証付き配布と、実 MSM のリリース受入検査を追加しました。

- 変針点をまたぐ EOC の計算を修正しました。
- 上昇、巡航、降下で使う TOAT と巡航性能の選び方を修正しました。
- 目的地 TAF の有効時刻、取得期限、同時取得数を検査するようにしました。
