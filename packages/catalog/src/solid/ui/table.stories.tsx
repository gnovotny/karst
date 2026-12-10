import { For } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";

import { Checkbox } from "./checkbox";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "./table";

const meta = { title: "Catalog/Table" } satisfies Meta;

export default meta;

const INVOICES = [
  { id: "INV-1042", customer: "Sam Rivera", status: "Paid", amount: "$250.00" },
  { id: "INV-1043", customer: "Priya Natarajan", status: "Pending", amount: "$1,180.50" },
  { id: "INV-1044", customer: "Jonas Becker", status: "Overdue", amount: "$75.00" },
  { id: "INV-1045", customer: "Aiko Tanaka", status: "Paid", amount: "$420.00" },
];

/** Header, body, a selected row, a footer total and a caption. */
export const Invoices: StoryObj<typeof meta> = {
  render: () => (
    <div class="flex max-w-xl flex-col gap-6 p-6">
      <Table>
        <TableCaption>Invoices issued in November.</TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead class="w-8">
              <Checkbox aria-label="Select all invoices" />
            </TableHead>
            <TableHead>Invoice</TableHead>
            <TableHead>Customer</TableHead>
            <TableHead>Status</TableHead>
            <TableHead class="text-right">Amount</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <For each={INVOICES}>
            {(invoice, index) => (
              <TableRow data-state={index() === 1 ? "selected" : undefined}>
                <TableCell>
                  <Checkbox aria-label={`Select ${invoice.id}`} checked={index() === 1} />
                </TableCell>
                <TableCell class="font-medium">{invoice.id}</TableCell>
                <TableCell>{invoice.customer}</TableCell>
                <TableCell>{invoice.status}</TableCell>
                <TableCell class="text-right tabular-nums">{invoice.amount}</TableCell>
              </TableRow>
            )}
          </For>
        </TableBody>
        <TableFooter>
          <TableRow>
            <TableCell colspan={4}>Total</TableCell>
            <TableCell class="text-right tabular-nums">$1,925.50</TableCell>
          </TableRow>
        </TableFooter>
      </Table>
    </div>
  ),
};

/** A narrow container: the table scrolls sideways instead of squeezing its columns. */
export const Narrow: StoryObj<typeof meta> = {
  render: () => (
    <div class="w-72 p-6">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Invoice</TableHead>
            <TableHead>Customer</TableHead>
            <TableHead>Status</TableHead>
            <TableHead class="text-right">Amount</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <For each={INVOICES}>
            {(invoice) => (
              <TableRow>
                <TableCell class="whitespace-nowrap">{invoice.id}</TableCell>
                <TableCell class="whitespace-nowrap">{invoice.customer}</TableCell>
                <TableCell>{invoice.status}</TableCell>
                <TableCell class="text-right tabular-nums">{invoice.amount}</TableCell>
              </TableRow>
            )}
          </For>
        </TableBody>
      </Table>
    </div>
  ),
};
