# Ferrum Foundry — next release (draft)

> **Draft notes.** The v1.5.0 release is documented in [v1.5.0.md](v1.5.0.md)
> and the `[1.5.0]` changelog section, with its finalized record at
> [`v1.5.0.compatibility.json`](v1.5.0.compatibility.json); v1.4.0 in
> [v1.4.0.md](v1.4.0.md), with its finalized record at
> [`v1.4.0.compatibility.json`](v1.4.0.compatibility.json);
> v1.2.0 in [v1.2.0.md](v1.2.0.md), with its finalized record at
> [`v1.2.0.compatibility.json`](v1.2.0.compatibility.json);
> v1.1.0 in [v1.1.0.md](v1.1.0.md), with its finalized record at
> [`v1.1.0.compatibility.json`](v1.1.0.compatibility.json);
> v1.0.0 in [v1.0.0.md](v1.0.0.md), with its finalized record at
> [`v1.0.0.compatibility.json`](v1.0.0.compatibility.json).
> Pre-1.0 published pairings and their
> final immutable records are archived at commit
> [`211192e6`](https://github.com/ferrum-edge/ferrum-foundry/tree/211192e61476a21204e5ee93e089d4af1ce454ec/docs/release-notes).
> The release workflow requires matching package/compatibility versions,
> versioned notes, `release-ready` verification, and passing Pre-publication
> Gates on the tagged commit.
>
> Name an Edge image only in versioned notes using `edge.release` from the
> current record; moving the pin requires full qualification.

### Changes since v1.5.0

Fixed:

- The guided CORS view no longer refuses credentials with a wildcard origin.
  Edge accepts that policy, logs a warning and disables credentials, so Foundry
  shows the same as a warning at the field and saves the policy.
- Configuration forms stay usable when the detailed health snapshot shows a
  `fail_closed` audit pipeline as the only thing that blocks admin writes, and
  Foundry has not already seen that the gateway is read-only. Edge tries the
  audit handoff again on every mutation that nothing else blocks, so a form that
  sent none could keep the gateway blocked. The Status page then shows "Admin
  writes blocked by audit" instead of "Read-only admin". An outage in the first
  snapshot hides `FERRUM_ADMIN_READ_ONLY`; Edge then refuses the save with a
  `403`. A namespace-scoped session's health summary has no audit section, so
  its forms stay read-only, and the notice names the audit pipeline as a
  possible cause.
- API spec imports and replacements, and ACME orders, finalizations and
  renewals, show Edge's own error when its audit policy refuses them, instead
  of reporting an unknown outcome.
- Rotating a managed TLS record is refused when its fingerprint or creation time
  changed after the dialog was opened, as deleting it already is.
- After a namespace switch, the Health Status and Audit Log pages show the newest
  health snapshot until a newer read ends, instead of an older one cached for
  that namespace or none.

Changed:

- The deployment starter and the getting-started docs now run the published
  v1.5.0 image by default, for every Foundry-backed starter service, and
  `docs/compatibility.json` records the v1.5.0 publication and its hosted
  qualification run instead of the pre-publication candidate; the finalized
  v1.5.0 record is also kept at `docs/release-notes/v1.5.0.compatibility.json`
  (see `[Unreleased]` in the changelog).
- `main` images are published only after every other CI job has passed. Gateway
  Modes, Critical Journeys on Firefox and WebKit, and Qualification Source are
  now among them. The two publishing jobs run in the `main-images` GitHub
  environment, whose deployment policy and Docker Hub secrets the owner has to
  set ([release security](../release-security.md#publishing)).

### Known limitations

Retain the documented support limits in
[Not qualified](../compatibility.md#not-qualified). Three release controls are
owner settings outside the repository, which no Foundry check can verify (see
[release security](../release-security.md)): immutable-tag rules on Docker Hub
for release version tags, the deployment policy (`v*` tags for `release`, the
`main` branch for `main-images`) and environment-scoped Docker Hub secrets of
the `release` and `main-images` environments, and the bypass list of the tag
ruleset that blocks updating or deleting `v*` tags. Published upstream facts,
canonical consumption, hosted Foundry qualification and Foundry publication
remain separate evidence.

### Publication

No subsequent Foundry version or qualification is claimed. When cutting a
release from a single candidate PR (`qualification.status: "pending"`), the
tag's `Release` workflow run (`Pre-publication Gates`) provides the hosted
qualification evidence, and the post-release update on `main` records both
`qualification` and `foundry` publication artifacts in `docs/compatibility.json`.
See [compatibility](../compatibility.md).
