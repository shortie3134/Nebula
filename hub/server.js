// Capri Hub: serves the Capri web app, sends push (web push + native iOS APNs) and places phone calls.
// Needs Node 18+ and one dependency (npm install).
// Env: RELAY_TOKEN (required, your own long secret)
//      Web push: VAPID_PUBLIC, VAPID_PRIVATE (npx web-push generate-vapid-keys), VAPID_SUBJECT (mailto:you@example.com)
//      iOS app push: APNS_KEY (contents of your .p8, newlines as \n), APNS_KEY_ID, APNS_TEAM_ID, APNS_BUNDLE_ID,
//                    APNS_ENV (sandbox for development profiles, production for distribution)
//      Calls (optional): TWILIO_SID TWILIO_TOKEN TWILIO_FROM ALLOWED_TO PUBLIC_URL ELEVEN_KEY ELEVEN_VOICE
//      DATA_DIR (optional: a persistent folder for subs.json and native.json)
const http = require('http');
const http2 = require('http2');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const webpush = require('web-push');

const {
  RELAY_TOKEN, VAPID_PUBLIC, VAPID_PRIVATE, VAPID_SUBJECT = 'mailto:admin@example.com',
  APNS_KEY, APNS_KEY_ID, APNS_TEAM_ID, APNS_BUNDLE_ID, APNS_ENV = 'sandbox',
  TWILIO_SID, TWILIO_TOKEN, TWILIO_FROM, ALLOWED_TO, PUBLIC_URL, ELEVEN_KEY, ELEVEN_VOICE,
  DATA_DIR = __dirname, PORT = 3000,
} = process.env;

if (!RELAY_TOKEN) { console.error('Set RELAY_TOKEN to a long random secret.'); process.exit(1); }
if (VAPID_PUBLIC && VAPID_PRIVATE) webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC, VAPID_PRIVATE);

const SUBS_FILE = path.join(DATA_DIR, 'subs.json');
const NATIVE_FILE = path.join(DATA_DIR, 'native.json');
let subs = [];
let native = [];
try { subs = JSON.parse(fs.readFileSync(SUBS_FILE, 'utf8')); } catch {}
try { native = JSON.parse(fs.readFileSync(NATIVE_FILE, 'utf8')); } catch {}
const saveSubs = () => fs.writeFileSync(SUBS_FILE, JSON.stringify(subs));
const saveNative = () => fs.writeFileSync(NATIVE_FILE, JSON.stringify(native));

const PUBLIC_DIR = path.join(__dirname, 'public');
const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/sw.js': ['sw.js', 'text/javascript'],
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'],
  '/icon-192.png': ['icon-192.png', 'image/png'],
  '/icon-512.png': ['icon-512.png', 'image/png'],
};
const audio = new Map();
const esc = (s) => String(s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));
const authed = (req) => {
  const a = Buffer.from(req.headers.authorization || '');
  const b = Buffer.from('Bearer ' + RELAY_TOKEN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
async function readJson(req) {
  let body = '';
  for await (const c of req) { body += c; if (body.length > 100000) throw new Error('too large'); }
  return JSON.parse(body || '{}');
}

/* ---------- Apple push (APNs) ---------- */
let apnsJwt = { t: 0, v: '' };
function apnsToken() {
  const now = Math.floor(Date.now() / 1000);
  if (apnsJwt.v && now - apnsJwt.t < 3000) return apnsJwt.v;
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const head = b64({ alg: 'ES256', kid: APNS_KEY_ID });
  const body = b64({ iss: APNS_TEAM_ID, iat: now });
  const sig = crypto
    .sign('sha256', Buffer.from(head + '.' + body), { key: APNS_KEY.replace(/\\n/g, '\n'), dsaEncoding: 'ieee-p1363' })
    .toString('base64url');
  apnsJwt = { t: now, v: head + '.' + body + '.' + sig };
  return apnsJwt.v;
}
function apnsSend(deviceToken, title, body) {
  return new Promise((resolve) => {
    const client = http2.connect(APNS_ENV === 'production' ? 'https://api.push.apple.com' : 'https://api.sandbox.push.apple.com');
    client.on('error', () => resolve(0));
    let req;
    try {
      req = client.request({
        ':method': 'POST',
        ':path': '/3/device/' + deviceToken,
        authorization: 'bearer ' + apnsToken(),
        'apns-topic': APNS_BUNDLE_ID,
        'apns-push-type': 'alert',
        'apns-priority': '10',
      });
    } catch { client.close(); return resolve(0); }
    let status = 0;
    req.on('response', (h) => { status = h[':status']; });
    req.on('end', () => { client.close(); resolve(status); });
    req.on('error', () => { client.close(); resolve(0); });
    req.resume();
    req.end(JSON.stringify({ aps: { alert: { title, body }, sound: 'default' } }));
  });
}

async function pushAll(title, body) {
  const payload = JSON.stringify({ title, body });
  let sent = 0;
  for (const s of [...subs]) {
    try { await webpush.sendNotification(s, payload); sent++; }
    catch (e) { if (e.statusCode === 404 || e.statusCode === 410) subs = subs.filter((x) => x.endpoint !== s.endpoint); }
  }
  saveSubs();
  if (APNS_KEY && APNS_KEY_ID && APNS_TEAM_ID && APNS_BUNDLE_ID) {
    for (const t of [...native]) {
      const status = await apnsSend(t, title, body);
      if (status === 200) sent++;
      else if (status === 410 || status === 400) native = native.filter((x) => x !== t);
    }
    saveNative();
  }
  return sent;
}

async function elevenBuffer(text) {
  const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${ELEVEN_VOICE}?output_format=mp3_44100_128`, {
    method: 'POST',
    headers: { 'xi-api-key': ELEVEN_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ text, model_id: 'eleven_multilingual_v2' }),
  });
  if (!r.ok) throw new Error('ElevenLabs ' + r.status);
  return Buffer.from(await r.arrayBuffer());
}

// Open/close voice lines. Change the wording with GREETING_LINE / FAREWELL_LINE.
// To use your own recordings instead, put greeting.mp3 / farewell.mp3 in DATA_DIR/voice/custom/.
const LINES = {
  greeting: process.env.GREETING_LINE || "What's up, choomba?",
  farewell: process.env.FAREWELL_LINE || 'Bye bye, choomba.',
};
async function voiceClip(name) {
  const custom = path.join(DATA_DIR, 'voice', 'custom', name + '.mp3');
  if (fs.existsSync(custom)) return fs.readFileSync(custom);
  if (!ELEVEN_KEY || !ELEVEN_VOICE) return null;
  const h = crypto.createHash('sha1').update(ELEVEN_VOICE + LINES[name]).digest('hex').slice(0, 10);
  const file = path.join(DATA_DIR, 'voice', `${name}-${h}.mp3`);
  if (fs.existsSync(file)) return fs.readFileSync(file);
  const buf = await elevenBuffer(LINES[name]);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buf);
  return buf;
}

async function elevenAudio(text) {
  const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${ELEVEN_VOICE}?output_format=mp3_44100_128`, {
    method: 'POST',
    headers: { 'xi-api-key': ELEVEN_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ text, model_id: 'eleven_multilingual_v2' }),
  });
  if (!r.ok) throw new Error('ElevenLabs ' + r.status);
  const id = crypto.randomUUID();
  audio.set(id, Buffer.from(await r.arrayBuffer()));
  setTimeout(() => audio.delete(id), 10 * 60 * 1000);
  return id;
}

http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'content-type, authorization');
  if (req.method === 'OPTIONS') return res.writeHead(204).end();
  try {
    if (req.method === 'GET' && STATIC[req.url]) {
      const [file, type] = STATIC[req.url];
      return res.writeHead(200, { 'Content-Type': type }).end(fs.readFileSync(path.join(PUBLIC_DIR, file)));
    }
    if (req.method === 'GET' && req.url === '/vapid') return res.writeHead(200).end(VAPID_PUBLIC || '');
    const m = req.method === 'GET' && req.url.match(/^\/audio\/([0-9a-f-]{36})\.mp3$/);
    if (m) {
      const buf = audio.get(m[1]);
      return buf ? res.writeHead(200, { 'Content-Type': 'audio/mpeg' }).end(buf) : res.writeHead(404).end();
    }
    const v = req.method === 'GET' && req.url.match(/^\/voice\/(greeting|farewell)\.mp3$/);
    if (v) {
      if (!authed(req)) return res.writeHead(401).end('unauthorized');
      const clip = await voiceClip(v[1]);
      return clip ? res.writeHead(200, { 'Content-Type': 'audio/mpeg' }).end(clip) : res.writeHead(404).end('no voice configured');
    }
    if (req.method !== 'POST') return res.writeHead(404).end();
    if (!authed(req)) return res.writeHead(401).end('unauthorized');
    const data = await readJson(req);

    if (req.url === '/subscribe') {
      if (!data.endpoint) return res.writeHead(400).end('bad subscription');
      subs = subs.filter((s) => s.endpoint !== data.endpoint).concat(data);
      saveSubs();
      return res.writeHead(200).end('ok');
    }
    if (req.url === '/register-apns') {
      if (!/^[0-9a-fA-F]{64,200}$/.test(String(data.token || ''))) return res.writeHead(400).end('bad token');
      native = native.filter((t) => t !== data.token).concat(data.token);
      saveNative();
      return res.writeHead(200).end('ok');
    }
    if (req.url === '/push') {
      const n = await pushAll(String(data.title || 'Capri').slice(0, 80), String(data.message || '').slice(0, 300));
      return res.writeHead(n ? 200 : 404).end(n ? 'sent' : 'no linked devices');
    }
    if (req.url === '/call') {
      if (!TWILIO_SID) return res.writeHead(501).end('calls not configured');
      if (data.to !== ALLOWED_TO) return res.writeHead(403).end('number not allowed');
      const text = String(data.message).slice(0, 500);
      let twiml = `<Response><Say voice="Polly.Joanna" language="en-US">${esc(text)}</Say></Response>`;
      if (ELEVEN_KEY && ELEVEN_VOICE && PUBLIC_URL) {
        const id = await elevenAudio(text);
        twiml = `<Response><Play>${esc(PUBLIC_URL.replace(/\/$/, ''))}/audio/${id}.mp3</Play></Response>`;
      }
      const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${TWILIO_SID}/Calls.json`, {
        method: 'POST',
        headers: {
          Authorization: 'Basic ' + Buffer.from(`${TWILIO_SID}:${TWILIO_TOKEN}`).toString('base64'),
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ To: data.to, From: TWILIO_FROM, Twiml: twiml }),
      });
      return res.writeHead(r.ok ? 200 : 502).end(await r.text());
    }
    res.writeHead(404).end();
  } catch (e) {
    res.writeHead(400).end(String(e.message));
  }
}).listen(PORT, () => console.log('Capri Hub on :' + PORT));
