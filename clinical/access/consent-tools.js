import { GlobalWorkerOptions, getDocument } from "pdfjs-dist";
import { isClinicalMode } from "./data-mode.js";
import {
  toBase64,
  hash,
  readModel,
  readConsent,
  verifyConsent,
  ensure,
} from "../records/consents.mjs";
import { consentPdf } from "../records/consent-pdf.mjs";

GlobalWorkerOptions.workerSrc = new URL(
  "./pdf.worker.min.mjs",
  location.href,
).href;
const clinicianProfile = Object.freeze({
  name: FIXED_CLINICIAN_NAME,
  registration: FIXED_CLINICIAN_REGISTRATION,
});
const el = (tag, text, className) => {
  const n = document.createElement(tag);
  if (text) n.textContent = text;
  if (className) n.className = className;
  return n;
};
function inkPad(label) {
  const wrap = el("div", null, "consent-ink"),
    title = el("p", label),
    canvas = el("canvas"),
    clear = el("button", "Borrar firma");
  canvas.width = 512;
  canvas.height = 160;
  canvas.setAttribute("aria-label", label);
  canvas.setAttribute("role", "img");
  clear.type = "button";
  wrap.append(title, canvas, clear);
  const ctx = canvas.getContext("2d");
  ctx.lineWidth = 2;
  ctx.strokeStyle = "#161616";
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  let pointer = null,
    count = 0,
    distance = 0,
    last,
    change = () => {};
  const point = (e) => {
    const r = canvas.getBoundingClientRect();
    return [
      ((e.clientX - r.left) * 512) / r.width,
      ((e.clientY - r.top) * 160) / r.height,
    ];
  };
  canvas.addEventListener("pointerdown", (e) => {
    if (pointer !== null || (e.pointerType === "mouse" && e.button !== 0))
      return;
    e.preventDefault();
    pointer = e.pointerId;
    canvas.setPointerCapture(pointer);
    last = point(e);
    ctx.beginPath();
    ctx.moveTo(...last);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (e.pointerId !== pointer) return;
    e.preventDefault();
    const p = point(e);
    distance += Math.hypot(p[0] - last[0], p[1] - last[1]);
    ctx.lineTo(...p);
    ctx.stroke();
    last = p;
    count++;
    change();
  });
  const end = (e) => {
    if (e.pointerId === pointer) {
      pointer = null;
      change();
    }
  };
  for (const name of ["pointerup", "pointercancel", "lostpointercapture"])
    canvas.addEventListener(name, end);
  clear.addEventListener("click", () => {
    ctx.clearRect(0, 0, 512, 160);
    count = distance = 0;
    change();
  });
  return {
    node: wrap,
    valid: () => count >= 4 && distance >= 25,
    value: () => canvas.toDataURL("image/png"),
    clear: () => {
      ctx.clearRect(0, 0, 512, 160);
      count = distance = 0;
    },
    onChange: (f) => {
      change = f;
    },
  };
}
export function installConsentTools({
  client,
  patientId,
  host,
  isAuthorized,
  hasOtherChanges,
  onDirty,
}) {
  const panel = el("section", null, "consent-panel"),
    open = el("button", "Consentimientos"),
    summary = el(
      "p",
      "Abre, firma y consulta los documentos de este paciente.",
    );
  open.type = "button";
  open.id = "patient-consents";
  panel.append(el("h3", "Consentimientos"), summary, open);
  host.append(panel);
  let dialog = null,
    epoch = 0,
    dirty = false,
    busy = false,
    pdf = null,
    loading = null,
    viewer = null,
    ink = [],
    urls = new Set();
  const current = (e) => isAuthorized() && e === epoch && dialog?.isConnected;
  const draft = (value) => {
    dirty = value;
    onDirty(value);
  };
  const disposePdf = () => {
    const task = loading,
      document = pdf;
    loading = pdf = null;
    viewer?.querySelectorAll("canvas").forEach((c) => {
      c.width = c.height = 0;
    });
    viewer?.replaceChildren();
    viewer = null;
    // The loading task owns the document. Destroying both can interrupt logout cleanup.
    try {
      Promise.resolve(task ? task.destroy() : document?.destroy()).catch(
        () => {},
      );
    } catch {
      /* Always finish clearing the view. */
    }
  };
  function clear() {
    epoch++;
    disposePdf();
    ink.forEach((p) => p.clear());
    ink = [];
    for (const url of urls) URL.revokeObjectURL(url);
    urls.clear();
    dialog?.close();
    dialog?.remove();
    dialog = null;
    draft(false);
    busy = false;
  }
  window.addEventListener("beforeunload", (e) => {
    if (dirty || busy) {
      e.preventDefault();
      e.returnValue = "";
    }
  });
  const close = () => {
    if (busy) return;
    if (
      dirty &&
      !window.confirm(
        "Hay un consentimiento sin registrar. ¿Descartar sus datos y firmas?",
      )
    )
      return;
    clear();
  };
  function shell(title) {
    disposePdf();
    dialog?.remove();
    dialog = el("dialog", null, "consent-dialog");
    dialog.setAttribute("aria-label", title);
    dialog.append(el("h2", title));
    const back = el("button", "Volver a la ficha");
    back.type = "button";
    back.addEventListener("click", close);
    dialog.append(back);
    dialog.addEventListener("cancel", (e) => {
      e.preventDefault();
      close();
    });
    document.body.append(dialog);
    dialog.showModal();
    return dialog;
  }
  async function rpc(name, args) {
    const r = await client.rpc(name, { p_patient_id: patientId, ...args });
    if (r.error)
      throw Object.assign(new Error("No se pudo confirmar la operación"), {
        code: r.error.code,
      });
    return r.data;
  }
  function errorText(error) {
    return error.code === "54000"
      ? "Se ha alcanzado un límite de almacenamiento. No se ha eliminado ningún documento."
      : "No se ha podido confirmar la operación. Conserva esta pestaña y reintenta; tus firmas siguen aquí.";
  }
  async function render(bytes, e) {
    disposePdf();
    const task = getDocument({
      data: bytes.slice(),
      isEvalSupported: false,
      disableFontFace: true,
      useSystemFonts: true,
    });
    loading = task;
    const loaded = await task.promise;
    if (!current(e)) {
      await loaded.destroy();
      return;
    }
    pdf = loaded;
    viewer = el("section", null, "consent-viewer");
    viewer.setAttribute("aria-label", "Documento completo");
    const controls = el("div", null, "consent-pages"),
      prev = el("button", "Página anterior"),
      next = el("button", "Página siguiente"),
      counter = el("span");
    prev.type = next.type = "button";
    controls.append(prev, counter, next);
    const canvas = el("canvas");
    canvas.setAttribute("aria-label", "Página del consentimiento");
    viewer.append(controls, canvas);
    dialog.append(viewer);
    let number = 1,
      rendering = false;
    async function show() {
      if (rendering || !current(e)) return;
      rendering = true;
      prev.disabled = next.disabled = true;
      try {
        const page = await loaded.getPage(number);
        if (!current(e)) return;
        const view = page.getViewport({ scale: 1.55 });
        canvas.width = Math.ceil(view.width);
        canvas.height = Math.ceil(view.height);
        await page.render({
          canvasContext: canvas.getContext("2d"),
          viewport: view,
        }).promise;
        if (current(e)) {
          counter.textContent = `Página ${number} de ${loaded.numPages}`;
          prev.disabled = number === 1;
          next.disabled = number === loaded.numPages;
        }
      } finally {
        rendering = false;
      }
    }
    prev.addEventListener("click", () => {
      number--;
      show().catch(() => {});
    });
    next.addEventListener("click", () => {
      number++;
      show().catch(() => {});
    });
    await show();
  }
  async function download(
    model,
    fields,
    row,
    fontBytes,
    includeRevocation = true,
  ) {
    const e = epoch,
      bytes = await consentPdf(model, fields, {
        row,
        fontBytes,
        includeRevocation,
        test: row.data_mode === "test",
      });
    if (!current(e)) return;
    const url = URL.createObjectURL(
      new Blob([bytes], { type: "application/pdf" }),
    );
    urls.add(url);
    const link = el("a");
    link.href = url;
    link.download = "MLREHAB-consentimiento.pdf";
    document.body.append(link);
    link.click();
    link.remove();
    // Keep the object URL until the dialog closes so iPad Safari can finish opening it.
  }
  async function view(id) {
    const e = ++epoch;
    shell("Consentimiento archivado");
    const feedback = el("p", "Cargando y comprobando el documento…");
    dialog.append(feedback);
    try {
      const [result, font] = await Promise.all([
        rpc("clinical_consent_get", { p_id: id }),
        fetch(new URL("./NotoSans-Regular.ttf", location.href), {
          cache: "no-store",
        }).then((r) => {
          if (!r.ok) throw new Error();
          return r.arrayBuffer();
        }),
      ]);
      if (!current(e)) return;
      await verifyConsent(result.consent, result.model);
      if (!current(e)) return;
      const row = result.consent,
        model = result.model.payload_json,
        fields = readConsent(row.payload_json);
      feedback.textContent =
        row.revision === 2
          ? "Revocado · Se conserva el documento original y el registro de revocación."
          : "Firmado y archivado · Integridad de los datos comprobada.";
      const bytes = await consentPdf(model, fields, {
        row,
        fontBytes: font,
        test: row.data_mode === "test",
      });
      if (!current(e)) return;
      await render(bytes, e);
      if (!current(e)) return;
      const actions = el("div", null, "consent-actions"),
        save = el("button", "Descargar PDF"),
        original = el("button", "Descargar original firmado");
      for (const b of [save, original]) b.type = "button";
      save.addEventListener("click", () =>
        download(model, fields, row, font).catch(() => {
          if (current(e))
            feedback.textContent =
              "No se pudo preparar la descarga. Vuelve a intentarlo.";
        }),
      );
      actions.append(save);
      if (row.revision === 2) {
        original.addEventListener("click", () =>
          download(model, fields, row, font, false).catch(() => {}),
        );
        actions.append(original);
      }
      if (row.revision === 1) {
        const details = el("details"),
          label = el("summary", "Registrar una revocación"),
          form = el("form");
        form.autocomplete = "off";
        const who = el("input"),
          reason = el("textarea"),
          submit = el("button", "Registrar revocación");
        who.required = reason.required = true;
        who.maxLength = 180;
        reason.maxLength = 2000;
        const w = el("label", "Solicitada por"),
          r = el("label", "Motivo o circunstancias");
        w.append(who);
        r.append(reason);
        form.append(w, r, submit);
        details.append(label, form);
        actions.append(details);
        form.addEventListener("input", () => draft(true));
        form.addEventListener("submit", async (event) => {
          event.preventDefault();
          if (busy) return;
          busy = true;
          submit.disabled = true;
          try {
            await rpc("clinical_consent_revoke", {
              p_id: id,
              p_revocation_json: JSON.stringify({
                requested_by: who.value.trim(),
                reason: reason.value.trim(),
              }),
            });
            if (!current(e)) return;
            draft(false);
            await view(id);
          } catch (error) {
            if (current(e)) feedback.textContent = errorText(error);
          } finally {
            busy = false;
            submit.disabled = false;
          }
        });
      }
      dialog.append(actions);
    } catch {
      if (current(e))
        feedback.textContent =
          "No se pudo cargar y comprobar el documento completo. Reintenta desde Consentimientos.";
    }
  }
  async function create(entry, patient) {
    const e = ++epoch;
    shell(entry.label);
    const feedback = el("p", "Preparando el modelo…");
    dialog.append(feedback);
    try {
      const [response, fontResponse] = await Promise.all([
        fetch(new URL(entry.url, location.href), { cache: "no-store" }),
        fetch(new URL("./NotoSans-Regular.ttf", location.href), {
          cache: "no-store",
        }),
      ]);
      if (!response.ok || !fontResponse.ok) throw new Error();
      const [bytes, font] = await Promise.all([
        response.arrayBuffer(),
        fontResponse.arrayBuffer(),
      ]);
      if (!current(e)) return;
      ensure((await hash(new Uint8Array(bytes))) === entry.pdf_sha256);
      if (!current(e)) return;
      const { url, ...meta } = entry,
        model = JSON.stringify({
          format: "mlrehab-consent-model",
          ...meta,
          pdf_base64: toBase64(new Uint8Array(bytes)),
        });
      readModel(model);
      feedback.textContent =
        entry.review_status === "reviewed"
          ? "Modelo aprobado por el titular para uso clínico. Se conserva el PDF original."
          : "Modelo original pendiente de aprobación para uso clínico · Solo datos ficticios.";
      const form = el("form");
      form.autocomplete = "off";
      const inputs = {};
      for (const [key, label, max, required] of [
        ["patient_name", "Paciente", 180, true],
        [
          "representative_name",
          "Representante o tutor (si corresponde)",
          180,
          false,
        ],
        [
          "representative_id",
          "DNI del representante (si corresponde)",
          40,
          false,
        ],
        ["diagnosis", "Diagnóstico", 2000, true],
        ["clinician_name", "Nombre del fisioterapeuta", 180, true],
        ["registration", "Número de colegiado", 40, true],
        [
          "explanation",
          "Información individual y dudas resueltas",
          4000,
          false,
        ],
      ]) {
        const field = el(
            key === "diagnosis" || key === "explanation" ? "textarea" : "input",
          ),
          labelNode = el("label", label);
        field.name = key;
        field.maxLength = max;
        field.required = required;
        field.value =
          key === "patient_name"
            ? patient.payload.name
            : key === "diagnosis"
              ? patient.payload.diagnosis || ""
              : key === "clinician_name"
                ? clinicianProfile.name
                : key === "registration"
                  ? clinicianProfile.registration
                  : "";
        field.readOnly = [
          "patient_name",
          "clinician_name",
          "registration",
        ].includes(key);
        labelNode.append(field);
        form.append(labelNode);
        inputs[key] = field;
      }
      const prepare = el("button", "Mostrar documento para firmar");
      prepare.type = "submit";
      form.append(prepare);
      dialog.append(form);
      form.addEventListener("input", () => draft(true));
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (busy) return;
        busy = true;
        prepare.disabled = true;
        try {
          const fields = Object.fromEntries(
            Object.entries(inputs).map(([k, input]) => [k, input.value.trim()]),
          );
          ensure(
            Boolean(fields.representative_name) ===
              Boolean(fields.representative_id),
          );
          const day = new Intl.DateTimeFormat("en-CA", {
            timeZone: "Europe/Madrid",
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
          }).formatToParts(new Date());
          const part = (k) => day.find((x) => x.type === k).value;
          Object.assign(fields, {
            render_version: 1,
            document_date: `${part("year")}-${part("month")}-${part("day")}`,
            acknowledged: true,
          });
          const preview = await consentPdf(model, fields, {
            fontBytes: font,
            test: !isClinicalMode(),
          });
          if (!current(e)) return;
          // Freeze exactly what is being shown before collecting either signature.
          form.hidden = true;
          feedback.textContent =
            "Lee todas las páginas y el anexo. Firma con el dedo o Apple Pencil. Entrega el iPad bajo supervisión; usa Acceso guiado para restringir la navegación del dispositivo.";
          await render(preview, e);
          if (!current(e)) return;
          const edit = el("button", "Volver a los datos y borrar firmas");
          edit.type = "button";
          dialog.append(edit);
          const patientInk = inkPad("Firma del paciente o representante"),
            clinicianInk = inkPad("Firma del fisioterapeuta");
          ink = [patientInk, clinicianInk];
          const signatureSection = el("section", null, "consent-signatures");
          signatureSection.append(patientInk.node, clinicianInk.node);
          const checkLabel = el("label", null, "consent-ack"),
            check = el("input");
          check.type = "checkbox";
          checkLabel.append(
            check,
            document.createTextNode(
              "He podido leer el documento completo y se han resuelto mis dudas antes de firmar.",
            ),
          );
          signatureSection.append(checkLabel);
          const save = el("button", "Firmar y archivar"),
            status = el("p");
          save.type = "button";
          save.disabled = true;
          signatureSection.append(save, status);
          dialog.append(signatureSection);
          const update = () => {
            draft(true);
            save.disabled =
              busy ||
              !check.checked ||
              !patientInk.valid() ||
              !clinicianInk.valid();
          };
          ink.forEach((p) => p.onChange(update));
          check.addEventListener("change", update);
          draft(true);
          edit.addEventListener("click", () => {
            if (busy) return;
            ink.forEach((p) => p.clear());
            ink = [];
            signatureSection.remove();
            edit.remove();
            disposePdf();
            form.hidden = false;
            feedback.textContent =
              "Revisa los datos antes de mostrar el documento otra vez.";
          });
          const id = crypto.randomUUID();
          let submitted = null;
          save.addEventListener("click", async () => {
            if (busy || !check.checked || !ink.every((p) => p.valid())) return;
            busy = true;
            save.disabled = true;
            edit.disabled = true;
            signatureSection
              .querySelectorAll("button,input")
              .forEach((n) => (n.disabled = true));
            signatureSection.classList.add("is-saving");
            signatureSection.classList.add("has-submission");
            try {
              // Keep the exact request on uncertain failures; changing ink requires a new preparation.
              submitted ??= JSON.stringify({
                ...fields,
                patient_signature: patientInk.value(),
                clinician_signature: clinicianInk.value(),
              });
              readConsent(submitted);
              const row = await rpc("clinical_consent_sign", {
                p_id: id,
                p_model_json: model,
                p_payload_json: submitted,
              });
              if (!current(e)) return;
              await verifyConsent(row, {
                id: row.model_id,
                clinician_id: row.clinician_id,
                payload_json: model,
              });
              if (!current(e)) return;
              draft(false);
              busy = false;
              ink.forEach((p) => p.clear());
              ink = [];
              await view(row.id);
            } catch (error) {
              if (current(e)) {
                if (["22023", "40001", "54000"].includes(error.code)) {
                  status.textContent =
                    errorText(error) +
                    " Vuelve a los datos para revisar el paciente, la fecha y el modelo antes de recoger las firmas otra vez.";
                  edit.disabled = false;
                } else {
                  status.textContent =
                    errorText(error) +
                    " Pulsa Reintentar archivo con las mismas firmas.";
                  save.textContent = "Reintentar archivo";
                  save.disabled = false;
                }
              }
            } finally {
              busy = false;
              signatureSection.classList.remove("is-saving");
            }
          });
        } catch (error) {
          if (current(e)) {
            form.hidden = false;
            disposePdf();
            feedback.textContent =
              error.code === "UNSUPPORTED_CHARACTER"
                ? error.message
                : "No se ha podido preparar el documento. Revisa los datos y la conexión.";
          }
        } finally {
          busy = false;
          prepare.disabled = false;
        }
      });
    } catch {
      if (current(e))
        feedback.textContent =
          "No se pudo cargar el modelo original. Vuelve a intentarlo; no se ha firmado ni archivado nada.";
    }
  }
  open.addEventListener("click", async () => {
    if (!isAuthorized() || dialog) return;
    if (hasOtherChanges()) {
      summary.textContent =
        "Guarda los cambios de la ficha o sesión antes de abrir un consentimiento.";
      return;
    }
    const e = ++epoch;
    shell("Consentimientos del paciente");
    const feedback = el("p", "Cargando…");
    dialog.append(feedback);
    try {
      const [patientResult, rows, response] = await Promise.all([
        client.rpc("clinical_patient_get", { p_id: patientId }),
        rpc("clinical_consent_list"),
        fetch(new URL("./consent-models.json", location.href), {
          cache: "no-store",
        }),
      ]);
      if (!current(e)) return;
      if (patientResult.error || !response.ok) throw new Error();
      const catalog = await response.json();
      if (!current(e)) return;
      const patient = patientResult.data;
      ensure(
        patient.id === patientId &&
          Array.isArray(rows) &&
          rows.length <= 500 &&
          Array.isArray(catalog) &&
          catalog.length === 6,
      );
      feedback.textContent = patient.payload.name;
      dialog.append(el("h3", "Nuevo consentimiento"));
      const pending = catalog.filter(
        (entry) => entry.review_status !== "reviewed",
      ).length;
      dialog.append(
        el(
          "p",
          pending
            ? `${pending} modelos conservan el original y siguen pendientes de aprobación para uso clínico.`
            : "Modelos aprobados por el titular. Explica la actuación y resuelve las dudas antes de recoger las firmas.",
        ),
      );
      const list = el("div", null, "consent-model-list");
      for (const entry of catalog) {
        const button = el("button", entry.label);
        button.type = "button";
        button.disabled =
          patient.archived_at !== null ||
          (isClinicalMode() &&
            (entry.source !== "owner-pdf" ||
              entry.review_status !== "reviewed"));
        button.addEventListener("click", () => create(entry, patient));
        list.append(button);
      }
      dialog.append(list, el("h3", "Documentos archivados"));
      if (!rows.length)
        dialog.append(
          el("p", "Este paciente todavía no tiene documentos firmados."),
        );
      for (const row of rows) {
        const button = el(
          "button",
          `${row.label} · ${new Date(row.signed_at).toLocaleDateString("es-ES")} · ${row.revision === 2 ? "Revocado" : "Firmado"}`,
        );
        button.type = "button";
        button.addEventListener("click", () => view(row.id));
        dialog.append(button);
      }
    } catch {
      if (current(e))
        feedback.textContent =
          "No se pudieron cargar los consentimientos. Vuelve a abrir este apartado.";
    }
  });
  return { clear, hasChanges: () => dirty || busy };
}
