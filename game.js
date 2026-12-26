"use strict";
/* LOKET – ostrá hra v1.0 (hotseat 2–4 hráči, statický hosting, bez backendu) */

const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DICE_FACES = ["⚀", "⚁", "⚂", "⚃", "⚄", "⚅"];
/* Barvy figurek: záměrně odlišné od barev tras, aby se na desce nepletly. */
const PAWN_COLORS = [
  { id: "bila", label: "Bílá", hex: "#ffffff" },
  { id: "cerna", label: "Černá", hex: "#111111" },
  { id: "zlata", label: "Zlatá", hex: "#ffd700" },
  { id: "ruzova", label: "Růžová", hex: "#ff00a8" },
  { id: "stribrna", label: "Stříbrná", hex: "#c7ced6" },
  { id: "tyrkysova", label: "Tyrkysová", hex: "#00e5ff" },
  { id: "fialova", label: "Světle fialová", hex: "#c39bd3" },
  { id: "hneda", label: "Světle hnědá", hex: "#d2a679" }
];
const PLAYER_COLORS = PAWN_COLORS.slice(0, 4).map((c) => c.hex); // výchozí podle pořadí připojení
function pawnColorHex(value) {
  const c = PAWN_COLORS.find((x) => x.hex === String(value || "").toLowerCase());
  return c ? c.hex : null;
}
function isDarkColor(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(hex || "");
  if (!m) return false;
  const n = parseInt(m[1], 16);
  const lum = 0.2126 * (n >> 16) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255);
  return lum < 110;
}
/* Moje zvolená barva (výchozí bílá); myColorChosen = hráč si ji sám vybral. */
let myColor = PLAYER_COLORS[0];
let myColorChosen = false;
const TRAP_TYPES = new Set(["trap_skip", "trap_back", "trap_start", "wait_repeat", "half_next", "dice_skip"]);

let board = null;
let tilesById = new Map();
let outgoing = new Map();
let incoming = new Map();
let game = null;

/* ---------- online režim přes odkaz (PeerJS, hostitel je autorita) ---------- */
const online = {
  role: null,          // null | "host" | "guest"
  peer: null,
  code: null,
  myIndex: 0,
  conns: new Map(),    // host: peerId -> {conn, index, name}
  hostConn: null,      // guest: spojení na hostitele
  lobbyNames: [],
  lobbyPlayers: [],   // guest: [{name, color}] od správce
  hostColor: null,    // host: barva správce
  started: false,
  inRematchLobby: false, // po dohrání: stejná místnost čeká na další partii
  dismissedWinnerDialog: null, // guest: lokálně zavřený dialog vítězství
  disconnected: new Set(),
  currentDialog: null, // host: {data, resolve, values, ownerIndex}
  panelDialog: null    // host: informační panel bez tlačítek (pravidlo startu)
};
function isOnline() { return online.role !== null; }
/* Pozvaný hráč (host) tlačítko Nová hra nikdy nevidí – ani v lobby, ani ve hře,
   ani po ukončení správcem, kdy se vrací na úvodní obrazovku s pozvánkou.
   Správce a testovací režim ho vidí dál. */
function updateRestartButtonVisibility() {
  const btn = $("btnRestart");
  if (!btn) return;
  const invitedGuest = !testMode && (online.role === "guest" || !!online.inviteCode);
  btn.classList.toggle("hidden", invitedGuest);
}

/* ---------- skrytý testovací režim (Ctrl+T / Cmd+T, záložně i se Shiftem) ---------- */
let testMode = false;
let testTileRunning = false;
let gameAborted = false; // po ukončení testu umlčí doběhávající async tah
function startTestMode() {
  if (isOnline() || !board) return; // online místnost nikdy nerušit
  const name = (($("onlineName") && $("onlineName").value) || "").trim() || "Hráč 1";
  testMode = true;
  updateRestartButtonVisibility();
  $("testBadge").classList.remove("hidden");
  startGameWithNames([name], [myColor]);
  populateTestTileSelect();
  updateTestTilePanelVisibility();
  setTestTileStatus("Vyber políčko a spusť jeho pravidlo.");
}
function stopTestMode() {
  testMode = false;
  testTileRunning = false;
  updateTestTilePanelVisibility();
  updateRestartButtonVisibility();
  gameAborted = true;
  $("testBadge").classList.add("hidden");
  if (online.currentDialog) online.currentDialog.finish(null);
  online.panelDialog = null;
  $("eventModal").classList.add("hidden");
  $("pawns").innerHTML = "";
  $("btnDice").disabled = true;
  hideAlkoMeter();
  setTurnLabel("Připravuje se hra…", null);
  $("statusText").textContent = "Vytvoř online hru, nebo se připoj přes odkaz.";
  showSetup();
}
/* Testování jednotlivých políček: panel je jen v testovacím režimu.
   Figurka se postaví na zvolené políčko a zavolá se stejné resolveLanding()
   jako při běžném vstupu ve hře – pravidlo, křižovatka i cíl se tedy
   vyhodnotí úplně stejně, včetně sekvencí pravidel (kurzor se posouvá). */
function populateTestTileSelect() {
  const select = $("testTileSelect");
  if (!select || !board || select.options.length === board.tiles.length) return;
  const currentValue = select.value;
  select.innerHTML = "";
  [...board.tiles].sort((a, b) => a.id - b.id).forEach((tile) => {
    const option = document.createElement("option");
    option.value = String(tile.id);
    const marks = `${tile.junctionRule ? " ⑂" : ""}${tile.events && tile.events.length ? " ★" : ""}`;
    option.textContent = `#${tile.id} – ${tile.name || "bez názvu"}${marks}`;
    select.appendChild(option);
  });
  if (currentValue && tileById(Number(currentValue))) select.value = currentValue;
}
function setTestTileStatus(text) {
  const el = $("testTileStatus");
  if (el) el.textContent = text || "";
}
function testTileStateSummary() {
  if (!game || !game.players.length) return "";
  const player = game.players[0];
  const tile = tileById(player.tileId);
  const bits = [`figurka na #${player.tileId}${tile && tile.name ? " " + tile.name : ""}`];
  if (player.skipTurns > 0) bits.push(`stojí ${player.skipTurns} kolo(a)`);
  if (player.shield) bits.push("má štít 🛡");
  if (player.doubleNext) bits.push("příští hod ×2");
  if (player.halfNext) bits.push("příští hod ÷2");
  if (player.chosenBranch) bits.push(`zvolený směr na #${player.chosenBranch.targetTileId}`);
  bits.push(`alko metr 🍺 ${Number(player.beers) || 0} ${dilWord(Number(player.beers) || 0)}`);
  return bits.join(" • ") + ".";
}
function updateTestTilePanelVisibility() {
  const panel = $("testTilePanel");
  if (!panel) return;
  const visible = testMode && !isOnline() && !!game;
  panel.classList.toggle("hidden", !visible);
  const busy = testTileRunning || !!(game && game.busy && !game.winner);
  for (const id of ["testTileSelect", "btnTestTile", "btnResetTestState"]) {
    const el = $(id);
    if (el) el.disabled = !visible || busy;
  }
}
function resetTestTileState() {
  if (!testMode || isOnline() || !game || testTileRunning) return;
  if (game.busy && !game.winner) return;
  if (online.currentDialog) online.currentDialog.finish(null);
  online.panelDialog = null;
  $("eventModal").classList.add("hidden");
  const player = game.players[0];
  game.winner = null;
  game.lastCall = null;
  game.busy = false;
  game.turnIndex = 0;
  game.tileEventCursor = {};
  player.skipTurns = 0;
  player.shield = false;
  player.doubleNext = false;
  player.halfNext = false;
  player.beers = 0;
  player.repeatTileId = null;
  player.chosenBranch = null;
  player.reverseRoute = null;
  player.startTargetId = null;
  player.needsStartRoll = player.tileId === startId();
  refresh();
  beginTurn();
  setTestTileStatus(`Stav resetován (stání, štít, alko metr i pořadí pravidel). ${testTileStateSummary()}`);
  updateTestTilePanelVisibility();
}
async function runTestTile() {
  if (!testMode || isOnline() || !game || testTileRunning) return;
  if (game.busy && !game.winner) return;
  const tile = tileById(Number(($("testTileSelect") || {}).value));
  if (!tile) return;
  if (online.currentDialog) online.currentDialog.finish(null);
  online.panelDialog = null;
  $("eventModal").classList.add("hidden");
  const testedGame = game;
  const player = game.players[0];
  testTileRunning = true;
  game.winner = null;
  game.lastCall = null;
  game.busy = true;
  game.turnIndex = 0;
  player.tileId = tile.id;
  player.trail = [tile.id];
  player.needsStartRoll = tile.type === "start";
  player.startTargetId = null;
  player.chosenBranch = null;
  player.reverseRoute = null;
  player.repeatTileId = null;
  $("btnDice").disabled = true;
  updateTestTilePanelVisibility();
  refresh();
  setTurnLabel(`🧪 Test: #${tile.id}${tile.name ? " " + tile.name : ""}`, player.color);
  setStatus(`Figurka vstupuje na políčko #${tile.id}${tile.name ? " " + tile.name : ""}…`);
  setTestTileStatus(`Testuje se #${tile.id}${tile.name ? " " + tile.name : ""}…`);
  pawnStepSound();
  await sleep(350);
  let result = null;
  try {
    if (testMode && game === testedGame && !gameAborted) {
      result = await resolveLanding(player);
      const nothingHappens = tile.type === "normal" && !tile.junctionRule &&
        !(tile.events && tile.events.length) && player.tileId === tile.id;
      if (nothingHappens && testMode && game === testedGame && !gameAborted) {
        await showDialog({
          icon: "🧪", title: `#${tile.id}${tile.name ? " " + tile.name : ""}`, player: player.name,
          message: "Na tomto políčku není žádné pravidlo ani křižovatka – po vstupu se nic neděje."
        });
      }
    }
  } finally {
    testTileRunning = false;
    if (testMode && game === testedGame && !gameAborted) {
      game.busy = false;
      if (game.winner) {
        $("btnDice").disabled = true;
        setTestTileStatus(`Test #${tile.id} hotový – cíl dosažen. ${testTileStateSummary()} Další políčko můžeš testovat rovnou, nebo stav resetovat.`);
      } else {
        beginTurn();
        if (result === "reroll") setStatus(`${player.name} hází ještě jednou!`);
        setTestTileStatus(`Test #${tile.id} hotový. ${testTileStateSummary()} Můžeš vybrat další políčko.`);
      }
    }
    updateTestTilePanelVisibility();
  }
}
function updateTestButtonVisibility() {
  const btn = $("btnTestMode");
  if (btn) btn.classList.toggle("hidden", isOnline());
}
document.addEventListener("keydown", (e) => {
  if (e.repeat) return;
  const isF9 = e.code === "F9" || e.key === "F9";
  const isCtrlAltT = e.ctrlKey && e.altKey && (e.code === "KeyT" || (e.key || "").toLowerCase() === "t");
  const isCtrlShiftT = (e.ctrlKey || e.metaKey) && e.shiftKey && (e.code === "KeyT" || (e.key || "").toLowerCase() === "t");
  if (!isF9 && !isCtrlAltT && !isCtrlShiftT) return;
  if (isOnline()) return; // během online hry zkratku ignorovat
  e.preventDefault();
  if (testMode) stopTestMode(); else startTestMode();
});
/* Tlačítko navázat hned (skript je na konci stránky), nečekat na DOMContentLoaded. */
(function bindTestButton() {
  const btn = $("btnTestMode");
  if (btn) btn.addEventListener("click", () => { if (!isOnline() && !testMode) startTestMode(); });
  const btnTestTile = $("btnTestTile");
  if (btnTestTile) btnTestTile.addEventListener("click", () => { void runTestTile(); });
  const btnResetTestState = $("btnResetTestState");
  if (btnResetTestState) btnResetTestState.addEventListener("click", resetTestTileState);
  updateTestButtonVisibility();
  updateTestTilePanelVisibility();
  setInterval(() => { updateTestButtonVisibility(); updateTestTilePanelVisibility(); }, 700);
})();
function onlineStatus(text) { const el = $("onlineStatus"); if (el) el.textContent = text; }

function tileById(id) { return tilesById.get(id) || null; }
function routeInfo(key) {
  return (board.routes && board.routes[key]) || { label: key || "Trasa", color: "#607d8b", secondary: null };
}
function startId() { return board.rules.startTileId || 1; }
function finishId() { return board.rules.finishTileId || 90; }
function rollValue() { return 1 + Math.floor(Math.random() * 6); }

/* ---------- načtení a vykreslení desky ---------- */

async function loadBoard() {
  try {
    const res = await fetch("data/board-data.json");
    if (!res.ok) throw new Error("fetch");
    board = await res.json();
  } catch (e) {
    if (!window.BOARD_DATA) throw new Error("Nepodařilo se načíst data desky.");
    board = window.BOARD_DATA;
  }
  tilesById = new Map(board.tiles.map((t) => [t.id, t]));
  outgoing = new Map(); incoming = new Map();
  for (const t of board.tiles) { outgoing.set(t.id, []); incoming.set(t.id, []); }
  for (const e of board.edges) {
    if (outgoing.has(e.from)) outgoing.get(e.from).push(e.to);
    if (incoming.has(e.to)) incoming.get(e.to).push(e.from);
    if (e.bidirectional) {
      if (outgoing.has(e.to)) outgoing.get(e.to).push(e.from);
      if (incoming.has(e.from)) incoming.get(e.from).push(e.to);
    }
  }
  renderBoard();
  renderLegend();
  populateTestTileSelect();
  showSetup();
}

function svgEl(name, attrs) {
  const el = document.createElementNS("http://www.w3.org/2000/svg", name);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

function renderBoard() {
  const svg = $("boardSvg");
  svg.innerHTML = "";
  for (const e of board.edges) {
    const a = tileById(e.from), b = tileById(e.to);
    if (!a || !b) continue;
    svg.appendChild(svgEl("line", {
      x1: a.x, y1: a.y, x2: b.x, y2: b.y,
      stroke: routeInfo(b.route).color, "stroke-width": 5,
      "stroke-linecap": "round", opacity: 0.75
    }));
    const mx = a.x + (b.x - a.x) * 0.62, my = a.y + (b.y - a.y) * 0.62;
    const ang = Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI;
    svg.appendChild(svgEl("path", {
      d: "M -6 -5 L 7 0 L -6 5 Z",
      transform: `translate(${mx} ${my}) rotate(${ang})`,
      fill: "#fff8e7", stroke: "rgba(0,0,0,.55)", "stroke-width": 1
    }));
  }
  for (const t of board.tiles) {
    const g = svgEl("g", {});
    if (t.type === "junction" && t.junctionRule) {
      g.appendChild(svgEl("circle", { cx: t.x, cy: t.y, r: 15, fill: "none", stroke: "#fff8e7", "stroke-width": 3.5 }));
    }
    const isSpecial = t.type === "start" || t.type === "finish";
    const radius = isSpecial ? 17.5 : 11.5;
    g.appendChild(svgEl("circle", {
      cx: t.x, cy: t.y, r: radius, fill: routeInfo(t.route).color,
      stroke: "#fff8e7", "stroke-width": isSpecial ? 3 : 2
    }));
    if (isSpecial) {
      const label = svgEl("text", {
        x: t.x, y: t.y + 3, "text-anchor": "middle",
        "font-size": t.type === "start" ? 8.5 : 10, "font-weight": "bold",
        fill: "#fff8e7", stroke: "rgba(0,0,0,.45)", "stroke-width": 0.4,
        "paint-order": "stroke"
      });
      label.textContent = t.type === "start" ? "START" : "CÍL";
      g.appendChild(label);
    }
    if (t.secondaryRoute) {
      g.appendChild(svgEl("path", {
        d: `M ${t.x} ${t.y - 11.5} A 11.5 11.5 0 0 0 ${t.x} ${t.y + 11.5} Z`,
        fill: routeInfo(t.secondaryRoute).color, opacity: 0.9
      }));
    }
    if (Array.isArray(t.events) && t.events.length) {
      const star = svgEl("text", {
        x: t.x + 11, y: t.y - 7, "text-anchor": "middle", "font-size": 11,
        fill: "#ffd54f", stroke: "rgba(0,0,0,.6)", "stroke-width": 0.5
      });
      star.textContent = "★";
      g.appendChild(star);
    }
    const title = svgEl("title", {});
    title.textContent = t.name || "";
    g.appendChild(title);
    svg.appendChild(g);
  }
}

function renderLegend() {
  const order = ["green", "red", "orange", "blue", "yellow", "teal", "pink", "purple", "brown", "gray", "black"];
}

function renderPawns() {
  const wrap = $("pawns");
  wrap.innerHTML = "";
  if (!game) return;
  const byTile = new Map();
  game.players.forEach((p, i) => {
    if (!byTile.has(p.tileId)) byTile.set(p.tileId, []);
    byTile.get(p.tileId).push(i);
  });
  game.players.forEach((p, i) => {
    const t = tileById(p.tileId);
    if (!t) return;
    const group = byTile.get(p.tileId);
    const idx = group.indexOf(i);
    const offset = (idx - (group.length - 1) / 2) * ((t.type === "start" || t.type === "finish") ? 20 : 17);
    const el = document.createElement("div");
    el.className = "pawn" + (game.turnIndex === i && !game.winner ? " active" : "");
    el.style.background = p.color;
    el.style.color = isDarkColor(p.color) ? "#ffffff" : "#111111";
    const num = document.createElement("span");
    num.className = "pawn-num";
    num.textContent = String(i + 1);
    el.appendChild(num);
    el.style.left = `calc(${(t.x / 1024) * 100}% + ${offset}px)`;
    el.style.top = `${(t.y / 768) * 100}%`;
    el.title = p.name;
    wrap.appendChild(el);
  });
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function renderPlayers() {}
function safeHexColor(value) {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value : "#8a6238";
}
function log() {}

let currentTurnColor = null;
function setTurnLabel(text, color) {
  currentTurnColor = color ? safeHexColor(color) : null;
  const el = $("turnLabel");
  el.textContent = "";
  el.style.color = "";
  el.appendChild(document.createTextNode(text));
  if (currentTurnColor) {
    // barevný puntík hráče až za jménem, na konci řádku
    const dot = document.createElement("span");
    dot.className = "turn-dot";
    dot.style.background = currentTurnColor;
    dot.setAttribute("aria-hidden", "true");
    el.appendChild(dot);
  }
}
function setStatus(text) { if (gameAborted) return; $("statusText").textContent = text; broadcastState(); }
/* Alko metr – jen pro zábavu, bez vlivu na hru. Pivo/lahvoň = 1 díl,
   panák = 2 díly. V datech i online snapshotu se díly dál nesou v poli
   beers / beersFromRoll (players[].beers), takže se synchronizují všem. */
function dilWord(n) { return n === 1 ? "díl" : n >= 2 && n <= 4 ? "díly" : "dílů"; }
function alkoLabel(p) {
  const n = Math.max(0, Number(p && p.beers) || 0);
  return `🍺 ${n} ${dilWord(n)}`;
}
/* Vodorovné proužky v sidebaru pod hlavním panelem: pro každého hráče jméno,
   gauge v barvě figurky s dělením jako na teploměru a počet dílů.
   Stupnice je nejméně 10 dílů a roste po pěti, aby proužky šly porovnat. */
function updateAlkoMeter() {
  const meter = $("alkoMeter");
  const rows = $("alkoMeterRows");
  if (!meter || !rows) return;
  const players = game && Array.isArray(game.players) ? game.players : [];
  if (!players.length) { rows.innerHTML = ""; meter.classList.add("hidden"); return; }
  const counts = players.map((p) => Math.max(0, Number(p && p.beers) || 0));
  const scale = Math.max(10, Math.ceil(Math.max(...counts) / 5) * 5);
  rows.innerHTML = "";
  players.forEach((p, i) => {
    const row = document.createElement("div");
    row.className = "alko-meter-row" + (game.turnIndex === i && !game.winner ? " active" : "");
    row.title = `${p.name}: ${counts[i]} ${dilWord(counts[i])} na alko metru`;
    const dot = document.createElement("span");
    dot.className = "alko-meter-dot";
    dot.style.backgroundColor = safeHexColor(p.color);
    const name = document.createElement("span");
    name.className = "alko-meter-name";
    name.textContent = p.name;
    const track = document.createElement("span");
    track.className = "alko-meter-track";
    track.style.setProperty("--alko-ticks", String(scale));
    const fill = document.createElement("span");
    fill.className = "alko-meter-fill";
    fill.style.width = `${Math.min(100, (counts[i] / scale) * 100)}%`;
    fill.style.backgroundColor = safeHexColor(p.color);
    fill.style.color = safeHexColor(p.color);
    track.appendChild(fill);
    const count = document.createElement("span");
    count.className = "alko-meter-count";
    count.textContent = String(counts[i]);
    row.append(dot, name, count, track);
    rows.appendChild(row);
  });
  meter.setAttribute("aria-label",
    "Alko metr: " + players.map((p, i) => `${p.name} ${counts[i]} ${dilWord(counts[i])}`).join(", "));
  meter.classList.remove("hidden");
}
function hideAlkoMeter() {
  const meter = $("alkoMeter");
  const rows = $("alkoMeterRows");
  if (rows) rows.innerHTML = "";
  if (meter) meter.classList.add("hidden");
}
function updateTurnLabel() {
  if (!game || game.winner) return;
  const p = game.players[game.turnIndex];
  if (!p) return;
  if (game.lastCall) setTurnLabel(`🍺 Poslední objednávka: ${p.name}`, p.color);
  else setTurnLabel(`Na tahu: ${p.name}`, p.color);
  updateAlkoMeter();
}
function addAlkoDily(player, amount) {
  const n = Number(amount) || 0;
  if (!player || n <= 0) return;
  player.beers = (Number(player.beers) || 0) + n;
  updateAlkoMeter();
  broadcastState();
}
function refresh() {
  if (gameAborted) return;
  renderPawns(); renderPlayers();
  updateTurnLabel();
  updateAlkoMeter();
  broadcastState();
}

/* ---------- zvuky (syntetizované, bez souborů) ---------- */
let audioCtx = null;
function audio() {
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === "suspended") audioCtx.resume();
    return audioCtx;
  } catch (e) { return null; }
}
function knock(freq = 180, gainVal = 0.25, dur = 0.09) {
  const ctx = audio(); if (!ctx) return;
  const t = ctx.currentTime;
  const osc = ctx.createOscillator(); const gain = ctx.createGain();
  osc.type = "sine";
  osc.frequency.setValueAtTime(freq, t);
  osc.frequency.exponentialRampToValueAtTime(Math.max(60, freq * 0.55), t + dur);
  gain.gain.setValueAtTime(gainVal, t);
  gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
  osc.connect(gain).connect(ctx.destination);
  osc.start(t); osc.stop(t + dur + 0.02);
  const buf = ctx.createBuffer(1, ctx.sampleRate * 0.03, ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length);
  const src = ctx.createBufferSource(); src.buffer = buf;
  const f = ctx.createBiquadFilter(); f.type = "bandpass"; f.frequency.value = 900;
  const ng = ctx.createGain(); ng.gain.value = gainVal * 0.7;
  src.connect(f).connect(ng).connect(ctx.destination); src.start(t);
}
function pawnStepSound() { if (gameAborted) return; knock(150 + Math.random() * 40, 0.3, 0.1); }
/* Intervaly protáčení kostky: na začátku rychlé, ke konci se zpomalují
   (easing), celkem asi 1,15 s, než finální číslo dosedne. */
const DICE_ROLL_DELAYS = [45, 45, 50, 55, 60, 70, 80, 95, 115, 140, 175, 220];
function diceSound(delays = DICE_ROLL_DELAYS) {
  if (gameAborted) return;
  let at = 0;
  delays.forEach((delay, i) => {
    at += delay;
    const p = i / Math.max(1, delays.length - 1);
    // chrastění řídne a tiší se spolu se zpomalováním kostky
    setTimeout(() => knock(650 - p * 250 + Math.random() * 350, 0.16 - p * 0.06, 0.05), at);
  });
  setTimeout(() => knock(220, 0.3, 0.12), at + 10); // dosednutí finálního čísla
}

/* ---------- dialogová okna (listiny) ---------- */

function tileName(id) {
  const t = tileById(Number(id));
  return t && t.name ? t.name : `#${id}`;
}
function replaceRefs(text) {
  return String(text || "")
    .replace(/políčko č\.\s*(\d+)/g, (m, id) => tileName(id))
    .replace(/pole č\.\s*(\d+)/g, (m, id) => tileName(id))
    .replace(/políčko #(\d+)/g, (m, id) => tileName(id))
    .replace(/políčku #(\d+)/g, (m, id) => tileName(id))
    .replace(/č\.\s*(\d+)/g, (m, id) => tileName(id))
    .replace(/#(\d+)/g, (m, id) => tileName(id));
}
function boldKeyEvents(text) {
  const esc = replaceRefs(text).replace(/&/g, "&amp;").replace(/</g, "&lt;");
  return esc
    .replace(/(\d+\s*kolo\(a\) nehraješ|\d+\s*kola? nehraješ|1 kolo nehraješ|\d+\s*kolo\(a\) nehraje|\d+\s*kola? nehraje|1 kolo nehraje)/g, "<strong>$1</strong>")
    .replace(/(POSOUVÁM TĚ[^.!]*[.!]|PŘESOUVÁM TĚ[^.!]*[.!])/g, "<strong>$1</strong>")
    .replace(/(zpět na START|znovu na START|na START)/g, "<strong>$1</strong>")
    .replace(/(házíš ještě jednou|házet ještě jednou|hoď ještě jednou)/gi, "<strong>$1</strong>")
    .replace(/(\d+\s*polí(?:ček)? (?:dopředu|zpět|vpřed))/g, "<strong>$1</strong>");
}
function renderDialogContent(d, clickable, onAction) {
  $("eventIcon").textContent = d.icon || "📜";
  if (d.sealColor) {
    const seal = $("eventIcon");
    const sealColor = safeHexColor(d.sealColor);
    seal.style.background = `radial-gradient(circle at 35% 30%, ${sealColor}, ${sealColor} 55%, rgba(0,0,0,.45) 130%)`;
    seal.style.color = d.sealDark ? "#ffffff" : "#111111";
  }
  $("eventTitle").textContent = d.title || "";
  const playerEl = $("eventPlayer");
  playerEl.replaceChildren();
  const playerName = document.createElement("span");
  playerName.textContent = d.player || "";
  playerEl.appendChild(playerName);
  if (d.diceFace) {
    const dice = document.createElement("span");
    dice.className = "dice-inline";
    dice.textContent = d.diceFace;
    playerEl.append(" • ", dice);
  }
  $("eventMessage").innerHTML = boldKeyEvents(d.messageText || "");
  const rowsBox = $("eventRows");
  rowsBox.innerHTML = "";
  if (d.rows && d.rows.length) {
    for (const r of d.rows) {
      const div = document.createElement("div"); div.className = "branch-row" + (r.chosen ? " chosen" : "");
      const badge = document.createElement("span"); badge.className = "branch-badge"; badge.textContent = r.condition;
      const dot = document.createElement("span"); dot.className = "branch-dot"; dot.style.backgroundColor = safeHexColor(r.color);
      const lab = document.createElement("span"); lab.className = "branch-label"; lab.textContent = r.label;
      const tgt = document.createElement("span"); tgt.className = "branch-target"; tgt.textContent = r.target || "";
      div.append(badge, dot, lab, tgt); rowsBox.appendChild(div);
    }
  }
  $("eventFooter").textContent = d.footer || "";
  const box = $("eventActions");
  box.innerHTML = "";
  (d.actions || []).forEach((a, i) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn btn-full" + (a.primary ? " btn-primary" : "");
    if (a.color) {
      const dot = document.createElement("span");
      dot.className = "action-dot";
      dot.style.background = safeHexColor(a.color);
      dot.setAttribute("aria-hidden", "true");
      btn.appendChild(dot);
    }
    btn.appendChild(document.createTextNode(a.label));
    btn.disabled = !clickable;
    btn.addEventListener("click", () => onAction(i));
    box.appendChild(btn);
  });
  $("eventModal").classList.remove("hidden");
}
function showDialog({ icon = "📜", title = "", player = "", diceFace = "", message = "", rows = null, footer = "", actions = null, hostOnly = false }) {
  if (gameAborted) return Promise.resolve(null);
  return new Promise((resolve) => {
    const list = actions && actions.length ? actions : [{ label: "Pokračovat", value: null, primary: true }];
    // Dialog vítězství ovládá vždy správce (odveta), i když vyhrál host.
    const ownerIndex = hostOnly ? 0 : (game ? game.turnIndex : 0);
    const data = {
      icon, title: replaceRefs(title), player, diceFace,
      messageText: message,
      rows: rows || null, footer: replaceRefs(footer),
      actions: list.map((a) => ({ label: a.label, primary: !!a.primary, color: a.color ? safeHexColor(a.color) : null })),
      ownerIndex, hostOnly: !!hostOnly,
      sealColor: game && game.players[game.turnIndex] ? game.players[game.turnIndex].color : null,
      sealDark: isDarkColor(game && game.players[game.turnIndex] ? game.players[game.turnIndex].color : null)
    };
    const finish = (value) => {
      online.currentDialog = null;
      $("eventModal").classList.add("hidden");
      broadcastState();
      resolve(value);
    };
    online.currentDialog = { data, values: list.map((a) => a.value), ownerIndex, finish };
    online.panelDialog = null;
    const hostCanClick = online.role !== "host" || ownerIndex === 0 || online.disconnected.has(ownerIndex);
    renderDialogContent(data, hostCanClick, (i) => finish(list[i].value));
    broadcastState();
  });
}

async function animateDice(finalValue) {
  if (gameAborted) return;
  if (online.role === "host") sendToGuests({ type: "diceAnim", value: finalValue });
  diceSound(DICE_ROLL_DELAYS);
  const face = $("diceFace");
  face.classList.remove("landed");
  face.classList.add("rolling");
  let prev = DICE_FACES.indexOf(face.textContent) + 1;
  for (let i = 0; i < DICE_ROLL_DELAYS.length; i++) {
    await sleep(DICE_ROLL_DELAYS[i]);
    if (gameAborted) { face.classList.remove("rolling"); return; }
    // náhodná tvář, nikdy dvakrát stejná po sobě; předposlední není finální
    let value = rollValue();
    while (value === prev || (i === DICE_ROLL_DELAYS.length - 1 && value === finalValue)) value = rollValue();
    prev = value;
    face.textContent = DICE_FACES[value - 1];
  }
  face.classList.remove("rolling");
  face.textContent = DICE_FACES[finalValue - 1];
  // malé zvýraznění dosednutí finálního čísla
  void face.offsetWidth;
  face.classList.add("landed");
  setTimeout(() => face.classList.remove("landed"), 520);
  broadcastState();
}

/* ---------- nastavení hry ---------- */

function showSetup() {
  $("setupModal").classList.remove("hidden");
}
function startGameWithNames(names, colors) {
  gameAborted = false;
  const used = new Set();
  const assigned = names.map((name, i) => {
    let hex = colors ? pawnColorHex(colors[i]) : null;
    if (!hex || used.has(hex)) hex = PLAYER_COLORS[i];
    if (used.has(hex)) hex = PAWN_COLORS.map((c) => c.hex).find((h) => !used.has(h)) || hex;
    used.add(hex);
    return hex;
  });
  game = {
    players: names.map((name, i) => ({
      name,
      color: assigned[i],
      tileId: startId(), trail: [startId()],
      skipTurns: 0, shield: false, doubleNext: false, halfNext: false, beers: 0,
      needsStartRoll: true, startTargetId: null, chosenBranch: null, reverseRoute: null,
      repeatTileId: null
    })),
    turnIndex: 0, winner: null, busy: false, lastCall: null,
    tileEventCursor: {}
  };
  $("setupModal").classList.add("hidden");
  updateTestTilePanelVisibility();
  log("⚔️ Hra začíná! První hod určí trasu každého hráče.");
  refresh();
  beginTurn();
}

function current() { return game.players[game.turnIndex]; }

function beginTurn() {
  if (!game || game.winner || game.lastCall || gameAborted) return;
  const p = current();
  refresh();
  $("btnDice").disabled = online.role === "host" && game.turnIndex !== 0 && !online.disconnected.has(game.turnIndex);
  if (p.skipTurns > 0) setStatus(`${p.name} toto kolo stojí. Klikni na kostku a přeskoč kolo.`);
  else if (p.needsStartRoll) {
    setStatus(`${p.name} losuje startovní trasu.`);
    const rules = board.rules.startRollRules || [];
    $("eventTitle").textContent = "Pravidlo startu";
    $("eventMessage").textContent = "";
    $("eventFooter").textContent = "";
    $("eventActions").innerHTML = "";
    const rowsBox = $("eventRows"); rowsBox.innerHTML = "";
    for (const r of rules) {
      const div = document.createElement("div"); div.className = "branch-row";
      div.innerHTML = `<span class="branch-badge">${r.min}–${r.max}</span><span class="branch-dot" style="background:${routeInfo(r.route).color}"></span><span class="branch-label">${r.label || routeInfo(r.route).label}</span>`;
      rowsBox.appendChild(div);
    }
    $("eventModal").classList.remove("hidden");
    online.panelDialog = {
      icon: "🧭", title: "Pravidlo startu", player: "", messageText: "", footer: "",
      rows: rules.map((r) => ({ condition: `${r.min}–${r.max}`, color: routeInfo(r.route).color, label: r.label || routeInfo(r.route).label, target: "" })),
      actions: [], ownerIndex: game.turnIndex,
      sealColor: p.color, sealDark: isDarkColor(p.color)
    };
    broadcastState();
  }
  else if (p.startTargetId) setStatus(`${p.name} má určený směr. Hoď kostkou pro počet kroků!`);
  else setStatus(`${p.name} je na tahu. Hoď kostkou!`);
}

function endTurn() {
  if (!game || game.winner || game.lastCall) { refresh(); return; }
  game.turnIndex = (game.turnIndex + 1) % game.players.length;
  beginTurn();
}

/* ---------- křižovatky ---------- */

function junctionBranches(jr) {
  if (!jr) return [];
  if (jr.mode === "range_dice" && Array.isArray(jr.branches)) return jr.branches;
  return [
    { min: 1, max: 6, parity: "odd", route: jr.oddRoute, targetTileId: jr.oddTargetTileId, label: jr.oddLabel, message: jr.oddMessage },
    { min: 1, max: 6, parity: "even", route: jr.evenRoute, targetTileId: jr.evenTargetTileId, label: jr.evenLabel, message: jr.evenMessage }
  ];
}
function branchCondition(b) {
  if (b.parity === "odd") return "LICHÉ (1, 3, 5)";
  if (b.parity === "even") return "SUDÉ (2, 4, 6)";
  return b.min === b.max ? `${b.min}` : `${b.min}–${b.max}`;
}
function pickBranch(jr, val) {
  const branches = junctionBranches(jr);
  return branches.find((b) =>
    b.parity === "odd" ? val % 2 === 1 :
    b.parity === "even" ? val % 2 === 0 :
    val >= b.min && val <= b.max) || branches[0];
}

/* Hod na směr v dialogu; vrací zvolenou větev. */
async function rollDirection(player, tile, passingThrough, pendingSteps) {
  const jr = tile.junctionRule;
  const rows = junctionBranches(jr).map((b) => ({
    condition: branchCondition(b),
    color: routeInfo(b.route).color,
    label: b.label || routeInfo(b.route).label,
    target: ''
  }));
  await showDialog({
    icon: "⑂",
    title: `Křižovatka${tile.name ? " " + tile.name : ""}`,
    player: player.name,
    message: `${passingThrough ? "Zastavil jsi na křižovatce!" : "Stoupl jsi na křižovatku!"} Hoď kostkou pro volbu směru:` +
      (passingThrough && pendingSteps > 0 ? ` Pak pokračuješ zbývajícími ${pendingSteps} kroky.` : ""),
    rows,
    actions: [{ label: "🎲 Hodit kostkou", value: "roll", primary: true }]
  });
  const val = rollValue();
  await animateDice(val);
  const branch = pickBranch(jr, val);
  const label = branch.label || routeInfo(branch.route).label;
  log(`⑂ ${player.name} hodil ${val} (${branchCondition(branch)}) → ${label} (#${branch.targetTileId}).`, routeInfo(branch.route).color);
  const resultRows = junctionBranches(jr).map((b) => ({
    condition: branchCondition(b),
    color: routeInfo(b.route).color,
    label: b.label || routeInfo(b.route).label,
    target: '',
    chosen: branchCondition(b) === branchCondition(branch) && b.targetTileId === branch.targetTileId
  }));
  await showDialog({
    icon: "⑂",
    title: `${branchCondition(branch)} → ${label}`,
    player: player.name, diceFace: DICE_FACES[val - 1],
    message: branch.message || `Vyrážíš po trase: ${label} (#${branch.targetTileId}).`,
    rows: resultRows
  });
  return branch;
}

/* ---------- pohyb ---------- */

function distanceToFinish(id) {
  if (id === finishId()) return 0;
  const queue = [{ id, d: 0 }]; const seen = new Set([id]);
  while (queue.length) {
    const { id: cur, d } = queue.shift();
    for (const nxt of outgoing.get(cur) || []) {
      if (nxt === finishId()) return d + 1;
      if (!seen.has(nxt)) { seen.add(nxt); queue.push({ id: nxt, d: d + 1 }); }
    }
  }
  return 9999;
}

function chooseBackwardId(currentId) {
  const cur = tileById(currentId);
  const cands = (incoming.get(currentId) || []).map(tileById).filter(Boolean);
  if (!cands.length) return null;
  if (cands.length === 1) return cands[0].id;
  const curDist = distanceToFinish(currentId);
  const scored = cands.map((c) => {
    const dist = distanceToFinish(c.id);
    let score = 0;
    if (cur && c.route === cur.route) score += 100;
    if (cur && c.secondaryRoute && c.secondaryRoute === cur.route) score += 60;
    if (cur && cur.secondaryRoute && cur.secondaryRoute === c.route) score += 40;
    if (dist === curDist + 1) score += 30;
    else if (dist > curDist) score += 10;
    if (c.type === "junction") score += 5;
    if (c.type === "start") score += 5;
    return { id: c.id, score, dist };
  });
  scored.sort((a, b) => b.score - a.score || b.dist - a.dist || a.id - b.id);
  return scored[0].id;
}

async function moveBackward(player, steps) {
  const path = [player.tileId];
  for (let i = 0; i < steps; i++) {
    let nextId = null;
    if (player.trail.length >= 2 && player.trail[player.trail.length - 1] === player.tileId) {
      const prev = player.trail[player.trail.length - 2];
      if ((incoming.get(player.tileId) || []).includes(prev)) {
        nextId = prev; player.trail.pop();
      }
    }
    if (nextId === null) {
      nextId = chooseBackwardId(player.tileId);
      if (nextId === null) break;
      if (player.trail.includes(nextId)) player.trail = player.trail.slice(0, player.trail.lastIndexOf(nextId) + 1);
      else player.trail = [nextId];
    }
    player.tileId = nextId;
    path.push(nextId);
    refresh();
    pawnStepSound();
    await sleep(520);
    if (nextId === startId()) break;
  }
  if (path.length > 1) log(`↩ ${player.name} se vrací zpět: ${path.map((id) => "#" + id).join(" → ")}.`, player.color);
}

function resetJumpState(player) {
  player.chosenBranch = null;
  player.reverseRoute = null;
  player.repeatTileId = null;
}

/* Pohyb vpřed o daný počet kroků; na konci vyhodnotí dopadové políčko.
   Vrací "reroll", pokud má tah zůstat hráči, jinak null. */
async function moveForward(player, steps) {
  let left = steps;
  while (left > 0) {
    const cur = tileById(player.tileId);

    if (cur.type === "finish") {
      // Přesný hod do cíle: přehozené kroky se odrazí zpět.
      log(`🏆 ${player.name} přehodil cíl o ${left} – odráží se zpět.`, player.color);
      await showDialog({
        icon: "🏆", title: "Přehozený cíl!", player: player.name,
        message: `Do cíle se musíš trefit přesně. Přebytečné kroky tě odráží zpět o ${left} polí!`
      });
      await moveBackward(player, left);
      return resolveLanding(player);
    }

    let nextId = null;
    if (player.chosenBranch) {
      const branch = player.chosenBranch;
      player.chosenBranch = null;
      if (branch.reverseUntilTileId) {
        player.reverseRoute = { route: branch.route, untilTileId: branch.reverseUntilTileId };
        log(`↩ ${player.name} jde v protisměru až k políčku #${branch.reverseUntilTileId}.`, routeInfo(branch.route).color);
      }
      nextId = branch.targetTileId;
    } else if (player.reverseRoute && player.tileId !== player.reverseRoute.untilTileId) {
      const prev = (incoming.get(player.tileId) || [])
        .find((id) => tileById(id) && tileById(id).route === player.reverseRoute.route);
      if (prev) nextId = prev;
      else player.reverseRoute = null;
    }
    if (nextId === null && cur.junctionRule) {
      // Stojí na křižovatce bez zvoleného směru (např. po teleportu).
      const branch = await rollDirection(player, cur, true, left);
      if (branch.teleportTileId) return junctionTeleport(player, branch);
      player.chosenBranch = branch;
      continue;
    }
    if (nextId === null) {
      const outs = outgoing.get(player.tileId) || [];
      if (!outs.length) {
        log(`${player.name} narazil na konec cesty (#${player.tileId}).`, player.color);
        return resolveLanding(player);
      }
      nextId = outs.find((id) => tileById(id) && tileById(id).route === cur.route) || outs[0];
    }

    player.tileId = nextId;
    if (player.trail[player.trail.length - 1] !== nextId) player.trail.push(nextId);
    left -= 1;
    if (player.reverseRoute && nextId === player.reverseRoute.untilTileId) player.reverseRoute = null;
    refresh();
    pawnStepSound();
    await sleep(560);

    const landed = tileById(nextId);
    if (landed.junctionRule && left > 0) {
      const branch = await rollDirection(player, landed, true, left);
      if (branch.teleportTileId) return junctionTeleport(player, branch);
      player.chosenBranch = branch;
    }
  }
  return resolveLanding(player);
}

async function junctionTeleport(player, branch) {
  player.tileId = branch.teleportTileId;
  player.trail = [branch.teleportTileId];
  resetJumpState(player);
  log(`🚌 ${player.name} se přesunul na políčko #${branch.teleportTileId}.`, player.color);
  refresh();
  await sleep(200);
  return resolveLanding(player);
}

/* Vyhodnocení políčka, na kterém hráč skončil pohyb. */
async function resolveLanding(player) {
  const tile = tileById(player.tileId);
  if (!tile) return null;
  if (tile.type === "finish") return declareWinner(player);

  if (tile.junctionRule) {
    const picked = pickTileEvent(tile);
    if (picked) {
      const r = await executeEvent(player, tile, picked);
      if (game.winner) return null;
      if (player.tileId !== tile.id) return r;
      if (r === "reroll") return r;
    }
    // Přesné došlápnutí: hod na směr teď, hod na pohyb příští tah.
    const branch = await rollDirection(player, tile, false, 0);
    if (branch.teleportTileId) return junctionTeleport(player, branch);
    player.chosenBranch = branch;
    log(`⑂ ${player.name} příští tah pokračuje směrem #${branch.targetTileId}.`, player.color);
    return null;
  }

  const picked = pickTileEvent(tile);
  if (picked) return executeEvent(player, tile, picked);
  return null;
}

/* Poslední objednávka: první hráč v cíli (hospodě) ještě neznamená konec.
   Každý další hráč si v pořadí tahů jednou hodí kostkou – 5–6 ho hospodský
   vykopne na START, 1–4 zůstane v bezpečí. Online hází každý sám za sebe
   přes zrcadlený dialog (vlastník dialogu = házející hráč), správce volbu
   ověřuje jako u ostatních dialogů; odpojeného hráče může odkliknout správce.
   Teprve po všech hodech se vyhlásí vítěz a ukáže závěrečný souhrn. */
async function declareWinner(player) {
  if (!game || game.winner || game.lastCall) return null;
  const winnerIndex = game.players.indexOf(player);
  const others = game.players
    .map((p, i) => i)
    .filter((i) => i !== winnerIndex)
    .sort((a, b) => ((a - winnerIndex + game.players.length) % game.players.length) -
                    ((b - winnerIndex + game.players.length) % game.players.length));
  const results = [];
  if (others.length) {
    game.lastCall = { winner: player, results };
    game.busy = true;
    $("btnDice").disabled = true;
    log(`🍺 ${player.name} je v hospodě! Poslední objednávka – ostatní házejí o přežití.`, player.color);
    for (const idx of others) {
      if (gameAborted || !game || !game.lastCall) return null;
      const p = game.players[idx];
      game.turnIndex = idx;
      refresh();
      $("btnDice").disabled = true;
      setStatus(`🍺 Poslední objednávka: ${p.name} hází kostkou…`);
      await showDialog({
        icon: "🍺", title: "Poslední objednávka!", player: p.name,
        message: `${player.name} dorazil do hospody jako první a zvoní na poslední objednávku! ${p.name}, hoď kostkou: 5–6 a hospodský tě vykopne zpět na START, 1–4 a jsi v bezpečí.`,
        rows: [
          { condition: "5–6", color: "#c0392b", label: "Vykopnou tě na START", target: "" },
          { condition: "1–4", color: "#229954", label: "Jsi v bezpečí", target: "" }
        ],
        actions: [{ label: "🎲 Hodit kostkou", value: "roll", primary: true }]
      });
      if (gameAborted || !game || !game.lastCall) return null;
      const roll = rollValue();
      await animateDice(roll);
      const kicked = roll >= 5;
      results.push({ player: p, roll, kicked });
      if (kicked) {
        p.tileId = startId();
        p.trail = [startId()];
        resetJumpState(p);
        p.needsStartRoll = true;
        p.startTargetId = null;
        log(`🦵 ${p.name} hodil ${roll} – hospodský ho vykopnul zpět na START!`, "#c0392b");
      } else {
        log(`🍺 ${p.name} hodil ${roll} – poslední objednávku přežil.`, "#229954");
      }
      refresh();
      $("btnDice").disabled = true;
      setStatus(kicked
        ? `🦵 ${p.name} hodil ${roll} a letí zpět na START!`
        : `🍺 ${p.name} hodil ${roll} a je v bezpečí.`);
      await showDialog({
        icon: kicked ? "🦵" : "🍺",
        title: kicked ? `Padlo ${roll} – vykopnut!` : `Padlo ${roll} – v bezpečí!`,
        player: p.name, diceFace: DICE_FACES[roll - 1],
        message: kicked
          ? `Hospodský tě poznal po hlase, chytil tě za límec a bez milosti tě vykopnul z hospody zpět na START!`
          : `Hospodský jen mávnul rukou: „Ty ještě můžeš zůstat.“ Poslední objednávku jsi přežil a zůstáváš, kde jsi.`,
        rows: [
          { condition: "5–6", color: "#c0392b", label: "Vykopnou tě na START", target: "", chosen: kicked },
          { condition: "1–4", color: "#229954", label: "Jsi v bezpečí", target: "", chosen: !kicked }
        ]
      });
    }
    game.lastCall = null;
  }
  game.winner = player;
  game.turnIndex = winnerIndex;
  refresh();
  $("btnDice").disabled = true;
  setTurnLabel(`🏆 Vítěz: ${player.name}`, player.color);
  updateAlkoMeter();
  setStatus("Hra skončila. Klikni na Nová hra pro další partii.");
  log(`🏆 ${player.name} VYHRÁL HRU!`, player.color);
  const maxBeers = Math.max(...game.players.map((p) => Number(p.beers) || 0));
  const drinkers = game.players.filter((p) => (Number(p.beers) || 0) === maxBeers);
  const drinkerText = maxBeers > 0
    ? `🍺 ${drinkers.length > 1 ? "Největší pijani partie" : "Největší pijan partie"}: ${drinkers.map((p) => p.name).join(" a ")} (${alkoLabel(drinkers[0])}).`
    : "🍺 Největší pijan partie: nikdo, po cestě se nic nevypilo.";
  const summaryRows = [
    { condition: "🏆", color: player.color, label: player.name, target: `vítěz – první v hospodě • ${alkoLabel(player)}` },
    ...results.map((r) => ({
      condition: `🎲 ${r.roll}`,
      color: r.player.color,
      label: r.player.name,
      target: `${r.kicked ? "🦵 vykopnut na START" : "🍺 přežil poslední objednávku"} • ${alkoLabel(r.player)}`
    })),
    { condition: "🍺", color: drinkers[0].color,
      label: maxBeers > 0 ? drinkers.map((p) => p.name).join(" a ") : "Nikdo",
      target: maxBeers > 0
        ? `${drinkers.length > 1 ? "největší pijani partie" : "největší pijan partie"} • ${alkoLabel(drinkers[0])}`
        : "největší pijan partie – nic se nevypilo" }
  ];
  await showDialog({
    icon: "🏆", title: "Vítězství!", player: player.name,
    message: ((tileById(finishId()) || {}).message || "Gratulujeme, dorazil jsi jako první do cíle v Lokti!") +
      (results.length ? " Poslední objednávka je vyřízená:" : "") + `\n${drinkerText}`,
    rows: summaryRows,
    hostOnly: online.role === "host",
    actions: [{ label: "↺ Hrát znovu", value: "again", primary: true }, { label: "Zavřít", value: null }]
  }).then((v) => {
    if (v !== "again") return;
    if (testMode) stopTestMode();
    else if (online.role === "host") returnToOnlineLobby();
    else showSetup();
  });
  return null;
}

/* ---------- pravidla políček ---------- */

function pickTileEvent(tile) {
  const evs = Array.isArray(tile.events) ? tile.events : [];
  if (!evs.length) return null;
  const mode = tile.eventMode || "cycle";
  if (mode === "random") {
    const idx = Math.floor(Math.random() * evs.length);
    return { ev: evs[idx], idx, total: evs.length };
  }
  const cursor = game.tileEventCursor[tile.id] || 0;
  if (mode === "once_then_none") {
    if (cursor >= evs.length) return null;
    game.tileEventCursor[tile.id] = cursor + 1;
    return { ev: evs[cursor], idx: cursor, total: evs.length };
  }
  if (mode === "once_then_last") {
    const idx = Math.min(cursor, evs.length - 1);
    game.tileEventCursor[tile.id] = cursor + 1;
    return { ev: evs[idx], idx, total: evs.length };
  }
  const idx = cursor % evs.length;
  game.tileEventCursor[tile.id] = cursor + 1;
  return { ev: evs[idx], idx, total: evs.length };
}

function riskSuccess(ev, roll) {
  switch (ev.successMode) {
    case "max": return roll <= (Number(ev.successMax) || 3);
    case "even": return roll % 2 === 0;
    case "odd": return roll % 2 === 1;
    default: return roll >= (Number(ev.successMin) || 4);
  }
}
function riskText(ev) {
  switch (ev.successMode) {
    case "max": return `1–${Number(ev.successMax) || 3}`;
    case "even": return "sudé (2, 4, 6)";
    case "odd": return "liché (1, 3, 5)";
    default: return `${Number(ev.successMin) || 4}–6`;
  }
}

/* Provede pravidlo; vrací "reroll" nebo null. */
async function executeEvent(player, tile, picked) {
  const { ev, idx, total } = picked;
  const seq = total >= 2 ? ` • pravidlo ${idx + 1} z ${total}` : "";
  return executeEffect(player, tile, ev, ev.title || tile.name || `Políčko #${tile.id}`, seq);
}


/* Útok na zvoleného soupeře: hráč na tahu si v dialogu vybere, koho efekt
   postihne. Výběr dělá vždy hráč na tahu (host přes zrcadlený dialog,
   správce volbu ověří jako u ostatních dialogů), efekt provede správcův
   prohlížeč. Štít soupeře efekt zruší. Posun zpět nespouští pravidlo
   políčka dopadu, takže nevzniká smyčka. */
async function executeTargetOpponent(player, tile, ev, title, who) {
  const effect = ev.effect || {};
  const kind = ["back", "skip", "start"].includes(effect.type) ? effect.type : "back";
  const amount = Number(effect.value ?? ev.value) || (kind === "start" ? 0 : 1);
  const actorIndex = game.players.indexOf(player);
  const opponents = game.players
    .map((p, i) => ({ p, i }))
    .filter(({ i }) => i !== actorIndex);
  if (!opponents.length) {
    await showDialog({
      icon: "🎯", title, player: who,
      message: `${ev.message || ""}\n\nNení tu žádný soupeř, kterého bys mohl ovlivnit. Nic se nestane.`.trim()
    });
    return null;
  }
  const choice = await showDialog({
    icon: "🎯", title, player: who,
    message: ev.message || "Vyber soupeře, kterého efekt postihne:",
    footer: "Vyber soupeře:",
    actions: opponents.map(({ p, i }) => ({
      label: `🎯 ${p.name}`, value: i, color: p.color, primary: opponents.length === 1
    }))
  });
  // Ověření volby: musí jít o existujícího soupeře, ne o hráče samotného.
  if (!Number.isInteger(choice) || choice === actorIndex || !game.players[choice]) return null;
  const target = game.players[choice];
  const story = String(effect.message || "")
    .replaceAll("{target}", target.name)
    .replaceAll("{actor}", player.name);
  if (target.shield) {
    target.shield = false;
    log(`🛡 ${target.name}: štít zablokoval útok hráče ${player.name} na #${tile.id}!`, "#229954");
    await showDialog({
      icon: "🛡", title: "Štít soupeře útok odrazil!", player: who,
      message: `${story} Jenže ${target.name} měl ochranný štít – efekt se ruší a nic se nestane.`.trim()
    });
    refresh();
    return null;
  }
  let summary = "";
  if (kind === "skip") summary = `⏸ ${target.name}: ${amount} kolo(a) nehraje!`;
  else if (kind === "start") summary = `⬅️ ${target.name} se vrací zpět na START!`;
  else summary = `⬅️ ${target.name} se posouvá o ${amount} polí zpět!`;
  log(`🎯 ${player.name} zvolil soupeře ${target.name} (${kind}${kind === "start" ? "" : " " + amount}) na #${tile.id}.`, "#c0392b");
  await showDialog({
    icon: "🎯", title: `Zásah: ${target.name}!`, player: who,
    message: `${story} ${summary}`.trim()
  });
  if (gameAborted) return null;
  if (kind === "skip") {
    target.skipTurns += amount;
    refresh();
  } else if (kind === "start") {
    target.tileId = startId();
    target.trail = [startId()];
    resetJumpState(target);
    target.needsStartRoll = true;
    target.startTargetId = null;
    refresh();
    await sleep(200);
  } else {
    const beforeId = target.tileId;
    await moveBackward(target, amount);
    if (target.tileId !== beforeId) {
      // po zásahu už neplatí dřív zvolený směr ani opakování výzvy
      target.chosenBranch = null;
      target.reverseRoute = null;
      if (target.repeatTileId && target.tileId !== target.repeatTileId) target.repeatTileId = null;
      if (target.tileId === startId()) {
        target.needsStartRoll = true;
        target.startTargetId = null;
      }
    }
    refresh();
  }
  broadcastState();
  return null;
}

async function executeEffect(player, tile, ev, title, seq = "") {
  const val = Number(ev.value) || 0;
  const who = player.name + seq;

  if (TRAP_TYPES.has(ev.type) && player.shield) {
    player.shield = false;
    log(`🛡 ${player.name}: štít zablokoval nástrahu na #${tile.id}!`, "#229954");
    await showDialog({
      icon: "🛡", title: "Štít tě zachránil!", player: who,
      message: `Ochranný štít zrušil nástrahu${ev.message ? ` (${ev.message})` : ""}.`
    });
    refresh();
    return null;
  }

  if (Number(ev.beers) > 0) addAlkoDily(player, Number(ev.beers));

  switch (ev.type) {
    case "none":
      if (ev.message) await showDialog({ icon: "📜", title, player: who, message: ev.message });
      return null;

    case "trap_skip": {
      const turns = val || 1;
      player.skipTurns += turns;
      log(`⏸ ${player.name}: ${turns} kolo(a) nehraje.`, "#c0392b");
      await showDialog({ icon: "⏸", title, player: who, message: ev.message || `Stojíš ${turns} kolo(a).` });
      refresh();
      return null;
    }

    case "wait_repeat": {
      const turns = val || 1;
      player.skipTurns += turns;
      player.repeatTileId = tile.id;
      log(`⏳ ${player.name}: čeká ${turns} kola, pak se výzva #${tile.id} zopakuje.`, "#c0392b");
      await showDialog({ icon: "⏳", title, player: who, message: ev.message || `Čekáš ${turns} kola a pak se výzva tohoto políčka zopakuje.` });
      refresh();
      return null;
    }

    case "dice_skip": {
      await showDialog({
        icon: "🎲", title, player: who,
        message: ev.message || "Hoď kostkou. Jaké číslo ti padne, tolik kol nehraješ.",
        actions: [{ label: "🎲 Hodit kostkou", value: "roll", primary: true }]
      });
      const roll = rollValue();
      await animateDice(roll);
      player.skipTurns += roll;
      if (ev.beersFromRoll) addAlkoDily(player, roll);
      log(`🎲 ${player.name} hodil ${roll} – zdrží se ${roll} kolo(a).`, "#c0392b");
      await showDialog({
        icon: "🍺", title: `Padlo ${roll}!`, player: who,
        message: `Padlo ti ${roll}. Tolik kol se tu zdržíš – ${roll} kolo(a) nehraješ.${ev.beersFromRoll ? ` A tolik piv tu taky vypiješ: 🍺 +${roll} ${dilWord(roll)} na alko metr.` : ""}`
      });
      refresh();
      return null;
    }

    case "hill_climb": {
      const target = val || 12;
      let sum = 0, rolls = 0;
      log(`⛰️ ${player.name} leze na kopec na #${tile.id} (cíl součet ${target}).`, "#6d4c2f");
      await showDialog({
        icon: "⛰️", title, player: who,
        message: ev.message || `Prudký kopec a špatná stezka. Házej a sčítej do ${target}. Jednička = skluz zpět o 2.`,
        actions: [{ label: "🎲 Začít lézt", value: "roll", primary: true }]
      });
      while (true) {
        const roll = rollValue();
        rolls += 1;
        await animateDice(roll);
        if (roll === 1) {
          log(`⛰️ ${player.name} hodil 1 – sklouzl zpět.`, "#c0392b");
          await showDialog({
            icon: "⛰️", title: "POSOUVÁM TĚ O 2 POLÍ ZPĚT!", player: who,
            message: "Padla ti 1. Po špatné stezce jsi sklouzl zpět o 2 pole. ⬅️ Posouvám tě o 2 polí zpět!"
          });
          await moveBackward(player, 2);
          return resolveLanding(player);
        }
        sum += roll;
        log(`⛰️ ${player.name} hodil ${roll}, součet ${sum}/${target}.`, player.color);
        if (sum >= target) {
          const extra = Math.max(0, rolls - 2);
          if (extra > 0 && player.shield) {
            player.shield = false;
            log(`🛡 ${player.name}: štít zrušil čekání navíc po výšlapu!`, "#229954");
            await showDialog({
              icon: "🏔️", title: "Jsi nahoře!", player: who,
              message: `Součet ${sum} – výšlap jsi zvládl na ${rolls} hody. Štít tě zachránil před čekáním navíc!`
            });
          } else {
            if (extra > 0) player.skipTurns += extra;
            await showDialog({
              icon: "🏔️", title: "Jsi nahoře!", player: who,
              message: `Součet ${sum} – výšlap jsi zvládl na ${rolls} hody.${extra > 0 ? ` Stálo tě to ale čas: ${extra} kolo(a) nehraješ.` : " A ještě rychle!"}`
            });
          }
          refresh();
          return null;
        }
        await showDialog({
          icon: "⛰️", title: `Součet ${sum} / ${target}`, player: who,
          message: `Padlo ti ${roll}. Ještě nejsi nahoře, lezeš dál. Pozor, jednička znamená skluz zpět!`,
          actions: [{ label: "🎲 Lézt dál", value: "roll", primary: true }]
        });
      }
    }

    case "trap_back": {
      const steps = val || 1;
      log(`↩ ${player.name}: zpět o ${steps} polí.`, "#c0392b");
      await showDialog({
        icon: "↩", title: `POSOUVÁM TĚ O ${steps} POLÍ ZPĚT!`, player: who,
        message: `${ev.message || ""} ⬅️ Posouvám tě o ${steps} polí zpět!`.trim()
      });
      await moveBackward(player, steps);
      return resolveLanding(player);
    }

    case "trap_start": {
      log(`⚠ ${player.name} se vrací na START!`, "#c0392b");
      await showDialog({
        icon: "⚠", title: "POSOUVÁM TĚ ZPĚT NA START!", player: who,
        message: `${ev.message || ""} ⬅️ Posouvám tě zpět na START!`.trim()
      });
      player.tileId = startId();
      player.trail = [startId()];
      resetJumpState(player);
      player.needsStartRoll = true;
      refresh();
      return null;
    }

    case "bonus_forward": {
      const steps = val || 1;
      log(`↪ ${player.name}: bonus +${steps} vpřed!`, "#229954");
      await showDialog({
        icon: "↪", title: `POSOUVÁM TĚ O ${steps} POLÍ VPŘED!`, player: who,
        message: `${ev.message || ""} ➡️ Posouvám tě o ${steps} polí vpřed!`.trim()
      });
      return moveForward(player, steps);
    }

    case "bonus_reroll":
      log(`🎲 ${player.name} hází znovu!`, "#229954");
      await showDialog({ icon: "🎲", title, player: who, message: ev.message || "Máš bonusový hod kostkou!" });
      return "reroll";

    case "double_next":
      player.doubleNext = true;
      log(`⚡ ${player.name}: dvojitý hod v příštím kole!`, "#229954");
      await showDialog({ icon: "⚡", title, player: who, message: ev.message || "V příštím tahu se tvůj hod kostkou zdvojnásobí!" });
      refresh();
      return null;

    case "half_next":
      player.halfNext = true;
      await showDialog({ icon: "🐌", title, player: who, message: ev.message || "Příští hod kostkou se vydělí dvěma (min. 1)." });
      refresh();
      return null;

    case "shield":
      player.shield = true;
      log(`🛡 ${player.name} získal ochranný štít!`, "#229954");
      await showDialog({ icon: "🛡", title, player: who, message: ev.message || "Získáváš ochranný štít – zruší příští nástrahu!" });
      refresh();
      return null;

    case "teleport": {
      const targetId = ev.targetTileId;
      if (!targetId || !tileById(targetId)) {
        if (ev.message) await showDialog({ icon: "🌀", title, player: who, message: ev.message });
        return null;
      }
      log(`🌀 ${player.name} se přesouvá na #${targetId}.`, "#7b1fa2");
      await showDialog({
        icon: "🌀", title: `PŘESOUVÁM TĚ NA POLÍČKO #${targetId}!`, player: who,
        message: `${ev.message || ""} 🌀 Přesouvám tě na políčko #${targetId}!`.trim()
      });
      player.tileId = targetId;
      player.trail = [targetId];
      resetJumpState(player);
      if (targetId === startId()) player.needsStartRoll = true;
      refresh();
      await sleep(200);
      const target = tileById(targetId);
      if (target.type === "finish") return declareWinner(player);
      if (target.junctionRule) {
        const branch = await rollDirection(player, target, false, 0);
        if (branch.teleportTileId) return junctionTeleport(player, branch);
        player.chosenBranch = branch;
      }
      return null;
    }

    case "target_opponent":
      return executeTargetOpponent(player, tile, ev, title, who);

    case "choice_ab": {
      const options = (ev.options || []).slice(0, 2);
      const choice = await showDialog({
        icon: "🔀", title, player: who,
        message: ev.message || "Vyber si, jak budeš pokračovat:",
        actions: options.map((o, i) => ({
          label: `${i === 0 ? "A" : "B"}: ${o.label || (i === 0 ? "Volba A" : "Volba B")}`,
          value: i, primary: i === 0
        }))
      });
      const opt = options[choice] || options[0];
      log(`🔀 ${player.name} zvolil: ${opt.label}.`, player.color);
      return executeSubEffect(player, tile, opt.effect, title, seq);
    }

    case "risk_roll": {
      await showDialog({
        icon: "🎲", title, player: who,
        message: `${ev.message || "Hoď kostkou na úspěch!"} Úspěch při hodu ${riskText(ev)}.`,
        actions: [{ label: "🎲 Hodit kostkou", value: "roll", primary: true }]
      });
      const roll = rollValue();
      await animateDice(roll);
      const ok = riskSuccess(ev, roll);
      log(`🎲 ${player.name} hodil ${roll} – ${ok ? "ÚSPĚCH" : "NEÚSPĚCH"}.`, ok ? "#229954" : "#c0392b");
      const result = ok ? ev.successEffect : ev.failEffect;
      await showDialog({
        icon: ok ? "✅" : "❌",
        title: ok ? `Padlo ${roll} – úspěch!` : `Padlo ${roll} – neúspěch!`,
        player: who,
        message: (result && result.message) || (ok ? "Povedlo se!" : "Nepovedlo se.")
      });
      return executeSubEffect(player, tile, result, title, seq, true);
    }

    case "dice_table": {
      const ranges = ev.ranges || [];
      // Když mají rozsahy popisky, dialog přehledně ukáže všechny možnosti
      // a po hodu zvýrazní tu hozenou (např. nákup U Staška).
      const tableRows = (chosenRoll = null) => ranges.every((r) => r.label)
        ? ranges.map((r) => ({
            condition: r.min === r.max ? `${r.min}` : `${r.min}–${r.max}`,
            color: r.effect && r.effect.type.startsWith("trap") ? "#c0392b"
              : r.effect && r.effect.type.startsWith("bonus") ? "#229954" : "#607d8b",
            label: r.label,
            target: "",
            chosen: chosenRoll !== null && chosenRoll >= r.min && chosenRoll <= r.max
          }))
        : null;
      await showDialog({
        icon: "🎲", title, player: who,
        message: ev.message || "Hoď kostkou a podívej se, co ti padlo.",
        rows: tableRows(),
        actions: [{ label: "🎲 Hodit kostkou", value: "roll", primary: true }]
      });
      const roll = rollValue();
      await animateDice(roll);
      const row = ranges.find((r) => roll >= r.min && roll <= r.max);
      const result = row ? row.effect : { type: "none", value: 0, targetTileId: null, message: "" };
      log(`🎲 ${player.name} hodil ${roll}.`, player.color);
      await showDialog({
        icon: "🎲", title: `Padlo ${roll}!`, player: who,
        message: result.message || "Nic se neděje.",
        rows: tableRows(roll)
      });
      return executeSubEffect(player, tile, result, title, seq, true);
    }

    default:
      if (ev.message) await showDialog({ icon: "📜", title, player: who, message: ev.message });
      return null;
  }
}

async function executeSubEffect(player, tile, effect, title, seq = "", messageShown = false) {
  if (!effect || effect.type === "none") {
    if (effect && effect.message && !messageShown) {
      await showDialog({ icon: "📜", title, player: player.name + seq, message: effect.message });
    }
    return null;
  }
  // Výsledek hodu už hráč viděl a potvrdil; stání ani bonusový hod proto
  // nepotřebují druhý, duplicitní dialog. Štít nástrahu dál ruší.
  if (messageShown && effect.type === "trap_skip") {
    if (player.shield) {
      player.shield = false;
      log(`🛡 ${player.name}: štít zablokoval nástrahu na #${tile.id}!`, "#229954");
      await showDialog({
        icon: "🛡", title: "Štít tě zachránil!", player: player.name + seq,
        message: "Ochranný štít zrušil nástrahu, takže nemusíš stát."
      });
      refresh();
      return null;
    }
    if (Number(effect.beers) > 0) addAlkoDily(player, Number(effect.beers));
    const turns = Number(effect.value) || 1;
    player.skipTurns += turns;
    log(`⏸ ${player.name}: ${turns} kolo(a) nehraje.`, "#c0392b");
    refresh();
    return null;
  }
  if (messageShown && effect.type === "bonus_reroll") {
    if (Number(effect.beers) > 0) addAlkoDily(player, Number(effect.beers));
    log(`🎲 ${player.name} hází znovu!`, "#229954");
    refresh();
    return "reroll";
  }
  const ev = messageShown ? { ...effect, message: "" } : effect;
  // Silné hlášky posunů si text doplní samy.
  return executeEffect(player, tile, ev, title, seq);
}

/* ---------- tah hráče ---------- */

async function onDice() {
  if (!game || game.busy || game.winner || game.lastCall) return;
  const player = current();
  game.busy = true;
  $("btnDice").disabled = true;
  try {
    if (player.skipTurns > 0) {
      player.skipTurns -= 1;
      log(`⏸ ${player.name} toto kolo stojí (zbývá ${player.skipTurns} kol).`, player.color);
      refresh();
      if (player.skipTurns === 0 && player.repeatTileId && player.tileId === player.repeatTileId) {
        const repeatTile = tileById(player.repeatTileId);
        player.repeatTileId = null;
        await showDialog({
          icon: "🔁", title: "Zpět na místě!", player: player.name,
          message: `Vrátil ses na políčko #${repeatTile.id}${repeatTile.name ? " " + repeatTile.name : ""}. Výzva se opakuje!`
        });
        const r = await resolveLanding(player);
        if (r === "reroll" && !game.winner) { game.busy = false; beginTurn(); return; }
      } else {
        await showDialog({
          icon: "⏸", title: "Přeskočení kola", player: player.name,
          message: "Toto kolo ještě stojíš na místě."
        });
      }
      game.busy = false;
      endTurn();
      return;
    }

    const val = rollValue();
    await animateDice(val);

    if (player.needsStartRoll) {
      const rules = board.rules.startRollRules || [];
      const rule = rules.find((r) => val >= r.min && val <= r.max) || rules[0];
      const label = rule.label || routeInfo(rule.route).label;
      const rows = rules.map((r) => ({ condition: `${r.min}–${r.max}`, color: routeInfo(r.route).color, label: r.label || routeInfo(r.route).label, target: '', chosen: r === rule }));
      player.needsStartRoll = false;
      log(`🧭 ${player.name} hodil ${val} → vyráží po trase: ${label} (#${rule.targetTileId}).`, routeInfo(rule.route).color);
      await showDialog({
        icon: "🧭", title: `Směr: ${label}`, player: player.name, diceFace: DICE_FACES[val - 1],
        message: "Pravidlo startu:", rows,
        footer: "Směr je určený. Teď hoď kostkou pro počet kroků.",
        actions: [{ label: "🎲 Hodit kostkou", value: "roll", primary: true }]
      });
      player.chosenBranch = { targetTileId: rule.targetTileId, route: rule.route };
      const val2 = rollValue();
      await animateDice(val2);
      setStatus(`${player.name} postupuje o ${val2} políček…`);
      const r2 = await moveForward(player, val2);
      game.busy = false;
      if (game.winner) return;
      if (r2 === "reroll") { setStatus(`${player.name} hází ještě jednou!`); beginTurn(); return; }
      endTurn();
      return;
    }

    if (player.startTargetId) {
      player.chosenBranch = { targetTileId: player.startTargetId, route: player.startRoute };
      player.startTargetId = null; player.startRoute = null;
    }
    let steps = val;
    const notes = [];
    if (player.doubleNext) { steps *= 2; player.doubleNext = false; notes.push("⚡×2"); }
    if (player.halfNext) { steps = Math.max(1, Math.floor(steps / 2)); player.halfNext = false; notes.push("🐌÷2"); }
    log(`🎲 ${player.name} hodil ${val}${notes.length ? ` (${notes.join(" ")} → ${steps} políček)` : ""}.`, player.color);
    setStatus(`${player.name} postupuje o ${steps} políček…`);
    const r = await moveForward(player, steps);
    game.busy = false;
    if (game.winner) return;
    if (r === "reroll") { setStatus(`${player.name} hází ještě jednou!`); beginTurn(); return; }
    endTurn();
  } catch (err) {
    console.error(err);
    game.busy = false;
    setStatus("Něco se pokazilo. Zkus hodit znovu, nebo restartuj hru.");
    $("btnDice").disabled = false;
  }
}


/* ---------- online: snapshot, lobby, PeerJS ---------- */

function sendToGuests(msg) {
  if (online.role !== "host") return;
  for (const { conn } of online.conns.values()) {
    try { if (conn.open) conn.send(msg); } catch (e) { /* odpojený host */ }
  }
}
function broadcastState() {
  if (online.role !== "host" || !online.started || !game) return;
  sendToGuests({
    type: "state",
    players: game.players.map((p) => ({ name: p.name, color: p.color, tileId: p.tileId, beers: Number(p.beers) || 0 })),
    turnIndex: game.turnIndex,
    winner: game.winner ? game.winner.name : null,
    turnLabel: $("turnLabel").textContent,
    turnColor: currentTurnColor,
    status: $("statusText").textContent,
    diceFace: $("diceFace").textContent,
    diceReady: !$("btnDice").disabled || (game && !game.busy && !game.winner && !game.lastCall && !online.currentDialog),
    dialog: online.currentDialog ? online.currentDialog.data : online.panelDialog
  });
}
function applyState(msg) {
  const prevTiles = game ? game.players.map((p) => p.tileId) : [];
  game = {
    players: msg.players.map((p) => ({ ...p, color: safeHexColor(p.color),
      beers: Number.isInteger(p.beers) ? Math.min(999, Math.max(0, p.beers)) : 0 })),
    turnIndex: msg.turnIndex,
    winner: msg.winner ? { name: msg.winner } : null,
    busy: true, tileEventCursor: {}
  };
  $("setupModal").classList.add("hidden");
  renderPawns();
  renderPlayers();
  updateAlkoMeter();
  if (prevTiles.length && msg.players.some((p, i) => prevTiles[i] !== undefined && prevTiles[i] !== p.tileId)) pawnStepSound();
  setTurnLabel(msg.turnLabel, msg.turnColor);
  $("statusText").textContent = msg.winner
    ? "Hra skončila. Počkej, až správce založí další partii."
    : msg.status;
  $("diceFace").textContent = msg.diceFace;
  const myTurn = msg.turnIndex === online.myIndex && !msg.winner;
  $("btnDice").disabled = !(myTurn && msg.diceReady && !(msg.dialog && msg.dialog.actions && msg.dialog.actions.length));
  if (!msg.winner) online.dismissedWinnerDialog = null;
  if (msg.dialog && msg.dialog.hostOnly) {
    // Dialog vítězství ovládá správce; host si ho může jen lokálně zavřít.
    if (online.dismissedWinnerDialog === msg.winner) {
      $("eventModal").classList.add("hidden");
    } else {
      renderDialogContent(
        { ...msg.dialog, actions: [{ label: "Zavřít", primary: true }] },
        true,
        () => {
          online.dismissedWinnerDialog = msg.winner;
          $("eventModal").classList.add("hidden");
        });
    }
  } else if (msg.dialog) {
    const clickable = msg.dialog.ownerIndex === online.myIndex;
    renderDialogContent(msg.dialog, clickable, (i) => {
      if (online.hostConn && online.hostConn.open) online.hostConn.send({ type: "dialog", index: i });
    });
  } else {
    $("eventModal").classList.add("hidden");
  }
}
function lobbyNames() {
  const guests = [...online.conns.values()].sort((a, b) => a.index - b.index).map((c) => c.name);
  return [online.myName || "Hráč 1", ...guests];
}
function lobbyPlayers() {
  if (online.role === "host") {
    const guests = [...online.conns.values()].sort((a, b) => a.index - b.index)
      .map((c) => ({ name: c.name, color: c.color }));
    return [{ name: online.myName || "Hráč 1", color: online.hostColor || myColor }, ...guests];
  }
  return online.lobbyPlayers;
}
function takenColorsExcept(myIdx) {
  return new Set(lobbyPlayers().filter((p, i) => i !== myIdx).map((p) => p.color));
}
function firstFreeColor(taken) {
  return PAWN_COLORS.map((c) => c.hex).find((h) => !taken.has(h)) || PLAYER_COLORS[0];
}
/* Výběr barvy figurky: barevná kolečka, obsazené zakázané, vybraná zvýrazněná. */
function renderColorPicker() {
  const box = $("colorPick");
  if (!box) return;
  const inLobby = online.role !== null;
  const taken = inLobby ? takenColorsExcept(online.myIndex) : new Set();
  const selected = online.role === "host" ? (online.hostColor || myColor) : myColor;
  box.innerHTML = "";
  for (const c of PAWN_COLORS) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "color-dot" + (c.hex === selected ? " selected" : "") + (taken.has(c.hex) ? " taken" : "");
    btn.style.background = c.hex;
    btn.dataset.color = c.hex;
    btn.title = taken.has(c.hex) ? `${c.label} (obsazená)` : c.label;
    btn.setAttribute("aria-label", "Barva figurky: " + c.label + (taken.has(c.hex) ? " (obsazená)" : ""));
    btn.setAttribute("aria-pressed", c.hex === selected ? "true" : "false");
    btn.disabled = taken.has(c.hex) || online.started;
    btn.addEventListener("click", () => chooseColor(c.hex));
    box.appendChild(btn);
  }
  const note = $("colorPickNote");
  if (note) {
    const sel = PAWN_COLORS.find((c) => c.hex === selected);
    note.textContent = sel ? `Tvoje figurka: ${sel.label.toLowerCase()}` : "";
  }
}
function chooseColor(hex) {
  if (!pawnColorHex(hex) || online.started) return;
  if (online.role === "guest") {
    // volbu ověří a rozešle správce; UI se aktualizuje z jeho odpovědi
    if (online.hostConn && online.hostConn.open) online.hostConn.send({ type: "color", color: hex });
    return;
  }
  if (online.role === "host") {
    if (takenColorsExcept(0).has(hex)) return; // obsazená hostem
    online.hostColor = hex;
    myColor = hex; myColorChosen = true;
    broadcastLobby();
    return;
  }
  myColor = hex; myColorChosen = true;
  renderColorPicker();
}
function renderLobby() {
  const players = lobbyPlayers();
  const names = players.map((p) => p.name);
  $("onlinePlayers").innerHTML = players.map((p, i) =>
    `<div><span class="lobby-dot" style="background:${safeHexColor(p.color)}"></span>${i + 1}. ${escapeHtml(p.name)}${i === 0 ? " (správce)" : ""}${i === online.myIndex && online.role ? " (ty)" : ""}</div>`).join("");
  renderColorPicker();
  if (online.role === "host") {
    $("btnStartOnline").disabled = names.length < 2 || online.started;
    onlineStatus(online.started ? "Hra běží." :
      names.length < 2 ? "Čekám na spoluhráče… Pošli jim odkaz." :
      `Připojeno hráčů: ${names.length}. Můžeš zahájit hru.`);
  }
}
function broadcastLobby() {
  sendToGuests({ type: "lobby", players: lobbyPlayers(), started: online.started });
  renderLobby();
}
function peerAvailable() {
  if (typeof Peer === "undefined") {
    onlineStatus("Online režim se nepodařilo načíst (PeerJS). Zkontroluj připojení k internetu a zkus stránku obnovit.");
    return false;
  }
  return true;
}
function makeRoomCode() {
  const chars = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
}
function createOnlineGame() {
  if (!peerAvailable() || online.peer) return;
  const createButton = $("btnCreateOnline");
  createButton.disabled = true;
  online.role = "host";
  updateRestartButtonVisibility();
  online.myIndex = 0;
  online.myName = ($("onlineName").value || "").trim() || "Hráč 1";
  online.hostColor = myColor;
  online.started = false;
  online.inRematchLobby = false;
  online.conns.clear();
  online.disconnected.clear();
  const attempt = (tries) => {
    online.code = makeRoomCode();
    const peer = new Peer("loket-" + online.code.toLowerCase());
    online.peer = peer;
    peer.on("open", () => {
      if (online.peer !== peer) return;
      const link = location.href.split("#")[0] + "#mistnost=" + online.code;
      $("onlineLink").value = link;
      $("onlineTitle").textContent = "🌐 Online hra je vytvořená";
      $("onlineIntro").textContent = "Pošli odkaz kamarádům. Až se připojí, zahaj hru tlačítkem níže.";
      $("onlineSteps").classList.add("hidden");
      $("onlineNameLabel").classList.add("hidden");
      $("onlineName").classList.add("hidden");
      $("onlineLobby").classList.remove("hidden");
      createButton.classList.add("hidden");
      renderLobby();
    });
    peer.on("connection", (conn) => {
      if (online.peer !== peer) { conn.close(); return; }
      conn.on("data", (msg) => handleGuestMessage(conn, msg));
      conn.on("close", () => handleGuestDisconnect(conn));
      conn.on("error", () => handleGuestDisconnect(conn));
    });
    peer.on("error", (err) => {
      if (online.peer !== peer) return;
      if (err && err.type === "unavailable-id" && tries < 5) {
        online.peer = null;
        try { peer.destroy(); } catch (e) {}
        attempt(tries + 1);
        return;
      }
      online.peer = null;
      online.role = null;
      try { peer.destroy(); } catch (e) {}
      createButton.disabled = false;
      createButton.classList.remove("hidden");
      $("onlineLobby").classList.add("hidden");
      onlineStatus("Online spojení se nepodařilo vytvořit. Zkus to znovu.");
    });
  };
  attempt(0);
}
function handleGuestMessage(conn, msg) {
  if (!msg || typeof msg !== "object") return;
  if (msg.type === "hello") {
    if (online.started) { conn.send({ type: "reject", reason: "Hra už běží, připojit se teď nejde." }); return; }
    if (online.conns.size >= 3) { conn.send({ type: "reject", reason: "Místnost je plná (max. 4 hráči)." }); return; }
    if (online.conns.has(conn.peer)) return;
    const index = online.conns.size + 1;
    const taken = new Set(lobbyPlayers().map((p) => p.color));
    let color = pawnColorHex(msg.color);
    if (!color || taken.has(color)) {
      color = PLAYER_COLORS[index];
      if (taken.has(color)) color = firstFreeColor(taken);
    }
    online.conns.set(conn.peer, { conn, index, name: String(msg.name || `Hráč ${index + 1}`).slice(0, 24), color });
    conn.send({ type: "welcome", index, color, players: lobbyPlayers() });
    broadcastLobby();
    return;
  }
  const entry = online.conns.get(conn.peer);
  if (!entry) return;
  if (msg.type === "color") {
    if (online.started) return;
    const wanted = pawnColorHex(msg.color);
    if (!wanted) return;
    const taken = takenColorsExcept(entry.index);
    // kolize: správce přidělí jinou volnou barvu a hráči se volba aktualizuje
    entry.color = taken.has(wanted) ? firstFreeColor(taken) : wanted;
    broadcastLobby();
    return;
  }
  if (!online.started || !game) return;
  if (msg.type === "dice") {
    if (game.turnIndex === entry.index && !game.busy && !game.winner && !game.lastCall && !online.currentDialog) onDice();
  } else if (msg.type === "dialog") {
    const cur = online.currentDialog;
    if (cur && cur.ownerIndex === entry.index && Number.isInteger(msg.index) && msg.index >= 0 && msg.index < cur.values.length && cur.values[msg.index] !== undefined) {
      cur.finish(cur.values[msg.index]);
    }
  }
}
function handleGuestDisconnect(conn) {
  const entry = online.conns.get(conn.peer);
  if (!entry) return;
  online.conns.delete(conn.peer);
  if (!online.started) {
    // přečíslovat lobby podle pořadí připojení
    [...online.conns.values()].sort((a, b) => a.index - b.index)
      .forEach((c, i) => { c.index = i + 1; c.conn.send({ type: "welcome", index: c.index, color: c.color, players: lobbyPlayers() }); });
    broadcastLobby();
    return;
  }
  online.disconnected.add(entry.index);
  setStatus(`${entry.name} se odpojil. Hra pokračuje; správce může házet i za něj.`);
  if (game && game.turnIndex === entry.index && !game.busy && !game.winner) $("btnDice").disabled = false;
  if (online.currentDialog && online.currentDialog.ownerIndex === entry.index) {
    renderDialogContent(online.currentDialog.data, true,
      (i) => online.currentDialog.finish(online.currentDialog.values[i]));
  }
  broadcastState();
}
function startOnlineGame() {
  if (online.role !== "host" || online.started) return;
  const players = lobbyPlayers();
  if (players.length < 2) return;
  online.started = true;
  online.inRematchLobby = false;
  $("btnEndOnline").classList.remove("hidden");
  broadcastLobby();
  startGameWithNames(players.map((p) => p.name), players.map((p) => p.color));
  broadcastState();
}
/* Odveta: po dohrání se všichni připojení vrátí do lobby stejné místnosti
   (stejný odkaz, jména i barvy), bez nové pozvánky. Nová partie vznikne
   až tlačítkem Zahájit hru a startGameWithNames resetuje celý stav hry:
   figurky na START, pořadí tahů, štíty, stání, kurzory pravidel i dialogy.
   Globální události hra nemá. Odpojený hráč už v conns není, takže v lobby
   zmizí; zbývající se přečíslují. */
function returnToOnlineLobby() {
  if (online.role !== "host" || !online.started || !game || !game.winner) return false;
  // Zavřít dialog vítězství, pokud je ještě otevřený (klik na Nová hra).
  // Hodnota null nespustí handler „again“, takže se funkce nevolá dvakrát.
  if (online.currentDialog) online.currentDialog.finish(null);
  online.currentDialog = null;
  online.panelDialog = null;
  online.started = false;
  online.inRematchLobby = true;
  online.disconnected.clear();
  [...online.conns.values()].sort((a, b) => a.index - b.index)
    .forEach((c, i) => { c.index = i + 1; });
  // Starý objekt game záměrně necháváme doběhnout (async tah po vítězství
  // na něj ještě sahá); figurky schováme a nová partie ho nahradí čerstvým.
  $("eventModal").classList.add("hidden");
  $("pawns").innerHTML = "";
  renderPlayers();
  $("btnDice").disabled = true;
  hideAlkoMeter();
  setTurnLabel("Připravuje se hra…", null);
  $("statusText").textContent = "Čeká se na zahájení další partie.";
  $("onlineTitle").textContent = "🌐 Lobby další partie";
  $("onlineIntro").textContent = "Stejní hráči zůstávají připojení. Až budete připraveni, zahaj další partii tlačítkem níže.";
  $("onlineLobby").classList.remove("hidden");
  $("onlineWaiting").classList.add("hidden");
  $("btnEndOnline").classList.remove("hidden");
  showSetup();
  // Hostům poslat welcome s (případně přečíslovaným) indexem a lobby,
  // pak ještě broadcastLobby se started=false.
  for (const entry of online.conns.values()) {
    try {
      if (entry.conn.open) entry.conn.send({ type: "welcome", index: entry.index, color: entry.color, players: lobbyPlayers() });
    } catch (e) { /* odpojený host */ }
  }
  broadcastLobby();
  return true;
}
/* Host: návrat z dohrané partie do lobby stejné místnosti. */
function guestReturnToLobby() {
  online.started = false;
  online.dismissedWinnerDialog = null;
  game = null;
  $("eventModal").classList.add("hidden");
  $("pawns").innerHTML = "";
  renderPlayers();
  $("btnDice").disabled = true;
  hideAlkoMeter();
  setTurnLabel("Připravuje se hra…", null);
  $("statusText").textContent = "Čekáš na zahájení hry správcem…";
  $("onlineLobby").classList.remove("hidden");
  $("onlineWaiting").classList.remove("hidden");
  showSetup();
}
function endOnlineGame() {
  if (online.role !== "host") return;
  sendToGuests({ type: "ended" });
  resetOnline();
  game = null;
  hideAlkoMeter();
  renderPawns();
  renderPlayers();
  setTurnLabel("Připravuje se hra…", null);
  setStatus("Online hra byla ukončena.");
  showSetup();
}
function resetOnline() {
  try { if (online.peer) online.peer.destroy(); } catch (e) {}
  online.role = null; online.peer = null; online.hostConn = null;
  online.conns.clear(); online.disconnected.clear();
  online.started = false; online.inRematchLobby = false; online.dismissedWinnerDialog = null;
  online.currentDialog = null; online.panelDialog = null;
  hideAlkoMeter();
  $("btnEndOnline").classList.add("hidden");
  $("onlineLobby").classList.add("hidden");
  $("onlineWaiting").classList.add("hidden");
  $("onlineLinkBlock").classList.remove("hidden");
  $("onlineSteps").classList.remove("hidden");
  if (online.inviteCode) {
    $("onlineTitle").textContent = "✉️ Byl jsi pozván do hry";
    $("onlineIntro").textContent = "Správce tě pozval do online hry LOKET. Stačí se připojit a počkat na zahájení.";
  } else {
    $("onlineTitle").textContent = "🌐 Vytvoř online hru";
    $("onlineIntro").textContent = "Jako správce založíš hru a pošleš kamarádům odkaz.";
  }
  $("onlineNameLabel").classList.remove("hidden");
  $("onlineName").classList.remove("hidden");
  $("btnCreateOnline").classList.toggle("hidden", !!online.inviteCode);
  $("btnJoinOnline").classList.toggle("hidden", !online.inviteCode);
  $("btnJoinOnline").disabled = false;
  $("btnCreateOnline").disabled = false;
  $("btnStartOnline").disabled = true;
  $("btnStartOnline").classList.remove("hidden");
  online.lobbyPlayers = [];
  online.hostColor = null;
  updateRestartButtonVisibility();
  renderColorPicker();
}
function joinOnlineGame(code) {
  if (!peerAvailable() || online.peer) return;
  const joinButton = $("btnJoinOnline");
  joinButton.disabled = true;
  online.role = "guest";
  updateRestartButtonVisibility();
  online.code = code;
  online.myName = ($("onlineName").value || "").trim() || "Hráč";
  onlineStatus("Připojuju se ke hře…");
  const peer = new Peer();
  online.peer = peer;
  const failJoin = (message) => {
    if (online.peer === peer) {
      online.peer = null;
      online.hostConn = null;
      online.role = null;
    }
    try { peer.destroy(); } catch (e) {}
    joinButton.disabled = false;
    onlineStatus(message);
  };
  peer.on("open", () => {
    if (online.peer !== peer || online.role !== "guest") return;
    const conn = peer.connect("loket-" + code.toLowerCase(), { reliable: true });
    online.hostConn = conn;
    conn.on("open", () => {
      if (online.peer === peer && online.role === "guest") conn.send({ type: "hello", name: online.myName, color: myColorChosen ? myColor : null });
    });
    conn.on("data", handleHostMessage);
    conn.on("close", () => {
      if (online.role === "guest") {
        resetOnline();
        onlineStatus("Správce hru ukončil nebo se odpojil.");
        showSetup();
      }
    });
    conn.on("error", () => failJoin("Spojení se správcem se přerušilo. Zkus to znovu."));
  });
  peer.on("error", (err) => {
    if (online.peer !== peer) return;
    if (err && err.type === "peer-unavailable") failJoin("Místnost se nenašla. Zkontroluj odkaz, nebo správce hru ještě nevytvořil.");
    else failJoin("Online připojení se nepodařilo. Zkus to znovu.");
  });
}
function normalizeLobbyPlayers(players) {
  if (!Array.isArray(players)) return [];
  return players.slice(0, 4).map((p, i) => {
    if (typeof p === "string") return { name: p.slice(0, 24), color: PLAYER_COLORS[i] };
    return {
      name: String((p && p.name) || `Hráč ${i + 1}`).slice(0, 24),
      color: pawnColorHex(p && p.color) || PLAYER_COLORS[i]
    };
  });
}
function handleHostMessage(msg) {
  if (!msg || typeof msg !== "object") return;
  if (msg.type === "welcome") {
    online.myIndex = msg.index;
    online.lobbyPlayers = normalizeLobbyPlayers(msg.players);
    online.lobbyNames = online.lobbyPlayers.map((p) => p.name);
    const assigned = pawnColorHex(msg.color) ||
      (online.lobbyPlayers[msg.index] && online.lobbyPlayers[msg.index].color);
    if (assigned) { myColor = assigned; myColorChosen = true; }
    guestReturnToLobby();
    $("onlineTitle").textContent = "✉️ Byl jsi pozván do hry";
    $("onlineIntro").textContent = "Jsi připojený. Teď už jen počkej, než správce hru zahájí.";
    $("onlineSteps").classList.add("hidden");
    $("onlineNameLabel").classList.add("hidden");
    $("onlineName").classList.add("hidden");
    $("btnJoinOnline").classList.add("hidden");
    $("onlineLobby").classList.remove("hidden");
    $("onlineWaiting").classList.remove("hidden");
    $("onlineLinkBlock").classList.add("hidden");
    $("btnStartOnline").classList.add("hidden");
    $("onlineLink").value = location.href;
    renderLobby();
    onlineStatus("Čekáš na zahájení hry správcem…");
  } else if (msg.type === "lobby") {
    online.lobbyPlayers = normalizeLobbyPlayers(msg.players);
    online.lobbyNames = online.lobbyPlayers.map((p) => p.name);
    const mine = online.lobbyPlayers[online.myIndex];
    if (mine && pawnColorHex(mine.color)) { myColor = mine.color; myColorChosen = true; }
    if (!msg.started) guestReturnToLobby();
    renderLobby();
    if (!msg.started) onlineStatus("Čekáš na zahájení hry správcem…");
  } else if (msg.type === "state") {
    if (!Array.isArray(msg.players) || msg.players.length < 2 || msg.players.length > 4 ||
        !Number.isInteger(msg.turnIndex) || msg.turnIndex < 0 || msg.turnIndex >= msg.players.length ||
        msg.players.some((p) => !p || typeof p.name !== "string" || p.name.length > 80 || !tileById(p.tileId) ||
          (p.beers !== undefined && (!Number.isInteger(p.beers) || p.beers < 0 || p.beers > 999))) ||
        typeof msg.turnLabel !== "string" || typeof msg.status !== "string" || typeof msg.diceFace !== "string" ||
        (msg.winner !== null && typeof msg.winner !== "string") ||
        (msg.dialog && (!Number.isInteger(msg.dialog.ownerIndex) || msg.dialog.ownerIndex < 0 || msg.dialog.ownerIndex >= msg.players.length ||
          !Array.isArray(msg.dialog.actions) || msg.dialog.actions.some((a) => !a || typeof a.label !== "string" ||
            (a.color !== null && a.color !== undefined && (typeof a.color !== "string" || !/^#[0-9a-f]{6}$/i.test(a.color)))) ||
          (msg.dialog.rows !== null && msg.dialog.rows !== undefined &&
            (!Array.isArray(msg.dialog.rows) || msg.dialog.rows.some((row) => !row || typeof row.condition !== "string" || typeof row.label !== "string")))))) return;
    online.started = true;
    applyState(msg);
  } else if (msg.type === "diceAnim") {
    animateDice(msg.value);
  } else if (msg.type === "reject") {
    onlineStatus(msg.reason || "Připojení bylo odmítnuto.");
  } else if (msg.type === "ended") {
    resetOnline();
    game = null;
    hideAlkoMeter();
    renderPawns();
    renderPlayers();
    setTurnLabel("Připravuje se hra…", null);
    setStatus("Správce ukončil hru.");
    showSetup();
    onlineStatus("Správce ukončil hru.");
  }
}
function initOnlineUi() {
  renderColorPicker();
  $("btnCreateOnline").addEventListener("click", createOnlineGame);
  $("btnStartOnline").addEventListener("click", startOnlineGame);
  $("btnEndOnline").addEventListener("click", endOnlineGame);
  $("btnCopyLink").addEventListener("click", async () => {
    const link = $("onlineLink").value;
    try { await navigator.clipboard.writeText(link); onlineStatus("Odkaz zkopírován. Pošli ho spoluhráčům."); }
    catch (e) { $("onlineLink").select(); onlineStatus("Odkaz označ a zkopíruj ručně (Ctrl+C)."); }
  });
  const m = location.hash.match(/mistnost=([A-Za-z0-9-]+)/);
  if (m) {
    online.inviteCode = m[1].toUpperCase();
    $("onlineName").value = "Další hráč (naplavenina)";
    $("onlineTitle").textContent = "✉️ Byl jsi pozván do hry";
    $("onlineIntro").textContent = "Správce tě pozval do online hry LOKET. Stačí se připojit a počkat na zahájení.";
    $("onlineSteps").innerHTML = "<li>Napiš své jméno.</li>" +
      "<li>Klikni na <strong>Připojit se ke hře</strong>.</li>" +
      "<li>Počkej v lobby, až správce hru zahájí.</li>";
    $("btnCreateOnline").classList.add("hidden");
    $("btnJoinOnline").classList.remove("hidden");
    $("btnJoinOnline").addEventListener("click", () => joinOnlineGame(online.inviteCode));
  }
  updateRestartButtonVisibility();
}

/* ---------- start ---------- */

$("btnRestart").addEventListener("click", () => {
  if (!testMode && (online.role === "guest" || online.inviteCode)) return;
  if (testMode) { stopTestMode(); return; }
  if (online.role === "guest") { setStatus("Hru může ukončit nebo restartovat jen správce."); return; }
  // Po dohrání: Nová hra = odveta se stejnými hráči v lobby stejné místnosti.
  if (online.role === "host" && online.started && game && game.winner) { returnToOnlineLobby(); return; }
  if (online.role === "host" && online.started && game && game.lastCall) { setStatus("Nejdřív se musí dohrát poslední objednávka – pak půjde založit další partii."); return; }
  if (online.role === "host" && online.started) { setStatus("Online hru ukončíš tlačítkem Ukončit hru. Další partii se stejnými hráči založíš po dohrání."); return; }
  if (online.role === "host" && online.inRematchLobby) { onlineStatus("Další partii zahájíš tlačítkem Zahájit hru. Místnost ukončíš tlačítkem Ukončit hru."); return; }
  if (online.role === "host" && !online.started) resetOnline();
  if (game && !game.winner && game.busy) return;
  showSetup();
});
$("btnDice").addEventListener("click", () => {
  if ($("btnDice").disabled) return;
  if (online.role === "guest") {
    if (online.hostConn && online.hostConn.open) online.hostConn.send({ type: "dice" });
    return;
  }
  void onDice();
});

initOnlineUi();
loadBoard().catch((err) => {
  console.error(err);
  setStatus("Nepodařilo se načíst hru. Zkontroluj, že běží přes webový server (ne přímo ze souboru).");
});
