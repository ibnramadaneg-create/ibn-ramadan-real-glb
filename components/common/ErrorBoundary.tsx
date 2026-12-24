/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import { Component, type ErrorInfo, type ReactNode } from 'react';

export interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

/**
 * Root-level RTL Arabic ErrorBoundary that prevents blank screens in production
 * if any unexpected runtime error occurs during render or lifecycle execution.
 */
export default class ErrorBoundary extends Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  public state: ErrorBoundaryState = {
    hasError: false,
    errorMessage: '',
  };

  public static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'Unknown runtime error',
    };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('[ErrorBoundary] Uncaught application error:', error, errorInfo);
  }

  private handleReload = () => {
    try {
      window.location.reload();
    } catch {
      this.setState({ hasError: false, errorMessage: '' });
    }
  };

  public render() {
    if (this.state.hasError) {
      return (
        <div className="error-boundary-screen" dir="rtl" role="alert">
          <div className="error-boundary-card">
            <span className="error-boundary-icon-wrap" aria-hidden="true">
              <span className="material-symbols-outlined">warning</span>
            </span>
            <h1 className="error-boundary-title">عذراً، حدث خطأ غير متوقع</h1>
            <p className="error-boundary-desc">
              تعذر تحميل واجهة التطبيق بشكل صحيح في هذه الجلسة. اضغط على إعادة المحاولة لتشغيل التطبيق من جديد.
            </p>
            {this.state.errorMessage && (
              <details className="error-boundary-details">
                <summary>تفاصيل الخطأ</summary>
                <pre className="error-boundary-raw" dir="ltr">
                  {this.state.errorMessage}
                </pre>
              </details>
            )}
            <button
              type="button"
              className="error-boundary-retry-btn"
              onClick={this.handleReload}
            >
              <span className="material-symbols-outlined" aria-hidden="true">
                refresh
              </span>
              <span>إعادة المحاولة</span>
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
