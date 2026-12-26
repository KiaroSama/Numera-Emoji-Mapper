# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## 3.9.0 (2026-12-26)

- **Panel emoji IDs:** `panel_view::copy_id_for_item()` now prefers the published `custom_emoji_id` and falls back to `premium-id:` labels. Normal cards show a clickable ID chip when the label is not already an ID, compact zoom (`< 75%`) keeps an `ID` copy button in the card header, and search matches pasted IDs.
- **Drag and drop:** Added pointer hysteresis/deadband to stop live-reorder jitter, nearest-card resolution for gaps and row tails, precomputed pack counts on `dragstart`, sticky-header-aware auto-scroll, insertion markers, and `Escape` cancel.
- **Backdrops and shortcuts:** Added direct `Checker`, `Black`, `White`, and `Gray` backdrop buttons plus a custom color picker while keeping the cycling `#bg` button intact. Added `Ctrl+D` (`Cmd+D` on macOS) to deselect all cards, or clear picks in Selection mode.
- **Memory and HTTP cache:** Cleared detached `<img>` sources on card unmount, computed visible animation distances from cached row geometry, added `contain: layout style paint` on `.thumb`, shrank the backend in-memory cache to a 16 MiB LRU, and added `ETag`/`If-None-Match` (`304`) to `/preview/...`.
- **Paths and security:** Added a safe `data_dir` fallback in `runtime/src/paths.rs::resolve()` for bare relative paths without `./`, switched `asset_version.rs` from SHA-1 to truncated SHA-256 (dropping the `sha1` crate), replaced chained `.replaceAll()` HTML escaping in `worker/src/telegram.ts` with a single-pass map, and added path/executable guards in build scripts and CI helpers.
- **Dependencies and structure:** Updated `tar` (`0.4.47`), `proc-macro2` (`1.0.108`), `@cloudflare/oxlint-config` (`0.4.0`), `@cloudflare/workers-types` (`5.20261223.1`), and `taiki-e/install-action` (`v2.91.9`). Kept `windows-sys` at `=0.61.2`. Split zoom/keyboard helpers out of `panel-grid.ts`, split `panel_curation.spec.ts`, and extracted `launcher-process.ts` types so every tracked code and test file stays within 800 lines.

## [Unreleased]

## [3.8.0] - 2026-12-23

### Added
- Live animated preview counter (`Playing: N`) in the Curate panel status strip.
- Regression tests for relative catalog media path resolution, traversal refusal, and blank frame-0 Lottie still fallback.
- GitHub Actions workflow linting (`actionlint` and `zizmor`) check job in `.github/workflows/ci.yml`.

### Changed
- Defaulted Curate panel `All visible` playback switch to On so visible animated emoji play when `Animation: On`, paired with frame-batched `src` swaps (`SWAP_BATCH = 10`) and earlier `72px @ 10fps` compact preview tier selection.
- Added bounded in-memory preview/static asset caching (`32 MiB`) and `ETag`/`If-None-Match` (`304 Not Modified`) responses in `panel_http.rs` and `panel_preview.rs`, and raised preview render concurrency to `2..=8`.
- Added O(1) `indexOfKey` lookup map and precomputed lowercase search haystacks across Curate panel scripts while keeping every source file under the 800-line ceiling.
- Refined Curate panel dashboard styling (`taste-skill` direction) and WCAG 2.2 AA contrast/focus outlines while preserving offline execution and exact checkerboard RGB values.
- Ported `runtime/src/native_svg.rs` to `resvg 0.51.0` (`usvg::Resolvers` and `FontdbResolver`).
- Updated dependencies: `resvg 0.51.0`, `rusqlite 0.44.0`, `tokio 1.55.0`, `chrono 0.4.46`, `aws-lc-rs 1.20.0`, `zip 9.10.1`, `getrandom 0.4.4`, `libc 0.2.192`, `ctor 1.0.15`, `taiki-e/install-action v2.91.5`, `@playwright/test 1.66.1`, `typescript 7.1.2`, `oxfmt 0.84.0`, `oxlint 1.99.0`, `wrangler 4.177.0`. Kept `windows-sys = "=0.61.2"` due to Windows CI breaking changes in `0.101.0`.
- Reordered workflow tables in `README.md` and `docs/guide-start.md` so **General** appears before **Crypto coins**.
- Aligned Badge #2 (`coverage`) label and semantic `brightgreen`/`red` color in `.github/workflows/coverage.yml` and `README.md`.

### Fixed
- Fixed broken static/media cards in Curate panel (e.g. relative `media\static\...` and `./media/...` catalog paths) by safely resolving relative catalog paths against the catalog data directory while blocking traversal.
- Fixed blank still previews for animated `.tgs` and video `.webm` emoji whose frame 0 is fully transparent by falling back to the first visible non-blank frame.
- Eliminated intermittent `cargo llvm-cov` timeout failures in `media_native_ids.rs` by raising the test deadline to 180s across platforms.
- Replaced opaque local `.webm` copies whose live Telegram stickers are transparent (e.g. cueball and heart emoji) and purged stale opaque/blank preview cache files.

## [3.7.0] - 2026-12-19

### Added
- Official SVG and refreshed PNG/ICO branding assets (`assets/numera-emoji-mapper-logo.svg`, `assets/numera-coin-emoji-mapper-logo.svg`, updated 512px PNGs, `assets/logo-128.png`, and 7-entry PNG-in-ICO `assets/numera-emoji-mapper.ico`) plus regenerated logo-derived parity fixtures.
- `@cloudflare/oxlint-config` linting (`oxlint`) and formatting (`oxfmt`) across both `worker/` and `assets/` (zero ESLint/Prettier), enforced in CI.
- Live CI coverage workflow (`.github/workflows/coverage.yml`) enforcing the `>85%` gate and publishing `coverage-badge.json` to GitHub Pages.
- Live Gitleaks status badge in `README.md` (Badge #3, bound to `gitleaks.yml`).
- Curate panel WCAG 2.2 AA accessibility and UX polish: skip link, `<main>` landmark, `#holding` region, `aria-live="polite"` on `#filterCount`, descriptive `.card.logo` labels, `color-scheme: dark`, `:focus-visible` outlines, `scroll-padding-top`, `tabular-nums`, refined header/separator density, and 44x44 mobile touch targets.
- Regression tests for numbered pack logo anchoring across `intent::overlay`, `POST /order`, drag-and-drop, and undo/redo, plus accessibility/responsive checks in Playwright.

### Changed
- Replaced vendored C++ `rlottie` and the `cmake` build dependency with the pure-Rust, zero-dependency `tlottie` crate (`v1.0.7`, MIT, `dkaraush/tlottie` rev `b6488610e87b568b58786af51c06d6c81acc57e1`), eliminating `unsafe` C++ FFI and bundling `runtime/licenses/tlottie/LICENSE`.
- Marked generated browser scripts (`assets/pack-gallery.js`, `assets/panel-*.js`) as `linguist-generated=true` in `.gitattributes`.
- Inlined `assets/pack-gallery.css` verbatim into `runtime/src/pack_gallery_style.rs` and removed the standalone CSS file.
- Upgraded `actions/setup-node` to `v7.2.0`, `@playwright/test` to `1.66.0`, `@cloudflare/workers-types` to `^5.20261210.1`, `wrangler` to `^4.173.1`, and Rust crates (`serde_json` `1.0.157`, `serde` `1.0.230`, `sha2` `0.11.3`, `jiff` `1.1.1`, `find-msvc-tools` `0.1.18`, `pin-project-lite` `0.2.19`) to address Dependabot updates and RustSec advisories (`RUSTSEC-2026-0649`, `RUSTSEC-2026-0659`). Kept `windows-sys = "=0.61.2"` because `0.101.0` failed linking on Windows CI.

### Fixed
- Fixed Curate panel pack logo placement so each numbered pack logo (`isLogo && pack == n`) stays anchored immediately before the first included card of pack `n` in `intent::overlay`, `POST /order`, drag/drop, and snapshot restore (preventing Pack 2's logo from landing inside Pack 1 and splitting Pack 1).
- Scrubbed two real Telegram channel IDs from Git history and test fixtures (replacing them with synthetic values).

### Removed
- Removed `THIRD_PARTY_NOTICES.md` and its `cargo-about` generator files (`runtime/licenses/notices-template.md`, `runtime/about.toml`), as well as the vendored C++ tree under `runtime/vendor/rlottie/`.

## [3.6.2] - 2026-12-03

### Fixed
- Curate now infers the owning bot username offline from published Telegram set names (`*_by_<bot>`) in `keep_sets` when `--bot-username` is omitted and `getMe` has not returned yet, ensuring per-pack brand logos appear immediately on first load and offline while keeping unknown or unlisted bots hidden.

## [3.6.1] - 2026-12-02

### Changed
- Curate panel top-bar and filter controls now display active keyboard shortcuts in parentheses (`Ctrl+Z`, `Ctrl+Y`, `Ctrl+-`, `Ctrl++`, `H`, `/`, `Esc`).
- Curate panel cards now reset numbering per pack (`0` for the pack logo, `1` through `200` for emoji) and pack dividers show per-pack usage and remaining free slots (`used/200 · N free` or `full`).
- Styled the `→ Hold` button with a distinct warm orange accent so it stands apart from neighboring toolbar controls.

### Fixed
- Dragging emoji across pack boundaries now previews carried cards inside the aimed pack without splitting the destination pack mid-drag, and hovering a pack logo or pack divider resolves cleanly to that pack.
- Native codec environment forwarding now resolves Windows mixed-case variable names (`Path`, `SystemRoot`, `windir`, `SystemDrive`, `EMOJI_FFMPEG_TIMEOUT`) case-insensitively, fixing `UnverifiedCodecError: codec PATH is missing` failures during panel video preview generation on Windows.

## [3.6.0] - 2026-12-01

### Added
- Verify signed release archives offline with `verify-release`. `doctor --json` and `status --json` emit redacted, ANSI-free JSON with schema 1.
- Read filtered D1 logs with `numera-worker-admin logs` and update both configured Telegram bot command lists with `commands sync`.
- Record durable sticker identities at publication so reconciliation can distinguish exact matches, drift, and legacy sets without receipts.
- Search and filter Curate by format or inclusion status. Navigate and triage cards with the keyboard, and recover refused drafts without reloading the page.
- Audit Rust lockfiles and browser test dependencies in CI. Gitleaks supports Linux and Windows on x64 and arm64.

### Fixed
- Redact overlapping credential spans and rendered Telegram handles. Harden Worker authentication and logging, Worker admin credential handling, and webhook URL validation.
- Restrict Curate to loopback origins, check write credentials before reading request bodies, limit served assets and payload sizes, and validate gallery links and labels.
- Enforce HTTPS on remote Worker announcement URLs, require both keys when calling the Worker directly, and split long direct Telegram messages. Bring the native emoji bot closer to Worker behavior.
- Make catalog position migration transactional and report catalog access failures in `status --json`. Harden coin retry handling, pack export paths, preview staging, and lock cleanup.
- Tighten native codec and WebP bounds, guard ELF header arithmetic against overflow, roll over occupied full sets during collection publish, and signal scanner descendants before reaping the Unix process-group leader. Allow known runtime state during standalone package verification.
- Improve Curate and gallery focus, keyboard wrap past logo cards, Escape-to-reset in search, status feedback, and reduced-motion behavior. Keep blocking catalog and disk work off the panel's async request path.

### Changed
- Pin workflow actions to full commit SHAs, cache dependency and Chromium downloads, verify signed release archives with `verify-release` during signing, and use `rust-toolchain.toml` as the toolchain source. The push Gitleaks scan remains required.
- Rewrite all first-party browser panel scripts, the pack gallery script, Playwright browser/contract suites, browser test fixtures, and the Windows launcher contract suite from JavaScript to strict TypeScript (`assets/src/*.ts`, `assets/tests/*.ts`, `assets/playwright.config.ts`) compiled via `assets/tsconfig.{panel,gallery,tests}.json` to verified `.js` browser build artifacts (`assets/panel-*.js`, `assets/pack-gallery.js`), with zero added dependencies and full 1,516-case inventory preservation.
- Extend `numera-dev check` to run both Rust tool suites, type-check panel, gallery, and browser test TypeScript configs, and cover Worker smoke and launcher contracts. Use condition-based browser test waits and keep tool test fixtures in project scratch storage.
- Update `url` to 2.5.9, adopt `jiff` across new time handling (retaining `chrono` only for panel refresh timestamps), and scope the security tooling's direct `libc` dependency to Unix. Keep the pinned rlottie renderer while its replacement is evaluated separately.
- Split oversized modules without retiring test identities. Consolidate shared CLI and HTTP helpers, use UTF-8 launcher input, and record safe launch-failure details.
- Refresh the standalone Rust architecture notes, CLI guide, contribution templates, and third-party notices. Release archives retain protected signing for all four supported targets.

## [3.5.0] - 2026-11-28

### Added
- Display-name and `no @username` fallback annotations beside numeric `user_id` values in Cloudflare Worker log-channel alerts when a Telegram sender has no handle.
- Live drag-destination pack and capacity indicator (`#dragTarget`), bounded Worker Telegram request timeouts, privacy-safe channel fan-out delivery counts, provider `status=complete|partial` summaries, and cache reconciliation diagnostics.

### Fixed
- Guard `coin-remap-ids` cache reuse and set completeness with strict 1,024-byte decoded signature validation and unresolved-error retry (R32).
- Protect all five durable remap roles, implicit `.prebroken.json` backups, and `.locks` storage against path and hard-link collisions on Unix and Windows (R33).
- Return an ordinary validation error instead of panicking when `sets` is missing from a remap state object (R34).
- Clear stale drag destination feedback when the pointer leaves `#grid` (R35).
- Suppress automatic log-channel mirror echoes, harden `/log-test` body reads, stabilize Windows quiet-process fixtures, and isolate per-admin channel forwarding failures (R25–R31).

### Changed
- Advance the supported Rust compiler toolchain to `1.100.1` across CI, package builds, developer tooling, and documentation.
- Refresh `coins/keywords.csv` across all 29 coin emoji packs from a complete pack-by-pack audit.

## [3.4.0] - 2026-11-27

### Added
- Structured HTML log-channel formatting in the Cloudflare Worker matching Numera Group Bot: six circle orbs (`🔴🟠🟡🟢🔵🟣`), `bot` and structured `key: <code>value</code>` fields with folded `(@username)` annotations, raw text filtering, and UTC timestamps.
- Bearer-authenticated `POST /log-test` endpoint and boolean `log_channel` / `pack_links` readiness flags on `GET /health`.
- Optional `BOT_ALLOWED_CHANNEL_IDS` secret upload in `numera-worker-admin secrets`.

### Changed
- Route warnings, access denials, pack announcements, emoji lookups, greetings, and allowed channel forwards to `LOG_CHAT_ID` while keeping D1 writes lean and external webhook-secret probes console-only.
- Normalize bare positive channel IDs for `PACK_LINKS_CHAT_ID` and `BOT_ALLOWED_CHANNEL_IDS` in the Worker, and attach an explicit `User-Agent` header to Rust Worker announcement requests.
- Polish documentation and bot copy for plain, natural English, update README badges to live GitHub endpoints, and align README ending sections (`Author`, `License`, `Donate`).

### Fixed
- Resolve relative and not-yet-created catalog paths accurately in `doctor` and redact effective configured secrets in diagnostics (#111, closes #110).

## [3.3.0] - 2026-11-26

### Added
- `audit-publication --json` emits schema version 1 with stable finding and error codes. A regression test covers read-only access when SQLite has uncheckpointed WAL data.
- `doctor` reports resolved catalog and private codec workspace paths without printing credentials or creating directories.

### Fixed
- Use the publisher's state schema and compatibility defaults in the publication audit (#109).
- Keep codec workspace files for external catalogs private. Verify Linux permissions and Windows ACLs, including pointer and bounds checks at the Windows API boundary (#109).
- Check Linux ARM64 video identities against independent pixel references, and bound directory allocation for retained compiler fixtures (#109).

## [3.2.0] - 2026-11-25

### Added
- `numera-dev check` reports which checks passed, failed, or were skipped and why.
- `numera-emoji audit-publication` reports publication state and catalog inconsistencies without writing either file.
- Document how `pwsh -File` changes some literal arguments and how to check the launcher on a Windows desktop. CI checks the launcher on PowerShell 7.3.12 on Linux separately.

### Changed
- Move the explicit guarded Cargo runner configuration to `tests/runtime-tests.toml`. The test runner and its isolation rules stay the same.
- Cache only Cargo dependency downloads in CI and release builds, leaving compiled artifacts and credentials out.

### Fixed
- Exclude converter control files from directory ingest and discover APNG inputs (#107).
- Describe when the OS releases a publication lock. Validate recovery journal framing and write test readiness markers atomically (#107).
- Verify numeric and string version metadata in native Windows binaries before and after signing (#107).
- Validate Telegram sticker-set and custom-emoji responses without treating malformed results as missing IDs.

## [3.1.0] - 2026-11-25

### Changed
- Run the menu and panel in one PowerShell window with `run.ps1`. Removed the separate `run-panel.ps1` launcher, and preserve native arguments that match PowerShell option names (#103).
- Link the README version badge to Git tags.
- Add hover-only animation playback. Pause animations while dragging or when the window loses focus.
- Update `zip` to `9.8.1`, `wrangler` to `4.166.0`, and `@cloudflare/workers-types` to `5.20261121.1`.

### Fixed
- Reject invalid or duplicate custom emoji IDs during publication reconciliation, including the logo ID in the first slot of branded packs (NEM-01).
- Preserve unbranded archives, panel text that resembles template markers, and logo positions when importing drafts. Report failed emoji lookups as errors instead of saying the IDs do not exist (NEM-02 through NEM-05).
- Find standard Windows npm installations, verify the approved icon in Windows binaries, correct the CI badge and panel help, and let the Windows process inventory settle within its existing timeout (NEM-06 through NEM-10, #105).
- Publish the lifecycle test's readiness file atomically so the parent cannot read it before it is complete.

## [3.0.0] - 2026-11-22

### Breaking
- Replaced the Python runtime, PowerShell and shell launchers, and PyO3 bridge with a standalone Rust 1.100.0 (edition 2024) application (`numera-emoji`).
- Kept the local curation web panel in browser JavaScript (`assets/`) and the Cloudflare Worker in TypeScript (`worker/`).
- Standardized prebuilt release packages on four 64-bit targets: Windows x64, Windows arm64, Linux x64, and Linux arm64 (macOS and 32-bit targets removed).

### Added
- Embedded the approved project logo into every compiled binary across all four targets (Windows PE icon and version resources via `winresource`, Linux `.numera_logo` ELF section plus `.desktop` entry and hicolor icon) with byte-level `verify-binary` checks in CI and release workflows.
- Added hosted release signing under the protected `numera-signing` GitHub Actions environment with a dedicated RSA-3072 publisher identity (`docs/SIGNING.md` and `docs/signing/publisher.json`): Windows Authenticode signatures with RFC 3161 DigiCert timestamps, detached `.zip.sig` and `SHA256SUMS.sig` signatures verified with tamper-rejection checks, and GitHub build provenance via `actions/attest-build-provenance@v4`.
- Added `numera-emoji plan-apply` to apply the Curate panel's saved `pack_plan.json` to live packs with dry-run default, `--apply`, journalled deletes, and a 20-change per-run cap.
- Seeded `coins/keywords.csv` inside standalone packages (`assets/coins-keywords-seed.csv`) with automatic directory bootstrap and `--flag=VALUE` CLI option parity.
- Split oversized Rust modules under the 800-line ceiling while preserving all 1,516 original test identities (`tools/test-inventory`).

### Changed
- Upgraded `zip` to `9.7.3` in `runtime/` (with updated `THIRD_PARTY_NOTICES.md`) and `vitest` to `5.1.1` in `worker/`.
- Refreshed project and coin logos across the README, Curate panel, and compiled executables.

### Fixed
- Resolved CodeQL alert `#1` (`js/incomplete-multi-character-sanitization`) in `worker/test/publish-input.test.ts` and alert `#11` (`rust/cleartext-logging`) in `runtime/src/worker_admin_main.rs` and `runtime/src/worker_admin.rs`.
- Updated `process_owner_descendants` and Linux test isolation to use `libc::sigaction` across both `x86_64` and `aarch64` GNU Linux hosts.
- Fixed holding-tray card removal when a held emoji is dropped back into the Curate grid.

## Release history

- [2.0.0](docs/changelog-2.0.0.md)
- [1.0.0](docs/changelog-1-0-0.md)
