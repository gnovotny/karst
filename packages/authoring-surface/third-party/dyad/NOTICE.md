# Dyad prompt text

Karst copies two passages of Dyad's prompt text verbatim: into `prompts/core.md`, section `core:identity` (blank lines
around lists in user-visible responses), and into section `core:building` of the `hand-written` and `templates-first`
variants (check whether the request is already implemented).

Source: https://github.com/dyad-sh/dyad/tree/bc4f2af5c873

Upstream files: `src/prompts/chat_markdown_prompt.ts` (line 1) and `src/prompts/local_agent_prompt.ts` (line 120).
Both lie outside `src/pro/`, so they are Apache-2.0 under the upstream LICENSE. Nothing from `src/pro/` is copied.

Upstream NOTICE: "Dyad. Copyright (c) Dyad contributors." Licensed under the Apache License, Version 2.0; see the
adjacent LICENSE.
