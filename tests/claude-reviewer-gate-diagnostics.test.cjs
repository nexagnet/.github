'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync, writeFileSync, mkdtempSync, rmSync} = require('node:fs');
const {spawnSync} = require('node:child_process');
const {tmpdir} = require('node:os');
const path = require('node:path');

const source = readFileSync(path.join(__dirname, '../.github/workflows/claude-reviewer.yml'), 'utf8').replaceAll('\r\n', '\n');
const gate = source.split('        run: |\n')[1].split('\n  review:')[0]
  .split('\n').map(line => line.startsWith('          ') ? line.slice(10) : line).join('\n');
const sha = 'a'.repeat(40);
const repo = 'nexagnet/test-consumer';
const contract = ['OBJECTIVE', 'SCOPE', 'OUT OF SCOPE', 'ACCEPTANCE', 'RISK', 'RUNTIME PROOF', 'STOP CONDITIONS']
  .map(h => '## ' + h).join('\n');
const fixtures = () => ({
  event: {action: 'completed', workflow_run: {id: 88, event: 'pull_request', conclusion: 'success'}},
  pr: {state: 'open', body: 'Refs #7', user: {login: 'phungtienviet14-sketch', type: 'User'},
    head: {sha, ref: 'claude/test', repo: {full_name: repo}},
    base: {sha: 'b'.repeat(40), ref: 'main', repo: {full_name: repo}}},
  comments: [{user: {login: 'phungtienviet14-sketch', type: 'User'}, body: 'NEXAGNET_REVIEW_REQUEST HEAD_SHA=' + sha}],
  issue: {state: 'open', labels: [{name: 'risk:R1'}], body: contract},
  run: {name: 'ci', path: '.github/workflows/ci.yml', status: 'completed', conclusion: 'success',
    event: 'pull_request', head_sha: sha, repository: {full_name: repo}, pull_requests: [{number: 42}]},
  jobs: {total_count: 2, jobs: ['verify', 'integration'].map(name => ({name, status: 'completed', conclusion: 'success'}))},
  files: [{filename: 'src/example.js'}]
});

function execute(change = x => x, env = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'reviewer-gate-'));
  const portable = dir.replaceAll('\\', '/');
  try {
    const data = change(fixtures());
    for (const [key, value] of Object.entries(data)) writeFileSync(path.join(dir, key + '.json'), JSON.stringify(value));
    for (const name of ['output', 'summary']) writeFileSync(path.join(dir, name), '');
    const mock = `gh() {
      if [ "\${FAIL_API:-}" = "1" ] || [ "\${FAIL_API:-}" = "$*" ]; then
        echo 'UNTRUSTED_API_CANARY' >&2; return 22
      fi
      if [ "\${MALFORMED_API:-}" = "$*" ]; then echo 'UNTRUSTED_API_CANARY'; return 0; fi
      case "$*" in
        "api repos/${repo}/pulls/42") cat "$FIXTURES/pr.json" ;;
        "api repos/${repo} --jq .default_branch") echo main ;;
        "api repos/${repo}/issues/42/comments?per_page=100") cat "$FIXTURES/comments.json" ;;
        "api repos/${repo}/issues/7") cat "$FIXTURES/issue.json" ;;
        "api repos/${repo}/actions/runs/88") cat "$FIXTURES/run.json" ;;
        "api repos/${repo}/actions/runs/88/jobs?per_page=100") cat "$FIXTURES/jobs.json" ;;
        "api --paginate repos/${repo}/pulls/42/files?per_page=100 --jq .[]") jq -c '.[]' "$FIXTURES/files.json" ;;
        *) echo 'UNEXPECTED_API_CALL' >&2; return 97 ;;
      esac
    }\n`;
    writeFileSync(path.join(dir, 'gate.sh'), mock + gate);
    const bash = process.platform === 'win32' ? 'C:/Program Files/Git/bin/bash.exe' : 'bash';
    const result = spawnSync(bash, ['--noprofile', '--norc', portable + '/gate.sh'], {
      encoding: 'utf8', timeout: 30000, env: {...process.env, FIXTURES: portable, GITHUB_REPOSITORY_OWNER: 'nexagnet',
        GITHUB_REPOSITORY: repo, GITHUB_EVENT_NAME: 'workflow_run', GITHUB_EVENT_PATH: portable + '/event.json',
        GITHUB_OUTPUT: portable + (env.FAIL_OUTPUT === '1' ? '/missing/output' : '/output'), GITHUB_STEP_SUMMARY: portable + '/summary',
        PR: '42', SHA: sha, RUN: '88', REQUIRED: 'verify,integration',
        REQUIRE_CONTRACT: 'true', AUTHORS: '', MAX_FILES: '100', IGNORE_RE: '', MAX_DIFF: '500000', ...env}
    });
    assert.ifError(result.error);
    return {...result, output: readFileSync(path.join(dir, 'output'), 'utf8'),
      summary: readFileSync(path.join(dir, 'summary'), 'utf8')};
  } finally { rmSync(dir, {recursive: true, force: true}); }
}

test('valid owner and Publisher lanes retain successful gate outputs', () => {
  for (const change of [x => x, x => ({...x, pr: {...x.pr,
    user: {login: 'nexagnet-builder-publisher[bot]', type: 'Bot'},
    head: {...x.pr.head, ref: 'claude/issue-7-88-1'}}})]) {
    const result = execute(change);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.output, /head=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/);
    assert.match(result.output, /issue=7/);
    assert.equal(result.summary, '');
  }
});

const cases = [
  ['ISSUE_REFERENCE_MISSING', x => ({...x, pr: {...x.pr, body: 'No task link UNTRUSTED_BODY_CANARY'}})],
  ['ISSUE_REFERENCE_AMBIGUOUS', x => ({...x, pr: {...x.pr, body: 'Refs #7\nCloses #8'}})],
  ['ISSUE_REFERENCE_INVALID', x => ({...x, pr: {...x.pr, body: 'Refs #0'}})],
  ['PR_HEAD_OR_STATE', x => ({...x, pr: {...x.pr, state: 'closed'}})],
  ['PR_HEAD_OR_STATE', x => ({...x, pr: {...x.pr, head: {...x.pr.head, sha: 'c'.repeat(40)}}})],
  ['PR_HEAD_OR_STATE', x => ({...x, pr: {...x.pr, head: {...x.pr.head, repo: {full_name: 'attacker/fork'}}}})],
  ['PR_HEAD_OR_STATE', x => ({...x, pr: {...x.pr, base: {...x.pr.base, ref: 'other'}}})],
  ['PR_PROVENANCE', x => ({...x, pr: {...x.pr, user: {login: 'attacker', type: 'User'}}})],
  ['OWNER_ATTESTATION', x => ({...x, comments: []})],
  ['OWNER_ATTESTATION', x => ({...x, comments: [{...x.comments[0], user: {login: 'attacker', type: 'User'}}]})],
  ['OWNER_ATTESTATION', x => ({...x, comments: [{...x.comments[0], body: 'NEXAGNET_REVIEW_REQUEST HEAD_SHA=' + 'c'.repeat(40)}]})],
  ['OWNER_ATTESTATION', x => ({...x, comments: Array.from({length: 100}, () => x.comments[0])})],
  ['ISSUE_STATE', x => ({...x, issue: {...x.issue, state: 'closed'}})],
  ['ISSUE_RISK', x => ({...x, issue: {...x.issue, labels: [{name: 'risk:R3'}]}})],
  ['ISSUE_RISK', x => ({...x, issue: {...x.issue, labels: []}})],
  ['ISSUE_RISK', x => ({...x, issue: {...x.issue, labels: [{name: 'risk:R1'}, {name: 'risk:R2'}]}})],
  ['TASK_CONTRACT', x => ({...x, issue: {...x.issue, body: 'UNTRUSTED_CONTRACT_CANARY'}})],
  ['TASK_CONTRACT', x => ({...x, issue: {...x.issue, body: contract + '\n' + 'x'.repeat(30000)}})],
  ['CI_RUN', x => ({...x, run: {...x.run, head_sha: 'c'.repeat(40)}})],
  ['CI_RUN', x => ({...x, run: {...x.run, path: '.github/workflows/other.yml'}})],
  ['CI_RUN', x => ({...x, run: {...x.run, pull_requests: [{number: 99}]}})],
  ['CI_JOBS', x => ({...x, jobs: {...x.jobs, jobs: x.jobs.jobs.slice(0, 1)}})],
  ['CI_JOBS', x => ({...x, jobs: {...x.jobs, total_count: 101}})],
  ['PROTECTED_PATHS', x => ({...x, files: Array.from({length: 101}, () => x.files[0])})],
  ['PROTECTED_PATHS', x => ({...x, files: [{filename: '.github/UNTRUSTED_PATH_CANARY.yml'}]})],
  ['BASE_SHA', x => ({...x, pr: {...x.pr, base: {...x.pr.base, sha: 'invalid'}}})],
  ['OUTPUTS', x => x, {FAIL_OUTPUT: '1'}],
  ['INPUTS', x => x, {SHA: 'invalid'}],
  ['SOURCE_EVENT', x => ({...x, event: {...x.event, action: 'requested'}})],
  ['API_PR', x => x, {FAIL_API: '1'}],
  ['PR_HEAD_OR_STATE', x => x, {MALFORMED_API: `api repos/${repo}/pulls/42`}],
  ['CI_RUN', x => x, {MALFORMED_API: `api repos/${repo}/actions/runs/88`}],
  ...[
    ['API_BASE', `api repos/${repo} --jq .default_branch`],
    ['API_COMMENTS', `api repos/${repo}/issues/42/comments?per_page=100`],
    ['API_ISSUE', `api repos/${repo}/issues/7`],
    ['API_CI_RUN', `api repos/${repo}/actions/runs/88`],
    ['API_CI_JOBS', `api repos/${repo}/actions/runs/88/jobs?per_page=100`],
    ['API_FILES', `api --paginate repos/${repo}/pulls/42/files?per_page=100 --jq .[]`]
  ].map(([reason, endpoint]) => [reason, x => x, {FAIL_API: endpoint}])
];
for (const [reason, change, env] of cases) test('gate failure reports ' + reason, () => {
  const result = execute(change, env);
  assert.notEqual(result.status, 0);
  assert.equal(result.output, '', 'failed gate cannot emit review success outputs');
  assert.match(result.stdout, new RegExp('REVIEWER_GATE_BLOCKED: ' + reason));
  assert.match(result.summary, new RegExp('Reason: `' + reason + '`'));
  assert.doesNotMatch(result.stdout + result.stderr + result.summary, /UNTRUSTED_(BODY|CONTRACT|PATH|API)_CANARY/);
  assert.doesNotMatch(result.stdout + result.summary, /NEXAGNET_REVIEWER PASS|nexagnet-review-v1/);
});

// ---- Ordinary PR lane (require_task_contract=false) -------------------------------
const std = {REQUIRE_CONTRACT: 'false', AUTHORS: 'alice,bob'};
const stdPr = x => ({...x, pr: {...x.pr, body: 'Fix the shop price rounding bug.', draft: false,
  user: {login: 'alice', type: 'User'}, head: {...x.pr.head, ref: 'feature/any-branch'}}});

test('ordinary lane needs no Issue, contract, risk label, attestation or claude/ branch', () => {
  const result = execute(x => ({...stdPr(x), comments: [], issue: {}}), std);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.output, /^mode=standard$/m);
  assert.match(result.output, /^provenance=standard$/m);
  assert.match(result.output, /^skip=false$/m);
  assert.match(result.output, /^issue=$/m);
});

test('ordinary lane accepts the Publisher bot too', () => {
  const result = execute(x => ({...stdPr(x), pr: {...stdPr(x).pr,
    user: {login: 'nexagnet-builder-publisher[bot]', type: 'Bot'}}}), std);
  assert.equal(result.status, 0, result.stderr);
});

test('ordinary lane skips Draft PRs cleanly without a red gate', () => {
  const result = execute(x => ({...stdPr(x), pr: {...stdPr(x).pr, draft: true}}), std);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.output.trim(), 'skip=true');
  assert.equal(result.summary, '');
});

test('PR merged at the reviewed HEAD before the gate ran skips cleanly without a red gate', () => {
  const result = execute(x => ({...stdPr(x), pr: {...stdPr(x).pr, state: 'closed', merged_at: '2026-11-30T02:26:12Z'}}), std);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.output.trim(), 'skip=true');
  assert.equal(result.summary, '');
});

test('closed but unmerged PR or merged PR with a different HEAD still blocks the gate', () => {
  for (const pr of [{state: 'closed'}, {state: 'closed', merged_at: 'x', head: {sha: 'c'.repeat(40), ref: 'f', repo: {full_name: repo}}}]) {
    const result = execute(x => ({...stdPr(x), pr: {...stdPr(x).pr, ...pr}}), std);
    assert.notEqual(result.status, 0);
    assert.match(result.stdout, /REVIEWER_GATE_BLOCKED: PR_HEAD_OR_STATE/);
  }
});

test('skip_review_paths_regex skips a PR whose files all match, without a red gate', () => {
  const result = execute(x => ({...stdPr(x), files: [{filename: 'docs/a.md'}, {filename: 'docs/b/c.md'}]}), {...std, SKIP_RE: '^docs/'});
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.output.trim(), 'skip=true');
});

test('skip_review_paths_regex does not skip mixed PRs or protected paths', () => {
  const mixed = execute(x => ({...stdPr(x), files: [{filename: 'docs/a.md'}, {filename: 'src/x.js'}]}), {...std, SKIP_RE: '^docs/'});
  assert.equal(mixed.status, 0, mixed.stderr);
  assert.match(mixed.output, /^skip=false$/m);
  const prot = execute(x => ({...stdPr(x), files: [{filename: '.github/workflows/ci.yml'}]}), {...std, SKIP_RE: '.*'});
  assert.notEqual(prot.status, 0);
  assert.match(prot.stdout, /REVIEWER_GATE_BLOCKED: PROTECTED_PATHS/);
});

test('review_drafts reviews a Draft PR instead of skipping it', () => {
  const result = execute(x => ({...stdPr(x), pr: {...stdPr(x).pr, draft: true}}), {...std, REVIEW_DRAFTS: 'true'});
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.output, /^skip=false$/m);
  assert.match(result.output, /^protected=false$/m);
});

test('allow_protected_paths admits inert control-plane files and flags them for a human', () => {
  const env = {...std, ALLOW_PROTECTED: 'true'};
  for (const files of [
    [{filename: '.github/workflows/ci.yml'}], [{filename: 'infra/deploy.sh'}], [{filename: 'deploy/x.yml'}],
    [{filename: 'CLAUDE.md'}, {filename: 'app/A.java'}], [{filename: 'docs/AGENTS.md'}],
  ]) {
    const result = execute(x => ({...stdPr(x), files}), env);
    assert.equal(result.status, 0, JSON.stringify(files) + result.stderr);
    assert.match(result.output, /^protected=true$/m);
  }
  const plain = execute(x => ({...stdPr(x), files: [{filename: 'app/A.java'}]}), env);
  assert.equal(plain.status, 0, plain.stderr);
  assert.match(plain.output, /^protected=false$/m);
});

test('allow_protected_paths still blocks paths that can run code or reconfigure Claude', () => {
  for (const filename of ['.claude/settings.json', 'app/.claude/hooks/x.sh', 'tools/autopilot/run.sh',
    '.mcp.json', '.env', '.env.production']) {
    const result = execute(x => ({...stdPr(x), files: [{filename}, {filename: '.github/x.yml'}]}), {...std, ALLOW_PROTECTED: 'true'});
    assert.notEqual(result.status, 0, filename);
    assert.equal(result.output, '');
    assert.match(result.stdout, /REVIEWER_GATE_BLOCKED: PROTECTED_PATHS/);
  }
});

test('extra_review_instructions is bounded and rejects control characters', () => {
  assert.equal(execute(stdPr, {...std, EXTRA_INSTRUCTIONS: 'Xem ky cong gui tin.\nVa cau dao.'}).status, 0);
  assert.equal(execute(stdPr, {...std, EXTRA_INSTRUCTIONS: 'x'.repeat(4000)}).status, 0);
  for (const bad of ['x'.repeat(4001), 'a\u0001b', 'a\u001b[31m']) {
    const result = execute(stdPr, {...std, EXTRA_INSTRUCTIONS: bad});
    assert.notEqual(result.status, 0);
    assert.equal(result.output, '');
  }
  for (const env of [{REVIEW_DRAFTS: 'yes'}, {ALLOW_PROTECTED: 'maybe'}]) {
    assert.notEqual(execute(stdPr, {...std, ...env}).status, 0, JSON.stringify(env));
  }
});

test('ordinary lane rejects untrusted authors, empty author list and forks', () => {
  for (const [change, env] of [
    [x => ({...stdPr(x), pr: {...stdPr(x).pr, user: {login: 'mallory', type: 'User'}}}), std],
    [x => ({...stdPr(x), pr: {...stdPr(x).pr, user: {login: 'alice', type: 'Bot'}}}), std],
    [stdPr, {...std, AUTHORS: ''}],
    [stdPr, {...std, AUTHORS: 'alice;rm'}],
    [x => ({...stdPr(x), pr: {...stdPr(x).pr, head: {...x.pr.head, repo: {full_name: 'attacker/fork'}}}}), std],
  ]) {
    const result = execute(change, env);
    assert.notEqual(result.status, 0);
    assert.equal(result.output, '');
  }
});

test('ordinary lane still enforces exact-head CI and protected paths', () => {
  for (const change of [
    x => ({...stdPr(x), run: {...x.run, head_sha: 'c'.repeat(40)}}),
    x => ({...stdPr(x), jobs: {...x.jobs, jobs: x.jobs.jobs.slice(0, 1)}}),
    x => ({...stdPr(x), files: [{filename: 'Assets/a.cs'}, {filename: '.github/workflows/ci.yml'}]}),
    x => ({...stdPr(x), files: [{filename: 'CLAUDE.md'}]}),
  ]) {
    const result = execute(change, std);
    assert.notEqual(result.status, 0);
    assert.equal(result.output, '');
  }
});

test('file limit is configurable and ignored paths (Unity .meta) are not counted', () => {
  const files = [...Array.from({length: 150}, (_, i) => ({filename: `Assets/f${i}.cs.meta`})),
    ...Array.from({length: 20}, (_, i) => ({filename: `Assets/f${i}.cs`}))];
  const withFiles = x => ({...stdPr(x), files});
  assert.notEqual(execute(withFiles, std).status, 0, 'counts everything by default');
  assert.equal(execute(withFiles, {...std, IGNORE_RE: '\\.meta$'}).status, 0);
  assert.notEqual(execute(withFiles, {...std, IGNORE_RE: '\\.meta$', MAX_FILES: '19'}).status, 0);
  assert.equal(execute(withFiles, {...std, MAX_FILES: '170'}).status, 0);
  // Ignored for counting only: a protected path is still rejected.
  assert.notEqual(execute(x => ({...stdPr(x), files: [{filename: '.github/x.meta'}]}),
    {...std, IGNORE_RE: '\\.meta$'}).status, 0);
});

test('caller limits are validated fail-closed', () => {
  for (const env of [{MAX_FILES: '0'}, {MAX_FILES: '-1'}, {MAX_FILES: 'x'}, {MAX_DIFF: '0'},
    {MAX_DIFF: '1000001'}, {REQUIRE_CONTRACT: 'yes'}, {IGNORE_RE: 'a'.repeat(201)}]) {
    const result = execute(stdPr, {...std, ...env});
    assert.notEqual(result.status, 0, JSON.stringify(env));
    assert.equal(result.output, '');
  }
});
