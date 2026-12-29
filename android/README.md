# Daymark for Android

The Android app opens the hosted Daymark tracker as a Trusted Web Activity. It uses the phone's browser for Google sign-in and uses the same Daymark account as the web and watch apps.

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
