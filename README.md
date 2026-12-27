# Daymark

Daymark is an open-source habit tracker with a daily checklist, a weekly check-in grid, and personal goals. It runs as a static website. The first visit opens a sample workspace you can explore or replace with a blank one.

[Open Daymark](https://aryanyadav215.github.io/daymark-habits/)

- Schedule habits on specific days, log them, and review your current streaks.
- Plan tasks and log water, sleep, and pages read for each day. Use the date arrows or a bar in the weekly chart to reopen a previous day's log.
- Set numeric goals, update progress, and link habits to the goals they support.
- Open the site in a supported browser and use its **Install app** or **Add to Home Screen** menu. Daymark works offline after the app finishes caching on the first visit.
- Use **Settings → Export backup** to download your workspace as JSON. Choose **Restore backup** to move it to another browser, device, or host. Restoring replaces the current workspace.

## Host your own copy without a terminal

1. Download the deployment ZIP from [Releases](https://github.com/AryanYadav215/daymark-habits/releases), or use **Code → Download ZIP** and extract the `docs` folder.
2. Upload the deployment ZIP or the extracted `docs` folder through a static host dashboard, such as [Netlify Drop](https://app.netlify.com/drop). The published site should have `index.html` at its root.
3. Open your site's HTTPS URL. Use the same URL for future updates so your browser can find your existing workspace.

To publish from a GitHub fork, enable Pages under **Settings → Pages**, select **Deploy from a branch**, and choose `main` and `/docs`.

## Run with private sync

The GitHub Pages build and static ZIP run in device-only mode. To use one account on different devices, run the Daymark sync server, then open that server’s URL on each device and sign in. The web app and API are served from the same URL.

- **Try locally:** run `node server/http.mjs` with Node.js 24, then open [localhost:4173](http://localhost:4173/#settings) and select **Create account**. The server uses `data/daymark.sqlite` by default.
- **Host it:** deploy the included Dockerfile to a single-instance container host with HTTPS. Mount persistent storage at `/app/data`, point `DAYMARK_ORIGIN` at the exact public HTTPS origin, and route port `4173` through the host’s TLS proxy. Set `DAYMARK_PROXY=1` only behind a trusted proxy that sets the rightmost `X-Forwarded-For` address. Back up the database routinely. Set `DAYMARK_REGISTRATION=closed` if you want to close sign-ups after creating accounts.
- **Move an existing workspace:** export a backup from GitHub Pages, then restore it while signed in on your sync server. When creating an account on the same Daymark server, you can also choose to copy that browser’s existing workspace.
- **Phone and tablet:** open the server URL in Safari on iPhone/iPad or in your Android browser and add Daymark to the home screen. Sign in from the installed app. Entries made offline sync once the app is open and online again.
- **Watches:** use **Settings → Pair watch** with the [watch clients](watch/README.md). **Open quick log** provides a compact browser view.

Daymark uses IndexedDB for the local workspace and queues account edits until the server confirms them. A sync server operator controls the database. Accounts currently use usernames and passwords, with no email recovery workflow. Save your sign-in details and keep a JSON backup.

## Develop

Serve `docs/` with a static file server or use the Node server above. The app uses JavaScript modules and its offline cache needs localhost or HTTPS. Run the tests with `node --test`. When changing files that the offline cache includes, update the version in `docs/sw.js`.

Daymark is available under the [MIT License](LICENSE).
