(() => {
  const STORAGE_TOKEN_KEY = "kisanline_token";
  const STORAGE_USER_KEY = "kisanline_user";

  const API_BASE =
    window.location.protocol === "file:" ||
    (window.location.port && window.location.port !== "8000")
      ? "http://127.0.0.1:8000"
      : "";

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
    renderDashboard();
  }

  function renderDashboard() {
    dashboardRoot.innerHTML = `
      <div class="card">
        <h2 class="card-title">${escapeHtml(roleLabel(state.user.role))} Dashboard</h2>
        <p class="card-subtitle">Signed in as ${escapeHtml(state.user.username)} (${escapeHtml(state.user.region)}). Dashboard modules loading in next milestone.</p>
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
      roleBadge.textContent = roleLabel(state.user.role);
      userDisplayName.textContent = state.user.full_name;
      userDisplayRegion.textContent = state.user.region;
    } catch {
      // apiFetch already clears session on 401
    }
  }

  bootstrap();
})();
