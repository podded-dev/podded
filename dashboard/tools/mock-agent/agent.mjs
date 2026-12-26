// A fake agent for testing the dashboard end to end. Plain `fetch`, no imports from the dashboard.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";

export const AGENT_VERSION = "0.0.0-mock";
export const CHART_VERSION = "0.0.0-mock";
// The release the pretend machine is installed from (Contract 2 `release_version`). It never
// really updates: when the dashboard offers it a release, it says so and keeps running this one,
// so the Update button can be exercised without a machine.
export const RELEASE_VERSION = "0.0.0-mock";

const USAGE = `Usage: node tools/mock-agent/index.mjs --url URL [--token enr_...] [options]
  --url URL        dashboard base URL, for example http://localhost:3131
  --token TOKEN    enrollment token; replaces a saved key. Not needed once enrolled.
  --interval N     seconds between polls (default 10)
  --state FILE     where the key is saved (default .mock-agent.json)
  --fail           report an error (model_download_failed) instead of ok
  --lockdown-off   report lockdown_enabled false and one failed check`;

// Fixed facts of a pretend machine (Contract 2 `hardware`): 16 GB of RAM, no GPU.
export const HARDWARE = {
  ram_mb: 16384,
  disk_free_mb: 120000,
  cpu_cores: 8,
  gpu_count: 0,
  gpu_memory_mb: 0,
};

// Where the pretend machine's chat app is (Contract 2 `chat_url`): a local address and the chart's node port.
export const CHAT_URL = "http://192.168.252.19:30080";

class RevokedError extends Error {}

export function parseArgs(argv) {
  const options = {
    url: undefined,
    token: undefined,
    interval: 10,
    statePath: ".mock-agent.json",
    fail: false,
    lockdownOff: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${flag} needs a value.\n${USAGE}`);
      return v;
    };
    if (flag === "--url") options.url = value();
    else if (flag === "--token") options.token = value();
    else if (flag === "--interval") {
      options.interval = Number(value());
      if (!(options.interval > 0)) throw new Error(`--interval must be a positive number.`);
    } else if (flag === "--state") options.statePath = value();
    else if (flag === "--fail") options.fail = true;
    else if (flag === "--lockdown-off") options.lockdownOff = true;
    else throw new Error(`Unknown flag ${flag}.\n${USAGE}`);
  }
  if (!options.url) throw new Error(`--url is required.\n${USAGE}`);
  return options;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function createMockAgent({
  url,
  token,
  statePath = ".mock-agent.json",
  fail = false,
  lockdownOff = false,
  applyDelayMs = 3000,
  log = console.log,
}) {
  const base = url.replace(/\/+$/, "");
  let state = readState();
  // A version that failed is not retried until a newer one arrives (the real agent backs off).
  let failedVersion = null;

  function readState() {
    if (!existsSync(statePath)) return {};
    try {
      return JSON.parse(readFileSync(statePath, "utf8"));
    } catch {
      return {};
    }
  }

  function saveState() {
    const tmp = `${statePath}.tmp`;
    writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
    renameSync(tmp, statePath);
  }

  const authed = () => ({ authorization: `Bearer ${state.agent_key}` });

  function selfcheck() {
    const checks = [
      { name: "gateway answers", result: "pass" },
      { name: "models are loaded", result: "pass" },
      { name: "chat app -> internet is blocked", result: lockdownOff ? "fail" : "pass" },
    ];
    const count = (result) => checks.filter((c) => c.result === result).length;
    return {
      passed: count("pass"),
      failed: count("fail"),
      skipped: count("skip"),
      lockdown_enabled: !lockdownOff,
      checks,
    };
  }

  async function report(status, error = null) {
    const body = {
      applied_version: state.applied_version ?? null,
      state: status,
      error,
      agent_version: AGENT_VERSION,
      chart_version: CHART_VERSION,
      selfcheck: selfcheck(),
      hardware: HARDWARE,
      chat_url: CHAT_URL,
      // A pretend chat machine (Contract 2 `mode`).
      mode: "chat",
      release_version: RELEASE_VERSION,
    };
    const response = await fetch(`${base}/api/agent/status`, {
      method: "POST",
      headers: { ...authed(), "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (response.status === 401) throw new RevokedError();
    if (response.status !== 204) throw new Error(`status report refused: HTTP ${response.status}`);
  }

  async function enroll() {
    if (!token) {
      if (state.agent_key) {
        log("using the saved agent key");
        return;
      }
      throw new Error("No saved key and no enrollment token: pass --token enr_...");
    }
    const response = await fetch(`${base}/api/agent/enroll`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token, agent_version: AGENT_VERSION, chart_version: CHART_VERSION }),
    });
    if (response.status !== 200) {
      throw new Error(
        `enrollment refused: HTTP ${response.status} (unknown, expired or used token?)`,
      );
    }
    const { installation_id, agent_key } = await response.json();
    // The token is single use and never written down; only the key is kept.
    state = { installation_id, agent_key };
    saveState();
    log(`enrolled installation ${installation_id}`);
  }

  async function apply(version) {
    log(`new settings version ${version}: applying`);
    await report("applying");
    await sleep(applyDelayMs);
    if (fail) {
      await report("error", {
        code: "model_download_failed",
        message: "Mock agent was started with --fail.",
      });
      failedVersion = version;
      log(`version ${version}: reported error model_download_failed`);
      return;
    }
    state.applied_version = version;
    saveState();
    await report("ok");
    log(`version ${version}: reported ok${lockdownOff ? " (lockdown off)" : ""}`);
  }

  /** GET /api/agent/release: what, if anything, this installation was told to install. */
  async function checkRelease() {
    const response = await fetch(`${base}/api/agent/release`, { headers: authed() });
    if (response.status === 401) throw new RevokedError();
    if (response.status === 204) return;
    if (response.status !== 200) throw new Error(`release poll failed: HTTP ${response.status}`);
    const release = await response.json();
    if (release.version === RELEASE_VERSION) return;
    // A real agent would download it, check it against release.sha256 and run its install.sh.
    log(`told to install release ${release.version} from ${release.url} (a mock agent does not)`);
  }

  async function pollOnce() {
    await checkRelease();
    const known = state.applied_version ?? 0;
    const response = await fetch(`${base}/api/agent/settings?known_version=${known}`, {
      headers: authed(),
    });
    if (response.status === 401) throw new RevokedError();
    if (response.status === 304 || response.status === 204) {
      log(response.status === 304 ? `up to date at version ${known}` : "no settings saved yet");
      return "idle";
    }
    if (response.status !== 200) throw new Error(`settings poll failed: HTTP ${response.status}`);

    const { version, settings } = await response.json();
    if (version === failedVersion) {
      log(`version ${version} failed earlier: waiting for a newer one`);
      return "idle";
    }
    const problem =
      Number.isInteger(version) && version >= 1
        ? validateSettings(settings)
        : "version must be 1 or higher";
    if (problem) {
      log(`version ${version} refused: ${problem}`);
      failedVersion = version;
      await report("error", { code: "invalid_settings", message: problem.slice(0, 200) });
      return "applied";
    }
    await apply(version);
    return "applied";
  }

  /** One poll. Returns "idle", "applied" or "revoked" (also when a status report gets a 401). */
  async function poll() {
    try {
      return await pollOnce();
    } catch (error) {
      if (!(error instanceof RevokedError)) throw error;
      log("the agent key was revoked: enroll again with a new token");
      return "revoked";
    }
  }

  return { enroll, poll };
}

// A light check of the Contract 1 shape, enough to tell the dashboard when settings are unusable.
function validateSettings(settings) {
  const chat = settings?.models?.chat;
  const embedding = settings?.models?.embedding;
  const groups = settings?.groups;
  if (!Array.isArray(chat) || !embedding || !Array.isArray(groups)) return "settings are malformed";
  const aliases = new Set([...chat.map((m) => m.alias), embedding.alias]);
  for (const group of groups) {
    for (const alias of group.models ?? []) {
      if (!aliases.has(alias)) return `group ${group.alias} uses unknown model ${alias}`;
    }
  }
  return null;
}
