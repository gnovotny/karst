// The second held-out set's app: a store admin dashboard, not a starter and no card grid. Top
// navigation and a sidebar of links (icons inside the sidebar's), a page heading beside an invite
// dialog, and tabs holding a catalog Table of orders (sortable column headers, three hand-written
// rows with Edit and Delete row actions, pagination), a customer form (labelled fields, validation
// messages, a second "Name" field, a plain checkbox, Cancel and Save) and a team list rendered by
// a loop. Then the CRUD assembly over `customers` and a CountCard on the dashboard.

type Sources = readonly { readonly path: string; readonly source: string }[];

export const ADMIN_SOURCES: Sources = [
  {
    path: "src/app.tsx",
    source: `import { createRouter } from "@solidjs/router";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "karst/catalog";

import { CustomerForm } from "./customer-form";
import { InviteDialog } from "./invite-dialog";
import { OrdersTable } from "./orders-table";
import { SideNav } from "./side-nav";
import { TeamList } from "./team-list";
import { TopNav } from "./top-nav";

function Dashboard() {
  return (
    <div class="flex min-h-screen flex-col">
      <TopNav />
      <div class="flex flex-1">
        <SideNav />
        <main class="flex-1 space-y-6 p-6">
          <div class="flex items-center justify-between">
            <h1 class="text-2xl font-semibold">Dashboard</h1>
            <InviteDialog />
          </div>
          <Tabs defaultValue="orders" class="space-y-4">
            <TabsList>
              <TabsTrigger value="orders">Orders</TabsTrigger>
              <TabsTrigger value="customer">New customer</TabsTrigger>
              <TabsTrigger value="team">Team</TabsTrigger>
              <TabsTrigger value="reports" disabled>
                Reports
              </TabsTrigger>
            </TabsList>
            <TabsContent value="orders">
              <OrdersTable />
            </TabsContent>
            <TabsContent value="customer">
              <CustomerForm />
            </TabsContent>
            <TabsContent value="team">
              <TeamList />
            </TabsContent>
          </Tabs>
        </main>
      </div>
    </div>
  );
}

const Router = createRouter({ routes: [{ path: "/", component: Dashboard }] });

export default function App() {
  return <Router>{(props) => props.children}</Router>;
}
`,
  },
  {
    path: "src/icons.tsx",
    source: `import type { ComponentProps } from "@solidjs/web";

type IconProps = ComponentProps<"svg">;

export function IconHome(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" {...props}>
      <path d="M3 10l9-7 9 7v10a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" />
    </svg>
  );
}

export function IconCart(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" {...props}>
      <path d="M3 3h2l2.4 12.2a2 2 0 0 0 2 1.8h7.7a2 2 0 0 0 2-1.6L21 8H6" />
    </svg>
  );
}

export function IconUsers(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" {...props}>
      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z" />
    </svg>
  );
}

export function IconBadge(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" {...props}>
      <path d="M12 2l3 6 6 1-4.5 4.5L18 20l-6-3-6 3 1.5-6.5L3 9l6-1z" />
    </svg>
  );
}

export function IconSort(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" {...props}>
      <path d="M7 15l5 5 5-5M7 9l5-5 5 5" />
    </svg>
  );
}
`,
  },
  {
    path: "src/top-nav.tsx",
    source: `import { Button } from "karst/catalog";

export function TopNav() {
  return (
    <header class="flex h-14 items-center gap-6 border-b px-6">
      <a href="/" class="font-semibold">
        Acme Store
      </a>
      <nav class="flex items-center gap-4 text-sm">
        <a href="/" class="font-medium">
          Overview
        </a>
        <a href="/" class="text-muted-foreground">
          Orders
        </a>
        <a href="/" class="text-muted-foreground">
          Products
        </a>
        <a href="/" class="text-muted-foreground">
          Settings
        </a>
      </nav>
      <Button variant="ghost" size="sm" class="ml-auto">
        Sign out
      </Button>
    </header>
  );
}
`,
  },
  {
    path: "src/side-nav.tsx",
    source: `import { Button } from "karst/catalog";

import { IconBadge, IconCart, IconHome, IconUsers } from "./icons";

export function SideNav() {
  return (
    <aside class="flex w-56 flex-col justify-between border-r bg-muted/40 p-4">
      <nav class="grid gap-1 text-sm">
        <a href="/" class="flex items-center gap-2 rounded-md px-3 py-2 font-medium">
          <IconHome class="size-4 text-muted-foreground" />
          Dashboard
        </a>
        <a href="/" class="flex items-center gap-2 rounded-md px-3 py-2">
          <IconCart class="size-4 text-muted-foreground" />
          Orders
        </a>
        <a href="/" class="flex items-center gap-2 rounded-md px-3 py-2">
          <IconUsers class="size-4 text-muted-foreground" />
          Customers
        </a>
        <a href="/" class="flex items-center gap-2 rounded-md px-3 py-2">
          <IconBadge class="size-4 text-muted-foreground" />
          Team
        </a>
      </nav>
      <section class="grid gap-2 rounded-md border p-3 text-sm">
        <p class="text-muted-foreground">Questions about an order?</p>
        <Button variant="outline" size="sm">
          Contact support
        </Button>
      </section>
    </aside>
  );
}
`,
  },
  {
    path: "src/invite-dialog.tsx",
    source: `import { createSignal } from "solid-js";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  TextField,
  TextFieldInput,
  TextFieldLabel,
} from "karst/catalog";

export function InviteDialog() {
  const [open, setOpen] = createSignal(false);
  return (
    <Dialog open={open()} onOpenChange={setOpen}>
      <DialogTrigger as={Button} variant="outline">
        Invite member
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Invite a member</DialogTitle>
          <DialogDescription>They get an email with a link to join the store.</DialogDescription>
        </DialogHeader>
        <TextField>
          <TextFieldLabel>Work email</TextFieldLabel>
          <TextFieldInput type="email" placeholder="name@company.com" />
        </TextField>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button onClick={() => setOpen(false)}>Send invite</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
`,
  },
  {
    path: "src/orders-table.tsx",
    source: `import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "karst/catalog";

import { IconSort } from "./icons";

export function OrdersTable() {
  return (
    <Card>
      <CardHeader class="flex flex-row items-center justify-between">
        <div>
          <CardTitle>Recent orders</CardTitle>
          <CardDescription>The last three orders placed in the store</CardDescription>
        </div>
        <Button variant="outline" size="sm">
          Export
        </Button>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>
                <Button variant="ghost" size="sm">
                  Order
                  <IconSort class="ml-2 size-4" />
                </Button>
              </TableHead>
              <TableHead>
                <Button variant="ghost" size="sm">
                  Customer
                  <IconSort class="ml-2 size-4" />
                </Button>
              </TableHead>
              <TableHead>
                <Button variant="ghost" size="sm">
                  Status
                  <IconSort class="ml-2 size-4" />
                </Button>
              </TableHead>
              <TableHead class="text-right">Total</TableHead>
              <TableHead class="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow>
              <TableCell class="font-medium">#1042</TableCell>
              <TableCell>Sam Rivera</TableCell>
              <TableCell>
                <Badge variant="secondary">Paid</Badge>
              </TableCell>
              <TableCell class="text-right">$250.00</TableCell>
              <TableCell class="text-right">
                <Button variant="ghost" size="sm">
                  Edit
                </Button>
                <Button variant="ghost" size="sm">
                  Delete
                </Button>
              </TableCell>
            </TableRow>
            <TableRow>
              <TableCell class="font-medium">#1043</TableCell>
              <TableCell>Priya Natarajan</TableCell>
              <TableCell>
                <Badge variant="outline">Pending</Badge>
              </TableCell>
              <TableCell class="text-right">$1,180.50</TableCell>
              <TableCell class="text-right">
                <Button variant="ghost" size="sm">
                  Edit
                </Button>
                <Button variant="ghost" size="sm">
                  Delete
                </Button>
              </TableCell>
            </TableRow>
            <TableRow>
              <TableCell class="font-medium">#1044</TableCell>
              <TableCell>Jonas Becker</TableCell>
              <TableCell>
                <Badge variant="outline">Refunded</Badge>
              </TableCell>
              <TableCell class="text-right">$75.00</TableCell>
              <TableCell class="text-right">
                <Button variant="ghost" size="sm">
                  Edit
                </Button>
                <Button variant="ghost" size="sm">
                  Delete
                </Button>
              </TableCell>
            </TableRow>
          </TableBody>
          <TableCaption>Showing 3 of 24 orders</TableCaption>
        </Table>
        <div class="flex justify-end gap-2 pt-4">
          <Button variant="outline" size="sm" disabled>
            Previous
          </Button>
          <Button variant="outline" size="sm">
            Next
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
`,
  },
  {
    path: "src/customer-form.tsx",
    source: `import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  TextField,
  TextFieldDescription,
  TextFieldErrorMessage,
  TextFieldInput,
  TextFieldLabel,
} from "karst/catalog";

export function CustomerForm() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>New customer</CardTitle>
        <CardDescription>Add a customer who ordered by phone</CardDescription>
      </CardHeader>
      <CardContent>
        <form class="grid gap-4">
          <TextField>
            <TextFieldLabel>Name</TextFieldLabel>
            <TextFieldInput placeholder="Ada Lovelace" required />
            <TextFieldErrorMessage>Name is required</TextFieldErrorMessage>
          </TextField>
          <TextField>
            <TextFieldLabel>Email</TextFieldLabel>
            <TextFieldInput type="email" placeholder="ada@example.com" />
            <TextFieldErrorMessage>Enter a valid email address</TextFieldErrorMessage>
          </TextField>
          <TextField>
            <TextFieldLabel>Phone</TextFieldLabel>
            <TextFieldInput type="tel" />
            <TextFieldDescription>Only for questions about a delivery</TextFieldDescription>
          </TextField>
          <fieldset class="grid gap-3 rounded-md border p-4">
            <legend class="px-1 text-sm font-medium">Shipping address</legend>
            <TextField>
              <TextFieldLabel>Name</TextFieldLabel>
              <TextFieldInput placeholder="Who receives the parcel" />
            </TextField>
            <TextField>
              <TextFieldLabel>Street</TextFieldLabel>
              <TextFieldInput />
            </TextField>
            <TextField>
              <TextFieldLabel>City</TextFieldLabel>
              <TextFieldInput />
            </TextField>
          </fieldset>
          <label class="flex items-center gap-2 text-sm">
            <input type="checkbox" />
            Subscribe to the newsletter
          </label>
        </form>
      </CardContent>
      <CardFooter class="justify-end gap-2">
        <Button variant="outline">Cancel</Button>
        <Button type="submit">Save customer</Button>
      </CardFooter>
    </Card>
  );
}
`,
  },
  {
    path: "src/team-list.tsx",
    source: `import { For } from "solid-js";
import { Button } from "karst/catalog";

const TEAM = [
  { name: "Dana Lee", role: "Owner" },
  { name: "Omar Haddad", role: "Support" },
  { name: "Mei Chen", role: "Fulfilment" },
];

export function TeamList() {
  return (
    <section class="space-y-3">
      <h2 class="text-lg font-semibold">Team</h2>
      <ul class="divide-y rounded-md border">
        <For each={TEAM}>
          {(member) => (
            <li class="flex items-center justify-between p-3">
              <div>
                <p class="font-medium">{member.name}</p>
                <p class="text-sm text-muted-foreground">{member.role}</p>
              </div>
              <Button variant="ghost" size="sm">
                Edit
              </Button>
            </li>
          )}
        </For>
      </ul>
      <Button>Add teammate</Button>
    </section>
  );
}
`,
  },
];

/** The admin app's writes: the CRUD assembly over `customers`, then one CountCard on the dashboard. */
export const ADMIN_WRITES: readonly (readonly object[])[] = [
  [
    {
      kind: "assembly.create",
      blueprint: "CRUD",
      params: {
        collection: "customers",
        fields: [
          { name: "name", type: "text", required: true },
          { name: "email", type: "text", required: true },
          { name: "plan", type: "enum", values: ["free", "pro"], required: true },
        ],
        titleField: "name",
      },
    },
  ],
  [
    {
      kind: "instance.create",
      template: { library: "CountCard" },
      fills: {
        collection: { kind: "literal", value: "customers" },
        label: { kind: "literal", value: "Total customers" },
      },
      placement: {
        kind: "jsx",
        parent: { kind: "component", path: "src/app.tsx", name: "Dashboard" },
        placement: { kind: "last" },
      },
    },
  ],
];
