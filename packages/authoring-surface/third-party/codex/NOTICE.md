# OpenAI Codex patch language

Karst adapts OpenAI Codex's apply_patch instructions with a TypeScript project example, and
adapts its patch parsing, sequence matching and default newline reconstruction in TypeScript. Karst applies these edits
to an atomic project draft and enforces its selected source paths and resource bounds.

Source: https://github.com/openai/codex/tree/2b59d92dbdd69fc600ed95250867d305942912e1

Upstream files: `codex-rs/core/gpt_5_2_prompt.md`, `codex-rs/apply-patch/src/`, and
`codex-rs/core/assets/tools/apply_patch.lark`.

The provider generation grammar is adapted in `src/patch-input-grammar.ts` with the existing
mode extension and empty Add File bodies. Its Apache-licensed upstream source constrains
generation; the host parser remains authoritative.

Copyright OpenAI. Licensed under the Apache License, Version 2.0; see the adjacent LICENSE.
