import { describe, expect, it, vi } from "vitest";

// systemPrompt.ts ahora importa config/business.js (para la fecha de hoy en
// la zona horaria del negocio), que a su vez importa config/env.js — se
// mockea por la misma razón que en window.test.ts.
vi.mock("../src/config/env.js", () => ({
  env: {
    PORT: 3000,
    WHATSAPP_VERIFY_TOKEN: "test",
    WHATSAPP_APP_SECRET: "test",
    WHATSAPP_ACCESS_TOKEN: "test",
    WHATSAPP_PHONE_NUMBER_ID: "test",
    ANTHROPIC_API_KEY: "test",
    SUPABASE_URL: "https://example.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "test",
    GOOGLE_SERVICE_ACCOUNT_JSON: "{}",
    GOOGLE_CALENDAR_ID: "test",
    BUSINESS_TIMEZONE: "America/Lima",
    ESCALATION_PHONE: "51900000000",
    RATE_LIMIT_MAX_PER_MINUTE: 20,
    DAILY_TOKEN_BUDGET: 500_000,
    LOG_LEVEL: "silent",
  },
}));

vi.mock("../src/db/repositories/services.js", () => ({
  listActiveServices: vi.fn().mockResolvedValue([
    {
      id: "corte-barba",
      category_id: "cortes",
      booking_group: "Principales",
      name: "Corte + barba",
      duration: "1h",
      duration_minutes: 60,
      price: "60",
      deposit_amount: 50,
      description: "Corte y perfilado de barba.",
      active: true,
    },
    {
      id: "corte",
      category_id: "cortes",
      booking_group: "Opcionales",
      name: "Corte clásico",
      duration: "30min",
      duration_minutes: 30,
      price: "40",
      deposit_amount: null,
      description: "Corte a máquina y tijera.",
      active: true,
    },
    {
      id: "premium",
      category_id: "cortes",
      booking_group: "Opcionales",
      name: "Servicio premium",
      duration: "1h",
      duration_minutes: 60,
      price: "Consultar",
      deposit_amount: null,
      description: "Precio según evaluación.",
      active: true,
    },
  ]),
}));

vi.mock("../src/db/repositories/productos.js", () => ({
  listActiveProducts: vi.fn().mockResolvedValue([
    { id: "p1", name: "Rough MUK Crema Moldeadora", price: 110, description: "Brillo y fijación naturales.", linea: "Rough", stock: 4 },
    { id: "p2", name: "Slick MUK Gomina", price: 110, description: "Acabado muy brillante.", linea: "Slick", stock: 0 },
  ]),
}));

let modoOrdenLlegada = false;
vi.mock("../src/db/repositories/configuracion.js", () => ({
  getModoReserva: async () => ({ ordenLlegada: modoOrdenLlegada, mensaje: "Atendemos por orden de llegada, sin hora." }),
}));

vi.mock("../src/db/repositories/plantillasMedia.js", () => ({
  listActivePlantillas: vi.fn().mockResolvedValue([
    {
      id: "11111111-1111-1111-1111-111111111111",
      nombre: "Catálogo de precios",
      tipo: "image",
      storage_path: "catalogo.jpg",
      descripcion_uso: "Cuando pregunten por precios de todos los servicios juntos.",
      caption: null,
      activo: true,
    },
  ]),
}));

const { buildSystemPrompt } = await import("../src/agent/systemPrompt.js");

describe("buildSystemPrompt", () => {
  it("incluye el catálogo real, agrupado por booking_group", async () => {
    const prompt = await buildSystemPrompt();
    expect(prompt).toContain("Corte + barba");
    expect(prompt).toContain("id: corte-barba");
    expect(prompt).toContain("S/ 60");
    expect(prompt).toContain("pago S/ 50");
    expect(prompt).toContain("Corte clásico");
    expect(prompt).toContain("Principales:");
    expect(prompt).toContain("Opcionales:");
  });

  it("cobra el precio completo cuando el servicio no tiene deposit_amount", async () => {
    const prompt = await buildSystemPrompt();
    const corteLine = prompt.split("\n").find((l) => l.includes("Corte clásico"));
    expect(corteLine).toContain("pago S/ 40");
  });

  it("marca el pago como a coordinar cuando el precio no es un número", async () => {
    const prompt = await buildSystemPrompt();
    const premiumLine = prompt.split("\n").find((l) => l.includes("Servicio premium"));
    expect(premiumLine).toContain("pago a coordinar");
  });

  it("le da al agente el número de Yape y la regla del stand-by", async () => {
    const prompt = await buildSystemPrompt();
    expect(prompt).toContain("914851374");
    expect(prompt).toContain("PAGO POR ADELANTADO");
    expect(prompt).toContain("pendiente_pago");
  });

  /**
   * El bot le respondía a un cliente que "no manejamos venta de productos,
   * solo servicios" mientras la web le vendía esa misma crema. El catálogo
   * de la tienda tiene que estar en el prompt, no solo en una tool.
   */
  it("incluye la tienda MUK con sus precios", async () => {
    const prompt = await buildSystemPrompt();
    expect(prompt).toContain("TIENDA MUK");
    expect(prompt).toContain("Rough MUK Crema Moldeadora");
    expect(prompt).toContain("S/ 110");
  });

  /**
   * Antes se omitía del todo: un cliente que pedía justo el producto agotado
   * no tenía ningún indicio en el prompt de que existe, y el modelo terminaba
   * generalizando a "no vendemos productos" en vez de "ese puntual no hay".
   */
  it("lista lo agotado aparte, solo con el nombre (sin precio ni descripción)", async () => {
    const prompt = await buildSystemPrompt();
    expect(prompt).toContain("Agotados por ahora");
    const lineaAgotado = prompt.split("\n").find((l) => l.includes("Slick MUK Gomina"));
    expect(lineaAgotado).toBeDefined();
    expect(lineaAgotado).not.toContain("S/");
  });

  it("le prohíbe explícitamente negar que se venden productos, con la frase textual que llegó a decir", async () => {
    const prompt = await buildSystemPrompt();
    expect(prompt).toContain("no manejamos venta de productos");
    expect(prompt).toContain("tiene excepción");
  });

  it("incluye la fecha de hoy en formato ISO, para que Claude no la invente", async () => {
    const prompt = await buildSystemPrompt();
    const isoHoy = new Date().toLocaleDateString("en-CA", { timeZone: "America/Lima" });
    expect(prompt).toContain(isoHoy);
    expect(prompt).toContain("FECHA DE HOY");
  });

  it("incluye horario, dirección y política de cancelación reales", async () => {
    const prompt = await buildSystemPrompt();
    expect(prompt).toContain("10:00am–9:00pm");
    expect(prompt).toContain("Todos los días");
    expect(prompt).toContain("30 minutos de antelación");
    expect(prompt).toContain("Jr. Manuel Gonzales Prada 875");
  });

  it("incluye la regla dura de no inventar disponibilidad/precios", async () => {
    const prompt = await buildSystemPrompt();
    expect(prompt.toLowerCase()).toContain("nunca inventes");
  });

  it("instruye escalar ante preguntas de salud y pedidos de hablar con una persona", async () => {
    const prompt = await buildSystemPrompt();
    expect(prompt).toContain("escalar_a_humano");
    expect(prompt.toLowerCase()).toContain("salud");
  });

  it("incluye la multimedia activa con su id y cuándo usarla", async () => {
    const prompt = await buildSystemPrompt();
    expect(prompt).toContain("MULTIMEDIA DISPONIBLE");
    expect(prompt).toContain("11111111-1111-1111-1111-111111111111");
    expect(prompt).toContain("Catálogo de precios");
    expect(prompt).toContain("Cuando pregunten por precios de todos los servicios juntos.");
  });

  describe("campaña: atención por orden de llegada", () => {
    it("con el modo APAGADO conserva el flujo de agendar y el pago por adelantado", async () => {
      modoOrdenLlegada = false;
      const prompt = await buildSystemPrompt();
      expect(prompt).toContain("FLUJO TÍPICO PARA AGENDAR");
      expect(prompt).toContain("PAGO POR ADELANTADO");
      expect(prompt).not.toContain("ORDEN DE LLEGADA");
    });

    it("con el modo ENCENDIDO se reserva el DÍA sin hora y el pago habla del día, no del horario", async () => {
      modoOrdenLlegada = true;
      try {
        const prompt = await buildSystemPrompt();
        expect(prompt).toContain("RESERVAS POR ORDEN DE LLEGADA");
        expect(prompt).toContain("Atendemos por orden de llegada, sin hora.");
        // Si el flujo de horarios siguiera en el prompt, el modelo seguiría ofreciendo horas.
        expect(prompt).not.toContain("FLUJO TÍPICO PARA AGENDAR");
        expect(prompt).toContain("Llama a agendar_cita con la fecha y SIN hora");
        expect(prompt).toContain("PAGO POR ADELANTADO");
        expect(prompt).toContain("separando el\n  día");
        expect(prompt).toContain("la reserva se libera");
        expect(prompt).not.toContain("apartando el\n  horario");
        expect(prompt).not.toContain("ese horario pudo tomarlo otro cliente");
        expect(prompt).toContain("Nunca ofrezcas, propongas ni confirmes una hora");
        // Lo demás del prompt sigue: catálogo y tienda.
        expect(prompt).toContain("Corte + barba");
        expect(prompt).toContain("TIENDA MUK");
      } finally {
        modoOrdenLlegada = false;
      }
    });
  });
});
