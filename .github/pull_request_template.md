<!-- Before writing, read docs/writing-style.md and complete its submission checklist.
     Lead with the reader's decision, not a chronological work log.
     Preserve the Release contract and Pending release notes requirements below. -->

## 目的

<!-- 解決する問題と、変更による効果を短く記入してください。 -->

## 変更内容

<!-- 意味のある変更を箇条書きにしてください。 -->

<!-- UI変更時は web/src/components/ui の共通部品を再利用・拡張し、変更があれば開発用 /ui-catalog.html を更新してください。専用ポップオーバーや閉じられない同期競合など例外を使う場合は、理由を記載してください。 -->

## 検証結果

<!-- 確認対象と結果を記入してください。未実施・実行不能は成功と区別します。
     詳細ログは直接リンクや補足へ分けてください。
     必須 E2E の追加・必須化時は「下位テストがすべて通っても、このブラウザ操作で初めて見つかる故障は何か」
     への回答を docs/testing.md の担当表に追記し、該当行へのリンクを記載してください。 -->

## 残る懸念

<!-- 判断が必要な点・制約・残作業。なければこの節は削除できます。 -->

## 作成と確認

<!-- Gemini（agy）で作成した UI 設計・表示文言・文章の対象範囲、整合確認の結果、例外や未確認事項の理由を簡潔に記載してください（docs/ui_copy_review.md 参照）。 -->

## Release contract

Release: not-required
Reason: Ordinary development PR; release metadata is finalized separately.

<!-- Explicit release-preparation PRs only: use Release: required, remove Reason,
     increment VERSION and add the finalized CHANGELOG.md section.
     Ordinary feature/fix PRs leave VERSION and CHANGELOG.md unchanged. -->

## Pending release notes

<!-- Required: summarize user-visible changes for the later release-preparation PR,
     or explicitly write None when there are no pending release notes. -->
