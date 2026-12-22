# LumaVault Agent & Multi-Worktree Development Guide

Always read [`docs/BLUEPRINT.md`](docs/BLUEPRINT.md) for the full architecture and system design.

## 1. Worktrees, Ownership & Linear Docs

Each agent conversation works in its own git worktree, mapped to one Linear issue in the Lumavault (`LUM`) team.

**Linear is the single source of truth for scoping and design docs.** Draft and revise them directly in Linear (`save_document`) under the target project. Do not keep local copies. Only long-lived architecture that the user approves gets copied into `docs/` (for example `docs/BLUEPRINT.md`).

**Doc workflow** (scoping docs, design docs, CUJ specs):

1. Draft the doc in Linear. A scoping doc lists the proposed issues with title, goal, owned paths, dependencies, and acceptance criteria.
2. Run review subagents on it (for example `/ponytail-audit`). Post one `[AGENT]` comment per finding on the doc, quoting the line it refers to and the proposed change.
3. The user reviews the draft and the findings in one pass, leaving inline comments.
4. Address the comments: `list_comments`, reply in-thread to every thread whose latest comment does not start with `[AGENT]`, and update the doc. Repeat until the user approves.
5. For scoping docs, create the issues (`save_issue`) only after approval. Never create issues before that, except unscoped backlog stubs (below).

**Labels and priorities:** classify backlog work with one label from the `Type` group and a priority (`Urgent` for active blockers, `High` for missing table-stakes or security/leak gaps, `Medium` for near-term roadmap work, `Low` for nice-to-haves).

- `Feature`: new user-facing or admin capability.
- `Improvement`: UX polish, performance, or SDK parity on an existing feature.
- `Cleanup`: code refactoring, tech debt, or removing hardcoded plumbing.
- `Hardening`: security, abuse or leak prevention, observability, or CI/test contract safety.
- `Bug`: broken behavior or regression.

**Unscoped backlog stubs:** record any future work that is not ready for scoping in Linear so it is not forgotten, never in `docs/`, TODO comments, or chat.

- Create it in the matching project's Backlog with its `Type` label, the `needs-scoping` label, and a priority. Check `list_issues` first to avoid duplicates. Do not use the retired `idea` label.
- A title and one or two sentences are enough. Skip the issue template.
- When a milestone finishes, review that project's `needs-scoping` issues with the user: promote, reprioritize, keep, or cancel each one.
- To promote a stub, write a scoping doc for it. After approval, turn it into a scoped issue (drop `needs-scoping`, keep its `Type` label, fill in the template) or close it as a duplicate of the new issues.

**Comment prefix:** every comment or reply an agent posts in Linear starts with `[AGENT] `. User comments have no prefix.

**Stay inside your issue's owned paths** (table below) unless the issue explicitly covers cross-package work.

**Contracts are the boundary:** `proto/lumavault/v1/`, `core/internal/metadata/store.go` (`MetadataStore`), and `core/internal/chunkstore/store.go` (`ChunkStore`) are shared contracts. Do not break their signatures without updating all callers and running `make proto`. Generated stubs (`core/gen/go/`, `sdk/web/src/gen/`, `sdk/swift/Sources/LumaVaultSDK/Gen/`) are gitignored.

| Execution Order & Project                                    | Linear ID | Owned Paths                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| :----------------------------------------------------------- | :-------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **`1. Core Backend, Contracts & Basic Data Layer`**          | `P-LUM-1` | `proto/lumavault/v1/storage.proto`, `buf.*`, `Makefile`, `docker-compose.yml`, `.gitignore`, `go.work`, `core/go.*`, `Package.swift`, `sdk/web/package.json`, `sdk/web/tsconfig.json`, `sdk/web/tsconfig.build.json`, `core/internal/constants/`, `core/internal/validate/`, `core/internal/metadata/`, `core/internal/chunkstore/`, `core/internal/ticket/`, `core/internal/gateway/`, `core/cmd/lumavault/`                                                       |
| **`2. Client SDKs (Web/TypeScript & Swift)`**                | `P-LUM-2` | `sdk/web/`, `sdk/swift/`, `sdk/testdata/`, `Package.swift`, `Makefile` (SDK test targets)                                                                                                                                                                                                                                                                                                                                                                           |
| **`3. App Platform, Auth & Multi-Tenant RBAC`**              | `P-LUM-7` | `pnpm-workspace.yaml`, `proto/lumavault/iam/v1/iam.proto`, `packages/ui/`, `packages/apple/`, `apps/portal/`, `apps/api/` _(excluding per-app paths owned by `P-LUM-3`, `P-LUM-4`, `P-LUM-5`, and `P-LUM-9` below, plus their mirrored tests in `apps/api/test/`)_                                                                                                                                                                                                                                |
| **`4. LumaVault Photos`**                                    | `P-LUM-3` | `proto/lumavault/photos/v1/photos.proto`, `apps/api/src/db/schemas/photos.ts`, `apps/api/migrations/photos/`, `apps/api/src/routers/photos.ts`, `apps/api/src/workers/photos*.ts`, their mirrored tests in `apps/api/test/`, `apps/photos/`                                                                                                                                                                                                                                                        |
| **`5. LumaVault Cinema`**                                    | `P-LUM-4` | `proto/lumavault/cinema/v1/cinema.proto`, `apps/api/src/db/schemas/cinema.ts`, `apps/api/migrations/cinema/`, `apps/api/src/routers/cinema/`, `apps/api/src/data/cinema/`, `apps/api/src/workers/cinema-art/`, `apps/api/src/workers/cinema-matcher/`, `apps/api/src/lib/tmdb/`, their mirrored tests in `apps/api/test/`, `apps/cinema/`, `apps/portal/src/routes/_portal/admin/cinema.tsx`, `apps/portal/src/components/admin/cinema/`, `apps/portal/test/routes/admin-cinema.test.tsx`, the Cinema entry in `apps/portal/src/layout/app-sidebar.tsx` _(excluding paths owned by `P-LUM-9` and `P-LUM-11` below)_ |
| **`6. LumaVault Arcade`**                                    | `P-LUM-5` | `proto/lumavault/arcade/v1/arcade.proto`, `apps/api/src/db/schemas/arcade.ts`, `apps/api/migrations/arcade/`, `apps/api/src/routers/arcade.ts`, their mirrored tests in `apps/api/test/`, `apps/arcade/`                                                                                                                                                                                                                                                                                           |
| **`7. Distributed Systems Upgrades (Paxos & Chunkservers)`** | `P-LUM-6` | `proto/lumavault/v1/paxos.proto`, `proto/lumavault/v1/chunk.proto`, `core/internal/consensus/`, `core/internal/chunkserver/`                                                                                                                                                                                                                                                                                                                                        |
| **`8. Forkable E2E Flow Harness`**                           | `P-LUM-8` | `tools/lumaflow/`, `e2e/`                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| **`9. LumaVault Cinema Sources`**                            | `P-LUM-9` | `proto/lumavault/cinema/v1/sources.proto`, `apps/api/src/db/schemas/cinema/` _(excluding `discovery.ts`)_ including `title-availability.ts` and `title-audio.ts`, the Cinema Sources migrations in `apps/api/migrations/cinema/`, `apps/api/src/routers/cinema-sources/`, `apps/api/src/data/cinema/source/`, `apps/api/src/data/cinema/request/`, `apps/api/src/data/cinema/download-job/`, `apps/api/src/data/cinema/download-job-event/`, `apps/api/src/data/cinema/eviction/`, `apps/api/src/data/cinema/playback-event/`, `apps/api/src/data/cinema/release-history/`, `apps/api/src/data/cinema/title-availability/`, `apps/api/src/data/cinema/title-audio/`, `apps/api/src/services/cinema-library/`, `apps/api/src/services/cinema-sources/`, `apps/api/src/workers/cinema-sources-*/`, `apps/api/src/lib/addons/`, their mirrored tests in `apps/api/test/`, `apps/cinema/web/src/components/sources/`, the Discover and Requests routes, their mirrored tests in `apps/cinema/web/test/`, `apps/portal/src/components/admin/cinema/sources/`, its mirrored tests in `apps/portal/test/` |
| **`10. LumaVault Downloader`**                               | `P-LUM-9` | `services/downloader/` (Go module in `go.work`, outside the pure Storage Core), `buf.gen.go.downloader.yaml` |
| **`11. LumaVault Cinema Discovery`**                         | `P-LUM-11` | `apps/api/src/db/schemas/cinema/discovery.ts`, the Cinema Discovery migration and the My List migrations in `apps/api/migrations/cinema/`, `apps/api/src/workers/cinema-details/`, `apps/api/src/data/cinema/genre/`, `person/`, `credit/`, `trailer/`, `similar-title/` and `my-list/`, `apps/api/src/data/cinema/watch-progress/get-home-seeds.ts`, `apps/api/src/services/cinema-titles/`, the Home, title list, title page, My List and search routers and converters in `apps/api/src/routers/cinema/` together with its `matching.ts`, `constants.ts` and the shared library-ID helper file, their mirrored tests in `apps/api/test/` (including TMDB fakes in `apps/api/test/support/`), the Home, Browse, Search, title page and My List routes, the `/title/` routes (title page and Play now) and the Discover routes in `apps/cinema/web/src/routes/_cinema/`, and the `home`, `browse`, `my-list`, `title`, `movie` and `series` components in `apps/cinema/web/`, their mirrored tests and fixtures in `apps/cinema/web/test/`. While the project runs it may also edit these Cinema (`P-LUM-4`) paths: `proto/lumavault/cinema/v1/cinema.proto`, `apps/api/src/db/schemas/cinema.ts`, `apps/api/src/data/cinema/movie/`, `apps/api/src/data/cinema/series/`, `apps/api/src/lib/tmdb/`, `apps/api/src/workers/cinema-art/`, `apps/cinema/web/src/lib/`, `src/layout/top-bar-search.tsx` and all of `src/layout/top-bar.tsx`, the Home and Browse views, view models and tests, the client protocol `CinemaCore/Shared/CinemaServiceClient.swift` and every test fake that implements it in `apps/cinema/apple/`, and in the Portal `apps/portal/src/routes/_portal/admin/cinema.tsx`, `apps/portal/src/components/admin/cinema/match-target.ts` and `library-series-list.tsx` with their tests. If its design doc decides being on My List lowers eviction priority, milestone 3 may edit the eviction ranking in `apps/api/src/workers/cinema-sources-eviction/`, the eviction input query in `apps/api/src/data/cinema/eviction/`, the eviction factor enum in `proto/lumavault/cinema/v1/sources.proto`, its mirror in `apps/api/src/db/schemas/cinema/storage.ts`, and the Portal eviction list. Milestone 3 may also edit the eviction factor converter in `apps/api/src/routers/cinema-sources/convert.ts`. Milestone 5 may add a batch availability check to `proto/lumavault/cinema/v1/sources.proto`. Milestone 5 may edit the Cinema Sources (`P-LUM-9`) paths it needs. Milestones 2 and 6 may edit these Cinema Sources (`P-LUM-9`) paths: `apps/api/src/routers/cinema-sources/request-plan.ts`, `apps/api/src/data/cinema/download-job/`, `apps/api/src/services/cinema-sources/`, and in `apps/cinema/web/src/components/sources/` the files `discover.ts`, `discover-card.tsx`, `discover-results.tsx`, `discover-title.tsx`, `movie-request.tsx`, `episode-request.tsx`, `request-control.tsx`, `catalog-seasons.tsx`, `use-request-status.ts`, `use-requestable.ts`, `requests-page.tsx`, `relay-preparing.tsx` and `constants.ts`, and `relay-watch.tsx` (shared with `P-LUM-12`), with their mirrored tests in `apps/cinema/web/test/`. |
| **`12. LumaVault Cinema Streaming & Offline`** | `P-LUM-12` | `apps/api/src/data/cinema/video-variant/` and `object-layout/`, their tables in `apps/api/src/db/schemas/cinema.ts`, the project's migrations in `apps/api/migrations/cinema/`, their mirrored tests. While the project runs it may also edit these paths. From Cinema (`P-LUM-4`): `proto/lumavault/cinema/v1/cinema.proto`, `apps/api/src/db/schemas/cinema.ts`, `apps/api/src/data/cinema/media-file/`, `audio/`, `subtitle/` and `series/`, `apps/api/src/routers/cinema/` (playback, HLS, library, matching, subtitles and their converters), `apps/cinema/ingest/`, `apps/cinema/web/src/components/player/`, `apps/cinema/apple/Cinema/Sources/CinemaApp/Player/` and `CinemaCore/Player/`, the new `CinemaCore/Downloads/` and `CinemaApp/Downloads/`, `CinemaApp/Shell/`, `CinemaCore/Shared/CinemaNavigation.swift`, the client protocol `CinemaCore/Shared/CinemaServiceClient.swift` and every test fake that implements it, the Apple movie and series detail views and their view models in `CinemaCore/Details/`, `apps/cinema/apple/App/`, the new `apps/api/src/routers/cinema/download.ts` and `progress.ts`, `apps/api/src/data/cinema/watch-progress/`, the Portal upload flow, `library-files-card.tsx` and a new storage breakdown sheet beside it in `apps/portal/src/components/admin/cinema/` and `apps/portal/src/routes/_portal/admin/cinema.tsx`. From Cinema Sources (`P-LUM-9`): `proto/lumavault/cinema/v1/sources.proto`, `services/downloader/`, `deploy/docker/downloader.Dockerfile`, `apps/api/src/routers/cinema-sources/`, `apps/api/src/db/schemas/cinema/storage.ts`, `apps/api/src/data/cinema/eviction/`, `pending-release/`, `download-job/`, `download-job-event/` and `playback-event/`, `apps/api/src/services/cinema-library/` and `cinema-sources/`, `apps/api/src/workers/cinema-sources-eviction/` and `cinema-sources-upgrade/`, a new re-download sweep and a new copy backfill sweep under `apps/api/src/workers/`, `apps/api/src/db/schemas/cinema/requests.ts` and `release-history.ts`, `apps/api/src/data/cinema/release-history/`, `apps/cinema/web/src/components/sources/relay-watch.tsx` and its test, the Portal downloader queue, storage card and new copies card in `apps/portal/src/components/admin/cinema/sources/`, the downloader's limits in `docker-compose.downloader.yml`, its service in `deploy/nas/compose.yaml` and its lines in `.env.example`. From Cinema Discovery (`P-LUM-11`): the Download actions in `apps/cinema/web/src/components/title/` and `series/`. From the App Platform (`P-LUM-7`): `apps/api/src/auth/constants.ts`, `packages/apple/Sources/LumaVaultApple/LumaVaultSession.swift` and its tests in `packages/apple/Tests/LumaVaultAppleTests/`, `apps/api/src/services/quotas/`, and the upload dialog mount in `apps/portal/src/routes/_portal.tsx`. |

## 2. Core Architectural Invariants

1. **Pure Storage Core vs. Multi-Tenant Hono + PostgreSQL Application Layer:**
   - **LumaVault Storage Core (`core/internal/gateway/`, `core/internal/metadata/`, `core/internal/chunkstore/`, `core/internal/consensus/`, `core/internal/chunkserver/`):** Stores **only** content-addressed object manifests (`ObjectMetadata`) and immutable `SHA-256` chunks. The Gateway (`:8080`) talks **only** to `MetadataStore` and `ChunkStore` and verifies requests statelessly via HMAC/Ed25519 **Signed Storage Tickets**—never querying PostgreSQL or holding domain logic.
   - **Headless Multi-Tenant App API & PostgreSQL Layer (`apps/api` `:4000` + `docker-compose.yml` `:5432`):** All authentication (`better-auth` SSO + Bearer), Server Super-Admin household allowances/quotas, cross-household RBAC grants (`iam`), external metadata (`TMDB`, `IGDB`), background media/retention workers, and mutable domain state (`photos`, `cinema`, `arcade` Drizzle schemas) live in PostgreSQL behind the headless **Node.js + Hono** Connect-RPC server (`apps/api`), referencing `lumavault_object_id`.
   - **Pure Client Frontends (`apps/portal`, `apps/{photos,cinema,arcade}/web` Vite SPAs + `apple/` SwiftUI):** Web apps are pure client-side Vite + React 19 + TanStack Router/Query SPAs (zero SSR servers in prod), sharing headless hooks/primitives from `@lumavault/ui` while maintaining independent visual design systems.
2. **Content-Addressed Chunks (`4MB–64MB` over Raw HTTP) & Household Isolation:** Raw media bytes never enter `MetadataStore`, PostgreSQL, `apps/api` client proxy paths, the Paxos log, or Protobuf messages. Multi-tenant uploads commit with `skip_dedup = true` at the Storage Core (so each household owns an isolated `ObjectMetadata` manifest while `ChunkStore` still deduplicates 100% of identical `SHA-256` chunks on disk via `chunkRefs`).
3. **Dual Client Support (Web + Swift via Connect-RPC + Raw HTTP Data Plane):** `connectrpc/go` on `:8080` (`StorageService`) and `@connectrpc/connect` on `:4000` (`IamService`, `PhotosService`, `CinemaService`, `ArcadeService`) serve both `@lumavault/sdk` (`sdk/web`) and `LumaVaultSDK` (`sdk/swift`) from a single `buf generate` pipeline.
4. **No Media in Git:** Never commit copyrighted media, ROMs, BIOS files, or `.env` secrets to the repository.
5. **Uniform App UIs:** App UIs look the same for every role. Elevated actions (such as managing the shared Cinema library) live in the Portal's Super-Admin area, never in the media apps.

## 3. Code Conventions (All Languages)

1. **No Markdown syntax in code comments, ever.** No backticks, `**bold**`, `_italics_`, `#` headings, `[links](...)`, or bullet lists inside `//`, `/** */`, `///`, or `#` comments (Go, TypeScript, Swift, Protobuf, shell). Write identifiers and paths as plain text: `Uploads via PUT /v1/chunks/{sha256} and returns the stored size.` not ``Uploads via `PUT /v1/chunks/{sha256}`...``. Markdown belongs only in `.md` files.
2. **Keep files focused, without over-splitting.** Prefer a few cohesive files over many tiny ones. Split a file when it mixes unrelated concerns or grows past roughly 300 lines of non-test code.
   - Public contracts and types live apart from implementations when a package has more than one implementation (mirror `core/internal/chunkstore/store.go` vs `local.go`, `core/internal/metadata/store.go` vs `engine.go` vs `local.go`).
   - Constants live in a constants file or package, never inline in core logic.
   - Validation, URL building, HTTP/body helpers, and other utilities get their own module once they are shared or large. A small helper with one caller can stay beside it.
   - One canonical implementation per helper (one hash validator, one object ID validator, one fetch resolver). Do not duplicate helpers across files with drifting rules.
   - One public entrypoint per package (`index.ts`, the Go package itself). Internal modules do not re-export each other's symbols.
   - In `apps/api`, `server/` holds the Hono and Connect setup (app, request context, module loading), `lib/` holds clients for outside services and small shared helpers (Storage Gateway client, secret hashing), and `services/` holds business logic such as quotas.
   - Put shared platform helpers in their home modules rather than inline in feature files: Postgres error codes and constraint checks in `apps/api/src/db/errors.ts`, shared SQL fragments in `apps/api/src/data/sql.ts`, input validation in `apps/api/src/lib/validation.ts`, and constants in the matching `constants.ts` file.
   - Use Zod in `apps/api/src/lib/validation.ts` for RPC input validation (UUIDs, emails, bounded Postgres bigints, and request shapes) instead of hand-rolled conditional bounds checks in routers.
   - Put wire conversions, request parsing, and shared service errors for each Connect service in `apps/api/src/routers/<app>/convert.ts` (mirroring `routers/iam/convert.ts`), not private inside individual RPC files.
   - TypeScript tests live in a `test/` folder beside `src/` that mirrors its layout (`src/auth/gate.ts` is tested by `test/auth/gate.test.ts`), with shared helpers in `test/support/`. Tests import source through `#/` and helpers through `#test/`. Go tests stay beside their package, and Swift tests stay in `sdk/swift/Tests/`.
   - In `apps/api`, import across folders with the `#/` alias (for example `#/auth/role-checks.js`), never `../`. Keep `./` for files in the same folder. The `.js` ending is required: Node runs the compiled files, so the specifier names the output file. Compiled output must run through `pnpm start`, which passes `--conditions=@lumavault/dist` so the alias points at `dist/`.
3. **Database queries live in `apps/api/src/data/`.** Routers, guards, and workers never write Drizzle queries inline.
   - Layout: `data/<schema>/<table>/<verb>-<thing>.ts`, where schema is one of `auth`, `iam`, `photos`, `cinema`, `arcade`. A file holds the related functions for one operation on that table, for example `getHouseholdByUserId` and `getHouseholdById` in `data/iam/household/get-household.ts`. Verbs are `create`, `get`, `update`, `delete`.
   - Types shared by a table's functions live in a `types.ts` in the same folder.
   - Every function, not every file, takes `db: DbOrTx` as its first parameter, with no default. Callers pass the pool, or the `tx` inside `db.transaction(async (tx) => ...)`, so several queries can commit together.
   - Keep Drizzle queries simple, flat, and idiomatic. Factor out a varying table or column rather than duplicating a query across branches, and prefer plain Drizzle reads and writes inside a transaction over raw SQL expressions (such as `CASE WHEN` business logic inside `onConflictDoUpdate`).
   - For joined queries, always prefer Drizzle nested table selection (for example `.select({ organization, household: iamHouseholds })` or nested partial column maps) over flat column maps and manual null-narrowing helpers. Drizzle namespaces columns and types left-joined tables as `Row | null` automatically.
4. **Keep web route pages minimal and compose reusable components.** Route files under `src/routes/` hold only route-level logic (search/params parsing, queries, mutations, and redirects) and delegate rendering to reusable components.
   - Put shareable, app-agnostic UI components in `packages/ui/src/components/ui/custom/` (for example `PageHeader`, `EmptyState`, `FormField`, `LoadingButton`, `StatusAlert`, `FullScreenSpinner`, and `PasswordInput`). Any `.tsx` file under `packages/ui/src/components/` is exported automatically as `@lumavault/ui/components/...`.
   - Put app-specific components in feature-grouped subfolders under `src/components/<group>/` (for example `apps/portal/src/components/auth/login-form.tsx`, `apps/portal/src/components/household/storage-summary-card.tsx`, `apps/portal/src/components/home/app-card.tsx`).
   - Never put components, hooks, or helpers inside `src/routes/`, even with the router's `-` ignore prefix. Route folders hold route files only.
   - Prefer customizing a general shared component directly (such as passing `icon`, `title`, and `description` to `EmptyState`) over creating thin single-use wrappers that only hardcode copy. Extract repeated cards, forms, and sections into their own focused components.
   - Build web forms with `useAppForm` from `@lumavault/ui/form` (TanStack Form + Zod validators + shared shadcn `Field` components such as `TextField`, `PasswordField`, `TextareaField`, `CheckboxField`, `SelectField`, and `SubmitButton`) rather than manual `useState` and `safeParse` handlers.
5. **The user makes design decisions, not the agent.** Whenever work reaches a fork (API shape, error model, wire contract, file/module layout, dependency choice, default values, naming of public symbols, behavior the spec does not pin down), stop and ask a clarifying question with the concrete options and their trade-offs before writing code. Do not pick a default silently and move on, and do not invent wire contracts (HTTP response bodies, headers, error strings) that the Gateway or `proto/` does not already define.

## 4. Writing Style (Docs, Issues, Comments)

Write so a reader new to the area understands it on the first read. Simple beats complete; the reader can always ask.

**Docs and issues**

- Open with one or two sentences: what this is and why it matters.
- Use short, plain sentences. One idea per bullet.
- Describe behavior and outcomes, not implementation. Leave function names, option names, and internal file layout to whoever builds it, unless they are a shared contract.
- Use backticks only for paths, commands, and names that must be typed exactly. Write "4 MiB chunks" and "SHA-256", not `4 MiB` and `SHA-256`.
- Use bold rarely. Do not bold every bullet label.
- Define an unfamiliar term once, in plain words, the first time it appears.
- An issue fits on one screen. If it does not, split it.
- Size each issue as one reviewable PR with one concern: one flow, one group of tables, one group of RPCs, or one page. That is usually 2 to 5 owned files.
- Keep setup and plumbing in separate issues from business logic, and give each business flow its own issue.

Issue template:

```
Goal: one or two sentences.

Owned paths: list of paths.

What to build:
- 3 to 6 short bullets describing behavior.

Done when:
- 2 to 5 checks anyone can verify.
```

**Linear and PR comments**

- One point per comment, in two to four sentences: what is wrong, why it matters, what to change.
- No headers, tables, or nested bullets in a comment.

**Code comments**

- Explain why, not what. If the code already says it, skip the comment.
- Keep it to one line when possible, and follow the no-Markdown rule in section 3.

**Example**

Too dense:

> **Streaming Chunker & SHA-256 Hasher (`src/chunker.ts`)**: Implement `prepareChunkPlan(input, options)` for `Blob`/`File` and `Uint8Array`, returning `{ sizeBytes, chunkSizeBytes, sha256Digest, chunks }` with lazy zero-copy chunk views...

Better:

> Split a file into fixed-size chunks and hash each one, without loading the whole file into memory. Large videos (50 GB+) must work in a browser tab.

## 5. Standard Commands

- `make proto` — Run `buf lint` and `buf generate` (Go, Swift, and TypeScript/Connect-ES stubs).
- `make lint` — Run `buf lint`, `go vet ./...`, and SDK/workspace static checks.
- `make test` — Run Go unit/integration tests (`go test -race ./...`) and SDK/app tests.
- `make build` — Compile `core/cmd/lumavault` and workspace packages.
- `make dev` — Run the Gateway, API, and Portal with development settings, against Postgres and Mailpit from `docker compose up -d`. Ctrl-C stops it.
- `pnpm --filter @lumavault/portal dev:nas` (or `@lumavault/cinema`) — Run one web app on the Mac against the live NAS API, for trying UI changes on real data. See [Try local UI changes against the NAS](docs/NAS.md#try-local-ui-changes-against-the-nas).
- `DB_SCHEMA=<schema> pnpm --filter @lumavault/api db:generate` — Generate a SQL migration for one Postgres schema (`auth`, `iam`, `photos`, `cinema`, `arcade`) into `apps/api/migrations/<schema>/`. After changing Better Auth plugins, run `pnpm --filter @lumavault/api auth:generate` first.
- `pnpm --filter @lumavault/api db:migrate` — Apply pending migrations for all schemas in order (`auth`, `iam`, then apps). The API does not migrate on startup: its `dev` script runs this first, CI runs it before the API, and the NAS stack's `migrate` service dumps Postgres before running it.
- `pnpm --filter @lumavault/api db:baseline` — One-time helper to stamp baseline migrations onto an existing `db:push` database without touching data.

## 6. Ticket Workflow (Branch, PR, Linear)

Linear's GitHub integration handles issue status and PR links automatically when the branch name matches the issue's `gitBranchName`: the PR is linked, the issue moves to In Progress / In Review, and to Done on merge. Do not update status or attach PR links by hand.

1. **Branch first.** Before editing repo files, get the issue's `gitBranchName` (`get_issue`; ask the user which `LUM-XX` if unclear) and run `git fetch origin && git checkout -B <gitBranchName> origin/main`. Work with no issue uses `chore/<slug>`, `docs/<slug>`, or `ci/<slug>` for tooling, docs, and CI, `qol/<slug>` for small quality-of-life improvements to the product, and `bug/<slug>` for bug fixes. `.githooks/` rejects any other branch name and any commit or push to `main` (enable with `git config core.hooksPath .githooks`).
2. **Verify.** Run `make lint` and `make test`.
3. **Commit.** Every commit message and PR title uses one of these forms. Add the Linear issue ID in parentheses when there is one.
   - `feat(<feature>): <description> (<ticket>)` for new behavior, for example `feat(web-sdk): add chunk planning and hashing (LUM-21)`.
   - `fix(<feature>): <description> (<ticket>)` for bug fixes, for example `fix(cinema-sources): keep binge-drop episodes apart`.
   - `chore: <description> (<ticket>)` for tooling, CI, dependencies, and cleanup.
   - `docs: <description> (<ticket>)` for documentation only.
4. **Open a PR.** `git push -u origin HEAD`, then `gh pr create` with a title in the same format. Leave it open for user review and CI. Never push to `main` or merge your own PR.
   - Start the PR body from `.github/pull_request_template.md`. `gh pr create --body` skips the template, so copy its sections into the body.
   - Fill in "How to test" for every PR. Give the seed scenario, the URL, the steps, and what the reviewer should see, so they can follow it without asking you.
   - If the test needs data that no existing scenario has, add a seed scenario in the `e2e` package, and name it in the test plan.
   - If the change has no visible behavior (docs, CI, tooling), say in "How to test" how to check it.
