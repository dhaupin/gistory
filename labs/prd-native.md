# PRD - Native Wrapper and Screenshot Protection (parked docket)

**Status:** parked by the maintainer on 2026-12-14. Not pursuing now; revisit only if the app/site takes off. **Date:** 2026-12-14 **Related:** `labs/prd-gistory.md`, `labs/prd-secrets.md`, `AGENTS.md`.

## 0. Decision

Hold. A native wrapper is a large, platform-specific product track: Android can block screenshots, iOS cannot promise it, desktop is partial, and the store/compliance/maintenance cost is real. It is not part of the Secrets or tiers build. This file stays as the feasibility record for a later decision.

## 1. Why this exists

The web app cannot stop an operating-system screenshot. That matters in two places:

- **Secrets**: a recipient can reveal a one-time secret and screenshot it before it is destroyed.
- **Thread views**: a user may want their prompt library protected from shoulder-surfing, screenshots, and the OS app switcher.

A native wrapper can add real protection on some platforms and best-effort protection on others. It can also add native share, offline storage, push, biometric unlock, and secure credential storage. This docket records what is feasible, what it costs, and what it does not solve.

## 2. Platform reality

| Platform | Block screenshots | Block recording | Notes |
|---|---|---|---|
| Android | Yes, `FLAG_SECURE` | Yes, for the window | Blanks the recents preview; can toggle per screen; also blocks casting/screen sharing of that window |
| iOS | No public API | Detect and obscure | `UIScreen.isCaptured` detects recording/mirroring; `userDidTakeScreenshotNotification` fires after the fact; the secure-text-field workaround is undocumented and fragile |
| Windows | Partial, `WDA_EXCLUDEFROMCAPTURE` | Partial | Electron `setContentProtection` uses the OS API; cameras still work |
| macOS | Partial, `NSWindowSharingNone` | Partial | Electron `setContentProtection`; some capture paths still work |
| Linux | Limited | Limited | Compositor-dependent; do not promise |
| Web / PWA | No | No | Best-effort blur and watermark only |

Important limits:

- A camera pointed at the screen is never preventable.
- A rooted or jailbroken device can bypass app-level protections.
- iOS cannot guarantee a black screenshot. The secure-text-field trick is a workaround, not a contract; it can break rendering, accessibility, and future OS behavior.
- Desktop content protection stops many capture APIs and tools, not all of them, and not cameras.

## 3. Wrapper options

### Capacitor (mobile first)

- Wraps the existing Vite/React app in a native WebView.
- Reuses the app, crypto, IndexedDB, and sync engine.
- Plugins for privacy screen, share, filesystem, push, and secure storage.
- Ships to the App Store and Google Play.
- WebView differences: service worker support is limited, and Web Push is not the same as in a browser. Native push and background tasks are a separate integration.

### Tauri v2 (desktop and mobile)

- Rust shell around the system WebView.
- Small bundles and content-protection APIs on desktop.
- Mobile support is newer than Capacitor's; plugin ecosystem is smaller.
- Good fit if desktop is the priority.

### Electron (desktop)

- Mature desktop shell with `setContentProtection`.
- Heavy bundle and a larger security surface.
- Good for a quick desktop privacy-screen prototype, less ideal for a small app.

### React Native

- A rewrite of the UI. Not recommended; it throws away the web app and the shared crypto/merge code.

### PWA / Trusted Web Activity

- No screenshot protection. A TWA cannot set `FLAG_SECURE` reliably.
- Useful as a distribution shell, not as a privacy wrapper.

**Recommendation:** Capacitor for mobile, Tauri or Electron for desktop. Start with a mobile spike because Android has the strongest real protection and iOS is the platform that needs an honest answer early.

## 4. Architecture

### 4.1 Reuse the web app

The wrapper should load the same web build, not fork it. The web app remains the source of truth. Native code provides:

- a `privacyScreen(on: boolean)` bridge;
- share sheet and clipboard;
- secure storage for the entitlement token and optional sync passphrase;
- biometric unlock (later);
- deep links for `/s/<id>`;
- native push (later);
- file export/import and camera roll access.

### 4.2 Bundle or remote

- **Bundle the web assets** for offline use and predictable store review.
- A remote-loaded shell can be rejected as a thin website wrapper (Apple guideline 4.2) and weakens offline behavior.
- A hybrid (bundled fallback plus remote updates) is possible, but must stay within store rules. Prefer app releases for native shells and normal web deploys for the hosted app.

### 4.3 Origin, crypto, and storage

- WebCrypto needs a secure context. Capacitor/Tauri local origins qualify.
- IndexedDB works in WKWebView, Android WebView, and system WebViews.
- The relay must allow the wrapper origin in CORS. Check `preflight` before shipping; do not loosen it to `*` without thought.
- E2EE is unchanged: the wrapper does not hold plaintext keys. Secure storage holds the entitlement token and, optionally, the sync passphrase; that is a deliberate convenience tradeoff and needs a clear setting.

### 4.4 Privacy screen bridge

Routes call:

```ts
privacyScreen(true)   // enter a thread, secret reveal, or private surface
privacyScreen(false)  // leave
```

Platform behavior:

- **Android**: add/clear `FLAG_SECURE` on the window.
- **iOS**: overlay a privacy view when `isCaptured` is true; overlay on `applicationWillResignActive` for the app switcher; show a warning after a screenshot notification. Do not promise black captures.
- **Desktop**: enable content protection while the private surface is active.

A user setting controls which surfaces default to protected: thread view, secret reveal, settings, all app surfaces, or off. The default should be "threads and secrets" for a privacy-focused app.

### 4.5 Push and background sync

- Web Push in a WebView is not the same as in a browser. Use APNs on iOS and FCM on Android.
- Background execution is limited on both platforms. The existing catch-up-on-open correctness net still applies.
- A native wake can run a short sync or schedule a background task; it must not become a second writer racing the page. The service worker's one-writer rule applies to native wake paths too.

### 4.6 Deep links and sharing

- Universal links / app links for `/s/<id>`: a recipient with the app can open the secret in the protected view.
- A share extension can create a secret from selected text/images.
- The native share sheet sends the link; the password, if any, must be sent separately.

## 5. What it takes

### 5.1 Effort

- **Spike**: 2-4 days for a Capacitor shell, a secure-screen toggle, a test build on Android and iOS, and a written result on what each platform actually blocks.
- **Production mobile**: 4-8 weeks for offline assets, native share, deep links, secure storage, push/background sync, privacy screens, accessibility, store assets, signing, and review. Ongoing maintenance per OS release.
- **Desktop**: 2-4 weeks for Tauri/Electron, content protection, packaging, signing, and updates.

These are estimates for a focused developer with store experience, not a promise.

### 5.2 Accounts and compliance

- Apple Developer Program and Google Play Console accounts.
- Signing certificates, provisioning profiles, CI (Fastlane or equivalent).
- Apple encryption export compliance for E2EE; answer the export questions accurately.
- Apple privacy manifest and Google Play data safety form.
- Privacy policy updates for native permissions, push, and secure storage.
- App Store guideline 4.2: a thin website wrapper can be rejected. Native privacy, offline library, share extension, push, and biometrics are the features that make it a real app.

### 5.3 Security review

- WebView navigation allowlist; no arbitrary external URLs in the app shell.
- Certificate pinning is optional and operationally expensive; decide later.
- No plaintext logging from native bridges.
- Secure storage uses Keychain/Keystore, not SharedPreferences/UserDefaults.
- Root/jailbreak detection is a deterrent, not a guarantee.
- The wrapper does not change the relay's blind model.

## 6. Phases

**Phase 0 - spike**
- Capacitor shell with the current web build.
- Android `FLAG_SECURE` toggle and iOS capture overlay.
- Test screenshots, screen recording, app switcher, and casting.
- Write down the real behavior per platform.

**Phase 1 - protected app**
- Privacy screen on thread views and secret reveals.
- Native share sheet and deep links for `/s/`.
- Secure storage for the entitlement token.
- Offline bundled assets.
- Foreground sync only.

**Phase 2 - production**
- Native push and background wake.
- Biometric unlock.
- Share extension.
- Store assets, signing, review, privacy manifests.
- Desktop wrapper if wanted.

## 7. Risks

- **False sense of security.** iOS screenshots cannot be blocked; the UI must say so.
- **App Store rejection** for a thin wrapper. Native features are required.
- **Two writers.** Native background sync can race the page; reuse the one-writer gate.
- **WebView divergence.** Keep the wrapper on the same web build; no forked UI.
- **Maintenance.** OS and WebView behavior changes; the privacy screen needs regression tests on real devices.
- **Recipient coverage.** A recipient on the web share page still gets only the best-effort curtain. Native protection applies when the recipient uses the app.

## 8. Open questions

1. Mobile first, desktop first, or both?
2. Capacitor vs Tauri for the first shell?
3. Is the iOS secure-text-field workaround acceptable, given its fragility, or do we ship detection/overlay only?
4. Bundle the web assets, remote-load, or hybrid?
5. Which surfaces default to the privacy screen: threads, secrets, all, or a user choice?
6. Do we store the sync passphrase in Keychain/Keystore for convenience, or require it on every launch?
7. Native push now or foreground catch-up only for v1?
8. Do we want a desktop wrapper at all, or is the browser enough for desktop?
9. What is the support burden for two app stores plus the web app?

## 9. Non-goals

- Guaranteed screenshot prevention on iOS or against cameras.
- DRM or EME output protection. That is a different technology and cost.
- Replacing the web app.
- A React Native rewrite.
- Bypassing OS security or jailbreak/root guarantees.

## 10. Next step

After the Secrets phases land, run the Phase 0 spike on a real Android and iOS device. The result decides whether the wrapper is a real product track or a desktop-only convenience.
