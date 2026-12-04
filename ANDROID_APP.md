# LekhaNova Android app

This repository now has a Capacitor-based Android packaging path. The Android app bundles the existing LekhaNova web files locally; authentication, accounting data, and Supabase operations still require an internet connection.

## App identity

- Display name: LekhaNova
- Android application ID: `com.ashvinirajak.lekhanova`
- Distribution intention: free download; paid plans may be added later
- Minimum Android version follows the selected Capacitor Android release.

## Build a local debug APK

Requirements: Node.js 22+, Android Studio with Android SDK 36, and Java 21.

1. Install dependencies: `npm install`
2. Prepare the bundled web app: `npm run android:prepare`
3. Generate the Android project once: `npx cap add android`
4. Sync web assets: `npx cap sync android`
5. Open Android Studio: `npx cap open android`

To rebuild after web changes, run `npm run android:sync`, then build from Android Studio or run `cd android && ./gradlew assembleDebug`.

## Cloud debug build

The GitHub Actions workflow **LekhaNova Android Debug Build** creates an installable debug APK for testing. Run it from Actions or let it run on the configured branch/PR. Download the artifact named `LekhaNova-Android-debug` from the completed workflow run.

A debug APK is for testing only. It is not a Play Store release.

## Before Google Play release

- Create and securely protect a production upload/signing key. Never commit the keystore or passwords.
- Produce a signed Android App Bundle (AAB) and test the release build.
- Prepare a public privacy policy, Data safety declarations, app access instructions, screenshots, store listing, and support contact.
- Verify all app functionality on physical Android devices and review current Google Play policies.
- A simple website wrapper may not provide enough standalone value for Play review. Add and test meaningful mobile-specific functionality before submitting.
- Play Console registration and any associated fee are separate from this repository work; no purchase or submission is performed here.

## Security and connectivity

- `config.js` contains only the Supabase publishable browser key. Keep all service-role keys and other secrets out of the app bundle.
- Supabase Auth, database reads/writes, and other server-backed accounting operations require network access.
- The app bundle includes the current web app; this does not make accounting data or transactions available offline.
