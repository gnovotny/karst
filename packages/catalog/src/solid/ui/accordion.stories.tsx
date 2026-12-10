import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "./accordion";

const meta = { title: "Catalog/Accordion" } satisfies Meta;

export default meta;

/** One item open, two closed, one disabled; open or close an item to see the height motion. */
export const States: StoryObj<typeof meta> = {
  render: () => (
    <div class="w-96 p-6">
      <Accordion multiple={false} collapsible defaultValue={["shipping"]}>
        <AccordionItem value="shipping">
          <AccordionTrigger>Shipping</AccordionTrigger>
          <AccordionContent>Orders ship within two business days.</AccordionContent>
        </AccordionItem>
        <AccordionItem value="returns">
          <AccordionTrigger>Returns</AccordionTrigger>
          <AccordionContent>Return any item within 30 days for a full refund.</AccordionContent>
        </AccordionItem>
        <AccordionItem value="warranty">
          <AccordionTrigger>Warranty</AccordionTrigger>
          <AccordionContent>Every device carries a two-year warranty.</AccordionContent>
        </AccordionItem>
        <AccordionItem value="archived" disabled>
          <AccordionTrigger>Archived</AccordionTrigger>
          <AccordionContent>Not available.</AccordionContent>
        </AccordionItem>
      </Accordion>
    </div>
  ),
};
