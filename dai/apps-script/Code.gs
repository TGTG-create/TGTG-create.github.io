/**
 * DAI 변 상태 점수 서버 (sjfgl401@gmail.com 계정의 Apps Script)
 *
 * 앱이 보낸 변 사진을 구글 비전 AI(Gemini)로 판정해서 0~4점을 돌려주고,
 * 사진은 구글 드라이브의 점수별 폴더에, 기록은 구글 시트에 쌓는다.
 *
 * 설치 방법은 같은 폴더의 '설치안내.md' 참고.
 */

// ===== 꼭 바꿔야 하는 값 =====
const SECRET = 'change-me';   // 앱과 서버가 함께 쓰는 비밀번호 (앱 설정에 같은 값을 넣는다)
const SHEET_ID = '';          // 기록을 쌓을 스프레드시트 ID. 시트에 붙인 스크립트면 비워 둔다
// Gemini API 키는 코드에 적지 않고 스크립트 속성 GEMINI_KEY 에 넣는다 (설치안내.md 참고)
// ============================

const MODEL = 'gemini-3.6-flash';            // 기본 모델
const FALLBACKS = ['gemini-3.5-flash-lite', 'gemini-flash-latest', 'gemini-flash-lite-latest'];  // 혼잡하면 차례로
const DRIVE_ROOT = 'DAI score 사진';
const SHEET_NAME = '기록';
const HEADERS = ['기록ID', '날짜', '시각', '기록자', '마우스', '군', 'AI점수', '최종점수', 'Type', '판정근거', '사진'];

const SCORE_DIR = {
  0: '0_고형변_Type1-3',
  1: '1_매끄러운변_Type4',
  2: '2_무른덩어리_Type5',
  3: '3_풀어진변_Type6',
  4: '4_액체_Type7'
};
const TYPE_TO_SCORE = { 1: 0, 2: 0, 3: 0, 4: 1, 5: 2, 6: 3, 7: 4 };

// 연구실 평가기준 (DAI score 평가기준.png) 그대로
const PROMPT = [
  '너는 동물실험에서 마우스의 변 상태를 평가하는 전문가다.',
  '사진 속 마우스 변을 보고 브리스톨 대변 형태 척도의 Type을 정하고, 아래 표에 따라 0~4점을 매겨라.',
  '',
  'Type 1: 단단하고 분리된 알갱이 형태',
  'Type 2: 울퉁불퉁하고 단단한 형태',
  'Type 3: 표면에 균열이 있지만 형태 유지',
  'Type 4: 표면이 매끄럽고 부드러운 형태',
  'Type 5: 경계가 뚜렷한 무른 덩어리',
  'Type 6: 경계가 불분명하고 풀어진 형태',
  'Type 7: 고형물이 없는 완전한 액체 형태',
  '',
  '점수 변환: Type 1-3 -> 0점, Type 4 -> 1점, Type 5 -> 2점, Type 6 -> 3점, Type 7 -> 4점',
  '',
  '판단 기준: 알갱이가 서로 분리되어 있는지, 표면이 거친지 매끄러운지,',
  '덩어리의 경계가 뚜렷한지, 바닥에 퍼져 있는지, 고형물이 남아 있는지를 본다.',
  '변이 여러 개 보이면 가장 상태가 나쁜 것을 기준으로 한다.',
  '변이 보이지 않거나 판단할 수 없으면 type을 0, score를 -1로 한다.',
  '',
  'reason 은 한국어 한두 문장으로, 무엇을 보고 그렇게 판단했는지 쓴다.'
].join('\n');

// ---------- 진입점 ----------
function doGet(e) {
  const p = (e && e.parameter) || {};
  if ((p.key || '') !== SECRET) return out({ ok: false, error: '비밀번호가 맞지 않습니다' });
  if (p.action === 'list') return out({ ok: true, records: recentRecords(Number(p.limit) || 50) });
  return out({ ok: true, model: currentModel(), keyReady: !!geminiKey() });
}

function doPost(e) {
  let b;
  try { b = JSON.parse(e.postData.contents); } catch (err) { return out({ ok: false, error: '잘못된 요청' }); }
  if ((b.key || '') !== SECRET) return out({ ok: false, error: '비밀번호가 맞지 않습니다' });
  try {
    const action = b.action || 'judge';
    if (action === 'judge') return out(judge(b));
    if (action === 'save') return out(saveRecord(b));
    if (action === 'list') return out({ ok: true, records: recentRecords(Number(b.limit) || 50) });
    return out({ ok: false, error: '알 수 없는 요청: ' + action });
  } catch (err) {
    return out({ ok: false, error: String((err && err.message) || err) });
  }
}

function out(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// ---------- 판정 ----------
function judge(b) {
  const key = geminiKey();
  if (!key) return { ok: false, error: 'Gemini API 키가 없습니다. 스크립트 속성 GEMINI_KEY 를 넣어 주세요.' };
  let data = String(b.image || '');
  if (data.indexOf(',') >= 0) data = data.split(',')[1];
  if (!data) return { ok: false, error: '사진이 없습니다' };

  const answer = askGemini(key, data);
  const t = Number(answer.type || 0);
  let score = (TYPE_TO_SCORE[t] === undefined) ? -1 : TYPE_TO_SCORE[t];
  const result = { ok: true, type: t, score: score, reason: String(answer.reason || '') };

  if (b.keep !== false) {
    try {
      result.photoId = savePhoto(data, score, b.mouse, b.group);
    } catch (err) {
      result.saveError = String((err && err.message) || err);
    }
  }
  return result;
}

function askGemini(key, base64) {
  const body = {
    contents: [{
      role: 'user',
      parts: [
        { text: PROMPT },
        { inline_data: { mime_type: 'image/jpeg', data: base64 } }
      ]
    }],
    generationConfig: {
      temperature: 0,
      responseMimeType: 'application/json',
      responseSchema: {
        type: 'OBJECT',
        properties: {
          type: { type: 'INTEGER' },
          score: { type: 'INTEGER' },
          reason: { type: 'STRING' }
        },
        required: ['type', 'reason']
      }
    }
  };

  const tries = [currentModel()].concat(FALLBACKS.filter(function (m) { return m !== currentModel(); }));
  let res = null, last = '';
  for (let i = 0; i < tries.length; i++) {
    for (let attempt = 0; attempt < 2; attempt++) {     // 혼잡(503)·한도(429)면 한 번 더
      res = callModel(key, tries[i], body);
      const code = res.getResponseCode();
      if (code === 200) { i = tries.length; break; }
      last = code + ': ' + res.getContentText().slice(0, 200);
      if (code === 503 || code === 429) { Utilities.sleep(2000); continue; }
      break;                                            // 404 등은 다음 모델로
    }
    if (res && res.getResponseCode() === 200) break;
  }
  if (!res || res.getResponseCode() !== 200) {
    throw new Error('지금 구글 판정 서버가 혼잡합니다. 잠시 뒤 다시 시도해 주세요. (' + last + ')');
  }

  const json = JSON.parse(res.getContentText());
  const cand = (json.candidates || [])[0];
  const text = cand && cand.content && cand.content.parts && cand.content.parts[0] && cand.content.parts[0].text;
  if (!text) throw new Error('판정 결과가 비어 있습니다.');
  return JSON.parse(text);
}

function callModel(key, model, body) {
  const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent?key=' + encodeURIComponent(key);
  return UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify(body),
    muteHttpExceptions: true
  });
}

function findFlashModel(key) {
  const res = UrlFetchApp.fetch(
    'https://generativelanguage.googleapis.com/v1beta/models?key=' + encodeURIComponent(key) + '&pageSize=200',
    { muteHttpExceptions: true }
  );
  if (res.getResponseCode() !== 200) return '';
  const list = (JSON.parse(res.getContentText()).models || []).filter(function (m) {
    return (m.supportedGenerationMethods || []).indexOf('generateContent') >= 0;
  }).map(function (m) { return String(m.name).replace('models/', ''); });
  const flash = list.filter(function (n) { return n.indexOf('flash') >= 0 && n.indexOf('thinking') < 0; });
  return flash[0] || list[0] || '';
}

function currentModel() {
  return PropertiesService.getScriptProperties().getProperty('MODEL') || MODEL;
}

function geminiKey() {
  return PropertiesService.getScriptProperties().getProperty('GEMINI_KEY') || '';
}

// ---------- 드라이브 ----------
function folderByName(parent, name) {
  const it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}

function scoreFolder(score) {
  const root = folderByName(DriveApp.getRootFolder(), DRIVE_ROOT);
  return folderByName(root, SCORE_DIR[score] || '판정불가');
}

function savePhoto(base64, score, mouse, group) {
  const stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyMMdd_HHmmss');
  const safe = String(mouse || 'noid').replace(/[^0-9A-Za-z가-힣_-]/g, '').slice(0, 20) || 'noid';
  const grp = String(group || '').replace(/[^0-9A-Za-z가-힣_-]/g, '').slice(0, 20);
  const name = [stamp, grp, safe].filter(String).join('_') + '.jpg';
  const blob = Utilities.newBlob(Utilities.base64Decode(base64), 'image/jpeg', name);
  return scoreFolder(score).createFile(blob).getId();
}

function movePhoto(photoId, score) {
  const file = DriveApp.getFileById(photoId);
  const target = scoreFolder(score);
  const parents = file.getParents();
  while (parents.hasNext()) {
    const p = parents.next();
    if (p.getId() !== target.getId()) p.removeFile(file);
  }
  target.addFile(file);
  return file.getUrl();
}

// ---------- 시트 ----------
function sheet() {
  const ss = SHEET_ID ? SpreadsheetApp.openById(SHEET_ID) : SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(SHEET_NAME);
  if (!sh) {
    sh = ss.insertSheet(SHEET_NAME);
    sh.appendRow(HEADERS);
    sh.setFrozenRows(1);
  }
  return sh;
}

function saveRecord(b) {
  const score = Number(b.score);
  if (!(score >= 0 && score <= 4)) return { ok: false, error: '점수가 올바르지 않습니다' };

  let link = '';
  if (b.photoId) {
    try { link = movePhoto(b.photoId, score); } catch (err) { link = ''; }
  }

  const now = new Date();
  const tz = Session.getScriptTimeZone();
  const id = 'R' + now.getTime().toString(36);
  sheet().appendRow([
    id,
    Utilities.formatDate(now, tz, 'yyyy-MM-dd'),
    Utilities.formatDate(now, tz, 'HH:mm'),
    String(b.user || ''),
    String(b.mouse || ''),
    String(b.group || ''),
    (b.aiScore === undefined || b.aiScore === null || b.aiScore === '') ? '' : Number(b.aiScore),
    score,
    String(b.type || ''),
    String(b.reason || ''),
    link
  ]);
  return { ok: true, id: id, link: link };
}

function recentRecords(limit) {
  const sh = sheet();
  const last = sh.getLastRow();
  if (last < 2) return [];
  const n = Math.min(limit, last - 1);
  const values = sh.getRange(last - n + 1, 1, n, HEADERS.length).getValues();
  return values.map(function (row) {
    const o = {};
    HEADERS.forEach(function (h, i) { o[h] = row[i]; });
    return o;
  }).reverse();
}

// ---------- 설치 확인용 ----------
function 설치_확인() {
  const key = geminiKey();
  Logger.log('비밀번호(SECRET) 설정됨: ' + (SECRET !== 'change-me'));
  Logger.log('Gemini 키 설정됨: ' + !!key);
  if (key) Logger.log('쓸 수 있는 모델 예: ' + findFlashModel(key));
  sheet();
  Logger.log('시트 준비됨: ' + SHEET_NAME);
  Logger.log('드라이브 폴더: ' + DRIVE_ROOT);
}
