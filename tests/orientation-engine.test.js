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
      name: "Orugas (beta/gamma 01–04) con histéresis e inversión de signos verificable",
      fn: (assert) => {
        const engine = new OrientationEngine({ emaAlpha: 1.0 });
        engine.calibrate({ alpha: 0, beta: 30, gamma: 0 });

        assert.equal(engine.evaluate({ alpha: 0, beta: 18, gamma: 0 }).command, "ADELANTE", "Δβ = -12° => 01 ADELANTE");
        assert.equal(engine.evaluate({ alpha: 0, beta: 22, gamma: 0 }).command, "ADELANTE", "Histéresis debe mantener en Δβ = -8°");
        assert.equal(engine.evaluate({ alpha: 0, beta: 26, gamma: 0 }).status, "NEUTRAL", "Δβ = -4° vuelve a NEUTRAL");

        assert.equal(engine.evaluate({ alpha: 0, beta: 44, gamma: 0 }).command, "ATRAS", "Δβ = +14° => 02 ATRAS");
        assert.equal(engine.evaluate({ alpha: 0, beta: 30, gamma: -14 }).command, "GIRAR_IZQUIERDA", "Δγ = -14° => 03 GIRAR_IZQUIERDA");
        assert.equal(engine.evaluate({ alpha: 0, beta: 30, gamma: 14 }).command, "GIRAR_DERECHA", "Δγ = +14° => 04 GIRAR_DERECHA");

        // Verificación de signo invertido en beta
        engine.updateConfig({ invertBeta: true });
        assert.equal(engine.evaluate({ alpha: 0, beta: 44, gamma: 0 }).command, "ADELANTE", "Con invertBeta=true, +14° invierte a ADELANTE");
      },
    },
    {
      name: "Cabina (alpha 05–06) cruzando 359°/0° sin saltos y función pura evaluateOrientationPure",
      fn: (assert) => {
        const leftWrap = evaluateOrientationPure(
          { alpha: 17, beta: 0, gamma: 0 },
          { calibration: { calibrated: true, alpha0: 359, beta0: 0, gamma0: 0 } }
        );
        assert.equal(leftWrap.command, "MOVER_IZQUIERDA", "359° -> 17° (+18° >= 15°) => 05 MOVER_IZQUIERDA");

        const rightWrap = evaluateOrientationPure(
          { alpha: 342, beta: 0, gamma: 0 },
          { calibration: { calibrated: true, alpha0: 1, beta0: 0, gamma0: 0 } }
        );
        assert.equal(rightWrap.command, "MOVER_DERECHA", "1° -> 342° (-19° <= -15°) => 06 MOVER_DERECHA");
      },
    },
    {
      name: "Normalización de pantalla (90°/270°), proyección al eje vertical del mundo (+Z), conflictos y ausencia de datos",
      fn: (assert) => {
        const land90 = normalizeScreenTilt(20, -10, 90);
        assert.equal(land90.beta, 10);
        assert.equal(land90.gamma, 20);

        // Teléfono plano (β=0, γ=0): a_world_z = az
        assert.approx(projectLinearAccelToWorldZ({ x: 0, y: 0, z: 6.5 }, { beta: 0, gamma: 0 }), 6.5, 0.01);
        // Teléfono vertical portrait (β=90°, γ=0): a_world_z = ay
        assert.approx(projectLinearAccelToWorldZ({ x: 0, y: 6.5, z: 0 }, { beta: 90, gamma: 0 }), 6.5, 0.01);

        const engine = new OrientationEngine({ emaAlpha: 1.0 });
        engine.calibrate({ alpha: 0, beta: 0, gamma: 0 });

        // Conflicto multi-eje (beta + gamma simultáneos) => DETENER inmediato
        const conflict = engine.evaluate({ alpha: 0, beta: -18, gamma: 18 });
        assert.equal(conflict.status, "CONFLICT");
        assert.equal(conflict.command, "DETENER");
        assert.equal(conflict.priorityImmediate, true);

        // Ausencia de datos / valores null => NO_DATA
        const noData = engine.evaluate({ alpha: null, beta: null, gamma: null });
        assert.equal(noData.status, "NO_DATA");
        assert.equal(noData.command, null);
      },
    },
  ];
}
