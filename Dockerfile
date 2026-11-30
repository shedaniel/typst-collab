# syntax=docker/dockerfile:1.7
#
# typst-collab image: Bun server + built SPA + typst CLI + tinymist LSP.
# Multi-arch (linux/amd64, linux/arm64). Build: `docker compose build` (or `docker build .`).
#
# Typst toolchain versions come from scripts/versions.env (single source of truth) and can be
# overridden with --build-arg TYPST_VERSION=... / TINYMIST_VERSION=... (compose passes them
# through from .env). Keep them matched to the Typst version embedded in @myriaddreamin/typst.ts.

# Keep the Bun minor in sync with the one that produced bun.lock (`bun --version`).
ARG BUN_TAG=1.3

# ---------------------------------------------------------------------------
# Stage 1: download typst + tinymist (static musl builds, any glibc/musl distro)
# ---------------------------------------------------------------------------
FROM debian:trixie-slim AS tools
ARG TARGETARCH
ARG TYPST_VERSION
ARG TINYMIST_VERSION
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl xz-utils \
 && rm -rf /var/lib/apt/lists/*
COPY scripts/versions.env /tmp/versions.env
RUN set -eu; \
    . /tmp/versions.env; \
    case "${TARGETARCH:-$(dpkg --print-architecture)}" in \
      amd64) triple=x86_64-unknown-linux-musl ;; \
      arm64) triple=aarch64-unknown-linux-musl ;; \
      *) echo "unsupported architecture: ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    mkdir -p /out /tmp/dl && cd /tmp/dl; \
    echo "typst ${TYPST_VERSION} / tinymist ${TINYMIST_VERSION} for ${triple}"; \
    curl -fsSL --retry 5 -o typst.tar.xz \
      "https://github.com/typst/typst/releases/download/v${TYPST_VERSION}/typst-${triple}.tar.xz"; \
    tar -xJf typst.tar.xz --strip-components=1 "typst-${triple}/typst"; \
    install -m 0755 typst /out/typst; \
    curl -fsSL --retry 5 -o tinymist.tar.gz \
      "https://github.com/Myriad-Dreamin/tinymist/releases/download/v${TINYMIST_VERSION}/tinymist-${triple}.tar.gz"; \
    curl -fsSL --retry 5 -o tinymist.tar.gz.sha256 \
      "https://github.com/Myriad-Dreamin/tinymist/releases/download/v${TINYMIST_VERSION}/tinymist-${triple}.tar.gz.sha256"; \
    echo "$(cut -d' ' -f1 tinymist.tar.gz.sha256)  tinymist.tar.gz" | sha256sum -c -; \
    tar -xzf tinymist.tar.gz --strip-components=1 "tinymist-${triple}/tinymist"; \
    install -m 0755 tinymist /out/tinymist; \
    /out/typst --version; /out/tinymist --version | head -1

# ---------------------------------------------------------------------------
# Stage 1b: font pack (open-licence fonts; see FONTS-LICENSES.md). FONT_PACK=basic|full.
#   scripts/fetch-fonts.sh builds this stage for local development (`--target fonts-export`).
# ---------------------------------------------------------------------------
FROM debian:trixie-slim AS fonts
ARG FONT_PACK=basic
COPY scripts/font-pack.sh scripts/fonts.sha256 /build/scripts/
COPY FONTS-LICENSES.md /build/
RUN bash /build/scripts/font-pack.sh /out/typst-collab "${FONT_PACK}"

FROM scratch AS fonts-export
COPY --from=fonts /out/typst-collab/ /

# ---------------------------------------------------------------------------
# Stage 2: workspace manifests only -> cache-friendly dependency layers
# ---------------------------------------------------------------------------
FROM oven/bun:${BUN_TAG} AS manifests
WORKDIR /app
COPY package.json bun.lock ./
COPY packages/shared/package.json packages/shared/package.json
COPY apps/server/package.json apps/server/package.json
COPY apps/web/package.json apps/web/package.json

# ---------------------------------------------------------------------------
# Stage 3: build the SPA (needs dev dependencies: vite, ...)
# ---------------------------------------------------------------------------
FROM manifests AS web-build
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/web apps/web
COPY scripts/precompress-dist.ts scripts/precompress-dist.ts
RUN bun run build \
 && bun scripts/precompress-dist.ts apps/web/dist

# ---------------------------------------------------------------------------
# Stage 4: production dependencies of the server (+ shared) only
# ---------------------------------------------------------------------------
FROM manifests AS server-deps
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile --production --filter @typst-collab/server

# ---------------------------------------------------------------------------
# Stage 5: runtime
# ---------------------------------------------------------------------------
FROM oven/bun:${BUN_TAG}-slim AS runtime

# Optional extra system fonts for server-side PDF export / tinymist, e.g.
#   --build-arg EXTRA_FONT_PACKAGES="fonts-noto-cjk fonts-noto-color-emoji"
# (on top of the font pack, see FONT_PACK; typst also embeds Libertinus Serif, New Computer Modern and DejaVu Sans Mono.)
ARG EXTRA_FONT_PACKAGES=""
RUN apt-get update \
 && apt-get install -y --no-install-recommends tini ca-certificates ${EXTRA_FONT_PACKAGES} \
 && rm -rf /var/lib/apt/lists/*

COPY --from=tools /out/typst /out/tinymist /usr/local/bin/
# Font pack (own layer: only rebuilt when the pack changes, not on code changes).
COPY --from=fonts /out/typst-collab /usr/share/fonts/typst-collab

ENV NODE_ENV=production \
    PORT=3000 \
    DATA_DIR=/data \
    PACKAGE_CACHE_DIR=/data/packages \
    WEB_DIST_DIR=/app/apps/web/dist \
    TYPST_BIN=/usr/local/bin/typst \
    TINYMIST_BIN=/usr/local/bin/tinymist \
    FONT_DIR=/usr/share/fonts/typst-collab \
    XDG_CACHE_HOME=/data/cache \
    XDG_DATA_HOME=/data/share

WORKDIR /app
# Dependencies first (rarely change), then sources, then the built SPA.
COPY --from=server-deps --chown=bun:bun /app/node_modules ./node_modules
COPY --from=server-deps --chown=bun:bun /app/apps ./apps
COPY --from=server-deps --chown=bun:bun /app/packages ./packages
COPY --chown=bun:bun package.json bun.lock tsconfig.base.json ./
COPY --chown=bun:bun packages/shared packages/shared
COPY --chown=bun:bun apps/server apps/server
COPY --from=web-build --chown=bun:bun /app/apps/web/dist apps/web/dist

RUN mkdir -p /data && chown bun:bun /data \
 && printf '#!/bin/sh\nexec bun /app/apps/server/src/cli/admin.ts "$@"\n' > /usr/local/bin/typst-collab-admin && chmod 0755 /usr/local/bin/typst-collab-admin
VOLUME ["/data"]
USER bun
EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=5 \
  CMD ["bun", "-e", "fetch(`http://127.0.0.1:${process.env.PORT||3000}/api/health`).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["bun", "apps/server/src/index.ts"]
