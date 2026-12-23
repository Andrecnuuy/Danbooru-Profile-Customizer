# Danbooru Profile Customizer

A userscript and a small Cloudflare Worker that let the people who run it see each other's customized Danbooru
profiles: bio, profile picture, side banners, highlighted posts, music, medals, tag badges, comments and friends.

## What is where

| Folder or file | What it is |
|---|---|
| `userscript/` | the Tampermonkey script and its tests |
| `server/` | the Cloudflare Worker (D1 database), the `/database` admin page and its tests |
| `agent/` | optional Python tools (passkeys, announcements, scans) |
| `SETUP-GUIDE.md` | deploying, updating and daily use |
| `RELEASING.md`, `release.py` | publishing a new version with one button |

## Tests (Node 22)

    sh run-tests.sh

GitHub runs them on every pull request and on every change to `main`.

## Releasing

See [RELEASING.md](RELEASING.md). To build the two files by hand:

    cd server && npm run build     # makes server/dist/worker.js
    python3 stamp-release.py userscript/danbooru-profile-customizer.user.js "Danbooru Profile Customizer.user.js"

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE). The license covers the code in this repository. It does not cover Danbooru itself, or the posts and
images that the script links to.
