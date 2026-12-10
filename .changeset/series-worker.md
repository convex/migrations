---
"@convex-dev/migrations": patch
---

The next migration in a series reads in progress from the moment it is
scheduled, and is not scheduled again while its worker is running (#98).
