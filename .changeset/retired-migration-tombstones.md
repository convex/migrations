---
"@convex-dev/migrations": minor
---

Add first-class retired migration tombstones (`retired?: readonly string[]`) on
`Migrations` and `runner`, fail-closed name-reuse enforcement across `define`,
`runner`, `runOne`, `runSerially`, and `runToCompletion`, canonical handling of
default-export Convex function names, clean no-op handling for empty
`runner([])` series in zero-active steady state (rejecting `fn`/`next` rather
than silently acting as a generic runner), and pure helpers
`validateRetiredMigrations`, `assertNoRetiredMigrationReused`, and
`verifyRetiredMigrations` for unit tests, CI, and multi-deployment retirement
verification (#105).
