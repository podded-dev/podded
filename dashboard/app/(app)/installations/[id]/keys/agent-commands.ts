/** How an owner or admin runs the agent's own commands on the machine (agent/private_ai_agent.py). */
const AGENT = "sudo python3 /opt/private-ai/agent/private_ai_agent.py";

/** What prints the machine key's fingerprint on the machine (ADR 16). */
export const MACHINE_KEY_COMMAND = `${AGENT} machine-key`;

/**
 * What sets the provider key on the machine for `destination`, reading it on stdin (#289, ADR 16 §11),
 * and what takes it off.
 */
export const setProviderKeyCommand = (destination: string) =>
  `${AGENT} secret set provider_key gateway --destination ${destination}`;
export const REMOVE_PROVIDER_KEY_COMMAND = `${AGENT} secret remove provider_key gateway`;

/**
 * What sets an application secret on the machine for its bound hosts, reading it on stdin (#299,
 * ADR 17 §7), and what takes it off.
 */
export const setApplicationSecretCommand = (name: string, boundHosts: readonly string[]) =>
  `${AGENT} secret set application_secret ${name}${boundHosts.map((host) => ` --destination ${host}`).join("")}`;
export const removeApplicationSecretCommand = (name: string) =>
  `${AGENT} secret remove application_secret ${name}`;
