# 0005: Standalone Rust runtime without Python

Status: Accepted

## Context

[ADR 0003](0003-rust-local-backend.md) kept a compatibility bridge, and [ADR 0004](0004-first-party-native.md) allowed external Python libraries. Both decisions preserved historical media outputs and catalog identities during migration.

## Decision

The local application ships as a standalone Rust executable on Linux x64 and arm64, and Windows x64 and arm64. It does not load Python, PyO3, or a compatibility fallback. Rust owns catalog state, publishing, and media operations. It uses pinned native codecs where needed and calls FFmpeg and FFprobe for video conversion. PowerShell launches the Windows installation; the TypeScript Worker remains a separate deployment.

## Consequences

Operators install a signed archive without a compiler or Python environment. Source builds need the pinned Rust toolchain, CMake, and a C++ compiler. The migration fixtures remain test evidence, and CI checks their identities and exercises the guarded native and browser suites. Operator identities remain deployment configuration under [ADR 0001](0001-operator-identities-are-configuration.md).
