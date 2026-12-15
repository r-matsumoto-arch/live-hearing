/*
 * shared.js — 画面（プレビュー）とGAS（Googleスライド作成）で共通に使うロジック。
 * 要件JSON(spec) → TBMスライドテンプレート（960×540pt）に沿ったページ一覧に変換する。
 * 各ページは「章名・タイトル（1行）・リード文」をテンプレートのプレースホルダーに入れ、
 * 本文は本文領域（X34〜926pt、Y141〜495pt / リードなしはY105〜）に図形として描く。
 * ブラウザではSVGに、GASではテンプレートのコピーに描き起こすので、プレビューと完成品の構成がそろう。
 * ※ GASでも動くよう、モジュール構文やブラウザ専用APIは使わない。
 */
var LH = (function () {
  var W = 960, H = 540;
  var FONT = 'Arial';
  // テンプレート（本文見本）から採った色
  var PAL = {
    navy: '#00508C', navyL: '#E3EDF4', card: '#F4F7FA', band: '#DCE6F0',
    ink: '#172F40', sub: '#456172', sep: '#C3D0D9', white: '#FFFFFF', mute: '#8A9BA8'
  };
  var BODY = { x: 34, r: 926, top: 141, topNoLead: 105, bottom: 495 };
  var MIN = 12; // 本文の最小文字サイズ（表・図形内も含む）
  var ASPECTS = [
    { key: 'issue', label: '課題' }, { key: 'as_is', label: '現状フロー' }, { key: 'to_be', label: '理想像' },
    { key: 'features', label: '機能' }, { key: 'data', label: 'データ・連携' },
    { key: 'constraints', label: '制約' }, { key: 'effects', label: '効果・KPI' }
  ];

  // ---------- 小物 ----------
  function str(v) { return v == null ? '' : String(v); }
  function arr(v) { return Array.isArray(v) ? v : []; }
  function clean(s) { return str(s).replace(/\s+/g, ' ').trim(); }

  // 文字幅の概算（全角=1, 半角=0.56, 空白=0.3）
  function units(s) {
    s = str(s);
    var u = 0;
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      u += c === 32 ? 0.3 : (c < 0x2E80 ? 0.56 : 1);
    }
    return u;
  }
  var LINE = 1.45; // 行の高さ（文字サイズ比、行間112%相当）
  function linesFor(text, size, cw) {
    var paras = str(text).split('\n'), n = 0;
    for (var i = 0; i < paras.length; i++) n += Math.max(1, Math.ceil(units(paras[i]) * size / cw - 0.001));
    return n;
  }
  // テキストボックスの内側余白（Googleスライド既定: 左右7.2pt・上下3.6pt）を除いた幅で、収まる文字サイズを探す
  function fit(text, w, h, max, min) {
    text = str(text);
    min = Math.max(MIN, min || MIN);
    max = Math.max(min, max);
    var cw = Math.max(4, (w - 14.4) * 0.95), ch = h - 7.2;
    for (var s = max; s >= min - 0.01; s -= 0.5) {
      if (linesFor(text, s, cw) * s * LINE <= ch + s * 0.25) return { size: s, text: text, ok: true };
    }
    var t = text;
    while (t.length > 1 && linesFor(t + '…', min, cw) * min * LINE > ch + min * 0.25) t = t.slice(0, -1);
    return { size: min, text: t.length < text.length ? t.replace(/[\s、。・]+$/, '') + '…' : text, ok: t.length >= text.length };
  }
  // 図形の中のラベル用: 行数が少なくなる文字サイズを優先し、同じ行数なら大きい文字にする
  function fitFew(text, w, h, max, min) {
    text = str(text); min = Math.max(MIN, min || MIN);
    var cw = Math.max(4, (w - 14.4) * 0.95), ch = h - 7.2, best = null;
    for (var s = max; s >= min - 0.01; s -= 0.5) {
      var n = linesFor(text, s, cw);
      if (n * s * LINE > ch + s * 0.25) continue;
      if (!best || n < best.n) best = { n: n, size: s };
    }
    return best ? { size: best.size, text: text, ok: true } : fit(text, w, h, max, min);
  }
  function fittedFew(o, max, min) {
    var f = fitFew(o.text, o.w, o.h, max, min);
    o.text = f.text; o.size = f.size;
    if (!f.ok) o.warn = '文字が多く省略しました';
    return o;
  }
  // 1行に収まるか（タイトル・リード用）
  function oneLine(text, size, w) { return units(text) * size <= (w - 14.4) * 0.97; }

  // 図形ファクトリ
  function box(o) { o.t = 'box'; o.shape = o.shape || 'rect'; return o; }
  function txt(o) { o.t = 'text'; return o; }
  function fitted(o, max, min) {
    var f = fit(o.text, o.w, o.h, max, min);
    o.text = f.text; o.size = f.size;
    if (!f.ok) o.warn = '文字が多く省略しました';
    return o;
  }
  function bulletText(items, max) {
    return arr(items).map(clean).filter(Boolean).slice(0, max || 6).map(function (s) { return '・' + s; }).join('\n');
  }
  function empty(x, y, w, h, msg) {
    return [box({ x: x, y: y, w: w, h: h, fill: PAL.card, text: msg, size: 14, color: PAL.mute, align: 'center', valign: 'middle' })];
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
      steps = steps.slice(0, 10);
      var valid = {}; steps.forEach(function (s) { valid[s.id] = true; });
      var lanes = [];
      arr(flow.lanes).forEach(function (l) { l = clean(l); if (l && lanes.indexOf(l) < 0) lanes.push(l); });
      steps.forEach(function (s) { if (lanes.indexOf(s.lane) < 0) lanes.push(s.lane); });
      lanes = lanes.filter(function (l) { return steps.some(function (s) { return s.lane === l; }); }).slice(0, 5);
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
      var bw = Math.min(colW * 0.9, 150), bh = Math.min(laneH * 0.82, 56); // 箱を大きめにして、ラベルを省略せず2行で収める
      var lanes = L.lanes.map(function (name, i) { return { name: name, x: x, y: y + i * laneH, w: w, h: laneH }; });
      var map = {};
      var nodes = L.nodes.map(function (nd) {
        var cx = areaX + colW * (nd.col + 0.5), cy = y + laneH * (nd.laneIndex + 0.5);
        var ww = nd.kind === 'decision' ? Math.min(bw * 1.1, 160) : bw, hh = nd.kind === 'decision' ? Math.min(bh * 1.2, laneH * 0.94) : bh;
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
      if (b.laneIndex > a.laneIndex) return [0, 0];
      if (b.laneIndex < a.laneIndex) return [0, 2];
      return [2, 2];
    }
  };

  function nodeStyle(kind, hasNote) {
    var s = { fill: PAL.navyL, stroke: '', sw: 0, color: PAL.ink, bold: false, shape: 'rect' };
    if (kind === 'start' || kind === 'end') { s.shape = 'pill'; s.fill = PAL.white; s.stroke = PAL.sep; s.sw = 1; }
    if (kind === 'decision') { s.shape = 'diamond'; s.fill = PAL.band; }
    if (kind === 'system') { s.fill = PAL.white; s.stroke = PAL.navy; s.sw = 1.25; s.color = PAL.navy; s.bold = true; }
    if (kind === 'ai') { s.fill = PAL.navy; s.color = PAL.white; s.bold = true; }
    if (hasNote && kind !== 'ai' && kind !== 'decision') { s.stroke = PAL.navy; s.sw = 2; }
    return s;
  }

  function flowPrims(flow, x, y, w, h) {
    var P = [];
    var L = Flow.compute(flow);
    if (!L.nodes.length) return { prims: empty(x, y, w, h, 'まだフローの情報がありません。会話が進むとここに図が描かれます。'), notes: [] };
    var labelW = 112;
    var G = Flow.geometry(L, x, y, w, h, labelW);
    G.lanes.forEach(function (ln, i) {
      P.push(box({ x: ln.x + labelW, y: ln.y, w: ln.w - labelW, h: ln.h, fill: i % 2 ? PAL.white : PAL.card }));
      P.push(fittedFew(box({ x: ln.x, y: ln.y + 2, w: labelW - 8, h: ln.h - 4, fill: PAL.navyL, text: ln.name, color: PAL.navy, bold: true, align: 'center', valign: 'middle' }), 15, 12));
      if (i > 0) P.push({ t: 'line', x1: ln.x + labelW, y1: ln.y, x2: ln.x + ln.w, y2: ln.y, color: PAL.sep, sw: 0.75 });
    });
    G.nodes.forEach(function (nd) {
      var st = nodeStyle(nd.kind, !!nd.note);
      // 図形と文字を分ける: 文字は図形より少し広い透明の枠に置き、内側余白で折り返しが増えるのを防ぐ
      P.push(box({ id: 'n_' + nd.id, shape: st.shape, x: nd.x, y: nd.y, w: nd.w, h: nd.h, fill: st.fill, stroke: st.stroke, sw: st.sw }));
      var ex = nd.kind === 'decision' ? 4 : 7;
      P.push(fittedFew(txt({ x: nd.x - ex, y: nd.y, w: nd.w + ex * 2, h: nd.h, text: nd.label, color: st.color, bold: st.bold, align: 'center', valign: 'middle' }), 14, 12));
    });
    G.nodes.forEach(function (nd) {
      if (!nd.num) return;
      var d = 20, mx = nd.x + nd.w - d * 0.55, my = nd.y - d * 0.5;
      P.push(box({ shape: 'ellipse', x: mx, y: my, w: d, h: d, fill: PAL.navy }));
      P.push(txt({ x: mx + d / 2 - 15, y: my - 2, w: 30, h: d + 4, text: String(nd.num), size: 12, color: PAL.white, bold: true, align: 'center', valign: 'middle' }));
    });
    L.edges.forEach(function (e) {
      var a = G.map[e.from], b = G.map[e.to];
      if (!a || !b) return;
      var s = Flow.sites(a, b);
      P.push({ t: 'conn', from: 'n_' + e.from, to: 'n_' + e.to, fs: s[0], ts: s[1], color: PAL.sub, sw: 1.25, arrow: true });
    });
    // 分岐の条件（線のラベル）は図の中に置くと重なりやすいので、図の下に1行でまとめる
    var lab = {}; G.nodes.forEach(function (n) { lab[n.id] = n; });
    var branches = {};
    L.edges.forEach(function (e) {
      var a = lab[e.from], b = lab[e.to];
      if (!a || !b || !e.label || a.kind !== 'decision') return;
      (branches[a.id] = branches[a.id] || { from: a.label, items: [] }).items.push(e.label + '→' + b.label);
    });
    var branchText = Object.keys(branches).map(function (k) { return branches[k].from + '：' + branches[k].items.join('、'); }).join('／');
    var notes = G.nodes.filter(function (n) { return n.num; }).map(function (n) { return { num: n.num, label: n.label, text: n.note }; });
    return { prims: P, notes: notes, branch: branchText };
  }

  // 凡例（本文領域の右上に小さく）
  function legend(xr, y, items) {
    var P = [], widths = items.map(function (it) { return 18 + units(it.label) * 12 + 14 + 10; });
    var total = widths.reduce(function (a, b) { return a + b; }, 0);
    var cx = xr - total;
    items.forEach(function (it, i) {
      P.push(box({ x: cx, y: y + 4, w: 16, h: 12, fill: it.fill, stroke: it.stroke, sw: it.stroke ? (it.sw || 1) : 0 }));
      P.push(txt({ x: cx + 16, y: y - 1, w: widths[i] - 16, h: 22, text: it.label, size: 12, color: PAL.sub, valign: 'middle' }));
      cx += widths[i];
    });
    return P;
  }

  // ---------- 表（列幅・行高を計算して返す） ----------
  function tableSpec(x, y, colW, rows, opt) {
    opt = opt || {};
    var maxH = opt.maxH || (BODY.bottom - y), size = opt.size || 14, hsize = opt.hsize || Math.min(15, size + 1);
    function rowHeights(sz) {
      return rows.map(function (r, ri) {
        var s = ri === 0 && opt.header ? hsize : sz, n = 1;
        r.forEach(function (c, ci) { n = Math.max(n, linesFor(clean(c), s, Math.max(4, (colW[ci] - 14.4) * 0.95))); });
        return Math.max(opt.minRowH || 30, n * s * LINE + 12);
      });
    }
    var hs = rowHeights(size);
    while (hs.reduce(function (a, b) { return a + b; }, 0) > maxH && size > MIN) { size -= 1; hs = rowHeights(size); }
    var total = hs.reduce(function (a, b) { return a + b; }, 0);
    var warn = total > maxH ? '表が本文領域に収まりません' : '';
    if (opt.fill && total < maxH) {
      var extra = Math.min((maxH - total) / rows.length, 12);
      hs = hs.map(function (h) { return h + extra; });
    }
    return { t: 'table', x: x, y: y, colW: colW, rowH: hs, rows: rows, size: size, hsize: hsize, header: !!opt.header, firstColBold: !!opt.firstColBold, center: opt.center || [], warn: warn };
  }

  // ---------- 各ページの本文 ----------
  function rowsLayout(items, y0, y1) {
    // L02（要約・判断材料）型: 左にラベル、右に説明、行の間に区切り線
    var P = [], n = items.length, gap = 12, rh = (y1 - y0 - gap * (n - 1)) / n;
    items.forEach(function (it, i) {
      var y = y0 + i * (rh + gap);
      P.push(fitted(box({ x: BODY.x, y: y, w: 150, h: rh, fill: i === 0 ? PAL.navy : PAL.navyL, text: it.label, color: i === 0 ? PAL.white : PAL.navy, bold: true, align: 'center', valign: 'middle' }), 16, 12));
      P.push(fitted(txt({ x: 204, y: y, w: 722, h: rh, text: it.text || '（未確認）', color: it.text ? PAL.ink : PAL.mute, valign: 'middle' }), 16, 12));
      P.push(box({ x: 211, y: y + rh + gap / 2, w: 715, h: 1, fill: PAL.sep }));
    });
    return P;
  }

  function pSummary(spec, top) {
    var sm = spec.summary || {};
    var sol = spec.solution || {};
    var kp = arr(spec.kpis).filter(function (k) { return k && clean(k.name); }).slice(0, 2).map(function (k) { return clean(k.name) + '：' + (clean(k.current) || '—') + ' → ' + (clean(k.target) || '—'); }).join('／');
    var road = arr(spec.roadmap).filter(function (p) { return p && clean(p.phase); }).slice(0, 4).map(function (p) { return clean(p.phase) + (clean(p.duration) ? '（' + clean(p.duration) + '）' : ''); }).join(' → ');
    var items = [
      { label: '目的', text: clean(sm.purpose) || arr(spec.goals).map(clean).filter(Boolean).slice(0, 2).join('／') },
      { label: '現状の課題', text: clean(sm.problem) || arr(spec.issues).filter(function (i) { return i && clean(i.title); }).slice(0, 3).map(function (i) { return clean(i.title); }).join('／') },
      { label: '解決策', text: clean(sm.solution) || clean(sol.summary).split('。')[0] },
      { label: '期待効果', text: clean(sm.effect) || kp || arr(spec.effects).map(clean).filter(Boolean).slice(0, 2).join('／') },
      { label: '進め方', text: clean(sm.approach) || road }
    ];
    return rowsLayout(items, top + 4, BODY.bottom - 8);
  }

  function pIssues(spec, top) {
    var items = arr(spec.issues).filter(function (i) { return i && clean(i.title); }).slice(0, 5);
    if (!items.length) return empty(BODY.x, top + 4, 892, BODY.bottom - top - 12, '課題はまだ聞けていません。');
    var rows = [['課題', '内容', '業務への影響', '重要度']].concat(items.map(function (it) {
      return [clean(it.title), clean(it.detail), clean(it.impact), clean(it.severity) || '中'];
    }));
    return [tableSpec(BODY.x, top + 6, [190, 380, 242, 80], rows, { header: true, firstColBold: true, center: [3], size: 14, maxH: BODY.bottom - top - 14, fill: true })];
  }

  function pFlow(spec, top, mode) {
    var flow = mode === 'asis' ? spec.as_is_flow : spec.to_be_flow;
    var P = legend(BODY.r, top, mode === 'asis'
      ? [{ label: '人の作業', fill: PAL.navyL }, { label: 'システム', fill: PAL.white, stroke: PAL.navy }, { label: '課題あり', fill: PAL.navyL, stroke: PAL.navy, sw: 2 }]
      : [{ label: '人の作業', fill: PAL.navyL }, { label: 'システム', fill: PAL.white, stroke: PAL.navy }, { label: 'AI', fill: PAL.navy }, { label: '改善点', fill: PAL.navyL, stroke: PAL.navy, sw: 2 }]);
    var L = Flow.compute(flow);
    var noted = L.nodes.filter(function (n) { return n.note; }).length;
    var notesRows = Math.ceil(Math.min(noted, 4) / 2);
    var hasBranch = L.edges.some(function (e) { var a = L.nodes.filter(function (n) { return n.id === e.from; })[0]; return e.label && a && a.kind === 'decision'; });
    var fy = top + 30, fh = BODY.bottom - fy - (notesRows ? notesRows * 34 + 14 : 6) - (hasBranch ? 30 : 0);
    var r = flowPrims(flow, BODY.x, fy, 892, fh);
    P = P.concat(r.prims);
    if (r.branch) P.push(fitted(txt({ x: BODY.x, y: fy + fh + 4, w: 892, h: 26, text: '分岐の条件　' + r.branch, color: PAL.sub, valign: 'middle' }), 14, 12));
    if (r.notes.length) {
      var notes = r.notes.slice(0, 4), y0 = fy + fh + 10 + (r.branch ? 30 : 0), colW = 440;
      notes.forEach(function (n, i) {
        var col = i % 2, row = Math.floor(i / 2), x = BODY.x + col * (colW + 12), y = y0 + row * 34;
        P.push(box({ shape: 'ellipse', x: x + 2, y: y + 6, w: 20, h: 20, fill: PAL.navy }));
        P.push(txt({ x: x - 3, y: y + 3, w: 30, h: 26, text: String(n.num), size: 12, color: PAL.white, bold: true, align: 'center', valign: 'middle' }));
        P.push(fitted(txt({ x: x + 26, y: y, w: colW - 26, h: 32, text: n.label + '：' + n.text, color: PAL.ink, valign: 'middle' }), 14, 12));
      });
    }
    return P;
  }

  function pSystem(spec, top) {
    var sys = spec.system || {};
    var comps = arr(sys.components).filter(function (c) { return c && clean(c.name); }).slice(0, 14);
    if (!comps.length) return empty(BODY.x, top + 4, 892, BODY.bottom - top - 12, 'システム構成はまだ検討中です。');
    var P = [];
    var groups = [
      { k: ['user'], label: '利用者' },
      { k: ['ui'], label: '画面・入口' },
      { k: ['process', 'ai'], label: '処理・AI' },
      { k: ['data', 'external'], label: 'データ・外部連携' }
    ];
    var cols = groups.map(function (g) { return { g: g, items: comps.filter(function (c) { return g.k.indexOf(clean(c.kind)) >= 0; }) }; });
    var other = comps.filter(function (c) { return !groups.some(function (g) { return g.k.indexOf(clean(c.kind)) >= 0; }); });
    if (other.length) cols[2].items = cols[2].items.concat(other);
    cols = cols.filter(function (c) { return c.items.length; });
    var hasSum = !!clean(sys.summary);
    var areaY = top + 4, areaB = hasSum ? BODY.bottom - 58 : BODY.bottom - 6, colW = 892 / cols.length;
    var ids = {};
    cols.forEach(function (c, ci) {
      var x = BODY.x + ci * colW;
      P.push(txt({ x: x, y: areaY, w: colW, h: 24, text: c.g.label, size: 14, color: PAL.sub, bold: true, align: 'center', valign: 'middle' }));
      var n = c.items.length, avail = areaB - areaY - 30, bh = Math.min(56, avail / n - 12), bw = Math.min(colW - 56, 176);
      var gapY = (avail - n * bh) / (n + 1);
      c.items.forEach(function (it, i) {
        var y = areaY + 30 + gapY + i * (bh + gapY);
        var kind = clean(it.kind), isAI = kind === 'ai', isData = kind === 'data' || kind === 'external';
        var id = 'c_' + ci + '_' + i;
        ids[clean(it.id) || clean(it.name)] = { id: id, ci: ci, i: i };
        ids[clean(it.name)] = ids[clean(it.name)] || { id: id, ci: ci, i: i };
        var bx = x + (colW - bw) / 2;
        P.push(box({ id: id, x: bx, y: y, w: bw, h: bh, fill: isAI ? PAL.navy : (isData ? PAL.white : PAL.navyL), stroke: isData ? PAL.navy : '', sw: isData ? 1.25 : 0 }));
        P.push(fittedFew(txt({ x: bx - 6, y: y, w: bw + 12, h: bh, text: clean(it.name), color: isAI ? PAL.white : PAL.navy, bold: true, align: 'center', valign: 'middle' }), 15, 12));
      });
    });
    var conns = arr(sys.connections).slice(0, 14);
    var showLabels = conns.length <= 6;
    conns.forEach(function (cn) {
      if (!cn) return;
      var a = ids[clean(cn.from)], b = ids[clean(cn.to)];
      if (!a || !b || a.id === b.id) return;
      var fs, ts;
      if (b.ci > a.ci) { fs = 3; ts = 1; } else if (b.ci < a.ci) { fs = 1; ts = 3; } else { fs = b.i > a.i ? 2 : 0; ts = b.i > a.i ? 0 : 2; }
      P.push({ t: 'conn', from: a.id, to: b.id, fs: fs, ts: ts, color: PAL.sub, sw: 1.25, arrow: true, label: showLabels ? clean(cn.label) : '' });
    });
    if (hasSum) {
      P.push(box({ x: BODY.x, y: BODY.bottom - 48, w: 892, h: 42, fill: PAL.band }));
      P.push(fitted(txt({ x: BODY.x + 12, y: BODY.bottom - 48, w: 868, h: 42, text: 'ポイント　｜　' + clean(sys.summary), color: PAL.navy, bold: true, valign: 'middle' }), 15, 12));
    }
    return P;
  }

  function pFeatures(rows, top) {
    var data = [['ID', '機能', '内容', '優先度']].concat(rows.map(function (r) {
      return [clean(r.id), clean(r.name), clean(r.description), clean(r.priority)];
    }));
    return [tableSpec(BODY.x, top + 6, [72, 210, 510, 100], data, { header: true, firstColBold: false, center: [0, 3], size: 14, maxH: BODY.bottom - top - 14, fill: true })];
  }

  function pNfr(spec, top) {
    var P = [];
    var nfr = arr(spec.non_functional_requirements).filter(function (n) { return n && clean(n.requirement); }).slice(0, 6);
    var cons = arr(spec.constraints).map(clean).filter(Boolean).slice(0, 6);
    var lw = 480, rx = BODY.x + lw + 24, rw = 926 - rx;
    P.push(txt({ x: BODY.x, y: top + 2, w: lw, h: 26, text: '非機能要件', size: 16, color: PAL.navy, bold: true, valign: 'middle' }));
    P.push(txt({ x: rx, y: top + 2, w: rw, h: 26, text: '前提・制約', size: 16, color: PAL.navy, bold: true, valign: 'middle' }));
    var y0 = top + 34, y1 = BODY.bottom - 6;
    if (!nfr.length) P = P.concat(empty(BODY.x, y0, lw, y1 - y0, '（未確認）'));
    var gap = 8, rh = nfr.length ? (y1 - y0 - gap * (nfr.length - 1)) / nfr.length : 0;
    nfr.forEach(function (n, i) {
      var y = y0 + i * (rh + gap);
      P.push(fitted(box({ x: BODY.x, y: y, w: 120, h: rh, fill: PAL.navyL, text: clean(n.category), color: PAL.navy, bold: true, align: 'center', valign: 'middle' }), 14, 12));
      P.push(fitted(txt({ x: BODY.x + 128, y: y, w: lw - 128, h: rh, text: clean(n.requirement), color: PAL.ink, valign: 'middle' }), 14, 12));
      if (i < nfr.length - 1) P.push(box({ x: BODY.x + 134, y: y + rh + gap / 2, w: lw - 134, h: 1, fill: PAL.sep }));
    });
    P.push(box({ x: rx, y: y0, w: rw, h: y1 - y0, fill: PAL.card }));
    P.push(fitted(txt({ x: rx + 8, y: y0 + 8, w: rw - 16, h: y1 - y0 - 16, text: bulletText(cons, 6) || '（未確認）', color: PAL.ink, valign: 'top' }), 15, 12));
    return P;
  }

  function pKpi(spec, top) {
    var P = [];
    var kpis = arr(spec.kpis).filter(function (k) { return k && clean(k.name); }).slice(0, 4);
    var y0 = top + 4;
    if (kpis.length) {
      var gap = 16, cw = (892 - gap * (kpis.length - 1)) / kpis.length, ch = 196;
      kpis.forEach(function (k, i) {
        var x = BODY.x + i * (cw + gap);
        P.push(box({ x: x, y: y0, w: cw, h: ch, fill: PAL.card }));
        P.push(fitted(txt({ x: x + 8, y: y0 + 8, w: cw - 16, h: 50, text: clean(k.name), color: PAL.ink, bold: true, valign: 'top' }), 16, 12));
        P.push(fitted(txt({ x: x + 8, y: y0 + 60, w: cw - 16, h: 44, text: '現状　' + (clean(k.current) || '—'), color: PAL.sub, valign: 'middle' }), 14, 12));
        P.push(box({ x: x + 16, y: y0 + 110, w: cw - 32, h: 1, fill: PAL.sep }));
        P.push(txt({ x: x + 8, y: y0 + 116, w: cw - 16, h: 22, text: '目標', size: 13, color: PAL.sub, valign: 'middle' }));
        P.push(fitted(txt({ x: x + 8, y: y0 + 138, w: cw - 16, h: 52, text: clean(k.target) || '—', color: PAL.navy, bold: true, valign: 'middle' }), 26, 14));
      });
      y0 += ch + 18;
    }
    var effects = arr(spec.effects).map(clean).filter(Boolean);
    P.push(txt({ x: BODY.x, y: y0, w: 400, h: 26, text: '定性的な効果', size: 16, color: PAL.navy, bold: true, valign: 'middle' }));
    P.push(fitted(txt({ x: BODY.x, y: y0 + 30, w: 892, h: BODY.bottom - y0 - 34, text: bulletText(effects, 5) || '（未確認）', color: PAL.ink, valign: 'top' }), 16, 12));
    return P;
  }

  function pRoadmap(spec, top) {
    var ph = arr(spec.roadmap).filter(function (p) { return p && clean(p.phase); }).slice(0, 4);
    if (!ph.length) return empty(BODY.x, top + 4, 892, BODY.bottom - top - 12, 'ロードマップは最終版で作成されます。');
    var P = [], gap = 28, cw = (892 - gap * (ph.length - 1)) / ph.length, y0 = top + 4, hh = 64;
    // カードの高さは中身に合わせる（下に余白が大きく残らないように）
    var need = 0;
    ph.forEach(function (p) { need = Math.max(need, linesFor(bulletText(p.deliverables, 5), 15, (cw - 12 - 14.4) * 0.95) * 15 * LINE + 36); });
    var goal = clean((spec.summary || {}).effect) || arr(spec.effects).map(clean).filter(Boolean)[0] || '';
    var bandH = goal ? 46 : 0;
    var cardH = Math.max(150, Math.min(BODY.bottom - y0 - hh - 16 - (goal ? bandH + 14 : 0), need));
    if (goal) {
      var by = Math.min(BODY.bottom - bandH - 4, y0 + hh + 10 + cardH + 18);
      P.push(box({ x: BODY.x, y: by, w: 892, h: bandH, fill: PAL.band }));
      P.push(fitted(txt({ x: BODY.x + 12, y: by, w: 868, h: bandH, text: 'めざす姿　｜　' + goal, color: PAL.navy, bold: true, valign: 'middle' }), 15, 12));
    }
    ph.forEach(function (p, i) {
      var x = BODY.x + i * (cw + gap);
      P.push(box({ x: x, y: y0, w: cw, h: hh, fill: i === 0 ? PAL.navy : PAL.navyL }));
      P.push(fitted(txt({ x: x + 4, y: y0 + 2, w: cw - 8, h: 36, text: clean(p.phase), color: i === 0 ? PAL.white : PAL.navy, bold: true, align: 'center', valign: 'middle' }), 16, 12));
      P.push(fitted(txt({ x: x + 4, y: y0 + 36, w: cw - 8, h: 26, text: clean(p.duration) || '', color: i === 0 ? PAL.white : PAL.sub, align: 'center', valign: 'middle' }), 13, 12));
      if (i < ph.length - 1) P.push(txt({ x: x + cw, y: y0 + hh / 2 - 14, w: gap, h: 28, text: '→', size: 16, color: PAL.sub, bold: true, align: 'center', valign: 'middle' }));
      P.push(box({ x: x, y: y0 + hh + 10, w: cw, h: cardH, fill: PAL.card }));
      P.push(fitted(txt({ x: x + 6, y: y0 + hh + 18, w: cw - 12, h: cardH - 16, text: bulletText(p.deliverables, 5), color: PAL.ink, valign: 'top' }), 15, 12));
    });
    return P;
  }

  function pNext(spec, top) {
    var P = [];
    var oq = arr(spec.open_questions).map(clean).filter(Boolean);
    var na = arr(spec.next_actions).map(clean).filter(Boolean);
    var cw = 434, x2 = BODY.x + cw + 24, y0 = top + 4, hh = 40;
    P.push(box({ x: BODY.x, y: y0, w: cw, h: hh, fill: PAL.navyL, text: '確認が必要なこと', size: 16, color: PAL.navy, bold: true, align: 'center', valign: 'middle' }));
    P.push(box({ x: x2, y: y0, w: cw, h: hh, fill: PAL.navy, text: '次のアクション', size: 16, color: PAL.white, bold: true, align: 'center', valign: 'middle' }));
    var by = y0 + hh + 10;
    var na2 = bulletText(na, 6) || '・要件定義書をレビューする\n・未決事項を関係者に確認する\n・小さな範囲から試作する', oq2 = bulletText(oq, 6) || '（特になし）';
    var need = Math.max(linesFor(na2, 15, (cw - 30.4) * 0.95), linesFor(oq2, 15, (cw - 30.4) * 0.95)) * 15 * LINE + 30;
    var bh = Math.max(170, Math.min(BODY.bottom - by - 6, need));
    P.push(box({ x: BODY.x, y: by, w: cw, h: bh, fill: PAL.card }));
    P.push(box({ x: x2, y: by, w: cw, h: bh, fill: PAL.card }));
    P.push(fitted(txt({ x: BODY.x + 8, y: by + 8, w: cw - 16, h: bh - 16, text: oq2, color: PAL.ink, valign: 'top' }), 15, 12));
    P.push(fitted(txt({ x: x2 + 8, y: by + 8, w: cw - 16, h: bh - 16, text: na2, color: PAL.ink, valign: 'top' }), 15, 12));
    return P;
  }

  // 機能要件の表を、13pt以上で本文領域に収まる最少ページ数に均等に分ける
  function featChunks(feats) {
    if (!feats.length) return [[]];
    for (var k = 1; k <= 5; k++) {
      var per = Math.ceil(feats.length / k), chunks = [], ok = true;
      for (var i = 0; i < feats.length; i += per) chunks.push(feats.slice(i, i + per));
      chunks.forEach(function (c) { var t = pFeatures(c, BODY.top)[0]; if (t.warn || t.size < 13) ok = false; });
      if (ok) return chunks;
    }
    var out = []; for (var j = 0; j < feats.length; j += 5) out.push(feats.slice(j, j + 5));
    return out;
  }

  // ---------- ページ一覧 ----------
  var TITLE_SIZE = 26, LEAD_SIZE = 18, TITLE_W = 907;
  function shorten(text, size, w) {
    text = clean(text);
    if (!text || oneLine(text, size, w)) return text;
    // 句点・読点で区切って、1行に収まる範囲まで残す
    var parts = text.split(/(?<=[。、])/), out = '';
    for (var i = 0; i < parts.length; i++) {
      if (!oneLine((out + parts[i]).replace(/[、]$/, ''), size, w)) break;
      out += parts[i];
    }
    out = out.replace(/[、]$/, '');
    return out && oneLine(out, size, w) ? out : '';
  }
  function cleanTitle(t) { return clean(t).replace(/[。．.]+$/, ''); }

  function coverTitle(spec) {
    // 表紙のタイトル枠（幅681pt）に1行で収める。44ptで入らなければ少しずつ小さくし、30ptでも入らなければ「要件定義」を外す
    var name = clean(spec.project_name) || clean(spec.project_title) || '（プロジェクト名未定）';
    var cands = [name + '　要件定義', name];
    for (var c = 0; c < cands.length; c++) {
      for (var s = 44; s >= 30; s -= 2) if (oneLine(cands[c], s, 681)) return { text: cands[c], size: s };
    }
    return { text: name, size: 30 };
  }

  // spec → ページ一覧
  // kind: cover / body / end。body は layout（std=リードあり / nolead）、chapter、title、lead、prims を持つ
  function scenes(spec, opt) {
    spec = spec || {};
    opt = opt || {};
    // スライドでは「（提案）」の注記は付けない（要件定義書のほうで事実と提案を区別する）
    try { spec = JSON.parse(JSON.stringify(spec).replace(/\s*[（(]提案[）)]/g, '')); } catch (e) { }
    var msg = spec.slides || {};
    var feats = arr(spec.functional_requirements).filter(function (f) { return f && clean(f.name); });
    var featPages = featChunks(feats);
    var defs = [
      { key: 'summary', label: '要件の全体像', chapter: '01　概要', title: '要件の全体像', lead: clean(spec.one_liner), fn: pSummary },
      { key: 'issues', label: '現状の課題', chapter: '02　現状と課題', title: '現状の課題と業務への影響', lead: '', fn: pIssues },
      { key: 'asis', label: '現状フロー', chapter: '02　現状と課題', title: '現状の業務フロー（As-Is）', lead: '', fn: function (s, t) { return pFlow(s, t, 'asis'); } },
      { key: 'tobe', label: 'あるべきフロー', chapter: '03　解決策', title: 'あるべき業務フロー（To-Be）', lead: '', fn: function (s, t) { return pFlow(s, t, 'tobe'); } },
      { key: 'system', label: 'システム構成', chapter: '03　解決策', title: 'システムの全体像', lead: '', fn: pSystem }
    ];
    featPages.forEach(function (rows, j) {
      var part = featPages.length > 1 ? '（' + (j + 1) + '/' + featPages.length + '）' : '';
      defs.push({ key: 'features' + j, msgKey: 'features', label: '機能要件' + part, chapter: '04　要件', title: '機能要件の一覧' + part, lead: '', fn: function (s, t) { return pFeatures(rows, t); }, part: part });
    });
    defs.push({ key: 'nfr', label: '非機能要件', chapter: '04　要件', title: '非機能要件と前提条件', lead: '', fn: pNfr });
    defs.push({ key: 'kpi', label: '効果・KPI', chapter: '05　効果と進め方', title: '期待する効果とKPI', lead: '', fn: pKpi });
    defs.push({ key: 'roadmap', label: 'ロードマップ', chapter: '05　効果と進め方', title: '導入の進め方', lead: '', fn: pRoadmap });
    defs.push({ key: 'next', label: '次のアクション', chapter: '05　効果と進め方', title: '未決事項と次のアクション', lead: '', fn: pNext });

    var cv = coverTitle(spec);
    var list = [{ key: 'cover', kind: 'cover', label: '表紙', title: cv.text, titleSize: cv.size }];
    defs.forEach(function (d) {
      var m = msg[d.msgKey || d.key] || {};
      var title = cleanTitle(m.title);
      if (title && d.part) title = title.replace(/（\d+\/\d+）$/, '') + d.part;
      if (!title || !oneLine(title, TITLE_SIZE, TITLE_W)) title = d.title;
      var lead = shorten(m.lead || d.lead, LEAD_SIZE, TITLE_W);
      var layout = lead ? 'std' : 'nolead';
      var top = lead ? BODY.top : BODY.topNoLead;
      list.push({ key: d.key, kind: 'body', label: d.label, layout: layout, chapter: d.chapter, title: title, lead: lead, prims: d.fn(spec, top) });
    });
    list.push({ key: 'end', kind: 'end', label: '終表紙' });
    return list;
  }

  // 生成したページの簡易チェック（はみ出し・最小文字サイズ・1行タイトル）
  function qa(list) {
    var out = [];
    list.forEach(function (sc, i) {
      if (sc.kind !== 'body') return;
      if (!oneLine(sc.title, TITLE_SIZE, TITLE_W)) out.push((i + 1) + 'ページ: タイトルが1行に収まりません');
      (sc.prims || []).forEach(function (p) {
        if (p.warn) out.push((i + 1) + 'ページ: ' + p.warn);
        if (p.size && p.size < MIN) out.push((i + 1) + 'ページ: 文字が' + MIN + 'pt未満です');
        var b = p.t === 'table' ? { x: p.x, y: p.y, r: p.x + p.colW.reduce(function (a, c) { return a + c; }, 0), btm: p.y + p.rowH.reduce(function (a, c) { return a + c; }, 0) } : (p.w ? { x: p.x, y: p.y, r: p.x + p.w, btm: p.y + p.h } : null);
        if (b && (b.x < BODY.x - 8 || b.r > BODY.r + 8 || b.btm > BODY.bottom + 2)) out.push((i + 1) + 'ページ: 本文領域からはみ出す要素があります');
      });
    });
    return out;
  }

  return { W: W, H: H, FONT: FONT, PAL: PAL, BODY: BODY, MIN: MIN, ASPECTS: ASPECTS, fit: fit, units: units, oneLine: oneLine, Flow: Flow, scenes: scenes, qa: qa, clean: clean, arr: arr, LINE: LINE };
})();
if (typeof module !== 'undefined') module.exports = LH;
