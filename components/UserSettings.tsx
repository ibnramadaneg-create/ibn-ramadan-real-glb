/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
*/
import { ChangeEvent, useRef } from 'react';
import Modal from './Modal';
import { useUI, useUser } from '@/lib/state';
import {
  DEFAULT_PORTRAIT_URL,
  processPortraitFile,
  usePortrait,
} from '@/lib/portrait-state';

export default function UserSettings() {
  const { name, info, setName, setInfo } = useUser();
  const { setShowUserConfig } = useUI();
  const { customPortrait, setCustomPortrait, resetPortrait } = usePortrait();
  const fileInputRef = useRef<HTMLInputElement>(null);

  function updateClient() {
    setShowUserConfig(false);
  }

  async function handlePortraitChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !file.type.startsWith('image/')) return;
    try {
      const processed = await processPortraitFile(file);
      setCustomPortrait(processed);
    } catch (err) {
      console.error('Failed to process uploaded photo:', err);
    }
  }

  return (
    <Modal onClose={() => setShowUserConfig(false)}>
      <div className="userSettings">
        <p>
          This is a simple tool that allows you to design, test, and banter with
          custom AI characters on the fly.
        </p>

        <form
          onSubmit={e => {
            e.preventDefault();
            setShowUserConfig(false);
            updateClient();
          }}
        >
          <p>Adding this optional info makes the experience more fun:</p>

          <div className="portrait-settings-row">
            <img
              src={customPortrait || DEFAULT_PORTRAIT_URL}
              alt="Portrait preview"
              className="portrait-settings-thumb"
            />
            <div className="portrait-settings-actions">
              <p>Portrait photo</p>
              <div className="portrait-settings-buttons">
                <button
                  type="button"
                  className="button"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <span className="icon">photo_camera</span>
                  Upload photo
                </button>
                {customPortrait && (
                  <button
                    type="button"
                    className="button portrait-reset-btn"
                    onClick={resetPortrait}
                  >
                    Reset
                  </button>
                )}
              </div>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={handlePortraitChange}
              />
            </div>
          </div>

          <div>
            <p>Your name</p>
            <input
              type="text"
              name="name"
              value={name}
              onChange={e => setName(e.target.value)}
              placeholder="What do you like to be called?"
            />
          </div>

          <div>
            <p>Your info</p>
            <textarea
              rows={3}
              name="info"
              value={info}
              onChange={e => setInfo(e.target.value)}
              placeholder="Things we should know about you… Likes, dislikes, hobbies, interests, favorite movies, books, tv shows, foods, etc."
            />
          </div>

          <button className="button primary">Let’s go!</button>
        </form>
      </div>
    </Modal>
  );
}
