<!--
Replaces guidance:client with includes of the three guidance reads most runs make.
Test fixture for agent-prompt-compiler.test.ts: the include line. Its guidance (guidance/solid.md)
replaces the footgun section, so the include shows it reads the set's guidance, not the default's.
-->

<!-- section: guidance:client -->

<!-- when: clientAuthoring -->
Fixture client: the following is included.

<!-- when: clientAuthoring, topic:solid -->
<!-- include: solid "What changed from 1.x (the AI footgun list)" -->

<!-- when: clientAuthoring, topic:gaps-and-restrictions -->
<!-- include: gaps-and-restrictions -->

<!-- when: clientAuthoring, topic:design -->
<!-- include: design -->

<!-- when: clientAuthoring -->
Fixture after: text after the includes.
