from __future__ import annotations

import os
import re
import traceback
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Response, status
from fastapi.responses import JSONResponse
from langchain_core.messages import AIMessage, HumanMessage
from pydantic import BaseModel, Field, field_validator

import backend
from auth import (
    AUTH_COOKIE_NAME,
    create_access_token,
    get_current_user,
    hash_password,
    verify_password,
)
from database import AppDatabase, get_db

EMAIL_REGEX = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def _cookie_secure() -> bool:
    return os.getenv("COOKIE_SECURE", "").strip().lower() in {"1", "true", "yes"}


def _set_auth_cookie(response: Response, token: str) -> None:
    response.set_cookie(
        key=AUTH_COOKIE_NAME,
        value=token,
        httponly=True,
        samesite="lax",
        secure=_cookie_secure(),
        path="/",
        max_age=60 * 60 * 72,
    )


# =========================
# Request Schemas
# =========================
class RegisterRequest(BaseModel):
    email: str
    password: str = Field(min_length=8, max_length=128)
    name: str = Field(min_length=1, max_length=100)

    @field_validator("email")
    @classmethod
    def validate_email(cls, value: str) -> str:
        cleaned = value.strip().lower()
        if not EMAIL_REGEX.match(cleaned):
            raise ValueError("Please provide a valid email address.")
        return cleaned

    @field_validator("name")
    @classmethod
    def validate_name(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Name cannot be empty.")
        return cleaned


class LoginRequest(BaseModel):
    email: str
    password: str = Field(min_length=1, max_length=128)

    @field_validator("email")
    @classmethod
    def normalize_email(cls, value: str) -> str:
        return value.strip().lower()


class CreateTripRequest(BaseModel):
    title: str = Field(default="Untitled Trip", max_length=160)


class RenameTripRequest(BaseModel):
    title: str = Field(min_length=1, max_length=160)

    @field_validator("title")
    @classmethod
    def strip_title(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Trip title cannot be empty.")
        return cleaned


class TripMessageRequest(BaseModel):
    message: str


class TripApprovalRequest(BaseModel):
    approved: bool
    feedback: str = ""


# =========================
# Auth Router
# =========================
auth_router = APIRouter(prefix="/api/auth", tags=["auth"])


@auth_router.post("/register", status_code=status.HTTP_201_CREATED)
def register_user(
    payload: RegisterRequest,
    response: Response,
    db: AppDatabase = Depends(get_db),
):
    if db.get_user_by_email(payload.email):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="An account with this email already exists.",
        )

    pw_hash = hash_password(payload.password)
    user = db.create_user(email=payload.email, name=payload.name, password_hash=pw_hash)
    token = create_access_token(user_id=user["id"], email=user["email"])
    _set_auth_cookie(response, token)
    return {
        "access_token": token,
        "token_type": "bearer",
        "user": user,
    }


@auth_router.post("/login")
def login_user(
    payload: LoginRequest,
    response: Response,
    db: AppDatabase = Depends(get_db),
):
    user_row = db.get_user_by_email(payload.email)
    if not user_row or not verify_password(payload.password, user_row["password_hash"]):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password.",
        )

    safe_user = {
        "id": user_row["id"],
        "email": user_row["email"],
        "name": user_row["name"],
        "created_at": user_row["created_at"],
    }
    token = create_access_token(user_id=safe_user["id"], email=safe_user["email"])
    _set_auth_cookie(response, token)
    return {
        "access_token": token,
        "token_type": "bearer",
        "user": safe_user,
    }


@auth_router.post("/logout")
def logout_user(response: Response):
    response.delete_cookie(key=AUTH_COOKIE_NAME, path="/")
    return {"success": True}


@auth_router.get("/me")
def get_me(current_user: dict[str, Any] = Depends(get_current_user)):
    return {"user": current_user}


# =========================
# Trips & AI Hydration Router
# =========================
trips_router = APIRouter(prefix="/api/trips", tags=["trips"])


def _require_owned_trip(
    trip_id: str,
    user_id: str,
    db: AppDatabase,
) -> dict[str, Any]:
    trip = db.get_trip_for_user(trip_id=trip_id, user_id=user_id)
    if not trip:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Trip not found.",
        )
    return trip


def _extract_checkpoint_interrupts(snapshot: Any) -> list[Any]:
    interrupts = list(getattr(snapshot, "interrupts", ()) or ())
    if interrupts:
        return interrupts

    collected: list[Any] = []
    for task in getattr(snapshot, "tasks", ()) or ():
        task_interrupts = getattr(task, "interrupts", ()) or ()
        collected.extend(task_interrupts)
    return collected


def _serialize_messages(raw_messages: list[Any]) -> list[dict[str, str]]:
    serialized: list[dict[str, str]] = []
    for msg in raw_messages or []:
        if isinstance(msg, HumanMessage):
            role = "user"
        elif isinstance(msg, AIMessage):
            role = "assistant"
        else:
            continue
        content = str(getattr(msg, "content", "") or "").strip()
        if content:
            serialized.append({"role": role, "content": content})
    return serialized


def _hydrate_trip_checkpoint(thread_id: str) -> tuple[dict[str, Any] | None, list[dict[str, str]]]:
    """Load and serialize the latest LangGraph checkpoint for a trip thread."""
    graph_to_use = backend.get_graph()
    config = {"configurable": {"thread_id": thread_id}}
    try:
        snapshot = graph_to_use.get_state(config)
    except Exception:
        return None, []

    values = getattr(snapshot, "values", None)
    if not values:
        return None, []

    state_dict = dict(values)
    interrupts = _extract_checkpoint_interrupts(snapshot)
    if interrupts:
        state_dict["__interrupt__"] = interrupts

    hydrated = backend._serialize_result(state_dict, thread_id)
    messages = _serialize_messages(state_dict.get("messages", []))
    return hydrated, messages


@trips_router.get("")
def list_trips(
    current_user: dict[str, Any] = Depends(get_current_user),
    db: AppDatabase = Depends(get_db),
):
    return {"trips": db.list_trips_for_user(current_user["id"])}


@trips_router.post("", status_code=status.HTTP_201_CREATED)
def create_trip(
    payload: CreateTripRequest,
    current_user: dict[str, Any] = Depends(get_current_user),
    db: AppDatabase = Depends(get_db),
):
    trip = db.create_trip(user_id=current_user["id"], title=payload.title)
    return {"trip": trip}


@trips_router.get("/{trip_id}")
def get_trip(
    trip_id: str,
    current_user: dict[str, Any] = Depends(get_current_user),
    db: AppDatabase = Depends(get_db),
):
    trip = _require_owned_trip(trip_id, current_user["id"], db)
    hydrated_state, messages = _hydrate_trip_checkpoint(trip["thread_id"])
    return {
        "trip": trip,
        "state": hydrated_state,
        "messages": messages,
    }


@trips_router.patch("/{trip_id}")
def rename_trip(
    trip_id: str,
    payload: RenameTripRequest,
    current_user: dict[str, Any] = Depends(get_current_user),
    db: AppDatabase = Depends(get_db),
):
    updated = db.rename_trip(trip_id=trip_id, user_id=current_user["id"], title=payload.title)
    if not updated:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Trip not found.")
    return {"trip": updated}


@trips_router.delete("/{trip_id}")
def delete_trip(
    trip_id: str,
    current_user: dict[str, Any] = Depends(get_current_user),
    db: AppDatabase = Depends(get_db),
):
    deleted = db.delete_trip(trip_id=trip_id, user_id=current_user["id"])
    if not deleted:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Trip not found.")
    return {"success": True}


@trips_router.post("/{trip_id}/travel")
def run_trip_planner(
    trip_id: str,
    payload: TripMessageRequest,
    current_user: dict[str, Any] = Depends(get_current_user),
    db: AppDatabase = Depends(get_db),
):
    user_message = payload.message.strip()
    if not user_message:
        return JSONResponse(
            status_code=400,
            content={"success": False, "error": "Message cannot be empty."},
        )

    trip = _require_owned_trip(trip_id, current_user["id"], db)

    try:
        result = backend.run_travel_agent(
            user_input=user_message,
            thread_id=trip["thread_id"],
        )
        updated_trip = db.update_trip_from_ai_result(
            trip_id=trip_id,
            user_id=current_user["id"],
            ai_result=result,
        )
        return JSONResponse(
            content={
                "success": True,
                "trip": updated_trip,
                **result,
            }
        )
    except Exception as exc:
        print("TRIP TRAVEL ERROR:", exc)
        traceback.print_exc()
        return JSONResponse(
            status_code=500,
            content={"success": False, "error": str(exc)},
        )


@trips_router.post("/{trip_id}/approve")
def approve_trip_plan(
    trip_id: str,
    payload: TripApprovalRequest,
    current_user: dict[str, Any] = Depends(get_current_user),
    db: AppDatabase = Depends(get_db),
):
    if not payload.approved and not payload.feedback.strip():
        return JSONResponse(
            status_code=400,
            content={
                "success": False,
                "error": "Please provide revision feedback when rejecting the draft.",
            },
        )

    trip = _require_owned_trip(trip_id, current_user["id"], db)

    try:
        result = backend.resume_travel_agent(
            thread_id=trip["thread_id"],
            approved=payload.approved,
            feedback=payload.feedback,
        )
        updated_trip = db.update_trip_from_ai_result(
            trip_id=trip_id,
            user_id=current_user["id"],
            ai_result=result,
        )
        return JSONResponse(
            content={
                "success": True,
                "trip": updated_trip,
                **result,
            }
        )
    except Exception as exc:
        print("TRIP APPROVAL ERROR:", exc)
        traceback.print_exc()
        return JSONResponse(
            status_code=500,
            content={"success": False, "error": str(exc)},
        )
