import { Link, isRouteErrorResponse, useRouteError } from "react-router";

// Root error boundary: generic heading + retry link, and the cause beneath it — not a nicety:
// a desktop build has no server logs and no second reader, so this screen is the only place a refused bootstrap or bindings rejection can be read; the stack is dev-only, 404s keep their heading alone.
export default function RootErrorBoundary() {
  const error = useRouteError();

  let message = "Something went wrong.";
  if (isRouteErrorResponse(error)) {
    message = error.status === 404 ? "Page not found." : `Error ${error.status}.`;
  }

  const cause = isRouteErrorResponse(error)
    ? null
    : error instanceof Error
      ? error.message
      : error == null
        ? null
        : String(error);
  const stack = error instanceof Error ? error.stack : null;

  return (
    <main style={{ padding: "2rem" }} role="alert">
      <h1>{message}</h1>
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
      <p>
        <Link to="/">Try again</Link>
      </p>
    </main>
  );
}
