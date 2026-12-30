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

  const state = {
    token: localStorage.getItem(STORAGE_TOKEN_KEY) || null,
    user: (() => {
      try {
        const raw = localStorage.getItem(STORAGE_USER_KEY);
        return raw ? JSON.parse(raw) : null;
      } catch {
        return null;
      }
    })(),
    tickets: [],
    counts: { total: 0, open: 0, assigned: 0, verified_solved: 0 },
    assistants: [],
    supervisorFilter: "ALL",
  };

  // ---------- DOM References ----------
  const loginView = document.getElementById("login-view");
  const appShell = document.getElementById("app-shell");
  const loginForm = document.getElementById("login-form");
  const loginUsername = document.getElementById("login-username");
  const loginPassword = document.getElementById("login-password");
  const loginError = document.getElementById("login-error");
  const loginSubmit = document.getElementById("login-submit");
  const signOutBtn = document.getElementById("sign-out-btn");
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
    localStorage.setItem(STORAGE_TOKEN_KEY, token);
    localStorage.setItem(STORAGE_USER_KEY, JSON.stringify(user));
  }

  function clearSession() {
    state.token = null;
    state.user = null;
    state.tickets = [];
    state.assistants = [];
    state.counts = { total: 0, open: 0, assigned: 0, verified_solved: 0 };
    localStorage.removeItem(STORAGE_TOKEN_KEY);
    localStorage.removeItem(STORAGE_USER_KEY);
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

  async function performLogin(username, password) {
    showLoginError("");
    loginSubmit.disabled = true;
    loginSubmit.textContent = "Signing in...";
    try {
      const data = await apiFetch("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ username, password }),
      });
      saveSession(data.token, data.user);
      showToast("Signed In", `Welcome, ${data.user.full_name} (${roleLabel(data.user.role)}).`);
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

  function renderAuthView() {
    if (!state.token || !state.user) {
      appShell.classList.add("hidden");
      loginView.classList.remove("hidden");
      return;
    }

    loginView.classList.add("hidden");
    appShell.classList.remove("hidden");
    roleBadge.textContent = roleLabel(state.user.role);
    userDisplayName.textContent = state.user.full_name;
    userDisplayRegion.textContent = state.user.region;
    loadAndRenderDashboard();
  }

  // ---------- Data Loading ----------
  async function loadAndRenderDashboard() {
    if (!state.user) return;
    dashboardRoot.innerHTML = `<div class="card"><p class="card-subtitle" style="margin:0;">Loading dashboard...</p></div>`;
    try {
      const requests = [apiFetch("/api/tickets")];
      if (state.user.role === "supervisor") {
        requests.push(apiFetch("/api/users/assistants"));
      }
      const [ticketData, assistantData] = await Promise.all(requests);
      state.tickets = ticketData.tickets || [];
      state.counts = ticketData.counts || { total: 0, open: 0, assigned: 0, verified_solved: 0 };
      if (assistantData) {
        state.assistants = assistantData.assistants || [];
      }
      renderDashboard();
    } catch (err) {
      dashboardRoot.innerHTML = `
        <div class="alert alert-error">
          ${escapeHtml(err.message || "Could not load dashboard data.")}
        </div>
      `;
    }
  }

  function renderStatsHtml(counts) {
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
          }>${escapeHtml(a.full_name)} (${escapeHtml(a.region)})</option>`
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

  function renderSupervisorDashboard() {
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
      : `<div class="empty-state"><strong>No tickets in this view</strong>Switch filter tabs or refresh to check incoming 12345 calls.</div>`;

    dashboardRoot.innerHTML = `
      <div class="page-header">
        <div>
          <h2>Supervisor Dispatch Board</h2>
          <p>Review incoming farmer tickets, add concise guidance notes, assign Field Assistants, and verify field proof.</p>
        </div>
        <button id="refresh-btn" type="button" class="btn btn-outline btn-sm">Refresh Live Status</button>
      </div>

      ${renderStatsHtml(state.counts)}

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

    document.getElementById("refresh-btn").addEventListener("click", loadAndRenderDashboard);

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

  function renderDashboard() {
    if (state.user.role === "operator") {
      renderOperatorDashboard();
      return;
    }
    if (state.user.role === "supervisor") {
      renderSupervisorDashboard();
      return;
    }
    // Field Assistant dashboard placeholder (completed in Step 5)
    dashboardRoot.innerHTML = `
      <div class="card">
        <h2 class="card-title">Local Field Assistant Dashboard</h2>
        <p class="card-subtitle">Assigned field visits (${state.tickets.length}) — Photo + GPS + 4-digit Farmer OTP verification module loading in Step 5.</p>
      </div>
    `;
  }

  // ---------- Event Wiring ----------
  loginForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const username = loginUsername.value.trim();
    const password = loginPassword.value;
    if (!username || !password) {
      showLoginError("Please enter both username and password.");
      return;
    }
    performLogin(username, password);
  });

  document.querySelectorAll("[data-demo-user]").forEach((button) => {
    button.addEventListener("click", () => {
      const user = button.getAttribute("data-demo-user");
      const pass = button.getAttribute("data-demo-pass");
      loginUsername.value = user;
      loginPassword.value = pass;
      performLogin(user, pass);
    });
  });

  signOutBtn.addEventListener("click", performLogout);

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
    if (!state.token || !state.user) {
      renderAuthView();
      return;
    }
    renderAuthView();
    try {
      const data = await apiFetch("/api/auth/me");
      state.user = data.user;
      localStorage.setItem(STORAGE_USER_KEY, JSON.stringify(data.user));
      roleBadge.textContent = roleLabel(data.user.role);
      userDisplayName.textContent = data.user.full_name;
      userDisplayRegion.textContent = data.user.region;
    } catch {
      // apiFetch already clears session on 401
    }
  }

  bootstrap();
})();
