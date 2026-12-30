# Daymark Site Activity

1. Extract the Daymark source or the extension ZIP. In desktop Chrome, Edge, or Brave, open the browser’s Extensions page and enable **Developer mode**.
2. Select **Load unpacked** and choose the folder containing this extension’s `manifest.json`.
3. Open **Daymark Site Activity** from the Extensions menu. Choose YouTube, Instagram, or enter a site such as your school’s learning portal. Allow access for that site when prompted.
4. Sign in on your Daymark sync server. Open **Progress → Manage trackers → Pair browser**. Enter that server and one-time code in the extension’s **Account sync** section and grant access to the Daymark server.
5. Use the connected sites normally. The extension sends new daily totals about every five minutes while the browser is running and online. **Sync now** sends them sooner. Sign in on the same Daymark server on your phone to see them in **Progress**.

The extension estimates foreground time on connected sites from browser focus, tab changes, and periodic samples. It stops when the browser loses focus, the computer locks or is idle for five minutes, or you pause tracking. This means a long video may keep playing after the timer pauses. The extension stores up to 60 local calendar days. Pairing shares the saved totals with the account you choose. Switching to a different account or server starts a new set of local totals. You can revoke a tracker in **Manage trackers**. The credential can only upload activity and expires after 60 days without a successful upload.

For a device-only Daymark workspace, **Export for Daymark** and **Progress → Import browser activity** are still available. Use **Log activity** for finished lessons or time from apps you haven't connected. Browser and app time can overlap between devices.
