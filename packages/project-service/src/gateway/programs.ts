import { PARTIAL_PREVIEW_HEADER } from "@karst/server-operation";
/**
 * The gateway's program activation routes (`/__karst/program/*` past `isAuthorRoute`) and the reach
 * rule they share with the conversation routes. Generation, names, save and release, the Helm
 * workspace and questions are author routes (`author-routes.ts`).
 */
import type { UserAssertionClaims } from "@karst/app-host/user-assertion";
import {
  INTERPRETED_HAVE_HEADER_V1,
  ownInterpretedHaveHeaderV1,
  PROJECT_BROWSER_PROJECT_HEADER,
  PROJECT_BROWSER_PUBLICATION_HEADER,
  PROJECT_BROWSER_REVISION_HEADER,
  PROJECT_BROWSER_STYLESHEET_HEADER,
  PROJECT_BROWSER_VERSION_HEADER,
  type ProjectBrowserClientIdV1,
  type ProjectBrowserReleaseV1,
} from "@karst/browser-shell/project-browser-protocol";
import {
  isProgramPathV1,
  ownProgramCallErrorV1,
  ownProgramCallRequestV1,
  ownProgramOpenRequestV1,
  ownProgramOpenResponseV1,
  ownProgramOpenRevisionRequestV1,
  ownProgramRebindRequestV1,
  ownProgramRebindResponseV1,
  ownProgramReleaseRequestV1,
  ownProgramStatusRequestV1,
  ownProgramStreamRequestV1,
  ownProgramStreamResponseV1,
  ownProgramStylesRequestV1,
  ownProgramStylesResponseV1,
  ownProgramUpdatedRequestV1,
  ownProgramUpdatedResponseV1,
  ownProgramUpdateRequestV1,
  ownProgramUpdateResponseV1,
  ownProgramWireDiagnosticV1,
  ownProgramWireStatusV1,
  PROGRAM_PATHS_V1,
  PROGRAM_REQUEST_MAX_BYTES,
  type ProgramPathV1,
  type ProgramSuccessorWireV1,
} from "@karst/browser-shell/program-protocol";

import type { AuthorRequestsV1 } from "../author-routes.js";
import type { ProgramRequestsV1 } from "../program-requests.js";

import { reachesConversation } from "../conversation-reach.js";
import {
  ANONYMOUS_PROGRAM_CALLER,
  type ProgramCaller,
  programTier,
  readsProgram,
  writesProgram,
  absentProgramDiagnostic,
} from "../program-reach.js";

import {
  cursorKey,
  cursorOf,
  type GatewayCore,
  type GatewayPage,
  type GatewayRequest,
  type GatewayRouted,
  json,
  jsonWithSuccessor,
  releaseIdentityKey,
  rememberIssuedRelease,
  sameRequestRelease,
  text,
} from "./shared.js";

function requestReleaseIdentityKey(request: Request): string {
  return [
    PROJECT_BROWSER_PROJECT_HEADER,
    PROJECT_BROWSER_VERSION_HEADER,
    PROJECT_BROWSER_PUBLICATION_HEADER,
    PROJECT_BROWSER_REVISION_HEADER,
    PROJECT_BROWSER_STYLESHEET_HEADER,
  ]
    .map((name) => request.headers.get(name) ?? "")
    .join("\n");
}

// ---------------------------------------------------------------------------------------------
// The `/__karst/program/*` routes. The gateway authenticates the page
// (origin, issued client, exact release headers) and forwards to the activation port; the port
// gates, issues and routes. The routes are pure functions of the request, the verified
// client and release, and the port. `verdict` and `rebind` name an issued successor; `update` and
// `updated` are head following of one owned activation, and `stream` its declaration stream.
// ---------------------------------------------------------------------------------------------

async function programRequestBody(request: Request): Promise<unknown> {
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.byteLength > PROGRAM_REQUEST_MAX_BYTES)
    throw new RangeError("program request exceeds its bound");
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
}

/** KST_ATTACHED_REVISION_NOT_EXECUTING: the page asked for a revision the current attachment selection does not execute. */
function attachedRevisionRefusal(programId: string, revisionId: string) {
  return Object.freeze({
    code: "KST_ATTACHED_REVISION_NOT_EXECUTING",
    fault: "system" as const,
    message: `revision ${revisionId} of ${programId} is not an executing entry of the current attachment selection`,
    repair: Object.freeze({
      id: "refetch-attachment-selection",
      params: Object.freeze({ programId, revisionId }),
    }),
  });
}

/**
 * `release` is the verified release the request names; the release route names none and its
 * answer carries no release headers. `issued` answers the gateway's own copy of a release this
 * client was issued, by exact identity; the verdict and rebind routes name their successor with it.
 */
/** A placeholder message with which a head is checked by the page's own validator before splicing. */
const HEAD_CHECK_SUCCESSOR: ProgramSuccessorWireV1 = Object.freeze({
  abi: "nf-successor/6",
  projection: "client",
  binding: Object.freeze({ kind: "program-client" }),
});

/** Whether the caller reaches a program, or the answer this request ends with: a fault or diagnostic. */
type ProgramReached = boolean | Response;

/**
 * The reach rule (`program-reach.ts`) on one request. Each route calls it where its port would read
 * the program, after its own request checks, so a malformed request answers alike either way. A
 * refused caller gets the route's answer for an absent program or activation.
 *
 * FILE (COMMENT, security-finding-triage): chokepoint this interface. The absent answers below are
 * the ports' for a program with nothing else going on. The answer can differ from a truly absent
 * ID while the project is at its run cap, closing, or behind a promotion, or when a session read
 * faults, which tells someone already holding a private ID that it exists; such an ID is unguessable.
 */
interface ProgramRouteReach {
  read(programId: string): Promise<ProgramReached>;
  write(programId: string): Promise<ProgramReached>;
  /** Through the activation owner. An unknown activation is reached: the port answers it absent. */
  activation(activationId: string): Promise<ProgramReached>;
}

/**
 * The browser client a refused activation request acts as. No activation is this client's, so the
 * activation owner answers exactly as it does for an unknown activation, naming the same ID.
 */
const NO_BROWSER_CLIENT = "";

/** Authoring has no program side (programs off, or the open bound none): the route answers 404. */
class ProgramsUnbound extends Error {}

type ProgramMember = keyof ProgramRequestsV1;
type ProgramAsk = <K extends ProgramMember>(
  member: K,
  ...args: Parameters<ProgramRequestsV1[K]>
) => Promise<NonNullable<Awaited<ReturnType<ProgramRequestsV1[K]>>>>;

/** The program requests a route makes; a null answer (no program side) ends it with 404. */
function programAsk(author: AuthorRequestsV1): ProgramAsk {
  return async (member, ...args) => {
    const answer = await author.program(member, ...args);
    if (answer === null) throw new ProgramsUnbound();
    return answer as NonNullable<typeof answer>;
  };
}

async function handleProgram(
  request: Request,
  pathname: ProgramPathV1,
  ask: ProgramAsk,
  browserClientId: ProjectBrowserClientIdV1,
  /** The activations this client opened, by id: their program, for the reach rule. */
  opened: Map<string, string>,
  reach: ProgramRouteReach,
  release: ProjectBrowserReleaseV1 | undefined,
  issued: (candidate: ProjectBrowserReleaseV1) => ProjectBrowserReleaseV1 | undefined = () =>
    undefined,
  /** Open-revision only: whether the current selection for `release`'s base executes that revision. */
  attached: (programId: string, revisionId: string) => boolean = () => false,
  /** The caller a program call acts for; authoring signs it for the host. A client never supplies it. */
  user?: UserAssertionClaims,
  /** A program call from a page shown a partial preview: the owner refuses an entry call. */
  partialPreview = false,
): Promise<Response> {
  let body: unknown;
  try {
    body = await programRequestBody(request);
  } catch (error) {
    return error instanceof RangeError
      ? text("project-program-too-large", 413)
      : text("project-program-invalid", 400);
  }
  // Every answer that carries code is one successor message against the
  // client record the page names in the header (`none`: it runs none); a request without it is invalid.
  let interpreted: { readonly have: string | null } | undefined;
  try {
    interpreted = ownInterpretedHaveHeaderV1(request.headers.get(INTERPRETED_HAVE_HEADER_V1));
  } catch {
    return text("project-program-invalid", 400);
  }
  const issuesCode =
    pathname === PROGRAM_PATHS_V1.open ||
    pathname === PROGRAM_PATHS_V1.openRevision ||
    pathname === PROGRAM_PATHS_V1.update ||
    pathname === PROGRAM_PATHS_V1.stream;
  if (issuesCode && interpreted === undefined) return text("project-program-invalid", 400);
  const form = interpreted ?? Object.freeze({ have: null });
  /** Who an activation route acts as, or the answer it ends with. */
  const actingClient = async (activationId: string): Promise<string | Response> => {
    const reached = await reach.activation(activationId);
    return reached === true ? browserClientId : reached === false ? NO_BROWSER_CLIENT : reached;
  };
  /**
   * The answer head with the issued message spliced in as `successor` (no re-encode). `own` checks
   * the head as the page will (the message itself is the issuer's canonical bytes).
   */
  const issuedAnswer = <H extends Readonly<Record<string, unknown>>>(
    head: H,
    result: { readonly successor: Uint8Array },
    own: (answer: H & { readonly successor: ProgramSuccessorWireV1 }) => unknown,
  ) => {
    if (!(result.successor instanceof Uint8Array) || result.successor.byteLength === 0) {
      throw new TypeError("program activation port answered without a successor message");
    }
    own({ ...head, successor: HEAD_CHECK_SUCCESSOR });
    return jsonWithSuccessor(head, result.successor, 200, release);
  };
  /** Releases an activation the page will not learn, without failing the answer. */
  const releaseUnused = (activationId: string) =>
    Promise.resolve()
      .then(() => ask("release", { browserClientId, activationIds: [activationId] }))
      .catch(() => undefined);
  try {
    if (pathname === PROGRAM_PATHS_V1.styles) {
      if (release === undefined) return text("project-program-unavailable", 404);
      let asked;
      try {
        asked = ownProgramStylesRequestV1(body);
      } catch {
        return text("project-program-invalid", 400);
      }
      const result = ownProgramStylesResponseV1(
        await ask("styles", {
          release,
          classes: asked.classes,
          ...(asked.epochId === undefined ? {} : { epochId: asked.epochId }),
        }),
      );
      return json(result, result.ok ? 200 : 409, release);
    }
    if (pathname === PROGRAM_PATHS_V1.open || pathname === PROGRAM_PATHS_V1.openRevision) {
      if (release === undefined) return text("project-release-refused", 409);
      let open: {
        readonly programId: string;
        readonly waitMs?: number;
        readonly revisionId?: string;
      };
      try {
        open =
          pathname === PROGRAM_PATHS_V1.open
            ? ownProgramOpenRequestV1(body)
            : ownProgramOpenRevisionRequestV1(body);
      } catch {
        return text("project-program-invalid", 400);
      }
      const reached = await reach.read(open.programId);
      if (reached instanceof Response) return reached;
      if (!reached) {
        // An absent program is in no selection, so a pinned open refuses as unattached.
        return json(
          {
            revision: 1,
            kind: "refused",
            diagnostics: [
              ownProgramWireDiagnosticV1(
                open.revisionId === undefined
                  ? absentProgramDiagnostic(open.programId)
                  : attachedRevisionRefusal(open.programId, open.revisionId),
                "program open refusal",
              ),
            ],
          },
          409,
          release,
        );
      }
      // A pinned revision opens only while the host's
      // current selection for this release's base executes it.
      if (open.revisionId !== undefined && !attached(open.programId, open.revisionId)) {
        return json(
          {
            revision: 1,
            kind: "refused",
            diagnostics: [
              ownProgramWireDiagnosticV1(
                attachedRevisionRefusal(open.programId, open.revisionId),
                "program open-revision refusal",
              ),
            ],
          },
          409,
          release,
        );
      }
      const result = await ask("open", {
        programId: open.programId,
        release,
        browserClientId,
        ...(open.waitMs === undefined ? {} : { waitMs: open.waitMs }),
        ...(open.revisionId === undefined ? {} : { revisionId: open.revisionId }),
        interpreted: form,
      });
      if (!result.ok) {
        return json(
          {
            revision: 1,
            kind: "refused",
            diagnostics: result.diagnostics.map((diagnostic, index) =>
              ownProgramWireDiagnosticV1(diagnostic, `program open refusal.diagnostics[${index}]`),
            ),
          },
          409,
          release,
        );
      }
      // The selection may have moved while the owner opened: never hand out an activation of a
      // revision the selection no longer executes.
      if (open.revisionId !== undefined && !attached(open.programId, open.revisionId)) {
        if (typeof result.activationId === "string" && result.activationId.length > 0)
          await releaseUnused(result.activationId);
        return json(
          {
            revision: 1,
            kind: "refused",
            diagnostics: [
              ownProgramWireDiagnosticV1(
                attachedRevisionRefusal(open.programId, open.revisionId),
                "program open-revision refusal",
              ),
            ],
          },
          409,
          release,
        );
      }
      try {
        if (typeof result.activationId !== "string" || typeof result.revisionId !== "string") {
          throw new TypeError("program activation port answered an invalid open result");
        }
        const answer = issuedAnswer(
          {
            revision: 1,
            kind: "opened",
            ...(result.styles === undefined ? {} : { styles: result.styles }),
            activationId: result.activationId,
            revisionId: result.revisionId,
          },
          result,
          ownProgramOpenResponseV1,
        );
        opened.set(result.activationId, open.programId);
        return answer;
      } catch (error) {
        // The page never learns an activation it cannot use; release it instead of leaking it.
        if (typeof result.activationId === "string" && result.activationId.length > 0)
          await releaseUnused(result.activationId);
        throw error;
      }
    }
    if (pathname === PROGRAM_PATHS_V1.call) {
      let call;
      try {
        call = ownProgramCallRequestV1(body);
      } catch {
        return text("project-program-invalid", 400);
      }
      const acting = await actingClient(call.activationId);
      if (acting instanceof Response) return acting;
      const result = await ask("call", {
        activationId: call.activationId,
        browserClientId: acting,
        ...(call.querySourceId === undefined
          ? { entryId: call.entryId }
          : { querySourceId: call.querySourceId }),
        encodedArgs: call.encodedArgs,
        ...(user === undefined ? {} : { user }),
        ...(partialPreview ? { partialPreview: true as const } : {}),
      });
      if (result.kind === "invalid") return text("project-program-invalid", 400);
      if (result.kind === "failed")
        return json(
          { revision: 1, kind: "failed", error: ownProgramCallErrorV1(result.error) },
          409,
          release,
        );
      return json(
        { revision: 1, kind: "returned", encodedResult: result.encodedResult },
        200,
        release,
      );
    }
    if (pathname === PROGRAM_PATHS_V1.release) {
      let released;
      try {
        released = ownProgramReleaseRequestV1(body);
      } catch {
        return text("project-program-invalid", 400);
      }
      const activationIds: string[] = [];
      for (const activationId of released.activationIds) {
        const reached = await reach.activation(activationId);
        if (reached instanceof Response) return reached;
        if (reached) activationIds.push(activationId);
      }
      await ask("release", { browserClientId, activationIds });
      for (const activationId of activationIds) opened.delete(activationId);
      return json({ revision: 1, kind: "released" }, 200);
    }
    if (pathname === PROGRAM_PATHS_V1.rebind) {
      let asked;
      try {
        asked = ownProgramRebindRequestV1(body);
      } catch {
        return text("project-program-invalid", 400);
      }
      const successor = issued(asked.successor);
      if (successor === undefined) return text("project-release-refused", 409);
      const acting = await actingClient(asked.activationId);
      if (acting instanceof Response) return acting;
      const result = await ask("rebind", {
        browserClientId: acting,
        activationId: asked.activationId,
        successor,
      });
      if (result.ok)
        return json(ownProgramRebindResponseV1({ revision: 1, kind: "rebound" }), 200, release);
      return json(
        ownProgramRebindResponseV1({
          revision: 1,
          kind: "refused",
          diagnostics: result.diagnostics,
        }),
        409,
        release,
      );
    }
    // The owner checks the activation is this client's; the message is spliced in as issued.
    if (pathname === PROGRAM_PATHS_V1.update) {
      let asked;
      try {
        asked = ownProgramUpdateRequestV1(body);
      } catch {
        return text("project-program-invalid", 400);
      }
      const acting = await actingClient(asked.activationId);
      if (acting instanceof Response) return acting;
      const result = await ask("update", {
        browserClientId: acting,
        activationId: asked.activationId,
        interpreted: form,
        ...(release === undefined ? {} : { release }),
      });
      if (!result.ok) {
        return json(
          ownProgramUpdateResponseV1({
            revision: 1,
            kind: "refused",
            diagnostics: result.diagnostics,
          }),
          409,
          release,
        );
      }
      return issuedAnswer(
        {
          revision: 1,
          kind: "issued",
          ...(result.styles === undefined ? {} : { styles: result.styles }),
          revisionId: result.revisionId,
        },
        result,
        ownProgramUpdateResponseV1,
      );
    }
    if (pathname === PROGRAM_PATHS_V1.updated) {
      let asked;
      try {
        asked = ownProgramUpdatedRequestV1(body);
      } catch {
        return text("project-program-invalid", 400);
      }
      const acting = await actingClient(asked.activationId);
      if (acting instanceof Response) return acting;
      const result = await ask("updated", {
        browserClientId: acting,
        activationId: asked.activationId,
        revisionId: asked.revisionId,
      });
      if (result.ok)
        return json(ownProgramUpdatedResponseV1({ revision: 1, kind: "recorded" }), 200, release);
      return json(
        ownProgramUpdatedResponseV1({
          revision: 1,
          kind: "refused",
          diagnostics: result.diagnostics,
        }),
        409,
        release,
      );
    }
    // Each compatible page reads the same project-wide candidate through its own activation.
    if (pathname === PROGRAM_PATHS_V1.stream) {
      let asked;
      try {
        asked = ownProgramStreamRequestV1(body);
      } catch {
        return text("project-program-invalid", 400);
      }
      const acting = await actingClient(asked.activationId);
      if (acting instanceof Response) return acting;
      const result = await ask("stream", {
        browserClientId: acting,
        activationId: asked.activationId,
        interpreted: form,
        ...(release === undefined ? {} : { release }),
      });
      if (!result.ok) {
        return json(
          ownProgramStreamResponseV1({
            revision: 1,
            kind: "refused",
            diagnostics: result.diagnostics,
          }),
          409,
          release,
        );
      }
      if (result.kind === "idle")
        return json(ownProgramStreamResponseV1({ revision: 1, kind: "idle" }), 200, release);
      const styleFields = result.styles === undefined ? {} : { styles: result.styles };
      return issuedAnswer(
        result.kind === "streamed"
          ? {
              revision: 1,
              kind: "streamed",
              ...styleFields,
              streamId: result.streamId,
              seq: result.seq,
              revisionId: result.revisionId,
            }
          : {
              revision: 1,
              kind: "ended",
              ...styleFields,
              streamId: result.streamId,
              outcome: result.outcome,
              revisionId: result.revisionId,
            },
        result,
        ownProgramStreamResponseV1,
      );
    }
    let status;
    try {
      status = ownProgramStatusRequestV1(body);
    } catch {
      return text("project-program-invalid", 400);
    }
    const reachable: string[] = [];
    for (const programId of status.programIds) {
      const reached = await reach.read(programId);
      if (reached instanceof Response) return reached;
      if (reached) reachable.push(programId);
    }
    const statuses = await ask("status", reachable);
    const asked = new Set(reachable);
    // An unknown program has no status row; the page reads its absence as `missing`. An ended one
    // has a terminal row carrying its KST_PROGRAM_ENDED.
    return json(
      {
        revision: 1,
        kind: "status",
        statuses: statuses
          .filter((row) => asked.has(row.programId))
          .map((row) =>
            ownProgramWireStatusV1({
              programId: row.programId,
              head: row.head,
              eligibility: row.eligibility,
              diagnostics: row.diagnostics,
            }),
          ),
      },
      200,
      release,
    );
  } catch (error) {
    // The port answers refusals as results; a throw or a malformed answer is no answer.
    return text("project-program-unavailable", error instanceof ProgramsUnbound ? 404 : 503);
  }
}

/**
 * Who a program or conversation route's caller reaches, read at most once per request. `opened`:
 * the activations the page's client opened, by id, with their program.
 */
export function programRouteReach(
  core: GatewayCore,
  rq: GatewayRequest,
  opened?: ReadonlyMap<string, string>,
) {
  const { options, boundPort, readHelm } = core;
  const { requestIdentity, requestRole } = rq;
  /** Read by the routes that act on a caller's own; with auth disabled, reads nothing. */
  const readProgramCaller = async (): Promise<ProgramCaller | Response | null> => {
    if (options.auth === undefined) return null;
    const identity = await requestIdentity(options.auth);
    if (identity.kind === "fault") return identity.response;
    if (identity.kind === "anonymous") return ANONYMOUS_PROGRAM_CALLER;
    const read = await requestRole(options.auth);
    if (read.kind === "fault") return read.response;
    return read.kind === "role"
      ? { userId: identity.userId, tier: programTier(read.role) }
      : ANONYMOUS_PROGRAM_CALLER;
  };
  /**
   * Owners not rebuilt (a failed startup recovery, while source serving continues) leave a user's
   * program reading as a project one. Absent would tell every page its project programs are gone,
   * so program routes answer their own "no answer" instead.
   */
  const reachProgram = async (
    programId: string,
    rule: (owner: string | null, caller: ProgramCaller) => boolean,
  ): Promise<ProgramReached> => {
    if (options.auth === undefined) return true;
    const owners = await boundPort(options.programOwners);
    if (owners?.ownersKnown() !== true) return text("project-program-unavailable", 503);
    const owner = owners.ownerOf(programId);
    // What a signed-out caller reaches needs no session read: a project program's page traffic.
    if (rule(owner, ANONYMOUS_PROGRAM_CALLER)) return true;
    const caller = await readProgramCaller();
    return caller instanceof Response ? caller : rule(owner, caller!);
  };
  /** A conversation's row owner decides, as on the conversation routes. */
  const reachConversation = async (conversationId: string): Promise<boolean | Response> => {
    if (options.auth === undefined) return true;
    const helm = await boundPort(readHelm);
    if (helm === undefined) return false;
    const caller = await readProgramCaller();
    return caller instanceof Response ? caller : reachesConversation(helm, caller!, conversationId);
  };
  const programReach: ProgramRouteReach = {
    read: (programId) => reachProgram(programId, readsProgram),
    write: (programId) => reachProgram(programId, writesProgram),
    async activation(activationId) {
      if (options.auth === undefined) return true;
      // Another client's activation is not this client's to act on: the owner refuses it as unknown.
      const programId = opened?.get(activationId);
      return programId === undefined ? true : reachProgram(programId, readsProgram);
    },
  };
  return { readProgramCaller, reachConversation, programReach };
}

export function programRoutes(
  core: GatewayCore,
  rq: GatewayRequest,
  page: GatewayPage,
): GatewayRouted {
  return isProgramPathV1(rq.pathname) ? activationRoute(core, rq, page) : undefined;
}

async function activationRoute(
  core: GatewayCore,
  rq: GatewayRequest,
  page: GatewayPage,
): Promise<Response> {
  const { author, recent, attachmentsFor } = core;
  const { request } = rq;
  // `programRoutes` dispatched here on `isProgramPathV1`.
  const pathname = rq.pathname as ProgramPathV1;
  const { client, clientId } = page;
  const ask = programAsk(author);
  if (
    request.method !== "POST" ||
    request.headers.get("content-type")?.split(";", 1)[0] !== "application/json"
  ) {
    return text("project-program-refused", 415);
  }
  if (client === undefined) return text("project-client-refused", 403);
  const opened = (client.programActivations ??= new Map());
  const { programReach } = programRouteReach(core, rq, opened);
  // Release: the owner checks that the activations are this client's.
  if (pathname === PROGRAM_PATHS_V1.release) {
    return handleProgram(request, pathname, ask, clientId!, opened, programReach, undefined);
  }
  // Open names the page's installed release exactly, among the releases still selectable
  // for this client; the owner issues the activation for that release.
  if (pathname === PROGRAM_PATHS_V1.open || pathname === PROGRAM_PATHS_V1.openRevision) {
    const named = [...recent.values()]
      .filter((selected) => client.issued.has(cursorKey(cursorOf(selected.record.promotionCursor))))
      .concat(
        client.uiMount === undefined ? [] : [client.uiMount.selected],
        client.uiCommittedRelease === undefined ? [] : [client.uiCommittedRelease],
      )
      .find((selected) => sameRequestRelease(request, selected.release));
    if (named === undefined) return text("project-release-refused", 409);
    return handleProgram(
      request,
      pathname,
      ask,
      clientId!,
      opened,
      programReach,
      named.release,
      undefined,
      (programId, revisionId) =>
        attachmentsFor(named.record)?.selection.composition.entries.some(
          (entry) => entry.programId === programId && entry.revisionId === revisionId,
        ) === true,
    );
  }
  // Call, status, verdict, rebind, update, updated, stream and styles: any release this client was issued, so a page held on
  // an older release gets the owner's coded answer rather than an uncoded refusal.
  const issuedRelease = client.issuedReleases?.get(requestReleaseIdentityKey(request));
  if (issuedRelease === undefined) return text("project-release-refused", 409);
  rememberIssuedRelease(client, issuedRelease);
  return handleProgram(
    request,
    pathname,
    ask,
    clientId!,
    opened,
    programReach,
    issuedRelease,
    (candidate) => client.issuedReleases?.get(releaseIdentityKey(candidate)),
    undefined,
    rq.assertionClaims,
    // The page's own mark, or the gateway's project partial preview shown to it.
    pathname === PROGRAM_PATHS_V1.call &&
      (request.headers.get(PARTIAL_PREVIEW_HEADER) === "1" ||
        (core.applicationPreview?.partialProjectionId !== undefined &&
          core.previewEligible(client))),
  );
}
