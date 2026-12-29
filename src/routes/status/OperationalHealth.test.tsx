import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHarness, settle, stubFetch } from '@/test/__tests__/harness';
import { adverseHealth, auditPipeline, detailedHealth, logSink } from '@/test/__tests__/healthFixtures';
import { formatDateTime } from '@/lib/format';
import { healthFindings } from '@/components/health/OperationalHealthCards';
import type { HealthResponse } from '@/api/types';
import { CapabilityProvider } from '@/stores/capabilities';
import StatusPage from './index';

vi.mock('@/stores/auth', () => ({ useAuth: () => ({ principal: null }) }));
let namespace = 'tenant-a';
vi.mock('@/stores/namespace', () => ({ useNamespace: () => ({ scope: { namespace } }) }));
vi.mock('@/components/shared/BffConnectionCard', () => ({ BffConnectionCard: () => null }));
vi.mock('@/components/diagnostics/DiagnosticLookupCard', () => ({ DiagnosticLookupCard: () => null }));
let harness: ReturnType<typeof createHarness>;
beforeEach(() => { harness = createHarness(); namespace = 'tenant-a'; });
afterEach(async () => { await harness.dispose(); vi.unstubAllGlobals(); });

const region = (name: string) => harness.host.querySelector(`[role="region"][aria-label="${name}"]`);

describe('authenticated operator health', () => {
  it('surfaces all diagnostic sections and adverse detail even with a coarse OK', async () => {
    stubFetch(() => Response.json(adverseHealth));
    await harness.render(<StatusPage />);
    await settle(() => expect(harness.host.textContent).toContain('Operational diagnostics need attention'));
    for (const name of ['Gateway listeners', 'Serving listener failures', 'Database polling', 'Namespace serving scope',
      'Remote JWKS trust', 'Process logging · stdout', 'Process logging · stderr', 'Plugin log record loss',
      'Kafka logging', 'AI transcript audit', 'Admin audit pipeline', 'Service discovery', 'CP/DP verification trust',
      'Data plane configuration', 'Shared replay authority', 'Mesh runtime health']) expect(region(name), name).not.toBeNull();
    expect(region('Gateway listeners')?.textContent).toContain('9443');
    expect(region('Gateway listeners')?.textContent).toContain('Failure details truncated');
    expect(region('Gateway listeners')?.textContent).toContain('counts cover tracked identities only');
    expect(region('Database polling')?.textContent).toContain('Periodic polling remains authoritative');
    expect(region('Plugin log record loss')?.textContent).toContain('api_chargeback_sink');
    expect(region('Admin audit pipeline')?.textContent).toContain('HTTP 503 before they run');
    expect(region('Data plane configuration')?.textContent?.toLowerCase()).toContain('cp source stale seconds1234');
    const ok = [...harness.host.querySelectorAll('span')].find(el => el.textContent === 'OK');
    expect(ok?.className).toContain('text-warning');
  });

  it('warns while the connected control plane cannot read its own source', async () => {
    // Edge keeps status, ready and cp_connected healthy until max_stale_seconds.
    const dpConfig = { ...adverseHealth.dp_config!, stale: false, reason: 'ok', new_traffic_blocked: false,
      cp_connected: true, cp_authority: 'connected' as const, cp_disconnected_seconds: 0, cp_source_stale_seconds: 0 };
    const withConfig = (change: Partial<typeof dpConfig>): HealthResponse =>
      ({ ...detailedHealth, mode: 'dp', dp_config: { ...dpConfig, ...change } });
    const finding = 'Data plane configuration authority';
    expect(healthFindings(withConfig({}))).toEqual([]);
    // Gateways before v1.2.0 do not send the field.
    expect(healthFindings(withConfig({ cp_source_stale_seconds: undefined }))).toEqual([]);
    expect(healthFindings(withConfig({ cp_source_stale_seconds: 1 }))).toEqual([finding]);
    expect(healthFindings(withConfig({ reason: 'cp_source_unavailable' }))).toEqual([finding]);

    stubFetch(() => Response.json(withConfig({ reason: 'cp_source_unavailable', cp_source_stale_seconds: 60 })));
    await harness.render(<StatusPage />);
    await settle(() => expect(harness.host.textContent).toContain('Operational diagnostics need attention'));
    expect(region('Data plane configuration')?.className).toContain('border-warning');
  });

  const auditOutage: HealthResponse = { ...detailedHealth, status: 'degraded', admin_writes_enabled: false,
    audit_pipeline: { ...auditPipeline, available: false } };
  const statusPage = () => <CapabilityProvider><StatusPage /></CapabilityProvider>;

  it('names the audit pipeline when it alone blocks admin writes', async () => {
    stubFetch(() => Response.json(auditOutage));
    await harness.render(statusPage());
    await settle(() => expect(harness.host.textContent).toContain('Admin writes blocked by audit'));
    expect(harness.host.textContent).not.toContain('Read-only admin');
    expect(region('Admin audit pipeline')?.textContent).toContain('those writes resume with the first one it can record');
  });

  it.each<[string, Partial<HealthResponse>]>([
    ['reports ok', {}],
    ['runs in a read-only mode', { ...auditOutage, mode: 'file' }],
    ['has an audit outage and no database', { ...auditOutage, database: { status: 'disconnected' } }],
  ])('calls the admin API read-only when the gateway %s', async (_cause, change) => {
    stubFetch(() => Response.json({ ...detailedHealth, admin_writes_enabled: false, ...change }));
    await harness.render(statusPage());
    await settle(() => expect(harness.host.textContent).toContain('Read-only admin'));
    expect(harness.host.textContent).not.toContain('blocked by audit');
    expect(harness.host.textContent).not.toContain('writes resume');
  });

  it('keeps calling a read-only gateway read-only through an audit outage', async () => {
    let health: HealthResponse = { ...detailedHealth, admin_writes_enabled: false };
    stubFetch(() => Response.json(health));
    await harness.render(statusPage());
    await settle(() => expect(harness.host.textContent).toContain('Read-only admin'));

    health = auditOutage;
    await act(async () => { await harness.client.refetchQueries({ queryKey: ['health'] }); });
    await settle(() => expect(region('Admin audit pipeline')?.textContent).toContain('HTTP 503 before they run'));
    expect(harness.host.textContent).toContain('Read-only admin');
    expect(harness.host.textContent).not.toContain('blocked by audit');
    // Read-only mode refuses the write first, so audit recovery resumes nothing.
    expect(harness.host.textContent).not.toContain('writes resume');
  });

  it.each<[string, HealthResponse, HealthResponse, boolean]>([
    ['an audit outage that ended', auditOutage, { ...detailedHealth, audit_pipeline: auditPipeline }, false],
    ['an audit outage that began', { ...detailedHealth, audit_pipeline: auditPipeline }, auditOutage, true],
  ])('keeps showing %s after a switch back to a namespace read earlier', async (_what, older, newer, outage) => {
    // The database type is shown as sent, so it tells which snapshot the page holds.
    stubFetch(request => Response.json(request.headers.get('X-Ferrum-Namespace') === 'tenant-a'
      ? { ...older, database: { status: 'connected', type: 'older-snapshot' } }
      : { ...newer, database: { status: 'connected', type: 'newer-snapshot' } }));
    for (const [selected, shown] of [
      ['tenant-a', 'older-snapshot'], ['tenant-b', 'newer-snapshot'], ['tenant-a', 'newer-snapshot'],
    ]) {
      namespace = selected;
      await harness.render(statusPage());
      await settle(() => expect(harness.host.textContent).toContain(shown));
    }
    expect(harness.host.textContent).not.toContain('older-snapshot');
    const card = region('Admin audit pipeline')?.textContent;
    if (outage) {
      expect(harness.host.textContent).toContain('Admin writes blocked by audit');
      expect(card).toContain('HTTP 503 before they run');
      expect(card).toContain('those writes resume with the first one it can record');
    } else {
      expect(harness.host.textContent).not.toContain('Admin writes blocked by audit');
      expect(card).toContain('Current backlog and limits');
      expect(card).not.toContain('HTTP 503 before they run');
      expect(card).not.toContain('writes resume');
    }
  });

  describe('the health read after a namespace switch', () => {
    let clock: number;
    let answer: (namespace: string) => Response | Promise<Response>;
    let failRead: (() => void) | undefined;
    const pending = () => new Promise<Response>((_resolve, reject) => {
      failRead = () => reject(new TypeError('offline'));
    });
    /** Shown as the database type, which tells which snapshot the page holds. */
    const snapshotOf = (selected: string) => Response.json({ ...detailedHealth, audit_pipeline: auditPipeline,
      database: { status: 'connected', type: `snapshot of ${selected}` } });
    const text = () => harness.host.textContent;
    const open = async (selected: string) => {
      namespace = selected;
      await harness.render(statusPage());
    };

    beforeEach(() => {
      clock = Date.now();
      failRead = undefined;
      vi.spyOn(Date, 'now').mockImplementation(() => clock);
      stubFetch(request => answer(request.headers.get('X-Ferrum-Namespace')!));
    });
    afterEach(() => { vi.restoreAllMocks(); });

    it('shows the last snapshot until the first read for the namespace fails', async () => {
      answer = selected => selected === 'tenant-a' ? snapshotOf(selected) : pending();
      await open('tenant-a');
      await settle(() => expect(text()).toContain('snapshot of tenant-a'));
      const observedAt = clock;

      clock += 30_000;
      await open('tenant-b');
      await settle(() => expect(failRead).toBeDefined());
      expect(text()).toContain('snapshot of tenant-a');
      expect(text()).not.toContain('Health snapshot is stale');
      expect(region('Admin audit pipeline')?.textContent).toContain('Current backlog and limits');

      clock += 30_000;
      await act(async () => failRead!());
      await settle(() => expect(text()).toContain('Health status could not refresh'));
      expect(text()).toContain(`Last successful observation: ${formatDateTime(observedAt)}`);
      expect(text()).not.toContain('snapshot of tenant-a');
    });

    it("gives the newest snapshot its own age, not that of the namespace's older one", async () => {
      answer = snapshotOf;
      await open('tenant-a');
      await settle(() => expect(text()).toContain('snapshot of tenant-a'));
      clock += 120_000;
      await open('tenant-b');
      await settle(() => expect(text()).toContain('snapshot of tenant-b'));
      const observedAt = clock;

      answer = pending;
      await open('tenant-a');
      await settle(() => expect(failRead).toBeDefined());
      expect(text()).toContain('snapshot of tenant-b');
      expect(text()).not.toContain('Health snapshot is stale');
      expect(region('Admin audit pipeline')?.textContent).toContain('Current backlog and limits');

      await act(async () => failRead!());
      await settle(() => expect(text()).toContain('Health status could not refresh'));
      expect(text()).toContain(`Last successful observation: ${formatDateTime(observedAt)}`);
    });

    it('does not count a failure that is older than the newest snapshot', async () => {
      answer = snapshotOf;
      await open('tenant-a');
      await settle(() => expect(text()).toContain('snapshot of tenant-a'));
      answer = () => Promise.reject(new TypeError('offline'));
      await act(async () => { await harness.client.refetchQueries({ queryKey: ['health', 'tenant-a'] }); });
      await settle(() => expect(text()).toContain('Health status could not refresh'));

      answer = selected => selected === 'tenant-b' ? snapshotOf(selected) : pending();
      await open('tenant-b');
      await settle(() => expect(text()).toContain('snapshot of tenant-b'));
      await open('tenant-a');
      expect(harness.client.getQueryState(['health', 'tenant-a'])?.status).toBe('error');
      expect(text()).toContain('snapshot of tenant-b');
      expect(text()).not.toContain('Health status could not refresh');
    });

    it('counts a failure across further switches until a newer read succeeds', async () => {
      const observedAt = clock;
      const expectFailure = () => {
        expect(text()).toContain('Health status could not refresh');
        expect(text()).toContain(`Last successful observation: ${formatDateTime(observedAt)}`);
        expect(text()).not.toContain('snapshot of tenant-a');
      };
      answer = selected => selected === 'tenant-a'
        ? snapshotOf(selected) : Promise.reject(new TypeError('offline'));
      await open('tenant-a');
      await settle(() => expect(text()).toContain('snapshot of tenant-a'));
      await open('tenant-b');
      await settle(expectFailure);

      // Another read for the same namespace, then the first one for a third.
      answer = pending;
      await act(async () => { void harness.client.refetchQueries({ queryKey: ['health', 'tenant-b'] }); });
      await settle(() => expect(failRead).toBeDefined());
      expectFailure();
      failRead = undefined;
      await open('tenant-c');
      await settle(() => expect(failRead).toBeDefined());
      expectFailure();
      // The snapshot itself, from its own namespace, is still the older read.
      await open('tenant-a');
      expectFailure();

      answer = snapshotOf;
      await act(async () => { await harness.client.refetchQueries({ queryKey: ['health', 'tenant-a'] }); });
      await settle(() => expect(text()).toContain('snapshot of tenant-a'));
      expect(text()).not.toContain('Health status could not refresh');
    });

    it('marks the last snapshot stale when it expires during a pending read', async () => {
      answer = selected => selected === 'tenant-a' ? snapshotOf(selected) : pending();
      await open('tenant-a');
      await settle(() => expect(text()).toContain('snapshot of tenant-a'));

      // 50 ms before the page's limit of two refreshes. The clock then stands
      // still, so no other render could find the snapshot expired.
      clock += 59_950;
      await open('tenant-b');
      await settle(() => {
        expect(failRead).toBeDefined();
        expect(text()).toContain('Health snapshot is stale');
      });
      expect(text()).toContain('snapshot of tenant-a');
      expect(harness.client.getQueryState(['health', 'tenant-b'])?.status).toBe('pending');
    });

    it('does not take a newer snapshot with the same arrival time for the expired one', async () => {
      let finishRead: ((response: Response) => void) | undefined;
      answer = selected => selected === 'tenant-a' ? snapshotOf(selected)
        : new Promise<Response>(resolve => { finishRead = resolve; });
      await open('tenant-a');
      await settle(() => expect(text()).toContain('snapshot of tenant-a'));
      const observedAt = clock;
      clock += 59_950;
      await open('tenant-b');
      await settle(() => {
        expect(finishRead).toBeDefined();
        expect(text()).toContain('Health snapshot is stale');
      });

      clock = observedAt;
      await act(async () => finishRead!(snapshotOf('tenant-b')));
      await settle(() => expect(text()).toContain('snapshot of tenant-b'));
      answer = pending;
      await open('tenant-c');
      await settle(() => expect(failRead).toBeDefined());
      for (const selected of ['tenant-a', 'tenant-b']) {
        expect(harness.client.getQueryState(['health', selected])?.dataUpdatedAt).toBe(observedAt);
      }
      expect(text()).toContain('snapshot of tenant-b');
      expect(text()).not.toContain('Health snapshot is stale');
    });
  });

  it('keeps omitted sections absent and distinguishes null/unknown from zero', async () => {
    stubFetch(() => Response.json({ ...detailedHealth, logging: { stdout: null, stderr: null },
      database: { status: 'connected', pool: { size: 2 } }, kafka_logging: [], ai_transcript_audit: [] }));
    await harness.render(<StatusPage />);
    await settle(() => expect(harness.host.textContent).toContain('No sink snapshot'));
    expect(region('Gateway listeners')).toBeNull();
    expect(region('Remote JWKS trust')).toBeNull();
    expect(harness.host.textContent).toContain('unknown active');
    expect(harness.host.textContent).toContain('No Kafka sink generations reported');
    expect(harness.host.textContent).toContain('No AI transcript audit instances reported');
  });

  it('marks cumulative loss as history even after a sink recovers', async () => {
    stubFetch(() => Response.json({ ...detailedHealth, logging: { stdout: logSink, stderr: null } }));
    await harness.render(<StatusPage />);
    await settle(() => expect(region('Process logging · stdout')?.textContent).toContain('Historical failures / loss'));
    expect(region('Process logging · stdout')?.textContent).toContain('not a current failure rate');
    expect(region('Process logging · stdout')?.className).toContain('border-warning');
  });

  it('does not keep a green process verdict after a refresh failure', async () => {
    let failed = false;
    stubFetch(() => { if (failed) throw new TypeError('offline'); return Response.json(detailedHealth); });
    await harness.render(<StatusPage />);
    await settle(() => expect(harness.host.textContent).toContain('Collection disabled'));
    failed = true;
    await act(async () => { await harness.client.refetchQueries({ queryKey: ['health'] }); });
    await settle(() => expect(harness.host.textContent).toContain('Health status could not refresh'));
    expect(harness.host.textContent).not.toContain('Collection disabled');
    expect(harness.host.textContent).not.toContain('Ready');
  });
});

describe('database mTLS DNS admission fence', () => {
  const OLDEST = 1_763_683_200_000;
  // The fence changes neither the coarse verdict nor the database status, so
  // a fenced snapshot can still report both healthy.
  const fenced: HealthResponse = {
    ...detailedHealth,
    database: {
      status: 'connected', type: 'mongodb',
      mtls_dns_admission_fence: {
        fenced: true, retained_fences: 2, namespaces: ['tenant-a', 'tenant-b'], oldest_retained_since_unix_ms: OLDEST,
      },
    },
  };

  it('is an operational finding only while fenced', () => {
    expect(healthFindings(fenced)).toContain('Database mTLS DNS admission fenced');
    expect(healthFindings({ ...detailedHealth, database: { status: 'connected' } })).toEqual([]);
    expect(healthFindings(detailedHealth)).toEqual([]);
  });

  it('alerts and renders the fence under the Database card despite a coarse OK', async () => {
    stubFetch(() => Response.json(fenced));
    await harness.render(<StatusPage />);
    await settle(() => expect(harness.host.textContent).toContain('Operational diagnostics need attention'));
    const findings = harness.host.querySelector('[role="status"]');
    expect(findings?.textContent).toContain('Database mTLS DNS admission fenced');
    const fence = region('mTLS DNS admission fence');
    expect(fence).not.toBeNull();
    const databaseCard = [...harness.host.querySelectorAll('h2')].find((h) => h.textContent === 'Database')?.parentElement;
    expect(databaseCard?.contains(fence ?? null)).toBe(true);
    expect(fence?.textContent).toContain('fail closed with HTTP 503');
    expect(fence?.textContent).not.toContain('uncertain');
    expect(fence?.textContent).toContain('other namespaces are unaffected');
    expect(fence?.textContent).toContain('Normally a fence clears');
    expect(fence?.textContent).toContain('restart the process');
    expect(fence?.textContent).toContain('remove the exact owner-qualified admission lock');
    expect(fence?.textContent).toContain('remove any remaining lock, and restart the process');
    expect(fence?.querySelector('a')?.getAttribute('href'))
      .toBe('https://github.com/ferrum-edge/ferrum-edge/blob/main/docs/mongodb.md#retained-mtls-dns-admission-fences');
    const fields = Object.fromEntries([...(fence?.querySelectorAll('dl > div') ?? [])]
      .map((row) => [row.querySelector('dt')?.textContent, row.querySelector('dd')?.textContent]));
    expect(fields).toEqual({
      'Retained fences': '2',
      'Oldest retained since': formatDateTime(OLDEST),
      Namespaces: 'tenant-a, tenant-b',
    });
  });

  it('reports an absent oldest timestamp as not reported', async () => {
    const { oldest_retained_since_unix_ms: _omitted, ...fence } = fenced.database!.mtls_dns_admission_fence!;
    stubFetch(() => Response.json({ ...fenced, database: { ...fenced.database, mtls_dns_admission_fence: fence } }));
    await harness.render(<StatusPage />);
    await settle(() => expect(region('mTLS DNS admission fence')).not.toBeNull());
    expect(region('mTLS DNS admission fence')?.textContent).toContain('Oldest retained sinceNot reported');
  });

  const fenceFields = () => Object.fromEntries([...(region('mTLS DNS admission fence')?.querySelectorAll('dl > div') ?? [])]
    .map((row) => [row.querySelector('dt')?.textContent, row.querySelector('dd')?.textContent]));

  it('keeps the alert but reports malformed details as not reported', async () => {
    const malformed = { fenced: true, retained_fences: { count: 2 }, namespaces: ['tenant-a', { name: 'tenant-b' }, 7],
      oldest_retained_since_unix_ms: 'yesterday' };
    stubFetch(() => Response.json({ ...fenced, database: { ...fenced.database, mtls_dns_admission_fence: malformed } }));
    await harness.render(<StatusPage />);
    await settle(() => expect(region('mTLS DNS admission fence')).not.toBeNull());
    expect(harness.host.querySelector('[role="status"]')?.textContent).toContain('Database mTLS DNS admission fenced');
    expect(fenceFields()).toEqual({
      'Retained fences': 'Not reported',
      'Oldest retained since': 'Not reported',
      Namespaces: 'Not reported',
    });
    // Without a usable list, no namespace is called unaffected.
    const text = region('mTLS DNS admission fence')?.textContent;
    expect(text).toContain('mTLS DNS admissions for the affected namespaces fail closed with HTTP 503');
    expect(text).not.toContain('other namespaces are unaffected');
    expect(text).not.toContain('tenant-a');
  });

  it('keeps the fence alert and details when other database fields are malformed', async () => {
    stubFetch(() => Response.json({
      ...fenced,
      database: {
        ...fenced.database,
        status: { value: 'connected' },
        type: ['mongodb'],
        pool: { active: { n: 1 }, idle: 2, size: null, read_replica: { active: { count: 1 }, idle: 3, size: [4] } },
        error: { message: 'x' },
      },
    }));
    await harness.render(<StatusPage />);
    await settle(() => expect(region('mTLS DNS admission fence')).not.toBeNull());
    expect(harness.host.querySelector('[role="status"]')?.textContent).toContain('Database mTLS DNS admission fenced');
    expect(harness.host.textContent).toContain('StatusNot reported');
    expect(harness.host.textContent).toContain('unknown active / 2 idle / unknown total');
    expect(harness.host.textContent).toContain('Read replica activeNot reported');
    expect(harness.host.textContent).toContain('Read replica idle3');
    expect(harness.host.textContent).toContain('Read replica sizeNot reported');
  });

  it.each([
    ['a zero count', { retained_fences: 0 }, 'Retained fences'],
    ['a negative count', { retained_fences: -1 }, 'Retained fences'],
    ['a fractional count', { retained_fences: 1.5 }, 'Retained fences'],
    ['a negative timestamp', { oldest_retained_since_unix_ms: -1 }, 'Oldest retained since'],
    ['a fractional timestamp', { oldest_retained_since_unix_ms: 1.5 }, 'Oldest retained since'],
    ['a timestamp past the Date range', { oldest_retained_since_unix_ms: 8.64e15 + 1 }, 'Oldest retained since'],
    ['an empty namespace list', { namespaces: [] }, 'Namespaces'],
    ['an empty namespace name', { namespaces: [''] }, 'Namespaces'],
    ['a list with an empty namespace name', { namespaces: ['tenant-a', ''] }, 'Namespaces'],
    ['an invalid namespace name', { namespaces: ['tenant-a', 'tenant b'] }, 'Namespaces'],
  ])('reports %s as not reported and keeps the alert', async (_label, override, field) => {
    stubFetch(() => Response.json({ ...fenced, database: { ...fenced.database,
      mtls_dns_admission_fence: { ...fenced.database!.mtls_dns_admission_fence, ...override } } }));
    await harness.render(<StatusPage />);
    await settle(() => expect(region('mTLS DNS admission fence')).not.toBeNull());
    expect(fenceFields()[field]).toBe('Not reported');
    if (field === 'Namespaces') {
      expect(region('mTLS DNS admission fence')?.textContent).toContain('mTLS DNS admissions for the affected namespaces');
      expect(region('mTLS DNS admission fence')?.textContent).not.toContain('other namespaces are unaffected');
    }
    expect(harness.host.querySelector('[role="status"]')?.textContent).toContain('Database mTLS DNS admission fenced');
  });

  it.each([['the string "false"', 'false'], ['the string "true"', 'true'], ['false', false]])(
    'shows no fence and no finding for a fenced flag of %s', async (_label, flag) => {
      const body = { ...fenced, database: { ...fenced.database,
        mtls_dns_admission_fence: { ...fenced.database!.mtls_dns_admission_fence, fenced: flag } } };
      expect(healthFindings(body as HealthResponse)).toEqual([]);
      stubFetch(() => Response.json(body));
      await harness.render(<StatusPage />);
      await settle(() => expect(harness.host.textContent).toContain('mongodb'));
      expect(region('mTLS DNS admission fence')).toBeNull();
      expect(harness.host.textContent).not.toContain('Operational diagnostics need attention');
    },
  );

  it('renders nothing for a gateway that omits the fence (Edge v0.9.20)', async () => {
    stubFetch(() => Response.json({ ...detailedHealth, database: { status: 'connected', type: 'sqlite' } }));
    await harness.render(<StatusPage />);
    await settle(() => expect(harness.host.textContent).toContain('sqlite'));
    expect(region('mTLS DNS admission fence')).toBeNull();
    expect(harness.host.textContent).not.toContain('Operational diagnostics need attention');
  });
});
