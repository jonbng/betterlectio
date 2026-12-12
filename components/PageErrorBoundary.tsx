import { Component, type ComponentChildren } from 'preact';
import { captureException } from '@/lib/posthog';

interface PageErrorBoundaryProps {
  /** Short page slug for telemetry (e.g. "opgaver"). */
  page: string;
  /** Tear down the redesign and show the native Lectio page again. */
  onShowNative: () => void;
  children?: ComponentChildren;
}

interface PageErrorBoundaryState {
  failed: boolean;
}

/**
 * Catches render errors in an injected redesign page so a bug never leaves the
 * student with a blank or half-rendered page. The fallback offers the native
 * Lectio page, which is still in the DOM underneath.
 */
export class PageErrorBoundary extends Component<PageErrorBoundaryProps, PageErrorBoundaryState> {
  state: PageErrorBoundaryState = { failed: false };

  static getDerivedStateFromError(): PageErrorBoundaryState {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    captureException(error, undefined, {
      source: 'page-error-boundary',
      page_component: this.props.page,
    });
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div
        role="alert"
        style={{
          margin: '2rem auto',
          maxWidth: '28rem',
          padding: '1.5rem',
          borderRadius: '0.75rem',
          border: '1px solid var(--border, #e5e5e5)',
          background: 'var(--card, #fff)',
          color: 'var(--foreground, #111)',
          textAlign: 'center',
        }}
      >
        <p style={{ fontWeight: 600, marginBottom: '0.5rem' }}>Noget gik galt med BetterLectio her</p>
        <p style={{ fontSize: '0.875rem', opacity: 0.75, marginBottom: '1rem' }}>
          Fejlen er rapporteret. Du kan se siden i Lectios eget design i mellemtiden.
        </p>
        <button
          type="button"
          onClick={() => this.props.onShowNative()}
          style={{
            padding: '0.5rem 1rem',
            borderRadius: '0.5rem',
            border: 'none',
            cursor: 'pointer',
            background: 'var(--primary, #111)',
            color: 'var(--primary-foreground, #fff)',
            fontWeight: 500,
          }}
        >
          Vis i Lectio
        </button>
      </div>
    );
  }
}
