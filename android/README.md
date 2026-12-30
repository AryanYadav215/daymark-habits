# Daymark for Android

The Android app opens the hosted Daymark tracker as a Trusted Web Activity. It uses the phone's browser for Google sign-in and uses the same Daymark account as the web and watch apps.

## Install from Daymark

Open the [Android download page](https://aryanyadav215.pythonanywhere.com/android.html) on your phone. Website releases use the owner's app signing key. If you installed a debug preview, export a backup if needed and uninstall the preview before installing the website release. Later website updates can be installed over this release using the same signing key.

## Sync app time

1. Sign in on a Daymark server that supports activity pairing and open **Progress → Manage trackers → Pair Android**.
2. Long-press the Daymark icon and select **App activity sync**, or use the Android settings link in the pairing dialog. Enter the server address and one-time code.
3. Select **Enable app activity sync**, review Daymark’s disclosure, and grant Android **Usage Access**. Choose the apps to track and complete pairing. **Sync app time now** sends the available totals. Daymark also checks on app launch and schedules a network job roughly every 15 minutes while Android permits background work. Existing trackers need to confirm the disclosure once after upgrading to 1.1.1.

YouTube, Instagram, Instagram Lite, Khan Academy, Coursera, Moodle, Udemy, and Duolingo are available. Daymark shares daily foreground seconds for the selected apps with the paired server. Android only retains recent usage events. Progress can show the browser and Android contributions for the same service. Disconnecting a tracker in Daymark immediately revokes its upload credential. Turning off Usage Access prevents new app readings.

## Build

Open this directory in Android Studio with Android SDK 37 and Gradle 9.5, or run from this directory with Gradle installed:

```sh
gradle :app:assembleDebug :app:assembleRelease :app:bundleRelease
```

The debug APK is for installing on a test phone. Generate a signed release app bundle with Android Studio when the owner has selected a Play upload key. The application ID is `io.github.aryanyadav215.daymark`, and the release targets Android API 36.

For website releases, sign the release APK with the existing Daymark app signing key, verify it with `apksigner verify --print-certs`, and publish it under `docs/downloads/`. Update the filename, version, and SHA-256 checksum in `docs/android.html`. Keep private keys outside the repository.

## Google Play setup

1. Create Daymark under the owner's [Play Console account](https://play.google.com/console/). Use the existing website app signing key when enrolling in Play App Signing so that Play can update website installations. Sign the bundle sent to Play with the separate upload key.
2. Compare the **app signing key certificate** SHA-256 fingerprint from **App integrity** with `docs/.well-known/assetlinks.json`. The certificate identifies the installed app and lets Android verify its association with the website. Do not add the upload or debug certificate.

```json
[
  {
    "relation": ["delegate_permission/common.handle_all_urls"],
    "target": {
      "namespace": "android_app",
      "package_name": "io.github.aryanyadav215.daymark",
      "sha256_cert_fingerprints": ["PLAY_APP_SIGNING_CERTIFICATE_SHA256"]
    }
  }
]
```

3. Set the [privacy policy](https://aryanyadav215.pythonanywhere.com/privacy.html) and [account deletion URL](https://aryanyadav215.pythonanywhere.com/delete-account.html) in the listing. Supply working reviewer access to synced features and finish the Data safety form, store assets, and applicable testing requirements.

### Draft store copy

**Daymark – Habit Tracker**

Track habits, daily tasks, and goals across your devices.

Check off daily habits, log water, sleep, and reading, and review your week. Sign in to sync your workspace across your phone and browser. Daymark saves edits while you're offline and sends them when you reconnect. You can export a backup and pair a compatible watch for quick check-ins.
