# syntax=docker/dockerfile:1.7@sha256:a57df69d0ea827fb7266491f2813635de6f17269be881f696fbfdf2d83dda33e

# Keep the build and runtime on the same active LTS Node.js major (24 until
# Node 26 enters LTS). Both multi-platform base indexes are digest-pinned so
# release provenance identifies the base images (until distroless publishes a
# fixed OpenSSL, the runtime also fetches pinned Debian 13 package versions at
# build time); move both majors together.
FROM node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS builder
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY index.html vite.config.ts tsconfig.json tsconfig.server.json vite-env.d.ts ./
COPY public ./public
COPY src ./src
COPY server ./server
COPY shared ./shared
COPY contracts/ferrum-contracts/schemas/service-manifest/v1.schema.json ./contracts/ferrum-contracts/schemas/service-manifest/v1.schema.json

RUN npm run build \
  && npm prune --omit=dev \
  && npm cache clean --force

# Temporarily run on digest-pinned node:24-trixie-slim instead of
# gcr.io/distroless/nodejs24-debian13:nonroot until upstream publishes a digest
# whose libssl3t64 carries 3.5.10-1~deb13u1 (CVE-2026-107494, CVE-2026-124709).
# Node package managers are removed, and the process runs as numeric UID/GID
# 65532 with Node itself at /nodejs/bin/node as the entrypoint. It is not
# distroless: a shell and apt/dpkg remain until returning to distroless.
FROM node:24-trixie-slim@sha256:83079001d4ca6bf276035aa1c7b819b9542fc87a858a4fdc52ccc014bbf92143

# - Upgrade only the fixed Debian 13 packages, pinned by exact version so the
#   build fails loudly on drift.
# - Remove npm, npx, corepack, and yarn: the runtime never installs Node
#   packages, and npm's bundled dependencies carry their own scanner findings.
# - Link /nodejs/bin/node to the image's Node so the entrypoint, HEALTHCHECK,
#   and starter demo-backend probe match distroless images.
# - Create the distroless-equivalent numeric nonroot user (65532:65532) so
#   Kubernetes `runAsNonRoot` can verify it.
RUN apt-get update \
  && apt-get install --no-install-recommends --only-upgrade --yes \
    libssl3t64=3.5.10-1~deb13u1 \
    openssl-provider-legacy=3.5.10-1~deb13u1 \
    libzstd1=1.5.7+dfsg-1+deb13u1 \
    libc6=2.41-12+deb13u6 \
    libc-bin=2.41-12+deb13u6 \
    login.defs=1:4.17.5-0+deb13u1 \
    passwd=1:4.17.5-0+deb13u1 \
  && rm -rf /var/lib/apt/lists/* \
  && rm -rf /usr/local/lib/node_modules /usr/local/include/node /usr/local/share/doc/node \
    /opt/yarn-v* \
  && rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
    /usr/local/bin/yarn /usr/local/bin/yarnpkg /usr/local/bin/docker-entrypoint.sh \
  && for tool in npm npx corepack yarn yarnpkg; do \
    if command -v "$tool" >/dev/null; then echo "$tool is still installed" >&2; exit 1; fi; \
  done \
  && mkdir -p /nodejs/bin \
  && ln -s /usr/local/bin/node /nodejs/bin/node \
  && groupadd --system --gid 65532 nonroot \
  && useradd --system --uid 65532 --gid nonroot --no-log-init \
    --home-dir /home/nonroot --create-home --shell /usr/sbin/nologin nonroot

WORKDIR /app

ARG SOURCE_REVISION=unknown
LABEL org.opencontainers.image.source="https://github.com/ferrum-edge/ferrum-foundry" \
  org.opencontainers.image.revision="$SOURCE_REVISION"

COPY --from=builder --chown=65532:65532 /app/dist ./dist
COPY --from=builder --chown=65532:65532 /app/dist-server ./dist-server
COPY --from=builder --chown=65532:65532 /app/shared ./shared/
COPY --from=builder --chown=65532:65532 /app/contracts/ferrum-contracts/schemas/service-manifest/v1.schema.json ./contracts/ferrum-contracts/schemas/service-manifest/v1.schema.json
COPY --from=builder --chown=65532:65532 /app/node_modules ./node_modules
COPY --from=builder --chown=65532:65532 /app/package.json ./

ENV NODE_ENV=production
ENV PORT=8080

USER 65532:65532

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["/nodejs/bin/node", "-e", "const p=process.env.PORT||8080;fetch('http://127.0.0.1:'+p+'/api/health/live').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"]

ENTRYPOINT ["/nodejs/bin/node"]
CMD ["dist-server/index.js"]
