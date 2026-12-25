// Web Push (RFC 8291 encryption + RFC 8292 VAPID) with the Workers' own crypto.
// The one secret is VAPID_JWK: a P-256 private key as a JWK; the public part the
// browsers need is read from the same key.

const enc = new TextEncoder();
export const b64u = (b: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...(b instanceof Uint8Array ? b : new Uint8Array(b)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const cat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};
const hmac = async (key: Uint8Array, data: Uint8Array) =>
  new Uint8Array(await crypto.subtle.sign("HMAC", await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]), data));
const EC = { name: "ECDH", namedCurve: "P-256" };

/** The message body for one device. `fixed` is only for checking against the RFC's worked example. */
export async function encryptPush(text: string, p256dh: string, auth: string, fixed?: { keys: CryptoKeyPair; salt: Uint8Array }) {
  const keys = fixed?.keys ?? ((await crypto.subtle.generateKey(EC, true, ["deriveBits"])) as CryptoKeyPair);
  const salt = fixed?.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const theirs = unb64u(p256dh);
  const ours = new Uint8Array((await crypto.subtle.exportKey("raw", keys.publicKey)) as ArrayBuffer);
  const pub = await crypto.subtle.importKey("raw", theirs, EC, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: pub } as any, keys.privateKey, 256));
  const one = new Uint8Array([1]);
  const ikm = await hmac(await hmac(unb64u(auth), shared), cat(enc.encode("WebPush: info\0"), theirs, ours, one));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, cat(enc.encode("Content-Encoding: aes128gcm\0"), one))).slice(0, 16);
  const nonce = (await hmac(prk, cat(enc.encode("Content-Encoding: nonce\0"), one))).slice(0, 12);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, cat(enc.encode(text), new Uint8Array([2]))));
  return cat(salt, new Uint8Array([0, 0, 16, 0, ours.length]), ours, sealed);
}

type Jwk = { kty: string; crv: string; x: string; y: string; d: string };
const parseKey = (jwk?: string): Jwk | null => {
  try {
    const k = JSON.parse(jwk ?? "") as Jwk;
    return k.x && k.y && k.d ? k : null;
  } catch {
    return null;
  }
};

/** What browsers subscribe with, or null while push is not set up on this server. */
export const publicKeyOf = (jwk?: string) => {
  const k = parseKey(jwk);
  return k && b64u(cat(new Uint8Array([4]), unb64u(k.x), unb64u(k.y)));
};

async function vapidHeader(k: Jwk, publicKey: string, endpoint: string, subject: string) {
  const part = (o: unknown) => b64u(enc.encode(JSON.stringify(o)));
  const unsigned = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject })}`;
  const key = await crypto.subtle.importKey("jwk", { kty: k.kty, crv: k.crv, x: k.x, y: k.y, d: k.d }, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(unsigned));
  return `vapid t=${unsigned}.${b64u(sig)}, k=${publicKey}`;
}

/** Only the browser makers' own push services: the address comes from the browser, so it is never trusted as is. */
export function isPushEndpoint(url: unknown): url is string {
  if (typeof url !== "string" || url.length > 1000) return false;
  try {
    const u = new URL(url);
    const h = u.hostname;
    return u.protocol === "https:" && !u.port && !u.username
      && (h === "fcm.googleapis.com" || h === "web.push.apple.com" || h.endsWith(".push.apple.com") || h.endsWith(".push.services.mozilla.com") || h.endsWith(".notify.windows.com"));
  } catch {
    return false;
  }
}

/** Sends one message. "gone" = the device dropped the subscription, so it should be deleted. */
export async function sendPush(env: { VAPID_JWK?: string }, sub: { endpoint: string; p256dh: string; auth: string }, message: unknown): Promise<"sent" | "gone" | "failed"> {
  const k = parseKey(env.VAPID_JWK);
  if (!k || !isPushEndpoint(sub.endpoint)) return "failed";
  try {
    const res = await fetch(sub.endpoint, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
      headers: {
        authorization: await vapidHeader(k, publicKeyOf(env.VAPID_JWK)!, sub.endpoint, "https://sys.horizonpharma-eg.com"),
        "content-encoding": "aes128gcm", "content-type": "application/octet-stream", ttl: "86400", urgency: "high",
      },
      body: await encryptPush(JSON.stringify(message), sub.p256dh, sub.auth),
    });
    if (res.status === 404 || res.status === 410) return "gone";
    if (!res.ok) console.error("push refused", res.status, new URL(sub.endpoint).hostname);
    return res.ok ? "sent" : "failed";
  } catch (e) {
    console.error("push failed", String(e));
    return "failed";
  }
}
