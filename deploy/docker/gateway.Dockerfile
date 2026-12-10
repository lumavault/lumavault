# syntax=docker/dockerfile:1
# The Storage Gateway on distroless, with no shell. The build context is the repo root, and
# core/gen must exist first: run make proto. Go cross-compiles on the build machine's own
# architecture, so only the final stage runs per architecture.
FROM --platform=$BUILDPLATFORM golang:1.26-alpine AS build
ARG TARGETOS TARGETARCH
ENV GOWORK=off CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH
WORKDIR /src/core
COPY core/go.mod core/go.sum ./
RUN go mod download
COPY core/ ./
RUN test -d gen || { echo "core/gen is missing: run make proto first" >&2; exit 1; }
RUN go build -trimpath -ldflags="-s -w" -o /out/lumavault ./cmd/lumavault
WORKDIR /src/healthcheck
COPY deploy/docker/healthcheck/ ./
RUN go build -trimpath -ldflags="-s -w" -o /out/healthcheck .
# An empty data folder, so a fresh volume starts owned by the image's user.
RUN mkdir /out/data

FROM gcr.io/distroless/static-debian12
COPY --from=build --chown=10001:10001 /out/data /var/lib/lumavault
COPY --from=build /out/lumavault /out/healthcheck /usr/local/bin/
USER 10001:10001
ENV LUMAVAULT_DATA_DIR=/var/lib/lumavault
VOLUME /var/lib/lumavault
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
	CMD ["/usr/local/bin/healthcheck"]
ENTRYPOINT ["/usr/local/bin/lumavault"]
