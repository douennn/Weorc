import { isRouteErrorResponse, useRouteError } from "react-router";

// The view-level boundary: it renders WHERE THE VIEW WOULD BE, so a throw leaves the sidebar,
// capture bar and nav links standing. No retry — the throw is deterministic, navigation is the recovery; cause + dev-only stack ride here because a desktop build has no server logs: this screen is the only reader.
export default function ViewErrorBoundary() {
  const error = useRouteError();

  const cause = isRouteErrorResponse(error)
    ? `Error ${error.status}`
    : error instanceof Error
      ? error.message
      : error == null
        ? null
        : String(error);
  const stack = error instanceof Error ? error.stack : null;

  return (
    <div role="alert" style={{ padding: "2rem" }}>
      {/* Not the root's heading: the root screen means the app is gone,
          this one means the app is fine and this view is not. */}
      <h1>This view couldn't load.</h1>
      {cause && (
        <p
          data-testid="error-cause"
          style={{
            color: "var(--mantine-color-dimmed)",
            fontSize: "var(--mantine-font-size-sm)",
            maxWidth: "60ch",
            overflowWrap: "anywhere",
          }}
        >
          {cause}
        </p>
      )}
      {import.meta.env.DEV && stack && (
        <pre
          data-testid="error-stack"
          style={{
            whiteSpace: "pre-wrap",
            overflowX: "auto",
            maxWidth: "60ch",
            fontSize: 12,
            color: "var(--mantine-color-dimmed)",
          }}
        >
          {stack}
        </pre>
      )}
    </div>
  );
}
