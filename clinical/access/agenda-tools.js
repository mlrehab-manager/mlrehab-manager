import { installCalendarLayout, fitCalendar } from "./calendar-layout.js";
import { visitType } from "../records/visit-types.mjs";
import { installAgendaActions } from "./agenda-actions.js";
import { installPaymentTools } from "./payment-tools.js";
import {
  emptySessionDetails,
  readSessionDetails,
  needleCount,
} from "../records/session-details.mjs";
import { remotePractice, practicePart } from "./practice-configuration.js";
import {
  HOURS,
  dayShift,
  mondayOf,
  localInput,
  shortDate,
  slotAppointments,
  intersectsWeekdays,
  hasVisibleSlot,
  appointmentLabel,
  renderWeeklyCalendar,
  clearCalendarDialogs,
} from "./weekly-calendar.js";
import {
  clearExercisePicker,
  refreshExercisePicker,
  installExercisePicker,
} from "./exercise-picker.js";
const $ = (id) => document.getElementById(id);
const APPOINTMENT_MINUTES = 60;
const normalizedName = (value) =>
  value
    .trim()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("es");
function clearPatientSearch() {
  $("appointment-patient-search").value = "";
  $("appointment-patient-results").textContent = "";
}
const savedMinutes = (row) =>
  Math.round((Date.parse(row.ends_at) - Date.parse(row.starts_at)) / 60000);
const sessionFields = [
  "evolution",
  "passive",
  "exercise",
  "incidents",
  "epi-area",
  "epi-parameters",
  "epi-needles",
  "dry_needling-area",
  "dry_needling-parameters",
  "dry_needling-needles",
];
function clearSessionFields() {
  sessionFields.forEach((f) => {
    $(`session-${f}`).value = "";
  });
  $("session-record-identity").textContent = "";
  $("session-needling-details").open = false;
}
function fillSessionFields(row) {
  const details = row?.details
    ? readSessionDetails(row.details)
    : emptySessionDetails();
  for (const key of ["evolution", "passive", "exercise"])
    $(`session-${key}`).value = row?.[key] ?? "";
  $("session-incidents").value = details.incidents;
  for (const key of ["epi", "dry_needling"])
    for (const field of ["area", "parameters", "needles"])
      $(`session-${key}-${field}`).value = details[key][field] ?? "";
}
function detailsFromValues(values) {
  return readSessionDetails(
    {
      incidents: values.incidents,
      ...Object.fromEntries(
        ["epi", "dry_needling"].map((key) => [
          key,
          {
            area: values[`${key}-area`],
            parameters: values[`${key}-parameters`],
            needles: needleCount(values[`${key}-needles`]),
          },
        ]),
      ),
    },
    false,
  );
}
let appointment = null,
  session = null,
  appointmentBaseline = null,
  sessionBaseline = null,
  patients = [],
  appointments = [],
  loadedAnchor = null,
  loadedWeek = null,
  displayedDay = null,
  newMode = false;
let repaintCalendar = () => {};
let agendaActions;
let paymentTools;
const appointmentValues = () => ({
  patient_id: $("appointment-patient").value,
  start: $("appointment-start").value,
  minutes: $("appointment-minutes").value,
  status: $("appointment-status").value,
  visit_type: $("appointment-visit-type").value,
});
const sessionValues = () =>
  Object.fromEntries(sessionFields.map((f) => [f, $(`session-${f}`).value]));
const changed = (current, baseline) =>
  baseline !== null && JSON.stringify(current) !== JSON.stringify(baseline);
const appointmentDirty = () =>
  !$("agenda-editor").hidden &&
  changed(appointmentValues(), appointmentBaseline);
const sessionDirty = () =>
  !$("session-form").hidden && changed(sessionValues(), sessionBaseline);
export const hasAgendaChanges = () =>
  appointmentDirty() || sessionDirty() || Boolean(paymentTools?.hasChanges());
const confirmDiscard = () =>
  !hasAgendaChanges() ||
  window.confirm(
    "Hay cambios sin guardar en la cita o sesión ficticia. ¿Quieres descartarlos?",
  );
export function clearAgendaData() {
  paymentTools?.clear();
  agendaActions?.clear();
  appointment = session = appointmentBaseline = sessionBaseline = null;
  patients = [];
  appointments = [];
  newMode = false;
  loadedAnchor = loadedWeek = null;
  $("agenda-date").value = clinicToday();
  $("agenda-list").removeAttribute("data-weekday-count");
  $("agenda-week").removeAttribute("aria-busy");
  $("agenda-outside-note").hidden = true;
  $("agenda-list").replaceChildren();
  $("agenda-editor").hidden = true;
  $("session-form").hidden = true;
  $("agenda-loaded-day").textContent = "";
  $("agenda-editor-title").textContent = "";
  $("session-state").textContent = "";
  $("appointment-patient").replaceChildren();
  clearPatientSearch();
  $("appointment-start").value = "";
  $("appointment-minutes").value = String(APPOINTMENT_MINUTES);
  $("appointment-status").value = "scheduled";
  $("appointment-visit-type").value = "follow_up";
  clearSessionFields();
  clearExercisePicker();
  clearCalendarDialogs();
  repaintCalendar();
}
const clinicToday = () =>
  new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Madrid",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
const validDay = (day) =>
  /^\d{4}-\d{2}-\d{2}$/.test(day) &&
  day >= "2020-01-01" &&
  day <= "2100-12-31" &&
  Number.isFinite(Date.parse(day));
export function installAgendaTools({
  client,
  run,
  isAuthorized,
  message,
  openAppointmentInTab,
  hasOtherChanges = () => false,
  onFinish,
}) {
  installCalendarLayout();
  paymentTools = installPaymentTools({ client, run, isAuthorized, message });
  $("agenda-date").value = clinicToday();
  installExercisePicker({
    isEditable: () =>
      isAuthorized() &&
      !$("session-form").hidden &&
      !$("session-fields").disabled,
    message,
  });
  async function showSessionIdentity(row, saved, current) {
    let author = saved?.details?.author;
    if (!author?.name && remotePractice) {
      try {
        author = (await practicePart(client, "profile")).value;
      } catch {
        author = null;
      }
    }
    if (!current()) return;
    const date = new Intl.DateTimeFormat("es-ES", {
      timeZone: "Europe/Madrid",
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(row.starts_at));
    $("session-record-identity").textContent =
      `Fecha del servicio: ${date} · Profesional: ${author?.name || saved?.clinician_id || row.clinician_id}${author?.registration ? " · Colegiado " + author.registration : ""}${saved?.created_at ? " · Registro: " + new Intl.DateTimeFormat("es-ES", { timeZone: "Europe/Madrid", dateStyle: "medium", timeStyle: "short" }).format(new Date(saved.created_at)) : ""}`;
  }
  function fail(error, save = false) {
    if (["42501", "PGRST301", "PGRST303"].includes(error?.code)) {
      clearAgendaData();
      message(
        "La sesión no permite acceder a la agenda. Sal y vuelve a entrar.",
      );
    } else if (error?.code === "23P01")
      message(
        "La cita se solapa con otra programada o realizada. Elige otro horario; tus datos siguen aquí.",
      );
    else if (error?.code === "40001")
      message(
        "La cita o sesión ha cambiado. Tu texto sigue aquí. Carga la versión guardada antes de reintentar.",
      );
    else if (["22023", "22007", "22008"].includes(error?.code))
      message(
        "Revisa fecha, hora, duración y textos. Las horas ambiguas o inexistentes por cambio horario no se admiten.",
      );
    else
      message(
        save
          ? "No se pudo confirmar el guardado. Conserva tu borrador y carga la versión guardada antes de reintentar."
          : "No se pudo cargar la agenda. Comprueba la conexión y vuelve a intentarlo.",
      );
  }
  function restoreLocks() {
    $("appointment-fields").disabled =
      !!appointment &&
      (appointment.status === "completed" || appointment.patient_archived);
    $("appointment-patient-lock").disabled = !!appointment;
    $("appointment-patient-search-field").hidden = !!appointment;
    $("session-fields").disabled =
      !appointment ||
      appointment.status === "cancelled" ||
      appointment.patient_archived;
    refreshExercisePicker();
    paymentTools.restore();
  }
  function lockEditors() {
    paymentTools.lock();
    $("appointment-fields").disabled = true;
    $("session-fields").disabled = true;
  }
  function renderWeek(day) {
    displayedDay = day;
    renderWeeklyCalendar({
      anchor: day,
      appointments,
      loaded: loadedWeek === mondayOf(day),
      onSlot: (date, hour) => {
        if (!agendaActions?.slot(date, hour)) prepareNew(date, hour);
      },
      onAppointment: selectAppointment,
    });
    agendaActions?.paint();
  }
  function selectAppointment(id) {
    if (!isAuthorized()) return;
    const selected = appointments.find((row) => row.id === id);
    if (selected && agendaActions?.select(selected)) return;
    if (openAppointmentInTab) {
      const row = appointments.find((entry) => entry.id === id);
      if (row) {
        if (!hasAgendaChanges()) resetEditor();
        openAppointmentInTab(row);
      }
      return;
    }
    run(async (current) => {
      if (confirmDiscard()) await open(id, current);
    });
  }
  repaintCalendar = () => renderWeek($("agenda-date").value || clinicToday());
  function renderPatients() {
    const previous = $("appointment-patient").value,
      query = appointment
        ? ""
        : normalizedName($("appointment-patient-search").value),
      options = patients.filter((p) => normalizedName(p.name).includes(query));
    if (appointment && !options.some((p) => p.id === appointment.patient_id))
      options.push({
        id: appointment.patient_id,
        name: appointment.patient_name,
      });
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = "Selecciona un paciente";
    $("appointment-patient").replaceChildren(placeholder);
    for (const p of options) {
      const option = document.createElement("option");
      option.value = p.id;
      option.textContent = p.name;
      $("appointment-patient").append(option);
    }
    if (options.some((p) => p.id === previous))
      $("appointment-patient").value = previous;
    $("appointment-patient-results").textContent = !query
      ? ""
      : options.length
        ? `${options.length} ${options.length === 1 ? "paciente encontrado" : "pacientes encontrados"}. Selecciona el paciente para confirmar.`
        : "No se han encontrado pacientes con ese nombre.";
  }
  $("appointment-patient-search").addEventListener("input", renderPatients);
  function renderStoredWeek(day) {
    renderWeek(day);
    renderPatients();
    const fragment = document.createDocumentFragment();
    for (const row of appointments) {
      const item = document.createElement("li"),
        button = document.createElement("button");
      button.type = "button";
      button.textContent = appointmentLabel(row, true);
      button.addEventListener("click", () => selectAppointment(row.id));
      item.append(button);
      fragment.append(item);
    }
    const monday = mondayOf(day);
    $("agenda-list").dataset.weekdayCount = String(
      appointments.filter((row) => intersectsWeekdays(row, monday)).length,
    );
    $("agenda-list").replaceChildren(fragment);
    const outside = appointments.filter(
      (row) => !hasVisibleSlot(row, monday),
    ).length;
    $("agenda-outside-note").textContent =
      `${outside} citas guardadas fuera de la cuadrícula. Puedes abrirlas en «Listado de citas guardadas».`;
    $("agenda-outside-note").hidden = outside === 0;
  }
  async function loadWeek(day, isCurrent) {
    let committed = false;
    $("agenda-week").setAttribute("aria-busy", "true");
    try {
      const { data, error } = await client.rpc("clinical_agenda_week", {
        p_day: day,
      });
      if (!isCurrent()) return false;
      if (error) {
        fail(error);
        return false;
      }
      const monday = mondayOf(day);
      if (
        !data ||
        data.week_start !== monday ||
        data.week_end !== dayShift(monday, 4) ||
        !Array.isArray(data.appointments) ||
        !Array.isArray(data.patients)
      )
        throw new Error();
      loadedAnchor = day;
      loadedWeek = monday;
      patients = data.patients;
      appointments = data.appointments;
      $("agenda-date").value = day;
      $("agenda-loaded-day").textContent =
        `${shortDate(monday)} al ${shortDate(dayShift(monday, 4))} · Carcaixent`;
      renderStoredWeek(day);
      committed = true;
      return true;
    } finally {
      if (isCurrent()) {
        $("agenda-week").removeAttribute("aria-busy");
        if (!committed)
          $("agenda-date").value =
            loadedAnchor ?? displayedDay ?? clinicToday();
      }
    }
  }
  function resetEditor() {
    paymentTools.clear();
    appointment = session = appointmentBaseline = sessionBaseline = null;
    newMode = false;
    clearPatientSearch();
    $("agenda-editor").hidden = true;
    $("session-form").hidden = true;
    clearSessionFields();
    clearExercisePicker();
  }
  function requestWeek(day) {
    if (!validDay(day)) {
      $("agenda-date").value = loadedAnchor ?? displayedDay ?? clinicToday();
      message("Elige una fecha entre 2020 y 2100.");
      return;
    }
    run(async (isCurrent) => {
      if (!isAuthorized()) return;
      if (!confirmDiscard()) {
        $("agenda-date").value = loadedAnchor ?? displayedDay ?? clinicToday();
        return;
      }
      lockEditors();
      try {
        if (await loadWeek(day, isCurrent)) {
          resetEditor();
          message(
            appointments.length
              ? "Semana cargada. Toca un hueco para añadir una cita o abre una cita guardada."
              : "No hay citas guardadas en esta semana.",
          );
        }
      } finally {
        if (isCurrent()) {
          if (loadedAnchor) $("agenda-date").value = loadedAnchor;
          restoreLocks();
        }
      }
    });
  }
  function fillAppointment(row) {
    const type = visitType(row.visit_type);
    $("appointment-visit-type").querySelector(
      '[value="unclassified"]',
    ).disabled = type !== "unclassified";
    $("appointment-visit-type").value = type;
    appointment = row;
    newMode = false;
    clearPatientSearch();
    renderPatients();
    $("appointment-patient").value = row.patient_id;
    $("appointment-start").value = localInput(row.starts_at);
    $("appointment-minutes").value = String(
      (Date.parse(row.ends_at) - Date.parse(row.starts_at)) / 60000,
    );
    $("appointment-status").value =
      row.status === "completed" ? "completed" : row.status;
    appointmentBaseline = appointmentValues();
    $("agenda-editor-title").textContent =
      `${row.patient_name} · cita versión ${row.revision}`;
    $("agenda-editor").hidden = false;
    restoreLocks();
  }
  async function open(id, isCurrent, reload = true) {
    lockEditors();
    try {
      if (
        reload &&
        !(await loadWeek(loadedAnchor ?? $("agenda-date").value, isCurrent))
      )
        return;
      const row = appointments.find((a) => a.id === id);
      if (!row) {
        message(
          "La cita ya no está en esta semana. Revisa la agenda actualizada.",
        );
        return;
      }
      const { data, error } = await client.rpc("clinical_session_get_test", {
        p_appointment_id: id,
      });
      if (!isCurrent()) return;
      if (error) {
        fail(error);
        return;
      }
      if (
        data &&
        (data.appointment_id !== id || data.patient_id !== row.patient_id)
      )
        throw new Error();
      clearExercisePicker();
      fillAppointment(row);
      await paymentTools.load(row, isCurrent);
      if (!isCurrent()) return;
      session = data;
      fillSessionFields(data);
      sessionBaseline = sessionValues();
      await showSessionIdentity(row, data, isCurrent);
      if (!isCurrent()) return;
      $("session-form").hidden = false;
      $("session-state").textContent = row.patient_archived
        ? "Paciente archivado: solo lectura."
        : row.status === "cancelled"
          ? "Cita cancelada: no admite registrar sesión."
          : data
            ? `Sesión guardada · versión ${data.revision}`
            : "Puedes registrar la sesión de esta cita. Al guardarla quedará realizada.";
      restoreLocks();
      message("Cita y sesión ficticias cargadas desde la base privada.");
      return true;
    } finally {
      if (isCurrent()) restoreLocks();
    }
  }
  agendaActions = installAgendaActions({
    run,
    isAuthorized,
    message,
    hasChanges: () => hasAgendaChanges() || hasOtherChanges(),
    open: (row) => {
      if (openAppointmentInTab) openAppointmentInTab(row);
      else run((current) => open(row.id, current));
    },
    save: async (row, start, status, current) => {
      const { data, error } = await client.rpc(
        "clinical_appointment_save_typed",
        {
          p_id: row.id,
          p_expected_revision: row.revision,
          p_patient_id: row.patient_id,
          p_start_local: start,
          p_minutes:
            status === "cancelled" ? savedMinutes(row) : APPOINTMENT_MINUTES,
          p_status: status,
          p_visit_type: visitType(row.visit_type),
        },
      );
      if (!current()) return { ok: false };
      if (
        error ||
        data?.id !== row.id ||
        data.patient_id !== row.patient_id ||
        data.revision !== row.revision + 1 ||
        data.status !== status
      ) {
        if (["42501", "PGRST301", "PGRST303"].includes(error?.code))
          fail(error, true);
        return {
          ok: false,
          reload: error?.code !== "23P01" && error?.code !== "22023",
          message:
            error?.code === "23P01"
              ? "Ese horario se solapa con otra cita. Elige otra hora; la cita conserva su horario anterior."
              : error?.code === "40001"
                ? "La cita ha cambiado. Cierra este cuadro, actualiza la semana y vuelve a elegirla."
                : error?.code === "22023"
                  ? "Revisa la fecha y la hora. Las citas realizadas no se pueden mover ni cancelar."
                  : "No se ha podido confirmar el cambio. Cierra este cuadro y actualiza la semana antes de reintentar.",
        };
      }
      const updated = { ...row, ...data };
      const day =
        loadedAnchor || displayedDay || localInput(data.starts_at).slice(0, 10);
      const monday = mondayOf(day);
      appointments = appointments.filter((item) => item.id !== row.id);
      if (
        localInput(updated.starts_at) < dayShift(monday, 7) + "T00:00" &&
        localInput(updated.ends_at) > monday + "T00:00"
      )
        appointments.push(updated);
      renderStoredWeek(day);
      return { ok: true, refreshed: await loadWeek(day, current) };
    },
  });
  $("agenda-load").addEventListener("click", () =>
    requestWeek($("agenda-date").value),
  );
  $("agenda-date").addEventListener("change", () =>
    requestWeek($("agenda-date").value),
  );
  $("agenda-prev").addEventListener("click", () =>
    requestWeek(dayShift($("agenda-date").value, -7)),
  );
  $("agenda-next").addEventListener("click", () =>
    requestWeek(dayShift($("agenda-date").value, 7)),
  );
  $("agenda-today").addEventListener("click", () => requestWeek(clinicToday()));
  renderWeek($("agenda-date").value);
  function prepareNew(day, hour = 9, fromSlot = true) {
    if (!validDay(day)) {
      message("Elige una fecha entre 2020 y 2100.");
      return;
    }
    let focusPatient = false;
    const completed = run(async (isCurrent) => {
      if (!isAuthorized() || !confirmDiscard()) return;
      lockEditors();
      try {
        if (!(await loadWeek(day, isCurrent))) return;
        if (!fromSlot)
          hour =
            HOURS.find(
              (candidate) =>
                candidate >= 9 &&
                !slotAppointments(appointments, day, candidate).some(
                  (row) => row.status !== "cancelled",
                ),
            ) ?? 9;
        const occupied =
          fromSlot &&
          slotAppointments(appointments, day, hour).find(
            (row) => row.status !== "cancelled",
          );
        if (occupied) {
          if (openAppointmentInTab) {
            message(
              "Ese hueco ya tiene una cita. Pulsa la cita actualizada para abrirla en una pestaña nueva.",
            );
            return;
          }
          await open(occupied.id, isCurrent, false);
          if (isCurrent())
            message(
              "Ese hueco ya tiene una cita. Se ha abierto la cita guardada.",
            );
          return;
        }
        if (!patients.length) {
          message("Crea primero una ficha de paciente activa en Pacientes.");
          return;
        }
        resetEditor();
        newMode = true;
        renderPatients();
        $("appointment-patient").value = "";
        $("appointment-start").value =
          `${day}T${String(hour).padStart(2, "0")}:00`;
        $("appointment-minutes").value = String(APPOINTMENT_MINUTES);
        $("appointment-status").value = "scheduled";
        $("appointment-visit-type").querySelector(
          '[value="unclassified"]',
        ).disabled = true;
        $("appointment-visit-type").value = "follow_up";
        appointmentBaseline = appointmentValues();
        $("agenda-editor-title").textContent = "Nueva cita ficticia";
        $("agenda-editor").hidden = false;
        restoreLocks();
        message(
          "Elige el paciente y confirma la cita. La fecha y la hora ya están preparadas.",
        );
        focusPatient = true;
      } finally {
        if (isCurrent()) restoreLocks();
      }
    });
    return Promise.resolve(completed).then(() => {
      if (
        focusPatient &&
        isAuthorized() &&
        newMode &&
        !$("agenda-panel").hidden
      ) {
        $("agenda-editor").scrollIntoView({ block: "start" });
        $("appointment-patient-search").focus({ preventScroll: true });
      }
    });
  }
  $("agenda-new").addEventListener("click", () => {
    const day = $("agenda-date").value || loadedAnchor || clinicToday(),
      monday = mondayOf(day);
    prepareNew(day > dayShift(monday, 4) ? monday : day, 9, false);
  });
  async function saveAppointment(isCurrent, preserveSessionDraft = false) {
    if (!isAuthorized() || (!newMode && !appointment)) return;
    if (paymentTools.hasChanges() && !preserveSessionDraft) {
      message(
        "Guarda el cobro antes de modificar la cita, o usa Guardar y cerrar pestaña.",
      );
      return;
    }
    if (sessionDirty() && !preserveSessionDraft) {
      message(
        "Guarda o descarta el borrador de sesión antes de cambiar la cita.",
      );
      return;
    }
    if (
      appointment &&
      (appointment.status === "completed" || appointment.patient_archived)
    )
      return;
    const sent = appointmentValues(),
      previous = appointment;
    lockEditors();
    try {
      const { data, error } = await client.rpc(
        "clinical_appointment_save_typed",
        {
          p_id: previous?.id ?? null,
          p_expected_revision: previous?.revision ?? null,
          p_patient_id: sent.patient_id,
          p_start_local: sent.start,
          p_minutes:
            sent.status === "cancelled" && previous
              ? savedMinutes(previous)
              : APPOINTMENT_MINUTES,
          p_status: sent.status,
          p_visit_type: sent.visit_type,
        },
      );
      if (!isCurrent()) return;
      if (error) {
        fail(error, true);
        return;
      }
      if (
        !data?.id ||
        data.revision !== (previous ? previous.revision + 1 : 1)
      ) {
        fail(null, true);
        return;
      }
      fillAppointment({
        ...data,
        patient_name:
          patients.find((p) => p.id === data.patient_id)?.name ??
          previous?.patient_name,
        patient_archived: false,
        session_id: null,
      });
      await paymentTools.load(appointment, isCurrent);
      if (!isCurrent()) return;
      if (!preserveSessionDraft) {
        session = null;
        clearSessionFields();
        clearExercisePicker();
        sessionBaseline = sessionValues();
      }
      $("session-form").hidden = false;
      await showSessionIdentity(appointment, null, isCurrent);
      if (!isCurrent()) return;
      $("session-state").textContent =
        data.status === "cancelled"
          ? "Cita cancelada: no admite registrar sesión."
          : "Cita preparada para registrar una sesión ficticia.";
      if (await loadWeek(localInput(data.starts_at).slice(0, 10), isCurrent)) {
        message("Cita ficticia guardada en la agenda privada.");
        return true;
      }
    } finally {
      if (isCurrent()) restoreLocks();
    }
  }
  $("appointment-form").addEventListener("submit", (event) => {
    event.preventDefault();
    run(saveAppointment);
  });
  async function saveSession(isCurrent) {
    if (
      !isAuthorized() ||
      !appointment ||
      appointment.status === "cancelled" ||
      appointment.patient_archived
    )
      return;
    if (appointmentDirty()) {
      message(
        "Guarda o descarta los cambios de la cita antes de registrar la sesión.",
      );
      return;
    }
    const sent = sessionValues(),
      previous = session;
    let details;
    try {
      details = detailsFromValues(sent);
    } catch (error) {
      message(error.message);
      return;
    }
    const { data, error } = await client.rpc("clinical_session_save_details", {
      p_id: previous?.id ?? null,
      p_expected_revision: previous?.revision ?? null,
      p_appointment_id: appointment.id,
      p_evolution: sent.evolution,
      p_passive: sent.passive,
      p_exercise: sent.exercise,
      p_details: details,
    });
    if (!isCurrent()) return;
    if (error) {
      fail(error, true);
      return;
    }
    if (
      !data?.id ||
      data.appointment_id !== appointment.id ||
      data.revision !== (previous ? previous.revision + 1 : 1)
    ) {
      fail(null, true);
      return;
    }
    session = data;
    sessionBaseline = sent;
    await showSessionIdentity(appointment, data, isCurrent);
    if (!isCurrent()) return;
    appointment = {
      ...appointment,
      status: "completed",
      revision: appointment.revision + (previous ? 0 : 1),
      session_id: data.id,
    };
    appointmentBaseline = appointmentValues();
    $("appointment-status").value = "completed";
    appointmentBaseline = appointmentValues();
    $("session-state").textContent =
      `Sesión guardada · versión ${data.revision}`;
    restoreLocks();
    if (
      await loadWeek(localInput(appointment.starts_at).slice(0, 10), isCurrent)
    ) {
      message(
        sessionDirty()
          ? "Sesión guardada. Hay texto posterior sin guardar."
          : "Sesión ficticia guardada; la cita queda realizada.",
      );
      return true;
    }
  }
  $("session-form").addEventListener("submit", (event) => {
    event.preventDefault();
    run(saveSession);
  });
  $("agenda-close").addEventListener("click", () => {
    if (!confirmDiscard()) return;
    resetEditor();
    if (onFinish) {
      onFinish();
      return;
    }
    window.scrollTo({ top: 0, behavior: "instant" });
    fitCalendar();
  });
  $("agenda-refresh").addEventListener("click", () =>
    run(async (isCurrent) => {
      if (isAuthorized() && appointment && confirmDiscard())
        await open(appointment.id, isCurrent);
    }),
  );
  async function saveAndFinish(isCurrent) {
    if (!isAuthorized() || !appointment) return false;
    if (
      paymentTools.hasChanges() &&
      (!(await paymentTools.save(isCurrent)) || !isCurrent())
    )
      return false;
    if (appointmentDirty()) {
      if (!$("appointment-form").reportValidity()) return false;
      if (sessionDirty() && $("appointment-status").value === "cancelled") {
        message(
          "La cita tiene un borrador de sesión. Guarda la sesión o descártala antes de cancelar la cita.",
        );
        return false;
      }
      if (!(await saveAppointment(isCurrent, true)) || !isCurrent())
        return false;
    }
    if (sessionDirty() && !$("session-form").reportValidity()) return false;
    if (sessionDirty() && (!(await saveSession(isCurrent)) || !isCurrent()))
      return false;
    if (hasAgendaChanges()) {
      message(
        "Hay texto posterior sin guardar. Revísalo y vuelve a pulsar Guardar y cerrar pestaña.",
      );
      return false;
    }
    return isCurrent();
  }
  window.addEventListener("beforeunload", (event) => {
    if (hasAgendaChanges()) {
      event.preventDefault();
      event.returnValue = "";
    }
  });
  return {
    openAppointment: (id, day) =>
      run(async (isCurrent) => {
        $("agenda-date").value = day;
        await open(id, isCurrent);
      }),
    refreshWeek: () =>
      loadedAnchor
        ? run((isCurrent) => loadWeek(loadedAnchor, isCurrent))
        : undefined,
    saveAndFinish,
  };
}
