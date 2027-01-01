(() => {
  const STORAGE_TOKEN_KEY = "kisanline_token";
  const STORAGE_USER_KEY = "kisanline_user";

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
    supervisorView: "dispatch", // "dispatch" | "staff"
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

  async function apiFetch(path, options = {}) {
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
    state.tickets = [];
    state.assistants = [];
    state.teamMembers = [];
    state.supervisorView = "dispatch";
    state.supervisorFilter = "OPEN";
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

  async function performLogin(email, password) {
    showLoginError("");
    loginSubmit.disabled = true;
    loginSubmit.textContent = "Signing in...";
    try {
      const data = await apiFetch("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ email, password }),
      });
      saveSession(data.token, data.user);
      showToast("Signed In", `Welcome, ${data.user.name} (${roleLabel(data.user.role)}).`);
      renderAuthView();
    } catch (err) {
      showLoginError(err.message || "Unable to sign in. Check server connection.");
    } finally {
      loginSubmit.disabled = false;
      loginSubmit.textContent = "Sign In";
    }
  }

  async function performLogout() {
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

  function renderAuthView() {
    if (!state.token || !isValidUser(state.user)) {
      clearSession();
      syncSupervisorNav();
      appShell.classList.add("hidden");
      loginView.classList.remove("hidden");
      return;
    }

    loginView.classList.add("hidden");
    appShell.classList.remove("hidden");
    roleBadge.textContent = roleLabel(state.user.role);
    userDisplayName.textContent = state.user.name;
    userDisplayRegion.textContent = state.user.email;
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

  function renderStatsHtml(counts, options = {}) {
    if (!options.clickable) {
      return `
        <div class="stats-grid">
          <div class="stat-card">
            <span class="stat-label">Total Calls</span>
            <span class="stat-value">${counts.total}</span>
          </div>
          <div class="stat-card">
            <span class="stat-label">Open Queue</span>
            <span class="stat-value">${counts.open}</span>
          </div>
          <div class="stat-card">
            <span class="stat-label">Assigned</span>
            <span class="stat-value">${counts.assigned}</span>
          </div>
          <div class="stat-card stat-card-accent">
            <span class="stat-label">Verified Solved</span>
            <span class="stat-value">${counts.verified_solved}</span>
          </div>
        </div>
      `;
    }

    const activeFilter = options.activeFilter || "OPEN";
    const cards = [
      { key: "ALL", label: "Total Calls", value: counts.total, accent: false },
      { key: "OPEN", label: "Open Queue", value: counts.open, accent: false },
      { key: "ASSIGNED", label: "Assigned", value: counts.assigned, accent: false },
      { key: "VERIFIED_SOLVED", label: "Verified Solved", value: counts.verified_solved, accent: true },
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
              <span class="stat-label">${card.label}</span>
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
      : `<tr><td colspan="5" style="text-align:center;color:#64748B;padding:24px;">No calls logged yet. Use the intake form to log the first 12345 farmer call.</td></tr>`;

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
      : `<tr><td colspan="5" style="text-align:center;color:#64748B;padding:20px;">No staff accounts found.</td></tr>`;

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
    const filteredTickets =
      filter === "ALL"
        ? state.tickets
        : state.tickets.filter((t) => t.status === filter);

    const cardsHtml = filteredTickets.length
      ? filteredTickets
          .map((t) => {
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
          })
          .join("")
      : `
        <div class="empty-state">
          <div class="empty-state-icon" aria-hidden="true">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="22 12 16 12 14 15 10 15 8 12 2 12" />
              <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
            </svg>
          </div>
          <strong>Nothing here right now</strong>
          <p>Tickets will appear in this list as their status changes.</p>
        </div>
      `;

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

      <div class="ticket-list">${cardsHtml}</div>
    `;

    document.getElementById("open-staff-btn").addEventListener("click", () => {
      setSupervisorView("staff");
    });
    document.getElementById("refresh-btn").addEventListener("click", () => {
      loadAndRenderDashboard({ manualRefresh: true });
    });

    dashboardRoot.querySelectorAll("[data-stat-filter]").forEach((card) => {
      card.addEventListener("click", () => {
        state.supervisorFilter = card.getAttribute("data-stat-filter");
        renderSupervisorDashboard();
      });
    });

    dashboardRoot.querySelectorAll("[data-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.supervisorFilter = btn.getAttribute("data-filter");
        renderSupervisorDashboard();
      });
    });

    dashboardRoot.querySelectorAll(".assign-form").forEach((form) => {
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

    wirePhotoModalButtons();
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
      <div class="stats-grid" style="grid-template-columns: repeat(3, 1fr);">
        <div class="stat-card">
          <span class="stat-label">Assigned Visits</span>
          <span class="stat-value">${counts.total}</span>
        </div>
        <div class="stat-card">
          <span class="stat-label">Pending Verification</span>
          <span class="stat-value">${counts.assigned}</span>
        </div>
        <div class="stat-card stat-card-accent">
          <span class="stat-label">Verified Solved</span>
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
                        <span class="field-hint" data-otp-error="${t.id}" style="color:#B91C1C;"></span>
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

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !photoModal.classList.contains("hidden")) {
      closePhotoModal();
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
