// A page with an embedded program mount. `program-client-only.test.ts` compiles
// this one source for the server (Solid's server build) and for the hydrating client.
import { createContext } from "solid-js";
import { Program } from "../../../client-runtime/src/image/program";
import type { ProgramMountStatus } from "../../../client-runtime/src/image/program-host";

export const Theme = createContext("default-theme");

export const statuses: ProgramMountStatus[] = [];

export function App() {
  return (
    <main>
      <h1>Page</h1>
      <Theme value="page-theme">
        <Program
          id="prog-1"
          props={{ label: "hello" }}
          fallback={<p class="placeholder">Loading program</p>}
          onStatus={(status) => statuses.push(status)}
        />
      </Theme>
      <footer>end</footer>
    </main>
  );
}
