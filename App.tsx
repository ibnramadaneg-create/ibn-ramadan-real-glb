/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import { useState } from 'react';
import { BrandTopHeader, ServicesDrawerModal } from './components/brand/BrandPanel';
import type { CharacterStatus } from './components/companion/GlbCharacterStage';
import ControlTray from './components/console/control-tray/ControlTray';
import ErrorScreen from './components/demo/ErrorSreen';
import KeynoteCompanion from './components/demo/keynote-companion/KeynoteCompanion';
import ExcelConverterModal from './components/excel/ExcelConverterModal';
import { LiveAPIProvider } from './contexts/LiveAPIContext';

const API_KEY = 'server-side';

/**
 * Full-viewport RTL Arabic command studio for "مؤسسة ابن رمضان":
 * - Centered hexagonal IR logo + Arabic/English title + corner menu button (≡)
 * - Heroic frameless 3D GLB stage with tap-to-talk + status pill + active-only conversation panel
 * - Centered glowing mic button flanked symmetrically by real-audio cyan waveforms + stop & utility buttons
 * - Single footer credit line framed by subtle cyan side lines
 */
function App() {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [excelModalOpen, setExcelModalOpen] = useState(false);
  const [status, setStatus] = useState<CharacterStatus>('idle');

  return (
    <div className="App" dir="rtl">
      <div className="brand-grid-bg" aria-hidden="true" />
      <div className="brand-stage-glow" aria-hidden="true" />

      <LiveAPIProvider apiKey={API_KEY}>
        <ErrorScreen />
        <BrandTopHeader onOpenDrawer={() => setDrawerOpen(true)} />

        <div className="showcase-layout">
          <section className="stage-column" aria-label="ابن رمضان AI">
            <div className="streaming-console">
              <main>
                <div className="main-app-area">
                  <KeynoteCompanion onStatusChange={setStatus} />
                </div>

                <div className="stage-controls-stack">
                  <ControlTray
                    status={status}
                    onOpenDrawer={() => setDrawerOpen(true)}
                  />
                </div>
              </main>
            </div>
          </section>
        </div>

        <footer className="brand-footer">
          <span className="brand-footer-line" aria-hidden="true" />
          <span className="brand-footer-text">
            © مؤسسة ابن رمضان — جميع الحقوق محفوظة · تطوير المهندس سعد رمضان
          </span>
          <span className="brand-footer-line" aria-hidden="true" />
        </footer>

        <ServicesDrawerModal
          open={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          onOpenExcel={() => {
            setDrawerOpen(false);
            setExcelModalOpen(true);
          }}
        />

        <ExcelConverterModal
          open={excelModalOpen}
          onClose={() => setExcelModalOpen(false)}
        />
      </LiveAPIProvider>
    </div>
  );
}

export default App;
