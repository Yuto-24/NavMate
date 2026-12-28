# NavMate agent guide

## Coordination and review

- The selected model performs the task directly. Preserve the user's model and reasoning-effort selection. Follow the Gemini authoring and independent review rules below. Other delegation requires an explicit user request.
- Except for the scopes below, use a different model that did not participate in implementation for independent review in a separate, read-only context. If no eligible reviewer is available, report the review as blocked. Self-review and a separate session with the same model do not qualify. See [the review handoff](docs/agent_workflow.md#独立レビュー).
- Do not run additional local tests or request an independent review by another model for documentation-only edits or release preparation limited to `VERSION`, `CHANGELOG.md`, and associated documentation. The task owner still checks the final diff, prose against its sources, and release notes against the merged changes. Changes to product code, runtime inputs, dependencies, CI, or publication tooling do not qualify. Keep required GitHub checks, CodeRabbit's separate policy, release and deployment gates, and any validation the user explicitly requests.
- Before substantive work, inspect the repository documentation, Issues/PRs, prior decisions, and analogous code relevant to the task. Keep the inspection proportional to the change. Reuse prior knowledge only after checking it against the current code, specification, and dependencies.
- Before implementing a change that needs new or updated tests, read the relevant sections of [the testing guide](docs/testing.md), including the feature’s test responsibilities and known failures. Use those findings to select the smallest test that detects the regression.
- Keep reusable, non-obvious findings in the appropriate external documentation. Do not turn AGENTS.md into a work log or duplicate detailed evidence.
- Have Gemini (`agy`) author user-facing UI design, copy, and all human-readable prose (including developer docs and PR bodies) from the start across file types, excluding code and machine data. Implementing agents write all code, never send secrets, PII, or production logs, and own review, feedback, revisions, and verification.
- NavMate に必要な未コミット差分を含め、Gemini（`agy`）に送ってよい。
- If Gemini is unavailable, pause affected parts and get user approval before any fallback. The documentation and release-preparation exemptions do not waive authoring. Record scope, checks, and exceptions in the PR. See [authoring workflow](docs/ui_copy_review.md) and [documentation checks](docs/agent_workflow.md#人間向け文書の作成と確認).

## Basic product specification approval

- Obtain Yuto's explicit approval before implementing any new or changed basic product specification. This covers what users or operators can do, what the product covers, defaults and limits, calculation and decision rules, data retention and sync, and behavior when data is missing, stale, or unavailable. It also covers decisions that affect safety, cost, or compatibility. It is not limited to external APIs or numeric settings.
- For each unresolved decision, present the viable options, your recommendation, its rationale, and the impact on users or operations. Record the approved behavior and a reference to the decision in the relevant Issue or canonical specification. Do not infer approval from silence, an instruction to implement, preview approval, a request to open or merge a PR, or release authorization. Approval for a test covers only its agreed scope and does not transfer to production.
- Until a decision is approved, do not choose a default, hard-code an assumption, or enable or ship the affected behavior. Continue work that does not depend on the decision. Implement an already agreed specification and make internal choices that preserve it without asking for separate approval for each implementation detail.

## Scope and review gates

- Limit changes to what the request and acceptance criteria require. Before starting, read [change scope and validation](docs/agent_workflow.md#差分の範囲と検証) and the applicable test procedures.
- For iterative UI-only changes, update the isolated preview after focused checks without awaiting Hosted CI or repeating full validation; final applicable checks and required GitHub CI remain mandatory before merge. See [UI iteration](docs/agent_workflow.md#uiの試用と反復修正).
- Do not monitor CI or reviews without an explicit request. See [investigation, validation, and waiting](docs/agent_workflow.md#調査検証待機の進め方).
- Implementers must not mark a review finding they are addressing as `Resolved` on their own. Resolve it only if the repository owner explicitly asks you to close that specific thread. [responding to review findings](docs/agent_workflow.md#prレビューと補完依頼)
- Require the initial CodeRabbit review. Follow the [review procedure](docs/agent_workflow.md#prレビューと補完依頼) for the initial automatic review, non-duplicative fallback, and merge requirements.

## Product constraints

- When designing or reviewing changes to persistence or Project JSON formats, apply [Project compatibility](docs/platform_capabilities.md#project-の互換性) and verify that data saved or exported by older versions loads cleanly in the newer version.

- For UI changes, follow `docs/web-design/components.md` by reusing shared components under `web/src/components/ui` first and extending them before introducing custom implementations. Document any exception (such as a dedicated popover or non-dismissible sync conflict) in the PR, update the dev-only `/ui-catalog.html` catalog as needed, and verify compliance in PR review without adding CI bans.

- Avoid unnecessary secondary labels and descriptions. Let the layout do the explaining.

- Route creation/re-edit and flight planning use one map and one operation pane. Above 700 px, keep the map on the left and the aligned operation pane on the right; only the operation contents scroll. At 700 px and below, pin the map below the header while the workspace contents scroll, and release it at NAV LOG. Keep readiness and calculation at the operation footer, with NAV LOG and its guidance below the workspace. Preserve calculation, persistence, and the NAV LOG table itself.
- A screen layout change alone does not require a separate browser check or screenshots. Keep applicable CI and explicit acceptance criteria.
- For release-management, version metadata, documentation, or CI changes without user-facing behavior or layout changes, skip browser automation, screenshots, and visual checks unless the user explicitly requests them. Outside the documentation and release-preparation exceptions above, use only applicable focused source, build, or health checks.
- Docker Compose is the supported local/Legacy runtime; the production delivery path is Static Web as described in `README.md` and `docs/static_production.md`. Local Compose health does not establish Static Web production acceptance. Preserve the `autonavlog-data` volume: routine updates and stops must not use `docker compose down -v`. Follow `README.md` and `docs/cloudflare_tunnel.md` for environment-specific startup and exposure rules.
- Ordinary feature/fix PRs use `Release: not-required` with a `Reason:` and keep root `VERSION` and `CHANGELOG.md` unchanged. Record pending release notes in the PR body under `## Pending release notes`, or explicitly state `None` when there are none. Only an explicit release-preparation PR uses `Release: required`, increments `VERSION`, and adds the finalized `CHANGELOG.md` section; do not rewrite published release notes. This applies to both `main` and `release/1.x`. `VERSION` is the sole NavMate version source; do not place it in web package manifests or README. For release-preparation PRs limited to metadata and its supporting evidence, required PR CI checks the release contract, the single version source, the web build (including type checking), and the wheel version. The Python test matching the runtime version to installed package metadata runs in the full pytest suite on the release-branch push after merge, not in that PR's CI. Do not duplicate these checks locally by default. See [CI test scope](docs/testing.md) for details. Do not change the separately managed `src/autonavlog/version.py` or `jma-msm-wind` version.

## Codex worktrees

- In Codex worktrees, run `scripts/codex/setup_worktree.sh` before Docker Compose work. The generated environment isolates the Compose project, image, host port, and named volume; do not target or reuse the primary `autonavlog` runtime from a worktree.
- Do not assume port 8123 in a Codex worktree. Read `AUTONAVLOG_HOST_PORT` from the generated `.env` or use the URL printed by the setup script.
- The only exception to the volume-preservation rule is `scripts/codex/cleanup_worktree.sh`, and only for generated projects whose `COMPOSE_PROJECT_NAME` matches `autonavlog-wt-*`. Never run `docker compose down -v` manually against the primary NavMate runtime.
- When opening the PR, clean up its task-owned preview and temporary files as described under [Preview and approval](docs/agent_workflow.md#pr前の試用と承認). At task completion, account for other task-owned worktrees and Docker resources using [the completion cleanup procedure](docs/development_worktrees.md#作業終了時の整理). Do not assume the Codex disposal hook ran successfully or use global Docker prune.

## Change and delivery safety

- Preserve unrelated user changes; stage and modify only the requested paths. Do not use destructive commands such as `git reset --hard`, `git checkout --`, broad recursive deletion, or volume deletion unless the user explicitly authorizes the exact target.
- Before creating a temporary development backup, record its purpose, exact scope, and disposal condition in the private operation record. At completion, remove only task-owned temporary backups whose restoration need has ended; document why and until when others remain. Protect production backups, live data, and unfinished work. See [development backup retention](docs/development_worktrees.md#開発用バックアップの保持条件); age or size alone is not a deletion decision.
- Before opening a PR (including a draft), apply [the preview and approval procedure](docs/agent_workflow.md#pr前の試用と承認). When the user can verify the difference through ordinary product use, provide an isolated preview and obtain explicit approval before opening the PR.
- For all repository edits, complete applicable checks and review, commit scoped changes, push the branch, and open or update the PR once any required user approval has been obtained. Update local Docker Compose only when necessary for validation and preserve its data volume. Report the PR and any pending gates. Merges and production publication still require explicit authorization.
- If GitHub Actions cannot run or complete because of GitHub-hosted billing, spending, or usage limits, treat the current workflow definitions as the source of truth and reproduce the applicable CI checks locally as closely as practical. Post to the PR which hosted checks were blocked, the GitHub-side blocking reason, the local commands or checks run, and their results. Do not report hosted CI as passed; state that it was blocked and locally reproduced. If any hosted-only check cannot be reproduced locally, identify it explicitly and leave that gate unresolved.
- Before an explicitly authorized merge, confirm CI, applicable reviews, any received CodeRabbit findings, unresolved threads, `reviewDecision`, `mergeable`, and `mergeStateStatus`. Report any unresolved or stale required gate rather than merging.

## Reusable knowledge

Before work, consult [the shared knowledge index](docs/knowledge/INDEX.md) and only the entries relevant to the task; follow [the knowledge workflow](docs/knowledge/README.md) to verify applicability and preserve non-obvious findings with evidence through incremental updates. Keep detailed lessons out of this file, reuse existing canonical documents, and do not create an entry when nothing reusable was learned.

## Reader-facing writing

Before creating or updating PR bodies, Issue bodies, comments, ROADMAPs, work reports, or final replies for this project, read and follow [the writing standard](docs/writing-style.md). This applies to GitHub and chat messages as well as repository files. Run its submission checklist before sending or publishing. Keep the standard canonical rather than duplicating its detailed rules here. Writing rules do not authorize changes, publication, or additional notifications.

When a repository's documentation and its existing code disagree, follow the conventions used in the existing code, and in your final reply point out each inconsistency you found between the documentation and the code
