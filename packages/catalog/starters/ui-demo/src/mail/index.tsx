import { createSignal } from "solid-js"

import {
  Resizable,
  ResizableHandle,
  ResizablePanel,
  Separator,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  TextField,
  TextFieldInput,
  cn
} from "karst/catalog"

import { Archive, File, Inbox, MessagesSquare, RefreshCw, Send, ShoppingCart, Trash2, Users } from "@lucide/solid"
import { AccountSwitcher } from "./account-switcher"
import { MailDisplay } from "./mail-display"
import { MailList } from "./mail-list"
import { Nav } from "./nav"

export function Mail() {
  const [sizes, setSizes] = createSignal<number[]>([])

  // ResizablePanel reports collapse and expand from inside its own memo
  const [isCollapsed, setIsCollapsed] = createSignal(false, { ownedWrite: true })

  return (
    <Resizable sizes={sizes()} onSizesChange={setSizes}>
      <ResizablePanel
        initialSize={sizes()[0] ?? 0.2}
        minSize={0.1}
        maxSize={0.2}
        collapsible
        onCollapse={(e) => {
          setIsCollapsed(e === 0)
        }}
        onExpand={() => {
          setIsCollapsed(false)
        }}
        class={cn(isCollapsed() && "min-w-[50px] transition-all duration-300 ease-in-out")}
      >
        <AccountSwitcher isCollapsed={isCollapsed()} />
        <Separator />
        <Nav
          isCollapsed={isCollapsed()}
          links={[
            {
              title: "Inbox",
              label: "128",
              icon: Inbox,
              variant: "default"
            },
            {
              title: "Drafts",
              label: "9",
              icon: File,
              variant: "ghost"
            },
            {
              title: "Sent",
              label: "",
              icon: Send,
              variant: "ghost"
            },
            {
              title: "Trash",
              label: "23",
              icon: Trash2,
              variant: "ghost"
            },
            {
              title: "Archive",
              label: "",
              icon: Archive,
              variant: "ghost"
            }
          ]}
        />
        <Separator />
        <Nav
          isCollapsed={isCollapsed()}
          links={[
            {
              title: "Social",
              label: "972",
              icon: Users,
              variant: "ghost"
            },
            {
              title: "Updates",
              label: "342",
              icon: RefreshCw,
              variant: "ghost"
            },
            {
              title: "Forums",
              label: "128",
              icon: MessagesSquare,
              variant: "ghost"
            },
            {
              title: "Shopping",
              label: "8",
              icon: ShoppingCart,
              variant: "ghost"
            },
            {
              title: "Promotions",
              label: "21",
              icon: Archive,
              variant: "ghost"
            }
          ]}
        />
      </ResizablePanel>
      <ResizableHandle withHandle />
      <ResizablePanel initialSize={sizes()[1] ?? 0.4} minSize={0.3}>
        <Tabs defaultValue="all">
          <div class="flex items-center px-4 py-2">
            <h1 class="text-xl font-bold">Inbox</h1>
            <TabsList class="ml-auto">
              <TabsTrigger value="all" class="text-zinc-600 dark:text-zinc-200">
                All mail
              </TabsTrigger>
              <TabsTrigger value="unread" class="text-zinc-600 dark:text-zinc-200">
                Unread
              </TabsTrigger>
            </TabsList>
          </div>
          <Separator />
          <div class="p-4">
            <TextField class="relative">
              <svg
                xmlns="http://www.w3.org/2000/svg"
                class="absolute left-2 top-2.5 size-4 text-muted-foreground"
                viewBox="0 0 24 24"
              >
                <path
                  fill="none"
                  stroke="currentColor"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  stroke-width="2"
                  d="M3 10a7 7 0 1 0 14 0a7 7 0 1 0-14 0m18 11l-6-6"
                />
              </svg>
              <TextFieldInput class="pl-8" placeholder="Search" type="text" />
            </TextField>
          </div>
          <TabsContent value="all" class="m-0">
            <MailList type="all" />
          </TabsContent>
          <TabsContent value="unread" class="m-0">
            <MailList type="unread" />
          </TabsContent>
        </Tabs>
      </ResizablePanel>
      <ResizableHandle withHandle />
      <ResizablePanel initialSize={sizes()[2] ?? 0.4} minSize={0.3}>
        <MailDisplay />
      </ResizablePanel>
    </Resizable>
  )
}
