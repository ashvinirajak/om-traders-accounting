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


## Signed Play Store App Bundle (AAB)

The workflow **LekhaNova Signed Android Release** can create a signed release AAB after the upload key is configured. It is manual-only and does not publish anything to Google Play.

### One-time signing setup

1. Create a dedicated upload keystore on a trusted computer. Keep at least two secure backups of the keystore and its passwords. Do not upload the keystore to this repository or send it in chat.
2. Use a unique alias and strong passwords. Record the alias and passwords in a password manager.
3. Convert the keystore file to a single-line Base64 value locally, then add these four repository Actions secrets:
   - `ANDROID_KEYSTORE_BASE64` — Base64 contents of the upload keystore
   - `ANDROID_KEYSTORE_PASSWORD` — keystore password
   - `ANDROID_KEY_ALIAS` — key alias
   - `ANDROID_KEY_PASSWORD` — key password
4. In GitHub, open **Settings → Secrets and variables → Actions → New repository secret** for each value. Never paste these values into source files, issues, pull requests, or chat.
5. Run **Actions → LekhaNova Signed Android Release → Run workflow**. If secrets are missing, the workflow stops with a clear error.
6. Download the artifact named `LekhaNova-Play-Store-AAB` after a successful run.

The workflow deletes its temporary keystore file at the end of the signing step and uploads only the AAB. GitHub artifact retention is 14 days, so store the final AAB securely after downloading.

### Release and Play Console cautions

- The upload keystore is important: losing it can complicate future app updates. Back it up securely and do not rotate it casually.
- The AAB workflow does not create or manage a Play App Signing account, register a Play Console account, pay fees, complete store listing forms, or submit the app.
- Before first upload, verify the package ID `com.ashvinirajak.lekhanova`, version code/name, target API requirements, privacy policy, Data safety form, app access, screenshots, and current Play policies.
- Test the release on real devices and add meaningful mobile-specific value; a thin web wrapper may be rejected.
- Do not use a personal Gmail account or email content in app build secrets. The signing secrets are only for Android release signing.
