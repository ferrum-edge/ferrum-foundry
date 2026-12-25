# Getting started: from nothing to an authenticated request

By the end you will have signed in through your identity proxy, created a
route, protected it with key authentication, and proved with two requests that
the route refuses an anonymous caller and serves an authenticated one
**through the real data plane**.

The commands are a walkthrough of the disposable **demo** stack. They route to
a backend that exists only there. To use a gateway and backend of your own,
read [Your own gateway and backend](#your-own-gateway-and-backend) first.

CI runs the same steps (`scripts/starter-journey.mjs`) against the checked-in
starter, the production Foundry image, and the pinned Ferrum Edge image
([compatibility.md](compatibility.md)). If the gateway's behavior changes under
this walkthrough, the build fails.

- The runnable stack: [`deploy/starter/`](../deploy/starter/README.md)
- The full configuration reference: [deployment.md](deployment.md)

## What you need

- Docker with Compose.
- Node.js in the `engines` range of [`package.json`](../package.json): 22
  from 22.22.2, 24 from 24.15.0, or 26 and later. The preflight in step 2
  runs on your host and imports the repository's npm dependencies, which
  step 2 installs with `npm ci`.
- `openssl`, which `bootstrap-demo.sh` uses to generate the demo secrets.
- `curl` and `python3` for the requests from step 3 on.
- Either your own Ferrum Edge gateway (the release named in
  [compatibility.md](compatibility.md)), a backend it can reach, and an OIDC
  provider, or nothing else:
  the `demo` profile brings up a disposable gateway, a disposable backend, and
  a stub identity provider, so you can walk through this first and connect
  real systems later.

## 1. Bring the stack up

Until Foundry v1.4.0 is published to Docker Hub and GHCR,
[`deploy/starter/compose.yaml`](../deploy/starter/compose.yaml) keeps its
default Foundry image pinned to the last published release (`v1.2.0`), while
the demo gateway already runs published Edge `v1.4.0`, the Edge release of the
Foundry v1.4.0 candidate pairing. To run the **Foundry v1.4.0 / Edge v1.4.0**
pairing before publication, build the local image as described below.

```bash
cd deploy/starter
./bootstrap-demo.sh
docker compose --profile demo up -d
```

To try a Foundry image built from this checkout instead, build it and pass it to
`bootstrap-demo.sh`, which saves the selection in `.env` for later Compose runs:
`docker build -f docker/Dockerfile -t ferrum-foundry:local .` at the repository
root, then `FOUNDRY_IMAGE=ferrum-foundry:local ./bootstrap-demo.sh`.

`bootstrap-demo.sh` writes throwaway secrets and refuses to overwrite an
existing `.env`. For your own gateway and IdP, do not use it: follow
[Your own gateway and backend](#your-own-gateway-and-backend) instead.

## 2. Run the preflight

```bash
(cd ../.. && npm ci)   # once per checkout: the dependencies the preflight imports
FERRUM_ADMIN_URL=http://127.0.0.1:9000 \
FOUNDRY_PREFLIGHT_URL=http://127.0.0.1:8088 \
node ../../scripts/starter-preflight.mjs --env .env --profile demo
```

These are the demo stack's URLs. For your own gateway, run the preflight as
the [starter README's production steps](../deploy/starter/README.md#production)
show.

The preflight checks:

- configuration shape and secret lengths;
- gateway reachability and TLS trust;
- that the gateway accepts the BFF's signing key and audience;
- that your namespace is served;
- that the front door refuses an anonymous request and a forged identity
  header. The forged request is one the BFF would serve if it arrived intact:
  the real proof secret, an admin role, and `FERRUM_NAMESPACE` both granted and
  selected.

With `--profile production` (the default) it also warns, without failing,
when **Sign out** would end only the proxy session and leave the identity
provider signed in (see the
[deployment guide](deployment.md#3-reverse-proxy-example-nginx-and-oauth2-proxy)).

It writes nothing and prints no secret.

`UNKNOWN` is not a pass. It means the check could not be done from where it
ran, and you still have to confirm it. The demo stack reports two: the admin URL
is plaintext, so gateway TLS trust does not apply.

## 3. Sign in

Open `http://127.0.0.1:8088` (demo) or your public URL (production).

In production the proxy runs the OIDC flow, maps your groups to a Ferrum role
and namespace grants, and asserts them to Foundry. In the demo profile a stub
supplies the identity; the group mapping, grants, and header handling are the
production ones. The demo opens the stub's sign-in page: choose **admin** to
follow this walkthrough (**operator** and **viewer** show the narrower roles,
and **unmapped** is a user the policy refuses). The choice is kept in a cookie
for that browser until you sign out, which returns you to the same page.

For the curl commands below, the demo stack names an identity with a header:

```bash
export FOUNDRY=http://127.0.0.1:8088
export IDENTITY='X-Demo-Identity: admin'     # demo only
export NAMESPACE='X-Ferrum-Namespace: ferrum-foundry-demo'
```

In production drop `IDENTITY` and use a real browser session. The proxy does
not accept a header as proof of who you are.

Writes are CSRF-protected, so start a session and keep its cookie:

```bash
COOKIES=$(mktemp)
CSRF=$(curl -s -c "$COOKIES" -H "$IDENTITY" "$FOUNDRY/api/auth/session" \
  | python3 -c 'import json,sys; print(json.load(sys.stdin)["csrfToken"])')
```

## 4. Choose a namespace

Every resource below lives in one namespace, named on each request by
`X-Ferrum-Namespace`. It must be one your identity was granted. Foundry answers
`403 Namespace access denied` for any other namespace, whatever your role.

## 5. Create an upstream and a route

`demo-backend:8081` below is a container of the `demo` profile. The
`production` profile starts no backend, so a route to that address cannot work
there.

```bash
curl -s -b "$COOKIES" -X POST "$FOUNDRY/api/proxy/upstreams?apply=sync" \
  -H "$IDENTITY" -H "$NAMESPACE" -H "X-CSRF-Token: $CSRF" \
  -H 'content-type: application/json' \
  -d '{
        "id": "starter-upstream",
        "name": "Starter backend",
        "algorithm": "round_robin",
        "targets": [{ "host": "demo-backend", "port": 8081, "weight": 1 }]
      }'

curl -s -b "$COOKIES" -X POST "$FOUNDRY/api/proxy/proxies?apply=sync" \
  -H "$IDENTITY" -H "$NAMESPACE" -H "X-CSRF-Token: $CSRF" \
  -H 'content-type: application/json' \
  -d '{
        "id": "starter-route",
        "name": "Starter route",
        "listen_path": "/starter",
        "backend_scheme": "http",
        "backend_host": "demo-backend",
        "backend_port": 8081,
        "upstream_id": "starter-upstream",
        "strip_listen_path": true,
        "hosts": []
      }'
```

`apply=sync` asks the gateway to wait until the change is live on the process
that served the request. **A stored row is not proof the route serves
traffic.** In database mode the row can be saved while the reload has not
applied; the gateway then answers `503` with `applied: false`. The UI shows
this as a live-apply banner. In a script, check the response, and treat the
data-plane request in step 8 as the real confirmation.

The route is already live, unauthenticated:

```bash
curl -s http://127.0.0.1:8000/starter/hello
# {"service":"starter-demo-backend","path":"/hello","saw_api_key":false}
```

## 6. Protect it with key authentication

Create the plugin configuration:

```bash
curl -s -b "$COOKIES" -X POST "$FOUNDRY/api/proxy/plugins/config?apply=sync" \
  -H "$IDENTITY" -H "$NAMESPACE" -H "X-CSRF-Token: $CSRF" \
  -H 'content-type: application/json' \
  -d '{
        "id": "starter-keyauth",
        "plugin_name": "key_auth",
        "scope": "proxy",
        "proxy_id": "starter-route",
        "enabled": true,
        "config": { "key_location": "header:X-API-Key" }
      }'
```

A plugin runs only when the proxy's own `plugins` list names it. The
plugin's `proxy_id` records intent, not attachment. Ferrum Edge 0.9.x in
`database` mode writes the association for you: a `201` for a proxy-scoped
plugin config means the gateway also appended
`{"plugin_config_id": "starter-keyauth"}` to the proxy in the same
transaction. The route is protected from now on. No consumer exists yet, so
even this request is refused:

```bash
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8000/starter/hello
# 401
```

Check the association where the gateway looks for it, on the proxy:

```bash
curl -s -b "$COOKIES" -H "$IDENTITY" -H "$NAMESPACE" \
  "$FOUNDRY/api/proxy/proxies/starter-route" \
  | python3 -c 'import json, sys; print(json.dumps(json.load(sys.stdin)["plugins"]))'
# [{"plugin_config_id": "starter-keyauth"}]
```

If the list does not name the plugin (on a gateway older than 0.9, for
example), the plugin exists and is enabled but does not run, and the route
stays open. Attach it yourself with the call below. On a gateway that already
attached it, the call changes nothing; CI sends it anyway and checks that.
Foundry's plugin editor makes the same check after every proxy-scoped plugin
write (see [plugin membership](plugin-membership.md)).

Proxy `PUT` is a **full replacement**: read the proxy, add the association if
it is missing, and send the whole object back. The `plugins` list you send
replaces the stored one, so keep the existing entries:

```bash
CURRENT=$(curl -s -b "$COOKIES" -H "$IDENTITY" -H "$NAMESPACE" \
  "$FOUNDRY/api/proxy/proxies/starter-route")

BODY=$(python3 - "$CURRENT" <<'PY'
import json, sys
proxy = json.loads(sys.argv[1])
for field in ("created_at", "updated_at", "namespace", "api_spec_id"):
    proxy.pop(field, None)
plugins = proxy.get("plugins") or []
if not any(entry["plugin_config_id"] == "starter-keyauth" for entry in plugins):
    plugins.append({"plugin_config_id": "starter-keyauth"})
proxy["plugins"] = plugins
print(json.dumps(proxy))
PY
)

curl -s -b "$COOKIES" -X PUT "$FOUNDRY/api/proxy/proxies/starter-route?apply=sync" \
  -H "$IDENTITY" -H "$NAMESPACE" -H "X-CSRF-Token: $CSRF" \
  -H 'content-type: application/json' -d "$BODY"
```

## 7. Create a consumer and copy its credential

```bash
curl -s -b "$COOKIES" -X POST "$FOUNDRY/api/proxy/consumers?apply=sync" \
  -H "$IDENTITY" -H "$NAMESPACE" -H "X-CSRF-Token: $CSRF" \
  -H 'content-type: application/json' \
  -d '{
        "id": "starter-consumer",
        "username": "starter-client",
        "credentials": { "keyauth": [{ "key": "starter-demo-key-do-not-reuse" }] }
      }'
```

**Copy the key now.** Later reads return it redacted as `[REDACTED]`, and the
UI shows a new credential only once, at creation. The key above is a throwaway
for this walkthrough; generate a real one with `openssl rand -base64 32`.

## 8. Prove it, both ways

A green health check proves the BFF is up. It proves nothing about your
route; these two requests do.

```bash
# Anonymous: must be refused by the gateway, not by the backend.
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8000/starter/hello
# 401

# Authenticated: must reach the backend.
curl -s -H 'X-API-Key: starter-demo-key-do-not-reuse' \
  http://127.0.0.1:8000/starter/hello
# {"service":"starter-demo-backend","path":"/hello","saw_api_key":false}
```

`saw_api_key: false` is correct. `key_auth` defaults to
`hide_credentials: true`, so the gateway strips the key before forwarding, and
your backend never sees a reusable credential.

The `service`, `path` and `saw_api_key` fields come from the demo backend. Your
own backend answers with its own response, at your own data-plane origin; see
[Your own gateway and backend](#your-own-gateway-and-backend).

## 9. Check what the gateway reports

In the UI: **Proxies**, **Upstreams**, **Plugins**, and **Consumers** show what
you created, **Health** shows Foundry's connection to the gateway, and
**Audit Log** shows the record of the changes you just made: one row per
create or update, with the actor and outcome. Sign in as the demo **admin** to
read them: the page is in every role's navigation, but the gateway serves
audit rows only to an admin, so **operator** and **viewer** get an access error
there. In a browser at `http://127.0.0.1:8088`, choose **admin** on the demo
sign-in page from step 3 (or sign out and choose **admin** if you signed in
with another role). The same rows from the shell:

```bash
curl -s -H "$IDENTITY" -H "$NAMESPACE" "$FOUNDRY/api/proxy/audit?limit=20"
```

The demo gateway turns mutation audit on (`FERRUM_ADMIN_AUDIT_ENABLED=true`);
Ferrum Edge leaves it off by default.

Every starter identity, the demo **admin** included, is scoped to the
`ferrum-foundry-demo` namespace, so the fleet-wide **Dashboard** and
**Metrics** pages are not in its navigation, and Health and the Audit Log show
the audit pipeline's collection status as *Unknown*. Those need an
unrestricted admin identity; see
[every starter identity is scoped](../deploy/starter/README.md#still-yours-to-decide).

**No audit rows does not mean no changes.** Audit collection can be disabled
on the gateway, so Foundry reports collection status separately from the row
count. On your own gateway, check that status as an unrestricted admin before
trusting an empty list.

## 10. Tear down

Run this in `deploy/starter`, the directory step 1 entered:

```bash
docker compose --profile demo down -v
```

This removes the disposable gateway, its database, the backend, and the
network. It leaves `.env` and `secrets/ferrum-proxy-secret.conf`; delete them
yourself.

For a production stack, `docker compose --profile production down` stops
Foundry and the proxy and leaves your gateway alone. Foundry stores nothing of
its own; everything you created lives in the gateway.

**Do not run the demo seeder against a gateway you care about.**
`scripts/seed-demo-gateway.mjs` replaces a whole namespace and is not part of
setup.

## Your own gateway and backend

The starter's `production` profile runs Foundry, nginx, and oauth2-proxy. It
starts no gateway and no backend: you supply both, and an OIDC provider.

1. **Bring up the stack.** Follow the
   [starter README's production steps](../deploy/starter/README.md#production),
   preflight included, in place of steps 1 and 2 above. Do not run
   `bootstrap-demo.sh`, and do not point the `demo` profile at real systems: its
   identity stub trusts whoever names an identity.
2. **Sign in and choose a namespace.** Open your public URL and sign in
   through your provider as a user the policy maps to `admin`, the role this
   walkthrough uses; the demo identity header does not work here. The
   namespace must be one your gateway serves and
   `nginx/identity/policy.conf` grants your group. The file ships with
   `ferrum-foundry-demo`, so replace it with your own.
3. **Choose a backend the gateway can reach.** The gateway connects to it, not
   Foundry or your browser, so its host name must resolve and its port must be
   open from where the gateway runs.
4. **Create the resources of steps 5 to 7** in the UI, under **Upstreams**,
   **Proxies**, **Plugins**, and **Consumers**, with your values. The
   upstream, proxy, and plugin forms do not ask for the ids that the demo
   commands set; Ferrum Edge generates them. So after you create the upstream, copy its id from the
   **Upstreams** page into **Upstream ID** on the proxy form, and for the
   `key_auth` plugin choose scope **Proxy** and select the proxy you created.

   | Demo value | Yours |
   | --- | --- |
   | Ids such as `starter-upstream` and `starter-route` | The ids Ferrum Edge generates |
   | Upstream target `demo-backend`, port `8081` | Your backend's host and port |
   | Proxy `backend_host` and `backend_port` | The same host and port |
   | `backend_scheme` `http` | `https` if your backend serves TLS; keep certificate verification on |
   | `listen_path` `/starter`, with `strip_listen_path` on | A path no other route uses. With stripping on, `/starter/hello` reaches the backend as `/hello`; turn it off if the backend expects the full path |
   | Namespace `ferrum-foundry-demo` | The namespace from item 2, for every resource |
   | Key `starter-demo-key-do-not-reuse` | A generated key. The demo key is published on this page |

   **The route is open until its `key_auth` plugin is live.** Between steps 5
   and 6 anyone who reaches the data plane can call the backend, so use one
   that is safe to expose for that time.
5. **Verify through the data plane.** First call the backend directly and note
   what it answers for a path you know. Then send the same path through the
   route, at your gateway's data-plane origin, without a key and with it:

   ```bash
   export DATA_PLANE=https://gateway.example.com   # your data-plane origin
   export ROUTE=/your-listen-path/known-path       # listen path + backend path
   read -rs API_KEY                                # paste the consumer's key, then Enter

   # Anonymous: must be 401.
   curl -s -o /dev/null -w '%{http_code}\n' "$DATA_PLANE$ROUTE"

   # Authenticated: must be your backend's own answer.
   # The header goes through standard input, so the key is not in curl's arguments.
   printf 'X-API-Key: %s\n' "$API_KEY" | curl -si -H @- "$DATA_PLANE$ROUTE"

   unset API_KEY
   ```

   The second response must match what the backend answered directly. A `401`
   on the first request alone does not prove that the backend is reachable.

To see the audit rows, open **Audit Log** in the browser session you signed in
with. Step 9's `curl` command works only on the demo, because the production
proxy requires a signed-in session. Ferrum Edge records no audit rows unless
mutation audit is turned on.

## If something did not work

| Symptom | Where to look |
| --- | --- |
| The sign-in page loops, or the SPA shows a session error | The proxy's `@signin` split: an XHR to `/api/…` must get a raw `401`, not a redirect or an HTML page |
| Logged in, but every request is `401` | The group-to-role map asserted no role. An unmapped user is denied by design — check `nginx/identity/policy.conf` against your IdP's group names |
| `403 Namespace access denied` | `X-Ferrum-Namespaces` does not grant the namespace in `X-Ferrum-Namespace` (Foundry refuses), or the gateway does not serve it |
| Every admin call is `401` at the gateway | `FERRUM_JWT_SECRET` must equal the gateway's `FERRUM_ADMIN_JWT_SECRET`, and `FERRUM_JWT_AUDIENCE` its `FERRUM_ADMIN_JWT_AUDIENCE`. The preflight reports this directly |
| A write returns `403` with a CSRF message | Start a session first and send its `X-CSRF-Token` with the session cookie |
| The route answers but ignores the plugin | The proxy's `plugins` list does not name the plugin (step 6 shows how to check and attach it), or the plugin is `enabled: false` |
| A save returned `503` with `applied: false` | The row is durable but the reload did not apply. The change is not live; check the gateway's logs before changing anything else |

Run the preflight again after any change. It changes nothing and is safe to
repeat.
