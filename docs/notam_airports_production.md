# 空港NOTAMをCloudflare Workersで運用する

#629 の空港NOTAMの取得・解析を Cloudflare で動かす。自前サーバーと #623 の
取得先は使わない。出発・到着などの登録空港のみ。経路・FIR #624 は別機能。
アプリの通常の閲覧は保存済みデータだけを読み、SWIMを呼ばない。
実データの二次利用と表示制限は [S2019 の条件](../services/notam-s2019/README.md#公開webへの二次利用条件)を確認する。

## GitHub Actions 設定

Settings → Environments → `notam-production`。デプロイ対象ブランチを `main` に
限定し、必要に応じて Environment の承認者を設定する。Secrets は値を PR や
Slack に貼らず Environment に入力する。

| 種別 | 名前 | 設定 |
| --- | --- | --- |
| Variable | `CLOUDFLARE_ACCOUNT_ID` | NavMate の Cloudflare アカウント ID |
| Variable | `NOTAM_REFRESH_AIRPORTS` | 空港カタログのICAOを空白なしのカンマ区切り（1件以上、重複不可） |
| Variable | `NOTAM_REFRESH_MINUTES` | `15`。現実装の15分枠と30分有効期限に合わせる |
| Variable | `NOTAM_S2019_DAILY_LIMIT` | 承認済みの日次通信上限。ログインと検索を各1回としてUTC日単位で計上 |
| Variable | `NOTAM_AIRPORT_DEPLOY_ENABLED` | 実SWIMへの定期照会を意図したときだけ `true` |
| Variable | `NOTAM_AIRPORT_PUBLIC_ENABLED` | 空港データAPIを一般公開するときだけ `true` |
| Secret | `NOTAM_CLOUDFLARE_WORKERS_TOKEN` | 対象アカウントの Workers Scripts 編集と、`yuto24.com` の Workers Routes 編集・ゾーン参照が可能な限定トークン |
| Secret | `NOTAM_S2019_ACCOUNT_ID` | SWIM認証ID。解析Worker・ブラウザには渡さない |
| Secret | `NOTAM_S2019_PASSWORD` | SWIMパスワード。解析Worker・ブラウザには渡さない |

15分間隔は最大96更新/日。上限枠は1空港あたり最大192通信/日となる。
`publish` はこの全枠をカバーできる日次上限を要求する。これは機能に必要な
**NavMate側の値**で、SWIM公式の許容量ではない。上限が許可・確認できない場合は
一般公開せず、許容量内の対象数で運用を再検討する。

## 実行

Actions → **NOTAM airport Workers** → **Run workflow** → branch `main`。
入力値を保存しただけでは、WorkerへのデプロイやSWIM照会は始まらない。

1. `validate`: 上記の値と空港を照合し、両WorkerにWranglerドライラン。認証情報の
   Cloudflare送信・デプロイ・SWIM通信・公開なし。入力したSWIM Secretの有効性は確認しない。
2. `private`: 固定された本番用 Worker 名のうち、先に解析Workerを配備する。取得Workerは
   独立したDurable Objectに保存し、Cronのみ有効。公開ルート・workers.dev・プレビューURL
   なし。本番リソースを作らない一時検証には、このモードではなく別名の検証環境を使う。
3. `publish`: Cronと取得設定を維持し、`navmate.yuto24.com/api/notam/airports/*` だけを
   取得Workerに割り当てる。FIRのパスは変更しない。ブラウザの表示フラグが無効でも
   この操作単体でAPIを公開するため、公開条件を確認し、意図したときにだけ実行する。
4. `disable`: 取得Workerの取得・Cron・このWorker専用ルートを無効化する。Cloudflare
   認証は必要、SWIM Secret・有効化フラグは不要。保存内容とバインド済みSecretsは削除
   しない。Wranglerが空のルート一覧を反映しないため、このWorkerが持つ完全一致ルートだけをCloudflare APIで削除し読み戻す。旧中継や別Workerのルートは削除しない。恒久停止時は別途Cloudflare側のSecretsも削除する。

公開前に、非公開モードでネイティブCronが成功し、サービスバインディング経由の読み取りで保存期間と有効期限が更新されることを確認する。初回は日本国内空港を対象にし、外国NOTAM等の第三者権利と承認範囲を確認できないデータは公開しない。自動のデータ別権利判定は実装していないため、対象を保証できなければ公開を止める。

Cron の反映は即時とは限らない。デプロイ後、CloudflareのCron実行記録と更新成否を
確認する。`publish` 後は、登録した空港の `/api/notam/airports/<ICAO>.json` が
HTTP 200かつ取得・有効期間が現在と整合することを確認する。本文を運用ログや
Slackには貼らない。期限切れや上限超過が正常な「該当なし」と混同されないことも確認する。
既存の広い `/api/notam/*` ルートが残る場合は、無効化後に意図しない旧配信に戻らないことを検証する。

## NavMateの画面に表示する

Worker の `publish` と静的Webの画面公開は別操作。
空港分の API が配信できた後、既存の production gate で `VITE_NOTAM_AIRPORTS=1`、
`VITE_NOTAM_FIR` は未設定（`0` は無効値）とする。これらは Settings → Secrets and variables → Actions → Variables のリポジトリ変数であり、既存の静的公開 Environment の変数に同名を設定しない。これはビルド時設定のため、Actionsの
Variableに入力するだけでは公開済みアプリの画面は変わらない。既存の
[公開設定切替](static_production.md#wsl-から繰り返すアプリ更新)に従い、
`STATIC_AUTOMATION_ENABLED=false` で定期更新を止めてidleを確認し、明示SHAを使った
`app_release.sh` の prepare / publish の両方で `--allow-notam-configuration-change`
を指定する。prepareの計画SHAを確認せずpublishしない。自動リリースを使って
この公開設定の変更を迂回しない。停止時は画面の表示を先に無効化できる。

Cloudflare公式: [Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/)、
[Workers Routes](https://developers.cloudflare.com/workers/configuration/routing/routes/)、
[secrets-file](https://developers.cloudflare.com/workers/configuration/secrets/)。
