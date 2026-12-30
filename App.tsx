/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import { useCallback, useState } from 'react';
import { BrandTopHeader, ServicesDrawerModal } from './components/brand/BrandPanel';
import type { CharacterStatus } from './components/companion/GlbCharacterStage';
import ControlTray from './components/console/control-tray/ControlTray';
import ErrorScreen from './components/demo/ErrorSreen';
import KeynoteCompanion from './components/demo/keynote-companion/KeynoteCompanion';
import ExcelConverterModal from './components/excel/ExcelConverterModal';
import VoiceStudioPanel from './components/voice/VoiceStudioPanel';
import { ConversationProvider, useConversations } from './contexts/ConversationContext';
import { DevicesProvider } from './contexts/DevicesContext';
import { LiveAPIProvider, useLiveAPIContext } from './contexts/LiveAPIContext';
import { VoiceStudioProvider, useVoiceStudio } from './contexts/VoiceStudioContext';

const API_KEY = 'server-side';

function AppShell() {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [excelModalOpen, setExcelModalOpen] = useState(false);
  const [status, setStatus] = useState<CharacterStatus>('idle');

  const { startNewConversation, clearSession } = useConversations();
  const { connected, endSession, resetVoiceEstimate } = useLiveAPIContext();
  const { studioOpen, toggleStudio, setStudioOpen } = useVoiceStudio();

  const handleNewConversation = useCallback(() => {
    if (connected) endSession();
    startNewConversation();
    resetVoiceEstimate();
    setDrawerOpen(false);
  }, [connected, endSession, startNewConversation, resetVoiceEstimate]);

  const handleEndSession = useCallback(() => {
    if (connected) endSession();
    clearSession();
    resetVoiceEstimate();
    setDrawerOpen(false);
  }, [connected, endSession, clearSession, resetVoiceEstimate]);

  return (
    <div className="App" dir="rtl">
      <div className="brand-grid-bg" aria-hidden="true" />
      <div className="brand-stage-glow" aria-hidden="true" />

      <ErrorScreen />
      <BrandTopHeader
        onOpenDrawer={() => setDrawerOpen(true)}
        onToggleVoiceStudio={toggleStudio}
        voiceStudioOpen={studioOpen}
      />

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
        onOpenVoiceStudio={() => {
          setDrawerOpen(false);
          setStudioOpen(true);
        }}
        onNewConversation={handleNewConversation}
        onEndSession={handleEndSession}
        connected={connected}
      />

      <VoiceStudioPanel />

      <ExcelConverterModal
        open={excelModalOpen}
        onClose={() => setExcelModalOpen(false)}
      />
    </div>
  );
}

/**
 * Full-viewport RTL Arabic command studio for "مؤسسة ابن رمضان":
 * - Centered hexagonal IR logo + Arabic/English title + corner menu button (≡)
 * - Heroic frameless 3D GLB stage with tap-to-talk + interruption-safe voice continuity
 * - Direct guest access with tab-scoped sessionStorage memory + Services & Excel drawer
 * - Non-blocking Voice Studio side panel (Browser Voices + Gemini Live Voices)
 * - Single footer credit line framed by subtle cyan side lines
 */
function App() {
  return (
    <ConversationProvider>
      <VoiceStudioProvider>
        <DevicesProvider>
          <LiveAPIProvider apiKey={API_KEY}>
            <AppShell />
          </LiveAPIProvider>
        </DevicesProvider>
      </VoiceStudioProvider>
    </ConversationProvider>
  );
}

export default App;
