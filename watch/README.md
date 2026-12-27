# Daymark on your watch

1. Open Daymark on its HTTPS sync server and create or sign in to your account.
2. Select **Settings → Pair watch**.
3. Open the watch app and enter the address and the one-time code. Quick logging shows the habits scheduled for today and a button to log one glass of water.

Both clients keep queued check-ins on the watch. Open the app or tap **Sync now** when back online. To revoke all previously paired watch sessions, select **Disconnect watches** on the website. Pairing codes expire after ten minutes.

## Wear OS preview

The Windows build script uses JDK 11 or later, Android SDK platform 35, and Android build tools 36.0.0. The output is a signed development APK for a Wear OS device or emulator.

```powershell
./watch/wearos/build-preview.ps1
adb install -r outputs/daymark-wear-preview.apk
```

The development key lives under `work/`. The preview is intended for sideloading. Set up a release key and Play Console package for public distribution.

## Apple Watch preview

On a Mac with Xcode and [XcodeGen](https://github.com/yonaskolb/XcodeGen), generate the standalone watchOS app project:

```sh
cd watch/apple
xcodegen generate
open DaymarkWatch.xcodeproj
```

Choose your development team and a watchOS simulator or paired Apple Watch in Xcode. The target uses watchOS 10 or later. For a physical watch, use a bundle identifier available to your Apple developer team.

## Other watches

Daymark’s **Quick log** view works on small screens with a browser that supports the app’s JavaScript and storage features. Watches that lack a compatible browser need a client built for that model’s platform.
