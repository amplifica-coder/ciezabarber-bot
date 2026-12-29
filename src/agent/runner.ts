import Anthropic from "@anthropic-ai/sdk";
import { env } from "../config/env.js";
import { logger } from "../lib/logger.js";
import { getHistorialReciente, mapRolParaClaude } from "../db/repositories/mensajes.js";
import { escalarConversacion } from "../db/repositories/conversaciones.js";
import { getTodayUsage, incrementTokenUsage } from "../db/repositories/usage.js";
import { sendTextIfWindowOpen } from "../whatsapp/window.js";
import { buildSystemPrompt } from "./systemPrompt.js";
import { getToolDefinitions, executeTool } from "./tools/index.js";
import type { AgentContext } from "./tools/types.js";

const anthropic = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });

// Haiku 5.5 desde el 29 dic 2026 (Renzo: bajar el gasto de la API; antes Sonnet 5.5).
const MODEL = "claude-haiku-5-5";
/**
 * Si la clave de Anthropic no tiene acceso al modelo principal (404 modelo no
 * encontrado, 403 sin permiso), se reintenta UNA vez con el anterior en vez de
 * dejar sin respuesta a todos los clientes: cada fallo escala la conversación
 * y el bot se calla en ella hasta que alguien la reactive.
 */
const MODEL_RESPALDO = "claude-sonnet-5";

export function esErrorDeAccesoAlModelo(err: unknown): boolean {
  const status = (err as { status?: number } | null)?.status;
  return status === 404 || status === 403;
}
const MAX_TOOL_ITERATIONS = 5;
// Lo que piensa antes de responder también cuenta aquí: con 1024 la respuesta podía cortarse.
const MAX_TOKENS = 4096;
const BUDGET_NOTICE_THROTTLE_MS = 60 * 60_000;

export const FALLBACK_MESSAGE =
  "Disculpa, tuve un problema para procesar tu mensaje. Ya avisé a un asesor de Cieza Barber para que te escriba.";

const BUDGET_EXCEEDED_MESSAGE =
  "Estamos con alta demanda en este momento. Un asesor de Cieza Barber te va a escribir en breve para ayudarte.";

let lastBudgetNoticeAt = 0;

async function notifyBudgetExceededOnce(): Promise<void> {
  const now = Date.now();
  if (now - lastBudgetNoticeAt < BUDGET_NOTICE_THROTTLE_MS) return;
  lastBudgetNoticeAt = now;
  await sendTextIfWindowOpen(env.ESCALATION_PHONE, "Se alcanzó el tope de gasto diario del bot de WhatsApp.").catch(
    (err: unknown) => logger.error({ err }, "No se pudo avisar del tope de gasto excedido"),
  );
}

/**
 * La API de Anthropic exige turnos que alternan estrictamente user/assistant
 * — el historial guardado en `mensajes` no lo garantiza. Varios avisos
 * automáticos (recordatorio de cita, aviso y liberación de adelanto,
 * confirmación de pago, nueva reserva) se guardan como 'assistant' sin
 * ningún turno del cliente en medio; si dos citas en stand-by de la misma
 * persona expiran seguidas, por ejemplo, quedan cuatro mensajes 'assistant'
 * consecutivos en el historial. Sin este colapso, esos huecos rompían la
 * API con un 400 en CADA mensaje siguiente del cliente — no una vez, sino
 * hasta que esos avisos salían de la ventana de los últimos 20 mensajes o
 * 24h — dejándolo sin poder hablar con el bot.
 */
export function colapsarTurnosConsecutivos(mensajes: Anthropic.MessageParam[]): Anthropic.MessageParam[] {
  const resultado: Anthropic.MessageParam[] = [];
  for (const m of mensajes) {
    const anterior = resultado[resultado.length - 1];
    if (anterior && anterior.role === m.role && typeof anterior.content === "string" && typeof m.content === "string") {
      anterior.content = `${anterior.content}\n\n${m.content}`;
    } else {
      resultado.push({ ...m });
    }
  }
  return resultado;
}

/**
 * Además de alternar, la API exige que el primer turno sea 'user'. Si el
 * historial arranca con puro aviso automático (poco común, pero posible si
 * el cliente no escribe hace días y de repente le expira un adelanto justo
 * antes de volver a escribir), se recorta ese prefijo — el mensaje que el
 * cliente acaba de mandar siempre queda al final, así que nunca se vacía.
 */
export function prepararMessages(mensajes: Anthropic.MessageParam[]): Anthropic.MessageParam[] {
  const colapsados = colapsarTurnosConsecutivos(mensajes);
  const primerTurnoUser = colapsados.findIndex((m) => m.role === "user");
  return primerTurnoUser <= 0 ? colapsados : colapsados.slice(primerTurnoUser);
}

/**
 * Ejecuta el loop de tool use hasta que Claude devuelve una respuesta final
 * de texto, o hasta agotar MAX_TOOL_ITERATIONS. Cualquier falla (excepción,
 * o agotar las iteraciones sin resolución) termina en el mensaje de
 * fallback + la conversación escalada — nunca en silencio.
 */
export async function runAgent(ctx: AgentContext, userMessage: string): Promise<string> {
  try {
    const todayUsage = await getTodayUsage();
    if (todayUsage >= env.DAILY_TOKEN_BUDGET) {
      logger.warn({ todayUsage, budget: env.DAILY_TOKEN_BUDGET }, "Tope de gasto diario alcanzado");
      await escalarConversacion(ctx.conversacionId);
      await notifyBudgetExceededOnce();
      return BUDGET_EXCEEDED_MESSAGE;
    }

    const [historial, systemPrompt] = await Promise.all([
      getHistorialReciente(ctx.conversacionId, 20, 24),
      buildSystemPrompt(),
    ]);

    // mapRolParaClaude colapsa 'humano' en 'assistant': la API solo acepta
    // user/assistant, y un mensaje escrito por el staff es, para el cliente,
    // otra respuesta del negocio.
    const historialMapeado: Anthropic.MessageParam[] = historial.map((m) => ({
      role: mapRolParaClaude(m.rol),
      content: m.contenido,
    }));
    historialMapeado.push({ role: "user", content: userMessage });
    const messages = prepararMessages(historialMapeado);

    const tools = getToolDefinitions();

    for (let iteration = 0; iteration < MAX_TOOL_ITERATIONS; iteration++) {
      const peticion = {
        max_tokens: MAX_TOKENS,
        system: [{ type: "text" as const, text: systemPrompt, cache_control: { type: "ephemeral" as const } }],
        tools,
        messages,
      };
      let response;
      try {
        response = await anthropic.messages.create({ model: MODEL, ...peticion });
      } catch (err) {
        if (!esErrorDeAccesoAlModelo(err)) throw err;
        logger.error({ err, modelo: MODEL, respaldo: MODEL_RESPALDO }, "Sin acceso al modelo principal: se usa el de respaldo");
        response = await anthropic.messages.create({ model: MODEL_RESPALDO, ...peticion });
      }

      const usedTokens =
        response.usage.input_tokens +
        response.usage.output_tokens +
        (response.usage.cache_creation_input_tokens ?? 0) +
        (response.usage.cache_read_input_tokens ?? 0);
      incrementTokenUsage(usedTokens).catch((err: unknown) =>
        logger.error({ err }, "No se pudo actualizar el contador de gasto diario"),
      );

      if (response.stop_reason !== "tool_use") {
        const textBlock = response.content.find((b): b is Anthropic.TextBlock => b.type === "text");
        if (textBlock?.text) return textBlock.text;
        break;
      }

      messages.push({ role: "assistant", content: response.content });

      const toolUseBlocks = response.content.filter((b): b is Anthropic.ToolUseBlock => b.type === "tool_use");
      const toolResults: Anthropic.ToolResultBlockParam[] = [];
      for (const block of toolUseBlocks) {
        const result = await executeTool(block.name, block.input, ctx);
        toolResults.push({
          type: "tool_result",
          tool_use_id: block.id,
          content: result.content,
          is_error: result.isError,
        });
      }
      messages.push({ role: "user", content: toolResults });
    }

    logger.warn({ conversacionId: ctx.conversacionId }, "Se agotaron las iteraciones de tools sin respuesta final");
    await escalarConversacion(ctx.conversacionId);
    return FALLBACK_MESSAGE;
  } catch (err) {
    logger.error({ err, conversacionId: ctx.conversacionId }, "Error en el loop del agente");
    await escalarConversacion(ctx.conversacionId).catch(() => {});
    return FALLBACK_MESSAGE;
  }
}

/**
 * Diagnóstico para el panel (solo staff): hace UNA llamada real con el mismo prompt, herramientas y modelo que usa el
 * bot y devuelve el resultado o el error tal cual lo manda Anthropic. Existe porque el loop del agente se traga el
 * error (responde el mensaje de fallback y escala), y los logs de Railway no siempre están a mano.
 */
export async function diagnosticarAgente(): Promise<Record<string, unknown>> {
  const systemPrompt = await buildSystemPrompt();
  const tools = getToolDefinitions();
  const salida: Record<string, unknown> = { modelo: MODEL, herramientas: tools.length, largoPrompt: systemPrompt.length };
  try {
    const r = await anthropic.messages.create({
      model: MODEL,
      max_tokens: MAX_TOKENS,
      system: [{ type: "text", text: systemPrompt, cache_control: { type: "ephemeral" } }],
      tools,
      messages: [{ role: "user", content: "Hola, ¿cuánto cuesta un corte?" }],
    });
    const texto = r.content.find((b): b is Anthropic.TextBlock => b.type === "text")?.text ?? null;
    return {
      ...salida,
      ok: true,
      stop_reason: r.stop_reason,
      tipos: r.content.map((b) => b.type),
      usage: r.usage,
      texto: texto?.slice(0, 300) ?? null,
    };
  } catch (err) {
    const e = err as { status?: number; message?: string; error?: unknown };
    return { ...salida, ok: false, status: e.status ?? null, mensaje: e.message ?? String(err), detalle: e.error ?? null };
  }
}
