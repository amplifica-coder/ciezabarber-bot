import { describe, expect, it, vi } from "vitest";

vi.mock("../src/config/env.js", () => ({ env: { LOG_LEVEL: "silent" } }));
vi.mock("../src/db/client.js", () => ({ supabase: {} }));

const { describirError } = await import("../src/whatsapp-qr/sesion.js");

describe("describirError (WhatsApp por QR)", () => {
  it("un error de Supabase por tabla faltante pide la migración 0034, no «[object Object]»", () => {
    expect(describirError({ code: "PGRST205", message: "Could not find the table" })).toContain("0034");
    expect(describirError({ code: "42P01", message: "relation does not exist" })).toContain("0034");
  });
  it("otros objetos de error muestran su mensaje", () => {
    expect(describirError({ code: "XX", message: "algo falló" })).toBe("algo falló");
  });
  it("Error normal y texto", () => {
    expect(describirError(new Error("boom"))).toBe("boom");
    expect(describirError("texto")).toBe("texto");
  });
});
