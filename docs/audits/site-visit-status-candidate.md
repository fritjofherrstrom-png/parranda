# Physical-site visit evidence — bounded draft candidate

## Delivery boundary

Generic backend safeguard, without locality, institution, domain, coordinate or identifier special cases. No UI, provider credentials or model runtime dependency. **Not a deployment or historical-route acceptance claim.** The current-operator location-conflict safeguard now has source-backed local HTTP replay; the separate questions of historical raw provider metadata and actual evening visitability remain unverified.

## Two different evidence contracts

### Explicit ordinary-visit closure

The existing small present-tense reader accepts one visible leaf card with the exact source-owned institution heading, full mapped street/house number, supported museum/gallery visit function and explicit current ordinary-visit closure. It returns `ordinary_visit_unavailable`, evaluated as temporary physical-site `non_visitable`, never permanent institution inactivity.

### Current visit-location conflict — explicit scoped policy change

The additional status is **not a closure finding**. A current operator page can contradict the mapped visit destination without proving that the former building is closed. `visit_location_conflict` evaluates as `visit_location_unresolved`, `route_eligible:false`, with reason `operator_current_visit_location_conflict`. Ordinary missing/unknown hours are still route-eligible under the existing policy; only positive, sufficiently bound contradictory evidence takes this branch.

This deliberately high-precision/low-recall reader requires all of:

- A complete trusted mapped institution name, museum/gallery function, entry website, street and house number.
- Exactly one own primary-content region (`main`, `articleBody` or `entry-content`), with no enclosing list/card/sidebar/disclosure/archive provenance. Heading-only wrappers retain ownership; unrelated teaser collections do not become institutional prose.
- One supported SV/EN present-tense paragraph explicitly naming the institution (including a grammatical genitive), its exhibition/educational activities elsewhere **while awaiting new premises**. Activities elsewhere without that temporary-premises statement are insufficient. This is bounded deterministic syntax, not general lifecycle NLP.
- Exactly one own Address/Visitor address section, not another institution's, café's, reception's or postal section. The visitor address must have an explicit supported house number different from the mapped one. Street spelling alone cannot establish a different destination; equal/ambiguous/range numbers make this narrow lane abstain.
- Exact source self-canonical URL and an admitted acquisition path. A canonical tag is not transport evidence.
- No contradictory current own-site opening statement, publication/archive context or dated editorial document. Persistent `WebPage` creation timestamps are not editorial publication dates. Footer copyright and unrelated dated CMS teasers are outside the claim scope.

Successful facts retain mapped identity/address/type, current address and quote, quote hashes, entry/source/self-canonical URLs, observed redirect edge when applicable, observation time and six-hour expiry. Normalization, deduplication and final eligibility revalidate that binding and expiry. It cannot transfer a host's hours, move a map stop, add official corroboration, create a replacement venue, spread to a different address, or turn a planned reopening into activation.

## Acquisition boundary

Existing four-identity/two-concurrent/six-second/512-KiB bounds and DNS validation/pinning remain. This revision makes one **explicit scoped acquisition exception**: a cultural conflict reader may spend its sole hop on an observed same-origin HTTPS **301/308** changed-path alias. It must then satisfy the complete conflict contract. Credentials, explicit ports (including normalized default-port forms), queries, fragments, other origins, private DNS and redirect chains are rejected.

Alias HTML is not put in the shared selected-hours page cache. It cannot supply closure-card evidence or hours, authorize retail acquisition, trigger a contact crawl, or gain another hop. The previous same-path apex/www and bounded contact behavior remains otherwise unchanged. Cultural fact keys migrate to `physical-site-visit-v2`; unrelated retail/provider/selected-hours caches do not migrate.

## Verification

- `tests/visit-location-conflict-http.test.js`: **66/66 PASS**, including actual loopback `buildApp` HTTP through trusted-loader enrichment, normalization, deduplication, selection and publication.
- Replay uses the unchanged decompressed official HTML bytes, SHA-256 `9d9ee0f6ed8174908383048b7747a0698189599f73c16ca5167a19858d67514f`, plus a separately observed manual 301 edge. Fixture provenance/scope is in `tests/fixtures/visit-location-conflict/manifest.json`; gzip preserves every source byte.
- Before/after controls show the mapped institution without enrichment and its absence with the current-location conflict, while the separate host and ordinary unknown-hours venue survive. Two fictional name/address/domain/coordinate variants have the same behavior; same-name/URL branches retain independent physical binding.
- RED evidence includes the initially missing safeguard, misleading archive/card/address contexts, structured article dates, default-port normalization and wrapped address-owner bypasses. Corrective guards were exercised after failing assertions, not substituted with weaker expectations.
- **19 relevant files, sequentially under `no-live-network` and per-file deadlines: 267 tests passed, zero failed/cancelled/skipped.** This includes the original 194 checks and distinct-visit-address regressions.

## What the real-source replay does and does not establish

The raw HTML is real and hash-verified; the request transport/DNS is deterministic injected replay, not fresh provider acquisition. The mapped row is explicitly reconstructed from the original published identity/address because the historical raw internal provider row was not retained. The local HTTP output is newly produced test output, **not replay of the exact old full route**. Source HTML and redirect observations have separate capture timestamps.

This replaces the earlier capability-only reader limitation: the current page can now safely stop the contradicted mapped location without claiming historical physical closure. It does **not** close actual evening opening/visitability, recover missing historical metadata, verify ordinary production acquisition or qualify a deployed runtime. Keep those claims and release gates separate; this PR remains draft.

External local evidence (not required to run tests): `/Users/fritjof/Developer/parranda-evidence/site-visit-status/location-conflict-v2/`, especially `source-replay.json`, `VERIFIED-summary.json`, `VERIFIED-*.log`, `RED-independent-review.log`, `RED-address-date-ambiguity.log` and `RED-wrapped-owner-expanded.log`. Earlier evidence remains intact.
