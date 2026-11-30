/**
 * Keeps a UI rendering error from blanking the app: the workspace shows the
 * error with a Retry button; audio and the patch are unaffected (they don't
 * live in React), so nothing is lost.
 */
import { Component, type ReactNode } from 'react';

export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  override componentDidCatch(error: Error): void {
    console.error('UI error:', error);
  }
  override render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="ui-error" role="alert">
        <p>
          The workspace hit a display error: <code>{this.state.error.message}</code>. Audio and your patch are unaffected.
        </p>
        <button type="button" onClick={() => this.setState({ error: null })}>
          Retry
        </button>
      </div>
    );
  }
}
