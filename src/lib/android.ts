// Android apps (Trusted Web Activity wrappers of the web app), one per brand domain.
// The fingerprint is the SHA-256 of the app's signing certificate: public, not a secret.
// Android only opens the app full-screen (no browser bar) when the domain lists it in
// /.well-known/assetlinks.json. The APK file itself is served from web/public.

export type AndroidApp = { package: string; sha256: string[]; apk?: string };

export const ANDROID_APPS: Record<string, AndroidApp> = {
  "sys.horizonpharma-eg.com": { package: "com.horizonpharma.sys", sha256: ["32:18:5C:4B:1D:C4:26:E3:34:67:D3:2F:33:AA:DB:F5:9B:5C:24:35:3A:5D:7F:AB:9A:0D:21:B1:2C:57:D6:D7"], apk: "/download/horizon-pharma.apk" },
};

export const androidAppForHost = (host: string): AndroidApp | null => {
  const a = ANDROID_APPS[host];
  return a && a.sha256.length ? a : null;
};

export const assetLinks = (a: AndroidApp) => [
  {
    relation: ["delegate_permission/common.handle_all_urls"],
    target: { namespace: "android_app", package_name: a.package, sha256_cert_fingerprints: a.sha256 },
  },
];
