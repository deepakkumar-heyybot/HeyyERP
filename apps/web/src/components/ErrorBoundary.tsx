import { Component, Suspense, type ReactNode } from "react";
import { Spinner } from "./ui";

type State = { error: Error | null };

/**
 * Catches a screen that failed to load or crashed (FE-P2-011): a lost network while a module's code
 * was downloading, or a new release replacing old files. Shows what happened and how to recover
 * instead of a blank page.
 */
export class ErrorBoundary extends Component<{ children: ReactNode; resetKey?: unknown }, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidUpdate(prev: { resetKey?: unknown }) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const chunk = /dynamically imported module|Loading chunk|Failed to fetch|import/i.test(error.message);
    return (
      <div className="card" role="alert" style={{ maxWidth: 560 }}>
        <div className="card-body stack">
          <h2 style={{ margin: 0, fontSize: 18 }}>{chunk ? "This screen could not be loaded" : "Something went wrong on this screen"}</h2>
          <p style={{ margin: 0 }}>
            {chunk
              ? "The connection dropped while the screen was downloading, or heyyERP was just updated. Reloading usually fixes it."
              : "Your data is safe. Reload the page; if it happens again, tell your administrator what you were doing."}
          </p>
          <div className="row" style={{ gap: 8 }}>
            <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>Reload</button>
            <button type="button" className="btn" onClick={() => this.setState({ error: null })}>Try again</button>
          </div>
        </div>
      </div>
    );
  }
}

/** A lazily loaded module with its own loading state and failure screen. */
export function ChunkBoundary({ children }: { children: ReactNode }) {
  return (
    <ErrorBoundary>
      <Suspense fallback={<Spinner label="Loading the screen" />}>{children}</Suspense>
    </ErrorBoundary>
  );
}
