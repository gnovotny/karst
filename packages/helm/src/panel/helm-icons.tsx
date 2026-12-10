// Helm's icons by name: Lucide's, through the catalog (`@karst/catalog/icons`). A Helm name that
// differs from Lucide's names the icon by its use in Helm (`fit`, `history`, `neighbours`, ...).
// Size and colour come from the caller's class.

import type { JSX } from "@solidjs/web";
import { Dynamic } from "@solidjs/web";
import {
  Activity,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Blocks,
  BookOpen,
  Bot,
  Box,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CircleDashed,
  CirclePlay,
  Code,
  Copy,
  CornerDownRight,
  CornerUpLeft,
  Crosshair,
  Ellipsis,
  ExternalLink,
  File,
  FileCode,
  FileImage,
  FileText,
  Folder,
  FolderOpen,
  GitBranch,
  GitFork,
  Highlighter,
  KeyRound,
  Layers,
  ListTree,
  Lock,
  LogIn,
  Maximize,
  Maximize2,
  MessageSquare,
  Minimize2,
  Minus,
  Move,
  Network,
  PanelLeft,
  Pencil,
  Plug,
  Plus,
  Puzzle,
  Redo2,
  RefreshCw,
  RotateCcw,
  RotateCcwClock,
  Search,
  Share2,
  SlidersHorizontal,
  Trash,
  TriangleExclamationPoint,
  Undo2,
  Wrench,
  X,
} from "@karst/catalog/icons";

/** An icon component as Helm draws it: sized and coloured by its class. */
type Icon = (props: { readonly class?: string | undefined }) => JSX.Element;

/** `table` typed by Helm's names alone, so its declaration does not name Lucide's prop types. */
function iconTable<Name extends string>(table: Record<Name, Icon>): Readonly<Record<Name, Icon>> {
  return table;
}

const ICONS = iconTable({
  activity: Activity,
  "arrow-down": ArrowDown,
  "arrow-left": ArrowLeft,
  "arrow-up": ArrowUp,
  blocks: Blocks,
  "book-open": BookOpen,
  bot: Bot,
  box: Box,
  check: Check,
  "chevron-down": ChevronDown,
  "chevron-up": ChevronUp,
  "chevron-right": ChevronRight,
  "circle-dashed": CircleDashed,
  "circle-play": CirclePlay,
  code: Code,
  copy: Copy,
  "corner-down-right": CornerDownRight,
  "corner-up-left": CornerUpLeft,
  crosshair: Crosshair,
  /** The dock's Collapse: two arrows pointing at each other. */
  "dock-collapse": Minimize2,
  /** The dock's Expand: two arrows pointing apart. */
  "dock-expand": Maximize2,
  /** The dock's Minimize: the window bar's dash. */
  "dock-minimize": Minus,
  ellipsis: Ellipsis,
  "external-link": ExternalLink,
  file: File,
  "file-code": FileCode,
  "file-image": FileImage,
  "file-text": FileText,
  fit: Maximize,
  folder: Folder,
  "folder-open": FolderOpen,
  "git-branch": GitBranch,
  "git-fork": GitFork,
  highlighter: Highlighter,
  history: RotateCcwClock,
  "key-round": KeyRound,
  layers: Layers,
  "list-tree": ListTree,
  lock: Lock,
  "log-in": LogIn,
  "message-square": MessageSquare,
  minus: Minus,
  move: Move,
  neighbours: Share2,
  network: Network,
  "panel-left": PanelLeft,
  pencil: Pencil,
  plug: Plug,
  plus: Plus,
  puzzle: Puzzle,
  redo: Redo2,
  refresh: RefreshCw,
  "rotate-ccw": RotateCcw,
  search: Search,
  "sliders-horizontal": SlidersHorizontal,
  trash: Trash,
  "triangle-alert": TriangleExclamationPoint,
  undo: Undo2,
  wrench: Wrench,
  x: X,
});

export type HelmIconName = keyof typeof ICONS;

export function HelmIcon(props: {
  readonly name: HelmIconName;
  readonly class?: string;
}): JSX.Element {
  return <Dynamic component={ICONS[props.name]} class={props.class} />;
}
