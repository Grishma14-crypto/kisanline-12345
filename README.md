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

## Demo Credentials

Sign in with **Email + Password** only (no role selector on the login page). The backend routes each user straight to their assigned role dashboard.

| Role | Email | Password | Responsibilities |
| --- | --- | --- | --- |
| Supervisor | `supervisor@kisanline.com` | `1234` | Review incoming tickets, write guidance note, assign Field Assistants, verify proof, and add/remove staff in **Manage Staff** |
| Call Operator | `operator@kisanline.com` | `1234` | Answer 12345 calls, log farmer details & problem, dispatch ticket to Supervisor |
| Local Field Assistant | `assistant@kisanline.com` | `1234` | Visit farmer, capture live photo + GPS + timestamp, send & verify 4-digit farmer OTP |

> Supervisors can assign or revoke Call Operator and Local Field Assistant accounts directly from **Manage Staff** (`GET/POST /api/users`, `DELETE /api/users/{user_id}`).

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
