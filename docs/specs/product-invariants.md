# Product invariants

The cross-cutting requirements every stage of the product loop holds. The
[overview](README.md) explains the system and routes packages to their owning specs. Apply each
rule to the executor, profile, and scope it actually governs.

## Trust class

The trust class is the profile every rule below is held under; it is not itself an invariant.

- The only profile is disposable dogfood: local runs and test and dev deployments. There are no
  production deployments, and production serving admission is untriggered.
- A test or dev deployment may serve its browser port to any network caller, unauthenticated
  ([Client delivery](client-delivery.md#gateway), [Project](project.md#endpoints)). External
  callers send requests. An application chat runs under the `standard` policy unless the
  application opens it `reduced`, so a caller who opens one authors source; this is accepted under
  the trust class, as reach to reset and secrets is
  ([conversations](authoring-surface.md#conversations), HRD-410). With
  `auth.enabled` on, those routes need a role ([Accounts: Gate](accounts.md#gate)). Applications
  authenticate their own callers.
- Authority rules are unchanged by exposure: the executor and tier rules below and in
  [Execution](execution.md#ambient-authority-policies) apply as written.
- Per seam the owed guarantees are three: never silently succeed wrong, identity invariants hold,
  and no data loss on a process crash. An OS crash or power loss may drop the latest accepted
  revisions and application SQLite commits after they were reported
  ([Accepted history](accepted-history.md#physical-store)).

## Authoring and execution identity

One canonical authoring form, one executable authority per scope and epoch, and verified
correspondence between them. Alternate representations are not independent executable owners or
fallbacks. Current source-complete history, compiled Solid/ESM, and NF satisfy their own
admission contracts; the deferred Function Graph cutover is not an additional current prerequisite.
For installed packages, executable identity is the accepted `package.json` and lockfile plus the
Karst release; package files under `node_modules` are trusted, not verified
([Project](project.md)).

Owners: [IR](nf-ir.md), [correspondence](nf-ir.md),
[Solid architecture](execution.md),
[NF](nf-ir.md), and
[accepted history](accepted-history.md).

## Checkpoints and canonical form

A checkpoint is an accepted revision. `parse(print(g)) ≅ g`: printing and parsing the canonical graph must
preserve its meaning and identity under the owning normal-form rules. Complete saved source and
admitted artifacts remain durable; recovery must not substitute an operation replay or a new
compiler run for the accepted checkpoint. Exception: restoring a checkpoint may reinstall packages
from its recorded lockfile and rebuild the project-package library extension
([Project](project.md)).

Owners: [IR](nf-ir.md) and [accepted history](accepted-history.md).

## Interpreted data and effects

Strict interpreted inputs are copied and frozen; external effects require injected capabilities.
Strict interpreted and confined executors have no ambient authority. Open client ESM and permissive
Node server modules permit ambient host authority while Karst capability narrowing remains in
force where applicable.

[Architecture 119](execution.md) selects shared profiles
for application source and programs. Interpretation defaults to relaxed, including
ordinary `"use interpreter"`; strict must be selected explicitly. Relaxed execution binds an exact,
identity-covered host table and admitted live host references and claims no confinement. Each
module's profile is fixed by its own source and containing target, never specialized by its importer.
Strict crossings copy/freeze ordinary data and reject live or executable relaxed values unless an
exact host-issued grant and adapter enforce the permitted crossing. An admitted strict external ESM
slot is already such a grant; importing a native or relaxed export alone cannot mint one.

Owners: [Solid architecture §§3.8.2 and 3.13](execution.md),
[NF](nf-ir.md), [unified interpretation](execution.md), and
[source directives](execution.md#executor-selection).

## No runtime evaluation requirement

Authored code never requires `unsafe-eval`. Native ESM compilation and interpreted execution do not
authorize an eval-based fallback for unsupported source.

Owner: [Solid architecture](execution.md).

## Semantic metering

Enabled semantic metering is deterministic and coded. Its configuration is host-controlled and
identity/replay-bound; authored code cannot silently disable it. The accepted default-off capability
does not remove always-armed host ceilings or justify claiming an unmetered run was semantically
bounded. The detailed accounting and capability implementation remain owned by
[Solid architecture §6.6](execution.md), not by an archived queue.

## Program lifecycle

Karst-managed disposal is transactional. Exact-successor reload preserves only corresponding
state: transfer requires a pairing from the edit's correspondence, not matching names or positions
alone; no whole-project proof is required.
These guarantees cover Karst-managed resources, not rollback of arbitrary ambient effects.
The requirement survives while general cross-endpoint state-transfer implementation remains deferred.

Owners: [correspondence](nf-ir.md) and
[Solid architecture](execution.md).

## Diagnostics

Diagnostics carry stable codes, and typed repair metadata whenever their registry row names a
repair. Failure must not be reported as successful admission or silently change the selected
execution semantics.

Owner: [diagnostics registry](diagnostics.md).

## Eject

Eject uses real checkpoints and complete authored contracts.

Owner: [accepted history](accepted-history.md).
