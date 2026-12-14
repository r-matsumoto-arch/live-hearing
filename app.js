/* app.js — 会話（GPT-Live / WebRTC）、ライブ下書き、資料生成の制御 */
(function () {
  'use strict';
  var CFG = window.APP_CONFIG || {};
  var $ = function (s) { return document.querySelector(s); };
  var ASPECTS = LH.ASPECTS;

  var S = {
    email: '',
    pc: null, dc: null, mic: null, ready: false, sessionId: null, closing: false, muted: false,
    bubbles: [], cur: { user: null, ai: null }, seq: 0,
    draft: null, draftBusy: false, lastDraftAt: 0, newUserChars: 0, lastUserAt: 0, draftAt: 0,
    final: null, gen: { running: false, stage: 'live' }, usageSec: 0, startedAt: 0,
    view: 'slides', sceneSig: [], thumbs: [], audioCtx: null
  };

  // ---------------- 共通 ----------------
  function toast(msg, ms) {
    var t = $('#toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toast._t); toast._t = setTimeout(function () { t.hidden = true; }, ms || 4200);
  }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function today() { var d = new Date(); return d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日'; }
  function hhmm(d) { d = d || new Date(); return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2); }
  function store(k, v) { try { if (v === undefined) return JSON.parse(localStorage.getItem(k) || 'null'); if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch (e) { return null; } }

  // ---------------- サーバー（GAS）との接続 ----------------
  // TBM限定のGASを見えない窓（iframe）で読み込み、MessageChannel 経由で google.script.run を呼ぶ。
  // GoogleにTBMアカウントでログインしていれば、GAS側で本人（メール）が確認される。
  var B = { port: null, seq: 0, pending: {}, ready: null };
  function connectBridge() {
    if (B.ready) return B.ready;
    B.ready = new Promise(function (resolve, reject) {
      if (!CFG.GAS_URL) { reject(new Error('GASのURLが未設定です')); return; }
      var ifr = document.createElement('iframe');
      ifr.src = CFG.GAS_URL + '?mode=bridge';
      ifr.title = 'サーバー接続'; ifr.setAttribute('aria-hidden', 'true');
      ifr.style.cssText = 'position:absolute;width:1px;height:1px;border:0;left:-9999px;top:0';
      var timer = setTimeout(function () { window.removeEventListener('message', onMsg); reject(new Error('TIMEOUT')); }, 20000);
      function onMsg(ev) {
        var host = ''; try { host = new URL(ev.origin).hostname; } catch (e) { return; }
        if (!/(^|\.)googleusercontent\.com$/.test(host)) return;
        var d = ev.data;
        if (!d || d.__lh !== 'ready' || !ev.ports || !ev.ports[0]) return;
        clearTimeout(timer); window.removeEventListener('message', onMsg);
        if (!d.allowed) { reject(new Error('DENIED:' + (d.email || ''))); return; }
        B.port = ev.ports[0];
        B.port.onmessage = function (m) {
          var r = m.data || {}, p = B.pending[r.id];
          if (!p) return;
          delete B.pending[r.id]; clearTimeout(p.t);
          if (r.ok) p.resolve(r.data); else p.reject(new Error(String(r.error || 'エラー').replace(/^Error:\s*/, '')));
        };
        resolve(d);
      }
      window.addEventListener('message', onMsg);
      document.body.appendChild(ifr);
    });
    B.ready.catch(function () { B.ready = null; });
    return B.ready;
  }
  async function api(action, payload, opt) {
    opt = opt || {};
    await connectBridge();
    return new Promise(function (resolve, reject) {
      var id = ++B.seq;
      var t = setTimeout(function () { delete B.pending[id]; reject(new Error('サーバーの応答がありません（タイムアウト）')); }, opt.timeout || 120000);
      B.pending[id] = { resolve: resolve, reject: reject, t: t };
      B.port.postMessage({ id: id, action: action, payload: payload || {} });
    });
  }

  // ---------------- ログイン確認 ----------------
  async function initAuth() {
    $('#login').hidden = false; $('#loginMsg').textContent = 'TBMのGoogleアカウントを確認しています…'; $('#btnLogin').hidden = true;
    try {
      var r = await connectBridge();
      S.email = r.email; $('#me').textContent = r.email;
      $('#login').hidden = true;
      return true;
    } catch (e) {
      var denied = /^DENIED:/.test(e.message);
      $('#loginMsg').textContent = denied
        ? 'このアプリはTBMのアカウント（@tb-m.com）で使えます。現在のGoogleアカウント（' + e.message.slice(7) + '）では利用できません。'
        : 'TBMのGoogleアカウントを確認できませんでした。下のボタンでGoogleにログインしてから、この画面を再読み込みしてください。（Chromeなどで、サードパーティCookieがブロックされていると確認できません）';
      $('#btnLogin').hidden = false;
      return false;
    }
  }
  $('#btnLogin').onclick = function () { window.open(CFG.GAS_URL, '_blank', 'noopener'); };
  $('#btnRetry').onclick = function () { location.reload(); };

  // ---------------- 表示: ステータス ----------------
  function setStatus(kind, text) {
    var el = $('#status'); el.className = 'pill h ' + (kind || ''); el.textContent = text;
  }
  function setState(title, sub) { $('#stateText').innerHTML = '<b>' + Preview.esc(title) + '</b>' + Preview.esc(sub || ''); }
  function updateUsage() {
    var s = S.usageSec || (S.startedAt ? Math.round((Date.now() - S.startedAt) / 1000) : 0);
    $('#usage').textContent = s ? '会話 ' + Math.floor(s / 60) + '分' + ('0' + (s % 60)).slice(-2) + '秒' : '';
  }

  // ---------------- 会話の吹き出し ----------------
  var msgs = $('#msgs');
  function nearBottom() { return msgs.scrollHeight - msgs.scrollTop - msgs.clientHeight < 140; }
  function scrollDown(force) { if (force || nearBottom()) msgs.scrollTop = msgs.scrollHeight; }
  function sysMsg(text) {
    var d = document.createElement('div'); d.className = 'sys'; d.innerHTML = '<span>' + Preview.esc(text) + '</span>';
    msgs.appendChild(d); scrollDown(true);
  }
  function newBubble(role, start, typed) {
    var b = { role: role, text: '', start: start || 0, end: start || 0, typed: !!typed, at: new Date(), touched: Date.now() };
    var row = document.createElement('div'); row.className = 'row ' + role;
    row.innerHTML = role === 'ai'
      ? '<div class="av">L</div><div class="col"><div class="who">ライブ</div><div class="line"><div class="bubble typing"></div><span class="time"></span></div></div>'
      : '<div class="col"><div class="line"><div class="bubble typing"></div><span class="time"></span></div></div>';
    b.el = row.querySelector('.bubble'); b.timeEl = row.querySelector('.time');
    b.timeEl.textContent = hhmm(b.at);
    msgs.appendChild(row);
    S.bubbles.push(b);
    return b;
  }
  function paint(b) {
    b.el.innerHTML = (b.typed ? '<span class="tag">入力</span>' : '') + Preview.esc(b.text.replace(/^\s+/, ''));
    scrollDown();
  }
  function addDelta(role, delta, s, e) {
    if (!delta) return;
    var b = S.cur[role], other = S.cur[role === 'user' ? 'ai' : 'user'];
    var gap = b ? (s - b.end) : Infinity;
    var limit = role === 'user' ? 1800 : 1300;
    var otherCut = b && other && other.start > b.end && other.text.trim().length >= 8;
    if (!b || gap > limit || (otherCut && gap > 250)) { b = newBubble(role, s); S.cur[role] = b; }
    b.text += delta; b.end = Math.max(b.end, e || s); b.touched = Date.now();
    b.el.classList.add('typing');
    paint(b);
    if (role === 'user') { S.lastUserAt = Date.now(); S.newUserChars += delta.length; }
    $('#orb').className = 'orb ' + (role === 'ai' ? 'ai' : '');
    persist();
  }
  // 少し止まった吹き出しはカーソルを消す
  setInterval(function () {
    var now = Date.now();
    S.bubbles.forEach(function (b) { if (b.el.classList.contains('typing') && now - b.touched > 1400) b.el.classList.remove('typing'); });
  }, 500);

  function transcriptText(max) {
    var lines = S.bubbles.filter(function (b) { return b.text.trim(); }).map(function (b) {
      return (b.role === 'ai' ? 'AI' : (b.typed ? 'ユーザー（入力）' : 'ユーザー')) + ': ' + b.text.trim().replace(/\s*\n\s*/g, ' ');
    });
    var s = lines.join('\n');
    if (max && s.length > max) s = '…（前略）\n' + s.slice(-max);
    return s;
  }
  function historyForResume() {
    var out = [], n = 0;
    for (var i = S.bubbles.length - 1; i >= 0 && n < 6000; i--) {
      var b = S.bubbles[i]; if (!b.text.trim()) continue;
      out.unshift({ role: b.role, text: b.text.trim() }); n += b.text.length;
    }
    return out;
  }
  function persist() {
    clearTimeout(persist._t);
    persist._t = setTimeout(function () {
      store('lh_last', { at: Date.now(), transcript: transcriptText(60000), bubbles: S.bubbles.slice(-200).map(function (b) { return { r: b.role, t: b.text, y: b.typed }; }), draft: S.draft, final: S.final });
    }, 800);
  }

  // ---------------- GPT-Live 接続 ----------------
  function send(obj) {
    if (!S.dc || S.dc.readyState !== 'open') return null;
    obj.event_id = obj.event_id || ('c' + (++S.seq) + '_' + Date.now().toString(36));
    S.dc.send(JSON.stringify(obj));
    return obj.event_id;
  }
  function think(content) { return send({ type: 'session.thinking.append', delegation_id: null, content: String(content).slice(0, 700) }); }
  function say(content, delegationId) { return send({ type: 'session.commentary.append', delegation_id: delegationId || null, content: String(content).slice(0, 700) }); }

  function waitIce(pc) {
    return new Promise(function (resolve) {
      if (pc.iceGatheringState === 'complete') return resolve();
      var t = setTimeout(done, 4000);
      function done() { clearTimeout(t); pc.removeEventListener('icegatheringstatechange', chk); resolve(); }
      function chk() { if (pc.iceGatheringState === 'complete') done(); }
      pc.addEventListener('icegatheringstatechange', chk);
    });
  }

  async function connect(resume) {
    if (S.pc) return;
    setStatus('busy', '接続中…'); setState('接続しています', '…マイクの許可を求められたら「許可」を押してください');
    $('#btnStart') && ($('#btnStart').disabled = true);
    try {
      S.audioCtx = S.audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      if (S.audioCtx.state === 'suspended') S.audioCtx.resume();
      var mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      S.mic = mic;
      var pc = new RTCPeerConnection();
      S.pc = pc;
      var audio = $('#remote');
      pc.ontrack = function (e) {
        var stream = e.streams && e.streams[0] ? e.streams[0] : new MediaStream([e.track]);
        audio.srcObject = stream;
        audio.play().catch(function () { toast('画面を一度クリックすると、ライブの声が聞こえます'); });
        meter(stream, 'ai');
      };
      mic.getAudioTracks().forEach(function (t) { pc.addTrack(t, mic); });
      meter(mic, 'user');
      var dc = pc.createDataChannel('oai-events');
      S.dc = dc;
      dc.onmessage = function (m) { try { onEvent(JSON.parse(m.data)); } catch (e) { console.warn(e); } };
      dc.onclose = function () { if (!S.closing) disconnected('接続が切れました'); };
      pc.onconnectionstatechange = function () { if (pc.connectionState === 'failed') disconnected('接続が切れました'); };
      var offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await waitIce(pc);
      var r = await api('live.create', { sdp: pc.localDescription.sdp, voice: $('#voice').value, history: resume ? historyForResume() : [] }, { timeout: 45000 });
      S.sessionId = r.sessionId;
      await pc.setRemoteDescription({ type: 'answer', sdp: r.sdp });
      $('#welcome') && ($('#welcome').hidden = true);
    } catch (e) {
      console.error(e);
      cleanup();
      setStatus('err', '接続エラー'); setState('接続できませんでした', '：' + (e.message || e));
      toast('接続できませんでした：' + (e.message || e), 8000);
      if ($('#btnStart')) $('#btnStart').disabled = false;
    }
  }

  function onEvent(ev) {
    switch (ev.type) {
      case 'session.started':
        S.ready = true; S.startedAt = S.startedAt || Date.now();
        setStatus('live', '会話中'); setState('会話中', 'ライブに話しかけてください');
        $('#btnMute').disabled = false; $('#btnGen').disabled = false; $('#btnSend').disabled = false; $('#btnEnd').hidden = false;
        sysMsg(hhmm() + ' 会話を開始しました');
        if (S.draft) setTimeout(function () { steer(S.draft); }, 1500);
        break;
      case 'session.input_transcript.delta': addDelta('user', ev.delta, ev.start_ms, ev.end_ms); break;
      case 'session.output_transcript.delta': addDelta('ai', ev.delta, ev.start_ms, ev.end_ms); break;
      case 'session.delegation.created': onDelegation(ev); break;
      case 'session.usage.updated': S.usageSec = (ev.usage && ev.usage.seconds) || S.usageSec; updateUsage(); break;
      case 'session.closed': S.usageSec = (ev.usage && ev.usage.seconds) || S.usageSec; finishSession(); break;
      case 'error':
        console.warn('Live error', ev.error);
        if (ev.error && !ev.error.client_event_id) toast('ライブ：' + (ev.error.message || ev.error.code || 'エラー'));
        break;
      default: break;
    }
  }

  function disconnected(msg) {
    if (!S.pc) return;
    cleanup();
    setStatus('err', '切断'); setState('接続が切れました', '「再接続」で続きから話せます');
    sysMsg(msg);
    var b = $('#btnStartAgain');
    if (!b) {
      b = document.createElement('div'); b.className = 'sys';
      b.innerHTML = '<button class="cta" id="btnStartAgain" style="max-width:240px;margin:0 auto">再接続して続ける</button>';
      msgs.appendChild(b);
      b.querySelector('button').onclick = function () { b.remove(); connect(true); };
    }
    scrollDown(true);
  }
  function cleanup() {
    S.ready = false;
    try { S.mic && S.mic.getTracks().forEach(function (t) { t.stop(); }); } catch (e) { }
    try { S.dc && S.dc.close(); } catch (e) { }
    try { S.pc && S.pc.close(); } catch (e) { }
    S.pc = null; S.dc = null; S.mic = null;
    S.cur = { user: null, ai: null };
    $('#remote').srcObject = null;
    $('#btnMute').disabled = true; $('#btnSend').disabled = true; $('#btnEnd').hidden = true;
    $('#orb').className = 'orb idle';
  }
  function finishSession() {
    S.closing = false;
    cleanup();
    setStatus('', '終了'); setState('会話を終了しました', S.gen.running ? '資料はこのまま作成を続けます' : '');
    sysMsg(hhmm() + ' 会話を終了しました');
    var again = document.createElement('div'); again.className = 'sys';
    again.innerHTML = '<button class="cta" style="max-width:240px;margin:0 auto">続きから話す</button>';
    again.querySelector('button').onclick = function () { again.remove(); connect(true); };
    msgs.appendChild(again); scrollDown(true);
    $('#btnGen').disabled = !transcriptText().trim() || S.gen.running;
  }
  function endSession() {
    if (!S.dc || S.dc.readyState !== 'open') { finishSession(); return; }
    S.closing = true;
    setState('終了しています', '…');
    send({ type: 'session.close' });
    setTimeout(function () { if (S.closing) finishSession(); }, 9000);
  }

  // 音量メーター（中央の丸）
  function meter(stream, who) {
    try {
      var ctx = S.audioCtx; var src = ctx.createMediaStreamSource(stream);
      var an = ctx.createAnalyser(); an.fftSize = 512; src.connect(an);
      var buf = new Uint8Array(an.fftSize);
      S['an_' + who] = { an: an, buf: buf };
      if (!meter._raf) loop();
    } catch (e) { console.warn(e); }
    function level(o) { if (!o) return 0; o.an.getByteTimeDomainData(o.buf); var m = 0; for (var i = 0; i < o.buf.length; i++) m = Math.max(m, Math.abs(o.buf[i] - 128)); return m / 128; }
    function loop() {
      var u = S.muted ? 0 : level(S.an_user), a = level(S.an_ai);
      var orb = $('#orb');
      if (S.ready) {
        var v = Math.max(u, a);
        orb.className = 'orb ' + (a > u ? 'ai' : '');
        orb.style.setProperty('--s', (1 + v * 0.35).toFixed(3));
        orb.style.setProperty('--u', Math.min(1, v * 2).toFixed(3));
      }
      meter._raf = requestAnimationFrame(loop);
    }
  }

  // ---------------- 入力・ボタン ----------------
  $('#btnStart').onclick = function () { connect(false); };
  $('#btnEnd').onclick = endSession;
  $('#btnMute').onclick = function () {
    S.muted = !S.muted;
    if (S.mic) S.mic.getAudioTracks().forEach(function (t) { t.enabled = !S.muted; });
    send({ type: S.muted ? 'session.input_audio.mute' : 'session.input_audio.unmute' });
    this.classList.toggle('on', S.muted);
    this.setAttribute('aria-label', S.muted ? 'ミュートを解除' : 'マイクをミュート');
    setState(S.muted ? 'ミュート中' : '会話中', S.muted ? 'ライブにはあなたの声が届きません' : 'ライブに話しかけてください');
  };
  $('#txt').addEventListener('input', function () { $('#btnSend').disabled = !S.ready || !this.value.trim(); });
  $('#form').onsubmit = function (e) {
    e.preventDefault();
    var v = $('#txt').value.trim(); if (!v || !S.ready) return;
    var b = newBubble('user', 0, true); b.text = v; paint(b); b.el.classList.remove('typing');
    S.cur.user = null; S.newUserChars += v.length; S.lastUserAt = Date.now() - 3000;
    think('ユーザーがキーボードで次のように入力しました：「' + v + '」。これに声で自然に返答してください。');
    $('#txt').value = ''; $('#btnSend').disabled = true; persist();
  };
  $('#btnGen').onclick = function () { startGeneration('button'); };
  document.querySelectorAll('.mtabs button').forEach(function (b) {
    b.onclick = function () { showPane(b.dataset.pane); };
  });
  function showPane(p) {
    $('#main').dataset.pane = p;
    document.querySelectorAll('.mtabs button').forEach(function (x) { x.classList.toggle('on', x.dataset.pane === p); });
    if (p === 'docs') $('#dot').hidden = true;
  }
  function docsUpdated() { if ($('#main').dataset.pane === 'chat' && matchMedia('(max-width: 900px)').matches) $('#dot').hidden = false; }
  document.querySelectorAll('.seg button').forEach(function (b) {
    b.onclick = function () {
      S.view = b.dataset.view;
      document.querySelectorAll('.seg button').forEach(function (x) { x.classList.toggle('on', x === b); });
      $('#slides').hidden = S.view !== 'slides'; $('#doc').hidden = S.view !== 'doc';
      $('#dbody').scrollTop = 0;
    };
  });
  $('#btnHistory').onclick = async function () {
    $('#histBox').hidden = false; $('#histList').innerHTML = '<li>読み込み中…</li>';
    try {
      var r = await api('history', {});
      $('#histList').innerHTML = r.items.length ? r.items.map(function (it) {
        return '<li><small>' + Preview.esc(it.date) + '</small>' + Preview.esc(it.title || '（無題）') + '<div>' +
          (it.docUrl ? '<a href="' + Preview.esc(it.docUrl) + '" target="_blank" rel="noopener">ドキュメント</a>' : '') +
          (it.slidesUrl ? '<a href="' + Preview.esc(it.slidesUrl) + '" target="_blank" rel="noopener">スライド</a>' : '') + '</div></li>';
      }).join('') : '<li>まだありません</li>';
    } catch (e) { $('#histList').innerHTML = '<li>読み込めませんでした：' + Preview.esc(e.message) + '</li>'; }
  };
  $('#histClose').onclick = function () { $('#histBox').hidden = true; };
  $('#btnNew').onclick = function () {
    if (S.ready || S.gen.running) { toast('会話中・作成中は新しく始められません。終了してから押してください'); return; }
    store('lh_last', null); location.reload();
  };
  $('#btnNew2').onclick = function () { $('#btnNew').onclick(); };

  // ---------------- ライブ下書き ----------------
  setInterval(function () {
    var now = Date.now();
    updateUsage();
    if (S.draftAt) $('#stageTime').textContent = S.gen.running ? elapsed() : '下書き更新 ' + Math.round((now - S.draftAt) / 1000) + '秒前';
    if (S.gen.running) { $('#stageTime').textContent = elapsed(); return; }
    if (!S.ready || S.draftBusy) return;
    if (S.newUserChars >= 12 && now - S.lastUserAt > 2200 && now - S.lastDraftAt > 10000) runDraft();
  }, 1000);

  async function runDraft() {
    S.draftBusy = true; S.lastDraftAt = Date.now(); S.newUserChars = 0;
    renderStage();
    try {
      var r = await api('draft', { transcript: transcriptText(40000), draft: slim(S.draft) }, { timeout: 60000 });
      if (S.final) return;
      S.draft = r.spec || S.draft; S.draftAt = Date.now();
      renderAll(S.draft, false);
      steer(S.draft);
      persist();
    } catch (e) { console.warn('draft', e); }
    finally { S.draftBusy = false; renderStage(); }
  }
  function slim(d) {
    if (!d) return null;
    var c = JSON.parse(JSON.stringify(d)); delete c.ai_handoff_prompt; delete c.implementation_notes; return c;
  }
  function avgCov(d) {
    var c = (d && d.coverage) || {}; var s = 0;
    ASPECTS.forEach(function (a) { s += Math.max(0, Math.min(100, Number(c[a.key]) || 0)); });
    return Math.round(s / ASPECTS.length);
  }
  function steer(d) {
    if (!S.ready || S.gen.running || S.final || !d) return;
    var c = d.coverage || {};
    var low = ASPECTS.filter(function (a) { return (Number(c[a.key]) || 0) < 60; }).map(function (a) { return a.label; });
    var qs = (d.next_questions || []).slice(0, 3);
    var msg = '（裏方メモ・読み上げない）ヒアリング充足度は平均' + avgCov(d) + '%。' +
      (low.length ? 'まだ薄い観点: ' + low.join('、') + '。' : '主要な観点はおおむね聞けています。要点を短く要約して確認し、問題なければ資料作成に進むか尋ねてください。') +
      (qs.length && low.length ? '次に聞くと良い質問の候補: ' + qs.map(function (q, i) { return (i + 1) + '. ' + q; }).join(' ') + '。' : '') +
      '会話の流れを優先し、自然なタイミングで1つずつ聞いてください。';
    think(msg);
  }

  // ---------------- 委譲（ライブ → 裏方） ----------------
  async function onDelegation(ev) {
    var id = ev.delegation && ev.delegation.id;
    if (!id) return;
    try {
      var r = await api('delegate', { transcript: transcriptText(12000), draft: slim(S.draft), generating: S.gen.running }, { timeout: 45000 });
      say(r.speech || '承知しました。', id);
      if (r.action === 'generate') startGeneration('live');
    } catch (e) {
      console.warn(e);
      say('すみません、裏側の処理でエラーが起きました。もう一度お願いできますか。', id);
    }
  }

  // ---------------- 最終版の生成 ----------------
  function elapsed() { var s = Math.round((Date.now() - (S.gen.t0 || Date.now())) / 1000); return '経過 ' + Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2); }
  async function startGeneration(source) {
    if (S.gen.running) { toast('資料を作成中です'); return; }
    if (!transcriptText().trim()) { toast('まだ会話がありません'); return; }
    S.gen = { running: true, stage: 'reason', t0: Date.now(), slideDone: 0, slideTotal: 0, docDone: false };
    $('#btnGen').disabled = true;
    if (matchMedia('(max-width: 900px)').matches) docsUpdated(); else showPane('docs');
    if (source === 'button') say('要件定義書とスライドの作成を始めました。数分かかるので、待っている間に補足があれば話しかけてください。');
    renderStage();
    var effort = $('#effort').value;
    try {
      var st = await api('final.start', { transcript: transcriptText(300000), draft: slim(S.draft), effort: effort }, { timeout: 60000 });
      S.gen.responseId = st.responseId; S.gen.model = st.model; S.gen.effort = st.effort;
      var spec = null, polls = 0;
      while (!spec) {
        await sleep(polls < 10 ? 4000 : 6000); polls++;
        var r = await api('final.poll', { responseId: st.responseId }, { timeout: 60000 });
        S.gen.status = r.status; renderStage();
        if (r.status === 'completed') spec = r.spec;
        else if (['failed', 'incomplete', 'cancelled'].indexOf(r.status) >= 0) throw new Error('推論が完了しませんでした（' + (r.error || r.status) + '）');
        if (polls > 200) throw new Error('時間がかかりすぎています');
      }
      S.gen.reasonSec = Math.round((Date.now() - S.gen.t0) / 1000);
      S.final = { spec: spec };
      S.gen.stage = 'build'; renderAll(spec, true); renderStage(); persist();
      think('（裏方メモ）GPT-6.3 Astraの要件整理が終わり、いまGoogleスライドとドキュメントを書き出しています。');
      var init = await api('slides.init', { title: spec.project_title }, { timeout: 60000 });
      S.final.slidesUrl = init.url; S.final.presentationId = init.presentationId; setLinks();
      var docP = api('doc.build', { spec: spec, transcript: transcriptText(300000), slidesUrl: init.url }, { timeout: 330000 })
        .then(function (d) { S.final.docUrl = d.url; S.gen.docDone = true; setLinks(); renderStage(); persist(); })
        .catch(function (e) { S.gen.docError = e.message; toast('ドキュメント作成でエラー：' + e.message, 8000); });
      var scenes = LH.scenes(spec, { date: today() });
      S.gen.slideTotal = scenes.length; renderStage();
      for (var i = 0; i < scenes.length; i++) {
        var b = await api('slides.build', { presentationId: init.presentationId, spec: spec, index: i }, { timeout: 180000 });
        S.thumbs[i] = b.thumbUrl; setThumb(i, b.thumbUrl);
        S.gen.slideDone = i + 1; renderStage();
      }
      await docP;
      S.gen.stage = 'done'; S.gen.running = false; renderStage(); persist();
      var title = spec.project_title || '要件定義';
      if (S.ready) say('要件定義書とスライドが完成しました。タイトルは「' + title + '」です。画面右側のボタンからGoogleドキュメントとGoogleスライドを開けます。');
      sysMsg('資料が完成しました：' + title);
      api('log', { title: title, docUrl: S.final.docUrl || '', slidesUrl: S.final.slidesUrl || '', liveSeconds: S.usageSec, sessionId: S.sessionId || '', model: S.gen.model, effort: S.gen.effort, reasonSeconds: S.gen.reasonSec }).catch(function () { });
    } catch (e) {
      console.error(e);
      S.gen.stage = 'error'; S.gen.error = e.message; S.gen.running = false; renderStage();
      toast('資料の作成でエラー：' + e.message, 9000);
      if (S.ready) say('すみません、資料の作成中にエラーが起きました。もう一度「資料を作成」を押していただけますか。');
    } finally {
      S.gen.running = false;
      $('#btnGen').disabled = !transcriptText().trim();
    }
  }
  function setLinks() {
    var a = $('#openSlides'), d = $('#openDoc'), f = S.final || {};
    if (f.slidesUrl) { a.href = f.slidesUrl; a.setAttribute('aria-disabled', 'false'); }
    if (f.docUrl) { d.href = f.docUrl; d.setAttribute('aria-disabled', 'false'); }
  }

  // ---------------- 右ペインの描画 ----------------
  function renderStage() {
    var g = S.gen, spans = document.querySelectorAll('#track span');
    var idx = { live: 0, reason: 1, build: 2, done: 4, error: -1 }[g.stage];
    if (g.stage === 'build' && g.slideTotal && g.slideDone >= g.slideTotal) idx = 3;
    spans.forEach(function (s, i) { s.className = idx < 0 ? '' : (i < idx || g.stage === 'done' ? 'done' : (i === idx ? 'now' : '')); });
    if (g.stage === 'live' && !S.draft) spans[0].className = S.ready ? 'now' : '';
    var t = '';
    if (g.stage === 'live') t = S.draftBusy ? '<b>ライブ下書き</b>　GPT-6 Luna が会話を整理しています…' : (S.draft ? '<b>ライブ下書き</b>　会話に合わせて更新中（充足度 ' + avgCov(S.draft) + '%）' : '<b>ライブ下書き</b>　会話が始まると、ここに資料が育っていきます');
    else if (g.stage === 'reason') t = '<b>GPT-6.3 Astra が要件を推論中</b>　' + ({ queued: '順番待ち', in_progress: '思考中' }[g.status] || '開始') + '・推論の深さ「' + ({ medium: '標準', high: '高', xhigh: '最高' }[g.effort || $('#effort').value] || '') + '」は' + ({ medium: '数分', high: '7分前後', xhigh: '10分以上' }[g.effort || $('#effort').value] || '数分') + 'かかります。その間も会話を続けられます';
    else if (g.stage === 'build') t = '<b>Googleスライドとドキュメントを作成中</b>　スライド ' + (g.slideDone || 0) + '/' + (g.slideTotal || '–') + '・ドキュメント ' + (g.docDone ? '完了' : '作成中');
    else if (g.stage === 'done') t = '<b>完成</b>　右上のボタンからGoogleスライド・ドキュメントを開けます';
    else if (g.stage === 'error') t = '<b>エラー</b>　' + Preview.esc(g.error || '') + '（「資料を作成」で再実行できます）';
    $('#stageText').innerHTML = t;
    var d = S.final ? S.final.spec : S.draft;
    var c = (d && d.coverage) || {};
    $('#cov').innerHTML = d ? ASPECTS.map(function (a) {
      var v = Math.max(0, Math.min(100, Number(c[a.key]) || 0));
      return '<span>' + a.label + '<i style="--v:' + v + '%"></i></span>';
    }).join('') : '';
  }

  function renderAll(spec, isFinal) {
    var scenes = LH.scenes(spec, { date: today() });
    var box = $('#slides');
    if (!box.children.length || box.children.length !== scenes.length) {
      box.innerHTML = scenes.map(function (sc, i) {
        return '<div class="card" data-i="' + i + '"><header><span>' + (i + 1) + '. ' + Preview.esc(sc.title) + '</span><em>' + (isFinal ? 'Astra' : '下書き') + '</em></header><div class="view"></div></div>';
      }).join('');
      S.sceneSig = [];
    }
    scenes.forEach(function (sc, i) {
      var card = box.children[i];
      if (S.thumbs[i] && isFinal) return;
      var svg = Preview.sceneSVG(sc);
      if (S.sceneSig[i] === svg) return;
      var first = S.sceneSig[i] == null;
      S.sceneSig[i] = svg;
      card.querySelector('.view').innerHTML = svg;
      card.querySelector('header span').textContent = (i + 1) + '. ' + sc.title;
      var em = card.querySelector('header em'); em.textContent = isFinal ? 'Astra' : '下書き'; em.className = '';
      if (!first || isFinal) { card.classList.remove('flash'); void card.offsetWidth; card.classList.add('flash'); }
    });
    $('#doc').innerHTML = Preview.docHTML(spec, { date: today(), final: isFinal });
    renderStage();
    docsUpdated();
  }
  function setThumb(i, url) {
    var card = $('#slides').children[i];
    if (!card || !url) return;
    var img = new Image();
    img.alt = 'Googleスライド ' + (i + 1) + '枚目';
    img.onload = function () {
      card.querySelector('.view').innerHTML = ''; card.querySelector('.view').appendChild(img);
      var em = card.querySelector('header em'); em.textContent = 'Googleスライド'; em.className = 'g';
      card.classList.remove('flash'); void card.offsetWidth; card.classList.add('flash');
    };
    img.src = url;
  }
  function emptyPreview() {
    $('#slides').innerHTML = '<div class="empty">会話が始まると、ここにスライドの下書きがリアルタイムで描かれます。</div>';
    $('#doc').innerHTML = '<div class="empty">会話が始まると、ここに要件定義書の下書きが育っていきます。</div>';
  }

  // ---------------- 起動 ----------------
  function restore() {
    var last = store('lh_last');
    if (!last || Date.now() - last.at > 6 * 3600 * 1000 || !last.bubbles || !last.bubbles.length) return;
    var w = $('#welcome');
    var bar = document.createElement('div'); bar.className = 'sys';
    bar.innerHTML = '<span>前回の会話（' + new Date(last.at).toLocaleString('ja-JP') + '）が残っています　</span> <button class="ghost" style="color:#fff">表示する</button>';
    w.parentNode.insertBefore(bar, w);
    bar.querySelector('button').onclick = function () {
      bar.remove();
      last.bubbles.forEach(function (x) { var b = newBubble(x.r, 0, x.y); b.text = x.t; paint(b); b.el.classList.remove('typing'); });
      S.cur = { user: null, ai: null };
      if (last.final && last.final.spec) { S.final = last.final; S.gen.stage = 'done'; renderAll(last.final.spec, true); setLinks(); }
      else if (last.draft) { S.draft = last.draft; S.draftAt = last.at; renderAll(last.draft, false); }
      $('#btnStart').innerHTML = '続きから話す';
      $('#btnStart').onclick = function () { connect(true); };
      $('#btnGen').disabled = false;
      msgs.appendChild(w); scrollDown(true);
    };
  }

  emptyPreview();
  renderStage();
  if (!window.RTCPeerConnection || !navigator.mediaDevices) toast('このブラウザは音声会話に対応していません。Chromeなどの最新ブラウザで開いてください。', 9000);
  initAuth().then(function (ok) { if (ok) restore(); });
  // 動作確認用
  window.__lh = { S: S, renderAll: renderAll, api: api, startGeneration: startGeneration };
})();
