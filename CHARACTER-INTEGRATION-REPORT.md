# IBN RAMADAN AI — GLB integration report

## Release summary

The supplied humanoid GLB is the primary character in the existing application. `GlbCharacterStage` loads it through Three.js GLTFLoader. The old procedural stage remains in the source and is no longer mounted by the assistant workspace. No production app was changed, no remote push was made, and nothing was deployed or published.

## Model inspection

| Property | Observed value |
| --- | --- |
| File | `public/characters/ibn-ramadan/character.glb` |
| Size | 1,540,496 bytes |
| SHA-256 | `DA7B69474A35100CC0EC8C76BA22813582AA464B66973ECBDE62BC5D1952C857` |
| Format | glTF 2.0 binary |
| Scene | `world` root with one `geometry_0` mesh |
| Geometry | 4,317 position entries, 16,023 indices, 5,341 triangles |
| Bounds | X −0.1700 to 0.1692, Y −0.5001 to 0.4997, Z −0.0948 to 0.1083 |
| Dimensions | Approximately 0.339 × 1.000 × 0.203 model units |
| Material | One material with an embedded PNG base color texture, original roughness 1.0 |
| Rig | No skins or bones |
| Animation | No clips or morph targets |
| Orientation | Y up, the positive Z camera view shows the face |

The original download was left untouched. The copied public file and the production build copy have the same SHA-256 as the original. Runtime materials use roughness 0.35 and metalness 0.35 while retaining the embedded texture.

The model cannot perform skeletal movement or lip sync. The stage uses slight scene movement, lighting changes and a fixed camera view. Reduced motion preferences disable decorative movement. The optional animation mixer is only used if a future model supplies an idle clip.

## Integration

The stage uses a studio environment, directional lights, a shadow receiving platform and responsive camera framing. It caps pixel ratio and rendering frequency, skips drawing outside the viewport, and disposes scene resources on unmount. Model bytes are fetched once per page session. Loading and failure states are visible, with a retry control after failure.

The character follows live connection, audio capture and output telemetry. Excel extraction supplies executing, success and error states. Connection errors also set the error state. The microphone is only marked active after capture starts. Lighting can change based on keywords in received user transcriptions. The application does not invent analytics or document results.

The Live API configuration requests input and output audio transcription. Received text appears in a separate scrollable conversation panel. Its availability depends on the provider and model. On small screens, the stage becomes smaller once conversation entries arrive. The existing service cards, Excel tool, voice controls and developer credit remain available.

`server.ts`, `tsconfig.json`, `vite.config.ts`, package scripts and server-side secret handling are unchanged. The viewport metadata enables safe area insets on supported phones.

## Verification results

| Check | Result |
| --- | --- |
| `npx tsc --noEmit` | Passed, exit 0 |
| `npm run build` | Passed, exit 0 |
| Production startup | Passed locally |
| `/api/health` | HTTP 200, `hasKey: false` |
| GLB HTTP response | HTTP 200, 1,540,496 bytes |
| Desktop 1440 × 900 | Actual GLB rendered in Chrome |
| Mobile 390 × 844 | Actual GLB rendered in Chrome emulation |
| Mobile 430 × 932 | Actual GLB rendered in Chrome emulation |
| Long conversation layout | Synthetic layout check confirmed scrollable text and no stage overlap at all three sizes |
| Browser console | No runtime exceptions or console errors observed during normal preview |
| Missing model | Error state displayed when the GLB request was blocked |
| Retry | Model loaded after unblocking and selecting retry |

Screenshots were captured from the local production build. The mobile screenshots use Chrome viewport emulation. The conversation layout check inserted test text in the browser only and did not exercise a live Gemini response.

## Remaining checks and limitations

- Live Gemini conversation and transcription were not tested because no live credential was configured.
- Microphone permissions and voice playback need a device test. iPhone Safari and Android hardware performance remain unverified.
- Google AI Studio import and preview have not been performed. Use a separate app and configure `GEMINI_API_KEY` in server-side Secrets for live testing.
- Vite reported a large bundle warning. The main JavaScript bundle was approximately 1,041 KB before compression and the spreadsheet bundle approximately 500 KB.
- The supplied character has no rig, facial morph targets or animation clips. Real body animation and lip sync require a different licensed asset or a separately produced rig.
- The existing application still lacks verified user authentication and request quotas. Review the deployment report before public use.

## Release handling

The local feature branch is `feat/real-glb-integration`. The pre-integration source was backed up as a Git bundle before editing. The release includes the full source, production build, lockfile, local vendor package and original GLB copy. Local environment files and dependency caches are excluded.
