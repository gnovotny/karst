import "./app.css";
import { Meta, Title } from "@solidjs/meta";
import { ErrorState, provideApp } from "karst/catalog";
import { Errored, Show } from "solid-js";
import { app } from "./app-config";
import { Router } from "./router";

export default function App() {
  provideApp(app);
  return (
    <>
      <Title>{app.title ?? app.name ?? "Karst"}</Title>
      <Show when={app.description}>
        <Meta name="description" content={app.description} />
      </Show>
      <Router>
        {(props) => (
          <Errored fallback={(error, reset) => <ErrorState error={error()} onRetry={reset} />}>
            {props.children}
          </Errored>
        )}
      </Router>
    </>
  );
}
