/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import { useEffect, useState } from 'react';
import { useConversations } from '@/contexts/ConversationContext';
import type { AddressForm } from '@/lib/conversation-state';
import BrandLogo from './BrandLogo';
import OwnerVoiceEnrollmentSection from '@/components/voice/OwnerVoiceEnrollmentSection';
import MyDevicesPanel from '@/components/devices/MyDevicesPanel';

export interface BrandService {
  icon: string;
  title: string;
  description: string;
}

export const BRAND_SERVICES: BrandService[] = [
  {
    icon: 'campaign',
    title: 'إعلانات ميديا',
    description: 'تخطيط وإدارة الحملات الممولة لزيادة المبيعات والوصول.',
  },
  {
    icon: 'code',
    title: 'تطوير المواقع',
    description: 'تصميم وبرمجة مواقع سريعة ومتجاوبة للشركات والمتاجر.',
  },
  {
    icon: 'share',
    title: 'تأسيس صفحات السوشيال',
    description: 'بناء الهوية الرقمية وتجهيز الصفحات بشكل احترافي.',
  },
  {
    icon: 'verified',
    title: 'توثيق الحسابات',
    description: 'تجهيز الملفات واستيفاء متطلبات التوثيق الرسمية.',
  },
  {
    icon: 'table_chart',
    title: 'خدمات الإكسيل والوورد',
    description: 'إنشاء وتنسيق الجداول والتقارير وتحويل الصور والبيانات إلى ملفات Excel جاهزة.',
  },
];

export function ServicesGrid({ className = '' }: { className?: string }) {
  return (
    <ul className={`services-grid ${className}`} aria-label="خدمات مؤسسة ابن رمضان">
      {BRAND_SERVICES.map(service => (
        <li key={service.title} className="service-card">
          <span className="service-card-icon-wrap" aria-hidden="true">
            <span className="material-symbols-outlined service-card-icon">
              {service.icon}
            </span>
          </span>
          <div className="service-card-body">
            <h3 className="service-card-title">{service.title}</h3>
            <p className="service-card-desc">{service.description}</p>
          </div>
        </li>
      ))}
    </ul>
  );
}

/**
 * Centered hero header matching the reference layout:
 * - Hexagonal IR metallic/cyan logo + vertical divider + Arabic & English brand names
 * - Centered cyan-accented tagline right beneath
 * - Single circular menu button (≡) in the top corner opening the Services & Session drawer
 */
export function BrandTopHeader({
  onOpenDrawer,
  onToggleVoiceStudio,
  voiceStudioOpen = false,
}: {
  onOpenDrawer: () => void;
  onToggleVoiceStudio?: () => void;
  voiceStudioOpen?: boolean;
}) {
  return (
    <header className="brand-top-header">
      <button
        type="button"
        className={`header-voices-btn${voiceStudioOpen ? ' is-active' : ''}`}
        onClick={onToggleVoiceStudio}
        aria-expanded={voiceStudioOpen}
        aria-label="الأصوات — فتح أو إغلاق استوديو الأصوات"
        title="استوديو الأصوات"
      >
        <span className="material-symbols-outlined" aria-hidden="true">
          graphic_eq
        </span>
        <span className="header-voices-label">الأصوات</span>
      </button>

      <div className="brand-top-center">
        <div className="brand-top-identity">
          <BrandLogo size={54} className="brand-top-logo" />
          <span className="brand-top-divider" aria-hidden="true" />
          <div className="brand-top-text">
            <h1 className="brand-top-title">مؤسسة ابن رمضان</h1>
            <span className="brand-top-en" dir="ltr">
              IBN RAMADAN AI
            </span>
          </div>
        </div>
        <p className="brand-top-subtitle">
          <span className="brand-top-subtitle-accent">ابن رمضان AI</span>
          {' — مساعدك الرقمي الذكي'}
        </p>
      </div>

      <button
        type="button"
        className="services-drawer-trigger"
        onClick={onOpenDrawer}
        aria-label="القائمة والخدمات والجلسة الحالية"
        title="الخدمات والجلسة الحالية"
      >
        <span className="material-symbols-outlined" aria-hidden="true">
          menu
        </span>
      </button>
    </header>
  );
}

const ADDRESS_OPTIONS: { value: AddressForm; label: string }[] = [
  { value: 'auto', label: 'تلقائي (حسب الصوت والسياق)' },
  { value: 'masculine', label: 'مذكر' },
  { value: 'feminine', label: 'مؤنث' },
  { value: 'neutral', label: 'محايد' },
];

type DrawerTab = 'services' | 'session' | 'devices' | 'owner';

/**
 * Slide-out Services & Session Drawer opened from the top-corner menu button (≡).
 * - "الخدمات" (default): All 5 agency services + Excel converter tool.
 * - "الجلسة الحالية": Tab-scoped guest session status, message count, New Conversation,
 *   End Session, address preference, and temporary privacy notice (no login, no cloud save).
 */
export function ServicesDrawerModal({
  open,
  onClose,
  onOpenExcel,
  onOpenVoiceStudio,
  onNewConversation,
  onEndSession,
  connected,
}: {
  open: boolean;
  onClose: () => void;
  onOpenExcel: () => void;
  onOpenVoiceStudio?: () => void;
  onNewConversation: () => void;
  onEndSession: () => void;
  connected: boolean;
}) {
  const { messages, restoredFromHistory, activeAddressForm, setConversationAddressForm } =
    useConversations();
  const [tab, setTab] = useState<DrawerTab>('services');

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const sessionStateText = connected
    ? 'جلسة صوتية نشطة الآن'
    : restoredFromHistory && messages.length > 0
      ? 'جلسة مستعادة مؤقتاً'
      : messages.length > 0
        ? 'جلسة مفتوحة في هذا التبويب'
        : 'جاهز لبدء محادثة جديدة';

  return (
    <div
      className="services-drawer-backdrop"
      role="presentation"
      onClick={ev => {
        if (ev.target === ev.currentTarget) onClose();
      }}
    >
      <aside
        className="services-drawer-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="services-drawer-title"
        dir="rtl"
      >
        <div className="services-drawer-header">
          <div className="services-drawer-heading">
            <BrandLogo size={36} />
            <div>
              <h2 id="services-drawer-title" className="services-drawer-title">
                ابن رمضان AI
              </h2>
              <p className="services-drawer-subtitle">
                {tab === 'services'
                  ? 'خدمات مؤسسة ابن رمضان'
                  : tab === 'session'
                    ? 'إدارة الجلسة الحالية'
                    : tab === 'devices'
                      ? 'إدارة أجهزة Windows المرتبطة'
                      : 'إعدادات بصمة صوت المالك'}
              </p>
            </div>
          </div>
          <button
            type="button"
            className="services-drawer-close"
            onClick={onClose}
            aria-label="إغلاق القائمة"
            title="إغلاق"
          >
            <span className="material-symbols-outlined">close</span>
          </button>
        </div>

        <div className="sidebar-tabs" role="tablist" aria-label="أقسام القائمة">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'services'}
            className={`sidebar-tab${tab === 'services' ? ' is-active' : ''}`}
            onClick={() => setTab('services')}
          >
            <span className="material-symbols-outlined" aria-hidden="true">
              apps
            </span>
            <span>الخدمات</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'session'}
            className={`sidebar-tab${tab === 'session' ? ' is-active' : ''}`}
            onClick={() => setTab('session')}
          >
            <span className="material-symbols-outlined" aria-hidden="true">
              forum
            </span>
            <span>الجلسة</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'devices'}
            className={`sidebar-tab${tab === 'devices' ? ' is-active' : ''}`}
            onClick={() => setTab('devices')}
          >
            <span className="material-symbols-outlined" aria-hidden="true">
              desktop_windows
            </span>
            <span>أجهزتي</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'owner'}
            className={`sidebar-tab${tab === 'owner' ? ' is-active' : ''}`}
            onClick={() => setTab('owner')}
          >
            <span className="material-symbols-outlined" aria-hidden="true">
              fingerprint
            </span>
            <span>البصمة</span>
          </button>
        </div>

        {tab === 'services' ? (
          <div className="sidebar-services-pane">
            {onOpenVoiceStudio && (
              <button
                type="button"
                className="sidebar-voice-shortcut-btn"
                onClick={onOpenVoiceStudio}
              >
                <span className="material-symbols-outlined" aria-hidden="true">
                  graphic_eq
                </span>
                <span>الأصوات — فتح استوديو الأصوات</span>
              </button>
            )}
            <ServicesGrid className="services-grid-drawer" />
            <div className="services-drawer-actions">
              <button
                type="button"
                className="excel-trigger-btn"
                onClick={onOpenExcel}
              >
                <span className="material-symbols-outlined excel-trigger-icon" aria-hidden="true">
                  table_chart
                </span>
                <span>تحويل صورة أو نص إلى إكسيل</span>
              </button>
            </div>
          </div>
        ) : tab === 'session' ? (
          <div className="sidebar-history-pane">
            <div className="sidebar-session-card">
              <div className="sidebar-session-status">
                <span
                  className={`sidebar-session-dot${connected ? ' is-live' : messages.length > 0 ? ' is-active' : ''}`}
                  aria-hidden="true"
                />
                <span>{sessionStateText}</span>
              </div>
              <p className="sidebar-session-stat">
                عدد الرسائل في هذه الجلسة: <strong>{messages.length}</strong>
              </p>
              <div className="sidebar-privacy-note">
                <span className="material-symbols-outlined" aria-hidden="true">
                  shield
                </span>
                <span>
                  محادثاتك مؤقتة داخل علامة التبويب الحالية فقط ولا يتم حفظها سحابياً بشكل دائم.
                </span>
              </div>
            </div>

            <button
              type="button"
              className="sidebar-new-btn"
              onClick={onNewConversation}
            >
              <span className="material-symbols-outlined" aria-hidden="true">
                add_comment
              </span>
              <span>محادثة جديدة</span>
            </button>

            <button
              type="button"
              className="sidebar-end-btn"
              onClick={onEndSession}
              disabled={!connected && messages.length === 0}
            >
              <span className="material-symbols-outlined" aria-hidden="true">
                call_end
              </span>
              <span>إنهاء الجلسة</span>
            </button>

            <div className="sidebar-prefs-section">
              <label htmlFor="address-pref-select" className="sidebar-pref-label">
                أسلوب المخاطبة
              </label>
              <select
                id="address-pref-select"
                className="sidebar-address-select"
                value={activeAddressForm}
                onChange={ev => setConversationAddressForm(ev.target.value as AddressForm)}
              >
                {ADDRESS_OPTIONS.map(opt => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        ) : tab === 'devices' ? (
          <MyDevicesPanel />
        ) : (
          <OwnerVoiceEnrollmentSection />
        )}
      </aside>
    </div>
  );
}
