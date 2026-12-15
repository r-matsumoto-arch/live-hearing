/* preview.js — 共通の図形リストをSVGに描き、要件JSONをドキュメント風HTMLにする（画面右側のライブプレビュー用） */
var Preview = (function () {
  var PAL = LH.PAL;
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
  }
  function shapePath(p) {
    var x = p.x, y = p.y, w = p.w, h = p.h;
    var common = ' fill="' + (p.fill || 'none') + '" stroke="' + (p.stroke || 'none') + '" stroke-width="' + (p.stroke ? (p.sw || 1) : 0) + '"';
    switch (p.shape) {
      case 'round': return '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" rx="' + Math.min(w, h) * 0.16 + '"' + common + '/>';
      case 'pill': return '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" rx="' + Math.min(w, h) * 0.16 + '"' + common + '/>';
      case 'ellipse': return '<ellipse cx="' + (x + w / 2) + '" cy="' + (y + h / 2) + '" rx="' + w / 2 + '" ry="' + h / 2 + '"' + common + '/>';
      case 'diamond': return '<polygon points="' + [x + w / 2, y, x + w, y + h / 2, x + w / 2, y + h, x, y + h / 2].join(' ') + '"' + common + '/>';
      case 'home': { var t = Math.min(h / 2, w * 0.25); return '<polygon points="' + [x, y, x + w - t, y, x + w, y + h / 2, x + w - t, y + h, x, y + h].join(' ') + '"' + common + '/>'; }
      case 'chevron': { var c = Math.min(h / 2, w * 0.25); return '<polygon points="' + [x, y, x + w - c, y, x + w, y + h / 2, x + w - c, y + h, x, y + h, x + c, y + h / 2].join(' ') + '"' + common + '/>'; }
      default: return '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '"' + common + '/>';
    }
  }
  function textFO(p) {
    if (!p.text) return '';
    var ai = { left: 'flex-start', center: 'center', right: 'flex-end' }[p.align || 'left'];
    var vi = { top: 'flex-start', middle: 'center', bottom: 'flex-end' }[p.valign || 'top'];
    var inset = p.shape === 'diamond' ? 'padding:3.6px ' + (p.w * 0.18) + 'px' : 'padding:3.6px 7.2px';
    return '<foreignObject x="' + p.x + '" y="' + p.y + '" width="' + p.w + '" height="' + p.h + '"><div xmlns="http://www.w3.org/1999/xhtml" style="box-sizing:border-box;width:100%;height:100%;display:flex;flex-direction:column;justify-content:' + vi + ';' + inset + ';overflow:hidden">' +
      '<div style="font-size:' + (p.size || 12) + 'px;line-height:' + LH.LINE + ';color:' + (p.color || PAL.ink) + ';font-weight:' + (p.bold ? 700 : 400) + ';text-align:' + (p.align || 'left') + ';white-space:pre-wrap;overflow-wrap:anywhere;align-self:stretch">' + esc(p.text) + '</div></div></foreignObject>';
  }
  function site(b, i) {
    if (b.shape === 'ellipse' || true) {
      if (i === 0) return [b.x + b.w / 2, b.y];
      if (i === 1) return [b.x, b.y + b.h / 2];
      if (i === 2) return [b.x + b.w / 2, b.y + b.h];
      return [b.x + b.w, b.y + b.h / 2];
    }
  }
  function connPath(p, map) {
    var a = map[p.from], b = map[p.to];
    if (!a || !b) return '';
    var s = site(a, p.fs), e = site(b, p.ts), d;
    var hz = function (i) { return i === 1 || i === 3; };
    if (hz(p.fs) && hz(p.ts)) { var mx = (s[0] + e[0]) / 2; d = 'M' + s + ' H' + mx + ' V' + e[1] + ' H' + e[0]; }
    else if (!hz(p.fs) && !hz(p.ts)) {
      if (p.fs === p.ts) { var ly = p.fs === 2 ? Math.max(s[1], e[1]) + 12 : Math.min(s[1], e[1]) - 12; d = 'M' + s + ' V' + ly + ' H' + e[0] + ' V' + e[1]; }
      else { var my = (s[1] + e[1]) / 2; d = 'M' + s + ' V' + my + ' H' + e[0] + ' V' + e[1]; }
    }
    else if (hz(p.fs)) d = 'M' + s + ' H' + e[0] + ' V' + e[1];
    else d = 'M' + s + ' V' + e[1] + ' H' + e[0];
    var out = '<path d="' + d + '" fill="none" stroke="' + (p.color || '#888') + '" stroke-width="' + (p.sw || 1) + '"' + (p.arrow ? ' marker-end="url(#ah)"' : '') + '/>';
    if (p.label) {
      var lx = (s[0] + e[0]) / 2, ly2 = (s[1] + e[1]) / 2;
      out += textFO({ x: lx - 45, y: ly2 - 22, w: 90, h: 20, text: p.label, size: 12, color: PAL.sub, align: 'center', valign: 'middle' });
    }
    return out;
  }
  function tableFO(p) {
    var tw = p.colW.reduce(function (a, b) { return a + b; }, 0), th = p.rowH.reduce(function (a, b) { return a + b; }, 0);
    var html = '<table style="border-collapse:collapse;width:' + tw + 'px;table-layout:fixed;line-height:1.4">';
    html += '<colgroup>' + p.colW.map(function (w) { return '<col style="width:' + w + 'px">'; }).join('') + '</colgroup>';
    p.rows.forEach(function (r, i) {
      var hd = p.header && i === 0;
      html += '<tr>' + r.map(function (c, j) {
        var st = 'box-sizing:border-box;border:0.75px solid ' + PAL.sep + ';padding:3.6px 7.2px;vertical-align:middle;height:' + (p.rowH[i] - 1) + 'px;font-size:' + (hd ? p.hsize : p.size) + 'px;';
        if (hd) st += 'background:' + PAL.navy + ';color:#fff;font-weight:700;';
        else st += 'background:' + (i % 2 ? '#FFFFFF' : PAL.card) + ';color:' + (j === 0 && p.firstColBold ? PAL.navy : PAL.ink) + ';' + (j === 0 && p.firstColBold ? 'font-weight:700;' : '');
        if (p.center.indexOf(j) >= 0) st += 'text-align:center;';
        return '<td style="' + st + 'overflow:hidden">' + esc(c) + '</td>';
      }).join('') + '</tr>';
    });
    html += '</table>';
    return '<foreignObject x="' + p.x + '" y="' + p.y + '" width="' + (tw + 2) + '" height="' + (th + 2) + '"><div xmlns="http://www.w3.org/1999/xhtml">' + html + '</div></foreignObject>';
  }
  var DEFS = '<defs><marker id="ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="' + PAL.sub + '"/></marker>' +
    '<linearGradient id="cv" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#03112A"/><stop offset="0.6" stop-color="#0A2E6E"/><stop offset="1" stop-color="#1D5FD0"/></linearGradient></defs>';
  function svgOpen(label) {
    return '<svg viewBox="0 0 960 540" xmlns="http://www.w3.org/2000/svg" font-family="Arial, \'Noto Sans JP\', sans-serif" role="img" aria-label="' + esc(label) + '">' + DEFS;
  }
  function sceneSVG(scene, pageNo) {
    // 表紙・終表紙はテンプレートの雰囲気だけ再現（実物はGoogleスライドのサムネイルに差し替わる）
    if (scene.kind === 'cover') {
      return svgOpen('表紙') + '<rect width="960" height="540" fill="url(#cv)"/>' +
        '<rect x="0" y="300" width="716" height="196" rx="6" fill="#fff"/>' +
        textFO({ x: 16, y: 306, w: 681, h: 40, text: '株式会社TBM', size: 22, bold: true, color: '#111' }) +
        textFO({ x: 16, y: 340, w: 681, h: 102, text: scene.title, size: scene.titleSize || 40, bold: true, color: '#111' }) + '</svg>';
    }
    if (scene.kind === 'end') {
      return svgOpen('終表紙') + '<rect width="960" height="540" fill="url(#cv)"/>' +
        '<text x="915" y="533" font-size="8" fill="#fff" text-anchor="end">© TBM Co., Ltd.</text></svg>';
    }
    var map = {};
    scene.prims.forEach(function (p) { if (p.id) map[p.id] = p; });
    var back = '', front = '', conns = '', seenFront = false;
    scene.prims.forEach(function (p) {
      if (p.id) seenFront = true;
      var out = '';
      if (p.t === 'box') out = shapePath(p) + textFO(p);
      else if (p.t === 'text') out = textFO(p);
      else if (p.t === 'line') out = '<line x1="' + p.x1 + '" y1="' + p.y1 + '" x2="' + p.x2 + '" y2="' + p.y2 + '" stroke="' + (p.color || '#888') + '" stroke-width="' + (p.sw || 1) + '"' + (p.arrow ? ' marker-end="url(#ah)"' : '') + '/>';
      else if (p.t === 'conn') conns += connPath(p, map);
      else if (p.t === 'table') out = tableFO(p);
      if (seenFront) front += out; else back += out;
    });
    var head = textFO({ x: 27, y: 29, w: 420, h: 22, text: scene.chapter, size: 12, color: '#3A3A3A' }) +
      textFO({ x: 27, y: 52, w: 907, h: 44, text: scene.title, size: 26, bold: true, color: PAL.navy, valign: 'middle' }) +
      (scene.lead ? textFO({ x: 27, y: 98, w: 907, h: 35, text: scene.lead, size: 18, bold: true, color: '#111', valign: 'middle' }) : '');
    var foot = '<text x="860" y="510" font-size="8" fill="#333" text-anchor="end">© TBM Co., Ltd.</text>' +
      (pageNo ? '<text x="924" y="510" font-size="10" fill="#333" text-anchor="end">' + pageNo + '</text>' : '');
    // 重なり順: 背景（レーン等）→ 接続線 → 箱・文字（Googleスライド側と同じ）
    return svgOpen(scene.title) + '<rect width="960" height="540" fill="#fff"/>' + head + back + conns + front + foot + '</svg>';
  }

  // ---------- ドキュメント ----------
  function li(items) { items = LH.arr(items).map(LH.clean).filter(Boolean); return items.length ? '<ul>' + items.map(function (i) { return '<li>' + esc(i) + '</li>'; }).join('') + '</ul>' : '<p class="tbd">（未確認）</p>'; }
  function table(head, rows) {
    rows = rows.filter(function (r) { return r.some(function (c) { return LH.clean(c); }); });
    if (!rows.length) return '<p class="tbd">（未確認）</p>';
    return '<div class="scroll"><table><thead><tr>' + head.map(function (h) { return '<th>' + esc(h) + '</th>'; }).join('') + '</tr></thead><tbody>' +
      rows.map(function (r) { return '<tr>' + r.map(function (c) { return '<td>' + esc(c) + '</td>'; }).join('') + '</tr>'; }).join('') + '</tbody></table></div>';
  }
  function flowList(flow) {
    var L = LH.Flow.compute(flow);
    if (!L.nodes.length) return '<p class="tbd">（未確認）</p>';
    var nodes = L.nodes.slice().sort(function (a, b) { return a.col - b.col || a.laneIndex - b.laneIndex; });
    return table(['#', '担当', 'ステップ', '種別', 'メモ'], nodes.map(function (n, i) {
      return [String(i + 1), n.lane, n.label, { start: '開始', end: '終了', task: '作業', system: 'システム', ai: 'AI', decision: '判断' }[n.kind] || n.kind, n.note];
    }));
  }
  function docHTML(spec, opt) {
    spec = spec || {}; opt = opt || {};
    var A = LH.arr, C = LH.clean;
    var h = '';
    h += '<h1>' + esc(C(spec.project_name) || C(spec.project_title) || '（プロジェクト名未定）') + '　要件定義書</h1>';
    if (C(spec.one_liner)) h += '<p class="lead">' + esc(spec.one_liner) + '</p>';
    h += table(['項目', '内容'], [['作成日', opt.date || ''], ['対象部門', C(spec.target_department)], ['状態', opt.final ? '確定版' : '下書き（会話に合わせて更新中）'], ['表記', '「（仮）」は推定、「（提案）」は提案事項で、関係者の確認が必要です']]);
    h += '<h2>1. 概要と背景</h2>' + (C(spec.background) ? '<p>' + esc(spec.background) + '</p>' : '<p class="tbd">（未確認）</p>');
    h += '<h2>2. 目的・ゴール</h2>' + li(spec.goals);
    h += '<h3>KPI</h3>' + table(['指標', '現状', '目標'], A(spec.kpis).map(function (k) { return [C(k && k.name), C(k && k.current), C(k && k.target)]; }));
    h += '<h2>3. 現状の課題</h2>' + table(['重要度', '課題', '内容', '影響'], A(spec.issues).map(function (i) { return [C(i && i.severity), C(i && i.title), C(i && i.detail), C(i && i.impact)]; }));
    h += '<h2>4. 関係者・利用者</h2>' + table(['役割', '説明'], A(spec.stakeholders).map(function (s) { return [C(s && s.role), C(s && s.description)]; }));
    h += '<h2>5. 現状の業務フロー（As-Is）</h2>' + flowList(spec.as_is_flow);
    h += '<h2>6. あるべき業務フロー（To-Be）</h2>' + flowList(spec.to_be_flow);
    var sol = spec.solution || {};
    h += '<h2>7. 解決策とシステム全体像</h2>' + (C(sol.summary) ? '<p>' + esc(sol.summary) + '</p>' : '') + li(sol.points);
    var sys = spec.system || {};
    if (C(sys.summary)) h += '<p>' + esc(sys.summary) + '</p>';
    h += table(['構成要素', '種別', '役割'], A(sys.components).map(function (c) { return [C(c && c.name), C(c && c.kind), C(c && c.description)]; }));
    h += '<h2>8. 機能要件</h2>' + table(['ID', '機能', '内容', '優先度'], A(spec.functional_requirements).map(function (f) { return [C(f && f.id), C(f && f.name), C(f && f.description), C(f && f.priority)]; }));
    A(spec.functional_requirements).forEach(function (f) {
      if (!f || !A(f.acceptance_criteria).length) return;
      h += '<h4>' + esc(C(f.id) + ' ' + C(f.name)) + ' の受け入れ基準</h4>' + li(f.acceptance_criteria);
    });
    h += '<h2>9. 非機能要件</h2>' + table(['分類', '要件'], A(spec.non_functional_requirements).map(function (n) { return [C(n && n.category), C(n && n.requirement)]; }));
    h += '<h2>10. データ要件</h2>' + table(['データ', '入手元', '説明'], A(spec.data_items).map(function (d) { return [C(d && d.name), C(d && d.source), C(d && d.description)]; }));
    h += '<h2>11. 画面・操作イメージ</h2>';
    if (A(spec.screens).length) A(spec.screens).forEach(function (s) { if (!s) return; h += '<h4>' + esc(s.name) + '</h4><p>' + esc(s.purpose) + '</p>' + li(s.elements); });
    else h += '<p class="tbd">（未確認）</p>';
    h += '<h2>12. 前提・制約</h2>' + li(spec.constraints);
    h += '<h2>13. リスクと対策</h2>' + table(['リスク', '対策'], A(spec.risks).map(function (r) { return [C(r && r.risk), C(r && r.mitigation)]; }));
    h += '<h2>14. 実装ロードマップ</h2>' + table(['フェーズ', '期間', '成果物'], A(spec.roadmap).map(function (p) { return [C(p && p.phase), C(p && p.duration), A(p && p.deliverables).join(' / ')]; }));
    h += '<h2>15. 未決事項・確認事項</h2>' + li(spec.open_questions);
    h += '<h2>16. 次のアクション</h2>' + li(spec.next_actions);
    h += '<h2>17. 実装担当者・AIへの引き継ぎ</h2>' + (C(spec.implementation_notes) ? '<p class="pre">' + esc(spec.implementation_notes) + '</p>' : '<p class="tbd">（最終版で作成されます）</p>');
    if (C(spec.ai_handoff_prompt)) h += '<h4>コーディングAIへの指示プロンプト</h4><pre>' + esc(spec.ai_handoff_prompt) + '</pre>';
    return h;
  }
  return { sceneSVG: sceneSVG, docHTML: docHTML, esc: esc };
})();
