# Local版のDocker起動と自動更新

ルートの [compose.yaml](../compose.yaml) は、Static Web 版をローカルで配信するための構成です。計算とデータ保存はブラウザで行い、main と MSM はコンテナが自動更新します。本番環境の [Cloudflare Pages](static_production.md) や、データ救済用の [Legacy FastAPI 版](../compose.legacy.yaml) とは別環境です。

## 構成を選ぶ

どの機能を使うかは、PC ごとに `.env` の 2 項目で決めます。初めて作成する場合は [.env.example](../.env.example) を `.env` にコピーしてください。既存の `.env` がある場合は上書きせず、必要な項目だけ編集します。

| 構成 | `LOCAL_SHARED_ENV` | `COMPOSE_PROFILES` | 追加で用意するファイル |
| --- | --- | --- | --- |
| 端末内保存のみ（既定） | 空欄 | 空欄 | なし |
| Project 共有 | `.env.dev-shared` | 空欄 | `.env.dev-shared` |
| NOTAM のみ | 空欄 | `notam` | `~/.config/navmate/notam.env` |
| 両方 | `.env.dev-shared` | `notam` | 上記の両方 |

- すべての構成で、後述の `.env.local-static` が必要です。未指定の機能は無効になります。
- NOTAM を使う場合は[公開する対象](#notam取得を有効にする任意)も設定してください。
- `COMPOSE_PROFILES` は空欄または `notam` にします。コマンドの `--profile` 指定だけでは Web と updater に設定が伝わりません。

### 旧構成からの移行と切替

旧来の追加ファイルを使っていた PC では、**最初の起動前に** `.env` を次の対応で更新し、旧ファイルを指定していた `COMPOSE_FILE` は解除してください。

| 旧追加ファイル | `.env` の設定 |
| --- | --- |
| `compose.local-shared.yaml` | `LOCAL_SHARED_ENV=.env.dev-shared` |
| `compose.local-notam.yaml` | `COMPOSE_PROFILES=notam` |

移行後も、既存のプロジェクト名（既定は `autonavlog-local`）、ポート、URL、各設定ファイルは変更せずそのまま維持してください。共有を外すと表示される Project 一覧が切り替わるため、詳細は[保存と端末の切替](#保存と端末の切替)を確認してください。

NOTAM を無効にする場合は、次の順序で操作します。

1. **`.env` を変更する前に** `docker compose down` で全体を停止します。
2. `.env` の該当行を `COMPOSE_PROFILES=` に書き換えます。
3. 次の起動手順を実行します。

先に設定だけを消して `up` すると、以前の取得サービスが稼働したまま残ります。その場合は `docker compose --profile notam stop notam` で停止してください。

通常の停止も `docker compose down` で行います。保存用の volume が消えるため、`-v` は付けないでください。

## 初回準備

ホスト側には Docker Engine と Compose v2.24.0 以降を用意すればよく、Node や Python のインストールは不要です。続いて、Git 管理外の `.env.local-static` を作成し、気象取得に使う公開 Web 設定を記載します。

```dotenv
VITE_TAF_PROXY_URL=https://autonavlog-taf.utomatsu.workers.dev/taf
```

`.env.local-static` には管理 token、service account、Git 認証情報を記載しないでください。また、TAF を取得するには、アクセス元のオリジンを許可する必要があります。

共有を無効にした場合は Firebase 認証・Firestore 同期・Legacy アカウント移行に接続せず、既存の環境変数や `.env` にアカウント設定が残っていてもローカル配布物から除外されます。開発用の共有機能を使うときだけ上記の設定で有効化してください。本番 Pages は従来の Firebase 設定を使用する前提のため、ローカル配布物は本番用の検査で拒否されます。

```bash
docker compose config --quiet
docker compose up -d --build --wait
```

設定ファイルの不足は `config --quiet` で確認でき、必須項目の空欄などは各サービスの起動時に検出されます。起動に失敗した場合は、`docker compose ps -a` と `docker compose logs --tail 50` で状態とログを確認してください。なお、`config` をオプションなしで実行すると認証情報が表示されるため、出力は共有しないでください。

初回は実MSM取得とブラウザ検証を行うため時間がかかります。完了前のWebは503を返します。
初回準備にwaitの上限がある環境では `--wait-timeout 3600` を追加します。
以降の再起動では最後の配布物を読み込み、裏側で更新を再開します。

Web配信だけがWSL host networkの8123番を使用し、Windowsから `http://localhost:8123/`、
既存Tunnel経由では `https://dev-navlog.yuto24.com/` を開きます。
localhostとdevでは保存領域が別です。普段使うブラウザ・URLを維持し、サイトデータを消去しないでください。
Git同期と更新処理は通常のコンテナネットワークで動かし、検証用サーバーは更新コンテナ内のloopbackだけに置きます。

## 開発用FirestoreでProjectを共有する（任意）

開発環境は既存の **NavMate-dev（`navmate-6b281`）** を使い、本番の
`navmate-prod` と分離します。未ログイン時はブラウザがFirebaseの匿名認証を自動で行い、
共通の `devWorkspaces/shared/projects` を既存のFirestore同期処理で利用します。
ヘッダーの「アカウント」からGoogleでログインすると、同じ開発用DBの個人領域へ切り替わります。
ログアウトすると共通Projectへ戻ります。開発用のGoogleログイン・アカウント同期・削除を検証できます。
SQLite・専用保存API・管理者の認証情報は使いません。

**開発環境を利用できる人は、共通のProjectを編集・削除できます。**
匿名認証は利用者を限定するアクセス制限ではありません。個人のGoogleアカウントの保存領域とは
分けていますが、共有するデータだけを置いてください。

### Firebase側の準備

2026-11-08の読み取り確認では、開発用Webアプリと `(default)` Firestore DBが存在し、
匿名認証・Google認証・共有領域のRulesは設定済みでした。個人用の世代管理Rulesは未反映でした。
設定変更前に対象プロジェクトと稼働中Rulesを再確認してください。

1. `navmate-6b281` のAuthenticationで匿名認証とGoogle認証を有効にし、利用するdevホストを
   承認済みドメインに含めます。Google認証の詳細は[認証ガイド](authentication.md)を参照してください。
2. `firebase/firestore.dev.rules` を開発用DBに反映します。Google個人領域のRulesは本番と同じ
   アカウント世代・削除の契約を使い、匿名認証向けの共有領域を追加しています。
   以前の共有専用構成から更新する場合も、アカウント文書と世代別ProjectのRulesが必要です。
   反映前に稼働中Rulesとの差分を確認します。

   ```bash
   firebase deploy --config firebase.dev.json --only firestore:rules --project navmate-6b281
   ```

遠隔の認証設定とRulesの変更は、実装PRとは別に承認して実施します。本番の
`firebase/firestore.rules` と既存の本番用デプロイ手順は変更しません。
Rulesは匿名認証の発行先が `navmate-6b281` の場合だけ共有領域を許可します。

### Local Dockerの設定

`.env` に `LOCAL_SHARED_ENV=.env.dev-shared` を指定したうえで、Git 管理外の `.env.dev-shared` に NavMate-dev Web の公開設定を記載します。専用の変数名を使うため、本番用の設定を引き継ぐことはありません。

```dotenv
VITE_DEV_FIREBASE_API_KEY=development-web-api-key
VITE_DEV_FIREBASE_AUTH_DOMAIN=navmate-6b281.firebaseapp.com
VITE_DEV_FIREBASE_PROJECT_ID=navmate-6b281
VITE_DEV_FIREBASE_APP_ID=1:97279151816:web:b151fe8f89650850f75ffd
```

```bash
docker compose up -d --build --wait
```

updaterが開発用設定でアプリを作成します。ビルドと起動処理は本番Project IDの指定を拒否し、
Legacyアカウント移行にも接続しません。設定の切替時は同じmainのSHAでも再ビルドします。
新しい配布物への更新完了後、開いていたタブを再読み込みしてください。
`LOCAL_SHARED_ENV=` にすると端末内保存となり、本番 DB へ自動で接続することはありません。共有を無効にして再作成しても、開発用 Firestore と共有用のブラウザ保存領域は削除されず、共有側の変更が通常の未ログイン領域へ逆同期されることもありません。

### 保存と端末の切替

- 保存はまずブラウザ内に行い、開発用Firestoreへ同期します。同期済みのProjectと最後の計算結果を、
  別端末でも保存済み一覧から選んで開けます。新しいタブでの自動選択やリアルタイム共同編集は行いません。
- 通信断の間は未同期の変更を端末内に保持し、接続復帰後に再試行します。端末内の保存成功は
  同期完了を意味しません。競合時は既存の選択画面で採用する内容を選びます。
- 既存の未ログインProjectは、既存の同期機能と同じ手順で共有用の端末内保存領域へ取り込みます。
  元データは取込先の印を付けて保持され、未ログイン一覧からは非表示になります。
  Googleアカウント所有のProjectは取り込みません。同期の削除記録により、削除済みProjectを再取込で復活させません。
- Googleログイン時は共通Projectや未ログイン領域を個人領域へ自動取込しません。個人のProjectは
  同じGoogleアカウントでログインした端末間だけで同期されます。アカウント削除後も共通Projectは残ります。
- 個人用の端末内DB・編集セッション・地図表示・認証キャッシュは開発用に分離します。過去にこのURLを
  本番設定で使っていた場合のアカウントデータは取り込まず、そのデータを開発用の削除処理で消しません。
- 自動保存のLatestは端末ごとです。別端末で再開するProjectには名前を付けて保存してください。
  開いている編集内容を他端末の変更で自動置換しません。別端末の保存後は一覧から開き直します。

```bash
docker compose stop
```

`scripts/codex/setup_worktree.sh` が生成する `COMPOSE_FILE` は Legacy 版用です。開発用 worktree で Static 版を試す場合は、専用の `COMPOSE_PROJECT_NAME` と空きポートの `AUTONAVLOG_HOST_PORT` を設定し、`docker compose -f compose.yaml` を明示して実行してください。

自動テストは `firebase.dev.json` のAuth・Firestoreエミュレーターだけへ接続します。
検証用runtimeは終了時に停止し、実DBと主環境の保存データは操作しません。
自動更新時のStaticブラウザ検査も共有設定を引き継ぎますが、Firebase通信を遮断し、
共有用の端末内保存領域を検証します。実際の同期とRulesはエミュレーターで別に確認します。

## NOTAM取得を有効にする（任意）

`.env` に `COMPOSE_PROFILES=notam` を指定すると取得コンテナが起動します。有効化する場合は、あらかじめ次の 2 箇所を準備してください。

1. リポジトリ外の秘密設定 `${NOTAM_ENV_FILE:-${HOME}/.config/navmate/notam.env}`（権限 `0600`）に、SWIM 認証情報と内部中継トークンを用意する
2. `.env.local-static` に、対象ごとの公開フラグ（`1` のみ有効）を追記する

```dotenv
# ~/.config/navmate/notam.env（notam サービスのみが読み込む）
NOTAM_S2019_ENABLED=1
NOTAM_AIRPORT_FEED_ENABLED=1
NOTAM_FIR_FEED_ENABLED=1
NOTAM_S2019_DAILY_LIMIT=          # 承認済みの日次上限（1〜999999。未設定時は起動失敗）
NOTAM_S2019_ACCOUNT_ID=your-swim-account-id
NOTAM_S2019_PASSWORD=your-swim-password
NOTAM_ORIGIN_TOKEN=random-shared-bearer-token
```

```dotenv
# .env.local-static に追記
VITE_NOTAM_AIRPORTS=1
VITE_NOTAM_FIR=1
```

```bash
docker compose up -d --build --wait
```

空港と FIR のうち、対象を少なくとも 1 つ有効にします。公開側（`.env.local-static`）のフラグを `1` にする場合は、対応する取得側（`notam.env`）のフラグも必ず `1` に設定してください。

| 対象 | 公開側（`.env.local-static`） | 取得側（`notam.env`） |
| --- | --- | --- |
| 空港 | `VITE_NOTAM_AIRPORTS` | `NOTAM_AIRPORT_FEED_ENABLED` |
| FIR | `VITE_NOTAM_FIR` | `NOTAM_FIR_FEED_ENABLED` |

公開設定を記載した `.env.local-static` は、updater と notam の両方が読み込みます。

`notam.env` は `notam` コンテナだけに渡り、SWIM 認証情報は `web`・`updater`・配布物に入りません。`notam` はホストポートを公開せず、Compose プロジェクト専用のボリューム内 UNIX ドメインソケットと中継トークンで1インスタンス・1 workerとして起動し、`web` が同一オリジンの許可済み `GET /api/notam/*` だけを中継します。

NOTAM を無効にして Web を再作成すると、`/api/notam/*` の中継が止まります。画面上の表示は、次のアプリのビルドと検証が成功し、配信が切り替わったタイミングで消えます。[取得サービスの仕様と公開条件](../services/notam-s2019/README.md)もあわせて参照してください。

## 自動更新の動作

- `source` はgit-sync **v4.8.0**でmainを5分ごとに取得します。ホストのcheckoutには書き込みません。
- `updater` はcommitごとの専用領域で、バージョン・データ・schema・型・配布物・Staticブラウザ検査を実行します。
  新しいcommitが途中で到着した場合、その時点で古くなった候補は配信しません。
- 新アプリの昇格には、アプリと同じSHAのpush CIで必要なsuiteが実行・成功した証拠を要求します。
  未完了・失敗・cancel・取得不能なら現在の配布物を保持し、15分後に再確認します。
  PRの影響選択CIや、tooling側のSHAの成功で代用しません。
  型検査と配布物検査器の単体テストだけは、CIの実行記録と依存関係・toolchainが一致すれば省略します。
  記録の欠落・期限切れ・環境差があれば従来どおり実行します。
- アプリ配備時は、条件を満たす配信済みの MSM 予報を再利用します。
  [アプリ配備時のMSM予報](static_operations.md#アプリ配備時のmsm予報)に再利用と再生成の判断基準をまとめています。
- MSMは起動時と1時間ごとに確認し、新しい完全なRunがある場合に取得・生成します。
  配信中のアプリSHAからMSMを同梱して再ビルドします。mainの失敗時も、このMSM更新は独立して続きます。
  配信中SHAのCIを取得できない場合も、従来のローカル検査をすべて行って更新を続けます。
- 検査が成功した配布物だけを、ディレクトリのポインタ交換で切り替えます。
  Webコンテナの再作成やブラウザの強制再読み込みは行いません。
- 失敗は15分後に再試行し、1処理は45分で打ち切ります。失敗した候補で現在の配布物を置き換えません。
  現行と直前の配布物、7日以内のMSM Runを保持します。

MSMカタログの期限は生成から6時間です。更新が止まって失効するとFORECASTは停止しますが、
保存済みProject・Last CalculationとFTDは維持されます。再起動で期限を延長することはありません。
配布物のhash、Run、coverage、期限検査は本番と同じ既存処理を使い、省略しません。

mainの自動更新対象はアプリです。Compose、Python、Node、git-sync、更新処理自体の変更は、
ホスト側のcheckoutを更新して上記の `up --build` を再実行します。
イメージは固定tagを使い、勝手に新しい基盤へ追随しません。

CIのRun/job確認は公開GitHub APIを使用します。artifact取得まで利用する場合は、updater専用の
環境変数 `LOCAL_SOURCE_CI_TOKEN` に、このリポジトリの **Actions readのみ** の認証情報を渡します。
公開Web設定の `.env.local-static` やブラウザ向け設定には記載せず、別の非公開env fileをCompose overrideで
updaterだけへ追加してください。tokenは候補build・Web配信へ引き継ぎません。
tokenなしでもCIの確認と従来の検査は行い、artifact取得不能だけを理由に検査を省きません。
APIの制限でRun/jobを確認できない間は新アプリだけが待機します。

再利用対象・最新attemptの扱い・計測の読み方は
[source CI再利用の判断記録](app_publication_audit.md#source-ci再利用issue-460)を参照してください。

## MSM取得キャッシュの容量管理

既存環境へこの整理処理を導入する初回は、ホストのcheckoutを更新し、updater imageを再buildして
起動し直します。mainのGit同期だけでは、既に動いているupdater自体は更新されません。

updaterは `/state/cache/msm` の `raw`・`normalized`・`listings` にある通常ファイルを、
**合計20 GiB・更新時刻から7日**を既定値として整理します。期限を過ぎたものを消し、
まだ上限を超える場合は古いファイルから削除します。これは再取得できる取得元キャッシュです。
配信済みNPZと現行・直前の配布物、Project、Gitソース、backupをこの処理で削除しません。
配信するMSM Runの7日保持は、従来のfeed生成処理が別に管理します。

整理はupdater起動時と各更新処理の前後に行います。成功、失敗、新commitによる候補破棄、
新Runなしのいずれでも実行します。同じvolumeの `updater.lock` で更新全体を直列化し、
producerなどの子プロセスが終了してから削除します。libraryのlockファイルは保持し、
symlinkや特殊ファイルを追跡しません。稼働中に別の手動処理から同じcacheを読み書きしないでください。

上限は**更新間の整理後に残すMSMキャッシュの通常ファイル合計**です。処理中には一時的に
超えることがあり、volume全体やpip/npm cache、配布物、backupの容量上限ではありません。
削除・走査に失敗した場合は上限を満たせないことがあります。`msm_cache_cleanup_failed` に
原因を記録し、正常な公開結果を更新失敗に変更しません。次回の整理で再試行します。
詳細JSONの `msm_cache_collected` には削除件数・残存bytes・適用した上限を出力します。

変更が必要な場合は `.env.local-static` に正の整数で指定し、updaterを再作成します。
0・負数・数値以外を指定すると起動を拒否します。

```dotenv
LOCAL_MSM_CACHE_MAX_BYTES=21474836480
LOCAL_MSM_CACHE_MAX_AGE_DAYS=7
```

### 2026-11-17の容量調査から分かったこと

利用者の調査ではLocal Staticのstate約47 GBのうち、MSM rawが約33 GB、normalizedが約11 GBでした。
当時の `Updater.collect()` は配布物・source・logだけを整理し、取得cacheを対象にしていませんでした。
Legacyの20 GiB・7日の整理や、#257のWorktree prewarm抑止はLocal Static updaterには適用されません。
配信Runに7日の保持条件があっても、別保存先の取得cacheが同じ期間で消えるわけではありません。
今回の変更はこの経路に整理を追加します。上記の容量は1環境の観測であり、全環境の増加量ではありません。

## 状態・ログ・停止

```bash
docker compose ps
docker compose logs -f updater
docker compose stop
```

`web` のhealthcheckは `/release.json` の配信を確認します。`updater` はheartbeatとMSMの期限を確認します。
MSMが失効してもWebを停止させず、FTDと保存済み計算を利用できる状態を保ちます。
`/healthz` やLegacyの `/api/` は提供しません。

通常ログにはJSTの時刻と結果が表示されます。mainの「更新保留」はCIの成功を確認できず、
稼働中の版を保持した状態です。「更新失敗」は実行した処理の異常です。
気象の反映時にはMSM初期値と所要時間を表示し、キャッシュ整理は削除があったときと失敗時に表示します。

保留・失敗行の末尾の照合IDから、同じ更新の詳細JSONとコマンド出力を確認できます。
例として `[job:6cd71697]` の場合、次のIDを実際の表示に置き換えます。

```bash
docker compose exec -T updater sh -c 'cat /state/logs/job-6cd71697*.jsonl'
docker compose exec -T updater sh -c 'cat /state/logs/job-6cd71697*.log'
```

JSONは1行1イベントで、`at` はUTC、`id` はファイル名の完全なIDです。
`published` に配信SHA・Run・期限、`validation_phase` に個々の検証結果を記録します。
起動時の整理などジョブ外の `[event:…]` は同じディレクトリの `event-<照合ID>*.jsonl` で確認できます。
更新ジョブとジョブ外の記録はそれぞれ直近10件を更新コンテナ内に保持します。

main更新を一時停止する場合は `source` と `updater` を停止します。この間はMSMも更新されません。

```bash
docker compose stop source updater
```

更新用のsource・state・publishedボリュームは、Legacyの `autonavlog-data` と別です。
停止・更新で `down -v` を使わず、既存のLegacy volumeと移行バックアップも保持します。
旧環境の廃止・データ保護条件が満たされた後の個別整理は、
[廃止後のVolume整理](server_retirement.md#廃止後のvolume整理)で扱います。

## 既存8123番からの切替と復旧

現在のWebを起動したまま、まず `source updater` だけを起動します。
候補が `published` になった後で現在のWebを停止し、新しい `web` を起動します。
候補の初回生成中に現在の8123番を止める必要はありません。

切替後はdev URLの `/release.json`、MSM期限、普段のWindowsブラウザの保存済み一覧と計算結果を確認します。
通常モードへの切替ではIndexedDBの移行や再取込みは行いません。
共有モードを有効にする場合は、前述の未ログインProjectの取込が行われます。

復旧が必要なら更新サービスと新Webを停止し、保持してある旧Compose構成で旧Webを起動します。
ブラウザの保存領域は巻き戻しません。保存形式が変わった版から戻す場合は互換性を先に確認します。
旧配布物のMSMが失効している場合、旧Webの起動だけではFORECASTは復旧しません。

この構成はローカル用です。本番Pagesの公開・自動更新設定、DNS、本番Firebase Rulesは変更しません。
