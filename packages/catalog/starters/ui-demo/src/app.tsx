// The pages and their layout are ported from the solid-ui documentation site's examples
// (https://github.com/stefan-karger/solid-ui). Every component comes from karst/catalog.
// solid-ui's licence:
//
//   MIT License
//
//   Copyright (c) 2023 shadcn
//   Copyright (c) 2023 Stefan E-K
//
//   Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
//   associated documentation files (the "Software"), to deal in the Software without restriction,
//   including without limitation the rights to use, copy, modify, merge, publish, distribute,
//   sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
//   furnished to do so, subject to the following conditions:
//
//   The above copyright notice and this permission notice shall be included in all copies or
//   substantial portions of the Software.
//
//   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT
//   NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
//   NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
//   DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT
//   OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

import "./app.css"

import type { JSX } from "@solidjs/web"
import { Errored, For, Show } from "solid-js"
import { Meta, Title } from "@solidjs/meta"
import { createRouter, defineRoute, intentPreload, useLocation } from "@solidjs/router"
import { Button, cn, colorMode, ErrorState, provideApp, setColorMode } from "karst/catalog"

import { app } from "./app-config"
import { Authentication } from "./authentication/index"
import { Cards } from "./cards/index"
import { Dashboard } from "./dashboard/index"
import { Box, Moon, Sun } from "@lucide/solid"
import { Mail } from "./mail/index"
import { Tasks } from "./tasks/index"

const EXAMPLES = [
  { name: "Mail", href: "/" },
  { name: "Dashboard", href: "/dashboard" },
  { name: "Cards", href: "/cards" },
  { name: "Tasks", href: "/tasks" },
  { name: "Authentication", href: "/authentication" }
]

// The page shell applies the mode before the app renders; the icons follow it through `dark:`.
function ModeToggle() {
  return (
    <Button
      variant="ghost"
      size="sm"
      class="w-9 px-0"
      onClick={() => setColorMode(colorMode() === "dark" ? "light" : "dark")}
    >
      <Sun class="size-5 dark:hidden" />
      <Moon class="hidden size-5 dark:block" />
      <span class="sr-only">Toggle theme</span>
    </Button>
  )
}

function Navbar() {
  return (
    <header class="sticky top-0 z-50 w-full border-b border-border/40 bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60 dark:border-border">
      <div class="flex h-14 items-center px-4">
        <a href="/" class="flex items-center space-x-2">
          <Box class="size-6" />
          <span class="font-bold">UI Demo</span>
        </a>
        <div class="flex flex-1 items-center justify-end">
          <ModeToggle />
        </div>
      </div>
    </header>
  )
}

function ExamplesNav() {
  const location = useLocation()

  return (
    <div class="mb-4 flex items-center overflow-x-auto">
      <For each={EXAMPLES}>
        {(example) => (
          <a
            href={example.href}
            class={cn(
              "flex h-7 items-center justify-center rounded-md px-4 text-center text-sm transition-colors hover:text-primary",
              location.pathname === example.href
                ? "bg-muted font-medium text-primary"
                : "text-muted-foreground"
            )}
          >
            {example.name}
          </a>
        )}
      </For>
    </div>
  )
}

function ExamplesLayout(props: { readonly children?: JSX.Element }) {
  return (
    <div class="mx-auto w-full border-border/40 min-[1800px]:max-w-[1536px] min-[1800px]:border-x dark:border-border">
      <Navbar />
      <div class="relative flex-1">
        <section class="mx-auto max-w-[1536px] px-4 py-6 md:px-8">
          <ExamplesNav />
          <div class="overflow-hidden rounded-[0.5rem] border bg-background shadow">
            <Errored fallback={(error, reset) => <ErrorState error={error()} onRetry={reset} />}>
              {props.children}
            </Errored>
          </div>
        </section>
      </div>
    </div>
  )
}

const Router = createRouter({
  preloadLinks: intentPreload(),
  routes: [
    defineRoute({ path: "/", component: Mail }),
    defineRoute({ path: "/dashboard", component: Dashboard }),
    defineRoute({ path: "/cards", component: Cards }),
    defineRoute({ path: "/tasks", component: Tasks }),
    defineRoute({ path: "/authentication", component: Authentication })
  ]
})

export default function App() {
  provideApp(app)
  return (
    <>
      <Title>{app.title ?? app.name ?? "Karst"}</Title>
      <Show when={app.description}>
        <Meta name="description" content={app.description} />
      </Show>
      <Router>{(props) => <ExamplesLayout>{props.children}</ExamplesLayout>}</Router>
    </>
  )
}
