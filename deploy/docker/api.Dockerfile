# syntax=docker/dockerfile:1
# The API on Node, started by tini so stop signals reach node. It also carries the migrations,
# scripts/backup.sh, a Postgres 16 client and restic, so the migrate and backup services run from
# this image too:
#   node --conditions=@lumavault/dist dist/db/migrate.js
#   backup.sh serve
# The build context is the repo root, and sdk/web/src/gen must exist first: run make proto.
# Everything JavaScript builds on the build machine's own architecture; pnpm deploy then picks
# the target architecture's native packages, so only the final stage runs per architecture.
FROM --platform=$BUILDPLATFORM node:26-alpine3.24 AS build
ARG TARGETARCH
RUN npm install --global pnpm@12.21.0
WORKDIR /src
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY sdk/web/package.json sdk/web/
COPY apps/api/package.json apps/api/
RUN pnpm install --frozen-lockfile --filter @lumavault/api...
COPY sdk/web/ sdk/web/
COPY apps/api/ apps/api/
RUN test -d sdk/web/src/gen || { echo "sdk/web/src/gen is missing: run make proto first" >&2; exit 1; }
RUN pnpm --filter @lumavault/sdk run build && pnpm --filter @lumavault/api run build
# pnpm names CPUs the way Node does, so Docker's amd64 is x64.
RUN case "$TARGETARCH" in amd64) cpu=x64 ;; *) cpu="$TARGETARCH" ;; esac \
	&& pnpm --filter @lumavault/api deploy --prod --os=linux --cpu="$cpu" --libc=musl /out

# Alpine 3.25 and later no longer ship a Postgres 16 client.
FROM node:26-alpine3.24
RUN apk add --no-cache tini postgresql16-client \
	&& addgroup -g 10001 lumavault \
	&& adduser -D -H -u 10001 -G lumavault lumavault
WORKDIR /app
COPY --from=build /out/package.json ./
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /out/dist ./dist
COPY --from=build /out/migrations ./migrations
COPY --from=restic/restic:0.18.1 /usr/bin/restic /usr/local/bin/restic
COPY scripts/backup.sh /usr/local/bin/backup.sh
USER 10001:10001
EXPOSE 4000
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "--conditions=@lumavault/dist", "dist/index.js"]
