import { act } from 'react';
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { button, createHarness, click, fill, page, settle, stubFetch } from '@/test/__tests__/harness';
import { detailedHealth } from '@/test/__tests__/healthFixtures';
import { CapabilityProvider } from '@/stores/capabilities';
import type { GatewayRole } from '@/lib/capabilities';
import ProxyDetailPage from './$proxyId';
import ApiSpecsPage from '../api-specs';

let namespace: string;
let role: GatewayRole;
// A namespace switch reaches subscribers the way NamespaceProvider's context
// does. Re-rendering the root is not enough: the router keeps route
// components mounted without re-rendering them.
const namespaceListeners = new Set<() => void>();
const subscribeNamespace = (listener: () => void) => {
  namespaceListeners.add(listener);
  return () => { namespaceListeners.delete(listener); };
};
vi.mock('@/stores/namespace', async () => {
  const { useSyncExternalStore } = await import('react');
  return { useNamespace: () => {
    const current = useSyncExternalStore(subscribeNamespace, () => namespace);
    return { selectedNamespace: current, scope: { namespace: current } };
  } };
});
async function switchNamespace(next: string) {
  await act(async () => { namespace = next; namespaceListeners.forEach(listener => listener()); });
}
vi.mock('@/stores/auth', () => ({ useAuth: () => ({ principal: { role } }) }));
let harness: ReturnType<typeof createHarness>;
let requests: Request[];
let bindingStatus: number;
let noBinding: boolean;
let pendingA: boolean;
let finishA: (response: Response) => void;
let pendingDocument: boolean;
let documentMissing: boolean;
let finishDocument: (response: Response) => void;
let holdList: boolean;
let finishList: (response: Response) => void;
// The whole spec list per namespace, for tests that open the API Specs page;
// null answers every list from `bindings`.
let inventory: Record<string, ReturnType<typeof summary>[]> | null;

const proxy = {
  id: 'shared', name: 'Orders proxy', listen_path: '/orders', backend_scheme: 'http',
  backend_host: 'localhost', backend_port: 8080, hosts: [], strip_listen_path: false,
  preserve_host_header: false, backend_connect_timeout_ms: 5000,
  backend_read_timeout_ms: 5000, backend_write_timeout_ms: 5000,
  backend_tls_verify_server_cert: true, auth_mode: 'single', frontend_tls: false,
  passthrough: false, udp_idle_timeout_seconds: 60, allowed_ws_origins: [],
  response_body_mode: 'stream', plugins: [], created_at: '2026-09-19T12:00:00Z', updated_at: '2026-09-19T12:00:00Z',
};
const summary = (ns: string) => ({ id: `spec-${ns}`, proxy_id: 'shared', title: `API ${ns}`,
  spec_version: '3.1.0', spec_format: 'yaml', info_version: '1', tags: [], server_urls: [],
  operation_count: 2, uncompressed_size: 100, content_hash: 'hash',
  created_at: '2026-09-19T12:00:00Z', updated_at: '2026-09-19T12:00:00Z' });
const bindings = (ns: string) => ({ items: [summary(ns)], total: 1, limit: 2, offset: 0, next_offset: null });

beforeEach(() => {
  namespace = 'tenant-a'; role = 'admin'; requests = []; bindingStatus = 200; noBinding = false;
  pendingA = false; pendingDocument = false; documentMissing = false; finishA = () => {}; finishDocument = () => {};
  inventory = null; holdList = false; finishList = () => {};
  harness = createHarness();
  stubFetch(request => {
    requests.push(request);
    const url = new URL(request.url);
    const path = url.pathname.replace('/api/proxy/', '');
    const ns = request.headers.get('X-Ferrum-Namespace')!;
    if (path === 'health') return Response.json(detailedHealth);
    if (path === 'proxies/shared') return Response.json(proxy);
    if (path === 'api-specs') {
      if (pendingA && ns === 'tenant-a') return new Promise<Response>(resolve => { finishA = resolve; });
      if (bindingStatus !== 200) return Response.json({ error: 'Unavailable' }, { status: bindingStatus });
      if (inventory) {
        const proxyId = url.searchParams.get('proxy_id');
        if (holdList && proxyId === null) return new Promise<Response>(resolve => { finishList = resolve; });
        const matches = (inventory[ns] ?? []).filter(spec => proxyId === null || spec.proxy_id === proxyId);
        const offset = Number(url.searchParams.get('offset'));
        const limit = Math.min(Number(url.searchParams.get('limit')), 200); // Edge's cap
        const end = offset + limit;
        return Response.json({ items: matches.slice(offset, end), total: matches.length, limit, offset,
          next_offset: end < matches.length ? end : null });
      }
      return Response.json(noBinding ? { items: [], total: 0, limit: 2, offset: 0, next_offset: null } : bindings(ns));
    }
    if (path === 'api-specs/by-proxy/shared') {
      if (documentMissing) return Response.json({ error: 'API spec not found' }, { status: 404 });
      if (pendingDocument && ns === 'tenant-a') return new Promise<Response>(resolve => { finishDocument = resolve; });
      return new Response(`openapi: 3.1.0\n# document ${ns}`, { headers: { 'content-type': 'application/yaml' } });
    }
    return Response.json(page([]));
  });
});
afterEach(async () => { await harness.dispose(); vi.unstubAllGlobals(); });

async function mountAt(entry: string) {
  const parent = createRootRoute();
  const proxyRoute = createRoute({ getParentRoute: () => parent, path: '/proxies/$proxyId', component: ProxyDetailPage });
  const specRoute = createRoute({ getParentRoute: () => parent, path: '/api-specs', component: ApiSpecsPage });
  const router = createRouter({ routeTree: parent.addChildren([proxyRoute, specRoute]), history: createMemoryHistory({ initialEntries: [entry] }) });
  await act(async () => { await router.load(); });
  const render = () => harness.render(<CapabilityProvider><RouterProvider router={router} /></CapabilityProvider>);
  await render();
  return { router, render };
}
async function mount() {
  const mounted = await mountAt('/proxies/shared');
  await settle(() => expect(harness.host.textContent).toContain('Orders proxy'));
  return mounted;
}
/** Spec list reads as `[namespace, proxy_id]`, in order. */
const listReads = () => requests
  .filter(request => new URL(request.url).pathname.endsWith('/api-specs'))
  .map(request => [request.headers.get('X-Ferrum-Namespace'), new URL(request.url).searchParams.get('proxy_id')]);

describe('proxy bound-spec visibility', () => {
  it('shows the real spec UUID and navigates to its filtered API Specs list', async () => {
    await mount();
    await settle(() => expect(harness.host.textContent).toContain('API tenant-a'));
    const link = [...harness.host.querySelectorAll('a')].find(a => a.textContent === 'API tenant-a')!;
    expect(link.getAttribute('href')).toContain('/api-specs?');
    expect(link.getAttribute('href')).toContain('spec-tenant-a');
    expect(link.getAttribute('href')).not.toContain('spec=shared');
    expect(link.getAttribute('href')).toContain('proxy=shared');
    await act(async () => link.click());
    await settle(() => expect(harness.host.querySelector('h1')?.textContent).toBe('API Specs'));
    expect(harness.host.querySelector<HTMLInputElement>('input')?.value).toBe('spec-tenant-a');
    expect(harness.host.textContent).toContain('API tenant-a');
    expect(listReads().every(([, proxyId]) => proxyId === 'shared')).toBe(true);
  });

  it('reads the bound raw document under the captured namespace without changing the editor', async () => {
    await mount();
    await settle(() => expect(harness.host.textContent).toContain('View bound document'));
    await click('View bound document');
    await settle(() => expect(harness.host.textContent).toContain('# document tenant-a'));
    const read = requests.find(r => new URL(r.url).pathname.endsWith('/by-proxy/shared'))!;
    expect(read.headers.get('accept')).toBe('application/yaml');
    expect(read.headers.get('X-Ferrum-Namespace')).toBe('tenant-a');
    expect(requests.every(r => r.method === 'GET')).toBe(true);
    expect(harness.host.textContent).toContain('Config');
  });

  it('explains a binding removed between the summary and document reads', async () => {
    documentMissing = true;
    await mount();
    await settle(() => expect(harness.host.textContent).toContain('View bound document'));
    await click('View bound document');
    await settle(() => expect(harness.host.textContent).toContain('No spec is now bound'));
    expect(harness.host.textContent).not.toContain('Bound spec document unavailable');
  });

  it('offers readable summaries while explaining the admin-only raw document for viewers', async () => {
    role = 'viewer';
    await mount();
    await settle(() => expect(harness.host.textContent).toContain('API tenant-a'));
    expect(harness.host.textContent).toContain('admin role is required');
    expect(harness.host.textContent).not.toContain('View bound document');
    expect(requests.some(r => r.url.includes('/by-proxy/'))).toBe(false);
  });

  it('distinguishes a successful empty list from a failed summary read', async () => {
    noBinding = true;
    await mount();
    await settle(() => expect(harness.host.textContent).toContain('No API spec is bound'));
    bindingStatus = 503;
    await act(async () => { await harness.client.refetchQueries({ queryKey: ['apiSpecs'] }); });
    await settle(() => expect(harness.host.textContent).toContain('API spec bindings could not refresh'));
    expect(harness.host.textContent).not.toContain('No API spec is bound');
  });

  it('abandons a metadata read when the namespace changes', async () => {
    pendingA = true;
    await mount();
    await settle(() => expect(requests.some(r => new URL(r.url).pathname.endsWith('/api-specs'))).toBe(true));
    expect(harness.host.textContent).not.toContain('No API spec is bound');
    await switchNamespace('tenant-b');
    await settle(() => expect(harness.host.textContent).toContain('API tenant-b'));
    await act(async () => finishA(Response.json(bindings('tenant-a'))));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(harness.client.getQueryData(['apiSpecs', 'tenant-a', 'byProxy', 'shared'])).toBeUndefined();
    expect(harness.host.textContent).not.toContain('API tenant-a');
  });

  it('retires the document view on an editor identity switch', async () => {
    pendingDocument = true;
    await mount();
    await settle(() => expect(harness.host.textContent).toContain('View bound document'));
    await click('View bound document');
    await settle(() => expect(requests.some(r => r.url.includes('/by-proxy/'))).toBe(true));
    await switchNamespace('tenant-b');
    await settle(() => expect(harness.host.textContent).toContain('API tenant-b'));
    await act(async () => finishDocument(new Response('old namespace document', { headers: { 'content-type': 'application/yaml' } })));
    await settle(() => expect(harness.client.getQueryData(['apiSpecDocument', 'tenant-a', 'byProxy', 'shared'])).toBeDefined());
    expect(harness.host.textContent).not.toContain('old namespace document');
    expect(harness.host.textContent).toContain('View bound document');
  });
});

describe('API Specs page opened from a proxy link', () => {
  const link = '/api-specs?spec=spec-tenant-a&proxy=shared';
  const bound = summary('tenant-a');
  const others = Array.from({ length: 600 }, (_, index) => ({
    ...summary('tenant-a'), id: `other-${index}`, proxy_id: `proxy-${index}`, title: `Other ${index}`,
  }));
  // 601 specs at Edge's 200 per page.
  const wholeList = Array.from({ length: 4 }, () => ['tenant-a', null]);
  const text = () => harness.host.textContent;

  it('answers from the filtered read, and searches every spec once the text is edited', async () => {
    inventory = { 'tenant-a': [...others, bound] };
    await mountAt(link);
    await settle(() => expect(text()).toContain('API tenant-a'));
    expect(text()).not.toContain('Other ');
    expect(text()).not.toContain('is not bound');
    expect(listReads()).toEqual([['tenant-a', 'shared']]);
    expect(requests.some(request => new URL(request.url).pathname.includes('/api-specs/'))).toBe(false);

    await fill(harness.host.querySelector('input')!, 'Other 599');
    await settle(() => expect(text()).toContain('proxy-599'), { timeout: 5000 });
    expect(text()).not.toContain('API tenant-a');
    expect(listReads()).toEqual([['tenant-a', 'shared'], ...wholeList]);
  });

  it('says when the proxy has no spec and searches the list for a deleted one', async () => {
    inventory = { 'tenant-a': [...others, { ...bound, id: 'unrelated', proxy_id: 'elsewhere' }] };
    await mountAt(link);
    await settle(() => expect(text()).toContain('No matching specs'));
    expect(text()).toContain('Spec spec-tenant-a is not bound to proxy shared in this namespace. That proxy has no bound spec.');
    expect(listReads()).toEqual([['tenant-a', 'shared'], ...wholeList]);
  });

  it('still lists a spec that moved to another proxy, and names the one that replaced it', async () => {
    inventory = { 'tenant-a': [
      { ...bound, proxy_id: 'elsewhere' },
      { ...bound, id: 'replacement', title: 'Replacement API' },
    ] };
    await mountAt(link);
    await settle(() => expect(text()).toContain('proxy: elsewhere'));
    expect(text()).toContain('That proxy is bound to spec replacement.');
    expect(text()).not.toContain('Replacement API');
  });

  it('lists from the whole collection when the gateway returns several specs for the proxy', async () => {
    inventory = { 'tenant-a': [bound, { ...bound, id: 'second', title: 'Second API' }] };
    await mountAt(link);
    await settle(() => expect(text()).toContain('API tenant-a'));
    expect(text()).not.toContain('is not bound');
    expect(text()).not.toContain('Second API');
    expect(listReads()).toEqual([['tenant-a', 'shared'], ['tenant-a', null]]);
  });

  it('reports a failed lookup as unavailable, not as a missing spec', async () => {
    bindingStatus = 503;
    await mountAt(link);
    await settle(() => expect(text()).toContain('API specs unavailable'));
    expect(text()).not.toContain('is not bound');
    expect(text()).not.toContain('No matching specs');
    expect(listReads()).toEqual([['tenant-a', 'shared']]);
  });

  it('looks the link up again in the namespace switched to', async () => {
    inventory = { 'tenant-a': [bound], 'tenant-b': [summary('tenant-b')] };
    await mountAt(link);
    await settle(() => expect(text()).toContain('API tenant-a'));
    await switchNamespace('tenant-b');
    await settle(() => expect(text()).toContain('No matching specs'));
    expect(text()).toContain('That proxy is bound to spec spec-tenant-b.');
    expect(text()).not.toContain('API tenant-a');
    expect(listReads()).toEqual([['tenant-a', 'shared'], ['tenant-b', 'shared'], ['tenant-b', null]]);
  });

  const lookupKey = ['apiSpecs', 'tenant-a', 'byProxy', 'shared'];
  const seedOutdatedLookup = () =>
    harness.client.setQueryData(lookupKey, [], { updatedAt: Date.now() - 60_000 });

  it('waits for the refresh of an outdated empty lookup before concluding anything', async () => {
    seedOutdatedLookup();
    inventory = { 'tenant-a': [...others, bound] };
    pendingA = true;
    await mountAt(link);
    await settle(() => expect(listReads()).toHaveLength(1));
    expect(text()).not.toContain('is not bound');
    expect(text()).not.toContain('No matching specs');
    await act(async () => finishA(Response.json(bindings('tenant-a'))));
    await settle(() => expect(text()).toContain('API tenant-a'));
    expect(text()).not.toContain('is not bound');
    expect(listReads()).toEqual([['tenant-a', 'shared']]);
  });

  it('shows a failed refresh of an outdated empty lookup as failed', async () => {
    seedOutdatedLookup();
    bindingStatus = 503;
    await mountAt(link);
    await settle(() => expect(text()).toContain('API specs could not refresh'));
    expect(text()).not.toContain('is not bound');
    expect(text()).not.toContain('No matching specs');
    expect(listReads()).toEqual([['tenant-a', 'shared']]);
  });

  it('does not show a deleted spec from a list read before the lookup', async () => {
    // As in the app: a cached list younger than 30 seconds is not refetched.
    harness.client.setDefaultOptions({ queries: { retry: false, staleTime: 30_000 } });
    harness.client.setQueryData(['apiSpecs', 'tenant-a', 'all'], [bound]);
    inventory = { 'tenant-a': [] };
    holdList = true;
    await mountAt(link);
    await settle(() => expect(listReads()).toEqual([['tenant-a', 'shared'], ['tenant-a', null]]));
    expect(text()).toContain('is not bound to proxy shared');
    expect(text()).not.toContain('API tenant-a');
    expect(text()).not.toContain('No matching specs');
    await act(async () => finishList(Response.json({ items: [], total: 0, limit: 200, offset: 0, next_offset: null })));
    await settle(() => expect(text()).toContain('No matching specs'));
    expect(text()).not.toContain('API tenant-a');
  });

  it('stops the lookup when the namespace changes, so its late error is dropped', async () => {
    inventory = { 'tenant-b': [summary('tenant-b')] };
    pendingA = true;
    await mountAt(link);
    await settle(() => expect(listReads()).toHaveLength(1));
    const lookup = vi.mocked(fetch).mock.calls
      .map(([request]) => request as Request)
      .find(request => new URL(request.url).pathname.endsWith('/api-specs'))!;
    expect(lookup.signal.aborted).toBe(false);
    await switchNamespace('tenant-b');
    await settle(() => expect(text()).toContain('That proxy is bound to spec spec-tenant-b.'));
    expect(lookup.signal.aborted).toBe(true);
    await act(async () => finishA(Response.json({ error: 'late' }, { status: 500 })));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(harness.client.getQueryState(lookupKey)?.error ?? null).toBeNull();
    expect(text()).not.toContain('unavailable');
  });

  it('keeps Replace and Delete disabled until a cached match is refreshed', async () => {
    harness.client.setQueryData(lookupKey, [bound], { updatedAt: Date.now() - 60_000 });
    inventory = { 'tenant-a': [{ ...bound, proxy_id: 'elsewhere' }] };
    pendingA = true;
    await mountAt(link);
    await settle(() => expect(listReads()).toHaveLength(1));
    expect(text()).toContain('API tenant-a');
    expect(button('Replace').disabled).toBe(true);
    expect(button('Delete spec API tenant-a').disabled).toBe(true);
    pendingA = false;
    await act(async () => finishA(Response.json({ items: [], total: 0, limit: 2, offset: 0, next_offset: null })));
    await settle(() => expect(text()).toContain('proxy: elsewhere'));
    expect(text()).toContain('is not bound to proxy shared');
    await settle(() => expect(button('Replace').disabled).toBe(false));
    expect(button('Delete spec API tenant-a').disabled).toBe(false);
  });
});
