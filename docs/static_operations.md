# Static build / feed / quota operations (#123)

本番オリジン `https://navmate.yuto24.com`（Cloudflare Pages / Direct Upload）の **定常 MSM 配信更新・監視・手動アプリ公開（`prepare` / `publish`）・クオータ検証境界** の運用正本です。

- **マニュアル公開・無料枠条件・ロールバック**: [Static production](static_production.md)
- **カスタムドメイン切替**: [custom_domain_cutover.md](custom_domain_cutover.md)
- **安定版 GitHub Release 自動公開**: [automatic_app_releases.md](automatic_app_releases.md)
- **MSM 補完起動 Worker（2026-11-18 復旧記録を含む）**: [msm_external_trigger.md](msm_external_trigger.md)
- **公開工程の監査・Pages 履歴通信上限・計測**: [app_publication_audit.md](app_publication_audit.md)

No Functions, R2, paid runner, paid plan, billing activation, or automatic paid fallback is required. `STATIC_ORIGIN` remains an operator-owned GitHub variable, not a tracked workflow default.

## Current policy (2026-10-23)

Provider usage and billing collection is deferred to follow-up
[#281](https://github.com/Yuto-24/AutoNavLog/issues/281). The operator assumes current
operation fits within free tiers; unattended quota acceptance is no longer a prerequisite
for #123, #146 or #116. This supersedes the quota prerequisite in the October 4 decision
and historical investigations below. Missing readings remain UNKNOWN, not measured zero
or proof of no billing. Periodic manual report renewal is not a replacement requirement.

Catalog freshness, approved publication identity, actual scheduled MSM renewals,
Auth/Sync/Local and rollback acceptance remain required. Production activation still
needs explicit authorization; changing this policy does not enable schedules or billing.

> **日付付き状況との区別**: 下の「Unattended collection investigation」「過去の検証根拠: v1.22.7」「2026-10-21 / 10-08」等は過去の監査・移行手順時の観測であり、現在の本番 `STATIC_AUTOMATION_ENABLED` / `STATIC_APPROVED_SHA` / 配信版を示すものではありません。また、`App` 公開経路の `Operator.verify()` が照合するのは `release.json` の inventory（ファイル名・バイト数・SHA-256 の一覧）と `catalog.json`、および配信本体を再取得して照合する `index.html`・`local/manifest.json`（と欠損 404・Pages identity）までであり、JS asset や `MSM` 公開経路が使う `--verify-payloads`（配信 NPZ 全件）の本体の再取得・照合は含みません（詳細は [app_publication_audit.md](app_publication_audit.md#canonical検証の実際の範囲) を参照）。

## Ownership and activation

- `publish-github-release.yml` continues to publish VERSION/CHANGELOG GitHub releases.
  It does not publish Pages and does not authorize production changes.
- `test.yml` retains Python Reference, differential Local browser, schema/data,
  authentication, sync and TAF tests. It also runs operational safety tests in pytest
  and production artifact tests in the web job.
- `static-production.yml` builds a clean **full approved application SHA**, produces
  real MSM data, checks version/hash/size/freshness, and runs production Browser E2E
  without FastAPI. A dispatch with `publish=false` only builds/tests. No remote preview.
- The hourly schedule is disabled unless `STATIC_AUTOMATION_ENABLED=true`.
  That variable is explicit authorization for recurring feed publication, not app upgrades.
  This MSM-only workflow rejects `source_sha` unless it equals `STATIC_APPROVED_SHA`.
  App upgrades use the separately approved #121 publication procedure.
- TAF deploy/rollback remains the independent [#145 manual contract](taf_proxy.md),
  with its existing CI tests/dry-run. Its ignored production configuration supplies
  the origin allowlist; never deploy the checked-in empty default allowlist as production.
  Pages never runs `wrangler deploy`.

**Setup and activation checklist (operator-configured after authorization; PR #211 delivered the workflow scaffolding only):**

1. GitHub `static-production` environment for all unattended forecast-only updates,
   restricted to `main` without required reviewers. Both preflight and build use it
   for schedules and every `publish=true` dispatch, including the external Worker
   and manual recovery. Build-only dispatches retain `static-validation`. This
   forecast-only policy was explicitly authorized on 2026-10-28; it does not authorize
   app upgrades, configuration changes or new schedule activation. Leave the existing
   `static-publication` environment and its protection unchanged; this workflow no
   longer selects it. App releases retain the separate reviewed-plan approval path.
2. Repository variables `STATIC_ORIGIN=https://navmate.yuto24.com`, `STATIC_APPROVED_SHA`
   (the full canonical production SHA), and the six public `VITE_*` settings documented
   in #121. Keep these in repository variables so build and monitor see the same values;
   do not shadow them with different environment values. No credentials in `VITE_*`.
3. `CLOUDFLARE_ACCOUNT_ID`; install environment secret `CLOUDFLARE_PAGES_TOKEN` in
   `static-production`, scoped only to Pages edit in
   the intended account. Keep #145 Worker credentials and configuration outside
   this workflow. Never expose the Pages token to the application build.
4. Enable catalog freshness monitoring with `STATIC_MONITOR_ENABLED=true` only after
   its activation is authorized. Leave `STATIC_QUOTA_MONITOR_ENABLED` unset/false
   while #281 is deferred. The independent quota job requires its own explicit `true`
   and later acceptance; catalog success does not establish healthy usage monitoring.
   Missing usage remains **UNKNOWN**. Do not periodically replace `STATIC_QUOTA_REPORT`.
   Failure-notification receipt was already accepted on 2026-10-03; reuse that evidence
   if the notification route is unchanged.
5. Run build-only dispatch, inspect checks, then an approved publication. Confirm real
   origin/cache/ETag/404 and browser behavior per #121. Only then enable recurring updates.
   Cloudflare automatic Git builds/preview deployments remain disabled; use Direct Upload.

The existing repository is public (checked 2026-09-24); use standard `ubuntu-latest`
GitHub-hosted runners, not larger runners. Recheck public visibility and the current
[Actions billing policy](https://docs.github.com/en/billing/concepts/product-billing/github-actions)
before activation/release. If visibility or eligibility changes, pause schedules and
use an existing machine with the same build commands; do not enable billing.

## Feed lifecycle and failure recovery

At minute 23 every hour, the workflow reads canonical `release.json` and rejects
any mismatch with `STATIC_APPROVED_SHA`. The workflow runs preflight and producer
code from its triggering `main` checkout (`tooling`), while the approved SHA pins
the application checkout and the served application identity. After merging a
tooling-only fix, confirm the next scheduled run checks out a `tooling` SHA
containing the fix and still uses the approved application SHA.

Scheduled runs read the canonical MSM catalog and fresh upstream listings before
restoring NPZ files, downloading GRIB,
decoding, building the candidate sandbox, or running Browser E2E. A complete newer
Run covering the producer's 25-hour admission window enables the existing publication path.
With no newer complete 25-hour Run, a valid catalog with at least two hours remaining
and the published latest Run still complete for the current 24-hour requirements in
**both** fresh upstream and retained catalog files produces `NO_NEW_RUN` and skips
heavy work and upload. The retained check uses the published Run's files and
does not require the new UTC day's discovery listing in an older catalog. A Run can
leave the 25-hour producer window solely because its forecast horizon has elapsed.
That is not evidence of missing upstream files.
A newer advertised but incomplete Run still blocks a healthy no-op.
The preflight never writes a catalog or renews forecast timestamps.

Failed reads, blank successful responses, malformed listings/catalogs, incomplete
newer Runs without a complete newer candidate, and missing/incomplete published
Run coverage over the current 24-hour window fail closed.
An upstream directory HTTP 404 or a recognized empty RISH index for the requested
path is known absence. Other failed reads cannot become absence. With no new Run,
expired catalogs or catalogs with less than two hours remaining fail.
An expired catalog with a complete newer Run may recover through all existing gates;
the summary explicitly records its expiry. Preflight retains dependency installation
and source checks, so a healthy no-op still incurs runner startup work.

Check the Actions **Summary** for the failing step and the last observed generation
time, expiry and freshness of the **published** catalog (UTC). These times do not
describe the candidate. During validation, `HTTP 未確認` means no HTTP status was
observed for the missing or invalid listing. For example, crossing midnight UTC
can add a required date after generation. Validation uses the saved listings
without fetching the new directory. Only an observed HTTP response establishes a 404.

Manual dispatch, including `publish=false`, uses the same preflight gate. Without a
newer complete Run, a healthy no-op skips build/test and upload for either trigger.
All runs retain the shared `static-production` concurrency group with cancellation
disabled. Queued scheduled runs reread canonical metadata after acquiring the group;
the later restore/refresh check also rejects a Run already published after preflight.
Merging this cadence change affects an already-enabled schedule immediately; it does
not change the authorization variable or create a separate scheduler.

For a newer Run, the workflow restores recent immutable NPZ files from
production, verifies byte lengths/hashes, and seeds the existing producer.
Restoration excludes Runs past their forecast end at restore time (78h for 00/12 UTC initial
times and 39h for others). Generation filters Runs again at generation time, while publication
validation rejects invalid Runs using the generation timestamp. Active Run retention remains
independent of runner replacement and cache eviction. The seven-day window only deletes
unreferenced NPZ files, as detailed in [MSM feed](static_production.md#msm-feedの手動更新).
No Project data is sent.
A failed read/hash check/producer/build/test stops before upload. A retained-only
producer result with no newly prepared Run newer than the retained latest Run is rejected; renewing only the timestamp
is not a successful refresh.
The previous deployment is retained. Publication and monitoring still enforce catalog expiry.
[Local calculations](local_weather.md) can continue with an expired MSM catalog when verified
data covers the required range ([#356](https://github.com/Yuto-24/NavMate/issues/356)).

The producer's six-hour catalog lifetime and each validator's 24-hour coverage check
remain unchanged. Hourly preflight offers another opportunity after delay/failure;
the independent hourly monitor warns with fewer than two hours remaining. GitHub cron
is best-effort and can be delayed/dropped; public inactive repositories can have schedules
disabled. Check Actions schedule status and notification delivery during the daily audit.
Neither this workflow nor GitHub cron promises weather availability during outages.

The workflow rebuilds the pinned source/configuration automatically, so the operator no
longer manually rebuilds/redeploys merely because the MSM catalog expires. Same-source
feed publication rejects configuration drift. All app/feed jobs share a non-cancelling
concurrency group. Static identity/source/artifact checks repeat immediately before upload.
Atomic Pages upload switches payload and catalog together. Post-upload checks compare
canonical **whole release inventory**, not just the version, and check freshness.
The post-upload verifier immediately checks canonical `release.json` and reads the actual
`weather/msm/catalog.json`. Its exact SHA-256 and byte length must match the candidate
inventory, and the same response must pass the existing MSM freshness monitor checks
(nonempty assets, at least two hours remaining, no future generation timestamp).
Publication freshness is evaluated at catalog receipt, including body-read time.
Failed checks retry after 10 seconds for up to 300 seconds (monotonic deadline).
For MSM publication, each check runs `check_candidate.py --remote --verify-payloads` in a
child process bounded by the remaining 300-second overall budget. The 30-second cap
applies to metadata-only checks.
The same attempt verifies the exact candidate release, catalog hash/size/freshness,
freshness hint agreement and inventory, and every catalog NPZ's actual hash/size.
Release and catalog are each fetched once per attempt; no successful partial check is
carried into another attempt. There is no subsequent one-shot freshness/monitor request.
The standalone scheduled monitor and app-release verification keep their existing roles.

Inventory/content mismatch, invalid remote data, timeouts, network failures and HTTP
404/408/429/5xx retry within the budget. Invalid local candidates/configuration,
redirects, certificate verification failures and other HTTP errors (including 401/403)
stop immediately. Redirects are never followed. Reads retain the existing
`Cache-Control: no-cache` header, origin and byte budgets. A hung response cannot extend
the polling window; deadline expiry fails closed, including a match at/after the deadline.

Attempt diagnostics identify the target and applicable expected/observed hashes, sizes,
Run and commit, without response bodies, credentials or configuration values. Release
mismatch fingerprints use sorted JSON to identify semantic inventory/configuration changes.
Catalog diagnostics retain receipt/check timestamps, generation/expiry and seconds remaining.
The final failure includes the attempt count and last reason. Only a complete successful
attempt enters the job summary. These checks do not establish the cause of an earlier
transient delivery mismatch.
These retries do not re-upload, change the approved SHA/configuration gates, or authorize
another deployment. Failure after upload needs investigation; it does not automatically
roll production back.

Investigation of [run 38575361551](https://github.com/Yuto-24/AutoNavLog/actions/runs/38575361551)
on 2026-10-14 found upload completion at 13:57:33 UTC, inventory match on the first attempt,
and a freshness failure at 13:57:34 UTC. The staged candidate expiry was 19:52:23.600805 UTC
after generation-age/six-hour-lifetime validation succeeded. Its expiry was therefore
about 5h55m away. The failed monitor response was not retained, so an old catalog read
is a hypothesis, not a confirmed incident cause. Regression tests establish the prior
verification gap: matching release metadata could pass with an old or different actual
catalog. The additional response checks and diagnostics address that gap without changing
publication timing, expiry policy, or authorizing recovery publication.

No large build artifacts or raw MSM caches are stored in Actions. Production itself is
the next retention source; job summaries record release hash and size/freshness report.
For an app release, retain the reviewed archive and report in the operator's existing
private local release store as in #121.
Retained active weather Runs increase transfer and build duration, and the full artifact
size/file count checks still run every time. Measure duration and transfer before activation,
and increase neither paid quota nor retries implicitly. If an outage leaves no retained Run
within its forecast window, recovery requires a fresh feed.

Recovery: inspect the failed run and independent monitor, correct the upstream/configuration
problem, then dispatch the same pinned SHA. Do not use `--allow-dirty`, expired-weather
opt-outs, synthetic forecasts, a different application branch or Legacy fallback.

### Reusing AIP Verification on Scheduled Publishes

Scheduled `static-production` and automatic catch-up publishes may reuse only the `main` tooling's
AIP semantic check. Manual publishes, build-only runs, and new app publishes always run full
verification. Each scheduled or catch-up publish rebuilds the approved checkout with wheel
`SOURCE_DATE_EPOCH` and `data/` mtimes pinned to the approved app commit time, since generated zip
timestamps would otherwise alter local hashes and JS files for the same SHA.

Live `release.json` stores `msmAppCheck` solely as a pointer. Using existing Actions read access
with no new permissions, artifacts, or caches, the scheduled workflow verifies that the same
repository's `main` `static-production.yml` original run and latest attempt passed the
`msm-aip-v1` digest, upload, and post-publish steps. The workflow then cross-checks the check
record against the live manifest and the rebuilt candidate files to confirm matching approved SHA,
clean state, publish settings, app and Pyodide versions, and every non-`weather/msm/` path, size,
and SHA-256.

If any evidence is missing, corrupted, mismatched, or unreachable, the workflow runs a fresh AIP
semantic check. When reuse succeeds, it leaves the pointer unchanged. Keep the contract version
for AIP format extensions, or bump it to invalidate prior passes. File corruption and SHA
configuration violations still fail, while builds, the approved release's own checks, candidate
E2E, new MSM runs, pre/post-publish verification, and the recovery policy remain unchanged.

## Quota evidence and monitoring

`static-monitor.yml` has two independent jobs, both restricted to `main`:

| Job | Explicit opt-in variable | Meaning |
| --- | --- | --- |
| `monitor` | `STATIC_MONITOR_ENABLED=true` | Public catalog freshness only; no provider credentials or quota collection |
| `quota-monitor` | `STATIC_QUOTA_MONITOR_ENABLED=true` | Native collection, official-limit checks and [public quota summary](#public-quota-summary-281) |

Unset, false or unrecognized values disable the corresponding job. Neither job depends
on the other. A weather failure does not suppress opted-in quota collection; an absent
quota opt-in does not fail a fresh catalog check. The catalog summary explicitly reports
deferred quota monitoring/UNKNOWN when disabled. If quota monitoring is later enabled,
its incomplete collection still fails the job and workflow, without `continue-on-error`
or an operator-report fallback. A successful catalog job never establishes healthy quota
monitoring, optional-service availability or account-wide zero billing.

`static-production.yml` instead calls the independent `publication_gate.py`.
Google authentication and Workers/Firestore/shared-allowance missing counters do not
block a safe build-only run or unrelated static MSM renewal. The workflow records
`optional_usage: UNKNOWN` and `account_billing: UNKNOWN`; it does not disable TAF/Sync.
The [schema-v3 monitor](#monitoring-scope-from-2027-01-01-jst-281) checks provider
periods and freshness independently of the legacy schema-v2 publication diagnostic.
The collector's diagnostic `--publication` option is no longer a live upload gate.

Before runner allocation, the `preflight` job requires the event's
`repository.private` to be boolean `false`; private or missing/invalid metadata skips
the job and its dependent build. `toJSON` prevents Actions' loose equality from treating
null, an empty string, or zero as `false`. Existing manual/scheduled opt-ins and the
runner-side publication checks remain in force.

The static gate requires the public `Yuto-24/NavMate` repository, standard `ubuntu-latest`
GitHub-hosted runner metadata, exact canonical origin, full approved SHA and unchanged
six public connection settings. The producer and all validators come from the workflow
checkout. Every payload is decoded with the pinned real-MSM library, matched by Run/hash,
and new Runs must cover the current hour through the next 24 hours with all three variables.
The publication refresh uses a 25-hour admission window from the current-hour start,
then `--full-run` prepares each selected Run through its library-supported forecast end.
The newest two compatible Runs remain selected; the Run with the furthest forecast end
is also prepared when it is not among those two. This preserves long-range requests
without delaying the newest short-range Run. Both the full prepared range and the
independent current-24-hour coverage gate are validated. The admission margin remains:
the whole job's 45-minute timeout permits at most one hour-boundary crossing before
the final check. The pinned MSM library includes the upper three-hour pressure
bracket automatically (for example, a 13:00 endpoint needs 15:00 pressure fields).
Do not add a separate three-hour horizon margin. Every validation still uses its
own current clock and requires 24 hours; the 30-minute generation freshness check
is unchanged. Revisit the generation margin if the job timeout exceeds one hour.
Catalog lifetime stays six hours; publication requires at least two hours remaining.

Install producer dependencies from `./tooling[test]` in the runner workspace root.
The bare `tooling[test]` names an unrelated PyPI package, not the checkout. CI exercises
the workflow's actual pip command in a clean virtual environment alongside the fixed
older app checkout, verifies the installed package's local origin/version and imports
the producer/validator with `--help`. This regression does not download MSM or publish.

Candidate pip/npm/build/production Browser E2E run in a dedicated Docker container with
only the application checkout (RW) and feed (RO) mounted. The container receives public
VITE settings, never provider tokens, runner output/metadata files, the tooling checkout
or Docker socket. Candidate code cannot replace host validators or the upload CLI.
The host checks bytes/hashes, all inventory entries, Local package hashes/version,
Functions/Worker/private files, private key material and Pages file/size limits.
Candidate root/web Functions and unapproved Wrangler configs/redirects are rejected.

Immediately before upload a new runner-temporary directory contains only checked dist
and a trusted minimal Wrangler JSON config. Wrangler runs there with explicit config,
project `navmate`, production branch `main`, and independent locked CLI. An authenticated
GET using the existing Pages credential requires the existing project, canonical domain,
production branch and absence of the prohibited production runtime bindings. Existing
Pages `env_vars` are allowed and left untouched: the isolated build uses the approved
GitHub public configuration, and static Direct Upload does not inject Pages variables
into prebuilt assets. The sealed upload context still forbids Functions/Worker code
and additional Wrangler configuration. Missing/incorrect target
information blocks upload; no project is implicitly created. This target read is not usage
or plan/billing evidence. Direct Upload is atomic; bounded canonical inventory polling and
freshness checks remain after upload. No Actions cache/artifact/Packages persistence is added.

### Monitoring scope from 2027-01-01 JST (#281)

The owner excluded GitHub Actions usage, account billing and cache configuration from
recurring quota monitoring. Ordinary native collection, public Job Summary, private
viewer and official-limit checks now cover Cloudflare and Firestore only. The quota
job no longer needs Actions read permission or a GitHub billing/cache token. GitHub
is neither a measured provider nor missing evidence. The workflow schedule, CI,
failure-notification transport, release review and separate #123 publication safety
gate are unchanged.

The [schema-v3 monitor example](static_quota.example.json) contains seven metrics
(the first five rows in the table below), Cloudflare account and Firebase project
scopes, Free/Free/Spark and disabled automatic-billing plan evidence. Unknown,
missing, stale and out-of-scope observations still fail; the outbound exception
remains narrowly bounded. Schema v3 cannot authorize publication. Legacy schema v2
and the original plan-only publication diagnostic retain all safety requirements.

### Schema v2 (legacy diagnostic only)

Start from [the deliberately incomplete legacy example](static_quota.publication-v2.example.json). The Python
validator in `scripts/static_ops/operations.py` is the executable schema; it requires
exact metric names and variant fields. The example contains null readings and placeholder
evidence, and **must fail** until actual current observations replace them. Its free limits
are a 2026-10-01 documentation snapshot; recheck provider specifications at each release.

Report fields are `schema_version: 2`, `plans`, `plans_observed_at`, `limits_checked_at`,
`scopes`, and `metrics`. Scopes must match `CLOUDFLARE_ACCOUNT_ID`,
`VITE_FIREBASE_PROJECT_ID`, `GITHUB_REPOSITORY_OWNER` and `GITHUB_REPOSITORY`
(`owner/repository`). The diagnostic legacy publication validator also accepts the previous three-scope plan-only report;
this interface is not used by the static upload workflow.

Every metric has `observation`, `unit`, timezone-qualified `observed_at`, target `scope`,
`window`, and nonblank `source`. Sources identify a retained dashboard export/screenshot
or API response with its query/filter and observation time; an official limits URL alone
is not actual account usage evidence. No credentials or Project data belong in this JSON.
Nested billing/configuration evidence shares the parent metric's scope and observation time;
cache billing has its own explicit monthly window rather than the instant usage window.
All of those sources must be audited together, not copied from an older observation.

| Metric | Observation, unit and scope | Window / evidence |
| --- | --- | --- |
| `pages_builds` | `counter`, `count`, Cloudflare account | UTC calendar month; all account Pages builds |
| `workers_requests` | `counter`, `count`, Cloudflare account | UTC day; all Workers requests, including cached/rejected requests |
| `firestore_reads`, `firestore_writes`, `firestore_deletes` | `counter`, `count`, Firebase project | America/Los_Angeles day; whole free database |
| `firestore_storage_bytes` | `counter`, `bytes`, Firebase project | `instant`; actual stored data including indexes/metadata |
| `firestore_outbound_bytes` | `counter` or `provider_unobservable`, `bytes`, Firebase project | America/Los_Angeles calendar month; see bounded exception below |
| `actions_storage_gb_hours` | `accrued_billing`, `GB-hours`, GitHub owner | UTC calendar month; Actions accumulated storage and separate shared allowance evidence |
| `actions_cache_storage_bytes` | `counter`, `bytes`, GitHub repository | `instant`; current repository cache usage and configured capacity |

Period windows are `{ "start": "ISO", "end": "ISO" }`, with exact current-period
boundaries and `start <= observed_at < end`. Pacific boundaries follow daylight saving
changes. Numeric `counter` variants require finite, non-boolean `used >= 0` and `limit > 0`.
At >=80% the monitor fails. Unknown usage cannot be supplied as a numeric estimate.

### Collecting provider evidence

**Cloudflare:** read account Pages build usage. If reconstructing from the
[Deployments API](https://developers.cloudflare.com/api/resources/pages/subresources/projects/subresources/deployments/methods/list/),
retain all pages of results for all account projects and inspect actual build stages,
triggers and timestamps for the current month. Deployment totals, `ad_hoc` Direct Upload,
skipped Git builds and Workers Builds minutes are not interchangeable with Pages builds.
Only a complete audit proving no build started supports zero; ambiguous/deleted history
requires another authoritative source. Use Workers account Analytics/GraphQL for the UTC
daily total; do not report only this application's Worker. Recheck the
[Pages limits](https://developers.cloudflare.com/pages/platform/limits/),
[Direct Upload contract](https://developers.cloudflare.com/pages/get-started/direct-upload/)
and [Workers daily reset](https://developers.cloudflare.com/workers/platform/limits/#daily-requests).
TAF may become unavailable on exhaustion; Local calculation survives.

**Firestore:** read Firebase Usage / Cloud Monitoring for the entire project's free
database, including stored data. Retain the actual provider observation and its scope;
do not reconstruct reads from application activity. The
[usage dashboard](https://firebase.google.com/docs/firestore/monitor-usage) is approximate
and can differ from billed operations (including Rules/index reads); it is not an exact
billing ledger. Preserve this limitation in source evidence. The
[free quotas](https://firebase.google.com/docs/firestore/quotas) include 10 GiB/month outbound.
The [pricing documentation](https://firebase.google.com/docs/firestore/pricing#network)
points to billing export for bandwidth. That does not establish that a Spark project
without billing exposes a monthly counter.

Only `firestore_outbound_bytes` may use `observation: "provider_unobservable"`. It requires
`used: null`, `limit: 10737418240` (10 GiB), `unit: "bytes"`, and
`reason: "spark_no_usage_counter"`, alongside current monthly window, project, timestamp
and source evidence. Audit and retain which Firebase Usage, Cloud Monitoring and Quotas
surfaces were checked and why none provides this counter for the current Spark/billing-off
configuration. This is the bounded configuration finding in #230, **not** a claim that
Firestore can never expose the metric. An expired token, denied permission, failed fetch,
or ordinary missing data does not qualify. Spark / disabled billing evidence still expires
after 36 hours. Missing stored bytes or any other numeric counter still fails.

A successful result lists `unobservable: ["firestore_outbound_bytes"]`: the zero-cost
policy passes with an explicit visibility gap, not proof of outbound headroom or service
availability. Do not compute a percentage or substitute zero. If a read-only counter
becomes available without billing, change the observation to `counter`, remove `reason`,
and supply actual `used` / current `limit`; normal >=80% monitoring resumes.

**GitHub artifact/Packages storage:** use owner Billing & licensing → Usage, filtered to
the current month and Actions storage, or an authorized read-only
[billing usage API](https://docs.github.com/en/rest/billing/usage). Preserve quantity,
unit/SKU, period and billed amount. `actions_storage_gb_hours.used` is the provider's
**accrued Actions storage** quantity; `billed_amount_usd` must be numeric zero. There is
no synthetic `limit` and no bytes conversion or invented 80% ratio for this variant.

Additionally, `shared_allowance` must contain `coverage: "actions_artifacts_and_packages"`,
`status: "within_included"`, numeric-zero `billed_amount_usd` for the whole shared pool,
and a `source` proving both the current owner-wide included allowance status and bill.
Include other repositories/private Packages consumers; an Actions-only row does not prove
shared allowance headroom. Net zero from credits/discounts is insufficient without evidence
that storage remains inside the included allowance. If this evidence cannot be obtained,
keep the gate failed. No paid plan or billing activation is required by this contract.
Historical September `104.9 GB-hr / $0` in #230 is not an October reading.
[Actions billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions)
distinguishes accrued usage from current storage and identifies the shared pool;
[Packages billing](https://docs.github.com/en/billing/concepts/product-billing/github-packages)
confirms that pool. Deleting current artifacts does not erase accrued usage. Provider
reporting can lag; daily evidence is not a real-time no-charge guarantee.

**GitHub cache:** this repository's normal CI uses dependency caches, so v2 requires a
separate observation. Read `GET /repos/{owner}/{repo}/actions/cache/usage`
(`active_caches_size_in_bytes`) or the repository Actions → Caches display. See the
[cache API](https://docs.github.com/en/rest/actions/cache#get-github-actions-cache-usage-for-a-repository).
Record the repository's cache settings in `configuration_source`, and the configured
capacity in `configured_limit` (bytes); it must be positive and no larger than the
free `limit`, which must equal the current 10 binary GB (10737418240 bytes) per repository.
A provider change to this ceiling or the outbound exception quota requires a reviewed
validator/example update, not relabeling paid capacity as free. Cache is not part of the
artifact/Packages pool; its billing rows can show only excess usage and cannot be used as
current cache size. The nested `billing` requires an explicit current UTC month `window`,
`source` for this repository's Actions Cache Storage bill, and numeric-zero
`billed_amount_usd`. Current size/configuration alone cannot rule out charges already
accrued before a deletion or limit reduction. An isolated missing row or failed query does not prove zero. A complete provider export
covering this repository and current month with no cache-overage SKU can support zero
billed amount; retain that coverage audit in `source`. This is no excess charge, not a
claim that cache usage was zero.
Audit owner-wide billing settings separately with the plan evidence;
this metric checks the target repository, not all owner repositories' caches.

Workers CPU ceilings and Pages per-file/count budgets also need release-time checks.
Pyodide/jsDelivr, PyPI, JMA/RISH and OSM/GSI availability and acceptable-use policies remain
external dependencies, with no paid account, unlimited-service or SLA assumption.

### Migration

Current monitor reports use schema v3 without GitHub scopes, plan or metrics.
The migration below applies only to the legacy v2 diagnostic.

Do not automatically rewrite the live `STATIC_QUOTA_REPORT`. Prepare a private replacement:

1. Set `schema_version: 2`; keep current plan/billing evidence and add `github_repository`
   to `scopes`. Add `observation: "counter"` and `unit` to the six existing numeric metrics.
2. Choose actual numeric or the narrowly justified unobservable variant for outbound.
   Do not relabel an old/permission-denied reading as provider-unobservable.
3. Remove `actions_storage_bytes`. Obtain current `actions_storage_gb_hours` billing and
   shared allowance evidence, plus separate `actions_cache_storage_bytes` evidence.
   Do not convert instant bytes or previous-period GB-hours into current counters.
4. Validate locally with the intended targets. Old/unversioned monitor reports fail with
   an explicit schema-v2 migration error; there is no silent compatibility conversion.
   Plan-only `quota --publication` remains compatible with the old three-scope format.

```sh
CLOUDFLARE_ACCOUNT_ID=your-account VITE_FIREBASE_PROJECT_ID=your-project \
  GITHUB_REPOSITORY_OWNER=your-owner GITHUB_REPOSITORY=your-owner/your-repo \
  STATIC_QUOTA_REPORT="$(cat /private/path/quota.json)" \
  python3 scripts/static_ops/operations.py quota
# Diagnostic legacy validator only; not a live publication gate:
# python3 scripts/static_ops/operations.py quota --publication
python3 scripts/static_ops/operations.py monitor --origin https://navmate.yuto24.com
```

These manual report commands are diagnostic only; do not install recurring manual
reports as a #123 requirement. #281 retains current-period collection and notification
acceptance. Its quota job evaluates evidence independently of catalog success when
explicitly enabled; absent/skipped collection is not a healthy reading. At warning or
exhaustion, reduce workloads or wait for reset; never upgrade automatically. GitHub
failure notifications remain the transport. Application / calculation / Project schemas
are unchanged.

## MSM-only recovery preparation and one-off publication

Use this path when the approved application still serves correctly but its MSM
catalog has expired. Keep `STATIC_APPROVED_SHA`, VERSION and the six public
connection settings unchanged. This is the existing whole-artifact Pages Direct
Upload path; #270 and #273 are independent follow-up enhancements. The app-release
wrapper and its Rules-transition approval are unnecessary for a same-app renewal.

Before a same-app forecast recovery:

1. Read canonical `release.json` and catalog; compare the approved SHA, clean
   source, public settings, catalog hash/bytes and actual expiry. Record each
   observation time. Check repository/environment variable shadowing and existing
   publication protection without reading secret values.
2. Inspect current main, the recovery PR and its independent/CodeRabbit reviews.
   Ensure the publication verifier checks the **actual catalog response**, not
   only `release.json` (#264). Do not infer the cause of a past failure when its
   response was not retained.
3. Run `static-provider-probe`, selector `cloudflare_pages_target`, with the
   reviewed execution SHA as described in [#250 observation](#get-only-pages-target-observation-250).
   Check the canonical successful deployment, fixed project/branch/domain,
   Functions/configuration, full pagination and absence of concurrent work.
   Record missing fields as UNKNOWN and resolve material target uncertainty;
   the diagnostic's intentional exit 1 is not a failed upload.
4. On reviewed main, dispatch `static-production.yml` with `publish=false` and
   `source_sha` equal to the full current approved SHA. This performs real MSM
   generation, static build and production-artifact E2E without exposing the Pages
   edit token or uploading. Check the run's steps, not just its overall status.
5. Finish relevant source tests, independent review and PR CI. Report separately
   what passed, what remains UNKNOWN, and what needs operator approval. Do not
   change production, merge a PR or enable schedules during preparation.

If recovery requires a tooling PR, merge it only after **explicit merge approval**
and an acceptable final merge-gate check. Reconfirm the workflow/checker and repeat
current target/configuration/idle reads, including the full Actions run inventory.
Keep other operators from uploading during the approved window; GET inventory
does not provide a remote lock. Resolve target uncertainty or competing work
before proceeding. Dispatch `static-production.yml` on main with the same full
approved application SHA and `publish=true`. Forecast-only publication uses the
unattended `static-production` environment, with no per-run human approval. A new
feed is generated in that run, so a previous build-only catalog is never promoted
after expiry.

Verify the canonical inventory and catalog with the bounded same-response
hash/bytes/freshness check, then the independent monitor. Complete the live-origin
checks in [Static production](static_production.md#release-acceptance-gate), including
FORECAST/TAF and Local persistence. Keep recurring publication and monitoring
disabled until separately authorized. Failure after upload may mean production
already changed: inspect it and use the existing approved recovery/rollback
contract, without an automatic retry-upload, rollback or scheduler restart.

The [October 21 preparation audit](evidence/issue-123/msm-recovery-2026-10-21.md)
records the same-app build, Pages observation and remaining approval boundaries.
Its timestamps are historical evidence, not current publication authorization.

## App release and rollback checklist

- Confirm the existing test workflow (Reference/differential/browser/sync), independent
  review and release contract; GitHub release publishing stays separate.
- Recheck current limits, plan/billing state, shared usage, and report freshness. Inspect
  cold production build/runtime/reference hashes, artifact budgets and production E2E.
- Before app publication, pause `STATIC_AUTOMATION_ENABLED`, wait for the shared workflow
  group to become idle, and record current successful production deployment ID, full SHA,
  config, artifact and schema compatibility. `publish=false` first; no preview required.
- After approval, publish app upgrades through the separate #121 procedure. Complete real-origin
  acceptance; update `STATIC_APPROVED_SHA` only after success, then resume the pinned MSM policy.
  Until updated, the scheduler stops on mismatch rather than reverting the new app.
- For rollback, pause the schedule and wait for in-flight upload completion **before**
  the separately authorized Pages rollback. Restore a successful production deployment
  using #121's manual procedure. Record ID/SHA/config; keep the same origin/storage.
- Set the approved SHA/config to the restored release before resuming. If its catalog is
  expired, dispatch that SHA with a fresh producer run; never weaken freshness checks.
  Existing Project / Last Calculation, FTD and saved NAV LOG remain available meanwhile.
- Worker rollback follows #145 independently; app rollback does not roll back Firebase
  Rules, schema, billing or TAF. Incompatible schema requires a forward fix.
- Keep the custom domain, `STATIC_ORIGIN`, migration origin and canonical-only TAF
  allowlist through artifact rollback. Returning users to pages.dev is an origin/data
  cutover, not a same-origin rollback; use the separate cutover recovery procedure.

## アプリ配備時のMSM予報

Local と Static Web のアプリ配備では、次の条件をすべて満たす場合に配信済みの MSM 予報を再利用する。

- 配信元のファイル一覧で、新しい完全な Run がないことを確認できる。
- 配備先のアプリが扱う配信形式（全国版・旧九州版）と互換性がある。
- カタログの有効期間は生成から6時間で、残りが2時間以上ある。
- 最新の Run と予報末尾が最も遠い Run に、現在の正時から24時間先までと各 Run の予報末尾までのデータが揃っている。
- 全ファイルのサイズとハッシュ、Run、全国版の区画と格子が検査に通る。

再利用時は GRIB の取得・変換を省き、予報の初期時刻、カタログの生成日時と有効期限を維持する。
生成後30分の制限を外すのは再利用時だけである（[#708 MSM予報の再利用](https://github.com/Yuto-24/NavMate/issues/708)、2026年12月21日、実装時に承認）。
公開前に配布物のカタログが再利用時の検査結果と一致することを確認し、期限・予報範囲・ファイルの整合性を再検査する。

初回配備や再利用条件を満たさない場合は、従来の25時間の取得条件と `--full-run` で予報を生成する。
同じ Run の実再取得は許すが、時刻だけの更新は認めない。検証に合格する候補を用意できなければ配備を停止し、現在の配信を維持する。

## 手動Releaseの確認記録と時間予算

共通 `app_release.py` は、privateなstoreに `prepare-review.json` / `publish-review.json` を
保存し、標準出力にはそのSHA-256と状態、plan digestだけを出す。planとjournal全文は
非公開のまま扱う。この機能は通常の手動Releaseにも使え、#431の固定値には依存しない。

確認記録の容量は最大64 KiB。公開を許す項目は、固定enumの状態・工程名、Run/attemptと
元prepareのRun/attempt、plan/release/feed report/catalog/暗号文のSHA-256、UTC時刻、
経過秒、予報の再利用の有無、2つの期限、未確認状態だけである。接続設定一覧、Rules/schema receipt、鍵、
Secret、例外本文、provider応答、コマンド出力は含めない。未知の工程名や不正な数値は拒否する。
ローカル実行はRun/attemptがnullであり、plan digestで作業を識別する。

1. 操作窓の前に認証・レビュー担当・復号環境・公開driverを準備する。
2. prepare後、確認記録のdigestを同じ実行の標準出力／Actions summaryで確認する。
   Actionsは既存GitHub認証で対象Runを開き、attemptとworkflow/jobの結果を照合する。
   `release-review-RUN-ATTEMPT` Artifactを先に取得する。保持期間は1日であり、
   鮮度期限とは別。通常Artifactとsummaryは秘密保管先として扱わない。
3. 以下のread-onlyコマンドでdigestとRun/attemptを照合し、現在時刻で残り時間を再計算する。
   ローカル実行では `--run-id` / `--attempt` を省く。確認記録のhashは信頼する同じ実行の
   出力から取り、取得ファイルのhashをその場で承認済み値として採用しない。

```sh
python scripts/static_ops/release_review.py \
  --review /private/download/prepare-review.json \
  --sha256 EXPECTED_REVIEW_SHA256 --run-id RUN_ID --attempt ATTEMPT
```

`plan.prepared_at` の30分後と予報の検証期限のうち、早い方までの残り秒を表示する。
予報の検証期限は、新規生成時は `catalog.generated_at` の30分後、再利用時は `catalog.expires_at` の2時間前である。
期限ちょうどは範囲内とする。未来の計画作成時刻・生成時刻と不正時刻は拒否する。
両期限内でもcoverage、保持Run、改変、設定・Rules・schema・source等の検査があり、
**公開可能性の十分条件ではない**。`publication_authorized` は常にfalseである。

4. 元の非公開planと実成果物を取得・復号し、従来のレビューを行う。確認記録だけで承認しない。
   同じコマンドへ `--store /private/original-store` を追加すると、元planとcatalog等のdigestを
   再照合できる。#431では `--archive /private/download/result.aesgcm` も追加し、
   小さな記録と元暗号文を照合する。AES-GCM認証とpublish時の実成果物検証は維持する。
5. 取得・復号・レビューの実測時間に、dispatch後のqueue、runner setup、成果物取得、
   publish preflightまでの時間と未計測区間を加味する。残り時間と比較し、必要な余裕を
   根拠なく「何分あれば安全」と固定しない。dispatch受付はpreflight通過を保証しない。
   時間不足なら元時刻を書き換えず、別途許可された新規prepareとレビューへ戻る。

欠落・digest不一致・別Run/attempt混入・保存/upload失敗は成功と扱わない。
暗号化保存に失敗して小さな診断だけ残った場合も公開承認には使えない。
強制終了等で記録がない区間は未観測。公開・再開・再試行を自動実行しない。
ローカル記録は既存のprivate store内で保持し、操作後の削除は既存の保存方針・承認に従う。
工程の範囲と短縮案の採否は[工程計測の評価](app_publication_audit.md#issue-440-共通公開処理の期限表示と工程計測)を参照。

## WSL からのアプリ更新: prepare / publish

v2.3.2の固定Schema移行は[2026-11-15に完了](schema431_actions_prepare.md#2026-11-15の公開結果と次回への知見)した。
#431専用のActions操作は廃止済み。手動公開が必要な場合は以下のWSL手順を使い、
候補ごとの証拠をそろえ、対象の操作窓と公開するplanのdigestについて個別承認を得る。

次回の操作窓を始める前に、[取得・レビューの準備と2つの期限](schema431_actions_prepare.md#操作窓を始める前の確認)
を確認する。一般の手動publishでも、fresh build 前に計画と予報の両期限を再確認する。
専用手順の候補SHA・移行証拠は他のReleaseへ流用しない。

Project schema 4 → 5 の限定移行は [Forecastの互換条件](forecast_schema_transition.md#compatibility-checks-and-limits)
に沿って対象候補のレビュー済み証拠を追加する。同一 Rules・indexesと独立レビューも引き続き必要。

工程の重複・排他・部分失敗・診断情報の現状と改善案は
[Issue #339 アプリ公開工程の棚卸し](app_publication_audit.md)を参照。
調査結果だけでは、以下の公開gateや停止・復旧条件を変更しない。

#265 / #266 の後続調査と実行条件は[読取整合性・配信検証の記録](evidence/issue-265-266/2026-10-16-target-serving.md)を参照。
#267 単独 SHA では prepare を開始せず、後続修正の merge 承認・反映後に最終 tooling SHA を固定し直す。

`scripts/static_ops/app_release.sh` は、既存 Python gate を呼ぶ薄い入口。
**prepare は provider を変更しない。publish は別途承認後だけ実行する。**
以下は個別の手動公開手順。別途有効化する[正式Releaseの自動反映](automatic_app_releases.md)では、
Rules等が同一の通常更新だけ正式Releaseを公開権限として扱う。Rules変更の個別承認と互換性確認は維持する。
main の最新版や MSM-only dispatch はアプリ更新の承認を代用しない。
PR #259 の毎時 MSM 判定と共通 workflow は変更せず、既存の
`STATIC_AUTOMATION_ENABLED` 停止 → idle 確認 → 公開 → `STATIC_APPROVED_SHA` 切替 → 再開を使う。

実行場所は、既存認証のある **WSL/Linux の clean な tooling checkout**。
Python 3.12 の既存 `.[test]` と vendored MSM library、Node 24、Docker、Git、`gh` が必要。
認証は既存 `gh` session と、承認済みの `CLOUDFLARE_API_TOKEN`（対象 Pages の既存編集権限）、
`STATIC_GOOGLE_ACCESS_TOKEN`（対象 Firebase Rules の既存読み取り権限）を安全な環境経由で渡す。
値をコマンド、ログ、PR に貼らない。スクリプトは login、token 作成、権限追加をしない。
読み取りが拒否された場合も新規認証で迂回せず停止する。候補の build は Docker 内で実行し、
公開 VITE 設定、app/feed、読み取り専用の計測helperと専用metrics directoryだけを渡す。
provider token、tooling checkout全体、Docker socket は渡さない。

```sh
# WSL: review/merge 済み tooling commit の clean checkout で実行。
# 既存 Python venv を activate 済み。保存先の親だけ事前に用意する。
mkdir -p "$HOME/autonavlog-releases"
# レビューで選んだ40桁SHAを指定する。main/latestを自動採用しない。
candidate_sha=REVIEWED_FULL_CANDIDATE_SHA
current_sha=CONFIRMED_FULL_CURRENT_SHA
release_store="$HOME/autonavlog-releases/app-$(date -u +%Y%m%dT%H%M%SZ)"
scripts/static_ops/app_release.sh prepare \
  --sha "$candidate_sha" \
  --current-sha "$current_sha" \
  --store "$release_store"
# plan.json / prepare-status.json / prepared/upload と検証結果を private に確認。
sha256sum "$release_store/plan.json"
```

これは **Rulesが同じ通常更新** の例。公開ツールの編集や移行記録は不要で、
候補/current SHAと新規storeを指定し、prepare結果をレビューしてpublishする。
Rulesが異なる場合だけ、次節の検証記録と外部Rules反映・停止確認が必要。
SHA は40桁を必須とし、対応する公開元ブランチに含まれる exact commit / VERSION を確認する。
2.x は main または `release/2.x`、1.x は `release/1.x` に限定する。
ブランチの選択と検証は [release_lines.md](release_lines.md) に従う。
Firebase 4設定、TAF URL、Legacy migration URL、account、origin と repository variable を
canonical release に照合し、environment variable による shadowing も拒否する。
Migration URL は維持する。受付終了の検討（10/24〜25目安）は別の承認・変更として扱う。

prepare は現在の成功した Pages production ID/commit、完全な deployment inventory と idle、
Wrangler で直接公開する対象、Functions/設定混入、稼働中の Firestore Rules を読み取りで確認する。
ここでの直接公開は公開方法であり、Git 連携のないプロジェクト構成だけを意味しない。
`source=null`、または GitHub 連携で `production_deployments_enabled=false`（真偽値）と
`preview_deployment_setting="none"` の両方を明示した構成だけを許可する。欠落・型違い・
未知の形式は拒否し、非推奨の `deployments_enabled` は条件に使わない。設定変更は行わない。
これは Cloudflare の [Git 連携で自動配備を停止して Wrangler から公開する手順](https://developers.cloudflare.com/pages/configuration/git-integration/#disable-automatic-deployments)と
[本番・preview の branch controls](https://developers.cloudflare.com/pages/configuration/branch-build-controls/)に従う。
通常は候補/current の Rules、indexes、Project schema の同一を必須とする。
`--rules-transition /private/path/transition.json` は次節のレビュー済み記録だけを許可する。
indexes / Project schema の同一条件は移行時も維持する。
稼働中 Rules は [release GET](https://firebase.google.com/docs/reference/rules/rest/v1/projects.releases/get)
と [ruleset GET](https://firebase.google.com/docs/reference/rules/rest/v1/projects.rulesets/get) で確認し、
候補に一致しない場合は自動 deploy しない。これは実 Google login / Sync の受入を代用しない。
現在の plan/limits/共有枠確認と独立レビュー・候補 CI の確認は上の checklist と #121 を継続する。

現行の予報を復元し、[アプリ配備時のMSM予報](#アプリ配備時のmsm予報)の条件で再利用または再生成する。
候補の release/data/schema 検査、typecheck、static artifact tests、production Browser E2E と、
tooling による独立 inventory/private-material gate が完了してから plan を保存する。
保存先は checkout 外の新規0700 directory。plan と status は0600。
保存内容は公開 Firebase 識別子を含むので private のまま保管する。

**本番への書き込み、定期停止/再開、承認 SHA 切替を明示承認した後だけ**:

```sh
# 同じ WSL/tooling commit。レビューで確認した64桁ハッシュを文字列で指定する。
# この値を publish 時に再計算して自動採用しない。
scripts/static_ops/app_release.sh publish \
  --sha "$candidate_sha" \
  --current-sha "$current_sha" \
  --store "$release_store" \
  --reviewed-plan-sha256 REVIEWED_64_HEX_DIGEST
```

publish は30分以内の plan、reviewed hash、prepare の inventory/report、SHA/設定/Rules/tooling
を再照合する。古い prepare は新しい保存先で prepare し直してレビューする。
その後 `STATIC_AUTOMATION_ENABLED=false` を確認し、同じ `static-production.yml` を一時 disable
して新規 schedule/dispatch を止める。既に開始済み・queued・waiting の run は cancel せず、
状態別検索に分割しない全 run inventory で idle を確認できなければ、停止状態を保持して終了する。
ローカル呼出しは同じ git common directory の flock で直列化する。
これは remote lock ではないため、承認した公開作業中は別 WSL/host、Dashboard、手動 upload、
workflow enable/dispatch を行わない。Pages の GET inventory は atomic lock ではなく、
最後の照合直後に別 operator が公開する競合まで保証しない。

publish は **fresh/** に再生成・再テストし、prepare の dist を upload しない。
共有 workflow の idle、Pages ID/設定、SHA、Rules と fresh inventory/coverage を再確認する。
固定 lockfile の trusted Wrangler を最小 upload directory（dist-static と wrangler.json のみ）
から使い、`pages deploy dist-static --project-name navmate --branch main --commit-hash SHA` を実行。
Pages の未サポート `--dry-run` / custom `--config` は使わない。TAF Worker deploy は呼ばない。
正規 URL の release 全 inventory（既存 bounded poll）、freshness、HTML/manifest の内容・
HTTPS/no redirect/no-cache/MIME、欠落 asset の404、Pages commit を確認する。
manifest の ETag は必須。root の ETag は有無と値を記録し、本文は候補 inventory の
bytes/SHA-256 完全一致、または[確認済みの旧版・新版いずれかの解析scriptとLFの単一挿入](evidence/issue-265-266/2026-10-18-two-analytics-versions.md)
だけを除いた完全一致を要求する。src と integrity の組み替えや両版の同時挿入は拒否する。
挿入の全bytes・位置を固定し、実応答から許可内容を
学習しない。Cloudflare が挿入内容を変えた場合は停止し、証拠と許可内容の再確認が必要。
raw root と比較結果は `serving-root.body` / `serving-root.json` に保持する。
成功後だけ承認 SHA を更新・read-backし、workflow を enable する。
開始時に automation が true だった場合だけ true に戻し、元が false なら false を維持する。
#121 の実 login/Sync、旧タブ、保存データ、plan/billing 等の production acceptance は別途必要。

両段階の `*-status.json` は stage、操作履歴、変更済み/未変更/UNKNOWN を原子的に保存する。
snapshot / plan / status の `rules_receipt` は外部反映済みRulesのrelease全体・source hash・
移行記録全文・元ファイルのpath/hash・互換性証拠のpath/hashを記録する。Rules反映はこのscriptのmutationではない。下記の外部操作記録も保管する。
`UNKNOWN` は timeout/interruption により server 側が変更済みの可能性がある。
SIGKILL 等では RUNNING/ATTEMPTED が残るため、成功扱いせず remote state を確認する。
失敗後の finally で再開したり、自動 rollback したりしない。一度試行した publish の保存先は
再利用しない。失敗段階ごとの必要操作:

| 失敗した段階 | 確認・復旧操作（別途承認） |
| --- | --- |
| pause 前 | scriptによるPages/変数/workflow変更なし。外部Rulesは反映済みの場合があるためRules操作記録を確認。原因を直し新規 prepare。 |
| pause/disable/idle/build/pre-upload | 停止操作の read-back と既存 run の完了を確認。本番と承認 SHA を照合してから再開可否を判断。 |
| upload または canonical 検証 | 配置が変わった可能性を調査。新旧 inventory/ID と weather を確認し、停止を維持。自動 rollback なし。 |
| 承認 SHA 更新 | 新 app が配信済みでも旧承認 SHA の可能性あり。canonical と read-back を照合してから切替・再開。 |
| workflow/automation 再開 | 新 app/承認 SHA が成功していても定期更新状態は不明。workflow と variable を読んで確認し、必要な操作だけ行う。 |

`tests/unit/test_static_app_release.py` は隔離 inventory と provider mock で正常系、設定変化、競合、改変/古い成果物、各書き込み前後の失敗、SHA 更新・再開失敗を検証する（実サービスへの公開や環境変数変更とは別境界）。

## Rulesが異なる更新だけに必要な検証記録

通常更新のprepare/publishへ、両方とも同じ
`--rules-transition /private/path/transition.json` を追加する。版名による例外はない。
稼働Rulesは事前に候補と完全一致している必要があり、ツールはRulesを書き換えない。
automation=false、workflow=activeでprepareし、実受入まではautomation=falseを維持する。
外部反映は承認済み停止窓で行い、下のRules API・外部操作journal・復旧手順を継続する。
Rules変更・停止・再開・公開そのものは個別の本番操作承認に従う。

小さなJSON記録をcheckout外に作り、**確認を終えた結果だけ**記入する。次は形式例で、
placeholderやNOT_RUNのままでは通らない。証拠ファイルはJSONからの相対pathまたは絶対path。
両アプリ＋新Rulesの互換性について、検証したSHA/project/Rules hash、結果、確認者、
根拠を明示する。既存検証を再利用する場合は元の記録と適用範囲、候補への追加差分レビュー、
必要な追加試験と残る制約を証拠ファイルに記す。hash一致はファイル同一性だけを証明し、
アプリ互換性の証明にはならない。PASSは人が証拠をレビューした結果の宣言であり、
ツールが試験内容の正しさや確認者の権限を認証する仕組みではない。
最終公開承認は既存のreviewed-plan-sha256に結び付ける。

```json
{
  "schema_version": 1,
  "current_sha": "CONFIRMED_FULL_CURRENT_SHA",
  "sha": "REVIEWED_FULL_CANDIDATE_SHA",
  "project": "TARGET_FIREBASE_PROJECT",
  "before_sha256": "EXACT_CURRENT_RULES_SHA256",
  "after_sha256": "EXACT_CANDIDATE_RULES_SHA256",
  "recovery": "forward-fix; no automatic old Rules rollback",
  "compatibility": {
    "current": {
      "sha": "CONFIRMED_FULL_CURRENT_SHA",
      "project": "TARGET_FIREBASE_PROJECT",
      "rules_sha256": "EXACT_CANDIDATE_RULES_SHA256",
      "result": "NOT_RUN",
      "reviewed_by": "REVIEWER",
      "summary": "旧アプリと新Rulesの検証・再利用範囲",
      "record": {"path": "current-compatibility.md", "sha256": "EVIDENCE_FILE_SHA256"}
    },
    "candidate": {
      "sha": "REVIEWED_FULL_CANDIDATE_SHA",
      "project": "TARGET_FIREBASE_PROJECT",
      "rules_sha256": "EXACT_CANDIDATE_RULES_SHA256",
      "result": "NOT_RUN",
      "reviewed_by": "REVIEWER",
      "summary": "候補と新Rulesの追加差分レビュー・必要な検証",
      "record": {"path": "candidate-compatibility.md", "sha256": "EVIDENCE_FILE_SHA256"}
    }
  }
}
```

確認完了した項目だけresultを`PASS`にし、実ファイルのSHA-256を記す。
旧→新Rulesはgit sourceのUTF-8元バイトhashで照合し、indexes/schemaは現行と候補で一致を
要求する。記録が他候補/project/Rulesを指す、互換性確認が欠ける、証拠ファイルがない・
hash不一致、未反映のRules、逆移行など未検証の組合せなら停止する。
同じRulesには移行記録を指定せず通常更新へ進む。

prepareは記録全文・元JSONのpathと元バイトhash・証拠ファイルpath/hashをRules receiptへ
保存する。publishは同じ入力を読み直し、prepare後のJSONの整形・path変更、証拠差し替え、
SHA/project/Rulesの変更、移行入力の省略も拒否する。停止後・fresh build後・公開後も
再確認する。変更した場合は新規storeでprepareし直して再レビューする。
移行済みアプリから同じRulesの次版へ進む場合、移行入力も公開ツールの修正も不要。

### v1.22.7の検証を再利用する範囲

下の記録は元の対象SHAに対する検証根拠として保持する。現在の候補へ自動的にPASSを
付与しない。今回、取得したmainの固定候補 `587e4023d2582d85677ac6410b73dfbd0745e9e5` で
v1.22.7との次のファイルのgit差分がないことを再確認した:
`firebase/firestore.rules`、`firebase/firestore.indexes.json`、
`data/schemas/project.schema.json`。

その範囲ではRules境界・indexes・保存schemaの既存根拠を再利用できる。この固定候補では
`web/src`の差分も直接確認し、App/Header/InformationDialog/mainの名称・起動エラー文言のみで、
認証・Sync・削除/再登録・Local保存・Legacy adapterの実装に変更がないことを確認した。
したがって旧アプリ＋同一新Rulesの根拠を再利用し、候補側もこの差分確認を追加根拠にできる。
未変更のSDK/Emulator 86件を一律に再実行する必要はない。候補別記録にはこの比較結果と
元検証・制約への参照を残し、別候補で該当実装に差分があればその差分に必要な確認だけを追加する。
公開前の候補build/CIと既存の実origin受入は継続する。このソース比較とツールのmockテストは、
実Google認証・本番受入を完了した証拠ではなく、今回PASSの本番用移行記録は作成していない。
採用候補を変えたら再比較する。

## 過去の検証根拠: v1.22.7 の Rules / Pages 切替（2026-10-14 基準）

この手順は **実施する対象・回数・停止/再開を別途承認した後だけ** 使用する履歴手順である。
固定候補の Rules そのもの、Auth/IAM/indexes/TAF/DNS、旧サーバーと移行 URL は変更しない。
旧 `--rules-transition-v1227` フラグは廃止済みであり、今後の実行には上の候補別 `--rules-transition` 記録を使い、実対象 project/SHA/hash に照合する。

| 固定項目 | 値 |
| --- | --- |
| 現行アプリ v1.20.1 | `a4de2a226dfa205b8be42fb62a710a1b06271ed8` |
| 候補アプリ v1.22.7 | `e0ad634a8fab2ed48310f48b08c4ec3961cad14b` |
| Firebase project / release | `navmate-prod` / `cloud.firestore` |
| 変更前Rules SHA-256（UTF-8元バイト） | `f27ee41870413f48b9ac0da609350cac3b3cc3d2d3a4fa0d30772b3312865246` |
| 変更後Rules SHA-256（UTF-8元バイト） | `574725b83fc0d0bca5df7311b970f97aeaaae068524eb1343bdc3912973757d8` |
| 事前確認済み旧ruleset | `projects/navmate-prod/rulesets/688d5522-783a-452c-bbaf-7981748d3ef0` |
| Pages / origin | `navmate` / `https://navmate.yuto24.com` |
| 維持する移行URL | `https://navlog.yuto24.com` |

以下の検証結果が対象とするのは、この旧→新の一方向だけ。他候補へは上の差分確認を記録する。
Rulesの空白/改行を含むhash違い、indexes/Project schema差分は許可しない。

### 再利用する検証と残る保証

2026-10-14の固定SHA検証・GPT-6 Astra独立レビューを引き継ぐ。旧/新アプリ＋新Rulesの
通常保存/同期、別所有者拒否、cleanup中断/retry、offline端末再接続、明示再登録後の世代分離、
旧Legacy adapterによる200 ProjectとLast Calculationの引継ぎを合成データで確認した。
検証は既存Rules/auth/sync unit 46、切替/復旧の観測11、Chromium SDK 3、旧版タブ1、
Legacy Python 25（計86）とLegacy移行5状態。実Google認証・実機・本番受入とは区別する。
旧版タブは削除後もLocalコピーを表示し続ける。Remote writeは拒否されるが、全端末の
即時Local消去は保証しない。DELETING中はcleanup read/deleteを許可する。

同一所有者が手作りrequestで過去accountIdまたは別v1形式IDから旧保存先を再開できる限界は
[後続Issue #262](https://github.com/Yuto-24/AutoNavLog/issues/262) へ分離した。
通常の削除・再登録は成功しており、他所有者のデータ取得や普通の旧タブによる自動復活を
示す再現ではない。本人の任意requestに対する全履歴非再利用保証は残件であり、ユーザー合意に
より今回の公開条件にはしない。候補Rulesを黙って修正しない。

### 1. 排他・停止・変更前の読取り

cleanなレビュー済みtooling checkout、既存認可、固定旧/新SHAを用意する。最新版mainの
アプリへ候補を置換しない。public config、live app/Pages ID/full inventory、Legacy版と
移行URL、repo/env variables、workflow、現Rules releaseを実施直前に読み直す。
読取りがUNKNOWNまたは想定外なら停止する。新しいlogin/scope/IAM変更で補わない。

別operator/Dashboard/manual dispatch/uploadを停止窓から除外し、別途承認された
`STATIC_AUTOMATION_ENABLED=false` を1回変更・read-backする。`STATIC_APPROVED_SHA` は旧SHAを
維持する。queued/running/waiting runとPages deployがidleであることを完全inventoryで確認する。
workflowはactiveを維持する（prepareが要求する）。後のpublishがdisableを行う。

RulesはFirebase Rules APIのrelease GET→指定ruleset GET→release GETを行い、同じproject、
前後release完全一致、1ファイル `firebase/firestore.rules` の元バイトhashが変更前値であることを
確認する。旧ruleset IDだけでrollback安全とは扱わない。既に候補Rulesが適用済みなら再deployせず、
既存の反映記録と正確な変更後hashを照合して次段階へ進む。未知のRulesは上書きしない。

### 2. Rules反映（外部操作・別途承認）

新規privateな専用directoryへ固定候補のRulesを抽出し、hashを確認する。以下はローカル準備例:

```sh
rules_directory="$(mktemp -d /tmp/autonavlog-v1227-rules.XXXXXX)"
mkdir "$rules_directory/firebase"
git show e0ad634a8fab2ed48310f48b08c4ec3961cad14b:firebase/firestore.rules \
  > "$rules_directory/firebase/firestore.rules"
sha256sum "$rules_directory/firebase/firestore.rules"
```

本番反映は **Firebase Rules APIだけ** に限定する。汎用Firebase CLI deployは暗黙のAPI有効化や
default DB作成を行い得るため、このRules専用の承認で呼ばない。既存の対象Rules更新認可だけを
使用し、権限不足やAPI拒否は停止する。新login/scope/IAM/API有効化/DB作成は行わない。
ローカルの別Firebase project設定やweb/.env.localは流用しない。indexesは反映しない。

別途承認された外部操作は次の2段階。tokenは既存の安全な環境経由で渡し、値を引数/ログへ出さない。

1. [Ruleset create](https://firebase.google.com/docs/reference/rules/rest/v1/projects.rulesets/create):
   `POST https://firebaserules.googleapis.com/v1/projects/navmate-prod/rulesets`。
   request bodyは `source.files` を1要素とし、`name="firebase/firestore.rules"`、
   `content`は上でhash確認したファイルの元バイトをUTF-8 decodeした全文とする。
   応答の同project新ruleset名を保存し、そのrulesetをGETして正確なsource hash/filenameを確認する。
   これはruleset作成だけであり、稼働releaseはまだ変更しない。失敗/UNKNOWNで自動再POSTしない。
2. 旧releaseを再GETして事前記録と完全一致することを確認後、
   [Release patch](https://firebase.google.com/docs/reference/rules/rest/v1/projects.releases/patch):
   `PATCH https://firebaserules.googleapis.com/v1/projects/navmate-prod/releases/cloud.firestore`。
   bodyは `{"release":{"name":"projects/navmate-prod/releases/cloud.firestore",`
   `"rulesetName":"CREATED_AND_VERIFIED_RULESET_NAME"},"updateMask":"rulesetName"}`。
   placeholderを直前に作成・検証した同project名へ置換する。このPATCHが稼働Rulesの変更点。
   releaseが404や変化中なら新releaseを作らず停止する。自動retryや旧Rules復元はしない。

RulesとPagesは原子的に同時更新できないので **Rulesを先に反映** する。
旧アプリ＋新Rulesの通常保存は事前に検証済み。旧サーバーや移行受付は停止しない。

### 3. 反映後の読み取り照合とprepare

成功表示だけで完了にせず、同じrelease→ruleset source→releaseをGETする。新ruleset ID、
updateTime、変更後の正確なsource hash、前後release一致を記録する。失敗/UNKNOWNなら
Pagesへ進まず、追加deployを自動実行しない。`app_release` はRules反映を一切行わない。

workflow=active、automation=false、承認SHA=旧SHAで、上のprepare例に
`--rules-transition /private/path/transition.json` を付ける。候補Rulesが未反映ならprepareは止まる。
prepareはlive Rulesに加え、旧/新git sourceの元バイトhash、indexes/schema、fresh MSM、
純静的成果物、build/E2E、独立inventory、Pages target/idleを検証する。
plan.jsonのsnapshotとprepare-status.jsonへrelease/source hash/検証記録の`rules_receipt`を保存する。
review済みplan hashを明示して承認する。30分超過・tooling/設定/Rules driftは新規prepareが必要。

### 4. Pages公開・機械検証・承認SHA更新

同一固定SHA・tooling・オプションで上のpublishを承認回数だけ実行する。scriptはworkflowを
disableし、idle確認後にfresh成果物を再生成して公開する。prepare成果物を再利用しない。
canonical inventory/headers/hash/404、MSM freshness/coverage、Pages ID/commit/config、
Rulesの前後照合を維持し、すべて成功した後だけ `STATIC_APPROVED_SHA` を候補へ更新する。
publish時にオプションを外す、先に承認SHAを変える、MSM-only workflowへ候補を流す操作は禁止。
publishはworkflowをenableへ戻すが、事前停止を必須としたのでautomation=falseを保持する。

### 5. 実受入後の定期再開

旧タブを閉じ新版を再読込みする案内を用意する。未同期Localを持つ端末へstorage消去を
指示しない。削除済み旧Localを新世代へ自動取込しない。配信するUI文言は [ui_copy_review.md](ui_copy_review.md) に従って確定する。
実Google認証、2端末保存/同期・削除retry・旧端末再接続・再登録・Legacy移行、実機Safariの
受入を別途承認された専用試験アカウントと合成Projectで実施する。現ユーザーデータで試験しない。
受入成功、canonical候補SHA、Rules source、workflow/variables/idleを再確認した後だけ、
別途承認された `STATIC_AUTOMATION_ENABLED=true` を変更・read-backする。元がfalseなら
勝手にenableしない。期限を跨ぐschedule受入は定期再開操作と別に記録する。

### 変更済み状態の記録と復旧

Rules更新前にprivateな `rules-update-status.json` へ操作時刻、project、旧release全体、
変更前/後source hash、停止前/停止後automation/workflow、Pages ID/SHAを保存する。
Ruleset POSTとRelease PATCHを別eventにし、それぞれwrite直前に `UNKNOWN` / `ATTEMPTED` を
記録する。新ruleset GET成功で作成eventだけを `CONFIRMED` とし、稼働Rulesはまだ未変更と扱う。
Release PATCH後のGETで正確な候補を確認した場合だけrelease変更を `CONFIRMED` にする。
未試行eventは `UNCHANGED`。同じ記録へPOST/PATCH各回数と作成ruleset名を保存する。
timeout、Ctrl-C、拒否応答だけで未変更とは決めない。操作回数と新ruleset ID/updateTimeを記録する。
この外部記録とapp_releaseのplan／両statusを同じ作業の証拠として保管する。

| 中断段階 | 判別と対応（必要な追加操作は別途承認） |
| --- | --- |
| Rules反映前 | 外部記録の未試行を確認。Pages/SHAも旧版のままなら停止理由を修正する。 |
| Rules反映中/後、Pages前 | Rulesが候補へ変わった可能性をGETで判別。新Rules＋旧アプリのまま停止可能。旧Rulesへ自動復元しない。 |
| Pages upload/verify | publish-statusのproductionがUNKNOWN/CONFIRMEDか、実Pages ID/releaseで判別。承認SHAは更新前の可能性がある。 |
| 承認SHA更新/再開 | journalのATTEMPTED/UNKNOWNとvariables/workflow read-backを照合し、必要な操作だけを判断。automationは実受入までfalse。 |

候補が利用者へ到達した、またはlifecycle/世代別writeの有無がUNKNOWNなら、
旧Rules/旧アプリへの一般rollbackは行わない。旧Rulesは削除済みデータの再read・旧Localの
再アップロードを許可し、旧アプリはv2データを開けずcleanup retryもできない。
新Rulesと世代管理を保持するforward fixを原則とする。候補公開前でも本人requestで親recordを
writeできるため、単にPages未公開という理由だけで旧Rules復元を安全と扱わない。
LegacyのNAVMATE_ACTIVE markerを手で戻したり、削除済みデータを旧backupから再移行しない。

公開時の承認対象は、固定候補/source、Rules反映回数、Pages公開とreview済みplan hash、
automation停止/再開、workflow disable/enable、機械検証後の承認SHA変更、専用試験データの
本番write/不可逆削除、障害時の停止/forward fixを明示する。merge・旧サーバー停止・新認証・
権限変更はこの手順に含めない。

## Acceptance still requiring production authorization

Repository verification proves build/gate logic, not remote operation. Activation must
record: environment protection and existing Pages credentials, static-only target/identity
checks, notification delivery, at least two successful scheduled renewals across the old
catalog expiry, canonical catalog/payload continuity, and controlled same-origin rollback
with scheduler paused and saved Local data retained. Update #123 and parent #116 only
with those results; do not mark the production automation gate complete from local tests.
Optional Free/Spark/shared-usage acceptance is deferred to #281 and remains UNKNOWN;
it does not block the above #123 acceptance or #146 retirement.
It does not authorize paid processing, automatic upgrades or billing activation.

## Unattended collection investigation (historical #123 work, now #281)

The [2026-10-22 unattended-readiness audit](evidence/issue-123/unattended-readiness-2026-10-22.md) is historical evidence only. Its then-current monitor, publication, authentication and approval statuses were superseded by the October 23 policy and later #123 acceptance. The quota verification fixes are tracked by #281; this record does not reinstate quota-monitoring as a production or retirement gate.


The [October 4 decision](https://github.com/Yuto-24/AutoNavLog/issues/123#issuecomment-5972103619)
defined unattended collection instead of periodic manual `STATIC_QUOTA_REPORT` renewal.
Those quality requirements now belong to #281; the October 23 policy above removes them
from retirement prerequisites. **Complete unattended collection is not implemented or
accepted yet.** Only the separately opted-in quota job calls the collection gate.
Native mappings and live verification of Google federation remain incomplete. Probes and schema
examples are diagnostic tools, not acceptance or activation authorization. September
evidence is historical only.

`python3 scripts/static_ops/probe_providers.py` performs bounded, read-only API
capability probes for Cloudflare, Google and GitHub. It does not read an old report,
construct a schema-v2 report, refresh any observation/limits timestamp, or authorize
publication. It always exits 1 with `status: BLOCKED`, including when every endpoint
is reachable. It continues independent probes after failures. JSON output contains
fixed check names/status codes and unresolved evidence requirements only; no response
body, token, account identifier, private repository name, usage quantity, SKU, amount,
or owner-wide billing row is logged or saved. The request window uses UTC for Workers
and GitHub, and Pacific local midnight for Firestore (including DST).

Run it only with already authorized read credentials supplied through the environment:

- `STATIC_CLOUDFLARE_READ_TOKEN`: scoped to the target account; read access to Pages,
  subscriptions and Analytics. This is separate from the Pages deployment token.
- `STATIC_GOOGLE_ACCESS_TOKEN`: an existing short-lived access token authorized to read
  project billing state and Cloud Monitoring. The probe neither creates nor renews tokens,
  enables APIs/billing, changes IAM, nor configures OIDC. See the separate
  [quota monitoring identity](#quota-monitoring-identity) for Actions.
- `STATIC_GITHUB_READ_TOKEN` uses existing `Plan` read permission for personal monthly usage
  reads and existing `Actions` read permission for target repository cache and artifact reads.
  The full local viewer prefers `STATIC_ACTIONS_READ_TOKEN` for its two cache GET requests
  when set, falling back to `STATIC_GITHUB_READ_TOKEN` when unset. Artifact lookups with
  `--details` use `STATIC_GITHUB_READ_TOKEN`. Do not reuse a personal billing-only credential
  in the general viewer. `GITHUB_TOKEN` must not be assumed to read owner billing.
  Organization billing is not supported.
- The existing four scope variables: `CLOUDFLARE_ACCOUNT_ID`,
  `VITE_FIREBASE_PROJECT_ID`, `GITHUB_REPOSITORY_OWNER`, `GITHUB_REPOSITORY`.

The tool has no write endpoints, configurable hosts, raw export option, or credential
CLI arguments. Redirects are rejected, responses are bounded to 8 MiB, requests to 40,
and the collection time budget to 180 seconds (an in-flight socket read can take up to
15 additional seconds). Offline fixtures verify transport failure/redaction and negative cases;
they are not recordings of actual account responses.

### Quota monitoring identity

The owner approved the read-only monitoring identity for [#281](https://github.com/Yuto-24/NavMate/issues/281)
on 2026-12-28 at 00:38 JST. The dedicated [Workload Identity Federation](https://docs.cloud.google.com/iam/docs/workload-identity-federation-with-deployment-pipelines)
pool is separate from release automation. The provider requires both numeric GitHub
[repository and owner IDs](https://docs.github.com/en/actions/reference/security/oidc),
the repository name, the exact `static-monitor.yml` workflow reference on `main`,
a GitHub-hosted runner and a schedule or workflow dispatch event. Only the mapped
repository subject may impersonate the monitoring service account through this pool.
`STATIC_QUOTA_GOOGLE_PROVIDER` and `STATIC_QUOTA_GOOGLE_SERVICE_ACCOUNT` are
repository variables containing identifiers only. The quota job alone requests
`id-token: write` in this workflow. The pinned auth action requests a ten-minute
access token for the collection step without writing a credentials file.

The project role grants only `resourcemanager.projects.get`, `firebase.projects.get`,
`datastore.databases.list`, `monitoring.timeSeries.list`,
`monitoring.metricDescriptors.list` and `serviceusage.services.use`.
[Listing databases](https://docs.cloud.google.com/firestore/docs/reference/rest/v1/projects.databases/list)
requires the datastore OAuth scope. IAM grants no document access or write permissions.
The [manual run](https://github.com/Yuto-24/NavMate/actions/runs/52445651673#summary-162239131620)
verified token issuance on `main`. This does not establish API access or scheduled
execution. Do not extend the trust to a PR branch or grant a local user impersonation
for testing.

On 2026-12-28 JST the owner's CLI confirmed billing was disabled. The same lookup
with the monitored project as the [quota project](https://docs.cloud.google.com/docs/quotas/set-quota-project)
returned HTTP 403 `SERVICE_DISABLED` for the Cloud Billing API.
On 2026-12-29 JST, the owner approved enabling the Cloud Billing API with billing
kept disabled, and the [manual run](https://github.com/Yuto-24/NavMate/actions/runs/52543700289)
confirmed the Spark plan. Firestore Monitoring requests continued returning
HTTP 403 because Monitoring API reads require an active billing consumer.
On 2026-12-31 JST, the owner approved routing only Cloud Monitoring API usage
to a dedicated, billing-enabled Google Cloud consumer project while keeping
the monitored Firebase project on Spark.

To configure this setup, enable the Cloud Monitoring API on the dedicated
consumer project and grant `roles/serviceusage.serviceUsageConsumer` to the
existing monitoring service account there. Retain its existing permissions on
the monitored Firebase project. Set the dedicated project ID as the repository Actions secret
`STATIC_QUOTA_GOOGLE_CONSUMER_PROJECT`, injected solely into the
monitoring collection step to mask the ID in public workflow logs.

The consumer project setting is restricted to `timeSeries` and
`metricDescriptors` requests for the monitored project. The same project,
invalid IDs and other projects are rejected. The alternate consumer project
is never used for non-Monitoring Firebase, Billing or Firestore API requests.
Cloud Monitoring reads include the first million returned time series per
billing account per month at no charge; see
[Cloud Monitoring pricing](https://cloud.google.com/products/observability/pricing).
On a billing HTTP error the monitor can still check usage for a verified single
free-tier database. It excludes those observations from verified evidence.
The plan, remaining quota and overall status cannot pass on this basis.

The quota job no longer requests Actions read permission or personal GitHub credentials.
Never paste credentials in chat, logs or artifacts. If Google
authentication fails after checkout, the other checks still run and the job fails.
The existing opt-in, schedule and publication settings are unchanged.

### Cloudflare read-only probe setup and dispatch

For read-only Cloudflare capability checks, store the account-scoped read token (Pages Read, Account Analytics Read, Billing Read; separate from `CLOUDFLARE_PAGES_TOKEN`) in repository **Settings > Secrets and variables > Actions > New repository secret** as `STATIC_CLOUDFLARE_READ_TOKEN`. Never place it in Variables, commit it, or pass it via workflow inputs.

The manual-only `.github/workflows/static-provider-probe.yml` workflow (merged in #232 because GitHub requires `workflow_dispatch` on the default branch) uses repository variable `CLOUDFLARE_ACCOUNT_ID` and has no environment binding, so check for shadowing environment secrets without reading their values. Run it on GitHub-hosted Ubuntu runners with the exact 40-character `reviewed_sha` (verified against `github.sha` before checkout) and target probe (`cloudflare_pages_projects`, `cloudflare_subscriptions`, `cloudflare_worker_invocations`, `cloudflare_worker_settings`, `cloudflare_pages_target`, or `cloudflare_billable_usage`). Even reachable endpoints return `BLOCKED` and exit 1: this diagnoses capability only and never establishes Free-plan/quota acceptance or prints raw billing rows.

Select `cloudflare_billable_usage` for one [v2 usage GET](https://developers.cloudflare.com/api/billing/usage/methods/get-account-usage-v2/).
The default period is the current month through today. The check verifies the
account and shape of returned usage records. It emits only a fixed diagnostic
status. The response does not establish current quota coverage or costs.
This request runs only when explicitly selected.

Local subscriptions and usage checks returned HTTP 403 using a different credential from
Actions. Historical runs shared variable names without guaranteeing identical tokens or
permissions. [Run 51985270677](https://github.com/Yuto-24/NavMate/actions/runs/51985270677)
reached [subscriptions](https://developers.cloudflare.com/api/accounts/subscriptions/methods/get/) as `reachable_not_evidence`.
[Run 52126161407](https://github.com/Yuto-24/NavMate/actions/runs/52126161407) returned HTTP 403 on
the [restricted v2 endpoint](https://developers.cloudflare.com/api/billing/usage/methods/get-account-usage-v2/).
Both paths require [Account Billing Read](https://developers.cloudflare.com/billing/understand/billing-permissions/) for read-only access.
The probe discards HTTP error bodies. Check account scope, IP limits, expiry
and v2 eligibility before any authorized probe.

Check existing `Account > Billing > Read` permissions under `My Profile > API Tokens` or
`Account Settings > Access management > Account API tokens`, and do not grant additional
permissions when it is already present. A 403 rejection on the restricted v2 endpoint does not
by itself prove that Billing Read is missing. Standalone billing history diagnostics also
require the same read-only permission.

References: [GitHub repository secrets](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets),
[manual workflow/default-branch requirement](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow).

### Responsibility split for remaining evidence work

API selection, parsing, aggregation, pagination, clock handling and evidence semantics are engineering responsibilities, whereas the operator approves least-privilege credential/IAM/OIDC/secret changes, live monitor acceptance, and recurring publication activation. Within follow-up #281, unattended operation, zero cost, strict failure on unknown evidence, the outbound exception and publication warning behavior retain the requirements defined by #123/#230 without blocking catalog monitoring or legacy retirement.
If research establishes that a requirement cannot be met with supported, zero-cost,
unattended access, report that conflict with evidence. Do not invent a weaker policy,
paid dependency, periodically renewed manual report or extra unobservable exception.
There is no request now to choose an API or reinterpret evidence semantics.

**Actual account access needed to verify facts (no credential setup in this task):**

| Scope | Read capabilities to verify | Facts that public documentation cannot prove |
| --- | --- | --- |
| Target Cloudflare account | Pages Read, Account Analytics Read, and the subscriptions endpoint's billing-read capability (`#billing:read` in the official schema); verify token support and precise grants before proposing setup | Current subscriptions/Free status, account-wide build coverage, Workers data/coverage and no-data meaning for this account |
| Target Firebase/Google project | `resourcemanager.projects.get`, `monitoring.timeSeries.list`, `monitoring.metricDescriptors.list`; `datastore.databases.list` and `firebase.projects.get` for identity/free-database checks | Current billing state, active Firebase identity, free database identity, real operation/storage series and whether outbound counters/audit surfaces are available on Spark |
| GitHub personal owner Yuto-24 and target repository | Personal-user `Plan: read` for `/users/{username}/settings/billing/usage`; repository `Actions: read` for cache usage and storage limit | Actual product/SKU/unit/gross/discount/net rows; owner-wide artifact/Packages pool coverage; personal spending/payment controls; accrued repository cache charges |

Tokens need only be made available through an approved secure mechanism, never chat or
tracked files. Account-wide billing responses must remain private and in memory; the
existing probe intentionally returns only fixed statuses. Owner-wide read visibility is
needed to evaluate the shared allowance, not permission to disclose its constituent rows.
The Google token also needs appropriate read OAuth scopes; project billing supports
`cloud-billing.readonly`, Monitoring supports `monitoring.read`. An existing short-lived
token is useful for investigation but does not establish unattended renewal.

**Technical findings and remaining engineering work:**

| Evidence | Finding from authoritative documentation / engineering action |
| --- | --- |
| Cloudflare plans and Pages builds | Inspect subscriptions and all account Pages projects/deployments with complete pagination. Establish retention/deletion coverage before treating deployment-history enumeration as an authoritative monthly build total. Direct Upload and skipped Git deployments are not builds. The documented subscription schema exposes billing-read access; actual least-privilege token eligibility needs account verification. |
| Workers requests | Cloudflare's metrics documentation excludes WAF/security-blocked requests from invocation totals and distinguishes cached subrequests. Therefore invocation analytics alone does not prove the existing all-account cached/rejected quota contract. Resolve which rejections count against provider quota and compare the account's quota surface; do not silently change scope or interpret an empty response as zero. |
| Firebase plan and Firestore operations/storage | Public documentation now identifies `document/read_ops_count`, `write_ops_count`, `delete_ops_count` and `storage/data_and_index_storage_bytes`, on `firestore.googleapis.com/Database`. Use the [project selector](https://docs.cloud.google.com/monitoring/api/v3/filters) and validate returned resource labels. See [local quota inspection](#local-quota-inspection-281) for the observed label and unit differences. Complete daily coverage remains unverified. The Usage dashboard is an estimate, not an exact billing ledger; #230 already preserves that limitation. No new user policy decision is needed for this documented limitation. |
| Firebase billing/plan interpretation | Google defines `billingEnabled=false` as no open billable account; Firebase documents downgrade to Spark when its billing account is unlinked or closed. These establish a technical inference after active Firebase project identity is verified, rather than asking the operator to define Spark semantics. The diagnostic probe reports only the billing flag. The native collector combines that flag with an ACTIVE Firebase project and the explicit free-tier database identity; the resulting Spark fragment is not an all-provider plan report. |
| Firestore outbound | The inspected Firestore metric reference does not list a monthly outbound-byte counter. That alone is not proof of provider-unobservable status for this project. Check current Firebase Usage, Monitoring and Quotas using approved read access; only their combined, current configuration finding can support the existing exception. Errors/missing series never qualify. |
| GitHub storage/shared allowance/cache | Use documented billing Usage/Usage Summary and separate cache usage/configuration endpoints; resolve actual SKU/unit/period and complete coverage privately. Net zero does not prove that discounts came from included allowance. The published Budget REST API inspected is organization-scoped, not a verified personal-account spending-control endpoint. No supported personal allowance/control source has been verified yet; this is an unresolved technical/access limitation, not a request for the user to invent one. |
| Official limits | `verify_limits.py` now checks reviewed current public table columns and affirmative clauses, recording source, retrieval time and content digest only after all sources pass. Only successful semantic checks may renew `limits_checked_at`; HTTP success or a digest alone is insufficient. Unexpected clauses/values fail closed for review. Parser/source selection is delegated engineering work, not an outstanding user decision. Release-time review and the existing 31-day bound remain. |

Sources inspected:
[Cloudflare OpenAPI](https://github.com/cloudflare/api-schemas/blob/main/openapi.json),
[Workers metrics](https://developers.cloudflare.com/workers/observability/metrics-and-analytics/),
[Cloud Billing project state](https://docs.cloud.google.com/billing/docs/reference/rest/v1/ProjectBillingInfo),
[project billing permission](https://docs.cloud.google.com/billing/docs/reference/rest/v1/projects/getBillingInfo),
[Firebase plan transitions](https://firebase.google.com/docs/projects/billing/firebase-pricing-plans),
[Firestore metrics](https://docs.cloud.google.com/monitoring/api/metrics_gcp_d_h#firestore),
[Firestore usage limitations](https://firebase.google.com/docs/firestore/monitor-usage),
[Monitoring permissions](https://docs.cloud.google.com/monitoring/access-control),
[GitHub usage](https://docs.github.com/en/rest/billing/usage),
[GitHub budgets](https://docs.github.com/en/rest/billing/budgets), and
[GitHub cache configuration/usage](https://docs.github.com/en/rest/actions/cache).
The observed GitHub UI `$0.02` remains **not a confirmed charge** until the actual
product/SKU/gross/discount/net and shared-allowance evidence is resolved.

### Prepared validation boundary

The [2026-10-07 Workers diagnosis](https://github.com/Yuto-24/AutoNavLog/actions/runs/37619943920)
ran reviewed SHA `1b97d419566e7aa000a375092af829c9bdbff05d`, passed the identity
guard, and returned `invocations_empty` with BLOCKED / exit 1. This means exactly
one account result and an empty `workersInvocationsAdaptive` list, not zero requests.
The fixed query covered `2026-10-07T00:00:00+00:00` through
`2026-10-07T12:17:37.572613+00:00`, with only the account and time filters, `limit: 1`,
and `sum { requests }`; no script/status/dimension filter was requested. No September
or October 1–3 observations were queried. Missing/error/malformed responses and an
explicit numeric zero remain distinct; even a valid nonempty response never produces
quota evidence. Probe input times are normalized to UTC before the day boundary.

[Workers metrics](https://developers.cloudflare.com/workers/observability/metrics-and-analytics/)
exclude requests blocked by security features and distinguish cached subrequests.
The [GraphQL sampling contract](https://developers.cloudflare.com/analytics/graphql-api/sampling/)
permits estimated results for Adaptive datasets. Neither the empty result nor a
nonempty estimate proves complete quota accounting, plan, disabled billing, or a
particular cause for the empty list. The
[Workers query example](https://developers.cloudflare.com/analytics/graphql-api/tutorials/querying-workers-metrics/)
describes general history ranges, but
[account-specific node limits](https://developers.cloudflare.com/analytics/graphql-api/limits/)
must be checked before relying on a range; the probe did not establish those limits.

The read-only `cloudflare_worker_settings` check performs one fixed GraphQL query for this account's
[`settings.workersInvocationsAdaptive`](https://developers.cloudflare.com/analytics/graphql-api/features/discovery/settings/):
`enabled`, `availableFields`, `maxDuration`, `notOlderThan`, `maxPageSize`, and
`maxNumberOfFields`. Evaluate these privately for `sum_requests` and the requested
UTC-day window using the same UTC normalization as the invocation check. It emits only
the first blocking fixed outcome: `dataset_disabled`, `required_field_unavailable`,
`query_limits_not_supported`, `window_not_supported`, or `settings_invalid`.
`settings_compatible_not_quota_evidence` means all inspected capabilities support that
query, never zero usage, Free plan, billing controls, sampling accuracy or complete
quota coverage. Account/HTTP errors remain separate fixed statuses. Native limits and
field names stay private. The outer result stays BLOCKED / exit 1.

The existing manual workflow accepts this check with the same reviewed-SHA guard and
step-scoped token. This single read consolidates dataset, required field, query-size,
retention and UTC-day-window checks; it does not rerun Pages, subscriptions or invocation
analytics. Read-only diagnosis using existing credentials is authorized; new credentials,
permissions and billing changes are not. If the permitted Codex connection cannot
dispatch, use the normal authenticated GitHub environment with the reviewed branch/SHA
and `check=cloudflare_worker_settings`, then share only run URL/SHA and fixed statuses.
Do not widen credentials, upgrade a plan,
generate traffic, or repeatedly query wider history to turn no-data into zero.

`cloudflare_inventory.py` validates private supporting inventory before any future
plan/quota mapping. The collector uses a shared budget of 40 requests and 180 seconds.
Ordinary collection checks Cloudflare subscriptions, Pages and Workers after Firebase.
The [public summary](#public-quota-summary-281) checks Workers and billing before
Pages pagination. It exposes only the two approved Cloudflare usage aggregates and
fixed states. Raw responses, contract rows, build configuration and environment
variables stay private. Successful inventory checks say
`inventory_validated_not_evidence`. They supply no plan or quota metric and never
renew `observed_at` or `limits_checked_at`.

- [Pages projects](https://developers.cloudflare.com/api/resources/pages/subresources/projects/methods/list/)
  and [deployments](https://developers.cloudflare.com/api/resources/pages/subresources/projects/subresources/deployments/methods/list/)
  have documented `page` / `per_page` inputs. The adapter requires explicit integer
  page/count/size/total-count/total-pages metadata, consumes every declared page,
  rejects duplicate IDs/names and observed count drift, and checks the final number
  of unique records against the declared total. Optional metadata being absent is
  an incomplete-evidence failure. Deployment project bindings and native timestamps
  are checked. Preview and skipped deployments are retained without converting them
  into build counts. Empty inventories cannot establish zero quota use. The
  [public summary](#cloudflare-observations-in-the-public-summary) reports
  separately how many starts it verified in retained records.
- [Subscriptions](https://developers.cloudflare.com/api/resources/accounts/subresources/subscriptions/methods/get/)
  documents optional response counts and now supports page selection. The existing
  strict collector accepts only an explicit, nonempty, complete first page; larger
  lists fail with `unsupported_subscription_pagination`. The monitoring request
  count has not been increased. Consumed
  contract fields must be present and correctly typed, even where the provider schema
  marks them optional. Native price, period, state, scope and rate-plan fields are
  preserved privately, not interpreted as a Pages/Workers plan or billing control.

These are conservative acceptance rules, not evidence that a live account returns
all required metadata. Even consistent pagination does not establish an atomic
snapshot or retention of deleted projects/deployments. The official
[Pages API guide](https://developers.cloudflare.com/pages/configuration/api/#deleting-old-deployments-after-a-week)
explicitly supports deleting old deployments, and the
[limits table](https://developers.cloudflare.com/pages/platform/limits/#builds)
specifies the monthly allowance without a deployment-to-quota accounting mapping.
The inspected contracts do not
define which retained deployment records equal monthly quota-charged builds, provide
a verified Pages/Workers product mapping for every subscription, or attest automatic
billing is disabled. `free`, zero price, `is_contract=false`, an empty subscription
list, or a reachable endpoint cannot substitute for those missing facts. The gate
therefore remains BLOCKED. Full inventory validation has offline fixture coverage only.

`quota(..., publication=True, collected=True)` validates all nine schema-v2 metric
structures, scopes, periods, freshness and billing constraints before returning the
existing `free-plans-only` publication result. It ignores numeric usage warning
thresholds, so valid TAF/Sync exhaustion does not interrupt MSM publication. Unknown,
incomplete, stale or malformed collection and nonzero billing still fail. This flag is
an internal validator mode, **not proof that collection occurred**. The legacy CLI and
plan-only migration interface remain diagnostic tools. The usage monitor uses
`collection_gate.py`, which always uses `collected=True`; it cannot fall back to that
legacy interface when collection fails. Static-only publication uses the separate gate above.

The gate assembles an in-memory report only when all required plans, per-plan
observations, seven metrics and three official-limit attestations are available in
ordinary monitor mode. The explicit legacy publication diagnostic retains nine
metrics and all four sources. It preserves
native observation timestamps and uses the oldest plan observation. Only the monitor
invokes it with step-scoped read credentials. Collection failure
stops the gate without consulting `STATIC_QUOTA_REPORT` or cached reports. Missing native
mappings still block healthy usage-monitor acceptance; periodic manual data entry cannot
satisfy that gate. Recurring publication still needs separate policy approval and live acceptance. Live failure-notification delivery and
same-origin rollback/Local retention have already been accepted in #123 and need not
be repeated for this implementation.

### Free-Tier Monitoring Evidence (2026-12-27 JST, cb9bd037)

Complete unattended collection remains unverified for [#281, free-tier monitoring](https://github.com/Yuto-24/NavMate/issues/281).

- **Cloudflare.** Diagnostics exited `BLOCKED` (`exit 1`) as designed. Existing workflow runs returned `reachable_not_evidence` for [Workers invocations #51985178633](https://github.com/Yuto-24/NavMate/actions/runs/51985178633), [subscriptions #51985270677](https://github.com/Yuto-24/NavMate/actions/runs/51985270677), and [Pages projects #51985335494](https://github.com/Yuto-24/NavMate/actions/runs/51985335494). The [worker settings #51985408584](https://github.com/Yuto-24/NavMate/actions/runs/51985408584) run returned `settings_compatible_not_quota_evidence`. Under [Cloudflare version retention](https://developers.cloudflare.com/changelog/post/2026-11-19-workers-pages-version-retention/), Cloudflare Pages applies default 30-day retention outside the latest 100 deployments and the current deployment. Early-month records can therefore be missing. Per [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/), Workers Caching cache hits count toward billing.
- **GitHub.** Anonymous cache `usage` succeeded. Personal billing `usage` and `usage/summary` calls returned 404 with GitHub CLI guidance to add the `user` scope, and `cache storage-limit` returned 402 requesting a payment method. No scope or payment method was added. Repository secrets contain no dedicated `STATIC_GITHUB_READ_TOKEN`.
- **Google.** The [monitoring identity](#quota-monitoring-identity) had not yet been configured. The #230 outbound exception requires a current Spark and billing-off finding plus checks of Usage, Monitoring and Quotas.

`verify_limits.py` verified all four official limit pages. Account billing and operational acceptance remain unverified.

### Public quota summary (#281)

The [December 28 decision](https://github.com/Yuto-24/NavMate/issues/281) covers
the `quota-monitor` Job Summary only. The job stays skipped without its own opt-in.
`collection_gate.py --summary` writes a fixed set of labels, numbers, UTC timestamps
and states to the summary.

無料枠監視の結果は GitHub Actions の Job Summary に出力します。取得可能な指標が公式無料枠の 80% を超えた場合は異常と判定し、終了コード 1 で終了します（80% ちょうどは正常です）。Firestore の読取・書込・削除・保存量は有効な値のみを判定対象とします。Cloudflare Pages は実消費が不明なまま確認済みビルド開始数の下限に基づき、Cloudflare Workers は正確な無料枠消費や適用プランが不明なままアカウント集計の参考値に基づき警報します。

Firestore 削除の NO_DATA、送信量、Cloudflare の未請求総額、確定請求書の記録なしといった既知の欠測は 0 と扱わず、欠測単独では異常にしません。一方、Spark プランかつ課金無効を確認できない場合、既存の取得異常、公式上限の検証異常、正額請求や明示的な有料契約がある場合は異常として扱います。アカウントの請求額や契約名は公開しません。

NavMate の無料枠監視および公開予定の Job Summary では、Cloudflare の契約情報を確認できない場合のうち、次の条件に限って固定理由付きの `UNKNOWN` とし、それだけで監視失敗にはしません。対象は、契約専用の API が HTTP 403 を返した場合、契約記録がない場合、公式仕様上省略可能な契約項目やページ情報が不足している場合、既存の1回の取得では契約一覧全体を確認できない場合、未対応のプラン識別子により判定できない場合、または更新周期の文字列が公式列挙外の場合です。

一方で、取得データの型不正・矛盾・重複、通信失敗、HTTP 429 や 5xx、無効な JSON、予算枯渇は引き続き異常として扱います。また、明示的な有料契約の観測や正額請求が確認された場合は、`UNKNOWN` が併存していても異常と判定します。既存の公式上限 80% 超判定、公開安全確認、認証・頻度・利用 API・課金は従来どおりです。なお、Job Summary を含む公開出力には、請求額・契約名・識別子を記載しません。

Cloudflare のアカウント契約一覧 API（[公式仕様](https://developers.cloudflare.com/api/accounts/subscriptions/methods/get/)）では、200 レスポンスに含まれる契約オブジェクトの全属性が任意とされています。そのため、NavMate 無料枠監視では空の契約オブジェクトを型エラーとせず、契約項目未取得を示す固定理由付きの `UNKNOWN` として Job Summary に記録し、それ単独では監視を失敗にしません。同一レスポンス内の他行に明示的な有料契約がある場合は従来どおり検出を継続します。一方、契約レコード自体の型違反、`frequency` の型違反、`state` の型・列挙違反、`rate_plan` の型違反、`externally_managed` / `is_contract` / `sets` の型違反については、引き続き項目ごとの固定理由付きで 異常 として扱います。いずれの場合も Job Summary には契約情報の実値・契約名・請求額・識別子を出力せず、80% 超の閾値、既存の公開制御、利用 API、認証、実行頻度、費用にも変更はありません。

Cloudflare の契約一覧取得（[公式資料](https://developers.cloudflare.com/api/accounts/subscriptions/methods/get/)）において、更新周期（`frequency`）に公式列挙以外の文字列が返るケースを実監視で確認しています。価格や契約状態から正額の有料契約を検出する目的に更新周期は不要なため、この文字列に限って Job Summary へ「契約更新周期不明」の固定理由付き `UNKNOWN` として記録し、それ単独では監視失敗にしません。一方で、`frequency` が文字列でない場合や、その他の不正型・列挙不正・HTTP 通信異常・明示的な有料契約や実課金・無料枠の 80% 超を検知した場合は、従来通り異常とします。更新周期の未確認は同じ行や他行の有料契約の確認を妨げません。なお、Job Summary 等には契約の実値・契約名・請求額・識別子を出力しません。`UNKNOWN` 単独であれば緊急対応は不要ですが、他の異常を伴う場合は通常の確認手順に従ってください。

The strict diagnostic and publication evidence contracts remain separate.

The [manual run](https://github.com/Yuto-24/NavMate/actions/runs/52445651673#summary-162239131620)
passed catalog and Google authentication checks. The quota job exited 1
as `BLOCKED` because required plan data was missing. The earlier summary cannot
identify each `UNKNOWN` cause. The private WSL monitor uses CLI credentials and
dedicated Cloudflare billing read access. Actions uses monitoring WIF and general
Cloudflare read access. Past billing HTTP failures alone cannot explain all
Firestore measurements being `UNKNOWN`.

- For Google `HTTP_403` responses the public summary maps a single
  [ErrorInfo](https://docs.cloud.google.com/apis/design/errors) matching type,
  domain and reason to a fixed category (service disabled, insufficient permissions,
  billing or insufficient scope). The JSON error code must be the integer 403.
  The optional `status` field must be `PERMISSION_DENIED` when present.
  For Cloud Monitoring responses to Firestore daily and storage queries,
  a single `google.rpc.ErrorInfo` with domain
  `googleapis.com` and reason `CONSUMER_INVALID` or `CONSUMER_SUSPENDED`
  maps to `利用側プロジェクト関連`.
  Only for these queries, explicit `PERMISSION_DENIED` with an omitted or
  empty `details` array allows an exact match on the entire `error.message`.
  Two documented [billing errors](https://docs.cloud.google.com/monitoring/api/troubleshooting)
  map to `課金関連`. They cover disabled billing and a billing check failure
  matching the exact requested project ID. One documented Google API 403 for
  [insufficient scopes](https://docs.cloud.google.com/tpu/docs/troubleshooting/trouble-tf)
  maps to `スコープ不足` (unconfirmed on these endpoints).
  Other messages keep `アクセス拒否` without implying missing IAM permissions.
  Nonempty `details` never use the message fallback.
  Ambiguous, malformed, oversized (over 16 KiB)
  or unrecognized responses remain `UNKNOWN (HTTP_403)`. Raw reasons, details,
  identifiers and credentials stay hidden.
- `SUMMARY_ONLY` measurements never enter the gate. Utilization rates stay
  `UNKNOWN` without a confirmed plan.
- Firestore shows the verified project's daily counts (Pacific time), storage and monthly
  outbound status. On a Google billing HTTP error, verified measurements remain available
  for display only. The plan and utilization rates remain `UNKNOWN`.
  On Firebase metadata or database listing HTTP errors, the summary can still show
  daily quota counts when the project, period, usage and matching limit series
  validate. Billing status remains visible if the database check fails. Disabled
  billing alone cannot establish Spark or utilization rates. Missing delete
  series stay `UNKNOWN (NO_DATA)` when the fallback query also returns no data.
  The [#230 exception](#collecting-provider-evidence) covers outbound only.
  It supplies no numeric estimate and cannot cover missing deletes or storage.
- GitHub usage, configuration and billing are outside the monitoring scope.
  A failed monitored-provider limit check leaves usage visible.
- Actions logs step environment variables. The existing Cloudflare read token must return
  a single account from [GET /accounts](https://developers.cloudflare.com/api/accounts/methods/list/).
  The runner [masks the ID](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-commands#masking-a-value-in-a-log)
  before the collection step receives it. Multiple accounts, a denied lookup or a mismatch
  with the configured account leave Cloudflare `UNKNOWN` while other providers continue.
  アカウントIDをマスクする1回と、先行するサービス確認の39回・180秒の
  上限は従来どおりです。最後のPages一覧取得だけに別の上限を適用します。
  [Cloudflare公式REST APIの上限](https://developers.cloudflare.com/fundamentals/api/reference/limits/)
  は1,200回/5分で、ほかの操作と共有されます。マスク1回と共有利用のための
  40回を差し引き、先行分も含めた通信回数を最大1,159回とします。
  Pages単独では最大300秒、先行処理の開始から最大450秒で終了し、
  既存の10分ジョブ内に公式上限の照合90秒と準備・終了60秒を残します。
  1応答8 MiB、1回15秒の上限は変更しません。既存のトークンで続けて
  checks [billing history](https://developers.cloudflare.com/api/accounts/billing/history/methods/list/)
  for a current UTC-month `paid` invoice with no outstanding balance.
  `NO_PAID_INVOICE` means no matching record. Neither a paid invoice nor a
  partial product observation establishes the account total or unbilled usage.

#### Cloudflare observations in the public summary

For [#281](https://github.com/Yuto-24/NavMate/issues/281), the owner authorized
two account-wide figures in this job only.
Pages は実消費が不明なまま確認済みビルド開始数の下限に基づき、
Workers は正確な無料枠消費と適用プランが不明なままアカウント集計の参考値に基づき警報します。
The monitor publishes no identifiers, project names, individual history or billing amounts.
It adds no endpoint, retry, storage, permission or scheduled run.

- **Workers.** The existing `workersInvocationsAdaptive` query returns
  `sum.requests` from UTC midnight to the displayed observation time (the query
  cutoff). The summary checks the selected account, both timestamps and a
  finite number between zero and `2^63 - 1`. It preserves fractional estimates
  and explicit zero. Missing or malformed results and UTC day changes yield
  `UNKNOWN`.
  [Adaptive sampling](https://developers.cloudflare.com/analytics/graphql-api/sampling/)
  and uncertain [cached and rejected request coverage](https://developers.cloudflare.com/workers/observability/metrics-and-analytics/)
  prevent using this figure to measure the 100,000-request daily allowance.
  The Free plan, billable count and utilization remain `UNKNOWN`.
- **Pages.** The lower bound counts distinct deployments with a verified build
  start this UTC month **in this run**. Direct Upload (`ad_hoc`), skipped and
  unstarted builds do not count. A partial scan shows a positive lower bound or
  `UNKNOWN`. It distinguishes validated rows without a confirmed start from
  a scan with no usable rows.
  Only a complete scan of retained records can show zero observed starts. A UTC
  month change discards the figure. Deleted or unseen builds and retry accounting
  leave actual consumption of the monthly 500-build allowance `UNKNOWN`.

Workersと請求書を確認した後、[Pagesのプロジェクト一覧とデプロイ一覧](https://developers.cloudflare.com/pages/configuration/api/)
をそれぞれ10件・25件ずつ取得します。プロジェクト一覧をすべて取得し、
名前とIDの一意性を確認してから各プロジェクトの履歴を読みます。
現在Git連携されているプロジェクトを優先しますが、他のプロジェクトも
対象から外さず、各プロジェクトを交互に必要なページだけ取得します。
履歴の件数・ページ数が一致しない場合や不正な行がある場合は、
そのプロジェクトの後続ページを取得せず、受領済みの行だけを検証します。
公開監視では以前の800件・40ページによる早期停止を廃止し、必要な
ページ数・通信上限・期限に従って取得します。

Cloudflareの残り通信回数・更新までの秒数・制限の上限と期間に応じて、
最低0.25秒の間隔で通信します。通常の制限では残り40回を確保し、
小さい制限では40回を上限として10%（最低1回）を確保します。
制限情報を取得できない場合は1秒間隔とし、後続のヘッダーが欠落しても
前回確認した残数から消費分を差し引きます。不正な制限情報や共有利用
のために確保した残数への到達、HTTP 429では停止し、再試行しません。
APIの種類、認証、取得頻度、保存先、課金設定、公開判定は変更しません。

The [project list](https://developers.cloudflare.com/api/pages/methods/list/)
can also supply `latest_deployment` and `canonical_deployment`. A missing or
null deployment provides no evidence. The monitor checks each deployment
against its parent project ID and name, then applies the same UUID, trigger,
skip, timestamp and build-stage checks as for the normal list. The canonical
deployment must be production, even though the API example shows preview.
The monitor discards raw project pages and uses their observations only after
verifying the complete project inventory. These observations never change
which pages it reads.

Matching copies across these fields and the deployment list count once.
A repeated UUID within the normal list still interrupts that listing. The
monitor excludes a verified UUID if any bound copy has invalid history or if
copies disagree on project, environment, trigger, skip flag, creation time or
build start in the same scan. It compares times in UTC to nanosecond precision.
If two skipped records conflict, the scan is incomplete and cannot show zero.
A record without a verified project binding and UUID cannot invalidate another record.
A verified start found only in a project still counts, with partial coverage.
The summary never carries observations between runs.

The failure stage is `PROJECT_INVENTORY` or `DEPLOYMENT_INVENTORY`.
The [earlier run](https://github.com/Yuto-24/NavMate/actions/runs/53130925245)
used a single budget code and cannot identify which limit stopped the scan.
The [run after #834](https://github.com/Yuto-24/NavMate/actions/runs/53145355633)
exhausted the shared budget during deployment listing. Its summary cannot establish
whether any project record carried a usable build start.

| 診断コード | 意味 |
| --- | --- |
| `REQUEST_BUDGET_EXHAUSTED` | 合計通信上限に達したため停止。 |
| `REQUEST_DEADLINE_EXCEEDED` | 取得時間の上限に達したため停止。 |
| `PROVIDER_RATE_LIMIT_REMAINING` | 他の操作に残す通信回数に達したため停止。 |
| `PROVIDER_RATE_LIMIT_UNVERIFIED` | 通信制限の情報が不正または矛盾しているため停止。 |
| `HTTP_429` | Cloudflareが通信を拒否したため、再試行せず停止。 |
| `RESPONSE_TOO_LARGE` | 1応答が8 MiBを超えたため、その応答を破棄。 |
| `INVENTORY_OVERSIZED` | 公開監視以外で従来の40ページ・800件制限に達したため停止。 |

### Local quota inspection (#281)

The catalog and quota jobs remain independently enabled; this change does not alter
the opt-in setting.

Run `python3 scripts/static_ops/quota_view.py` from the repository root in a private
interactive terminal.
The command uses the existing target variables (`VITE_FIREBASE_PROJECT_ID`,
`CLOUDFLARE_ACCOUNT_ID`) and approved
read tokens (`STATIC_GOOGLE_ACCESS_TOKEN`, `STATIC_CLOUDFLARE_READ_TOKEN`).
The local viewer performs live queries, including official limit checks and provider reads.
It does not auto-read CLI profiles, import reports, or save results.
It exits with code 2 before querying in CI or non-TTY stdin/stdout environments.
It currently exits with code 1 after collection.
Use [`--details`](#manual-quota-details) for additional reads.
Keep all returned figures private.

For monitoring checks, `python3 scripts/static_ops/collection_gate.py` performs live queries
and prints redacted diagnostics.
When required evidence is missing, it reports `BLOCKED` with `quota_status` `UNKNOWN`.
It exits with code 1 and does not treat missing data as zero or success.

- The start and finish times are in JST. Firestore rows retain the latest native
  observation. Read and write subtotals cover only returned intervals. Missing intervals
  or unverified categories such as `NOT_FOUND` leave daily usage and remaining capacity
  `UNKNOWN`. Workers invocations are also for reference only.
- The viewer checks the official limits on each run. Only verified, matching counters
  show remaining capacity and warnings at 80% or above.
- The public `static-monitor` workflow never runs the viewer. On 2026-12-27 JST,
  [the scheduled run](https://github.com/Yuto-24/NavMate/actions/runs/52070012476)
  checked catalog freshness and skipped quota monitoring. Five consecutive catalog
  runs observed on December 26–27 were hours apart. GitHub documents possible
  [delays and dropped schedules](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule).
  Enabling the separate
  hourly job on main and verifying scheduled execution and
  [notification delivery](https://docs.github.com/en/actions/concepts/workflows-and-actions/notifications-for-workflow-runs)
  require operator approval. Check GitHub **Settings → Notifications → Actions**
  for failed workflow notifications. Verify the scheduled actor and the user who
  last changed the cron schedule or re-enabled the workflow. In **Actions →
  static-monitor → Summary**, inspect `quota-monitor` separately from the catalog.
  A skipped job cannot trigger a quota failure notification. Use the private
  viewer for details outside the [public quota summary](#public-quota-summary-281).

#### Manual quota details

Run `python3 scripts/static_ops/quota_view.py --details` on the same private terminal
for additional read-only requests. The scheduled monitor and publication workflows
never request this mode. It uses separate request budgets for each inventory.

- For the verified project and free database, [Cloud Monitoring](https://docs.cloud.google.com/monitoring/alerts/using-quota-metrics)
  reports Firestore quota consumption separately from document activity. The viewer
  uses `consumer_quota` and `ALIGN_SUM` on `quota/rate/net_usage` from midnight
  Pacific time through the last minute boundary minus the
  [four-minute visibility delay](https://docs.cloud.google.com/monitoring/api/metrics_gcp_p_z#serviceruntime).
  The table shows the aggregation end in JST. A matching daily `quota/limit`
  and verified free allowance are required to calculate the remaining difference.
  On a billing HTTP error, the viewer can still report quota consumption for the
  verified project while withholding the plan and remaining capacity.
  Missing series stay `UNKNOWN`. Do not add document subtotals to quota consumption.
- [Cloudflare Pages](https://developers.cloudflare.com/pages/configuration/api/)
  project and deployment pages use 10 and 25 entries respectively. The first
  response fixes the page count for each project. The viewer checks project
  identities again after pagination. It counts retained UTC-month build stage
  starts, skips, direct uploads and unclassified records. Deleted history is
  unavailable. A count of retained starts cannot establish the monthly bill.


**Read-only findings with local credentials, 2026-12-27 JST ([#745](https://github.com/Yuto-24/NavMate/pull/745)).**

- Firebase returned HTTP 403 without an explicit [quota project](https://docs.cloud.google.com/docs/quotas/set-quota-project).
  Setting `x-goog-user-project` only on the matching Firebase project request allowed
  the Spark checks to complete. Filtering Monitoring by `resource_container` returned
  HTTP 400. Filtering by project returned `project_id`. The collector validates
  exactly one of those labels plus database and location. When time series omit units,
  it checks type, kind and unit against the project's metric descriptors once per run.
  A later Cloud Billing request hit a per-minute limit (HTTP 429). On billing
  HTTP errors the local viewer could still inspect the active project's single
  explicit free-tier database. Plan and remaining quota stayed `UNKNOWN`. See the
  [current monitoring behavior](#quota-monitoring-identity).
  Storage was observable. Document reads and writes had gaps. The separate quota
  series provided daily reads and writes. Neither source returned deletes.
- Monitoring and Cloud Quotas exposed no matching outbound counter in the inspected
  project, including checks of Service Usage and the Firestore, App Engine and
  Datastore quota lists. [Firestore Usage](https://firebase.google.com/docs/firestore/monitor-usage)
  uses Monitoring data. The [later dashboard check](#read-only-billing-checks-281) did not establish
  a monthly counter or the #230 exception. Local credentials cannot renew themselves in Actions.
  The existing [Workload Identity Federation](https://docs.cloud.google.com/iam/docs/workload-identity-federation-with-deployment-pipelines)
  setup for releases excludes the monitoring workflow. Rules read access is
  insufficient. The [monitoring identity](#quota-monitoring-identity) is separate.
- Cloudflare Pages projects succeeded at `per_page=10` after HTTP 400 at 20.
  Deployment history exceeded the standard diagnostic budget. The local credential
  returned 403 on subscriptions and the restricted [billing usage API](https://developers.cloudflare.com/api/billing/usage/methods/get-account-usage-v2/).
  The [legacy usage endpoint](https://developers.cloudflare.com/api/billing/usage/methods/get/),
  [v1](https://developers.cloudflare.com/api/billing/usage/methods/get-v1/),
  [read-only cost query](https://developers.cloudflare.com/api/billing/usage/methods/query/)
  and spend policies also returned 403. The earlier Actions subscription probe
  used a different credential. Check Workers & Pages → Overview and Manage
  Account → Billing → Billable Usage with authorized account access.
  Account-level `workersOverviewRequestsAdaptiveGroups.count` and
  `workersInvocationsAdaptive.sum.requests` matched over the same UTC interval.
  Both measure invocations. Their agreement does not establish coverage of
  rejected requests.
- Both Linux and Windows GitHub CLI credentials returned 404 on personal
  monthly usage. The repository cache limit returned 402 on Linux. Both usage endpoints required the OAuth
  `user` scope in their response headers, with and without month parameters.
  Check personal Billing and licensing → Usage by SKU, Budgets and alerts,
  and repository Settings → Actions → General separately. The
  [REST reference](https://docs.github.com/en/rest/billing/usage) lists fine-grained
  Plan read access but the [automation tutorial](https://docs.github.com/en/billing/tutorials/automate-usage-reporting)
  specifies classic credentials. Neither HTTP status establishes a zero charge,
  the configured limit, or automatic spending prevention.

#### GitHub personal billing verification (#281)

On 2026-12-28 JST a temporary fine-grained token with only Plan read access
returned HTTP 200 for both the [personal usage report](https://docs.github.com/en/rest/billing/usage#get-billing-usage-report-for-a-user)
and the [summary](https://docs.github.com/en/rest/billing/usage#get-billing-usage-summary-for-a-user)
for the current UTC month. This account's results agreed with the REST reference.
The SKU-filtered quantity matched the corresponding unfiltered summary and the
sum of the matching usage records. No token was registered for unattended use.
The temporary test file from that check has been removed.
Future unattended monitoring will require a renewable scoped credential.

Run `python3 scripts/static_ops/probe_providers.py --check github_billing_usage` in an
existing approved environment only.
It uses `GITHUB_REPOSITORY_OWNER` and `STATIC_GITHUB_READ_TOKEN` to query only the current UTC
month `usage` endpoint.
It does not reproduce aggregates.
It prints redacted diagnostics and exits with code 1 even when reachable.
The local viewer queries the `usage/summary` endpoint for monthly usage alongside several
other reads.

The summary returned `gigabyte-hours` and the itemized report used `GigabyteHours`.
The private viewer accepts `gigabyte-hours` alongside `GB-hr` and `GB-hours`
for summary quantities. Missing rows remain `UNKNOWN`. The totals alone cannot
establish remaining shared allowance or future charge prevention.

#### Read-only billing checks (#281)

The 2026-12-28 JST console review used existing sessions. No new authenticated billing API
queries were made. Private dashboard aggregates cannot serve as unattended evidence. Run the
following checks only for an approved target with existing least-privilege access.

- **GitHub**
  Compute and storage allowances are independent. To verify monthly included Compute and
  remaining allowance, open GitHub Settings → Billing and licensing → Overview. For API checks,
  call
  [REST](https://docs.github.com/en/rest/billing/usage#get-billing-usage-summary-for-a-user)
  `GET /users/{username}/settings/billing/usage` and
  `/users/{username}/settings/billing/usage/summary` with the current `year` and `month` using
  personal `Plan` read permission. SKU totals, discounts, and net amounts do not prove remaining
  Compute, and API `discountAmount` values do not identify whether a discount comes from
  included allowance. Standard GitHub-hosted runners for private repositories share included
  allowance with sandbox compute and memory, while standard public repository runs stay outside
  included allowance
  ([plans](https://docs.github.com/en/billing/concepts/product-billing/github-actions)). The
  viewer labels standard public OSS runner compute outside the allowance. It does not show
  paid runner compute usage; check paid runner usage in GitHub billing separately. Storage and
  cache are shown as separate SKU summaries. Rounded storage figures and cumulative
  GB-hours use different units.

- **Cloudflare**
  Run `python3 scripts/static_ops/probe_providers.py --check cloudflare_billing_history`
  locally with `CLOUDFLARE_ACCOUNT_ID` and the dedicated
  `STATIC_CLOUDFLARE_BILLING_READ_TOKEN` (Billing Read only, target account only).
  Keep this credential in the private operator environment, never a public Actions workflow.
  The billing client accepts only this account's history GET and never falls back to another token. This standalone command sends one
  [billing history](https://developers.cloudflare.com/api/accounts/billing/history/methods/list/)
  `GET /accounts/{account_id}/billing/history?page=1&per_page=1` request and checks only the
  single-item response shape (invoice_id, amount or amount_remaining, amount_to_pay, currency, status,
  `occurred_at`). A matching sample returns `reachable_not_evidence` with exit code 1. The
  default probe, Actions and the viewer never request this sample. The private viewer's
  `--details` mode instead fetches complete billing history with 50 records per page,
  verifies pagination and unique event identifiers, and sums current UTC calendar-month
  charge amounts and remaining payable amounts separately per currency. The observed API also
  returns next_page instead of a total count and invoice records with amount_to_pay and
  amount_remaining but no gross amount. Invoice fields are aggregated separately; they
  are not a gross charge total. Other events are counted, not netted against charges or
  invoices. No invoice identifiers, hosted invoice
  URLs or raw responses are printed. Missing or changed pagination leaves the result unknown.
  An empty month does not prove zero current unbilled usage. Distinguish this current
  endpoint from deprecated `user/billing/history`
  ([legacy](https://developers.cloudflare.com/fundamentals/api/reference/deprecations/)) and
  restricted v2 usage endpoints
  ([usage](https://developers.cloudflare.com/api/billing/usage/methods/get-account-usage-v2/)).
  Line item amounts and unpaid balances do not confirm finalized invoice totals or payment
  state. The sample does not cover all pages or a specific period. HTTP 403 or missing data
  leave billing `UNKNOWN`. To confirm billed totals, reconcile date, currency, total, and status
  in Manage Account → Billing →
  [Invoices](https://developers.cloudflare.com/billing/manage/invoices/). Other periods, metered
  usage, and future charges remain possible.

- **Firestore**
  Firebase Usage showed a bandwidth threshold with a blank value. This confirms neither zero
  usage nor an overage. Whether blanks are plan-specific remains unknown. Seven-day rollups
  cannot backfill daily API counts. Earlier checks found no matching monthly counter. For the
  same project, compare Firebase Usage with
  [Monitoring](https://docs.cloud.google.com/monitoring/api/metrics_gcp_d_h#firestore)
  (`monitoring.metricDescriptors.list` for `firestore.googleapis.com/` and
  [`monitoring.timeSeries.list`](https://docs.cloud.google.com/monitoring/api/ref_v3/rest/v3/projects.timeSeries/list)
  for `consumer_quota` with service `firestore.googleapis.com`) and
  [Cloud Quotas](https://docs.cloud.google.com/docs/quotas/reference/rest/v1/projects.locations.services.quotaInfos/list)
  (`quotaInfos.list` with `cloudquotas.quotas.get`). The monitoring role does not include the
  Cloud Quotas permission. The [Spark](https://firebase.google.com/docs/projects/billing/firebase-pricing-plans)
  plan includes a [10 GiB monthly Firestore egress free tier](https://firebase.google.com/docs/firestore/quotas).
  Exact usage and remaining quota stay `UNKNOWN`. The documented
  [billing export](https://firebase.google.com/docs/firestore/pricing#network) needs a billing
  account. Linking one would upgrade Spark to Blaze. Do not link billing or change plans.
  Applying the #230
  exception requires confirming that Spark billing is off and that monthly outbound counters are
  absent across all three views for the current configuration. Blanks or HTTP 403 cannot
  establish this finding.

#### Unattended operation prerequisites

Keep unattended quota collection off until the required evidence is complete and activation is
separately approved. The temporary personal Plan read test file is already removed. For future
automated personal SKU collection, wait for later approval and isolate a dedicated Plan read
credential with expiration tracking and rotation. Compute headroom has only private
point-in-time Billing Overview checks, so never substitute routine manual entry.

First verify fail-closed and non-public behavior offline, then run one budgeted read-only check
on `main` after approval and confirm owner failure alerts. Keep catalog checks independent.
Required gaps still produce `BLOCKED`. Scheduled retries would repeatedly alert on known gaps.

### Native collection implemented so far

`python scripts/static_ops/collect_providers.py` now performs actual read-only collection
for the verified mappings below, using the same scoped environment variables and bounded
HTTP client as the probe. It always exits nonzero while the other required evidence is
unsupported. Its output is a fixed-status diagnostic summary, **not** a quota report.
No fragments, billing rows, project metadata or tokens are exported. It neither reads
`STATIC_QUOTA_REPORT` nor persists partial results for later reuse.

- Firebase identity: GET `firebase.googleapis.com/v1beta1/projects/{project}` requires
  an ACTIVE project and matching project ID/number; project billing must explicitly be
  disabled. Database listing must be complete, with one native database explicitly
  marked `freeTier=true`. An assumed default database, missing flags, unreachable
  locations, extra databases, or mismatched identity do not pass. These reads support
  the documented Spark inference, not a claim about every provider's billing controls.
- In `static-monitor`, `quota-monitor` uses the two [daily quota queries](#manual-quota-details)
  for the verified Spark project in place of three document activity queries.
  If the delete series is missing, the third query checks `delete_ops_count`
  for continuous coverage from Pacific midnight. Missing evidence stays `UNKNOWN`.
  The storage GAUGE check, request budget and publication path are unchanged.
- For document activity, paginate the current Pacific day's native DELTA
  series, bind project/database/location, validate kind/type/unit and documented
  operation labels, then sum intervals from midnight **through native `observed_at`**.
  Gaps, overlaps, duplicates, absent operation classes, partial errors and no data fail;
  none are interpreted as zero. Explicit zero-valued points are valid. The current
  36-hour freshness and current-period rules remain; fetching never relabels old points
  with a fresh timestamp. Sampling and visibility delays do not create synthetic data.
- Firestore storage: select the latest native GAUGE value, including data and indexes,
  for the verified database. Do not sum observations over time. Preserve the native
  timestamp and require the same 36-hour bound. A missing gauge is not an outbound
  exception.
  For [`GAUGE` points](https://docs.cloud.google.com/monitoring/api/ref_v3/rest/v3/TimeSeries),
  `startTime` is optional. When supplied, it must represent the same UTC instant as
  `endTime` to [nanosecond precision](https://protobuf.dev/reference/protobuf/google.protobuf/#timestamp).
  Equivalent timezone offsets and trailing fractional zeros are accepted.
- The Workers adapter supplies an account-wide invocation reference to the
  [public summary](#cloudflare-observations-in-the-public-summary) and private
  viewer. The diagnostic JSON contains only its status.
- Legacy diagnostic only: the GitHub cache adapter validates `full_name` for [Actions cache usage GET](https://docs.github.com/en/rest/actions/cache#get-github-actions-cache-usage-for-a-repository). Documented data can lag about 5 minutes. Ordinary collection no longer invokes this adapter. `probe_providers.py` remains standalone and token-only. Limit lookup requires usage success, preserves usage on failure, and marks limits above 10 GiB non-compliant.
- Legacy diagnostic only: the GitHub Usage Summary adapter calls the preview [Billing Usage Summary](https://docs.github.com/en/rest/billing/usage#get-billing-usage-summary-for-a-user) endpoint when `Plan` read is available. It separately reads current UTC-month user-level `actions_storage`, user-level `packages_storage`, and target-repository `actions_cache_storage`. The [GitHub product and SKU reference](https://docs.github.com/en/billing/reference/product-and-sku-names) defines these SKUs. Validation checks user, year-month, product/SKU, and value. Units stay raw. The repository filter on the cache summary sets query scope. The response provides no verified repository echo. The adapter never infers shared quotas or billing controls from zero post-discount amounts. See [observed units](#github-personal-billing-verification-281). Complete billing coverage remains unverified.

Incomplete evidence keeps `status` at `BLOCKED` and `quota_status` at `UNKNOWN`. Failed collection checks preserve fixed reason codes in `status` and report `observation` as `UNKNOWN`.

The Firestore quota numbers are reviewed constants. Neither this collector nor its tests renew `limits_checked_at`. The four Firestore
fragments have offline integration coverage against the existing schema-v2 validator;
fixtures do not prove API availability or explicit zero-series coverage on this account.

In-memory report assembly, fixed-status audit output,
and the independent quota-monitor job are implemented. Final validation uses
the collection completion time, so a provider reset during collection cannot keep an old
period valid; original evidence timestamps are preserved.
Recurring publication uses the independent #123 acceptance described above.

#### Provider status as of 2026-12-28 JST

| Provider | Confirmed in past checks | Unresolved or not yet run |
| --- | --- | --- |
| Cloudflare | Workers invocation reference counts, retained Pages data | Billing v2 (HTTP 403), contract plan, total counts including rejected requests, build counts including deleted history |
| Firestore | Local Spark plan, daily read and write counts, point-in-time storage, monitoring-only Google integration setup | Delete counts `UNKNOWN` (no time series), outbound traffic unverified ([blank Usage value](#read-only-billing-checks-281), no #230 exception), live token issuance and renewal on `main`, Cloud Billing API 403 `SERVICE_DISABLED` with target project as quota project |
| GitHub | Scoped monthly [usage test](#github-personal-billing-verification-281), current cache usage | Configured cache limit (HTTP 402), shared free-tier attribution and remaining allowance, all-SKU billing, personal spending controls, current-month cache billing, public standard runner usage, personal unattended credentials not registered |

Keep quota monitoring disabled until its separate acceptance and authorization.
Billing, configuration and permission changes require separate approval.
Never copy raw responses or tokens into chat.

If no supported zero-cost API can provide a required fact, document that concrete
provider limitation and bring the resulting requirements conflict to the operator.
Do not ask the operator to design an adapter or silently weaken the evidence contract.
The [monitoring identity](#quota-monitoring-identity) does not authorize further grants or activation.

Additional mapping references:
[Firebase project resource](https://firebase.google.com/docs/reference/firebase-management/rest/v1beta1/projects),
[Firestore database freeTier](https://docs.cloud.google.com/firestore/docs/reference/rest/v1/projects.databases),
[Monitoring database resource labels](https://docs.cloud.google.com/monitoring/api/resources#tag_firestore.googleapis.com/Database),
[Firestore free quota](https://firebase.google.com/docs/firestore/quotas).

### 2026-10-04 時点の read-only プローブ対象と認証境界（#281 参照）

2026-10-04 の調査では、当時の読み取り境界で `gh api` のメタデータ読取や未設定の Cloudflare / Google 読取トークンが不足しており、以下の対象・最小権限を #281 における次の read-only 確認対象として整理した（production targets は [#121 account audit](evidence/issue-121/remote-production-2026-09-24.md) 由来）。実行前に現在の repository variables との一致を照合し、不一致時は停止する。

| Provider / exact target | Smallest next read | Existing permission needed | What success establishes |
| --- | --- | --- | --- |
| Cloudflare account `cae366c3bb569163773b80f4bdff2d8e`, Pages `navmate` | GET `/client/v4/accounts/cae366c3bb569163773b80f4bdff2d8e/pages/projects` on `api.cloudflare.com` | Account-scoped **Cloudflare Pages Read** | API access and native project-list shape; not complete pagination, Free status or monthly builds |
| Firebase/Google project `navmate-prod` | GET `/v1/projects/navmate-prod/billingInfo` on `cloudbilling.googleapis.com` | Project `resourcemanager.projects.get`; existing OAuth scope `cloud-billing.readonly` or an already authorized compatible scope | Explicit current project billing flag; not Spark identity by itself |
| GitHub repository `Yuto-24/NavMate` | GET `/repos/Yuto-24/NavMate/actions/cache/usage` on `api.github.com` | Target repository **Actions: read** | Native current cache bytes, not accrued billing |
| GitHub personal owner `Yuto-24` (a distinct subsequent read) | GET `/users/Yuto-24/settings/billing/usage?year=<YYYY>&month=<M>` on `api.github.com`（実行時の UTC 現在年月を指定；2026-10-04 記録時の確認対象） | Personal-user **Plan: read**, subject to endpoint eligibility | Native current-month product/SKU/unit/gross/discount/net rows kept privately in memory; not included-allowance attribution or billing prevention |

Run only the corresponding fixed probe after an **existing approved** credential is available (token values are never command arguments):

```sh
CLOUDFLARE_ACCOUNT_ID=cae366c3bb569163773b80f4bdff2d8e \
  python scripts/static_ops/probe_providers.py --check cloudflare_pages_projects
VITE_FIREBASE_PROJECT_ID=navmate-prod \
  python scripts/static_ops/probe_providers.py --check firebase_billing
GITHUB_REPOSITORY_OWNER=Yuto-24 GITHUB_REPOSITORY=Yuto-24/NavMate \
  python scripts/static_ops/probe_providers.py --check github_cache_usage
GITHUB_REPOSITORY_OWNER=Yuto-24 \
  python scripts/static_ops/probe_providers.py --check github_billing_usage
```

All probes intentionally exit 1 (`reachability` is never publication authorization); inspect any native billing rows privately and never paste them into chat, tickets, or artifacts. The billing probe derives its year/month from the UTC clock. Follow-up adapters cover Cloudflare subscriptions (`#billing:read`), Analytics Read, complete Pages history, Google `firebase.projects.get`/`datastore.databases.list`/`monitoring.*`, and GitHub cache/shared billing; do not promote the undocumented Cloudflare `workers/settings.free_tier` response (`workers/account-settings` differs). Any new token, service account, IAM binding, OIDC trust, or secret requires explicit approval per target/grant.

Permission references:
[Cloudflare Pages list](https://developers.cloudflare.com/api/resources/pages/subresources/projects/methods/list/),
[Google project billing read](https://docs.cloud.google.com/billing/docs/reference/rest/v1/projects/getBillingInfo),
[GitHub cache read](https://docs.github.com/en/rest/actions/cache#get-github-actions-cache-usage-for-a-repository),
[GitHub personal billing read](https://docs.github.com/en/rest/billing/usage#get-billing-usage-report-for-a-user).

### Public official-limit verification

`python scripts/static_ops/verify_limits.py` needs **no account credentials**. It fetches
three fixed HTTPS public documentation URLs in monitor mode, rejects redirects, limits response size
and elapsed time, and checks the reviewed free-plan table columns, units, reset rules,
single-free-database clause. Explicit publication diagnostic mode includes
the fourth source and GitHub shared/separate allowance semantics. Assertions
are bound to visible main-content sections and affirmative paragraph/list blocks;
hidden/deleted/template content and historical or negated replacements cannot renew the
timestamp. Changed or unrecognized markup fails closed for parser/source review.

Only success across all three monitor sources emits `limits_checked_at`, seven numeric limits,
and source URLs/digests (four sources/eight limits in legacy diagnostic mode). It does not fabricate a static Actions accrued GB-hours limit
or prove a particular account is within the shared pool. No input/cache/old-report path
exists. Successful fixtures, HTTP status alone and a hash alone cannot renew anything.
`verify_limits.py` verified all four sources on 2026-12-27 JST. Unattended acceptance remains pending. The existing monthly/release review contract
and 31-day validation bound are unchanged.

Cloudflare source research also identified
[`/accounts/{account_id}/billable-usage/info` (v1 Alpha)](https://developers.cloudflare.com/api/resources/billing/subresources/usage/methods/paygo_info/)
and [`/accounts/{account_id}/billable/usage` (v2 Alpha, Restricted)](https://developers.cloudflare.com/api/billing/usage/methods/get-account-usage-v2/).
The latter documents daily metered records including free-tier usage, and omits cost and
pricing fields on GET. The [manual probe](#cloudflare-read-only-probe-setup-and-dispatch)
checks v2 response shape only.
Actual account eligibility, token support, metric identifiers, zero-record semantics and
complete current-day/month coverage remain unverified. Do not enable a paid product or
assume a missing cost field means zero to obtain or use this source.

### GET-only Pages target observation (#250)

Select `cloudflare_pages_target` in `static-provider-probe` with the reviewed branch
and its full `reviewed_sha`. This opt-in check uses the existing diagnostic step's
`STATIC_CLOUDFLARE_READ_TOKEN`; it adds no credential or permission. It reads the
fixed `navmate` project, every retained deployment page (production and preview),
then the project again. Existing request/time limits apply. Missing pagination
metadata, empty results, duplicate IDs, scope mismatches and incomplete inventories
fail closed. Missing optional fields remain `UNKNOWN` (a missing canonical
deployment is `null`), never an inferred zero or absence.

Output contains the reviewed SHA, observation time, validated project/deployment
IDs and commits, fixed states and presence/match booleans. Domain, branch and
project comparisons target `navmate.yuto24.com`, `main` and `navmate`.
`account_scope_from_configured_path` means the configured account was used in the
request path; it does not independently establish account ownership. Raw settings,
binding values, environment values and commit messages are not emitted.

Deployment observations include the strict boolean `is_skipped`, an allowlisted
`skip_reason`, and provider creation/modification and latest-stage start/end times
normalized to UTC at Python microsecond precision (finer fractions are truncated).
Invalid/missing times remain `UNKNOWN`; explicit null stays null.
They are never replaced by the observation clock or used to declare old work safe.
`activity_counts` distinguishes `ACTIVE`, `PENDING`, `SKIPPED`, `FINISHED` and
`UNKNOWN`. Explicitly skipped rows are retained in `skipped`; pending/active/unknown
rows remain in `in_flight`. Conflicting skipped/active signals remain `UNKNOWN`.
A known skip reason alone is not proof that a row was skipped. These are observations
of the retained inventory, not a prediction of future queue activity.

`production_binding_state` distinguishes `missing`, `null`, `empty`, `nonempty`
and `invalid` map-of-objects shapes. An unavailable parent configuration leaves the
child states `UNKNOWN`, with its shape in `production_configuration_state`. Shape
checks do not validate resources or grant publication permission. The existing
presence booleans stay unknown for missing, null or invalid shapes.
`production_env_metadata` reports only the fixed build-variable names already in
`publication_gate.CONFIGURATION`, their `plain_text`/`secret_text`/`missing`/`invalid`
classification, and the count of other variable names. It never emits variable
values or unknown names, and does not establish value equality with approved config.
An empty map can establish zero other names; an unavailable map cannot.
The publication gate allows existing nonempty production `env_vars`, including
unknown names and secret types, without reading their values into the build or
changing the Pages settings. They do not prove Functions code is deployed or
replace the approved public build configuration. Other binding and static-artifact
checks remain enforced. No additional API calls are made.

The production identity comes from `canonical_deployment`, not the latest preview.
A complete retained inventory and unchanged project reread are observations, not
an atomic snapshot or assurance against a deployment starting afterward. Functions
and binding presence do not prove which code is deployed. The command still exits
1 with `BLOCKED`: it cannot authorize publication, renew evidence timestamps or
change quota/plan gates. See Cloudflare's
[project API](https://developers.cloudflare.com/api/resources/pages/subresources/projects/methods/get/)
and [deployments API](https://developers.cloudflare.com/api/resources/pages/subresources/projects/subresources/deployments/methods/list/).

Before a separately approved publication, record the current successful production
deployment ID and full commit, resolve unknown/mismatched target facts, and check
again for in-flight work. Preserve the approved app/configuration when regenerating
fresh MSM data; a Pages rollback to expired data alone does not restore freshness.
The existing rollback procedure above remains applicable.

This Pages permission does not establish Workers access. TAF's current deployment
version, traffic allocation and settings require the operator's existing authorized
Workers dashboard/API read. Compare those settings with `services/taf-proxy` and
`docs/taf_proxy.md`, without exporting secret values. Do not create credentials or
reuse the Pages token to discover Workers privileges. A separately approved TAF
rollback uses a recorded eligible Worker version; it does not roll back connected
resources. See [Workers rollback limitations](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/).

## External MSM trigger supplement (#287)

[MSM external trigger runbook](msm_external_trigger.md) documents the opt-in Worker,
credential-free tests, independent request/publication checks, staged CLI operations,
free-tier estimates and activation acceptance. All feed renewal dispatches now share
the new-complete-Run preflight with schedule and repeat the newer-than-canonical check
immediately before upload. Existing app identity, six-hour lifetime and shared
concurrency remain mandatory. Forecast-only publication needs no per-run human
approval; app-release and activation approvals are unchanged. Worker code delivery is not activation.
