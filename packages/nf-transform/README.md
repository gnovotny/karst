# @karst/nf-transform

TypeScript/JSX normalization, canonical printing, project transformations and structural NF edits.
Shared representation, validation, codecs and identities belong to `@karst/nf-core`.

The root exports source tooling. Narrow entry points include `/normalize-source`, `/print`, `/project`,
`/project-correspondence`, `/nf-operations`, `/style-dependency`,
`/styled-project-hash`, `/final-normalized-project-codecs`, `/proto` and test helpers under `/testing`.
TypeScript fixtures remain excluded from package typechecking. Interpreter use is test-only.

The normative contracts are [IR](../../docs/specs/nf-ir.md) §§2–3 and
[rederive](../../docs/specs/nf-ir.md) §§4.1/6. Package moves preserve NF syntax, canonical round
trips, source comments, content-hash domains, diagnostics and structural edit behavior.
