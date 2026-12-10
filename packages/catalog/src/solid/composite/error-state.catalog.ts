import { catalogEntry } from "../../solid-roster/catalog-entry";

export default catalogEntry({
  facts: {
    ErrorState: {
      description: "Centred failure message with Try again, the fallback of a native Errored.",
      guidance:
        'Use it as an Errored fallback: <Errored fallback={(error, reset) => <ErrorState error={error()} onRetry={reset} />}>...</Errored>. It is a role="alert" region: a danger icon, "Something went wrong." and, only for these errors, a line under it: the message a server function threw ("A due date is required for tasks."), or "Could not reach the server." when the request got no answer. Any other error, such as a TypeError, shows the title alone. onRetry adds a secondary Try again button. Use LoadingState while the content loads and EmptyState once it is known to be empty.',
      relatedExports: ["LoadingState", "EmptyState", "Button"],
      section: "Overlays and feedback",
    },
  },
});
