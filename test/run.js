// End-to-end test: real Chromium pages, a local PeerJS server, and a fake mic that ticks once a second.
const { chromium } = require("playwright");
const { PeerServer } = require("peer");
const http = require("http"), fs = require("fs"), path = require("path"), os = require("os");
const SITE = path.resolve(process.env.SITE || path.join(__dirname, "../docs")), SHOTS = process.env.SHOTS;
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".webmanifest": "application/manifest+json" };
const PARTS = ["connect", "rooms", "timing", "controls", "recovery", "drop", "nosecond", "setup"], part = process.argv[2];
if (!part) { // run every part at once, each with its own browser and ports
  const { spawn } = require("child_process");
  Promise.all(PARTS.map(n => new Promise(done => {
    let o = ""; const c = spawn(process.execPath, [__filename, n], { env: process.env });
    c.stdout.on("data", d => o += d); c.stderr.on("data", d => o += d);
    c.on("close", x => { console.log(`== ${n}\n${o}`); done(x); });
  }))).then(r => { const bad = r.filter(Boolean).length; console.log(bad ? `${bad} PART(S) FAILED` : "ALL PARTS PASSED"); process.exit(bad ? 1 : 0); });
  return;
}
const WEB = 8080 + PARTS.indexOf(part), SIG = 9000 + PARTS.indexOf(part), HOME = `http://localhost:${WEB}/`;
// Keep hold of the PeerJS server's sockets so the test can cut them.
const web_sockets = new Set(); let httpSrv;
const net = require("net"), listen = net.Server.prototype.listen;
net.Server.prototype.listen = function (...a) {
  const port = typeof a[0] === "object" ? a[0].port : a[0];
  if (port === SIG) { httpSrv = this; this.on("connection", s => { web_sockets.add(s); s.on("close", () => web_sockets.delete(s)); }); }
  return listen.apply(this, a);
};
let failed = 0;
const check = (name, ok, info = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${info ? "  [" + info + "]" : ""}`); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const median = a => [...a].sort((x, y) => x - y)[a.length >> 1];

function tickWav(file) {
  const rate = 48000, n = rate, b = Buffer.alloc(44 + n * 2);
  b.write("RIFF", 0); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < rate * 0.05; i++) b.writeInt16LE(Math.sin(i / rate * 2 * Math.PI * 1000) * 24000, 44 + (24000 + i) * 2);
  fs.writeFileSync(file, b);
}
// Records when each tick is heard, on the clock shared by all pages.
const spy = () => {
  const gum = navigator.mediaDevices && navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  if (gum) navigator.mediaDevices.getUserMedia = async c => { window.__constraints = c; return window.__mic = await gum(c); };
  const PC = window.RTCPeerConnection; window.__pcs = [];
  window.RTCPeerConnection = class extends PC { constructor(...a) { super(...a); window.__pcs.push(this); } };
  window.__listen = async stream => {
    const ctx = new AudioContext(); await ctx.resume();
    const src = "registerProcessor('t',class extends AudioWorkletProcessor{process(i){const c=i[0][0];if(c){let p=0;for(const v of c)p=Math.max(p,Math.abs(v));if(p>.1&&currentTime-(this.l||-1)>.5){this.l=currentTime;this.port.postMessage(0)}}return true}})";
    await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([src], { type: "text/javascript" })));
    const n = new AudioWorkletNode(ctx, "t"); window.__ticks = [];
    n.port.onmessage = () => window.__ticks.push(performance.timeOrigin + performance.now());
    ctx.createMediaStreamSource(stream).connect(n); window.__keep = [ctx, n];
  };
};

// Acts like a phone on some other network: it can reach the server but no other phone.
const isolate = () => { const P = window.RTCPeerConnection; window.RTCPeerConnection = class extends P { constructor(c) { super({ ...c, iceTransportPolicy: "relay" }); } }; };

(async () => {
  const wav = path.join(os.tmpdir(), `rv-tick-${part}.wav`); tickWav(wav);
  const web = http.createServer((q, r) => {
    const p = new URL(q.url, "http://x").pathname, f = path.join(SITE, p === "/" ? "index.html" : path.normalize(p));
    fs.readFile(f, (e, d) => { r.writeHead(e ? 404 : 200, { "content-type": TYPES[path.extname(f)] || "text/plain" }); r.end(e ? "" : d); });
  }).listen(WEB);
  let sig; await new Promise(r => { sig = PeerServer({ port: SIG, host: "127.0.0.1", path: "/" }, r); });
  const args = ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--use-file-for-fake-audio-capture=" + wav];
  const browser = await chromium.launch({ args, ...(process.env.REAL && process.env.HTTPS_PROXY ? { proxy: { server: process.env.HTTPS_PROXY, bypass: "localhost,127.0.0.1" } } : {}) });
  const errors = [];
  async function phone(o = {}) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, serviceWorkers: "block", ...o });
    if (!process.env.REAL) await ctx.route("**/config.js", r => r.fulfill({ contentType: "text/javascript", body: `window.RV_SERVER={host:"127.0.0.1",port:${SIG},path:"/",secure:false}` }));
    // This machine's own address may not be a home-network one; count it as local, for the test only.
    const own = Object.values(os.networkInterfaces()).flat().filter(x => !x.internal && x.family === "IPv4").map(x => x.address.replace(/\./g, "\\."));
    const app = fs.readFileSync(path.join(SITE, "app.js"), "utf8"), patched = app.replace("|127\\.|", ["|127\\.", ...own].join("|") + "|");
    if (own.length && patched === app) throw new Error("local address patch did not apply");
    await ctx.route("**/app.js", r => r.fulfill({ contentType: "text/javascript", body: patched }));
    await ctx.addInitScript(spy);
    const p = await ctx.newPage(); p.on("pageerror", e => errors.push(e.message)); return p;
  }
  const shot = (p, n) => SHOTS && ["connect", "nosecond", "setup"].includes(part) && p.screenshot({ path: path.join(SHOTS, n + ".png"), fullPage: true });
  const text = (p, id) => p.textContent("#" + id);
  const until = async (name, p, fn, arg, timeout = 20000) => { try { await p.waitForFunction(fn, arg, { timeout }); check(name, true); return true; } catch { check(name, false, await p.evaluate(() => document.querySelector("main").innerText.replace(/\s+/g, " ").slice(0, 200))); return false; } };

  if (part === "rooms") {
    const M = { permissions: ["microphone"] };
    const open = () => /Room open|Live/.test(micStatus.textContent), sees = () => document.querySelector("#rooms button");
    const waiting = await phone(); await waiting.goto(HOME);
    await until("home says when no room is open", waiting, () => looking.textContent.includes("No room is open")); await shot(waiting, "none");
    const far = await phone(M); await far.addInitScript(isolate); await far.goto(HOME); await far.click("#goMic");
    await until("a group elsewhere opens a room", far, open);
    const a = await phone(M), b = await phone(M); await a.goto(HOME); await b.goto(HOME);
    await a.click("#goMic"); await until("a room can still open here at the same time", a, open, null, 30000);
    await until("a waiting phone sees only the local room", waiting, () => document.querySelectorAll("#rooms button").length === 1, null, 30000);
    await until("other phones lose the start option", b, sees);
    await b.evaluate(() => startMic()); // as if tapped a moment before the room appeared
    await until("a second mic on the same network is refused", b, () => homeMsg.textContent.includes("already has a room"), null, 40000);
    check("the first room is unaffected", await a.evaluate(open));
    await a.click("#stopMic"); await until("closing the room brings the start option back", b, () => !startBox.hidden && !home.hidden, null, 20000);
    await b.click("#goMic"); await until("another phone can then take the mic", b, open, null, 30000);
    const cands = { "192.168.1.5": true, "10.0.0.2": true, "172.20.10.3": true, "ab-12.local": true, "fe80::1": false, "fd12:3::1": false, "2405:201:1::5": false, "49.36.1.2": false, "100.70.1.2": false, "172.32.0.1": false };
    const got = await a.evaluate(l => l.map(ip => isLocal(`candidate:1 1 udp 1 ${ip} 5000 typ host`)), Object.keys(cands));
    check("only local network addresses are used", Object.values(cands).every((v, i) => v === got[i]));
    check("hidden IPv6 addresses are left out, IPv4 kept", await a.evaluate(() => !isLocal("candidate:1 1 udp 2113939711 ab.local 5000 typ host") && isLocal("candidate:1 1 udp 2113937151 ab.local 5000 typ host")));
    check("no script errors", errors.length === 0, errors.join(" | "));
    await browser.close(); console.log(failed ? `\n${failed} FAILED` : "\nALL PASSED"); process.exit(failed ? 1 : 0);
  }
  if (part === "setup") {
    const android = v => { Object.defineProperty(navigator, "userAgentData", { value: { getHighEntropyValues: async () => ({ platform: "Android", platformVersion: v }) } });
      window.__asked = []; Object.defineProperty(navigator, "bluetooth", { value: { requestDevice: async o => { __asked.push(o); throw new DOMException("User cancelled", "NotFoundError"); } } });
      const f = window.fetch; window.fetch = (u, o) => String(u).startsWith("http://192.168") ? (__asked.push(u), Promise.reject(new TypeError("blocked"))) : f(u, o); };
    const old = await phone(); await old.addInitScript(android, "16.0.0"); await old.goto(HOME); await sleep(500);
    check("Android 16 is not asked to set up", await old.isHidden("#setup"));
    const p = await phone({ permissions: ["microphone"] }); await p.addInitScript(android, "17.0.0"); await p.goto(HOME);
    await until("Android 17 shows the one-time setup", p, () => !setup.hidden); await shot(p, "setup");
    await p.click("#setup .ask"); await until("asking explains what to do next", p, () => document.querySelector("#setup .askMsg").textContent.includes("force stop"));
    check("it opens the picker, then tries a local address", await p.evaluate(() => __asked.length === 2 && __asked[0].acceptAllDevices === true));
    await p.reload(); await until("setup returns until it is done", p, () => !setup.hidden);
    await p.click("#setupDone"); await p.reload(); await sleep(500); check("setup stays away afterwards", await p.isHidden("#setup"));
    const m = await phone({ permissions: ["microphone"] }); await m.goto(HOME); await m.evaluate(() => startMic());
    const q = await phone(); await q.addInitScript(android, "17.0.0"); await q.goto(HOME); await until("a room is found", q, () => document.querySelector("#rooms button"));
    check("setup stays while the link is new", await q.isVisible("#setup"));
    await until("setup hides by itself once a link is steady", q, () => setup.hidden, null, 25000);
    await q.click("#rooms button"); await until("speaker plays", q, () => spkStatus.textContent.includes("playing"));
    await m.click("#mic summary"); await q.click("#spk summary"); await shot(m, "mictips"); await shot(q, "spktips");
    check("no script errors", errors.length === 0, errors.join(" | "));
    await browser.close(); console.log(failed ? `\n${failed} FAILED` : "\nALL PASSED"); process.exit(failed ? 1 : 0);
  }
  if (part === "nosecond") { // seen on real phones: the first link works, any further incoming one fails
    const m = await phone({ permissions: ["microphone"] }); await m.goto(HOME); await m.evaluate(() => startMic());
    await until("mic opens a room", m, () => micStatus.textContent.includes("Room open"));
    const p = await phone();
    await p.addInitScript(() => { const P = window.RTCPeerConnection; window.RTCPeerConnection = class extends P { setRemoteDescription(d) { return d.type === "offer" && this.iceConnectionState === "new" ? Promise.reject(new Error("second link blocked")) : super.setRemoteDescription(d); } }; });
    await p.goto(HOME); await p.click("#rooms button"); await sleep(14000);
    check("audio plays when only the first link works", await p.evaluate(() => spkStatus.textContent.includes("playing")), await text(p, "spkStatus"));
    check("speaker does not drop and rejoin", (await text(m, "speakers")).includes("Speaker 1"), await text(m, "speakers"));
    await p.evaluate(() => { spk.since = Date.now(); spk.seen = 0; }); // link goes dead
    await until("a link that goes silent shows the fix steps", p, () => !fix.hidden);
    await shot(p, "fix");
    await until("the speaker then reconnects and plays", p, () => spkStatus.textContent.includes("playing"));
    await until("the steps go away once the link is steady", p, () => fix.hidden, null, 25000);
    check("log shows the path but no addresses", await p.evaluate(() => /path host IPv4/.test(logLines.join()) && !/\d+\.\d+\.\d+\.\d+ |\.local/.test(logLines.slice(1).join(" "))), (await text(p, "log")).split("\n").filter(l => l.includes("path"))[0]);
    await browser.close(); console.log(failed ? `\n${failed} FAILED` : "\nALL PASSED"); process.exit(failed ? 1 : 0);
  }
  const mic = await phone({ permissions: ["microphone"] });
  await mic.goto(HOME); await shot(mic, "home");
  await mic.fill("#roomName", "Test group"); await mic.click("#goMic");
  await until("mic opens a room", mic, () => micStatus.textContent.includes("Room open"));
  check("browser voice processing is off by default", await mic.evaluate(() => { const a = __constraints.audio; return !a.echoCancellation && !a.noiseSuppression; }));

  const s = [], found = () => document.querySelector("#rooms button");
  for (let i = 0; i < 3; i++) {
    const p = await phone(); await p.goto(HOME); await until(`phone ${i + 1} sees the room by itself`, p, found);
    if (!i) { check("room shows its name", (await text(p, "rooms")).includes("Test group")); check("no option to start a second mic", await p.isHidden("#goMic")); if (part === "connect") await shot(p, "join"); }
    await p.click("#rooms button"); s.push(p);
  }
  for (const [i, p] of s.entries()) await until(`speaker ${i + 1} connects`, p, () => spkStatus.textContent.includes("playing"));
  if (part === "connect") {
  await until("mic lists 3 speakers with delay", mic, () => document.querySelectorAll("#speakers li").length === 3 && [...document.querySelectorAll("#speakers li")].every(l => /\d+ ms/.test(l.textContent)));
  check("audio is really playing", await s[0].evaluate(() => !out.paused && out.currentTime > 0));
  check("no relay or STUN servers configured", (await Promise.all([mic, ...s].map(p => p.evaluate(() => __pcs.some(c => c.localDescription) && __pcs.filter(c => c.localDescription).every(c => c.getConfiguration().iceServers.length === 0))))).every(Boolean));
  const types = await s[0].evaluate(async () => { const st = await __pcs.at(-1).getStats(), o = []; st.forEach(x => { if (x.type === "candidate-pair" && x.nominated) o.push(st.get(x.localCandidateId).candidateType, st.get(x.remoteCandidateId).candidateType); }); return o; });
  check("link is direct, not relayed", types.length > 0 && !types.includes("relay"), types.join("/"));

  const packets = () => s[0].evaluate(async () => { let n = 0; (await __pcs.at(-1).getStats()).forEach(x => { if (x.type === "inbound-rtp") n = x.packetsReceived; }); return [n, performance.now()]; });
  const a = await packets(); await sleep(3000); const b = await packets(); const rate = (b[0] - a[0]) / (b[1] - a[1]) * 1000;
  check("10 ms packets (about 100 a second)", rate > 85, rate.toFixed(0) + "/s");

  await shot(mic, "mic"); await shot(s[0], "speaker");
  const denied = await phone(); await denied.addInitScript(() => { navigator.mediaDevices.getUserMedia = async () => { throw new DOMException("", "NotAllowedError"); }; });
  await denied.goto(HOME); await denied.evaluate(() => startMic());
  await until("blocked microphone gives a clear message", denied, () => homeMsg.textContent.includes("blocked"));

  const c = await browser.newContext(); const pwa = await c.newPage(); await pwa.goto(HOME);
  await pwa.evaluate(() => navigator.serviceWorker.ready); await sleep(500); await c.setOffline(true); await pwa.reload();
  check("app opens with no internet after the first visit", (await pwa.title()) === "RoomVoice" && await pwa.evaluate(() => typeof Peer === "function" && typeof qrcode === "function"));
  }
  if (part === "timing") {
  await mic.evaluate(() => __listen(__mic)); for (const p of s) await p.evaluate(() => __listen(out.srcObject));
  async function measure() {
    for (const p of [mic, ...s]) await p.evaluate(() => { __ticks.length = 0; });
    await sleep(10000);
    const src = await mic.evaluate(() => __ticks), heard = await Promise.all(s.map(p => p.evaluate(() => __ticks)));
    const lag = heard.map(h => src.map(t => { const x = h.find(v => v > t - 5 && v < t + 700); return x && x - t; }).filter(x => x !== undefined));
    const spread = src.map(t => heard.map(h => h.find(v => v > t - 5 && v < t + 700))).filter(r => r.every(Boolean)).map(r => Math.max(...r) - Math.min(...r));
    return { lag, spread };
  }
  const fast = await measure();
  check("ticks from the mic are heard on every speaker", fast.lag.every(l => l.length >= 7), fast.lag.map(l => l.length).join(","));
  const report = m => m.lag.map(l => Math.round(median(l)) + " ms").join(", ") + "; speakers apart by " + Math.round(median(m.spread)) + " ms (worst " + Math.round(Math.max(...m.spread)) + ")";
  console.log("INFO  Fastest:   " + report(fast));
  await mic.selectOption("#buffer", "120"); await sleep(6000);
  const smooth = await measure(); console.log("INFO  Smoothest: " + report(smooth));
  check("buffer setting changes the real delay", median(smooth.lag[0]) > median(fast.lag[0]) + 30);
  await mic.selectOption("#buffer", "0");

  }
  if (part === "controls") {
  await mic.evaluate(() => __listen(__mic)); for (const p of s) await p.evaluate(() => __listen(out.srcObject));
  await mic.click("#mute"); await until("speakers show that the mic is muted", s[0], () => spkStatus.textContent.includes("mic is muted"));
  await sleep(1000); await s[0].evaluate(() => { __ticks.length = 0; }); await sleep(3000);
  check("mute really silences the audio", (await s[0].evaluate(() => __ticks.length)) === 0);
  await mic.click("#mute"); await sleep(3500); check("unmute brings it back", (await s[0].evaluate(() => __ticks.length)) >= 2);
  await mic.click("#processing"); await mic.waitForFunction(() => !processing.disabled); await sleep(500);
  await s[0].evaluate(() => { __ticks.length = 0; }); await sleep(4000);
  check("audio continues after switching noise processing", (await s[0].evaluate(() => __ticks.length)) >= 2);
  await s[0].fill("#vol", "30"); check("volume slider works", await s[0].evaluate(() => Math.abs(out.volume - .3) < .01));
  await s[0].click("#spkMute"); check("speaker mute works", await s[0].evaluate(() => out.muted)); await s[0].click("#spkMute");

  await s[2].click("#leave"); await until("a speaker leaving is removed from the list", mic, () => count.textContent === "2");
  await s[1].context().close(); await until("a phone that vanishes is removed", mic, () => count.textContent === "1", null, 25000);

  }
  if (part === "recovery") {
  await mic.reload(); await sleep(1000); await mic.click("#goMic");
  await until("mic reopens after a page refresh", mic, () => /Room open|Live/.test(micStatus.textContent));
  await until("speaker reconnects by itself", s[0], () => spkStatus.textContent.includes("playing"), null, 45000);

  const iso = await phone(); await iso.addInitScript(isolate); await iso.goto(HOME);
  await until("Wi-Fi that blocks phone-to-phone links gives a clear message", iso, () => looking.textContent.includes("can't reach it") && !fix.hidden, null, 25000);
  }
  if (part === "drop") {
  // Internet loss: kill the connection server; local audio must carry on.
  await sig_close(); await sleep(12000);
  await s[0].evaluate(() => __listen(out.srcObject)); await sleep(4000);
  check("audio carries on when the connection server is gone", (await s[0].evaluate(() => __ticks.length)) >= 2, await text(s[0], "spkStatus"));
  check("mic explains that new phones can't join", (await text(mic, "micStatus")).includes("can't join"), await text(mic, "micStatus"));
  await mic.click("#stopMic"); await until("stopping the mic ends the session on speakers", s[0], () => homeMsg.textContent.includes("closed"));

  }
  if (part === "connect") check("fix steps stay hidden when all is well", (await Promise.all([mic, ...s].map(p => p.isHidden("#fix")))).every(Boolean));
  check("no script errors", errors.length === 0, errors.join(" | "));
  await browser.close(); web.close();
  console.log(failed ? `\n${failed} FAILED` : "\nALL PASSED"); process.exit(failed ? 1 : 0);

  async function sig_close() { for (const p of web_sockets) p.destroy(); httpSrv.close(); }
})().catch(e => { console.error(e); process.exit(1); });
