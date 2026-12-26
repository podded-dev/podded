import { z } from "zod";

import { podStatusSchema, type PodSsh } from "@/lib/contracts";

/** A pod as the machine's agent last reported it (Contract 2 `pods`), from installations.pods. */
export type ReportedPod = z.infer<typeof podStatusSchema>;

/** The user every pod's sshd lets in (pod/base/sshd_config `AllowUsers`). */
export const POD_SSH_USER = "dev";

/**
 * What a loader reads from the column: the reported pods, or null when there are none yet or the
 * value no longer matches the contract (then nothing is shown rather than something half-read).
 */
export function storedPods(value: unknown): ReportedPod[] | null {
  const parsed = z.array(podStatusSchema).safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** The command a developer runs to open a shell in the pod. */
export function sshCommand(ssh: PodSsh): string {
  return `ssh -p ${ssh.port} ${POD_SSH_USER}@${ssh.host}`;
}

/** An `~/.ssh/config` entry, named after the pod, for editors that connect by host name. */
export function sshConfigEntry(podId: string, ssh: PodSsh): string {
  return [
    `Host ${podId}`,
    `  HostName ${ssh.host}`,
    `  Port ${ssh.port}`,
    `  User ${POD_SSH_USER}`,
  ].join("\n");
}
