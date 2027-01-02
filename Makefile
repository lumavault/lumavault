BUF ?= $(shell command -v buf 2>/dev/null || echo $(shell go env GOPATH)/bin/buf)
PNPM ?= pnpm

# Regenerate stubs whenever any proto or buf config changes. The stamp lives in core/gen/, which
# make clean removes along with the stubs.
PROTO_SRCS := $(shell find proto -name '*.proto')
PROTO_STAMP := core/gen/.proto-stamp

# Protos services/downloader calls: the Gateway's StorageService, the Cinema RPCs, and IamService uploads.
DOWNLOADER_PROTO_PATHS := --path proto/lumavault/v1/storage.proto --path proto/lumavault/cinema/v1 --path proto/lumavault/iam/v1

# pnpm writes this file on every successful install.
JS_DEPS := node_modules/.modules.yaml
JS_MANIFESTS := package.json pnpm-workspace.yaml pnpm-lock.yaml \
	$(wildcard sdk/web/package.json packages/*/package.json apps/*/package.json apps/*/web/package.json tools/*/package.json e2e/package.json)

# Workspace packages import the SDK from its build output, so build it first.
SDK_BUILD := sdk/web/dist/index.js
SDK_SRCS := $(shell find sdk/web/src -name '*.ts' 2>/dev/null)

.PHONY: proto build test lint ci notices check-api-dist run dev seed prod prod-build flows flows-ui clean \
	backup backup-init backup-check restore \
	lint-go lint-js lint-swift test-go test-js test-swift test-shell

proto:
	$(BUF) lint
	$(BUF) generate
	$(BUF) generate --template buf.gen.swift.yaml
	$(BUF) generate --template buf.gen.go.yaml --path proto/lumavault/v1
	$(BUF) generate --template buf.gen.go.downloader.yaml $(DOWNLOADER_PROTO_PATHS)
	@mkdir -p core/gen && touch $(PROTO_STAMP)

$(PROTO_STAMP): $(PROTO_SRCS) buf.yaml buf.gen.yaml buf.gen.swift.yaml buf.gen.go.yaml buf.gen.go.downloader.yaml
	$(BUF) generate
	$(BUF) generate --template buf.gen.swift.yaml
	$(BUF) generate --template buf.gen.go.yaml --path proto/lumavault/v1
	$(BUF) generate --template buf.gen.go.downloader.yaml $(DOWNLOADER_PROTO_PATHS)
	@mkdir -p core/gen && touch $@

$(JS_DEPS): $(JS_MANIFESTS)
	$(PNPM) install --frozen-lockfile
	@touch $@

$(SDK_BUILD): $(PROTO_STAMP) $(JS_DEPS) $(SDK_SRCS) sdk/web/tsconfig.json sdk/web/tsconfig.build.json
	$(PNPM) --filter @lumavault/sdk run build

build: $(PROTO_STAMP) $(SDK_BUILD)
	@mkdir -p bin
	go build -o bin/lumavault ./core/cmd/lumavault
	$(PNPM) -r --if-present run build
	swift build
	swift build --package-path packages/apple
	swift build --package-path apps/cinema/apple/Cinema

lint: lint-go lint-js lint-swift

lint-go: $(PROTO_STAMP)
	$(BUF) lint
	go vet ./core/... ./services/downloader/...

lint-js: $(SDK_BUILD)
	$(PNPM) -r --if-present run typecheck

lint-swift: $(PROTO_STAMP)
	swift build
	swift build --package-path packages/apple
	swift build --package-path apps/cinema/apple/Cinema

test: test-go test-js test-swift test-shell

test-go: $(PROTO_STAMP)
	go test -race ./core/... ./services/downloader/...

test-js: $(SDK_BUILD)
	$(PNPM) -r --if-present run test

test-swift: $(PROTO_STAMP)
	swift test
	swift test --package-path packages/apple
	swift test --package-path apps/cinema/apple/Cinema

# The release and NAS scripts, run against fake docker, gh and curl.
test-shell:
	@set -e; for t in $(wildcard scripts/test/*.test.sh deploy/nas/test/*.test.sh); do echo "$$t"; bash "$$t"; done

# Verifies the compiled API loads every module under plain Node ESM (same loader as the API image).
check-api-dist: $(SDK_BUILD)
	$(PNPM) --filter @lumavault/api run build
	node --conditions=@lumavault/dist --input-type=module -e "import { loadModules } from './apps/api/dist/server/modules.js'; const mods = await loadModules(); if (mods.length === 0) throw new Error('no modules loaded');"

# Runs the local equivalent of CI's test and swift jobs (needs Postgres from docker compose up -d).
ci:
	$(MAKE) proto
	$(MAKE) lint
	$(MAKE) test
	$(MAKE) build
	$(MAKE) check-api-dist

# The Gateway has no default free-space reserve, so local runs hold back a small one unless the
# environment or .env sets another.
DEV_FREE_SPACE_RESERVE := LUMAVAULT_FREE_SPACE_RESERVE="$${LUMAVAULT_FREE_SPACE_RESERVE:-1GB}"

# A bare local Gateway with storage ticket checks off. Use make dev for the full stack with auth.
run: $(PROTO_STAMP)
	$(DEV_FREE_SPACE_RESERVE) go run ./core/cmd/lumavault -insecure-no-auth -addr 127.0.0.1:8080

# The Gateway, the API, and the Portal. Start Postgres and Mailpit first with docker compose up -d.
dev:
	$(DEV_FREE_SPACE_RESERVE) ./scripts/dev.sh

# Load a named seed scenario into the stack make dev runs, for example
# make seed SCENARIO=household-member. Running it again changes nothing. Sign-in links go
# through Mailpit, so start it with docker compose up -d. Without SCENARIO it fails and lists
# the scenarios. Set SEED_ADMIN_EMAIL to sign in as a Super-Admin other than the first one, or
# when the server only accepts a preset admin email for setup.
seed: $(SDK_BUILD)
	@$(PNPM) --dir e2e --silent run seed $(SCENARIO)

# Run the NAS stack from deploy/nas/compose.yaml on this machine, with images built from this
# checkout and tagged local instead of the published ones. Settings live in deploy/nas/.env, and
# the tunnel token must be this machine's own so it never splits visitors with the NAS. See
# docs/CUSTOM_DOMAIN.md.
prod: prod-build
	LUMAVAULT_IMAGE_TAG=local docker compose -f deploy/nas/compose.yaml up -d

# The Dockerfiles copy the generated stubs from the build context, as in CI's publish job.
prod-build: $(PROTO_STAMP)
	docker build -t ghcr.io/lumavault/gateway:local -f deploy/docker/gateway.Dockerfile .
	docker build -t ghcr.io/lumavault/api:local -f deploy/docker/api.Dockerfile .
	docker build -t ghcr.io/lumavault/web:local -f deploy/docker/web.Dockerfile .
	docker build -t ghcr.io/lumavault/downloader:local -f deploy/docker/downloader.Dockerfile services/downloader

# Run the nightly backup now, create the restic repository once, or fill an empty Postgres and an
# empty Gateway data folder from a snapshot (the latest unless SNAPSHOT is set). See docs/BACKUPS.md.
SNAPSHOT ?= latest

backup:
	docker compose run --rm backup backup

backup-init:
	docker compose run --rm backup init

restore:
	docker compose run --rm backup restore $(SNAPSHOT)

# Back up a seeded throwaway Postgres and data folder, restore them, and check nothing changed.
# CI runs this too. It never touches the dev database, data folder, or repository.
backup-check:
	./scripts/backup-check.sh

# Run LumaVault E2E flows locally. Install browser binaries once with:
# pnpm --filter @lumavault/lumaflow exec playwright install chromium
flows: $(PROTO_STAMP) $(SDK_BUILD)
	$(PNPM) --filter @lumavault/e2e run flows

flows-ui: $(PROTO_STAMP) $(SDK_BUILD)
	$(PNPM) --filter @lumavault/e2e run flows:ui

# Rewrite THIRD_PARTY_NOTICES.md from the Go, npm, and Swift dependencies. Run after changing them.
notices:
	node scripts/third-party-notices.mjs

clean:
	rm -rf bin/ core/gen/ services/downloader/gen/ sdk/web/src/gen/ sdk/web/dist/ sdk/swift/Sources/LumaVaultSDK/Gen/
