import { Component, type ReactNode } from "react";

/**
 * Keeps one broken page from blanking the whole app: shows the error and a
 * reload button. Keyed by the page path in Layout, so moving away clears it.
 */
export class ErrorBoundary extends Component<{ children: ReactNode; title: string; reload: string }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.error(error);
    // A tab opened before a new version was deployed asks for files that no longer exist.
    if (/dynamically imported module|module script|Loading chunk/i.test(error.message) && !sessionStorage.getItem("ci-reloaded")) {
      sessionStorage.setItem("ci-reloaded", "1");
      location.reload();
    }
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="card crash">
        <h2>{this.props.title}</h2>
        <pre dir="ltr">{String(this.state.error.message || this.state.error)}</pre>
        <button className="primary" onClick={() => location.reload()}>{this.props.reload}</button>
      </div>
    );
  }
}
