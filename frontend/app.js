(() => {
  const STORAGE_TOKEN_KEY = "kisanline_token";
  const STORAGE_USER_KEY = "kisanline_user";
  const SUPERVISOR_PAGE_SIZE = 10;

  const API_BASE =
    window.location.protocol === "file:" ||
    (window.location.port && window.location.port !== "8000")
      ? "http://127.0.0.1:8000"
      : "";

  const NEPAL_LOCATIONS = [
    "Bharatpur-10, Chitwan",
    "Pokhara-17, Kaski",
    "Hetauda-4, Makwanpur",
    "Biratnagar-6, Morang",
    "Butwal-8, Rupandehi",
    "Dharan-12, Sunsari",
    "Janakpur-5, Dhanusha",
    "Lalitpur-14, Bagmati",
    "Birtamod-3, Jhapa",
    "Nepalgunj-9, Banke",
    "Dhangadhi-5, Kailali",
  ];

  const VALID_ROLES = new Set(["operator", "supervisor", "assistant"]);

  function readStorage(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  function writeStorage(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch {
      // Ignore storage failures (e.g. restricted browsing mode)
    }
  }

  function removeStorage(key) {
    try {
      localStorage.removeItem(key);
    } catch {
      // Ignore storage failures
    }
  }

  function isValidUser(user) {
    return Boolean(
      user &&
        typeof user === "object" &&
        typeof user.email === "string" &&
        user.email.trim().length > 0 &&
        VALID_ROLES.has(user.role)
    );
  }

  const state = {
    token: readStorage(STORAGE_TOKEN_KEY) || null,
    user: (() => {
      try {
        const raw = readStorage(STORAGE_USER_KEY);
        const parsed = raw ? JSON.parse(raw) : null;
        return isValidUser(parsed) ? parsed : null;
      } catch {
        return null;
      }
    })(),
    tickets: [],
    counts: { total: 0, open: 0, assigned: 0, verified_solved: 0 },
    assistants: [],
    teamMembers: [],
    supervisorFilter: "OPEN",
    supervisorSearch: "",
    supervisorPage: 1,
    supervisorView: "dispatch", // "dispatch" | "staff"
    isDemo: false,
    demoStore: null,
    lastUpdatedText: null,
    isRefreshing: false,
    drafts: {}, // ticketId -> { file, previewUrl, gps, smsPreview, demoOtp }
  };

  function getDraft(ticketId) {
    if (!state.drafts[ticketId]) {
      state.drafts[ticketId] = {
        file: null,
        previewUrl: null,
        gps: null,
        smsPreview: null,
        demoOtp: null,
      };
    }
    return state.drafts[ticketId];
  }

  function getNepalFallbackGps(locationText = "") {
    const loc = locationText.toLowerCase();
    const presets = [
      { keys: ["chitwan", "bharatpur"], lat: 27.6776, lng: 84.435, place: "Bharatpur, Chitwan" },
      { keys: ["kaski", "pokhara"], lat: 28.2096, lng: 83.9856, place: "Pokhara, Kaski" },
      { keys: ["makwanpur", "hetauda"], lat: 27.4291, lng: 85.0297, place: "Hetauda, Makwanpur" },
      { keys: ["jhapa", "birtamod"], lat: 26.6442, lng: 87.9869, place: "Birtamod, Jhapa" },
      { keys: ["morang", "biratnagar"], lat: 26.4525, lng: 87.2718, place: "Biratnagar, Morang" },
      { keys: ["rupandehi", "butwal"], lat: 27.6866, lng: 83.4323, place: "Butwal, Rupandehi" },
      { keys: ["sunsari", "dharan"], lat: 26.8065, lng: 87.2846, place: "Dharan, Sunsari" },
      { keys: ["dhanusha", "janakpur"], lat: 26.7288, lng: 85.9263, place: "Janakpur, Dhanusha" },
      { keys: ["banke", "nepalgunj"], lat: 28.05, lng: 81.6167, place: "Nepalgunj, Banke" },
      { keys: ["kailali", "dhangadhi"], lat: 28.6852, lng: 80.5897, place: "Dhangadhi, Kailali" },
      { keys: ["lalitpur", "patan"], lat: 27.6644, lng: 85.3188, place: "Lalitpur, Bagmati" },
    ];
    for (const p of presets) {
      if (p.keys.some((k) => loc.includes(k))) {
        return {
          latitude: p.lat,
          longitude: p.lng,
          accuracy_m: 120,
          gps_source: "nepal_fallback",
          label: p.place,
          captured_at: new Date().toISOString(),
        };
      }
    }
    return {
      latitude: 27.7172,
      longitude: 85.324,
      accuracy_m: 150,
      gps_source: "nepal_fallback",
      label: "Kathmandu, Nepal",
      captured_at: new Date().toISOString(),
    };
  }

  function requestGpsWithNepalFallback(locationText) {
    return new Promise((resolve) => {
      if (!navigator.geolocation) {
        resolve(getNepalFallbackGps(locationText));
        return;
      }
      navigator.geolocation.getCurrentPosition(
        (position) => {
          resolve({
            latitude: Number(position.coords.latitude.toFixed(6)),
            longitude: Number(position.coords.longitude.toFixed(6)),
            accuracy_m: position.coords.accuracy
              ? Math.round(position.coords.accuracy)
              : null,
            gps_source: "browser",
            label: "Device GPS",
            captured_at: new Date().toISOString(),
          });
        },
        () => {
          resolve(getNepalFallbackGps(locationText));
        },
        { enableHighAccuracy: true, timeout: 6000, maximumAge: 30000 }
      );
    });
  }

  // ---------- DOM References ----------
  const loginView = document.getElementById("login-view");
  const appShell = document.getElementById("app-shell");
  const loginForm = document.getElementById("login-form");
  const loginEmail = document.getElementById("login-email");
  const loginPassword = document.getElementById("login-password");
  const loginError = document.getElementById("login-error");
  const loginSubmit = document.getElementById("login-submit");
  const signOutBtn = document.getElementById("sign-out-btn");
  const demoModeBanner = document.getElementById("demo-mode-banner");
  const exitDemoBtn = document.getElementById("exit-demo-btn");
  const supervisorNav = document.getElementById("supervisor-nav");
  const roleBadge = document.getElementById("role-badge");
  const userDisplayName = document.getElementById("user-display-name");
  const userDisplayRegion = document.getElementById("user-display-region");
  const dashboardRoot = document.getElementById("dashboard-root");
  const toastContainer = document.getElementById("toast-container");
  const photoModal = document.getElementById("photo-modal");
  const photoModalImg = document.getElementById("photo-modal-img");
  const photoModalTitle = document.getElementById("photo-modal-title");
  const photoModalMeta = document.getElementById("photo-modal-meta");
  const proofModal = document.getElementById("proof-modal");
  const proofModalTitle = document.getElementById("proof-modal-title");
  const proofModalBody = document.getElementById("proof-modal-body");
  const signinModal = document.getElementById("signin-modal");
  const signinDemoSection = document.getElementById("signin-demo-section");

  // ---------- Helpers ----------
  function escapeHtml(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }

  function roleLabel(role) {
    if (role === "operator") return "Call Operator";
    if (role === "supervisor") return "Supervisor";
    if (role === "assistant") return "Field Assistant";
    return role || "Staff";
  }

  function resolveMediaUrl(url) {
    if (!url) return "";
    if (url.startsWith("http://") || url.startsWith("https://") || url.startsWith("data:")) {
      return url;
    }
    return `${API_BASE}${url}`;
  }

  function formatTimestamp(isoString) {
    if (!isoString) return "—";
    try {
      const date = new Date(isoString);
      if (Number.isNaN(date.getTime())) return isoString;
      return date.toLocaleString("en-GB", {
        day: "2-digit",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch {
      return isoString;
    }
  }

  function statusBadgeHtml(ticket) {
    if (ticket.status === "VERIFIED_SOLVED") {
      return `<span class="badge badge-solved">✓ Verified Solved</span>`;
    }
    if (ticket.status === "ASSIGNED") {
      if (ticket.verification_proof && !ticket.verification_proof.otp_verified) {
        return `<span class="badge badge-teal">Proof Captured · Awaiting OTP</span>`;
      }
      return `<span class="badge badge-assigned">Assigned</span>`;
    }
    return `<span class="badge badge-open">Open</span>`;
  }

  function showToast(title, message, variant = "default", durationMs = 5000) {
    const toast = document.createElement("div");
    toast.className = `toast ${
      variant === "error" ? "toast-error" : variant === "sms" ? "toast-sms" : ""
    }`;

    const body = document.createElement("div");
    const titleEl = document.createElement("span");
    titleEl.className = "toast-title";
    titleEl.textContent = title;
    const msgEl = document.createElement("span");
    msgEl.textContent = message;
    body.append(titleEl, msgEl);

    const closeBtn = document.createElement("button");
    closeBtn.className = "toast-close";
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", "Dismiss");
    closeBtn.textContent = "×";
    closeBtn.addEventListener("click", () => toast.remove());

    toast.append(body, closeBtn);
    toastContainer.appendChild(toast);

    if (durationMs > 0) {
      setTimeout(() => {
        if (toast.isConnected) toast.remove();
      }, durationMs);
    }
  }

  function openPhotoModal(url, title, metaText) {
    photoModalImg.src = url;
    photoModalTitle.textContent = title || "Field Verification Photo";
    photoModalMeta.textContent = metaText || "";
    photoModal.classList.remove("hidden");
  }

  function closePhotoModal() {
    photoModal.classList.add("hidden");
    photoModalImg.src = "";
  }

  function openProofModal(ticket) {
    if (!proofModal || !ticket) return;
    const proof = ticket.verification_proof;
    const solvedAt = (proof && proof.otp_verified_at) || ticket.updated_at;
    proofModalTitle.textContent = `${ticket.ticket_code} — Verified Proof`;

    const photoSection = proof
      ? `
        <div class="proof-modal-photo">
          <img src="${escapeHtml(resolveMediaUrl(proof.photo_url))}" alt="Field proof for ${escapeHtml(ticket.ticket_code)}" />
        </div>
      `
      : `<div class="alert alert-info">No field photo attached.</div>`;

    const gpsText = proof
      ? `${Number(proof.latitude).toFixed(5)}, ${Number(proof.longitude).toFixed(5)}${
          proof.accuracy_m ? ` (±${escapeHtml(proof.accuracy_m)}m)` : ""
        }`
      : "—";
    const mapsUrl = proof
      ? `https://www.google.com/maps?q=${encodeURIComponent(`${proof.latitude},${proof.longitude}`)}`
      : "";
    const gpsBadge = proof
      ? proof.gps_source === "nepal_fallback"
        ? `<span class="badge badge-subtle">Nepal Fallback</span>`
        : `<span class="badge badge-teal">Live GPS</span>`
      : "";

    proofModalBody.innerHTML = `
      <div class="proof-modal-grid">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span class="badge badge-solved">✓ OTP Verified</span>
            ${gpsBadge}
          </div>
          <span class="ticket-time">Solved ${escapeHtml(formatTimestamp(solvedAt))}</span>
        </div>

        <div class="proof-modal-meta-grid">
          <div>
            <span class="proof-modal-field-label">Farmer</span>
            <strong>${escapeHtml(ticket.farmer_name)}</strong> (${escapeHtml(ticket.phone_number)})
          </div>
          <div>
            <span class="proof-modal-field-label">Location</span>
            ${escapeHtml(ticket.location)}
          </div>
          <div>
            <span class="proof-modal-field-label">Assigned Assistant</span>
            ${escapeHtml(ticket.assigned_assistant_name || "—")}
          </div>
          <div>
            <span class="proof-modal-field-label">Logged By</span>
            ${escapeHtml(ticket.operator_name || "Operator")} · ${escapeHtml(formatTimestamp(ticket.created_at))}
          </div>
          <div>
            <span class="proof-modal-field-label">GPS Coordinates</span>
            <code>${escapeHtml(gpsText)}</code>
            ${mapsUrl ? `<a class="proof-link" style="margin-left:6px;" href="${escapeHtml(mapsUrl)}" target="_blank" rel="noopener noreferrer">Open Map ↗</a>` : ""}
          </div>
          <div>
            <span class="proof-modal-field-label">Photo Captured</span>
            ${proof ? escapeHtml(formatTimestamp(proof.captured_at)) : "—"}
          </div>
        </div>

        <div class="problem-box" style="margin-bottom:0;">
          <strong style="display:block;font-size:11.5px;text-transform:uppercase;letter-spacing:0.04em;color:var(--text-muted);margin-bottom:3px;">Field Problem</strong>
          ${escapeHtml(ticket.problem_description)}
        </div>

        ${
          ticket.guidance_note
            ? `<div class="guidance-box" style="margin-bottom:0;">
                <strong>Supervisor Guidance Note</strong>
                ${escapeHtml(ticket.guidance_note)}
              </div>`
            : ""
        }

        ${photoSection}
      </div>
    `;
    proofModal.classList.remove("hidden");
  }

  function closeProofModal() {
    if (!proofModal) return;
    proofModal.classList.add("hidden");
    proofModalBody.innerHTML = "";
  }

  function openSigninModal(focusDemo = false) {
    if (!signinModal) return;
    showLoginError("");
    signinModal.classList.remove("hidden");
    if (signinDemoSection) {
      signinDemoSection.classList.toggle("demo-highlight", Boolean(focusDemo));
    }
    if (!focusDemo && loginEmail) {
      setTimeout(() => {
        if (typeof loginEmail.focus === "function") loginEmail.focus();
      }, 40);
    }
  }

  function closeSigninModal() {
    if (!signinModal) return;
    signinModal.classList.add("hidden");
    if (signinDemoSection) {
      signinDemoSection.classList.remove("demo-highlight");
    }
  }

  function sortTicketsNewestFirst(tickets) {
    return [...tickets].sort((a, b) => {
      const tA = Date.parse(a.created_at || "") || 0;
      const tB = Date.parse(b.created_at || "") || 0;
      if (tB !== tA) return tB - tA;
      return (b.id || 0) - (a.id || 0);
    });
  }

  function filterSupervisorTickets(tickets, filter, query) {
    const sorted = sortTicketsNewestFirst(tickets);
    const byStatus =
      filter === "ALL" ? sorted : sorted.filter((t) => t.status === filter);
    const q = (query || "").trim().toLowerCase();
    if (!q) return byStatus;
    return byStatus.filter((t) =>
      [t.ticket_code, t.farmer_name, t.phone_number, t.location]
        .filter(Boolean)
        .some((field) => String(field).toLowerCase().includes(q))
    );
  }

  // ---------- Isolated In-Memory Visitor Demo Engine ----------
  const DEMO_PROOF_SVG_URI =
    "data:image/svg+xml;charset=UTF-8," +
    encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 400">
        <defs>
          <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#0D261C"/>
            <stop offset="55%" stop-color="#1D5C3E"/>
            <stop offset="100%" stop-color="#2D7E55"/>
          </linearGradient>
        </defs>
        <rect width="640" height="400" fill="url(#sky)"/>
        <path d="M0 245 Q160 190 320 235 T640 215 L640 400 L0 400 Z" fill="#174A33"/>
        <path d="M0 295 Q180 250 360 290 T640 270 L640 400 L0 400 Z" fill="#1F6343"/>
        <path d="M0 340 Q210 305 420 342 T640 325 L640 400 L0 400 Z" fill="#2A7A53"/>
        <rect x="28" y="28" width="230" height="32" rx="16" fill="rgba(11,31,58,0.72)"/>
        <text x="44" y="49" fill="#99F6E4" font-family="sans-serif" font-size="13" font-weight="700">SAMPLE FIELD PROOF PHOTO</text>
        <text x="28" y="372" fill="rgba(255,255,255,0.85)" font-family="monospace" font-size="13">GPS 26.64420, 87.98690 · Birtamod-3, Jhapa (Demo)</text>
      </svg>`
    );

  function buildDemoStore() {
    const nowMs = Date.now();
    const isoAgo = (minutes) =>
      new Date(nowMs - minutes * 60_000).toISOString();

    const users = [
      {
        id: 901,
        name: "Dr. Ramesh Adhikari (Demo)",
        email: "demo.supervisor@example.com",
        role: "supervisor",
        region: "Bagmati Agriculture Office",
        created_at: isoAgo(1440),
      },
      {
        id: 902,
        name: "Sita Gurung (Demo)",
        email: "demo.operator@example.com",
        role: "operator",
        region: "Central Call Desk, Lalitpur",
        created_at: isoAgo(1320),
      },
      {
        id: 903,
        name: "Bikram Tamang (Demo)",
        email: "demo.assistant@example.com",
        role: "assistant",
        region: "Chitwan & Makwanpur",
        created_at: isoAgo(1200),
      },
    ];

    const tickets = [
      {
        id: 9001,
        ticket_code: "DEMO-1001",
        farmer_name: "Hari Bahadur Magar",
        phone_number: "9841234501",
        location: "Bharatpur-10, Chitwan",
        problem_description:
          "Brown leaf spots spreading rapidly on paddy crop after heavy monsoon rain.",
        status: "OPEN",
        operator_id: 902,
        operator_name: "Sita Gurung (Demo)",
        supervisor_id: null,
        supervisor_name: null,
        guidance_note: null,
        assigned_assistant_id: null,
        assigned_assistant_name: null,
        assigned_assistant_region: null,
        created_at: isoAgo(95),
        updated_at: isoAgo(95),
        verification_proof: null,
      },
      {
        id: 9002,
        ticket_code: "DEMO-1002",
        farmer_name: "Sunita Devi Tharu",
        phone_number: "9812345602",
        location: "Pokhara-17, Kaski",
        problem_description:
          "Fall armyworm larvae spotted inside maize whorls across 3 ropani.",
        status: "OPEN",
        operator_id: 902,
        operator_name: "Sita Gurung (Demo)",
        supervisor_id: null,
        supervisor_name: null,
        guidance_note: null,
        assigned_assistant_id: null,
        assigned_assistant_name: null,
        assigned_assistant_region: null,
        created_at: isoAgo(42),
        updated_at: isoAgo(42),
        verification_proof: null,
      },
      {
        id: 9003,
        ticket_code: "DEMO-1003",
        farmer_name: "Gita Devi Yadav",
        phone_number: "9855012345",
        location: "Hetauda-4, Makwanpur",
        problem_description:
          "Tomato leaves curling and yellowing inside bamboo tunnel greenhouse.",
        status: "ASSIGNED",
        operator_id: 902,
        operator_name: "Sita Gurung (Demo)",
        supervisor_id: 901,
        supervisor_name: "Dr. Ramesh Adhikari (Demo)",
        guidance_note:
          "Check underside of leaves for whiteflies. Recommend neem oil bio-spray (3ml/L water) and inspect soil drainage.",
        assigned_assistant_id: 903,
        assigned_assistant_name: "Bikram Tamang (Demo)",
        assigned_assistant_region: "Chitwan & Makwanpur",
        created_at: isoAgo(180),
        updated_at: isoAgo(70),
        verification_proof: null,
      },
      {
        id: 9004,
        ticket_code: "DEMO-1004",
        farmer_name: "Prakash Rai",
        phone_number: "9842098765",
        location: "Birtamod-3, Jhapa",
        problem_description:
          "Early damping-off symptoms observed in rice nursery beds near irrigation channel.",
        status: "VERIFIED_SOLVED",
        operator_id: 902,
        operator_name: "Sita Gurung (Demo)",
        supervisor_id: 901,
        supervisor_name: "Dr. Ramesh Adhikari (Demo)",
        guidance_note:
          "Improve raised bed drainage and apply Trichoderma bio-fungicide treatment with farmer.",
        assigned_assistant_id: 903,
        assigned_assistant_name: "Bikram Tamang (Demo)",
        assigned_assistant_region: "Chitwan & Makwanpur",
        created_at: isoAgo(360),
        updated_at: isoAgo(210),
        verification_proof: {
          id: 9901,
          ticket_id: 9004,
          assistant_id: 903,
          photo_url: DEMO_PROOF_SVG_URI,
          photo_filename: "sample_field_proof.svg",
          latitude: 26.6442,
          longitude: 87.9869,
          accuracy_m: 14,
          gps_source: "browser",
          captured_at: isoAgo(225),
          otp_sent_at: isoAgo(215),
          otp_expires_at: isoAgo(205),
          otp_verified: true,
          otp_verified_at: isoAgo(210),
          otp_attempts: 0,
        },
      },
    ];

    return {
      users,
      tickets,
      nextUserId: 904,
      nextTicketId: 9005,
      otps: {}, // ticketId -> 4-digit code
    };
  }

  function demoCounts(tickets) {
    return {
      total: tickets.length,
      open: tickets.filter((t) => t.status === "OPEN").length,
      assigned: tickets.filter((t) => t.status === "ASSIGNED").length,
      verified_solved: tickets.filter((t) => t.status === "VERIFIED_SOLVED").length,
    };
  }

  function cloneJson(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  async function handleDemoRequest(path, options = {}) {
    const method = (options.method || "GET").toUpperCase();
    const store = state.demoStore;
    if (!store) {
      throw new Error("Demo session is not active.");
    }

    const cleanPath = path.split("?")[0];
    const readBody = () => {
      if (!options.body || options.body instanceof FormData) return {};
      try {
        return JSON.parse(options.body);
      } catch {
        return {};
      }
    };

    if (cleanPath === "/api/auth/logout" && method === "POST") {
      return { message: "Exited demo mode." };
    }

    if (cleanPath === "/api/users" && method === "GET") {
      return { users: cloneJson(store.users) };
    }

    if (cleanPath === "/api/users/assistants" && method === "GET") {
      return {
        assistants: cloneJson(store.users.filter((u) => u.role === "assistant")),
      };
    }

    if (cleanPath === "/api/users" && method === "POST") {
      const body = readBody();
      const email = String(body.email || "").trim().toLowerCase();
      if (!email || !email.includes("@")) {
        throw new Error("Please enter a valid Gmail address.");
      }
      if (store.users.some((u) => u.email === email)) {
        throw new Error("An account with this email already exists in demo data.");
      }
      const created = {
        id: store.nextUserId++,
        name: String(body.name || "New Staff").trim(),
        email,
        role: body.role === "operator" ? "operator" : "assistant",
        region: String(body.region || "Nepal").trim() || "Nepal",
        created_at: new Date().toISOString(),
      };
      store.users.push(created);
      return {
        user: cloneJson(created),
        message: `[Demo] Added ${created.name} as ${roleLabel(created.role)}.`,
      };
    }

    const delUserMatch = cleanPath.match(/^\/api\/users\/(\d+)$/);
    if (delUserMatch && method === "DELETE") {
      const userId = Number(delUserMatch[1]);
      if (state.user && userId === state.user.id) {
        throw new Error("You cannot delete your own Supervisor account.");
      }
      const idx = store.users.findIndex((u) => u.id === userId);
      if (idx === -1) throw new Error("Staff account not found.");
      const linked = store.tickets.some(
        (t) => t.operator_id === userId || t.supervisor_id === userId || t.assigned_assistant_id === userId
      );
      if (linked) {
        throw new Error(
          `Cannot remove ${store.users[idx].name}: linked to sample tickets in Demo Mode.`
        );
      }
      const [removed] = store.users.splice(idx, 1);
      return { message: `[Demo] Removed ${removed.name}.` };
    }

    if (cleanPath === "/api/tickets" && method === "GET") {
      const list =
        state.user && state.user.role === "assistant"
          ? store.tickets.filter((t) => t.assigned_assistant_id === state.user.id)
          : store.tickets;
      return { tickets: cloneJson(list), counts: demoCounts(list) };
    }

    if (cleanPath === "/api/tickets" && method === "POST") {
      const body = readBody();
      const id = store.nextTicketId++;
      const now = new Date().toISOString();
      const ticket = {
        id,
        ticket_code: `DEMO-${id - 8000}`,
        farmer_name: String(body.farmer_name || "").trim(),
        phone_number: String(body.phone_number || "").replace(/\D/g, ""),
        location: String(body.location || "").trim(),
        problem_description: String(body.problem_description || "").trim(),
        status: "OPEN",
        operator_id: state.user.id,
        operator_name: state.user.name,
        supervisor_id: null,
        supervisor_name: null,
        guidance_note: null,
        assigned_assistant_id: null,
        assigned_assistant_name: null,
        assigned_assistant_region: null,
        created_at: now,
        updated_at: now,
        verification_proof: null,
      };
      store.tickets.unshift(ticket);
      return {
        ticket: cloneJson(ticket),
        message: `[Demo] Ticket ${ticket.ticket_code} sent to Supervisor (in-memory only).`,
      };
    }

    const assignMatch = cleanPath.match(/^\/api\/tickets\/(\d+)\/assign$/);
    if (assignMatch && method === "POST") {
      const ticketId = Number(assignMatch[1]);
      const body = readBody();
      const ticket = store.tickets.find((t) => t.id === ticketId);
      const assistant = store.users.find(
        (u) => u.id === Number(body.assigned_assistant_id) && u.role === "assistant"
      );
      if (!ticket || !assistant) throw new Error("Ticket or Field Assistant not found.");
      ticket.supervisor_id = state.user.id;
      ticket.supervisor_name = state.user.name;
      ticket.guidance_note = String(body.guidance_note || "").trim();
      ticket.assigned_assistant_id = assistant.id;
      ticket.assigned_assistant_name = assistant.name;
      ticket.assigned_assistant_region = assistant.region;
      ticket.status = "ASSIGNED";
      ticket.updated_at = new Date().toISOString();
      return {
        ticket: cloneJson(ticket),
        message: `[Demo] Assigned ${ticket.ticket_code} to ${assistant.name} (in-memory only).`,
      };
    }

    const proofMatch = cleanPath.match(/^\/api\/tickets\/(\d+)\/proof$/);
    if (proofMatch && method === "POST") {
      const ticketId = Number(proofMatch[1]);
      const ticket = store.tickets.find((t) => t.id === ticketId);
      if (!ticket) throw new Error("Ticket not found.");
      const fd = options.body;
      const file = fd instanceof FormData ? fd.get("photo") : null;
      const photoUrl =
        file && typeof URL !== "undefined" && URL.createObjectURL
          ? URL.createObjectURL(file)
          : DEMO_PROOF_SVG_URI;
      const lat = fd instanceof FormData ? Number(fd.get("latitude")) : 27.4291;
      const lng = fd instanceof FormData ? Number(fd.get("longitude")) : 85.0297;
      const accuracy = fd instanceof FormData && fd.get("accuracy_m") ? Number(fd.get("accuracy_m")) : 18;
      const source = fd instanceof FormData ? String(fd.get("gps_source") || "nepal_fallback") : "nepal_fallback";
      const capturedAt = fd instanceof FormData ? String(fd.get("captured_at") || new Date().toISOString()) : new Date().toISOString();
      ticket.verification_proof = {
        id: ticketId * 10,
        ticket_id: ticketId,
        assistant_id: state.user.id,
        photo_url: photoUrl,
        photo_filename: file && file.name ? file.name : "demo_photo.jpg",
        latitude: Number.isFinite(lat) ? lat : 27.4291,
        longitude: Number.isFinite(lng) ? lng : 85.0297,
        accuracy_m: Number.isFinite(accuracy) ? accuracy : null,
        gps_source: source,
        captured_at: capturedAt,
        otp_sent_at: null,
        otp_expires_at: null,
        otp_verified: false,
        otp_verified_at: null,
        otp_attempts: 0,
      };
      ticket.updated_at = new Date().toISOString();
      return {
        ticket: cloneJson(ticket),
        message: "[Demo] Photo & GPS proof stored in memory only.",
      };
    }

    const sendOtpMatch = cleanPath.match(/^\/api\/tickets\/(\d+)\/send-otp$/);
    if (sendOtpMatch && method === "POST") {
      const ticketId = Number(sendOtpMatch[1]);
      const ticket = store.tickets.find((t) => t.id === ticketId);
      if (!ticket || !ticket.verification_proof) {
        throw new Error("Step 1 required: capture field photo and GPS before sending OTP.");
      }
      const otp = String(Math.floor(1000 + Math.random() * 9000));
      const now = new Date().toISOString();
      store.otps[ticketId] = otp;
      ticket.verification_proof.otp_sent_at = now;
      ticket.updated_at = now;
      const smsPreview = `[DEMO SMS] KisanLine 12345: Namaste ${ticket.farmer_name}, sample OTP for ${ticket.ticket_code} is ${otp}.`;
      return {
        message: `[Demo] Simulated 4-digit OTP generated for ${ticket.phone_number}.`,
        farmer_phone: ticket.phone_number,
        sms_preview: smsPreview,
        demo_otp: otp,
        expires_in_seconds: 600,
        ticket: cloneJson(ticket),
      };
    }

    const verifyOtpMatch = cleanPath.match(/^\/api\/tickets\/(\d+)\/verify-otp$/);
    if (verifyOtpMatch && method === "POST") {
      const ticketId = Number(verifyOtpMatch[1]);
      const body = readBody();
      const ticket = store.tickets.find((t) => t.id === ticketId);
      if (!ticket || !ticket.verification_proof) {
        throw new Error("No proof captured yet.");
      }
      const expected = store.otps[ticketId];
      if (!expected || String(body.otp_code).trim() !== expected) {
        throw new Error("Invalid demo OTP code. Please enter the 4-digit code shown above.");
      }
      const now = new Date().toISOString();
      ticket.verification_proof.otp_verified = true;
      ticket.verification_proof.otp_verified_at = now;
      ticket.status = "VERIFIED_SOLVED";
      ticket.updated_at = now;
      delete store.otps[ticketId];
      return {
        message: "[Demo] Verified Solved in memory (not saved to live DB).",
        ticket: cloneJson(ticket),
      };
    }

    throw new Error(`Unsupported demo action: ${method} ${cleanPath}`);
  }

  async function apiFetch(path, options = {}) {
    if (state.isDemo) {
      return handleDemoRequest(path, options);
    }

    const headers = new Headers(options.headers || {});
    if (state.token) {
      headers.set("Authorization", `Bearer ${state.token}`);
    }
    if (options.body && !(options.body instanceof FormData) && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }

    const response = await fetch(`${API_BASE}${path}`, {
      ...options,
      headers,
    });

    let data = {};
    try {
      data = await response.json();
    } catch {
      data = {};
    }

    if (response.status === 401 && path !== "/api/auth/login") {
      clearSession();
      renderAuthView();
      throw new Error(data.detail || "Session expired. Please sign in again.");
    }

    if (!response.ok) {
      throw new Error(data.detail || `Request failed (${response.status})`);
    }
    return data;
  }

  function saveSession(token, user) {
    state.token = token;
    state.user = user;
    writeStorage(STORAGE_TOKEN_KEY, token);
    writeStorage(STORAGE_USER_KEY, JSON.stringify(user));
  }

  function clearSession() {
    Object.values(state.drafts).forEach((d) => {
      if (d.previewUrl && d.previewUrl.startsWith("blob:")) {
        URL.revokeObjectURL(d.previewUrl);
      }
    });
    state.token = null;
    state.user = null;
    state.isDemo = false;
    state.demoStore = null;
    state.tickets = [];
    state.assistants = [];
    state.teamMembers = [];
    state.supervisorView = "dispatch";
    state.supervisorFilter = "OPEN";
    state.supervisorSearch = "";
    state.supervisorPage = 1;
    state.lastUpdatedText = null;
    state.isRefreshing = false;
    state.drafts = {};
    state.counts = { total: 0, open: 0, assigned: 0, verified_solved: 0 };
    removeStorage(STORAGE_TOKEN_KEY);
    removeStorage(STORAGE_USER_KEY);
  }

  // ---------- Auth Flow ----------
  function showLoginError(msg) {
    if (!msg) {
      loginError.textContent = "";
      loginError.classList.add("hidden");
      return;
    }
    loginError.textContent = msg;
    loginError.classList.remove("hidden");
  }

  async function enterDemoMode(role) {
    showLoginError("");
    const safeRole = VALID_ROLES.has(role) ? role : "supervisor";
    state.isDemo = true;
    state.token = null;
    state.demoStore = buildDemoStore();
    state.user = {
      ...state.demoStore.users.find((u) => u.role === safeRole),
    };
    state.supervisorView = "dispatch";
    state.supervisorFilter = "OPEN";
    state.supervisorSearch = "";
    state.supervisorPage = 1;
    state.lastUpdatedText = null;
    state.drafts = {};

    showToast(
      "Visitor Demo Mode",
      `Previewing ${roleLabel(safeRole)} dashboard with sample data only.`
    );

    const prefersReduced =
      window.matchMedia &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (prefersReduced) {
      renderAuthView({ animateEnter: false });
    } else {
      loginView.classList.add("is-exiting");
      await new Promise((resolve) => setTimeout(resolve, 260));
      loginView.classList.remove("is-exiting");
      renderAuthView({ animateEnter: true });
    }
  }

  function exitDemoMode() {
    clearSession();
    loginForm.reset();
    showLoginError("");
    renderAuthView();
  }

  async function performLogin(email, password) {
    showLoginError("");
    loginSubmit.disabled = true;
    loginSubmit.textContent = "Signing in...";
    const demoChips = document.querySelectorAll("[data-demo-role]");
    demoChips.forEach((chip) => (chip.disabled = true));
    try {
      // Ensure live sign-in never stays in Demo Mode
      state.isDemo = false;
      state.demoStore = null;
      const data = await apiFetch("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ email, password }),
      });
      saveSession(data.token, data.user);
      showToast("Signed In", `Welcome, ${data.user.name} (${roleLabel(data.user.role)}).`);

      const prefersReduced =
        window.matchMedia &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (prefersReduced) {
        renderAuthView({ animateEnter: false });
      } else {
        loginView.classList.add("is-exiting");
        await new Promise((resolve) => setTimeout(resolve, 260));
        loginView.classList.remove("is-exiting");
        renderAuthView({ animateEnter: true });
      }
    } catch (err) {
      showLoginError(err.message || "Unable to sign in. Check server connection.");
    } finally {
      loginSubmit.disabled = false;
      loginSubmit.textContent = "Sign in to workspace";
      demoChips.forEach((chip) => (chip.disabled = false));
    }
  }

  async function performLogout() {
    if (state.isDemo) {
      exitDemoMode();
      return;
    }
    try {
      if (state.token) {
        await apiFetch("/api/auth/logout", { method: "POST" });
      }
    } catch {
      // Ignore network errors on logout and clear local session anyway
    }
    clearSession();
    loginForm.reset();
    showLoginError("");
    renderAuthView();
  }

  function syncSupervisorNav() {
    if (!supervisorNav) return;
    if (!state.user || state.user.role !== "supervisor") {
      supervisorNav.classList.add("hidden");
      return;
    }
    supervisorNav.classList.remove("hidden");
    supervisorNav.querySelectorAll("[data-sup-view]").forEach((btn) => {
      const isActive = btn.getAttribute("data-sup-view") === state.supervisorView;
      btn.classList.toggle("active", isActive);
    });
  }

  function renderAuthView(options = {}) {
    const hasLiveSession = Boolean(state.token && isValidUser(state.user));
    const hasDemoSession = Boolean(state.isDemo && isValidUser(state.user));
    if (!hasLiveSession && !hasDemoSession) {
      clearSession();
      syncSupervisorNav();
      if (demoModeBanner) demoModeBanner.classList.add("hidden");
      appShell.classList.add("hidden");
      appShell.classList.remove("view-enter");
      loginView.classList.remove("is-exiting");
      loginView.classList.remove("hidden");
      return;
    }

    loginView.classList.add("hidden");
    loginView.classList.remove("is-exiting");
    closeSigninModal();
    appShell.classList.remove("hidden");
    if (demoModeBanner) {
      demoModeBanner.classList.toggle("hidden", !state.isDemo);
    }
    if (signOutBtn) {
      signOutBtn.textContent = state.isDemo ? "Exit Demo" : "Sign Out";
    }
    if (options && options.animateEnter) {
      appShell.classList.remove("view-enter");
      void appShell.offsetWidth;
      appShell.classList.add("view-enter");
    }
    roleBadge.textContent = roleLabel(state.user.role);
    userDisplayName.textContent = state.user.name;
    userDisplayRegion.textContent = state.isDemo ? "Sample data only" : state.user.email;
    syncSupervisorNav();
    loadAndRenderDashboard();
  }

  // ---------- Data Loading ----------
  async function loadAndRenderDashboard(options = {}) {
    if (!state.user) return;
    const isManualRefresh = Boolean(options && options.manualRefresh);
    if (isManualRefresh) {
      state.isRefreshing = true;
      const refreshIcon = document.querySelector("#refresh-btn .btn-icon");
      const refreshBtn = document.getElementById("refresh-btn");
      if (refreshIcon) refreshIcon.classList.add("spinning");
      if (refreshBtn) refreshBtn.disabled = true;
    } else if (!state.tickets.length) {
      dashboardRoot.innerHTML = `<div class="card"><p class="card-subtitle" style="margin:0;">Loading dashboard...</p></div>`;
    }

    try {
      const requests = [apiFetch("/api/tickets")];
      if (state.user.role === "supervisor") {
        requests.push(apiFetch("/api/users/assistants"));
        requests.push(apiFetch("/api/users"));
      }
      const [ticketData, assistantData, usersData] = await Promise.all(requests);
      state.tickets = ticketData.tickets || [];
      state.counts = ticketData.counts || { total: 0, open: 0, assigned: 0, verified_solved: 0 };
      if (assistantData) {
        state.assistants = assistantData.assistants || [];
      }
      if (usersData) {
        state.teamMembers = usersData.users || [];
      }
      if (isManualRefresh) {
        const now = new Date();
        const hh = String(now.getHours()).padStart(2, "0");
        const mm = String(now.getMinutes()).padStart(2, "0");
        const ss = String(now.getSeconds()).padStart(2, "0");
        state.lastUpdatedText = `Updated ${hh}:${mm}:${ss}`;
      }
      state.isRefreshing = false;
      renderDashboard();
    } catch (err) {
      state.isRefreshing = false;
      dashboardRoot.innerHTML = `
        <div class="alert alert-error">
          ${escapeHtml(err.message || "Could not load dashboard data.")}
        </div>
      `;
    }
  }

  const KPI_ICONS = {
    total: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6A19.79 19.79 0 0 1 2.12 4.18 2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.12.9.33 1.77.62 2.6a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.48-1.19a2 2 0 0 1 2.11-.45c.83.29 1.7.5 2.6.62A2 2 0 0 1 22 16.92z"/></svg>`,
    open: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/></svg>`,
    assigned: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>`,
    solved: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/></svg>`,
  };

  function renderStatsHtml(counts, options = {}) {
    if (!options.clickable) {
      return `
        <div class="stats-grid">
          <div class="stat-card">
            <div class="stat-card-top">
              <span class="stat-label">Total Calls</span>
              <span class="stat-icon">${KPI_ICONS.total}</span>
            </div>
            <span class="stat-value">${counts.total}</span>
          </div>
          <div class="stat-card">
            <div class="stat-card-top">
              <span class="stat-label">Open Queue</span>
              <span class="stat-icon stat-icon-amber">${KPI_ICONS.open}</span>
            </div>
            <span class="stat-value">${counts.open}</span>
          </div>
          <div class="stat-card">
            <div class="stat-card-top">
              <span class="stat-label">Assigned</span>
              <span class="stat-icon">${KPI_ICONS.assigned}</span>
            </div>
            <span class="stat-value">${counts.assigned}</span>
          </div>
          <div class="stat-card stat-card-accent">
            <div class="stat-card-top">
              <span class="stat-label">Verified Solved</span>
              <span class="stat-icon stat-icon-bright">${KPI_ICONS.solved}</span>
            </div>
            <span class="stat-value">${counts.verified_solved}</span>
          </div>
        </div>
      `;
    }

    const activeFilter = options.activeFilter || "OPEN";
    const cards = [
      { key: "ALL", label: "Total Calls", value: counts.total, icon: KPI_ICONS.total, iconClass: "", accent: false },
      { key: "OPEN", label: "Open Queue", value: counts.open, icon: KPI_ICONS.open, iconClass: "stat-icon-amber", accent: false },
      { key: "ASSIGNED", label: "Assigned", value: counts.assigned, icon: KPI_ICONS.assigned, iconClass: "", accent: false },
      { key: "VERIFIED_SOLVED", label: "Verified Solved", value: counts.verified_solved, icon: KPI_ICONS.solved, iconClass: "stat-icon-bright", accent: true },
    ];

    return `
      <div class="stats-grid">
        ${cards
          .map(
            (card) => `
            <button
              type="button"
              class="stat-card stat-card-btn ${card.accent ? "stat-card-accent" : ""} ${
                activeFilter === card.key ? "stat-card-active" : ""
              }"
              data-stat-filter="${card.key}"
              aria-pressed="${activeFilter === card.key ? "true" : "false"}"
            >
              <div class="stat-card-top">
                <span class="stat-label">${card.label}</span>
                <span class="stat-icon ${card.iconClass}">${card.icon}</span>
              </div>
              <span class="stat-value">${card.value}</span>
            </button>
          `
          )
          .join("")}
      </div>
    `;
  }

  function renderProgressBarHtml(counts) {
    const total = counts.total || 0;
    const openPct = total ? (counts.open / total) * 100 : 0;
    const assignedPct = total ? (counts.assigned / total) * 100 : 0;
    const solvedPct = total ? (counts.verified_solved / total) * 100 : 0;
    const solvedRounded = total ? Math.round(solvedPct) : 0;

    return `
      <section class="progress-card" aria-label="Ticket progress">
        <div class="progress-header">
          <span class="progress-title">Ticket progress</span>
          <span class="progress-percent">${solvedRounded}% verified solved</span>
        </div>
        <div class="progress-track" role="progressbar" aria-valuenow="${solvedRounded}" aria-valuemin="0" aria-valuemax="100">
          <div class="progress-seg progress-seg-open" style="width:${openPct.toFixed(2)}%;" title="Open: ${counts.open}"></div>
          <div class="progress-seg progress-seg-assigned" style="width:${assignedPct.toFixed(2)}%;" title="Assigned: ${counts.assigned}"></div>
          <div class="progress-seg progress-seg-solved" style="width:${solvedPct.toFixed(2)}%;" title="Verified Solved: ${counts.verified_solved}"></div>
        </div>
        <div class="progress-legend">
          <span class="legend-item"><span class="legend-swatch legend-swatch-open"></span>Open (${counts.open})</span>
          <span class="legend-item"><span class="legend-swatch legend-swatch-assigned"></span>Assigned (${counts.assigned})</span>
          <span class="legend-item"><span class="legend-swatch legend-swatch-solved"></span>Verified Solved (${counts.verified_solved})</span>
        </div>
      </section>
    `;
  }

  function renderProofSummaryHtml(ticket) {
    const proof = ticket.verification_proof;
    if (!proof) return "";
    const imgUrl = resolveMediaUrl(proof.photo_url);
    const gpsLabel = `${Number(proof.latitude).toFixed(5)}, ${Number(proof.longitude).toFixed(5)}`;
    const mapsUrl = `https://www.google.com/maps?q=${encodeURIComponent(
      `${proof.latitude},${proof.longitude}`
    )}`;
    const sourceBadge =
      proof.gps_source === "nepal_fallback"
        ? `<span class="badge badge-subtle">Nepal Fallback GPS</span>`
        : `<span class="badge badge-teal">Live GPS</span>`;
    const otpBadge = proof.otp_verified
      ? `<span class="badge badge-solved">✓ OTP Verified</span>`
      : `<span class="badge badge-open">Pending Farmer OTP</span>`;

    const metaText = `${ticket.ticket_code} · GPS: ${gpsLabel} · Captured: ${formatTimestamp(
      proof.captured_at
    )}`;

    return `
      <div class="proof-summary">
        <button
          type="button"
          class="proof-thumb-btn"
          data-open-photo="${escapeHtml(imgUrl)}"
          data-photo-title="${escapeHtml(`${ticket.ticket_code} — ${ticket.farmer_name}`)}"
          data-photo-meta="${escapeHtml(metaText)}"
          title="Click to enlarge photo"
        >
          <img src="${escapeHtml(imgUrl)}" alt="Field proof for ${escapeHtml(ticket.ticket_code)}" />
        </button>
        <div class="proof-details">
          <div class="proof-detail-row">
            <strong>Field Verification Proof</strong>
            ${otpBadge}
            ${sourceBadge}
          </div>
          <div class="proof-detail-row">
            <span><span class="meta-label">GPS:</span> <code>${escapeHtml(gpsLabel)}</code>${
              proof.accuracy_m ? ` (±${escapeHtml(proof.accuracy_m)}m)` : ""
            }</span>
            <a class="proof-link" href="${escapeHtml(mapsUrl)}" target="_blank" rel="noopener noreferrer">Open Map ↗</a>
          </div>
          <div class="proof-detail-row">
            <span><span class="meta-label">Captured:</span> ${escapeHtml(
              formatTimestamp(proof.captured_at)
            )}</span>
            ${
              proof.otp_verified_at
                ? `<span><span class="meta-label">OTP Verified:</span> ${escapeHtml(
                    formatTimestamp(proof.otp_verified_at)
                  )}</span>`
                : ""
            }
          </div>
        </div>
      </div>
    `;
  }

  // ---------- Call Operator Dashboard ----------
  function renderOperatorDashboard() {
    const locationOptions = NEPAL_LOCATIONS.map(
      (loc) => `<option value="${escapeHtml(loc)}"></option>`
    ).join("");

    const rowsHtml = state.tickets.length
      ? state.tickets
          .map(
            (t) => `
          <tr>
            <td>
              <span class="ticket-code">${escapeHtml(t.ticket_code)}</span>
              <span class="cell-sub">${escapeHtml(formatTimestamp(t.created_at))}</span>
            </td>
            <td>
              <strong>${escapeHtml(t.farmer_name)}</strong>
              <span class="cell-sub">${escapeHtml(t.phone_number)}</span>
            </td>
            <td>${escapeHtml(t.location)}</td>
            <td class="problem-snippet">${escapeHtml(t.problem_description)}</td>
            <td>
              ${statusBadgeHtml(t)}
              ${
                t.assigned_assistant_name
                  ? `<span class="cell-sub">${escapeHtml(t.assigned_assistant_name)}</span>`
                  : ""
              }
            </td>
          </tr>
        `
          )
          .join("")
      : `<tr><td colspan="5" style="text-align:center;color:var(--text-muted);padding:24px;">No calls logged yet. Use the intake form to log the first 12345 farmer call.</td></tr>`;

    dashboardRoot.innerHTML = `
      <div class="page-header">
        <div>
          <h2>Call Operator Desk</h2>
          <p>Answer incoming 12345 feature phone calls and send tickets directly to the Supervisor.</p>
        </div>
        <button id="refresh-btn" type="button" class="btn btn-outline btn-sm">Refresh</button>
      </div>

      ${renderStatsHtml(state.counts)}

      <div class="two-col-layout">
        <section class="card">
          <h3 class="card-title">Log Farmer Call (12345)</h3>
          <p class="card-subtitle">No smartphone needed for farmers — record their feature phone number for SMS OTP.</p>

          <form id="operator-ticket-form" class="form-stack">
            <div class="field-group">
              <label for="op-farmer-name">Farmer Name</label>
              <input id="op-farmer-name" type="text" placeholder="e.g. Narayan Prasad Poudel" required minlength="2" />
            </div>

            <div class="field-group">
              <label for="op-phone">Feature Phone Number</label>
              <input id="op-phone" type="tel" placeholder="e.g. 9841234567" required minlength="7" />
              <span class="field-hint">Used to send the 4-digit verification OTP after the field visit.</span>
            </div>

            <div class="field-group">
              <label for="op-location">Ward / Location (Nepal)</label>
              <input id="op-location" type="text" list="nepal-locations" placeholder="e.g. Bharatpur-10, Chitwan" required minlength="3" />
              <datalist id="nepal-locations">${locationOptions}</datalist>
            </div>

            <div class="field-group">
              <label for="op-problem">Field Problem</label>
              <textarea id="op-problem" placeholder="Describe the crop issue, pest, disease, or irrigation problem reported by the farmer..." required minlength="5"></textarea>
            </div>

            <div id="op-form-error" class="alert alert-error hidden" role="alert"></div>

            <button id="op-submit-btn" type="submit" class="btn btn-teal btn-block">
              Send Ticket to Supervisor
            </button>
          </form>
        </section>

        <section class="card">
          <h3 class="card-title">Logged Call History</h3>
          <p class="card-subtitle">Live status updates as Supervisors dispatch and Field Assistants verify visits.</p>

          <div class="table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Ticket</th>
                  <th>Farmer</th>
                  <th>Ward / Location</th>
                  <th>Problem</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>${rowsHtml}</tbody>
            </table>
          </div>
        </section>
      </div>
    `;

    document.getElementById("refresh-btn").addEventListener("click", loadAndRenderDashboard);

    const form = document.getElementById("operator-ticket-form");
    const errBox = document.getElementById("op-form-error");
    const submitBtn = document.getElementById("op-submit-btn");

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      errBox.classList.add("hidden");
      const payload = {
        farmer_name: document.getElementById("op-farmer-name").value.trim(),
        phone_number: document.getElementById("op-phone").value.trim(),
        location: document.getElementById("op-location").value.trim(),
        problem_description: document.getElementById("op-problem").value.trim(),
      };

      submitBtn.disabled = true;
      submitBtn.textContent = "Sending...";
      try {
        const res = await apiFetch("/api/tickets", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        showToast("Ticket Dispatched", res.message);
        form.reset();
        await loadAndRenderDashboard();
      } catch (err) {
        errBox.textContent = err.message || "Could not create ticket.";
        errBox.classList.remove("hidden");
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = "Send Ticket to Supervisor";
      }
    });
  }

  // ---------- Supervisor Dashboard ----------
  function renderSupervisorAssignForm(ticket, isReassign = false) {
    const options = state.assistants
      .map(
        (a) =>
          `<option value="${a.id}" ${
            ticket.assigned_assistant_id === a.id ? "selected" : ""
          }>${escapeHtml(a.name)} (${escapeHtml(a.region)})</option>`
      )
      .join("");

    return `
      <form class="assign-form form-stack" data-ticket-id="${ticket.id}">
        <div class="assign-row">
          <div class="field-group">
            <label for="guidance-${ticket.id}">Guidance / Solution Note</label>
            <input
              id="guidance-${ticket.id}"
              name="guidance_note"
              type="text"
              value="${escapeHtml(ticket.guidance_note || "")}"
              placeholder="e.g. Inspect leaf undersides and advise neem bio-spray (3ml/L)."
              required
              minlength="3"
            />
          </div>
          <div class="field-group">
            <label for="assistant-${ticket.id}">Local Field Assistant</label>
            <select id="assistant-${ticket.id}" name="assigned_assistant_id" required>
              ${options}
            </select>
          </div>
          <button type="submit" class="btn btn-teal">
            ${isReassign ? "Update Dispatch" : "Assign Visit"}
          </button>
        </div>
      </form>
    `;
  }

  function renderManageTeamHtml() {
    const staffRows = state.teamMembers.length
      ? state.teamMembers
          .map((m) => {
            const isSelf = state.user && m.id === state.user.id;
            return `
          <tr>
            <td>
              <strong>${escapeHtml(m.name)}</strong>
              <span class="cell-sub">${escapeHtml(m.region || "Nepal")}</span>
            </td>
            <td><code>${escapeHtml(m.email)}</code></td>
            <td>
              <span class="role-tag role-tag-${escapeHtml(m.role)}">${escapeHtml(roleLabel(m.role))}</span>
            </td>
            <td class="cell-sub">${escapeHtml(formatTimestamp(m.created_at))}</td>
            <td>
              ${
                isSelf
                  ? `<span class="cell-sub">Current</span>`
                  : `<button
                      type="button"
                      class="btn btn-danger-outline"
                      data-remove-user="${m.id}"
                      data-remove-user-name="${escapeHtml(m.name)}"
                      data-remove-user-email="${escapeHtml(m.email)}"
                    >Remove</button>`
              }
            </td>
          </tr>
        `;
          })
          .join("")
      : `<tr><td colspan="5" style="text-align:center;color:var(--text-muted);padding:20px;">No staff accounts found.</td></tr>`;

    return `
      <section id="manage-staff-section" class="team-section">
        <div class="page-header">
          <div>
            <h2>Manage Staff</h2>
            <p>Assign Call Operator or Local Field Assistant access by Gmail, or remove accounts when needed.</p>
          </div>
          <div class="header-actions">
            <button id="back-to-dispatch-btn" type="button" class="btn btn-outline btn-sm">
              ← Back to Dispatch Board
            </button>
            <button id="refresh-btn" type="button" class="btn btn-outline btn-sm">Refresh Staff</button>
          </div>
        </div>

        <div class="team-grid">
          <div class="card">
            <h3 class="card-title">Assign New Staff Role</h3>
            <p class="card-subtitle">They can immediately sign in with this Gmail and temporary password.</p>

            <form id="create-user-form" class="form-stack">
              <div class="field-group">
                <label for="staff-name">Full Name</label>
                <input id="staff-name" name="name" type="text" placeholder="e.g. Mina Thapa" required minlength="2" />
              </div>

              <div class="field-group">
                <label for="staff-email">Gmail</label>
                <input id="staff-email" name="email" type="email" placeholder="e.g. mina.thapa@gmail.com" required />
              </div>

              <div class="field-group">
                <label for="staff-password">Temporary Password</label>
                <input id="staff-password" name="password" type="password" placeholder="Minimum 4 characters" required minlength="4" />
              </div>

              <div class="field-group">
                <label for="staff-role">Role</label>
                <select id="staff-role" name="role" required>
                  <option value="assistant">Local Field Assistant</option>
                  <option value="operator">Call Operator</option>
                </select>
              </div>

              <div class="field-group">
                <label for="staff-region">District / Region <span class="field-hint">(optional)</span></label>
                <input id="staff-region" name="region" type="text" placeholder="e.g. Kaski & Gandaki" />
              </div>

              <div id="team-form-error" class="alert alert-error hidden" role="alert"></div>

              <button id="create-user-btn" type="submit" class="btn btn-primary btn-block">
                Assign Role
              </button>
            </form>
          </div>

          <div class="card">
            <h3 class="card-title">Assigned Staff (${state.teamMembers.length})</h3>
            <p class="card-subtitle">Active accounts authorized to access KisanLine 12345.</p>

            <div class="table-wrap">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Gmail</th>
                    <th>Role</th>
                    <th>Added</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>${staffRows}</tbody>
              </table>
            </div>
          </div>
        </div>
      </section>
    `;
  }

  function setSupervisorView(view) {
    state.supervisorView = view === "staff" ? "staff" : "dispatch";
    syncSupervisorNav();
    if (state.user && state.user.role === "supervisor") {
      renderSupervisorDashboard();
      window.scrollTo({ top: 0, behavior: "instant" });
    }
  }

  function renderSupervisorDashboard() {
    syncSupervisorNav();

    // Separate Manage Staff view — Dispatch Board is completely hidden
    if (state.supervisorView === "staff") {
      dashboardRoot.innerHTML = renderManageTeamHtml();

      document.getElementById("back-to-dispatch-btn").addEventListener("click", () => {
        setSupervisorView("dispatch");
      });
      document.getElementById("refresh-btn").addEventListener("click", loadAndRenderDashboard);

      const createUserForm = document.getElementById("create-user-form");
      const teamFormError = document.getElementById("team-form-error");
      const createUserBtn = document.getElementById("create-user-btn");
      if (createUserForm) {
        createUserForm.addEventListener("submit", async (event) => {
          event.preventDefault();
          teamFormError.classList.add("hidden");
          const payload = {
            name: createUserForm.elements.name.value.trim(),
            email: createUserForm.elements.email.value.trim().toLowerCase(),
            password: createUserForm.elements.password.value,
            role: createUserForm.elements.role.value,
            region: createUserForm.elements.region.value.trim() || "Nepal",
          };
          if (!payload.name || !payload.email || payload.password.length < 4) {
            teamFormError.textContent = "Enter name, valid Gmail, and a password (min 4 characters).";
            teamFormError.classList.remove("hidden");
            return;
          }
          createUserBtn.disabled = true;
          createUserBtn.textContent = "Assigning...";
          try {
            const res = await apiFetch("/api/users", {
              method: "POST",
              body: JSON.stringify(payload),
            });
            showToast("Role Assigned", res.message);
            createUserForm.reset();
            await loadAndRenderDashboard();
          } catch (err) {
            teamFormError.textContent = err.message || "Could not create user account.";
            teamFormError.classList.remove("hidden");
            createUserBtn.disabled = false;
            createUserBtn.textContent = "Assign Role";
          }
        });
      }

      dashboardRoot.querySelectorAll("[data-remove-user]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const userId = btn.getAttribute("data-remove-user");
          const name = btn.getAttribute("data-remove-user-name") || "this user";
          const email = btn.getAttribute("data-remove-user-email") || "";
          const confirmed = window.confirm(
            `Remove ${name} (${email}) and revoke their access to KisanLine 12345?`
          );
          if (!confirmed) return;

          btn.disabled = true;
          btn.textContent = "Removing...";
          try {
            const res = await apiFetch(`/api/users/${userId}`, {
              method: "DELETE",
            });
            showToast("Access Revoked", res.message);
            await loadAndRenderDashboard();
          } catch (err) {
            showToast("Cannot Remove Staff", err.message, "error", 6500);
            btn.disabled = false;
            btn.textContent = "Remove";
          }
        });
      });

      return;
    }

    // Default Dispatch Board view — Manage Staff is completely hidden
    const filter = state.supervisorFilter;

    const usersIconSvg = `
      <svg class="btn-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
        <circle cx="9" cy="7" r="4" />
        <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
        <path d="M16 3.13a4 4 0 0 1 0 7.75" />
      </svg>
    `;

    const refreshIconSvg = `
      <svg class="btn-icon ${state.isRefreshing ? "spinning" : ""}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M21 12a9 9 0 1 1-2.64-6.36" />
        <polyline points="21 3 21 9 15 9" />
      </svg>
    `;

    const searchIconSvg = `
      <svg class="search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <circle cx="11" cy="11" r="8" />
        <line x1="21" y1="21" x2="16.65" y2="16.65" />
      </svg>
    `;

    dashboardRoot.innerHTML = `
      <div class="page-header">
        <div>
          <h2>Supervisor Dispatch Board</h2>
          <p>Review incoming farmer tickets, add concise guidance notes, assign Field Assistants, and verify field proof.</p>
        </div>
        <div class="header-actions">
          <span class="live-indicator" title="Live status">
            <span class="live-dot" aria-hidden="true"></span>
            <span id="live-status-text">${escapeHtml(state.lastUpdatedText || "Live")}</span>
          </span>
          <button id="open-staff-btn" type="button" class="btn btn-outline btn-sm">
            ${usersIconSvg}
            Manage Staff
          </button>
          <button id="refresh-btn" type="button" class="btn btn-outline btn-sm" ${state.isRefreshing ? "disabled" : ""}>
            ${refreshIconSvg}
            Refresh Live Status
          </button>
        </div>
      </div>

      ${renderStatsHtml(state.counts, { clickable: true, activeFilter: filter })}

      ${renderProgressBarHtml(state.counts)}

      <div class="filter-toolbar">
        <div class="filter-bar">
          ${[
            ["ALL", `All (${state.counts.total})`],
            ["OPEN", `Open (${state.counts.open})`],
            ["ASSIGNED", `Assigned (${state.counts.assigned})`],
            ["VERIFIED_SOLVED", `Verified Solved (${state.counts.verified_solved})`],
          ]
            .map(
              ([val, label]) => `
              <button type="button" class="filter-chip ${
                filter === val ? "active" : ""
              }" data-filter="${val}">${label}</button>
            `
            )
            .join("")}
        </div>

        <div class="search-box">
          ${searchIconSvg}
          <input
            id="supervisor-search-input"
            type="search"
            placeholder="Search ID, farmer, phone, or location..."
            value="${escapeHtml(state.supervisorSearch)}"
            aria-label="Search tickets"
          />
          <button
            id="supervisor-search-clear"
            type="button"
            class="search-clear-btn ${state.supervisorSearch ? "" : "hidden"}"
            aria-label="Clear search"
          >×</button>
        </div>
      </div>

      <div id="supervisor-results-region"></div>
    `;

    function renderTicketCardHtml(t) {
      const cardTone =
        t.status === "VERIFIED_SOLVED"
          ? "ticket-card-solved"
          : t.status === "ASSIGNED"
          ? "ticket-card-assigned"
          : "ticket-card-open";

      return `
        <article class="ticket-card ${cardTone}">
          <div class="ticket-head">
            <div class="ticket-id-group">
              <span class="ticket-code">${escapeHtml(t.ticket_code)}</span>
              ${statusBadgeHtml(t)}
            </div>
            <span class="ticket-time">Logged ${escapeHtml(formatTimestamp(t.created_at))}</span>
          </div>

          <div class="ticket-farmer-row">
            <span class="meta-item"><span class="meta-label">Farmer:</span> <strong>${escapeHtml(t.farmer_name)}</strong></span>
            <span class="meta-item"><span class="meta-label">Phone:</span> <code>${escapeHtml(t.phone_number)}</code></span>
            <span class="meta-item"><span class="meta-label">Location:</span> ${escapeHtml(t.location)}</span>
          </div>

          <div class="problem-box">${escapeHtml(t.problem_description)}</div>

          ${
            t.guidance_note
              ? `<div class="guidance-box">
                  <strong>Supervisor Guidance Note</strong>
                  ${escapeHtml(t.guidance_note)}
                </div>`
              : ""
          }

          ${renderProofSummaryHtml(t)}

          ${
            t.status === "OPEN"
              ? `<div class="assign-panel">${renderSupervisorAssignForm(t, false)}</div>`
              : t.status === "ASSIGNED"
              ? `
                <div class="ticket-footer-meta">
                  <span>Assigned to <strong>${escapeHtml(
                    t.assigned_assistant_name || "—"
                  )}</strong> (${escapeHtml(t.assigned_assistant_region || "")})</span>
                  <span>Updated ${escapeHtml(formatTimestamp(t.updated_at))}</span>
                </div>
                <details class="reassign-toggle">
                  <summary>Edit guidance or reassign</summary>
                  <div class="assign-panel">${renderSupervisorAssignForm(t, true)}</div>
                </details>
              `
              : `
                <div class="ticket-footer-meta">
                  <span>Resolved by <strong>${escapeHtml(
                    t.assigned_assistant_name || "—"
                  )}</strong> · Logged by ${escapeHtml(t.operator_name || "Operator")}</span>
                  <span>Closed ${escapeHtml(formatTimestamp(t.updated_at))}</span>
                </div>
              `
          }
        </article>
      `;
    }

    function renderSolvedTableHtml(pageTickets) {
      const rows = pageTickets
        .map((t) => {
          const solvedAt =
            (t.verification_proof && t.verification_proof.otp_verified_at) || t.updated_at;
          return `
            <tr>
              <td><span class="ticket-code">${escapeHtml(t.ticket_code)}</span></td>
              <td>
                <strong>${escapeHtml(t.farmer_name)}</strong>
                <span class="cell-sub">${escapeHtml(t.phone_number)}</span>
              </td>
              <td>${escapeHtml(t.location)}</td>
              <td>${escapeHtml(t.assigned_assistant_name || "—")}</td>
              <td class="cell-sub">${escapeHtml(formatTimestamp(solvedAt))}</td>
              <td>
                <button
                  type="button"
                  class="btn btn-outline btn-sm"
                  data-view-proof="${t.id}"
                >View Proof</button>
              </td>
            </tr>
          `;
        })
        .join("");

      return `
        <div class="card" style="padding:0;overflow:hidden;">
          <div class="table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Ticket ID</th>
                  <th>Farmer</th>
                  <th>Location</th>
                  <th>Assigned Assistant</th>
                  <th>Solved Time</th>
                  <th>Proof</th>
                </tr>
              </thead>
              <tbody>${rows}</tbody>
            </table>
          </div>
        </div>
      `;
    }

    function renderPaginationHtml(totalItems, currentPage, totalPages, startIdx, endIdx) {
      if (totalItems === 0) return "";
      return `
        <div class="pagination-bar">
          <span class="pagination-info">
            Showing <strong>${startIdx + 1}–${endIdx}</strong> of <strong>${totalItems}</strong>
          </span>
          <div class="pagination-controls">
            <button
              type="button"
              class="btn btn-outline btn-sm"
              data-page-nav="prev"
              ${currentPage <= 1 ? "disabled" : ""}
            >Previous</button>
            <span class="pagination-page">Page ${currentPage} of ${totalPages}</span>
            <button
              type="button"
              class="btn btn-outline btn-sm"
              data-page-nav="next"
              ${currentPage >= totalPages ? "disabled" : ""}
            >Next</button>
          </div>
        </div>
      `;
    }

    function renderSupervisorResultsRegion() {
      const container = document.getElementById("supervisor-results-region");
      if (!container) return;

      const filtered = filterSupervisorTickets(
        state.tickets,
        state.supervisorFilter,
        state.supervisorSearch
      );
      const totalItems = filtered.length;
      const totalPages = Math.max(1, Math.ceil(totalItems / SUPERVISOR_PAGE_SIZE));
      if (state.supervisorPage > totalPages) state.supervisorPage = totalPages;
      if (state.supervisorPage < 1) state.supervisorPage = 1;

      const startIdx = (state.supervisorPage - 1) * SUPERVISOR_PAGE_SIZE;
      const endIdx = Math.min(startIdx + SUPERVISOR_PAGE_SIZE, totalItems);
      const pageTickets = filtered.slice(startIdx, endIdx);

      if (!pageTickets.length) {
        container.innerHTML = `
          <div class="empty-state">
            <div class="empty-state-icon" aria-hidden="true">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <polyline points="22 12 16 12 14 15 10 15 8 12 2 12" />
                <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
              </svg>
            </div>
            <strong>Nothing here right now</strong>
            <p>${
              state.supervisorSearch
                ? "No tickets match your search query. Try another Ticket ID, name, phone, or location."
                : "Tickets will appear in this list as their status changes."
            }</p>
          </div>
        `;
        return;
      }

      const contentHtml =
        state.supervisorFilter === "VERIFIED_SOLVED"
          ? renderSolvedTableHtml(pageTickets)
          : `<div class="ticket-list">${pageTickets.map(renderTicketCardHtml).join("")}</div>`;

      container.innerHTML =
        contentHtml +
        renderPaginationHtml(totalItems, state.supervisorPage, totalPages, startIdx, endIdx);

      container.querySelectorAll(".assign-form").forEach((form) => {
        form.addEventListener("submit", async (event) => {
          event.preventDefault();
          const ticketId = form.getAttribute("data-ticket-id");
          const guidanceNote = form.elements.guidance_note.value.trim();
          const assistantId = Number(form.elements.assigned_assistant_id.value);
          const btn = form.querySelector('button[type="submit"]');

          btn.disabled = true;
          const originalText = btn.textContent;
          btn.textContent = "Saving...";
          try {
            const res = await apiFetch(`/api/tickets/${ticketId}/assign`, {
              method: "POST",
              body: JSON.stringify({
                guidance_note: guidanceNote,
                assigned_assistant_id: assistantId,
              }),
            });
            showToast("Ticket Assigned", res.message);
            await loadAndRenderDashboard();
          } catch (err) {
            showToast("Assignment Failed", err.message, "error");
            btn.disabled = false;
            btn.textContent = originalText;
          }
        });
      });

      container.querySelectorAll("[data-view-proof]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const tid = Number(btn.getAttribute("data-view-proof"));
          const ticket = state.tickets.find((item) => item.id === tid);
          if (ticket) openProofModal(ticket);
        });
      });

      container.querySelectorAll("[data-page-nav]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const dir = btn.getAttribute("data-page-nav");
          if (dir === "prev" && state.supervisorPage > 1) state.supervisorPage -= 1;
          if (dir === "next" && state.supervisorPage < totalPages) state.supervisorPage += 1;
          renderSupervisorResultsRegion();
          window.scrollTo({ top: 0, behavior: "smooth" });
        });
      });

      wirePhotoModalButtons();
    }

    renderSupervisorResultsRegion();

    document.getElementById("open-staff-btn").addEventListener("click", () => {
      setSupervisorView("staff");
    });
    document.getElementById("refresh-btn").addEventListener("click", () => {
      loadAndRenderDashboard({ manualRefresh: true });
    });

    dashboardRoot.querySelectorAll("[data-stat-filter]").forEach((card) => {
      card.addEventListener("click", () => {
        state.supervisorFilter = card.getAttribute("data-stat-filter");
        state.supervisorPage = 1;
        renderSupervisorDashboard();
      });
    });

    dashboardRoot.querySelectorAll("[data-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.supervisorFilter = btn.getAttribute("data-filter");
        state.supervisorPage = 1;
        renderSupervisorDashboard();
      });
    });

    const searchInput = document.getElementById("supervisor-search-input");
    const searchClearBtn = document.getElementById("supervisor-search-clear");
    if (searchInput) {
      searchInput.addEventListener("input", () => {
        state.supervisorSearch = searchInput.value;
        state.supervisorPage = 1;
        if (searchClearBtn) {
          searchClearBtn.classList.toggle("hidden", !state.supervisorSearch);
        }
        renderSupervisorResultsRegion();
      });
    }
    if (searchClearBtn) {
      searchClearBtn.addEventListener("click", () => {
        state.supervisorSearch = "";
        state.supervisorPage = 1;
        if (searchInput) {
          searchInput.value = "";
          searchInput.focus();
        }
        searchClearBtn.classList.add("hidden");
        renderSupervisorResultsRegion();
      });
    }
  }

  function wirePhotoModalButtons() {
    dashboardRoot.querySelectorAll("[data-open-photo]").forEach((btn) => {
      btn.addEventListener("click", () => {
        openPhotoModal(
          btn.getAttribute("data-open-photo"),
          btn.getAttribute("data-photo-title"),
          btn.getAttribute("data-photo-meta")
        );
      });
    });
  }

  // ---------- Local Field Assistant Dashboard ----------
  function renderAssistantStatsHtml(counts) {
    return `
      <div class="stats-grid stats-grid-3">
        <div class="stat-card">
          <div class="stat-card-top">
            <span class="stat-label">Assigned Visits</span>
            <span class="stat-icon">${KPI_ICONS.assigned}</span>
          </div>
          <span class="stat-value">${counts.total}</span>
        </div>
        <div class="stat-card">
          <div class="stat-card-top">
            <span class="stat-label">Pending Verification</span>
            <span class="stat-icon stat-icon-amber">${KPI_ICONS.open}</span>
          </div>
          <span class="stat-value">${counts.assigned}</span>
        </div>
        <div class="stat-card stat-card-accent">
          <div class="stat-card-top">
            <span class="stat-label">Verified Solved</span>
            <span class="stat-icon stat-icon-bright">${KPI_ICONS.solved}</span>
          </div>
          <span class="stat-value">${counts.verified_solved}</span>
        </div>
      </div>
    `;
  }

  function renderAssistantDashboard() {
    const cardsHtml = state.tickets.length
      ? state.tickets
          .map((t) => {
            const proof = t.verification_proof;
            const draft = getDraft(t.id);
            const hasSavedProof = Boolean(proof);
            const otpSent = Boolean((proof && proof.otp_sent_at) || draft.demoOtp);

            const activePreviewUrl =
              draft.previewUrl || (proof ? resolveMediaUrl(proof.photo_url) : "");

            const activeGps = draft.gps || (proof
              ? {
                  latitude: proof.latitude,
                  longitude: proof.longitude,
                  accuracy_m: proof.accuracy_m,
                  gps_source: proof.gps_source,
                  captured_at: proof.captured_at,
                }
              : null);

            const cardTone =
              t.status === "VERIFIED_SOLVED"
                ? "ticket-card-solved"
                : "ticket-card-assigned";

            return `
            <article class="ticket-card ${cardTone}" data-assistant-card="${t.id}">
              <div class="ticket-head">
                <div class="ticket-id-group">
                  <span class="ticket-code">${escapeHtml(t.ticket_code)}</span>
                  ${statusBadgeHtml(t)}
                </div>
                <span class="ticket-time">Updated ${escapeHtml(formatTimestamp(t.updated_at))}</span>
              </div>

              <div class="ticket-farmer-row">
                <span class="meta-item"><span class="meta-label">Farmer:</span> <strong>${escapeHtml(t.farmer_name)}</strong></span>
                <span class="meta-item">
                  <span class="meta-label">Phone:</span>
                  <a class="phone-call-link" href="tel:${escapeHtml(t.phone_number)}">${escapeHtml(t.phone_number)}</a>
                </span>
                <span class="meta-item"><span class="meta-label">Location:</span> ${escapeHtml(t.location)}</span>
              </div>

              <div class="problem-box">${escapeHtml(t.problem_description)}</div>

              ${
                t.guidance_note
                  ? `<div class="guidance-box">
                      <strong>Supervisor Guidance Note</strong>
                      ${escapeHtml(t.guidance_note)}
                    </div>`
                  : ""
              }

              ${
                t.status === "VERIFIED_SOLVED"
                  ? renderProofSummaryHtml(t)
                  : `
                  <div class="verify-steps">
                    <!-- Step 1: Photo + GPS + Timestamp -->
                    <div class="step-box ${hasSavedProof && !draft.file ? "step-box-complete" : ""}">
                      <div class="step-header">
                        <h4 class="step-title">Step 1: Live Photo &amp; GPS Proof</h4>
                        ${
                          hasSavedProof
                            ? `<span class="badge badge-solved">Saved</span>`
                            : `<span class="badge badge-subtle">Required</span>`
                        }
                      </div>

                      <div class="photo-preview-wrap">
                        ${
                          activePreviewUrl
                            ? `<img src="${escapeHtml(activePreviewUrl)}" alt="Captured field photo for ${escapeHtml(t.ticket_code)}" />`
                            : `<span>No field photo captured yet.<br />Use your camera to take a live visit photo.</span>`
                        }
                      </div>

                      <input
                        id="photo-input-${t.id}"
                        class="file-input-hidden"
                        type="file"
                        accept="image/*"
                        capture="environment"
                        data-photo-input="${t.id}"
                      />

                      <div class="step-actions-row">
                        <label for="photo-input-${t.id}" class="btn btn-outline btn-sm">
                          ${activePreviewUrl ? "Retake Live Photo" : "Capture Live Photo"}
                        </label>
                        <button
                          type="button"
                          class="btn btn-outline btn-sm"
                          data-gps-btn="${t.id}"
                          data-ticket-location="${escapeHtml(t.location)}"
                        >
                          ${activeGps ? "Refresh GPS" : "Capture GPS"}
                        </button>
                      </div>

                      <div class="gps-readout">
                        ${
                          activeGps
                            ? `
                              <div class="gps-readout-row">
                                <span><strong>GPS:</strong> <code>${Number(activeGps.latitude).toFixed(5)}, ${Number(activeGps.longitude).toFixed(5)}</code></span>
                                <span class="badge ${
                                  activeGps.gps_source === "nepal_fallback"
                                    ? "badge-subtle"
                                    : "badge-teal"
                                }">${
                                  activeGps.gps_source === "nepal_fallback"
                                    ? "Nepal Fallback"
                                    : "Live GPS"
                                }</span>
                              </div>
                              <span class="field-hint">Timestamp: ${escapeHtml(formatTimestamp(activeGps.captured_at))}${
                                activeGps.accuracy_m ? ` · ±${escapeHtml(activeGps.accuracy_m)}m` : ""
                              }</span>
                            `
                            : `<span class="field-hint">GPS not captured yet. Click "Capture GPS" (uses Nepal fallback if unavailable).</span>`
                        }
                      </div>

                      <button
                        type="button"
                        class="btn btn-primary btn-sm btn-block"
                        data-save-proof="${t.id}"
                        data-ticket-location="${escapeHtml(t.location)}"
                        ${!draft.file ? "disabled" : ""}
                      >
                        ${
                          hasSavedProof && !draft.file
                            ? "Photo & GPS Saved"
                            : "Save Photo & GPS Proof"
                        }
                      </button>
                    </div>

                    <!-- Step 2: 4-Digit Farmer OTP -->
                    <div class="step-box ${!hasSavedProof ? "step-box-locked" : ""}">
                      <div class="step-header">
                        <h4 class="step-title">Step 2: Farmer 4-Digit OTP</h4>
                        ${
                          otpSent
                            ? `<span class="badge badge-teal">SMS Sent</span>`
                            : `<span class="badge badge-subtle">Locked</span>`
                        }
                      </div>

                      <p class="field-hint" style="margin:0;">
                        Send a 4-digit SMS code to the farmer's basic feature phone (<strong>${escapeHtml(
                          t.phone_number
                        )}</strong>). Ask the farmer to read it aloud to confirm the issue is solved.
                      </p>

                      <button
                        type="button"
                        class="btn btn-outline btn-sm btn-block"
                        data-send-otp="${t.id}"
                        ${!hasSavedProof ? "disabled" : ""}
                      >
                        ${otpSent ? "Resend 4-Digit OTP to Farmer" : "Send 4-Digit OTP to Farmer"}
                      </button>

                      ${
                        draft.demoOtp
                          ? `<div class="sms-preview-box">
                              <div class="sms-preview-header">
                                <span>Simulated SMS · ${escapeHtml(t.phone_number)}</span>
                                <span class="sms-otp-pill">${escapeHtml(draft.demoOtp)}</span>
                              </div>
                              <div>${escapeHtml(draft.smsPreview || "")}</div>
                            </div>`
                          : proof && proof.otp_sent_at
                          ? `<div class="alert alert-info">OTP previously sent at ${escapeHtml(
                              formatTimestamp(proof.otp_sent_at)
                            )}. Enter the farmer's 4-digit code or resend a new code.</div>`
                          : ""
                      }

                      <form class="otp-verify-form form-stack" data-verify-ticket="${t.id}">
                        <div class="otp-form-row">
                          <input
                            type="text"
                            name="otp_code"
                            class="otp-input"
                            inputmode="numeric"
                            pattern="[0-9]{4}"
                            maxlength="4"
                            placeholder="0000"
                            aria-label="4-digit farmer OTP"
                            ${!hasSavedProof || !otpSent ? "disabled" : ""}
                            required
                          />
                          <button
                            type="submit"
                            class="btn btn-teal"
                            style="flex:1;"
                            ${!hasSavedProof || !otpSent ? "disabled" : ""}
                          >
                            Verified Solved
                          </button>
                        </div>
                        <span class="field-hint" data-otp-error="${t.id}" style="color:var(--danger);"></span>
                      </form>
                    </div>
                  </div>
                `
              }
            </article>
          `;
          })
          .join("")
      : `<div class="empty-state"><strong>No field visits assigned yet</strong>Assigned tickets from the Supervisor will appear here automatically when you refresh.</div>`;

    dashboardRoot.innerHTML = `
      <div class="page-header">
        <div>
          <h2>Local Field Assistant</h2>
          <p>Capture live visit proof (Photo + GPS + Timestamp), then confirm resolution with the farmer's 4-digit SMS OTP.</p>
        </div>
        <button id="refresh-btn" type="button" class="btn btn-outline btn-sm">Refresh Visits</button>
      </div>

      ${renderAssistantStatsHtml(state.counts)}
      <div class="ticket-list">${cardsHtml}</div>
    `;

    document.getElementById("refresh-btn").addEventListener("click", loadAndRenderDashboard);

    // Wire photo input (capture="environment")
    dashboardRoot.querySelectorAll("[data-photo-input]").forEach((input) => {
      input.addEventListener("change", async () => {
        const ticketId = Number(input.getAttribute("data-photo-input"));
        const file = input.files && input.files[0];
        if (!file) return;

        const draft = getDraft(ticketId);
        if (draft.previewUrl && draft.previewUrl.startsWith("blob:")) {
          URL.revokeObjectURL(draft.previewUrl);
        }
        draft.file = file;
        draft.previewUrl = URL.createObjectURL(file);
        renderAssistantDashboard();

        // Automatically capture GPS + timestamp alongside photo if not captured yet
        if (!draft.gps) {
          const ticket = state.tickets.find((item) => item.id === ticketId);
          draft.gps = await requestGpsWithNepalFallback(ticket ? ticket.location : "");
          if (state.user && state.user.role === "assistant") {
            renderAssistantDashboard();
          }
        } else {
          draft.gps.captured_at = new Date().toISOString();
          renderAssistantDashboard();
        }
      });
    });

    // Wire GPS capture / refresh
    dashboardRoot.querySelectorAll("[data-gps-btn]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const ticketId = Number(btn.getAttribute("data-gps-btn"));
        const loc = btn.getAttribute("data-ticket-location") || "";
        btn.disabled = true;
        btn.textContent = "Locating...";
        const gps = await requestGpsWithNepalFallback(loc);
        const draft = getDraft(ticketId);
        draft.gps = gps;
        showToast(
          gps.gps_source === "browser" ? "Live GPS Captured" : "Nepal Fallback GPS Used",
          `${gps.latitude.toFixed(5)}, ${gps.longitude.toFixed(5)}${
            gps.label ? ` (${gps.label})` : ""
          }`
        );
        renderAssistantDashboard();
      });
    });

    // Wire Step 1 upload
    dashboardRoot.querySelectorAll("[data-save-proof]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const ticketId = Number(btn.getAttribute("data-save-proof"));
        const loc = btn.getAttribute("data-ticket-location") || "";
        const draft = getDraft(ticketId);
        if (!draft.file) {
          showToast("Photo Required", "Please capture a live field photo first.", "error");
          return;
        }

        btn.disabled = true;
        btn.textContent = "Saving proof...";
        try {
          if (!draft.gps) {
            draft.gps = await requestGpsWithNepalFallback(loc);
          }
          const formData = new FormData();
          formData.append("photo", draft.file);
          formData.append("latitude", String(draft.gps.latitude));
          formData.append("longitude", String(draft.gps.longitude));
          if (draft.gps.accuracy_m !== null && draft.gps.accuracy_m !== undefined) {
            formData.append("accuracy_m", String(draft.gps.accuracy_m));
          }
          formData.append("gps_source", draft.gps.gps_source || "browser");
          formData.append("captured_at", draft.gps.captured_at || new Date().toISOString());

          const res = await apiFetch(`/api/tickets/${ticketId}/proof`, {
            method: "POST",
            body: formData,
          });

          if (draft.previewUrl && draft.previewUrl.startsWith("blob:")) {
            URL.revokeObjectURL(draft.previewUrl);
          }
          draft.file = null;
          draft.previewUrl = null;
          draft.gps = null;

          const idx = state.tickets.findIndex((item) => item.id === ticketId);
          if (idx !== -1) state.tickets[idx] = res.ticket;
          showToast("Proof Saved", res.message);
          renderAssistantDashboard();
        } catch (err) {
          showToast("Upload Failed", err.message, "error");
          btn.disabled = false;
          btn.textContent = "Save Photo & GPS Proof";
        }
      });
    });

    // Wire Step 2 Send 4-Digit OTP
    dashboardRoot.querySelectorAll("[data-send-otp]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const ticketId = Number(btn.getAttribute("data-send-otp"));
        btn.disabled = true;
        btn.textContent = "Sending SMS...";
        try {
          const res = await apiFetch(`/api/tickets/${ticketId}/send-otp`, {
            method: "POST",
          });
          const draft = getDraft(ticketId);
          draft.demoOtp = res.demo_otp;
          draft.smsPreview = res.sms_preview;

          const idx = state.tickets.findIndex((item) => item.id === ticketId);
          if (idx !== -1) state.tickets[idx] = res.ticket;

          console.info(`[KisanLine Simulated SMS -> ${res.farmer_phone}] ${res.sms_preview}`);
          showToast(
            `Simulated SMS to ${res.farmer_phone}`,
            `Demo OTP Code: ${res.demo_otp} (Read aloud from farmer's basic phone)`,
            "sms",
            12000
          );
          renderAssistantDashboard();
        } catch (err) {
          showToast("SMS Failed", err.message, "error");
          btn.disabled = false;
          btn.textContent = "Send 4-Digit OTP to Farmer";
        }
      });
    });

    // Wire Step 2 Verify OTP
    dashboardRoot.querySelectorAll(".otp-verify-form").forEach((form) => {
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        const ticketId = Number(form.getAttribute("data-verify-ticket"));
        const otpInput = form.elements.otp_code;
        const otpCode = otpInput.value.replace(/\D/g, "").trim();
        const errSpan = dashboardRoot.querySelector(`[data-otp-error="${ticketId}"]`);
        const btn = form.querySelector('button[type="submit"]');

        if (errSpan) errSpan.textContent = "";
        if (!/^\d{4}$/.test(otpCode)) {
          if (errSpan) errSpan.textContent = "Enter the 4-digit code read aloud by the farmer.";
          otpInput.focus();
          return;
        }

        btn.disabled = true;
        btn.textContent = "Verifying...";
        try {
          const res = await apiFetch(`/api/tickets/${ticketId}/verify-otp`, {
            method: "POST",
            body: JSON.stringify({ otp_code: otpCode }),
          });
          delete state.drafts[ticketId];
          showToast("Verified Solved", res.message);
          await loadAndRenderDashboard();
        } catch (err) {
          if (errSpan) errSpan.textContent = err.message || "Invalid OTP code.";
          btn.disabled = false;
          btn.textContent = "Verified Solved";
        }
      });
    });

    wirePhotoModalButtons();
  }

  function renderDashboard() {
    if (state.user.role === "operator") {
      renderOperatorDashboard();
      return;
    }
    if (state.user.role === "supervisor") {
      renderSupervisorDashboard();
      return;
    }
    renderAssistantDashboard();
  }

  // ---------- Event Wiring ----------
  loginForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const email = loginEmail.value.trim();
    const password = loginPassword.value;
    if (!email || !password) {
      showLoginError("Please enter both your email and password.");
      return;
    }
    performLogin(email, password);
  });

  document.querySelectorAll("[data-demo-role]").forEach((chip) => {
    chip.addEventListener("click", () => {
      const role = chip.getAttribute("data-demo-role") || "supervisor";
      enterDemoMode(role);
    });
  });

  if (exitDemoBtn) {
    exitDemoBtn.addEventListener("click", exitDemoMode);
  }

  signOutBtn.addEventListener("click", performLogout);

  if (supervisorNav) {
    supervisorNav.querySelectorAll("[data-sup-view]").forEach((btn) => {
      btn.addEventListener("click", () => {
        setSupervisorView(btn.getAttribute("data-sup-view"));
      });
    });
  }

  photoModal.querySelectorAll("[data-close-modal]").forEach((el) => {
    el.addEventListener("click", closePhotoModal);
  });

  if (proofModal) {
    proofModal.querySelectorAll("[data-close-proof-modal]").forEach((el) => {
      el.addEventListener("click", closeProofModal);
    });
  }

  document.querySelectorAll("[data-open-signin]").forEach((btn) => {
    btn.addEventListener("click", () => openSigninModal(false));
  });

  document.querySelectorAll("[data-open-demo]").forEach((btn) => {
    btn.addEventListener("click", () => openSigninModal(true));
  });

  if (signinModal) {
    signinModal.querySelectorAll("[data-close-signin-modal]").forEach((el) => {
      el.addEventListener("click", closeSigninModal);
    });
  }

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      if (!photoModal.classList.contains("hidden")) closePhotoModal();
      if (proofModal && !proofModal.classList.contains("hidden")) closeProofModal();
      if (signinModal && !signinModal.classList.contains("hidden")) closeSigninModal();
    }
  });

  // ---------- Initial Session Check ----------
  async function bootstrap() {
    if (!state.token || !isValidUser(state.user)) {
      clearSession();
      renderAuthView();
      return;
    }
    try {
      const data = await apiFetch("/api/auth/me");
      if (!isValidUser(data.user)) {
        clearSession();
        renderAuthView();
        return;
      }
      saveSession(state.token, data.user);
      renderAuthView();
    } catch {
      clearSession();
      renderAuthView();
    }
  }

  bootstrap();
})();
