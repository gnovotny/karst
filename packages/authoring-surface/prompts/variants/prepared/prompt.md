<!--
Starts with key references loaded: fewer lookups, longer prompt.
The solid footgun list, gaps-and-restrictions and design go in the prompt; other guidance is read on demand as in the default.
Hypothesis: fewer get_guidance calls before the first write, and no loss in result quality. Cost: about 13 KB more
prompt for every client-authoring conversation. Evidence: the guidance-fetches receipt of 2026-11-24 (22, 19 and 17
of 24 recorded runs fetched these).
-->

<!-- section: guidance:client -->

<!-- when: clientAuthoring, topic:catalog -->
- Catalog components, their names and props: topic catalog, section "directory".

<!-- when: clientAuthoring, topic:server-operations -->
- Server data: a page reads through a Router query and writes through an action. Topic
  server-operations, section "actions, queries and visible state".

<!-- when: clientAuthoring, topic:catalog -->
Example: a save is refused because `Modal` from `karst/catalog` does not resolve. Read topic catalog,
section "directory", import a component it lists, and save again.

<!-- when: clientAuthoring, topic:solid -->
Solid 2 differs from Solid 1 and React, and your priors come mostly from those. Topic solid's
section "What changed from 1.x (the AI footgun list)" is included here; do not retrieve it again.

<!-- when: clientAuthoring, topic:solid -->
<!-- include: solid "What changed from 1.x (the AI footgun list)" -->

<!-- when: clientAuthoring, topic:gaps-and-restrictions -->
Topic gaps-and-restrictions is included here: the forms Karst refuses and what to write instead. Do
not retrieve it again.

<!-- when: clientAuthoring, topic:gaps-and-restrictions -->
<!-- include: gaps-and-restrictions -->

<!-- section: guidance:design -->

<!-- when: clientAuthoring, topic:design -->
For a new application, a redesign or a page's look, follow topic design. Topic design is included
here; do not retrieve it again.

<!-- when: clientAuthoring, topic:themes -->
Before you set a color or choose a preset, read get_guidance topic themes: what each color
variable colors, the looks theme.preset takes, and how to design a scheme.

<!-- when: clientAuthoring, topic:design -->
<!-- include: design "Visual direction" -->

<!-- when: clientAuthoring, topic:design -->
<!-- include: design "Layout" -->

<!-- when: clientAuthoring, topic:design -->
<!-- include: design "Accessibility" -->

<!-- when: clientAuthoring, topic:design -->
<!-- include: design "Images" -->

<!-- when: clientAuthoring, topic:design -->
<!-- include: design "Theme colors" -->
