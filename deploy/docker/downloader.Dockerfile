# syntax=docker/dockerfile:1
# Builds the downloader with ffmpeg. The build context is services/downloader, and its gen
# folder must exist first: run make proto at the repo root. Go cross-compiles on the build
# machine's own architecture, so only the final stage runs per architecture.
FROM --platform=$BUILDPLATFORM golang:1.26-bookworm AS build
ARG TARGETOS TARGETARCH
WORKDIR /src
ENV GOWORK=off CGO_ENABLED=0
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN test -d gen || { echo "services/downloader/gen is missing: run make proto first" >&2; exit 1; }
RUN GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath -o /out/downloader ./cmd/downloader
RUN GOOS=$TARGETOS GOARCH=$TARGETARCH go build -trimpath -ldflags="-s -w" -o /out/healthcheck ./cmd/healthcheck

FROM debian:bookworm-slim
RUN apt-get update \
	&& apt-get install -y --no-install-recommends ffmpeg ca-certificates \
	&& rm -rf /var/lib/apt/lists/*
RUN useradd --system --create-home --uid 10001 downloader \
	&& mkdir /data && chown downloader /data
COPY --from=build /out/downloader /out/healthcheck /usr/local/bin/
USER downloader
ENV LUMAVAULT_DOWNLOADER_DIR=/data
VOLUME /data
# Unhealthy while the tunnel is down or traffic would leave from the home IP. The start period
# covers the downloader's own two-minute wait for the tunnel.
HEALTHCHECK --interval=30s --timeout=15s --start-period=2m --retries=3 \
	CMD ["/usr/local/bin/healthcheck"]
ENTRYPOINT ["/usr/local/bin/downloader"]
