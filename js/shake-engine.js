/**
 * @file shake-engine.js
 * Motor 100 % PURO de detección de sacudida vertical (arriba / abajo) sobre el eje vertical del mundo
 * para accionar la pala/brazo (`07 SUBIR_BRAZO` y `08 BAJAR_BRAZO`) sin doble conteo.
 *
 * ALGORITMO DE DOS FASES (ACELERACIÓN INICIAL + FRENADO OPUESTO):
 * 1. Fase 1 (Impulso inicial): |a_world_z| >= thresholdMs2 (5.0 m/s² inicial ajustable).
 *    - Positivo (+a_world_z >= +5.0) => candidato SUBIR_BRAZO (sacudida hacia arriba).
 *    - Negativo (a_world_z <= -5.0) => candidato BAJAR_BRAZO (sacudida hacia abajo).
 * 2. Fase 2 (Frenado de signo opuesto): dentro de la ventana [100 ms, 300 ms] desde el inicio de Fase 1,
 *    debe aparecer la desaceleración de frenado de signo opuesto (|a_world_z| >= thresholdMs2 * brakeRatio).
 *    - Si ocurre antes de 100 ms o excede 300 ms, se descarta (filtra golpes breves y deriva lenta).
 * 3. Pulso simulado (500 ms) y bloqueo post-sacudida (800 ms):
 *    - Al confirmarse el par impulso+frenado, emite UNA sola vez el comando (`07` o `08`),
 *      mantiene el pulso simulado durante 500 ms y bloquea nuevas detecciones durante 800 ms
 *      para impedir que el rebote cuente el gesto dos veces.
 *    - Mientras reconoce o ejecuta la sacudida, señala `suspendOrientation: true` para que
 *      CommandController suspenda la orientación y exija postura neutral antes de rearmar.
 */

import { SENSOR_DEFAULTS } from "./config.js";

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

export class ShakeEngine {
  constructor(overrides = {}) {
    this.config = {
      thresholdMs2: SENSOR_DEFAULTS.SHAKE_THRESHOLD_MS2,
      brakeRatio: SENSOR_DEFAULTS.SHAKE_BRAKE_RATIO,
      windowMinMs: SENSOR_DEFAULTS.SHAKE_WINDOW_MIN_MS,
      windowMaxMs: SENSOR_DEFAULTS.SHAKE_WINDOW_MAX_MS,
      lockoutMs: SENSOR_DEFAULTS.SHAKE_LOCKOUT_MS,
      pulseDurationMs: SENSOR_DEFAULTS.SHAKE_PULSE_MS,
      ...overrides,
    };

    this.reset();
  }

  updateConfig(partial = {}) {
    if (Number.isFinite(partial.thresholdMs2)) {
      this.config.thresholdMs2 = clamp(partial.thresholdMs2, 2.5, 14.0);
    }
    if (Number.isFinite(partial.windowMinMs)) {
      this.config.windowMinMs = clamp(partial.windowMinMs, 40, 250);
    }
    if (Number.isFinite(partial.windowMaxMs)) {
      this.config.windowMaxMs = clamp(partial.windowMaxMs, this.config.windowMinMs + 50, 600);
    }
    if (Number.isFinite(partial.lockoutMs)) {
      this.config.lockoutMs = clamp(partial.lockoutMs, 300, 2000);
    }
    if (Number.isFinite(partial.pulseDurationMs)) {
      this.config.pulseDurationMs = clamp(partial.pulseDurationMs, 200, 1500);
    }
    return { ...this.config };
  }

  getConfig() {
    return { ...this.config };
  }

  reset() {
    this.state = "IDLE"; // "IDLE" | "PHASE1_UP" | "PHASE1_DOWN" | "PULSE_ACTIVE" | "LOCKOUT"
    this.phase1StartMs = null;
    this.phase1PeakMs2 = 0;
    this.triggeredAtMs = null;
    this.activeCommand = null;
  }

  /**
   * Procesa una muestra de aceleración vertical del mundo (`worldZ` en m/s²) con tiempo monotónico.
   *
   * @param {{ worldZ: number, timestampMs: number }} sample
   * @returns {{
   *   state: string,
   *   triggeredCommand: string | null,
   *   activeCommand: string | null,
   *   pulseJustEnded: boolean,
   *   suspendOrientation: boolean,
   *   worldZ: number,
   *   detail: string
   * }}
   */
  processSample(sample) {
    const worldZ = Number(sample?.worldZ);
    const ts = Number(sample?.timestampMs);
    if (!Number.isFinite(worldZ) || !Number.isFinite(ts)) {
      return {
        state: this.state,
        triggeredCommand: null,
        activeCommand: this.activeCommand,
        pulseJustEnded: false,
        suspendOrientation: this.state !== "IDLE",
        worldZ: 0,
        detail: "Muestra de aceleración inválida o ausente",
      };
    }

    const cfg = this.config;
    const brakeThreshold = cfg.thresholdMs2 * cfg.brakeRatio;
    let pulseJustEnded = false;

    // 1. Gestión de pulso simulado (500 ms) y bloqueo post-sacudida (800 ms)
    if (this.state === "PULSE_ACTIVE") {
      const sinceTrigger = ts - this.triggeredAtMs;
      if (sinceTrigger >= cfg.pulseDurationMs) {
        pulseJustEnded = true;
        this.activeCommand = null;
        if (sinceTrigger >= cfg.lockoutMs) {
          this.state = "IDLE";
          this.triggeredAtMs = null;
        } else {
          this.state = "LOCKOUT";
        }
      }
      return {
        state: this.state,
        triggeredCommand: null,
        activeCommand: this.activeCommand,
        pulseJustEnded,
        suspendOrientation: this.state === "PULSE_ACTIVE",
        worldZ,
        detail: pulseJustEnded
          ? `Pulso simulado (${cfg.pulseDurationMs} ms) finalizado · bloqueo anti-rebote activo`
          : `Pulso simulado activo: ${this.activeCommand} (${Math.round(sinceTrigger)}/${cfg.pulseDurationMs} ms)`,
      };
    }

    if (this.state === "LOCKOUT") {
      const sinceTrigger = ts - this.triggeredAtMs;
      if (sinceTrigger >= cfg.lockoutMs) {
        this.state = "IDLE";
        this.triggeredAtMs = null;
        // Continúa evaluando en IDLE solo si ya transcurrió el bloqueo completo
      } else {
        return {
          state: "LOCKOUT",
          triggeredCommand: null,
          activeCommand: null,
          pulseJustEnded: false,
          suspendOrientation: false,
          worldZ,
          detail: `Bloqueo anti-doble-conteo (${Math.round(sinceTrigger)}/${cfg.lockoutMs} ms)`,
        };
      }
    }

    // 2. Estado IDLE: buscar inicio de Fase 1 (impulso vertical >= thresholdMs2)
    if (this.state === "IDLE") {
      if (worldZ >= cfg.thresholdMs2) {
        this.state = "PHASE1_UP";
        this.phase1StartMs = ts;
        this.phase1PeakMs2 = worldZ;
        return {
          state: this.state,
          triggeredCommand: null,
          activeCommand: null,
          pulseJustEnded: false,
          suspendOrientation: true,
          worldZ,
          detail: `Fase 1 ARRIBA detectada (+${worldZ.toFixed(1)} m/s²) · esperando frenado (${cfg.windowMinMs}–${cfg.windowMaxMs} ms)`,
        };
      }

      if (worldZ <= -cfg.thresholdMs2) {
        this.state = "PHASE1_DOWN";
        this.phase1StartMs = ts;
        this.phase1PeakMs2 = worldZ;
        return {
          state: this.state,
          triggeredCommand: null,
          activeCommand: null,
          pulseJustEnded: false,
          suspendOrientation: true,
          worldZ,
          detail: `Fase 1 ABAJO detectada (${worldZ.toFixed(1)} m/s²) · esperando frenado (${cfg.windowMinMs}–${cfg.windowMaxMs} ms)`,
        };
      }

      return {
        state: "IDLE",
        triggeredCommand: null,
        activeCommand: null,
        pulseJustEnded: false,
        suspendOrientation: false,
        worldZ,
        detail: "Sin sacudida vertical",
      };
    }

    // 3. Estados PHASE1_UP / PHASE1_DOWN: verificar ventana 100–300 ms y frenado de signo opuesto
    const elapsed = ts - this.phase1StartMs;

    if (elapsed > cfg.windowMaxMs) {
      // Expiró la ventana sin frenado válido -> descartar sin disparar
      this.state = "IDLE";
      this.phase1StartMs = null;
      this.phase1PeakMs2 = 0;
      return {
        state: "IDLE",
        triggeredCommand: null,
        activeCommand: null,
        pulseJustEnded: false,
        suspendOrientation: false,
        worldZ,
        detail: `Impulso descartado: sin frenado dentro de ${cfg.windowMaxMs} ms`,
      };
    }

    if (this.state === "PHASE1_UP") {
      if (worldZ > this.phase1PeakMs2) this.phase1PeakMs2 = worldZ;
      if (elapsed >= cfg.windowMinMs && worldZ <= -brakeThreshold) {
        // Confirmado par: Impulso ARRIBA (+) + Frenado (-) dentro de [100, 300] ms => 07 SUBIR_BRAZO
        this.state = "PULSE_ACTIVE";
        this.triggeredAtMs = ts;
        this.activeCommand = "SUBIR_BRAZO";
        this.phase1StartMs = null;
        return {
          state: this.state,
          triggeredCommand: "SUBIR_BRAZO",
          activeCommand: "SUBIR_BRAZO",
          pulseJustEnded: false,
          suspendOrientation: true,
          worldZ,
          detail: `Sacudida ARRIBA confirmada (pico +${this.phase1PeakMs2.toFixed(1)} / frenado ${worldZ.toFixed(1)} m/s² en ${Math.round(elapsed)} ms) → 07 SUBIR_BRAZO`,
        };
      }
    }

    if (this.state === "PHASE1_DOWN") {
      if (worldZ < this.phase1PeakMs2) this.phase1PeakMs2 = worldZ;
      if (elapsed >= cfg.windowMinMs && worldZ >= brakeThreshold) {
        // Confirmado par: Impulso ABAJO (-) + Frenado (+) dentro de [100, 300] ms => 08 BAJAR_BRAZO
        this.state = "PULSE_ACTIVE";
        this.triggeredAtMs = ts;
        this.activeCommand = "BAJAR_BRAZO";
        this.phase1StartMs = null;
        return {
          state: this.state,
          triggeredCommand: "BAJAR_BRAZO",
          activeCommand: "BAJAR_BRAZO",
          pulseJustEnded: false,
          suspendOrientation: true,
          worldZ,
          detail: `Sacudida ABAJO confirmada (pico ${this.phase1PeakMs2.toFixed(1)} / frenado +${worldZ.toFixed(1)} m/s² en ${Math.round(elapsed)} ms) → 08 BAJAR_BRAZO`,
        };
      }
    }

    return {
      state: this.state,
      triggeredCommand: null,
      activeCommand: null,
      pulseJustEnded: false,
      suspendOrientation: true,
      worldZ,
      detail: `Evaluando frenado (${Math.round(elapsed)}/${cfg.windowMaxMs} ms)...`,
    };
  }
}
