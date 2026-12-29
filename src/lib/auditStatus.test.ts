import { describe, expect, it } from 'vitest';
import type { HealthResponse } from '@/api/types';
import { auditAloneBlocksWrites, auditCollectionState } from './auditStatus';
import { detailedHealth, auditPipeline } from '@/test/__tests__/healthFixtures';

describe('freshness of audit evidence', () => {
  it.each([
    { isStale: true }, { isFetching: true }, { isLoading: true }, { isError: true },
  ])('a retained detailed snapshot cannot prove disabled while %o', flags => {
    expect(auditCollectionState({ data: detailedHealth, isLoading: false, isError: false, ...flags })).toBe('unknown');
  });
  it('an enabled pipeline from a stale snapshot cannot prove currently enabled', () => {
    expect(auditCollectionState({ data: { ...detailedHealth, audit_pipeline: auditPipeline },
      isLoading: false, isError: false, isStale: true })).toBe('unknown');
  });
});

describe('writes blocked by the audit pipeline alone', () => {
  const blocked: HealthResponse = {
    ...detailedHealth, status: 'degraded', admin_writes_enabled: false,
    database: { status: 'connected' },
    audit_pipeline: { ...auditPipeline, available: false, last_unavailable_reason: 'spool_io_error' },
  };
  const failover = {
    primary_active: false, allow_writes: false,
    opt_in_writes_enabled_during_window: false, primary_failback_fenced: false,
  };

  it('is the only cause the snapshot shows', () => {
    expect(auditAloneBlocksWrites(blocked)).toBe(true);
    // A failover topology that allows writes does not block them.
    expect(auditAloneBlocksWrites({ ...blocked,
      database: { status: 'connected', failover_topology: { ...failover, allow_writes: true } } })).toBe(true);
  });

  it.each<[string, Partial<HealthResponse>]>([
    ['writes are enabled', { admin_writes_enabled: true }],
    ['the snapshot has no audit section', { audit_pipeline: undefined }],
    ['the pipeline is available', { audit_pipeline: auditPipeline }],
    ['the policy lets writes through', { audit_pipeline: { ...auditPipeline, available: false, policy: 'fail_open' } }],
    ['the admin API is read-only', { status: 'ok' }],
    ['the mode is read-only', { mode: 'file' }],
    ['the database is unavailable', { database: { status: 'disconnected' } }],
    ['the failover topology refuses writes', { database: { status: 'connected', failover_topology: failover } }],
  ])('is not when %s', (_cause, change) => {
    expect(auditAloneBlocksWrites({ ...blocked, ...change })).toBe(false);
  });
});
