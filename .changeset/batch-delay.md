---
"@convex-dev/migrations": patch
---

A migration function can return `delay` in its result to wait that many
milliseconds before the next batch, or before the next migration in a series
(#96).
