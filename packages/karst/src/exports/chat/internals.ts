// `chatInternals`: every `@karst/chat` module a page's `karst/helm`
// uses, by its package subpath, so the panel runs on this module's single copy of chat's module
// state (the conversation channel, question claims, the hydration gate, contexts). The release
// build of `karst/helm` resolves each `@karst/chat/<subpath>` import to the matching namespace
// here (`assemble-release.mjs` `chatInternalsReferencePlugin`). Not an author export: the closed
// author lists admit only `karst/chat`'s public names.
import * as activityList from "../../../../chat/src/activity-list";
import * as activityModel from "../../../../chat/src/activity-model";
import * as attachmentsBlock from "../../../../chat/src/attachments-block";
import * as binding from "../../../../chat/src/binding";
import * as cardRest from "../../../../chat/src/card-rest";
import * as chat from "../../../../chat/src/chat";
import * as chatAttachments from "../../../../chat/src/chat-attachments";
import * as chatController from "../../../../chat/src/chat-controller";
import * as chatDraft from "../../../../chat/src/chat-draft";
import * as chatHandoff from "../../../../chat/src/chat-handoff";
import * as chatPick from "../../../../chat/src/chat-pick";
import * as chatPicks from "../../../../chat/src/chat-picks";
import * as chatRetry from "../../../../chat/src/chat-retry";
import * as classifierContextBlock from "../../../../chat/src/classifier-context-block";
import * as classifierRecord from "../../../../chat/src/classifier-record";
import * as classifierQuestionForm from "../../../../chat/src/classifier-question-form";
import * as composerDom from "../../../../chat/src/composer-dom";
import * as composerDraft from "../../../../chat/src/composer-draft";
import * as composerEditor from "../../../../chat/src/composer-editor";
import * as composerError from "../../../../chat/src/composer-error";
import * as composerMentions from "../../../../chat/src/composer-mentions";
import * as composerPicker from "../../../../chat/src/composer-picker";
import * as composerStore from "../../../../chat/src/composer-store";
import * as contextUsage from "../../../../chat/src/context-usage";
import * as conversations from "../../../../chat/src/conversations";
import * as dependencyChanges from "../../../../chat/src/dependency-changes";
import * as elementPicker from "../../../../chat/src/element-picker";
import * as followBottom from "../../../../chat/src/follow-bottom";
import * as heldModel from "../../../../chat/src/held-model";
import * as instructionOptions from "../../../../chat/src/instruction-options";
import * as karstProvider from "../../../../chat/src/karst-provider";
import * as launchStore from "../../../../chat/src/launch-store";
import * as holdConfirm from "../../../../chat/src/hold-confirm";
import * as markdown from "../../../../chat/src/markdown";
import * as programChangedEvent from "../../../../chat/src/program-changed-event";
import * as programQuestion from "../../../../chat/src/program-question";
import * as previewQuestion from "../../../../chat/src/preview-question";
import * as misfitChoices from "../../../../chat/src/misfit-choices";
import * as misfitForm from "../../../../chat/src/misfit-form";
import * as modelPicker from "../../../../chat/src/model-picker";
import * as operationConfirmation from "../../../../chat/src/operation-confirmation";
import * as pageChannel from "../../../../chat/src/page-channel";
import * as pageContextBlock from "../../../../chat/src/page-context-block";
import * as pageHighlight from "../../../../chat/src/page-highlight";
import * as pagePicks from "../../../../chat/src/page-picks";
import * as pickOwner from "../../../../chat/src/pick-owner";
import * as plan from "../../../../chat/src/plan";
import * as picksModel from "../../../../chat/src/picks-model";
import * as programLinks from "../../../../chat/src/program-links";
import * as protocol from "../../../../chat/src/protocol";
import * as providerError from "../../../../chat/src/provider-error";
import * as questions from "../../../../chat/src/questions";
import * as refusal from "../../../../chat/src/refusal";
import * as replay from "../../../../chat/src/replay";
import * as retryTurn from "../../../../chat/src/retry-turn";
import * as routePicker from "../../../../chat/src/route-picker";
import * as runStatus from "../../../../chat/src/run-status";
import * as scrollFades from "../../../../chat/src/scroll-fades";
import * as scrollToLatest from "../../../../chat/src/scroll-to-latest";
import * as searchBar from "../../../../chat/src/search-bar";
import * as settingsChannel from "../../../../chat/src/settings-channel";
import * as settingsEvents from "../../../../chat/src/settings-events";
import * as settingsProtocol from "../../../../chat/src/settings-protocol";
import * as snapshotSignal from "../../../../chat/src/snapshot-signal";
import * as state from "../../../../chat/src/state";
import * as stateFields from "../../../../chat/src/state-fields";
import * as tabStorage from "../../../../chat/src/tab-storage";
import * as taskList from "../../../../chat/src/task-list";
import * as transcript from "../../../../chat/src/transcript";
import * as transcriptGate from "../../../../chat/src/transcript-gate";
import * as transcriptSearch from "../../../../chat/src/transcript-search";
import * as transcriptWindow from "../../../../chat/src/transcript-window";
import * as turnRevisionActions from "../../../../chat/src/turn-revision-actions";
import * as userMessageActions from "../../../../chat/src/user-message-actions";

/** A module namespace by `@karst/chat` package subpath. */
export type ChatInternals = Readonly<Record<string, Readonly<Record<string, unknown>>>>;

/**
 * @internal `karst/helm`'s view of chat's modules; its shape follows the private
 * `@karst/chat` package and changes without notice.
 */
export const chatInternals: ChatInternals = Object.freeze({
  "activity-list": activityList,
  "activity-model": activityModel,
  "attachments-block": attachmentsBlock,
  binding: binding,
  "card-rest": cardRest,
  chat: chat,
  "chat-attachments": chatAttachments,
  "chat-controller": chatController,
  "chat-draft": chatDraft,
  "chat-handoff": chatHandoff,
  "chat-pick": chatPick,
  "chat-picks": chatPicks,
  "chat-retry": chatRetry,
  "classifier-context-block": classifierContextBlock,
  "classifier-record": classifierRecord,
  "classifier-question-form": classifierQuestionForm,
  "composer-dom": composerDom,
  "composer-draft": composerDraft,
  "composer-editor": composerEditor,
  "composer-error": composerError,
  "composer-mentions": composerMentions,
  "composer-picker": composerPicker,
  "composer-store": composerStore,
  "context-usage": contextUsage,
  conversations: conversations,
  "dependency-changes": dependencyChanges,
  "element-picker": elementPicker,
  "follow-bottom": followBottom,
  "held-model": heldModel,
  "instruction-options": instructionOptions,
  "karst-provider": karstProvider,
  "launch-store": launchStore,
  "hold-confirm": holdConfirm,
  markdown: markdown,
  "program-changed-event": programChangedEvent,
  "program-question": programQuestion,
  "preview-question": previewQuestion,
  "misfit-choices": misfitChoices,
  "misfit-form": misfitForm,
  "model-picker": modelPicker,
  "operation-confirmation": operationConfirmation,
  "page-channel": pageChannel,
  "page-context-block": pageContextBlock,
  "page-highlight": pageHighlight,
  "page-picks": pagePicks,
  "pick-owner": pickOwner,
  plan: plan,
  "picks-model": picksModel,
  "program-links": programLinks,
  protocol: protocol,
  "provider-error": providerError,
  questions: questions,
  refusal: refusal,
  replay: replay,
  "retry-turn": retryTurn,
  "route-picker": routePicker,
  "run-status": runStatus,
  "scroll-fades": scrollFades,
  "scroll-to-latest": scrollToLatest,
  "search-bar": searchBar,
  "settings-channel": settingsChannel,
  "settings-events": settingsEvents,
  "settings-protocol": settingsProtocol,
  "snapshot-signal": snapshotSignal,
  state: state,
  "state-fields": stateFields,
  "tab-storage": tabStorage,
  "task-list": taskList,
  transcript: transcript,
  "transcript-gate": transcriptGate,
  "transcript-search": transcriptSearch,
  "transcript-window": transcriptWindow,
  "turn-revision-actions": turnRevisionActions,
  "user-message-actions": userMessageActions,
});
