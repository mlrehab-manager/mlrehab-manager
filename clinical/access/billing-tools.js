import {
  money,
  PAYMENT_LABELS,
  readBillingProfile,
  readInvoice,
} from "../records/billing.mjs";
import { invoicePdf } from "../records/invoice-pdf.mjs";
import { INVOICE_FONT_FILES } from "../records/invoice-fonts.mjs";
import { hash } from "../records/consents.mjs";
import { isClinicalMode } from "./data-mode.js";
import { getDocument, GlobalWorkerOptions } from "pdfjs-dist";
GlobalWorkerOptions.workerSrc = new URL(
  "./pdf.worker.min.mjs",
  location.href,
).href;
const $ = (id) => document.getElementById(id);
const fields = ["name", "nif", "address", "email", "registration", "series"];
let state = null;
export const hasBillingChanges = () => Boolean(state?.dirty());
export function clearBillingData() {
  state?.clear();
}
function download(bytes, filename) {
  const link = document.createElement("a"),
    url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
export function installBillingTools({ client, run, isAuthorized, message }) {
  let settings = null,
    numbering = null,
    invoiceLayout = null,
    nextNumber = null,
    settingsBaseline = null,
    loadedMonth = null,
    sessions = [],
    invoices = [],
    preview = null,
    previewBytes = null,
    pdfTask = null,
    previewEpoch = 0,
    pendingIssue = null,
    pendingCredit = null,
    creditTarget = null,
    epoch = 0,
    fontBytes = null,
    tableFonts = null;
  const profile = () => ({
    ...Object.fromEntries(
      fields.map((key) => [key, $(`billing-${key}`).value.trim()]),
    ),
    ...(numbering ? { numbering } : {}),
    ...(invoiceLayout ? { invoice_layout: invoiceLayout } : {}),
  });
  const settingsDirty = () =>
    settingsBaseline !== null && JSON.stringify(profile()) !== settingsBaseline;
  const selected = () =>
    [
      ...$("billing-sessions").querySelectorAll(
        'input[type="checkbox"]:checked',
      ),
    ]
      .map((input) => sessions.find((s) => s.appointment_id === input.value))
      .filter(Boolean);
  function invalidatePreview() {
    previewEpoch++;
    preview = previewBytes = null;
    if (pdfTask) {
      void Promise.resolve(pdfTask.destroy()).catch(() => {});
      pdfTask = null;
    }
    $("billing-pdf-preview")
      .querySelectorAll("canvas")
      .forEach((canvas) => {
        canvas.width = canvas.height = 0;
      });
    $("billing-pdf-preview").replaceChildren();
    $("billing-preview-panel").hidden = true;
  }
  async function renderPdf(bytes, version) {
    const viewer = $("billing-pdf-preview");
    const task = getDocument({
      data: bytes.slice(),
      isEvalSupported: false,
      useSystemFonts: false,
    });
    pdfTask = task;
    const document = await task.promise;
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber++) {
      if (version !== previewEpoch || !isAuthorized()) return false;
      const page = await document.getPage(pageNumber),
        normal = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({
        scale: Math.min(
          2,
          Math.max(1, ((viewer.clientWidth - 24) / normal.width) * 1.5),
        ),
      });
      const canvas = window.document.createElement("canvas");
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      canvas.setAttribute("role", "img");
      canvas.setAttribute(
        "aria-label",
        `Página ${pageNumber} de ${document.numPages} del borrador`,
      );
      viewer.append(canvas);
      await page.render({ canvasContext: canvas.getContext("2d"), viewport })
        .promise;
      const text = await page.getTextContent();
      if (version !== previewEpoch || !isAuthorized()) return false;
      const accessible = window.document.createElement("p");
      accessible.className = "sr-only";
      accessible.textContent = text.items
        .map((item) => item.str || "")
        .join(" ");
      viewer.append(accessible);
      page.cleanup();
    }
    return version === previewEpoch;
  }
  function paint() {
    $("billing-issue").disabled = !preview || !previewBytes;
    $("billing-preview").disabled =
      !settings ||
      !selected().length ||
      settingsDirty() ||
      loadedMonth !== $("billing-month").value ||
      Boolean(pendingIssue);
    $("billing-settings-fields").disabled = Boolean(pendingIssue);
    $("billing-selection-fields").disabled = Boolean(pendingIssue);
    $("billing-month").disabled = Boolean(pendingIssue);
    $("billing-load").disabled = Boolean(pendingIssue);
    $("billing-credit-reason").readOnly = Boolean(pendingCredit);
    $("billing-total").textContent = selected().length
      ? `${selected().length} sesiones seleccionadas · Total: ${money(selected().reduce((sum, s) => sum + s.amount_cents, 0))}`
      : "Selecciona las sesiones que quieras facturar.";
    $("billing-next-number").textContent = settingsDirty()
      ? "Guarda los datos fiscales para confirmar el próximo número."
      : nextNumber
        ? `Próxima factura: ${nextNumber}`
        : "";
  }
  function clear() {
    epoch++;
    invalidatePreview();
    settings =
      numbering =
      invoiceLayout =
      nextNumber =
      settingsBaseline =
      loadedMonth =
      pendingIssue =
      pendingCredit =
      creditTarget =
        null;
    sessions = [];
    invoices = [];
    $("billing-settings-form").reset();
    for (const key of fields)
      if (key !== "series") $(`billing-${key}`).value = "";
    $("billing-month").value = new Intl.DateTimeFormat("sv-SE", {
      timeZone: "Europe/Madrid",
      year: "numeric",
      month: "2-digit",
    }).format(new Date());
    $("billing-patient").replaceChildren(
      new Option("Selecciona un paciente", ""),
    );
    $("billing-sessions").replaceChildren();
    $("billing-invoices").replaceChildren();
    $("billing-selection-info").textContent = "";
    $("billing-preview-summary").textContent = "";
    $("billing-credit-form").reset();
    if ($("billing-credit-dialog").open) $("billing-credit-dialog").close();
    paint();
  }
  state = {
    clear,
    dirty: () =>
      settingsDirty() || Boolean(pendingIssue) || Boolean(pendingCredit),
  };
  async function rpc(name, args) {
    const result = await client.rpc(name, args);
    if (result.error)
      throw Object.assign(
        new Error(result.error.message || "No se pudo confirmar la operación."),
        { code: result.error.code },
      );
    return result.data;
  }
  const currentCheck = (attempt, current) =>
    attempt === epoch && current() && isAuthorized();
  function explain(error) {
    message(
      error?.code === "40001"
        ? "Los datos han cambiado. Carga de nuevo el mes y revisa la selección."
        : error?.code === "23505"
          ? "Una sesión ya está facturada o la factura ya está rectificada. Carga el mes para consultar lo guardado."
          : error?.code === "22023"
            ? "Revisa tus datos fiscales y el DNI/NIF y domicilio del paciente. Solo se pueden facturar sesiones realizadas del mes elegido."
            : "No se pudo confirmar la operación. Comprueba la conexión y consulta las facturas guardadas antes de iniciar una nueva emisión.",
    );
  }
  async function font() {
    if (!fontBytes) {
      const response = await fetch(
        new URL("./NotoSans-Regular.ttf", location.href),
      );
      if (!response.ok) throw new Error();
      fontBytes = new Uint8Array(await response.arrayBuffer());
    }
    return fontBytes;
  }
  async function pdf(payload, isPreview = false) {
    if (payload.issuer.invoice_layout === "table-v1" && !tableFonts)
      tableFonts = Object.fromEntries(
        await Promise.all(
          Object.entries(INVOICE_FONT_FILES).map(async ([name, file]) => {
            const response = await fetch(new URL(`./${file}`, location.href));
            if (!response.ok)
              throw new Error(
                "No se han podido cargar las fuentes de la factura.",
              );
            return [name, new Uint8Array(await response.arrayBuffer())];
          }),
        ),
      );
    return invoicePdf(payload, await font(), {
      preview: isPreview,
      test: !isClinicalMode(),
      tableFonts,
    });
  }
  async function checkedInvoice(row) {
    if (!row || (await hash(row.payload_json)) !== row.content_sha256)
      throw new Error("No coincide el registro guardado.");
    return readInvoice(JSON.parse(row.payload_json));
  }
  function renderSessions() {
    invalidatePreview();
    $("billing-sessions").replaceChildren();
    const patient = $("billing-patient").value,
      entries = sessions.filter((s) => s.patient_id === patient);
    $("billing-selection-info").textContent = !patient
      ? "Elige un paciente para ver sus sesiones realizadas."
      : !entries.length
        ? "No hay sesiones realizadas de este paciente en el mes."
        : "Las sesiones ya facturadas se conservan visibles y no pueden seleccionarse de nuevo.";
    for (const entry of entries) {
      const label = document.createElement("label"),
        input = document.createElement("input"),
        span = document.createElement("span");
      label.className = "billing-session";
      input.type = "checkbox";
      input.value = entry.appointment_id;
      input.disabled = entry.invoiced;
      span.textContent = `${entry.service_on} · ${money(entry.amount_cents)} · ${entry.received ? "Cobrado" : "Pendiente de cobro"}${entry.method ? " · " + PAYMENT_LABELS[entry.method] : ""}${entry.invoiced ? " · Facturada" : ""}`;
      input.addEventListener("change", () => {
        invalidatePreview();
        paint();
      });
      label.append(input, span);
      $("billing-sessions").append(label);
    }
    paint();
  }
  function renderInvoices() {
    $("billing-invoices").replaceChildren();
    const rectified = new Set(
      invoices.map((i) => i.rectifies_id).filter(Boolean),
    );
    if (!invoices.length)
      $("billing-invoices").textContent =
        "Todavía no hay facturas de estas sesiones.";
    for (const row of invoices) {
      const value = readInvoice(JSON.parse(row.payload_json)),
        article = document.createElement("article"),
        text = document.createElement("p"),
        button = document.createElement("button");
      article.className = "billing-invoice";
      text.textContent = `${value.number} · ${value.recipient.name} · ${money(value.total_cents)}${row.kind === "credit" ? " · Rectificativa" : rectified.has(row.id) ? " · Rectificada" : ""}`;
      button.type = "button";
      button.textContent = "Descargar " + value.number;
      button.addEventListener("click", () =>
        run(async (current) => {
          const attempt = epoch;
          try {
            const saved = await rpc("clinical_invoice_get", { p_id: row.id }),
              payload = await checkedInvoice(saved),
              bytes = await pdf(payload);
            if (currentCheck(attempt, current))
              download(bytes, `MLREHAB-${payload.number}.pdf`);
          } catch (error) {
            if (currentCheck(attempt, current)) explain(error);
          }
        }),
      );
      article.append(text, button);
      if (row.kind === "invoice" && !rectified.has(row.id)) {
        const credit = document.createElement("button");
        credit.type = "button";
        credit.textContent = "Rectificar " + value.number;
        credit.addEventListener("click", () => {
          if (!isAuthorized() || pendingIssue) return;
          creditTarget = row;
          pendingCredit = null;
          $("billing-credit-form").reset();
          $("billing-credit-dialog").showModal();
        });
        article.append(credit);
      }
      $("billing-invoices").append(article);
    }
  }
  async function load(current) {
    if (!isAuthorized() || pendingIssue) return;
    if (settingsDirty()) {
      if (
        !window.confirm(
          "Hay cambios sin guardar en tus datos fiscales. ¿Quieres descartarlos y cargar la versión guardada?",
        )
      )
        return;
    }
    const month = $("billing-month").value;
    if (!/^\d{4}-(0[1-9]|1[0-2])$/u.test(month)) {
      message("Elige el mes de las sesiones.");
      return;
    }
    const attempt = epoch;
    invalidatePreview();
    try {
      const config = await rpc("clinical_billing_document_get");
      if (!currentCheck(attempt, current)) return;
      settings = config.settings;
      const values = settings
        ? JSON.parse(settings.payload_json)
        : { ...config.defaults, nif: "" };
      numbering = values.numbering ?? null;
      invoiceLayout = values.invoice_layout ?? null;
      nextNumber = config.next_number ?? null;
      for (const key of fields) $(`billing-${key}`).value = values[key] || "";
      settingsBaseline = JSON.stringify(profile());
      const data = await rpc("clinical_billing_month", { p_month: month });
      if (!currentCheck(attempt, current)) return;
      const saved = await rpc("clinical_invoice_list", { p_month: month });
      if (!currentCheck(attempt, current)) return;
      if (
        data?.month !== month ||
        !Array.isArray(data.sessions) ||
        !Array.isArray(saved)
      )
        throw new Error();
      sessions = data.sessions;
      invoices = saved;
      loadedMonth = month;
      const previous = $("billing-patient").value,
        names = new Map(sessions.map((s) => [s.patient_id, s.patient_name]));
      $("billing-patient").replaceChildren(
        new Option("Selecciona un paciente", ""),
      );
      for (const [id, name] of [...names].sort((a, b) =>
        a[1].localeCompare(b[1], "es"),
      ))
        $("billing-patient").append(new Option(name, id));
      if (names.has(previous)) $("billing-patient").value = previous;
      renderSessions();
      renderInvoices();
      $("billing-settings-panel").open = !settings;
      message(
        settings
          ? "Mes cargado. Selecciona un paciente y sus sesiones."
          : "Completa y guarda tus datos fiscales para preparar facturas.",
      );
    } catch (error) {
      if (currentCheck(attempt, current)) explain(error);
    } finally {
      paint();
    }
  }
  $("billing-load").addEventListener("click", () => run(load));
  $("billing-patient").addEventListener("change", renderSessions);
  $("billing-month").addEventListener("change", () => {
    invalidatePreview();
    paint();
  });
  $("billing-settings-form").addEventListener("input", () => {
    invalidatePreview();
    paint();
  });
  $("billing-settings-form").addEventListener("submit", (event) => {
    event.preventDefault();
    run(async (current) => {
      if (!isAuthorized() || pendingIssue) return;
      const attempt = epoch;
      try {
        const value = profile();
        value.nif = value.nif.replace(/[ -]/gu, "").toUpperCase();
        value.series = value.series.toUpperCase();
        readBillingProfile(value);
        const saved = await rpc("clinical_billing_settings_save", {
          p_expected_revision: settings?.revision ?? null,
          p_profile: value,
        });
        if (!currentCheck(attempt, current)) return;
        settings = saved;
        for (const key of fields) $(`billing-${key}`).value = value[key];
        settingsBaseline = JSON.stringify(profile());
        invalidatePreview();
        await load(current);
        if (!currentCheck(attempt, current)) return;
        message("Datos fiscales guardados en la base privada.");
      } catch (error) {
        if (currentCheck(attempt, current)) explain(error);
      } finally {
        paint();
      }
    });
  });
  $("billing-preview").addEventListener("click", () =>
    run(async (current) => {
      if (
        !isAuthorized() ||
        !settings ||
        settingsDirty() ||
        pendingIssue ||
        loadedMonth !== $("billing-month").value
      )
        return;
      const chosen = selected();
      if (!chosen.length) return;
      const attempt = epoch;
      const args = {
        p_patient_id: $("billing-patient").value,
        p_month: loadedMonth,
        p_selection: chosen.map((s) => ({
          appointment_id: s.appointment_id,
          payment_revision: s.payment_revision,
        })),
        p_patient_revision: chosen[0].patient_revision,
        p_settings_revision: settings.revision,
      };
      invalidatePreview();
      const renderVersion = previewEpoch;
      try {
        const value = await rpc("clinical_invoice_preview", args);
        readInvoice(value, { preview: true });
        const bytes = await pdf(value, true);
        if (!currentCheck(attempt, current) || renderVersion !== previewEpoch)
          return;
        $("billing-preview-summary").textContent =
          `${value.recipient.name} · ${value.lines.length} sesiones · ${money(value.total_cents)} · IVA exento`;
        $("billing-preview-panel").hidden = false;
        if (
          !(await renderPdf(bytes, renderVersion)) ||
          !currentCheck(attempt, current)
        )
          return;
        preview = { payload: value, args };
        previewBytes = bytes;
        message("Borrador preparado. Revisa los datos antes de emitir.");
      } catch (error) {
        if (currentCheck(attempt, current) && renderVersion === previewEpoch)
          explain(error);
      } finally {
        paint();
      }
    }),
  );
  $("billing-preview-download").addEventListener("click", () => {
    if (isAuthorized() && previewBytes)
      download(previewBytes, "MLREHAB-borrador.pdf");
  });
  $("billing-issue").addEventListener("click", () =>
    run(async (current) => {
      if (!isAuthorized() || !preview || !previewBytes) return;
      const attempt = epoch;
      pendingIssue ??= {
        p_request_id: crypto.randomUUID(),
        ...structuredClone(preview.args),
      };
      paint();
      try {
        const saved = await rpc("clinical_invoice_issue", pendingIssue),
          value = await checkedInvoice(saved),
          bytes = await pdf(value);
        if (!currentCheck(attempt, current)) return;
        pendingIssue = null;
        invalidatePreview();
        download(bytes, `MLREHAB-${value.number}.pdf`);
        await load(current);
        if (currentCheck(attempt, current))
          message(
            `Factura ${value.number} emitida y guardada. Puedes descargarla de nuevo desde el listado.`,
          );
      } catch (error) {
        if (currentCheck(attempt, current)) {
          if (
            ["40001", "23505", "22023", "42501", "54000", "55000"].includes(
              error.code,
            )
          ) {
            pendingIssue = null;
            invalidatePreview();
            explain(error);
          } else
            message(
              "No se pudo confirmar la emisión. Vuelve a pulsar Emitir para comprobar la misma solicitud; no selecciones de nuevo las sesiones.",
            );
        }
      } finally {
        paint();
      }
    }),
  );
  $("billing-credit-close").addEventListener("click", () => {
    if (pendingCredit) {
      message(
        "Comprueba primero la emisión de la rectificativa pulsando el mismo botón.",
      );
      return;
    }
    $("billing-credit-dialog").close();
    creditTarget = null;
  });
  $("billing-credit-dialog").addEventListener("cancel", (event) => {
    if (pendingCredit) event.preventDefault();
  });
  $("billing-credit-form").addEventListener("submit", (event) => {
    event.preventDefault();
    run(async (current) => {
      if (!isAuthorized() || !creditTarget) return;
      const attempt = epoch,
        reason = $("billing-credit-reason").value.trim();
      if (!reason) return;
      if (!pendingCredit) {
        const original = JSON.parse(creditTarget.payload_json);
        const check = {
          ...original,
          number: null,
          kind: "credit",
          total_cents: -original.total_cents,
          lines: original.lines.map((line) => ({
            ...line,
            amount_cents: -line.amount_cents,
          })),
          rectifies: {
            id: creditTarget.id,
            number: original.number,
            issued_on: original.issued_on,
          },
          reason,
        };
        try {
          await pdf(check, true);
        } catch (error) {
          if (currentCheck(attempt, current)) message(error.message);
          return;
        }
        if (!currentCheck(attempt, current)) return;
      }
      pendingCredit ??= {
        p_id: creditTarget.id,
        p_request_id: crypto.randomUUID(),
        p_reason: reason,
      };
      paint();
      try {
        const saved = await rpc("clinical_invoice_credit", pendingCredit),
          value = await checkedInvoice(saved),
          bytes = await pdf(value);
        if (!currentCheck(attempt, current)) return;
        pendingCredit = creditTarget = null;
        $("billing-credit-dialog").close();
        download(bytes, `MLREHAB-${value.number}.pdf`);
        await load(current);
        if (currentCheck(attempt, current))
          message(
            `Rectificativa ${value.number} guardada. Se conserva la factura original.`,
          );
      } catch (error) {
        if (currentCheck(attempt, current)) {
          if (["23505", "22023", "42501"].includes(error.code)) {
            pendingCredit = null;
            explain(error);
          } else
            message(
              "No se pudo confirmar la rectificativa. Vuelve a pulsar Emitir rectificativa para comprobar la misma solicitud.",
            );
        }
      } finally {
        paint();
      }
    });
  });
  document.addEventListener("mlrehab:view", (event) => {
    if (event.detail === "billing" && !loadedMonth && isAuthorized()) run(load);
  });
  document.addEventListener("mlrehab:idle", paint);
  clear();
}
