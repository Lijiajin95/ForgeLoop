ARG BASE_IMAGE
FROM ${BASE_IMAGE}

COPY --chown=node:node package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY --chown=node:node packages/forgeloop/package.json ./packages/forgeloop/
RUN pnpm install --frozen-lockfile --offline

COPY --chown=node:node . .
RUN git init -q \
    && git add -A \
    && test -f "$FORGELOOP_DSH_CLI" \
    && mkdir -p reports

ARG SELF_SOURCE=0
RUN set -eu; \
    if [ "$SELF_SOURCE" = 1 ]; then exit 0; fi; \
    git commit -qm 'Verification snapshot'; \
    pnpm --filter forgeloop-dsh run candidate; \
    export DSH_HOME=/tmp/verification-prefetch; \
    tarball=$(ls packages/forgeloop/dist/forgeloop-dsh-*.tgz); \
    dsh --profile verification-web --from-default-profile web --dump-config >/dev/null \
    && dsh plugin --profile verification-web add "$PWD/$tarball" \
    && dsh --profile verification-headless --from-default-profile headless --dump-config >/dev/null \
    && dsh plugin --profile verification-headless add "$PWD/$tarball" \
    && rm -rf "$DSH_HOME"

ENV npm_config_offline=true FORGELOOP_VERIFICATION_CONTAINER=1
ENTRYPOINT ["node", "scripts/ts/docker-verify.ts", "--inside"]
