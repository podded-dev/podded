# Clean-VM run (issue #75)

Manual end-to-end check of the agent and the dashboard on a fresh machine. Do it before a release and
after any change to Contract 2, the agent or `install.sh`. Tick each box and note the date and commit.

## Before you start

- A clean Linux VM that meets the installer's requirements (`installer/README.md`), with internet access.
- A running dashboard reachable from the VM over https, and an owner or admin account on it.
- This repository checked out on the VM (steps after 1 call `./installer/install.sh` directly).

## 0. Live contract test (any machine, no VM needed)

Runs the real agent against the real dashboard with a fake installer. Create an installation in the
dashboard, save one settings version for it, create an enrollment token, then:

```sh
PRIVATE_AI_LIVE_DASHBOARD_URL=https://<dashboard> \
PRIVATE_AI_LIVE_ENROLLMENT_TOKEN=enr_... \
python3 -m unittest discover -s agent -p test_live.py -v
```

- [ ] Passes: enrolls, applies the saved version, renders `groups.txt` and `models.values.yaml` as the
      agent's renderers do, and the dashboard accepts the status report.

The token is single use: this consumes it, so create another one for step 1.

## 1. Install with a token

On the VM, with a new enrollment token from the dashboard's "Add installation" page (it shows the full command, with the dashboard address from `NEXT_PUBLIC_SITE_URL`):

```sh
curl -fsSL https://<dashboard>/install.sh | sudo bash -s -- --agent-token enr_...
```

(Or download it with `curl -fsSL https://<dashboard>/install.sh -o install.sh`, read it, then
`sudo bash install.sh --agent-token enr_...`.) The dashboard's release variables must be set, or
`/install.sh` answers 503.

- [ ] Install finishes. `systemctl status private-ai-agent` is active.
- [ ] `/etc/private-ai/agent.key` exists, mode `0600`, owned by root.
- [ ] The token is not in `/etc/private-ai/` or `journalctl -u private-ai-agent`. To keep it out of shell
      history too, run `read -rs PRIVATE_AI_ENROLLMENT_TOKEN; export PRIVATE_AI_ENROLLMENT_TOKEN` and call
      `sudo --preserve-env=PRIVATE_AI_ENROLLMENT_TOKEN ./installer/install.sh --dashboard-url https://<dashboard>`.
- [ ] The dashboard shows the installation as **Connected**.
- [ ] Its Overview page shows the **Open chat** button with the machine's own address (`http://<machine-ip>:30080`), without anyone typing it. After the machine gets another IP, the button follows it at the next report. (A machine with an older agent shows "has not reported its chat address yet".)

## 1b. Machine key (workspace mode)

On a workspace install (the default, without `--mode chat`):

- [ ] `install.sh` installed `age` (`age --version`) and ended with `Machine key:` and a fingerprint of
      8 groups of 4.
- [ ] `/etc/private-ai/machine.key` exists, mode `0600`, owned by root, and nothing of it is in
      `journalctl -u private-ai-agent`.
- [ ] The installation's **Keys & access** page shows the same fingerprint; **Confirm** it, and the page
      says who confirmed it and when.
- [ ] `sudo systemctl restart private-ai-agent`, then
      `sudo python3 /opt/private-ai/agent/private_ai_agent.py machine-key`: the same fingerprint, and the
      page still shows it confirmed.
- [ ] Move `/etc/private-ai/machine.key` away and restart the agent: the page shows a new key as
      **pending** next to the confirmed one.
- [ ] Put the old file back and restart the agent: the new key stays pending, and the page warns that
      two keys were reported one after the other (a stolen agent key). Dismiss it as not this machine's
      key: the audit log shows both keys reported and the dismissal.

## 2. Apply a saved version

In the dashboard, open the installation's settings, change them (for example add a model or change a
group's models) and save.

- [ ] Within about 60 seconds the dashboard shows **Applying**, then **Applied** with the new version.
- [ ] The installations list shows the new version and a self-check result.
- [ ] `/etc/private-ai/groups.txt` and `/etc/private-ai/models.values.yaml` match the saved settings.
- [ ] `sudo ./installer/selfcheck.sh` passes, and the lockdown is back on
      (`sudo k3s kubectl -n private-ai get networkpolicy default-deny-egress`, or `kubectl` with the installer's kubeconfig).

## 3. Data survives

1. Open the chat app (`http://<machine-ip>:30080`). On a clean install the tab and the login page show the **Podded** name and logo ("Podded (Open WebUI)"). Create a chat. Write down its title.
2. Save a changed settings version in the dashboard (as in step 2) and wait for **Applied**.
3. Reload the chat app.

- [ ] The chat from step 1 is still there.

## 4. Revoke and re-enroll

1. In the dashboard, revoke the installation.
2. Save a new settings version for it, and note the applied version (`/var/lib/private-ai/agent-state.json`) and `/etc/private-ai/groups.txt` before.

- [ ] The agent applies nothing: the state file and `groups.txt` are unchanged after the next poll. `journalctl -u private-ai-agent` shows one error line saying the key was revoked.
- [ ] The agent is still running and keeps polling, about every 10 minutes.
- [ ] A new enrollment token re-enrolls the machine:

```sh
sudo ./installer/install.sh --agent-token enr_... --dashboard-url https://<dashboard>
sudo systemctl restart private-ai-agent
```

- [ ] The installation is **Connected** again and applies a newly saved version.

See `contract/README.md` (Contract 2: behaviour after a 401) for what the agent does and why the
restart is needed.

## Result

Date, commit, dashboard URL, VM image, and anything that failed.
