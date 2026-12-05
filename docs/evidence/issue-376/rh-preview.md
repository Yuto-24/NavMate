# WX断面の露点差・試作（#376）

風の断面に露点差（T−Td）を重ねる。差が小さいほど濃く、3℃の等値線を濃淡と同じ補間面に描く。試作の表示上端は10,500 ft MSL。雲底・雲頂や雲の有無の判定には使わない。過去の予報を再生する試作であり、運航判断や現在の予報には使わない。

- 2026-12-01 09 UTC初期値のMSM。風は以前に保存したスキーマ1の本番配信資産（SHA-256: `959b0dcde2a1ddddbf9a50cf3a77779c8307ecc85f53b5e239568a1236438767`）。露点差は同じ初期時刻のMSM原GRIBの気温・相対湿度から推定する。気圧面・通過時刻・位置を揃えてサンプルする。
- [気象庁「プロダクトの物理量の算出手法」§4.5](https://www.jma.go.jp/jma/kishou/books/nwpkaisetu/R6/4_5.pdf)の相変化の扱いに合わせ、0℃以上は水、−15℃以下は氷、その間は線形配分して水蒸気圧を近似する。[Alduchov & Eskridge (1996)](https://journals.ametsoc.org/view/journals/apme/35/4/1520-0450_1996_035_0601_imfaos_2_0_co_2.xml)のMagnus近似で水に対する露点を求める。
- 上流のソースは `922060399432f0a22917fed8055923182db5200a`。元GRIBは試作データ置き場に保存し、コードには含めない。
- 地表下、欠測、対応外は塗らない。ジオポテンシャル高度をft換算し、隣接地点・気圧面の4点が有効な領域のみ補間する。異なるRun・FTD・GSMには試作の露点差を表示しない。
- 試作フラグ `VITE_WX_RH_PREVIEW=1` でのみ、ローカルの補助サーバーへ露点差を問い合わせる。計画高度・NAV LOG計算は不要。通常アプリの配信・計算には影響させない。本番のStatic Feed統合は#375の範囲。

## 2026-12-05 の再検証

対象は [PR #622 の `bb87ad33`](https://github.com/Yuto-24/NavMate/commit/bb87ad3375ebb2f862738535c98359f251b5ede2)。`VITE_WX_RH_PREVIEW=1` の隔離ビルドで、保存済みの風と露点差の試用データを再生した。[#375 の Static Feed 統合](https://github.com/Yuto-24/NavMate/issues/375)後は、配信データを使った検証結果に置き換える。

サンプル経路は `tests/fixtures/issue_43_golden.kml`。DATEを2026-12-02、ETD JSTを09:00、気象モードをFORECASTにしてWX断面図を開く。

ChromiumでNAV LOGの計算前に、予報風、露点差の濃淡、3℃線、上端10,500 ftの目盛りを確認した。画面幅は390・1100・1440 px。iPad実機と本番配信は未検証。

補助サーバーは `scripts/wx_humidity_preview.py --archive <GRIBのあるディレクトリ> --site <隔離ビルド> --port 43687`。クライアント側のアーカイブは既存の風を検証した試用データを使用する。通常の公開用ビルドに入れない。

| GRIB末尾（FHは予報時間） | SHA-256 |
| --- | --- |
| L-pall_FH00-15 | `7ec27b2a9a179a452b51cfd25089b9408762a51df87be3531c4d8ccb8dc24559` |
| L-pall_FH18-33 | `345e313d91f3eb64efd1cf6f358d877ec445052e2a1b7595ca4d8380174d3a36` |
| Lsurf_FH00-15 | `df2e0f19b6b4d97966df3151deb7a0248f65031efd78df35b42f660dc4be7701` |
| Lsurf_FH16-33 | `c6ef213ae952d6d9599077319b5fc494ae6c237c769659300e7c480ad6b3d7cf` |
