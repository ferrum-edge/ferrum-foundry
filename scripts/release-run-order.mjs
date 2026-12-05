import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const ACTIVE_RELEASE_RUN_STATUSES = [
  'requested',
  'pending',
  'queued',
  'waiting',
  'in_progress',
];

const REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const WORKFLOW_PATH_PATTERN = /^\.github\/workflows\/([A-Za-z0-9_.-]+\.ya?ml)$/;
const TRANSIENT_HTTP_STATUSES = new Set([429, 500, 502, 503, 504]);
const PER_PAGE = 100;
const MAX_PAGES_PER_STATUS = 10;
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_ATTEMPTS = 90;
const DEFAULT_WAIT_DELAY_MS = 120_000;
const DEFAULT_MAX_TRANSIENT_RETRIES = 5;
const DEFAULT_RETRY_BASE_DELAY_MS = 2_000;
const DEFAULT_RETRY_MAX_DELAY_MS = 30_000;

export class TransientReleaseRunOrderError extends Error {
  constructor(message, code = 'TRANSIENT_API_ERROR') {
    super(message);
    this.name = 'TransientReleaseRunOrderError';
    this.code = code;
    this.transient = true;
  }
}

export function isTransientReleaseRunOrderError(error) {
  return error instanceof TransientReleaseRunOrderError;
}

function validateIdentity(currentRunNumber, currentRunId, workflowPath) {
  if (!Number.isSafeInteger(currentRunNumber) || currentRunNumber <= 0) {
    throw new Error('GITHUB_RUN_NUMBER must be a positive safe integer');
  }
  if (!Number.isSafeInteger(currentRunId) || currentRunId <= 0) {
    throw new Error('GITHUB_RUN_ID must be a positive safe integer');
  }
  if (!workflowPath) throw new Error('RELEASE_WORKFLOW_PATH is required');
}

export function formatBlockingRuns(blockers) {
  return blockers.map((run) => `${run.runNumber}:${run.id}:${run.status}`).join(',');
}

export function blockingReleaseRuns(payload, currentRunNumber, currentRunId, workflowPath) {
  if (!payload || !Array.isArray(payload.workflow_runs)) {
    throw new Error('GitHub Actions response does not contain workflow_runs');
  }
  if (!Number.isSafeInteger(payload.total_count) || payload.total_count < 0) {
    throw new Error('GitHub Actions response is incomplete');
  }
  if (payload.total_count !== payload.workflow_runs.length) {
    throw new TransientReleaseRunOrderError(
      'GitHub Actions response is incomplete',
      'INCOMPLETE_RESPONSE',
    );
  }
  validateIdentity(currentRunNumber, currentRunId, workflowPath);

  const relevantRuns = payload.workflow_runs.filter((run) => run?.path === workflowPath);
  if (relevantRuns.some((run) => (
    !Number.isSafeInteger(run.id)
    || !Number.isSafeInteger(run.run_number)
    || typeof run.status !== 'string'
  ))) {
    throw new Error('GitHub Actions response contains an invalid release run');
  }

  const blockersById = new Map(relevantRuns
    .filter((run) => (
      run.id !== currentRunId
      && run.run_number < currentRunNumber
      && run.status !== 'completed'
    ))
    .map((run) => [run.id, run]));

  return [...blockersById.values()]
    .sort((left, right) => left.run_number - right.run_number)
    .map((run) => ({ id: run.id, runNumber: run.run_number, status: run.status }));
}

export async function fetchActiveReleaseRuns({
  repository,
  workflowPath,
  token,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
}) {
  if (!REPOSITORY_PATTERN.test(repository ?? '')) {
    throw new Error('GITHUB_REPOSITORY must be in owner/repo format');
  }
  const workflowMatch = WORKFLOW_PATH_PATTERN.exec(workflowPath ?? '');
  if (!workflowMatch) {
    throw new Error('RELEASE_WORKFLOW_PATH must name a workflow file in .github/workflows/');
  }
  if (typeof token !== 'string' || token.length === 0) {
    throw new Error('GH_TOKEN is required');
  }

  const workflowFile = workflowMatch[1];
  let totalCount = 0;
  const workflowRuns = [];

  for (const runStatus of ACTIVE_RELEASE_RUN_STATUSES) {
    let expectedTotal = 0;
    const statusRuns = [];

    for (let page = 1; page <= MAX_PAGES_PER_STATUS; page += 1) {
      const url = `https://api.github.com/repos/${repository}/actions/workflows/${workflowFile}/runs`
        + `?event=push&status=${runStatus}&per_page=${PER_PAGE}&page=${page}`;
      let response;
      try {
        response = await fetchImpl(url, {
          headers: {
            Accept: 'application/vnd.github+json',
            Authorization: `Bearer ${token}`,
            'X-GitHub-Api-Version': '2022-11-28',
          },
          redirect: 'error',
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch {
        throw new TransientReleaseRunOrderError(
          'GitHub Actions API request failed transiently',
          'TRANSIENT_API_ERROR',
        );
      }

      if (!response.ok) {
        if (TRANSIENT_HTTP_STATUSES.has(response.status)) {
          throw new TransientReleaseRunOrderError(
            `GitHub Actions API returned transient HTTP ${response.status}`,
            'TRANSIENT_API_ERROR',
          );
        }
        throw new Error(`GitHub Actions API request failed with HTTP ${response.status}`);
      }

      let text;
      try {
        text = await response.text();
      } catch {
        throw new TransientReleaseRunOrderError(
          'GitHub Actions API response read failed transiently',
          'TRANSIENT_API_ERROR',
        );
      }

      let body;
      try {
        body = JSON.parse(text);
      } catch {
        throw new Error('GitHub Actions API returned unreadable JSON');
      }

      if (!body || !Array.isArray(body.workflow_runs)) {
        throw new Error('GitHub Actions response does not contain workflow_runs');
      }
      if (!Number.isSafeInteger(body.total_count) || body.total_count < 0) {
        throw new Error('GitHub Actions response is incomplete');
      }
      if (body.total_count > MAX_PAGES_PER_STATUS * PER_PAGE) {
        throw new Error('GitHub Actions returned more active release runs than supported');
      }
      if (body.workflow_runs.length > PER_PAGE) {
        throw new TransientReleaseRunOrderError(
          'GitHub Actions response is incomplete',
          'INCOMPLETE_RESPONSE',
        );
      }

      if (page === 1) {
        expectedTotal = body.total_count;
      } else if (body.total_count !== expectedTotal) {
        throw new TransientReleaseRunOrderError(
          'GitHub Actions response is incomplete',
          'INCOMPLETE_RESPONSE',
        );
      }

      statusRuns.push(...body.workflow_runs);
      if (statusRuns.length >= expectedTotal) break;
      if (body.workflow_runs.length < PER_PAGE) {
        throw new TransientReleaseRunOrderError(
          'GitHub Actions response is incomplete',
          'INCOMPLETE_RESPONSE',
        );
      }
    }

    if (statusRuns.length !== expectedTotal) {
      throw new TransientReleaseRunOrderError(
        'GitHub Actions response is incomplete',
        'INCOMPLETE_RESPONSE',
      );
    }

    totalCount += expectedTotal;
    workflowRuns.push(...statusRuns);
  }

  return { total_count: totalCount, workflow_runs: workflowRuns };
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitForEarlierReleaseRuns({
  readRuns,
  currentRunNumber,
  currentRunId,
  workflowPath,
  maxAttempts = DEFAULT_MAX_ATTEMPTS,
  maxTransientRetries = DEFAULT_MAX_TRANSIENT_RETRIES,
  retryBaseDelayMs = DEFAULT_RETRY_BASE_DELAY_MS,
  retryMaxDelayMs = DEFAULT_RETRY_MAX_DELAY_MS,
  waitDelayMs = DEFAULT_WAIT_DELAY_MS,
  sleep = defaultSleep,
  log = (message) => console.log(message),
}) {
  validateIdentity(currentRunNumber, currentRunId, workflowPath);
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts <= 0) {
    throw new Error('maxAttempts must be a positive safe integer');
  }
  if (!Number.isSafeInteger(maxTransientRetries) || maxTransientRetries < 0) {
    throw new Error('maxTransientRetries must be a non-negative safe integer');
  }

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    let blockers;
    for (let transientAttempt = 0; ; transientAttempt += 1) {
      try {
        const payload = await readRuns();
        blockers = blockingReleaseRuns(payload, currentRunNumber, currentRunId, workflowPath);
        break;
      } catch (error) {
        if (!isTransientReleaseRunOrderError(error) || transientAttempt >= maxTransientRetries) {
          throw error;
        }
        const delayMs = Math.min(retryBaseDelayMs * (2 ** transientAttempt), retryMaxDelayMs);
        log(
          `Transient release-run poll error (${error.message}); `
          + `retrying in ${delayMs}ms (retry ${transientAttempt + 1}/${maxTransientRetries})`,
        );
        await sleep(delayMs);
      }
    }

    if (blockers.length === 0) {
      return { attempts: attempt, blockers: [] };
    }
    if (attempt === maxAttempts) break;
    log(`Waiting for earlier release runs: ${formatBlockingRuns(blockers)}`);
    await sleep(waitDelayMs);
  }

  throw new Error('Timed out waiting for earlier release runs');
}

async function main(command = process.argv[2]) {
  if (command === 'wait') {
    await waitForEarlierReleaseRuns({
      readRuns: () => fetchActiveReleaseRuns({
        repository: process.env.GITHUB_REPOSITORY,
        workflowPath: process.env.RELEASE_WORKFLOW_PATH,
        token: process.env.GH_TOKEN,
      }),
      currentRunNumber: Number(process.env.GITHUB_RUN_NUMBER),
      currentRunId: Number(process.env.GITHUB_RUN_ID),
      workflowPath: process.env.RELEASE_WORKFLOW_PATH,
    });
    return;
  }
  if (command !== undefined) {
    throw new Error('usage: release-run-order.mjs [wait]');
  }
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const blockers = blockingReleaseRuns(
    payload,
    Number(process.env.GITHUB_RUN_NUMBER),
    Number(process.env.GITHUB_RUN_ID),
    process.env.RELEASE_WORKFLOW_PATH,
  );
  process.stdout.write(formatBlockingRuns(blockers));
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href
) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : 'Release run ordering failed');
    process.exitCode = 1;
  });
}
