const { test, expect } = require("@playwright/test");
const remote = process.env.MLREHAB_PRIVATE_CONFIG_MODE === "remote";
const uid = "11111111-1111-4111-8111-111111111111";
const factor = {
  id: "22222222-2222-4222-8222-222222222222",
  factor_type: "totp",
  status: "verified",
  friendly_name: "MLREHAB",
};
const email = "synthetic@example.invalid";
const newPassword = "SYNTHETIC-only-password-2030";
async function mock(page, options = {}) {
  const state = {
    calls: [],
    mfa: false,
    verified: false,
    revoked: false,
    put: 0,
    global: 0,
    ...options,
  };
  const user = () => ({
    id:
      state.wrongActor && state.mfa
        ? "33333333-3333-4333-8333-333333333333"
        : uid,
    email,
    aud: "authenticated",
    role: "authenticated",
    factors: state.noFactor
      ? []
      : [
          factor,
          ...(state.reserve
            ? [
                {
                  ...factor,
                  id: "44444444-4444-4444-8444-444444444444",
                  friendly_name: "MLREHAB reserva synthetic",
                },
              ]
            : []),
        ],
  });
  const token = (aal) =>
    [
      { alg: "HS256", typ: "JWT" },
      {
        sub: uid,
        aal,
        exp: Math.floor(Date.now() / 1000) + 3600,
        session_id: "55555555-5555-4555-8555-555555555555",
      },
    ]
      .map((v) => Buffer.from(JSON.stringify(v)).toString("base64url"))
      .join(".") + ".c3ludGhldGlj";
  const session = (aal) => ({
    access_token: token(aal),
    refresh_token: "synthetic-recovery-refresh",
    token_type: "bearer",
    expires_in: 3600,
    user: user(),
  });
  await page
    .context()
    .route("https://synthetic.supabase.co/**", async (route) => {
      const request = route.request(),
        u = new URL(request.url()),
        path = u.pathname,
        method = request.method();
      const args = request.postData() ? request.postDataJSON() : null;
      state.calls.push({
        path,
        method,
        query: u.search,
        body: args,
        authorization: request.headers().authorization,
      });
      let body = {},
        status = 200;
      if (path === "/auth/v1/recover") {
        if (state.sendError) {
          status = state.sendError;
          body = {
            code: "email_address_not_authorized",
            message: "private backend diagnostic",
          };
        }
      } else if (path === "/auth/v1/verify") {
        expect(args.type).toBe("recovery");
        expect(args.email).toBe(email);
        if (state.verifyGate) await state.verifyGate;
        if (state.badEmailCode) {
          status = 403;
          body = { code: "otp_expired", message: "Invalid code" };
        } else {
          state.verified = true;
          body = session("aal1");
        }
      } else if (path === "/auth/v1/user") {
        if (method === "PUT") {
          expect(state.mfa).toBe(true);
          expect(state.verified).toBe(true);
          state.put++;
          if (state.writeGate) await state.writeGate;
          if (state.weak && state.put === 1) {
            status = 422;
            body = {
              code: "weak_password",
              message: "private strength diagnostic",
            };
          } else if (state.writeError) {
            status = 503;
            body = { code: "unexpected_failure", message: "Uncertain" };
          } else body = user();
        } else body = user();
      } else if (path.endsWith("/challenge"))
        body = {
          id: "synthetic-challenge",
          expires_at: Math.floor(Date.now() / 1000) + 300,
        };
      else if (path.endsWith("/verify")) {
        if (state.badMfa) {
          status = 422;
          body = { code: "mfa_verification_failed", message: "Invalid TOTP" };
        } else {
          state.mfa = true;
          body = session(state.aal1 ? "aal1" : "aal2");
        }
      } else if (path === "/rest/v1/rpc/clinical_access_check") {
        if (state.accessDenied || (state.revoked && !state.stillValid)) {
          status = 403;
          body = { code: "42501", message: "Denied" };
        } else body = { authorized: true, data_mode: "clinical" };
      } else if (path === "/auth/v1/logout") {
        if (u.searchParams.get("scope") === "global") {
          state.global++;
          if (state.globalError) {
            status = state.globalError;
            body = { code: "bad_jwt", message: "Not acknowledged" };
          } else state.revoked = true;
        }
      } else throw Error("Unexpected API " + path);
      try {
        await route.fulfill({
          status,
          headers: {
            "x-supabase-api-version": "2024-01-01",
            "access-control-expose-headers": "X-Supabase-Api-Version",
          },
          contentType: "application/json",
          body: JSON.stringify(body),
        });
      } catch {}
    });
  return state;
}
async function start(page, send = true) {
  await page.goto("/");
  await page
    .getByRole("button", { name: "He olvidado mi contraseña", exact: true })
    .click();
  await page.locator("#recovery-email").fill(email);
  await page
    .getByRole("button", {
      name: send ? "Enviar código por correo" : "Ya tengo un código",
      exact: true,
    })
    .click();
  await expect(page.locator("#recovery-code-form")).toBeVisible();
}
async function proveMail(page) {
  await page.locator("#recovery-email-code").fill("12345678");
  await page
    .getByRole("button", { name: "Comprobar código del correo", exact: true })
    .click();
}
async function proveMfa(page) {
  await page.locator("#recovery-auth-code").fill("123456");
  await page
    .getByRole("button", { name: "Comprobar autenticador", exact: true })
    .click();
}
async function ready(page, options) {
  const state = await mock(page, options);
  await start(page);
  await proveMail(page);
  await proveMfa(page);
  await expect(page.locator("#recovery-password-form")).toBeVisible();
  return state;
}
async function change(page, password = newPassword, confirmation = password) {
  await page.locator("#recovery-password").fill(password);
  await page.locator("#recovery-password-confirm").fill(confirmation);
  await page
    .getByRole("button", {
      name: "Cambiar contraseña y cerrar sesiones",
      exact: true,
    })
    .click();
}
async function noStorage(page) {
  expect(
    await page.evaluate(() => ({
      local: { ...localStorage },
      session: { ...sessionStorage },
    })),
  ).toEqual({ local: {}, session: {} });
}
test.describe("password recovery", () => {
  test.skip(!remote, "Only independent usual access enables recovery");
  test("email proof plus existing MFA updates only the password, proves global revocation and requires a fresh login", async ({
    page,
  }) => {
    const state = await mock(page);
    await start(page);
    expect(state.calls).toHaveLength(1);
    expect(state.calls[0].path).toBe("/auth/v1/recover");
    await expect(page.locator("#recovery-resend")).toBeDisabled();
    await proveMail(page);
    await expect(page.locator("#recovery-factor-form")).toBeVisible();
    expect(state.calls.some((c) => c.path.startsWith("/rest/"))).toBe(false);
    await expect(page.locator("#recovery-email-code")).toHaveValue("");
    await proveMfa(page);
    await expect(page.locator("#recovery-password-form")).toBeVisible();
    await expect(page.locator("#recovery-auth-code")).toHaveValue("");
    await expect(page.locator("#complete")).toBeHidden();
    await change(page);
    await expect(page.locator("#status")).toContainText(
      "Contraseña actualizada y cierre de sesiones comprobado",
    );
    expect(state.put).toBe(1);
    expect(state.global).toBe(1);
    const put = state.calls.find((c) => c.method === "PUT");
    expect(put.body).toEqual({
      password: newPassword,
      code_challenge: null,
      code_challenge_method: null,
    });
    const global = state.calls.find((c) => c.query === "?scope=global");
    expect(global.authorization).toBe(put.authorization);
    const after = state.calls
      .slice(state.calls.indexOf(global) + 1)
      .find((c) => c.path.endsWith("clinical_access_check"));
    expect(after.authorization).toBe(put.authorization);
    expect(
      state.calls.every(
        (c) =>
          !c.path.startsWith("/rest/") ||
          c.path.endsWith("/clinical_access_check"),
      ),
    ).toBe(true);
    await expect(page.locator("#recovery-password")).toHaveValue("");
    await noStorage(page);
    await page
      .getByRole("button", { name: "Volver al acceso", exact: true })
      .click();
    await expect(page.locator("#login")).toBeVisible();
    await expect(page.locator("#complete")).toBeHidden();
    await noStorage(page);
    expect(new URL(page.url()).search + new URL(page.url()).hash).toBe("");
  });
  for (const sendError of [400, 429, 503])
    test(`mail response ${sendError} does not expose account existence or claim delivery`, async ({
      page,
    }) => {
      const state = await mock(page, { sendError });
      await start(page);
      await expect(page.locator("#status")).toContainText(
        "Si la cuenta existe y el servicio admite el envío",
      );
      await expect(page.locator("#status")).not.toContainText("private");
      expect(state.calls).toHaveLength(1);
      await noStorage(page);
    });
  test("a previously received code can be used without another email and resend has a cooldown", async ({
    page,
  }) => {
    await page.clock.install();
    const state = await mock(page);
    await start(page, false);
    expect(state.calls).toHaveLength(0);
    await page.locator("#recovery-resend").click();
    await expect(page.locator("#recovery-resend")).toBeDisabled();
    expect(state.calls).toHaveLength(1);
    await page.clock.fastForward(61000);
    await expect(page.locator("#recovery-resend")).toBeEnabled();
  });
  test("invalid mail codes cannot reach MFA, update a password, or load a clinical record", async ({
    page,
  }) => {
    const state = await mock(page, { badEmailCode: true });
    await start(page);
    await proveMail(page);
    await expect(page.locator("#status")).toContainText("Código no verificado");
    await expect(page.locator("#recovery-factor-form")).toBeHidden();
    expect(state.put).toBe(0);
    expect(state.calls.some((c) => c.path.startsWith("/rest/"))).toBe(false);
  });
  test("recovery cannot enroll or replace an authenticator when none is verified", async ({
    page,
  }) => {
    const state = await mock(page, { noFactor: true });
    await start(page);
    await proveMail(page);
    await expect(page.locator("#status")).toContainText(
      "Necesitas un autenticador ya verificado",
    );
    await expect(page.locator("#recovery-password-form")).toBeHidden();
    expect(state.calls.some((c) => c.path.includes("/factors"))).toBe(false);
    expect(state.put).toBe(0);
  });
  for (const option of ["badMfa", "aal1", "wrongActor", "accessDenied"])
    test(`${option} cannot enable password change or clinical access`, async ({
      page,
    }) => {
      const state = await mock(page, { [option]: true });
      await start(page);
      await proveMail(page);
      await proveMfa(page);
      await expect(page.locator("#recovery-password-form")).toBeHidden();
      await expect(page.locator("#complete")).toBeHidden();
      expect(state.put).toBe(0);
      await expect(page.locator("#recovery-auth-code")).toHaveValue("");
      await noStorage(page);
    });
  test("an existing reserve factor can be selected without enrollment", async ({
    page,
  }) => {
    const state = await mock(page, { reserve: true });
    await start(page);
    await proveMail(page);
    await expect(page.locator("#recovery-factor")).toBeVisible();
    await page
      .locator("#recovery-factor")
      .selectOption({ label: "Autenticador de reserva" });
    await proveMfa(page);
    await expect(page.locator("#recovery-password-form")).toBeVisible();
    expect(
      state.calls.some((c) =>
        c.path.includes("44444444-4444-4444-8444-444444444444/challenge"),
      ),
    ).toBe(true);
  });
  test("mismatched and oversized passwords clear immediately and never reach the provider", async ({
    page,
  }) => {
    const state = await ready(page);
    await change(page, newPassword, newPassword + "x");
    await expect(page.locator("#status")).toContainText(
      "Las contraseñas deben coincidir",
    );
    expect(state.put).toBe(0);
    await change(page, "界".repeat(30));
    await expect(page.locator("#status")).toContainText(
      "Las contraseñas deben coincidir",
    );
    expect(state.put).toBe(0);
    await expect(page.locator("#recovery-password-confirm")).toHaveValue("");
  });
  test("provider strength rejection retains the recovery phase and clears the attempted password", async ({
    page,
  }) => {
    const state = await ready(page, { weak: true });
    await change(page);
    await expect(page.locator("#status")).toContainText(
      "El servidor ha rechazado la contraseña",
    );
    await expect(page.locator("#recovery-password-form")).toBeVisible();
    expect(state.global).toBe(0);
    await expect(page.locator("#recovery-password")).toHaveValue("");
    await change(page);
    await expect(page.locator("#status")).toContainText(
      "Contraseña actualizada y cierre",
    );
    expect(state.put).toBe(2);
  });
  for (const globalError of [401, 403, 404, 503])
    test(`global logout ${globalError} cannot be mistaken for completed recovery; retry never rewrites the password`, async ({
      page,
    }) => {
      const state = await ready(page, { globalError });
      await change(page);
      await expect(page.locator("#status")).toContainText(
        "falta comprobar el cierre",
      );
      expect(state.put).toBe(1);
      await expect(page.locator("#recovery-close")).toBeVisible();
      state.globalError = 0;
      await page.locator("#recovery-close-retry").click();
      await expect(page.locator("#status")).toContainText(
        "Contraseña actualizada y cierre",
      );
      expect(state.put).toBe(1);
      expect(state.global).toBe(2);
    });
  test("a token still authorized after acknowledged logout blocks completion; retry checks the same token without another logout", async ({
    page,
  }) => {
    const state = await ready(page, { stillValid: true });
    await change(page);
    await expect(page.locator("#status")).toContainText(
      "falta comprobar el cierre",
    );
    state.stillValid = false;
    await page.locator("#recovery-close-retry").click();
    await expect(page.locator("#status")).toContainText(
      "Contraseña actualizada y cierre",
    );
    expect(state.global).toBe(1);
    expect(state.put).toBe(1);
  });
  test("an uncertain password response closes sessions without claiming a confirmed change", async ({
    page,
  }) => {
    const state = await ready(page, { writeError: true });
    await change(page);
    await expect(page.locator("#status")).toContainText(
      "El cambio de contraseña no quedó confirmado",
    );
    expect(state.global).toBe(1);
    await expect(page.locator("#status")).not.toContainText(
      "Contraseña actualizada",
    );
  });
  test("admission is rechecked immediately before the password write", async ({
    page,
  }) => {
    const state = await ready(page);
    state.accessDenied = true;
    await change(page);
    await expect(page.locator("#status")).toContainText(
      "No se pudo completar la recuperación",
    );
    expect(state.put).toBe(0);
    await expect(page.locator("#complete")).toBeHidden();
    await expect(page.locator("#recovery-password")).toHaveValue("");
  });
  test("a stalled password request times out, clears secrets and closes sessions with an uncertain result", async ({
    page,
  }) => {
    await page.clock.install();
    let release;
    const writeGate = new Promise((resolve) => {
      release = resolve;
    });
    const state = await ready(page, { writeGate });
    const request = page.waitForRequest(
      (r) => r.method() === "PUT" && r.url().endsWith("/auth/v1/user"),
    );
    await change(page);
    await request;
    await expect(page.locator("#recovery-cancel")).toBeDisabled();
    await page.clock.fastForward(13000);
    await expect(page.locator("#status")).toContainText(
      "El cambio de contraseña no quedó confirmado",
    );
    release();
    expect(state.put).toBe(1);
    expect(state.global).toBe(1);
    await expect(page.locator("#recovery-password")).toHaveValue("");
    await noStorage(page);
  });
  test("cancellation while mail verification is pending prevents a late response from restoring access", async ({
    page,
  }) => {
    let release;
    const verifyGate = new Promise((resolve) => {
      release = resolve;
    });
    const state = await mock(page, { verifyGate });
    await start(page);
    const request = page.waitForRequest("**/auth/v1/verify");
    await proveMail(page);
    await request;
    await page.locator("#recovery-cancel").click();
    release();
    await expect(page.locator("#login")).toBeVisible();
    await expect(page.locator("#password-recovery")).toBeHidden();
    await expect(page.locator("#complete")).toBeHidden();
    expect(state.put).toBe(0);
    await noStorage(page);
  });
  test("five minutes of inactivity discard the recovery session and all fields", async ({
    page,
  }) => {
    await page.clock.install();
    const state = await ready(page);
    await page.locator("#recovery-password").fill(newPassword);
    await page.clock.fastForward(301000);
    await expect(page.locator("#login")).toBeVisible();
    await expect(page.locator("#recovery-password")).toHaveValue("");
    expect(state.put).toBe(0);
    await noStorage(page);
  });
  test("browser history cannot restore a password draft or recovery session", async ({
    page,
  }) => {
    const state = await ready(page);
    await page.locator("#recovery-password").fill(newPassword);
    await page.evaluate(() =>
      window.dispatchEvent(
        new PageTransitionEvent("pagehide", { persisted: true }),
      ),
    );
    await expect(page.locator("#recovery-password")).toHaveValue("");
    await expect(page.locator("#password-recovery")).toBeHidden();
    await expect(page.locator("#complete")).toBeHidden();
    await page.evaluate(() =>
      window.dispatchEvent(
        new PageTransitionEvent("pageshow", { persisted: true }),
      ),
    );
    await expect(page.locator("#login")).toBeVisible();
    expect(state.put).toBe(0);
    await noStorage(page);
  });
  test("untrusted credential callbacks are scrubbed and never exchanged; a safe recovery fragment opens only the email form", async ({
    page,
  }) => {
    const state = await mock(page);
    await page.goto(
      "/#access_token=SYNTHETIC-TOKEN&refresh_token=SYNTHETIC-REFRESH&type=recovery",
    );
    await expect(page.locator("#login")).toBeVisible();
    expect(page.url()).not.toContain("SYNTHETIC");
    expect(state.calls).toHaveLength(0);
    await page.goto("/#recuperar");
    await expect(page.locator("#recovery-email-form")).toBeVisible();
    expect(new URL(page.url()).hash).toBe("");
    expect(state.calls).toHaveLength(0);
    await noStorage(page);
  });
});
