// Internal: the model behind ChoicesForm (question-forms.tsx). A store keeps one entry per question
// (the chosen option slots and the typed text); a phase value says whether the form is asking,
// waiting on a host call, or ended. The view renders from the session and reports events back to
// it. Layout is CSS grid's job, so nothing here measures a page.
import { createSignal, createStore, flush, onCleanup, untrack } from "solid-js";
import type { InputFormSubmitResult } from "./input-form";
import type {
  ChoicesFormAnswer,
  ChoicesFormProps,
  ChoicesFormQuestion,
  ChoicesFormResolution,
} from "./question-forms";

type HostIssue = Extract<InputFormSubmitResult, { ok: false }>["issues"][number];
type Message = { message: string };

/**
 * After a single pick by pointer or letter, the page waits this long before moving on, so the
 * chosen key cap's 200 ms fill is seen before the next question slides in.
 */
export const SINGLE_PICK_DWELL_MS = 240;

const FIRST_CAP = "A".charCodeAt(0);
const CAP_COUNT = 26;

/** The key cap for option slot `slot`: A, B, C up to Z; slots past Z (or below 0) get none. */
export function keyCapFor(slot: number): string {
  return slot >= 0 && slot < CAP_COUNT ? String.fromCharCode(FIRST_CAP + slot) : "";
}

/** The slot a single Latin letter key names, either case; any other key names none. */
function slotForKey(key: string): number | undefined {
  return /^[a-z]$/i.test(key) ? key.toUpperCase().charCodeAt(0) - FIRST_CAP : undefined;
}

/** Keys pressed inside these keep their usual meaning; letters and Enter do not pick there. */
const OWN_KEY_TARGETS = "textarea, a, button, input:not([type=radio]):not([type=checkbox])";

/** Held with any of these, a key is a shortcut for something else and passes through. */
const CHORD_KEYS = ["Alt", "Control", "Meta"] as const;

/** A textarea's height follows its content, up to the maximum its classes set. */
function growToContent(field: HTMLTextAreaElement): void {
  field.style.height = "";
  field.style.height = `${String(field.scrollHeight)}px`;
}

interface Entry {
  /** Option slots, kept ascending so labels go out in option order. */
  chosen: number[];
  text: string;
}

type Phase =
  | { readonly tag: "asking"; readonly note: string | null }
  | { readonly tag: "waiting"; readonly call: "send" | "skip" }
  | { readonly tag: "ended"; readonly resolution: ChoicesFormResolution };

/** The host's issues from the last refused send, sorted by the question they name. */
interface Verdict {
  readonly perQuestion: ReadonlyMap<number, Message[]>;
  readonly general: Message[];
  readonly firstQuestion: number | undefined;
}

const CLEAN: Verdict = { perQuestion: new Map(), general: [], firstQuestion: undefined };

/** Text shown when a host call rejects without a message of its own. */
const CALL_FAILED = {
  send: "Your answers could not be sent. Try again.",
  skip: "The choice could not be handed back. Try again.",
} as const;

/** Marker for a host call that did not run (the form was busy) or threw (its text is shown). */
const NO_RESULT = Symbol("no result");

/** One summary line: the key cap shown, then the answer's text. */
export interface RecapLine {
  readonly cap: string;
  readonly text: string;
}

/** Where a page sits against the one in view; written to the page's `data-pos`. */
export type PagePosition = "prev" | "current" | "next";
const POSITIONS = ["prev", "current", "next"] as const satisfies readonly PagePosition[];

export type ChoiceSession = ReturnType<typeof createChoiceSession>;

/** Call in the ChoicesForm component body: the dwell timer is cleared with its owner. */
export function createChoiceSession(props: ChoicesFormProps) {
  const questions: readonly ChoicesFormQuestion[] = untrack(() => props.questions);
  const total = questions.length;
  const optionsOf = (at: number) => questions[at]?.options ?? [];
  const slotByLabel = questions.map(
    (asked) => new Map((asked.options ?? []).map((option, slot) => [option.label, slot])),
  );
  const arrivedEnded = untrack(() => props.resolution !== undefined);
  // A fixed answer (`ChoicesFormProps.fixed`): the entries start as it and never change.
  const fixed = untrack(() => props.fixed);
  const locked = fixed !== undefined;

  const [entries, setEntries] = createStore<Entry[]>(
    questions.map((_, at): Entry => {
      const answer = fixed?.[at];
      if (answer === undefined) return { chosen: [], text: "" };
      const chosen = answer.selected
        .map((label) => slotByLabel[at]!.get(label))
        .filter((slot): slot is number => slot !== undefined)
        .sort((a, b) => a - b);
      return { chosen, text: answer.custom };
    }),
  );
  const [phase, setPhase] = createSignal<Phase>({ tag: "asking", note: null });
  const [verdict, setVerdict] = createSignal<Verdict>(CLEAN);
  const [cursor, setCursor] = createSignal(arrivedEnded ? total : 0);
  // Read out when the page moves while focus is outside the form.
  const [announcement, setAnnouncement] = createSignal("");

  let root: HTMLFormElement | undefined;
  let recapElement: HTMLElement | undefined;
  const pageElements: (HTMLElement | undefined)[] = [];
  const textFields: (HTMLTextAreaElement | undefined)[] = [];
  let dwell: ReturnType<typeof setTimeout> | undefined;
  // The option row a pointer went down on. Only a click on that same row moves on; any key on the
  // page, or the pointer leaving or cancelling, drops it.
  let pressed: { readonly at: number; readonly slot: number } | undefined;

  const stopDwell = (): void => clearTimeout(dwell);
  onCleanup(stopDwell);

  const resolution = (): ChoicesFormResolution | null => {
    if (props.resolution !== undefined) return props.resolution;
    const now = phase();
    return now.tag === "ended" ? now.resolution : null;
  };
  const ended = (): boolean => resolution() !== null;
  const call = (): "send" | "skip" | null => {
    const now = phase();
    return now.tag === "waiting" ? now.call : null;
  };
  const busy = (): boolean => call() !== null || ended();
  /** The page in view: the recap, one past the last question, once the form has ended. */
  const shown = (): number => (ended() ? total : cursor());
  /** The question the footer acts on: the one in view, or the last while the recap shows. */
  const footerAt = (): number => Math.min(cursor(), total - 1);

  const hasAnswer = (at: number): boolean => {
    const entry = entries[at];
    return entry !== undefined && (entry.chosen.length > 0 || entry.text.trim() !== "");
  };
  function answerFor(at: number): ChoicesFormAnswer {
    const entry = entries[at]!;
    const custom = entry.text.trim();
    const options = optionsOf(at);
    return {
      question: questions[at]!.question,
      selected: custom === "" ? entry.chosen.map((slot) => options[slot]!.label) : [],
      custom,
    };
  }

  function setChosen(at: number, chosen: number[]): void {
    if (locked) return;
    setEntries((all) => {
      all[at]!.chosen = chosen;
      if (chosen.length > 0) all[at]!.text = "";
    });
  }
  function setText(at: number, text: string): void {
    if (locked) return;
    setEntries((all) => {
      all[at]!.text = text;
      if (text.trim() !== "") all[at]!.chosen = [];
    });
  }
  function mark(at: number, slot: number, on: boolean): void {
    const others = entries[at]!.chosen.filter((other) => other !== slot);
    setChosen(at, on ? [...others, slot].sort((a, b) => a - b) : others);
  }

  /** Where focus lands on question `at`: the chosen radio of a single answer, else its first field. */
  function landingField(at: number, page: HTMLElement): HTMLElement {
    const fields = page.querySelectorAll<HTMLElement>("input, textarea");
    const single = questions[at]!.allow_multiple !== true;
    const target = single ? (entries[at]!.chosen[0] ?? 0) : 0;
    return fields[target] ?? page;
  }

  /**
   * Shows page `target` (`total` is the recap). Focus that was inside the form follows to the new
   * page; focus elsewhere stays put and the question is announced instead.
   */
  function openPage(target: number): void {
    stopDwell();
    const next = Math.min(Math.max(target, 0), total);
    const focusWasInside = root?.contains(document.activeElement) === true;
    setCursor(next);
    setAnnouncement(focusWasInside || next === total ? "" : questions[next]!.question);
    flush();
    if (!focusWasInside) return;
    const page = next === total ? recapElement : pageElements[next];
    if (page === undefined) return;
    (next === total ? page : landingField(next, page)).focus({ preventScroll: true });
  }

  /**
   * Runs a host call with the form waiting, unless it is busy already. A throw puts its text (or
   * the fallback) in the form.
   */
  async function hostCall<T>(kind: "send" | "skip", run: () => T | PromiseLike<T>) {
    if (busy()) return NO_RESULT;
    stopDwell();
    setPhase({ tag: "waiting", call: kind });
    try {
      return await run();
    } catch (cause) {
      const text = cause instanceof Error ? cause.message : "";
      setPhase({ tag: "asking", note: text === "" ? CALL_FAILED[kind] : text });
      return NO_RESULT;
    }
  }

  function finish(outcome: ChoicesFormResolution): void {
    setPhase({ tag: "ended", resolution: outcome });
    openPage(total);
  }

  function sortIssues(issues: readonly HostIssue[]): Verdict {
    const perQuestion = new Map<number, Message[]>();
    const general: Message[] = [];
    let firstQuestion: number | undefined;
    for (const issue of issues) {
      const message = { message: `Expected ${issue.expected}` };
      const head = issue.path[0];
      if (typeof head !== "number" || !Number.isInteger(head) || head < 0 || head >= total) {
        general.push(message);
        continue;
      }
      perQuestion.set(head, [...(perQuestion.get(head) ?? []), message]);
      firstQuestion ??= head;
    }
    return { perQuestion, general, firstQuestion };
  }

  async function send(): Promise<void> {
    const answers = questions.map((_, at) => answerFor(at));
    const result = await hostCall("send", () => props.submit(answers));
    if (result === NO_RESULT) return;
    const sorted = result.ok ? CLEAN : sortIssues(result.issues);
    setVerdict(sorted);
    if (result.ok) {
      finish({ status: "answered", answers });
      return;
    }
    setPhase({ tag: "asking", note: null });
    if (sorted.firstQuestion !== undefined) openPage(sorted.firstQuestion);
  }

  async function useDefaults(): Promise<void> {
    if (locked) return;
    const result = await hostCall("skip", () => props.skip());
    if (result !== NO_RESULT) finish({ status: "skipped" });
  }

  /** Leaves question `at`: on to the next page, or past the last one, the answers go out. */
  function leave(at: number): void {
    const next = at + 1;
    if (next === total) void send();
    else if (!busy()) openPage(next);
  }

  function confirm(at: number): void {
    if (hasAnswer(at)) leave(at);
  }

  function dwellThenLeave(at: number): void {
    stopDwell();
    dwell = setTimeout(() => leave(at), SINGLE_PICK_DWELL_MS);
  }

  /** A letter key: a single answer takes the option and moves on; a multiple answer flips it. */
  function pickByKey(at: number, slot: number): void {
    if (questions[at]!.allow_multiple === true) {
      mark(at, slot, !entries[at]!.chosen.includes(slot));
      return;
    }
    setChosen(at, [slot]);
    dwellThenLeave(at);
  }

  /** What a key on question `at` does, or undefined when it does nothing there (or now). */
  function keyAction(key: string, at: number): (() => void) | undefined {
    if (busy()) return undefined;
    if (key === "Enter") return () => confirm(at);
    if (locked) return undefined;
    const slot = slotForKey(key);
    if (slot === undefined) return undefined;
    const optionCount = optionsOf(at).length;
    if (slot < optionCount) return () => pickByKey(at, slot);
    const typedSlot = questions[at]!.allow_custom !== false ? optionCount : -1;
    return slot === typedSlot ? () => textFields[at]?.focus() : undefined;
  }

  /** Issues the host raised against no question, then a failed call's text. */
  function formIssues(): Message[] {
    const now = phase();
    const note = now.tag === "asking" ? now.note : null;
    return note === null ? verdict().general : [...verdict().general, { message: note }];
  }

  /** The recap of an answered form: per question its lines, empty for a skipped question. */
  function recap(): (readonly RecapLine[])[] | null {
    const outcome = resolution();
    if (outcome?.status !== "answered") return null;
    return questions.map((_, at): readonly RecapLine[] => {
      const sent = outcome.answers[at];
      if (sent === undefined) return [];
      if (sent.custom !== "") return [{ cap: keyCapFor(optionsOf(at).length), text: sent.custom }];
      return sent.selected.map((label) => ({
        cap: keyCapFor(slotByLabel[at]!.get(label) ?? -1),
        text: label,
      }));
    });
  }

  return {
    questions,
    total,
    arrivedEnded,
    /** The answers are fixed: they show and send, and nothing changes them. */
    locked,
    resolution,
    ended,
    call,
    busy,
    footerAt,
    announcement,
    hasAnswer,
    recap,
    formIssues,
    isChosen: (at: number, slot: number): boolean => entries[at]!.chosen.includes(slot),
    typedText: (at: number): string => entries[at]!.text,
    /** "done", "pending" or "idle", for the form's `data-state`. */
    state: (): "done" | "pending" | "idle" =>
      ended() ? "done" : call() !== null ? "pending" : "idle",
    position: (at: number): PagePosition => POSITIONS[Math.sign(at - shown()) + 1]!,
    issuesOn: (at: number): Message[] => verdict().perQuestion.get(at) ?? [],
    bindRoot(element: HTMLFormElement): void {
      root = element;
    },
    bindRecap(element: HTMLElement): void {
      recapElement = element;
    },
    bindPage: (at: number) => (element: HTMLElement) => {
      pageElements[at] = element;
    },
    bindText: (at: number) => (element: HTMLTextAreaElement) => {
      textFields[at] = element;
    },
    back(): void {
      openPage(footerAt() - 1);
    },
    next(): void {
      leave(footerAt());
    },
    /** Skip: the question in view goes out with an empty answer. */
    skipQuestion(): void {
      const at = footerAt();
      if (busy() || locked || at < 0) return;
      setEntries((all) => {
        all[at] = { chosen: [], text: "" };
      });
      // The send after the last question reads the entries, so the reset must land first.
      flush();
      leave(at);
    },
    useDefaults,
    pressRow(at: number, slot: number): void {
      pressed = { at, slot };
    },
    dropPress(): void {
      pressed = undefined;
    },
    /** A click on a radio: only one completing a pointer press on the same row moves on. */
    radioClicked(at: number, slot: number): void {
      const fromPointer = pressed?.at === at && pressed.slot === slot;
      pressed = undefined;
      if (!fromPointer || busy()) return;
      setChosen(at, [slot]);
      dwellThenLeave(at);
    },
    /** A radio's change, by pointer or arrow keys: it chooses, and moving on is the click's. */
    radioChanged(at: number, slot: number): void {
      if (!busy()) setChosen(at, [slot]);
    },
    boxChanged(at: number, slot: number, on: boolean): void {
      pressed = undefined;
      if (!busy()) mark(at, slot, on);
    },
    /** Any key on a page drops the press and a pending dwell; letters and Enter act there. */
    keyOnPage(event: KeyboardEvent, at: number): void {
      pressed = undefined;
      stopDwell();
      if (CHORD_KEYS.some((name) => event.getModifierState(name))) return;
      if (event.target instanceof Element && event.target.closest(OWN_KEY_TARGETS) !== null) return;
      const action = keyAction(event.key, at);
      if (action === undefined) return;
      event.preventDefault();
      action();
    },
    textInput(at: number, field: HTMLTextAreaElement): void {
      stopDwell();
      setText(at, field.value);
      growToContent(field);
    },
    /** Enter in the typed answer moves on; Shift+Enter, and Enter that ends an IME composition, do not. */
    textKey(event: KeyboardEvent, at: number): void {
      const composing = event.isComposing || event.keyCode === 229;
      if (event.key !== "Enter" || event.shiftKey || composing) return;
      event.preventDefault();
      confirm(at);
    },
  };
}
