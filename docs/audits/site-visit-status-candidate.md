# Physical-site ordinary-visit evidence — bounded draft candidate

## Delivery boundary

This is a generic backend capability candidate, **not resolution of F1** and not deployment acceptance. It contains no place-name, domain, coordinate, identifier or locality special cases. Existing UI and unknown-hours policy are unchanged.

## Supported evidence

The existing bounded operator-site enricher can read a small current-state HTML contract for `museum` and `gallery` records with a complete mapped street and house number. A single visible leaf card must contain exactly the source-owned place heading, exact address, and one supported explicit present-tense ordinary-visit closure paragraph. English and Swedish phrases are intentionally limited; this is not a general natural-language relocation/lifecycle parser.

A successful fact retains the entry/source URLs, exact normalized visible quote and its SHA-256, address/type/identity binding, observation time, and six-hour expiry. The gate returns `non_visitable`; it does not mark the institution permanently inactive. It does not relocate a stop, transfer a host's hours, add official corroboration, or infer the status of another physical branch.

Dates/publication context, explicit archive/invalidation text, hidden/footer cards, contradictory opening statements, incomplete/other-branch cards, historical/future closure prose, construction alone and cafe/reception/venue-hire statements are not enough. The reader conservatively declines dated visible prose, including unrelated year text; the narrow planned-reopening paragraph exception does not activate the site. Unsupported prose remains unresolved under the existing policy, not evidence that a site is active or closed. A fetch timestamp is not an announcement's event date.

Acquisition reuses the existing four-identity/two-concurrent/six-second/512-KiB bounds and SSRF protections, including the limited same-origin contact hop and same-path apex/www redirect rule. Cultural records without a complete binding do not consume a negative-read target. Only cultural operator fact keys migrate; unrelated retail, provider and selected-hours caches remain intact. Duplicate reconciliation retains temporary evidence without converting it into permanent inactivity, and revalidates the surviving site's binding.

## Verification

- Regression assertions were run before implementation and corrective changes; their failures concerned missing exclusion or false exclusion, not missing imports.
- `tests/site-visit-status-http.test.js`: 34 passing tests, including actual loopback HTTP through `buildApp`, trusted loader composition, source HTML extraction, normalization, duplicate reconciliation and publication; fixtures do not inject the completed negative fact into the successful source path.
- Negative controls cover unknown hours, a separate host, another address under the same institution/domain, client-forged evidence, stale/invalid facts, dated/archive context and contradictory opening information.
- 17 relevant files run sequentially under `no-live-network` and per-file deadlines: 194 tests passed, zero failed/cancelled/skipped.
- Syntax checks and `git diff --check` passed.
- These runs are fixture-based backend checks, not fresh provider acquisition, a new public route, UI QA, deployment or real-source F1 acceptance.

## F1 remains open

Independent offline probes of three hash-verified saved official HTML documents returned `unresolved`, including hypothetical corrected entry URLs. The historical closure/relocation prose does not satisfy this reader's exact current physical-card contract. The original acquisition path also differs from the current official page path; this candidate does not weaken redirect/path guards to make that one example work.

Before F1 can close, a **generic** approved acquisition and identity/temporal binding contract must connect current relocation/lifecycle evidence to the old physical site's ordinary-visit function and demonstrate it through trusted-loader HTTP acceptance. It must not infer permanent institution closure, inherit a host's hours, invent an exact reopening date, create duplicate replacement stops, or use an institution/locality blocklist. More synthetic passing tests alone cannot establish that acceptance.

External local evidence (not needed to run tests): `/Users/fritjof/Developer/parranda-evidence/site-visit-status/`, including RED logs, `GREEN-summary.json`, and `REAL-SOURCE-PROBE.json`. The latter explicitly records `F1_OPEN`; it is a reader limitation probe, not HTTP acceptance.
