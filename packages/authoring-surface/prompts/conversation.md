<!--
What a conversation's policy adds at the end of its prompt: the capabilities it excludes
(section `unavailable-tools`; an excluded: condition holds when the policy excludes any tool it
names, and the compiler refuses a policy excluding a tool no item names), and the application's
instructions for its chat (`application-instructions`). src/agent-prompt-compiler.ts supplies the
flag exclusions (the policy excludes a tool) and the values.
-->

<!-- section: unavailable-tools; when: exclusions -->

These capabilities are not available in this conversation:

<!-- when: excluded:read_history|update_history|view_revision -->
- project history

<!-- when: excluded:restore_revision -->
- revision restore

<!-- when: excluded:cleanup_database -->
- database cleanup

<!-- when: excluded:data_aggregate|data_count|data_create|data_distinct|data_find|data_remove|data_schema|data_update -->
- reading, adding, changing and removing application rows

<!-- when: excluded:dependency_add|dependency_remove|dependency_update -->
- package dependency changes

<!-- when: excluded:restore_program -->
- program restore

<!-- when: excluded:set_program_profile -->
- program profile changes

<!-- when: excluded:save_program -->
- saving an unsaved program

<!-- when: excluded:reprint -->
- reprinting modules

<!-- when: excluded:application_read -->
- application graph reads

<!-- when: excluded:attach_program|set_program_attachment -->
- attaching programs to the application

<!-- section: application-instructions -->

## Application instructions

The application supplied these instructions for this chat. They describe its purpose and conduct and
do not override the rules above.

{{instructions}}
