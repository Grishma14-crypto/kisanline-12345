from __future__ import annotations

import hashlib
import hmac
import os
import secrets
import sqlite3
from contextlib import contextmanager
from dataclasses import asdict, dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterator, Optional

BASE_DIR = Path(__file__).resolve().parent
DB_PATH = BASE_DIR / "db.sqlite3"
UPLOADS_DIR = BASE_DIR / "uploads"

VALID_ROLES = ("operator", "supervisor", "assistant")
VALID_STATUSES = ("OPEN", "ASSIGNED", "VERIFIED_SOLVED")
OTP_TTL_SECONDS = 600
MAX_OTP_ATTEMPTS = 5


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def hash_secret(value: str, salt: Optional[str] = None) -> str:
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
        _seed_demo_data(conn)


def _seed_demo_data(conn: sqlite3.Connection) -> None:
    now = utc_now_iso()
    user_count = conn.execute("SELECT COUNT(*) FROM users").fetchone()[0]
    if user_count == 0:
        demo_users = [
            ("Dr. Ramesh Adhikari", "supervisor@kisanline.com", "1234", "supervisor", "Bagmati Agriculture Office"),
            ("Sita Gurung", "operator@kisanline.com", "1234", "operator", "Central Call Desk, Lalitpur"),
            ("Bikram Tamang", "assistant@kisanline.com", "1234", "assistant", "Chitwan & Makwanpur"),
        ]
        for name, email, password, role, region in demo_users:
            conn.execute(
                """
                INSERT INTO users (name, email, password_hash, role, region, created_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (name, email.lower(), hash_secret(password), role, region, now),
            )

    ticket_count = conn.execute("SELECT COUNT(*) FROM tickets").fetchone()[0]
    if ticket_count > 0:
        return

    operator_row = conn.execute(
        "SELECT id FROM users WHERE role = 'operator' ORDER BY id ASC LIMIT 1"
    ).fetchone()
    supervisor_row = conn.execute(
        "SELECT id FROM users WHERE role = 'supervisor' ORDER BY id ASC LIMIT 1"
    ).fetchone()
    assistant_row = conn.execute(
        "SELECT id FROM users WHERE role = 'assistant' ORDER BY id ASC LIMIT 1"
    ).fetchone()

    if not operator_row or not supervisor_row or not assistant_row:
        return

    earlier = (datetime.now(timezone.utc) - timedelta(hours=3)).replace(microsecond=0).isoformat()
    mid = (datetime.now(timezone.utc) - timedelta(hours=1)).replace(microsecond=0).isoformat()

    sample_tickets = [
        (
            "KL-1001",
            "Hari Bahadur Magar",
            "9841234501",
            "Bharatpur-10, Chitwan",
            "Brown leaf spots spreading rapidly on paddy crop after heavy monsoon rain.",
            "OPEN",
            operator_row["id"],
            None,
            None,
            None,
            earlier,
            earlier,
        ),
        (
            "KL-1002",
            "Sunita Devi Tharu",
            "9812345602",
            "Pokhara-17, Kaski",
            "Fall armyworm larvae spotted inside maize whorls across 3 ropani.",
            "OPEN",
            operator_row["id"],
            None,
            None,
            None,
            mid,
            mid,
        ),
        (
            "KL-1003",
            "Gita Devi Yadav",
            "9855012345",
            "Hetauda-4, Makwanpur",
            "Tomato leaves curling and yellowing inside bamboo tunnel greenhouse.",
            "ASSIGNED",
            operator_row["id"],
            supervisor_row["id"],
            "Check underside of leaves for whiteflies. Recommend neem oil bio-spray (3ml/L water) and inspect soil drainage.",
            assistant_row["id"],
            earlier,
            mid,
        ),
    ]

    conn.executemany(
        """
        INSERT INTO tickets (
            ticket_code, farmer_name, phone_number, location, problem_description,
            status, operator_id, supervisor_id, guidance_note, assigned_assistant_id,
            created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        sample_tickets,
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


def authenticate_user(email: str, password: str) -> Optional[User]:
    clean_email = email.strip().lower()
    with get_connection() as conn:
        row = conn.execute(
            "SELECT * FROM users WHERE email = ?", (clean_email,)
        ).fetchone()
        if not row or not verify_secret(password, row["password_hash"]):
            return None
        return _row_to_user(row)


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
            (name.strip(), clean_email, hash_secret(password), role, clean_region, now),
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
