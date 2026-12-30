# Release and supply-chain gates

No image or GitHub release is published until every job in the reusable CI
workflow (`.github/workflows/ci.yml`) has passed:

1. **Quality Gate** (Node 22 and 24): zero-warning lint, frontend, server, and
   E2E type checks, the full test suite with coverage floors, a
   production-dependency audit that fails on any moderate or worse advisory
   (`npm audit --omit=dev --audit-level=moderate`), a non-blocking full-tree
   audit report that includes dev dependencies, and a production build.
2. **Pinned Gateway Contract**: runs against the Ferrum Edge image pinned as
   `edge.image` in `docs/compatibility.json`, with admin JWT audience and
   namespace-claim enforcement on. It checks the guided plugin schemas, the
   plugin sensitivity table and the server-owned subset `traffic_policy` fields
   (`npm run check:subset-traffic-policy`, the `readOnly` properties of
   `SubsetTrafficPolicy` in Edge's `openapi.yaml`) against their pinned
   sources (moving the pin re-reads all three; see
   [Changing the pairing](compatibility.md#changing-the-pairing)), admits every
   [plugin template](plugin-defaults.md), seeds the same destructive demo
   payload twice, verifies the exported backup state, and sends live public,
   anonymous (must be rejected), key, basic, JWT, multi-auth, and response-mock
   traffic. It also compares the UI's capability model with the gateway's
   answers as `viewer`, `operator`, and `admin`, on that image and on a second
   copy started with `FERRUM_ADMIN_READ_ONLY=true`.
3. **Deployment Starter** and **Critical Journeys**: bring up the checked-in
   starter with the production image (built once per run by **Production
   Image** and handed to both as an artifact) and the same gateway image, then
   run the first-success walkthrough and the
   [browser journeys](../e2e/README.md). **Starter Production Profile** runs
   the starter's production profile as shipped (TLS nginx and oauth2-proxy)
   against a mock OIDC provider: it completes a login with curl, checks the
   identity Foundry receives, and checks on the wire that nginx sets every
   forwarded header oauth2-proxy reads, that each login uses PKCE (an S256
   challenge on the authorize redirect, its verifier in the token request),
   and that oauth2-proxy believes forwarded headers only from the stack's own
   subnet ([production profile](../e2e/README.md#the-production-profile)).
   Release qualification requires it with the other pairing gates
   (`QUALIFICATION_JOBS` in `scripts/hosted-qualification.mjs`), among them
   **Critical Journeys (firefox)** and **(webkit)**, the same journeys in
   Playwright's Firefox and WebKit, and **Gateway Modes** (file, CP + DP,
   mesh, PostgreSQL, MySQL, MongoDB): the pinned image in each mode, checked
   for capability parity and every page read through the BFF
   ([tested support](compatibility.md#tested-support)).
4. **Container Gate** (amd64 and arm64): builds the release Dockerfile, checks
   that a planted `.env` canary is absent from image history and layers,
   requires a numeric non-root user and runs Node as the entrypoint to prove
   the process is not root and that there are no Node package managers (npm,
   npx, corepack, yarn) in the image, checks liveness, readiness, and one
   authenticated BFF-to-gateway request, fails on fixable high or critical
   vulnerabilities, and uploads a CycloneDX SBOM per architecture.

## Supported Edge image

Passing these gates qualifies Foundry with that one Ferrum Edge image and no
other build. The Foundry v1.6.0 candidate pins published Edge v1.6.0 and
`contracts-edge-1.6.0` (qualification pending; see
[compatibility](compatibility.md)). Published Foundry v1.5.0 pins published
Edge v1.5.0 and `contracts-edge-1.5.0` (qualified and published in `Release`
run `52498493611`; its finalized record is
[`release-notes/v1.5.0.compatibility.json`](release-notes/v1.5.0.compatibility.json));
earlier 1.x finalized records (such as
[`release-notes/v1.4.0.compatibility.json`](release-notes/v1.4.0.compatibility.json))
stay in `docs/release-notes/`, and pre-1.0 published pairings and their final
immutable records are archived at commit
[`211192e6`](https://github.com/ferrum-edge/ferrum-foundry/tree/211192e61476a21204e5ee93e089d4af1ce454ec/docs/release-notes)
(see [history](compatibility.md#history)).

Moving the pin is a re-qualification: change `edge.image` in
`docs/compatibility.json`, and the pull request re-runs every gate above against
the new image. `scripts/supported-pairing.test.mjs` fails if any file outside the
history files names a different Ferrum Edge image, or if the starter Compose file
or `CLAUDE.md` does not name `edge.image`.

## Build inputs

The Docker build context is deny-by-default (`.dockerignore`). Only package
manifests, `index.html`, TypeScript and Vite configuration (including
`vite-env.d.ts`), `src/`, `server/`, `shared/`, `public/`, and the vendored
service-manifest schema
(`contracts/ferrum-contracts/schemas/service-manifest/v1.schema.json`) are
sent. `.env` files, Git history, documentation, build output,
coverage, and caches never enter the context.

The Dockerfile frontend, the Node 24 builder, and the Node 24 runtime are pinned
by multi-platform image digest. The image's OCI revision label is the Git commit
being built.

The runtime is temporarily `node:24-trixie-slim` (Debian 13), pinned by its
multi-platform index digest, instead of
`gcr.io/distroless/nodejs24-debian13:nonroot`, because the latest upstream
distroless digest still ships `libssl3t64` `3.5.9-1~deb13u1` with fixable
high-severity findings (`CVE-2026-107494`, `CVE-2026-124709`). This is not a
distroless image: Node package managers (`npm`, `npx`, `corepack`, `yarn`) are
removed, but a shell and `apt`/`dpkg` remain until distroless ships the fixed
OpenSSL. The runtime stage upgrades only `libssl3t64` and
`openssl-provider-legacy` (pinned to `3.5.10-1~deb13u1`), `libzstd1`
(pinned to `1.5.7+dfsg-1+deb13u1`), `libc6`/`libc-bin` (pinned to
`2.41-12+deb13u6`, `CVE-2026-136270`) and `login.defs`/`passwd` (pinned to
`1:4.17.5-0+deb13u1`) from the live Debian security feed at build
time, exposes Node at the distroless path `/nodejs/bin/node` as its entrypoint,
and runs as numeric UID/GID `65532:65532`. While this workaround is in place,
the base digest alone does not identify those pinned OS packages; the SBOM
attached to each published image records the package versions it contains.

Every third-party GitHub Action is pinned to a full commit SHA.

## Publishing

Each release's publication evidence is in its immutable record and the
[compatibility record](compatibility.md). For v0.5.6, release PR #742 merged
as `618a75f619a1d1beb44d97852c9795bd19551b8f`, which main push run
`44967080032`, attempt 1, qualified (pull-request runs came from the
required-workflow ruleset under another workflow id, which the pre-1.0
`release-ready` check refused). Qualification PR #745 then merged as protected commit
`05df8c6cee1718fdd54fc923f2b2d7cf33490398`, whose second parent is
`ac272d630519790909eaea63b12740f9f554808b`; that commit is the `v0.5.6` tag
target. Release run `44968397446` succeeded; GitHub release `454098852` was
published at 2026-11-22 00:57:56 UTC with index
`sha256:1dbe6878b6833bb56805c6de5f5162f1f4970b7a50d71d8921ea2f6bdd46010e`
([v0.5.6 record](https://github.com/ferrum-edge/ferrum-foundry/blob/211192e61476a21204e5ee93e089d4af1ce454ec/docs/release-notes/v0.5.6.compatibility.json)). That evidence does not establish
anonymous GHCR access, independent cryptographic attestation verification or
account-level registry immutability.

Pushes to `main` and release tags publish multi-architecture images with
BuildKit provenance (`mode=max`) and SBOM attestations. Each manifest job
requires exactly two per-platform digests, checks that they are `linux/amd64`
and `linux/arm64`, publishes and re-checks the per-build tag, and only then
moves channel tags.

| Trigger | Per-build tag | Channel tags |
| --- | --- | --- |
| Push to `main` | `main-<commit>`: no later commit reuses it, but a rerun of that commit's publication rebuilds and re-points it, without the compare-before-set check release tags get; pin its digest | `main` |
| Release tag `vX.Y.Z` | `vX.Y.Z` and `X.Y.Z`, never reassigned | `X.Y` if it is the newest patch in that line; `latest` if it is the newest stable version |

A prerelease tag (`vX.Y.Z-suffix`) is marked as a prerelease on GitHub and never
moves `X.Y` or `latest`. An untagged commit or an older stable backport can
therefore never replace what `docker pull ferrumedge/ferrum-foundry` returns.

Before any registry login or build, the release workflow requires that:

- the tag is a safe semantic version, names the commit the run builds
  (`GITHUB_SHA`), and that commit is reachable from `main`;
- `package.json` `version` equals the tag without its `v` (`v1.2.3` needs
  `1.2.3`), because the BFF reports it to an authenticated session from
  `/api/health/live` and `/api/health/ready`;
- `foundry.version` in `docs/compatibility.json` equals that version;
- `docs/release-notes/vX.Y.Z.md` exists and is not empty;
- `node scripts/supported-pairing.mjs release-ready` passes: `docs/compatibility.json`
  is structurally valid, `edge.release` names a published Edge release and
  `edge.image`, `edge.source_commit`, and `edge.platform_manifests` match it,
  and the record is still the unreleased `candidate` with `foundry.source_commit`,
  `image`, and `ci_evidence` null and `qualification.status: "pending"` (all
  four hosted evidence fields null, preventing stale qualification metadata from
  being carried onto a new tag). Because the release workflow itself runs all
  required qualification jobs in `.github/workflows/ci.yml` (`Pre-publication
  Gates`, including `Qualification Source`, all `QUALIFICATION_JOBS`, and their
  prerequisites; only the `main`-push-only Docker publishing jobs are skipped on
  `workflow_call`) directly on the tagged commit, and `Verify Pre-publication
  Gates` (`node scripts/hosted-qualification.mjs verify-current-run`) explicitly
  confirms via the GitHub Actions API that every required job in
  `QUALIFICATION_JOBS` plus `Qualification Source` completed with
  `conclusion: "success"` for that exact tag commit and run attempt before
  `docker`, `docker-manifest`, or `create-release` can start, a single merged release PR
  (passing CI) followed by pushing the `vX.Y.Z` tag qualifies and publishes
  without requiring a second qualification-recording PR. The tag's `Release`
  workflow run is the hosted qualification evidence, and the post-release update
  on `main` records it in `qualification` alongside
  `foundry.{source_commit,image,ci_evidence}` and `status: "released"`;
- the version has no GitHub release yet;
- neither `vX.Y.Z` nor `X.Y.Z` exists on Docker Hub or GHCR with an image whose
  `org.opencontainers.image.revision` is another commit
  (`node scripts/release-image-identity.mjs preflight`, read anonymously).

The GitHub release is published with those notes. Release runs for different
tags are queued independently: each manifest job waits for earlier release runs
to finish, and tags are re-fetched just before image promotion and GitHub
release creation, so a slower older run cannot overwrite a newer one.

### Release version tags are never reassigned

`vX.Y.Z` and `X.Y.Z` name one image, built from one commit, for good
(GHSA-rw8r-hrr2-vpc2). The workflow enforces this itself rather than relying on
registry settings alone:

- **The tag is bound to the commit.** The tag must name `GITHUB_SHA` when the
  run starts, and again (re-fetched from the remote) just before the manifest
  job logs in to a registry and before the GitHub release is created. A tag
  moved during the run stops it.
- **A released record cannot be released again.** The release step records the
  Foundry artifacts and marks `docs/compatibility.json` `released` on `main`
  after publication (a commit cannot name its own hash, so the tagged commit
  carries the `candidate` record). `release-ready` refuses a `released` record,
  so a tag moved or re-created onto any commit after a release step fails
  before anything is built.
- **Compare before set.** The manifest job computes the digest of the index it
  would publish (`docker buildx imagetools create --dry-run` prints its exact
  bytes) and checks both version tags in both registries before writing either
  registry. A tag that does not exist is created; a tag that already names that
  exact digest is left alone; any other digest fails the release. After each
  write, the tag must name that digest. `X.Y` and `latest` are channels and
  move as described above.
- **The digest is recorded.** The manifest job reports the published index
  digest in its summary, and the GitHub release notes name it next to the
  source commit. The release step copies it into `foundry.image`.

A rerun is idempotent only when it publishes the identical digest. Re-run the
**failed jobs** of a release run: they reuse the per-platform digests the
original build pushed, so the index is the same. Re-running **all** jobs
rebuilds the images, which are not bit-reproducible, so the comparison refuses
to publish them over tags an earlier attempt already wrote. Once the GitHub
release exists, the version is final; publish a new version instead.

### A half-published version is stranded

A release can fail after it has written a version tag to one registry but not
the other, or after both writes but before the GitHub release exists. The
version is then **half-published**: the tag that was written already names the
first attempt's images, and a version tag is immutable.

Re-running the **failed jobs** of that run can still finish it within GitHub's
30-day re-run window: the per-platform images the first build pushed stay in the
registries by digest, and a run of the manifest job rebuilds the identical
index. When both registry writes already landed and only the GitHub release
failed, the only failed job is `create-release`, which reads the manifest job's
recorded output digest rather than the digest artifacts. But GitHub allows a run
to be re-run, whole or failed jobs only, for only **30 days** after it started.
The 90-day digest artifacts outlive that window, so they help diagnose a
stranded version, not recover it. Re-running **all jobs** rebuilds the images.
Images are not bit-reproducible, so the rebuild's index digest differs from the
one the written tag already names, and compare-before-set refuses it — as it
must, because reassigning the tag is exactly what these controls prevent. Every
later attempt is refused the same way, so that version can never be finished.

There is no in-place recovery that keeps the invariant that a version tag names
one immutable digest. **Cut the next patch version (`X.Y.Z+1`) from a fresh
commit and release that.** Leave the tag the partial attempt wrote in place; do
not delete or move it.

The manifest job persists the first run's plan so a partial publish stays
diagnosable, and `release-planned-digests` is the authoritative record: it lists
the tag, the index digest, and both `platform=` digests, and a re-run of all
jobs does not overwrite it, because the new attempt stops at compare-before-set
before the record step. `release-docker-digest-*` holds whatever the latest
build pushed, so a re-run of all jobs replaces it with the rebuild's digests.
The job summary records the index digest only when the whole Docker Hub step
succeeds, and the release notes name it once the release exists. The record
survives 90 days — `retention-days: 90` in the workflow equals GitHub's maximum
for a public repository.

Every job that holds registry credentials or publishes runs in a GitHub
environment:

| Environment | Jobs | Recommended deployment policy |
| --- | --- | --- |
| `release` | `docker`, `docker-manifest` and `create-release` in `release.yml` | `v*` tags only |
| `main-images` | `docker` and `docker-manifest` in `ci.yml` | the `main` branch only |

`scripts/hosted-qualification.test.mjs` fails if one of them stops naming its
environment, if an `&name` in one of them has a `*name` outside that job (a YAML
anchor and its alias), if any other job names one of the two or passes secrets
to a called workflow, or if it cannot read a job or its environment. Outside
these jobs, the word `secrets` may stand only in `secrets.NAME`, with a name
that does not start with `DOCKERHUB_`. The test refuses the word everywhere
else, also in a comment, plain text or a string that reads nothing, because
telling these apart would take a YAML parser. Comments after a job, up to the
next key, count as part of that job. The test checks the workflow files only,
not the settings below, and not what these jobs do with the secrets.

The workflow cannot stop someone with registry credentials from writing a tag
directly. These controls live outside the repository. No file here sets them or
shows whether they are set; the owner decides on each of these:

- Set immutable-tag rules on Docker Hub for release version tags (never for
  `main`, `X.Y`, or `latest`, which must move).
- Set the deployment policy of each environment in the table, and optional
  required reviewers for `release`. GitHub creates a missing environment when a
  job first names it, without a policy.
- Optional: store `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN` as environment
  secrets, with a separate token in each environment. Publishing works without
  this: a job reads its environment's secret first, and otherwise the repository
  or organization secret of the same name, which every workflow of this repository
  could read. Naming an environment in a workflow does not move a secret into it.
  To move them, set both environments up first, then remove the repository secrets
  and this repository's access to organization secrets of the same names, and
  revoke the token they held. A job that finds none cannot log in to Docker Hub.
- Limit the bypass list on the tag ruleset that blocks updating or deleting `v*`
  tags.

## Coverage floors

Coverage floors in `vitest.config.ts` are ratchets from a measured baseline, not
a claim that the UI is fully covered. `server/` has a separate, higher floor.
Raise the floors as coverage grows; never lower them to make a release pass.
