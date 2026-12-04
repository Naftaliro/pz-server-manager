# Code signing policy

Windows releases are signed with [Microsoft Artifact Signing](https://learn.microsoft.com/azure/artifact-signing/overview). The certificate is issued to Mitchell Berg ([Naftaliro](https://github.com/Naftaliro)) after Microsoft checked the developer's ID, and Windows shows that name as the publisher. The certificate's private key never leaves Microsoft's service: the build can only ask it to sign.

## What gets signed

Only Knox Launcher's own Windows files are signed: the installer (`Knox-Launcher-Setup-x.x.x.exe`), the app executable (including the copy inside the portable zip), the uninstaller, and the small elevation helper the installer includes. They are built and signed by [GitHub Actions](.github/workflows/build.yml) from the source code in this repository, only when an approver pushes a release tag or starts a build by hand. Pull requests and other builds are never signed. The build checks that the installer and the app are signed and timestamped before anything is uploaded, and the installed app checks an update's signature before it runs the installer.

## Linux builds

The Linux files (`Knox-Launcher-x.x.x-x86_64.AppImage` and `knox-launcher_x.x.x_amd64.deb`) are built by the same [GitHub Actions](.github/workflows/build.yml) run from the same source, on Ubuntu. They are not signed: Linux has no code signing like Authenticode, and the Azure signing secrets are never given to the Linux build. Instead, every release has a `SHA256SUMS.txt` with the SHA-256 of every file in it, written by that same run from the files it built. You can check a download with `sha256sum -c SHA256SUMS.txt --ignore-missing`. The AppImage checks an update against that file (and that it really is an AppImage) before it replaces itself. The .deb doesn't update itself.

## Other programs

Programs the app downloads for you are not part of the release and are not signed by this project: SteamCMD and the Project Zomboid dedicated server (from Valve) and Steam Workshop mods. playit.gg is optional, and you install it yourself from playit.gg if you want to use it.

## Team roles

| Role | Members |
|---|---|
| Committers and reviewers | [Naftaliro](https://github.com/Naftaliro) |
| Approvers | [Naftaliro](https://github.com/Naftaliro) |

Pull requests from anyone else are reviewed by a committer before they are merged, and only approvers can push the release tags that get signed. All team members use multi-factor authentication for GitHub and Microsoft Azure.

## Privacy policy

Knox Launcher has no accounts, telemetry, analytics or ads, and it never sends your data to the developer.

The app only talks to these services, for the features that need them:

| Service | When | What is sent |
|---|---|---|
| GitHub (`api.github.com`) | When the app starts, and when you check for updates | A request for the latest release. No personal data |
| Steam (`api.steampowered.com`, `steamcommunity.com`, Valve's download servers) | When you set up the server, browse the workshop or download mods | Workshop item and collection ids, your Steam Web API key if you entered one in app settings, and SteamCMD's own requests |
| ipify (`api.ipify.org`) | When the app shows your server address or checks your ports | A request that returns your public IP address |
| Discord | Only if you add a webhook URL in a server's settings | The server notifications you turned on, sent to your own webhook |
| playit.gg | Only if you set up playit.gg | Handled by the playit.gg program, under [its own terms](https://playit.gg/terms) |

Each of these services has its own privacy policy. Everything else the app keeps (server profiles and settings) stays on your computer, in `%APPDATA%\pz-server-manager\` on Windows and `~/.config/pz-server-manager/` on Linux.
