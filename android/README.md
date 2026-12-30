# Daymark for Android

The Android app opens the hosted Daymark tracker as a Trusted Web Activity. It uses the phone's browser for Google sign-in and uses the same Daymark account as the web and watch apps.

## Sync app time

1. Sign in on a Daymark server that supports activity pairing and open **Progress → Manage trackers → Pair Android**.
2. Long-press the Daymark icon and select **App activity sync**, or use the Android settings link in the pairing dialog. Enter the server address and one-time code.
3. Select **Enable app activity sync**, review Daymark’s disclosure, and grant Android **Usage Access**. Choose the apps to track and complete pairing. **Sync app time now** sends the available totals. Daymark also checks on app launch and schedules a network job roughly every 15 minutes while Android permits background work. Existing trackers need to confirm the disclosure once after upgrading to 1.1.1.

YouTube, Instagram, Instagram Lite, Khan Academy, Coursera, Moodle, Udemy, and Duolingo are available. Daymark shares daily foreground seconds for the selected apps with the paired server. Android only retains recent usage events. Progress can show the browser and Android contributions for the same service. Disconnecting a tracker in Daymark immediately revokes its upload credential. Turning off Usage Access prevents new app readings.

## Build

Open this directory in Android Studio with Android SDK 37 and Gradle 9.5, or run from this directory with Gradle installed:

```sh
gradle :app:assembleDebug :app:bundleRelease
```

The debug APK is for installing on a test phone. Generate a signed release app bundle with Android Studio when the owner has selected a Play upload key. The application ID is `io.github.aryanyadav215.daymark`, and the release targets Android API 36.

## Google Play setup

1. Create Daymark under the owner's [Play Console account](https://play.google.com/console/), enable Play App Signing, and upload the signed bundle to a test track.
2. Copy the **app signing key certificate** SHA-256 fingerprint from **App integrity**. On the Daymark server, put the Digital Asset Links statement below in `docs/.well-known/assetlinks.json`. Use the Play certificate for a Play-installed build. The debug APK can still open the site in a browser tab before that association is in place.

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
