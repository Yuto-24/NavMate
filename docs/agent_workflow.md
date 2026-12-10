# エージェントの作業手順とモデル設定

実装担当を一方に固定せず、そのタスクで選択したモデルが調査・実装・テストを担当します。
共通の作業・完了条件は [AGENTS.md](../AGENTS.md) を正本とします。

## 独立レビュー

モデルと reasoning effort はユーザーが選択した値を引き継ぎます。
タスクの難易度だけで別モデルへ切り替えたり、調査・実装・テストを別エージェントへ
委任したりしません。ユーザーが委任を求めた場合は、その範囲に従います。
UI 文言は [共通手順](ui_copy_review.md) に従い、Gemini（Antigravity）による利用者視点の提案を踏まえて
最終文言を決定し、最終実装との整合を確認します（旧 `agy` CLI による機械証跡の採取・CI 照合は廃止済みです）。
提案を確認できない場合は、PR と完了報告に理由と対象を明示します。

[AGENTS.md の例外](../AGENTS.md#coordination-and-review)に当たる場合は、別モデルに依頼しません。
それ以外は、実装に参加していない別モデルを選び、読み取り専用のコンテキストで次を渡します。

- ユーザーの要求、受入条件、関係する Issue / PR と設計判断
- 対象 checkout、base / HEAD または未コミット差分、変更対象ファイル
- 実行した検証と結果、未検証事項

レビュー担当は差分と関連実装を直接確認し、根拠と位置を付けて指摘します。
受入条件の不足だけでなく、目的達成に不要な複雑化や変更範囲の逸脱も確認し、
AGENTS.md の範囲制約に従って必須修正と任意改善を区別します。
修正は実装担当が行い、影響する検証と指摘の再確認を行います。
PR には独立レビューの結果を記録します。要件を満たすレビュー担当を確保できない場合は未完了と報告します。

Codex の `review_model` は `/review` 用の固定上書きで、未設定時はセッションと同じ
モデルが使われます。したがって、単に `/review` を呼ぶだけではこのプロジェクトの
異なるモデルによるレビュー条件を満たしません。利用中のツールで相手モデルを明示し、
実際に選択されたモデルを確認します。自動的に反対側へ切り替わる設定とは扱いません。

## 人間向け文書の作成と確認

利用者向けの README・仕様・操作案内では、最終差分をコード・関連仕様と照合します。
情報の抜け漏れ、挙動との不一致、未確認の断定がないか確認します。
文書だけの変更なら作業担当が確認します。それ以外では、必要に応じて草稿の作成や照合に文章支援を使えます。

## PR前の試用と承認

1. 画面または製品の挙動が変わる場合は、変更を実際に試せる隔離環境を用意します。アクセス先、試す手順、対象の差分をユーザーに伝えます。本番の設定・データは変更しません。
2. その変更への明示承認を受けてから PR を作成します。承認後に確認対象の挙動を変えた場合は、更新した環境を案内し、再承認を受けます。
3. PR の作成を確認したら、今回の試用専用の環境・一時ファイルを削除します。共有環境、既存データ、ユーザーの未保存変更、PR に必要な証跡は残します。Docker の整理は [作業終了時の整理](development_worktrees.md#作業終了時の整理) に従います。

## 設定の置き場所

| ファイル・設定 | 役割 |
| --- | --- |
| `AGENTS.md` | 作業担当とレビュー担当が守るプロジェクト固有の制約と完了条件 |
| `.codex/config.toml` | 必要な場合だけ追加するプロジェクト設定。用途別選択を保つため、共通の `model` / `review_model` は固定しない |
| `~/.codex/config.toml` | 個人の既定モデル・reasoning effort・権限など。ほかのプロジェクトにも影響するため、プロジェクトの指示更新に伴って変更しない |
| `.codex/environments/environment.toml` | アプリが管理するローカル環境の setup / cleanup。モデル選択とは別の設定 |

Codex のプロジェクト設定は trusted project で読み込まれます。CLI では明示的な
引数・`--config`、プロジェクト設定、選択した profile、ユーザー設定の順に優先されます。
ローカルの設定ファイルに書かれた既定値だけから、実行中のチャットのモデルや権限を
断定しないでください。アプリ・実行環境が示す現在の選択と適用された制約を確認します。

自動生成された環境ファイルは手編集せず、アプリの環境設定で管理します。
Linux の setup / cleanup と隔離 runtime の手順は
[development_worktrees.md](development_worktrees.md) を参照してください。

Codex の設定仕様は変更されるため、設定を変更するときは
[公式の設定ガイド](https://learn.chatgpt.com/docs/config-file/config-basic) と
[設定リファレンス](https://learn.chatgpt.com/docs/config-file/config-reference) で確認します。

## 参照先と確認範囲

調査は変更に関係する資料・既知の不具合・類似実装から始めます。全体の正本一覧は [ドキュメント全体目次](README.md) を参照してください。
毎回すべての資料やプロジェクト全体を読み直す必要はありません。
検証は変更した契約を確かめる範囲で選び、必須チェックを終えた後の追加・再実行は、
修正・失敗・未解決の懸念がある場合に行います。

- 文章規範・ドキュメント統制: [writing-style.md](writing-style.md)
- 再利用可能な知見: [knowledge/INDEX.md](knowledge/INDEX.md)
- テストの境界と実データ受入: [testing.md](testing.md)
- レイアウトと画面順序: [web-design/README.md](web-design/README.md)
- Static Web の本番公開と受入: [static_production.md](static_production.md)
- ローカル / Legacy runtime: [development_worktrees.md](development_worktrees.md)

ローカル検証、hosted CI、実機受入、本番公開の結果は、それぞれの証拠に基づいて報告します。
通常の機能追加・修正・文書変更は PR の `Release: not-required` と理由を記し、
VERSION / CHANGELOG を更新しません。次回リリース向けのメモは PR 本文に記録し、
明示的なリリース準備 PR でまとめて確定します。ブラウザ検証の適用条件と Compose・PR の完了条件は
AGENTS.md に従います。

## 調査・検証・待機の進め方

作業の規模に合わせて、次の判断に必要な証拠から取得します。
適用される必須チェック、独立レビュー、承認条件は省略せず、
同じ情報の再取得と、修正途中で無効になる検証を減らします。

### 調査する情報を段階的に広げる

- まず要求・受入条件、変更ファイル一覧、CI の失敗、未解決のレビュー指摘を確認し、残る条件を整理します。
  PR 全差分や過去のコメント全文を最初から取得せず、必要なファイル差分・指摘本文・関連実装へ絞って広げます。
- ツールの出力は、取得対象・フィールド・行範囲を絞ります。大きな応答しか得られない場合は、
  判断に必要な部分を抽出してから作業コンテキストへ渡します。全文や生ログは必要な調査時だけ参照します。
  既に確認した証拠は対象コミットや実行番号とともに短く保持し、変更がなければ読み直しません。

### 修正中の確認と確定した差分の検証を分ける

- 関連する修正をまとめ、修正中は影響するテスト・型検査などで問題を切り分けます。
  既知の修正を反映し、対象ファイルへの編集を終えてから、独立レビューと必要な全体検証へ進みます。
- 長時間の全体検証と、その検証が読むファイルの編集を並行しません。実行対象のコミットまたは差分を記録します。
  途中の修正やレビュー指摘で対象が変わった場合は、進行中の結果が使えるか判断し、
  影響する検証を再実行します。最終コミットでの実行が必須のゲートは、その条件を満たします。
  全体検証を繰り返す理由がなければ、同じ検証を再実行しません。

### PR提出前のローカル検証

- AGENTS.md の文書のみ・リリース準備のみの例外に当たる場合、追加のローカルテストは行いません。
  作業担当が差分の範囲と記載内容を確認し、既存の Hosted CI や公開条件はそのまま適用します。
- 例外に当たらない場合、PRの作成・更新前に、実際の差分と影響を確認し、現行の `.github/workflows/test.yml` と
  [テスト手順](testing.md)を参照して該当するローカル検証を選び、失敗が残っていないことを確認します。
  Hosted CIの保守的な変更分類だけを理由に、影響のないローカルsuiteを選択しません。
  製品コードや依存関係などPythonに影響する差分があれば、その影響に応じて選択します。
  Hosted CIの分類・必須チェックは変更せず、ローカルとHostedの結果を区別します。
  修正途中の対象テスト成功を、選択したローカル全体検証の代わりにしません。
- Python suiteが対象なら、サポートするDockerのtest stageでpytest全体を実行します。
  CIと同じworkflowファイルのmount、依存関係、生成物を揃え、
  `scripts/run_ci_checks.sh` のrelease検査・ruff・mypy・pytest・データ/schema検査・package buildを
  完了させます。引数なしの`run_ci_checks.sh`は共通検査とpytestをすべて実行します。
  CIではshard 1が共通検査を担当し、shard 2だけ`pytest`引数で共通検査を省略します。
  `CI_PYTEST_SHARD`を未指定にすれば全件、指定する場合は全shardと集約を確認します。
  選択したファイルだけ、片方のshardだけの成功で「pytest成功」と報告しません。
- 変更に必要なtypecheck・build等と、AGENTS.mdで必須とする検証も完了させます。
  Python suiteが非対象なら、適用される検証だけを行い、その範囲を記録します。
  ブラウザ・runtime検証の適用条件はAGENTS.mdに従います。
- 失敗は原因を調べて修正・再検証し、提出対象の差分に対応するコマンド・結果・skip・実行不能を
  PRへ記録します。未解決の失敗や実行不能がある場合は、未検証の提出をユーザーが明示的に求めた
  場合を除きPRの作成・更新を止め、理由と残件を報告します。検証対象外の問題を無断で直しません。
- 一度全体検証が通った後の修正は、影響する検証を再実行します。新たな失敗・依存変更・収集漏れ・
  CIとの差がなければ、同じ全体検証を機械的に繰り返しません。
  ローカル成功とhosted CI成功は別々に報告し、push後の継続監視は開始しません。

### CI・外部レビューは監視せず、未完了を報告して終了する

- 継続監視を明示的に依頼されていない限り、CI・外部レビューの完了待ち、定期取得、
  監視目的の sleep / watch / wait は行いません。別エージェントへの監視委任もしません。
- 適用されるローカル検証と独立レビューを終えて push・PR 作成／更新を行ったら、未完了・未確認の
  検証を明記してターンを終了します。修正、新コミット、PR 本文の更新、定期的な進捗報告を
  理由に監視を開始・再開しません。この停止条件は通常の完了手順より優先します。
- 「結果を確認して」という依頼では、その時点の状態を一度だけ取得します。取得した失敗ログや
  レビュー指摘の詳細調査・依頼された修正は進められますが、新しい結果の完了待ちは含みません。
- 継続監視を明示的に依頼された場合だけ、依頼された範囲・終了条件に沿って待機します。
  その場合も状態の変化がないログの再読や重複依頼は避けます。
- 未確認を成功として扱わず、マージや公開の必須ゲートは未解決のまま残します。
  CodeRabbit は PR 作成時に自動で入ったレビューだけを扱います。届かなくても待機・再依頼はしません。

所要時間だけからトークン消費を推定しません。消費の内訳を説明するときは、
取得した情報や繰り返した処理など確認できる事実を示し、計測していない数値や削減率を断定しません。

## 差分の範囲と検証

- Make the smallest coherent change that satisfies the task's Goal, Acceptance Criteria, and required correctness, security, and compatibility constraints. Prefer fixing a verified root cause over a superficial workaround; allow only the structural changes necessary to do so.
- Treat task requirements and Non-goals as the scope boundary. Include supporting changes only when necessary for the requested behavior or its safety, compatibility, or regression prevention. Do not fix unrelated discovered problems without authorization, even when serious; report them and hold merge if the risk or required gates warrant it.
- Prefer existing implementations, standard APIs, libraries, and established repository patterns. Do not add abstractions, dependencies, configuration, compatibility layers, or future extensibility without a concrete need in the current task.
- Do not bundle incidental refactoring, cleanup, optimization, or unrelated tests and documentation. Report worthwhile out-of-scope findings separately; propose follow-up work only when justified.
- Choose focused verification during implementation. Before opening or updating a PR, complete the applicable local CI checks and confirm no failures remain. When the Python suite is selected for local validation, run the complete pytest suite and shared checks in the supported Docker test environment, not only targeted tests. The default `scripts/run_ci_checks.sh` runs both; CI assigns shared checks to shard 1 and requires both shards. Follow [the pre-PR local validation procedure](docs/agent_workflow.md#pr提出前のローカル検証). Preserve mandatory CI, independent review, and safety checks; do not rerun passed checks without a specific reason.
- Retrieve evidence incrementally, batch related fixes before expensive validation, and avoid repeatedly inspecting unchanged CI/review state. Follow [the investigation, validation, and waiting procedure](docs/agent_workflow.md#調査検証待機の進め方); efficiency does not waive required gates.
- Do not wait for or continuously monitor CI or external reviews unless the user explicitly requests monitoring. After push/PR updates, report pending checks and end the turn; fixes and new commits do not authorize restarting monitoring. A request to check results permits one snapshot only. This stop rule takes precedence over the default completion workflow; see the linked procedure for details.
- Before completion, audit the diff for scope expansion and unnecessary complexity. Remove or separate changes not justified by the task.

## PRレビューと補完依頼

修正コミット・検証条件・結果・未確認事項を元のレビュー指摘へ返信する。回帰試験は修正前に失敗し、修正後に成功することを確認する。テストが成功しても、レビュー担当による指摘解決・PR承認・必須CIとは別に扱う。

### 指摘の評価と範囲

- Apply the same scope boundary to CodeRabbit, independent reviews, and other external findings. Treat findings as evidence to assess, not authorization to expand the PR; a severity label alone does not establish that a change belongs in scope.
- Fix technically valid findings required for the requested behavior, correctness, security, compatibility, or regression prevention, including necessary root-cause fixes. Do not implement optional refactoring, architectural improvements, optimizations, speculative safeguards, or unrelated pre-existing fixes solely because a reviewer suggests them.
- Explain deferred or rejected findings with reasons and evidence in the original review thread. Report serious out-of-scope problems without modifying unrelated code, and pause merge if an unresolved risk or required review/check prevents it. Do not dismiss or resolve blocking findings merely to bypass a merge gate.
- Independent review must also identify unnecessary changes and scope expansion, not just missing fixes. Apply the same necessity test to the independent reviewer's suggestions.

### CodeRabbitの初回レビューと補完

- Use the automatic CodeRabbit review that GitHub starts when a non-draft PR is opened. Do not request a review before opening the PR or duplicate a request that CodeRabbit has accepted, is processing, or has completed.
- If the initial automatic review did not arrive, submit one manual request in the PR conversation (`@coderabbitai review`) when free review capacity is confirmed. If the free limit was reached, re-check after it resets and request the initial review only if it is still missing and the PR is still open. Do not re-review completed reviews, request review on closed PRs, or incur charges. Do not monitor unless the user has asked for it.
- An absent CodeRabbit review is not itself a merge blocker. Address relevant findings that arrive and preserve all actual GitHub protection rules.
- Assess any automatically submitted findings against the current diff and scope. Record necessary fixes and verification in the PR or original threads. An older review does not cover newer changes without checking the intervening diff.
- Assess substantive review completion separately from GitHub merge eligibility. Check the current `reviewDecision`, unresolved threads, required checks, and actual protection rules; report any concrete unresolved gate. Do not dismiss reviews, weaken protection, or mark unreviewed work as approved to bypass a gate.
- Preserve independent review where applicable and all actual repository gates. Required latest-commit approval, required checks, unresolved conversations, and effective change requests still apply to release-preparation PRs. Merge and deployment require their existing authorization.
