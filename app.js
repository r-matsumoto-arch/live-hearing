/* app.js — リアルタイム要件ヒアリングAI: 会話（GPT-Live / WebRTC）、下書き、資料生成、Meet会議モード、サンプル音声での検証 */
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
    view: 'slides', sceneSig: [], thumbs: [], audioCtx: null,
    mode: 'face', meet: null, mix: null, energy: [], demo: null,
    lastAiDeltaAt: 0, lastAiLoudAt: 0
  };
  var AI_NAME = 'ヒアリングAI';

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
  function newBubble(role, start, typed, who) {
    var b = { role: role, who: who || 'self', text: '', start: start || 0, end: start || 0, typed: !!typed, at: new Date(), touched: Date.now() };
    var row = document.createElement('div');
    var peer = role === 'user' && b.who === 'peer';
    row.className = 'row ' + (peer ? 'peer' : role);
    row.innerHTML = role === 'ai'
      ? '<div class="av">AI</div><div class="col"><div class="who">' + AI_NAME + '</div><div class="line"><div class="bubble typing"></div><span class="time"></span></div></div>'
      : peer
        ? '<div class="av gray">参</div><div class="col"><div class="who">会議の参加者</div><div class="line"><div class="bubble typing"></div><span class="time"></span></div></div>'
        : '<div class="col">' + (S.mode === 'meet' ? '<div class="who me">あなた</div>' : '') + '<div class="line"><div class="bubble typing"></div><span class="time"></span></div></div>';
    b.el = row.querySelector('.bubble'); b.timeEl = row.querySelector('.time'); b.row = row;
    b.timeEl.textContent = hhmm(b.at);
    // AIの吹き出しは、相づち（「はい」「なるほど」だけ）ではないとわかるまで表示しない
    if (role === 'ai') { b.pending = true; row.hidden = true; }
    msgs.appendChild(row);
    S.bubbles.push(b);
    return b;
  }
  function paint(b) {
    b.el.innerHTML = (b.typed ? '<span class="tag">入力</span>' : '') + Preview.esc(b.text.replace(/^\s+/, ''));
    scrollDown();
  }
  // 相づち（「はい」「なるほど」など）の判定
  var BC = /^(はい|はーい|ええ|ええと|うん|うーん|なるほど|なるほどです|そうですね|そうなんですね|そうなんだ|あー|ああ|へえ|へー|ふむ|ふむふむ|確かに|おお|ほう|ok|オッケー)+$/i;
  function bcNorm(t) { return String(t || '').replace(/[\s、。,.!?！？…ー〜「」]/g, '').replace(/ー/g, ''); }
  function isBackchannel(t) { var n = bcNorm(t); return !!n && BC.test(n); }
  // まだ途中で、これから相づちになりうる短い書き出し（例: 「な」「なる」「そうで」）
  var BC_HEAD = /^(はい|はーい|ええ|ええと|うん|うーん|なるほど|なるほどです|そうですね|そうなんですね|そうなんだ|あー|ああ|へえ|へー|ふむ|ふむふむ|確かに|おお|ほう|ok|オッケー)+/i;
  function couldBeBackchannel(t) {
    var n = bcNorm(t); if (!n) return true;
    // 「うんうんう」のように相づちがくり返されている途中も、相づちの可能性があるとみなす
    n = n.replace(BC_HEAD, ''); if (!n) return true;
    return ['はい', 'はーい', 'ええ', 'ええと', 'うん', 'うーん', 'なるほど', 'そうですね', 'そうなんですね', 'あー', 'ああ', 'へえ', 'ふむ', '確かに'].some(function (w) { return w.indexOf(n) === 0; });
  }
  function userTalking() {
    if (Date.now() - S.lastUserAt < 1500) return true;
    return !S.muted && S.mode !== 'demo' && Date.now() - (S.userLoudAt || 0) < 700;
  }
  S.vol = { duck: 1, gate: 1 };
  // Meet会議モードは「聞き取り専用」: AIは話さず、会議を聞いて資料だけ作る
  function listenOnly() { return S.mode === 'meet'; }
  function applyVol() {
    var el = $('#remote'); if (!el) return;
    el.muted = listenOnly();
    el.volume = listenOnly() ? 0 : Math.max(0, Math.min(S.vol.duck, S.vol.gate));
  }
  function reveal(b) {
    if (b.pending) { b.pending = false; if (b.row) b.row.hidden = false; scrollDown(); }
    if (b.role === 'ai') S.ackSent = false; // AIが返答したら、次の返答の「受け止めの一言」をまた選ぶ
  }
  // 発話の終わりに付いた相づち（「…ください。はい」）や、先頭の句読点を取り除く
  function tidyAi(b) {
    var t = b.text.replace(/^[\s。、]+/, '').replace(/([。！？!?])\s*((はい|うん|ええ|なるほど|あー)[、。！!…]*)+\s*$/, '$1');
    if (t !== b.text && bcNorm(t).length > 4) { b.text = t; paint(b); }
  }
  // 発話が止まったら判定: 相づちだけなら隠したまま（記録にも残さない）、そうでなければ表示して音を戻す
  setInterval(function () {
    var now = Date.now();
    S.bubbles.forEach(function (b) {
      if (b.role === 'ai' && !b.tidied && !b.bc && now - b.touched > 1500) { b.tidied = true; tidyAi(b); }
      if (!b.gate && !b.pending) return;
      if (now - b.touched > 900) {
        b.gate = false;
        if (isBackchannel(b.text)) { b.bc = true; b.pending = false; if (b.row) b.row.hidden = true; if (S.cur.ai === b) S.cur.ai = null; }
        else reveal(b);
        if (!S.bubbles.some(function (x) { return x.gate; })) { S.vol.gate = 1; applyVol(); }
      }
    });
  }, 150);

  function addDelta(role, delta, s, e) {
    if (!delta) return;
    // 聞き取り専用では、万一AIが話し出しても音を出さず、画面にも記録にも残さない
    if (role === 'ai' && listenOnly()) { S.lastAiDeltaAt = Date.now(); return; }
    var b = S.cur[role], other = S.cur[role === 'user' ? 'ai' : 'user'];
    var gap = b ? (s - b.end) : Infinity;
    var limit = role === 'user' ? 1800 : 1300;
    var otherCut = b && other && other.start > b.end && other.text.trim().length >= 8;
    // Meet会議モード: 自分のマイクとMeetタブの音量を比べ、話者（あなた／参加者）が変わったら吹き出しを分ける
    var who = role === 'user' && S.mode === 'meet' ? (dominant() || (b && b.who) || 'self') : 'self';
    var whoCut = b && role === 'user' && S.mode === 'meet' && b.who !== who && gap > 300;
    if (!b || gap > limit || (otherCut && gap > 250) || whoCut) {
      b = newBubble(role, s, false, who); S.cur[role] = b;
      if (role === 'user') pickAck();
      // あなたが話している最中にAIが話し始めたら、まず音を止めて様子を見る（相づちなら聞こえないまま消す）
      if (role === 'ai' && userTalking()) { b.gate = true; S.vol.gate = 0; applyVol(); }
    }
    b.text += delta; b.end = Math.max(b.end, e || s); b.touched = Date.now();
    if (b.gate && (b.text.replace(/[\s、。,.!?！？…ー〜]/g, '').length > 8 || !isBackchannel(b.text))) {
      // 相づちではない本当の発話なら、すぐ音を戻す
      if (!isBackchannel(b.text) && !couldBeBackchannel(b.text)) { b.gate = false; S.vol.gate = 1; applyVol(); }
    }
    if (b.pending && !isBackchannel(b.text) && !couldBeBackchannel(b.text)) reveal(b);
    b.el.classList.add('typing');
    paint(b);
    if (role === 'user') { S.lastUserAt = Date.now(); S.newUserChars += delta.length; }
    else { S.lastAiDeltaAt = Date.now(); if (S.demo && S.demo.waitFrom && !S.demo.cur.textLatency) S.demo.cur.textLatency = Date.now() - S.demo.waitFrom; }
    $('#orb').className = 'orb ' + (role === 'ai' ? 'ai' : '');
    persist();
  }
  // 少し止まった吹き出しはカーソルを消す
  setInterval(function () {
    var now = Date.now();
    S.bubbles.forEach(function (b) { if (b.el.classList.contains('typing') && now - b.touched > 1400) b.el.classList.remove('typing'); });
  }, 500);

  function transcriptText(max) {
    var lines = S.bubbles.filter(function (b) { return b.text.trim() && !b.bc; }).map(function (b) {
      return (b.role === 'ai' ? 'AI' : (b.typed ? 'ユーザー（入力）' : (b.who === 'peer' ? '参加者' : 'ユーザー'))) + ': ' + b.text.trim().replace(/\s*\n\s*/g, ' ');
    });
    var s = lines.join('\n');
    if (max && s.length > max) s = '…（前略）\n' + s.slice(-max);
    return s;
  }
  function historyForResume() {
    var out = [], n = 0;
    for (var i = S.bubbles.length - 1; i >= 0 && n < 6000; i--) {
      var b = S.bubbles[i]; if (!b.text.trim()) continue;
      out.unshift({ role: b.role, text: (b.who === 'peer' ? '（会議の参加者）' : '') + b.text.trim() }); n += b.text.length;
    }
    return out;
  }
  function persist() {
    clearTimeout(persist._t);
    persist._t = setTimeout(function () {
      if (!S.convId) return;
      var p = convPayload(); p.at = Date.now(); p.url = S.convUrl || '';
      store('lh_last', p);
      // この端末にも会話ごとに残す（最新15件）。スプレッドシートに保存できなかったときの控え
      store('lh_c_' + S.convId, p);
      var idx = (store('lh_cidx') || []).filter(function (x) { return x !== S.convId; }); idx.unshift(S.convId);
      idx.slice(15).forEach(function (x) { store('lh_c_' + x, null); }); store('lh_cidx', idx.slice(0, 15));
      queueSave(10000);
    }, 800);
  }

  // ---------------- 会話ログ（スプレッドシートに保存し、履歴から開けるようにする） ----------------
  function newConvId() { return 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  function ensureConv() { if (!S.convId) { S.convId = newConvId(); S.convStarted = Date.now(); } }
  function convTitle() { var f = S.final && S.final.spec, d = S.draft; return LH.clean((f && f.project_name) || (d && d.project_name) || ''); }
  function hasUserTalk() { return S.bubbles.some(function (b) { return b.role === 'user' && !b.bc && b.text.trim(); }); }
  function convPayload() {
    return {
      id: S.convId, mode: S.mode, startedAt: S.convStarted || Date.now(), title: convTitle(),
      bubbles: S.bubbles.filter(function (b) { return !b.bc && b.text.trim(); }).map(function (b) { return { r: b.role, t: b.text.trim(), y: b.typed, w: b.who, at: b.at ? b.at.getTime() : 0 }; }),
      draft: slim(S.draft), final: S.final || null,
      state: S.gen.running ? '資料作成中' : (S.final && S.final.docUrl ? '資料あり' : (S.ready ? '会話中' : '会話終了'))
    };
  }
  // 話している間は10秒ごとにまとめて保存。会話の終了や資料の完成のときはすぐ保存する
  function queueSave(delay) {
    if (!S.convId || !hasUserTalk()) return;
    if (delay === 0) { clearTimeout(S.saveT); S.saveT = null; return doSave(); }
    if (S.saveT) return;
    S.saveT = setTimeout(function () { S.saveT = null; doSave(); }, delay || 10000);
  }
  async function doSave() {
    if (S.saving) { S.saveAgain = true; return; }
    S.saving = true;
    try {
      var r = await api('conv.save', convPayload(), { timeout: 90000 });
      S.convUrl = r.url; S.saveErr = 0; setLinks();
    } catch (e) {
      console.warn('conv.save', e);
      if (!S.saveErr) toast('会話ログをスプレッドシートに保存できませんでした（この端末には残っています）。少しあとで自動で再試行します', 8000);
      S.saveErr = (S.saveErr || 0) + 1;
      if (S.saveErr < 8) queueSave(30000);
    } finally {
      S.saving = false;
      if (S.saveAgain) { S.saveAgain = false; queueSave(2000); }
    }
  }
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') queueSave(0); });
  // 会話中は3分ごとに保存して「まだ会話中」であることを残す（放置された会話の自動作成と区別するため）
  setInterval(function () { if (S.ready && S.convId && hasUserTalk()) queueSave(0); }, 180000);
  // 保存済みの会話を画面に戻す（履歴から開いたとき・前回の続き）
  function loadConversation(d) {
    S.convId = d.id || S.convId || newConvId(); S.convStarted = d.startedAt || Date.now();
    if (d.url) S.convUrl = d.url;
    (d.bubbles || []).forEach(function (x) {
      var b = newBubble(x.r, 0, x.y, x.w); b.text = x.t;
      if (x.at) { b.at = new Date(x.at); b.timeEl.textContent = hhmm(b.at); }
      b.tidied = true; paint(b); b.el.classList.remove('typing'); reveal(b);
    });
    S.cur = { user: null, ai: null };
    if (d.final && d.final.spec) { S.final = d.final; S.gen.stage = 'done'; renderAll(d.final.spec, true); }
    else if (d.draft) { S.draft = d.draft; S.draftAt = d.at || Date.now(); renderAll(d.draft, false); }
    setLinks(); renderStage();
    $('#btnStartLabel').textContent = '続きから話す';
    $('#btnStart').onclick = function () { connect(true); };
    var w = $('#welcome'); if (w) msgs.appendChild(w);
    scrollDown(true);
  }

  // ---------------- GPT-Live 接続 ----------------
  function send(obj) {
    if (!S.dc || S.dc.readyState !== 'open') return null;
    obj.event_id = obj.event_id || ('c' + (++S.seq) + '_' + Date.now().toString(36));
    S.dc.send(JSON.stringify(obj));
    return obj.event_id;
  }
  // AIが返答の最初に入れる「受け止めの一言」を5パターンからランダムに選び、裏方メモで伝える
  var ACKS = [
    'A（相づち）: 「なるほど。」「はい、ありがとうございます。」のような一言',
    'B（キーワードのくり返し）: 相手が言ったキーワードだけを短くくり返す一言（例: 「月に150件ほどなんですね。」）',
    'C（肯定）: 「いいですね！」「それは良い考えですね。」のような一言',
    'D（共感・ねぎらい）: 「それは大変ですね。」「手間がかかっていますね。」のような一言',
    'E（感謝・理解）: 「よく分かりました。」「イメージがつかめました、ありがとうございます。」のような一言'
  ];
  function pickAck() {
    if (listenOnly() || !S.ready || S.ackSent) return;
    var i; do { i = Math.floor(Math.random() * ACKS.length); } while (i === S.lastAck);
    S.lastAck = i; S.ackSent = true;
    think('（裏方メモ・読み上げない）相手が答え終えたら、返答の最初の一言はパターン' + ACKS[i] + 'にしてください。その一言に続けて、次の質問を1つしてください。');
  }
  function think(content) { return send({ type: 'session.thinking.append', delegation_id: null, content: String(content).slice(0, 700) }); }
  function say(content, delegationId) { if (listenOnly()) return null; return send({ type: 'session.commentary.append', delegation_id: delegationId || null, content: String(content).slice(0, 700) }); }

  function waitIce(pc) {
    return new Promise(function (resolve) {
      if (pc.iceGatheringState === 'complete') return resolve();
      var t = setTimeout(done, 4000);
      function done() { clearTimeout(t); pc.removeEventListener('icegatheringstatechange', chk); resolve(); }
      function chk() { if (pc.iceGatheringState === 'complete') done(); }
      pc.addEventListener('icegatheringstatechange', chk);
    });
  }

  // ---------------- 音声の入力（モード別） ----------------
  // face: マイクだけ / meet: マイク＋Meetタブの音声を混ぜる / demo: サンプル音声（合成音声）を流し込む
  function ctx() {
    S.audioCtx = S.audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (S.audioCtx.state === 'suspended') S.audioCtx.resume();
    return S.audioCtx;
  }
  function analyser(node) {
    var an = ctx().createAnalyser(); an.fftSize = 512; node.connect(an);
    return { an: an, buf: new Uint8Array(an.fftSize) };
  }
  function level(o) {
    if (!o) return 0;
    o.an.getByteTimeDomainData(o.buf);
    var m = 0; for (var i = 0; i < o.buf.length; i++) m = Math.max(m, Math.abs(o.buf[i] - 128));
    return m / 128;
  }
  function rms(o) {
    if (!o) return 0;
    o.an.getByteTimeDomainData(o.buf);
    var s = 0; for (var i = 0; i < o.buf.length; i++) { var v = (o.buf[i] - 128) / 128; s += v * v; }
    return Math.sqrt(s / o.buf.length);
  }
  // Meetタブの音声を取り込む（ボタンを押した直後に呼ぶ必要がある）
  async function captureMeet() {
    if (!navigator.mediaDevices.getDisplayMedia) throw new Error('このブラウザはタブの音声の取り込みに対応していません。PCのChromeで開いてください');
    var st = await navigator.mediaDevices.getDisplayMedia({
      video: { displaySurface: 'browser' },
      audio: { suppressLocalAudioPlayback: false, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      preferCurrentTab: false, selfBrowserSurface: 'exclude', surfaceSwitching: 'include', systemAudio: 'exclude', monitorTypeSurfaces: 'exclude'
    });
    if (!st.getAudioTracks().length) {
      st.getTracks().forEach(function (t) { t.stop(); });
      throw new Error('Meetの音声が取り込めませんでした。共有の画面で「タブ」からMeetのタブを選び、「タブの音声も共有する」をオンにしてください');
    }
    st.getVideoTracks().forEach(function (t) { t.enabled = false; });
    st.getAudioTracks()[0].onended = function () {
      if (S.mode === 'meet' && S.pc) { toast('Meetタブの共有が止まりました。AIに参加者の声が届きません', 9000); sysMsg('Meetタブの音声の取り込みが止まりました'); }
    };
    return st;
  }
  function mixInputs(mic, tab) {
    var c = ctx(), dest = c.createMediaStreamDestination();
    var gMic = c.createGain(), gTab = c.createGain();
    var sMic = c.createMediaStreamSource(mic), sTab = c.createMediaStreamSource(tab);
    sMic.connect(gMic); gMic.connect(dest);
    sTab.connect(gTab); gTab.connect(dest);
    S.mix = { dest: dest, gMic: gMic, gTab: gTab, aMic: analyser(sMic), aTab: analyser(sTab) };
    S.an_user = analyser(gMic); // 中央の丸は自分＋参加者の声で動かす
    S.an_peer = S.mix.aTab;
    clearInterval(S.mix.timer);
    S.mix.timer = setInterval(function () {
      var now = Date.now();
      S.energy.push({ t: now, self: rms(S.mix.aMic), peer: rms(S.mix.aTab) });
      while (S.energy.length && now - S.energy[0].t > 6000) S.energy.shift();
    }, 100);
    return dest.stream;
  }
  // 直近2.5秒でどちらの声が大きかったか（あなた／会議の参加者）
  function dominant() {
    var now = Date.now(), a = 0, b = 0;
    S.energy.forEach(function (e) { if (now - e.t < 2500) { a += e.self; b += e.peer; } });
    if (a + b < 0.05) return null;
    return b > a * 1.3 ? 'peer' : 'self';
  }
  function demoInput() {
    var c = ctx(), dest = c.createMediaStreamDestination(), bus = c.createGain();
    bus.connect(dest);
    S.demo.dest = dest; S.demo.bus = bus;
    S.an_user = analyser(bus);
    return dest.stream;
  }

  // ---------------- GPT-Live 接続 ----------------
  async function connect(resume) {
    if (S.pc) return;
    ensureConv();
    setStatus('busy', '接続中…');
    setState('接続しています', S.mode === 'meet' ? '…共有の画面でMeetのタブを選び、「タブの音声も共有する」をオンにしてください' : '…マイクの許可を求められたら「許可」を押してください');
    $('#btnStart') && ($('#btnStart').disabled = true);
    try {
      ctx();
      var input;
      if (S.mode === 'demo') {
        input = demoInput();
      } else {
        // getDisplayMedia はクリック直後に呼ぶ（マイクの許可より先に）
        if (S.mode === 'meet' && !(S.meet && S.meet.getAudioTracks()[0] && S.meet.getAudioTracks()[0].readyState === 'live')) S.meet = await captureMeet();
        // ヘッドホン利用時はエコー除去を切る（AIの声と重なってもあなたの声が削られにくくなる）
        var hp = $('#headphones') && $('#headphones').checked;
        var mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: !hp, noiseSuppression: true, autoGainControl: true } });
        S.mic = mic;
        if (S.mode === 'meet') input = mixInputs(mic, S.meet);
        else { input = mic; S.an_user = analyser(ctx().createMediaStreamSource(mic)); }
      }
      var pc = new RTCPeerConnection();
      S.pc = pc;
      var audio = $('#remote');
      pc.ontrack = function (e) {
        var stream = e.streams && e.streams[0] ? e.streams[0] : new MediaStream([e.track]);
        audio.srcObject = stream; applyVol();
        audio.play().catch(function () { toast('画面を一度クリックすると、' + AI_NAME + 'の声が聞こえます'); });
        S.an_ai = analyser(ctx().createMediaStreamSource(stream));
        startMeter();
      };
      input.getAudioTracks().forEach(function (t) { pc.addTrack(t, input); });
      startMeter();
      var dc = pc.createDataChannel('oai-events');
      S.dc = dc;
      dc.onmessage = function (m) { try { onEvent(JSON.parse(m.data)); } catch (e) { console.warn(e); } };
      dc.onclose = function () { if (!S.closing) disconnected('接続が切れました'); };
      pc.onconnectionstatechange = function () { if (pc.connectionState === 'failed') disconnected('接続が切れました'); };
      var offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await waitIce(pc);
      var r = await api('live.create', { sdp: pc.localDescription.sdp, mode: S.mode, history: resume ? historyForResume() : [] }, { timeout: 45000 });
      S.sessionId = r.sessionId;
      await pc.setRemoteDescription({ type: 'answer', sdp: r.sdp });
      $('#welcome') && ($('#welcome').hidden = true);
    } catch (e) {
      console.error(e);
      cleanup();
      var msg = e && e.name === 'NotAllowedError' ? '共有またはマイクの使用が許可されませんでした' : (e.message || e);
      setStatus('err', '接続エラー'); setState('接続できませんでした', '：' + msg);
      toast('接続できませんでした：' + msg, 9000);
      if ($('#btnStart')) $('#btnStart').disabled = false;
      if (S.mode === 'demo') S.demo = null;
    }
  }

  function onEvent(ev) {
    switch (ev.type) {
      case 'session.started':
        S.ready = true; S.startedAt = S.startedAt || Date.now();
        setStatus('live', '会話中');
        setState(listenOnly() ? '聞き取り中' : '会話中', S.mode === 'meet' ? '会議の皆さんの声を聞いています（AIは話しません）' : (S.mode === 'demo' ? 'サンプル音声で自動検証しています' : AI_NAME + 'に話しかけてください'));
        $('#btnMute').disabled = S.mode === 'demo'; $('#btnSend').disabled = false; $('#btnEnd').hidden = false;
        sysMsg(hhmm() + (S.mode === 'meet' ? ' 会議の聞き取りを開始しました（AIは話さず、資料の下書きだけを作ります）' : ' 会話を開始しました' + (S.mode === 'demo' ? '（サンプル音声での検証）' : '')));
        if (S.mode === 'meet') sysMsg('資料ができていく様子を参加者に見せたいときは、Meetの「画面を共有」→「タブ」でこのタブを選んでください（音声の共有は不要です）');
        if (S.draft) setTimeout(function () { steer(S.draft); }, 1500);
        if (S.mode === 'demo') demoLoop();
        break;
      case 'session.input_transcript.delta': addDelta('user', ev.delta, ev.start_ms, ev.end_ms); break;
      case 'session.output_transcript.delta': addDelta('ai', ev.delta, ev.start_ms, ev.end_ms); break;
      case 'session.delegation.created': onDelegation(ev); break;
      case 'session.usage.updated': S.usageSec = (ev.usage && ev.usage.seconds) || S.usageSec; updateUsage(); break;
      case 'session.closed': S.usageSec = (ev.usage && ev.usage.seconds) || S.usageSec; finishSession(); break;
      case 'error':
        console.warn('Live error', ev.error);
        if (ev.error && !ev.error.client_event_id) toast(AI_NAME + '：' + (ev.error.message || ev.error.code || 'エラー'));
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
      b.querySelector('button').onclick = function () { b.remove(); if (S.mode === 'demo') S.mode = 'face'; connect(true); };
    }
    scrollDown(true);
  }
  function cleanup() {
    S.ready = false;
    try { S.mic && S.mic.getTracks().forEach(function (t) { t.stop(); }); } catch (e) { }
    try { S.dc && S.dc.close(); } catch (e) { }
    try { S.pc && S.pc.close(); } catch (e) { }
    if (S.mix) { clearInterval(S.mix.timer); S.mix = null; }
    if (S.demo) S.demo.stopped = true;
    S.pc = null; S.dc = null; S.mic = null; S.an_user = null; S.an_ai = null;
    S.cur = { user: null, ai: null };
    $('#remote').srcObject = null;
    $('#btnMute').disabled = true; $('#btnSend').disabled = true; $('#btnEnd').hidden = true;
    $('#orb').className = 'orb idle';
    S.muted = false; $('#btnMute').classList.remove('on'); $('#btnMute').setAttribute('aria-pressed', 'false'); $('#muteLabel').textContent = 'ミュート';
    S.vol = { duck: 1, gate: 1 }; $('#remote').volume = 1; $('#remote').muted = false;
  }
  function stopMeet() {
    try { S.meet && S.meet.getTracks().forEach(function (t) { t.stop(); }); } catch (e) { }
    S.meet = null;
  }
  function finishSession() {
    S.closing = false;
    cleanup();
    setStatus('', '終了'); setState('会話を終了しました', S.gen.running ? '資料を作成しています。できあがったら音声でお知らせします' : '');
    sysMsg(hhmm() + ' 会話を終了しました');
    queueSave(0);
    var again = document.createElement('div'); again.className = 'sys';
    again.innerHTML = '<button class="cta" style="max-width:240px;margin:0 auto">続きから話す</button>';
    again.querySelector('button').onclick = function () { again.remove(); if (S.mode === 'demo') S.mode = 'face'; connect(true); };
    msgs.appendChild(again); scrollDown(true);
  }
  function endSession() {
    if (!S.dc || S.dc.readyState !== 'open') { finishSession(); return; }
    S.closing = true;
    setState('終了しています', '…');
    send({ type: 'session.close' });
    setTimeout(function () { if (S.closing) finishSession(); }, 9000);
  }

  // 音量メーター（中央の丸）と、AIが話しているかの検出
  function startMeter() {
    if (startMeter._raf) return;
    (function loop() {
      var u = S.muted ? 0 : level(S.an_user), a = listenOnly() ? 0 : level(S.an_ai);
      var now = Date.now();
      if (a > 0.04) {
        S.lastAiLoudAt = now;
        if (S.demo && S.demo.waitFrom && !S.demo.cur.audioLatency && now > S.demo.waitFrom) S.demo.cur.audioLatency = now - S.demo.waitFrom;
      }
      var orb = $('#orb');
      if (S.ready) {
        var v = Math.max(u, a);
        orb.className = 'orb ' + (a > u ? 'ai' : '');
        orb.style.setProperty('--s', (1 + v * 0.35).toFixed(3));
        orb.style.setProperty('--u', Math.min(1, v * 2).toFixed(3));
      }
      startMeter._raf = requestAnimationFrame(loop);
    })();
  }

  // あなたが話し始めたら、AIの声を一時的に小さくする（話をさえぎりやすくし、マイクへの回り込みも減らす）
  var duck = { hot: 0, quietSince: 0, on: false };
  setInterval(function () {
    if (!S.ready || !S.an_user || !S.an_ai || S.mode === 'demo') return;
    var u = S.muted ? 0 : level(S.an_user), a = level(S.an_ai), now = Date.now();
    if (u > 0.15) S.userLoudAt = now;
    if (u > 0.15 && a > 0.03) { duck.hot++; duck.quietSince = 0; } else { duck.hot = 0; if (!duck.quietSince) duck.quietSince = now; }
    if (!duck.on && duck.hot >= 2) { duck.on = true; S.vol.duck = 0.25; applyVol(); }
    if (duck.on && duck.quietSince && now - duck.quietSince > 700) { duck.on = false; S.vol.duck = 1; applyVol(); }
  }, 80);

  // ---------------- サンプル音声による検証（デモ） ----------------
  // ユーザー役（TBMマーケティング部の社員）の発言をAIが作り、合成音声にしてGPT-Liveへ流し込む。
  // 1往復ごとに「音声認識の一致率」と「話し終えてからAIが話し始めるまでの時間」を測る。
  function normJa(t) {
    return String(t || '').replace(/[！-～]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); })
      .toLowerCase().replace(/[\s、。，．,.!?！？「」『』（）()・…ー〜~\-:：;；"'’”“]/g, '');
  }
  function lev(a, b) {
    var m = a.length, n = b.length, prev = [], cur = [];
    for (var j = 0; j <= n; j++) prev[j] = j;
    for (var i = 1; i <= m; i++) {
      cur = [i];
      for (var k = 1; k <= n; k++) cur[k] = Math.min(prev[k] + 1, cur[k - 1] + 1, prev[k - 1] + (a[i - 1] === b[k - 1] ? 0 : 1));
      prev = cur;
    }
    return prev[n];
  }
  function waitAiDone(since, maxMs) {
    return new Promise(function (resolve) {
      var t0 = Date.now();
      (function chk() {
        if (!S.demo || S.demo.stopped) return resolve(false);
        var now = Date.now();
        var spoke = S.lastAiDeltaAt > since;
        if (spoke && now - S.lastAiLoudAt > 1400 && now - S.lastAiDeltaAt > 1400) return resolve(true);
        if (now - t0 > (maxMs || 45000)) return resolve(spoke);
        setTimeout(chk, 200);
      })();
    });
  }
  async function playDemo(b64) {
    var bin = atob(b64), bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    var c = ctx();
    var buf = await c.decodeAudioData(bytes.buffer);
    var src = c.createBufferSource(); src.buffer = buf;
    src.connect(S.demo.bus); src.connect(c.destination);
    return new Promise(function (res) { src.onended = function () { res(buf.duration); }; src.start(); });
  }
  function demoCard() {
    var d = S.demo; if (!d) return;
    if (!d.card) { d.card = document.createElement('div'); d.card.className = 'metrics'; msgs.appendChild(d.card); }
    var done = d.turns.filter(function (t) { return t.cer != null; });
    var avg = function (xs) { xs = xs.filter(function (x) { return x != null; }); return xs.length ? xs.reduce(function (a, b) { return a + b; }, 0) / xs.length : null; };
    var acc = avg(done.map(function (t) { return 1 - t.cer; })), lat = avg(d.turns.map(function (t) { return t.audioLatency; }));
    d.summary = { turns: d.turns.length, accuracy: acc, latencyMs: lat };
    d.card.innerHTML = '<b>サンプル音声での計測</b>' +
      '<table><tr><th>#</th><th>話した内容（ユーザー役）</th><th>認識の一致率</th><th>AIが話し始めるまで</th></tr>' +
      d.turns.map(function (t, i) {
        return '<tr><td>' + (i + 1) + '</td><td>' + Preview.esc(t.text.slice(0, 40)) + (t.text.length > 40 ? '…' : '') + '</td><td>' + (t.cer == null ? '…' : Math.round((1 - t.cer) * 100) + '%') + '</td><td>' + (t.audioLatency ? (t.audioLatency / 1000).toFixed(1) + '秒' : '…') + '</td></tr>';
      }).join('') + '</table>' +
      '<small>平均 一致率 ' + (acc == null ? '–' : Math.round(acc * 100) + '%') + '・応答開始 ' + (lat == null ? '–' : (lat / 1000).toFixed(1) + '秒') + '（一致率は句読点を除いた文字単位の概算。表記ゆれも不一致に数えます）</small>';
    scrollDown();
  }
  function scoreTurn(t) {
    if (!t || t.cer != null) return;
    var hyp = S.bubbles.slice(t.bubbleIndex).filter(function (b) { return b.role === 'user' && !b.typed; }).map(function (b) { return b.text; }).join('');
    var a = normJa(t.text), h = normJa(hyp);
    t.heard = hyp;
    t.cer = a.length ? Math.min(1, lev(a, h) / a.length) : null;
  }
  async function demoLoop() {
    var d = S.demo; if (!d || d.running) return;
    d.running = true;
    var since = 0;
    try {
      for (var turn = 1; turn <= d.max; turn++) {
        var ok = await waitAiDone(since, 45000);
        if (!S.demo || d.stopped) return;
        if (d.cur) { scoreTurn(d.cur); demoCard(); }
        if (S.gen.running) break;
        var r = await api('demo.turn', { turn: turn, max: d.max, transcript: transcriptText(12000) }, { timeout: 90000 });
        if (d.stopped) return;
        var t = { text: r.text, genMs: r.genMs, ttsMs: r.ttsMs, bubbleIndex: S.bubbles.length, startedAt: Date.now() };
        d.cur = t; d.turns.push(t); d.waitFrom = 0; demoCard();
        var dur = await playDemo(r.audio);
        t.playSec = dur;
        since = Date.now(); d.waitFrom = since;
        if (r.done) { d.finalAt = since; break; }
      }
      // 最後のターン（資料作成の依頼）の後: 委譲で生成が始まるのを待ち、始まらなければこちらで開始する
      await waitAiDone(since, 30000);
      if (d.cur) { scoreTurn(d.cur); demoCard(); }
      var t1 = Date.now();
      while (!S.gen.running && !S.final && Date.now() - t1 < 25000) await sleep(500);
      d.delegated = S.gen.running;
      d.genStartMs = Date.now() - (d.finalAt || t1);
      if (!S.gen.running && !S.final) finishConversation('demo');
      sysMsg('サンプル音声の会話が終わりました' + (d.delegated ? '（AIが会話を締めくくり、資料作成を始めました）' : ''));
    } catch (e) {
      console.error(e); toast('サンプル音声の検証でエラー：' + e.message, 9000);
    } finally { d.running = false; }
  }

  // ---------------- 会話の終了 → 資料作成 ----------------
  // 「終了」ボタン・「終わり」の声・AIの締めくくり（委譲）のどれでも、会話を閉じてから資料作成を自動で始める
  var END_RE = /^(じゃあ|では|それでは|はい|えっと|えーと|あの|うん|そうしたら|そしたら|よし)*(今日は|本日は|今回は)?(これで|以上で|ここで|ここまでで)?(会話|ヒアリング|話|打ち合わせ|この話)?(を|は)?(終わり|終了|おしまい|終わら|終え)(です|ます|にします|にしましょう|にしてください|でお願いします|でいいです|で大丈夫です|しましょう|します|してください|して|したいです|せてください|てください|ましょう|ようと思います|たいです|で|ね|よ)*$/;
  function isEndRequest(t) {
    var n = String(t || '').replace(/[\s、。,.!?！？…〜「」]/g, '');
    return n.length > 0 && n.length <= 30 && END_RE.test(n);
  }
  // 対面の会話で、あなたの発話が「終わり」「終了します」などだけなら、終了ボタンと同じ扱いにする
  setInterval(function () {
    if (S.mode !== 'face' || !S.ready || S.ending) return;
    for (var i = S.bubbles.length - 1; i >= 0; i--) {
      var b = S.bubbles[i];
      if (b.role !== 'user' || b.typed) continue;
      if (Date.now() - b.touched < 1000 || b.endChecked === b.text.length) return;
      b.endChecked = b.text.length;
      if (isEndRequest(b.text)) finishConversation('voice');
      return;
    }
  }, 300);
  // AIが話していれば話し終えるまで待つ（話し始めないまま3秒たてば待たない）
  function waitAiQuiet(maxMs) {
    var t0 = Date.now();
    return new Promise(function (resolve) {
      (function chk() {
        var now = Date.now(), last = Math.max(S.lastAiDeltaAt || 0, S.lastAiLoudAt || 0);
        if ((now - last > 1200 && now - t0 > 3000) || now - t0 > maxMs || !S.ready) return resolve();
        setTimeout(chk, 200);
      })();
    });
  }
  async function finishConversation(source) {
    if (S.ending) return;
    if (!S.ready && !S.pc) { autoGenerate(); return; }
    S.ending = true;
    try {
      $('#btnEnd').hidden = true;
      if (source !== 'button') { setState('会話を終えています', '…'); await waitAiQuiet(source === 'ai' ? 20000 : 10000); }
      var why = { button: '「終了」ボタン', voice: '「終わり」の言葉', ai: 'ヒアリングAIの締めくくり', demo: 'サンプル音声の検証の終了' }[source] || '';
      sysMsg(hhmm() + ' ' + why + 'で会話を終えました。資料の作成を始めます');
      autoGenerate();
      stopMeet();
      endSession();
    } finally { S.ending = false; }
  }
  function autoGenerate() {
    var tx = transcriptText();
    if (!/(^|\n)(ユーザー|参加者)/.test(tx)) return; // まだ何も話していない
    if (S.gen.running) { S.genAgain = true; toast('いま作成中の資料ができたら、続きの会話も入れて作り直します', 7000); return; }
    if (S.final && S.genFrom && tx.length <= S.genFrom) return; // 前回の作成から新しい会話がない
    startGeneration('end');
  }

  // ---------------- 資料ができたことを音声で知らせる ----------------
  // 会話中ならヒアリングAIが話す。会話を終えた後は、同じ声のGPT-Liveを短時間だけつないで読み上げる
  //（つながらなければブラウザの読み上げ機能で代わりに読む）
  function notifyDone(text) {
    if (S.ready && !listenOnly()) { say(text); return; }
    announce(text);
  }
  async function announce(text) {
    try { await liveSay(text); }
    catch (e) { console.warn('announce', e); speakFallback(text); }
  }
  function speakFallback(text) {
    try { var u = new SpeechSynthesisUtterance(text); u.lang = 'ja-JP'; u.rate = 1.05; speechSynthesis.speak(u); } catch (e) { }
  }
  async function liveSay(text) {
    var c = ctx(), dest = c.createMediaStreamDestination(), osc = c.createOscillator(), g = c.createGain();
    g.gain.value = 0; osc.connect(g); g.connect(dest); osc.start(); // マイクは使わない（無音を送る）
    var pc = new RTCPeerConnection(), dc = pc.createDataChannel('oai-events'), au = new Audio(), an = null;
    au.autoplay = true;
    pc.ontrack = function (e) { var st = e.streams && e.streams[0] ? e.streams[0] : new MediaStream([e.track]); au.srcObject = st; au.play().catch(function () { }); an = analyser(c.createMediaStreamSource(st)); };
    dest.stream.getAudioTracks().forEach(function (t) { pc.addTrack(t, dest.stream); });
    try {
      var offer = await pc.createOffer(); await pc.setLocalDescription(offer); await waitIce(pc);
      var r = await api('live.create', { sdp: pc.localDescription.sdp, mode: 'notify', text: text, history: [] }, { timeout: 45000 });
      await pc.setRemoteDescription({ type: 'answer', sdp: r.sdp });
    } catch (e) { try { pc.close(); osc.stop(); } catch (e2) { } throw e; }
    return new Promise(function (resolve, reject) {
      var t0 = Date.now(), spokeAt = 0, lastAct = 0;
      dc.onmessage = function (m) { try { var ev = JSON.parse(m.data); if (ev.type === 'session.output_transcript.delta') { spokeAt = spokeAt || Date.now(); lastAct = Date.now(); } } catch (e) { } };
      var timer = setInterval(function () {
        var now = Date.now();
        if (an && level(an) > 0.02) lastAct = now;
        if (spokeAt && now - lastAct > 1500) done(true);
        else if (!spokeAt && now - t0 > 15000) done(false);
        else if (now - t0 > 60000) done(!!spokeAt);
      }, 200);
      function done(ok) {
        clearInterval(timer);
        try { dc.send(JSON.stringify({ type: 'session.close' })); } catch (e) { }
        setTimeout(function () { try { pc.close(); osc.stop(); } catch (e) { } }, 800);
        if (ok) resolve(); else reject(new Error('読み上げが始まりませんでした'));
      }
    });
  }

  // ---------------- 入力・ボタン ----------------
  // 利用シーン（対面・1対1 / Google Meet会議）
  document.querySelectorAll('#modeSeg button').forEach(function (b) {
    b.onclick = function () {
      S.mode = b.dataset.mode;
      document.querySelectorAll('#modeSeg button').forEach(function (x) { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', x === b ? 'true' : 'false'); });
      $('#meetGuide').hidden = S.mode !== 'meet';
      $('#btnStartLabel').textContent = S.mode === 'meet' ? 'Meetの会議の聞き取りをはじめる' : '会話をはじめる';
    };
  });
  $('#btnStart').onclick = function () { connect(false); };
  // サンプル音声での自動検証（画面のボタンは無し。開発者がコンソールから window.__lh.demo() で起動する）
  function startDemo() {
    if (S.pc) return;
    S.mode = 'demo';
    S.demo = { max: 24, turns: [], cur: null, stopped: false };
    toast('サンプル音声（AIの合成音声）で、TBMマーケティング部のヒアリングを自動で再現します', 6000);
    connect(false);
  };
  $('#btnEnd').onclick = function () { finishConversation('button'); };
  // 自分のマイクの一時ミュート（会話は続いたまま、あなたの声だけAIに届かなくなる）
  function setMuted(on) {
    S.muted = !!on;
    if (S.mode === 'meet') {
      // 会議モード: 自分のマイクだけ止め、参加者の声は引き続きAIに届ける
      if (S.mix) S.mix.gMic.gain.value = S.muted ? 0 : 1;
    } else {
      if (S.mic) S.mic.getAudioTracks().forEach(function (t) { t.enabled = !S.muted; });
      send({ type: S.muted ? 'session.input_audio.mute' : 'session.input_audio.unmute' });
    }
    var btn = $('#btnMute');
    btn.classList.toggle('on', S.muted);
    btn.setAttribute('aria-pressed', S.muted ? 'true' : 'false');
    $('#muteLabel').textContent = S.muted ? 'ミュート中' : 'ミュート';
    if (!S.ready) return;
    setState(S.muted ? 'ミュート中' : (listenOnly() ? '聞き取り中' : '会話中'),
      S.muted ? (S.mode === 'meet' ? 'あなたの声はAIに届いていません（参加者の声は届いています）' : 'あなたの声はAIに届いていません。もう一度押すと再開します')
        : (S.mode === 'meet' ? '会議の皆さんの声を聞いています（AIは話しません）' : AI_NAME + 'に話しかけてください'));
  }
  $('#btnMute').onclick = function () { setMuted(!S.muted); };
  // キーボードの M でミュートを切り替え（文字入力中は除く）
  document.addEventListener('keydown', function (e) {
    if ((e.key === 'm' || e.key === 'M') && !e.ctrlKey && !e.metaKey && !e.altKey && S.ready && !$('#btnMute').disabled) {
      var tag = (document.activeElement && document.activeElement.tagName) || '';
      if (/INPUT|TEXTAREA|SELECT/.test(tag)) return;
      e.preventDefault(); setMuted(!S.muted);
    }
  });
  try { if (store('lh_hp')) $('#headphones').checked = true; } catch (e) { }
  $('#headphones').onchange = function () { store('lh_hp', this.checked ? 1 : null); };
  $('#txt').addEventListener('input', function () { $('#btnSend').disabled = !S.ready || !this.value.trim(); });
  $('#form').onsubmit = function (e) {
    e.preventDefault();
    var v = $('#txt').value.trim(); if (!v || !S.ready) return;
    if (S.mode !== 'meet' && isEndRequest(v)) { $('#txt').value = ''; $('#btnSend').disabled = true; finishConversation('voice'); return; }
    var b = newBubble('user', 0, true); b.text = v; paint(b); b.el.classList.remove('typing');
    S.cur.user = null; S.newUserChars += v.length; S.lastUserAt = Date.now() - 3000;
    // 聞き取り専用では、入力はメモとして資料に反映するだけ（AIは返答しない）
    if (!listenOnly()) { pickAck(); }
    if (!listenOnly()) think('ユーザーがキーボードで次のように入力しました：「' + v + '」。これに声で自然に返答してください。');
    $('#txt').value = ''; $('#btnSend').disabled = true; persist();
  };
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
    var items = [], old = [], err = '';
    try { items = (await api('conv.list', {}, { timeout: 60000 })).items || []; } catch (e) { err = e.message; }
    try { old = (await api('history', {})).items || []; } catch (e) { }
    var esc = Preview.esc, ids = {}, docs = {};
    items.forEach(function (it) { ids[it.id] = 1; if (it.docUrl) docs[it.docUrl] = 1; });
    var local = (store('lh_cidx') || []).map(function (id) { return store('lh_c_' + id); }).filter(function (x) {
      return x && x.id && !ids[x.id] && (x.bubbles || []).some(function (b) { return b.r === 'user'; });
    });
    var link = function (u, t) { return u ? '<a href="' + esc(u) + '" target="_blank" rel="noopener">' + t + '</a>' : ''; };
    var modeName = { face: '対面', meet: 'Meet会議', demo: 'サンプル音声' };
    var h = items.map(function (it) {
      return '<li><small>' + esc(it.started) + '　発言' + esc(it.count) + '件　' + esc(modeName[it.mode] || '') + '　' + esc(it.state || '') + '</small><b>' + esc(it.title || '（タイトル未定）') + '</b><div>' +
        '<button class="mini" data-open="' + esc(it.id) + '">画面で開く</button>' + link(it.logUrl, '会話ログ') + link(it.slidesUrl, 'スライド') + link(it.docUrl, 'ドキュメント') + '</div></li>';
    }).join('');
    if (local.length) h += '<li class="hsep">この端末にだけ残っている会話</li>' + local.map(function (x) {
      var first = (x.bubbles.filter(function (b) { return b.r === 'user'; })[0] || {}).t || '';
      return '<li><small>' + esc(new Date(x.startedAt || x.at).toLocaleString('ja-JP')) + '</small><b>' + esc(x.title || first.slice(0, 30) || '（タイトル未定）') + '</b><div>' +
        '<button class="mini" data-local="' + esc(x.id) + '">画面で開いて保存する</button></div></li>';
    }).join('');
    var olds = old.filter(function (it) { return it.docUrl && !docs[it.docUrl]; });
    if (olds.length) h += '<li class="hsep">会話ログの保存を始める前に作った資料</li>' + olds.map(function (it) {
      return '<li><small>' + esc(it.date) + '</small><b>' + esc(it.title || '（無題）') + '</b><div>' + link(it.slidesUrl, 'スライド') + link(it.docUrl, 'ドキュメント') + '</div></li>';
    }).join('');
    $('#histList').innerHTML = h || (err ? '<li>読み込めませんでした：' + esc(err) + '</li>' : '<li>まだありません</li>');
    $('#histList').querySelectorAll('button[data-open],button[data-local]').forEach(function (btn) {
      btn.onclick = async function () {
        if (S.pc || S.ready || S.gen.running) { toast('会話中・作成中は開けません。終了してから開いてください'); return; }
        btn.disabled = true; btn.textContent = '開いています…';
        try {
          var d;
          if (btn.dataset.local) { d = store('lh_c_' + btn.dataset.local); d.saveNow = true; }
          else { var r = await api('conv.get', { id: btn.dataset.open }, { timeout: 60000 }); d = r.data; d.url = r.url; }
          if (S.convId && hasUserTalk()) await doSave();
          store('lh_open', d); location.reload();
        } catch (e) { btn.disabled = false; btn.textContent = '画面で開く'; toast('開けませんでした：' + e.message, 8000); }
      };
    });
  };
  $('#histClose').onclick = function () { $('#histBox').hidden = true; };
  $('#btnNew').onclick = async function () {
    if (S.ready || S.gen.running) { toast('会話中・作成中は新しく始められません。終了してから押してください'); return; }
    if (S.convId && hasUserTalk()) await doSave();
    store('lh_last', null); location.reload();
  };
  $('#btnNew2').onclick = function () { $('#btnNew').onclick(); };

  // ---------------- 会話中の下書き ----------------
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
  // 質問どうしの似ている度合い（0〜1）。助詞や「ですか」などを除いた2文字ずつの重なりで測る
  function qGrams(s) {
    s = String(s).replace(/(ですか|ますか|でしょうか|ください|教えて|ありますか|いますか|ですね|ちなみに|例えば|それでは|では|その|この|って|は|が|を|に|で|と|の|も|か|ね|よ)/g, '').replace(/[\s、。？?！!「」（）()・,.]/g, '');
    var o = {}; for (var i = 0; i < s.length - 1; i++) o[s.substr(i, 2)] = 1; return o;
  }
  function similar(a, b) {
    var A = qGrams(a), B = qGrams(b), ka = Object.keys(A), kb = Object.keys(B);
    if (ka.length < 2 || kb.length < 2) return 0;
    var n = 0; ka.forEach(function (k) { if (B[k]) n++; });
    return 2 * n / (ka.length + kb.length);
  }
  function steer(d) {
    if (listenOnly() || !S.ready || S.gen.running || S.final || !d) return;
    var c = d.coverage || {};
    var low = ASPECTS.filter(function (a) { return (Number(c[a.key]) || 0) < 80; }).map(function (a) { return a.label; });
    // すでにAIが聞いた質問と似た候補は渡さない（同じ質問のくり返しを防ぐ）
    var asked = S.bubbles.filter(function (b) { return b.role === 'ai' && !b.bc && b.text.trim(); }).slice(-60).map(function (b) { return b.text; });
    var qs = (d.next_questions || []).filter(function (q) { return !asked.some(function (a) { return similar(a, q) >= 0.45; }); }).slice(0, 3);
    var msg = '（裏方メモ・読み上げない）ヒアリング充足度は平均' + avgCov(d) + '%。' +
      (low.length ? 'まだ十分でない観点: ' + low.join('、') + '。これらが80%以上になるまで、要約や資料作成には進まず聞き続けてください。ただし、すでに聞いたことや似たことは聞き直さず、簡単なことは推察で補い、セキュリティや社内規程などは聞かないでください。画面と操作の使い勝手のすり合わせを優先してください。' : 'すべての観点が80%以上になりました。チェックリストに聞き残しがないか確かめ、なければ要点を要約して抜けや間違いがないか確認し、同意を得たら資料作成をバックエンドに任せてください。') +
      (qs.length && low.length ? '次に聞くと良い質問の候補: ' + qs.map(function (q, i) { return (i + 1) + '. ' + q; }).join(' ') + '。' : '') +
      '会話の流れを優先し、自然なタイミングで1つずつ聞いてください。';
    think(msg);
  }

  // ---------------- 委譲（ヒアリングAI → 裏方） ----------------
  async function onDelegation(ev) {
    var id = ev.delegation && ev.delegation.id;
    if (!id || listenOnly()) return;
    try {
      var r = await api('delegate', { transcript: transcriptText(12000), draft: slim(S.draft), generating: S.gen.running }, { timeout: 45000 });
      say(r.speech || '承知しました。', id);
      // AIが会話を締めくくった: 話し終えるのを待って会話を閉じ、資料作成を始める
      if (r.action === 'generate') finishConversation('ai');
    } catch (e) {
      console.warn(e);
      say('すみません、裏側の処理でエラーが起きました。もう一度お願いできますか。', id);
    }
  }

  // ---------------- 最終版の生成 ----------------
  function elapsed() { var s = Math.round((Date.now() - (S.gen.t0 || Date.now())) / 1000); return '経過 ' + Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2); }
  // 資料の作成はサーバー（GAS）のジョブで進める。画面を閉じても、新しい会話を始めても、サーバーが最後まで作る。
  // 画面を開いている間は、画面がジョブを進めながら進み具合を表示する
  async function startGeneration(source) {
    if (S.gen.running) { toast('資料を作成中です'); return; }
    if (!transcriptText().trim()) { toast('まだ会話がありません'); return; }
    ensureConv();
    S.gen = { running: true, stage: 'reason', t0: Date.now(), slideDone: 0, slideTotal: 0, docDone: false, effort: $('#effort').value };
    if (matchMedia('(max-width: 900px)').matches) docsUpdated(); else showPane('docs');
    S.genFrom = transcriptText().length;
    if (S.final) { S.final = null; S.thumbs = []; }
    renderStage();
    var memo = S.demo && S.demo.summary ? JSON.stringify({ demo: S.demo.summary, delegated: !!S.demo.delegated }) : '';
    try {
      var st = null;
      for (var tries = 0; !st; tries++) {
        try {
          st = await api('gen.start', { conv: convPayload(), transcript: transcriptText(300000), draft: slim(S.draft), effort: $('#effort').value, mode: S.mode, memo: memo, liveSeconds: S.usageSec, sessionId: S.sessionId || '', source: source || '' }, { timeout: 300000 });
        } catch (e1) { if (tries >= 2 || !/OpenAI 5\d\d|OpenAI 429|タイムアウト/.test(e1.message)) throw e1; await sleep(4000); }
      }
      if (st.url) { S.convUrl = st.url; setLinks(); }
      await followJob(st);
    } catch (e) { genFailed(e.message); }
    finally { afterGen(); }
  }
  function afterGen() {
    S.gen.running = false;
    // 作成中に会話を続けて、もう一度終えていた場合は、続きの内容も入れて作り直す
    if (S.genAgain) { S.genAgain = false; if (transcriptText().length > (S.genFrom || 0)) setTimeout(function () { startGeneration('again'); }, 500); }
  }
  // サーバーのジョブの状態を画面に反映する
  var STEP_STAGE = { start: 'reason', reason: 'reason', sync: 'reason', init: 'build', build: 'build', finish: 'finish', doc: 'finish', final: 'finish', done: 'done', error: 'error' };
  function applyJob(st) {
    if (!st || !st.step || st.step === 'none') return;
    var g = S.gen;
    g.stage = STEP_STAGE[st.step] || g.stage; g.status = st.step === 'sync' || st.via === 'sync' ? 'sync' : (st.oaiStatus || g.status);
    if (st.t0) g.t0 = st.t0; if (st.model) g.model = st.model; if (st.effort) g.effort = st.effort;
    g.slideDone = st.slideDone || 0; g.slideTotal = st.slideTotal || 0; g.docDone = !!st.docUrl;
    g.reasonSec = st.reasonSec; g.buildSec = st.buildSec;
    if (st.spec && !S.final) { S.final = { spec: st.spec }; renderAll(st.spec, true); persist(); }
    if (S.final) {
      if (st.slidesUrl) S.final.slidesUrl = st.slidesUrl;
      if (st.docUrl) S.final.docUrl = st.docUrl;
      if (st.pages) S.final.pages = st.pages;
      if (st.step === 'done') S.final.warnings = st.warnings || [];
      setLinks();
    }
    (st.thumbs || []).forEach(function (u, i) { if (u && S.thumbs[i] !== u && S.final) { S.thumbs[i] = u; setThumb(i, u); } });
    renderStage();
  }
  // 画面を開いている間はジョブを進め、別の窓口（トリガー）が進めている間は状態だけを見る
  async function followJob(st) {
    S.gen.running = true;
    var id = st.id || S.convId, fails = 0;
    var watcher = setInterval(async function () {
      if (S.gen.peek) return; S.gen.peek = true;
      try { applyJob(await api('gen.status', { id: id, withSpec: !S.final }, { timeout: 60000 })); } catch (e) { }
      S.gen.peek = false;
    }, 5000);
    try {
      while (true) {
        applyJob(st);
        if (st.step === 'done') { jobDone(st); return; }
        if (st.step === 'error') throw new Error(st.error || '資料の作成でエラーが起きました');
        if (st.step === 'none') throw new Error('資料作成の記録が見つかりませんでした');
        await sleep(st.step === 'start' || st.step === 'reason' ? 5000 : 1500);
        try { st = await api('gen.step', { id: id, withSpec: !S.final }, { timeout: 420000 }); fails = 0; }
        catch (e) {
          // 画面とサーバーの通信が切れても、サーバー側の作成は続いている。少し待ってから様子を見直す
          if (++fails > 8) throw new Error('サーバーと通信できません（作成はサーバーで続いています。あとで履歴から開いてください）');
          await sleep(6000);
        }
      }
    } finally { clearInterval(watcher); }
  }
  function jobDone(st) {
    S.gen.stage = 'done'; S.gen.running = false; renderStage(); persist(); queueSave(0);
    var spec = S.final && S.final.spec;
    var title = st.title || (spec && (LH.clean(spec.project_name) || spec.project_title)) || '要件定義';
    if (!S.ready) setState('資料ができあがりました', '右上の「Googleスライドを開く」「Googleドキュメントを開く」から開けます');
    notifyDone('資料ができあがりました。「' + title + '」の要件定義書とスライドを、画面右上のボタンから開けます。');
    sysMsg('資料が完成しました：' + title + '（スライド ' + (st.pages || st.slideTotal || '') + 'ページ）');
  }
  function genFailed(msg) {
    console.error(msg);
    S.gen.stage = 'error'; S.gen.error = msg; S.gen.running = false; renderStage(); queueSave(0);
    toast('資料の作成でエラー：' + msg, 9000);
    if (!S.ready) setState('資料の作成でエラーが起きました', '「資料をもう一度作成する」を押してください');
    notifyDone('すみません、資料の作成中にエラーが起きました。画面の「資料をもう一度作成する」を押してください。');
    var rb = document.createElement('div'); rb.className = 'sys';
    rb.innerHTML = '<button class="cta" style="max-width:280px;margin:0 auto">資料をもう一度作成する</button>';
    rb.querySelector('button').onclick = function () { rb.remove(); startGeneration('retry'); };
    msgs.appendChild(rb); scrollDown(true);
  }
  // 履歴などから開いた会話: 作成中なら続きを表示し、資料がまだなら作成を始める
  async function resumeJob(opened) {
    var st;
    try { st = await api('gen.status', { id: S.convId, withSpec: !S.final }, { timeout: 60000 }); } catch (e) { return; }
    if (st.step === 'none' || !st.step) {
      if (opened && !(S.final && S.final.docUrl) && hasUserTalk()) {
        sysMsg('この会話はまだ資料になっていなかったので、資料の作成を始めました');
        startGeneration('resume');
      }
      return;
    }
    if (st.step === 'done') { applyJob(st); S.gen.stage = 'done'; renderStage(); persist(); return; }
    if (st.step === 'error') { applyJob(st); genFailed(st.error || 'エラー'); return; }
    sysMsg('資料を作成しています（サーバーで作成が続いていました）');
    S.gen = { running: true, stage: 'reason', t0: st.t0 || Date.now(), slideDone: 0, slideTotal: 0 };
    S.genFrom = transcriptText().length;
    try { await followJob(st); } catch (e) { genFailed(e.message); } finally { afterGen(); }
  }
  // ほかの会話の資料が、サーバーで作成中なら、できあがったときに知らせる
  async function watchOtherJobs() {
    var r; try { r = await api('gen.mine', {}, { timeout: 60000 }); } catch (e) { return; }
    var others = (r.items || []).filter(function (x) { return x.id !== S.convId; });
    if (!others.length) return;
    var timer = setInterval(async function () {
      for (var i = others.length - 1; i >= 0; i--) {
        try {
          var st = await api('gen.status', { id: others[i].id }, { timeout: 60000 });
          if (st.step === 'done') { toast('「' + (st.title || '前の会話') + '」の資料ができあがりました。「履歴」から開けます', 9000); sysMsg('前の会話「' + (st.title || '') + '」の資料ができあがりました（「履歴」から開けます）'); others.splice(i, 1); }
          else if (st.step === 'error' || st.step === 'none') others.splice(i, 1);
        } catch (e) { }
      }
      if (!others.length) clearInterval(timer);
    }, 30000);
  }
  function setLinks() {
    var a = $('#openSlides'), d = $('#openDoc'), f = S.final || {};
    if (f.slidesUrl) { a.href = f.slidesUrl; a.setAttribute('aria-disabled', 'false'); }
    if (f.docUrl) { d.href = f.docUrl; d.setAttribute('aria-disabled', 'false'); }
    if (S.convUrl) { var l = $('#openLog'); l.href = S.convUrl; l.setAttribute('aria-disabled', 'false'); }
  }

  // ---------------- 右ペインの描画 ----------------
  function renderStage() {
    var g = S.gen, spans = document.querySelectorAll('#track span');
    var idx = { live: 0, reason: 1, build: 2, finish: 3, done: 4, error: -1 }[g.stage];
    spans.forEach(function (s, i) { s.className = idx < 0 ? '' : (i < idx || g.stage === 'done' ? 'done' : (i === idx ? 'now' : '')); });
    if (g.stage === 'live' && !S.draft) spans[0].className = S.ready ? 'now' : '';
    var t = '';
    if (g.stage === 'live') t = S.draftBusy ? '<b>下書き</b>　会話の内容を整理しています…' : (S.draft ? '<b>下書き</b>　会話に合わせて更新中（充足度 ' + avgCov(S.draft) + '%）' : '<b>下書き</b>');
    else if (g.stage === 'reason') t = '<b>GPT-6.3 Astra が要件を整理中</b>　' + ({ queued: 'OpenAI側の順番待ち', in_progress: '思考中', sync: 'OpenAIの順番待ちを避けて直接作成中（推論の深さ「標準」・約3〜4分）' }[g.status] || '開始') + (g.t0 ? '（' + Math.max(0, Math.round((Date.now() - g.t0) / 60000)) + '分経過）' : '') + '・推論の深さ「' + ({ medium: '標準', high: '高', xhigh: '最高' }[g.effort || $('#effort').value] || '') + '」は' + ({ medium: '数分', high: '7分前後', xhigh: '10分以上' }[g.effort || $('#effort').value] || '数分') + 'かかります。画面を閉じても、作成はサーバーで最後まで続きます';
    else if (g.stage === 'build') t = '<b>TBMテンプレートでスライドを作成中</b>　スライド ' + (g.slideDone || 0) + '/' + (g.slideTotal || '–') + '・ドキュメント ' + (g.docDone ? '完了' : '作成待ち') + '（画面を閉じても続きます）';
    else if (g.stage === 'finish') t = '<b>仕上げ</b>　見本ページの削除と構成チェック中';
    else if (g.stage === 'done') t = '<b>完成</b>　右上のボタンからGoogleスライドとGoogleドキュメントを開けます' + (S.final && S.final.warnings && S.final.warnings.length ? '（要確認 ' + S.final.warnings.length + '件：' + Preview.esc(S.final.warnings.slice(0, 2).join('／')) + '）' : '');
    else if (g.stage === 'error') t = '<b>エラー</b>　' + Preview.esc(g.error || '') + '（「資料をもう一度作成する」で作り直せます）';
    $('#stageText').innerHTML = t;
    var d = S.final ? S.final.spec : S.draft;
    var c = (d && d.coverage) || {};
    $('#cov').innerHTML = d ? ASPECTS.map(function (a) {
      var v = Math.max(0, Math.min(100, Number(c[a.key]) || 0));
      return '<span>' + a.label + '<i style="--v:' + v + '%"></i></span>';
    }).join('') : '';
  }

  function renderAll(spec, isFinal) {
    var scenes = LH.scenes(spec);
    var box = $('#slides');
    if (!box.children.length || box.children.length !== scenes.length) {
      box.innerHTML = scenes.map(function (sc, i) {
        return '<div class="card" data-i="' + i + '"><header><span>' + (i + 1) + '. ' + Preview.esc(sc.label) + '</span><em>' + (isFinal ? '確定' : '下書き') + '</em></header><div class="view"></div></div>';
      }).join('');
      S.sceneSig = [];
    }
    scenes.forEach(function (sc, i) {
      var card = box.children[i];
      if (S.thumbs[i] && isFinal) return;
      var svg = Preview.sceneSVG(sc, i + 1);
      if (S.sceneSig[i] === svg) return;
      var first = S.sceneSig[i] == null;
      S.sceneSig[i] = svg;
      card.querySelector('.view').innerHTML = svg;
      card.querySelector('header span').textContent = (i + 1) + '. ' + sc.label;
      var em = card.querySelector('header em'); em.textContent = isFinal ? '確定' : '下書き'; em.className = '';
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
    // 履歴から「画面で開く」を押したとき
    var open = store('lh_open');
    if (open) {
      store('lh_open', null);
      loadConversation(open);
      sysMsg((open.title ? '「' + open.title + '」の' : '') + '会話を履歴から開きました。「続きから話す」で会話を続けられます');
      if (open.saveNow) queueSave(0);
      resumeJob(true);
      return;
    }
    var last = store('lh_last');
    if (!last || Date.now() - last.at > 24 * 3600 * 1000 || !last.bubbles || !last.bubbles.length) return;
    var w = $('#welcome');
    var bar = document.createElement('div'); bar.className = 'sys';
    bar.innerHTML = '<span>前回の会話（' + new Date(last.at).toLocaleString('ja-JP') + '）が残っています　</span> <button class="ghost" style="color:#fff">表示する</button>';
    w.parentNode.insertBefore(bar, w);
    bar.querySelector('button').onclick = function () {
      bar.remove();
      loadConversation(last);
      if (!last.url) queueSave(0);
      resumeJob(true);
    };
  }

  emptyPreview();
  renderStage();
  if (!window.RTCPeerConnection || !navigator.mediaDevices) toast('このブラウザは音声会話に対応していません。Chromeなどの最新ブラウザで開いてください。', 9000);
  initAuth().then(function (ok) { if (ok) { restore(); watchOtherJobs(); } });
  // 動作確認用
  window.__lh = { S: S, renderAll: renderAll, api: api, startGeneration: startGeneration, connect: connect, endSession: endSession, demo: startDemo, finish: finishConversation, announce: announce, isEndRequest: isEndRequest };
})();
