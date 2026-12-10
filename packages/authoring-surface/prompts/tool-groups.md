<!--
Tool groups: the tools a conversation declares only once load_tools loads their group, one section
per group. The section line names the group and lists its members after `; tools: `, separated by
`|`; the section's one paragraph is the group's summary, which load_tools' description shows beside
its members. scripts/gen-prompt-fragments.mjs compiles this file into TOOL_GROUPS in
src/prompt-fragments.gen.ts; src/tool-groups.ts builds load_tools from it. A tool is in at most one
group; load_tools and recover_write are in none. README.md describes the format.
-->

<!-- section: data; tools: data_schema|data_find|data_count|data_distinct|data_aggregate|data_create|data_update|data_remove -->

Read or change the rows saved in the project's collections; updates and deletes ask the person.

<!-- section: history; tools: read_history|view_revision|restore_revision|update_history -->

Read and annotate the project's revision history, view an earlier revision, or restore one as the
new latest revision.

<!-- section: template-instances; tools: assembly_list|assembly_read|template_instance_list|template_instance_read -->

Inspect the template instances and assemblies already in the source: their records, parts and
status.

<!-- section: dependencies; tools: dependency_add|dependency_remove|dependency_update -->

Add, remove or update npm packages in package.json.

<!-- section: programs-admin; tools: restore_program|set_program_profile -->

Restore an earlier revision of a program as its new head, or set or clear a saved program's profile
override.

<!-- section: reprint; tools: reprint -->

Rewrite modules as the canonical print of the accepted project: every required import, canonical
layout and spelling.

<!-- section: cleanup-database; tools: cleanup_database -->

Request deletion of the values a removed field, or the table and rows a removed collection, still
retains in the database.

<!-- section: server-failures; tools: read_server_failures -->

Read why a server function or HTTP entry failed: the error text its caller never sees.
