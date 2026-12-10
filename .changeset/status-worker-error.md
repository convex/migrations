---
"@convex-dev/migrations": patch
---

`getStatus` shows the error of a worker that failed outside a batch, such as
on a timeout, instead of no error.
