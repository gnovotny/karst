<!--
Replaces, removes and inserts a section in every prompt file.
Test fixture for agent-prompt-compiler.test.ts. The protocols.md sections and the conversation.md
sections cannot be removed, so those files only replace and insert.
-->

<!-- section: core:completion -->

Fixture core replacement.

<!-- section: core:repair -->

<!-- section: core:fixture-insert; after: core:building -->

Fixture core insert.

<!-- section: program:targets -->

Fixture program replacement.

<!-- section: program:rules -->

<!-- section: program:fixture-insert; after: program:binding -->

Fixture program insert.

<!-- section: guidance:intro -->

Fixture guidance replacement.

<!-- section: guidance:design -->

<!-- section: guidance:fixture-insert; after: guidance:intro -->

Fixture guidance insert.

<!-- section: project:posture -->

Fixture project replacement.

<!-- section: project:styling; when: client -->

<!-- section: project:fixture-insert; after: project:facts -->

Fixture project insert.

<!-- section: outcomes:statuses -->

Fixture outcomes replacement.

<!-- section: outcomes:structure -->

<!-- section: outcomes:fixture-before; before: outcomes:targets -->

Fixture outcomes insert before.

<!-- section: outcomes:fixture-insert; after: outcomes:targets -->

Fixture outcomes insert.

<!-- section: protocols:patch; markdown -->

## patch

Fixture protocols replacement.

<!-- section: protocols:fixture-insert; after: protocols:source-edit -->

Fixture protocols insert.

<!-- section: conversation:unavailable-tools; when: exclusions -->

Fixture conversation replacement: this conversation cannot use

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

<!-- section: conversation:application-instructions -->

## Fixture application instructions

{{instructions}}

<!-- section: conversation:fixture-insert; after: conversation:unavailable-tools -->

Fixture conversation insert.
