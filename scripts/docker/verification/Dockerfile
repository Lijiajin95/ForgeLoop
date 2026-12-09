FROM node:26.14.0-bookworm-slim@sha256:c54438ba7af5c051f986abcbd084d07111a0c442343f3c27941806a4dddcb57c

ARG NPM_REGISTRY
ARG APT_MIRROR

RUN if [ -n "$APT_MIRROR" ]; then \
      for f in /etc/apt/sources.list /etc/apt/sources.list.d/debian.sources; do \
        [ -f "$f" ] && sed -i "s|http://deb.debian.org/debian|$APT_MIRROR|g" "$f"; \
      done; \
    fi \
    && apt-get update && apt-get install -y --no-install-recommends git ca-certificates make python3 procps curl \
    && rm -rf /var/lib/apt/lists/* \
    && npm $([ -n "$NPM_REGISTRY" ] && echo "--registry=$NPM_REGISTRY") install --global --no-audit --no-fund @deepseek-ai/dsh@0.2.3-alpha.3 pnpm@11.28.5

WORKDIR /opt/forgeloop
RUN chown node:node /opt/forgeloop
COPY --chown=node:node package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY --chown=node:node packages/forgeloop/package.json ./packages/forgeloop/
USER node
RUN mkdir -p /home/node/.dsh
RUN if [ -n "$NPM_REGISTRY" ]; then pnpm config set --global registry "$NPM_REGISTRY"; fi \
    && pnpm install --frozen-lockfile

COPY --chown=node:node . .
ENV DSH_AGENTS_HOME=/home/node/verification-agents \
    DSH_TELEMETRY_DISABLED=1 \
    FORGELOOP_DSH_CLI=/usr/local/lib/node_modules/@deepseek-ai/dsh/lib/bin.js
RUN git init -q \
    && git config user.name 'ForgeLoop verification' \
    && git config user.email verification@example.invalid \
    && git add -A \
    && git commit -qm 'Verification snapshot' \
    && test -f "$FORGELOOP_DSH_CLI" \
    && pnpm --filter forgeloop-dsh run candidate \
    && mkdir -p reports
RUN set -eu; \
    if [ -n "${NPM_REGISTRY:-}" ]; then pnpm config set --global registry "$NPM_REGISTRY"; fi; \
    pnpm config set --global store-dir /home/node/verification-pnpm-store; \
    export DSH_HOME=/tmp/verification-prefetch; \
    tarball=$(ls packages/forgeloop/dist/forgeloop-dsh-*.tgz); \
    dsh --profile verification-web --from-default-profile web --dump-config >/dev/null \
    && dsh plugin --profile verification-web add "$PWD/$tarball" \
    && dsh --profile verification-headless --from-default-profile headless --dump-config >/dev/null \
    && dsh plugin --profile verification-headless add "$PWD/$tarball" \
    && rm -rf "$DSH_HOME"

ENV npm_config_offline=true FORGELOOP_VERIFICATION_CONTAINER=1
ENTRYPOINT ["node", "scripts/ts/docker-verify.ts", "--inside"]
