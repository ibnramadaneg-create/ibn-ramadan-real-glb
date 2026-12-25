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

export default function ErrorScreen() {
  const { client } = useLiveAPIContext();
  const [error, setError] = useState<{ message?: string } | null>(null);

  useEffect(() => {
    function onError(error: ErrorEvent) {
      setError(error);
    }

    client.on('error', onError);

    return () => {
      client.off('error', onError);
    };
  }, [client]);

  const quotaErrorMessage =
    'تم الوصول إلى الحد اليومي المجاني للاتصال بالصوت في الوقت الحالي. حاول مرة أخرى غداً.';
  const missingKeyMessage =
    'مفتاح Gemini API غير مُعدّ على الخادم. يرجى إضافة GEMINI_API_KEY في لوحة Settings > Secrets.';

  let errorMessage = 'حدث خطأ ما. يرجى المحاولة مرة أخرى.';
  let rawMessage: string | null = error?.message || null;
  let tryAgainOption = true;
  if (error?.message?.includes('RESOURCE_EXHAUSTED')) {
    errorMessage = quotaErrorMessage;
    rawMessage = null;
    tryAgainOption = false;
  } else if (
    error?.message?.includes('GEMINI_API_KEY') ||
    error?.message?.includes('API key is not configured')
  ) {
    errorMessage = missingKeyMessage;
    rawMessage = null;
  }

  if (!error) {
    return <div style={{ display: 'none' }} />;
  }

  return (
    <div className="error-screen" dir="rtl">
      <span
        className="material-symbols-outlined error-screen-icon"
        aria-hidden="true"
      >
        wifi_off
      </span>
      <div className="error-message-container">{errorMessage}</div>
      {tryAgainOption ? (
        <button
          type="button"
          className="close-button button"
          onClick={() => {
            setError(null);
          }}
        >
          إغلاق
        </button>
      ) : null}
      {rawMessage ? (
        <div className="error-raw-message-container" dir="ltr">
          {rawMessage}
        </div>
      ) : null}
    </div>
  );
}
