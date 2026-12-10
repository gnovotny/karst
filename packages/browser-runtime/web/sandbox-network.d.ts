export type SandboxNetworkPolicy =
  | { readonly mode: "none" }
  | {
      readonly mode: "relay";
      /** The HTTP relay's same-origin path. */
      readonly http?: string;
      readonly wisp?: { readonly url: string; readonly hosts: readonly string[] };
    };
export function sandboxNetworkPolicy(network: unknown): SandboxNetworkPolicy;
