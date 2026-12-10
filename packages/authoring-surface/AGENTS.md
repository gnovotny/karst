# packages/authoring-surface

## Prompt authoring

Edit product-agent instructions, examples, ordering, and retrieval guidance as ordinary source
within the task. A product agent reads its compiled system prompt plus what it fetches with
`get_guidance`, so the prompt points at guidance rather than embedding it. Read the compiled prompt
when editing either one, or when diagnosing what an agent was told:

- `tools/agent-prompt-export` renders the real one with an inventory of its sources.
- A project keeps each prompt it sent under `.karst/logs/agent-prompts/`, named on the
  `agent attached` line of `logs/activity.log`.

Verify the rendered prompt's factual claims and examples. Escalate changes to actual authority or
product requirements, not wording alone. Exact prompt delivery means preserving the current
compiled bytes, not freezing old prose.

## Guidance style

Applies to the prompt sources and `guidance/*.md`. Load the `writing-for-agents` skill first when
your CLI has it.

- A topic holds only what is specific to it. Material valid for every project type goes in its own
  topic: a generic rule inside the `programs` topic is unreachable for a plain ESM
  project.
- State facts and let the product agent decide the design. Pair a tool fact with a checkable
  completion criterion ("every static page you created is reachable by links starting at `/`").
  The prescription "keep the landing component at `/` and add the app at its own path" left a CRM
  at `/contacts` behind the starter page, where the user could not find it.
- Prefer cutting text that duplicates the always-loaded prompt over adding text; the guidance is
  already too long.
