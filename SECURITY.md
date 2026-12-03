# Security policy

## Supported versions

Only the [latest release](https://github.com/Naftaliro/pz-server-manager/releases/latest) gets security fixes. The app checks for updates when it starts and can update itself from App Settings, so staying on the latest version is one click.

## Reporting a vulnerability

Please don't open a public issue for a security problem. Report it privately instead:

1. Go to the [Security tab](https://github.com/Naftaliro/pz-server-manager/security) of this repository.
2. Click **Report a vulnerability** and describe what you found, with steps to reproduce it if you can.

Only the maintainer can see the report. You'll get a reply within a few days. Once there's a fix, it ships in a new release and the advisory is published with credit to you, unless you'd rather stay anonymous.

## What counts

Anything that lets someone else run code on your computer, read or change your files, get your Steam Web API key or server passwords, or slip unsigned code past the updater (on Linux: an AppImage that doesn't match the release's `SHA256SUMS.txt`). That includes problems in how the app handles workshop ids, collection imports, server packs, mod files or anything else a stranger could send you.

Bugs in Project Zomboid itself, SteamCMD or Steam Workshop mods go to The Indie Stone, Valve or the mod's author, not here.

## How releases are protected

Every release is built by GitHub Actions from the public source. The Windows files are signed, and the app checks an update's signature before it installs it. The Linux files aren't signed (Linux has no Authenticode); the AppImage checks an update against the `SHA256SUMS.txt` that the same build run wrote into the release before it replaces itself. See the [Code signing policy](CODE_SIGNING_POLICY.md).
