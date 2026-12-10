# Security finding triage

Apply this procedure when a task identifies a security-shaped finding. The repository's current
trust class is disposable dogfood: local runs plus test and dev deployments whose browser port is
publicly reachable, unauthenticated ([trust class](../specs/product-invariants.md#trust-class)).
There are no production deployments, and production serving admission is untriggered.

Classify every finding as exactly one of:

- **FIX NOW** — a missing chokepoint, an uncoded escape (silent success, bare throw, or null
  fallthrough), a broken non-negotiable product invariant, or possible data loss. It blocks the
  current task at every trust class.
- **FILE** — the finding is real, recorded, and does not block under the current trust class.
  Name the chokepoint, then choose one recording level by future obligation:
  - **COMMENT** when no named future transition depends on closure.
  - **LEDGER** when the finding must be reconsidered before a named admission or cutover. Add a
    row to the hardening ledger (`HARDENING.md`), which states its intake rules.
  - **PROVING TEST** when that transition requires closure and expected behavior is stable enough
    to encode. Add a ledger row plus a skipped proving test in an existing conformance family.

Every `FILE` level remains non-blocking now. Report it as deferred rather than incomplete and keep
the current task scoped. Reassess before admitting external users, untrusted authored code, or
non-disposable data. `FILE` is a disposition label, not an instruction to create a file.
