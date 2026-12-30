/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import { useLiveAPIContext } from '@/contexts/LiveAPIContext';
import React, { useEffect, useState } from 'react';

export interface ExtendedErrorType {
  code?: number;
  message?: string;
  status?: string;
}

function isArabicText(text: string): boolean {
  return /[\u0600-\u06FF]/.test(text);
}

function classifyError(message: string): {
  icon: string;
  text: string;
  raw: string | null;
  canClose: boolean;
} {
  if (!message) {
    return {
      icon: 'error_outline',
      text: 'حدث خطأ أثناء المحادثة الصوتية. يرجى المحاولة مرة أخرى.',
      raw: null,
      canClose: true,
    };
  }

  if (message.includes('RESOURCE_EXHAUSTED')) {
    return {
      icon: 'hourglass_disabled',
      text: 'تم الوصول إلى الحد اليومي المجاني للاتصال بالصوت في الوقت الحالي. حاول مرة أخرى غداً.',
      raw: null,
      canClose: false,
    };
  }

  if (
    message.includes('RATE_LIMITED') ||
    /too many|rate limit/i.test(message)
  ) {
    return {
      icon: 'speed',
      text: 'تم فتح عدد كبير من الجلسات في وقت قصير. انتظر قليلاً ثم حاول مرة أخرى.',
      raw: null,
      canClose: true,
    };
  }

  if (
    message.includes('GEMINI_API_KEY') ||
    message.includes('API key is not configured')
  ) {
    return {
      icon: 'key_off',
      text: 'مفتاح Gemini API غير مُعدّ على الخادم. يرجى إضافة GEMINI_API_KEY في لوحة Settings > Secrets.',
      raw: null,
      canClose: true,
    };
  }

  if (
    /NotAllowedError|PermissionDeniedError|permission denied|not allowed/i.test(
      message
    ) ||
    message.includes('رفض إذن الميكروفون')
  ) {
    return {
      icon: 'mic_off',
      text: isArabicText(message)
        ? message
        : 'تم رفض إذن الميكروفون. على iPhone Safari افتح الإعدادات > Safari > الميكروفون أو اضغط أيقونة (aA / القفل) بجانب الرابط واختر «السماح»، ثم أعد المحاولة.',
      raw: null,
      canClose: true,
    };
  }

  if (
    /NotFoundError|DevicesNotFoundError/i.test(message) ||
    message.includes('لم يتم العثور على ميكروفون')
  ) {
    return {
      icon: 'mic_off',
      text: isArabicText(message)
        ? message
        : 'لم يتم العثور على ميكروفون متصل بهذا الجهاز.',
      raw: null,
      canClose: true,
    };
  }

  if (
    /NotReadableError|TrackStartError/i.test(message) ||
    message.includes('قيد الاستخدام من تطبيق آخر') ||
    message.includes('تعذر التقاط أي إشارة من الميكروفون') ||
    message.includes('انقطع اتصال الميكروفون')
  ) {
    return {
      icon: 'mic_off',
      text: isArabicText(message)
        ? message
        : 'تعذر التقاط الصوت من الميكروفون. قد يكون مستخدماً من تطبيق آخر أو مكالمة.',
      raw: null,
      canClose: true,
    };
  }

  if (
    /SecurityError|isSecureContext|HTTPS/i.test(message) ||
    message.includes('اتصالاً آمناً')
  ) {
    return {
      icon: 'lock',
      text: isArabicText(message)
        ? message
        : 'متصفح Safari يمنع تشغيل الميكروفون إلا عبر اتصال آمن (HTTPS).',
      raw: null,
      canClose: true,
    };
  }

  if (
    message.includes('AUDIO_CONTEXT') ||
    message.includes('نظام الصوت') ||
    message.includes('أوقف متصفح Safari')
  ) {
    return {
      icon: 'volume_off',
      text: isArabicText(message)
        ? message
        : 'أوقف متصفح Safari نظام الصوت مؤقتاً. اضغط على زر الميكروفون مرة أخرى للمتابعة.',
      raw: null,
      canClose: true,
    };
  }

  if (
    /WebSocket|closed before connect|Connection timeout|Failed to fetch|network/i.test(
      message
    ) ||
    message.includes('انقطع الاتصال')
  ) {
    return {
      icon: 'wifi_off',
      text: isArabicText(message)
        ? message
        : 'تعذر الاتصال بخادم الصوت حالياً. تأكد من اتصالك بالإنترنت ثم اضغط للمحاولة مرة أخرى.',
      raw: null,
      canClose: true,
    };
  }

  if (isArabicText(message)) {
    return {
      icon: 'error_outline',
      text: message,
      raw: null,
      canClose: true,
    };
  }

  return {
    icon: 'wifi_off',
    text: 'حدث خطأ أثناء الاتصال بالمساعد الصوتي. يرجى المحاولة مرة أخرى.',
    raw: message,
    canClose: true,
  };
}

export default function ErrorScreen() {
  const { client } = useLiveAPIContext();
  const [error, setError] = useState<{ message?: string } | null>(null);

  useEffect(() => {
    function onError(err: ErrorEvent) {
      const msg = err?.message || String(err?.error || '');
      if (msg.includes('AUTH_REQUIRED')) {
        setError({ message: 'الخدمة المطلوبة غير متاحة في وضع الزائر الحالي.' });
        return;
      }
      setError({ message: msg });
    }

    client.on('error', onError);

    return () => {
      client.off('error', onError);
    };
  }, [client]);

  if (!error) {
    return <div style={{ display: 'none' }} />;
  }

  const info = classifyError(error.message || '');

  return (
    <div className="error-screen" dir="rtl" role="alert">
      <span
        className="material-symbols-outlined error-screen-icon"
        aria-hidden="true"
      >
        {info.icon}
      </span>
      <div className="error-message-container">{info.text}</div>
      {info.canClose ? (
        <button
          type="button"
          className="close-button button"
          onClick={() => {
            setError(null);
          }}
        >
          حسناً
        </button>
      ) : null}
      {info.raw ? (
        <div className="error-raw-message-container" dir="ltr">
          {info.raw}
        </div>
      ) : null}
    </div>
  );
}
