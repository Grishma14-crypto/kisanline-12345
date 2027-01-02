# KisanLine 12345

A minimal, real-world **Agricultural Support & Field Dispatch** web application for Nepal where farmers call **12345** from basic feature phones (no smartphone required for farmers).

## Architecture

```text
kisanline-12345/
├── backend/                # FastAPI + SQLite (zero-config local DB)
│   ├── main.py             # API endpoints (auth, tickets, assign, send-otp, verify-otp)
│   ├── models.py           # User, Ticket, VerificationProof models & SQLite helpers
│   └── requirements.txt    # Python dependencies
├── frontend/               # Clean HTML / CSS / JS
│   ├── index.html          # Role-based Login + 3 Dashboards
│   ├── styles.css          # Navy Blue (#0B1F3A), Teal (#0EA5A4), White theme
│   └── app.js              # API client, session handling, Photo + GPS + OTP flow
├── .gitignore
└── README.md
```

## Two Isolated Modes

1. **Real Live Workspace (SQLite + FastAPI):**
   - Starts with **zero** tickets and seeds **only one** initial Supervisor Admin account strictly from environment variables (copy `backend/.env.example` to `backend/.env` and fill in your values):
     - `ADMIN_EMAIL` (e.g. `admin@example.com`)
     - `ADMIN_PASSWORD` (`<set-in-env>`)
     - `ADMIN_NAME` (optional, e.g. `Supervisor Admin`)
   - If `ADMIN_EMAIL` or `ADMIN_PASSWORD` is missing on a fresh database, seeding is skipped with a startup warning.
   - Sign in with the **Email + Password** form (`POST /api/auth/login`). Only live SQLite accounts and real tickets are served.
   - Supervisors create and revoke Call Operator and Local Field Assistant accounts from **Manage Staff** (`GET/POST /api/users`, `DELETE /api/users/{user_id}`).

2. **Visitor Demo Mode (100% In-Memory, Zero DB Writes):**
   - Clicking **Operator**, **Supervisor**, or **Field Assistant** under **Quick demo access** opens an isolated preview powered solely by in-memory sample Nepal farmer data (`DEMO-1001`–`DEMO-1004`).
   - Displays a top banner: **Visitor Demo Mode — Sample Data Only** with an **Exit Demo / Sign In** button.
   - Never authenticates against the backend or modifies `db.sqlite3`.

## Quick Setup

### 1. Backend (FastAPI + SQLite)

```bash
cd backend
python -m venv venv

# Windows PowerShell
.\venv\Scripts\Activate.ps1
# macOS / Linux
source venv/bin/activate

pip install -r requirements.txt
uvicorn main:app --reload --host 127.0.0.1 --port 8000
```

On first startup, `db.sqlite3` is automatically created and seeded with demo accounts and realistic Nepal sample tickets. Interactive API docs are available at `http://127.0.0.1:8000/docs`.

### 2. Frontend

The FastAPI server also serves the frontend automatically at:

- `http://127.0.0.1:8000/`

Alternatively, you can open `frontend/index.html` through any static server (e.g., `python -m http.server 5500 --directory frontend`) and it will talk directly to `http://127.0.0.1:8000`.

## End-to-End Verification Flow

1. **Operator** logs in and creates a ticket from a farmer's 12345 call.
2. **Supervisor** reviews the ticket, adds a concise guidance/solution note, and assigns a **Local Field Assistant**.
3. **Local Field Assistant** opens the assigned visit:
   - **Step 1:** Captures a live field photo (`capture="environment"`), records GPS coordinates (`navigator.geolocation` with Nepal fallback), and saves the timestamp.
   - **Step 2:** Clicks **Send 4-Digit OTP to Farmer** (simulated SMS toast/console for demo), enters the 4-digit code read aloud by the farmer from their feature phone, and marks the ticket **Verified Solved**.
4. **Supervisor** refreshes/views live status with the uploaded photo, GPS coordinates, timestamp, and **OTP Verified** badge.
