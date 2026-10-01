/**
 * The latest Android app release (direct-download build).
 *
 * Read by `/api/app/version` — which the app's updater polls — and by the
 * `/download` page. To ship a new version: build the `direct` flavour with a
 * higher versionCode, drop the APK into `public/downloads/` under a NEW file
 * name (the CDN caches by URL), and update this object. `sha256` must match
 * the file exactly or the app refuses to install it.
 */
export const APP_RELEASE = {
  versionCode: 2,
  versionName: "1.1.0",
  file: "/downloads/ravible-1.1.0.apk",
  sha256: "d2471725ab5c94702c4201a9599c93b87520a3996773e1479cdd8a8183c9977d",
  size: 3551940,
  releasedAt: "2026-10-01",
  /** Shown in the update dialog / notification. Persian, one short paragraph. */
  notes:
    "جلو و عقب کردن آهنگ از روی نوتیف و صفحهٔ قفل، ادامهٔ پخش بعد از بستن اپ، شروع پخش با دکمهٔ هندزفری، و آپدیت خودکار.",
  /** Force the update (no "later" button). */
  mandatory: false,
  /** Installs below this versionCode are treated as mandatory. */
  minVersionCode: 0,
  /** Lowest Android version the APK installs on (minSdk 24). */
  minAndroid: "7.0",
} as const;
