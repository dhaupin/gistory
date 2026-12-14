# memstruct conformance cases

Copied verbatim from memstruct v1.0.0 `conformance/cases/` (MIT, Copyright
(c) 2026 dhaupin). Each directory carries `local.json`, `remote.json`, and
`expected.json`.

`tests/sync-smoke.ts` runs gistory's merge on every case **both ways** and
asserts each result equals `expected.json`, then asserts the same result as
memstruct's own reference merge. The cases are data, not code, so a Python or
Go implementation can be graded by the same fixtures.
