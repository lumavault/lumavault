# syntax=docker/dockerfile:1
# Builds the downloader with ffmpeg, and with mkvextract and subtile-ocr to read DVD and Blu-ray picture
# subtitles as text. The build context is services/downloader, and its gen folder must exist
# first: run make proto at the repo root. Go cross-compiles on the build machine's own
# architecture; subtile-ocr links Tesseract, so it builds per architecture like the final stage.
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

FROM rust:1-bookworm AS ocr
ARG SUBTILE_OCR_VERSION=0.2.6
RUN apt-get update \
	&& apt-get install -y --no-install-recommends libtesseract-dev libleptonica-dev clang \
	&& rm -rf /var/lib/apt/lists/*
RUN cargo install subtile-ocr --locked --version "$SUBTILE_OCR_VERSION" --root /out

FROM debian:bookworm-slim
RUN apt-get update \
	&& apt-get install -y --no-install-recommends ffmpeg ca-certificates mkvtoolnix libtesseract5 tesseract-ocr-eng \
	&& rm -rf /var/lib/apt/lists/*
RUN useradd --system --create-home --uid 10001 downloader \
	&& mkdir /data && chown downloader /data
COPY --from=build /out/downloader /out/healthcheck /usr/local/bin/
COPY --from=ocr /out/bin/subtile-ocr /usr/local/bin/
USER downloader
ENV LUMAVAULT_DOWNLOADER_DIR=/data
# subtile-ocr already runs one Tesseract per core, so Tesseract's own OpenMP threads would only
# oversubscribe the CPU.
ENV OMP_THREAD_LIMIT=1
VOLUME /data
# Unhealthy while the tunnel is down or traffic would leave from the home IP. The start period
# covers the downloader's own two-minute wait for the tunnel.
HEALTHCHECK --interval=30s --timeout=15s --start-period=2m --retries=3 \
	CMD ["/usr/local/bin/healthcheck"]
ENTRYPOINT ["/usr/local/bin/downloader"]
