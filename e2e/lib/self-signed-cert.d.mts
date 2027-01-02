/** `{cert, key}` in PEM: a self-signed certificate for a test's own `https` server, for `names` (DNS) and `ips` (IPv4). */
export function selfSignedCert(names?: string[], ips?: string[]): { cert: string; key: string };
