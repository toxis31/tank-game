"use strict";

// Liaison directe (WebRTC) entre deux navigateurs du même réseau local, sans installer de serveur.
// Un service public, celui de PeerJS, ne sert qu'à se trouver : il transmet de quoi se connecter,
// puis la partie va directement d'un appareil à l'autre.
// Vu du jeu, DirectLink se comporte comme la WebSocket de reseau.py et reçoit les mêmes messages.
const CODE_LETTERS = "CDFGHJKMNPQRTVWXY34679"; // sans 0/O, 1/I/L, 2/Z, 5/S, 8/B, U, ni voyelles qui formeraient des mots
const CODE_SIZE = 5;
const STILL_HERE = "."; // messages internes, jamais transmis au jeu (les siens commencent par « { »)
const GOOD_BYE = "!";

const LINK_ENDS = {
  browser: "Ce navigateur ne permet pas de relier directement deux appareils.",
  offline: "Le service qui met les joueurs en relation est injoignable. Vérifiez la connexion à Internet.",
  code: `Ce code n'est pas valable\u00a0: il compte ${CODE_SIZE} lettres ou chiffres.`,
  unknown: "Aucune partie ne correspond à ce code. Vérifiez-le, et gardez le jeu affiché sur l'appareil qui héberge.",
  silent: "L'appareil qui héberge ne répond pas. Vérifiez que le jeu y est toujours affiché.",
  apart: "Les deux appareils n'arrivent pas à se joindre. Sont-ils sur le même Wi-Fi\u00a0? Un Wi-Fi public ou «\u00a0invité\u00a0» les isole souvent l'un de l'autre.",
  cancelled: "L'autre joueur a annulé la partie.",
  full: "Deux joueurs sont déjà dans cette partie.",
  gone: "L'autre joueur est parti.",
  left: "La page a été quittée.",
};

function randomLetters(count, letters) {
  return [...crypto.getRandomValues(new Uint32Array(count))].map(n => letters[n % letters.length]).join("");
}

// Le service ne transmet que les offres, les réponses et les adresses, et coupe tout le reste.
// Un refus est donc une description vide, dont le titre (s=) dit pourquoi.
const refusal = why => `v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=${why}\r\nt=0 0\r\n`;
const refused = payload => {
  const sdp = payload && payload.sdp && payload.sdp.sdp;
  return typeof sdp === "string" && sdp.length < 200 && ["complet", "annule"].find(why => sdp === refusal(why));
};

// ---------- Rendez-vous ----------
// Connexion au service PeerJS, reprise toute seule quand elle se coupe.
// Protocole : https://github.com/peers/peerjs-server (dossiers webSocketServer et messageHandler)
class Meeting {
  constructor(id, { ready, taken, lost, message }) {
    Object.assign(this, { id, ready, taken, lost, message });
    this.token = randomLetters(16, "abcdefghijklmnopqrstuvwxyz0123456789"); // prouve au service que c'est encore nous
    this.known = false;   // le service nous a-t-il déjà acceptés ?
    this.relaxed = false; // partie commencée : le service n'est plus indispensable
    this.failures = 0;
    this.connect();
  }

  connect() {
    this.close();
    const query = new URLSearchParams({ key: "peerjs", id: this.id, token: this.token, version: "1.5.5" });
    const socket = this.socket = new WebSocket(`${DirectLink.broker}?${query}`);
    this.timer = setTimeout(() => this.retry(), 8000);
    socket.onopen = () => {
      this.send({ type: "HEARTBEAT" });
      if (this.known) this.settle(); // au retour, le service ne redit pas toujours OPEN
    };
    socket.onmessage = e => this.read(e.data);
    socket.onclose = () => this.retry();
  }

  // Sans signe de vie régulier, le service oublie notre code.
  settle() {
    clearTimeout(this.timer);
    clearInterval(this.beat);
    this.beat = setInterval(() => { this.failures = 0; this.send({ type: "HEARTBEAT" }); }, 5000);
  }

  retry() {
    this.close();
    this.failures++;
    const enough = this.failures >= (this.known ? 15 : 3);
    if (enough && !this.relaxed && !document.hidden) return this.lost();
    this.timer = setTimeout(() => this.connect(), this.relaxed ? 15000 : 2000);
  }

  // Tout ce qui arrive ici peut venir de n'importe qui.
  read(text) {
    if (typeof text !== "string" || text.length > 50000) return;
    let m;
    try { m = JSON.parse(text); } catch { return; }
    if (!m || typeof m !== "object") return;
    if (m.type === "OPEN") {
      const first = !this.known;
      this.known = true;
      this.settle();
      if (first) this.ready();
    } else if (m.type === "ID-TAKEN") this.taken();
    else if (m.type === "ERROR" || m.type === "INVALID-KEY") this.retry();
    else if (typeof m.src === "string") this.message(m.type, m.src, m.payload);
  }

  send(message) { if (this.socket && this.socket.readyState === 1) this.socket.send(JSON.stringify(message)); }

  close() {
    clearTimeout(this.timer);
    clearInterval(this.beat);
    if (!this.socket) return;
    this.socket.onopen = this.socket.onmessage = this.socket.onclose = null;
    this.socket.close();
    this.socket = null;
  }
}

// ---------- Liaison ----------
class DirectLink {
  constructor(code) {
    this.guest = code !== undefined && code !== null && code !== "";
    this.code = this.guest ? String(code).replace(/\s/g, "").toUpperCase() : null;
    this.oncode = this.onmessage = this.onclose = null;
    this.readyState = 0; // comme une WebSocket : 0 en attente, 1 reliés, 3 terminé
    this.meeting = this.peer = this.pc = this.channel = this.remote = null;
    this.leave = () => this.finish("left");
    this.wake = () => this.awake();
    this.starting = setTimeout(() => this.start(), 0); // laisse le temps de brancher onmessage et les autres
  }

  get bufferedAmount() { return this.channel ? this.channel.bufferedAmount : 0; }

  send(text) {
    if (this.readyState !== 1) return;
    try { this.channel.send(text); } catch { this.lose(); } // canal fermé ou saturé
  }

  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    clearTimeout(this.starting);
    clearInterval(this.pulse);
    removeEventListener("pagehide", this.leave);
    document.removeEventListener("visibilitychange", this.wake);
    if (this.peer && !this.channelOpen()) this.refuse("annule");
    this.dropPeer();
    if (this.meeting) this.meeting.close();
  }

  // Fin décidée ici, et non par le jeu : on lui dit pourquoi.
  finish(why) {
    if (this.readyState === 3) return;
    this.close();
    if (this.onclose) this.onclose({ reason: LINK_ENDS[why] });
  }

  // L'autre joueur est parti ou ne répond plus.
  lose() {
    this.emit({ type: "depart" });
    this.finish("gone");
  }

  emit(message) { if (this.readyState !== 3 && this.onmessage) this.onmessage({ data: JSON.stringify(message) }); }

  start() {
    if (typeof RTCPeerConnection === "undefined") return this.finish("browser");
    addEventListener("pagehide", this.leave);
    document.addEventListener("visibilitychange", this.wake);
    if (!this.guest) return this.reserve();
    if (this.code.length !== CODE_SIZE || [...this.code].some(c => !CODE_LETTERS.includes(c))) return this.finish("code");
    this.meet("invite-" + randomLetters(16, CODE_LETTERS), () => this.call());
  }

  // Hôte : prendre un code au hasard, un autre s'il sert déjà.
  reserve() {
    const code = randomLetters(CODE_SIZE, CODE_LETTERS);
    this.meet(code, () => {
      const first = !this.code;
      this.code = code;
      if (this.oncode) this.oncode(code);
      if (first) this.emit({ type: "bienvenue", place: 0 });
    });
  }

  meet(name, ready) {
    if (this.meeting) this.meeting.close();
    this.meeting = new Meeting(DirectLink.prefix + name, {
      ready,
      taken: () => {
        if (this.readyState === 1) this.meeting.close(); // la partie continue sans le service
        else if (this.guest) this.finish("offline");
        else this.reserve();
      },
      lost: () => this.finish("offline"),
      message: (type, from, payload) => this.guest ? this.hearHost(type, from, payload) : this.hearGuest(type, from, payload),
    });
  }

  // Un téléphone coupe la connexion des pages cachées, parfois sans le leur dire.
  awake() {
    if (document.hidden) this.hiddenAt = Date.now();
    else if (this.readyState === 0 && this.meeting && Date.now() - this.hiddenAt > 3000) {
      this.meeting.failures = 0;
      this.meeting.connect();
    }
  }

  // Les champs sont ceux de PeerJS : le service rejette un message où il en manque un.
  tell(type, content, to = this.peer, link = this.link) {
    this.meeting.send({ type, dst: to, payload: { type: "data", connectionId: link, ...content } });
  }

  tellSdp(type, sdp, to, link) {
    const more = type === "OFFER" ? { label: "duel", reliable: true, serialization: "raw" } : {};
    this.tell(type, { sdp: { type: type.toLowerCase(), sdp }, ...more }, to, link);
  }

  refuse(why, to, link) { this.tellSdp(this.guest ? "OFFER" : "ANSWER", refusal(why), to, link); }

  // ---------- Mise en relation ----------
  // Aucun serveur STUN ni TURN, exprès : seules des adresses du réseau local sont proposées.
  openPeer(id, link) {
    this.peer = id;
    this.link = link; // numéro de cette mise en relation
    this.told = false; // notre description est-elle partie ?
    this.extras = 0;
    const pc = this.pc = new RTCPeerConnection({ iceServers: [] });
    pc.onicecandidate = ({ candidate: c }) => {
      if (this.told && c && c.candidate) this.tell("CANDIDATE", { candidate: { candidate: c.candidate, sdpMid: c.sdpMid, sdpMLineIndex: c.sdpMLineIndex } });
    };
    pc.onconnectionstatechange = () => { if (pc.connectionState === "failed" && this.channelOpen()) this.lose(); };
    pc.ondatachannel = e => { if (!this.guest && !this.channel) this.listen(e.channel); };
    this.wait("silent");
    return pc;
  }

  wait(why) {
    clearTimeout(this.patience);
    this.patience = setTimeout(() => this.guest ? this.finish(why) : this.dropPeer(), 15000); // l'hôte, lui, attend quelqu'un d'autre
  }

  // Une seule description avec toutes les adresses ; celles qui tardent plus d'une seconde suivront à part.
  async describe(type) {
    const { pc } = this;
    await pc.setLocalDescription(type === "OFFER" ? await pc.createOffer() : await pc.createAnswer());
    await new Promise(done => {
      if (pc.iceGatheringState === "complete") return done();
      pc.onicegatheringstatechange = () => { if (pc.iceGatheringState === "complete") done(); };
      setTimeout(done, 1000);
    });
    if (this.pc !== pc) return;
    this.told = true;
    this.tellSdp(type, pc.localDescription.sdp);
  }

  // Description reçue : vrai si elle a un sens.
  accept(type, payload) {
    const sdp = payload && payload.sdp && payload.sdp.sdp;
    if (typeof sdp !== "string" || sdp.length > 20000) return false;
    this.remote = this.pc.setRemoteDescription({ type, sdp });
    return true;
  }

  addAddress(payload) {
    const c = payload && payload.candidate;
    if (!this.remote || !c || typeof c.candidate !== "string" || c.candidate.length > 500 || ++this.extras > 40) return;
    const { pc } = this;
    this.remote.then(() => pc.addIceCandidate({ candidate: c.candidate, sdpMid: c.sdpMid, sdpMLineIndex: c.sdpMLineIndex })).catch(() => {});
  }

  // ---------- Invité ----------
  call() {
    const pc = this.openPeer(DirectLink.prefix + this.code, "dc_" + randomLetters(10, CODE_LETTERS));
    this.listen(pc.createDataChannel("duel")); // fiable et dans l'ordre, par défaut
    this.describe("OFFER").catch(() => this.finish("browser"));
  }

  hearHost(type, from, payload) {
    if (from !== this.peer || this.channelOpen()) return;
    const why = refused(payload);
    if (why || type === "LEAVE" || (type === "EXPIRE" && !this.remote)) {
      this.peer = null; // plus personne à prévenir
      if (why === "complet") this.emit({ type: "complet" });
      this.finish(why === "complet" ? "full" : type === "EXPIRE" ? "unknown" : "cancelled");
    } else if (type === "CANDIDATE") this.addAddress(payload);
    else if (type === "ANSWER" && !this.remote) {
      if (!this.accept("answer", payload)) return;
      this.wait("apart");
      this.remote.catch(() => { if (this.readyState === 0) this.finish("apart"); });
    }
  }

  // ---------- Hôte ----------
  hearGuest(type, from, payload) {
    if (from !== this.peer) {
      const link = payload && payload.connectionId;
      if (type !== "OFFER" || refused(payload) || typeof link !== "string" || link.length > 100) return;
      if (this.peer) return this.refuse("complet", from, link);
      const pc = this.openPeer(from, link);
      const giveUp = () => { if (this.pc === pc) { this.refuse("annule"); this.dropPeer(); } };
      if (!this.accept("offer", payload)) return giveUp();
      this.remote.then(() => { if (this.pc === pc) return this.describe("ANSWER"); }).catch(giveUp);
    } else if (this.channelOpen()) return; // en jeu, le service n'a plus rien à dire
    else if (type === "CANDIDATE") this.addAddress(payload);
    else if (type === "LEAVE" || refused(payload)) this.dropPeer();
  }

  // ---------- Canal direct ----------
  channelOpen() { return !!this.channel && this.channel.readyState === "open"; }

  listen(channel) {
    this.channel = channel;
    channel.onopen = () => this.open();
    channel.onclose = () => { if (this.readyState === 1) this.lose(); };
    channel.onmessage = ({ data }) => {
      this.open();
      this.heard = performance.now();
      if (data === GOOD_BYE) this.lose();
      else if (typeof data === "string" && data[0] === "{" && this.readyState === 1 && this.onmessage) this.onmessage({ data });
    };
    if (channel.readyState === "open") this.open();
  }

  open() {
    if (this.readyState !== 0) return;
    this.readyState = 1;
    clearTimeout(this.patience);
    this.pc.onicecandidate = null;
    if (this.guest) this.meeting.close();
    else this.meeting.relaxed = true; // garde le code, pour répondre « complet » à un troisième joueur
    this.heard = this.ticked = performance.now();
    this.pulse = setInterval(() => this.check(), 1000);
    if (this.guest) this.emit({ type: "bienvenue", place: 1 });
    this.emit({ type: "pret" });
  }

  check() {
    const now = performance.now();
    if (now - this.ticked > 3000) this.heard = now; // c'est notre page qui dormait : laisser sa chance à l'autre
    this.ticked = now;
    if (now - this.heard > 7000) return this.lose();
    this.send(STILL_HERE);
  }

  // Quitte l'autre appareil, en laissant partir les derniers messages.
  dropPeer() {
    clearTimeout(this.patience);
    const { pc, channel } = this;
    this.peer = this.pc = this.channel = this.remote = null;
    if (channel) {
      channel.onopen = channel.onclose = channel.onmessage = null;
      if (channel.readyState === "open") try { channel.send(GOOD_BYE); } catch { /* déjà coupé */ }
      channel.close();
    }
    if (!pc) return;
    pc.onicecandidate = pc.onconnectionstatechange = pc.ondatachannel = pc.onicegatheringstatechange = null;
    setTimeout(() => pc.close(), channel ? 500 : 0);
  }
}
DirectLink.broker = "wss://0.peerjs.com/peerjs";
DirectLink.prefix = "duel-de-tanks-";
