import { catalogEntry } from "../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    Motion: {
      description:
        "Animatable HTML or SVG element: `Motion.div`, `Motion.li`, `Motion.svg` and every other intrinsic tag.",
      guidance:
        'Render `<Motion.li>` (or another tag) in place of the plain element; other props pass through to it. `initial` sets the start style, `animate` the target and `transition` the timing, for example `{ duration: 0.3 }` or `{ type: "spring" }`; changing `animate` animates to the new target. `hover`, `press`, `focus` and `inView` are targets applied while that gesture is active. `exit` animates removal and needs a Presence ancestor. `variants` names targets so `initial`, `animate` and gesture props can take a variant name. `drag` (`true`, `"x"` or `"y"`) makes the element draggable within optional `dragConstraints`; `layout` animates position changes. Targets use camelCase CSS properties and transform shorthands such as `x`, `y`, `scale` and `rotate`.',
      relatedExports: ["Presence", "MotionConfig"],
    },
    MotionConfig: {
      description:
        "Default transition and reduced-motion setting for every Motion element beneath it.",
      guidance:
        'Wrap an application or subtree. Set `reducedMotion="user"` to follow the user\'s prefers-reduced-motion setting, which applies movement instantly and keeps fades. `transition` is the default for descendants without their own; nested configs override only the props they set.',
      relatedEntries: ["family/motion"],
      section: "Overlays and feedback",
    },
    Presence: {
      description: "Keeps removed Motion children mounted until their `exit` animation finishes.",
      guidance:
        "Wrap the Show, For or conditional expression whose children enter and leave. Each Motion inside with an `exit` target animates out before removal. `exitBeforeEnter` holds the incoming child until the outgoing one has left; it renders only the first child, so give it one element. `initial={false}` skips the enter animation of children present on the first render.",
      relatedEntries: ["family/motion"],
      section: "Overlays and feedback",
    },
  },
  family: {
    id: "family/motion",
    title: "Motion",
    root: "Motion",
    members: [
      {
        exportName: "Motion",
      },
    ],
    description:
      "Declarative animation for elements: enter, update and exit animations, gesture states, drag, layout movement and scroll-linked values.",
    guidance:
      "Use `Motion.<tag>` for any element that animates. Wrap conditionally rendered Motion elements in Presence to animate their exit. Use the `motion` ref factory to animate an element rendered by another component, and createMotionValue, createTransform, createSpring and useScroll for values that change every frame.",
    section: "Overlays and feedback",
  },
  example: `import { Motion } from "karst/catalog";

export function MotionExample() {
  return (
    <Motion.section
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      hover={{ scale: 1.05 }}
      transition={{ duration: 0.3 }}
      class="rounded-md border p-4"
    >
      Welcome back
    </Motion.section>
  );
}
`,
  probe: {
    text: "Welcome back",
  },
});
