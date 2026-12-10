/**
 * Adapted from Solid UI's component Usage sections and date-picker/sheet demos,
 * stefan-karger/solid-ui@21ba4fa59b775a8bf9ee8249883de34aba1cf807 (MIT).
 * Attribution: ../solid/NOTICE.md. These are teaching source, not runtime imports.
 */
import { catalogEntries } from "./catalog-entries.gen";
import { catalogFamilyExamples, catalogFamilyProbes } from "./catalog-entry";
export type { SolidCatalogFamilyProbe } from "./catalog-entry";

export const solidCatalogFamilyExamples = catalogFamilyExamples(catalogEntries);
export const solidCatalogFamilyProbes = catalogFamilyProbes(catalogEntries);

export const solidCatalogUsageFragments = Object.freeze([
  'import { Button } from "karst/catalog";\n\n<Button variant="secondary">Continue</Button>',
  'import { Button, Dialog, DialogTrigger, DialogContent, DialogTitle, DialogDescription } from "karst/catalog";\n\n<Dialog>\n  <DialogTrigger as={Button}>Open details</DialogTrigger>\n  <DialogContent>\n    <DialogTitle>Details</DialogTitle>\n    <DialogDescription>Additional information.</DialogDescription>\n  </DialogContent>\n</Dialog>',
  `import { Button, createForm, Form, FormischField, FieldGroup, FormTextField, FormTextArea, reset, v } from "karst/catalog";

const MessageSchema = v.object({
  email: v.pipe(v.string(), v.nonEmpty("Email is required"), v.email("Enter a valid email")),
  message: v.pipe(v.string(), v.nonEmpty("Message is required")),
});

export function MessageForm(props: { send(value: v.InferOutput<typeof MessageSchema>): Promise<void> }) {
  const form = createForm({ schema: MessageSchema });
  return <Form of={form} onSubmit={async value => { await props.send(value); reset(form); }}>
    <FieldGroup>
      <FormischField of={form} path={["email"]}>{field => <FormTextField field={field} label="Email" type="email" />}</FormischField>
      <FormischField of={form} path={["message"]}>{field => <FormTextArea field={field} label="Message" rows={4} />}</FormischField>
    </FieldGroup>
    <Button type="submit">Send</Button>
  </Form>;
}`,
  'import { Button } from "karst/catalog";\nimport { Bell } from "@lucide/solid";\n\n<Button variant="secondary"><Bell class="size-4" />Notifications</Button>',
]);
