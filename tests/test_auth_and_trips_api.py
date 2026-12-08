import os
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient
from langchain_core.messages import AIMessage
from langgraph.checkpoint.memory import InMemorySaver

import app as app_module
import backend
from database import AppDatabase, get_db


class _MockTravelLLM:
    def invoke(self, messages):
        sys_text = str(messages[0].content).lower() if messages else ""
        user_text = str(messages[-1].content).lower() if messages else ""

        if "structured travel information" in sys_text:
            return AIMessage(
                content=(
                    '{"operation": "new_trip", '
                    '"origin": {"raw_text": "Dhaka", "granularity": "city", "country": null, "city": "Dhaka", "airport_iata": null}, '
                    '"destination": {"raw_text": "Tokyo", "granularity": "city", "country": null, "city": "Tokyo", "airport_iata": null}, '
                    '"dates": {"departure_date": null, "return_date": null, "duration_days": 5}, '
                    '"travellers": null, '
                    '"budget_amount": 1500, "budget_currency": "USD", '
                    '"budget_currency_raw": null, "budget_currency_ambiguous": false, '
                    '"preferences": [], "remove_fields": [], "reset_scope": null, "clarifications": []}'
                )
            )
        if "input guardrail" in sys_text or "guardrail" in user_text:
            return AIMessage(content='{"allowed": true, "reason": ""}')
        if "supervisor" in sys_text or "specialist agents" in user_text:
            return AIMessage(
                content=(
                    '{"selected_agents": ["itinerary_agent"], '
                    '"trip_constraints": {"destination": "Tokyo", "origin": "Dhaka", "duration": "5 days", "budget": "USD 1500"}, '
                    '"reasoning": "Direct itinerary generation."}'
                )
            )
        if "itinerary" in user_text:
            return AIMessage(
                content=(
                    "### Day 1: Arrival in Tokyo\n"
                    "- **Morning:** Arrive in Tokyo.\n"
                    "- **Afternoon:** Explore Shinjuku.\n"
                    "- **Evening:** Dinner in Omoide Yokocho."
                )
            )
        return AIMessage(content="Final travel plan.")

    def bind(self, **_kwargs):
        return self


async def _fake_aviation(*_args, **_kwargs):
    return [{"airport_name": "Narita International Airport", "iata_code": "NRT"}]


async def _fake_tavily(*_args, **_kwargs):
    return {"results": [{"title": "Shinjuku Hotel", "content": "Central Tokyo stay."}]}


async def _fake_weather(*_args, **_kwargs):
    return {"city": "Tokyo", "temperature_c": 20}


async def _fake_forecast(*_args, **_kwargs):
    return {"forecast": []}


class AuthAndTripsApiTests(unittest.TestCase):
    def setUp(self):
        os.environ["JWT_SECRET_KEY"] = "test-secret-key-for-unit-tests-only-32bytes"
        self.test_db = AppDatabase("sqlite:///:memory:")
        self.test_db.init_schema()
        app_module.app.dependency_overrides[get_db] = lambda: self.test_db

        self.mock_llm = _MockTravelLLM()
        self.p_llm = patch.object(backend, "llm", self.mock_llm)
        self.p_get_llm = patch.object(backend, "get_llm", lambda: self.mock_llm)
        self.p_aviation = patch("backend.aviation_mcp_call", side_effect=_fake_aviation)
        self.p_tavily = patch("backend.tavily_mcp_search", side_effect=_fake_tavily)
        self.p_weather = patch("backend.weather_mcp_search", side_effect=_fake_weather)
        self.p_forecast = patch("backend.forecast_mcp_search", side_effect=_fake_forecast)

        self.p_llm.start()
        self.p_get_llm.start()
        self.p_aviation.start()
        self.p_tavily.start()
        self.p_weather.start()
        self.p_forecast.start()

        self.memory_saver = InMemorySaver()
        backend._travel_graph = backend.graph.compile(checkpointer=self.memory_saver)
        self.client = TestClient(app_module.app)

    def tearDown(self):
        self.client.close()
        app_module.app.dependency_overrides.clear()
        backend._travel_graph = None
        self.p_llm.stop()
        self.p_get_llm.stop()
        self.p_aviation.stop()
        self.p_tavily.stop()
        self.p_weather.stop()
        self.p_forecast.stop()
        self.test_db.close()

    def _register(self, email: str, name: str = "Test User", password: str = "strongpass123"):
        return self.client.post(
            "/api/auth/register",
            json={"email": email, "name": name, "password": password},
        )

    def test_register_login_me_and_logout(self):
        res = self._register("alice@example.com", "Alice")
        self.assertEqual(res.status_code, 201)
        data = res.json()
        self.assertIn("access_token", data)
        self.assertEqual(data["user"]["email"], "alice@example.com")
        self.assertNotIn("password_hash", data["user"])

        dup = self._register("ALICE@example.com", "Alice 2")
        self.assertEqual(dup.status_code, 409)

        bad_login = self.client.post(
            "/api/auth/login",
            json={"email": "alice@example.com", "password": "wrongpassword"},
        )
        self.assertEqual(bad_login.status_code, 401)

        # Authenticate via Bearer token after clearing cookies
        self.client.cookies.clear()
        me_unauth = self.client.get("/api/auth/me")
        self.assertEqual(me_unauth.status_code, 401)

        login_res = self.client.post(
            "/api/auth/login",
            json={"email": "alice@example.com", "password": "strongpass123"},
        )
        self.assertEqual(login_res.status_code, 200)
        token = login_res.json()["access_token"]

        self.client.cookies.clear()
        me_bearer = self.client.get(
            "/api/auth/me",
            headers={"Authorization": f"Bearer {token}"},
        )
        self.assertEqual(me_bearer.status_code, 200)
        self.assertEqual(me_bearer.json()["user"]["email"], "alice@example.com")

        logout_res = self.client.post("/api/auth/logout")
        self.assertEqual(logout_res.status_code, 200)

    def test_trips_crud_and_cross_user_isolation(self):
        alice_res = self._register("alice@example.com", "Alice")
        alice_headers = {"Authorization": f"Bearer {alice_res.json()['access_token']}"}
        self.client.cookies.clear()

        bob_res = self._register("bob@example.com", "Bob")
        bob_headers = {"Authorization": f"Bearer {bob_res.json()['access_token']}"}
        self.client.cookies.clear()

        # Unauthenticated trips access rejected
        self.assertEqual(self.client.get("/api/trips").status_code, 401)

        # Alice creates a trip
        create_res = self.client.post("/api/trips", json={"title": "Japan Adventure"}, headers=alice_headers)
        self.assertEqual(create_res.status_code, 201)
        trip_id = create_res.json()["trip"]["id"]

        # Bob cannot see, read, rename, delete, or run AI on Alice's trip
        self.assertEqual(self.client.get("/api/trips", headers=bob_headers).json()["trips"], [])
        self.assertEqual(self.client.get(f"/api/trips/{trip_id}", headers=bob_headers).status_code, 404)
        self.assertEqual(
            self.client.patch(f"/api/trips/{trip_id}", json={"title": "Stolen"}, headers=bob_headers).status_code,
            404,
        )
        self.assertEqual(self.client.delete(f"/api/trips/{trip_id}", headers=bob_headers).status_code, 404)
        self.assertEqual(
            self.client.post(f"/api/trips/{trip_id}/travel", json={"message": "Hi"}, headers=bob_headers).status_code,
            404,
        )

        # Alice renames & deletes
        rename_res = self.client.patch(
            f"/api/trips/{trip_id}",
            json={"title": "Tokyo Spring"},
            headers=alice_headers,
        )
        self.assertEqual(rename_res.status_code, 200)
        self.assertEqual(rename_res.json()["trip"]["title"], "Tokyo Spring")

        del_res = self.client.delete(f"/api/trips/{trip_id}", headers=alice_headers)
        self.assertEqual(del_res.status_code, 200)
        self.assertEqual(self.client.get(f"/api/trips/{trip_id}", headers=alice_headers).status_code, 404)

    def test_trip_ai_hitl_lifecycle_and_checkpoint_hydration(self):
        user_res = self._register("traveler@example.com", "Traveler")
        headers = {"Authorization": f"Bearer {user_res.json()['access_token']}"}
        self.client.cookies.clear()

        trip = self.client.post("/api/trips", json={"title": "Untitled Trip"}, headers=headers).json()["trip"]
        trip_id = trip["id"]

        # Step 1: Run AI planner -> hits HITL interrupt
        travel_res = self.client.post(
            f"/api/trips/{trip_id}/travel",
            json={"message": "Plan a 5 days Tokyo trip from Dhaka under 1500 USD"},
            headers=headers,
        )
        self.assertEqual(travel_res.status_code, 200)
        body = travel_res.json()
        self.assertTrue(body["success"])
        self.assertTrue(body["requires_approval"])
        self.assertEqual(body["trip"]["status"], "awaiting_approval")
        self.assertEqual(body["trip"]["destination"], "Tokyo")
        self.assertEqual(body["trip"]["duration_days"], 5)
        self.assertEqual(body["trip"]["title"], "5-Day Tokyo Trip")

        # Step 2: Hydrate trip state after simulated reload
        get_res = self.client.get(f"/api/trips/{trip_id}", headers=headers)
        self.assertEqual(get_res.status_code, 200)
        hydrated = get_res.json()
        self.assertTrue(hydrated["state"]["requires_approval"])
        self.assertIn("Day 1: Arrival in Tokyo", hydrated["state"]["itinerary"])
        self.assertGreaterEqual(len(hydrated["messages"]), 1)

        # Step 3: Approve -> resumes LangGraph interrupt & finalizes trip
        approve_res = self.client.post(
            f"/api/trips/{trip_id}/approve",
            json={"approved": True, "feedback": ""},
            headers=headers,
        )
        self.assertEqual(approve_res.status_code, 200)
        approved_body = approve_res.json()
        self.assertTrue(approved_body["success"])
        self.assertFalse(approved_body["requires_approval"])
        self.assertEqual(approved_body["trip"]["status"], "finalized")
        self.assertIn("Comprehensive Travel Plan: Tokyo", approved_body["answer"])

    def test_legacy_routes_remain_functional(self):
        health = self.client.get("/health")
        self.assertEqual(health.status_code, 200)
        self.assertEqual(health.json()["status"], "ok")

        home = self.client.get("/")
        self.assertEqual(home.status_code, 200)
        self.assertIn("TripMate AI", home.text)

        legacy_travel = self.client.post(
            "/api/travel",
            json={"message": "Plan a 5 days Tokyo trip from Dhaka under 1500 USD"},
        )
        self.assertEqual(legacy_travel.status_code, 200)
        self.assertTrue(legacy_travel.json()["success"])
        self.assertTrue(legacy_travel.json()["requires_approval"])


if __name__ == "__main__":
    unittest.main()
