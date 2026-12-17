(() => {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
  };

  const S = {
    ws: null,
    retry: 0,
    status: 'idle', // idle | searching | chat | ended
    gender: store.get('gender', null),
    want: store.get('want', null),
    region: store.get('region', 'bd'),
    log: [],            // local copy of this chat, for "Save chat"
    own: new Map(),     // id -> meta element for own messages
    pendingSeen: 0,
    typingSentAt: 0,
    typingHide: null,
    hasSent: false,
  };

  const ICEBREAKERS = [
    'Hi! How is your day going?',
    'What kind of music do you like?',
    'Tea or coffee?',
    'What is your dream trip?',
    'Last movie you really enjoyed?',
    'What makes you laugh the most?',
  ];

  // ---------- helpers ----------
  const views = { home: $('#v-home'), rules: $('#v-rules'), chat: $('#v-chat') };
  function show(name) {
    for (const [k, el] of Object.entries(views)) el.classList.toggle('active', k === name);
    if (name === 'rules') updateRules();
  }
  let toastTimer;
  function toast(text) {
    const t = $('#toast');
    t.textContent = text;
    t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hidden'), 2800);
  }

  // ---------- theme ----------
  const applyTheme = (t) => { document.documentElement.dataset.theme = t; $('meta[name="theme-color"]').content = t === 'dark' ? '#0b1512' : '#eef5f1'; };
  applyTheme(store.get('theme', matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'));
  $('#themeBtn').onclick = () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    store.set('theme', next);
  };

  // ---------- websocket ----------
  function connect() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    S.ws = ws;
    ws.onopen = () => { S.retry = 0; };
    ws.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch { return; } onServer(m); };
    ws.onclose = () => {
      if (S.status === 'searching' || S.status === 'chat') endChat('Connection lost.');
      setTimeout(connect, Math.min(1000 * 2 ** S.retry++, 10000));
    };
  }
  const send = (o) => { if (S.ws && S.ws.readyState === 1) { S.ws.send(JSON.stringify(o)); return true; } return false; };

  function onServer(m) {
    switch (m.t) {
      case 'online':
        $$('.online-n').forEach((el) => { el.textContent = m.n.toLocaleString('en-US'); });
        break;
      case 'waiting':
        setSearching(true);
        break;
      case 'matched':
        onMatched(m.partner);
        break;
      case 'msg':
        hideTyping();
        addMessage(m.text, false, m.id);
        S.log.push({ me: false, text: m.text, ts: Date.now() });
        S.pendingSeen = m.id;
        if (!document.hidden) flushSeen();
        break;
      case 'sent':
        addMessage(m.text, true, m.id, m.changed);
        S.log.push({ me: true, text: m.text, ts: Date.now() });
        break;
      case 'typing':
        m.on ? showTyping() : hideTyping();
        break;
      case 'seen':
        markSeen(m.id);
        break;
      case 'partner_left':
        endChat('Stranger left the chat.');
        break;
      case 'warn':
        addSystem(`Abusive words are removed automatically. Warning ${m.strikes}/${m.max}.`, 'warn');
        break;
      case 'kicked':
        endChat(`Disconnected for repeated abusive language. You can chat again in ${m.seconds} seconds.`);
        break;
      case 'blocked':
        toast(`Please wait ${m.seconds}s before chatting again.`);
        S.status = 'idle';
        show('home');
        break;
      case 'reported':
        toast('Report sent. Thank you.');
        endChat('You reported this chat.');
        break;
      case 'toast':
        toast(m.text);
        break;
    }
  }

  // ---------- rules / preferences ----------
  function setSeg(id, value) {
    $$(`#${id} button`).forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === value)));
  }
  function updateRules() {
    setSeg('segMe', S.gender);
    setSeg('segWant', S.want);
    setSeg('segRegion', S.region);
    const ready = S.gender && S.want && $('#agree').checked;
    $('#goBtn').disabled = !ready;
    $('#rulesHint').textContent = !S.gender || !S.want
      ? 'Pick who you are and who you want to meet.'
      : !$('#agree').checked ? 'Tick the box to continue.' : '';
  }
  $('#segMe').onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    S.gender = b.dataset.v;
    if (!S.want || S.want !== 'any') S.want = S.gender === 'male' ? 'female' : 'male'; // sensible default
    store.set('gender', S.gender); store.set('want', S.want);
    updateRules();
  };
  $('#segWant').onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    S.want = b.dataset.v; store.set('want', S.want); updateRules();
  };
  $('#segRegion').onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    S.region = b.dataset.v; store.set('region', S.region); updateRules();
  };
  $('#agree').onchange = updateRules;
  $('#startBtn').onclick = () => show('rules');
  $('#rulesBack').onclick = () => show('home');
  $('#goBtn').onclick = startSearch;

  // ---------- chat ----------
  const msgs = $('#msgs');
  const scrollDown = () => { msgs.scrollTop = msgs.scrollHeight; };

  function clearChat() {
    msgs.innerHTML = '';
    S.log = [];
    S.own.clear();
    S.hasSent = false;
    S.pendingSeen = 0;
    hideTyping();
    $('#ended').classList.add('hidden');
    $('#icebreakers').classList.add('hidden');
    $('#chatTitle').textContent = 'Looking for a stranger…';
    $('#partnerChip').innerHTML = '';
  }
  function setSearching(on) {
    $('#searching').classList.toggle('hidden', !on);
    $('#nextBtn').disabled = on;
    if (on) { S.status = 'searching'; $('#input').disabled = true; $('#sendBtn').disabled = true; }
  }
  function startSearch() {
    if (!S.gender || !S.want) { show('rules'); return; }
    clearChat();
    show('chat');
    S.status = 'searching';
    setSearching(true);
    if (!send({ t: 'join', gender: S.gender, want: S.want, region: S.region })) {
      toast('Connecting… try again in a moment.');
      S.status = 'idle'; show('rules');
    }
  }
  function onMatched(partner) {
    S.status = 'chat';
    setSearching(false);
    msgs.innerHTML = '';
    const ok = document.createElement('div'); ok.className = 'sys ok'; ok.textContent = 'Connected';
    msgs.append(ok);
    addSystem('You are now chatting with a stranger. Say hi!');
    const tip = document.createElement('div'); tip.className = 'tipbox';
    tip.textContent = 'Tip: never share your phone number or home address, and never agree to meet a stranger alone.';
    msgs.append(tip);
    const g = partner && partner.gender;
    $('#chatTitle').textContent = 'Chatting with a stranger';
    $('#partnerChip').innerHTML = g ? `<span class="chip ${g}">${g === 'female' ? 'Female' : 'Male'}</span>` : '';
    const input = $('#input');
    input.disabled = false; $('#sendBtn').disabled = false; input.focus();
    renderIcebreakers();
  }
  function renderIcebreakers() {
    const box = $('#icebreakers');
    box.innerHTML = '';
    [...ICEBREAKERS].sort(() => Math.random() - .5).slice(0, 4).forEach((t) => {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = t;
      b.onclick = () => { $('#input').value = t; $('#input').focus(); };
      box.append(b);
    });
    box.classList.remove('hidden');
  }
  function addSystem(text, cls = '') {
    const d = document.createElement('div'); d.className = 'sys ' + cls; d.textContent = text;
    msgs.append(d); scrollDown();
  }
  function addMessage(text, mine, id, changed) {
    const row = document.createElement('div'); row.className = 'row ' + (mine ? 'me' : 'them');
    const b = document.createElement('div'); b.className = 'bubble'; b.textContent = text;
    const meta = document.createElement('div'); meta.className = 'meta';
    row.append(b, meta);
    if (mine) {
      S.own.set(id, meta);
      if (changed) { meta.classList.add('cut'); meta.textContent = 'Some words were removed.'; }
      if (!S.hasSent) { S.hasSent = true; $('#icebreakers').classList.add('hidden'); }
    }
    msgs.append(row); scrollDown();
  }
  function markSeen(id) {
    // show "Seen" only under the latest seen message of mine
    let latest = 0;
    for (const k of S.own.keys()) if (k <= id && k > latest) latest = k;
    for (const [k, meta] of S.own) {
      if (meta.classList.contains('seen')) { meta.classList.remove('seen'); if (!meta.classList.contains('cut')) meta.textContent = ''; }
      if (k === latest && !meta.classList.contains('cut')) { meta.classList.add('seen'); meta.textContent = 'Seen'; }
    }
  }
  function flushSeen() { if (S.pendingSeen) { send({ t: 'seen', id: S.pendingSeen }); S.pendingSeen = 0; } }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && S.status === 'chat') flushSeen(); });

  function showTyping() {
    $('#typing').classList.remove('hidden'); scrollDown();
    clearTimeout(S.typingHide);
    S.typingHide = setTimeout(hideTyping, 4000);
  }
  function hideTyping() { $('#typing').classList.add('hidden'); clearTimeout(S.typingHide); }

  function endChat(text) {
    if (S.status === 'ended') return;
    S.status = 'ended';
    setSearching(false);
    $('#nextBtn').disabled = false;
    hideTyping();
    $('#icebreakers').classList.add('hidden');
    $('#input').disabled = true; $('#sendBtn').disabled = true;
    addSystem(text, 'bad');
    $('#ended').classList.remove('hidden');
    $('#endSave').classList.toggle('hidden', S.log.length === 0);
    $('#chatTitle').textContent = 'Chat ended';
    $('#partnerChip').innerHTML = '';
    scrollDown();
  }

  // composer
  $('#form').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('#input');
    const text = input.value.trim();
    if (!text || S.status !== 'chat') return;
    send({ t: 'msg', text, cid: Date.now() });
    input.value = '';
    send({ t: 'typing', on: false });
    input.focus();
  });
  $('#input').addEventListener('input', () => {
    const now = Date.now();
    if (S.status === 'chat' && now - S.typingSentAt > 2000) { S.typingSentAt = now; send({ t: 'typing', on: true }); }
  });

  $('#nextBtn').onclick = startSearch;
  $('#endNew').onclick = startSearch;
  $('#cancelBtn').onclick = () => { send({ t: 'cancel' }); S.status = 'idle'; show('home'); };
  $('#endHome').onclick = () => { send({ t: 'leave' }); S.status = 'idle'; show('home'); };
  $('#endSave').onclick = saveChat;

  function saveChat() {
    const lines = S.log.map((m) => `${new Date(m.ts).toLocaleTimeString()}  ${m.me ? 'You' : 'Stranger'}: ${m.text}`);
    const blob = new Blob(['Two strangers to one - saved chat\n\n' + lines.join('\n') + '\n'], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `chat-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.txt`;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    toast('Chat saved on this phone.');
  }

  // menu + report
  const menu = $('#menu');
  $('#menuBtn').onclick = (e) => { e.stopPropagation(); menu.classList.toggle('hidden'); };
  document.addEventListener('click', () => menu.classList.add('hidden'));
  $('#menuLeave').onclick = () => {
    send({ t: 'leave' });
    S.status = 'idle';
    show('home');
  };
  $('#menuReport').onclick = () => {
    if (S.log.length === 0 && S.status !== 'chat' && S.status !== 'ended') { toast('Nothing to report.'); return; }
    $('#reportModal').classList.remove('hidden');
  };
  $('#repCancel').onclick = () => $('#reportModal').classList.add('hidden');
  $('#reportModal').onclick = (e) => { if (e.target.id === 'reportModal') e.currentTarget.classList.add('hidden'); };
  $('#repOpts').onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    send({ t: 'report', reason: b.dataset.v });
    $('#reportModal').classList.add('hidden');
  };

  // go
  connect();
})();
