'use strict';
const AVATARS = ['🐼','🦊','🐸','🐵','🦁','🐯','🐰','🐨','🦄','🐙','🦉','🐺'];
const QUESTION_MS = 15000;
const BOARD_MS = 5000;
const PEER_PREFIX = 'erik-kuis-';
const ICE_CONFIG = {
  config: {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'turn:openrelay.metered.ca:80', username: 'openrelayproject', credential: 'openrelayproject' },
      { urls: 'turn:openrelay.metered.ca:443', username: 'openrelayproject', credential: 'openrelayproject' },
      { urls: 'turn:openrelay.metered.ca:443?transport=tcp', username: 'openrelayproject', credential: 'openrelayproject' }
    ]
  }
};
const MAX_PLAYERS = 20;

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const cleanName = n => (String(n || '').trim().slice(0, 20) || 'Pemain');
const cleanAvatar = a => AVATARS.includes(a) ? a : AVATARS[0];
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

let selectedAvatar = AVATARS[0];
let peer = null;
let hostConn = null; // guest -> host connection
let isHost = false;
let myId = null;
let roomCode = null;
let state = null; // last rendered state (host keeps authoritative room in `room`)
let room = null; // host only
let renderTick = null;
let lastQuestionIndex = -1;

function showErr(msg) {
  const e = $('err');
  e.textContent = msg || '';
  e.style.display = msg ? 'block' : 'none';
}

function renderAvatars() {
  $('avatars').innerHTML = AVATARS.map(a => '<button type="button" class="ava' + (a === selectedAvatar ? ' sel' : '') + '" data-ava="' + a + '">' + a + '</button>').join('');
  document.querySelectorAll('.ava').forEach(b => b.onclick = () => { selectedAvatar = b.dataset.ava; renderAvatars(); });
}
renderAvatars();

function renderCategories() {
  const sel = $('category');
  sel.innerHTML = '<option value="all">Campuran (semua kategori)</option>' +
    BANK.categories.map(c => '<option value="' + esc(c.id) + '">' + esc(c.name) + ' (' + c.question_count + ' soal)</option>').join('');
  $('bankInfo').textContent = BANK.questions.length + ' soal, ' + BANK.categories.length + ' kategori';
}
renderCategories();

const params = new URLSearchParams(location.search);
if (params.get('join')) {
  $('joinBox').style.display = 'block';
  $('joinCode').value = params.get('join').toUpperCase();
}

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function pickQuestions(categoryId, count) {
  const pool = categoryId === 'all' ? BANK.questions : BANK.questions.filter(q => q.category_id === categoryId);
  return shuffle(pool).slice(0, Math.min(count, pool.length)).map(q => {
    const order = shuffle([0, 1, 2, 3]);
    return {
      text: q.question,
      choices: order.map(i => q.options[i]),
      correct: order.indexOf(q.correct_index),
      category: (BANK.categories.find(c => c.id === q.category_id) || {}).name || ''
    };
  });
}

function newCode() {
  const letters = 'ABCDEFGHJKMNPQRSTUVWXYZ';
  let c = '';
  for (let i = 0; i < 4; i++) c += letters[Math.floor(Math.random() * letters.length)];
  return c;
}

// ---------- Host ----------
function hostSnapshot() {
  const q = room.questions[room.qIndex] || null;
  const players = room.players.map(p => ({
    id: p.id, name: p.name, avatar: p.avatar, score: p.score, lastGain: p.lastGain,
    answered: p.answered, connected: p.connected, isHost: p.id === room.hostId
  }));
  return {
    code: room.code,
    phase: room.phase,
    hostId: room.hostId,
    categoryName: room.categoryName,
    players,
    board: [...players].sort((a, b) => b.score - a.score),
    question: q && room.phase !== 'lobby' ? {
      index: room.qIndex, total: room.questions.length, text: q.text, choices: q.choices,
      category: q.category, correct: room.phase === 'question' ? null : q.correct,
      endsAt: room.endsAt, durationMs: QUESTION_MS
    } : null,
    answeredCount: room.players.filter(p => p.answered).length
  };
}

function broadcast() {
  const snap = hostSnapshot();
  state = snap;
  render(snap);
  room.players.forEach(p => {
    if (p.conn && p.conn.open) p.conn.send({ type: 'state', state: snap, you: p.id });
  });
}

function hostTimer(fn, ms) {
  if (room.timer) clearTimeout(room.timer);
  room.timer = setTimeout(fn, ms);
}

function startQuestion() {
  room.phase = 'question';
  room.answers = new Map();
  room.players.forEach(p => { p.answered = !p.connected; p.lastGain = 0; });
  room.endsAt = Date.now() + QUESTION_MS;
  hostTimer(finishQuestion, QUESTION_MS);
  broadcast();
  if (room.players.every(p => p.answered)) finishQuestion();
}

function finishQuestion() {
  if (!room || room.phase !== 'question') return;
  if (room.timer) clearTimeout(room.timer);
  const q = room.questions[room.qIndex];
  room.players.forEach(p => {
    const a = room.answers.get(p.id);
    if (a && a.choice === q.correct) {
      const ratio = Math.max(0, Math.min(1, (room.endsAt - a.at) / QUESTION_MS));
      p.lastGain = Math.min(110, Math.round(50 + 60 * ratio));
    } else p.lastGain = 0;
    p.score += p.lastGain;
  });
  room.phase = 'board';
  room.endsAt = Date.now() + BOARD_MS;
  hostTimer(nextStep, BOARD_MS);
  broadcast();
}

function nextStep() {
  if (!room) return;
  if (room.timer) clearTimeout(room.timer);
  if (room.qIndex + 1 >= room.questions.length) {
    room.phase = 'podium';
    room.endsAt = null;
    broadcast();
  } else {
    room.qIndex += 1;
    startQuestion();
  }
}

function hostStartGame() {
  room.questions = pickQuestions(room.categoryId, room.count);
  room.qIndex = 0;
  room.players.forEach(p => { p.score = 0; p.lastGain = 0; });
  startQuestion();
}

function hostRematch() {
  if (room.timer) clearTimeout(room.timer);
  room.phase = 'lobby';
  room.qIndex = 0;
  room.endsAt = null;
  room.players.forEach(p => { p.score = 0; p.lastGain = 0; p.answered = false; });
  broadcast();
}

function createRoom() {
  if (typeof Peer === 'undefined') { showErr('Koneksi multiplayer gagal dimuat. Cek internet lalu refresh.'); return; }
  roomCode = newCode();
  myId = uid();
  isHost = true;
  const categoryId = $('category').value;
  room = {
    code: roomCode,
    hostId: myId,
    categoryId,
    categoryName: categoryId === 'all' ? 'Campuran' : (BANK.categories.find(c => c.id === categoryId) || {}).name || '',
    count: Number($('count').value || 10),
    players: [{ id: myId, name: cleanName($('name').value), avatar: selectedAvatar, score: 0, lastGain: 0, answered: false, connected: true, conn: null }],
    phase: 'lobby', qIndex: 0, questions: [], answers: new Map(), endsAt: null, timer: null
  };
  peer = new Peer(PEER_PREFIX + roomCode, ICE_CONFIG);
  peer.on('open', () => { showErr(''); enterGame(); broadcast(); });
  peer.on('disconnected', () => { try { peer.reconnect(); } catch (e) {} });
  peer.on('error', err => {
    if (err.type === 'unavailable-id') { try { peer.destroy(); } catch (e) {} createRoom(); }
    else showErr('Gagal membuat room: ' + err.type + '. Coba lagi.');
  });
  peer.on('connection', conn => {
    conn.on('data', data => {
      if (!data || typeof data !== 'object') return;
      if (data.type === 'join') {
        if (room.players.length >= MAX_PLAYERS) { conn.send({ type: 'error', message: 'Room sudah penuh.' }); return; }
        const player = { id: uid(), name: cleanName(data.name), avatar: cleanAvatar(data.avatar), score: 0, lastGain: 0, answered: room.phase !== 'lobby', connected: true, conn };
        conn._playerId = player.id;
        room.players.push(player);
        broadcast();
      } else if (data.type === 'answer') {
        const player = room.players.find(p => p.id === conn._playerId);
        if (player && room.phase === 'question' && !player.answered) {
          const choice = Number(data.choice);
          if (choice >= 0 && choice < 4) {
            player.answered = true;
            room.answers.set(player.id, { choice, at: Date.now() });
            if (room.players.every(p => p.answered)) finishQuestion(); else broadcast();
          }
        }
      }
    });
    conn.on('close', () => {
      const player = room.players.find(p => p.id === conn._playerId);
      if (!player) return;
      player.connected = false;
      if (room.phase === 'lobby') room.players = room.players.filter(p => p.id !== player.id);
      else if (room.phase === 'question' && !player.answered) {
        player.answered = true;
        if (room.players.every(p => p.answered)) { finishQuestion(); return; }
      }
      broadcast();
    });
  });
}

// ---------- Guest ----------
function joinRoom() {
  if (typeof Peer === 'undefined') { showErr('Koneksi multiplayer gagal dimuat. Cek internet lalu refresh.'); return; }
  roomCode = $('joinCode').value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
  $('joinCode').value = roomCode;
  if (roomCode.length !== 4) { showErr('Kode room harus 4 huruf.'); return; }
  isHost = false;
  let attempts = 0;
  const MAX_ATTEMPTS = 8;
  let joined = false;

  function failFinal() {
    showErr('Room tidak ditemukan atau host sudah menutup room. Pastikan host masih membuka lobby dengan kode ' + roomCode + ', lalu coba Gabung lagi.');
  }

  function attempt() {
    attempts += 1;
    showErr('Menghubungkan ke room ' + roomCode + '… (percobaan ' + attempts + ')');
    if (peer) { try { peer.destroy(); } catch (e) {} }
    peer = new Peer(undefined, ICE_CONFIG);
    const attemptTimer = setTimeout(() => { if (!joined) retry(); }, 7000);
    peer.on('open', () => {
      hostConn = peer.connect(PEER_PREFIX + roomCode, { reliable: true });
      hostConn.on('open', () => {
        joined = true;
        clearTimeout(attemptTimer);
        hostConn.send({ type: 'join', name: cleanName($('name').value), avatar: selectedAvatar });
        showErr('');
        enterGame();
      });
      hostConn.on('data', data => {
        if (!data || typeof data !== 'object') return;
        if (data.type === 'state') { myId = data.you; state = data.state; render(state); }
        else if (data.type === 'error') showErr(data.message);
      });
      hostConn.on('close', () => { if (joined) showErr('Koneksi ke host terputus. Host mungkin menutup room.'); });
      hostConn.on('error', () => { if (!joined) retry(); });
    });
    peer.on('disconnected', () => { try { peer.reconnect(); } catch (e) {} });
    peer.on('error', err => {
      if (joined) return;
      if (err.type === 'peer-unavailable' || err.type === 'network' || err.type === 'server-error' || err.type === 'socket-error' || err.type === 'socket-closed') retry();
      else failFinal();
    });
  }

  function retry() {
    if (joined) return;
    if (attempts >= MAX_ATTEMPTS) { failFinal(); return; }
    setTimeout(attempt, 1500);
  }

  attempt();
}

function enterGame() {
  $('home').style.display = 'none';
  $('game').style.display = 'block';
  if (renderTick) clearInterval(renderTick);
  renderTick = setInterval(() => { if (state) render(state); }, 500);
}

// ---------- Render ----------
function qrHtml(code) {
  const joinUrl = location.origin + location.pathname + '?join=' + code;
  let qr = '';
  try {
    const q = qrcode(0, 'M');
    q.addData(joinUrl);
    q.make();
    qr = '<div class="qr">' + q.createSvgTag({ cellSize: 6, margin: 8, scalable: true }) + '</div>';
  } catch (e) {
    qr = '<p class="center muted">QR tidak bisa dibuat. Teman bisa buka alamat di bawah lalu masukkan kode.</p>';
  }
  return qr + '<p class="joinurl">' + esc(joinUrl) + '</p>';
}

function playersHtml(s) {
  return '<div class="players">' + s.players.map(p =>
    '<div class="player"><div class="face">' + esc(p.avatar) + '</div><div class="nm">' + esc(p.name) + '</div>' +
    (p.isHost ? '<span class="tag">HOST</span>' : '') + (p.id === myId ? '<span class="tag">KAMU</span>' : '') +
    (p.connected === false ? '<span class="tag">OFFLINE</span>' : '') +
    '<div class="muted">' + p.score + ' poin</div></div>'
  ).join('') + '</div>';
}

function boardHtml(s) {
  return '<table><tr><th>#</th><th>Pemain</th><th>Skor</th><th>Soal ini</th></tr>' +
    s.board.map((p, i) => '<tr><td>' + (i + 1) + '</td><td>' + esc(p.avatar) + ' ' + esc(p.name) + (p.id === myId ? ' (kamu)' : '') + '</td><td><b>' + p.score + '</b></td><td class="gain">' + (p.lastGain ? '+' + p.lastGain : '0') + '</td></tr>').join('') +
    '</table>';
}

function render(s) {
  if (!s) return;
  let html = '';
  if (s.phase === 'lobby') {
    html += '<div class="card center"><div class="muted">Kode room • ' + esc(s.categoryName) + '</div><div class="bigcode">' + esc(s.code) + '</div>' +
      '<p class="muted">Teman scan QR ini buat langsung join:</p>' + qrHtml(s.code) + '</div>';
    html += '<div class="card"><h2>Pemain yang sudah join (' + s.players.length + ')</h2>' + playersHtml(s) +
      (isHost ? '<button class="primary" id="btnStart">Mulai Kuis</button>' : '<p class="muted center">Menunggu host memulai kuis…</p>') + '</div>';
  }
  if (s.phase === 'question' && s.question) {
    if (s.question.index !== lastQuestionIndex) lastQuestionIndex = s.question.index;
    const remain = Math.max(0, s.question.endsAt - Date.now());
    const pct = Math.max(0, Math.min(100, remain / s.question.durationMs * 100));
    const me = s.players.find(p => p.id === myId);
    html += '<div class="card"><div class="muted">Soal ' + (s.question.index + 1) + ' dari ' + s.question.total + ' • ' + esc(s.question.category) + ' • Sudah jawab: ' + s.answeredCount + '/' + s.players.length + '</div>' +
      '<h2>' + esc(s.question.text) + '</h2><div class="timerbar"><div class="timerfill" style="width:' + pct + '%"></div></div>' +
      '<p class="muted">Sisa waktu: ' + Math.ceil(remain / 1000) + ' detik • Poin maks 110, makin cepat makin besar.</p>' +
      '<div class="choices">' + s.question.choices.map((c, i) =>
        '<button class="choice" data-choice="' + i + '"' + (me && me.answered ? ' disabled' : '') + '>' + esc(c) + '</button>'
      ).join('') + '</div>' +
      (me && me.answered ? '<p class="center"><b>Jawaban terkunci. Menunggu pemain lain…</b></p>' : '') +
      (isHost ? '<button class="ghost" id="btnNext">Selesaikan Soal Sekarang</button>' : '') + '</div>';
  }
  if (s.phase === 'board' && s.question) {
    const remain = Math.max(0, s.question.endsAt - Date.now());
    html += '<div class="card"><h2>Leaderboard</h2><p>Jawaban benar: <b>' + esc(s.question.choices[s.question.correct]) + '</b></p>' +
      boardHtml(s) + '<p class="muted center">Soal berikutnya otomatis mulai dalam ' + Math.ceil(remain / 1000) + ' detik…</p>' +
      (isHost ? '<button class="ghost" id="btnNext">Lanjut Sekarang</button>' : '') + '</div>';
  }
  if (s.phase === 'podium') {
    const top = s.board.slice(0, 3);
    const order = [top[1], top[0], top[2]].filter(Boolean);
    html += '<div class="card"><h2 class="center">🏆 Hasil Akhir</h2><div class="podium">' +
      order.map(p => {
        const rank = s.board.indexOf(p) + 1;
        return '<div class="pod' + (rank === 1 ? ' first' : '') + '"><div style="font-size:42px">' + esc(p.avatar) + '</div><div><b>' + esc(p.name) + '</b></div><div>' + p.score + ' poin</div><div class="muted">Juara ' + rank + '</div></div>';
      }).join('') + '</div>' + boardHtml(s) +
      (isHost ? '<button class="primary" id="btnRematch">Main Lagi</button>' : '<p class="muted center">Menunggu host…</p>') + '</div>';
  }
  $('game').innerHTML = html;

  const startBtn = $('btnStart');
  if (startBtn) startBtn.onclick = () => hostStartGame();
  const nextBtn = $('btnNext');
  if (nextBtn) nextBtn.onclick = () => { if (state.phase === 'question') finishQuestion(); else nextStep(); };
  const rematchBtn = $('btnRematch');
  if (rematchBtn) rematchBtn.onclick = () => hostRematch();
  document.querySelectorAll('.choice').forEach(b => b.onclick = () => {
    const choice = Number(b.dataset.choice);
    document.querySelectorAll('.choice').forEach(x => x.disabled = true);
    if (isHost) {
      const me = room.players.find(p => p.id === myId);
      if (me && room.phase === 'question' && !me.answered) {
        me.answered = true;
        room.answers.set(me.id, { choice, at: Date.now() });
        if (room.players.every(p => p.answered)) finishQuestion(); else broadcast();
      }
    } else if (hostConn && hostConn.open) {
      hostConn.send({ type: 'answer', choice });
    }
  });
}

$('btnCreate').onclick = createRoom;
$('btnShowJoin').onclick = () => { $('joinBox').style.display = 'block'; $('joinCode').focus(); };
$('btnJoin').onclick = joinRoom;
