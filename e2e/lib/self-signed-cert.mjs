/**
 * A self-signed certificate for a test's own `https` server, made with Node alone (no openssl on the computer needed):
 * an EC P-256 key, valid from yesterday for a year, for the names and IPv4 addresses given. Tests trust it by handing
 * it as `ca`; nothing else ever does.
 */

import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';

const length = (n) => (n < 0x80 ? Buffer.from([n]) : n < 0x100 ? Buffer.from([0x81, n]) : Buffer.from([0x82, n >> 8, n & 0xff]));
const tlv = (tag, ...parts) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), length(body.length), body]);
};
const seq = (...parts) => tlv(0x30, ...parts);
const set = (...parts) => tlv(0x31, ...parts);
const oid = (dotted) => {
  const [a, b, ...rest] = dotted.split('.').map(Number);
  const bytes = [40 * a + b];
  for (const n of rest) {
    const out = [n & 0x7f];
    for (let v = n >> 7; v; v >>= 7) out.unshift((v & 0x7f) | 0x80);
    bytes.push(...out);
  }
  return tlv(0x06, Buffer.from(bytes));
};
const integer = (bytes) => tlv(0x02, bytes[0] & 0x80 ? Buffer.concat([Buffer.from([0]), bytes]) : bytes);
const utf8 = (text) => tlv(0x0c, Buffer.from(text));
const time = (date) => {
  const text = date.toISOString().replace(/[-:T]/g, '').slice(0, 14) + 'Z';
  return tlv(0x17, Buffer.from(text.slice(2)));
};
const boolean = (value) => tlv(0x01, Buffer.from([value ? 0xff : 0]));
const octets = (bytes) => tlv(0x04, bytes);

/** `{cert, key}` in PEM for `names` (DNS) and `ips` (IPv4). */
export function selfSignedCert(names = ['localhost'], ips = ['127.0.0.1']) {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const algorithm = seq(oid('1.2.840.10045.4.3.2')); // ecdsa-with-SHA256
  const subject = seq(set(seq(oid('2.5.4.3'), utf8(names[0] ?? 'localhost'))));
  const now = Date.now();
  const validity = seq(time(new Date(now - 86_400_000)), time(new Date(now + 365 * 86_400_000)));
  const serial = randomBytes(8);
  serial[0] = (serial[0] & 0x7f) | 0x40;
  const altNames = seq(...names.map((name) => tlv(0x82, Buffer.from(name))), ...ips.map((ip) => tlv(0x87, Buffer.from(ip.split('.').map(Number)))));
  const extensions = tlv(
    0xa3,
    seq(
      seq(oid('2.5.29.19'), boolean(true), octets(seq(boolean(true)))), // basicConstraints: critical, CA
      seq(oid('2.5.29.17'), octets(altNames)), // subjectAltName
    ),
  );
  const tbs = seq(tlv(0xa0, integer(Buffer.from([2]))), integer(serial), algorithm, subject, validity, subject, publicKey.export({ type: 'spki', format: 'der' }), extensions);
  const der = seq(tbs, algorithm, tlv(0x03, Buffer.from([0]), sign('sha256', tbs, privateKey)));
  const cert = `-----BEGIN CERTIFICATE-----\n${der.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`;
  return { cert, key: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
}
