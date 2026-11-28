**Follow the owner's applicable Rules, AGENTS instructions, hooks and prescribed Spec Kit chain before integrating this repair. Preserve original test contracts, first-failure evidence and the required human commit identity.**

# R38: overlapping redaction matches and early context loss

Audit baseline: `370a28aea1ce47258177bc2656a30873c03f13c7`, after the owner merged PR #115 and added further remap, redaction and CI improvements.

## Finding and boundary

**Priority P2.** Sequential redaction can leave part of an originally matched credential visible when configured literals overlap each other or a token-shaped match. An early shape-only Telegram error redaction can also destroy the later configured-literal match. These are related incomplete cases of the shared redaction contract, not regressions caused by merging PR #115.

The affected paths are raw and normalized profile-name annotations and Telegram upstream/transport errors. Depending on the route, the latter reach the HTTP error response, console, log channel and D1. Profile annotations remain on their existing console/channel-only path. Reproductions use synthetic values already present in metadata or an echoed error; they do not extract an unknown environment value.

The previous longest-first change correctly handles a shared prefix or containment. It does not handle intersecting values with different start offsets. With synthetic literals `FixtureAlphaBeta` and `AlphaBetaSuffix`, the original text `FixtureAlphaBetaSuffix` contains both credentials. Replacing either first destroys the other match and leaves a fragment. The required result is one complete mask.

There are three additional boundaries within the same defect:

- A name such as `Fixture\tAlphaBetaSuffix` matches one literal in raw form and another after whitespace folding. Redacting raw text first loses the overlap before the second pass examines the normalized text.
- `Telegram.call` previously performed shape-only redaction before its caller supplied environment credentials. Fixing only the shared matcher would therefore leave HTTP/error-log cases incomplete.
- Non-overlapping regular-expression iteration can miss a second bare token when the first token's greedy suffix consumes its numeric prefix. Concatenated token pairs and chains must also contribute every original match.

## Implemented repair

The shared matcher collects intervals from the **unchanged original input** for Bot API URL tokens, bare token shapes and every configured credential literal. Both regular-expression and literal searches advance one UTF-16 code unit from the match start to include overlapping occurrences. Duplicate configured values are deduplicated; detection does not depend on binding order.

Intervals are sorted and true overlaps are merged. Rendering happens only after all matches are known. Adjacent independent matches remain separate masks. The ordinary `/bot` prefix is retained unless a configured literal itself covers some or all of that prefix.

The display-name path collects both raw and whitespace-folded matches before masking, trimming or clipping. It records the source offsets removed when a run of CR/LF/tab characters becomes one space, maps folded intervals back to the original string, merges both interval sets and renders once. Only then does it fold whitespace, trim and apply the existing surrogate-safe 48-code-unit display limit. Significant edge whitespace therefore cannot erase a match before collection.

The Telegram constructor now accepts an optional fourth redaction-context argument. All four production construction sites pass the complete Worker environment before the earliest transport/upstream error is sanitized:

1. Webhook bot calls.
2. Publication bot calls.
3. Automatic channel logging.
4. Direct log-test delivery.

The existing token, API-base and timeout arguments retain their order and defaults. Raw error causes are still dropped. Authorization, retries, recipient privacy, delivery counts, HTML escaping, rate limits, message bounds and storage/mirroring decisions remain unchanged.

The explicit existing credential policy is retained: five named bindings, exact case-sensitive literals of at least eight UTF-16 code units, plus token-shape matching independent of environment literals. This change does not silently alter that policy or authenticate/deploy the Worker.

Relevant implementation:

- [Shared matcher and normalized-name projection](../../worker/src/redact.ts)
- [Name formatting and both logger construction sites](../../worker/src/logging.ts)
- [Earliest Telegram error redaction](../../worker/src/telegram.ts)
- [Webhook/publication construction sites](../../worker/src/index.ts)

## Finite closure matrix

The additive [redaction-overlap regression file](../../worker/test/redaction-overlap.test.ts) contains **76 cases**:

| Group | Coverage |
| --- | --- |
| Direct matcher | Ordinary text, exact case, regex punctuation as a literal, prefix/suffix, duplicates, separation, adjacency, different-length/equal-length partial overlaps, self-overlap, containment, three-value chains, URL/bare-token intersections, concatenated bare-token pairs/chains and prefix preservation |
| Binding order | All **20 ordered pairs** across the five credential bindings |
| Names | Raw/folded intersections in both directions, single/multiple folded runs, offsets after earlier folding, significant leading/trailing whitespace, both routes and both console/channel sinks; Unicode and size controls |
| Earliest error context | All **four construction boundaries**, both bots and upstream/transport failure modes; route-specific HTTP, D1, console and channel assertions |

Original Worker cases remain intact. Before production edits, the initial **68-case** regression set recorded **56 failures and 12 passing controls**. Independent review requested three additional projection-boundary examples, exercised through both routes as six more cases. Their separate baseline/current formatter probe records **3 failures / 3 passes**; it does not relabel the original RED run. The two final bare-token pair/chain cases also recorded their focused RED before the shape-enumeration correction. The final full Vitest suite records **374/374**, comprising all **298** previous cases and the **76** additions. All 14 original Vitest files remain byte-identical to the baseline.

The checked-in [actual-workerd smoke](../../worker/test/workerd-smoke.ts) retains its original complete scenario and adds three scenarios: raw-name overlap, folded-name overlap and authenticated publication errors. It bundles the production entrypoint, uses real local D1 migrations and allows only loopback Bot API requests. Before the repair, it records **1 pass / 3 failures**; after repair, **4/4**. Each case retains the original 20-second budget and finite request limits.

Early probes independently recorded six passing controls and eleven failing contracts on unchanged production, including both real webhook handlers and four publication-error sinks. They are supporting reproductions, not added to the formal suite totals.

No original expectation, identity, retry, timeout or admission guard was weakened. A new-test-only TypeScript annotation/import error was corrected before final validation and its first failure retained; it is not classified as a product failure. Final Worker typechecking, zero-advisory dependency audit and Wrangler dry-run packaging all pass.

## Other current-main contracts

No new native remap defect was reproduced. The exact-main executable passed **42/42** practical cases in one run: the retained 37-case matrix plus five controls for the owner's new empty/complete failure summaries. The checks include all forbidden durable-role pairs and third-role aliases, the valid output/backup exception, incomplete apply, complete apply, dry runs and empty usable inputs. Initial map/backup bytes, requests, leases, candidate output and local/remote/total counts were checked.

Executable SHA-256:
`318b63bb4c5f79272a3abc3bb62546d4342c27717ea448dc396484d58781050a`.

All **5960** catalog rows and **8/8** ordinary CLI catalog/alias controls passed. The packaged seed matches the tracked CSV. Catalog contents did not change from PR #115.

Exact-main CI was independently verified before this repair:

- Four ordinary workflows succeeded on attempt 1; 30 checks succeeded and only tag publication was skipped.
- All eight full native jobs passed: Linux **1932 / 10 existing ignored** and Windows **1935 / 4 existing ignored**, 136 targets and zero failures/filtered cases.
- Original inventory: **1516 IDs**, **1958 wired Rust functions**, zero errors. Inventory tooling: Linux **45 passed**; Windows **44 passed + 1 existing Unix-only ignore**.
- Both browser suites: **156/156**, original identities/steps, six exhaustive matrices, one worker, zero retries/skips/flaky results and unchanged 60000 ms limits.
- Worker **298/298**, original workerd smoke **1/1**, PowerShell **78/78**, and Linux **4/4** / Windows **5/5** package smoke passed in their applicable scopes.
- All four signed main-branch archives passed pinned-key signature checks, tamper rejection, member hashes, source/architecture and notice verification.

These are baseline results for `370a28a`, **not acceptance of the forthcoming PR head**. Final acceptance must identify the actual published corrective commit in the PR verification comment.

Private/operator native replays and inapplicable platform contracts remain explicitly ignored by their existing definitions. Their names and reasons match the previous accepted version. Private inputs are not claimed as executed.

## Dependency and reporting maintenance

A fresh official-registry review at November 28, 20:25:09 UTC checked **39 direct packages and the existing sharp override** without lookup errors. Only sharp had a newer stable patch: **0.35.6**, published at 19:00:11 UTC after the owner's preceding commit. The override and lock adopt it with its matching platform packages/libvips 1.3.5; no unrelated dependency or native feature changes. Lockfile license fields and the Worker compatibility date are unchanged. Rust 1.100.1 and six used Action release lines remain current. See [upstream refresh](../upstream-refresh.md).

Weekly Dependabot already covers all three Cargo manifests, both npm trees and GitHub Actions. The README's version badge already derives its value from repository tags and links to the tags page; no static version badge was added.

Two prior report labels were corrected publicly in the [PR #115 verification comment](https://github.com/KiaroSama/Numera-Emoji-Mapper/pull/115#issuecomment-7241518715):

- PR scans use `base..head`, despite a full-history checkout. Push/schedule/dispatch scans use `--all`; the current main scans genuinely cover all fetched refs/history.
- Acceptance and signing run on non-PR main or version-tag paths. Only publication is exclusively tag-triggered. The previous eight skips were six main-or-tag acceptance/signing jobs plus two publication jobs.

These are reporting corrections, not newly discovered CI implementation failures. The scanner and workflow source were inspected directly.

## Acceptance and integration

Review the complete implementation, the finite RED/GREEN evidence and the exact latest-head workflow results. Do not recreate this repair on another branch or treat baseline green as corrective-head acceptance. Any concrete failure found while reviewing this scope must be repaired and verified in the same session, without unchanged retry-to-green.

The audit author may open and update the implementation PR, but must not merge/close PRs or delete remote branches. The owner-authorized integration agent must follow the Rules and Spec Kit chain, settle every PR and secondary branch through verified integration or justified closure, and use only `Kiaro.Sama.Dev@gmail.com` for both author and committer on all published human commits (authentic bots are exempt). Inspect previous history and rebuild any noncompliant human identities under the Rules before publication; do not rewrite compliant history. Commit/push verified work, verify primary CI on the final integrated head, and remove task-owned temporary/cache/obsolete files while preserving operator data and original fixtures.

## Primary references

- [ECMAScript string searching specification](https://tc39.es/ecma262/multipage/text-processing.html#sec-string.prototype.indexof)
- [Cloudflare local Worker testing](https://developers.cloudflare.com/workers/testing/)
- [Cloudflare Miniflare](https://developers.cloudflare.com/workers/testing/miniflare/)
- [Sharp 0.35.6 release](https://github.com/lovell/sharp/releases/tag/v0.35.6)
- [GitHub workflow status functions](https://docs.github.com/en/actions/reference/workflows-and-actions/expressions#status-check-functions)
- [GitHub Spec Kit](https://github.com/github/spec-kit)
