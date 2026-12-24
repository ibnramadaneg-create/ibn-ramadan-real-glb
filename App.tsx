/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import { useState } from 'react';
import { BrandMobileHeader, BrandSidePanel, ServicesGrid } from './components/brand/BrandPanel';
import ControlTray from './components/console/control-tray/ControlTray';
import ErrorScreen from './components/demo/ErrorSreen';
import KeynoteCompanion from './components/demo/keynote-companion/KeynoteCompanion';
import ExcelConverterModal from './components/excel/ExcelConverterModal';
import { LiveAPIProvider } from './contexts/LiveAPIContext';

const API_KEY = 'server-side';

/**
 * Branded RTL Arabic showcase for "مؤسسة ابن رمضان":
 * - Desktop: Right-side brand identity & 5 service cards | Center/Left 3D AI stage + controls
 * - Mobile / Compact: Top compact logo header -> 3D stage + controls -> services grid
 */
function App() {
  const [excelModalOpen, setExcelModalOpen] = useState(false);

  return (
    <div className="App" dir="rtl">
      <div className="brand-grid-bg" aria-hidden="true" />
      <div className="brand-stage-glow" aria-hidden="true" />

      <LiveAPIProvider apiKey={API_KEY}>
        <ErrorScreen />
        <BrandMobileHeader />

        <div className="showcase-layout">
          <BrandSidePanel />

          <section className="stage-column" aria-label="ابن رمضان AI">
            <div className="streaming-console">
              <main>
                <div className="main-app-area">
                  <KeynoteCompanion />
                </div>

                <div className="stage-controls-stack">
                  <ControlTray />
                  <button
                    type="button"
                    className="excel-trigger-btn"
                    onClick={() => setExcelModalOpen(true)}
                  >
                    <span className="material-symbols-outlined excel-trigger-icon" aria-hidden="true">
                      table_chart
                    </span>
                    <span>تحويل صورة أو نص إلى إكسيل</span>
                  </button>
                </div>
              </main>
            </div>
          </section>

          <div className="mobile-services-wrap">
            <ServicesGrid className="services-grid-mobile" />
          </div>
        </div>

        <footer className="brand-footer">
          © مؤسسة ابن رمضان — جميع الحقوق محفوظة · تطوير المهندس سعد رمضان
        </footer>

        <ExcelConverterModal
          open={excelModalOpen}
          onClose={() => setExcelModalOpen(false)}
        />
      </LiveAPIProvider>
    </div>
  );
}

export default App;
