// Generates capacitor.config.json from the BUNDLE_ID and HUB_URL secrets at build time.
const fs = require('fs');
const { BUNDLE_ID, HUB_URL } = process.env;
if (!BUNDLE_ID || !HUB_URL) {
  console.error('Missing BUNDLE_ID or HUB_URL (add them as repository secrets).');
  process.exit(1);
}
fs.writeFileSync(
  'capacitor.config.json',
  JSON.stringify(
    {
      appId: BUNDLE_ID,
      appName: 'Capri',
      webDir: 'www',
      server: { url: HUB_URL.replace(/\/$/, ''), cleartext: false },
      plugins: { PushNotifications: { presentationOptions: ['badge', 'sound', 'alert'] } },
    },
    null,
    2
  )
);
console.log('capacitor.config.json written for', BUNDLE_ID);
