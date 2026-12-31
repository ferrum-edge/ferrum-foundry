# Ferrum Foundry — next release (draft)

> **Draft notes.** The v1.7.0 release is documented in [v1.7.0.md](v1.7.0.md)
> and the `[1.7.0]` changelog section; v1.6.0 in [v1.6.0.md](v1.6.0.md), with
> its finalized record at [`v1.6.0.compatibility.json`](v1.6.0.compatibility.json);
> v1.5.0 in [v1.5.0.md](v1.5.0.md), with its finalized record at
> [`v1.5.0.compatibility.json`](v1.5.0.compatibility.json);
> v1.4.0 in [v1.4.0.md](v1.4.0.md), with its finalized record at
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

### Changes since v1.7.0

No changes beyond the prepared v1.7.0 release are recorded yet. Summarize
future work from `[Unreleased]` here when preparing the next versioned notes.

### Known limitations

Retain the documented support limits in
[Not qualified](../compatibility.md#not-qualified). Three release controls are
owner settings outside the repository, which no Foundry check can verify (see
[release security](../release-security.md)): immutable-tag rules on Docker Hub
for release version tags, the deployment policy (`v*` tags for `release`, the
`main` branch for `main-images`) and optional Docker Hub secrets of the
`release` and `main-images` environments, and the bypass list of the tag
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
