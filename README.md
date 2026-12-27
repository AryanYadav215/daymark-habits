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

Daymark stores habit records and goals in this browser using IndexedDB. It has zero remote runtime dependencies and no app analytics. Clearing browser data can erase the workspace. Use backups for recovery and device transfers.

## Develop

Serve `docs/` with a static file server. The app uses JavaScript modules and its offline cache needs localhost or HTTPS. Run the tests with `node --test`. When changing files that the offline cache includes, update the version in `docs/sw.js`.

Daymark is available under the [MIT License](LICENSE).
