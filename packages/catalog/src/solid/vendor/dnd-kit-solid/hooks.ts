// Solid 2 port of @dnd-kit/solid@0.5.3 (MIT, see LICENSE): core/hooks/useInstance.ts,
// useDragOperation.ts, useDragDropMonitor.ts, core/draggable/useDraggable.ts,
// core/droppable/useDroppable.ts and sortable/useSortable.ts.
//
// Port notes:
// - Every single-argument `createEffect` is split: the compute reads the inputs (that is what
//   tracks), the apply assigns them to the dnd-kit instance and returns the cleanup that
//   `onCleanup` registered inside the effect in Solid 1.
// - `on(deps, fn)` -> the deps are the compute. `batch` here is @dnd-kit/state's (preact), kept.
// - Element signals are written from ref callbacks, which run outside an owned scope.
// - `process.env.NODE_ENV` (a bundler define Karst's runtime does not supply) is dropped with its
//   dev-only warning.
import type { Data, DragDropEventHandlers } from "@dnd-kit/abstract";
import {
  Draggable,
  Droppable,
  type DragDropManager,
  type DraggableInput,
  type DroppableInput,
} from "@dnd-kit/dom";
import { resolveSortableTransition, Sortable, type SortableInput } from "@dnd-kit/dom/sortable";
import { batch, type CleanupFunction } from "@dnd-kit/state";
import { createEffect, createSignal, untrack } from "solid-js";

import { useDragDropManager } from "./context";
import { useDeepSignal } from "./use-deep-signal";

export interface Instance<T extends DragDropManager = DragDropManager> {
  manager: T | undefined;
  register(): CleanupFunction | void;
}

/** Creates the instance now and registers it with the manager once the owner's render settles. */
export function useInstance<T extends Instance>(
  initializer: (manager: DragDropManager | undefined) => T,
): T {
  const manager = useDragDropManager() ?? undefined;
  // The initial input seeds the instance; the effects below follow later changes.
  const instance = untrack(() => initializer(manager));
  createEffect(
    () => manager,
    (current) => {
      instance.manager = current;
      const cleanup = instance.register();
      return () => cleanup?.();
    },
  );
  return instance;
}

export function useDragOperation() {
  const manager = useDragDropManager();
  const tracked = useDeepSignal(() => manager?.dragOperation);
  return {
    source: () => tracked()?.source,
    target: () => tracked()?.target,
    status: () => tracked()?.status,
  };
}

type Events = DragDropEventHandlers<Draggable, Droppable, DragDropManager>;
type EventHandlerName<T extends string> = T extends "beforedragstart"
  ? "onBeforeDragStart"
  : T extends `drag${infer Second}${infer Rest}`
    ? `onDrag${Uppercase<Second>}${Rest}`
    : `on${Capitalize<T>}`;
export type EventHandlers = { [K in keyof Events as EventHandlerName<K>]?: Events[K] };

export function useDragDropMonitor(handlers: EventHandlers): void {
  const manager = useDragDropManager();
  createEffect(
    () => manager,
    (current) => {
      if (!current) return;
      const cleanups = Object.entries(handlers).flatMap(([name, handler]) =>
        handler
          ? [
              current.monitor.addEventListener(
                name.replace(/^on/u, "").toLowerCase() as keyof Events,
                handler as never,
              ),
            ]
          : [],
      );
      return () => {
        for (const cleanup of cleanups) cleanup();
      };
    },
  );
}

export interface UseDraggableInput<T extends Data = Data> extends Omit<
  DraggableInput<T>,
  "handle" | "element"
> {
  handle?: Element;
  element?: Element;
}

export function useDraggable<T extends Data = Data>(input: UseDraggableInput<T>) {
  const draggable = useInstance(
    (manager) =>
      new Draggable(
        { ...input, register: false, element: input.element, handle: input.handle },
        manager,
      ),
  );
  const tracked = useDeepSignal(() => draggable);
  const [element, setElement] = createSignal<Element | undefined>(input.element);
  const [handle, setHandle] = createSignal<Element | undefined>(input.handle);

  createEffect(
    () => ({
      element: element(),
      handle: handle(),
      id: input.id,
      disabled: input.disabled ?? false,
      alignment: input.alignment,
      plugins: input.plugins,
      modifiers: input.modifiers,
      sensors: input.sensors,
      data: input.data,
    }),
    (next) => {
      if (next.element) draggable.element = next.element;
      if (next.handle) draggable.handle = next.handle;
      draggable.id = next.id;
      draggable.disabled = next.disabled;
      draggable.alignment = next.alignment;
      draggable.plugins = next.plugins;
      draggable.modifiers = next.modifiers;
      draggable.sensors = next.sensors;
      if (next.data) draggable.data = next.data;
    },
  );

  return {
    get draggable() {
      return draggable;
    },
    isDragging: () => tracked().isDragging,
    isDropping: () => tracked().isDropping,
    isDragSource: () => tracked().isDragSource,
    ref: setElement,
    handleRef: setHandle,
  };
}

export interface UseDroppableInput<T extends Data = Data> extends Omit<
  DroppableInput<T>,
  "element"
> {
  element?: Element;
}

export function useDroppable<T extends Data = Data>(input: UseDroppableInput<T>) {
  const droppable = useInstance(
    (manager) => new Droppable({ ...input, register: false, element: input.element }, manager),
  );
  const tracked = useDeepSignal(() => droppable);
  const [element, setElement] = createSignal<Element | undefined>(input.element);

  createEffect(
    () => ({
      element: element(),
      id: input.id,
      accept: input.accept,
      type: input.type,
      disabled: input.disabled ?? false,
      collisionDetector: input.collisionDetector,
      data: input.data,
    }),
    (next) => {
      if (next.element) droppable.element = next.element;
      droppable.id = next.id;
      droppable.accept = next.accept;
      droppable.type = next.type;
      droppable.disabled = next.disabled;
      if (next.collisionDetector) droppable.collisionDetector = next.collisionDetector;
      if (next.data) droppable.data = next.data;
    },
  );

  return {
    get droppable() {
      return droppable;
    },
    isDropTarget: () => tracked().isDropTarget,
    ref: setElement,
  };
}

export interface UseSortableInput<T extends Data = Data> extends Omit<
  SortableInput<T>,
  "handle" | "element" | "source" | "target"
> {
  handle?: Element;
  element?: Element;
  source?: Element;
  target?: Element;
}

export function useSortable<T extends Data = Data>(input: UseSortableInput<T>) {
  const sortable = useInstance(
    (manager) =>
      new Sortable(
        {
          ...input,
          register: false,
          transition: resolveSortableTransition(input.transition),
          element: input.element,
          handle: input.handle,
          target: input.target,
        },
        manager,
      ),
  );
  const tracked = useDeepSignal(() => sortable);
  const [element, setElement] = createSignal<Element | undefined>(input.element);
  const [handle, setHandle] = createSignal<Element | undefined>(input.handle);
  const [source, setSource] = createSignal<Element | undefined>(input.source);
  const [target, setTarget] = createSignal<Element | undefined>(input.target);

  createEffect(
    () => ({
      element: element(),
      handle: handle(),
      source: source(),
      target: target(),
      id: input.id,
      disabled: input.disabled ?? false,
      alignment: input.alignment,
      plugins: input.plugins,
      modifiers: input.modifiers,
      sensors: input.sensors,
      accept: input.accept,
      type: input.type,
      collisionPriority: input.collisionPriority,
      transition: input.transition,
      collisionDetector: input.collisionDetector,
      data: input.data,
    }),
    (next) => {
      if (next.element) sortable.element = next.element;
      if (next.handle) sortable.handle = next.handle;
      if (next.source) sortable.source = next.source;
      if (next.target) sortable.target = next.target;
      sortable.id = next.id;
      sortable.disabled = next.disabled;
      sortable.alignment = next.alignment;
      sortable.plugins = next.plugins;
      sortable.modifiers = next.modifiers;
      sortable.sensors = next.sensors;
      sortable.accept = next.accept;
      sortable.type = next.type;
      sortable.collisionPriority = next.collisionPriority;
      sortable.transition = resolveSortableTransition(next.transition);
      if (next.collisionDetector) sortable.collisionDetector = next.collisionDetector;
      if (next.data) sortable.data = next.data;
    },
  );

  // Group and index change together, in one dnd-kit batch.
  createEffect(
    () => [input.group, input.index] as const,
    ([group, index]) => {
      batch(() => {
        sortable.group = group;
        sortable.index = index;
      });
    },
  );

  // A new index while idle re-measures the shape.
  createEffect(
    () => input.index,
    () => {
      if (sortable.manager?.dragOperation.status.idle && sortable.transition?.idle) {
        sortable.refreshShape();
      }
    },
  );

  return {
    get sortable() {
      return sortable;
    },
    isDragging: () => tracked().isDragging,
    isDropping: () => tracked().isDropping,
    isDragSource: () => tracked().isDragSource,
    isDropTarget: () => tracked().isDropTarget,
    ref: setElement,
    handleRef: setHandle,
    sourceRef: setSource,
    targetRef: setTarget,
  };
}
