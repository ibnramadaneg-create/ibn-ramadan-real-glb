/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import { create } from 'zustand';
import defaultPortraitUrl from '@/src/assets/images/ibn_ramadan_portrait_1797989383844.jpg';

const STORAGE_KEY = 'chatterbots.customPortraitDataUrl';

function loadStoredPortrait(): string | null {
  try {
    const val = window.localStorage.getItem(STORAGE_KEY);
    return val && val.startsWith('data:image/') ? val : null;
  } catch {
    return null;
  }
}

/**
 * Scales an uploaded image down if needed so it always fits safely inside
 * localStorage while staying crisp inside the circular portrait frame.
 */
export function processPortraitFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read the selected image file.'));
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      const img = new Image();
      img.onerror = () => reject(new Error('Invalid image file.'));
      img.onload = () => {
        const MAX_DIM = 960;
        let w = img.naturalWidth || img.width;
        let h = img.naturalHeight || img.height;
        if (w <= 0 || h <= 0) {
          resolve(dataUrl);
          return;
        }
        // Center-crop square friendly max dimension so it stays fast and sharp
        const scale = Math.min(1, MAX_DIM / Math.max(w, h));
        w = Math.max(1, Math.round(w * scale));
        h = Math.max(1, Math.round(h * scale));

        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(dataUrl);
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        try {
          resolve(canvas.toDataURL('image/jpeg', 0.88));
        } catch {
          resolve(dataUrl);
        }
      };
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  });
}

export const DEFAULT_PORTRAIT_URL = defaultPortraitUrl;

export const usePortrait = create<{
  customPortrait: string | null;
  setCustomPortrait: (dataUrl: string) => void;
  resetPortrait: () => void;
}>(set => ({
  customPortrait: typeof window !== 'undefined' ? loadStoredPortrait() : null,
  setCustomPortrait: (dataUrl: string) => {
    try {
      window.localStorage.setItem(STORAGE_KEY, dataUrl);
    } catch {
      // If storage is full or blocked, still update live state for this session
    }
    set({ customPortrait: dataUrl });
  },
  resetPortrait: () => {
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
    set({ customPortrait: null });
  },
}));
