# IBN RAMADAN AI

For the integrated humanoid model, see `CHARACTER-INTEGRATION-REPORT.md` and `CHARACTER_ASSETS.md`.

مؤسسة ابن رمضان — مساعدك الرقمي الذكي

This is a full-stack React and Node.js app built with Vite, Express, Three.js, and the Gemini Live API. The Gemini API key is read by the server from `GEMINI_API_KEY` or `API_KEY` and is not part of the browser bundle.

## Local development

Prerequisites: Node.js 20.19 or newer on Node 20, or Node.js 22.12 or newer, and npm.

```powershell
npm install
$env:GEMINI_API_KEY = "YOUR_GEMINI_API_KEY"
npm run dev
```

Use a locally rotated key in your protected shell environment. Do not put a live key in source files or share it in chat. In Google AI Studio Build mode, set or select `GEMINI_API_KEY` in the app's server-side Secrets panel; AI Studio supplies it to the Node.js runtime.

The app starts on port 3000 by default. Set `PORT` to use a different port.

## Production build and start

```powershell
npm run build
npm start
```

`npm run build` runs `tsc --noEmit`, creates the Vite frontend in `dist/`, then bundles the Express server to `dist/server.cjs`. `npm start` serves that production build.

## AI Studio project notes

The root `package.json`, `index.html`, Vite configuration, React entry points, and Node.js server are included for Build mode import. The server listens on `0.0.0.0` and uses the platform-provided `PORT` value when available. The existing AI Studio app link from the source project is https://ai.studio/apps/8f092e46-eb3a-4155-8f6d-51fe6c355bc4.

## Available commands

- `npm run dev` — start the Express server with Vite middleware.
- `npm run typecheck` — type-check the TypeScript project.
- `npm run build` — type-check and create the production frontend and server bundles.
- `npm start` — start the production server (run after build).
- `npm run preview` — start Vite's static preview server for the frontend build.
