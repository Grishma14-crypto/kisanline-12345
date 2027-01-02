from __future__ import annotations

import hashlib
import hmac
import logging
import os
import secrets
import sqlite3
from contextlib import contextmanager
from dataclasses import asdict, dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterator, Optional

from argon2 import PasswordHasher, Type
from argon2.exceptions import InvalidHashError, VerifyMismatchError
from dotenv import load_dotenv

_password_hasher = PasswordHasher(type=Type.ID)

BASE_DIR = Path(__file__).resolve().parent
load_dotenv(BASE_DIR / ".env")
DB_PATH = BASE_DIR / "db.sqlite3"
UPLOADS_DIR = BASE_DIR / "uploads"

VALID_ROLES = ("operator", "supervisor", "assistant")
VALID_STATUSES = ("OPEN", "ASSIGNED", "VERIFIED_SOLVED")
OTP_TTL_SECONDS = 600
MAX_OTP_ATTEMPTS = 5
MAX_FAILED_LOGIN_ATTEMPTS = 5
LOGIN_LOCKOUT_MINUTES = 15


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def hash_password(password: str) -> str:
    """Hash a user password using Argon2id."""
    return _password_hasher.hash(password)


def verify_password(password: str, stored_hash: str) -> tuple[bool, bool]:
    """Verify a user password. Returns (is_valid, needs_rehash).

    Supports Argon2id hashes natively and verifies legacy PBKDF2 hashes
    so existing accounts seamlessly upgrade on login.
    """
    if not stored_hash:
        return False, False
    if stored_hash.startswith("$argon2"):
        try:
            _password_hasher.verify(stored_hash, password)
            return True, _password_hasher.check_needs_rehash(stored_hash)
        except (VerifyMismatchError, InvalidHashError):
            return False, False
    # Legacy PBKDF2-HMAC-SHA256 fallback (rehash to Argon2id on success)
    if verify_secret(password, stored_hash):
        return True, True
    return False, False


def hash_secret(value: str, salt: Optional[str] = None) -> str:
    """Hash short-lived secrets such as 4-digit OTP codes with PBKDF2-HMAC-SHA256."""
    if salt is None:
        salt = secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac(
        "sha256",
        value.encode("utf-8"),
        salt.encode("utf-8"),
        120_000,
    ).hex()
    return f"{salt}${digest}"


def verify_secret(value: str, stored_hash: str) -> bool:
    if not stored_hash or "$" not in stored_hash:
        return False
    salt, expected_digest = stored_hash.split("$", 1)
    candidate = hashlib.pbkdf2_hmac(
        "sha256",
        value.encode("utf-8"),
        salt.encode("utf-8"),
        120_000,
    ).hex()
    return hmac.compare_digest(candidate, expected_digest)


@contextmanager
def get_connection() -> Iterator[sqlite3.Connection]:
    conn = sqlite3.connect(DB_PATH, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


@dataclass
class User:
    id: int
    name: str
    email: str
    role: str
    region: str
    created_at: str

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class VerificationProof:
    id: int
    ticket_id: int
    assistant_id: int
    photo_url: str
    photo_filename: str
    latitude: float
    longitude: float
    accuracy_m: Optional[float]
    gps_source: str
    captured_at: str
    otp_sent_at: Optional[str]
    otp_expires_at: Optional[str]
    otp_verified: bool
    otp_verified_at: Optional[str]
    otp_attempts: int

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class Ticket:
    id: int
    ticket_code: str
    farmer_name: str
    phone_number: str
    location: str
    problem_description: str
    status: str
    operator_id: int
    operator_name: Optional[str]
    supervisor_id: Optional[int]
    supervisor_name: Optional[str]
    guidance_note: Optional[str]
    assigned_assistant_id: Optional[int]
    assigned_assistant_name: Optional[str]
    assigned_assistant_region: Optional[str]
    created_at: str
    updated_at: str
    verification_proof: Optional[VerificationProof] = None

    def to_dict(self) -> dict[str, Any]:
        data = asdict(self)
        if self.verification_proof is not None:
            data["verification_proof"] = self.verification_proof.to_dict()
        return data


def init_db() -> None:
    UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
    with get_connection() as conn:
        # Upgrade cleanly if an old username-based demo DB is present
        cols = [
            row["name"]
            for row in conn.execute("PRAGMA table_info(users)").fetchall()
        ]
        if cols and "email" not in cols:
            conn.executescript(
                """
                DROP TABLE IF EXISTS verification_proofs;
                DROP TABLE IF EXISTS tickets;
                DROP TABLE IF EXISTS sessions;
                DROP TABLE IF EXISTS users;
                """
            )

        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                email TEXT UNIQUE NOT NULL,
                password_hash TEXT NOT NULL,
                role TEXT NOT NULL CHECK (role IN ('operator', 'supervisor', 'assistant')),
                region TEXT NOT NULL DEFAULT 'Nepal',
                failed_attempts INTEGER NOT NULL DEFAULT 0,
                locked_until TEXT,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS sessions (
                token TEXT PRIMARY KEY,
                user_id INTEGER NOT NULL,
                created_at TEXT NOT NULL,
                FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS tickets (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                ticket_code TEXT UNIQUE NOT NULL,
                farmer_name TEXT NOT NULL,
                phone_number TEXT NOT NULL,
                location TEXT NOT NULL,
                problem_description TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'OPEN'
                    CHECK (status IN ('OPEN', 'ASSIGNED', 'VERIFIED_SOLVED')),
                operator_id INTEGER NOT NULL,
                supervisor_id INTEGER,
                guidance_note TEXT,
                assigned_assistant_id INTEGER,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY (operator_id) REFERENCES users (id),
                FOREIGN KEY (supervisor_id) REFERENCES users (id),
                FOREIGN KEY (assigned_assistant_id) REFERENCES users (id)
            );

            CREATE TABLE IF NOT EXISTS verification_proofs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                ticket_id INTEGER UNIQUE NOT NULL,
                assistant_id INTEGER NOT NULL,
                photo_filename TEXT NOT NULL,
                latitude REAL NOT NULL,
                longitude REAL NOT NULL,
                accuracy_m REAL,
                gps_source TEXT NOT NULL DEFAULT 'browser',
                captured_at TEXT NOT NULL,
                otp_code_hash TEXT,
                otp_sent_at TEXT,
                otp_expires_at TEXT,
                otp_verified INTEGER NOT NULL DEFAULT 0,
                otp_verified_at TEXT,
                otp_attempts INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                FOREIGN KEY (ticket_id) REFERENCES tickets (id) ON DELETE CASCADE,
                FOREIGN KEY (assistant_id) REFERENCES users (id)
            );
            """
        )
        # Safe ALTER TABLE migration to preserve existing users table data
        user_cols = {
            row["name"]
            for row in conn.execute("PRAGMA table_info(users)").fetchall()
        }
        if "failed_attempts" not in user_cols:
            conn.execute(
                "ALTER TABLE users ADD COLUMN failed_attempts INTEGER NOT NULL DEFAULT 0"
            )
        if "locked_until" not in user_cols:
            conn.execute("ALTER TABLE users ADD COLUMN locked_until TEXT")

        _seed_admin_account(conn)


def _seed_admin_account(conn: sqlite3.Connection) -> None:
    """Seed a single Supervisor Admin strictly from environment variables.
    If ADMIN_EMAIL or ADMIN_PASSWORD is not set on a fresh DB, skip seeding
    and emit a clear warning. Tickets always start at zero.
    """
    user_count = conn.execute("SELECT COUNT(*) FROM users").fetchone()[0]
    if user_count > 0:
        return

    admin_email = (os.environ.get("ADMIN_EMAIL") or "").strip().lower()
    admin_password = os.environ.get("ADMIN_PASSWORD") or ""
    admin_name = (os.environ.get("ADMIN_NAME") or "").strip() or "Supervisor Admin"
    admin_region = (os.environ.get("ADMIN_REGION") or "").strip() or "Nepal"

    if not admin_email or not admin_password:
        logging.getLogger("kisanline").warning(
            "No admin account seeded: set ADMIN_EMAIL and ADMIN_PASSWORD in "
            "backend/.env (see backend/.env.example) and restart to create the "
            "initial Supervisor account."
        )
        return

    now = utc_now_iso()
    conn.execute(
        """
        INSERT INTO users (name, email, password_hash, role, region, created_at)
        VALUES (?, ?, ?, 'supervisor', ?, ?)
        """,
        (admin_name, admin_email, hash_password(admin_password), admin_region, now),
    )


def _row_to_user(row: sqlite3.Row) -> User:
    return User(
        id=row["id"],
        name=row["name"],
        email=row["email"],
        role=row["role"],
        region=row["region"],
        created_at=row["created_at"],
    )


def _row_to_proof(row: sqlite3.Row) -> VerificationProof:
    return VerificationProof(
        id=row["id"],
        ticket_id=row["ticket_id"],
        assistant_id=row["assistant_id"],
        photo_url=f"/uploads/{row['photo_filename']}",
        photo_filename=row["photo_filename"],
        latitude=row["latitude"],
        longitude=row["longitude"],
        accuracy_m=row["accuracy_m"],
        gps_source=row["gps_source"],
        captured_at=row["captured_at"],
        otp_sent_at=row["otp_sent_at"],
        otp_expires_at=row["otp_expires_at"],
        otp_verified=bool(row["otp_verified"]),
        otp_verified_at=row["otp_verified_at"],
        otp_attempts=row["otp_attempts"],
    )


def _build_ticket_query(where_clause: str = "") -> str:
    return f"""
        SELECT
            t.*,
            op.name AS operator_name,
            sup.name AS supervisor_name,
            asst.name AS assigned_assistant_name,
            asst.region AS assigned_assistant_region
        FROM tickets t
        LEFT JOIN users op ON t.operator_id = op.id
        LEFT JOIN users sup ON t.supervisor_id = sup.id
        LEFT JOIN users asst ON t.assigned_assistant_id = asst.id
        {where_clause}
        ORDER BY t.id DESC
    """


def _hydrate_ticket(conn: sqlite3.Connection, row: sqlite3.Row) -> Ticket:
    proof_row = conn.execute(
        "SELECT * FROM verification_proofs WHERE ticket_id = ?", (row["id"],)
    ).fetchone()
    proof = _row_to_proof(proof_row) if proof_row else None
    return Ticket(
        id=row["id"],
        ticket_code=row["ticket_code"],
        farmer_name=row["farmer_name"],
        phone_number=row["phone_number"],
        location=row["location"],
        problem_description=row["problem_description"],
        status=row["status"],
        operator_id=row["operator_id"],
        operator_name=row["operator_name"],
        supervisor_id=row["supervisor_id"],
        supervisor_name=row["supervisor_name"],
        guidance_note=row["guidance_note"],
        assigned_assistant_id=row["assigned_assistant_id"],
        assigned_assistant_name=row["assigned_assistant_name"],
        assigned_assistant_region=row["assigned_assistant_region"],
        created_at=row["created_at"],
        updated_at=row["updated_at"],
        verification_proof=proof,
    )


def authenticate_user(
    email: str,
    password: str,
) -> tuple[Optional[User], int, str, int]:
    """Authenticate by email + password with per-account lockout tracking.

    Returns (user, status_code, error_detail, retry_after_seconds).
    """
    clean_email = email.strip().lower()
    now_dt = datetime.now(timezone.utc).replace(microsecond=0)
    generic_error = "Invalid email or password."

    with get_connection() as conn:
        row = conn.execute(
            "SELECT * FROM users WHERE email = ?", (clean_email,)
        ).fetchone()
        if not row:
            return None, 401, generic_error, 0

        locked_until_raw = row["locked_until"]
        lock_expired = False
        if locked_until_raw:
            locked_until_dt = datetime.fromisoformat(locked_until_raw)
            if now_dt < locked_until_dt:
                retry_after = max(1, int((locked_until_dt - now_dt).total_seconds()))
                wait_mins = max(1, (retry_after + 59) // 60)
                return (
                    None,
                    429,
                    f"Account temporarily locked due to too many failed attempts. Please try again in {wait_mins} minute(s).",
                    retry_after,
                )
            lock_expired = True

        is_valid, needs_rehash = verify_password(password, row["password_hash"])
        if not is_valid:
            base_attempts = 0 if lock_expired else int(row["failed_attempts"] or 0)
            new_attempts = base_attempts + 1
            if new_attempts >= MAX_FAILED_LOGIN_ATTEMPTS:
                locked_until_iso = (
                    now_dt + timedelta(minutes=LOGIN_LOCKOUT_MINUTES)
                ).isoformat()
                conn.execute(
                    "UPDATE users SET failed_attempts = ?, locked_until = ? WHERE id = ?",
                    (new_attempts, locked_until_iso, row["id"]),
                )
            else:
                conn.execute(
                    "UPDATE users SET failed_attempts = ?, locked_until = NULL WHERE id = ?",
                    (new_attempts, row["id"]),
                )
            return None, 401, generic_error, 0

        if needs_rehash:
            conn.execute(
                """
                UPDATE users
                SET password_hash = ?, failed_attempts = 0, locked_until = NULL
                WHERE id = ?
                """,
                (hash_password(password), row["id"]),
            )
        elif row["failed_attempts"] or locked_until_raw:
            conn.execute(
                "UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE id = ?",
                (row["id"],),
            )
        return _row_to_user(row), 200, "", 0


def create_session(user_id: int) -> str:
    token = secrets.token_urlsafe(32)
    with get_connection() as conn:
        conn.execute(
            "INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)",
            (token, user_id, utc_now_iso()),
        )
        conn.commit()
    return token


def delete_session(token: str) -> None:
    with get_connection() as conn:
        conn.execute("DELETE FROM sessions WHERE token = ?", (token,))
        conn.commit()


def get_user_by_token(token: str) -> Optional[User]:
    with get_connection() as conn:
        row = conn.execute(
            """
            SELECT u.*
            FROM sessions s
            JOIN users u ON s.user_id = u.id
            WHERE s.token = ?
            """,
            (token,),
        ).fetchone()
        return _row_to_user(row) if row else None


def list_users() -> list[User]:
    with get_connection() as conn:
        rows = conn.execute("SELECT * FROM users ORDER BY role ASC, id ASC").fetchall()
        return [_row_to_user(r) for r in rows]


def list_assistants() -> list[User]:
    with get_connection() as conn:
        rows = conn.execute(
            "SELECT * FROM users WHERE role = 'assistant' ORDER BY id ASC"
        ).fetchall()
        return [_row_to_user(r) for r in rows]


def get_user_by_id(user_id: int) -> Optional[User]:
    with get_connection() as conn:
        row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
        return _row_to_user(row) if row else None


def get_user_by_email(email: str) -> Optional[User]:
    clean_email = email.strip().lower()
    with get_connection() as conn:
        row = conn.execute("SELECT * FROM users WHERE email = ?", (clean_email,)).fetchone()
        return _row_to_user(row) if row else None


def create_user(
    name: str,
    email: str,
    password: str,
    role: str,
    region: str = "Nepal",
) -> User:
    clean_email = email.strip().lower()
    clean_region = region.strip() or "Nepal"
    now = utc_now_iso()
    with get_connection() as conn:
        cur = conn.execute(
            """
            INSERT INTO users (name, email, password_hash, role, region, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (name.strip(), clean_email, hash_password(password), role, clean_region, now),
        )
        user_id = int(cur.lastrowid)
    user = get_user_by_id(user_id)
    assert user is not None
    return user


def delete_user(user_id: int) -> tuple[bool, int, str]:
    """Delete a staff account if no tickets or proofs reference it."""
    with get_connection() as conn:
        target = conn.execute(
            "SELECT id, name, email, role FROM users WHERE id = ?", (user_id,)
        ).fetchone()
        if not target:
            return False, 404, "Staff account not found."

        linked_tickets = conn.execute(
            """
            SELECT COUNT(*) FROM tickets
            WHERE operator_id = ? OR supervisor_id = ? OR assigned_assistant_id = ?
            """,
            (user_id, user_id, user_id),
        ).fetchone()[0]
        linked_proofs = conn.execute(
            "SELECT COUNT(*) FROM verification_proofs WHERE assistant_id = ?",
            (user_id,),
        ).fetchone()[0]

        if linked_tickets > 0 or linked_proofs > 0:
            return (
                False,
                409,
                f"Cannot remove {target['name']}: linked to existing ticket or verification records.",
            )

        conn.execute("DELETE FROM users WHERE id = ?", (user_id,))
        return True, 200, f"Removed {target['name']} ({target['email']})."


def list_tickets(
    assigned_assistant_id: Optional[int] = None,
    status: Optional[str] = None,
) -> list[Ticket]:
    conditions: list[str] = []
    params: list[Any] = []
    if assigned_assistant_id is not None:
        conditions.append("t.assigned_assistant_id = ?")
        params.append(assigned_assistant_id)
    if status:
        conditions.append("t.status = ?")
        params.append(status)

    where_clause = f"WHERE {' AND '.join(conditions)}" if conditions else ""
    with get_connection() as conn:
        rows = conn.execute(_build_ticket_query(where_clause), params).fetchall()
        return [_hydrate_ticket(conn, r) for r in rows]


def get_ticket(ticket_id: int) -> Optional[Ticket]:
    with get_connection() as conn:
        row = conn.execute(
            _build_ticket_query("WHERE t.id = ?"), (ticket_id,)
        ).fetchone()
        if not row:
            return None
        return _hydrate_ticket(conn, row)


def create_ticket(
    farmer_name: str,
    phone_number: str,
    location: str,
    problem_description: str,
    operator_id: int,
) -> Ticket:
    now = utc_now_iso()
    with get_connection() as conn:
        next_num = conn.execute("SELECT COALESCE(MAX(id), 0) + 1001 FROM tickets").fetchone()[0]
        ticket_code = f"KL-{next_num}"
        cur = conn.execute(
            """
            INSERT INTO tickets (
                ticket_code, farmer_name, phone_number, location, problem_description,
                status, operator_id, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, 'OPEN', ?, ?, ?)
            """,
            (
                ticket_code,
                farmer_name.strip(),
                phone_number.strip(),
                location.strip(),
                problem_description.strip(),
                operator_id,
                now,
                now,
            ),
        )
        conn.commit()
        ticket_id = int(cur.lastrowid)
    ticket = get_ticket(ticket_id)
    assert ticket is not None
    return ticket


def assign_ticket(
    ticket_id: int,
    supervisor_id: int,
    guidance_note: str,
    assistant_id: int,
) -> Optional[Ticket]:
    now = utc_now_iso()
    not_found = False
    with get_connection() as conn:
        existing = conn.execute(
            "SELECT status FROM tickets WHERE id = ?", (ticket_id,)
        ).fetchone()
        if not existing:
            not_found = True
        elif existing["status"] != "VERIFIED_SOLVED":
            conn.execute(
                """
                UPDATE tickets
                SET supervisor_id = ?,
                    guidance_note = ?,
                    assigned_assistant_id = ?,
                    status = 'ASSIGNED',
                    updated_at = ?
                WHERE id = ?
                """,
                (supervisor_id, guidance_note.strip(), assistant_id, now, ticket_id),
            )
    if not_found:
        return None
    return get_ticket(ticket_id)


def upsert_verification_proof(
    ticket_id: int,
    assistant_id: int,
    photo_filename: str,
    latitude: float,
    longitude: float,
    accuracy_m: Optional[float],
    gps_source: str,
    captured_at: str,
) -> Optional[Ticket]:
    now = utc_now_iso()
    old_photo = None
    already_verified = False
    with get_connection() as conn:
        existing = conn.execute(
            "SELECT id, photo_filename, otp_verified FROM verification_proofs WHERE ticket_id = ?",
            (ticket_id,),
        ).fetchone()
        if existing and existing["otp_verified"]:
            already_verified = True
        else:
            old_photo = existing["photo_filename"] if existing else None
            if existing:
                conn.execute(
                    """
                    UPDATE verification_proofs
                    SET assistant_id = ?,
                        photo_filename = ?,
                        latitude = ?,
                        longitude = ?,
                        accuracy_m = ?,
                        gps_source = ?,
                        captured_at = ?,
                        updated_at = ?
                    WHERE ticket_id = ?
                    """,
                    (
                        assistant_id,
                        photo_filename,
                        latitude,
                        longitude,
                        accuracy_m,
                        gps_source,
                        captured_at,
                        now,
                        ticket_id,
                    ),
                )
            else:
                conn.execute(
                    """
                    INSERT INTO verification_proofs (
                        ticket_id, assistant_id, photo_filename, latitude, longitude,
                        accuracy_m, gps_source, captured_at, created_at, updated_at
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        ticket_id,
                        assistant_id,
                        photo_filename,
                        latitude,
                        longitude,
                        accuracy_m,
                        gps_source,
                        captured_at,
                        now,
                        now,
                    ),
                )
            conn.execute(
                "UPDATE tickets SET updated_at = ? WHERE id = ?", (now, ticket_id)
            )

    if already_verified:
        return get_ticket(ticket_id)

    # Clean up replaced photo file safely inside uploads dir
    if old_photo and old_photo != photo_filename:
        old_path = (UPLOADS_DIR / old_photo).resolve()
        try:
            if old_path.parent == UPLOADS_DIR.resolve() and old_path.exists():
                os.remove(old_path)
        except OSError:
            pass

    return get_ticket(ticket_id)


def generate_and_store_otp(ticket_id: int) -> tuple[str, str]:
    otp_code = f"{secrets.randbelow(9000) + 1000}"
    now_dt = datetime.now(timezone.utc).replace(microsecond=0)
    expires_dt = now_dt + timedelta(seconds=OTP_TTL_SECONDS)
    now_iso = now_dt.isoformat()
    expires_iso = expires_dt.isoformat()

    with get_connection() as conn:
        conn.execute(
            """
            UPDATE verification_proofs
            SET otp_code_hash = ?,
                otp_sent_at = ?,
                otp_expires_at = ?,
                otp_attempts = 0,
                updated_at = ?
            WHERE ticket_id = ?
            """,
            (hash_secret(otp_code), now_iso, expires_iso, now_iso, ticket_id),
        )
        conn.execute(
            "UPDATE tickets SET updated_at = ? WHERE id = ?", (now_iso, ticket_id)
        )
        conn.commit()

    return otp_code, expires_iso


def verify_ticket_otp(ticket_id: int, otp_code: str) -> tuple[bool, str, Optional[Ticket]]:
    now_dt = datetime.now(timezone.utc).replace(microsecond=0)
    now_iso = now_dt.isoformat()
    already_verified = False

    with get_connection() as conn:
        row = conn.execute(
            "SELECT * FROM verification_proofs WHERE ticket_id = ?", (ticket_id,)
        ).fetchone()
        if not row:
            return False, "Please capture a field photo and GPS proof first.", None
        if row["otp_verified"]:
            already_verified = True
        else:
            if not row["otp_code_hash"] or not row["otp_expires_at"]:
                return False, "No OTP has been sent yet. Click 'Send 4-Digit OTP to Farmer' first.", None
            if row["otp_attempts"] >= MAX_OTP_ATTEMPTS:
                return False, "Maximum OTP attempts reached. Please resend a new OTP.", None

            expires_dt = datetime.fromisoformat(row["otp_expires_at"])
            if now_dt > expires_dt:
                return False, "OTP has expired. Please send a new 4-digit code to the farmer.", None

            if not verify_secret(otp_code.strip(), row["otp_code_hash"]):
                new_attempts = row["otp_attempts"] + 1
                conn.execute(
                    "UPDATE verification_proofs SET otp_attempts = ?, updated_at = ? WHERE ticket_id = ?",
                    (new_attempts, now_iso, ticket_id),
                )
                remaining = MAX_OTP_ATTEMPTS - new_attempts
                return (
                    False,
                    f"Invalid OTP code. {remaining} attempt(s) remaining.",
                    None,
                )

            conn.execute(
                """
                UPDATE verification_proofs
                SET otp_verified = 1,
                    otp_verified_at = ?,
                    otp_code_hash = NULL,
                    updated_at = ?
                WHERE ticket_id = ?
                """,
                (now_iso, now_iso, ticket_id),
            )
            conn.execute(
                """
                UPDATE tickets
                SET status = 'VERIFIED_SOLVED',
                    updated_at = ?
                WHERE id = ?
                """,
                (now_iso, ticket_id),
            )

    if already_verified:
        return True, "Ticket is already verified and solved.", get_ticket(ticket_id)
    return True, "OTP verified. Ticket marked as Verified Solved.", get_ticket(ticket_id)
