import { env } from "./env.js";

// No hay panel admin para editar estos valores todavía, así que viven como
// constantes en vez de una tabla de configuración sin UI. Confirmado con
// el negocio: 15 min de buffer entre citas, 1h de anticipación mínima (era 2h hasta el 2026-11-20).
export const BUFFER_MINUTES = 15;
export const MIN_LEAD_MINUTES = 60;
// Los turnos se ofrecen en hora en punto: el corte básico dura 45 min y con
// el buffer ocupa la hora completa, así que empezar a las :30 solo desalinea
// la agenda del día sin ganar un cupo real.
export const SLOT_STEP_MINUTES = 60;

export const BUSINESS_TIMEZONE = env.BUSINESS_TIMEZONE;

// El número de WhatsApp del propio bot (al que le escribe el cliente para
// reservar). NO es ESCALATION_PHONE — ese es el celular del dueño/staff para
// avisos internos, un número completamente distinto. Mismo valor que
// web/assets/tienda.js y booking.js: si cambia el número del negocio, se
// toca en los dos repos.
export const BOT_WHATSAPP_NUMERO = "51973298407";

// Mismos 3 nombres que web/assets/booking.js — si se agrega o quita un
// barbero, hay que tocar los dos lados (no hay tabla `barberos` todavía).
export const BARBEROS = ["Cieza", "Nilton", "Brayan"] as const;
export type Barbero = (typeof BARBEROS)[number];
// Días de descanso por barbero. Desde el 29-12-2026 el dueño pidió que todos
// trabajen de corrido, así que no hay ninguno. Para volver a ponerlos, basta con
// llenar estos dos mapas (p. ej. Cieza: "miércoles" / Cieza: 3) y el mismo dato
// en `descanso` de web/assets/booking.js.
export const BARBERO_DESCANSO: Partial<Record<Barbero, string>> = {};

/**
 * El mismo día de descanso, pero como número de Date.getDay() (0=domingo).
 * El de arriba es para leerlo (prompt del agente); este es para calcular
 * disponibilidad real por barbero — antes el descanso solo lo respetaba el
 * selector de fechas de la web, no el servidor.
 */
export const BARBERO_DESCANSO_DIA: Partial<Record<Barbero, number>> = {};

/** Texto para los prompts: quién descansa qué día, o que todos trabajan a diario. */
export function textoDescansos(): string {
  const con = BARBEROS.filter((b) => BARBERO_DESCANSO[b]);
  if (con.length === 0) return "Todos trabajan todos los días: ningún barbero tiene día de descanso.";
  return `Descansan: ${con.map((b) => `${b} los ${BARBERO_DESCANSO[b]}`).join(", ")}.`;
}

// Para separar la cita se cobra el precio COMPLETO del servicio por Yape al
// número del negocio. La cita queda en stand-by (ocupa el horario pero no
// está agendada) hasta que llega el comprobante; si no llega, se libera.
export const DEPOSITO_YAPE_NUMERO = "914851374";
export const DEPOSITO_PORCENTAJE = 1;
// Tras el mensaje que pide el adelanto: a los 5 min se le insiste, a los 10
// (5 + 5) se suelta el horario.
export const DEPOSITO_AVISO_MINUTOS = 5;
export const DEPOSITO_EXPIRA_MINUTOS = 10;

/** Cuántas personas pueden venir de acompañante en una misma reserva. */
export const MAX_ACOMPANANTES = 1;
