/**
 * A gateway composed as the runtime composes it: the author routes' ports and the program side
 * sit behind one author request port (`createAuthorRequests`), and the gateway forwards to it.
 */
import { createAuthorRequests, type AuthorRequestsOptionsV1 } from "../../src/author-routes.js";
import type { ProgramOwnersV1 } from "../../src/program-owners-mirror.js";
import {
  createProjectBrowserGateway,
  type ProjectBrowserGateway,
  type ProjectBrowserGatewayOptions,
} from "../../src/project-browser-service.js";
import { projectPublicationEnvironmentNames } from "../../src/publication-store.js";
import { crossedAuthorRequests } from "./crossed-author-requests.js";

/** Options only authoring reads; `portsWired` goes to both. */
const AUTHOR_ONLY: ReadonlySet<string> = new Set([
  "history",
  "dependencies",
  "configuration",
  "secrets",
  "servedEnvironmentNames",
  "projectLifecycle",
  "projectExport",
  "projectDeploy",
  "projection",
  "program",
  "programStyles",
  "programGeneration",
  "programExists",
  "programNames",
  "programLifetimes",
  "programQuestions",
  "programNameHead",
  "programMountContext",
  "programWorkspace",
  "control",
]);
const BOTH: ReadonlySet<string> = new Set(["portsWired"]);

/** `programNames` is authoring's index; serving reads it as its owner mirror (`programOwners`). */
export type AuthoringGatewayOptions = ProjectBrowserGatewayOptions &
  Omit<AuthorRequestsOptionsV1, "portsWired">;

/** Splits `options` by key, copying property descriptors so a getter is read only where it is used. */
export function createAuthoringGateway(options: AuthoringGatewayOptions): ProjectBrowserGateway {
  const serving: Record<string, unknown> = {};
  const authoring: Record<string, unknown> = {};
  let gateway: ProjectBrowserGateway | undefined;
  // The served release's names, as the runtime reads them from its owner.
  authoring.servedEnvironmentNames = () => {
    const publication = gateway?.activeRecord?.publication;
    return publication === undefined ? [] : projectPublicationEnvironmentNames(publication);
  };
  for (const key of Object.keys(options)) {
    const descriptor = Object.getOwnPropertyDescriptor(options, key)!;
    if (AUTHOR_ONLY.has(key) || BOTH.has(key)) Object.defineProperty(authoring, key, descriptor);
    if (!AUTHOR_ONLY.has(key)) Object.defineProperty(serving, key, descriptor);
  }
  // The runtime's mirror equals the index once it applied every change; a test reads the index.
  const names = options.programNames;
  if (names !== undefined) serving.programOwners = (): ProgramOwnersV1 | undefined => names();
  // Authoring signs a program call's user with the signer the gateway's auth carries.
  const auth = options.auth;
  if (auth !== undefined)
    authoring.mintUserAssertion = (
      ...args: Parameters<NonNullable<AuthorRequestsOptionsV1["mintUserAssertion"]>>
    ) => auth.mintUserAssertion(...args);
  serving.authorRequests = crossedAuthorRequests(
    createAuthorRequests(authoring as AuthorRequestsOptionsV1),
  );
  gateway = createProjectBrowserGateway(serving as unknown as ProjectBrowserGatewayOptions);
  return gateway;
}
