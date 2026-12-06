import { getModoReserva } from "../../db/repositories/configuracion.js";

/**
 * Modo «orden de llegada» (Disponibilidad → interruptor): se reserva el DÍA, no la hora. Lo que devuelven las tools que
 * buscan o mueven un horario: no hacen nada y le dicen al agente cómo seguir. null = modo apagado, la tool sigue normal.
 */
export async function bloqueoOrdenLlegada(): Promise<Record<string, unknown> | null> {
  const modo = await getModoReserva();
  if (!modo.ordenLlegada) return null;
  return {
    ok: false,
    error: "orden_de_llegada",
    instrucciones_para_ti:
      "Ahora no hay horas que ofrecer: se reserva el DÍA y se le atiende por orden de llegada (si llega y hay alguien, " +
      "espera su turno). Pregúntale qué día quiere venir y usa agendar_cita con esa fecha, sin hora. Para cambiar de " +
      "día una cita ya hecha, cancélala con cancelar_cita y agenda el día nuevo. Nunca ofrezcas ni confirmes una hora.",
  };
}
