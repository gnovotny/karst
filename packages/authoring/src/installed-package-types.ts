/** The installed package declarations a project reads types from. */

/**
 * Where type analysis finds installed declarations: the project's
 * `node_modules`, read on demand. Installed files are trusted and named by
 * the dependency identity.
 */
export interface InstalledPackageTypesV1 {
  /** The directory holding the project's `node_modules`. */
  readonly root: string;
  /** Changes whenever the installed files may; module versions include it. */
  readonly identity: string;
}
