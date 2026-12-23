# Contributing

Changes come in as pull requests against `main`. `main` always holds the current code, so start from it.

## Sending a change

1. Fork this repository and make a branch from the latest `main`.
2. Make one fix or feature per pull request, and keep it as small as the task allows.
3. Run the tests: `sh run-tests.sh`. GitHub runs them again on your pull request.
4. Open a pull request against `main`. Say what it changes and how you checked it.

The maintainer reviews and merges. Merging sends nothing to users: releases are made separately ([RELEASING.md](RELEASING.md)).

## Rules for the code

- If a function is defined twice, ask before merging the copies. Some duplicates are on purpose.
- The Worker must keep working with older versions of the script.
- Requests to Danbooru keep the honest User-Agent. Never imitate a browser.
- `server/src/admin_page.js` and `server/src/census_page.js` are written inside template strings: no backticks,
  no `${}`, no backslash escapes, and no apostrophes in new text.
- Leave version numbers alone. They change at release time.
- Never commit `.env` files, backups or passkeys.

Contributions are accepted under the [MIT license](LICENSE).
