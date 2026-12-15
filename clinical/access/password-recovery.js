import { remotePractice } from "./practice-configuration.js";
import { createClient } from "@supabase/supabase-js";

const $ = (id) => document.getElementById(id);
const forms = ["email", "code", "factor", "password"];
const uuid = (value) =>
  typeof value === "string" &&
  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const validEmail = (value) =>
  value.length <= 254 && /^\S+@\S+\.\S+$/u.test(value);

export function discardAuthURL() {
  if (
    !/(?:[?#&])(?:access_token|refresh_token|provider_token|provider_refresh_token|token_hash|code|error|error_description)=/.test(
      location.search + location.hash,
    )
  )
    return false;
  history.replaceState(null, "", location.pathname);
  return true;
}

// Recovery grants never open the clinical workspace. No URL tokens, enrollment,
// storage, user metadata authorization or automatic fallback to email-only access.
export function installPasswordRecovery({
  message,
  canStart,
  discardedLink = false,
}) {
  const enabled = remotePractice && document.body.dataset.recovery !== "true";
  if (!enabled) return { reset() {} };
  const requests = new Set();
  const client = createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: {
      persistSession: false,
      autoRefreshToken: true,
      detectSessionInUrl: false,
      storageKey: "mlrehab-password-recovery",
    },
    global: {
      fetch: async (url, options = {}) => {
        const controller = new AbortController();
        const abort = () => controller.abort();
        if (options.signal?.aborted) abort();
        else options.signal?.addEventListener("abort", abort, { once: true });
        requests.add(controller);
        const timer = setTimeout(abort, 12000);
        try {
          return await fetch(url, { ...options, signal: controller.signal });
        } finally {
          clearTimeout(timer);
          requests.delete(controller);
          options.signal?.removeEventListener("abort", abort);
        }
      },
    },
  });
  let phase = "closed",
    epoch = 0,
    busy = false,
    email = "",
    actor = null;
  let mayHaveSession = false,
    cooldown = 0,
    lastActivity = Date.now();
  let pendingToken = null,
    globalAccepted = false,
    changed = false;
  const current = (e) => e === epoch && phase !== "closed";
  function secrets() {
    for (const id of [
      "recovery-email-code",
      "recovery-auth-code",
      "recovery-password",
      "recovery-password-confirm",
    ])
      $(id).value = "";
  }
  function show(next) {
    phase = next;
    $("password-recovery").hidden = next === "closed";
    for (const name of forms)
      $("recovery-" + name + "-form").hidden = name !== next;
    $("recovery-close").hidden = next !== "close";
    $("recovery-close-retry").hidden = next !== "close";
    $("recovery-cancel").disabled = busy;
    $("login").hidden = next !== "closed";
  }
  function reset() {
    epoch++;
    for (const controller of requests) controller.abort();
    phase = "closed";
    busy = false;
    email = "";
    actor = null;
    pendingToken = null;
    mayHaveSession = false;
    globalAccepted = false;
    changed = false;
    secrets();
    $("recovery-email").value = "";
    $("recovery-factor").replaceChildren();
    for (const name of forms)
      $("recovery-" + name + "-fields").disabled = false;
    $("password-recovery").hidden = true;
    $("password-recovery-start").hidden = false;
  }
  async function leave(reason) {
    const revoke = mayHaveSession;
    reset();
    $("login").hidden = true;
    message(reason);
    client.auth.stopAutoRefresh();
    if (revoke)
      await Promise.race([
        client.auth.signOut({ scope: "local" }).catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, 2500)),
      ]);
    location.replace(ACCESS_ORIGIN + "/");
  }
  async function run(expected, work) {
    if (busy || phase !== expected) return;
    const e = epoch;
    busy = true;
    lastActivity = Date.now();
    for (const name of forms) $("recovery-" + name + "-fields").disabled = true;
    // Cancel remains available for read/verification requests, never during a password write.
    $("recovery-cancel").disabled =
      expected === "password" || expected === "close";
    try {
      await work(() => current(e));
    } catch {
      if (current(e))
        message(
          "No se pudo completar la recuperación. Comprueba la conexión o vuelve al acceso.",
        );
    } finally {
      if (current(e)) {
        busy = false;
        for (const name of forms)
          $("recovery-" + name + "-fields").disabled = false;
        $("recovery-cancel").disabled = false;
        $("recovery-close-retry").disabled = false;
        refreshCooldown();
      }
    }
  }
  function refreshCooldown() {
    const seconds = Math.max(0, Math.ceil((cooldown - Date.now()) / 1000));
    $("recovery-resend").disabled = busy || seconds > 0;
    $("recovery-resend").textContent = seconds
      ? `Reenviar código (${seconds} s)`
      : "Reenviar código";
  }
  async function requestCode(ok) {
    cooldown = Date.now() + 60000;
    // Generic response for success, unknown address, rate limits and mail errors.
    // The provider is responsible for sending; no email is asserted as delivered.
    try {
      await client.auth.resetPasswordForEmail(email, {
        redirectTo: ACCESS_ORIGIN + "/#recuperar",
      });
    } catch {}
    if (!ok()) return;
    show("code");
    message(
      "Si la cuenta existe y el servicio admite el envío, recibirás un código por correo. Revisa también el correo no deseado. Si no llega, espera antes de reenviarlo.",
    );
  }
  async function identity(ok) {
    const [{ data: assurance, error: ae }, { data, error }] = await Promise.all(
      [client.auth.mfa.getAuthenticatorAssuranceLevel(), client.auth.getUser()],
    );
    if (!ok()) return false;
    if (
      ae ||
      error ||
      assurance?.currentLevel !== "aal2" ||
      data?.user?.id !== actor ||
      data.user.email?.toLowerCase() !== email
    )
      throw new Error("Unverified recovery identity");
    const access = await client.rpc("clinical_access_check");
    if (!ok()) return false;
    if (access.error || access.data?.authorized !== true)
      throw new Error("Recovery access not admitted");
    return true;
  }
  async function privateRequest(path, token, body) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      return await fetch(SUPABASE_URL + path, {
        method: "POST",
        headers: {
          apikey: SUPABASE_KEY,
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }
  async function closeSessions(ok) {
    try {
      if (!pendingToken) throw new Error();
      if (!globalAccepted) {
        // Check the actual HTTP acknowledgement: the SDK treats 401/403/404 as
        // sign-out success, which cannot prove a global revocation occurred.
        const response = await privateRequest(
          "/auth/v1/logout?scope=global",
          pendingToken,
        );
        if (!ok()) return;
        if (![200, 204].includes(response.status)) throw new Error();
        globalAccepted = true;
      }
      const after = await privateRequest(
        "/rest/v1/rpc/clinical_access_check",
        pendingToken,
        {},
      );
      const result = await after.json();
      if (!ok()) return;
      if (![401, 403].includes(after.status) || result?.code !== "42501")
        throw new Error();
      client.auth.stopAutoRefresh();
      await Promise.race([
        client.auth.signOut({ scope: "local" }).catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, 2500)),
      ]);
      if (!ok()) return;
      pendingToken = null;
      mayHaveSession = false;
      actor = null;
      email = "";
      secrets();
      $("recovery-email").value = "";
      $("recovery-factor").replaceChildren();
      show("done");
      message(
        changed
          ? "Contraseña actualizada y cierre de sesiones comprobado. Vuelve al acceso y entra con la nueva contraseña y tu autenticador."
          : "Sesiones cerradas. El cambio de contraseña no quedó confirmado: vuelve al acceso y comprueba tu contraseña antes de repetir la recuperación.",
      );
    } catch {
      if (ok()) {
        show("close");
        message(
          changed
            ? "La contraseña se ha actualizado, pero falta comprobar el cierre de sesiones. Comprueba la conexión y reinténtalo."
            : "No se pudo confirmar el cambio de contraseña ni el cierre de sesiones. Comprueba la conexión y reintenta el cierre antes de volver al acceso.",
        );
      }
    }
  }
  $("password-recovery-start").addEventListener("click", () => {
    if (!canStart() || phase !== "closed") return;
    epoch++;
    lastActivity = Date.now();
    $("password").value = "";
    $("email").value = "";
    show("email");
    message("Escribe el correo de tu cuenta de MLREHAB.");
  });
  $("recovery-email-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const value = $("recovery-email").value.trim().toLowerCase();
    if (!validEmail(value)) return;
    run("email", async (ok) => {
      email = value;
      if (event.submitter?.id === "recovery-have-code") {
        show("code");
        message(
          "Introduce el código de recuperación que recibiste por correo.",
        );
      } else await requestCode(ok);
    });
  });
  $("recovery-resend").addEventListener("click", () => {
    if (Date.now() >= cooldown) run("code", requestCode);
  });
  $("recovery-code-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const code = $("recovery-email-code").value;
    $("recovery-email-code").value = "";
    if (!/^[0-9]{6,10}$/.test(code)) return;
    run("code", async (ok) => {
      mayHaveSession = true;
      const { data, error } = await client.auth.verifyOtp({
        email,
        token: code,
        type: "recovery",
      });
      if (!ok()) return;
      if (
        error ||
        !uuid(data?.user?.id) ||
        !data.session ||
        data.user.email?.toLowerCase() !== email
      ) {
        message(
          "Código no verificado. Comprueba el correo y el código, o solicita uno nuevo si ha caducado.",
        );
        return;
      }
      actor = data.user.id;
      const factors = await client.auth.mfa.listFactors();
      if (!ok()) return;
      if (factors.error) throw factors.error;
      const verified = factors.data.totp.filter((f) => f.status === "verified");
      if (!verified.length) {
        show("blocked");
        message(
          "Necesitas un autenticador ya verificado para recuperar esta cuenta. Vuelve al acceso y revisa cómo recuperar tu autenticador.",
        );
        return;
      }
      $("recovery-factor").replaceChildren();
      for (const [i, factor] of verified.entries()) {
        const option = document.createElement("option");
        option.value = factor.id;
        option.textContent = factor.friendly_name?.startsWith("MLREHAB reserva")
          ? "Autenticador de reserva"
          : factor.friendly_name || `Autenticador ${i + 1}`;
        $("recovery-factor").append(option);
      }
      $("recovery-factor-label").hidden = $("recovery-factor").hidden =
        verified.length < 2;
      show("factor");
      message(
        "Ahora introduce el código habitual de tu autenticador de MLREHAB.",
      );
    });
  });
  $("recovery-factor").addEventListener("change", () => {
    $("recovery-auth-code").value = "";
  });
  $("recovery-factor-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const code = $("recovery-auth-code").value,
      factorId = $("recovery-factor").value;
    $("recovery-auth-code").value = "";
    if (!/^[0-9]{6}$/.test(code) || !uuid(factorId)) return;
    run("factor", async (ok) => {
      const { error } = await client.auth.mfa.challengeAndVerify({
        factorId,
        code,
      });
      if (!ok()) return;
      if (error) {
        message("Autenticador no verificado. Prueba un código nuevo.");
        return;
      }
      if (!(await identity(ok))) return;
      show("password");
      message("Autenticador comprobado. Elige la nueva contraseña de MLREHAB.");
    });
  });
  $("recovery-password-form").addEventListener("submit", (event) => {
    event.preventDefault();
    let password = $("recovery-password").value,
      confirmation = $("recovery-password-confirm").value;
    secrets();
    if (
      password !== confirmation ||
      [...password].length < 15 ||
      [...password].length > 64 ||
      new TextEncoder().encode(password).length > 72
    ) {
      password = confirmation = null;
      message(
        "Las contraseñas deben coincidir y tener entre 15 y 64 caracteres. Si usas muchos caracteres especiales, elige una frase un poco más corta.",
      );
      return;
    }
    run("password", async (ok) => {
      try {
        if (!(await identity(ok))) return;
        const { data: session, error: sessionError } =
          await client.auth.getSession();
        if (!ok()) return;
        if (
          sessionError ||
          !session.session?.access_token ||
          session.session.user?.id !== actor
        )
          throw new Error();
        pendingToken = session.session.access_token;
        let response;
        try {
          response = await client.auth.updateUser({ password });
        } catch {
          response = { error: { code: "uncertain" } };
        }
        password = confirmation = null;
        if (!ok()) return;
        if (
          response.error &&
          ([400, 422].includes(response.error.status) ||
            [
              "weak_password",
              "same_password",
              "reauthentication_needed",
              "current_password_required",
            ].includes(response.error.code))
        ) {
          pendingToken = null;
          message(
            "El servidor ha rechazado la contraseña. Elige otra que cumpla los requisitos de tu cuenta o revisa la recuperación de acceso.",
          );
          return;
        }
        changed = !response.error && response.data?.user?.id === actor;
        show("close");
        await closeSessions(ok);
      } finally {
        password = confirmation = null;
      }
    });
  });
  $("recovery-close-retry").addEventListener("click", () =>
    run("close", async (ok) => {
      $("recovery-close-retry").disabled = true;
      await closeSessions(ok);
    }),
  );
  $("recovery-cancel").addEventListener("click", () => {
    if (busy && ["password", "close"].includes(phase)) return;
    void leave("Cerrando recuperación…");
  });
  function activity() {
    if (phase === "closed") return;
    if (Date.now() - lastActivity >= 5 * 60 * 1000) {
      if (busy && ["password", "close"].includes(phase)) return;
      void leave("Recuperación cerrada por inactividad.");
    } else lastActivity = Date.now();
  }
  for (const event of ["pointerdown", "keydown"])
    document.addEventListener(event, activity, { passive: true });
  document.addEventListener("visibilitychange", () => {
    if (
      !document.hidden &&
      phase !== "closed" &&
      Date.now() - lastActivity >= 5 * 60 * 1000
    )
      activity();
  });
  setInterval(() => {
    refreshCooldown();
    if (phase !== "closed" && Date.now() - lastActivity >= 5 * 60 * 1000)
      activity();
  }, 1000);
  reset();
  if (discardedLink)
    message(
      "Abre la recuperación de contraseña e introduce el código recibido por correo. Los enlaces con credenciales no se utilizan en MLREHAB.",
    );
  function fromURL() {
    if (discardAuthURL()) return;
    if (location.hash === "#recuperar" && phase === "closed" && canStart()) {
      history.replaceState(null, "", location.pathname);
      $("password-recovery-start").click();
    }
  }
  window.addEventListener("hashchange", fromURL);
  let retired = false;
  window.addEventListener("pagehide", () => {
    if (phase === "closed") return;
    const revoke = mayHaveSession;
    retired = true;
    reset();
    $("login").hidden = true;
    client.auth.stopAutoRefresh();
    if (revoke) void client.auth.signOut({ scope: "local" }).catch(() => {});
  });
  window.addEventListener("pageshow", (event) => {
    if (retired && event.persisted) location.replace(ACCESS_ORIGIN + "/");
  });
  fromURL();
  return { reset };
}
