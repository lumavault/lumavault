# syntax=docker/dockerfile:1
# Builds the downloader with a pinned ffmpeg, and with mkvextract and subtile-ocr to read DVD and Blu-ray picture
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

FROM rust:1-trixie AS ocr
ARG SUBTILE_OCR_VERSION=0.2.6
RUN apt-get update \
	&& apt-get install -y --no-install-recommends libtesseract-dev libleptonica-dev clang \
	&& rm -rf /var/lib/apt/lists/*
RUN cargo install subtile-ocr --locked --version "$SUBTILE_OCR_VERSION" --root /out

# ffmpeg 8.0 or newer keeps the Dolby Atmos marker when it copies E-AC-3 into MP4, and Debian
# ships older. This is a static FFmpeg-Builds release, pinned by URL and SHA-256. It is a
# month-end build, which the project keeps for two years; its daily builds go after 14 days.
FROM debian:bookworm-slim AS ffmpeg
ARG TARGETARCH
ARG FFMPEG_RELEASE=autobuild-2026-11-30-12-45
ARG FFMPEG_BUILD=ffmpeg-n9.1-7-gb19b76de55
ARG FFMPEG_SHA256_AMD64=1baa4ab43583a6c9882e7c7e61ed3bf16f8f09254c9a4265d616c30fe1fdf173
ARG FFMPEG_SHA256_ARM64=4d1269102e02fc809d6564c8c914b955e8210c7cda4a0ae6abaa8601a6388c0f
RUN apt-get update \
	&& apt-get install -y --no-install-recommends ca-certificates curl xz-utils \
	&& rm -rf /var/lib/apt/lists/*
RUN case "$TARGETARCH" in \
		amd64) target=linux64 sum=$FFMPEG_SHA256_AMD64 ;; \
		arm64) target=linuxarm64 sum=$FFMPEG_SHA256_ARM64 ;; \
		*) echo "no ffmpeg build for $TARGETARCH" >&2; exit 1 ;; \
	esac \
	&& name="$FFMPEG_BUILD-$target-gpl-9.1" \
	&& curl -fsSL -o /tmp/ffmpeg.tar.xz "https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/$FFMPEG_RELEASE/$name.tar.xz" \
	&& echo "$sum  /tmp/ffmpeg.tar.xz" | sha256sum -c - \
	&& mkdir /out \
	&& tar -xJf /tmp/ffmpeg.tar.xz -C /out --strip-components=2 "$name/bin/ffmpeg" "$name/bin/ffprobe"

# Must match the ocr stage's Debian release, whose Tesseract subtile-ocr links. The pinned ffmpeg
# needs libva 2.21 or newer to use an Intel GPU, which rules out bookworm. Intel's video driver is
# in non-free, and its packages exist only for amd64; without them the copies use the CPU.
FROM debian:trixie-slim
ARG TARGETARCH
RUN sed -i 's/^Components: main$/Components: main non-free/' /etc/apt/sources.list.d/debian.sources \
	&& case "$TARGETARCH" in \
		amd64) gpu="intel-media-va-driver-non-free libmfx-gen1.2 libvpl2 mesa-vulkan-drivers" ;; \
		*) gpu= ;; \
	esac \
	&& apt-get update \
	&& apt-get install -y --no-install-recommends ca-certificates mkvtoolnix libtesseract5 tesseract-ocr-eng $gpu \
	&& rm -rf /var/lib/apt/lists/*
RUN useradd --system --create-home --uid 10001 downloader \
	&& mkdir /data && chown downloader /data
COPY --from=build /out/downloader /out/healthcheck /usr/local/bin/
COPY --from=ocr /out/bin/subtile-ocr /usr/local/bin/
COPY --from=ffmpeg /out/ffmpeg /out/ffprobe /usr/local/bin/
USER downloader
ENV LUMAVAULT_DOWNLOADER_DIR=/data
# subtile-ocr already runs one Tesseract per core, so Tesseract's own OpenMP threads would only
# oversubscribe the CPU.
ENV OMP_THREAD_LIMIT=1
# Where the pinned ffmpeg finds Intel's video driver, and the only Vulkan driver it may use. Mesa
# also ships one that runs on the CPU, which would make a missing GPU look like a working one.
ENV LIBVA_DRIVER_NAME=iHD \
	LIBVA_DRIVERS_PATH=/usr/lib/x86_64-linux-gnu/dri \
	VK_DRIVER_FILES=/usr/share/vulkan/icd.d/intel_icd.json
VOLUME /data
# Unhealthy while the tunnel is down or traffic would leave from the home IP. The start period
# covers the downloader's own two-minute wait for the tunnel.
HEALTHCHECK --interval=30s --timeout=15s --start-period=2m --retries=3 \
	CMD ["/usr/local/bin/healthcheck"]
ENTRYPOINT ["/usr/local/bin/downloader"]
