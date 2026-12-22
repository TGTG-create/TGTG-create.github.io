"""DAI 변 상태 판정 서버 (연구실 PC TG_401 전용)

휴대폰 앱이 보낸 변 사진을 받아 로컬 비전 모델(Ollama)로 판정하고
브리스톨 Type과 0~4점을 돌려준다. 사진은 이 PC 밖으로 나가지 않는다.

실행:  python dai_server.py
설정:  같은 폴더의 config.json (없으면 아래 기본값)
"""

import base64
import json
import os
import re
import sys
import urllib.parse
import urllib.request
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))

DEFAULTS = {
    "port": 8711,
    "ollama": "http://127.0.0.1:11434",
    "model": "qwen3-vl:32b",
    "save_dir": r"D:\DAI_photos",
    "token": "",
    "max_bytes": 12 * 1024 * 1024,
}


def load_config():
    cfg = dict(DEFAULTS)
    path = os.path.join(HERE, "config.json")
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            cfg.update(json.load(f))
    return cfg


CFG = load_config()

# 연구실 평가기준 (DAI score 평가기준.png) 그대로
PROMPT = """너는 동물실험에서 마우스의 변 상태를 평가하는 전문가다.
사진 속 마우스 변을 보고 브리스톨 대변 형태 척도의 Type을 정하고, 아래 표에 따라 0~4점을 매겨라.

Type 1: 단단하고 분리된 알갱이 형태
Type 2: 울퉁불퉁하고 단단한 형태
Type 3: 표면에 균열이 있지만 형태 유지
Type 4: 표면이 매끄럽고 부드러운 형태
Type 5: 경계가 뚜렷한 무른 덩어리
Type 6: 경계가 불분명하고 풀어진 형태
Type 7: 고형물이 없는 완전한 액체 형태

점수 변환:
Type 1-3 -> 0점 (고형 변, 형태 유지)
Type 4   -> 1점 (매끄러운 변, 형태 유지)
Type 5   -> 2점 (경계가 뚜렷한 무른 덩어리)
Type 6   -> 3점 (형태 없이 풀어진 변)
Type 7   -> 4점 (고형물 없는 완전 액체 상태)

판단 기준: 알갱이가 서로 분리되어 있는지, 표면이 거친지 매끄러운지,
덩어리의 경계가 뚜렷한지, 바닥에 퍼져 있는지, 고형물이 남아 있는지를 본다.
변이 여러 개 보이면 가장 상태가 나쁜 것을 기준으로 한다.
변이 보이지 않거나 판단할 수 없으면 type을 0, score를 -1로 한다.

반드시 아래 JSON 형식만 출력하고 다른 말은 쓰지 마라.
{"type": <1~7 정수>, "score": <0~4 정수>, "reason": "<한국어 한두 문장>"}"""

TYPE_TO_SCORE = {1: 0, 2: 0, 3: 0, 4: 1, 5: 2, 6: 3, 7: 4}
SCORE_DIR = {
    0: "0_고형변_Type1-3",
    1: "1_매끄러운변_Type4",
    2: "2_무른덩어리_Type5",
    3: "3_풀어진변_Type6",
    4: "4_액체_Type7",
}


def ask_model(image_b64):
    """Ollama 비전 모델에 사진을 보내고 판정 결과를 받는다."""
    payload = {
        "model": CFG["model"],
        "stream": False,
        "format": "json",
        "options": {"temperature": 0},
        "messages": [{"role": "user", "content": PROMPT, "images": [image_b64]}],
    }
    req = urllib.request.Request(
        CFG["ollama"].rstrip("/") + "/api/chat",
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=180) as r:
        body = json.loads(r.read().decode("utf-8"))
    text = (body.get("message") or {}).get("content", "")
    return parse_answer(text)


def parse_answer(text):
    """모델 답에서 JSON을 꺼낸다. 형식이 깨져도 숫자를 찾아 복구한다."""
    data = None
    try:
        data = json.loads(text)
    except Exception:
        m = re.search(r"\{.*\}", text, re.S)
        if m:
            try:
                data = json.loads(m.group(0))
            except Exception:
                data = None
    if not isinstance(data, dict):
        raise ValueError("모델이 형식에 맞지 않게 답했습니다: " + text[:200])

    t = int(data.get("type") or 0)
    raw_score = data.get("score")
    score = int(raw_score) if raw_score is not None else -1
    if t in TYPE_TO_SCORE:
        score = TYPE_TO_SCORE[t]  # 표가 기준, 모델 점수는 참고만
    reason = str(data.get("reason") or "").strip()
    return {"type": t, "score": score, "reason": reason}


def save_photo(raw, score, mouse, group):
    """판정한 사진을 점수별 폴더에 모아둔다 (나중에 전용 모델 학습용)."""
    folder = os.path.join(CFG["save_dir"], SCORE_DIR.get(score, "판정불가"))
    os.makedirs(folder, exist_ok=True)
    safe = re.sub(r"[^0-9A-Za-z가-힣_-]", "", (mouse or "noid"))[:20] or "noid"
    grp = re.sub(r"[^0-9A-Za-z가-힣_-]", "", (group or ""))[:20]
    stamp = datetime.now().strftime("%y%m%d_%H%M%S")
    name = "_".join(x for x in (stamp, grp, safe) if x) + ".jpg"
    with open(os.path.join(folder, name), "wb") as f:
        f.write(raw)
    return name


def token_ok(handler):
    """접속 암호 확인. config의 token이 비어 있으면 누구나 쓸 수 있다."""
    want = str(CFG.get("token") or "")
    if not want:
        return True
    given = handler.headers.get("X-DAI-Token") or ""
    if not given and "?" in handler.path:
        q = handler.path.split("?", 1)[1]
        for part in q.split("&"):
            if part.startswith("s="):
                given = urllib.parse.unquote(part[2:])
    return given == want


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        sys.stdout.write("%s %s\n" % (datetime.now().strftime("%H:%M:%S"), fmt % args))

    def _send(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "POST, GET, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-DAI-Token")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        if not token_ok(self):
            self._send(401, {"error": "접속 암호가 맞지 않습니다."})
            return
        if self.path.split("?")[0].rstrip("/") in ("/health", ""):
            self._send(200, {"ok": True, "model": CFG["model"]})
        else:
            self._send(404, {"error": "없는 주소"})

    def do_POST(self):
        if self.path.split("?")[0].rstrip("/") != "/judge":
            self._send(404, {"error": "없는 주소"})
            return
        if not token_ok(self):
            self._send(401, {"error": "접속 암호가 맞지 않습니다."})
            return
        try:
            length = int(self.headers.get("Content-Length") or 0)
            if length <= 0 or length > CFG["max_bytes"]:
                self._send(413, {"error": "사진이 너무 큽니다."})
                return
            req = json.loads(self.rfile.read(length).decode("utf-8"))
            image = req.get("image") or ""
            if "," in image:
                image = image.split(",", 1)[1]
            raw = base64.b64decode(image)

            result = ask_model(base64.b64encode(raw).decode("ascii"))

            if req.get("keep") and result["score"] in SCORE_DIR:
                try:
                    result["saved"] = save_photo(
                        raw, result["score"], req.get("mouse"), req.get("group")
                    )
                except Exception as e:  # 저장 실패해도 판정은 돌려준다
                    result["saved"] = None
                    result["save_error"] = str(e)

            self._send(200, result)
        except Exception as e:
            self._send(500, {"error": str(e)})


def main():
    host = str(CFG.get("host") or "127.0.0.1")
    srv = ThreadingHTTPServer((host, int(CFG["port"])), Handler)
    print("DAI 판정 서버 시작: http://%s:%s" % (host, CFG["port"]))
    print("모델: %s  /  Ollama: %s" % (CFG["model"], CFG["ollama"]))
    print("사진 저장 폴더: %s" % CFG["save_dir"])
    print("접속 암호: %s" % ("설정됨" if CFG.get("token") else "없음"))
    srv.serve_forever()


if __name__ == "__main__":
    main()
