import assert from 'node:assert/strict';
import test from 'node:test';
import {
  TransientReleaseRunOrderError,
  blockingReleaseRuns,
  fetchReleaseRunById,
  fetchReleaseRuns,
  isTransientReleaseRunOrderError,
  waitForEarlierReleaseRuns,
} from './release-run-order.mjs';

const WORKFLOW_RUNS_PATTERN = /workflow_runs/;
const GITHUB_RUN_NUMBER_PATTERN = /GITHUB_RUN_NUMBER/;
const GITHUB_RUN_ID_PATTERN = /GITHUB_RUN_ID/;
const INCOMPLETE_PATTERN = /incomplete/;
const INVALID_RELEASE_RUN_PATTERN = /invalid release run/;
const TIMED_OUT_PATTERN = /Timed out waiting for earlier release runs/;
const TRANSIENT_HTTP_503_PATTERN = /transient HTTP 503/;
const HTTP_403_PATTERN = /HTTP 403/;
const REPOSITORY_PATTERN = /GITHUB_REPOSITORY/;
const WORKFLOW_PATH_ERROR_PATTERN = /RELEASE_WORKFLOW_PATH/;
const TOKEN_REQUIRED_PATTERN = /GH_TOKEN is required/;
const UNREADABLE_JSON_PATTERN = /unreadable JSON/;
const TOO_MANY_RUNS_PATTERN = /more release runs than supported/;
const UNEXPECTED_WORKFLOW_PATTERN = /unexpected workflow/;
const EXCEEDS_WAIT_BUDGET_PATTERN = /exceeds maximum wait budget/;
const MISSING_CURRENT_RUN_PATTERN = /missing the current release run/;

const WORKFLOW_PATH = '.github/workflows/release.yml';

test('release promotion waits for every earlier active run in run-number order', () => {
  const blockers = blockingReleaseRuns({
    total_count: 5,
    workflow_runs: [
      { id: 50, run_number: 5, status: 'in_progress', path: WORKFLOW_PATH },
      { id: 30, run_number: 3, status: 'queued', path: WORKFLOW_PATH },
      { id: 40, run_number: 4, status: 'completed', path: WORKFLOW_PATH },
      { id: 60, run_number: 6, status: 'in_progress', path: WORKFLOW_PATH },
      { id: 20, run_number: 2, status: 'in_progress', path: '.github/workflows/ci.yml' },
    ],
  }, 6, 60, WORKFLOW_PATH);

  assert.deepEqual(blockers, [
    { id: 30, runNumber: 3, status: 'queued' },
    { id: 50, runNumber: 5, status: 'in_progress' },
  ]);
});

test('completed, current, newer, and unrelated runs never block promotion', () => {
  const blockers = blockingReleaseRuns({
    total_count: 4,
    workflow_runs: [
      { id: 10, run_number: 1, status: 'completed', path: WORKFLOW_PATH },
      { id: 20, run_number: 2, status: 'in_progress', path: WORKFLOW_PATH },
      { id: 30, run_number: 3, status: 'queued', path: WORKFLOW_PATH },
      { id: 5, run_number: 1, status: 'in_progress', path: '.github/workflows/ci.yml' },
    ],
  }, 2, 20, WORKFLOW_PATH);
  assert.deepEqual(blockers, []);
});

test('malformed API responses and run identities fail closed', () => {
  assert.throws(() => blockingReleaseRuns({}, 2, 20, WORKFLOW_PATH), WORKFLOW_RUNS_PATTERN);
  assert.throws(
    () => blockingReleaseRuns({ total_count: 0, workflow_runs: [] }, Number.NaN, 20, WORKFLOW_PATH),
    GITHUB_RUN_NUMBER_PATTERN,
  );
  assert.throws(
    () => blockingReleaseRuns({ total_count: 0, workflow_runs: [] }, 2, 0, WORKFLOW_PATH),
    GITHUB_RUN_ID_PATTERN,
  );
  assert.throws(
    () => blockingReleaseRuns({ total_count: 2, workflow_runs: [] }, 2, 20, WORKFLOW_PATH),
    (error) => {
      assert.match(error.message, INCOMPLETE_PATTERN);
      assert.equal(isTransientReleaseRunOrderError(error), true);
      return true;
    },
  );
  assert.throws(
    () => blockingReleaseRuns({ total_count: -1, workflow_runs: [] }, 2, 20, WORKFLOW_PATH),
    (error) => {
      assert.match(error.message, INCOMPLETE_PATTERN);
      assert.equal(isTransientReleaseRunOrderError(error), false);
      return true;
    },
  );
  assert.throws(
    () => blockingReleaseRuns({
      total_count: 1,
      workflow_runs: [{ id: 10, run_number: '1', status: 'queued', path: WORKFLOW_PATH }],
    }, 2, 20, WORKFLOW_PATH),
    INVALID_RELEASE_RUN_PATTERN,
  );
  assert.throws(
    () => blockingReleaseRuns({
      total_count: 1,
      workflow_runs: [{ id: 10, run_number: 1, status: 'queued' }],
    }, 2, 20, WORKFLOW_PATH),
    INVALID_RELEASE_RUN_PATTERN,
  );
});

test('waitForEarlierReleaseRuns retries transient incomplete-page responses with exponential backoff', async () => {
  const snapshots = [
    { total_count: 1, workflow_runs: [] },
    { total_count: 2, workflow_runs: [{ id: 60, run_number: 6, status: 'in_progress', path: WORKFLOW_PATH }] },
    { total_count: 1, workflow_runs: [{ id: 60, run_number: 6, status: 'in_progress', path: WORKFLOW_PATH }] },
  ];
  let reads = 0;
  const sleeps = [];
  const logs = [];

  const result = await waitForEarlierReleaseRuns({
    readRuns: async () => snapshots[reads++],
    currentRunNumber: 6,
    currentRunId: 60,
    workflowPath: WORKFLOW_PATH,
    maxAttempts: 5,
    maxTransientRetries: 4,
    retryBaseDelayMs: 1000,
    retryMaxDelayMs: 10_000,
    waitDelayMs: 60_000,
    sleep: async (ms) => { sleeps.push(ms); },
    log: (message) => { logs.push(message); },
  });

  assert.deepEqual(result, { attempts: 1, blockers: [] });
  assert.equal(reads, 3);
  assert.deepEqual(sleeps, [1000, 2000]);
  assert.equal(logs.length, 2);
  assert.match(logs[0], /retrying in 1000ms \(retry 1\/4\)/);
  assert.match(logs[1], /retrying in 2000ms \(retry 2\/4\)/);
});

test('waitForEarlierReleaseRuns resets transient retries across blocking polls and succeeds once cleared', async () => {
  const snapshots = [
    // Attempt 1: transient incomplete, then consistent blocker
    { total_count: 2, workflow_runs: [] },
    {
      total_count: 2,
      workflow_runs: [
        { id: 50, run_number: 5, status: 'waiting', path: WORKFLOW_PATH },
        { id: 60, run_number: 6, status: 'in_progress', path: WORKFLOW_PATH },
      ],
    },
    // Attempt 2: another transient incomplete, then blocker has completed
    { total_count: 2, workflow_runs: [] },
    {
      total_count: 2,
      workflow_runs: [
        { id: 50, run_number: 5, status: 'completed', path: WORKFLOW_PATH },
        { id: 60, run_number: 6, status: 'in_progress', path: WORKFLOW_PATH },
      ],
    },
  ];
  let reads = 0;
  const sleeps = [];
  const logs = [];

  const result = await waitForEarlierReleaseRuns({
    readRuns: async () => snapshots[reads++],
    currentRunNumber: 6,
    currentRunId: 60,
    workflowPath: WORKFLOW_PATH,
    maxAttempts: 5,
    maxTransientRetries: 1,
    retryBaseDelayMs: 500,
    retryMaxDelayMs: 5000,
    waitDelayMs: 120_000,
    sleep: async (ms) => { sleeps.push(ms); },
    log: (message) => { logs.push(message); },
  });

  assert.deepEqual(result, { attempts: 2, blockers: [] });
  assert.equal(reads, 4);
  assert.deepEqual(sleeps, [500, 120_000, 500]);
  assert.ok(logs.some((line) => line.includes('Waiting for earlier release runs: 5:50:waiting')));
});

test('waitForEarlierReleaseRuns fails closed after exhausting transient retries', async () => {
  const sleeps = [];
  let reads = 0;

  await assert.rejects(
    waitForEarlierReleaseRuns({
      readRuns: async () => {
        reads += 1;
        return { total_count: 1, workflow_runs: [] };
      },
      currentRunNumber: 6,
      currentRunId: 60,
      workflowPath: WORKFLOW_PATH,
      maxAttempts: 5,
      maxTransientRetries: 3,
      retryBaseDelayMs: 2000,
      retryMaxDelayMs: 5000,
      waitDelayMs: 120_000,
      sleep: async (ms) => { sleeps.push(ms); },
      log: () => {},
    }),
    INCOMPLETE_PATTERN,
  );

  assert.equal(reads, 4);
  assert.deepEqual(sleeps, [2000, 4000, 5000]);
});

test('waitForEarlierReleaseRuns fails closed immediately on fatal errors without retrying', async () => {
  const sleeps = [];
  let reads = 0;

  await assert.rejects(
    waitForEarlierReleaseRuns({
      readRuns: async () => {
        reads += 1;
        throw new Error('GitHub Actions API request failed with HTTP 403');
      },
      currentRunNumber: 6,
      currentRunId: 60,
      workflowPath: WORKFLOW_PATH,
      maxAttempts: 5,
      maxTransientRetries: 3,
      sleep: async (ms) => { sleeps.push(ms); },
      log: () => {},
    }),
    HTTP_403_PATTERN,
  );

  assert.equal(reads, 1);
  assert.deepEqual(sleeps, []);
});

test('waitForEarlierReleaseRuns retries when the listing omits the current release run', async () => {
  const snapshots = [
    { total_count: 0, workflow_runs: [] },
    {
      total_count: 1,
      workflow_runs: [{ id: 60, run_number: 6, status: 'in_progress', path: WORKFLOW_PATH }],
    },
  ];
  let reads = 0;
  const sleeps = [];

  const result = await waitForEarlierReleaseRuns({
    readRuns: async () => snapshots[reads++],
    currentRunNumber: 6,
    currentRunId: 60,
    workflowPath: WORKFLOW_PATH,
    maxAttempts: 3,
    maxTransientRetries: 2,
    retryBaseDelayMs: 1000,
    retryMaxDelayMs: 5000,
    sleep: async (ms) => { sleeps.push(ms); },
    log: () => {},
  });

  assert.deepEqual(result, { attempts: 1, blockers: [] });
  assert.equal(reads, 2);
  assert.deepEqual(sleeps, [1000]);

  await assert.rejects(
    waitForEarlierReleaseRuns({
      readRuns: async () => ({ total_count: 0, workflow_runs: [] }),
      currentRunNumber: 6,
      currentRunId: 60,
      workflowPath: WORKFLOW_PATH,
      maxAttempts: 2,
      maxTransientRetries: 1,
      retryBaseDelayMs: 100,
      sleep: async () => {},
      log: () => {},
    }),
    MISSING_CURRENT_RUN_PATTERN,
  );
});

test('waitForEarlierReleaseRuns times out after maxAttempts without sleeping past the last attempt', async () => {
  const sleeps = [];
  let reads = 0;

  await assert.rejects(
    waitForEarlierReleaseRuns({
      readRuns: async () => {
        reads += 1;
        return {
          total_count: 2,
          workflow_runs: [
            { id: 50, run_number: 5, status: 'in_progress', path: WORKFLOW_PATH },
            { id: 60, run_number: 6, status: 'in_progress', path: WORKFLOW_PATH },
          ],
        };
      },
      currentRunNumber: 6,
      currentRunId: 60,
      workflowPath: WORKFLOW_PATH,
      maxAttempts: 3,
      waitDelayMs: 120_000,
      sleep: async (ms) => { sleeps.push(ms); },
      log: () => {},
    }),
    TIMED_OUT_PATTERN,
  );

  assert.equal(reads, 3);
  assert.deepEqual(sleeps, [120_000, 120_000]);
});

test('fetchReleaseRuns reads a single status-unfiltered listing with pagination and strict fetch options', async () => {
  const requests = [];
  const pageOneRuns = Array.from({ length: 100 }, (_, index) => ({
    id: index + 1,
    run_number: index + 1,
    status: index === 99 ? 'waiting' : 'completed',
    path: WORKFLOW_PATH,
  }));
  const pageTwoRuns = [
    { id: 101, run_number: 101, status: 'in_progress', path: WORKFLOW_PATH },
  ];

  const payload = await fetchReleaseRuns({
    repository: 'ferrum-edge/ferrum-foundry',
    workflowPath: WORKFLOW_PATH,
    token: 'secret-token',
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      assert.equal(options.redirect, 'error');
      assert.equal(options.headers.Authorization, 'Bearer secret-token');
      assert.ok(options.signal instanceof AbortSignal);

      const parsed = new URL(url);
      assert.equal(parsed.searchParams.get('event'), 'push');
      assert.equal(parsed.searchParams.get('status'), null);
      assert.match(parsed.searchParams.get('created') ?? '', /^>=\d{4}-\d{2}-\d{2}$/);
      const page = Number(parsed.searchParams.get('page'));
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          total_count: 101,
          workflow_runs: page === 1 ? pageOneRuns : pageTwoRuns,
        }),
      };
    },
  });

  assert.equal(payload.total_count, 101);
  assert.equal(payload.workflow_runs.length, 101);
  assert.equal(requests.length, 2);
  // Earlier run transitioning into `waiting` is preserved in the unfiltered listing.
  assert.deepEqual(blockingReleaseRuns(payload, 101, 101, WORKFLOW_PATH), [
    { id: 100, runNumber: 100, status: 'waiting' },
  ]);
});

test('fetchReleaseRuns handles >1,000 completed push runs by filtering and splitting created windows', async () => {
  const nowMs = Date.parse('2026-12-05T10:00:00Z');
  // 1,100 runs spread across the 65-day window (1,099 completed + 1 current in_progress)
  const runs = Array.from({ length: 1100 }, (_, index) => ({
    id: index + 1,
    run_number: index + 1,
    status: index === 1099 ? 'in_progress' : 'completed',
    path: WORKFLOW_PATH,
    createdMs: nowMs - ((1099 - index) * 3_600_000),
  }));

  const payload = await fetchReleaseRuns({
    repository: 'ferrum-edge/ferrum-foundry',
    workflowPath: WORKFLOW_PATH,
    token: 'secret-token',
    now: () => nowMs,
    fetchImpl: async (url) => {
      const parsed = new URL(url);
      const created = parsed.searchParams.get('created');
      const page = Number(parsed.searchParams.get('page'));
      let matching;
      if (created.startsWith('>=')) {
        const lowerMs = Date.parse(created.slice(2));
        matching = runs.filter((run) => run.createdMs >= lowerMs);
      } else {
        const [startStr, endStr] = created.split('..');
        const startMs = Date.parse(startStr);
        const endMs = Date.parse(endStr);
        matching = runs.filter((run) => run.createdMs >= startMs && run.createdMs <= endMs);
      }
      const slice = matching
        .slice((page - 1) * 100, page * 100)
        .map(({ id, run_number, status, path }) => ({ id, run_number, status, path }));
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          total_count: matching.length,
          workflow_runs: slice,
        }),
      };
    },
  });

  assert.equal(payload.total_count, 1100);
  assert.deepEqual(blockingReleaseRuns(payload, 1100, 1100, WORKFLOW_PATH), []);

  // If split child windows drop a blocker that was visible in the parent response
  // (or disagree with the parent total_count), fail as transient incomplete so the poll retries.
  const runsWithBlocker = runs.map((run, index) => (
    index === 1098 ? { ...run, status: 'waiting' } : run
  ));
  await assert.rejects(
    fetchReleaseRuns({
      repository: 'ferrum-edge/ferrum-foundry',
      workflowPath: WORKFLOW_PATH,
      token: 'secret-token',
      now: () => nowMs,
      fetchImpl: async (url) => {
        const parsed = new URL(url);
        const created = parsed.searchParams.get('created');
        const page = Number(parsed.searchParams.get('page'));
        const isInitial = created === '>=2026-10-01';
        let matching;
        if (isInitial) {
          matching = runsWithBlocker;
        } else {
          // Drop the waiting blocker (id 1099) from child windows.
          const withoutBlocker = runsWithBlocker.filter((run) => run.id !== 1099);
          if (created.startsWith('>=')) {
            const lowerMs = Date.parse(created.slice(2));
            matching = withoutBlocker.filter((run) => run.createdMs >= lowerMs);
          } else {
            const [startStr, endStr] = created.split('..');
            const startMs = Date.parse(startStr);
            const endMs = Date.parse(endStr);
            matching = withoutBlocker.filter((run) => run.createdMs >= startMs && run.createdMs <= endMs);
          }
        }
        const slice = matching
          .slice((page - 1) * 100, page * 100)
          .map(({ id, run_number, status, path }) => ({ id, run_number, status, path }));
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            total_count: matching.length,
            workflow_runs: slice,
          }),
        };
      },
    }),
    (error) => {
      assert.ok(error instanceof TransientReleaseRunOrderError);
      assert.match(error.message, INCOMPLETE_PATTERN);
      return true;
    },
  );

  // If a parent-visible run ID disappears from child windows even while total_count
  // stays equal, fail as transient incomplete so the poll retries.
  await assert.rejects(
    fetchReleaseRuns({
      repository: 'ferrum-edge/ferrum-foundry',
      workflowPath: WORKFLOW_PATH,
      token: 'secret-token',
      now: () => nowMs,
      fetchImpl: async (url) => {
        const parsed = new URL(url);
        const created = parsed.searchParams.get('created');
        const page = Number(parsed.searchParams.get('page'));
        const isInitial = created === '>=2026-10-01';
        const source = isInitial
          ? runsWithBlocker
          : runsWithBlocker.map((run) => (run.id === 1 ? { ...run, id: 9999 } : run));
        let matching;
        if (created.startsWith('>=')) {
          const lowerMs = Date.parse(created.slice(2));
          matching = source.filter((run) => run.createdMs >= lowerMs);
        } else {
          const [startStr, endStr] = created.split('..');
          const startMs = Date.parse(startStr);
          const endMs = Date.parse(endStr);
          matching = source.filter((run) => run.createdMs >= startMs && run.createdMs <= endMs);
        }
        const slice = matching
          .slice((page - 1) * 100, page * 100)
          .map(({ id, run_number, status, path }) => ({ id, run_number, status, path }));
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            total_count: matching.length,
            workflow_runs: slice,
          }),
        };
      },
    }),
    (error) => {
      assert.ok(error instanceof TransientReleaseRunOrderError);
      assert.match(error.message, INCOMPLETE_PATTERN);
      return true;
    },
  );

  // GitHub caps total_count at 2,500 on larger result sets; a 2,600-run window where
  // the parent reports 2,500 and child windows reconcile to 2,600 must succeed.
  const largeRuns = Array.from({ length: 2600 }, (_, index) => ({
    id: index + 1,
    run_number: index + 1,
    status: index === 2599 ? 'in_progress' : 'completed',
    path: WORKFLOW_PATH,
    createdMs: nowMs - ((2599 - index) * 1_800_000),
  }));
  const largePayload = await fetchReleaseRuns({
    repository: 'ferrum-edge/ferrum-foundry',
    workflowPath: WORKFLOW_PATH,
    token: 'secret-token',
    now: () => nowMs,
    fetchImpl: async (url) => {
      const parsed = new URL(url);
      const created = parsed.searchParams.get('created');
      const page = Number(parsed.searchParams.get('page'));
      let matching;
      if (created.startsWith('>=')) {
        const lowerMs = Date.parse(created.slice(2));
        matching = largeRuns.filter((run) => run.createdMs >= lowerMs);
      } else {
        const [startStr, endStr] = created.split('..');
        const startMs = Date.parse(startStr);
        const endMs = Date.parse(endStr);
        matching = largeRuns.filter((run) => run.createdMs >= startMs && run.createdMs <= endMs);
      }
      const slice = matching
        .slice((page - 1) * 100, page * 100)
        .map(({ id, run_number, status, path }) => ({ id, run_number, status, path }));
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          total_count: Math.min(2500, matching.length),
          workflow_runs: slice,
        }),
      };
    },
  });
  assert.equal(largePayload.total_count, 2600);
  assert.deepEqual(blockingReleaseRuns(largePayload, 2600, 2600, WORKFLOW_PATH), []);
});

test('fetchReleaseRuns marks incomplete pages, rate limits, and transient HTTP/transport errors as retryable', async () => {
  // Exact v1.0.0 failure: total_count is 1 while workflow_runs is empty during a status transition.
  await assert.rejects(
    fetchReleaseRuns({
      repository: 'ferrum-edge/ferrum-foundry',
      workflowPath: WORKFLOW_PATH,
      token: 'secret-token',
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ total_count: 1, workflow_runs: [] }),
      }),
    }),
    (error) => {
      assert.ok(error instanceof TransientReleaseRunOrderError);
      assert.match(error.message, INCOMPLETE_PATTERN);
      return true;
    },
  );

  // total_count drifts between page 1 and page 2 during pagination.
  let pageCalls = 0;
  await assert.rejects(
    fetchReleaseRuns({
      repository: 'ferrum-edge/ferrum-foundry',
      workflowPath: WORKFLOW_PATH,
      token: 'secret-token',
      fetchImpl: async () => {
        pageCalls += 1;
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            total_count: pageCalls === 1 ? 101 : 100,
            workflow_runs: pageCalls === 1
              ? Array.from({ length: 100 }, (_, index) => ({ id: index + 1, run_number: index + 1, status: 'completed', path: WORKFLOW_PATH }))
              : [],
          }),
        };
      },
    }),
    (error) => {
      assert.ok(error instanceof TransientReleaseRunOrderError);
      assert.match(error.message, INCOMPLETE_PATTERN);
      return true;
    },
  );

  // Duplicate run ID across pages indicates pagination drift where a repeated row
  // could mask an omitted earlier run.
  let dupPageCalls = 0;
  await assert.rejects(
    fetchReleaseRuns({
      repository: 'ferrum-edge/ferrum-foundry',
      workflowPath: WORKFLOW_PATH,
      token: 'secret-token',
      fetchImpl: async () => {
        dupPageCalls += 1;
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            total_count: 101,
            workflow_runs: dupPageCalls === 1
              ? Array.from({ length: 100 }, (_, index) => ({
                id: index + 1,
                run_number: index + 1,
                status: 'completed',
                path: WORKFLOW_PATH,
              }))
              : [{ id: 100, run_number: 100, status: 'completed', path: WORKFLOW_PATH }],
          }),
        };
      },
    }),
    (error) => {
      assert.ok(error instanceof TransientReleaseRunOrderError);
      assert.match(error.message, INCOMPLETE_PATTERN);
      return true;
    },
  );

  // Timeout reading a 403 body (which might carry a secondary rate-limit message)
  // routes through transient retry without leaking raw errors or tokens.
  await assert.rejects(
    fetchReleaseRuns({
      repository: 'ferrum-edge/ferrum-foundry',
      workflowPath: WORKFLOW_PATH,
      token: 'secret-token',
      fetchImpl: async () => ({
        ok: false,
        status: 403,
        headers: new Headers({ 'x-ratelimit-remaining': '99' }),
        text: async () => {
          throw new DOMException('timed out with secret-token', 'TimeoutError');
        },
      }),
    }),
    (error) => {
      assert.ok(error instanceof TransientReleaseRunOrderError);
      assert.equal(error.code, 'TRANSIENT_API_ERROR');
      assert.ok(!error.message.includes('secret-token'));
      return true;
    },
  );

  // Secondary rate-limit 403 identified only by GitHub's message body.
  await assert.rejects(
    fetchReleaseRuns({
      repository: 'ferrum-edge/ferrum-foundry',
      workflowPath: WORKFLOW_PATH,
      token: 'secret-token',
      fetchImpl: async () => ({
        ok: false,
        status: 403,
        headers: new Headers({ 'x-ratelimit-remaining': '99' }),
        text: async () => JSON.stringify({
          message: 'You have exceeded a secondary rate limit (secret-token)',
        }),
      }),
    }),
    (error) => {
      assert.ok(error instanceof TransientReleaseRunOrderError);
      assert.equal(error.code, 'RATE_LIMITED');
      assert.equal(error.retryAfterMs, null);
      assert.ok(!error.message.includes('secret-token'));
      return true;
    },
  );

  // Rate-limited 429 honors Retry-After seconds.
  await assert.rejects(
    fetchReleaseRuns({
      repository: 'ferrum-edge/ferrum-foundry',
      workflowPath: WORKFLOW_PATH,
      token: 'secret-token',
      fetchImpl: async () => ({
        ok: false,
        status: 429,
        headers: new Headers({ 'Retry-After': '120' }),
      }),
    }),
    (error) => {
      assert.ok(error instanceof TransientReleaseRunOrderError);
      assert.equal(error.code, 'RATE_LIMITED');
      assert.equal(error.retryAfterMs, 120_000);
      return true;
    },
  );

  // Rate-limited 403 with x-ratelimit-remaining: 0 honors x-ratelimit-reset.
  await assert.rejects(
    fetchReleaseRuns({
      repository: 'ferrum-edge/ferrum-foundry',
      workflowPath: WORKFLOW_PATH,
      token: 'secret-token',
      now: () => 1_700_000_000_000,
      fetchImpl: async () => ({
        ok: false,
        status: 403,
        headers: new Headers({
          'x-ratelimit-remaining': '0',
          'x-ratelimit-reset': '1700000090',
        }),
      }),
    }),
    (error) => {
      assert.ok(error instanceof TransientReleaseRunOrderError);
      assert.equal(error.code, 'RATE_LIMITED');
      assert.equal(error.retryAfterMs, 90_000);
      return true;
    },
  );

  // Malformed Retry-After values (-1, -1.5, impossible calendar dates, wrong weekday)
  // must yield null so waitForEarlierReleaseRuns applies its fallback delay instead of
  // rolling over or retrying early.
  for (const invalidRetryAfter of [
    '-1',
    '-1.5',
    '2.5',
    'Tue, 31 Nov 2026 00:01:30 GMT',
    'Sun, 05 Dec 2026 09:51:30 GMT',
    'Sat, 05 Dec 2026 25:00:00 GMT',
  ]) {
    await assert.rejects(
      fetchReleaseRuns({
        repository: 'ferrum-edge/ferrum-foundry',
        workflowPath: WORKFLOW_PATH,
        token: 'secret-token',
        now: () => Date.parse('Sat, 05 Dec 2026 09:50:00 GMT'),
        fetchImpl: async () => ({
          ok: false,
          status: 429,
          headers: new Headers({ 'Retry-After': invalidRetryAfter }),
        }),
      }),
      (error) => {
        assert.ok(error instanceof TransientReleaseRunOrderError);
        assert.equal(error.code, 'RATE_LIMITED');
        assert.equal(error.retryAfterMs, null);
        return true;
      },
    );
  }

  // When both Retry-After and x-ratelimit-reset are present, honor the later deadline.
  await assert.rejects(
    fetchReleaseRuns({
      repository: 'ferrum-edge/ferrum-foundry',
      workflowPath: WORKFLOW_PATH,
      token: 'secret-token',
      now: () => 1_700_000_000_000,
      fetchImpl: async () => ({
        ok: false,
        status: 429,
        headers: new Headers({
          'Retry-After': '2',
          'x-ratelimit-remaining': '0',
          'x-ratelimit-reset': '1700000120',
        }),
      }),
    }),
    (error) => {
      assert.ok(error instanceof TransientReleaseRunOrderError);
      assert.equal(error.code, 'RATE_LIMITED');
      assert.equal(error.retryAfterMs, 120_000);
      return true;
    },
  );

  // HTTP-date Retry-After is honored relative to now().
  await assert.rejects(
    fetchReleaseRuns({
      repository: 'ferrum-edge/ferrum-foundry',
      workflowPath: WORKFLOW_PATH,
      token: 'secret-token',
      now: () => Date.parse('Sat, 05 Dec 2026 09:50:00 GMT'),
      fetchImpl: async () => ({
        ok: false,
        status: 429,
        headers: new Headers({ 'Retry-After': 'Sat, 05 Dec 2026 09:51:30 GMT' }),
      }),
    }),
    (error) => {
      assert.ok(error instanceof TransientReleaseRunOrderError);
      assert.equal(error.code, 'RATE_LIMITED');
      assert.equal(error.retryAfterMs, 90_000);
      return true;
    },
  );

  // Transient HTTP 503 with Retry-After honors the advertised recovery window.
  await assert.rejects(
    fetchReleaseRuns({
      repository: 'ferrum-edge/ferrum-foundry',
      workflowPath: WORKFLOW_PATH,
      token: 'secret-token',
      fetchImpl: async () => ({
        ok: false,
        status: 503,
        headers: new Headers({ 'Retry-After': '120' }),
      }),
    }),
    (error) => {
      assert.ok(error instanceof TransientReleaseRunOrderError);
      assert.equal(error.code, 'TRANSIENT_API_ERROR');
      assert.equal(error.retryAfterMs, 120_000);
      assert.match(error.message, TRANSIENT_HTTP_503_PATTERN);
      return true;
    },
  );

  // Transient HTTP 503 without Retry-After.
  await assert.rejects(
    fetchReleaseRuns({
      repository: 'ferrum-edge/ferrum-foundry',
      workflowPath: WORKFLOW_PATH,
      token: 'secret-token',
      fetchImpl: async () => ({ ok: false, status: 503 }),
    }),
    (error) => {
      assert.ok(error instanceof TransientReleaseRunOrderError);
      assert.equal(error.retryAfterMs, null);
      assert.match(error.message, TRANSIENT_HTTP_503_PATTERN);
      return true;
    },
  );

  // Network/timeout failure does not leak token or raw error text.
  await assert.rejects(
    fetchReleaseRuns({
      repository: 'ferrum-edge/ferrum-foundry',
      workflowPath: WORKFLOW_PATH,
      token: 'secret-token',
      fetchImpl: async () => {
        throw new Error('network failed with secret-token');
      },
    }),
    (error) => {
      assert.ok(error instanceof TransientReleaseRunOrderError);
      assert.ok(!error.message.includes('secret-token'));
      return true;
    },
  );

  // Body-read timeout / connection reset during response.text() is transient and redacted.
  await assert.rejects(
    fetchReleaseRuns({
      repository: 'ferrum-edge/ferrum-foundry',
      workflowPath: WORKFLOW_PATH,
      token: 'secret-token',
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        text: async () => {
          throw new DOMException('timed out with secret-token', 'TimeoutError');
        },
      }),
    }),
    (error) => {
      assert.ok(error instanceof TransientReleaseRunOrderError);
      assert.ok(!error.message.includes('secret-token'));
      return true;
    },
  );
});

test('fetchReleaseRuns fails closed as non-transient on auth, config, JSON, workflow, and page-cap errors', async () => {
  await assert.rejects(
    fetchReleaseRuns({
      repository: 'bad/repo/extra',
      workflowPath: WORKFLOW_PATH,
      token: 'secret-token',
    }),
    REPOSITORY_PATTERN,
  );
  await assert.rejects(
    fetchReleaseRuns({
      repository: 'ferrum-edge/ferrum-foundry',
      workflowPath: '../release.yml',
      token: 'secret-token',
    }),
    WORKFLOW_PATH_ERROR_PATTERN,
  );
  await assert.rejects(
    fetchReleaseRuns({
      repository: 'ferrum-edge/ferrum-foundry',
      workflowPath: WORKFLOW_PATH,
      token: '',
    }),
    TOKEN_REQUIRED_PATTERN,
  );
  await assert.rejects(
    fetchReleaseRuns({
      repository: 'ferrum-edge/ferrum-foundry',
      workflowPath: WORKFLOW_PATH,
      token: 'secret-token',
      fetchImpl: async () => ({
        ok: false,
        status: 403,
        headers: new Headers({ 'x-ratelimit-remaining': '99' }),
        text: async () => JSON.stringify({ message: 'Resource not accessible by integration' }),
      }),
    }),
    (error) => {
      assert.match(error.message, HTTP_403_PATTERN);
      assert.equal(isTransientReleaseRunOrderError(error), false);
      return true;
    },
  );
  await assert.rejects(
    fetchReleaseRuns({
      repository: 'ferrum-edge/ferrum-foundry',
      workflowPath: WORKFLOW_PATH,
      token: 'secret-token',
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        text: async () => 'not valid json {',
      }),
    }),
    (error) => {
      assert.match(error.message, UNREADABLE_JSON_PATTERN);
      assert.equal(isTransientReleaseRunOrderError(error), false);
      return true;
    },
  );
  await assert.rejects(
    fetchReleaseRuns({
      repository: 'ferrum-edge/ferrum-foundry',
      workflowPath: WORKFLOW_PATH,
      token: 'secret-token',
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ total_count: 1001, workflow_runs: [] }),
      }),
    }),
    (error) => {
      assert.match(error.message, TOO_MANY_RUNS_PATTERN);
      assert.equal(isTransientReleaseRunOrderError(error), false);
      return true;
    },
  );
  await assert.rejects(
    fetchReleaseRuns({
      repository: 'ferrum-edge/ferrum-foundry',
      workflowPath: WORKFLOW_PATH,
      token: 'secret-token',
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          total_count: 1,
          workflow_runs: [{ id: 10, run_number: 1, status: 'in_progress' }],
        }),
      }),
    }),
    (error) => {
      assert.match(error.message, INVALID_RELEASE_RUN_PATTERN);
      assert.equal(isTransientReleaseRunOrderError(error), false);
      return true;
    },
  );
  await assert.rejects(
    fetchReleaseRuns({
      repository: 'ferrum-edge/ferrum-foundry',
      workflowPath: WORKFLOW_PATH,
      token: 'secret-token',
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          total_count: 1,
          workflow_runs: [{ id: 10, run_number: 1, status: 'in_progress', path: '.github/workflows/ci.yml' }],
        }),
      }),
    }),
    (error) => {
      assert.match(error.message, UNEXPECTED_WORKFLOW_PATTERN);
      assert.equal(isTransientReleaseRunOrderError(error), false);
      return true;
    },
  );
});

test('waitForEarlierReleaseRuns honors server retry deadlines and 60s fallback, failing closed past budget', async () => {
  const sleeps = [];
  let reads = 0;

  const result = await waitForEarlierReleaseRuns({
    readRuns: async () => {
      reads += 1;
      if (reads === 1) {
        throw new TransientReleaseRunOrderError('rate limited', 'RATE_LIMITED', null);
      }
      if (reads === 2) {
        throw new TransientReleaseRunOrderError('rate limited', 'RATE_LIMITED', 600_000);
      }
      if (reads === 3) {
        throw new TransientReleaseRunOrderError('service unavailable', 'TRANSIENT_API_ERROR', 120_000);
      }
      return {
        total_count: 1,
        workflow_runs: [{ id: 60, run_number: 6, status: 'in_progress', path: WORKFLOW_PATH }],
      };
    },
    currentRunNumber: 6,
    currentRunId: 60,
    workflowPath: WORKFLOW_PATH,
    maxAttempts: 3,
    maxTransientRetries: 4,
    retryBaseDelayMs: 2000,
    retryMaxDelayMs: 30_000,
    rateLimitFallbackDelayMs: 60_000,
    maxRateLimitDelayMs: 900_000,
    sleep: async (ms) => { sleeps.push(ms); },
    log: () => {},
  });

  assert.deepEqual(result, { attempts: 1, blockers: [] });
  assert.deepEqual(sleeps, [60_000, 600_000, 120_000]);

  const overBudgetSleeps = [];
  await assert.rejects(
    waitForEarlierReleaseRuns({
      readRuns: async () => {
        throw new TransientReleaseRunOrderError('rate limited', 'RATE_LIMITED', 901_000);
      },
      currentRunNumber: 6,
      currentRunId: 60,
      workflowPath: WORKFLOW_PATH,
      maxAttempts: 3,
      maxTransientRetries: 3,
      maxRateLimitDelayMs: 900_000,
      sleep: async (ms) => { overBudgetSleeps.push(ms); },
      log: () => {},
    }),
    EXCEEDS_WAIT_BUDGET_PATTERN,
  );
  assert.deepEqual(overBudgetSleeps, []);
});

test('fetchReleaseRuns retries HTTP 408 Request Timeout through waitForEarlierReleaseRuns', async () => {
  const sleeps = [];
  let calls = 0;
  const current = { id: 70, run_number: 7, status: 'in_progress', path: WORKFLOW_PATH };

  const result = await waitForEarlierReleaseRuns({
    workflowPath: WORKFLOW_PATH,
    currentRunNumber: current.run_number,
    currentRunId: current.id,
    readRuns: () => fetchReleaseRuns({
      repository: 'ferrum-edge/ferrum-foundry',
      workflowPath: WORKFLOW_PATH,
      token: 'secret-token',
      fetchImpl: async () => {
        calls += 1;
        if (calls === 1) {
          return { ok: false, status: 408, headers: new Headers(), text: async () => '' };
        }
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ total_count: 1, workflow_runs: [current] }),
        };
      },
    }),
    retryBaseDelayMs: 1000,
    sleep: async (ms) => { sleeps.push(ms); },
    log: () => {},
  });

  assert.equal(calls, 2);
  assert.deepEqual(result, { attempts: 1, blockers: [] });
  assert.deepEqual(sleeps, [1000]);
});

test('waitForEarlierReleaseRuns handles 4,400+ completed runs via unfiltered listing and polls tracked blockers by ID', async () => {
  const nowMs = Date.parse('2026-12-05T12:00:00Z');
  const allRuns = Array.from({ length: 4401 }, (_, index) => ({
    id: index + 1,
    run_number: index + 1,
    status: index === 4400 ? 'in_progress' : index === 4399 ? 'waiting' : 'completed',
    path: WORKFLOW_PATH,
    createdMs: nowMs - ((4400 - index) * 1_000_000),
  }));
  let totalRequests = 0;
  let runByIdRequests = 0;
  let listRequests = 0;

  const fetchImpl = async (url) => {
    totalRequests += 1;
    const parsed = new URL(url);
    const singleRunMatch = /\/actions\/runs\/(\d+)$/.exec(parsed.pathname);
    if (singleRunMatch) {
      runByIdRequests += 1;
      const runId = Number(singleRunMatch[1]);
      // Simulate the earlier blocker oscillating waiting <-> in_progress for 16 polls,
      // then completing on poll 17.
      const blocker = allRuns[runId - 1];
      if (runByIdRequests < 17) {
        blocker.status = runByIdRequests % 2 === 0 ? 'in_progress' : 'waiting';
      } else {
        blocker.status = 'completed';
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          id: blocker.id,
          run_number: blocker.run_number,
          status: blocker.status,
          path: blocker.path,
        }),
      };
    }

    listRequests += 1;
    assert.equal(parsed.searchParams.get('status'), null, 'listing must remain status-unfiltered');
    const created = parsed.searchParams.get('created');
    const page = Number(parsed.searchParams.get('page'));
    let matching;
    if (created.startsWith('>=')) {
      const lowerMs = Date.parse(created.slice(2));
      matching = allRuns.filter((run) => run.createdMs >= lowerMs);
    } else {
      const [startStr, endStr] = created.split('..');
      const startMs = Date.parse(startStr);
      const endMs = Date.parse(endStr);
      matching = allRuns.filter((run) => run.createdMs >= startMs && run.createdMs <= endMs);
    }
    const slice = matching
      .slice((page - 1) * 100, page * 100)
      .map(({ id, run_number, status, path }) => ({ id, run_number, status, path }));
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        total_count: Math.min(2500, matching.length),
        workflow_runs: slice,
      }),
    };
  };

  const result = await waitForEarlierReleaseRuns({
    workflowPath: WORKFLOW_PATH,
    currentRunNumber: 4401,
    currentRunId: 4401,
    readRuns: () => fetchReleaseRuns({
      repository: 'ferrum-edge/ferrum-foundry',
      workflowPath: WORKFLOW_PATH,
      token: 'secret-token',
      now: () => nowMs,
      fetchImpl,
    }),
    readRun: (runId) => fetchReleaseRunById({
      repository: 'ferrum-edge/ferrum-foundry',
      workflowPath: WORKFLOW_PATH,
      runId,
      token: 'secret-token',
      now: () => nowMs,
      fetchImpl,
    }),
    sleep: async () => {},
    log: () => {},
  });

  assert.deepEqual(result, { attempts: 18, blockers: [] });
  assert.equal(runByIdRequests, 17);
  // Only two full unfiltered listings (initial + final confirmation), keeping total
  // API usage far below GitHub's 1,000 requests/hour GITHUB_TOKEN limit.
  assert.ok(listRequests < 150, `expected < 150 listing requests, got ${listRequests}`);
  assert.ok(totalRequests < 200, `expected < 200 total requests, got ${totalRequests}`);

  // A 404 on a deleted tracked blocker falls back to a full unfiltered re-listing.
  const deletedResult = await fetchReleaseRunById({
    repository: 'ferrum-edge/ferrum-foundry',
    workflowPath: WORKFLOW_PATH,
    runId: 4400,
    token: 'secret-token',
    fetchImpl: async () => ({ ok: false, status: 404, headers: new Headers(), text: async () => '' }),
  });
  assert.equal(deletedResult, null);
});

test('fetchReleaseRuns splits down to second-level windows for a 15-second burst of 1,001 completed runs', async () => {
  const nowMs = Date.parse('2026-12-05T12:00:00Z');
  // 1,001 completed runs spread across 15 whole-second GitHub timestamps plus 1 active current run.
  const burstRuns = Array.from({ length: 1002 }, (_, index) => ({
    id: index + 1,
    run_number: index + 1,
    status: index === 1001 ? 'in_progress' : 'completed',
    path: WORKFLOW_PATH,
    createdMs: nowMs - (Math.floor((1001 - index) / 67) * 1000),
  }));

  const payload = await fetchReleaseRuns({
    repository: 'ferrum-edge/ferrum-foundry',
    workflowPath: WORKFLOW_PATH,
    token: 'secret-token',
    now: () => nowMs,
    fetchImpl: async (url) => {
      const parsed = new URL(url);
      const created = parsed.searchParams.get('created');
      const page = Number(parsed.searchParams.get('page'));
      let matching;
      if (created.startsWith('>=')) {
        const lowerMs = Date.parse(created.slice(2));
        matching = burstRuns.filter((run) => run.createdMs >= lowerMs);
      } else {
        const [startStr, endStr] = created.split('..');
        const startMs = Date.parse(startStr);
        const endMs = Date.parse(endStr);
        matching = burstRuns.filter((run) => run.createdMs >= startMs && run.createdMs <= endMs);
      }
      const slice = matching
        .slice((page - 1) * 100, page * 100)
        .map(({ id, run_number, status, path }) => ({ id, run_number, status, path }));
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          total_count: Math.min(2500, matching.length),
          workflow_runs: slice,
        }),
      };
    },
  });

  assert.equal(payload.total_count, 1002);
  assert.deepEqual(
    blockingReleaseRuns(payload, 1002, 1002, WORKFLOW_PATH, { requireCurrentRun: true }),
    [],
  );

  // Adjacent whole-second boundary: 500 completed runs in one second and 501 in the next
  // must split cleanly into two 1-second windows.
  const firstSecondMs = Date.parse('2026-10-01T00:00:00Z');
  const adjacentRuns = Array.from({ length: 1002 }, (_, index) => ({
    id: index + 1,
    run_number: index + 1,
    status: index === 1001 ? 'in_progress' : 'completed',
    path: WORKFLOW_PATH,
    createdMs: index < 500 ? firstSecondMs : index < 1001 ? firstSecondMs + 1000 : nowMs,
  }));
  const adjacentPayload = await fetchReleaseRuns({
    repository: 'ferrum-edge/ferrum-foundry',
    workflowPath: WORKFLOW_PATH,
    token: 'secret-token',
    now: () => nowMs,
    fetchImpl: async (url) => {
      const parsed = new URL(url);
      const created = parsed.searchParams.get('created');
      const page = Number(parsed.searchParams.get('page'));
      const [startMs, endMs] = created.startsWith('>=')
        ? [Date.parse(created.slice(2)), Infinity]
        : created.split('..').map(Date.parse);
      const matching = adjacentRuns.filter((run) => run.createdMs >= startMs && run.createdMs <= endMs);
      const slice = matching
        .slice((page - 1) * 100, page * 100)
        .map(({ id, run_number, status, path }) => ({ id, run_number, status, path }));
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          total_count: Math.min(2500, matching.length),
          workflow_runs: slice,
        }),
      };
    },
  });
  assert.equal(adjacentPayload.total_count, 1002);
  assert.deepEqual(
    blockingReleaseRuns(adjacentPayload, 1002, 1002, WORKFLOW_PATH, { requireCurrentRun: true }),
    [],
  );
});

test('fetchReleaseRuns handles 5,015 completed runs across five separated bursts both with and without created_at', async () => {
  const nowMs = Date.parse('2026-12-05T12:00:00Z');
  const burstStarts = [
    Date.parse('2026-10-05T00:00:00Z'),
    Date.parse('2026-10-18T00:00:00Z'),
    Date.parse('2026-10-31T00:00:00Z'),
    Date.parse('2026-11-13T00:00:00Z'),
    Date.parse('2026-11-26T00:00:00Z'),
  ];
  const runs = [];
  let nextId = 1;
  for (const burstStart of burstStarts) {
    for (let index = 0; index < 1003; index += 1) {
      const createdMs = burstStart + (Math.floor(index / 67) * 1000);
      runs.push({
        id: nextId,
        run_number: nextId,
        status: 'completed',
        path: WORKFLOW_PATH,
        createdMs,
        created_at: new Date(createdMs).toISOString().replace(/\.\d{3}Z$/, 'Z'),
      });
      nextId += 1;
    }
  }
  runs.push({
    id: nextId,
    run_number: nextId,
    status: 'in_progress',
    path: WORKFLOW_PATH,
    createdMs: nowMs,
    created_at: new Date(nowMs).toISOString().replace(/\.\d{3}Z$/, 'Z'),
  });
  const newestFirst = [...runs].reverse();

  for (const includeCreatedAt of [true, false]) {
    let requests = 0;
    const payload = await fetchReleaseRuns({
      repository: 'ferrum-edge/ferrum-foundry',
      workflowPath: WORKFLOW_PATH,
      token: 'secret-token',
      now: () => nowMs,
      fetchImpl: async (url) => {
        requests += 1;
        const parsed = new URL(url);
        const created = parsed.searchParams.get('created');
        const page = Number(parsed.searchParams.get('page'));
        const [startMs, endMs] = created.startsWith('>=')
          ? [Date.parse(created.slice(2)), Infinity]
          : created.split('..').map(Date.parse);
        const matching = newestFirst.filter((run) => run.createdMs >= startMs && run.createdMs <= endMs);
        const slice = matching
          .slice((page - 1) * 100, page * 100)
          .map(({ id, run_number, status, path, created_at }) => (
            includeCreatedAt
              ? { id, run_number, status, path, created_at }
              : { id, run_number, status, path }
          ));
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            total_count: Math.min(2500, matching.length),
            workflow_runs: slice,
          }),
        };
      },
    });
    assert.equal(payload.total_count, 5016);
    assert.deepEqual(
      blockingReleaseRuns(payload, nextId, nextId, WORKFLOW_PATH, { requireCurrentRun: true }),
      [],
    );
    if (includeCreatedAt) {
      // With real GitHub `created_at` timestamps, page-10 cursor splits skip empty gaps directly.
      assert.ok(requests < 90, `expected < 90 requests with created_at, got ${requests}`);
    }
  }
});
