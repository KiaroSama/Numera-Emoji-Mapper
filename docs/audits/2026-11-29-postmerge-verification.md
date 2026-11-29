# Post-merge verification and Workers types refresh

Date: November 29, 2026. Reviewed main:
[`dea053e1222cbe0c9193f05e6708e59abf8765d4`](https://github.com/KiaroSama/Numera-Emoji-Mapper/commit/dea053e1222cbe0c9193f05e6708e59abf8765d4).
Comparison: accepted [PR #116](https://github.com/KiaroSama/Numera-Emoji-Mapper/pull/116)
head `9059c0f0a08f9ac21fb6c150620a712600bc2784`.

## Outcome and change

The owner merged PR #116 and then added raw/rendered handle masking,
`Telegram.forWorker`, credential/construction/property guards and Rust 1.100.1
manifest metadata. This finite review found no reproducible current-contract
regression in those changes. The prior overlapping-span fix remains closed.

The only new maintenance item is `@cloudflare/workers-types`
5.20261128.1 to 5.20261129.1. The official 07:02:16 UTC registry snapshot checked
all 39 distinct direct packages across three Cargo and two npm manifests, plus
the existing Miniflare `sharp` override. The other entries were current.

Both old/new Workers types archives match their official SHA-512 and SHA-1
integrity. All five non-manifest files are byte-identical; `package.json`
changes only its version. The new publication at 01:19:49 UTC identifies
[Cloudflare source commit `3f342899a405764e1ed4b504412aab06dc08f001`](https://github.com/cloudflare/workerd/commit/3f342899a405764e1ed4b504412aab06dc08f001).
Its license remains `MIT OR Apache-2.0`; it introduces no dependency, lifecycle
script or engine requirement.

The repository update preserves the caret policy and changes only the root
requirement and the package's locked `version`, `resolved` and `integrity`.
All 215 locked package entries are retained; no unrelated package changes.
Runtime source, tests, compatibility date, compiler and application version
are unchanged. This is dependency maintenance, not a newly discovered runtime
bug or a claim that every transitive package can be forced to its latest version.

## Practical Worker and integration checks

The complete Worker gates passed once on reviewed main and once after the
dependency update. Node was 24.22.3 and npm 11.19.1. No product assertion,
timeout, guard or retry setting was changed.

| Gate after the dependency update | Observed result |
| --- | --- |
| Fresh `npm ci` | Passed with the committed lockfile |
| `npm test` | 381/381 tests, 16/16 files, 1.04 seconds |
| `npm run typecheck` | Passed |
| `npx tsc -p ../assets/jsconfig.json --noEmit` | Passed |
| `npm run test:workerd` | 4/4, zero failures/skips/cancellations, 3.062 seconds |
| `npm audit --audit-level=high --json` | Zero vulnerabilities at every severity |
| `WRANGLER_SEND_METRICS=false npx wrangler deploy --dry-run --outdir .wrangler/dry-run` | 40.21 KiB / gzip 11.75 KiB; no deployment |

Actual workerd exercises local D1 migrations and a loopback Telegram fixture.
An independent, additional integration matrix passed 53/53 cases on reviewed
main, whose application code is unchanged by this update:

- 28 raw/rendered credential-overlap cases across all seven handle companions.
- 7 ordinary handle and numeric-alias controls.
- 8 identity deduplication, precedence, name fallback, HTML, Unicode and message
  budget controls.
- 10 webhook cases: both bots through private, edited-private, group,
  allowed-channel and ordinary-handle paths. Each checks response, selected
  token, console/channel parity, raw-text privacy and no unintended D1 access.

The integration harness initially passed a native esbuild executable to Node;
correcting that launch command allowed its single product-test execution.
No product assertion had run or failed during that preflight error.

The owner's test delta retains all 374 accepted Worker cases and adds seven,
for 381. The 256-case independent oracle performs 512 comparisons inside one
of those tests; it is not 256 extra Vitest cases. All four workerd cases remain.
The factory forwards the full environment at all four production construction
sites, and current binding classification covers all 11 `Env` keys.

## Existing exact-main acceptance

All four existing workflows completed on `dea053e...`, attempt 1:
[CI](https://github.com/KiaroSama/Numera-Emoji-Mapper/actions/runs/46200744053),
[Prebuilt packages](https://github.com/KiaroSama/Numera-Emoji-Mapper/actions/runs/46200744068),
[Gitleaks](https://github.com/KiaroSama/Numera-Emoji-Mapper/actions/runs/46200744038),
and [CodeQL](https://github.com/KiaroSama/Numera-Emoji-Mapper/actions/runs/46200743724).
They contain 29 successful jobs and one expected tag-only publication skip.
Including Socket, modern Check Runs show 30 success and one skip, all on that
SHA. The empty legacy combined-status response is not a pending modern check.

| Evidence inspected | Result |
| --- | --- |
| Eight native matrix legs across ordinary and release acceptance | 136 targets each; Linux 1932 passed + 10 existing ignores, Windows 1935 passed + 4 existing ignores; zero failures/filtered |
| Preserved original inventory | 1516 identities, 1958 wired Rust functions, zero errors |
| Inventory tooling | Linux 45 passed; Windows 44 passed + 1 existing Unix-fixture ignore |
| Both browser artifacts | 156 passed each; zero skipped/unexpected/flaky/errors; 95.725 and 95.748 seconds |
| Browser preservation | Every original identity and nested step retained; all six exhaustive matrices pass; one worker, zero retries, 60000 ms timeout |
| PowerShell | 78/78 in each scope |
| Security tooling | 9/9 in each scope; main full-history scans complete under existing triage policy |
| Native package smoke | Linux 4/4, Windows 5/5 per architecture |
| CodeQL | Rust, JavaScript/TypeScript and Actions analysis and SARIF uploads completed |

All four main-signed archives were downloaded and independently checked for
outer digest/size, inner checksums, unique safe paths, manifest member hashes,
notices, version 3.5.0, exact source revision and ELF/PE architecture. Detached
signatures verify against the pinned RSA-3072 key, and a one-byte alteration
is rejected in each archive. Actual Windows jobs also verify Authenticode,
timestamp/publisher identity and executable-tamper rejection. Main signing
began only after all 13 prerequisite jobs finished.

These are main's completed results, not a substitute for the new PR's checks.
The dependency PR must retain the ordinary workflows on its exact published
head; the final PR verification comment records those separate conclusions.

## Repository policy and finite closure

All 619 commits reachable from the reviewed clone have the required human
author and committer email; authentic bot identities are exempt. Before this
maintenance PR, no open PR or remote secondary branch remained. No PR was
merged/closed and no remote branch deleted by this audit.

Weekly Dependabot already covers all three Cargo roots, both npm roots and
GitHub Actions. The release badge derives its value from Git tags and links
to `/tags`; the CI badge selects main pushes. No duplicate updater, synthetic
test, weakened threshold or workflow rerun is needed.

Accept this maintenance item when its narrow diff, clean lock installation,
Worker gates and normal checks on the final published head pass. Keep the
owner's Rules/hooks and prescribed Spec Kit process for integration. Preserve
first-failure evidence if anything new fails; fix a concrete cause and rerun
the affected gate. Do not reopen accepted findings or keep polling registries
for a newer daily publication. Remove only task-owned generated files after
retaining the required evidence. Merge/closure remains the owner's decision.

## Primary references

- [Exact npm publication](https://registry.npmjs.org/@cloudflare%2fworkers-types/5.20261129.1)
- [Cloudflare TypeScript guidance](https://developers.cloudflare.com/workers/languages/typescript/)
- [Cargo `rust-version` contract](https://doc.rust-lang.org/cargo/reference/rust-version.html)
- [Telegram Bot API](https://core.telegram.org/bots/api)
- [GitHub Check Runs](https://docs.github.com/en/rest/checks/runs)
- [Repository upstream review](../upstream-refresh.md)

Optional future design review: Cloudflare recommends `wrangler types` for
declarations matching a Worker's compatibility date, flags and bindings.
Evaluate that through a separate evidence-backed proposal if useful; today's
latest-types dependency is typechecked and has no demonstrated runtime defect.
An optional redesign is not a reason to block or repeatedly expand this update.
