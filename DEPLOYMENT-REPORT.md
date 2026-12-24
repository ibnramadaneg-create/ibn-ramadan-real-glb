# IBN RAMADAN AI — Deployment preparation report

Prepared 24 December 2026. Brand: مؤسسة ابن رمضان. Tagline: مساعدك الرقمي الذكي.

## Release status

The clean source package and production build are ready for a separate Google AI Studio import and preview. No application was deployed or overwritten. A live AI Studio import and live Gemini request remain to be verified. The original project was left untouched.

## Package contents

The release includes the React/TypeScript source, Node/Express server, Vite configuration, npm manifest and lockfile, production assets in `dist`, a production launcher, the local SheetJS package under `vendor`, the example environment file, and project documentation. Local environment files, dependency directories, caches, historical AI Studio artifacts and the superseded Bun lockfile are excluded. Required application source and assets are retained.

## Build and startup evidence

Validation used Node 24.16.0 and npm 11.13.0 in an isolated copy of the final package.

| Check | Result |
| --- | --- |
| Clean dependency installation | Passed using the populated npm cache (`npm ci --offline --no-audit`). |
| TypeScript and production build | Passed (`npm run build`), including TypeScript, Vite and esbuild. |
| Production dependencies only | Passed (`npm ci --omit=dev --offline --no-audit`). |
| Production startup | Passed (`npm start`); local HTTP homepage and JavaScript asset returned 200. Vite was absent from the production-only installation. |
| Health endpoint | Passed with a nonsecret placeholder configuration; this checks presence of a setting, not Gemini connectivity. |
| Missing AI configuration | The generation endpoint returned HTTP 503 when no key was configured. |
| WebSocket origin validation | Local origin accepted; disallowed origin closed with code 1008. |
| Spreadsheet library | SheetJS 0.20.3 produced an XLSX buffer containing an Arabic sample. |
| Dependency audit | `npm audit` reported zero vulnerabilities at the time of the check. |
| Secret scan | Common credential and private-key patterns were not found in the scanned release text files. No local `.env` file is included. Pattern scanning cannot guarantee absence of every secret. |
| Automated tests | No automated test suite was present. |
| Browser, microphone, playback and live AI | Not verified. The browser preview tool timed out. Real credentials, device permissions and an interactive preview are needed. |

Vite reported large bundle warnings: the main JavaScript chunk was about 976 KB before compression and the lazy spreadsheet chunk about 500 KB. The build succeeded; further splitting can improve initial loading.

## Changes and configuration

- Fixed the TypeScript error in video operation polling and added a check against the stored session owner.
- Added type checking to the build and a production launcher that sets `NODE_ENV=production`. Vite is loaded only in development.
- Updated SheetJS from the vulnerable npm release to the official 0.20.3 package, included locally so the lockfile can resolve it. See [SheetJS installation documentation](https://docs.sheetjs.com/docs/getting-started/installation/nodejs/).
- Added npm lockfile, updated project identity and corrected environment documentation and ignore rules. The `.env.example` contains no key.
- Gemini requests are handled by the server using `GEMINI_API_KEY`. Keep this variable in the server environment or AI Studio Secrets. Do not put it in a `VITE_` variable or client code.

## Google AI Studio handoff

1. Keep the existing published application unchanged. Create a separate copy or new app for import and preview.
2. Use the project folder as the repository root when importing through Google AI Studio Build mode. If using GitHub import, place these files at the repository root on a separate branch or repository. Include the `vendor` directory and lockfile.
3. In AI Studio Secrets, configure `GEMINI_API_KEY` with a replacement key. The key previously shared in chat should be revoked and replaced. Never commit the replacement key.
4. Run the preview and check a real Arabic and English conversation, streaming, microphone permission and playback, file handling and any configured integrations. Browser voice support and permissions vary by device.
5. Review the security items below before any public launch. See [Google AI Studio Build mode documentation](https://ai.google.dev/gemini-api/docs/aistudio-build-mode) for import and Secrets controls.

## Security and remaining work

The application does not yet provide verified user authentication or rate limits on its AI endpoints. The video ownership check uses a browser-provided session identifier and is not a substitute for authenticated authorization. Before exposing the service publicly, implement server-verified identities, per-user and tenant authorization, request limits and quotas, and review storage and audit controls. The local build and smoke checks do not establish production readiness for untrusted users.

No real Gemini credential was used in validation. No production service was changed. The actual AI Studio import, live provider connectivity, browser rendering and mobile device behavior remain open checks.
