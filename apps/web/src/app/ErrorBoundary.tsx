import { Component, type ErrorInfo, type ReactNode } from "react";
import { isChunkLoadError } from "~/features/version/decision";
import { reloadApp, reportChunkFailure } from "~/features/version/store";

interface Props { children: ReactNode; /** Smaller inline variant for panels. */ scope?: string; onReset?(): void }
interface State { error: Error | null }

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[${this.props.scope ?? "app"}]`, error, info.componentStack);
    if (isChunkLoadError(error)) reportChunkFailure("error boundary");
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const inline = !!this.props.scope;
    if (isChunkLoadError(error)) {
      // part of the app is gone from the server: almost certainly a redeploy
      return (
        <div className={`crash${inline ? " crash--inline" : ""}`} role="alert">
          <h2 className="crash__title">{inline ? `${this.props.scope} needs an update` : "Typst Collab was updated"}</h2>
          <p className="crash__msg">A part of the app could not be loaded because a newer version is available. Reload to update.</p>
          <div className="crash__actions">
            <button type="button" className="btn btn--primary" onClick={() => void reloadApp()}>Reload to update</button>
            {!inline && <a className="btn" href="/">Back to projects</a>}
          </div>
        </div>
      );
    }
    return (
      <div className={`crash${inline ? " crash--inline" : ""}`} role="alert">
        <h2 className="crash__title">{inline ? `${this.props.scope} hit a snag` : "Something went sideways"}</h2>
        <p className="crash__msg">{error.message}</p>
        <div className="crash__actions">
          <button type="button" className="btn btn--primary" onClick={() => { this.setState({ error: null }); this.props.onReset?.(); if (!inline) location.reload(); }}>
            {inline ? "Try again" : "Reload the app"}
          </button>
          {!inline && <a className="btn" href="/">Back to projects</a>}
        </div>
      </div>
    );
  }
}
