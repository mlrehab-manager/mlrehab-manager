import {
  DEFAULT_FEE_CENTS,
  amountToCents,
  validMethod,
  validCents,
} from "../records/billing.mjs";
const $ = (id) => document.getElementById(id);
export function installPaymentTools({ client, run, isAuthorized, message }) {
  let context = null,
    row = null,
    baseline = null,
    epoch = 0,
    invoiced = false,
    loading = false;
  const values = () => ({
    method: $("appointment-payment-method").value || null,
    amount: $("appointment-payment-amount").value,
    received: $("appointment-payment-received").checked,
  });
  const hasChanges = () =>
    context !== null &&
    baseline !== null &&
    JSON.stringify(values()) !== baseline;
  function locks() {
    $("appointment-payment-fields").disabled =
      !context || loading || context.status === "cancelled";
    $("appointment-payment-amount").readOnly = invoiced;
  }
  function clear() {
    epoch++;
    context = row = baseline = null;
    invoiced = loading = false;
    $("appointment-payment-panel").hidden = true;
    $("appointment-payment-panel").open = false;
    $("appointment-payment-form").reset();
    $("appointment-payment-result").textContent = "";
    locks();
  }
  async function load(appointment, current = () => true) {
    const attempt = ++epoch;
    context = appointment;
    row = baseline = null;
    loading = true;
    invoiced = false;
    $("appointment-payment-panel").hidden = false;
    $("appointment-payment-form").reset();
    locks();
    const { data, error } = await client.rpc("clinical_payment_get", {
      p_appointment_id: appointment.id,
    });
    if (attempt !== epoch || !current() || !isAuthorized()) return;
    loading = false;
    if (error || !data || typeof data.invoiced !== "boolean") {
      loading = true;
      locks();
      $("appointment-payment-result").textContent =
        "No se pudo cargar el cobro. Vuelve a cargar la cita antes de editar el pago.";
      return;
    }
    row = data.payment;
    if (
      row &&
      (row.appointment_id !== appointment.id ||
        row.patient_id !== appointment.patient_id ||
        !validMethod(row.method) ||
        !validCents(row.amount_cents) ||
        typeof row.received !== "boolean")
    )
      throw new Error("Cobro no válido");
    invoiced = data.invoiced;
    $("appointment-payment-method").value = row?.method || "";
    $("appointment-payment-amount").value = (
      (row?.amount_cents ?? DEFAULT_FEE_CENTS) / 100
    )
      .toFixed(2)
      .replace(".", ",");
    $("appointment-payment-received").checked = row?.received ?? false;
    baseline = JSON.stringify(values());
    locks();
    $("appointment-payment-result").textContent = invoiced
      ? "Importe incluido en una factura. Puedes actualizar el cobro; para cambiar el importe, rectifica primero la factura."
      : row
        ? "Cobro guardado."
        : "Pago sin registrar. La tarifa propuesta es de 35 €.";
  }
  async function save(current) {
    if (
      !isAuthorized() ||
      !context ||
      loading ||
      context.status === "cancelled" ||
      baseline === null
    )
      return false;
    let sent;
    try {
      const v = values();
      sent = {
        p_appointment_id: context.id,
        p_expected_revision: row?.revision ?? null,
        p_method: v.method,
        p_amount_cents: amountToCents(v.amount),
        p_received: v.received,
      };
      if (v.received && !v.method) throw new Error();
    } catch {
      message(
        "Indica un importe válido y elige efectivo o Bizum si has recibido el pago.",
      );
      return false;
    }
    loading = true;
    locks();
    const attempt = epoch;
    const { data, error } = await client.rpc("clinical_payment_save", sent);
    if (!current() || attempt !== epoch || !isAuthorized()) return false;
    loading = false;
    locks();
    if (
      error ||
      data?.appointment_id !== context.id ||
      data.patient_id !== context.patient_id ||
      data.revision !== (sent.p_expected_revision ?? 0) + 1
    ) {
      message(
        error?.code === "40001"
          ? "El cobro ha cambiado. Tu texto sigue aquí; carga el cobro guardado antes de reintentar."
          : error?.code === "55000"
            ? "El importe ya está facturado. Emite una rectificativa antes de cambiarlo."
            : "No se pudo confirmar el cobro. Carga el cobro guardado antes de reintentar.",
      );
      return false;
    }
    row = data;
    baseline = JSON.stringify(values());
    $("appointment-payment-result").textContent = "Cobro guardado.";
    message("Cobro guardado en la base privada.");
    return true;
  }
  $("appointment-payment-form").addEventListener("submit", (event) => {
    event.preventDefault();
    run(save);
  });
  $("appointment-payment-reload").addEventListener("click", () =>
    run(
      (current) =>
        context &&
        (!hasChanges() ||
          confirm(
            "Hay cambios sin guardar en el cobro. ¿Quieres cargar la versión guardada?",
          )) &&
        load(context, current),
    ),
  );
  document.addEventListener("mlrehab:idle", locks);
  clear();
  return {
    clear,
    load,
    save,
    hasChanges,
    lock: () => {
      $("appointment-payment-fields").disabled = true;
    },
    restore: locks,
  };
}
