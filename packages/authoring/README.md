# @karst/authoring

The authoring pipeline: edit → gate. It prepares and admits source, derives blast radius,
records accepted revisions, builds their artifacts, and manages authoring sessions
and workspaces. `project-service` hosts sessions in-process; serving and delivery belong to
`app-host` and `project-service`.

Accepted history stays with the gate because it records the acceptance decision and its proof.
Artifact building stays here because a revision must build successfully to be admitted. Public
entry points cover project sessions, workspaces, history metadata, delivery builders, collection
typings, authoring wire contracts, semantic references/invalidation and program admission.

The governing specs are [Preparation & admission](../../docs/specs/preparation-and-admission.md),
[Accepted history](../../docs/specs/accepted-history.md), [NF / IR](../../docs/specs/nf-ir.md) and
[Diagnostics](../../docs/specs/diagnostics.md); the [routing table](../../docs/specs/README.md#routing)
names the sections.
Package naming does not change history/wire formats, diagnostic owners or measurement keys.
