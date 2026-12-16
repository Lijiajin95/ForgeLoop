ARG BASE_IMAGE
FROM ${BASE_IMAGE}

ARG NPM_REGISTRY

COPY --chown=node:node package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY --chown=node:node packages/forgeloop/package.json ./packages/forgeloop/
RUN if [ -n "$NPM_REGISTRY" ]; then pnpm config set --global registry "$NPM_REGISTRY"; fi \
    && pnpm install --frozen-lockfile

COPY --chown=node:node . .
RUN git init -q \
    && git add -A \
    && git commit -qm 'Verification snapshot' \
    && test -f "$FORGELOOP_DSH_CLI" \
    && pnpm --filter forgeloop-dsh run candidate \
    && mkdir -p reports
RUN set -eu; \
    if [ -n "${NPM_REGISTRY:-}" ]; then pnpm config set --global registry "$NPM_REGISTRY"; fi; \
    export DSH_HOME=/tmp/verification-prefetch; \
    tarball=$(ls packages/forgeloop/dist/forgeloop-dsh-*.tgz); \
    dsh --profile verification-web --from-default-profile web --dump-config >/dev/null \
    && dsh plugin --profile verification-web add "$PWD/$tarball" \
    && dsh --profile verification-headless --from-default-profile headless --dump-config >/dev/null \
    && dsh plugin --profile verification-headless add "$PWD/$tarball" \
    && rm -rf "$DSH_HOME"

ENV npm_config_offline=true FORGELOOP_VERIFICATION_CONTAINER=1
ENTRYPOINT ["node", "scripts/ts/docker-verify.ts", "--inside"]
