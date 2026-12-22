'use strict';

// 연구실 기준: Bristol type -> DAI 변 상태 점수
var SCORES = [
  { n: 0, type: 'Type 1-3', label: '고형 변, 형태 유지' },
  { n: 1, type: 'Type 4',   label: '매끄러운 변, 형태 유지' },
  { n: 2, type: 'Type 5',   label: '경계가 뚜렷한 무른 덩어리' },
  { n: 3, type: 'Type 6',   label: '형태 없이 풀어진 변' },
  { n: 4, type: 'Type 7',   label: '고형물 없는 완전 액체 상태' }
];

var $ = function (id) { return document.getElementById(id); };
var state = { dataUrl: null, score: null, aiScore: null, reason: '', type: '', photoId: '' };

/* ---------- 설정 ---------- */
function cfg() {
  return {
    url: (localStorage.getItem('dai.server') || '').replace(/\/+$/, ''),
    token: localStorage.getItem('dai.token') || '',
    user: localStorage.getItem('dai.user') || '',
    keep: localStorage.getItem('dai.keep') !== '0'
  };
}

// 구글 Apps Script 서버에 보낸다. 미리 검사(preflight)를 피하려고 text/plain 으로 보낸다.
function ask(payload) {
  var c = cfg();
  if (!c.url) return Promise.reject(new Error('판정 서버 주소가 없습니다. 설정(⚙)에서 넣어 주세요.'));
  return fetch(c.url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(Object.assign({ key: c.token, user: c.user }, payload))
  }).then(function (r) {
    if (!r.ok) throw new Error('서버 응답 ' + r.status);
    return r.json();
  }).then(function (d) {
    if (!d || d.ok === false) throw new Error((d && d.error) || '알 수 없는 오류');
    return d;
  });
}

// 링크로 받은 설정(?server=...&s=암호)을 저장해 두고 주소창을 정리한다.
function readLink() {
  var q = new URLSearchParams(window.location.search);
  var changed = false;
  if (q.get('server')) { localStorage.setItem('dai.server', q.get('server').replace(/\/+$/, '')); changed = true; }
  if (q.get('s')) { localStorage.setItem('dai.token', q.get('s')); changed = true; }
  if (q.get('k')) { localStorage.setItem('dai.token', q.get('k')); changed = true; }
  if (changed && window.history.replaceState) {
    window.history.replaceState({}, '', window.location.pathname);
  }
}

/* ---------- 화면 전환 ---------- */
function show(id) {
  var views = document.querySelectorAll('.view');
  for (var i = 0; i < views.length; i++) views[i].classList.remove('active');
  $(id).classList.add('active');
  window.scrollTo(0, 0);
}

/* ---------- 사진 축소 ---------- */
function shrink(file, maxSide) {
  return new Promise(function (resolve, reject) {
    var reader = new FileReader();
    reader.onerror = function () { reject(new Error('사진을 읽지 못했습니다.')); };
    reader.onload = function () {
      var img = new Image();
      img.onerror = function () { reject(new Error('사진을 열지 못했습니다.')); };
      img.onload = function () {
        var w = img.width, h = img.height;
        var s = Math.min(1, maxSide / Math.max(w, h));
        var c = document.createElement('canvas');
        c.width = Math.round(w * s);
        c.height = Math.round(h * s);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        resolve(c.toDataURL('image/jpeg', 0.85));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

/* ---------- 점수 표시 ---------- */
function paintScore(n) {
  var box = $('scoreBox');
  box.className = 'score-box' + (n === null ? '' : ' s' + n);
  $('scoreNum').textContent = (n === null ? '-' : String(n));
  var item = n === null ? null : SCORES[n];
  $('scoreLabel').textContent = item ? item.type + ' · ' + item.label : '판정 중…';
  var picks = document.querySelectorAll('.pick');
  for (var i = 0; i < picks.length; i++) {
    picks[i].classList.toggle('on', Number(picks[i].dataset.n) === n);
  }
}

function buildPicker() {
  var box = $('scorePicker');
  box.textContent = '';
  SCORES.forEach(function (s) {
    var b = document.createElement('button');
    b.className = 'pick';
    b.dataset.n = String(s.n);
    b.type = 'button';
    var strong = document.createElement('b');
    strong.textContent = String(s.n);
    var small = document.createElement('small');
    small.textContent = s.label;
    b.appendChild(strong);
    b.appendChild(small);
    b.addEventListener('click', function () {
      state.score = s.n;
      state.type = s.type;
      state.reason = '직접 선택';
      state.correctedBy = '사람';
      $('scoreReason').textContent = '직접 선택한 점수입니다.';
      paintScore(s.n);
    });
    box.appendChild(b);
  });
}

/* ---------- 판정 요청 ---------- */
function judge() {
  $('scoreReason').textContent = '판정 중입니다…';
  ask({
    action: 'judge',
    image: state.dataUrl,
    mouse: $('mouseId').value.trim(),
    group: $('groupId').value.trim(),
    keep: cfg().keep
  }).then(function (d) {
    var n = Number(d.score);
    state.photoId = d.photoId || '';
    if (!(n >= 0 && n <= 4)) {
      paintScore(null);
      $('scoreReason').textContent = (d.reason || '변을 알아보지 못했습니다.') + '\n아래에서 직접 골라 주세요.';
      return;
    }
    state.score = n;
    state.aiScore = n;
    state.type = String(d.type ? 'Type ' + d.type : SCORES[n].type);
    state.reason = String(d.reason || '');
    $('scoreReason').textContent = state.reason || '판정 근거가 오지 않았습니다.';
    paintScore(n);
  }).catch(function (e) {
    paintScore(null);
    $('scoreReason').textContent = '판정하지 못했습니다: ' + e.message + '\n아래에서 직접 고를 수 있습니다.';
  });
}

/* ---------- 기록 ---------- */
function loadRecs() {
  try { return JSON.parse(localStorage.getItem('dai.records') || '[]'); }
  catch (e) { return []; }
}
function saveRecs(list) {
  localStorage.setItem('dai.records', JSON.stringify(list));
}

function renderRecs() {
  var box = $('recordList');
  box.textContent = '';
  var list = loadRecs();
  if (!list.length) {
    var p = document.createElement('p');
    p.className = 'empty';
    p.textContent = '아직 기록이 없습니다.';
    box.appendChild(p);
    return;
  }
  list.slice().reverse().forEach(function (r) {
    var row = document.createElement('div');
    row.className = 'rec';
    var n = document.createElement('div');
    n.className = 'n';
    n.textContent = String(r.score);
    var t = document.createElement('div');
    t.className = 't';
    t.textContent = (r.mouse || '(번호 없음)') + (r.group ? ' · ' + r.group : '');
    var s = document.createElement('small');
    s.textContent = r.at.replace('T', ' ').slice(0, 16) + ' · ' + (r.type || '');
    t.appendChild(s);
    var del = document.createElement('button');
    del.className = 'del';
    del.type = 'button';
    del.textContent = '✕';
    del.addEventListener('click', function () {
      var cur = loadRecs().filter(function (x) { return x.id !== r.id; });
      saveRecs(cur);
      renderRecs();
    });
    row.appendChild(n); row.appendChild(t); row.appendChild(del);
    box.appendChild(row);
  });
}

function exportCsv() {
  var list = loadRecs();
  if (!list.length) { alert('내보낼 기록이 없습니다.'); return; }
  var head = ['날짜', '시각', '마우스', '군', '점수', 'Type', '판정근거'];
  var rows = list.map(function (r) {
    return [r.at.slice(0, 10), r.at.slice(11, 16), r.mouse, r.group, r.score, r.type, (r.reason || '').replace(/\s+/g, ' ')];
  });
  var csv = [head].concat(rows).map(function (cols) {
    return cols.map(function (v) { return '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"'; }).join(',');
  }).join('\r\n');
  var blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' });
  var a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'DAI_변상태_' + new Date().toISOString().slice(0, 10) + '.csv';
  a.click();
  setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
}

/* ---------- 시작 ---------- */
document.addEventListener('DOMContentLoaded', function () {
  readLink();
  buildPicker();

  $('fileInput').addEventListener('change', function (e) {
    var f = e.target.files && e.target.files[0];
    if (!f) return;
    shrink(f, 1024).then(function (url) {
      state.dataUrl = url;
      var img = $('preview');
      img.src = url;
      img.hidden = false;
      $('shotHint').hidden = true;
      $('btnJudge').disabled = false;
    }).catch(function (err) { alert(err.message); });
  });

  $('btnJudge').addEventListener('click', function () {
    if (!state.dataUrl) return;
    state.score = null; state.aiScore = null; state.reason = ''; state.type = ''; state.photoId = '';
    paintScore(null);
    show('viewResult');
    judge();
  });

  $('btnManual').addEventListener('click', function () {
    state.score = null; state.aiScore = null; state.reason = ''; state.type = ''; state.photoId = '';
    paintScore(null);
    $('scoreReason').textContent = '아래에서 변 상태에 맞는 점수를 골라 주세요.';
    show('viewResult');
  });

  $('btnSave').addEventListener('click', function () {
    if (state.score === null) { alert('점수를 먼저 정해 주세요.'); return; }
    var mouse = $('mouseId').value.trim();
    var group = $('groupId').value.trim();
    var btn = $('btnSave');
    btn.disabled = true;
    btn.textContent = '저장 중…';

    var finish = function (note) {
      var list = loadRecs();
      list.push({
        id: Date.now() + '-' + Math.random().toString(36).slice(2, 7),
        at: new Date().toISOString(),
        mouse: mouse, group: group,
        score: state.score, type: state.type, reason: state.reason,
        synced: note === ''
      });
      saveRecs(list);
      state.dataUrl = null; state.photoId = '';
      $('preview').hidden = true;
      $('shotHint').hidden = false;
      $('btnJudge').disabled = true;
      $('fileInput').value = '';
      btn.disabled = false;
      btn.textContent = '기록 저장';
      renderRecs();
      show('viewRecords');
      if (note) alert(note);
    };

    ask({
      action: 'save',
      score: state.score,
      aiScore: state.aiScore,
      type: state.type,
      reason: state.reason,
      photoId: state.photoId,
      mouse: mouse,
      group: group
    }).then(function () { finish(''); })
      .catch(function (e) { finish('구글 시트에 저장하지 못했습니다: ' + e.message + '\n휴대폰에는 저장했습니다.'); });
  });

  $('btnBack').addEventListener('click', function () { show('viewShoot'); });
  $('btnBack2').addEventListener('click', function () { show('viewShoot'); });
  $('btnBack3').addEventListener('click', function () {
    localStorage.setItem('dai.server', $('serverUrl').value.trim().replace(/\/+$/, ''));
    localStorage.setItem('dai.token', $('serverToken').value.trim());
    localStorage.setItem('dai.user', $('userName').value.trim());
    localStorage.setItem('dai.keep', $('sendPhoto').checked ? '1' : '0');
    show('viewShoot');
  });
  $('btnRecords').addEventListener('click', function () { renderRecs(); show('viewRecords'); });
  $('btnExport').addEventListener('click', exportCsv);

  $('btnSettings').addEventListener('click', function () {
    var c = cfg();
    $('serverUrl').value = c.url;
    $('serverToken').value = c.token;
    $('userName').value = c.user;
    $('sendPhoto').checked = c.keep;
    $('testResult').textContent = '';
    show('viewSettings');
  });

  $('btnTest').addEventListener('click', function () {
    localStorage.setItem('dai.server', $('serverUrl').value.trim().replace(/\/+$/, ''));
    localStorage.setItem('dai.token', $('serverToken').value.trim());
    localStorage.setItem('dai.user', $('userName').value.trim());
    $('testResult').textContent = '확인 중…';
    ask({ action: 'list', limit: 1 }).then(function () {
      $('testResult').textContent = '연결됐습니다.';
    }).catch(function (e) {
      $('testResult').textContent = '연결 실패: ' + e.message;
    });
  });

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(function () {});
  }
});
