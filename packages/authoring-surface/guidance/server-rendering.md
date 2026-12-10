# server-rendering — pages rendered on the server

These rendering rules apply to admitted ESM rendering paths. By default both hosts interpret project modules. A module's
`"use interpreter"` or `"use esm"` directive overrides both hosts. Interpreted SSR is deferred: with SSR on, each rendered
page and every module it renders needs `"use esm"`, or it refuses KST_EXECUTION_PROFILE_UNSUPPORTED `unsupported-projection`. Interpreted server
functions can serve an ESM rendering path.
Program content mounts in the browser after shell hydration.

Server rendering and hydration is managed. When the project enables server rendering, keep browser-only work in
component-owned `onSettled`/effect callbacks or established client-only boundaries. `Portal` omits its children on the
server; it does not render server-required content. Use `Loading` around async reads and `Errored` around fallible UI;
author their placement in the component tree. Request/user state belongs to an instance or context, not a shared module
singleton.

With opt-in `delivery.ssr: true`, a server-rendered parent can contain a hydrated interactive client island. An admitted
server-only update refreshes the server-owned region with Frames while the corresponding island keeps its browser owner
and local state. Keep browser-only behavior inside the island or a client-only boundary; a server refresh does not
replace the island's DOM.

With server rendering, each route component is a level. A route component without state, event handlers, context,
browser globals or calls that can't be followed (such as array methods) renders on the server (a server level); any
other runs in the browser (a client level). Links, `navigate()`, redirects and Back/Forward stream only the server
levels whose route or params changed; links do not preload levels. Layouts both routes share stay mounted, and their
islands keep state, focus and drafts. A newer navigation supersedes a pending one at once: its server render is
cancelled and its partial output replaced. That is normal, not an error; actions already sent still complete.

- Put shared chrome in a pathless layout route, `{ component: Shell, children: [...] }`, that renders `props.children`
  where the child route goes.
- Write route objects literally and declare route components as named components (`function Home() {…}` or
  `const Home = () => …`). An inline route component (`component: () => ...`), a route object with a spread (`...base`)
  or computed key, or a route whose component and layouts are all client levels makes the whole app render in the
  browser.
- Keep route components free of state and handlers; put interactivity in child components. Pass such a child only
  literal props (strings, numbers, booleans) and no JSX children, and let it read anything else itself, for example
  through its own query; otherwise its route component runs in the browser too.
- Navigation renders a server level again only when the params of its path (parent routes' included) or its search
  schema's output (a `search` property in its route object) change. Reading `useLocation`, `useSearchParams`,
  `useParams`, `useRouteMatches`, `props.location` or a child route's param through `props.params` makes it render again
  on every navigation.
- Authored `matchFilters` turn every route change into a document load.
- During navigation, an `Errored` inside a server component is server-only markup: it cannot catch a child route's error
  or a failed read. Such an error reloads the last completed page. To show it instead, wrap `props.children` in
  `Errored` inside a client layout route: a layout with state or an event handler, such as a reset button in the
  `Errored` fallback.

With `delivery.ssr` omitted or false, the same routes render in the browser and navigate without document loads.
