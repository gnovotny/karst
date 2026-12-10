<!--
When to retrieve which guidance (sections `guidance:<section>`, in a prompt that grants
get_guidance): the prompt carries these pointers instead of the guidance, and the agent reads a
section on demand. Section client lists what a client edit may need. A topic: condition holds
when the deployment serves the topic. clientAuthoring is the composition's client authoring;
clientGuidance holds when it does and the deployment serves solid, gaps-and-restrictions or catalog
(src/agent-project-guidance.ts). Every quoted section name must be a section the topic serves
(scripts/gen-prompt-fragments.mjs checks them).
-->

<!-- section: intro -->

## Guidance

Read the get_guidance section for the work at hand.

<!-- section: client-data -->

<!-- when: role=project, clientAuthoring, topic:data, topic:server-operations -->
Records the person adds, edits or deletes live in a collection, scaffolded or from
collection.create. Before you hand-write a page that reads or writes records, read topic data,
section "collection schema and durable operations", and topic server-operations, section "actions,
queries and visible state". Done when every record the person can change lives in a collection.

<!-- when: role=program, clientAuthoring, topic:data, topic:server-operations -->
Records the person adds, edits or deletes live in a collection. For such an app, read topic data,
section "collection schema and durable operations", and topic server-operations, section "actions,
queries and visible state", before you write the pages that use them. Done when every record the
person can change lives in a collection.

<!-- section: client-intro -->

<!-- when: role=project, clientGuidance -->
Write client (Solid) source for the parts you finish by hand. Read a section below on demand: when
you are unsure of its subject, or when a save is refused over it.

<!-- when: role=program, clientGuidance -->
Write client (Solid) source straight from the request. Read a section below on demand: when you are
unsure of its subject, or when a save is refused over it.

<!-- section: client -->

<!-- when: clientAuthoring, topic:solid -->
- Solid 2 APIs, which differ from Solid 1 and React: topic solid, section "What changed from 1.x
  (the AI footgun list)".

<!-- when: clientAuthoring, topic:gaps-and-restrictions -->
- Forms Karst refuses and what to write instead: topic gaps-and-restrictions.

<!-- when: clientAuthoring, topic:catalog -->
- Catalog components, their names and props: topic catalog, section "directory".

<!-- when: clientAuthoring, topic:server-operations -->
- Server data: a page reads through a Router query and writes through an action. Topic
  server-operations, section "actions, queries and visible state".

<!-- when: clientAuthoring, topic:catalog -->
Example: a save is refused because `Modal` from `karst/catalog` does not resolve. Read topic catalog,
section "directory", import a component it lists, and save again.

<!-- section: solid -->

<!-- when: clientAuthoring, topic:solid -->
Topic solid sections:

<!-- when: clientAuthoring, topic:solid -->
- State: sections "Signals & memos", "Effects", "Stores", "Props"
- Data: sections "Async", "Actions & optimistic"
- Markup: sections "Control-flow components", "Context, components, lazy", "DOM elements, refs, and
  classes"
- Application: sections "Routing and page navigation", "Environment variables"

<!-- section: design -->

<!-- when: clientAuthoring, topic:design -->
For a new application or a redesign, call get_guidance with topic design and no section. For one
change to a page's look, pass one section: "Visual direction", "Layout", "Accessibility", "Images"
or "Theme colors".

<!-- section: server-rendering -->

<!-- when: clientAuthoring, topic:server-rendering -->
When the project enables server rendering, read topic server-rendering.

<!-- section: programs -->

<!-- when: role=program, topic:programs -->
Topic programs answers, by section:

<!-- when: role=program, topic:programs -->
- What a program module may import: sections "Imports", "Discover what to import"
- Its entry and where it renders: sections "Mounting a program"
- Its server functions: sections "Server functions"
- What a save does to running mounts: sections "After a save"

<!-- when: role=program, topic:programs -->
Program IDs in its examples, such as order-summary, are illustrative; use this conversation's
Program ID.

<!-- section: catalog -->

<!-- when: topic:catalog -->
For catalog composition use {"topic":"catalog","section":"family/dialog"}; for one component's props
use {"topic":"catalog","section":"component/dialog-content"}. Escalate to an explicit /full section
only when the focused API is insufficient.

<!-- section: server-operations -->

<!-- when: topic:server-operations -->
For server functions, actions, HTTP route handlers or secrets, read topic server-operations by its
relevant section on demand: when you are unsure of the form, or when such a save is refused. Topic
gaps-and-restrictions applies to that source too.

<!-- section: data -->

<!-- when: topic:data -->
For collections and durable data, read topic data on demand: when you are unsure of a shape, or when
a data call is refused. Sections: "collection schema and durable operations", "explicit
relationships and aggregates", "counters and guarded updates", "grouped writes", "starting data",
"shape changes".
