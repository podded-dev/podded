/** The longest chat address accepted. The database column enforces the same limit. */
export const CHAT_ADDRESS_MAX_LENGTH = 200;

export type ChatAddressParse = { ok: true; address: string | null } | { ok: false };

/**
 * Reads a chat address: trimmed, and an empty text means "no address" (`address: null`). Only
 * http:// and https:// addresses of at most 200 characters are accepted, never another scheme
 * (javascript:, data:, ...), a space, or a login in the address. The contract accepts only an
 * address that is already in that trimmed form (see chatUrlSchema). It comes from the machine's agent and is only
 * ever shown and linked by the dashboard: the agent never receives it back.
 */
export function parseChatAddress(input: unknown): ChatAddressParse {
  if (typeof input !== "string") return { ok: false };
  const address = input.trim();
  if (address === "") return { ok: true, address: null };
  if (address.length > CHAT_ADDRESS_MAX_LENGTH) return { ok: false };
  if (!/^https?:\/\/[^\s/?#]/i.test(address) || /\s/.test(address)) return { ok: false };
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return { ok: false };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false };
  if (url.username !== "" || url.password !== "") return { ok: false };
  return { ok: true, address };
}

/** What a loader reads from the column: a valid address, or null. Anything else is dropped, never linked. */
export function storedChatAddress(value: unknown): string | null {
  const parsed = parseChatAddress(value);
  return parsed.ok ? parsed.address : null;
}

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function isLocalIpv4(host: string): boolean {
  const match = IPV4.exec(host);
  if (!match) return false;
  const [a, b] = [Number(match[1]), Number(match[2])];
  return (
    a === 10 || // 10.0.0.0/8
    (a === 172 && b >= 16 && b <= 31) || // 172.16.0.0/12
    (a === 192 && b === 168) || // 192.168.0.0/16
    (a === 169 && b === 254) || // link-local
    a === 127 // loopback
  );
}

function isLocalIpv6(host: string): boolean {
  // `URL` keeps the brackets and writes the address in lower case.
  const bare = host.replace(/^\[|\]$/g, "");
  return bare === "::1" || /^f[cd][0-9a-f]{2}:/.test(bare) || /^fe[89ab][0-9a-f]:/.test(bare);
}

/**
 * True when the host (a name, an IPv4 address, or an IPv6 address in brackets) is a machine of a
 * local network: a private, loopback or link-local IP address, or a name ending in .local or .lan
 * (or localhost). The dashboard only shows such a host when an agent reports it, so a stolen agent
 * key cannot send people to a machine outside the client's network.
 */
export function isLocalHost(host: string): boolean {
  const lower = host.toLowerCase();
  return (
    isLocalIpv4(lower) ||
    isLocalIpv6(lower) ||
    lower === "localhost" ||
    lower.endsWith(".local") ||
    lower.endsWith(".lan")
  );
}

/**
 * True when the address points at a machine of a local network (isLocalHost). The host is read by
 * `URL`, so a login or a path in the address cannot make an outside host look local.
 */
export function isLocalChatAddress(address: string): boolean {
  if (!parseChatAddress(address).ok) return false;
  let host: string;
  try {
    host = new URL(address).hostname;
  } catch {
    return false;
  }
  return isLocalHost(host);
}
