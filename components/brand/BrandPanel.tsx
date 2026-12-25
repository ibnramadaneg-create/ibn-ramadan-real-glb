/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import { useEffect } from 'react';
import BrandLogo from './BrandLogo';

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
 * - Single circular menu button (≡) in the top corner opening the slide-over drawer
 */
export function BrandTopHeader({ onOpenDrawer }: { onOpenDrawer: () => void }) {
  return (
    <header className="brand-top-header">
      <div className="brand-top-spacer" aria-hidden="true" />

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
        aria-label="القائمة والخدمات والأدوات"
        title="الخدمات والأدوات"
      >
        <span className="material-symbols-outlined" aria-hidden="true">
          menu
        </span>
      </button>
    </header>
  );
}

/**
 * Sleek slide-over drawer opened from the top-corner circular menu button,
 * containing the 5 service cards and the Excel converter tool.
 */
export function ServicesDrawerModal({
  open,
  onClose,
  onOpenExcel,
}: {
  open: boolean;
  onClose: () => void;
  onOpenExcel: () => void;
}) {
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  if (!open) return null;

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
            <BrandLogo size={38} />
            <div>
              <h2 id="services-drawer-title" className="services-drawer-title">
                خدمات مؤسسة ابن رمضان
              </h2>
              <p className="services-drawer-subtitle">
                شريكك في النمو الرقمي وبناء حضور احترافي على الإنترنت.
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
      </aside>
    </div>
  );
}
