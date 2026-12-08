from __future__ import annotations

import json
import os
import re
import sqlite3
import threading
import uuid
from contextlib import contextmanager
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any, Iterator

import psycopg
from dotenv import load_dotenv
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

load_dotenv()

BASE_DIR = Path(__file__).resolve().parent
DEFAULT_SQLITE_PATH = BASE_DIR / ".tripmate_app.db"


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _normalize_postgres_url(database_url: str) -> str:
    if "sslmode=" not in database_url and "localhost" not in database_url and "127.0.0.1" not in database_url:
        separator = "&" if "?" in database_url else "?"
        return f"{database_url}{separator}sslmode=require"
    return database_url


class AppDatabase:
    """
    Application database repository for users and saved trips.

    Keeps application tables (`users`, `trips`) completely separate from
    LangGraph's internal PostgreSQL checkpointer tables.
    Supports PostgreSQL via `psycopg_pool.ConnectionPool` and falls back to
    SQLite when PostgreSQL is unavailable (or when configured with `sqlite://`).
    """

    def __init__(self, database_url: str | None = None) -> None:
        self._explicit_url = database_url
        self._lock = threading.Lock()
        self._initialized = False
        self._backend: str | None = None
        self._pool: ConnectionPool | None = None
        self._sqlite_conn: sqlite3.Connection | None = None
        self._sqlite_path: str | None = None

    def _resolve_target_url(self) -> str | None:
        if self._explicit_url is not None:
            return self._explicit_url.strip() or None
        env_url = os.getenv("APP_DATABASE_URL") or os.getenv("DATABASE_URL")
        return env_url.strip() if env_url else None

    def _ensure_backend(self) -> None:
        if self._backend is not None:
            return

        with self._lock:
            if self._backend is not None:
                return

            target_url = self._resolve_target_url()

            if target_url and target_url.startswith("sqlite://"):
                self._init_sqlite(target_url)
                return

            if target_url:
                pg_url = _normalize_postgres_url(target_url)
                try:
                    # Probe connectivity before building pool so fallback is fast.
                    with psycopg.connect(pg_url, connect_timeout=3) as conn:
                        conn.execute("SELECT 1")
                    self._pool = ConnectionPool(
                        conninfo=pg_url,
                        min_size=1,
                        max_size=5,
                        open=True,
                        kwargs={
                            "autocommit": True,
                            "row_factory": dict_row,
                            "connect_timeout": 5,
                        },
                    )
                    self._backend = "postgres"
                    return
                except Exception as exc:
                    print(
                        f"AppDatabase: PostgreSQL unavailable ({exc}). "
                        f"Using SQLite fallback at {DEFAULT_SQLITE_PATH}."
                    )

            self._init_sqlite(f"sqlite:///{DEFAULT_SQLITE_PATH}")

    def _init_sqlite(self, sqlite_url: str) -> None:
        path = sqlite_url[len("sqlite:///") :] if sqlite_url.startswith("sqlite:///") else ":memory:"
        if path != ":memory:":
            Path(path).parent.mkdir(parents=True, exist_ok=True)
        self._sqlite_path = path
        self._sqlite_conn = sqlite3.connect(path, check_same_thread=False)
        self._sqlite_conn.row_factory = sqlite3.Row
        self._sqlite_conn.execute("PRAGMA foreign_keys = ON")
        self._backend = "sqlite"

    @contextmanager
    def _connection(self) -> Iterator[tuple[str, Any]]:
        self._ensure_backend()
        if self._backend == "postgres":
            assert self._pool is not None
            with self._pool.connection() as conn:
                yield "postgres", conn
        else:
            assert self._sqlite_conn is not None
            with self._lock:
                yield "sqlite", self._sqlite_conn

    def _execute(
        self,
        sql: str,
        params: tuple[Any, ...] = (),
        *,
        fetchone: bool = False,
        fetchall: bool = False,
    ) -> Any:
        self.init_schema()
        return self._raw_execute(sql, params, fetchone=fetchone, fetchall=fetchall)

    def _raw_execute(
        self,
        sql: str,
        params: tuple[Any, ...] = (),
        *,
        fetchone: bool = False,
        fetchall: bool = False,
    ) -> Any:
        with self._connection() as (backend, conn):
            if backend == "postgres":
                cur = conn.execute(sql, params)
                if fetchone:
                    row = cur.fetchone()
                    return dict(row) if row else None
                if fetchall:
                    return [dict(r) for r in cur.fetchall()]
                return cur.rowcount

            sqlite_sql = sql.replace("%s", "?")
            cur = conn.execute(sqlite_sql, params)
            conn.commit()
            if fetchone:
                row = cur.fetchone()
                return dict(row) if row else None
            if fetchall:
                return [dict(r) for r in cur.fetchall()]
            return cur.rowcount

    def init_schema(self) -> None:
        if self._initialized:
            return

        self._ensure_backend()
        with self._lock:
            if self._initialized:
                return

            statements = [
                """
                CREATE TABLE IF NOT EXISTS users (
                    id TEXT PRIMARY KEY,
                    email TEXT UNIQUE NOT NULL,
                    name TEXT NOT NULL,
                    password_hash TEXT NOT NULL,
                    created_at TEXT NOT NULL
                )
                """,
                """
                CREATE TABLE IF NOT EXISTS trips (
                    id TEXT PRIMARY KEY,
                    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                    thread_id TEXT UNIQUE NOT NULL,
                    title TEXT NOT NULL,
                    destination TEXT NOT NULL DEFAULT '',
                    origin TEXT NOT NULL DEFAULT '',
                    duration_days INTEGER NULL,
                    budget_display TEXT NOT NULL DEFAULT '',
                    status TEXT NOT NULL DEFAULT 'draft',
                    last_answer TEXT NOT NULL DEFAULT '',
                    structured_trip_state TEXT NOT NULL DEFAULT '{}',
                    trip_constraints TEXT NOT NULL DEFAULT '{}',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                )
                """,
                "CREATE INDEX IF NOT EXISTS idx_trips_user_updated ON trips(user_id, updated_at DESC)",
            ]

            if self._backend == "postgres":
                assert self._pool is not None
                with self._pool.connection() as conn:
                    for stmt in statements:
                        conn.execute(stmt)
            else:
                assert self._sqlite_conn is not None
                for stmt in statements:
                    self._sqlite_conn.execute(stmt)
                self._sqlite_conn.commit()

            self._initialized = True

    def close(self) -> None:
        with self._lock:
            if self._pool is not None:
                self._pool.close()
                self._pool = None
            if self._sqlite_conn is not None:
                self._sqlite_conn.close()
                self._sqlite_conn = None
            self._backend = None
            self._initialized = False

    # -------------------------
    # Users
    # -------------------------
    def create_user(self, email: str, name: str, password_hash: str) -> dict[str, Any]:
        normalized_email = email.strip().lower()
        user_id = str(uuid.uuid4())
        created_at = _utc_now_iso()
        self._execute(
            """
            INSERT INTO users (id, email, name, password_hash, created_at)
            VALUES (%s, %s, %s, %s, %s)
            """,
            (user_id, normalized_email, name.strip(), password_hash, created_at),
        )
        return {
            "id": user_id,
            "email": normalized_email,
            "name": name.strip(),
            "created_at": created_at,
        }

    def get_user_by_email(self, email: str) -> dict[str, Any] | None:
        return self._execute(
            "SELECT id, email, name, password_hash, created_at FROM users WHERE email = %s",
            (email.strip().lower(),),
            fetchone=True,
        )

    def get_user_by_id(self, user_id: str) -> dict[str, Any] | None:
        return self._execute(
            "SELECT id, email, name, created_at FROM users WHERE id = %s",
            (user_id,),
            fetchone=True,
        )

    # -------------------------
    # Trips
    # -------------------------
    @staticmethod
    def _deserialize_trip(row: dict[str, Any] | None) -> dict[str, Any] | None:
        if row is None:
            return None
        trip = dict(row)
        for json_col in ("structured_trip_state", "trip_constraints"):
            raw = trip.get(json_col)
            if isinstance(raw, str):
                try:
                    trip[json_col] = json.loads(raw) if raw else {}
                except json.JSONDecodeError:
                    trip[json_col] = {}
            elif raw is None:
                trip[json_col] = {}
        return trip

    def create_trip(
        self,
        user_id: str,
        title: str = "Untitled Trip",
        thread_id: str | None = None,
    ) -> dict[str, Any]:
        trip_id = str(uuid.uuid4())
        assigned_thread_id = thread_id or f"trip_{uuid.uuid4().hex}"
        now = _utc_now_iso()
        clean_title = (title or "").strip() or "Untitled Trip"

        self._execute(
            """
            INSERT INTO trips (
                id, user_id, thread_id, title, destination, origin,
                duration_days, budget_display, status, last_answer,
                structured_trip_state, trip_constraints, created_at, updated_at
            )
            VALUES (%s, %s, %s, %s, '', '', NULL, '', 'draft', '', '{}', '{}', %s, %s)
            """,
            (trip_id, user_id, assigned_thread_id, clean_title, now, now),
        )
        trip = self.get_trip_for_user(trip_id, user_id)
        assert trip is not None
        return trip

    def list_trips_for_user(self, user_id: str) -> list[dict[str, Any]]:
        rows = self._execute(
            """
            SELECT id, user_id, thread_id, title, destination, origin,
                   duration_days, budget_display, status, last_answer,
                   structured_trip_state, trip_constraints, created_at, updated_at
            FROM trips
            WHERE user_id = %s
            ORDER BY updated_at DESC
            """,
            (user_id,),
            fetchall=True,
        )
        return [t for row in rows if (t := self._deserialize_trip(row)) is not None]

    def get_trip_for_user(self, trip_id: str, user_id: str) -> dict[str, Any] | None:
        row = self._execute(
            """
            SELECT id, user_id, thread_id, title, destination, origin,
                   duration_days, budget_display, status, last_answer,
                   structured_trip_state, trip_constraints, created_at, updated_at
            FROM trips
            WHERE id = %s AND user_id = %s
            """,
            (trip_id, user_id),
            fetchone=True,
        )
        return self._deserialize_trip(row)

    def rename_trip(self, trip_id: str, user_id: str, title: str) -> dict[str, Any] | None:
        clean_title = title.strip()
        if not clean_title:
            raise ValueError("Trip title cannot be empty.")
        now = _utc_now_iso()
        rowcount = self._execute(
            """
            UPDATE trips
            SET title = %s, updated_at = %s
            WHERE id = %s AND user_id = %s
            """,
            (clean_title, now, trip_id, user_id),
        )
        if not rowcount:
            return None
        return self.get_trip_for_user(trip_id, user_id)

    def delete_trip(self, trip_id: str, user_id: str) -> bool:
        rowcount = self._execute(
            "DELETE FROM trips WHERE id = %s AND user_id = %s",
            (trip_id, user_id),
        )
        return bool(rowcount)

    def update_trip_from_ai_result(
        self,
        trip_id: str,
        user_id: str,
        ai_result: dict[str, Any],
    ) -> dict[str, Any] | None:
        existing = self.get_trip_for_user(trip_id, user_id)
        if not existing:
            return None

        constraints = ai_result.get("trip_constraints") or {}
        structured = ai_result.get("structured_trip_state") or {}
        if not isinstance(constraints, dict):
            constraints = {}
        if not isinstance(structured, dict):
            structured = {}

        destination = str(constraints.get("destination") or "").strip()
        if not destination and isinstance(structured.get("destination"), dict):
            d = structured["destination"]
            destination = str(d.get("city") or d.get("country") or d.get("raw_text") or "").strip()

        origin = str(constraints.get("origin") or "").strip()
        if not origin and isinstance(structured.get("origin"), dict):
            o = structured["origin"]
            origin = str(o.get("city") or o.get("country") or o.get("raw_text") or "").strip()

        duration_days: int | None = existing.get("duration_days")
        dates = structured.get("dates") if isinstance(structured.get("dates"), dict) else {}
        if isinstance(dates.get("duration_days"), int) and dates["duration_days"] > 0:
            duration_days = dates["duration_days"]
        elif dates.get("departure_date") and dates.get("return_date"):
            try:
                dep_d = date.fromisoformat(str(dates["departure_date"]))
                ret_d = date.fromisoformat(str(dates["return_date"]))
                if ret_d >= dep_d:
                    duration_days = (ret_d - dep_d).days + 1
            except ValueError:
                pass
        elif isinstance(constraints.get("duration"), str):
            match = re.search(r"\b(\d{1,2})\s*[-]?\s*days?\b", constraints["duration"], re.IGNORECASE)
            if match:
                val = int(match.group(1))
                if 1 <= val <= 60:
                    duration_days = val

        budget_display = str(constraints.get("budget") or existing.get("budget_display") or "").strip()

        requires_approval = bool(ai_result.get("requires_approval"))
        guardrail_allowed = ai_result.get("guardrail_allowed", True)
        answer = str(ai_result.get("answer") or "")

        if requires_approval:
            status = "awaiting_approval"
        elif guardrail_allowed is False:
            status = "blocked"
        elif answer.strip():
            status = "finalized"
        else:
            status = "draft"

        title = existing["title"]
        if title in {"Untitled Trip", "New Trip"} and destination:
            title = f"{duration_days}-Day {destination} Trip" if duration_days else f"{destination} Trip"

        now = _utc_now_iso()
        self._execute(
            """
            UPDATE trips
            SET title = %s,
                destination = %s,
                origin = %s,
                duration_days = %s,
                budget_display = %s,
                status = %s,
                last_answer = %s,
                structured_trip_state = %s,
                trip_constraints = %s,
                updated_at = %s
            WHERE id = %s AND user_id = %s
            """,
            (
                title,
                destination or existing.get("destination", ""),
                origin or existing.get("origin", ""),
                duration_days,
                budget_display,
                status,
                answer,
                json.dumps(structured),
                json.dumps(constraints),
                now,
                trip_id,
                user_id,
            ),
        )
        return self.get_trip_for_user(trip_id, user_id)


app_db = AppDatabase()


def get_db() -> AppDatabase:
    """FastAPI dependency returning the active application database."""
    return app_db
