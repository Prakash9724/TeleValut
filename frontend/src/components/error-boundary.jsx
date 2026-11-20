import React from "react";
import { AlertCircle, RefreshCw } from "lucide-react";

export class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  componentDidCatch(error, errorInfo) {
    console.error("ErrorBoundary caught an error:", error, errorInfo);
  }

  reset = () => {
    this.setState({ hasError: false, error: null });
  };

  render() {
    if (this.state.hasError) {
      if (this.props.fallback) {
        return this.props.fallback(this.state.error, this.reset);
      }
      return (
        <div className="bg-sheet border border-rule rounded-panel p-6 max-w-sm text-center shadow-lg text-ink m-auto">
          <AlertCircle className="w-8 h-8 text-fault mx-auto mb-2" />
          <h3 className="text-sm font-semibold mb-1">Preview failed to render</h3>
          <p className="text-xs text-slate mb-4">
            {this.state.error?.message || "An unexpected error occurred while displaying this preview."}
          </p>
          <button
            type="button"
            onClick={this.reset}
            className="px-3 py-1.5 bg-ink text-sheet text-xs font-medium rounded-btn hover:opacity-90 inline-flex items-center gap-1.5"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Retry
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}

