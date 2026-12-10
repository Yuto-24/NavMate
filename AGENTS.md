# NavMate agent guide

## Coordination and review

- The selected model performs the task directly. Preserve the user's model and reasoning-effort selection; do not delegate unless the user explicitly requests it.
- Except for the scopes below, use a different model that did not participate in implementation for independent review in a separate, read-only context. If no eligible reviewer is available, report the review as blocked. Self-review and a separate session with the same model do not qualify. See [the review handoff](docs/agent_workflow.md#独立レビュー).
- Do not run additional local tests or request an independent review by another model for documentation-only edits or release preparation limited to `VERSION`, `CHANGELOG.md`, and associated documentation. The task owner still checks the final diff, prose against its sources, and release notes against the merged changes. Changes to product code, runtime inputs, dependencies, CI, or publication tooling do not qualify. Keep required GitHub checks, CodeRabbit's separate policy, release and deployment gates, and any validation the user explicitly requests.
- Before substantive work, inspect the repository documentation, Issues/PRs, prior decisions, and analogous code relevant to the task. Keep the inspection proportional to the change. Reuse prior knowledge only after checking it against the current code, specification, and dependencies.
- Before implementing a change that needs new or updated tests, read the relevant sections of [the testing guide](docs/testing.md), including the feature’s test responsibilities and known failures. Use those findings to select the smallest test that detects the regression.
- Keep reusable, non-obvious findings in the appropriate external documentation. Do not turn AGENTS.md into a work log or duplicate detailed evidence.
- For human-facing documentation, follow [the documentation workflow](docs/agent_workflow.md#人間向け文書の作成と確認). Preserve user intent and verify the final text against its sources.
- For user-facing UI copy, follow [the UI copy workflow](docs/ui_copy_review.md). The implementer is responsible for the final text and its consistency with the actual behavior.


## Basic product specification approval

- Obtain Yuto's explicit approval before implementing any new or changed basic product specification. This covers what users or operators can do, what the product covers, defaults and limits, calculation and decision rules, data retention and sync, and behavior when data is missing, stale, or unavailable. It also covers decisions that affect safety, cost, or compatibility. It is not limited to external APIs or numeric settings.
- For each unresolved decision, present the viable options, your recommendation, its rationale, and the impact on users or operations. Record the approved behavior and a reference to the decision in the relevant Issue or canonical specification. Do not infer approval from silence, an instruction to implement, preview approval, a request to open or merge a PR, or release authorization. Approval for a test covers only its agreed scope and does not transfer to production.
- Until a decision is approved, do not choose a default, hard-code an assumption, or enable or ship the affected behavior. Continue work that does not depend on the decision. Implement an already agreed specification and make internal choices that preserve it without asking for separate approval for each implementation detail.

## Scope and simplicity

- Make the smallest coherent change that satisfies the task's Goal, Acceptance Criteria, and required correctness, security, and compatibility constraints. Prefer fixing a verified root cause over a superficial workaround; allow only the structural changes necessary to do so.
- Treat task requirements and Non-goals as the scope boundary. Include supporting changes only when necessary for the requested behavior or its safety, compatibility, or regression prevention. Do not fix unrelated discovered problems without authorization, even when serious; report them and hold merge if the risk or required gates warrant it.
- Prefer existing implementations, standard APIs, libraries, and established repository patterns. Do not add abstractions, dependencies, configuration, compatibility layers, or future extensibility without a concrete need in the current task.
- Do not bundle incidental refactoring, cleanup, optimization, or unrelated tests and documentation. Report worthwhile out-of-scope findings separately; propose follow-up work only when justified.
- Choose focused verification during implementation. Before opening or updating a PR, complete the applicable local CI checks and confirm no failures remain. When the Python suite is selected for local validation, run the complete pytest suite and shared checks in the supported Docker test environment, not only targeted tests. The default `scripts/run_ci_checks.sh` runs both; CI assigns shared checks to shard 1 and requires both shards. Follow [the pre-PR local validation procedure](docs/agent_workflow.md#pr提出前のローカル検証). Preserve mandatory CI, independent review, and safety checks; do not rerun passed checks without a specific reason.
- Retrieve evidence incrementally, batch related fixes before expensive validation, and avoid repeatedly inspecting unchanged CI/review state. Follow [the investigation, validation, and waiting procedure](docs/agent_workflow.md#調査検証待機の進め方); efficiency does not waive required gates.
- Do not wait for or continuously monitor CI or external reviews unless the user explicitly requests monitoring. After push/PR updates, report pending checks and end the turn; fixes and new commits do not authorize restarting monitoring. A request to check results permits one snapshot only. This stop rule takes precedence over the default completion workflow; see the linked procedure for details.
- Before completion, audit the diff for scope expansion and unnecessary complexity. Remove or separate changes not justified by the task.

## Product constraints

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
- Before opening a PR (including a draft) that changes a screen or product behavior, provide an isolated environment in which the user can try the actual change, and obtain their explicit approval. Keep the preview available until the PR is opened. Do not treat automated tests, screenshots, or a general request to implement the change as approval. See [the preview procedure](docs/agent_workflow.md#pr前の試用と承認).
- For all repository edits, complete applicable checks and review, commit scoped changes, push the branch, and open or update the PR once any required user approval has been obtained. Update local Docker Compose only when necessary for validation and preserve its data volume. Report the PR and any pending gates. Merges and production publication still require explicit authorization.
- If GitHub Actions cannot run or complete because of GitHub-hosted billing, spending, or usage limits, treat the current workflow definitions as the source of truth and reproduce the applicable CI checks locally as closely as practical. Post to the PR which hosted checks were blocked, the GitHub-side blocking reason, the local commands or checks run, and their results. Do not report hosted CI as passed; state that it was blocked and locally reproduced. If any hosted-only check cannot be reproduced locally, identify it explicitly and leave that gate unresolved.
- Before an explicitly authorized merge, confirm CI, applicable reviews, any received CodeRabbit findings, unresolved threads, `reviewDecision`, `mergeable`, and `mergeStateStatus`. Report any unresolved or stale required gate rather than merging.

## Review findings and scope

- Apply the same scope boundary to CodeRabbit, independent reviews, and other external findings. Treat findings as evidence to assess, not authorization to expand the PR; a severity label alone does not establish that a change belongs in scope.
- Fix technically valid findings required for the requested behavior, correctness, security, compatibility, or regression prevention, including necessary root-cause fixes. Do not implement optional refactoring, architectural improvements, optimizations, speculative safeguards, or unrelated pre-existing fixes solely because a reviewer suggests them.
- Explain deferred or rejected findings with reasons and evidence in the original review thread. Report serious out-of-scope problems without modifying unrelated code, and pause merge if an unresolved risk or required review/check prevents it. Do not dismiss or resolve blocking findings merely to bypass a merge gate.
- Independent review must also identify unnecessary changes and scope expansion, not just missing fixes. Apply the same necessity test to the independent reviewer's suggestions.

## CodeRabbit reviews

- Use the automatic CodeRabbit review that GitHub starts when a non-draft PR is opened. Do not request a review before opening the PR or duplicate a request that CodeRabbit has accepted, is processing, or has completed.
- If the initial automatic review did not arrive, submit one manual request in the PR conversation (`@coderabbitai review`) when free review capacity is confirmed. If the free limit was reached, re-check after it resets and request the initial review only if it is still missing and the PR is still open. Do not re-review completed reviews, request review on closed PRs, or incur charges. Do not monitor unless the user has asked for it.
- An absent CodeRabbit review is not itself a merge blocker. Address relevant findings that arrive and preserve all actual GitHub protection rules.
- Assess any automatically submitted findings against the current diff and scope. Record necessary fixes and verification in the PR or original threads. An older review does not cover newer changes without checking the intervening diff.
- Assess substantive review completion separately from GitHub merge eligibility. Check the current `reviewDecision`, unresolved threads, required checks, and actual protection rules; report any concrete unresolved gate. Do not dismiss reviews, weaken protection, or mark unreviewed work as approved to bypass a gate.
- Preserve independent review where applicable and all actual repository gates. Required latest-commit approval, required checks, unresolved conversations, and effective change requests still apply to release-preparation PRs. Merge and deployment require their existing authorization.

When a repository's documentation and its existing code disagree, follow the conventions used in the existing code, and in your final reply point out each inconsistency you found between the documentation and the code

## Reusable knowledge

Before work, consult [the shared knowledge index](docs/knowledge/INDEX.md) and only the entries relevant to the task; follow [the knowledge workflow](docs/knowledge/README.md) to verify applicability and preserve non-obvious findings with evidence through incremental updates. Keep detailed lessons out of this file, reuse existing canonical documents, and do not create an entry when nothing reusable was learned.

## Reader-facing writing

Before creating or updating PR bodies, Issue bodies, comments, ROADMAPs, work reports, or final replies for this project, read and follow [the writing standard](docs/writing-style.md). This applies to GitHub and chat messages as well as repository files. Run its submission checklist before sending or publishing. Keep the standard canonical rather than duplicating its detailed rules here. Writing rules do not authorize changes, publication, or additional notifications.
