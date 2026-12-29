import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import {
  EDGE_REFERENCE,
  PLACEHOLDER_PREFIX,
  REPO_ROOT,
  UNRELEASED_NOTES,
  FOUNDRY_RELEASE_STEP_FIELDS,
  edgeReleaseErrors,
  findPairingDrift,
  foundryReleaseErrors,
  isPlaceholder,
  missingRequiredReferences,
  readSupportedPairing,
  requireReleaseReady,
  validatePairing,
} from "./supported-pairing.mjs";

const RELEASE_ENVIRONMENT_PATTERN = /^ {4}environment: release$/m;
// The whole property, in its scalar and its mapping form.
const JOB_ENVIRONMENT_PATTERN = /^ {4}environment:.*(?:\n(?: {5,}.*)?)*/m;
// GitHub compares environment and secret names without case. An expression
// can evaluate to either name.
const PUBLISHING_ENVIRONMENT_PATTERN = /(?<![\w-])(?:release|main-images)(?![\w-])|\$\{\{/i;
const JOB_BOUNDARY_PATTERN = /\n {2}(?=[\w-]+:\n)/;
const DOCKERHUB_SECRET_NAME_PATTERN = /DOCKERHUB_/i;
const FERRUMEDGE_FERRUM_EDGE_SHA256_PATTERN = /^ferrumedge\/ferrum-edge@sha256:[0-9a-f]{64}$/;
const SEMVER_TAG_PATTERN = /^v\d+\.\d+\.\d+$/;
const V1_5_0_PATTERN = /v1\.5\.0/;
const EDGE_COMMIT_5DB1D77A8_PATTERN = /5db1d77a8/;
const EDGE_ISSUE_409_PATTERN = /#409/;
const RELEASED_RETAINED_IN_FERRUM_EDGE_PATTERN = /(?:released|retained) in Ferrum Edge (.+)$/;
const LIST_SEPARATOR_PATTERN = /,\s*(?:and\s+)?|\s+and\s+/;
const INVALID_RECORD_PATTERN = /is invalid:/;
const IS_NOT_AN_UNRELEASED_CANDIDATE_PATTERN = /is not an unreleased candidate/;
const TAG_THE_COMMIT_THAT_PREPARED_PATTERN = /Tag the commit that prepared this version/;
const DOES_NOT_NAME_A_QUALIFIED_PATTERN = /does not name a qualified Ferrum Edge release/;
const COMMAND_RELEASE_READY_PATTERN =
  /command === "release-ready"\) \{\n\s+console\.log\(JSON\.stringify\(requireReleaseReady\(record\)\)\)/;
const DOCKER_RUN_PATTERN = /docker run [^\n]*\\\n(?:[^\n]*\\\n)*[^\n]*\n/g;
const FERRUM_MODE_DATABASE_PATTERN = /FERRUM_MODE=database/;
const FERRUM_EDGE_IMAGE_PATTERN = /"\$FERRUM_EDGE_IMAGE"\s*$/;
const NODE_SCRIPTS_SUPPORTED_PAIRING_MJS_PATTERN =
  /node scripts\/supported-pairing\.mjs edge-image/;
const NODE_SCRIPTS_SUPPORTED_PAIRING_MJS_RELEASE_PATTERN =
  /node scripts\/supported-pairing\.mjs release-ready\n/;
const READ_ONLY_PERMISSIONS_PATTERN = /permissions:\n\s+contents: read\n/;
const MANIFEST_PERMISSIONS_PATTERN =
  /permissions:\n\s+actions: read\n\s+contents: read\n\s+packages: write\n/;
const WAIT_RELEASE_RUN_ORDER_PATTERN = /node scripts\/release-run-order\.mjs wait\n/;
const WRITE_PERMISSION_PATTERN = /actions: write|contents: write|packages: write/;
const NEXT_JOB_PATTERN = /\n {2}[a-z-]+:\n/;
const GIT_FETCH_NO_TAGS_ORIGIN_PATTERN =
  /git fetch --no-tags origin "\+refs\/tags\/\$\{RELEASE_TAG\}:refs\/release-check\/tag"/;
const GH_API_REPOS_GITHUB_REPOSITORY_RELEASES_PATTERN =
  /gh api "repos\/\$\{GITHUB_REPOSITORY\}\/releases\/tags\/\$\{RELEASE_TAG\}"/;
const GREP_QUIET_HTTP_404_PATTERN = /grep --quiet 'HTTP 404'/;
const RUN_NODE_SCRIPTS_RELEASE_IMAGE_PATTERN =
  /run: node scripts\/release-image-identity\.mjs preflight\n/;
const IMAGE_REPOSITORIES_FERRUMEDGE_FERRUM_FOUNDRY_PATTERN =
  /IMAGE_REPOSITORIES: ferrumedge\/ferrum-foundry ghcr\.io\/\$\{\{ github\.repository \}\}\n/;
const SOURCE_REVISION_GITHUB_SHA_PATTERN = /SOURCE_REVISION: \$\{\{ github\.sha \}\}\n/;
const LOGIN_ACTION_SECRETS_DOCKERHUB_PATTERN = /login-action|secrets\.DOCKERHUB/;
const NEEDS_PATTERN = /needs: \[verify-qualification-gates, release-metadata\]/;
const IMAGETOOLS_CREATE_DRY_RUN_PATTERN = /imagetools create (?!--dry-run)/;
const IMAGETOOLS_CREATE_DRY_RUN_2_PATTERN = /imagetools create --dry-run/;
const FOR_REPOSITORY_IN_FERRUMEDGE_FERRUM_PATTERN =
  /for repository in ferrumedge\/ferrum-foundry "\$GHCR_REPOSITORY"; do/;
const FOR_TAG_IN_RELEASE_TAG_RELEASE_VERSION_PATTERN =
  /for tag in "\$RELEASE_TAG" "\$RELEASE_VERSION"; do/;
const RELEASE_IMAGE_IDENTITY_MJS_COMPARE_PATTERN =
  /release-image-identity\.mjs" compare "\$repository" "\$release_digest" "\$tag"/;
const DOCKER_BUILDX_IMAGETOOLS_CREATE_DRY_PATTERN =
  /^\s*docker buildx imagetools create (?!--dry-run)(.*)$/gm;
const CHANNEL_TAGS_PATTERN = /channel_tags\+?=\((.*)\)$/gm;
const TAG_IS_THIS_COMMIT =
  /if \[\[ "\$tag_commit" != "\$GITHUB_SHA" \]\]; then\n\s+echo [^\n]*\n\s+exit 1/;
const ABSENT_TAG_GUARDED_CREATE_PATTERN =
  /if \[\[ "\$state" == "absent" \]\]; then\n\s+docker buildx imagetools create -t "\$IMAGE_REPOSITORY:\$tag" "\$@"/g;
const UNPUBLISHED_STATE_GUARD_PATTERN = /if \[\[ "\$state" != "published" \]\]; then/g;
const PUBLISH_VERSION_TAG_RELEASE_TAG_IMAGES_PATTERN =
  /publish_version_tag "\$RELEASE_TAG" "\$\{images\[@\]\}"/g;
const PUBLISH_VERSION_TAG_RELEASE_VERSION_PATTERN =
  /publish_version_tag "\$RELEASE_VERSION" "\$IMAGE_REPOSITORY@\$RELEASE_DIGEST"/g;
const IDENTITY_DIGEST_OUTPUT_PATTERN =
  /outputs:\n\s+digest: \$\{\{ steps\.identity\.outputs\.digest \}\}/;
const RELEASE_DIGEST_NEEDS_DOCKER_MANIFEST_PATTERN =
  /RELEASE_DIGEST: \$\{\{ needs\.docker-manifest\.outputs\.digest \}\}/;
const FOUNDRY_IMAGE_DEFAULT_PATTERN = /\$\{FOUNDRY_IMAGE:-([^}]+)\}/g;
const COMPOSE_DEFAULT_PATTERN = /^\$\{FOUNDRY_IMAGE:-([^}]+)\}$/;
// A block-mapping key line: indentation, a plain, single-quoted or double-quoted key, then the rest after ':'.
const COMPOSE_KEY_PATTERN = /^( *)("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s#'"][^:#]*?)\s*:(?:\s+(.*?))?\s*$/;

/** A YAML key as Compose reads it: quotes removed. Escapes are not modelled, so a key using one is refused. */
function composeKey(raw) {
  if (raw.startsWith('"')) {
    if (raw.includes("\\")) throw new Error(`unsupported escaped key ${raw} in the starter Compose file`);
    return { name: raw.slice(1, -1), quoted: true };
  }
  if (raw.startsWith("'")) return { name: raw.slice(1, -1).replaceAll("''", "'"), quoted: true };
  return { name: raw, quoted: false };
}

/**
 * The image each service of the starter's `services:` map runs with FOUNDRY_IMAGE unset: its own `image` key (a
 * `${FOUNDRY_IMAGE:-default}` reference gives the default), else the image of the service its `<<: *anchor` merge
 * key names. Keys may be plain or quoted (`"image":` is the same key for Compose). A shape this reader does not model
 * (a flow mapping for a service, a merge of several anchors, a repeated key, a quoted merge key, a service-level line
 * that is not a simple `key: value`, such as an explicit `? key`, or an image that is not a plain or quoted scalar on
 * its key's line, such as an alias, anchor, tag or block scalar) throws, so the check fails rather than passing on a
 * misread file. The rendered Compose model is compared with it where Compose is installed.
 */
function starterServiceImages(compose) {
  const services = new Map();
  const anchors = new Map();
  let inServices = false;
  let serviceIndent = null;
  let keyIndent = null;
  let current = null;
  for (const line of compose.split("\n")) {
    if (/^\s*(#.*)?$/.test(line)) continue;
    if (/^\S/.test(line)) {
      inServices = /^services\s*:\s*(#.*)?$/.test(line);
      current = null;
      continue;
    }
    if (!inServices) continue;
    const match = COMPOSE_KEY_PATTERN.exec(line);
    const indent = /^ */.exec(line)[0].length;
    serviceIndent ??= indent;
    if (indent === serviceIndent) {
      if (!match) throw new Error(`unsupported service line in the starter Compose file: ${line.trim()}`);
      const { name } = composeKey(match[2]);
      const value = (match[3] ?? "").replace(/\s+#.*$/, "");
      const anchor = /^&([A-Za-z0-9_-]+)$/.exec(value);
      if (value && !anchor) throw new Error(`service ${name} is not a block mapping in the starter Compose file`);
      if (services.has(name)) throw new Error(`service ${name} is defined twice in the starter Compose file`);
      current = { image: null, merge: null };
      services.set(name, current);
      if (anchor) anchors.set(anchor[1], name);
      keyIndent = null;
      continue;
    }
    if (!current || indent < serviceIndent) continue;
    keyIndent ??= indent;
    if (indent !== keyIndent) continue; // nested values of a service key
    if (!match && !/^ *- /.test(line)) {
      // (A block sequence may sit at its key's indent; anything else at this level is a key form not modelled.)
      throw new Error(`unsupported service key line in the starter Compose file: ${line.trim()}`);
    }
    if (!match) continue;
    const key = composeKey(match[2]);
    const value = (match[3] ?? "").replace(/\s+#.*$/, "");
    if (key.name === "<<") {
      if (key.quoted) throw new Error("a quoted merge key in the starter Compose file is not modelled");
      const merge = /^\*([A-Za-z0-9_-]+)$/.exec(value);
      if (!merge || current.merge !== null) throw new Error("only a single `<<: *anchor` merge key is modelled");
      current.merge = merge[1];
    } else if (key.name === "image") {
      if (current.image !== null) throw new Error("a service repeats its image key in the starter Compose file");
      if (!value || /^[*&!|>[{]/.test(value)) {
        throw new Error(`the image of a starter service is not a plain or quoted scalar: ${value || "(empty)"}`);
      }
      current.image = value.replace(/^"(.*)"$|^'(.*)'$/, "$1$2");
    }
  }
  const resolve = (name, seen = new Set()) => {
    const entry = services.get(name);
    if (!entry || seen.has(name)) return null;
    seen.add(name);
    if (entry.image !== null) return COMPOSE_DEFAULT_PATTERN.exec(entry.image)?.[1] ?? entry.image;
    return entry.merge ? resolve(anchors.get(entry.merge), seen) : null;
  };
  return new Map([...services.keys()].map((name) => [name, resolve(name)]));
}
const FERRUMEDGE_FERRUM_FOUNDRY_DIGEST_PATTERN = /ferrumedge\/ferrum-foundry@\{digest\}/;
const NAME_RELEASE_DOCKER_DIGEST_MATRIX_PATTERN =
  /name: release-docker-digest-\$\{\{ matrix\.arch_dir \}\}\n\s+path: \/tmp\/digests\/\*\n\s+if-no-files-found: error\n\s+retention-days: 90/;
const NAME_RELEASE_PLANNED_DIGESTS_PATH_PATTERN =
  /name: release-planned-digests\n\s+path: \/tmp\/release-plan\.txt\n\s+if-no-files-found: error\n\s+retention-days: 90/;
const ECHO_INDEX_RELEASE_DIGEST_PLATFORM_PATTERN =
  /echo "index=\$RELEASE_DIGEST"\n[\s\S]*?echo "platform=sha256:\$digest"\n\s+done\n\s+\} > \/tmp\/release-plan\.txt/;
const FERRUM_EDGE_RELEASE_STEP_PATTERN = /\| Ferrum Edge \| \*release step\*/;
const RANGE_PREFIX_PATTERN = /^[\^~]/;
const BROWSER_ROW_PATTERN = /^\|\s*Browser\s*\|.*$/m;
const PLAYWRIGHT_PACKAGE_PATTERN = /playwright/;
const DEPENDABOT_ENTRY_PATTERN = /^ {2}- package-ecosystem: "([^"]+)"$/;
const RELEASE_NOTES_SCRIPT_PATTERN = /\n {10}python3 - <<'PY'\n([\s\S]*?)\n {10}PY\n/;
const RUN_BLOCK_INDENT_PATTERN = /^ {10}/gm;
const DEPENDABOT_SECTION_PATTERN = /^ {4}([a-z-]+):\s*$/;
const DEPENDABOT_GROUP_PATTERN = /^ {6}([a-z0-9-]+):\s*$/;
const DEPENDABOT_GROUP_KEY_PATTERN = /^ {8}([a-z-]+):\s*$/;
const DEPENDABOT_GROUP_ITEM_PATTERN = /^ {10}- "([^"]+)"\s*$/;
const DEPENDABOT_IGNORE_NAME_PATTERN = /^ {6}- dependency-name: "([^"]+)"\s*$/;

const record = readSupportedPairing();

const PENDING_QUALIFICATION = {
  status: "pending",
  ci_evidence: null,
  source_commit: null,
  tested_commit: null,
  run_attempt: null,
};

const QUALIFIED_FIXTURE = {
  status: "qualified",
  ci_evidence: "https://github.com/ferrum-edge/ferrum-foundry/actions/runs/123",
  source_commit: "a".repeat(40),
  tested_commit: "b".repeat(40),
  run_attempt: 1,
};

function candidateRecord(base = record) {
  const copy = structuredClone(base);
  copy.status = "candidate";
  Object.assign(copy.foundry, { source_commit: null, image: null, ci_evidence: null });
  copy.qualification = structuredClone(PENDING_QUALIFICATION);
  return copy;
}

/** A rejected entry for fixtures; the live record currently rejects nothing. */
const REJECTED_FIXTURE = {
  image: `ferrumedge/ferrum-edge@sha256:${"f".repeat(64)}`,
  version: "v0.0.1",
  evidence: "https://github.com/ferrum-edge/ferrum-foundry/actions/runs/1",
  finding: "fixture",
};

function withRejected(base) {
  const copy = structuredClone(base);
  copy.edge.rejected_images = [
    ...(copy.edge.rejected_images ?? []),
    structuredClone(REJECTED_FIXTURE),
  ];
  return copy;
}

function repoFile(path) {
  return readFileSync(join(REPO_ROOT, path), "utf8");
}

/**
 * The npm entry of .github/dependabot.yml: its groups in file order, each
 * with its list-valued keys (`patterns`, `exclude-patterns`, `update-types`),
 * and the names its `ignore` rules cover. Written for the block layout the
 * file uses; an entry or group this does not recognize fails the assertions
 * that read it rather than passing silently.
 */
function dependabotNpmEntry(text) {
  const groups = [];
  const ignored = [];
  let ecosystem = null;
  let section = null;
  let group = null;
  let key = null;
  for (const line of text.split("\n")) {
    if (line.trim() === "" || line.trim().startsWith("#")) continue;
    const entry = DEPENDABOT_ENTRY_PATTERN.exec(line);
    if (entry) {
      ecosystem = entry[1];
      section = group = key = null;
      continue;
    }
    if (ecosystem !== "npm") continue;
    const sectionMatch = DEPENDABOT_SECTION_PATTERN.exec(line);
    if (sectionMatch) {
      section = sectionMatch[1];
      group = key = null;
      continue;
    }
    if (section === "ignore") {
      const name = DEPENDABOT_IGNORE_NAME_PATTERN.exec(line);
      if (name) ignored.push(name[1]);
      continue;
    }
    if (section !== "groups") continue;
    const groupMatch = DEPENDABOT_GROUP_PATTERN.exec(line);
    if (groupMatch) {
      group = { name: groupMatch[1], lists: {} };
      groups.push(group);
      key = null;
      continue;
    }
    const keyMatch = DEPENDABOT_GROUP_KEY_PATTERN.exec(line);
    if (keyMatch && group) {
      key = keyMatch[1];
      group.lists[key] = [];
      continue;
    }
    const item = DEPENDABOT_GROUP_ITEM_PATTERN.exec(line);
    if (item && group && key) group.lists[key].push(item[1]);
  }
  return { groups, ignored };
}

describe("the supported pairing record", () => {
  it("is structurally valid and pins the gateway CI runs by digest", () => {
    assert.deepEqual(validatePairing(record), []);
    assert.match(record.edge.image, FERRUMEDGE_FERRUM_EDGE_SHA256_PATTERN);
  });

  it("names the Edge release to pair with only once it is recorded and qualified", () => {
    const release = record.edge.release;
    assert.ok(release.requirements.some((requirement) => requirement.includes("ferrum-edge#5661")));
    assert.ok(release.requirements.some((requirement) => requirement.includes("Deployment Starter")));
    if (isPlaceholder(release.image)) {
      // No published Edge release qualifies yet, so nothing may be tagged.
      assert.equal(record.status, "candidate");
      assert.ok(edgeReleaseErrors(record).length > 0);
    } else {
      assert.match(
        release.version,
        SEMVER_TAG_PATTERN,
        "a recorded release is a published Edge version",
      );
    }
  });

  it("pins the verified v1.5.0 distribution for hosted qualification", () => {
    const image =
      "ferrumedge/ferrum-edge@sha256:12751507a8188894a3362439aa1eb3333bc90abddc6d4d5337608fe0fe34aa12";
    const sourceCommit = "bb0ac8d7ef7b4730503da236ac2ec4ede0a83366";
    const manifests = {
      "linux/amd64": "sha256:55f220a5ae6be63cdcf95aa0644aa3106121e0ec6dd9d67348e715060368eaee",
      "linux/arm64": "sha256:8f6cdafca7bb03ae8c1b7d95a979a91dc31f7a32e75ae41d3af96e90cee9d52d",
    };
    assert.equal(record.edge.image, image);
    assert.equal(record.edge.source_commit, sourceCommit);
    assert.deepEqual(record.edge.platform_manifests, manifests);
    assert.match(record.edge.build, V1_5_0_PATTERN);

    const release = record.edge.release;
    assert.equal(release.version, "v1.5.0");
    assert.equal(release.image, image);
    assert.equal(release.source_commit, sourceCommit);
    assert.deepEqual(release.platform_manifests, manifests);
    assert.deepEqual(edgeReleaseErrors(record), []);
    assert.ok(!record.edge.rejected_images.some((entry) => entry.image === record.edge.image));
  });

  it("records exact published assets without inventing registry identity evidence", () => {
    const release = record.edge.release;
    assert.deepEqual(release.binary_sha256, {
      "ferrum-cni-linux-aarch64":
        "sha256:0035b5301e1adbddbdaa055126c55120e70e92933c7bab6f74a8ea0e390a1ebb",
      "ferrum-cni-linux-x86_64":
        "sha256:8d9082324489bde10155850335cbe413388fa9dfcef0e73851ca6a2e85ef2f31",
      "ferrum-edge-linux-aarch64":
        "sha256:47ac773e9082792274801f00e6444db834713aec205114b0822ca548f05ec9ca",
      "ferrum-edge-linux-x86_64":
        "sha256:925a094ef952708621b977ccbba7d69d4add5b013b05709d480574b98e3c4f2a",
      "ferrum-edge-macos-aarch64":
        "sha256:bb275c9ecfa533f453f7fe9f74189c5813abb0632ecdecb201777c18f8de2e58",
      "ferrum-edge-macos-x86_64":
        "sha256:4a4e2342eadaccb1034af3ca94c5a7fe5fc0b43c102fd8287a02bf7f22264da9",
      "ferrum-edge-windows-x86_64.exe":
        "sha256:ac5a13ef880f9da90c8a7e6ea1270684689cbdee800aff301130536e71582ef3",
    });
    assert.deepEqual(release.openapi, {
      info_version: "1.5.0",
      sha256: "dc1303e9fb008bc615da53fc049978b4ceb76c1ee52bf4590e50f03066b3939b",
    });
    assert.equal(
      release.github_release,
      "https://github.com/ferrum-edge/ferrum-edge/releases/tag/v1.5.0",
    );
    assert.equal(release.distribution.ci_evidence, record.edge.source_evidence);
    assert.equal(release.distribution.status, "VERIFIED_DISTRIBUTION");
    // The image layers were not downloaded for this pin, so no byte comparison
    // of the default image's binaries with the release assets is claimed.
    assert.equal(release.distribution.default_image_binaries_match_release_assets, null);
    assert.equal(release.distribution.revision_label, null);
    assert.equal(release.distribution.ghcr_anonymous_access, true);
  });

  it("never pairs with v0.9.5, which lacks ferrum-edge#5661, or the unpublished v0.9.6", () => {
    for (const version of ["v0.9.5", "v0.9.6"]) {
      assert.notEqual(record.edge.release.version, version);
    }
    assert.ok(
      !JSON.stringify(record.edge).includes(
        "eca46c84bca92d6ef467979f8846537f7ab56c0cdc137befff465526a10fe10f",
      ),
      "the v0.9.5 digest belongs to history, not to edge.image or edge.release",
    );
  });

  it("records the Edge 0.9.x semantics the gates now assert", () => {
    const semantics = record.edge.release.requirements.find((requirement) =>
      requirement.includes("ferrum-edge#4611"),
    );
    assert.ok(semantics, "the association and namespace-identity requirement must stay recorded");
    assert.match(semantics, EDGE_COMMIT_5DB1D77A8_PATTERN);
    assert.match(semantics, EDGE_ISSUE_409_PATTERN);
  });

  it("records the Foundry pairing against the verified Edge distribution", () => {
    assert.equal(record.foundry.version, "1.5.0");
    assert.equal(record.foundry.previous_release, "v1.4.0");
    assert.ok(["candidate", "released"].includes(record.status));
    // A candidate record may keep qualification pending before tagging (the
    // release workflow runs Pre-publication Gates directly on the tagged commit)
    // or carry recorded hosted qualification evidence.
    assert.ok(["pending", "qualified"].includes(record.qualification.status));
    const pkg = JSON.parse(repoFile("package.json"));
    const lock = JSON.parse(repoFile("package-lock.json"));
    // The release workflow requires the tag, package.json, and the record to agree.
    assert.equal(pkg.version, record.foundry.version);
    assert.equal(lock.version, record.foundry.version);
    assert.equal(lock.packages[""].version, record.foundry.version);
    for (const field of ["source_commit", "image", "ci_evidence"]) {
      assert.equal(
        record.foundry[field] === null,
        record.status !== "released",
        `foundry.${field} reflects whether this release has been published`,
      );
    }
    if (record.status === "released") {
      // A released record also mirrors the recorded Foundry artifacts in docs.
      for (const field of ["source_commit", "image", "ci_evidence"]) {
        assert.notEqual(record.foundry[field], null, `foundry.${field} after release`);
      }
      // docs/compatibility.md mirrors them, with no release-step marker left.
      const doc = repoFile("docs/compatibility.md");
      for (const field of ["source_commit", "image", "ci_evidence"]) {
        assert.ok(doc.includes(record.foundry[field]), `compatibility.md names foundry.${field}`);
      }
      assert.ok(!doc.includes("*release step*"), "compatibility.md has no release-step marker");
      // The starter runs the published release by default, not an older one: every service whose effective
      // image (FOUNDRY_IMAGE unset, merge keys resolved) is a Foundry image runs the released one.
      const images = starterServiceImages(repoFile("deploy/starter/compose.yaml"));
      for (const service of ["foundry", "foundry-demo", "demo-backend"]) {
        assert.ok(images.has(service), `the starter defines ${service}`);
        assert.equal(images.get(service), record.foundry.image, `${service} runs the released Foundry image`);
      }
      for (const [service, image] of images) {
        if (image?.includes("ferrum-foundry")) {
          assert.equal(image, record.foundry.image, `${service} runs the released Foundry image`);
        }
      }
      const defaults = [...repoFile("deploy/starter/compose.yaml").matchAll(FOUNDRY_IMAGE_DEFAULT_PATTERN)]
        .map((match) => match[1]);
      for (const image of defaults) {
        assert.equal(image, record.foundry.image, "the starter's default FOUNDRY_IMAGE is the released image");
      }
    } else {
      assert.ok(
        repoFile("docs/compatibility.md").includes("*release step*"),
        "the prepared release's unpublished artifacts remain marked",
      );
    }
    assert.deepEqual(record.foundry.platforms, ["linux/amd64", "linux/arm64"]);
  });

  it("keeps the finalized v1.0.0 record at a version-specific path", () => {
    // Release notes link to it; compatibility.json itself moves on to the next candidate.
    const path = "docs/release-notes/v1.0.0.compatibility.json";
    assert.ok(existsSync(join(REPO_ROOT, path)), `${path} must exist`);
    const finalized = JSON.parse(repoFile(path));
    assert.equal(finalized.foundry.version, "1.0.0");
    assert.equal(finalized.status, "released");
    assert.deepEqual(validatePairing(finalized), [], "the finalized record is a valid record");
    if (record.foundry.version === "1.0.0") assert.deepEqual(record, finalized, "it is the current record until then");
    const notes = repoFile("docs/release-notes/v1.0.0.md");
    assert.ok(notes.includes(`blob/main/${path}`), "the v1.0.0 notes link to the finalized record");
    assert.ok(!notes.includes("blob/main/docs/compatibility"), "the v1.0.0 notes do not link to the rolling record");
  });

  it("keeps the finalized v1.1.0 record at a version-specific path", () => {
    // Release notes link to it; compatibility.json itself moves on to the next candidate.
    const path = "docs/release-notes/v1.1.0.compatibility.json";
    assert.ok(existsSync(join(REPO_ROOT, path)), `${path} must exist`);
    const finalized = JSON.parse(repoFile(path));
    assert.equal(finalized.foundry.version, "1.1.0");
    assert.equal(finalized.status, "released");
    assert.deepEqual(validatePairing(finalized), [], "the finalized record is a valid record");
    if (record.foundry.version === "1.1.0") assert.deepEqual(record, finalized, "it is the current record until then");
    const notes = repoFile("docs/release-notes/v1.1.0.md");
    assert.ok(notes.includes(`blob/main/${path}`), "the v1.1.0 notes link to the finalized record");
    assert.ok(!notes.includes("blob/main/docs/compatibility"), "the v1.1.0 notes do not link to the rolling record");
  });

  it("keeps the finalized v1.2.0 record at a version-specific path", () => {
    // Release notes link to it; compatibility.json itself moves on to the next candidate.
    const path = "docs/release-notes/v1.2.0.compatibility.json";
    assert.ok(existsSync(join(REPO_ROOT, path)), `${path} must exist`);
    const finalized = JSON.parse(repoFile(path));
    assert.equal(finalized.foundry.version, "1.2.0");
    assert.equal(finalized.status, "released");
    assert.deepEqual(validatePairing(finalized), [], "the finalized record is a valid record");
    if (record.foundry.version === "1.2.0") assert.deepEqual(record, finalized, "it is the current record until then");
    const notes = repoFile("docs/release-notes/v1.2.0.md");
    assert.ok(notes.includes(`blob/main/${path}`), "the v1.2.0 notes link to the finalized record");
    assert.ok(!notes.includes("blob/main/docs/compatibility"), "the v1.2.0 notes do not link to the rolling record");
  });

  it("keeps the finalized v1.4.0 record at a version-specific path", () => {
    // Release notes link to it; compatibility.json itself moves on to the next candidate.
    const path = "docs/release-notes/v1.4.0.compatibility.json";
    assert.ok(existsSync(join(REPO_ROOT, path)), `${path} must exist`);
    const finalized = JSON.parse(repoFile(path));
    assert.equal(finalized.foundry.version, "1.4.0");
    assert.equal(finalized.status, "released");
    assert.deepEqual(validatePairing(finalized), [], "the finalized record is a valid record");
    if (record.foundry.version === "1.4.0") assert.deepEqual(record, finalized, "it is the current record until then");
    const notes = repoFile("docs/release-notes/v1.4.0.md");
    assert.ok(notes.includes(`blob/main/${path}`), "the v1.4.0 notes link to the finalized record");
    assert.ok(!notes.includes("blob/main/docs/compatibility"), "the v1.4.0 notes do not link to the rolling record");
  });

  it("keeps the finalized v1.5.0 record at a version-specific path", () => {
    // Release notes link to it; compatibility.json itself moves on to the next candidate.
    const path = "docs/release-notes/v1.5.0.compatibility.json";
    assert.ok(existsSync(join(REPO_ROOT, path)), `${path} must exist`);
    const finalized = JSON.parse(repoFile(path));
    assert.equal(finalized.foundry.version, "1.5.0");
    assert.equal(finalized.status, "released");
    assert.deepEqual(validatePairing(finalized), [], "the finalized record is a valid record");
    if (record.foundry.version === "1.5.0") assert.deepEqual(record, finalized, "it is the current record until then");
    const notes = repoFile("docs/release-notes/v1.5.0.md");
    assert.ok(notes.includes(`blob/main/${path}`), "the v1.5.0 notes link to the finalized record");
    assert.ok(!notes.includes("blob/main/docs/compatibility"), "the v1.5.0 notes do not link to the rolling record");
  });

  it("names the locked @playwright/test version as the tested browser", () => {
    const pkg = JSON.parse(repoFile("package.json"));
    const lock = JSON.parse(repoFile("package-lock.json"));
    const locked = lock.packages["node_modules/@playwright/test"]?.version;
    assert.ok(locked, "@playwright/test is locked in package-lock.json");
    assert.equal(
      pkg.devDependencies["@playwright/test"].replace(RANGE_PREFIX_PATTERN, ""),
      locked,
      "package.json declares the locked @playwright/test version",
    );
    assert.deepEqual(record.tested.browsers, [
      `Chromium bundled with @playwright/test ${locked} (Desktop Chrome profile)`,
      `Firefox bundled with @playwright/test ${locked} (Desktop Firefox profile)`,
      `WebKit bundled with @playwright/test ${locked} (Desktop Safari profile)`,
    ]);
    // The Qualification target cell of the Tested support table's Browser row.
    const doc = repoFile("docs/compatibility.md");
    const testedSupport = doc.slice(doc.indexOf("## Tested support"));
    const browserRow = BROWSER_ROW_PATTERN.exec(testedSupport)?.[0] ?? "";
    const [, , target] = browserRow.split("|").map((cell) => cell.trim());
    assert.equal(
      target,
      `Chromium bundled with \`@playwright/test\` ${locked}, Desktop Chrome profile`,
      `compatibility.md's tested Browser target names @playwright/test ${locked}`,
    );
  });

  it("has Dependabot move @playwright/test only in its own pull request (#842)", () => {
    // tested.browsers names the locked Playwright version (above), so a
    // Playwright bump inside the shared weekly group would either fail that
    // group's CI or, edited through, move the tested browsers without the
    // record. It arrives on its own and lands together with the record.
    const { groups, ignored } = dependabotNpmEntry(repoFile(".github/dependabot.yml"));
    const pkg = JSON.parse(repoFile("package.json"));
    const declared = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })
      .filter((name) => PLAYWRIGHT_PACKAGE_PATTERN.test(name));
    assert.ok(declared.includes("@playwright/test"), "package.json declares @playwright/test");

    assert.equal(groups[0]?.name, "playwright", "the playwright group is the npm entry's first group");
    const playwright = groups[0].lists;
    assert.deepEqual(
      Object.keys(playwright),
      ["patterns"],
      "the playwright group takes every update type, majors included",
    );
    const covered = playwright.patterns;
    assert.ok(!covered.some((pattern) => pattern.includes("*")), "the playwright group names exact packages");
    for (const name of ["@playwright/test", "playwright", "playwright-core", ...declared]) {
      assert.ok(covered.includes(name), `the playwright group covers ${name}`);
    }

    const weekly = groups.find((candidate) => candidate.name === "npm-minor-and-patch");
    assert.ok(weekly, "the weekly npm-minor-and-patch group exists");
    assert.deepEqual(
      [...(weekly.lists["exclude-patterns"] ?? [])].sort(),
      [...covered].sort(),
      "npm-minor-and-patch excludes exactly the packages the playwright group covers",
    );
    for (const other of groups.slice(1)) {
      const patterns = other.lists.patterns ?? [];
      const excluded = other.lists["exclude-patterns"] ?? [];
      for (const name of covered) {
        assert.ok(
          !patterns.includes(name) || excluded.includes(name),
          `${other.name} must not also group ${name}`,
        );
      }
    }
    // An ignore rule by name alone would also suppress Playwright security
    // updates, and any ignore rule hides the bumps the record must follow.
    for (const name of covered) {
      assert.ok(!ignored.includes(name), `Dependabot must not ignore ${name}`);
    }
  });

  it("declares the tested support envelope and best-effort list explicitly", () => {
    assert.deepEqual(record.tested.gateway, [
      {
        mode: "database",
        database: "sqlite",
        admin_writes: "enabled",
        admin_security: "HS256 admin JWT with audience and FERRUM_ADMIN_REQUIRE_NAMESPACE_CLAIM=true",
        evidence: [
          "Pinned Gateway Contract",
          "Deployment Starter",
          "Critical Journeys",
          "Container Gate",
        ],
      },
      {
        mode: "database",
        database: "sqlite",
        admin_writes: "FERRUM_ADMIN_READ_ONLY=true",
        evidence: [
          "Pinned Gateway Contract (capability parity, read-only half)",
        ],
      },
      {
        mode: "database",
        database: "postgresql",
        admin_writes: "enabled",
        evidence: [
          "Gateway Modes (postgres)",
        ],
      },
      {
        mode: "database",
        database: "mysql",
        admin_writes: "enabled",
        evidence: [
          "Gateway Modes (mysql)",
        ],
      },
      {
        mode: "database",
        database: "mongodb",
        admin_writes: "enabled",
        evidence: [
          "Gateway Modes (mongodb)",
        ],
      },
      {
        mode: "cp",
        database: "sqlite",
        admin_writes: "enabled",
        evidence: [
          "Gateway Modes (cp-dp)",
        ],
      },
      {
        mode: "file",
        admin_writes: "read-only",
        evidence: [
          "Gateway Modes (file)",
        ],
      },
      {
        mode: "dp",
        admin_writes: "read-only",
        evidence: [
          "Gateway Modes (cp-dp)",
        ],
      },
      {
        mode: "mesh",
        admin_writes: "read-only",
        evidence: [
          "Gateway Modes (mesh)",
        ],
      },
    ]);
    assert.deepEqual(record.tested.roles, ["viewer", "operator", "admin"]);
    assert.equal(record.tested.auth_mode, "trusted-proxy");
    assert.equal(
      record.tested.deployment,
      "deploy/starter: Compose, nginx identity proxy with the shared group-to-role policy, production image",
    );
    assert.deepEqual(record.tested.container_platforms, ["linux/amd64", "linux/arm64"]);
    assert.deepEqual(record.tested.bff_node, ["22", "24"]);
    assert.deepEqual(record.tested.scale, {
      real_gateway:
        "1,000 proxies and 1,000 upstreams in one namespace through the BFF (server/routes/scale.gateway.test.ts), plus demo seed and contract fixtures (tens of resources per namespace, two namespaces)",
      synthetic_request_budget:
        "500 and 50,000 records per collection (request counts and bytes only, src/api/dataLoadingBudget.test.ts)",
    });
    assert.deepEqual(record.best_effort, [
      "other Chromium-based browsers, and Firefox and Safari releases other than the engines Playwright bundles",
      "a mesh data plane that receives its slice from a control plane (native, xDS, or Kubernetes protocol) rather than a local mesh document",
      "Kubernetes and other deployments that reproduce the documented trusted-proxy contract",
      "static-token authentication (development only)",
    ]);
  });

  it("accepts a pending candidate for single-PR tagging while rejecting malformed qualification", () => {
    const pending = candidateRecord();
    assert.deepEqual(requireReleaseReady(pending), {
      ready: true,
      edge: pending.edge.release.version,
      image: pending.edge.image,
    });
    const malformed = candidateRecord();
    malformed.qualification = {
      status: "qualified",
      ci_evidence: null,
      source_commit: null,
      tested_commit: null,
      run_attempt: null,
    };
    assert.throws(() => requireReleaseReady(malformed), INVALID_RECORD_PATTERN);
  });

  it("records the Edge changes the pairing depends on as released in it", () => {
    const changes = record.edge_dependencies.map((entry) => entry.change);
    assert.deepEqual(changes, ["ferrum-edge#5661", "ferrum-edge#5726", "ferrum-edge#6744"]);
    // The status's last clause lists the releases that carry the change
    // ("released in Ferrum Edge vA" or "retained in Ferrum Edge vA and vB");
    // edge.release must be one of them, whatever the others are.
    for (const dependency of record.edge_dependencies) {
      const clause = dependency.status.split(";").at(-1);
      const carriedBy = RELEASED_RETAINED_IN_FERRUM_EDGE_PATTERN.exec(clause)?.[1] ?? "";
      assert.ok(
        carriedBy.split(LIST_SEPARATOR_PATTERN).includes(record.edge.release.version),
        `${dependency.change}: ${dependency.status}`,
      );
    }
  });
});

describe("the starter Compose image reader", () => {
  const released = "ferrumedge/ferrum-foundry@sha256:" + "a".repeat(64);
  const old = "ferrumedge/ferrum-foundry@sha256:" + "b".repeat(64);
  const compose = (demoImageLine) =>
    [
      "services:",
      "  foundry: &foundry",
      `    image: \${FOUNDRY_IMAGE:-${released}}`,
      "    environment:",
      "      image: not-a-service-key",
      "  foundry-demo:",
      "    <<: *foundry",
      ...(demoImageLine ? [`    ${demoImageLine}`] : []),
      "  demo-backend:",
      `    "image": '\${FOUNDRY_IMAGE:-${released}}'`,
      "networks:",
      "  default: {}",
      "",
    ].join("\n");

  it("resolves merge keys and reads plain and quoted image keys alike", () => {
    const images = starterServiceImages(compose(null));
    assert.deepEqual(Object.fromEntries(images), {
      foundry: released,
      "foundry-demo": released,
      "demo-backend": released,
    });
  });

  it("sees an override of the merged image in every key spelling Compose accepts", () => {
    for (const spelling of [`image: ${old}`, `"image": ${old}`, `'image': "${old}"`]) {
      assert.equal(starterServiceImages(compose(spelling)).get("foundry-demo"), old, spelling);
    }
  });

  it("refuses shapes it does not model instead of misreading them", () => {
    for (const shape of [`"<<": *foundry`, "<<: [*foundry]", `image: ${old}\n    image: ${old}`]) {
      assert.throws(() => starterServiceImages(compose(shape)), undefined, shape);
    }
    assert.throws(() => starterServiceImages(`services:\n  foundry: {image: ${old}}\n`));
    assert.throws(() => starterServiceImages(`services:\n  "a\\x": &a\n    image: x\n`));
  });

  it("refuses an explicit image key and an aliased image, which Compose reads as the service's image", () => {
    // Compose selects the explicit key's value over the merged image, and resolves the alias to the anchored value.
    assert.throws(() => starterServiceImages(compose(`? image\n    : ${old}`)), /unsupported service key line/);
    const aliased = compose(null).replace("networks:", `  worker:\n    image: &worker-image ${old}\n  extra:\n    image: *worker-image\nnetworks:`);
    assert.throws(() => starterServiceImages(aliased), /not a plain or quoted scalar/);
    for (const value of ["", "!!str x", "|", ">-", `[${old}]`]) {
      assert.throws(() => starterServiceImages(compose(`image: ${value}`)), /not a plain or quoted scalar/, value);
    }
  });

  it("agrees with the Compose model of the starter", { skip: !composeCommand() && "Docker Compose is not installed" }, () => {
    const rendered = renderStarterCompose(repoFile("deploy/starter/compose.yaml"));
    const images = starterServiceImages(repoFile("deploy/starter/compose.yaml"));
    assert.deepEqual(
      Object.fromEntries([...images].filter(([, image]) => image !== null)),
      Object.fromEntries(Object.entries(rendered.services).map(([name, service]) => [name, service.image ?? null])
        .filter(([, image]) => image !== null)),
    );
  });
});

/** `docker compose`, else the standalone `docker-compose`, or null when neither is installed. */
function composeCommand() {
  for (const command of [["docker", "compose"], ["docker-compose"]]) {
    if (spawnSync(command[0], [...command.slice(1), "version"], { encoding: "utf8" }).status === 0) return command;
  }
  return null;
}

/**
 * The starter's Compose model with FOUNDRY_IMAGE unset and both profiles enabled (`config` renders files only and
 * needs no daemon). Interpolation reads only the variables set here: the caller's `COMPOSE_*` and FOUNDRY_* settings
 * are dropped, an empty `--env-file` replaces any .env or `COMPOSE_ENV_FILES`, and placeholder values satisfy the
 * required variables in a scratch project directory.
 */
function renderStarterCompose(text) {
  const dir = mkdtempSync(join(tmpdir(), "starter-compose-"));
  try {
    writeFileSync(join(dir, "compose.yaml"), text);
    writeFileSync(join(dir, "empty.env"), "");
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([name]) => !/^(COMPOSE_|FOUNDRY_|FERRUM_)/.test(name)),
    );
    Object.assign(env, {
      FERRUM_ADMIN_URL: "https://ferrum-admin.internal:9000",
      FERRUM_JWT_SECRET: "placeholder-secret-at-least-32-characters",
      FERRUM_TRUSTED_PROXY_SECRET: "placeholder-token-at-least-32-characters",
    });
    const [command, ...args] = composeCommand();
    const result = spawnSync(command, [...args, "-f", join(dir, "compose.yaml"), "--project-directory", dir,
      "--env-file", join(dir, "empty.env"), "--profile", "demo", "--profile", "production", "config", "--format",
      "json"], {
      encoding: "utf8",
      timeout: 60_000,
      env,
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("validatePairing", () => {
  const valid = structuredClone(record);

  it("rejects a mutable tag, a missing platform, and a rejected image", () => {
    const tagged = structuredClone(valid);
    tagged.edge.image = "ferrumedge/ferrum-edge:v0.9.5";
    assert.ok(validatePairing(tagged).some((error) => error.includes("tags are mutable")));

    const oneArch = structuredClone(valid);
    delete oneArch.edge.platform_manifests["linux/arm64"];
    assert.ok(validatePairing(oneArch).some((error) => error.includes("linux/arm64")));

    const repinned = withRejected(valid);
    repinned.edge.image = REJECTED_FIXTURE.image;
    assert.ok(validatePairing(repinned).includes("edge.image is listed as rejected"));

    const repaired = withRejected(valid);
    repaired.edge.release.version = REJECTED_FIXTURE.version;
    assert.ok(validatePairing(repaired).some((error) => error.includes("evaluated and rejected")));

    const unexplained = structuredClone(valid);
    unexplained.edge.rejected_images = [{ image: REJECTED_FIXTURE.image }];
    assert.ok(validatePairing(unexplained).some((error) => error.includes("needs an image digest")));

    const guessed = structuredClone(valid);
    guessed.edge.release.image = "ferrumedge/ferrum-edge:latest";
    assert.ok(validatePairing(guessed).some((error) => error.startsWith("edge.release.image")));
  });

  it("is release-ready only when edge.image is the recorded Edge release", () => {
    const recorded = structuredClone(valid);
    // This falsifies an in-progress pairing evaluation; a released record can
    // only pair with the Edge release it was already qualified against.
    recorded.status = "candidate";
    Object.assign(recorded.edge.release, {
      version: "v9.9.9",
      source_commit: "d".repeat(40),
      image: `ferrumedge/ferrum-edge@sha256:${"e".repeat(64)}`,
      platform_manifests: {
        "linux/amd64": `sha256:${"1".repeat(64)}`,
        "linux/arm64": `sha256:${"2".repeat(64)}`,
      },
    });
    assert.deepEqual(validatePairing(recorded), []);
    assert.ok(edgeReleaseErrors(recorded).some((error) => error.includes("has not qualified")));

    const pinned = structuredClone(recorded);
    Object.assign(pinned.edge, {
      image: pinned.edge.release.image,
      source_commit: pinned.edge.release.source_commit,
      platform_manifests: { ...pinned.edge.release.platform_manifests },
    });
    assert.deepEqual(edgeReleaseErrors(pinned), []);
  });

  it("releases only the unreleased candidate record (GHSA-rw8r-hrr2-vpc2)", () => {
    // The checked-in record has been through its release step, so a tag moved
    // or re-created onto this commit, or any later one, must not publish
    // foundry.version again.
    if (record.status === "released") {
      const errors = foundryReleaseErrors(record);
      assert.ok(errors.some((error) => error.includes('not "candidate"')));
      for (const field of FOUNDRY_RELEASE_STEP_FIELDS) {
        assert.ok(errors.some((error) => error.startsWith(`foundry.${field} is already recorded`)));
      }
    }

    // The commit that prepares a release: candidate, artifacts null.
    const candidate = structuredClone(valid);
    candidate.status = "candidate";
    for (const field of FOUNDRY_RELEASE_STEP_FIELDS) {
      candidate.foundry[field] = null;
    }
    assert.deepEqual(validatePairing(candidate), []);
    assert.deepEqual(foundryReleaseErrors(candidate), []);

    const recordedValues = {
      source_commit: "a".repeat(40),
      image: `ferrumedge/ferrum-foundry@sha256:${"b".repeat(64)}`,
      ci_evidence: "https://github.com/ferrum-edge/ferrum-foundry/actions/runs/123",
    };
    for (const field of FOUNDRY_RELEASE_STEP_FIELDS) {
      const recorded = structuredClone(candidate);
      recorded.foundry[field] = recordedValues[field];
      assert.deepEqual(validatePairing(recorded), []);
      assert.deepEqual(foundryReleaseErrors(recorded), [
        `foundry.${field} is already recorded; this version was already released`,
      ]);
    }

    const released = structuredClone(candidate);
    released.status = "released";
    assert.equal(foundryReleaseErrors(released).length, 1);
    assert.equal(foundryReleaseErrors(undefined).length, 1 + FOUNDRY_RELEASE_STEP_FIELDS.length);
  });

  it("allows null artifact fields only until the record is marked released", () => {
    const released = structuredClone(valid);
    released.status = "released";
    released.qualification = structuredClone(QUALIFIED_FIXTURE);
    for (const field of FOUNDRY_RELEASE_STEP_FIELDS) {
      released.foundry[field] = null;
      assert.ok(validatePairing(released).includes(`foundry.${field} is still null`));
    }

    const filled = structuredClone(released);
    Object.assign(filled.foundry, {
      version: "0.2.0",
      source_commit: "a".repeat(40),
      image: `ferrumedge/ferrum-foundry@sha256:${"b".repeat(64)}`,
      ci_evidence: "https://github.com/ferrum-edge/ferrum-foundry/actions/runs/123",
    });
    // A released record also needs the Edge release it was qualified against.
    // The checked-in record now carries a real one, so blank it here.
    const unqualified = structuredClone(filled);
    unqualified.edge.release.image = `${PLACEHOLDER_PREFIX}: edge release image`;
    assert.ok(
      validatePairing(unqualified).some((error) => error.startsWith("edge.release.image")),
    );
    const edgeImage = `ferrumedge/ferrum-edge@sha256:${"e".repeat(64)}`;
    const manifests = {
      "linux/amd64": `sha256:${"1".repeat(64)}`,
      "linux/arm64": `sha256:${"2".repeat(64)}`,
    };
    Object.assign(filled.edge.release, {
      version: "v9.9.9",
      source_commit: "d".repeat(40),
      image: edgeImage,
      platform_manifests: manifests,
    });
    Object.assign(filled.edge, {
      image: edgeImage,
      source_commit: "d".repeat(40),
      platform_manifests: { ...manifests },
    });
    assert.deepEqual(validatePairing(filled), []);

    const guessed = structuredClone(valid);
    guessed.foundry.image = "ferrumedge/ferrum-foundry:latest";
    assert.ok(validatePairing(guessed).some((error) => error.includes("foundry.image")));
  });

  it("requires metadata version 2 and refuses missing or string candidate placeholders", () => {
    const oldVersion = structuredClone(valid);
    oldVersion.record_version = 1;
    assert.ok(validatePairing(oldVersion).includes("record_version must be 2"));
    for (const field of FOUNDRY_RELEASE_STEP_FIELDS) {
      for (const value of [undefined, "", `${PLACEHOLDER_PREFIX}: ${field}`]) {
        const malformed = structuredClone(valid);
        malformed.foundry[field] = value;
        assert.ok(validatePairing(malformed).some((error) => error.startsWith(`foundry.${field}`)));
        assert.ok(
          foundryReleaseErrors(malformed).some((error) => error.startsWith(`foundry.${field}`)),
        );
      }
    }
    const noVersion = structuredClone(valid);
    noVersion.foundry.version = null;
    assert.ok(validatePairing(noVersion).some((error) => error.startsWith("foundry.version")));
  });

  it("does not present missing hosted evidence or a draft as qualified", () => {
    for (const qualification of [
      {},
      {
        status: "pending",
        ci_evidence: "https://github.com/ferrum-edge/ferrum-foundry/actions/runs/123",
      },
      { status: "qualified", ci_evidence: null },
    ]) {
      const malformed = structuredClone(valid);
      malformed.qualification = qualification;
      assert.ok(validatePairing(malformed).some((error) => error.includes("qualification.")));
    }
  });
});

describe("requireReleaseReady", () => {
  const candidate = candidateRecord();

  it("passes an unreleased candidate with pending qualification for tag-time Pre-publication Gates", () => {
    assert.deepEqual(requireReleaseReady(candidate), {
      ready: true,
      edge: candidate.edge.release.version,
      image: candidate.edge.image,
    });
  });

  it("refuses an unreleased candidate that carries pre-recorded qualification metadata", () => {
    const staleQualifiedCandidate = candidateRecord();
    staleQualifiedCandidate.qualification = structuredClone(QUALIFIED_FIXTURE);
    assert.deepEqual(validatePairing(staleQualifiedCandidate), []);
    assert.throws(
      () => requireReleaseReady(staleQualifiedCandidate),
      /carries pre-recorded qualification metadata/,
    );
  });

  it("refuses a published version through foundryReleaseErrors", () => {
    // The command's second check is foundryReleaseErrors: a released status or
    // a recorded artifact must stop the tag even when the record validates.
    const recorded = {
      source_commit: "a".repeat(40),
      image: `ferrumedge/ferrum-foundry@sha256:${"b".repeat(64)}`,
      ci_evidence: "https://github.com/ferrum-edge/ferrum-foundry/actions/runs/123",
    };
    const publishedStatus = candidateRecord();
    publishedStatus.status = "released";
    publishedStatus.qualification = structuredClone(QUALIFIED_FIXTURE);
    Object.assign(publishedStatus.foundry, recorded);
    const publishedArtifact = candidateRecord();
    Object.assign(publishedArtifact.foundry, recorded);
    for (const published of [publishedStatus, publishedArtifact]) {
      assert.deepEqual(validatePairing(published), []);
      assert.throws(
        () => requireReleaseReady(published),
        (error) => {
          assert.match(error.message, IS_NOT_AN_UNRELEASED_CANDIDATE_PATTERN);
          assert.match(error.message, TAG_THE_COMMIT_THAT_PREPARED_PATTERN);
          return true;
        },
      );
    }
  });

  it("refuses an unqualified Edge release before it checks the candidate status", () => {
    const unqualified = candidateRecord();
    unqualified.edge.release.image = `${PLACEHOLDER_PREFIX}: edge release image`;
    assert.throws(
      () => requireReleaseReady(unqualified),
      DOES_NOT_NAME_A_QUALIFIED_PATTERN,
    );
  });

  it("refuses a candidate with malformed qualification metadata", () => {
    for (const qualification of [
      { status: "pending", ci_evidence: "https://github.com/ferrum-edge/ferrum-foundry/actions/runs/123" },
      { status: "qualified", ci_evidence: null },
      {},
    ]) {
      assert.throws(
        () => requireReleaseReady({ ...candidate, qualification }),
        INVALID_RECORD_PATTERN,
      );
    }
  });

  it("wires the release-ready command to requireReleaseReady, not an inline check", () => {
    // requireReleaseReady is the seam the tests above exercise; this pins that
    // main() actually calls it rather than reverting to an inline edge check.
    assert.match(
      repoFile("scripts/supported-pairing.mjs"),
      COMMAND_RELEASE_READY_PATTERN,
    );
  });
});

describe("repository alignment", () => {
  it("pins no Ferrum Edge image but the supported one outside history", () => {
    assert.deepEqual(findPairingDrift(record), []);
  });

  it("starts the supported image from the starter and the local-run instructions", () => {
    assert.deepEqual(missingRequiredReferences(record), []);
    assert.match(
      repoFile("deploy/starter/compose.yaml"),
      new RegExp(`demo-gateway:\\n\\s+image: ${record.edge.image.replace(/[/.]/g, "\\$&")}(?: #[^\\n]*)?\\n`),
    );
  });

  it("has CI read the gateway image from the record rather than repeat it", () => {
    const workflow = repoFile(".github/workflows/ci.yml");
    assert.equal(workflow.match(EDGE_REFERENCE), null, "ci.yml must not pin an Edge image itself");
    const runs = [...workflow.matchAll(DOCKER_RUN_PATTERN)]
      .map(([block]) => block)
      .filter((block) => FERRUM_MODE_DATABASE_PATTERN.test(block));
    assert.ok(runs.length >= 3, "the contract, read-only parity, and container gateways");
    for (const block of runs) assert.match(block, FERRUM_EDGE_IMAGE_PATTERN);
    assert.match(workflow, NODE_SCRIPTS_SUPPORTED_PAIRING_MJS_PATTERN);
  });

  it("has the release workflow validate pairing readiness with least-privilege permissions and retryable run ordering", () => {
    const workflow = repoFile(".github/workflows/release.yml");
    assert.match(workflow, NODE_SCRIPTS_SUPPORTED_PAIRING_MJS_RELEASE_PATTERN);
    const metadata = workflow.slice(
      workflow.indexOf("  release-metadata:"),
      workflow.indexOf("  quality-gates:"),
    );
    assert.match(metadata, READ_ONLY_PERMISSIONS_PATTERN);
    assert.doesNotMatch(metadata, WRITE_PERMISSION_PATTERN);
    const manifest = workflow.slice(
      workflow.indexOf("  docker-manifest:"),
      workflow.indexOf("  create-release:"),
    );
    assert.match(manifest, MANIFEST_PERMISSIONS_PATTERN);
    assert.match(manifest, WAIT_RELEASE_RUN_ORDER_PATTERN);
  });

  describe("the publishing environments and their Docker Hub secrets", () => {
    // An environment's deployment policy and secrets apply only to the jobs
    // that name it.
    const environments = {
      "ci.yml docker": "main-images",
      "ci.yml docker-manifest": "main-images",
      "release.yml docker": "release",
      "release.yml docker-manifest": "release",
      "release.yml create-release": "release",
    };
    const directory = ".github/workflows";
    const workflows = readdirSync(join(REPO_ROOT, directory))
      .map((file) => [file, repoFile(`${directory}/${file}`)]);

    function misuses(files) {
      const found = [];
      const missing = new Set(Object.keys(environments));
      for (const [file, workflow] of files) {
        const jobsStart = workflow.indexOf("\njobs:\n");
        assert.ok(jobsStart >= 0, `${file} has a jobs section`);
        if (DOCKERHUB_SECRET_NAME_PATTERN.test(workflow.slice(0, jobsStart))) {
          found.push(`${file} names a Docker Hub secret outside its jobs`);
        }
        const [, ...blocks] = workflow.slice(jobsStart).split(JOB_BOUNDARY_PATTERN);
        for (const block of blocks) {
          const job = `${file} ${block.slice(0, block.indexOf(":"))}`;
          const environment = JOB_ENVIRONMENT_PATTERN.exec(block)?.[0].trim() ?? "";
          if (missing.delete(job)) {
            if (environment !== `environment: ${environments[job]}`) {
              found.push(`${job} does not run in ${environments[job]}`);
            }
            continue;
          }
          if (PUBLISHING_ENVIRONMENT_PATTERN.test(environment)) found.push(`${job} names a publishing environment`);
          if (DOCKERHUB_SECRET_NAME_PATTERN.test(block)) found.push(`${job} names a Docker Hub secret`);
        }
      }
      return [...found, ...[...missing].map((job) => `${job} is missing`)];
    }

    it("are used by the publishing jobs only, each in its environment", () => {
      assert.deepEqual(misuses(workflows), []);
    });

    for (const [form, lines, expected] of [
      ["a scalar environment", ["environment: main-images"], ["names a publishing environment"]],
      ["a quoted name in another case", ['environment: "Release"'], ["names a publishing environment"]],
      ["a mapping", ["environment:", "  url: https://example.com", "  name: release"], ["names a publishing environment"]],
      ["a flow mapping", ["environment: { name: main-images }"], ["names a publishing environment"]],
      ["an expression", ["environment: ${{ inputs.target }}"], ["names a publishing environment"]],
      ["a secret in another case", ["env:", "  TOKEN: ${{ secrets.dockerhub_token }}"], ["names a Docker Hub secret"]],
      ["another environment", ["environment: branch-pruning", "env:", "  NAME: release"], []],
    ]) {
      it(`checks ${form} on a job that does not publish`, () => {
        const start = ["name: Other", "on: push", "jobs:", "  other:", "    runs-on: ubuntu-26.04"];
        const workflow = [...start, ...lines.map((line) => `    ${line}`), "    steps: []", ""].join("\n");
        assert.deepEqual(
          misuses([...workflows, ["other.yml", workflow]]),
          expected.map((what) => `other.yml other ${what}`),
        );
      });
    }

    it("reports a publishing job that is missing or in another environment", () => {
      const changed = workflows.map(([file, workflow]) => [
        file,
        file === "ci.yml" ? workflow.replace("    environment: main-images\n", "    environment: release\n") : workflow,
      ]);
      assert.deepEqual(misuses(changed), ["ci.yml docker does not run in main-images"]);
      assert.deepEqual(
        misuses(workflows.filter(([file]) => file !== "ci.yml")),
        ["ci.yml docker is missing", "ci.yml docker-manifest is missing"],
      );
    });
  });

  describe("the release workflow never reassigns a release (GHSA-rw8r-hrr2-vpc2)", () => {
    const workflow = repoFile(".github/workflows/release.yml");
    const job = (name) => {
      const start = workflow.indexOf(`\n  ${name}:\n`);
      assert.ok(start >= 0, `release.yml has a ${name} job`);
      const next = workflow.slice(start + 1).search(NEXT_JOB_PATTERN);
      return next < 0 ? workflow.slice(start) : workflow.slice(start, start + 1 + next);
    };
    const metadata = job("release-metadata");
    const build = job("docker");
    const manifest = job("docker-manifest");
    const release = job("create-release");

    it("holds every publishing job behind the protected release environment", () => {
      // Environment-scoped registry secrets and the v* tag deployment policy
      // apply only to jobs that name the release environment.
      for (const publishing of [build, manifest, release]) {
        assert.match(publishing, RELEASE_ENVIRONMENT_PATTERN);
      }
      assert.doesNotMatch(metadata, RELEASE_ENVIRONMENT_PATTERN);
    });

    it("binds the tag to this run's commit before building, publishing, and releasing", () => {
      assert.match(metadata, TAG_IS_THIS_COMMIT);
      for (const later of [manifest, release]) {
        assert.match(later, GIT_FETCH_NO_TAGS_ORIGIN_PATTERN);
        assert.match(later, TAG_IS_THIS_COMMIT);
      }
      // The manifest job re-checks after waiting for earlier runs, before any login.
      const recheck = manifest.search(TAG_IS_THIS_COMMIT);
      assert.ok(recheck > manifest.indexOf("Wait for earlier release runs"));
      assert.ok(recheck < manifest.indexOf("docker/login-action"));
      assert.ok(release.search(TAG_IS_THIS_COMMIT) < release.indexOf("gh release create"));
    });

    it("refuses an existing GitHub release and foreign registry tags before any build", () => {
      assert.match(metadata, GH_API_REPOS_GITHUB_REPOSITORY_RELEASES_PATTERN);
      assert.match(metadata, GREP_QUIET_HTTP_404_PATTERN);
      assert.match(metadata, RUN_NODE_SCRIPTS_RELEASE_IMAGE_PATTERN);
      assert.match(metadata, IMAGE_REPOSITORIES_FERRUMEDGE_FERRUM_FOUNDRY_PATTERN);
      assert.match(metadata, SOURCE_REVISION_GITHUB_SHA_PATTERN);
      assert.doesNotMatch(metadata, LOGIN_ACTION_SECRETS_DOCKERHUB_PATTERN);
      assert.match(build, NEEDS_PATTERN);
    });

    it("compares both version tags in both registries before writing either registry", () => {
      const identity = manifest.indexOf("Refuse to reassign published release version tags");
      const firstWrite = manifest.search(IMAGETOOLS_CREATE_DRY_RUN_PATTERN);
      assert.ok(identity > 0 && identity < firstWrite, "the comparison precedes every registry write");
      const step = manifest.slice(identity, manifest.indexOf("Create and push multi-arch manifest (Docker Hub)"));
      assert.match(step, IMAGETOOLS_CREATE_DRY_RUN_2_PATTERN);
      assert.match(step, FOR_REPOSITORY_IN_FERRUMEDGE_FERRUM_PATTERN);
      assert.match(step, FOR_TAG_IN_RELEASE_TAG_RELEASE_VERSION_PATTERN);
      assert.match(step, RELEASE_IMAGE_IDENTITY_MJS_COMPARE_PATTERN);
    });

    it("writes a version tag only when absent and only as this run's digest", () => {
      const writes = [...manifest.matchAll(DOCKER_BUILDX_IMAGETOOLS_CREATE_DRY_PATTERN)]
        .map(([, args]) => args.trim());
      assert.deepEqual(writes, [
        '-t "$IMAGE_REPOSITORY:$tag" "$@"',
        '"${channel_tags[@]}" "$IMAGE_REPOSITORY@$RELEASE_DIGEST"',
        '-t "$IMAGE_REPOSITORY:$tag" "$@"',
        '"${channel_tags[@]}" "$IMAGE_REPOSITORY@$RELEASE_DIGEST"',
      ]);
      // Only X.Y and latest are channels; X.Y.Z is a version tag.
      const channels = [...manifest.matchAll(CHANNEL_TAGS_PATTERN)].map(([, tags]) => tags);
      assert.deepEqual(channels.sort(), [
        "",
        "",
        '-t "$IMAGE_REPOSITORY:$RELEASE_MAJOR_MINOR"',
        '-t "$IMAGE_REPOSITORY:$RELEASE_MAJOR_MINOR"',
        '-t "$IMAGE_REPOSITORY:latest"',
        '-t "$IMAGE_REPOSITORY:latest"',
      ].sort());
      assert.equal(manifest.match(ABSENT_TAG_GUARDED_CREATE_PATTERN)?.length, 2);
      assert.equal(manifest.match(UNPUBLISHED_STATE_GUARD_PATTERN)?.length, 2);
      assert.equal(manifest.match(PUBLISH_VERSION_TAG_RELEASE_TAG_IMAGES_PATTERN)?.length, 2);
      assert.equal(
        manifest.match(PUBLISH_VERSION_TAG_RELEASE_VERSION_PATTERN)?.length,
        2,
      );
    });

    it("records the published digest in the GitHub release", () => {
      assert.match(manifest, IDENTITY_DIGEST_OUTPUT_PATTERN);
      assert.match(release, RELEASE_DIGEST_NEEDS_DOCKER_MANIFEST_PATTERN);
      assert.match(release, FERRUMEDGE_FERRUM_FOUNDRY_DIGEST_PATTERN);
    });

    it("points the notes' relative links at the tagged files", () => {
      // They work in docs/release-notes/ but not on the GitHub release page.
      const script = release
        .match(RELEASE_NOTES_SCRIPT_PATTERN)[1]
        .replace(RUN_BLOCK_INDENT_PATTERN, "");
      const root = mkdtempSync(join(tmpdir(), "foundry-release-notes-"));
      try {
        mkdirSync(join(root, "docs/release-notes"), { recursive: true });
        writeFileSync(
          join(root, "docs/release-notes/v9.8.7.md"),
          [
            "# Ferrum Foundry v9.8.7",
            "[a](../compatibility.md#not-qualified) [b](v9.8.7.compatibility.json)",
            "[c](https://example.com/x) [d](#docker) [e](mailto:x@example.com)",
            "[f](<../security.md>) [g](<https://example.com/y>) [h](<#docker>)",
          ].join("\n"),
        );
        const { status, stderr } = spawnSync("python3", ["-"], {
          cwd: root,
          encoding: "utf8",
          env: {
            ...process.env,
            RELEASE_TAG: "v9.8.7",
            RELEASE_DIGEST: `sha256:${"a".repeat(64)}`,
            IMAGE_REPOSITORY: "ghcr.io/ferrum-edge/ferrum-foundry",
            SOURCE_REPOSITORY: "ferrum-edge/ferrum-foundry",
            GITHUB_SHA: "b".repeat(40),
          },
          input: script,
        });
        assert.equal(status, 0, stderr);
        const notes = readFileSync(join(root, "notes.md"), "utf8");
        const docs = "https://github.com/ferrum-edge/ferrum-foundry/blob/v9.8.7/docs";
        assert.ok(
          notes.includes(
            `[a](${docs}/compatibility.md#not-qualified) [b](${docs}/release-notes/v9.8.7.compatibility.json)`,
          ),
          notes,
        );
        assert.ok(
          notes.includes("[c](https://example.com/x) [d](#docker) [e](mailto:x@example.com)"),
          notes,
        );
        assert.ok(
          notes.includes(`[f](<${docs}/security.md>) [g](<https://example.com/y>) [h](<#docker>)`),
          notes,
        );
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

    it("persists the first run's planned digests for a later attempt to name", () => {
      // A partial publish must stay diagnosable: the per-platform digests the
      // build pushed are retained at the repository's maximum, and the
      // manifest job records the index digest they produce beside them, so a
      // later attempt can name what an earlier one wrote. See
      // docs/release-security.md -> "A half-published version is stranded".
      assert.match(
        build,
        NAME_RELEASE_DOCKER_DIGEST_MATRIX_PATTERN,
      );
      assert.match(
        manifest,
        NAME_RELEASE_PLANNED_DIGESTS_PATH_PATTERN,
      );
      assert.match(
        manifest,
        ECHO_INDEX_RELEASE_DIGEST_PLATFORM_PATTERN,
      );
    });

    it("records and uploads the plan before the first registry write", () => {
      const record = manifest.indexOf("Record the first run's planned digests");
      const upload = manifest.indexOf("Upload the first run's planned digests");
      const firstWrite = manifest.search(IMAGETOOLS_CREATE_DRY_RUN_PATTERN);
      assert.ok(record > 0 && record < upload, "the plan is recorded before it is uploaded");
      assert.ok(upload < firstWrite, "the plan upload precedes every registry write");
    });
  });

  it("publishes the release notes for foundry.version against the same pairing", () => {
    // The release step moves UNRELEASED.md to the version's own notes, which
    // the release workflow publishes; UNRELEASED.md then drafts the next one.
    const release = record.edge.release;
    const versioned = `docs/release-notes/v${record.foundry.version}.md`;
    const path = isPlaceholder(record.foundry.version) ? UNRELEASED_NOTES : versioned;
    assert.ok(existsSync(join(REPO_ROOT, path)), `${path} must exist`);
    const notes = repoFile(path);
    if (isPlaceholder(release.image)) {
      // The notes must not present the CI pin, which is not the pairing, as the pairing.
      assert.ok(!notes.includes(record.edge.image), "the draft must not pair with edge.image");
      assert.match(notes, FERRUM_EDGE_RELEASE_STEP_PATTERN);
    } else {
      assert.ok(notes.includes(release.image));
      assert.ok(notes.includes(release.source_commit));
      assert.ok(notes.includes(`Ferrum Edge ${release.version}`));
      for (const digest of Object.values(release.platform_manifests)) assert.ok(notes.includes(digest));
    }
    for (const rejected of record.edge.rejected_images ?? []) {
      assert.ok(notes.includes(rejected.evidence), `release notes must cite ${rejected.version}'s run`);
    }
    for (const dependency of record.edge_dependencies ?? []) {
      assert.ok(notes.includes(dependency.change), `release notes must state ${dependency.change}`);
    }
  });

  it("keeps a release-notes draft for the next release that pins nothing", () => {
    const draft = repoFile(UNRELEASED_NOTES);
    assert.equal(draft.match(EDGE_REFERENCE), null, "the draft names no Edge image until its release step");
    assert.ok(!draft.includes(`# Ferrum Foundry v${record.foundry.version}`));
  });

  it("documents the same pairing in the human-readable record", () => {
    const doc = repoFile("docs/compatibility.md");
    assert.ok(doc.includes(record.edge.image));
    assert.ok(doc.includes(record.edge.source_commit));
    for (const digest of Object.values(record.edge.platform_manifests)) assert.ok(doc.includes(digest));
    for (const rejected of record.edge.rejected_images ?? []) {
      assert.ok(doc.includes(rejected.image));
      assert.ok(doc.includes(rejected.evidence));
    }
  });
});

describe("findPairingDrift", () => {
  function fixture(files) {
    const root = mkdtempSync(join(tmpdir(), "supported-pairing-"));
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), content);
    }
    return root;
  }

  it("reports tags, bare names, other digests, and rejected digests in any form", () => {
    const rejecting = withRejected(record);
    const rejected = REJECTED_FIXTURE.image;
    const root = fixture({
      "README.md": `docker run ${record.edge.image}\n`,
      "docs/a.md": "docker run ferrumedge/ferrum-edge:latest\ndocker pull ferrumedge/ferrum-edge\n",
      "deploy/compose.yaml": `image: ferrumedge/ferrum-edge@sha256:${"c".repeat(64)}\n`,
      "docs/b.md": `the old digest ${rejected.split("@")[1]}\n`,
      "CHANGELOG.md": `- pinned ${rejected}\n`,
      "docs/release-notes/v0.1.0.md": "ferrumedge/ferrum-edge:v0.9.0\n",
      [UNRELEASED_NOTES]: "ferrumedge/ferrum-edge:v0.9.0\n",
      "node_modules/pkg/README.md": "ferrumedge/ferrum-edge:latest\n",
    });
    try {
      const found = findPairingDrift(rejecting, root)
        .map(({ file, line, found: what }) => `${file}:${line} ${what}`)
        .sort();
      assert.deepEqual(found, [
        `deploy/compose.yaml:1 ferrumedge/ferrum-edge@sha256:${"c".repeat(64)}`,
        "docs/a.md:1 ferrumedge/ferrum-edge:latest",
        "docs/a.md:2 ferrumedge/ferrum-edge",
        `docs/b.md:1 rejected ${rejected.split("@")[1]}`,
        `${UNRELEASED_NOTES}:1 ferrumedge/ferrum-edge:v0.9.0`,
      ].sort());
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("does not mistake the source repository URL for an image", () => {
    const root = fixture({
      "README.md": "See https://github.com/ferrum-edge/ferrum-edge/blob/main/openapi.yaml\n",
    });
    try {
      assert.deepEqual(findPairingDrift(record, root), []);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
