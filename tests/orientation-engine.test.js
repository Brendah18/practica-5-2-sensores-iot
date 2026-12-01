/**
 * @file orientation-engine.test.js
 * Pruebas unitarias de OrientationEngine con muestras sintéticas:
 * - Neutral, ruido (filtro EMA), zona muerta 10° orugas / 15° cabina e histéresis.
 * - Diferencia circular de alpha en el cruce 359°/0° en ambos sentidos.
 * - Normalización de pantalla y proyección al eje vertical del mundo (+Z arriba).
 * - Inversión de signos, conflictos multi-eje => DETENER y ausencia de datos (null).
 */

import {
  OrientationEngine,
  circularAngleDeltaDeg,
  normalizeScreenTilt,
  projectLinearAccelToWorldZ,
  evaluateOrientationPure,
} from "../js/orientation-engine.js";

export function getOrientationEngineTests() {
  return [
    {
      name: "Diferencia circular de alpha en el cruce 359°/0° en ambos sentidos",
      fn: (assert) => {
        assert.approx(circularAngleDeltaDeg(5, 355), 10, 0.01, "355° -> 5° debe ser +10°");
        assert.approx(circularAngleDeltaDeg(355, 5), -10, 0.01, "5° -> 355° debe ser -10°");
        assert.approx(circularAngleDeltaDeg(16, 359), 17, 0.01, "359° -> 16° debe ser +17°");
        assert.approx(circularAngleDeltaDeg(343, 1), -18, 0.01, "1° -> 343° debe ser -18°");
      },
    },
    {
      name: "Calibración neutral, zona muerta 10° orugas / 15° cabina y filtro EMA contra ruido",
      fn: (assert) => {
        const engine = new OrientationEngine({ emaAlpha: 0.35 });
        engine.evaluate({ alpha: 120, beta: 35, gamma: 2 });
        assert.equal(engine.calibrate({ alpha: 120, beta: 35, gamma: 2 }).ok, true);

        // Pico aislado de ruido breve (1 sola muestra en +12°) suavizado por EMA queda dentro de zona muerta
        const noisy = engine.evaluate({ alpha: 126, beta: 47, gamma: 5 });
        assert.equal(noisy.status, "NEUTRAL", "Ruido breve suavizado por EMA debe permanecer en NEUTRAL");
        assert.equal(noisy.command, null);

        // Oscilaciones dentro de 10° orugas y 15° cabina -> NEUTRAL
        const inside = engine.evaluate({ alpha: 128, beta: 40, gamma: -4 });
        assert.equal(inside.status, "NEUTRAL");
        assert.equal(inside.isNeutral, true);
      },
    },
    {
      name: "Orugas (beta/gamma 01–04) con zona muerta tranquila 24°, histéresis e inversión de signos",
      fn: (assert) => {
        const engine = new OrientationEngine({ emaAlpha: 1.0 });
        engine.calibrate({ alpha: 0, beta: 30, gamma: 0 });

        // Movimiento leve de 18° permanece en NEUTRAL (cero sensibilidad excesiva)
        assert.equal(engine.evaluate({ alpha: 0, beta: 12, gamma: 0 }).status, "NEUTRAL", "Δβ = -18° queda en zona muerta 24°");
        // Inclinación clara -28° => 01 ADELANTE
        assert.equal(engine.evaluate({ alpha: 0, beta: 2, gamma: 0 }).command, "ADELANTE", "Δβ = -28° => 01 ADELANTE");
        // Histéresis mantiene en -18° (entre 14° y 24°)
        assert.equal(engine.evaluate({ alpha: 0, beta: 12, gamma: 0 }).command, "ADELANTE", "Histéresis debe mantener en Δβ = -18°");
        // Regresa a NEUTRAL en -8°
        assert.equal(engine.evaluate({ alpha: 0, beta: 22, gamma: 0 }).status, "NEUTRAL", "Δβ = -8° vuelve a NEUTRAL");

        assert.equal(engine.evaluate({ alpha: 0, beta: 58, gamma: 0 }).command, "ATRAS", "Δβ = +28° => 02 ATRAS");
        assert.equal(engine.evaluate({ alpha: 0, beta: 30, gamma: -28 }).command, "GIRAR_IZQUIERDA", "Δγ = -28° => 03 GIRAR_IZQUIERDA");
        assert.equal(engine.evaluate({ alpha: 0, beta: 30, gamma: 28 }).command, "GIRAR_DERECHA", "Δγ = +28° => 04 GIRAR_DERECHA");

        // Verificación de signo invertido en beta
        engine.updateConfig({ invertBeta: true });
        assert.equal(engine.evaluate({ alpha: 0, beta: 58, gamma: 0 }).command, "ADELANTE", "Con invertBeta=true, +28° invierte a ADELANTE");
      },
    },
    {
      name: "Cabina (alpha 05–06) cruzando 359°/0° sin saltos y función pura evaluateOrientationPure",
      fn: (assert) => {
        const leftWrap = evaluateOrientationPure(
          { alpha: 33, beta: 0, gamma: 0 },
          { calibration: { calibrated: true, alpha0: 359, beta0: 0, gamma0: 0 } }
        );
        assert.equal(leftWrap.command, "MOVER_IZQUIERDA", "359° -> 33° (+34° >= 30°) => 05 MOVER_IZQUIERDA");

        const rightWrap = evaluateOrientationPure(
          { alpha: 327, beta: 0, gamma: 0 },
          { calibration: { calibrated: true, alpha0: 1, beta0: 0, gamma0: 0 } }
        );
        assert.equal(rightWrap.command, "MOVER_DERECHA", "1° -> 327° (-34° <= -30°) => 06 MOVER_DERECHA");
      },
    },
    {
      name: "Normalización pantalla, proyección +Z, acoplamiento γ↔α sin falsos conflictos, gimbal flip y conflicto real",
      fn: (assert) => {
        const land90 = normalizeScreenTilt(20, -10, 90);
        assert.equal(land90.beta, 10);
        assert.equal(land90.gamma, 20);

        assert.approx(projectLinearAccelToWorldZ({ x: 0, y: 0, z: 6.5 }, { beta: 0, gamma: 0 }), 6.5, 0.01);
        assert.approx(projectLinearAccelToWorldZ({ x: 0, y: 6.5, z: 0 }, { beta: 90, gamma: 0 }), 6.5, 0.01);

        const engine = new OrientationEngine({ emaAlpha: 1.0 });
        engine.calibrate({ alpha: 0, beta: 0, gamma: 0 });

        // Acoplamiento físico real en celular inclinado: γ=-40° con α=+32° => gana 03 GIRAR_IZQUIERDA (sin falso STOP)
        const leanCoupled = engine.evaluate({ alpha: 32, beta: 0, gamma: -40 });
        assert.equal(leanCoupled.status, "ACTIVE");
        assert.equal(leanCoupled.command, "GIRAR_IZQUIERDA");

        // Rotación de cabina en celular inclinado: α=+48° con γ=-28° => gana 05 MOVER_IZQUIERDA (sin falso STOP)
        engine.evaluate({ alpha: 0, beta: 0, gamma: 0 });
        const cabinCoupled = engine.evaluate({ alpha: 48, beta: 0, gamma: -28 });
        assert.equal(cabinCoupled.status, "ACTIVE");
        assert.equal(cabinCoupled.command, "MOVER_IZQUIERDA");

        // Gimbal flip W3C sosteniendo vertical (beta0=80° -> inclinar atrás pasa 90° reportando 180,75,180) => 02 ATRAS
        engine.calibrate({ alpha: 0, beta: 80, gamma: 0 });
        const gimbalBack = engine.evaluate({ alpha: 180, beta: 75, gamma: 180 });
        assert.equal(gimbalBack.status, "ACTIVE");
        assert.equal(gimbalBack.command, "ATRAS");

        // Conflicto real (BETA + GAMMA igual de fuertes: β = -38° y γ = +38°) => DETENER inmediato
        engine.calibrate({ alpha: 0, beta: 0, gamma: 0 });
        const conflict = engine.evaluate({ alpha: 0, beta: -38, gamma: 38 });
        assert.equal(conflict.status, "CONFLICT");
        assert.equal(conflict.command, "DETENER");
        assert.equal(conflict.priorityImmediate, true);

        const noData = engine.evaluate({ alpha: null, beta: null, gamma: null });
        assert.equal(noData.status, "NO_DATA");
        assert.equal(noData.command, null);
      },
    },
  ];
}
