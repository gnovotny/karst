import {
  bindProjectAuthoringSessionFifo,
  type ProjectAuthoring,
  type ProjectAuthoringCoordinator,
} from "./project-authoring.js";

export interface ProjectAuthoringSessionFifo {
  bindProjectAuthoring(coordinator: ProjectAuthoringCoordinator): ProjectAuthoring;
}

/** Final Session writer ownership, without a second source preparation. */
export function createProjectAuthoringSessionFifo(): ProjectAuthoringSessionFifo {
  let bound = false;
  let tail: Promise<void> = Promise.resolve();
  const enqueue = <T>(work: () => Promise<T>): Promise<T> => {
    const result = tail.then(work);
    tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
  return Object.freeze({
    bindProjectAuthoring(coordinator: ProjectAuthoringCoordinator): ProjectAuthoring {
      if (bound) throw new TypeError("Session already has a final ProjectAuthoring façade");
      const authoring = bindProjectAuthoringSessionFifo(coordinator, enqueue);
      bound = true;
      return authoring;
    },
  });
}
