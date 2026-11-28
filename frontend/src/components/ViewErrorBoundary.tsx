import { isRouteErrorResponse, useRouteError } from "react-router";

// The view-level boundary. It renders WHERE THE VIEW WOULD BE — inside the
// shell's main — so a throw in one view leaves the sidebar, the capture bar
// and every nav link standing. The root boundary above still owns what is
// genuinely app-wide: a refused bootstrap, or the shell itself throwing.
//
// No retry button. The throw is deterministic against the view and the store
// it just read, so re-running it produces the same screen; navigation is the
// recovery, because the surviving sidebar is what changes the data. The cause
// and the dev-only stack ride here for the same reason they ride at the root:
// a desktop build has no server logs, so this screen is the only reader.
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
