# Central Independent Claude Reviewer — integration and security (R3)

Canonical: https://github.com/nexagnet/.github/issues/4
Dependency: https://github.com/nexagnet/.github/issues/1 (Builder)

## Trust boundaries

- Consumer caller runs from default branch on workflow_run: ci / completed.
- The reusable reviewer *does not* receive any Publisher App credential, App ID/private key, or write token in the Claude job.
- Preflight re-fetches live PR/Issue/CI run/jobs and checks exact 40-byte HEAD, same-repository PR, default target branch, exactly one linked Task Contract and exactly one risk label (R0/R1/R2). R3 rejected.
- CI run must be completed/success, from the trusted ci.yml workflow, with expected PR relationship and all declared job names SUCCESS on current HEAD. Missing evidence fails closed. The currently configured consumer CI contracts are different and must declare appropriate job names.
- Before checkout of PR code with Claude secrets, preflight rejects protected control-plane paths. PR file list of 100 or more is rejected (no false claims when pagination is incomplete).
- Claude has read-only GITHUB_TOKEN; no OIDC/write privileges. Only Read, Glob and Grep are allowed; Bash and editing tools are denied. A trusted step prepares the bounded diff before Claude runs. Its structured model output is untrusted.
- Reporter has pull-requests:write to publish the PR comment, issues:read, NO contents:write and NO Publisher App key. It independently rechecks current PR HEAD, open linked Issue/risk and CI run. The comment is an observation, not merge authorization.
- **Known gap:** Current reporter only posts PASS or REQUEST_CHANGES; it does NOT dispatch Repair, or trigger automatic merge. Those are separate R3 workflow contracts. V4 remains active.
- Contract source scans and local fixtures do not prove runtime. A prior synthetic consumer success does not prove later central changes have been deployed; each rollout needs a real workflow_call, current-SHA verdict, stale-head negative proof and trusted artifact.
- GitHub GITHUB_TOKEN-generated comments generally do not trigger downstream Actions. Repair must use a controlled dispatch or other approved mechanism; do not rely on this comment as a trigger.

## Consumer caller template

After central R3 PR merges and owner reviews exact main SHA, replace CENTRAL_REVIEWED_FULL_SHA. Create a consumer R3 Task Contract and a Draft PR on each repository. Existing consumers also need a separate reviewed pin update; central changes are not inherited automatically. A consumer must not keep simultaneous V4 and new Reviewer active for the same PR.

    name: Nexagnet Reviewer caller
    on:
      workflow_run:
        workflows: [ci]
        types: [completed]
    permissions:
      contents: read
      actions: read
      checks: read
      issues: read
      pull-requests: write
    jobs:
      review:
        if: >-
          github.event.workflow_run.event == 'pull_request' &&
          github.event.workflow_run.conclusion == 'success' &&
          github.event.workflow_run.pull_requests[0].number != null
        uses: nexagnet/.github/.github/workflows/claude-reviewer.yml@CENTRAL_REVIEWED_FULL_SHA
        with:
          pr_number: ${{ github.event.workflow_run.pull_requests[0].number }}
          expected_head_sha: ${{ github.event.workflow_run.head_sha }}
          ci_run_id: ${{ github.event.workflow_run.id }}
          required_jobs_csv: verify,integration
        secrets:
          CLAUDE_CODE_OAUTH_TOKEN: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}

Replace required_jobs_csv with the complete exact set from the consumer's current default-branch CI. The tool must never infer successful jobs based solely on one CI workflow conclusion. Event association may be empty for some bot-generated PRs; fail closed and design a separate trusted fallback as its own tested R3 scope.

## Gate diagnostics and recovery

A blocked gate is not a model review and does not mean REQUEST_CHANGES. Claude and
the Reporter do not run after a gate failure. The gate emits a fixed
`REVIEWER_GATE_BLOCKED` reason in the Actions log and step summary, with recovery
guidance. It does not publish a review verdict or an evidence artifact. Diagnostic
messages contain no PR body, Task Contract, comment, changed path or API response.

| Reason | Recovery |
|---|---|
| `INPUTS`, `SOURCE_EVENT` | Check the SHA-pinned default-branch caller and its CI completion inputs. |
| `API_*` | Check the read permissions, GitHub availability and run context; retry only after the cause is resolved. |
| `PR_HEAD_OR_STATE` | Use an open same-repository PR targeting the default branch; run CI for the current HEAD. |
| `ISSUE_REFERENCE_MISSING`, `ISSUE_REFERENCE_AMBIGUOUS`, `ISSUE_REFERENCE_INVALID` | Put exactly one supported reference with a positive Issue number in the PR description: `Refs #123`, `Closes #123` or `Relates to #123`. |
| `PR_PROVENANCE` | Use the documented Publisher or owner-authored Claude branch lane. PR text cannot grant authorization. |
| `OWNER_ATTESTATION` | The owner must post the exact SHA-bound request below; ensure the comments can be fully enumerated. |
| `ISSUE_STATE`, `ISSUE_RISK`, `TASK_CONTRACT` | Use an open canonical Issue with exactly one R0/R1/R2 risk label and all required Task Contract headings. R3 remains owner-controlled. |
| `CI_RUN`, `CI_JOBS` | Require successful CI associated with this PR and current SHA, including every caller-declared required job. |
| `PROTECTED_PATHS` | Review protected control-plane changes through the R3 process; an incomplete file list cannot pass. |
| `BASE_SHA`, `OUTPUTS` | Investigate the trusted workflow/runtime failure before retrying. |

For an owner-authored `claude/*` PR, the GitHub owner must post exactly:

```text
NEXAGNET_REVIEW_REQUEST HEAD_SHA=<current 40-character PR HEAD SHA>
```

An agent must not manufacture this owner attestation. After the Task Contract and
attestation are in place, re-run the CI workflow for the current PR HEAD. A new
commit needs a new SHA-bound owner request. Do not re-run historical CI on merged
PRs as a substitute for proof on an open PR.

Executable local fixtures exercise the actual gate shell with mocked read-only
GitHub responses. They prove diagnostic behavior, not Claude review quality or a
deployed consumer. This change needs exact-head central CI and independent review,
owner-controlled central merge, exact-main CI, a separate consumer SHA-pin PR and
an approved live synthetic PR before claiming rollout/runtime completion.

## Bounded SDK failure diagnostics (#47)

The pinned official Action writes SDK messages to a runner-local JSON array before
checking structured output. Its safe log summary can show `subtype: success` with
`is_error: true`, followed by a missing `structured_output` error. This is an Action
failure, not a completed review. The result subtype or zero cost alone does not
identify an authentication, quota or model problem. See the pinned
[execution-file writer](https://github.com/anthropics/claude-code-action/blob/6fed3ca145920b639991cb756090506e1bcaf515/base-action/src/execution-file.ts)
and [SDK result handling](https://github.com/anthropics/claude-code-action/blob/6fed3ca145920b639991cb756090506e1bcaf515/base-action/src/run-claude-sdk.ts).

A trusted failure-only inline step reads the bounded canonical runner-temp file.
It rejects unsafe paths, symlinks, nonregular files, malformed JSON and ambiguous
terminal results. It examines only error-bearing terminal fields and explicit
assistant error enums. Prompt text, source files and tool results are not searched
for error keywords. Raw strings, paths, transcripts and exceptions are never
printed or uploaded.

| Diagnostic | Meaning and next step |
|---|---|
| `SDK_AUTH_ERROR_HINT` | Error fields suggest an authentication problem; owner investigates the approved credential path. Do not print or replace secrets automatically. |
| `SDK_RATE_LIMIT_HINT` | Error fields suggest usage/rate limits; check the account/provider status before another attempt. |
| `SDK_SUBSCRIPTION_QUOTA_EXHAUSTED` | A typed SDK event from the failed session records a rejected plan window or `credits_required`. |
| `SDK_MODEL_ERROR_HINT` | Error fields suggest a model availability problem; investigate the pinned configuration without silently switching models. |
| `SDK_ERROR_UNKNOWN` | SDK reported an error without a recognized category; retain failure and report the limited evidence. |
| `SDK_OUTPUT_MISSING` | A nonerror terminal result lacks required structured output; inspect the Action/schema contract. |
| `SDK_DIAGNOSTIC_UNAVAILABLE` | No safe, bounded diagnostic input is available; do not enable raw output to chase it. |

Free-form hints remain advisory. The optional `CLAUDE_CODE_OAUTH_TOKEN_FALLBACK`
secret enables one additional read-only attempt when the same SDK session has a
typed subscription rejection. For a plan-window event, the reset time must still
be in the future. The runner rechecks the open, ready PR and its exact head before
using the fallback, and discards the previous execution file. Reporter requires
successful structured output for the same head and still revalidates independently.
Keep
`show_full_output: false` and Actions step debugging disabled, because the pinned
Action enables full output when Actions debugging is enabled.

Provision the authorized second account's `claude setup-token` output as a
repository Actions secret. Pass it explicitly to the optional workflow secret in
the consumer caller. A missing secret or a value equal to the primary credential
leaves the failed review red, while other consumers can omit the optional secret.

Reruns must retain an open PR and the authorized current SHA, valid Task Contract
and successful exact-head CI. After a consumer pin changes, re-run source CI to
create a fresh Reviewer workflow_run using the current default-branch caller;
rerunning the old Reviewer run retains its original workflow context. Record run
ID, attempt and job IDs. A diagnostic is not runtime review proof: proof still
requires actual diff inspection and same-SHA trusted verdict/artifact.

## R3 merge, rollout and rollback

1. Independent review and required CI on the exact central PR HEAD.
2. Owner-controlled merge of central R3, verify exact-main CI and immutable central SHA.
3. Consumer caller PR under separate R3 Task Contract. Keep V4 intact until new Reviewer proof is obtained; prevent double review/repair.
4. Runtime proof: real Issue -> Builder -> Draft PR -> exact-head CI -> Reviewer PASS/REQUEST_CHANGES comments on exact SHA. Push another commit, ensure old result cannot authorize anything.
5. If errors, disable only the new consumer caller via R3 owner-approved PR. V4 is fallback. Do not auto-merge R2/R3 or deploy production.

No App installation, secret provisioning, repo ruleset or production changes are authorized by this file.

## Ordinary PR lane and shared inputs (project-independent)

The Reviewer is parameterized so any repository in the organization can use it with a thin caller. All new inputs are optional; the defaults give the **ordinary PR lane**.

| Input | Default | Meaning |
|---|---|---|
| `require_task_contract` | `false` | `false`: ordinary lane. `true`: previous lane (exactly one Task Contract Issue, one `risk:R0/R1/R2` label, Publisher bot or owner attestation). Existing callers that need the old behavior must pass `true`. |
| `trusted_authors_csv` | `''` | Ordinary lane: GitHub logins whose same-repository PRs are reviewed. The Publisher bot is always allowed. Empty means only the bot. |
| `max_changed_files` | `100` | Maximum counted changed files. |
| `ignore_count_regex` | `''` | jq regex of paths that are **not counted** toward the limit, e.g. `\.meta$` for Unity. Ignored files still go through the protected-path check. |
| `max_diff_bytes` | `500000` | Maximum diff handed to the reviewer (1 to 1000000). |
| `review_drafts` | `false` | Ordinary lane. `true` reviews Draft PRs instead of skipping them (the reporter then accepts a Draft too). |
| `allow_protected_paths` | `false` | Ordinary lane. `true` lets PRs that touch only inert control-plane files (`.github/`, `infra/`, `deploy/`, `CLAUDE.md`, `AGENTS.md`) be reviewed; the comment then states that the AI review is advisory and a human must read the diff. `.claude/`, `tools/autopilot/`, `.mcp.json` and `.env*` stay blocked because they can run code or reconfigure Claude. |
| `extra_review_instructions` | `''` | Repository-specific review focus (at most 4000 characters, no control characters other than tab and newline), for example risk areas to scrutinize. It is passed as a `format()` argument, so braces are safe. It never relaxes the read-only rules, diff inspection or the output schema. |

Ordinary lane rules:

- No Issue, Task Contract, risk label, owner comment or `claude/*` branch is required. The goal is read from the PR description; an empty or vague description makes the reviewer return `REQUEST_CHANGES` and say what is missing.
- Draft PRs are skipped by default: the gate exits successfully with `skip=true`, the AI job and the reporter do not run, and no red check is created. Mark the PR Ready to review it, or opt in with `review_drafts: true`. If a PR becomes Draft during the review and `review_drafts` is false, the reporter does not publish.
- Authority comes only from author identity, exact-HEAD `ci` success (workflow `ci`, file `.github/workflows/ci.yml`, event `pull_request`, every name in `required_jobs_csv` succeeded exactly once), the read-only review and the protected-path gate (`.github`, `.claude`, `infra`, `deploy`, `tools/autopilot`, `CLAUDE.md`, `AGENTS.md`, `.mcp.json`, `.env*`). By default PRs touching those paths go through the human process; `allow_protected_paths: true` relaxes this only for the inert subset described above (never in the Task Contract lane).
- The changed-file list is paginated (GitHub caps it at 3000; at 3000 the gate fails closed).
- Evidence keeps schema `nexagnet-review-v1`; in the ordinary lane `issue` is `null`, `risk` is `"none"` and the gate/reporter `provenance` is `standard`. Consumers that need an Issue/risk (the draft Autonomy in PR #12) must be adapted before using ordinary-lane evidence.
- Unchanged: reviewer is read-only (`Read,Glob,Grep`), three jobs, exact HEAD recheck, bounded diff, evidence artifact, no Repair trigger, no merge authority.

Thin caller (consumer repo, default branch, pin a reviewed 40-character SHA of this repository):

```yaml
name: Nexagnet Reviewer caller
on:
  workflow_run:
    workflows: [ci]
    types: [completed]
permissions: {}
jobs:
  review:
    if: github.event.workflow_run.conclusion == 'success' && github.event.workflow_run.event == 'pull_request' && github.event.workflow_run.pull_requests[0] != null
    permissions: {contents: read, actions: read, issues: read, pull-requests: write}
    uses: nexagnet/.github/.github/workflows/claude-reviewer.yml@APPROVED_FULL_40_CHAR_SHA
    with:
      pr_number: ${{ github.event.workflow_run.pull_requests[0].number }}
      expected_head_sha: ${{ github.event.workflow_run.head_sha }}
      ci_run_id: ${{ github.event.workflow_run.id }}
      required_jobs_csv: job-one,job-two
      trusted_authors_csv: owner-login
      ignore_count_regex: '\.meta$'   # optional
    secrets:
      CLAUDE_CODE_OAUTH_TOKEN: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
```

The caller file is **not deployed by this change**; each consumer adds it in its own PR. The `required_jobs_csv` list must contain at least two job names (existing gate rule).
