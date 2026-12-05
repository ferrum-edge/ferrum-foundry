import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const WORKFLOW_PATH_PATTERN = /^\.github\/workflows\/([A-Za-z0-9_.-]+\.ya?ml)$/;
const INTEGER_SECONDS_PATTERN = /^\d+$/;
const IMF_FIXDATE_PATTERN = /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), (\d{2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{4}) (\d{2}):(\d{2}):(\d{2}) GMT$/;
const IMF_WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const IMF_MONTHS = {
  Jan: 0,
  Feb: 1,
  Mar: 2,
  Apr: 3,
  May: 4,
  Jun: 5,
  Jul: 6,
  Aug: 7,
  Sep: 8,
  Oct: 9,
  Nov: 10,
  Dec: 11,
};
const RATE_LIMIT_MESSAGE_PATTERN = /rate limit/i;
const TRANSIENT_HTTP_STATUSES = new Set([408, 500, 502, 503, 504]);
const PER_PAGE = 100;
const MAX_PAGES = 10;
const GITHUB_TOTAL_COUNT_CAP = 2500;
const ACTIVE_WINDOW_DAYS = 65;
// 65 days = 5,616,000s; ceil(log2(5,616,000)) = 23 binary splits down to 1-second windows,
// and up to 48 sequential 1,000-run cursor splits when `created_at` timestamps are present.
const MAX_WINDOW_SPLIT_DEPTH = 48;
const MAX_API_REQUESTS_PER_POLL = 500;
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_ATTEMPTS = 90;
const DEFAULT_WAIT_DELAY_MS = 120_000;
const DEFAULT_MAX_TRANSIENT_RETRIES = 5;
const DEFAULT_RETRY_BASE_DELAY_MS = 2_000;
const DEFAULT_RETRY_MAX_DELAY_MS = 30_000;
const DEFAULT_RATE_LIMIT_FALLBACK_DELAY_MS = 60_000;
const DEFAULT_MAX_RATE_LIMIT_DELAY_MS = 900_000;

export class TransientReleaseRunOrderError extends Error {
  constructor(message, code = 'TRANSIENT_API_ERROR', retryAfterMs = null) {
    super(message);
    this.name = 'TransientReleaseRunOrderError';
    this.code = code;
    this.transient = true;
    this.retryAfterMs = retryAfterMs;
  }
}

export function isTransientReleaseRunOrderError(error) {
  return error instanceof TransientReleaseRunOrderError;
}

function getHeader(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === 'function') {
    return headers.get(name);
  }
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) return value == null ? null : String(value);
  }
  return null;
}

function hasRateLimitHeaders(response) {
  const retryAfter = getHeader(response.headers, 'retry-after');
  const remaining = getHeader(response.headers, 'x-ratelimit-remaining');
  return (retryAfter !== null && retryAfter.trim() !== '') || remaining?.trim() === '0';
}

async function isSecondaryRateLimitBody(response) {
  if (typeof response.text !== 'function') return false;
  let text;
  try {
    text = await response.text();
  } catch {
    throw new TransientReleaseRunOrderError(
      'GitHub Actions API response read failed transiently',
      'TRANSIENT_API_ERROR',
    );
  }
  try {
    const parsed = JSON.parse(text);
    return typeof parsed?.message === 'string' && RATE_LIMIT_MESSAGE_PATTERN.test(parsed.message);
  } catch {
    return false;
  }
}

function parseImfFixdateMs(value) {
  const match = IMF_FIXDATE_PATTERN.exec(value);
  if (!match) return null;
  const [, weekday, dayStr, monthStr, yearStr, hourStr, minuteStr, secondStr] = match;
  const day = Number(dayStr);
  const month = IMF_MONTHS[monthStr];
  const year = Number(yearStr);
  const hour = Number(hourStr);
  const minute = Number(minuteStr);
  const second = Number(secondStr);
  if (hour > 23 || minute > 59 || second > 59) return null;
  const ms = Date.UTC(year, month, day, hour, minute, second);
  const date = new Date(ms);
  if (
    date.getUTCFullYear() !== year
    || date.getUTCMonth() !== month
    || date.getUTCDate() !== day
    || date.getUTCHours() !== hour
    || date.getUTCMinutes() !== minute
    || date.getUTCSeconds() !== second
    || IMF_WEEKDAYS[date.getUTCDay()] !== weekday
  ) {
    return null;
  }
  return ms;
}

function parseRetryAfterHeaderMs(headers, nowMs) {
  const retryAfter = getHeader(headers, 'retry-after')?.trim();
  if (!retryAfter) return null;
  if (INTEGER_SECONDS_PATTERN.test(retryAfter)) {
    return Number(retryAfter) * 1000;
  }
  const retryDateMs = parseImfFixdateMs(retryAfter);
  if (retryDateMs !== null) {
    return Math.max(0, retryDateMs - nowMs);
  }
  return null;
}

function parseRateLimitDelayMs(headers, nowMs) {
  const retryAfterDelayMs = parseRetryAfterHeaderMs(headers, nowMs);

  let resetDelayMs = null;
  const remaining = getHeader(headers, 'x-ratelimit-remaining')?.trim();
  const reset = getHeader(headers, 'x-ratelimit-reset')?.trim();
  if (remaining === '0' && reset && INTEGER_SECONDS_PATTERN.test(reset)) {
    resetDelayMs = Math.max(0, (Number(reset) * 1000) - nowMs);
  }

  if (retryAfterDelayMs !== null && resetDelayMs !== null) {
    return Math.max(retryAfterDelayMs, resetDelayMs);
  }
  return retryAfterDelayMs ?? resetDelayMs;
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

export function blockingReleaseRuns(
  payload,
  currentRunNumber,
  currentRunId,
  workflowPath,
  { requireCurrentRun = false } = {},
) {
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

  if (payload.workflow_runs.some((run) => (
    !run
    || typeof run !== 'object'
    || typeof run.path !== 'string'
    || run.path.length === 0
  ))) {
    throw new Error('GitHub Actions response contains an invalid release run');
  }

  const relevantRuns = payload.workflow_runs.filter((run) => run.path === workflowPath);
  if (relevantRuns.some((run) => (
    !Number.isSafeInteger(run.id)
    || run.id <= 0
    || !Number.isSafeInteger(run.run_number)
    || run.run_number <= 0
    || typeof run.status !== 'string'
    || run.status.length === 0
  ))) {
    throw new Error('GitHub Actions response contains an invalid release run');
  }

  if (
    requireCurrentRun
    && !relevantRuns.some((run) => run.id === currentRunId && run.run_number === currentRunNumber)
  ) {
    throw new TransientReleaseRunOrderError(
      'GitHub Actions response is missing the current release run',
      'INCOMPLETE_RESPONSE',
    );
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

function formatIsoSecond(ms) {
  return new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function formatUtcDate(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Reads push runs for the release workflow in a status-unfiltered listing over
 * the active window (65 days covers GitHub's 30-day rerun window plus 35-day
 * maximum workflow lifetime) so a run transitioning between active states (for
 * example `in_progress` to `waiting`) can never slip between per-status queries
 * and >1,000 historical completed runs never block future releases.
 */
function validateRunRecord(run, workflowPath) {
  if (
    !run
    || typeof run !== 'object'
    || !Number.isSafeInteger(run.id)
    || run.id <= 0
    || !Number.isSafeInteger(run.run_number)
    || run.run_number <= 0
    || typeof run.status !== 'string'
    || run.status.length === 0
    || typeof run.path !== 'string'
    || run.path.length === 0
  ) {
    throw new Error('GitHub Actions response contains an invalid release run');
  }
  if (run.path !== workflowPath) {
    throw new Error('GitHub Actions response contains a run from an unexpected workflow');
  }
}

export async function requestGitHubJson({
  url,
  token,
  fetchImpl,
  timeoutMs,
  now,
  allowNotFound = false,
}) {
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

  if (allowNotFound && response.status === 404) {
    return null;
  }

  if (!response.ok) {
    const rateLimited = response.status === 429
      || (response.status === 403 && (
        hasRateLimitHeaders(response) || await isSecondaryRateLimitBody(response)
      ));
    if (rateLimited) {
      const retryAfterMs = parseRateLimitDelayMs(response.headers, now());
      throw new TransientReleaseRunOrderError(
        `GitHub Actions API rate limited (HTTP ${response.status})`,
        'RATE_LIMITED',
        retryAfterMs,
      );
    }
    if (TRANSIENT_HTTP_STATUSES.has(response.status)) {
      const retryAfterMs = response.status === 503
        ? parseRetryAfterHeaderMs(response.headers, now())
        : null;
      throw new TransientReleaseRunOrderError(
        `GitHub Actions API returned transient HTTP ${response.status}`,
        'TRANSIENT_API_ERROR',
        retryAfterMs,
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

  try {
    return JSON.parse(text);
  } catch {
    throw new Error('GitHub Actions API returned unreadable JSON');
  }
}

export async function fetchReleaseRunById({
  repository,
  workflowPath,
  runId,
  token,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  now = () => Date.now(),
}) {
  if (!REPOSITORY_PATTERN.test(repository ?? '')) {
    throw new Error('GITHUB_REPOSITORY must be in owner/repo format');
  }
  if (!WORKFLOW_PATH_PATTERN.test(workflowPath ?? '')) {
    throw new Error('RELEASE_WORKFLOW_PATH must name a workflow file in .github/workflows/');
  }
  if (!Number.isSafeInteger(runId) || runId <= 0) {
    throw new Error('runId must be a positive safe integer');
  }
  if (typeof token !== 'string' || token.length === 0) {
    throw new Error('GH_TOKEN is required');
  }

  const url = `https://api.github.com/repos/${repository}/actions/runs/${runId}`;
  const run = await requestGitHubJson({
    url,
    token,
    fetchImpl,
    timeoutMs,
    now,
    allowNotFound: true,
  });
  if (run === null) return null;
  validateRunRecord(run, workflowPath);
  if (run.id !== runId) {
    throw new Error('GitHub Actions response contains an invalid release run');
  }
  return run;
}

function parseCreatedAtSecondMs(run) {
  if (typeof run?.created_at !== 'string' || run.created_at.length === 0) return null;
  const ms = Date.parse(run.created_at);
  if (!Number.isFinite(ms)) return null;
  return Math.floor(ms / 1000) * 1000;
}

export async function fetchReleaseRuns({
  repository,
  workflowPath,
  token,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  now = () => Date.now(),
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
  const nowMs = now();
  const windowStartMs = Math.floor((nowMs - (ACTIVE_WINDOW_DAYS * 86_400_000)) / 86_400_000) * 86_400_000;
  const windowEndMs = Math.ceil(nowMs / 1000) * 1000;
  let requestCount = 0;

  async function requestPage(createdFilter, page) {
    requestCount += 1;
    if (requestCount > MAX_API_REQUESTS_PER_POLL) {
      throw new Error('GitHub Actions returned more release runs than supported');
    }
    const params = new URLSearchParams({
      event: 'push',
      created: createdFilter,
      per_page: String(PER_PAGE),
      page: String(page),
    });
    const url = `https://api.github.com/repos/${repository}/actions/workflows/${workflowFile}/runs?${params.toString()}`;
    const body = await requestGitHubJson({ url, token, fetchImpl, timeoutMs, now });

    if (!body || !Array.isArray(body.workflow_runs)) {
      throw new Error('GitHub Actions response does not contain workflow_runs');
    }
    if (!Number.isSafeInteger(body.total_count) || body.total_count < 0) {
      throw new Error('GitHub Actions response is incomplete');
    }
    if (body.workflow_runs.length > PER_PAGE) {
      throw new TransientReleaseRunOrderError(
        'GitHub Actions response is incomplete',
        'INCOMPLETE_RESPONSE',
      );
    }
    return body;
  }

  async function fetchWindow(startMs, endMs, openEnded, depth) {
    const createdFilter = openEnded
      ? `>=${depth === 0 ? formatUtcDate(startMs) : formatIsoSecond(startMs)}`
      : `${formatIsoSecond(startMs)}..${formatIsoSecond(endMs)}`;

    const firstBody = await requestPage(createdFilter, 1);
    if (firstBody.total_count > MAX_PAGES * PER_PAGE) {
      if (depth >= MAX_WINDOW_SPLIT_DEPTH || endMs <= startMs) {
        throw new Error('GitHub Actions returned more release runs than supported');
      }
      const parentVisibleIds = new Set();
      let allHaveCreatedAt = firstBody.workflow_runs.length > 0;
      for (const run of firstBody.workflow_runs) {
        validateRunRecord(run, workflowPath);
        parentVisibleIds.add(run.id);
        if (parseCreatedAtSecondMs(run) === null) allHaveCreatedAt = false;
      }

      // When GitHub `created_at` timestamps are present, peek page 10 to split right
      // at the 1,000th run's timestamp instead of blindly bisecting empty gaps.
      let midMs = Math.floor((startMs + endMs) / 2000) * 1000;
      if (allHaveCreatedAt && firstBody.workflow_runs.length === PER_PAGE) {
        const pageTen = await requestPage(createdFilter, MAX_PAGES);
        if (pageTen.workflow_runs.length === 0) {
          throw new TransientReleaseRunOrderError(
            'GitHub Actions response is incomplete',
            'INCOMPLETE_RESPONSE',
          );
        }
        let pivotMs = Infinity;
        for (const run of pageTen.workflow_runs) {
          validateRunRecord(run, workflowPath);
          parentVisibleIds.add(run.id);
          const createdMs = parseCreatedAtSecondMs(run);
          if (createdMs === null) {
            pivotMs = null;
            break;
          }
          if (createdMs < pivotMs) pivotMs = createdMs;
        }
        if (pivotMs !== null && Number.isFinite(pivotMs) && pivotMs >= startMs && pivotMs < endMs) {
          midMs = pivotMs;
        }
      }

      const older = await fetchWindow(startMs, midMs, false, depth + 1);
      const newer = await fetchWindow(midMs + 1000, endMs, openEnded, depth + 1);
      const combined = [...older, ...newer];
      const combinedIds = new Set(combined.map((run) => run.id));
      const countMismatch = firstBody.total_count >= GITHUB_TOTAL_COUNT_CAP
        ? combinedIds.size < firstBody.total_count
        : combinedIds.size !== firstBody.total_count;
      if (
        combined.length !== combinedIds.size
        || countMismatch
        || [...parentVisibleIds].some((id) => !combinedIds.has(id))
      ) {
        throw new TransientReleaseRunOrderError(
          'GitHub Actions response is incomplete',
          'INCOMPLETE_RESPONSE',
        );
      }
      return combined;
    }

    const expectedTotal = firstBody.total_count;
    const windowRuns = [];
    const seenIds = new Set();

    const collectPage = (body) => {
      for (const run of body.workflow_runs) {
        validateRunRecord(run, workflowPath);
        if (seenIds.has(run.id)) {
          throw new TransientReleaseRunOrderError(
            'GitHub Actions response is incomplete',
            'INCOMPLETE_RESPONSE',
          );
        }
        seenIds.add(run.id);
        windowRuns.push(run);
      }
    };

    collectPage(firstBody);
    if (windowRuns.length < expectedTotal) {
      if (firstBody.workflow_runs.length < PER_PAGE) {
        throw new TransientReleaseRunOrderError(
          'GitHub Actions response is incomplete',
          'INCOMPLETE_RESPONSE',
        );
      }
      for (let page = 2; page <= MAX_PAGES; page += 1) {
        const body = await requestPage(createdFilter, page);
        if (body.total_count !== expectedTotal) {
          throw new TransientReleaseRunOrderError(
            'GitHub Actions response is incomplete',
            'INCOMPLETE_RESPONSE',
          );
        }
        collectPage(body);
        if (windowRuns.length >= expectedTotal) break;
        if (body.workflow_runs.length < PER_PAGE) {
          throw new TransientReleaseRunOrderError(
            'GitHub Actions response is incomplete',
            'INCOMPLETE_RESPONSE',
          );
        }
      }
    }

    if (windowRuns.length !== expectedTotal || seenIds.size !== expectedTotal) {
      throw new TransientReleaseRunOrderError(
        'GitHub Actions response is incomplete',
        'INCOMPLETE_RESPONSE',
      );
    }
    return windowRuns;
  }

  const runs = await fetchWindow(windowStartMs, windowEndMs, true, 0);
  const byId = new Map();
  for (const run of runs) {
    byId.set(run.id, run);
  }
  const deduplicated = [...byId.values()];
  return { total_count: deduplicated.length, workflow_runs: deduplicated };
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitForEarlierReleaseRuns({
  readRuns,
  readRun = null,
  currentRunNumber,
  currentRunId,
  workflowPath,
  maxAttempts = DEFAULT_MAX_ATTEMPTS,
  maxTransientRetries = DEFAULT_MAX_TRANSIENT_RETRIES,
  retryBaseDelayMs = DEFAULT_RETRY_BASE_DELAY_MS,
  retryMaxDelayMs = DEFAULT_RETRY_MAX_DELAY_MS,
  rateLimitFallbackDelayMs = DEFAULT_RATE_LIMIT_FALLBACK_DELAY_MS,
  maxRateLimitDelayMs = DEFAULT_MAX_RATE_LIMIT_DELAY_MS,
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

  async function withTransientRetries(operation) {
    for (let transientAttempt = 0; ; transientAttempt += 1) {
      try {
        return await operation();
      } catch (error) {
        if (!isTransientReleaseRunOrderError(error) || transientAttempt >= maxTransientRetries) {
          throw error;
        }
        const backoffMs = Math.min(retryBaseDelayMs * (2 ** transientAttempt), retryMaxDelayMs);
        let delayMs = backoffMs;
        if (error.retryAfterMs !== null) {
          if (!Number.isFinite(error.retryAfterMs) || error.retryAfterMs < 0) {
            throw new Error('GitHub Actions API returned an invalid retry delay', { cause: error });
          }
          if (error.retryAfterMs > maxRateLimitDelayMs) {
            throw new Error('GitHub Actions API retry deadline exceeds maximum wait budget', { cause: error });
          }
          delayMs = Math.max(backoffMs, error.retryAfterMs);
        } else if (error.code === 'RATE_LIMITED') {
          const fallbackMs = Math.min(
            rateLimitFallbackDelayMs * (2 ** transientAttempt),
            maxRateLimitDelayMs,
          );
          delayMs = Math.max(backoffMs, fallbackMs);
        }
        log(
          `Transient release-run poll error (${error.message}); `
          + `retrying in ${delayMs}ms (retry ${transientAttempt + 1}/${maxTransientRetries})`,
        );
        await sleep(delayMs);
      }
    }
  }

  let trackedBlockers = [];

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    // When an earlier blocking run is already known, poll that run directly by ID
    // (1 API call per poll) until every tracked blocker finishes, then perform a
    // full status-unfiltered listing to verify no other earlier run is active.
    if (readRun !== null && trackedBlockers.length > 0) {
      while (trackedBlockers.length > 0) {
        const head = trackedBlockers[0];
        const latest = await withTransientRetries(() => readRun(head.id));
        if (latest !== null) {
          validateRunRecord(latest, workflowPath);
          if (latest.id !== head.id || latest.run_number !== head.runNumber) {
            throw new Error('GitHub Actions response contains an invalid release run');
          }
          if (latest.status !== 'completed') {
            trackedBlockers[0] = {
              id: latest.id,
              runNumber: latest.run_number,
              status: latest.status,
            };
            break;
          }
        }
        trackedBlockers.shift();
      }
      if (trackedBlockers.length > 0) {
        if (attempt === maxAttempts) break;
        log(`Waiting for earlier release runs: ${formatBlockingRuns(trackedBlockers)}`);
        await sleep(waitDelayMs);
        continue;
      }
    }

    const blockers = await withTransientRetries(async () => {
      const payload = await readRuns();
      return blockingReleaseRuns(payload, currentRunNumber, currentRunId, workflowPath, {
        requireCurrentRun: true,
      });
    });

    if (blockers.length === 0) {
      return { attempts: attempt, blockers: [] };
    }
    trackedBlockers = [...blockers];
    if (attempt === maxAttempts) break;
    log(`Waiting for earlier release runs: ${formatBlockingRuns(trackedBlockers)}`);
    await sleep(waitDelayMs);
  }

  throw new Error('Timed out waiting for earlier release runs');
}

async function main(command = process.argv[2]) {
  if (command === 'wait') {
    await waitForEarlierReleaseRuns({
      readRuns: () => fetchReleaseRuns({
        repository: process.env.GITHUB_REPOSITORY,
        workflowPath: process.env.RELEASE_WORKFLOW_PATH,
        token: process.env.GH_TOKEN,
      }),
      readRun: (runId) => fetchReleaseRunById({
        repository: process.env.GITHUB_REPOSITORY,
        workflowPath: process.env.RELEASE_WORKFLOW_PATH,
        runId,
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
