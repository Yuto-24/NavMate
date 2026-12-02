# CP正横距離目盛りの受入（Issue #520）

2026-12-02 JST、main `522d463810c6cb6fa256a16421cce1b0612e3b92` との比較資料です。
計算済みCPの正横点を中心とする地上の左右各3 NM目盛りを追加しました。
**Python全体検査は期限により中断しました。Google Earthの実表示と利用者による試用も未確認です。PRは未作成です。**

## 確認した範囲

製品の出力処理で作ったKMLをXMLとして読み、Python GeographicLibで検査しました。
複数Leg・経路上と経路外の計4CPで、保存済み正横点、Physical Legの局所方位に対する直角、
左右1・2・3 NMの目盛り線と、その中心にある0 NMのPointを確認しています。
各1 NMの位置にはPointを置きません。
採用DISTの変更前後で目盛りが一致し、未計算のCP削除後も保存済み目盛りとstale警告を出力します。

変更前の出力処理と同じsnapshotを使い、飛行経路・経路点／計算境界・CP実位置の
既存3フォルダーの内容が一致しました。通常FTDのほか、RJFM帰路500／1,000 fpmを含みます。
高度・時間・RCA/EOC・CP投影規則は変更していません。
CP実位置がGoogle Earthで見えない現象は再現できておらず、原因を特定したとは扱いません。

[数値・構造検証結果](acceptance/validation.json)と[snapshot一式](acceptance/sources.zip)を参照してください。
KMLの対応は次のとおりです。

| ケース | 変更前 | 変更後 | 確認点 |
| --- | --- | --- | --- |
| 複数CP | [before](acceptance/multi-cp.before.kml) | [after](acceptance/multi-cp.kml) | 2 Leg、4 CP、実位置と正横点の分離 |
| 手入力DIST | [before](acceptance/manual-dist.before.kml) | [after](acceptance/manual-dist.kml) | 目盛りの座標・向きが上段と同一 |
| CP削除後・未再計算 | [before](acceptance/stale.before.kml) | [after](acceptance/stale.kml) | 前回の4 CPを保持し、説明にstale警告 |
| RJFM帰路500 fpm | [before](acceptance/rjfm-return-500.before.kml) | [after](acceptance/rjfm-return-500.kml) | 既存降下経路・高度・時間の保持 |
| RJFM帰路1,000 fpm | [before](acceptance/rjfm-return-1000.before.kml) | [after](acceptance/rjfm-return-1000.kml) | 同上 |

## ローカル検証

- Web application 191件、型検査、Web／Localビルドが成功。
- Pythonの関連検査103件が成功。所定Dockerの全体検査は4,618件を収集し、55%表示の
  `test_rjfm_inbound_guidance.py` で期限に合わせて停止。全体成功とは扱いません。
  Ruff・mypyは成功しましたが、pytest後のデータ/schema/package検査には未到達です。
  root実行で省略される権限検査2件は一般ユーザーで補完し成功。
  [最終検証記録](checks.json)を保持し、別の作業時間枠で全体検査の完走が必要です。
- Chromiumで既存の保存操作と、新しいCP目盛りの実ダウンロード・stale・再読み込みの2件が成功。
  [当時ブラウザから保存した3ファイル](acceptance/browser-downloads.zip)には、削除前の距離Pointが含まれます。
- 隔離Composeのhealthは `ok`、versionは既存の `2.7.3`。本番Static Webの受入結果ではない。
- GPT-6.1 Solの別コンテキストで、製品変更と追加の検証・資料を読み取り専用レビュー。必須修正なし。
- Gemini文言証跡を含む全41件の最終ソース照合が成功。

## 試用の手順

1. Google Earthで `multi-cp.before.kml` を開き、CP実位置と名称、飛行経路を確認します。
2. 変更前の表示をオフにし、`multi-cp.kml` を開きます。
3. 「Check Point（地上の目印）」の4 CPが変更前と同じ場所にあることを確認します。
4. 「CP正横距離目盛り」を開き、各CPの「正横点（0 NM）」が経路上の中心にあり、
   左右それぞれ1・2・3 NMの目盛り線があり、各目盛りにPointがないことを確認します。
   `0.65` を含むCP名は経路外の実位置です。実位置を目盛りの中心と取り違えないでください。
5. フォルダーの表示を切り替え、黄色の地上目盛りと上空の飛行経路が区別できるか確認します。
6. 手入力DIST・staleの各KMLでも同じ目盛りを確認します。staleの文書説明には再計算前の警告があります。
7. RJFM帰路の変更前後を比較し、RCA・EOC・降下終点・到着点が変わらないことを確認します。
8. 試用版で保存済み計画を開き、「Google Earth」から出力します。TGLなどを変更して再計算せずに再出力し、
   警告と前回の計算内容を確認します。再読み込み後も同じ結果を出力できることを確認します。

Google Earthの版、対象コミット、各項目の結果、必要に応じた画面を記録してください。
この確認と利用者の明示承認後にPRを作成します。数値検査だけで実表示を確認済みにはしません。

## 再生成

リポジトリroot、Node 24、依存を準備したDocker test環境を使います。通信を必要としないFTDの合成計画です。

```sh
PYTHONPATH=.:src python docs/evidence/issue-520/generate.py /tmp/navmate-520-acceptance
node docs/evidence/issue-520/export.mjs /tmp/navmate-520-acceptance 522d463810c6cb6fa256a16421cce1b0612e3b92
python docs/evidence/issue-520/verify.py /tmp/navmate-520-acceptance
```

同封 `sources.zip` を展開すれば、solverを再実行せず出力を照合できます。
新規計算ではUUID・時刻が変わるため、新規生成物同士のbyte一致は要求しません。
出力は既存の `.kml` 形式です。KMZ出力機能は追加していません。

[Point削除前の文言レビュー](ui-copy-before-point-removal/adoption.json)は当初の記録です。
左右1・2・3 NMのPointに付いていた文言は廃止し、それ以外の表示文言は変えていません。
