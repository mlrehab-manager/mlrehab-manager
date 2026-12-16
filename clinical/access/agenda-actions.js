import { appointmentLabel, localInput, shortDate } from "./weekly-calendar.js";
import { fitCalendar } from "./calendar-layout.js";
const $ = (id) => document.getElementById(id);

export function installAgendaActions({
  run,
  isAuthorized,
  hasChanges,
  save,
  open,
  message,
}) {
  const toggle = $("agenda-organize");
  const dialog = document.createElement("dialog");
  dialog.id = "agenda-action-dialog";
  dialog.setAttribute("aria-labelledby", "agenda-action-title");
  dialog.innerHTML = `<h2 id="agenda-action-title">Organizar cita</h2>
    <p id="agenda-action-summary"></p><p id="agenda-action-error" role="alert"></p>
    <form id="agenda-move-form"><label for="agenda-move-start">Nueva fecha y hora · Carcaixent</label>
      <input id="agenda-move-start" type="datetime-local" min="2020-01-01T00:00" max="2100-12-31T23:59" step="60" required>
      <p>La cita ocupará 60 minutos. Se mantienen el paciente y el tipo de visita.</p>
      <button id="agenda-move-save" type="submit" class="primary">Guardar nueva hora</button>
      <button id="agenda-move-pick" type="button">Elegir hueco en la agenda</button>
    </form>
    <button id="agenda-action-cancel" type="button">Cancelar cita y liberar hora</button>
    <section id="agenda-cancel-confirm" hidden><p>Se libera la hora y se conserva la cita cancelada en el historial del paciente.</p>
      <button id="agenda-cancel-save" type="button">Confirmar cancelación</button>
      <button id="agenda-cancel-back" type="button">Volver</button>
    </section>
    <button id="agenda-action-open" type="button">Abrir cita y tratamiento</button>
    <button id="agenda-action-close" type="button">Cerrar</button>`;
  $("agenda-panel").append(dialog);
  let organizing = false,
    choosing = false,
    selected = null,
    needsReload = false;
  const editable = () =>
    selected?.status === "scheduled" &&
    !selected.patient_archived &&
    !needsReload;
  function paint() {
    toggle.setAttribute("aria-pressed", String(organizing));
    for (const button of $("agenda-week").querySelectorAll(
      ".agenda-slot-add",
    )) {
      button.dataset.addLabel ??= button.getAttribute("aria-label");
      button.setAttribute(
        "aria-label",
        choosing
          ? `Mover cita al ${shortDate(button.dataset.slotDate)} a las ${button.dataset.slotHour.padStart(2, "0")}:00`
          : button.dataset.addLabel,
      );
      button.textContent = choosing ? "Elegir" : "+";
    }
    for (const id of [
      "agenda-move-save",
      "agenda-move-pick",
      "agenda-action-cancel",
      "agenda-cancel-save",
    ])
      $(id).disabled = !editable();
    $("agenda-move-start").disabled = !editable();
    if (organizing)
      $("agenda-view-state").textContent = choosing
        ? "Toca el hueco de destino. Puedes cambiar de semana."
        : "Toca una cita para cambiar su hora o cancelarla.";
    fitCalendar();
  }
  function resetSelection() {
    selected = null;
    choosing = needsReload = false;
    $("agenda-action-summary").textContent = "";
    $("agenda-action-error").textContent = "";
    $("agenda-move-start").value = "";
    $("agenda-cancel-confirm").hidden = true;
    $("agenda-move-form").hidden = false;
  }
  function close() {
    choosing = false;
    if (dialog.open) dialog.close();
    resetSelection();
    paint();
  }
  function show() {
    $("agenda-action-summary").textContent = appointmentLabel(selected, true);
    $("agenda-action-error").textContent = editable()
      ? ""
      : "Esta cita ya está realizada o no admite cambios. Puedes consultar su tratamiento.";
    $("agenda-move-start").value = localInput(selected.starts_at);
    $("agenda-cancel-confirm").hidden = true;
    $("agenda-move-form").hidden = false;
    paint();
    dialog.showModal();
  }
  const blocked = () => {
    if (!isAuthorized()) return true;
    if (!hasChanges()) return false;
    message(
      "Guarda o descarta los cambios de las fichas y citas abiertas antes de reorganizar la agenda.",
    );
    return true;
  };
  async function commit(status) {
    if (!editable() || blocked()) return;
    const row = selected;
    const start =
      status === "cancelled"
        ? localInput(row.starts_at)
        : $("agenda-move-start").value;
    await run(async (current) => {
      if (blocked()) return;
      const result = await save(row, start, status, current);
      if (!current()) return;
      if (result.ok) {
        close();
        message(
          (status === "cancelled"
            ? "Cita cancelada; la hora queda libre."
            : "Cambio de hora guardado.") +
            (result.refreshed
              ? ""
              : " No se pudo actualizar toda la semana; pulsa Actualizar."),
        );
      } else {
        needsReload = result.reload;
        $("agenda-action-error").textContent = result.message;
        message(result.message);
      }
    });
    paint();
  }
  toggle.addEventListener("click", () => {
    if (blocked()) return;
    close();
    organizing = !organizing;
    paint();
    message(
      organizing
        ? "Toca una cita para cambiar su hora o cancelarla."
        : "Toca una cita para abrir su tratamiento.",
    );
  });
  $("agenda-move-form").addEventListener("submit", (event) => {
    event.preventDefault();
    if ($("agenda-move-form").reportValidity()) commit("scheduled");
  });
  $("agenda-move-pick").addEventListener("click", () => {
    if (!editable() || blocked()) return;
    choosing = true;
    dialog.close();
    paint();
    message("Toca el hueco de destino. Puedes cambiar de semana.");
  });
  $("agenda-action-cancel").addEventListener("click", () => {
    if (!editable()) return;
    $("agenda-move-form").hidden = true;
    $("agenda-cancel-confirm").hidden = false;
    $("agenda-cancel-save").focus();
  });
  $("agenda-cancel-back").addEventListener("click", () => {
    $("agenda-move-form").hidden = false;
    $("agenda-cancel-confirm").hidden = true;
  });
  $("agenda-cancel-save").addEventListener("click", () => commit("cancelled"));
  $("agenda-action-close").addEventListener("click", close);
  $("agenda-action-open").addEventListener("click", () => {
    const row = selected;
    close();
    if (row && isAuthorized()) open(row);
  });
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    close();
  });
  return {
    clear: () => {
      close();
      organizing = false;
      paint();
    },
    paint,
    select: (row) => {
      if (!organizing) return false;
      if (blocked()) return true;
      close();
      selected = { ...row };
      show();
      return true;
    },
    slot: (day, hour) => {
      if (!choosing || !selected) return false;
      if (blocked()) return true;
      choosing = false;
      show();
      $("agenda-move-start").value =
        `${day}T${String(hour).padStart(2, "0")}:00`;
      return true;
    },
  };
}
