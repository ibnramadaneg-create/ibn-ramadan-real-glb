/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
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

/**
 * Reusable 2x2 grid of compact glassmorphic service cards matching the brand palette.
 */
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
 * Desktop right-side branded identity panel displaying the hexagonal emblem,
 * company title, glowing cyan subtitle, tagline, and 4 compact service cards.
 */
export function BrandSidePanel() {
  return (
    <aside className="brand-side-panel" aria-label="مؤسسة ابن رمضان">
      <div className="brand-identity">
        <div className="brand-logo-wrap">
          <BrandLogo size={84} />
        </div>
        <h1 className="brand-title">مؤسسة ابن رمضان</h1>
        <p className="brand-subtitle">ابن رمضان AI — مساعدك الرقمي الذكي</p>
        <p className="brand-tagline">
          شريكك في النمو الرقمي وبناء حضور احترافي على الإنترنت.
        </p>
      </div>

      <div className="brand-divider" aria-hidden="true" />

      <ServicesGrid className="services-grid-desktop" />
    </aside>
  );
}

/**
 * Compact top header used on mobile and narrow preview viewports.
 */
export function BrandMobileHeader() {
  return (
    <header className="brand-mobile-header">
      <BrandLogo size={42} />
      <div className="brand-mobile-text">
        <span className="brand-mobile-title">مؤسسة ابن رمضان</span>
        <span className="brand-mobile-subtitle">ابن رمضان AI — مساعدك الرقمي الذكي</span>
      </div>
    </header>
  );
}
