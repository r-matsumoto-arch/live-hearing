/*
 * shared.js — 画面（プレビュー）とGAS（Googleスライド作成）で共通に使うロジック。
 * 要件JSON(spec) → スライドごとの図形リスト（720×405pt座標）に変換する。
 * ブラウザではSVGに、GASではSlidesAppの図形に描き起こすので、プレビューと完成品の見た目がそろう。
 * ※ GASでも動くよう、モジュール構文やブラウザ専用APIは使わない。
 */
var LH = (function () {
  var W = 720, H = 405;
  var FONT = 'Noto Sans JP';
  var PAL = {
    ink: '#1F2937', sub: '#5B6472', mute: '#98A2B3', line: '#C9D2DE', soft: '#F4F6F9', white: '#FFFFFF',
    primary: '#0B6E4F', primaryL: '#E4F2EC', primaryD: '#08523B',
    blue: '#2563EB', blueL: '#E8F0FE', violet: '#7C3AED', violetL: '#F1EBFE',
    red: '#D92D20', redL: '#FDECEB', amber: '#C2710C', amberL: '#FEF3E2',
    laneA: '#F7F9FB', laneB: '#EEF2F6'
  };
  var ASPECTS = [
    { key: 'issue', label: '課題' }, { key: 'as_is', label: '現状フロー' }, { key: 'to_be', label: '理想像' },
    { key: 'features', label: '機能' }, { key: 'data', label: 'データ・連携' },
    { key: 'constraints', label: '制約' }, { key: 'effects', label: '効果・KPI' }
  ];

  // ---------- 小物 ----------
  function str(v) { return v == null ? '' : String(v); }
  function arr(v) { return Array.isArray(v) ? v : []; }
  function clean(s) { return str(s).replace(/\s+/g, ' ').trim(); }

  // 文字幅の概算（全角=1, 半角=0.56）
  function units(s) {
    var u = 0;
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      u += c === 32 ? 0.3 : (c < 0x2E80 ? 0.56 : 1);
    }
    return u;
  }
  function linesFor(text, size, cw) {
    var paras = str(text).split('\n'), n = 0;
    for (var i = 0; i < paras.length; i++) n += Math.max(1, Math.ceil(units(paras[i]) * size / cw - 0.001));
    return n;
  }
  // 箱に収まる文字サイズを探し、それでも溢れるなら末尾を省略する
  function fit(text, w, h, max, min, padX, padY) {
    text = str(text);
    padX = padX == null ? 7.2 : padX; padY = padY == null ? 3.6 : padY;
    var cw = Math.max(4, (w - 2 * padX) * 0.94), ch = h - 2 * padY;
    for (var s = max; s >= min - 0.01; s -= 0.5) {
      if (linesFor(text, s, cw) * s * 1.42 <= ch) return { size: s, text: text };
    }
    var t = text;
    while (t.length > 1 && linesFor(t + '…', min, cw) * min * 1.42 > ch) t = t.slice(0, -1);
    return { size: min, text: t.length < text.length ? t.replace(/[\s、。・]+$/, '') + '…' : text };
  }

  // 図形ファクトリ
  function box(o) { o.t = 'box'; o.shape = o.shape || 'rect'; return o; }
  function txt(o) { o.t = 'text'; return o; }
  function fitted(o, max, min) {
    var f = fit(o.text, o.w, o.h, max, min || Math.min(max, 7));
    o.text = f.text; o.size = f.size; return o;
  }

  // ---------- 業務フローのレイアウト ----------
  var Flow = {
    normalize: function (flow) {
      flow = flow || {};
      var steps = [], ids = {};
      arr(flow.steps).forEach(function (s, i) {
        if (!s || !clean(s.label)) return;
        var id = clean(s.id) || ('s' + (i + 1));
        if (ids[id]) id = id + '_' + i;
        ids[id] = true;
        steps.push({ id: id, lane: clean(s.lane) || '担当者', label: clean(s.label), kind: clean(s.kind) || 'task', note: clean(s.note) });
      });
      steps = steps.slice(0, 12);
      var valid = {}; steps.forEach(function (s) { valid[s.id] = true; });
      var lanes = [];
      arr(flow.lanes).forEach(function (l) { l = clean(l); if (l && lanes.indexOf(l) < 0) lanes.push(l); });
      steps.forEach(function (s) { if (lanes.indexOf(s.lane) < 0) lanes.push(s.lane); });
      lanes = lanes.filter(function (l) { return steps.some(function (s) { return s.lane === l; }); }).slice(0, 6);
      steps = steps.filter(function (s) { return lanes.indexOf(s.lane) >= 0; });
      var edges = arr(flow.edges).filter(function (e) {
        return e && valid[clean(e.from)] && valid[clean(e.to)] && clean(e.from) !== clean(e.to);
      }).map(function (e) { return { from: clean(e.from), to: clean(e.to), label: clean(e.label) }; });
      if (!edges.length) for (var i = 1; i < steps.length; i++) edges.push({ from: steps[i - 1].id, to: steps[i].id, label: '' });
      return { lanes: lanes, steps: steps, edges: edges };
    },
    compute: function (flow) {
      var f = Flow.normalize(flow);
      var idx = {}; f.steps.forEach(function (s, i) { idx[s.id] = i; });
      var rank = f.steps.map(function () { return 0; });
      for (var it = 0; it < f.steps.length * 2 + 4; it++) {
        var changed = false;
        f.edges.forEach(function (e) {
          var a = idx[e.from], b = idx[e.to];
          if (a < b && rank[b] < rank[a] + 1) { rank[b] = rank[a] + 1; changed = true; }
        });
        var occ = {};
        f.steps.forEach(function (s, i) {
          var k = s.lane + '|' + rank[i];
          while (occ[k]) { rank[i]++; k = s.lane + '|' + rank[i]; changed = true; }
          occ[k] = true;
        });
        if (!changed) break;
      }
      var used = rank.slice().sort(function (a, b) { return a - b; }).filter(function (v, i, a) { return i === 0 || a[i - 1] !== v; });
      var colOf = {}; used.forEach(function (v, i) { colOf[v] = i; });
      var num = 0;
      var nodes = f.steps.map(function (s, i) {
        return { id: s.id, lane: s.lane, laneIndex: f.lanes.indexOf(s.lane), col: colOf[rank[i]], label: s.label, kind: s.kind, note: s.note, num: s.note ? ++num : 0 };
      });
      return { lanes: f.lanes, nodes: nodes, edges: f.edges, cols: used.length || 1 };
    },
    geometry: function (L, x, y, w, h, labelW) {
      var n = Math.max(1, L.lanes.length), laneH = h / n;
      var areaX = x + labelW, areaW = w - labelW, colW = areaW / L.cols;
      var bw = Math.min(colW * 0.86, 132), bh = Math.min(laneH * 0.68, 46);
      var lanes = L.lanes.map(function (name, i) { return { name: name, x: x, y: y + i * laneH, w: w, h: laneH }; });
      var map = {};
      var nodes = L.nodes.map(function (nd) {
        var cx = areaX + colW * (nd.col + 0.5), cy = y + laneH * (nd.laneIndex + 0.5);
        var ww = nd.kind === 'decision' ? Math.min(bw * 1.08, 140) : bw, hh = nd.kind === 'decision' ? Math.min(bh * 1.3, laneH * 0.9) : bh;
        var g = { id: nd.id, x: cx - ww / 2, y: cy - hh / 2, w: ww, h: hh, cx: cx, cy: cy };
        for (var k in nd) if (!(k in g)) g[k] = nd[k];
        map[nd.id] = g; return g;
      });
      return { lanes: lanes, nodes: nodes, map: map, colW: colW };
    },
    // 接続点: 0=上,1=左,2=下,3=右
    sites: function (a, b) {
      if (b.col > a.col) return [3, 1];
      if (b.col === a.col) return b.laneIndex > a.laneIndex ? [2, 0] : [0, 2];
      // 戻り線（差し戻し等）: 上側を回って戻す。上のレーンへは下辺に入れ、同じレーンは下側を回す
      if (b.laneIndex > a.laneIndex) return [0, 0];
      if (b.laneIndex < a.laneIndex) return [0, 2];
      return [2, 2];
    }
  };

  function nodeStyle(kind, mode, hasNote) {
    var s = { fill: PAL.white, stroke: '#8A96A8', color: PAL.ink, shape: 'round', sw: 1 };
    if (kind === 'start' || kind === 'end') { s.shape = 'pill'; s.fill = PAL.soft; s.stroke = '#8A96A8'; }
    if (kind === 'decision') { s.shape = 'diamond'; s.fill = PAL.amberL; s.stroke = PAL.amber; }
    if (kind === 'system') { s.fill = PAL.blueL; s.stroke = PAL.blue; }
    if (kind === 'ai') { s.fill = PAL.violetL; s.stroke = PAL.violet; }
    if (hasNote && mode === 'asis') { s.stroke = PAL.red; s.sw = 1.6; if (kind === 'task') s.fill = PAL.redL; }
    if (hasNote && mode === 'tobe' && kind === 'task') { s.stroke = PAL.primary; s.sw = 1.4; }
    return s;
  }

  function flowPrims(flow, mode, x, y, w, h) {
    var P = [];
    var L = Flow.compute(flow);
    if (!L.nodes.length) {
      P.push(box({ x: x, y: y, w: w, h: h, fill: PAL.soft, text: 'まだフローの情報がありません。会話が進むとここに図が描かれます。', size: 11, color: PAL.mute, align: 'center', valign: 'middle' }));
      return { prims: P, notes: [] };
    }
    var labelW = 64;
    var G = Flow.geometry(L, x, y, w, h, labelW);
    G.lanes.forEach(function (ln, i) {
      P.push(box({ x: ln.x, y: ln.y, w: ln.w, h: ln.h, fill: i % 2 ? PAL.laneB : PAL.laneA }));
      P.push(fitted(box({ x: ln.x, y: ln.y, w: labelW, h: ln.h, fill: i % 2 ? '#E4E9EF' : '#EBEFF4', text: ln.name, color: PAL.ink, bold: true, align: 'center', valign: 'middle' }), 10, 7));
    });
    G.nodes.forEach(function (nd) {
      var st = nodeStyle(nd.kind, mode, !!nd.note);
      // 図形と文字を分ける: 文字は図形より少し広い透明の枠に置き、Googleスライドの内側余白で折り返しが増えるのを防ぐ
      P.push(box({ id: 'n_' + nd.id, shape: st.shape, x: nd.x, y: nd.y, w: nd.w, h: nd.h, fill: st.fill, stroke: st.stroke, sw: st.sw }));
      var ex = nd.kind === 'decision' ? 4 : 7;
      P.push(fitted(txt({ x: nd.x - ex, y: nd.y, w: nd.w + ex * 2, h: nd.h, text: nd.label, color: st.color, bold: nd.kind === 'ai' || nd.kind === 'system', align: 'center', valign: 'middle' }), 10, 6.5));
    });
    G.nodes.forEach(function (nd) {
      if (!nd.num) return;
      var c = mode === 'asis' ? PAL.red : PAL.primary, d = 15;
      var mx = nd.x + nd.w - d * 0.6, my = nd.y - d * 0.45;
      P.push(box({ shape: 'ellipse', x: mx, y: my, w: d, h: d, fill: c }));
      P.push(txt({ x: mx + d / 2 - 15, y: my - 1, w: 30, h: d + 2, text: String(nd.num), size: 8, color: PAL.white, bold: true, align: 'center', valign: 'middle' }));
    });
    L.edges.forEach(function (e) {
      var a = G.map[e.from], b = G.map[e.to];
      if (!a || !b) return;
      var s = Flow.sites(a, b);
      P.push({ t: 'conn', from: 'n_' + e.from, to: 'n_' + e.to, fs: s[0], ts: s[1], color: '#7B879A', sw: 1.2, arrow: true });
      if (e.label) {
        var mx2 = (a.cx + b.cx) / 2, my2 = (a.cy + b.cy) / 2;
        P.push(txt({ x: mx2 - 34, y: my2 - 16, w: 68, h: 14, text: e.label, size: 7.5, color: PAL.sub, align: 'center', valign: 'middle' }));
      }
    });
    var notes = G.nodes.filter(function (n) { return n.num; }).map(function (n) { return { num: n.num, label: n.label, text: n.note }; });
    return { prims: P, notes: notes };
  }

  // ---------- スライド共通の枠 ----------
  function frame(title, kicker, page, total, project) {
    var P = [];
    if (kicker) P.push(txt({ x: 30, y: 12, w: 400, h: 18, text: kicker, size: 9, color: PAL.primary, bold: true }));
    P.push(fitted(txt({ x: 30, y: 26, w: 560, h: 36, text: title, color: PAL.ink, bold: true }), 20, 14));
    P.push(txt({ x: 30, y: 384, w: 480, h: 16, text: 'Live要件ヒアリング ｜ ' + project, size: 7.5, color: PAL.mute }));
    P.push(txt({ x: 610, y: 384, w: 80, h: 16, text: page + ' / ' + total, size: 7.5, color: PAL.mute, align: 'right' }));
    return P;
  }

  function bulletText(items, max) {
    return arr(items).map(clean).filter(Boolean).slice(0, max || 6).map(function (s) { return '・' + s; }).join('\n');
  }

  function legend(x, y, items) {
    var P = [], cx = x;
    items.forEach(function (it) {
      P.push(box({ shape: 'round', x: cx, y: y + 3, w: 12, h: 9, fill: it.fill, stroke: it.stroke, sw: 1 }));
      P.push(txt({ x: cx + 12, y: y - 2, w: units(it.label) * 8 + 16, h: 18, text: it.label, size: 7.5, color: PAL.sub }));
      cx += 12 + units(it.label) * 8 + 14;
    });
    return P;
  }

  // ---------- 各スライド ----------
  function sCover(spec, ctx) {
    var P = [];
    P.push({ t: 'bg', fill: PAL.primary });
    P.push(txt({ x: 48, y: 64, w: 400, h: 20, text: '要件定義 ｜ ヒアリング結果', size: 10, color: '#BFE3D4', bold: true }));
    P.push(fitted(txt({ x: 48, y: 92, w: 624, h: 120, text: spec.project_title || '（タイトル未定）', color: PAL.white, bold: true, valign: 'top' }), 32, 20));
    P.push(fitted(txt({ x: 48, y: 222, w: 600, h: 70, text: spec.one_liner || '', color: '#E2F1EA', valign: 'top' }), 14, 10));
    var req = spec.requester || {};
    var who = [clean(req.department), clean(req.name)].filter(Boolean).join(' ');
    P.push(txt({ x: 48, y: 330, w: 624, h: 20, text: [ctx.date, who ? 'ヒアリング: ' + who : '', '作成: GPT-Live × GPT-6.3 Astra'].filter(Boolean).join('　｜　'), size: 9, color: '#BFE3D4' }));
    return P;
  }

  function sSummary(spec, ctx) {
    var P = frame('エグゼクティブサマリー', '全体像', ctx.page, ctx.total, ctx.project);
    var issues = arr(spec.issues).map(function (i) { return i && i.title; });
    var sol = spec.solution || {};
    var effects = arr(spec.effects).length ? arr(spec.effects) : arr(spec.kpis).map(function (k) { return k && (clean(k.name) + '：' + clean(k.current) + ' → ' + clean(k.target)); });
    var cols = [
      { h: '現状の課題', c: PAL.red, bg: PAL.redL, body: bulletText(issues, 5) },
      { h: '解決の方向性', c: PAL.primary, bg: PAL.primaryL, body: arr(sol.points).length ? bulletText(sol.points, 5) : clean(sol.summary).split('。').slice(0, 2).join('。') },
      { h: '期待する効果', c: PAL.blue, bg: PAL.blueL, body: bulletText(effects, 5) }
    ];
    var cw = 204, gap = 22, x0 = 30, y0 = 78, ch = 292;
    cols.forEach(function (c, i) {
      var x = x0 + i * (cw + gap);
      P.push(box({ x: x, y: y0, w: cw, h: ch, fill: c.bg }));
      P.push(txt({ x: x + 10, y: y0 + 10, w: cw - 20, h: 22, text: c.h, size: 13, color: c.c, bold: true }));
      P.push(fitted(txt({ x: x + 10, y: y0 + 38, w: cw - 20, h: ch - 48, text: c.body || '（未確認）', color: PAL.ink, valign: 'top' }), 11, 7.5));
      if (i < 2) P.push({ t: 'line', x1: x + cw + 4, y1: y0 + ch / 2, x2: x + cw + gap - 4, y2: y0 + ch / 2, color: PAL.mute, sw: 1.5, arrow: true });
    });
    return P;
  }

  function sIssues(spec, ctx) {
    var P = frame('現状の課題', '現状分析', ctx.page, ctx.total, ctx.project);
    var items = arr(spec.issues).filter(function (i) { return i && clean(i.title); }).slice(0, 6);
    if (!items.length) { P.push(box({ x: 30, y: 80, w: 660, h: 290, fill: PAL.soft, text: '課題はまだ聞けていません。', size: 11, color: PAL.mute, align: 'center', valign: 'middle' })); return P; }
    var y0 = 78, hdr = 20, rowH = Math.min(56, (292 - hdr) / items.length);
    var cx = [30, 76, 250, 520], cw = [40, 168, 264, 170];
    ['重要度', '課題', '内容', '影響'].forEach(function (h, i) { P.push(txt({ x: cx[i], y: y0, w: cw[i], h: hdr, text: h, size: 8.5, color: PAL.sub, bold: true, align: i === 0 ? 'center' : 'left' })); });
    items.forEach(function (it, i) {
      var y = y0 + hdr + i * rowH;
      P.push({ t: 'line', x1: 30, y1: y, x2: 690, y2: y, color: '#E3E8EF', sw: 1 });
      var sev = clean(it.severity) || '中';
      var sc = sev === '高' ? [PAL.red, PAL.white] : sev === '低' ? ['#E5E7EB', PAL.sub] : [PAL.amber, PAL.white];
      P.push(box({ shape: 'pill', x: cx[0] + 4, y: y + rowH / 2 - 9, w: 32, h: 18, fill: sc[0], text: sev, size: 9, color: sc[1], bold: true, align: 'center', valign: 'middle' }));
      P.push(fitted(txt({ x: cx[1], y: y + 2, w: cw[1], h: rowH - 4, text: clean(it.title), color: PAL.ink, bold: true, valign: 'middle' }), 11.5, 7.5));
      P.push(fitted(txt({ x: cx[2], y: y + 2, w: cw[2], h: rowH - 4, text: clean(it.detail), color: PAL.ink, valign: 'middle' }), 9.5, 7));
      P.push(fitted(txt({ x: cx[3], y: y + 2, w: cw[3], h: rowH - 4, text: clean(it.impact), color: PAL.sub, valign: 'middle' }), 9.5, 7));
    });
    return P;
  }

  function sFlow(spec, ctx, mode) {
    var title = mode === 'asis' ? '現状の業務フロー（As-Is）' : 'あるべき業務フロー（To-Be）';
    var P = frame(title, mode === 'asis' ? '現状分析' : '解決策', ctx.page, ctx.total, ctx.project);
    P = P.concat(legend(430, 40, mode === 'asis'
      ? [{ label: '人の作業', fill: PAL.white, stroke: '#8A96A8' }, { label: 'システム', fill: PAL.blueL, stroke: PAL.blue }, { label: '課題あり', fill: PAL.redL, stroke: PAL.red }]
      : [{ label: '人の作業', fill: PAL.white, stroke: '#8A96A8' }, { label: 'システム', fill: PAL.blueL, stroke: PAL.blue }, { label: 'AI', fill: PAL.violetL, stroke: PAL.violet }]));
    var flow = mode === 'asis' ? spec.as_is_flow : spec.to_be_flow;
    var hasNotes = Flow.compute(flow).nodes.some(function (n) { return n.note; });
    var fh = hasNotes ? 226 : 296;
    var r = flowPrims(flow, mode, 30, 72, 660, fh);
    P = P.concat(r.prims);
    if (r.notes.length) {
      var notes = r.notes.slice(0, 6), y0 = 72 + fh + 8, colW = 326, rows = Math.ceil(notes.length / 2), rh = Math.min(22, (372 - y0) / rows);
      notes.forEach(function (n, i) {
        var col = i % 2, row = Math.floor(i / 2), x = 30 + col * (colW + 8), y = y0 + row * rh;
        var c = mode === 'asis' ? PAL.red : PAL.primary;
        P.push(box({ shape: 'ellipse', x: x, y: y + rh / 2 - 7, w: 14, h: 14, fill: c }));
        P.push(txt({ x: x - 8, y: y + rh / 2 - 8, w: 30, h: 16, text: String(n.num), size: 7.5, color: PAL.white, bold: true, align: 'center', valign: 'middle' }));
        P.push(fitted(txt({ x: x + 18, y: y, w: colW - 20, h: rh, text: n.label + '：' + n.text, color: PAL.ink, valign: 'middle' }), 9, 6.5));
      });
    }
    return P;
  }

  function sSystem(spec, ctx) {
    var P = frame('システム全体像', '解決策', ctx.page, ctx.total, ctx.project);
    var sys = spec.system || {};
    var comps = arr(sys.components).filter(function (c) { return c && clean(c.name); }).slice(0, 14);
    if (!comps.length) { P.push(box({ x: 30, y: 80, w: 660, h: 290, fill: PAL.soft, text: 'システム構成はまだ検討中です。', size: 11, color: PAL.mute, align: 'center', valign: 'middle' })); return P; }
    var groups = [
      { k: ['user'], label: '利用者', fill: PAL.soft, stroke: '#8A96A8' },
      { k: ['ui'], label: '画面・入口', fill: PAL.white, stroke: PAL.primary },
      { k: ['process', 'ai'], label: '処理・AI', fill: PAL.blueL, stroke: PAL.blue },
      { k: ['data', 'external'], label: 'データ・外部連携', fill: PAL.primaryL, stroke: PAL.primary }
    ];
    var cols = groups.map(function (g) { return { g: g, items: comps.filter(function (c) { return g.k.indexOf(clean(c.kind)) >= 0; }) }; });
    var other = comps.filter(function (c) { return !groups.some(function (g) { return g.k.indexOf(clean(c.kind)) >= 0; }); });
    if (other.length) cols[2].items = cols[2].items.concat(other);
    cols = cols.filter(function (c) { return c.items.length; });
    var areaY = 74, areaH = clean(sys.summary) ? 236 : 292, colW = 660 / cols.length;
    var ids = {};
    cols.forEach(function (c, ci) {
      var x = 30 + ci * colW;
      P.push(txt({ x: x, y: areaY, w: colW, h: 16, text: c.g.label, size: 8.5, color: PAL.sub, bold: true, align: 'center' }));
      var n = c.items.length, bh = Math.min(48, (areaH - 24) / n - 10), bw = Math.min(colW - 36, 150);
      var gapY = (areaH - 24 - n * bh) / (n + 1);
      c.items.forEach(function (it, i) {
        var y = areaY + 20 + gapY + i * (bh + gapY);
        var isAI = clean(it.kind) === 'ai';
        var id = 'c_' + ci + '_' + i;
        ids[clean(it.id) || clean(it.name)] = { id: id, ci: ci, i: i };
        ids[clean(it.name)] = ids[clean(it.name)] || { id: id, ci: ci, i: i };
        P.push(fitted(box({ id: id, shape: 'round', x: x + (colW - bw) / 2, y: y, w: bw, h: bh, fill: isAI ? PAL.violetL : c.g.fill, stroke: isAI ? PAL.violet : c.g.stroke, sw: 1.2, text: clean(it.name), color: PAL.ink, bold: true, align: 'center', valign: 'middle' }), 10.5, 7));
      });
    });
    var conns = arr(sys.connections).slice(0, 14);
    var showLabels = conns.length <= 7;
    conns.forEach(function (cn) {
      if (!cn) return;
      var a = ids[clean(cn.from)], b = ids[clean(cn.to)];
      if (!a || !b || a.id === b.id) return;
      var fs, ts;
      if (b.ci > a.ci) { fs = 3; ts = 1; } else if (b.ci < a.ci) { fs = 1; ts = 3; } else { fs = b.i > a.i ? 2 : 0; ts = b.i > a.i ? 0 : 2; }
      P.push({ t: 'conn', from: a.id, to: b.id, fs: fs, ts: ts, color: '#7B879A', sw: 1.2, arrow: true, label: showLabels ? clean(cn.label) : '' });
    });
    if (clean(sys.summary)) P.push(fitted(box({ x: 30, y: 318, w: 660, h: 54, fill: PAL.soft, text: clean(sys.summary), color: PAL.ink, valign: 'middle' }), 10, 7));
    return P;
  }

  function sFeatures(spec, ctx, rows, part) {
    var P = frame('機能要件一覧' + (part ? '（' + part + '）' : ''), '要件', ctx.page, ctx.total, ctx.project);
    var data = [['ID', '機能', '概要', '優先度']].concat(rows.map(function (r) {
      return [clean(r.id), clean(r.name), clean(r.description), clean(r.priority)];
    }));
    var colW = [52, 150, 382, 76];
    var rowH = Math.min(38, 292 / data.length);
    P.push({ t: 'table', x: 30, y: 76, colW: colW, rowH: rowH, rows: data, size: rows.length > 6 ? 8 : 9, header: true });
    return P;
  }

  function sNfr(spec, ctx) {
    var P = frame('非機能要件・前提条件', '要件', ctx.page, ctx.total, ctx.project);
    var nfr = arr(spec.non_functional_requirements).filter(function (n) { return n && clean(n.requirement); }).slice(0, 7);
    var cons = arr(spec.constraints).map(clean).filter(Boolean).slice(0, 7);
    P.push(txt({ x: 30, y: 74, w: 320, h: 20, text: '非機能要件', size: 12, color: PAL.primary, bold: true }));
    P.push(txt({ x: 370, y: 74, w: 320, h: 20, text: '前提・制約', size: 12, color: PAL.primary, bold: true }));
    var y0 = 100, h0 = 272;
    var rh = nfr.length ? h0 / nfr.length : h0;
    if (!nfr.length) P.push(txt({ x: 30, y: y0, w: 320, h: 30, text: '（未確認）', size: 10, color: PAL.mute }));
    nfr.forEach(function (n, i) {
      var y = y0 + i * rh;
      P.push(box({ x: 30, y: y + 2, w: 320, h: rh - 6, fill: PAL.soft }));
      P.push(fitted(txt({ x: 34, y: y + 2, w: 78, h: rh - 6, text: clean(n.category), color: PAL.primaryD, bold: true, valign: 'middle' }), 9.5, 7));
      P.push(fitted(txt({ x: 110, y: y + 2, w: 238, h: rh - 6, text: clean(n.requirement), color: PAL.ink, valign: 'middle' }), 9.5, 6.5));
    });
    P.push(fitted(box({ x: 370, y: y0, w: 320, h: h0 - 4, fill: PAL.soft, text: bulletText(cons, 7) || '（未確認）', color: PAL.ink, valign: 'top' }), 10.5, 7));
    return P;
  }

  function sKpi(spec, ctx) {
    var P = frame('期待する効果・KPI', '効果', ctx.page, ctx.total, ctx.project);
    var kpis = arr(spec.kpis).filter(function (k) { return k && clean(k.name); }).slice(0, 4);
    var y0 = 80;
    if (kpis.length) {
      var gap = 14, cw = (660 - gap * (kpis.length - 1)) / kpis.length, ch = 150;
      kpis.forEach(function (k, i) {
        var x = 30 + i * (cw + gap);
        P.push(box({ x: x, y: y0, w: cw, h: ch, fill: PAL.blueL }));
        P.push(fitted(txt({ x: x + 8, y: y0 + 8, w: cw - 16, h: 34, text: clean(k.name), color: PAL.ink, bold: true }), 11, 8));
        P.push(fitted(txt({ x: x + 8, y: y0 + 46, w: cw - 16, h: 30, text: '現状　' + (clean(k.current) || '—'), color: PAL.sub }), 10, 7));
        P.push(fitted(txt({ x: x + 8, y: y0 + 80, w: cw - 16, h: 60, text: '目標　' + (clean(k.target) || '—'), color: PAL.blue, bold: true }), 16, 9));
      });
      y0 += 168;
    }
    var effects = arr(spec.effects).map(clean).filter(Boolean);
    P.push(txt({ x: 30, y: y0, w: 300, h: 20, text: '定性的な効果', size: 12, color: PAL.primary, bold: true }));
    P.push(fitted(txt({ x: 30, y: y0 + 24, w: 660, h: 372 - y0 - 24, text: bulletText(effects, 6) || '（未確認）', color: PAL.ink, valign: 'top' }), 11, 7.5));
    return P;
  }

  function sRoadmap(spec, ctx) {
    var P = frame('実装ロードマップ', '進め方', ctx.page, ctx.total, ctx.project);
    var ph = arr(spec.roadmap).filter(function (p) { return p && clean(p.phase); }).slice(0, 5);
    if (!ph.length) { P.push(box({ x: 30, y: 80, w: 660, h: 290, fill: PAL.soft, text: 'ロードマップは最終版で作成されます。', size: 11, color: PAL.mute, align: 'center', valign: 'middle' })); return P; }
    var gap = 6, cw = (660 - gap * (ph.length - 1)) / ph.length;
    ph.forEach(function (p, i) {
      var x = 30 + i * (cw + gap);
      var shade = [PAL.primary, '#1F7E60', '#3A9274', '#5AA78A', '#7DBBA2'][i] || PAL.primary;
      P.push(fitted(box({ shape: i === 0 ? 'home' : 'chevron', x: x, y: 80, w: cw + (i < ph.length - 1 ? 10 : 0), h: 50, fill: shade, text: clean(p.phase) + (clean(p.duration) ? '\n' + clean(p.duration) : ''), color: PAL.white, bold: true, align: 'center', valign: 'middle' }), 11, 7));
      P.push(fitted(box({ x: x, y: 140, w: cw, h: 230, fill: PAL.soft, text: bulletText(p.deliverables, 6) || '', color: PAL.ink, valign: 'top' }), 10, 7));
    });
    return P;
  }

  function sNext(spec, ctx) {
    var P = frame('未決事項と次のアクション', '次の一手', ctx.page, ctx.total, ctx.project);
    var oq = arr(spec.open_questions).map(clean).filter(Boolean);
    var na = arr(spec.next_actions).map(clean).filter(Boolean);
    P.push(txt({ x: 30, y: 74, w: 320, h: 20, text: '確認が必要なこと', size: 12, color: PAL.red, bold: true }));
    P.push(fitted(box({ x: 30, y: 100, w: 320, h: 270, fill: PAL.redL, text: bulletText(oq, 8) || '（特になし）', color: PAL.ink, valign: 'top' }), 10.5, 7));
    P.push(txt({ x: 370, y: 74, w: 320, h: 20, text: '次のアクション', size: 12, color: PAL.primary, bold: true }));
    P.push(fitted(box({ x: 370, y: 100, w: 320, h: 270, fill: PAL.primaryL, text: bulletText(na, 6) || '・要件定義書をレビューする\n・未決事項を関係者に確認する\n・小さな範囲から試作する', color: PAL.ink, valign: 'top' }), 10.5, 7));
    return P;
  }

  // spec → スライド一覧 [{key, title, prims}]
  function scenes(spec, opt) {
    spec = spec || {};
    opt = opt || {};
    var feats = arr(spec.functional_requirements).filter(function (f) { return f && clean(f.name); });
    var featPages = [];
    for (var i = 0; i < feats.length; i += 7) featPages.push(feats.slice(i, i + 7));
    if (!featPages.length) featPages.push([]);
    var list = [
      { key: 'cover', title: '表紙', fn: sCover },
      { key: 'summary', title: 'サマリー', fn: sSummary },
      { key: 'issues', title: '現状の課題', fn: sIssues },
      { key: 'asis', title: '現状フロー', fn: function (s, c) { return sFlow(s, c, 'asis'); } },
      { key: 'tobe', title: 'あるべきフロー', fn: function (s, c) { return sFlow(s, c, 'tobe'); } },
      { key: 'system', title: 'システム全体像', fn: sSystem }
    ];
    featPages.forEach(function (rows, j) {
      list.push({ key: 'features' + j, title: '機能要件', fn: function (s, c) { return sFeatures(s, c, rows, featPages.length > 1 ? (j + 1) + '/' + featPages.length : ''); } });
    });
    list.push({ key: 'nfr', title: '非機能要件', fn: sNfr });
    list.push({ key: 'kpi', title: '効果・KPI', fn: sKpi });
    list.push({ key: 'roadmap', title: 'ロードマップ', fn: sRoadmap });
    list.push({ key: 'next', title: '次のアクション', fn: sNext });
    var d = opt.date || '';
    var project = clean(spec.project_title) || '（タイトル未定）';
    return list.map(function (it, idx) {
      var ctx = { page: idx + 1, total: list.length, project: project, date: d };
      return { key: it.key, title: it.title, prims: it.fn(spec, ctx) };
    });
  }

  return { W: W, H: H, FONT: FONT, PAL: PAL, ASPECTS: ASPECTS, fit: fit, units: units, Flow: Flow, scenes: scenes, clean: clean, arr: arr };
})();
if (typeof module !== 'undefined') module.exports = LH;
