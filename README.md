# Daymark

Daymark is an open-source habit tracker with a daily checklist, a weekly check-in grid, and personal goals. It runs as a static website. The first visit opens a sample workspace you can explore or replace with a blank one.

[Open Daymark](https://aryanyadav215.pythonanywhere.com/) · [Download for Android](https://aryanyadav215.pythonanywhere.com/android.html) · [Device-only demo](https://aryanyadav215.github.io/daymark-habits/)

- Schedule habits on specific days, log them, and review your current streaks.
- Plan tasks and log water, sleep, and pages read for each day. Use the date arrows or a bar in the weekly chart to reopen a previous day's log.
- Set numeric goals, update progress, and link habits to the goals they support.
- Choose **Plan or log a sentence** to sort activities and timed tasks on your device. Review the categories before saving. An entry such as “Squats 3×8 at 20 kg” creates three editable sets. The training map highlights the muscle groups Daymark recognizes.
- Add a book to the reading shelf to track its pages, add milestones under Goals, and use **This week → Replay week** to review check-ins and write a reflection.
- Use **Progress** to see site and app time, completed lessons, reading, and habits by week. On a sync server, pair the optional [browser extension](browser-extension/README.md) or [Android tracker](android/README.md) to share daily totals across devices automatically. You can also log time and lessons manually.
- Build a single offline HTML file with `python tools/portable.py`. Open `outputs/daymark.html` in a modern browser. Data stays in that browser’s storage. Use JSON export and restore to carry entries to another device.
- Choose **Start my journal** on the Today page to replace the sample workspace with a personal journal. A local journal needs no account. In a supported browser, use **Install app** or **Add to Home Screen**. Daymark works offline after the app finishes caching on the first visit.
- Use **Settings → Export backup** to download your workspace as JSON. Choose **Restore backup** to move it to another browser, device, or host. Restoring replaces the current workspace.

## Host your own copy without a terminal

1. Download the deployment ZIP from [Releases](https://github.com/AryanYadav215/daymark-habits/releases), or use **Code → Download ZIP** and extract the `docs` folder.
2. Upload the deployment ZIP or the extracted `docs` folder through a static host dashboard, such as [Netlify Drop](https://app.netlify.com/drop). The published site should have `index.html` at its root.
3. Open your site's HTTPS URL. Use the same URL for future updates so your browser can find your existing workspace.

To publish from a GitHub fork, enable Pages under **Settings → Pages**, select **Deploy from a branch**, and choose `main` and `/docs`.

## Run with private sync

The GitHub Pages build and static ZIP run in device-only mode. To use one account on different devices, run the Daymark sync server, then open that server’s URL on each device and sign in. The web app and API are served from the same URL.

- **Try locally:** run `python -m server` (or `py -3 -m server` on Windows) with Python 3.11 or newer. Open [localhost:4173](http://localhost:4173/#settings). Configure an email signup mode below to create a sync account.
- **Host it:** point your WSGI host at `server/wsgi.py` or deploy the included Dockerfile. Set `DAYMARK_ORIGIN` to the exact public HTTPS origin and keep `DAYMARK_DB` on persistent storage. Docker serves port `4173` and expects a persistent volume at `/app/data`. Set `DAYMARK_REGISTRATION=closed` to close sign-ups after creating accounts.
- **Move an existing workspace:** export a backup from GitHub Pages, then restore it while signed in on your sync server. When creating an account on the same Daymark server, you can also choose to copy that browser’s existing workspace.
- **Phone and tablet:** open the server URL in Safari on iPhone/iPad or in your Android browser and add Daymark to the home screen. Sign in from the installed app. Entries made offline sync once the app is open and online again.
- **Watches:** use **Settings → Pair watch** with the [watch clients](watch/README.md). **Open quick log** provides a compact browser view.

Daymark uses IndexedDB for the local workspace and queues account edits until the server confirms them. A sync server operator controls the database.

### Enable email sign-in

Set `DAYMARK_EMAIL_SIGNUP=password` to let people sign up with an email, username, and password without sending email. Addresses created this way are unverified and cannot be used as proof of identity. Set `DAYMARK_REGISTRATION=closed` to turn off new accounts.

For verified signup, leave `DAYMARK_EMAIL_SIGNUP` unset and set `DAYMARK_SMTP_USER` to a sender mailbox address and `DAYMARK_SMTP_PASSWORD` to its SMTP credential in the server's private configuration. Daymark defaults to `smtp.gmail.com` over TLS on port 465. Other TLS relays can use `DAYMARK_SMTP_HOST` and `DAYMARK_SMTP_PORT`. For Gmail, use a dedicated sender mailbox with two-step verification and a [Google app password](https://support.google.com/accounts/answer/185833). Reload the server to enable confirmation-code delivery.

Each sign-in email belongs to one account. Daymark compares email addresses without regard to case and keeps dots and plus tags as entered. Usernames are display names and may repeat. Existing users can still sign in with their original username. If email delivery is configured, users can add or verify an email in Settings. Daymark currently has no email-based password reset. Save your sign-in details and keep a JSON backup.

### Enable Sign in with Google

Create a **Web application** OAuth client in the owner's Google Cloud project. Set the authorized redirect URI to your HTTPS origin followed by `/api/v1/google/callback`. For the hosted preview it is `https://aryanyadav215.pythonanywhere.com/api/v1/google/callback`.

Install `server/requirements-google.txt` with the Python interpreter or virtual environment that runs the WSGI app. Configure `DAYMARK_GOOGLE_CLIENT_ID` and `DAYMARK_GOOGLE_CLIENT_SECRET` in the hosting environment, then reload the app. Keep the client secret in the host's private configuration. If the OAuth audience is in testing, add the Google accounts allowed to test.

Existing users sign in with their Daymark credentials and choose **Settings → Link Google**. Once linked, they can use Google to open that same workspace on another device. Daymark uses Google's account ID for sign-in and checks email for conflicts. A first-time Google signup can use a verified Gmail or Google Workspace address. For another address, create a verified email account first and then link Google. See [Android distribution](android/README.md) for the phone app.

### Deploy to alwaysdata

Upload or clone the repository into your account’s home directory, such as `/home/ACCOUNT/daymark`. Create a **Python WSGI** site in **Web → Sites** and set:

| Setting | Value |
|---|---|
| Address | `ACCOUNT.alwaysdata.net` |
| Python version | `3.13` |
| Application path | `/home/ACCOUNT/daymark/server/wsgi.py` |
| Working directory | `/home/ACCOUNT/daymark` |
| Environment variables | `DAYMARK_ORIGIN=https://ACCOUNT.alwaysdata.net` and `DAYMARK_PROXY=1` |

Enable HTTP-to-HTTPS redirection. The WSGI app uses Python’s standard library and writes SQLite to `data/daymark.sqlite` under the project by default. Use an absolute `DAYMARK_DB` path to keep it in a separate persistent directory during deploys. Keep the database outside `docs/`. An existing Daymark server database works with the Python server. Stop the old server before switching runtimes.

Check `/api/v1/status` after deployment, then open **Settings → Create account**. The same HTTPS URL serves the dashboard, API, and watch pairing.

### Deploy a free preview to PythonAnywhere

The [Beginner plan](https://www.pythonanywhere.com/pricing/) can serve one HTTPS app and store its SQLite file. Free apps expire unless the owner extends them in the **Web** tab each month. Use hosting without a manual renewal requirement if your rollout depends on continuous availability.

From the PythonAnywhere Bash console, clone the public repository into `~/daymark`. On the **Web** tab, create a web app with **Manual configuration** and choose Python 3.13. Replace the generated WSGI configuration with the following. Use the exact HTTPS URL shown in the Web tab, including `.eu` for an EU account.

```python
import os
from pathlib import Path
import sys

project = Path.home() / "daymark"
sys.path.insert(0, str(project))
os.environ["DAYMARK_ORIGIN"] = "https://ACCOUNT.pythonanywhere.com"
os.environ["DAYMARK_DB"] = str(Path.home() / "daymark-data" / "daymark.sqlite")
os.environ["DAYMARK_SQLITE_WAL"] = "0"

from server.wsgi import application
```

Enable **Force HTTPS**, reload the app, and open `/api/v1/status` to confirm that sync is available. Check `registration` before inviting new users. It remains false until a signup provider is configured and registration is open. The SQLite file stays in `~/daymark-data` across code updates. The rollback journal setting avoids SQLite’s shared-memory WAL files on hosted storage.

## Develop

Run backend tests with `python -m unittest discover -s tests -p "test_*.py"`. Run browser logic tests with `node --test`. When changing files that the offline cache includes, update the version in `docs/sw.js`.

Daymark is available under the [MIT License](LICENSE).
