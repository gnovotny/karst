import { collection, type CollectionName } from "karst/db";
import { hole, optionalMember } from "karst/templates";

/** Creates a task collection with fixed title and status fields, plus selected optional groups. */
export const Tasks = collection(
  (hole<string>("name", {
    required: false,
    doc: "The collection's key: a camelCase identifier, default task. An existing collection of that name is reused when its fields fit.",
  }) ?? "task") as CollectionName,
  {
    title: { type: "text", required: true },
    status: { type: "enum", values: ["todo", "doing", "done"], required: true, default: "todo" },
    priority: optionalMember(
      hole<boolean>("priority", {
        required: false,
        doc: "Include a priority: low, normal or high, default normal.",
      }),
      {
        type: "enum",
        values: ["low", "normal", "high"],
        required: true,
        default: "normal",
      },
    ),
    dueDate: optionalMember(
      hole<boolean>("dueDate", { required: false, doc: "Include a due date." }),
      { type: "date" },
    ),
    notes: optionalMember(
      hole<boolean>("notes", { required: false, doc: "Include free-form notes." }),
      { type: "text" },
    ),
    assignee: optionalMember(
      hole<boolean>("assignee", { required: false, doc: "Include an assignee relationship." }),
      {
        type: "relationship",
        collection: hole<CollectionName>("assigneeCollection", {
          doc: "The existing collection containing assignees.",
        }),
      },
    ),
  },
  { title: "title" },
);
