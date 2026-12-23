# Releasing

A button on GitHub publishes the Worker to Cloudflare and the script to the gist. Merging a pull request only runs the
tests; nothing reaches users until you press the button.

## Set up once

Make three values and add each one at
<https://github.com/Andrecnuuy/Danbooru-Profile-Customizer/settings/secrets/actions> (**New repository secret**).
Paste them only there. Do not send them to anyone, in a chat or otherwise.

| Secret name | Where to get it |
|---|---|
| `CLOUDFLARE_API_TOKEN` | <https://dash.cloudflare.com/profile/api-tokens>: **Create Token**, **Create Custom Token**, permission **Account / Workers Scripts / Edit** |
| `CLOUDFLARE_ACCOUNT_ID` | open <https://dash.cloudflare.com>; it is the long code right after `dash.cloudflare.com/` in the address bar |
| `GIST_TOKEN` | <https://github.com/settings/tokens/new>: tick only **gist** |

A token with an expiry date stops working on that date. The release then fails with a message; make a new token.

Then try it: **Actions** tab, **Release**, **Run workflow**, tick **Only check the secrets and run the tests**.

## Each release

**Actions** tab, **Release**, **Run workflow**. Leave the version empty to get the next one (2.3.1 becomes 2.3.2).

It checks the secrets, raises the version number, runs all tests, builds, saves the version on `main`, uploads the
Worker, then updates the gist. A failed test stops it before anything is published.

## If it fails

Open the red run: the last lines say why. Fix that and press the button again. A version that was saved on `main` but
never reached the gist is used again.

The upload replaces the Worker **code** only, like pasting `worker.js` by hand. A release that needs a new secret,
database binding or cron trigger still needs that added in the Cloudflare dashboard.

Cloudflare marks the upload method used here as deprecated. If it stops working, the run fails and you can paste
`worker.js` by hand as before.

## Undoing a release

* Worker: Cloudflare dashboard, the Worker, **Deployments**, roll back to the earlier one.
* Script: Tampermonkey never goes back to a lower version. Fix `main` and release again.

## Before merging a pull request

Merged code goes to every user at the next release. Have each pull request checked, and be extra careful with changes to
`.github/`, `release.py`, `run-tests.sh` or the `package.json` files, because those run next to the secrets.
