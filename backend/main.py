import logging
import re
import secrets
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Optional

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Query, Request, UploadFile, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from slowapi import Limiter
from slowapi.errors import RateLimitExceeded
from slowapi.util import get_remote_address

from models import (
    BASE_DIR,
    OTP_TTL_SECONDS,
    UPLOADS_DIR,
    User,
    assign_ticket,
    authenticate_user,
    create_session,
    create_ticket,
    create_user,
    delete_session,
    delete_user,
    generate_and_store_otp,
    get_ticket,
    get_user_by_email,
    get_user_by_id,
    get_user_by_token,
    init_db,
    list_assistants,
    list_tickets,
    list_users,
    upsert_verification_proof,
    utc_now_iso,
    verify_ticket_otp,
)

FRONTEND_DIR = BASE_DIR.parent / "frontend"
FRONTEND_ASSETS_DIR = FRONTEND_DIR / "assets"
MAX_PHOTO_BYTES = 10 * 1024 * 1024
ALLOWED_IMAGE_TYPES = {
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/heic": ".heic",
    "image/heif": ".heif",
}
ALLOWED_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp", ".heic", ".heif"}

logger = logging.getLogger("kisanline")
logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    logger.info("KisanLine 12345 database initialized.")
    yield


limiter = Limiter(key_func=get_remote_address)

app = FastAPI(
    title="KisanLine 12345 API",
    description="Agricultural Support & Field Dispatch API for Nepal",
    version="1.0.0",
    lifespan=lifespan,
)
app.state.limiter = limiter


@app.exception_handler(RateLimitExceeded)
async def rate_limit_exceeded_handler(_request: Request, _exc: RateLimitExceeded):
    return JSONResponse(
        status_code=status.HTTP_429_TOO_MANY_REQUESTS,
        content={
            "detail": "Too many login attempts. Please wait a minute and try again."
        },
        headers={"Retry-After": "60"},
    )

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
app.mount("/uploads", StaticFiles(directory=str(UPLOADS_DIR)), name="uploads")
FRONTEND_ASSETS_DIR.mkdir(parents=True, exist_ok=True)
app.mount("/assets", StaticFiles(directory=str(FRONTEND_ASSETS_DIR)), name="assets")


# ---------- Pydantic Schemas ----------


EMAIL_REGEX = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


class LoginRequest(BaseModel):
    email: str = Field(..., min_length=3, max_length=160)
    password: str = Field(..., min_length=1, max_length=128)


class UserCreateRequest(BaseModel):
    name: str = Field(..., min_length=2, max_length=120)
    email: str = Field(..., min_length=5, max_length=160)
    password: str = Field(..., min_length=4, max_length=128)
    role: str = Field(..., pattern=r"^(operator|assistant)$")
    region: Optional[str] = Field(default="Nepal", max_length=120)


class TicketCreateRequest(BaseModel):
    farmer_name: str = Field(..., min_length=2, max_length=120)
    phone_number: str = Field(..., min_length=7, max_length=20)
    location: str = Field(..., min_length=3, max_length=180)
    problem_description: str = Field(..., min_length=5, max_length=1000)


class TicketAssignRequest(BaseModel):
    guidance_note: str = Field(..., min_length=3, max_length=1000)
    assigned_assistant_id: int = Field(..., ge=1)


class VerifyOtpRequest(BaseModel):
    otp_code: str = Field(..., min_length=4, max_length=4, pattern=r"^\d{4}$")


# ---------- Auth Dependencies ----------


def extract_bearer_token(authorization: Optional[str]) -> Optional[str]:
    if not authorization:
        return None
    parts = authorization.split(" ", 1)
    if len(parts) == 2 and parts[0].lower() == "bearer":
        return parts[1].strip()
    return None


def get_current_user(authorization: Optional[str] = Header(default=None)) -> User:
    token = extract_bearer_token(authorization)
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required. Please sign in.",
        )
    user = get_user_by_token(token)
    if not user:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Session expired or invalid. Please sign in again.",
        )
    return user


def require_role(*roles: str):
    def dependency(user: User = Depends(get_current_user)) -> User:
        if user.role not in roles:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"This action requires role: {', '.join(roles)}.",
            )
        return user

    return dependency


# ---------- Health & Auth Routes ----------


@app.get("/api/health")
def health_check():
    return {"status": "ok", "service": "KisanLine 12345"}


@app.post("/api/auth/login")
@limiter.limit("5/minute")
def login(request: Request, payload: LoginRequest):
    email = payload.email.strip().lower()
    if not EMAIL_REGEX.match(email):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Please enter a valid email address.",
        )
    user, auth_status, error_detail, retry_after = authenticate_user(
        email, payload.password
    )
    if not user:
        headers = {"Retry-After": str(retry_after)} if retry_after > 0 else None
        raise HTTPException(
            status_code=auth_status,
            detail=error_detail,
            headers=headers,
        )
    token = create_session(user.id)
    return {"token": token, "user": user.to_dict()}


@app.post("/api/auth/logout")
def logout(authorization: Optional[str] = Header(default=None)):
    token = extract_bearer_token(authorization)
    if token:
        delete_session(token)
    return {"message": "Signed out successfully."}


@app.get("/api/auth/me")
def me(user: User = Depends(get_current_user)):
    return {"user": user.to_dict()}


@app.get("/api/users")
def get_users(user: User = Depends(require_role("supervisor"))):
    return {"users": [u.to_dict() for u in list_users()]}


@app.post("/api/users", status_code=status.HTTP_201_CREATED)
def create_team_member(
    payload: UserCreateRequest,
    user: User = Depends(require_role("supervisor")),
):
    clean_email = payload.email.strip().lower()
    if not EMAIL_REGEX.match(clean_email):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Please enter a valid Gmail address.",
        )
    if get_user_by_email(clean_email):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="An account with this email already exists.",
        )

    created = create_user(
        name=payload.name,
        email=clean_email,
        password=payload.password,
        role=payload.role,
        region=payload.region or "Nepal",
    )
    logger.info(
        "New %s account %s created by supervisor %s",
        created.role,
        created.email,
        user.email,
    )
    role_text = "Call Operator" if created.role == "operator" else "Field Assistant"
    return {
        "user": created.to_dict(),
        "message": f"Added {created.name} as {role_text} ({created.email}).",
    }


@app.get("/api/users/assistants")
def get_assistants(user: User = Depends(require_role("supervisor"))):
    return {"assistants": [a.to_dict() for a in list_assistants()]}


@app.delete("/api/users/{user_id}")
def remove_team_member(
    user_id: int,
    user: User = Depends(require_role("supervisor")),
):
    if user_id == user.id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="You cannot delete your own Supervisor account.",
        )

    ok, status_code, message = delete_user(user_id)
    if not ok:
        raise HTTPException(status_code=status_code, detail=message)

    logger.info("Staff user_id=%s removed by supervisor %s", user_id, user.email)
    return {"message": message}


# ---------- Ticket Routes ----------


@app.get("/api/tickets")
def get_tickets(
    ticket_status: Optional[str] = Query(default=None, alias="status"),
    user: User = Depends(get_current_user),
):
    if ticket_status and ticket_status not in ("OPEN", "ASSIGNED", "VERIFIED_SOLVED"):
        raise HTTPException(status_code=400, detail="Invalid status filter.")

    if user.role == "assistant":
        tickets = list_tickets(assigned_assistant_id=user.id, status=ticket_status)
    else:
        tickets = list_tickets(status=ticket_status)

    counts = {
        "total": len(tickets),
        "open": sum(1 for t in tickets if t.status == "OPEN"),
        "assigned": sum(1 for t in tickets if t.status == "ASSIGNED"),
        "verified_solved": sum(1 for t in tickets if t.status == "VERIFIED_SOLVED"),
    }
    return {"tickets": [t.to_dict() for t in tickets], "counts": counts}


@app.get("/api/tickets/{ticket_id}")
def get_single_ticket(ticket_id: int, user: User = Depends(get_current_user)):
    ticket = get_ticket(ticket_id)
    if not ticket:
        raise HTTPException(status_code=404, detail="Ticket not found.")
    if user.role == "assistant" and ticket.assigned_assistant_id != user.id:
        raise HTTPException(status_code=403, detail="You are not assigned to this ticket.")
    return {"ticket": ticket.to_dict()}


@app.post("/api/tickets", status_code=status.HTTP_201_CREATED)
def create_new_ticket(
    payload: TicketCreateRequest,
    user: User = Depends(require_role("operator")),
):
    digits = re.sub(r"\D", "", payload.phone_number)
    if len(digits) < 7 or len(digits) > 15:
        raise HTTPException(
            status_code=400,
            detail="Please enter a valid Nepal phone number (e.g. 98XXXXXXXX).",
        )

    ticket = create_ticket(
        farmer_name=payload.farmer_name,
        phone_number=digits,
        location=payload.location,
        problem_description=payload.problem_description,
        operator_id=user.id,
    )
    logger.info("New ticket %s logged by operator %s", ticket.ticket_code, user.email)
    return {"ticket": ticket.to_dict(), "message": f"Ticket {ticket.ticket_code} sent to Supervisor."}


@app.post("/api/tickets/{ticket_id}/assign")
def assign_ticket_to_assistant(
    ticket_id: int,
    payload: TicketAssignRequest,
    user: User = Depends(require_role("supervisor")),
):
    existing = get_ticket(ticket_id)
    if not existing:
        raise HTTPException(status_code=404, detail="Ticket not found.")
    if existing.status == "VERIFIED_SOLVED":
        raise HTTPException(status_code=400, detail="Cannot reassign a verified solved ticket.")

    assistant = get_user_by_id(payload.assigned_assistant_id)
    if not assistant or assistant.role != "assistant":
        raise HTTPException(status_code=400, detail="Selected user is not a valid Field Assistant.")

    updated = assign_ticket(
        ticket_id=ticket_id,
        supervisor_id=user.id,
        guidance_note=payload.guidance_note,
        assistant_id=assistant.id,
    )
    logger.info(
        "Ticket %s assigned to %s by supervisor %s",
        updated.ticket_code,
        assistant.email,
        user.email,
    )
    return {
        "ticket": updated.to_dict(),
        "message": f"Assigned {updated.ticket_code} to {assistant.name}.",
    }


# ---------- Verification Proof & OTP Routes ----------


@app.post("/api/tickets/{ticket_id}/proof")
async def upload_verification_proof(
    ticket_id: int,
    photo: UploadFile = File(...),
    latitude: float = Form(...),
    longitude: float = Form(...),
    accuracy_m: Optional[float] = Form(default=None),
    gps_source: str = Form(default="browser"),
    captured_at: Optional[str] = Form(default=None),
    user: User = Depends(require_role("assistant")),
):
    ticket = get_ticket(ticket_id)
    if not ticket:
        raise HTTPException(status_code=404, detail="Ticket not found.")
    if ticket.assigned_assistant_id != user.id:
        raise HTTPException(status_code=403, detail="You are not assigned to this ticket.")
    if ticket.status == "VERIFIED_SOLVED":
        raise HTTPException(status_code=400, detail="This ticket is already verified solved.")

    if not (-90 <= latitude <= 90) or not (-180 <= longitude <= 180):
        raise HTTPException(status_code=400, detail="Invalid GPS coordinates.")

    content_type = (photo.content_type or "").lower()
    original_ext = Path(photo.filename or "").suffix.lower()
    ext = ALLOWED_IMAGE_TYPES.get(content_type) or (
        original_ext if original_ext in ALLOWED_EXTENSIONS else None
    )
    if not ext:
        raise HTTPException(
            status_code=400,
            detail="Please upload a valid image file (JPG, PNG, WEBP, or HEIC).",
        )

    data = await photo.read()
    if not data:
        raise HTTPException(status_code=400, detail="Uploaded photo is empty.")
    if len(data) > MAX_PHOTO_BYTES:
        raise HTTPException(status_code=400, detail="Photo exceeds 10 MB limit.")

    safe_name = f"ticket_{ticket_id}_{secrets.token_hex(8)}{ext}"
    target_path = (UPLOADS_DIR / safe_name).resolve()
    if target_path.parent != UPLOADS_DIR.resolve():
        raise HTTPException(status_code=400, detail="Invalid upload path.")

    target_path.write_bytes(data)

    clean_source = gps_source if gps_source in ("browser", "nepal_fallback") else "browser"
    timestamp = captured_at.strip() if captured_at and captured_at.strip() else utc_now_iso()

    updated = upsert_verification_proof(
        ticket_id=ticket_id,
        assistant_id=user.id,
        photo_filename=safe_name,
        latitude=round(latitude, 6),
        longitude=round(longitude, 6),
        accuracy_m=round(accuracy_m, 1) if accuracy_m is not None else None,
        gps_source=clean_source,
        captured_at=timestamp,
    )
    logger.info(
        "Verification proof saved for %s at (%.5f, %.5f) [%s]",
        updated.ticket_code,
        latitude,
        longitude,
        clean_source,
    )
    return {
        "ticket": updated.to_dict(),
        "message": "Field photo and GPS proof saved. You can now send the 4-digit farmer OTP.",
    }


@app.post("/api/tickets/{ticket_id}/send-otp")
def send_farmer_otp(
    ticket_id: int,
    user: User = Depends(require_role("assistant")),
):
    ticket = get_ticket(ticket_id)
    if not ticket:
        raise HTTPException(status_code=404, detail="Ticket not found.")
    if ticket.assigned_assistant_id != user.id:
        raise HTTPException(status_code=403, detail="You are not assigned to this ticket.")
    if ticket.status == "VERIFIED_SOLVED":
        raise HTTPException(status_code=400, detail="Ticket is already verified solved.")
    if not ticket.verification_proof:
        raise HTTPException(
            status_code=400,
            detail="Step 1 required: capture field photo and GPS before sending OTP.",
        )

    otp_code, expires_iso = generate_and_store_otp(ticket_id)
    sms_text = (
        f"KisanLine 12345: Namaste {ticket.farmer_name}, your visit verification code "
        f"for {ticket.ticket_code} is {otp_code}. Share this code with your field assistant "
        f"only after your issue is solved."
    )
    logger.info("[SIMULATED SMS -> %s] %s", ticket.phone_number, sms_text)

    updated = get_ticket(ticket_id)
    return {
        "message": f"4-digit OTP sent to {ticket.phone_number} (simulated SMS).",
        "farmer_phone": ticket.phone_number,
        "sms_preview": sms_text,
        "demo_otp": otp_code,
        "expires_at": expires_iso,
        "expires_in_seconds": OTP_TTL_SECONDS,
        "ticket": updated.to_dict(),
    }


@app.post("/api/tickets/{ticket_id}/verify-otp")
def verify_farmer_otp(
    ticket_id: int,
    payload: VerifyOtpRequest,
    user: User = Depends(require_role("assistant")),
):
    ticket = get_ticket(ticket_id)
    if not ticket:
        raise HTTPException(status_code=404, detail="Ticket not found.")
    if ticket.assigned_assistant_id != user.id:
        raise HTTPException(status_code=403, detail="You are not assigned to this ticket.")

    ok, message, updated = verify_ticket_otp(ticket_id, payload.otp_code)
    if not ok:
        raise HTTPException(status_code=400, detail=message)

    logger.info("Ticket %s verified solved via farmer OTP.", ticket.ticket_code)
    return {"message": message, "ticket": updated.to_dict()}


# ---------- Frontend Static Delivery ----------


NO_CACHE_HEADERS = {"Cache-Control": "no-store, max-age=0", "Pragma": "no-cache"}


@app.get("/")
def serve_index():
    index_file = FRONTEND_DIR / "index.html"
    if not index_file.exists():
        raise HTTPException(status_code=404, detail="Frontend index.html not found.")
    return FileResponse(index_file, headers=NO_CACHE_HEADERS)


@app.get("/styles.css")
def serve_styles():
    css_file = FRONTEND_DIR / "styles.css"
    if not css_file.exists():
        raise HTTPException(status_code=404, detail="styles.css not found.")
    return FileResponse(css_file, media_type="text/css", headers=NO_CACHE_HEADERS)


@app.get("/app.js")
def serve_js():
    js_file = FRONTEND_DIR / "app.js"
    if not js_file.exists():
        raise HTTPException(status_code=404, detail="app.js not found.")
    return FileResponse(js_file, media_type="application/javascript", headers=NO_CACHE_HEADERS)


@app.get("/nepal-terraces.png")
def serve_terrace_bg():
    img_file = FRONTEND_DIR / "nepal-terraces.png"
    if not img_file.exists():
        raise HTTPException(status_code=404, detail="Background image not found.")
    return FileResponse(img_file, media_type="image/png", headers=NO_CACHE_HEADERS)
