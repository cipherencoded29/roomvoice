"use strict";
const $ = id => document.getElementById(id);
// Everyone who opens the same link shares these room slots. Several slots let groups on
// different networks use the same link at once; each network still gets one room.
const SLOTS = 4;
const SITE = (location.host + location.pathname.replace(/index\.html$/, "")).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const roomId = slot => `roomvoice-${SITE}-${slot}`;
const VERSION = 6;
const DEAD_AFTER = 10000;

// Short history for troubleshooting. Holds no addresses.
const logLines = [];
function log(text) {
  logLines.push(new Date().toTimeString().slice(0, 8) + " " + text);
  if (logLines.length > 150) logLines.shift();
  $("log").textContent = logLines.join("\n");
}
log(`RoomVoice ${VERSION} on ${navigator.userAgent}`);
// Chrome's own text always says "Android 10"; this asks for the real version.
if (navigator.userAgentData && navigator.userAgentData.getHighEntropyValues)
  navigator.userAgentData.getHighEntropyValues(["platformVersion"]).then(v => {
    log(`${v.platform} ${v.platformVersion}`);
    if (v.platform === "Android" && parseInt(v.platformVersion) >= 17 && !store("rv-setup")) $("setup").hidden = false;
  }, () => {});

function store(key, value) { // private mode can refuse storage
  try { return value === undefined ? localStorage.getItem(key) : localStorage.setItem(key, value); } catch { return null; }
}
// Also called once a direct link has lasted a while. A blocked one can still work for a second.
function setupDone() { store("rv-setup", "1"); $("setup").hidden = true; }
$("setupDone").onclick = setupDone;

// A page can't ask for Android's "Nearby devices" permission directly. Chrome's Bluetooth
// picker needs the same one, so opening it can bring up Android's prompt. A request to a local
// address then lets Chrome ask for local network access. Nothing is paired and no reply is read.
async function askNearby() {
  const say = t => document.querySelectorAll(".askMsg").forEach(e => e.textContent = t);
  say("If Android asks about nearby devices, tap Allow. If a list of Bluetooth devices opens, just close it.");
  let result = "no Bluetooth here";
  if (navigator.bluetooth) {
    try { await navigator.bluetooth.requestDevice({ acceptAllDevices: true }); result = "closed"; }
    catch (e) { result = `${e.name}: ${e.message}`; }
  }
  log("nearby devices prompt: " + result);
  try {
    await fetch("http://192.168.1.1/", { mode: "no-cors", credentials: "omit", cache: "no-store", targetAddressSpace: "local", signal: AbortSignal.timeout(8000) });
    log("local request: answered");
  } catch (e) { log("local request: " + e.name); }
  say("Now force stop your browser and open RoomVoice again. If Android didn't ask, or it still won't connect, do it by hand in Settings.");
}
document.querySelectorAll(".ask").forEach(b => b.onclick = async () => { b.disabled = true; await askNearby(); b.disabled = false; });
// Steps to show when phones find each other but can't talk directly.
const showFix = on => { $("fix").hidden = !on; };
const QUICK = 30000, STEADY = 15000; // a link lost this soon is blocked; one lasting this long is fine
addEventListener("error", e => log("error: " + e.message));
addEventListener("unhandledrejection", e => log("error: " + (e.reason && e.reason.message || e.reason)));
$("copyLog").onclick = async () => {
  try { await navigator.clipboard.writeText(logLines.join("\n")); $("copyLog").textContent = "Copied"; }
  catch { $("copyLog").textContent = "Couldn't copy. Take a screenshot instead."; }
  setTimeout(() => $("copyLog").textContent = "Copy details", 2500);
};
function watchLink(pc, who) {
  pc.addEventListener("iceconnectionstatechange", () => {
    log(`${who}: link ${pc.iceConnectionState}`);
    if (pc.iceConnectionState === "disconnected") describePaths(pc).then(p => log(`${who}: ` + p), () => {});
  });
  let last = "", bytes = -1, quiet = 0;
  const t = setInterval(async () => {
    if (pc.signalingState === "closed") return clearInterval(t);
    try {
      const { pair, text } = await currentPath(pc);
      if (!pair) return;
      if (text !== last) { last = text; log(`${who}: path ${text}`); }
      quiet = pair.bytesReceived === bytes ? quiet + 1 : 0; bytes = pair.bytesReceived;
      if (quiet === 3) log(`${who}: nothing received for 3 s (sent ${pair.bytesSent}, received ${bytes} bytes)`);
    } catch { /* closing */ }
  }, 1000);
}
// Describes a path without revealing addresses: kind of address, IP version, network type.
function pathText(stats, pair) {
  const end = id => {
    const c = stats.get(id); if (!c) return "?";
    const v6 = (c.address || "").includes(":") || isV6Priority(c.priority);
    return `${c.candidateType} ${v6 ? "IPv6" : "IPv4"}${c.networkType ? " " + c.networkType : ""}`;
  };
  return `${end(pair.localCandidateId)} > ${end(pair.remoteCandidateId)}`;
}
async function currentPath(pc) {
  const stats = await pc.getStats(); let pair;
  stats.forEach(x => { if (x.type === "transport" && x.selectedCandidatePairId) pair = stats.get(x.selectedCandidatePairId); });
  if (!pair) stats.forEach(x => { if (x.type === "candidate-pair" && x.nominated && x.state === "succeeded") pair = x; });
  return { pair, text: pair && pathText(stats, pair) };
}
async function describePaths(pc) {
  const stats = await pc.getStats(), out = [];
  stats.forEach(x => { if (x.type === "candidate-pair") out.push(`[${pathText(stats, x)}, ${x.state}${x.nominated ? ", used" : ""}, checks sent ${x.requestsSent}, answered ${x.responsesReceived}, received ${x.requestsReceived}]`); });
  return "paths " + (out.join(" ") || "none");
}

// No STUN and no TURN: phones can only connect directly on the local network.
const peerOptions = () => ({ ...window.RV_SERVER, config: { iceServers: [], bundlePolicy: "max-bundle" } });

// Use only home-network IPv4 addresses. This keeps connections inside the local network
// (public IPv6 could reach across the internet) and stops a link moving to an IPv6 path.
// Hidden ".local" names don't show the IP version, but the browser's priority number does.
const isV6Priority = p => [40, 50].includes((p >>> 8) & 255);
function isLocal(candidate) {
  const f = (candidate || "").split(" "), ip = (f[4] || "").toLowerCase();
  if (!ip) return true; // "no more candidates" marker
  if (ip.endsWith(".local")) return !isV6Priority(+f[3]);
  return /^(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
}
if (window.RTCPeerConnection) {
  window.RTCPeerConnection = class extends window.RTCPeerConnection {
    set onicecandidate(fn) { super.onicecandidate = fn && (e => { if (!e.candidate || isLocal(e.candidate.candidate)) fn.call(this, e); }); }
    get onicecandidate() { return super.onicecandidate; }
    addIceCandidate(c) { return c && !isLocal(c.candidate) ? Promise.resolve() : super.addIceCandidate(c); }
  };
}

// Same rule for addresses written inside a session description.
const localSdp = sdp => sdp.replace(/^a=(candidate:.*)\r\n/gm, (line, c) => isLocal(c) ? line : "");

// Applied to the speaker's answer: asks our sender for 10 ms packets instead of 20 ms.
function lowDelaySdp(sdp) {
  const opus = /a=rtpmap:(\d+) opus\/48000/i.exec(sdp);
  if (!opus || /^a=ptime:/m.test(sdp)) return sdp;
  return sdp.replace(new RegExp(`(a=fmtp:${opus[1]} [^\\r\\n]*)`), "$1\r\na=ptime:10");
}

function show(name) {
  for (const s of ["home", "mic", "spk"]) $(s).hidden = s !== name;
  name === "home" ? startFinding() : stopFinding();
}
function status(id, text, bad) { $(id).textContent = text; $(id).classList.toggle("bad", !!bad); }

// ---- keep the screen on ----
let active = false, lock = null;
async function keepAwake() {
  if (!active || lock || document.visibilityState !== "visible" || !navigator.wakeLock) return;
  try {
    lock = await navigator.wakeLock.request("screen");
    lock.addEventListener("release", () => { lock = null; });
    if (!active) lock.release();
  } catch { lock = null; }
}
document.addEventListener("visibilitychange", () => {
  keepAwake();
  if ($("home").hidden) return;
  document.hidden ? stopFinding() : startFinding();
});
function setActive(on) { active = on; on ? keepAwake() : lock && lock.release(); }

// ---- finding rooms ----
const find = { peer: null, run: 0, timers: new Set(), rooms: new Map(), blocked: new Set(), checked: new Set(), offline: false };

function stopFinding() {
  find.run++;
  find.timers.forEach(clearTimeout); find.timers.clear();
  if (find.peer) find.peer.destroy();
  find.peer = null; find.rooms.clear(); find.blocked.clear(); find.checked.clear();
}

function startFinding() {
  stopFinding(); paintHome();
  const run = find.run, live = () => run === find.run;
  const later = (fn, ms) => { const t = setTimeout(() => { find.timers.delete(t); if (live()) fn(); }, ms); find.timers.add(t); return t; };
  const peer = find.peer = new Peer(peerOptions());
  const empty = new Map(); // room id -> what to do when the server says nobody is there
  peer.on("open", () => { if (live()) { find.offline = false; paintHome(); for (let i = 0; i < SLOTS; i++) look(i); } });
  peer.on("error", e => {
    if (!live()) return;
    if (e.type === "peer-unavailable") { for (const [id, fn] of empty) if (e.message.endsWith(id)) fn(); return; }
    if (e.type === "browser-incompatible" || find.rooms.size) return;
    find.offline = true; paintHome();
  });
  peer.on("disconnected", () => later(restart, 4000));
  // An open room stays usable without internet, so only restart when none is shown.
  function restart() { find.rooms.size ? later(restart, 4000) : startFinding(); }

  function look(slot) {
    if (peer.disconnected || peer.destroyed) return;
    const id = roomId(slot), conn = peer.connect(id, { reliable: true, metadata: { look: true } });
    if (!conn) return;
    let over = false, seen = 0, since = 0;
    conn.on("open", () => { if (live()) { log(`room ${slot} found`); since = Date.now(); watchLink(conn.peerConnection, "home screen"); } });
    const end = blocked => {
      if (over || !live()) return;
      over = true; empty.delete(id); clearTimeout(slow);
      if (find.rooms.has(slot)) log(`room ${slot} no longer reachable`);
      find.rooms.delete(slot); find.checked.add(slot);
      blocked ? find.blocked.add(slot) : find.blocked.delete(slot);
      conn.close(); paintHome();
      later(() => look(slot), blocked ? 5000 : 1000);
    };
    const slow = later(() => end(true), 9000); // someone is there, but we can't reach them
    empty.set(id, () => end(false));
    conn.on("data", m => {
      if (over || !live()) return;
      seen = Date.now();
      if (since && seen - since > STEADY) setupDone();
      if (m.t === "bye") return end(false);
      if (m.t !== "room") return;
      clearTimeout(slow); empty.delete(id); find.blocked.delete(slot);
      find.rooms.set(slot, String(m.name || "").slice(0, 30) || "Open room"); paintHome();
      (function alive() { if (!over) Date.now() - seen > DEAD_AFTER ? end(false) : later(alive, 2000); })();
    });
    conn.on("close", () => end(false));
    conn.on("error", () => {});
  }
}

function paintHome() {
  $("rooms").replaceChildren(...[...find.rooms].map(([slot, name]) => {
    const li = document.createElement("li"), text = document.createElement("div"), b = document.createElement("b"), sm = document.createElement("span"), btn = document.createElement("button");
    b.textContent = name; sm.textContent = "Open now on this Wi-Fi"; text.append(b, sm);
    btn.className = "big primary"; btn.textContent = "Join as a speaker"; btn.onclick = () => join(slot);
    li.append(text, btn); return li;
  }));
  const any = find.rooms.size > 0;
  showFix(!any && find.blocked.size > 0);
  $("startBox").hidden = any; $("looking").hidden = any;
  $("looking").textContent = find.offline ? "Can't reach the connection server. Check the internet. Retrying…"
    : find.blocked.size ? "A room is open, but this phone can't reach it. If it's your group's room, try the steps below."
    : find.checked.size === SLOTS ? "No room is open yet. It will show up here by itself."
    : "Looking for a room on this Wi-Fi…";
}

// Is there a room we can actually reach at this id?
function reachable(peer, id) {
  return new Promise(done => {
    const conn = peer.connect(id, { reliable: true, metadata: { look: true } });
    if (!conn) return done(false);
    const finish = yes => { clearTimeout(t); peer.off("error", none); done(yes); conn.close(); };
    const none = e => { if (e.type === "peer-unavailable" && e.message.endsWith(id)) finish(false); };
    const t = setTimeout(() => finish(false), 7000);
    peer.on("error", none);
    conn.on("data", m => m.t === "room" && finish(true));
    conn.on("error", () => {});
  });
}

// ---- mic phone ----
const mic = { peer: null, stream: null, name: "", muted: false, links: new Map(), lookers: new Set(), next: 1, timers: [], ctx: null, run: 0 };

function getMic() {
  const on = $("processing").checked;
  return navigator.mediaDevices.getUserMedia({ audio: {
    echoCancellation: on, noiseSuppression: on, autoGainControl: false,
    channelCount: 1, latency: 0
  } });
}

function micError(e) {
  if (e.name === "NotAllowedError") return "Microphone access is blocked. Allow it in your browser's site settings, then try again.";
  if (e.name === "NotFoundError") return "No microphone was found on this device.";
  return "The microphone could not start. Close other apps that use it, then try again.";
}

function watchTrack() {
  mic.stream.getAudioTracks()[0].onended = () => {
    status("micStatus", "The microphone stopped. Tap Stop, then start again.", true);
  };
}

async function startMic() {
  $("homeMsg").textContent = "";
  if (!navigator.mediaDevices) { $("homeMsg").textContent = "The microphone needs a secure (https) address."; return; }
  $("goMic").disabled = true;
  try { mic.stream = await getMic(); }
  catch (e) { $("homeMsg").textContent = micError(e); return; }
  finally { $("goMic").disabled = false; }
  watchTrack();
  mic.muted = false; mic.next = 1; mic.run++;
  paintMute();
  showFix(false); show("mic"); setActive(true); startMeter();
  mic.name = $("roomName").value.trim();
  store("rv-name", mic.name);
  const saved = sessionStorage.getItem("rv-slot"); // a page refresh keeps the same room
  openRoom(saved ? +saved : 0, saved ? 3 : 0);
  mic.timers.push(setInterval(checkLinks, 2000));
}

const TAKEN = "Someone on this Wi-Fi already has a room open. You can join it as a speaker.";

function openRoom(slot, retries) {
  const run = mic.run;
  const later = (fn, ms) => mic.timers.push(setTimeout(() => run === mic.run && fn(), ms));
  status("micStatus", "Opening the room…");
  const peer = mic.peer = new Peer(roomId(slot), peerOptions());
  let opened = false;
  peer.on("open", () => {
    if (opened) return paintSpeakers(); // back online
    opened = true;
    sessionStorage.setItem("rv-slot", slot);
    $("mute").disabled = false;
    paintSpeakers();
    // One room per network: give way if another one here uses a different slot.
    for (let i = 0; i < SLOTS; i++) if (i !== slot) reachable(peer, roomId(i)).then(yes => { if (yes && run === mic.run) stopMic(TAKEN); });
  });
  peer.on("connection", addSpeaker);
  peer.on("disconnected", () => {
    if (run !== mic.run || peer.destroyed || !opened) return;
    status("micStatus", mic.links.size ? "Live. New phones can't join until the internet is back." : "No internet. Retrying…", !mic.links.size);
    later(() => { if (!peer.destroyed && peer.disconnected) peer.reconnect(); }, 3000);
  });
  peer.on("error", e => {
    if (run !== mic.run) return;
    if (e.type === "browser-incompatible") return status("micStatus", "This browser can't send live audio. Try Chrome or Safari.", true);
    if (opened) return;
    peer.destroy();
    if (e.type === "unavailable-id") {
      if (retries > 0) return later(() => openRoom(slot, retries - 1), 1500);
      return checkTaken();
    }
    status("micStatus", "Can't reach the connection server. Check the internet. Retrying…", true);
    later(() => openRoom(slot, retries), 3000);
  });
  // The slot is in use: by a room here (then don't start), or by a group elsewhere (use the next slot).
  function checkTaken() {
    status("micStatus", "Checking for other rooms…");
    const probe = mic.peer = new Peer(peerOptions());
    probe.on("error", e => {
      if (run !== mic.run || e.type === "peer-unavailable") return;
      probe.destroy(); later(() => openRoom(slot, 0), 3000);
    });
    probe.on("open", async () => {
      const yes = await reachable(probe, roomId(slot));
      if (run !== mic.run || probe.destroyed) return;
      if (yes) return stopMic(TAKEN);
      probe.destroy();
      slot + 1 < SLOTS ? openRoom(slot + 1, 0) : stopMic("Too many groups are using this link right now. Try again soon.");
    });
  }
}

{
  const url = location.href.split(/[?#]/)[0];
  const qr = qrcode(0, "M"); qr.addData(url); qr.make();
  $("qr").innerHTML = qr.createSvgTag({ scalable: true, margin: 0, alt: "QR code to open RoomVoice" });
  $("share").onclick = async () => {
    try {
      if (navigator.share) await navigator.share({ title: "RoomVoice", url });
      else { await navigator.clipboard.writeText(url); $("share").textContent = "Link copied"; setTimeout(() => $("share").textContent = "Share link", 2000); }
    } catch { /* cancelled */ }
  };
}

function addSpeaker(conn) {
  if (conn.metadata && conn.metadata.look) { // a phone on the home screen, not a speaker
    conn.on("open", () => { if (!mic.stream) return conn.close(); mic.lookers.add(conn); conn.send({ t: "room", name: mic.name }); });
    conn.on("close", () => mic.lookers.delete(conn));
    conn.on("error", () => mic.lookers.delete(conn));
    return;
  }
  const link = { conn, since: 0, sender: null, state: "", n: 0, ms: null, seen: Date.now() };
  conn.on("open", () => {
    if (!mic.stream) return conn.close();
    link.n = mic.next++; link.seen = link.since = Date.now();
    mic.links.set(conn, link);
    conn.send({ t: "hello", n: link.n, buffer: +$("buffer").value, muted: mic.muted });
    log(`speaker ${link.n} joined`);
    watchLink(conn.peerConnection, "speaker " + link.n);
    sendAudio(link).catch(e => log(`speaker ${link.n}: audio setup failed: ${e.message}`));
    paintSpeakers();
  });
  conn.on("data", m => {
    link.seen = Date.now();
    if (m && m.t === "stats") { link.ms = Number.isFinite(m.ms) ? m.ms : null; link.state = m.state; paintSpeakers(); }
    else if (m && m.t === "answer") {
      conn.peerConnection.setRemoteDescription({ type: "answer", sdp: lowDelaySdp(m.sdp) })
        .then(() => log(`speaker ${link.n}: audio agreed`), e => log(`speaker ${link.n}: answer refused: ${e.message}`));
    }
  });
  conn.on("close", () => dropSpeaker(conn));
  conn.on("error", () => dropSpeaker(conn));
}

// Adds the voice to the link that is already open, so no second connection is needed.
async function sendAudio(link) {
  const pc = link.conn.peerConnection;
  link.sender = pc.addTrack(mic.stream.getAudioTracks()[0], mic.stream);
  await pc.setLocalDescription(await pc.createOffer());
  link.conn.send({ t: "offer", sdp: localSdp(pc.localDescription.sdp) });
}

function dropSpeaker(conn) {
  const link = mic.links.get(conn);
  if (!link) return;
  mic.links.delete(conn);
  log(`speaker ${link.n} gone`);
  conn.close();
  paintSpeakers();
}

function checkLinks() {
  for (const [conn, l] of [...mic.links]) {
    if (l.seen - l.since > STEADY) { showFix(false); setupDone(); }
    if (Date.now() - l.seen > DEAD_AFTER) { if (l.seen - l.since < QUICK) showFix(true); dropSpeaker(conn); }
    else conn.send({ t: "ping" });
  }
  for (const c of mic.lookers) c.open ? c.send({ t: "ping" }) : mic.lookers.delete(c);
}
function tellAll(m) { for (const c of mic.links.keys()) c.send(m); }

function paintSpeakers() {
  $("count").textContent = mic.links.size;
  $("none").hidden = mic.links.size > 0;
  $("speakers").replaceChildren(...[...mic.links.values()].map(l => {
    const li = document.createElement("li"), a = document.createElement("span"), b = document.createElement("span");
    a.textContent = "Speaker " + l.n;
    b.textContent = l.state === "blocked" ? "Needs a tap on that phone" : l.ms == null ? "Starting sound…" : `about ${l.ms} ms`;
    li.append(a, b); return li;
  }));
  if (mic.peer && mic.peer.open) status("micStatus", mic.muted ? "Muted" : mic.links.size ? "Live" : "Room open. Waiting for speakers");
}

function paintMute() {
  $("mute").textContent = mic.muted ? "Unmute" : "Mute";
  $("mute").classList.toggle("off", mic.muted);
}
$("mute").onclick = () => {
  mic.muted = !mic.muted;
  mic.stream.getAudioTracks().forEach(t => t.enabled = !mic.muted);
  paintMute(); tellAll({ t: "mute", on: mic.muted }); paintSpeakers();
};
$("buffer").onchange = () => tellAll({ t: "buffer", ms: +$("buffer").value });

$("processing").onchange = async () => {
  if (!mic.stream) return;
  const run = mic.run, box = $("processing");
  box.disabled = true;
  // Phones often allow only one capture setup at a time, so release the old one first.
  const old = mic.stream.getAudioTracks()[0];
  old.onended = null; old.stop();
  try {
    const fresh = await getMic();
    if (run !== mic.run) { fresh.getTracks().forEach(t => t.stop()); return; }
    mic.stream = fresh; watchTrack();
    const track = fresh.getAudioTracks()[0];
    track.enabled = !mic.muted;
    for (const l of mic.links.values()) {
      if (l.sender) await l.sender.replaceTrack(track);
    }
    startMeter();
  } catch (e) { status("micStatus", micError(e), true); }
  finally { box.disabled = false; }
};

function startMeter() {
  if (mic.ctx) mic.ctx.close();
  const ctx = mic.ctx = new AudioContext();
  const an = ctx.createAnalyser(); an.fftSize = 512;
  ctx.createMediaStreamSource(mic.stream).connect(an);
  const buf = new Float32Array(an.fftSize), bar = $("meter").firstElementChild;
  (function tick() {
    if (mic.ctx !== ctx) return;
    an.getFloatTimeDomainData(buf);
    let peak = 0; for (const v of buf) peak = Math.max(peak, Math.abs(v));
    bar.style.transform = `scaleX(${Math.min(1, Math.sqrt(peak))})`;
    requestAnimationFrame(tick);
  })();
}

function stopMic(message) {
  tellAll({ t: "bye" });
  for (const c of mic.lookers) if (c.open) c.send({ t: "bye" });
  mic.lookers.clear();
  mic.run++;
  mic.timers.forEach(clearTimeout); mic.timers = [];
  const { peer, stream } = mic;
  setTimeout(() => peer.destroy(), 300); // lets "bye" get out first
  stream.getAudioTracks()[0].onended = null;
  stream.getTracks().forEach(t => t.stop());
  mic.ctx.close(); mic.ctx = mic.stream = mic.peer = null; mic.links.clear();
  sessionStorage.removeItem("rv-slot");
  $("mute").disabled = true; $("invite").open = false;
  $("homeMsg").textContent = message || "";
  setActive(false); show("home");
}
$("stopMic").onclick = () => stopMic();

// ---- speaker phone ----
const spk = { peer: null, conn: null, live: false, blocked: false, since: 0, slot: 0, buffer: 0, run: 0, retry: null, seen: 0, tick: null, last: null, n: 0, micMuted: false };
const out = $("out");
let silence = null; // a silent stream, so the Join tap can unlock sound before the voice arrives

function join(slot) {
  $("homeMsg").textContent = "";
  spk.slot = slot;
  if (!silence) silence = new AudioContext().createMediaStreamDestination().stream;
  out.srcObject = silence;
  out.play().catch(() => {}); // uses this tap, so sound is allowed later
  showFix(false); show("spk"); setActive(true);
  connect();
}

function connect() {
  closeLink();
  const run = spk.run;
  status("spkStatus", "Connecting…");
  const peer = spk.peer = new Peer(peerOptions());
  const giveUp = setTimeout(() => fail("Can't reach the mic phone. Retrying…", true), 15000);
  function fail(text, silent) {
    if (run !== spk.run) return;
    log("stopped: " + text);
    if (silent) showFix(true);
    spk.since = 0;
    closeLink();
    status("spkStatus", text, true);
    spk.retry = setTimeout(connect, 2500);
  }
  peer.on("open", () => {
    if (run !== spk.run || spk.conn) return;
    const conn = spk.conn = peer.connect(roomId(spk.slot), { reliable: true });
    conn.on("open", () => { clearTimeout(giveUp); spk.seen = spk.since = Date.now(); log("connected to the mic phone"); status("spkStatus", "Connected. Starting sound…"); });
    watchLink(conn.peerConnection, "mic");
    conn.peerConnection.addEventListener("track", e => { if (run === spk.run) { log("voice track received"); play(new MediaStream([e.track])); } });
    conn.on("data", m => run === spk.run && onMessage(m));
    conn.on("close", () => fail("Lost the mic phone. Reconnecting…"));
  });
  peer.on("error", e => {
    if (e.type === "peer-unavailable") fail("The mic phone is not answering. Retrying…");
    else if (e.type === "browser-incompatible") { closeLink(); status("spkStatus", "This browser can't play live audio. Try Chrome or Safari.", true); }
    else if (!spk.conn || !spk.conn.open) fail("Can't reach the connection server. Check the internet. Retrying…");
    // Otherwise only the internet dropped: the local audio link carries on.
  });
  spk.tick = setInterval(() => {
    if (!spk.conn || !spk.conn.open) return;
    if (Date.now() - spk.seen > DEAD_AFTER) return fail("Lost the mic phone. Reconnecting…", spk.seen - spk.since < QUICK);
    if (spk.seen - spk.since > STEADY) { showFix(false); setupDone(); }
    report();
  }, 1000);
  spk.stopTimer = () => clearTimeout(giveUp);
}

function closeLink() {
  spk.run++;
  clearTimeout(spk.retry); clearInterval(spk.tick);
  if (spk.stopTimer) spk.stopTimer();
  if (spk.peer) spk.peer.destroy();
  spk.peer = spk.conn = spk.last = null; spk.live = spk.blocked = false;
  out.srcObject = silence;
  $("delay").textContent = "–"; $("unblock").hidden = true;
}

function onMessage(m) {
  spk.seen = Date.now();
  if (m.t === "hello") { spk.n = m.n; spk.buffer = m.buffer; spk.micMuted = m.muted; applyBuffer(); paintSpk(); }
  else if (m.t === "offer") answerAudio(m.sdp).catch(e => log("audio setup failed: " + e.message));
  else if (m.t === "buffer") { spk.buffer = m.ms; applyBuffer(); }
  else if (m.t === "mute") { spk.micMuted = m.on; paintSpk(); }
  else if (m.t === "bye") { leave(); $("homeMsg").textContent = "The room was closed."; }
}
async function answerAudio(sdp) {
  const conn = spk.conn, pc = conn.peerConnection;
  await pc.setRemoteDescription({ type: "offer", sdp });
  await pc.setLocalDescription(await pc.createAnswer());
  conn.send({ t: "answer", sdp: localSdp(pc.localDescription.sdp) });
}
function paintSpk() {
  if (!spk.live) return;
  status("spkStatus", `Speaker ${spk.n}: ` + (spk.micMuted ? "mic is muted" : out.muted ? "muted" : "playing"));
}

async function play(stream) {
  spk.live = true;
  out.srcObject = stream;
  applyBuffer(); paintSpk();
  try { await out.play(); setBlocked(false); log("playing"); }
  catch (e) { log("play: " + e.name); if (e.name === "NotAllowedError") setBlocked(true); }
}
function setBlocked(on) { spk.blocked = on; $("unblock").hidden = !on; }
$("unblock").onclick = () => out.play().then(() => setBlocked(false), e => log("play: " + e.name));

function receiver() {
  const pc = spk.conn && spk.conn.peerConnection;
  return pc && pc.getReceivers().find(r => r.track && r.track.kind === "audio");
}
function applyBuffer() {
  const r = receiver();
  if (!r) return;
  if ("jitterBufferTarget" in r) r.jitterBufferTarget = spk.buffer;
  else if ("playoutDelayHint" in r) r.playoutDelayHint = spk.buffer / 1000;
}

async function report() {
  const run = spk.run, pc = spk.conn.peerConnection;
  if (!pc) return;
  let inbound, pair;
  const stats = await pc.getStats();
  stats.forEach(s => {
    if (s.type === "inbound-rtp" && s.kind === "audio") inbound = s;
    if (s.type === "candidate-pair" && s.nominated && s.state === "succeeded") pair = s;
  });
  if (run !== spk.run || !spk.conn || !spk.conn.open) return;
  let ms = null;
  if (inbound && spk.last) {
    const n = inbound.jitterBufferEmittedCount - spk.last.n;
    if (n > 0) ms = Math.round((inbound.jitterBufferDelay - spk.last.d) / n * 1000 + (pair && pair.currentRoundTripTime || 0) * 500);
  }
  if (inbound) spk.last = { n: inbound.jitterBufferEmittedCount, d: inbound.jitterBufferDelay };
  $("delay").textContent = ms == null ? "–" : ms + " ms";
  spk.conn.send({ t: "stats", ms, state: spk.blocked ? "blocked" : "" });
}

function leave() { closeLink(); setActive(false); show("home"); }
$("leave").onclick = () => { $("homeMsg").textContent = ""; leave(); };
$("vol").oninput = () => { out.volume = $("vol").value / 100; };
$("spkMute").onclick = () => {
  out.muted = !out.muted;
  $("spkMute").textContent = out.muted ? "Unmute this speaker" : "Mute this speaker";
  $("spkMute").classList.toggle("primary", out.muted);
  paintSpk();
};

// ---- start ----
$("goMic").onclick = startMic;
$("roomName").value = store("rv-name") || "";
startFinding();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
