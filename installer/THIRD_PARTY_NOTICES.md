# Third-party notices

Podded installs and configures software written by others. It is not part of this
repository's licence (see `LICENSE`): each keeps its own.

## Open WebUI (the chat app)

- Project: https://github.com/open-webui/open-webui
- Licence: https://docs.openwebui.com/license
- Used as: the unmodified container image pinned in `chart/values.yaml`
  (`ghcr.io/open-webui/open-webui`).
- Branding: the chat app shows the name and logo of Podded, set by the chart through its
  `WEBUI_NAME` setting and by mounted files (`chart/branding/`), which can be switched off with
  `openWebui.branding.enabled=false`. The chat app adds "(Open WebUI)" after any other name, and
  Open WebUI is credited here. Its licence has a branding condition tied to the size of a
  deployment: see "Chat app branding" in `README.md`.

## Other software

The other images, tools and models the installer downloads (Ollama, LiteLLM, PostgreSQL, k3s,
Helm, the models) each have their own licence, checked when they are pinned or added (see
"Bump a version" in `README.md` and the model library of the dashboard).
