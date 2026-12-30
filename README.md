<h1 align="center">
  <img src="website/app/icon.svg" alt="" width="72" height="72"><br>
  Podded
</h1>

<p align="center">
  Run Claude Code, Codex and OpenCode in sealed pods on your own server.<br>
  Every connection out is checked and logged.
</p>

<p align="center">
  <img src=".github/readme/pod-recording.gif" width="840" alt="Recording of Claude Code in a real pod. It is asked to install express, then curl https://tracker.example. Express is installed: 68 packages added. The curl is refused, because the host is not on the role's list. Claude Code answers that the proxy refused the connection with a 403, so the request never reached the site. About a minute later, the dashboard's Blocked hosts list shows tracker.example for the role backend, refused 4 times, with the buttons Allow for this role and Dismiss."><br>
  <sub>Replayed from a real pod. The pod's name and the other refused hosts are left out; the count includes earlier takes.</sub>
</p>

<p align="center">
  <a href="https://podded.dev">Website</a> ·
  <a href="https://docs.podded.dev">Docs</a> ·
  <a href="https://docs.podded.dev/how-it-works/security-model">Security model</a>
</p>

Each developer connects to their pod over SSH and works as usual; the pod reaches only the
repositories, tools and hosts its role allows.

- **Every connection out is checked and logged.** A pod reaches the internet only through the egress
  proxy, which refuses any host its role does not list.
- **Your keys stay out of the pods.** Repositories are reached through a git relay that holds the deploy
  keys, Codex and OpenCode's models through a gateway that holds the provider's key, and application
  secrets are swapped in outside the pod. The exception is Claude Code: it uses each developer's own
  Claude subscription, and that sign-in is stored in their pod.
- **The machine is yours.** The agent on it always calls the dashboard; the dashboard never connects to it.

What it protects against, and what it does not, is in the
[security model](https://docs.podded.dev/how-it-works/security-model).

## Try it

You need a fresh Ubuntu 24.04 server (`x86_64` or `aarch64`) with 4 GB of RAM and 20 GB of free disk at
least. [Get started](https://docs.podded.dev/get-started) goes from there to an AI coding agent running
in a pod, in about half an hour, most of it the install.

The machine takes its settings from a dashboard: use the one at [app.podded.dev](https://app.podded.dev),
or run your own ([`dashboard/README.md`](dashboard/README.md), [`dashboard/docs/deploy.md`](dashboard/docs/deploy.md)).

## How the pieces fit

```
dashboard  <--- polls settings, reports status ---  agent  --->  pods, relays and proxy (on the machine)
```

| Folder       | What it is                                                                              |
| ------------ | --------------------------------------------------------------------------------------- |
| `installer/` | One-command install on a single machine: Helm chart, `install.sh`, self-checks.         |
| `agent/`     | Small process on the machine that fetches settings, applies them and reports status.    |
| `pod/`       | The pod's base image, the relays, and one image per tool of the tool catalog.           |
| `dashboard/` | Web control plane: installations, roles, pods and keys.                                 |
| `contract/`  | What the dashboard and the agent say to each other, with examples both are tested on.   |
| `docs-site/` | The documentation, [docs.podded.dev](https://docs.podded.dev).                          |
| `website/`   | The presentation site.                                                                  |
| `release/`   | Builds the installer package when a version is tagged.                                  |
| `docs/`      | Design decisions ([`adr/`](docs/adr/)) and working agreements for agents (`agents/`).   |

Shared vocabulary is in [`CONTEXT.md`](CONTEXT.md). The installer also has a **chat mode**, a private
chat app with its own models: see [`installer/README.md`](installer/README.md).

## Contributing and security

- [Discussions](https://github.com/podded-dev/podded/discussions): questions and ideas.
- [`CONTRIBUTING.md`](CONTRIBUTING.md): reporting a problem and running the tests.
- [`SECURITY.md`](SECURITY.md): please report a vulnerability privately.

## Licence

Copyright (c) 2026 Jeremy Marcillaud. Podded is free software under the GNU Affero General Public
License, version 3 only: see [`LICENSE`](LICENSE).

The software the installer sets up and the tools in the pod images keep their own licences: see
[`installer/THIRD_PARTY_NOTICES.md`](installer/THIRD_PARTY_NOTICES.md) and the `license` of each tool in
[the tool catalog](dashboard/lib/tool-catalog.data.json).
