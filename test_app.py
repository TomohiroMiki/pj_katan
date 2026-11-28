import base64
import io
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

import httpx
from fastapi.testclient import TestClient
from PIL import Image

from app import app
from game import Game, Recognition, calculate, topology


def sample():
    layout = topology(19)
    a1 = layout["tiles"]["A1"]["vertices"]
    port = next(e for e in layout["coast"] if a1[0] in layout["edges"][e])
    return {
        "board": {
            "size": 19, "robber": "C3",
            "tiles": [{"id": id_, "resource": "desert" if id_ == "C3" else "wood",
                       "number": None if id_ == "C3" else 6} for id_ in layout["tiles"]],
            "buildings": [{"vertex": a1[0], "owner": "red", "kind": "city"},
                          {"vertex": a1[3], "owner": "blue", "kind": "settlement"}],
            "roads": [], "ports": [{"edge": port, "resource": "wood"}],
        },
        "players": [{"color": color, "points": 0, "hand_count": count}
                    for color, count in (("red", 4), ("blue", 1), ("white", 0))],
        "confirmed": True, "me": "red", "turn": "red", "resources": {"wood": 4},
        "development": {}, "playable_knight": False, "deck_remaining": 10,
        "bank": {"wood": 19, "brick": 10}, "discard": {},
    }


def scenario(data, roll):
    return calculate(Game.model_validate(data))["scenarios"][roll - 2]


def photo():
    image = io.BytesIO()
    Image.new("RGB", (8, 8), "white").save(image, "PNG")
    return {"size": 19, "image": base64.b64encode(image.getvalue()).decode()}


class GameTest(unittest.TestCase):
    def test_graph_and_dice(self):
        for size, vertices, edges in [(19, 54, 72), (30, 80, 109)]:
            graph = topology(size)
            self.assertEqual((len(graph["tiles"]), len(graph["vertices"]), len(graph["edges"])),
                             (size, vertices, edges))
        data = calculate(Game.model_validate(sample()))
        self.assertEqual([s["ways"] for s in data["scenarios"]], [1, 2, 3, 4, 5, 6, 5, 4, 3, 2, 1])
        self.assertAlmostEqual(sum(s["probability"] for s in data["scenarios"]), 1)
        self.assertAlmostEqual(data["expected"]["red"]["wood"], 10 / 36)
        self.assertEqual(data["scenarios"][4]["hand"]["wood"], 6)

    def test_robber_and_shortage(self):
        state = sample()
        state["board"]["robber"] = "A1"
        self.assertEqual(scenario(state, 6)["gains"]["red"]["wood"], 0)
        state["board"]["robber"] = "C3"
        state["bank"]["wood"] = 1
        self.assertEqual(scenario(state, 6)["gains"]["red"]["wood"], 0)
        state["board"]["buildings"].pop()
        self.assertEqual(scenario(state, 6)["gains"]["red"]["wood"], 1)

    def test_trades_and_robber_choices(self):
        state = sample()
        options = scenario(state, 2)["actions"]
        self.assertIn({"id": 1, "kind": "trade", "give": "wood", "receive": "brick", "rate": 2}, options)
        self.assertTrue(all(a.get("receive") != "ore" for a in options))
        options = scenario(state, 7)["actions"]
        self.assertTrue(all(a["kind"] == "robber" and a["target"] != "C3" for a in options))
        self.assertEqual(next(a for a in options if a["target"] == "A1")["victim"], "blue")
        state["turn"] = "blue"
        state["resources"]["wood"] = 9
        state["players"][0]["hand_count"] = 9
        self.assertEqual(scenario(state, 7)["discard_count"], 4)
        self.assertIsNone(scenario(state, 7)["hand"])
        self.assertEqual(scenario(state, 7)["actions"][0]["kind"], "discard")

    def test_construction(self):
        state = sample()
        state["resources"] = {"wood": 1, "brick": 1, "grain": 2, "wool": 1, "ore": 3}
        state["players"][0]["hand_count"] = 8
        state["board"]["buildings"][0]["kind"] = "settlement"
        layout = topology(19)
        a = state["board"]["buildings"][0]["vertex"]
        edge, ends = next((e, ends) for e, ends in layout["edges"].items() if a in ends)
        state["board"]["roads"] = [{"edge": edge, "owner": "red"}]
        moves = scenario(state, 2)["actions"]
        self.assertIn("city", {m["kind"] for m in moves})
        self.assertIn("development", {m["kind"] for m in moves})
        self.assertTrue(all(m.get("target") not in ends for m in moves if m["kind"] == "settlement"))
        self.assertTrue(all(m.get("target") != edge for m in moves if m["kind"] == "road"))
        state["board"]["buildings"][0]["owner"] = "blue"
        moves = scenario(state, 2)["actions"]
        self.assertTrue(all(a not in layout["edges"][m["target"]] for m in moves if m["kind"] == "road"))


class APITest(unittest.TestCase):
    def setUp(self):
        temporary = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(patch.dict(os.environ, {"APP_TOKEN": "test-token", "OPENAI_API_KEY": "test-only",
                                                "RATE_LIMIT_DB": str(Path(temporary) / "test.sqlite3"),
                                                "API_REQUESTS_PER_MINUTE": "20", "API_REQUESTS_PER_DAY": "50"}))
        self.client = self.enterContext(TestClient(app))
        self.headers = {"Authorization": "Bearer test-token"}

    def post(self, name, data):
        return self.client.post("/api/" + name, headers=self.headers, json=data)

    def test_auth_layout_and_page(self):
        self.assertEqual(self.client.get("/").status_code, 200)
        self.assertIn('id="summary"', self.client.get("/").text)
        self.assertEqual(self.client.get("/api/layout/19").status_code, 401)
        self.assertEqual(len(self.client.get("/api/layout/19", headers=self.headers).json()["tiles"]), 19)
        self.assertEqual(self.post("analyze", {**sample(), "confirmed": False}).status_code, 422)

    def test_classic_page(self):
        for path in ("/classic/", "/classic/index.html"):
            with self.subTest(path=path):
                response = self.client.get(path)
                self.assertEqual(response.status_code, 200)
                self.assertIn('id="summary"', response.text)
                self.assertNotIn('id="strategy"', response.text)
        self.assertIn('href="./classic/index.html"', self.client.get("/").text)

    def test_image_bounds_and_invalid_image(self):
        with patch("app.MAX_PIXELS", 63):
            self.assertEqual(self.post("recognize", photo()).status_code, 413)
        with patch.dict("app.POST_LIMITS", {"/api/recognize": 8}):
            self.assertEqual(self.post("recognize", photo()).status_code, 413)
        self.assertEqual(self.post("recognize", {"size": 19, "image": "eHg="}).status_code, 422)

    def test_recognition_response_and_upstream_failure(self):
        detected = Recognition.model_validate({"board": {**sample()["board"], "robber": None},
                                               "uncertainties": ["盗賊が見えません"]})
        with patch("app.openai_output", AsyncMock(return_value=detected)):
            response = self.post("recognize", photo())
        self.assertEqual(response.status_code, 200)
        self.assertIsNone(response.json()["board"]["robber"])
        with patch("app.httpx.AsyncClient.post", AsyncMock(side_effect=httpx.ConnectError("secret"))):
            response = self.post("recognize", photo())
        self.assertEqual(response.status_code, 502)
        self.assertNotIn("secret", response.text)
        refusal = httpx.Response(200, json={"status": "completed", "output": [
            {"type": "message", "content": [{"type": "refusal", "refusal": "refused"}]}]},
            request=httpx.Request("POST", "https://api.openai.com/v1/responses"))
        with patch("app.httpx.AsyncClient.post", AsyncMock(return_value=refusal)):
            self.assertEqual(self.post("recognize", photo()).status_code, 502)

    def test_strategy_response_and_illegal_model_choice(self):
        from app import Strategy

        advice = [{"roll": roll, "recommended": {"id": 0, "reason": "資源と盤面を確認。"},
                   "alternatives": []} for roll in range(2, 13)]
        with patch("app.openai_output", AsyncMock(return_value=Strategy(advice=advice))):
            response = self.post("analyze", sample())
        self.assertEqual(response.status_code, 200)
        self.assertEqual([s["roll"] for s in response.json()["scenarios"]], list(range(2, 13)))
        advice[0]["recommended"]["id"] = -1
        with patch("app.openai_output", AsyncMock(return_value=Strategy(advice=advice))):
            self.assertEqual(self.post("analyze", sample()).status_code, 502)

    def test_rate_limit(self):
        with patch.dict(os.environ, {"API_REQUESTS_PER_DAY": "1"}):
            self.assertEqual(self.post("analyze", {}).status_code, 422)
            denied = self.post("analyze", {})
        self.assertEqual(denied.status_code, 429)
        self.assertIn("Retry-After", denied.headers)


if __name__ == "__main__":
    unittest.main()
