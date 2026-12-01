/**
 * @file shake-engine.test.js
 * Pruebas unitarias de ShakeEngine (eje vertical del mundo):
 * - Sacudida ARRIBA (+5 m/s² + frenado negativo en 100–300 ms) => 07 SUBIR_BRAZO.
 * - Sacudida ABAJO (-5 m/s² + frenado positivo en 100–300 ms) => 08 BAJAR_BRAZO.
 * - Bloqueo 800 ms anti-doble-conteo (rebote fuerte no cuenta dos veces) + pulso simulado 500 ms.
 * - Rechazo de pico sin frenado, rebote demasiado rápido (<100 ms) y deriva lenta (>300 ms).
 */

import { ShakeEngine } from "../js/shake-engine.js";

export function getShakeEngineTests() {
  return [
    {
      name: "Sacudida vertical ARRIBA (impulso +6.0 m/s² y frenado -2.8 m/s² en 160 ms) => 07 SUBIR_BRAZO sin doble conteo",
      fn: (assert) => {
        const shake = new ShakeEngine();

        const p1 = shake.processSample({ worldZ: 6.0, timestampMs: 1000 });
        assert.equal(p1.state, "PHASE1_UP");
        assert.equal(p1.triggeredCommand, null);
        assert.equal(p1.suspendOrientation, true, "Debe suspender orientación durante reconocimiento");

        // Frenado en 160 ms (dentro de ventana 70–380 ms)
        const p2 = shake.processSample({ worldZ: -2.8, timestampMs: 1160 });
        assert.equal(p2.triggeredCommand, "SUBIR_BRAZO");
        assert.equal(p2.state, "PULSE_ACTIVE");

        // Rebote fuerte durante pulso (t=1400) y bloqueo (t=2000) JAMÁS debe volver a disparar
        const reb1 = shake.processSample({ worldZ: -8.5, timestampMs: 1400 });
        assert.equal(reb1.triggeredCommand, null, "Bloqueo debe evitar doble conteo durante pulso");

        // Fin del pulso simulado 700 ms (1160 + 700 = 1860) -> pasa a LOCKOUT hasta 2660 (1160 + 1500)
        const endPulse = shake.processSample({ worldZ: 7.8, timestampMs: 1880 });
        assert.equal(endPulse.pulseJustEnded, true, "Debe señalar fin de pulso simulado de 700 ms");
        assert.equal(endPulse.state, "LOCKOUT");
        assert.equal(endPulse.triggeredCommand, null, "No debe re-disparar en bloqueo 1500 ms");

        // Tras 1500 ms (t=2700) vuelve a IDLE limpio
        const ready = shake.processSample({ worldZ: 0.2, timestampMs: 2700 });
        assert.equal(ready.state, "IDLE");
        assert.equal(ready.suspendOrientation, false);
      },
    },
    {
      name: "Sacudida vertical ABAJO (impulso -6.2 m/s² y frenado +2.8 m/s² en 200 ms) => 08 BAJAR_BRAZO",
      fn: (assert) => {
        const shake = new ShakeEngine();
        assert.equal(shake.processSample({ worldZ: -6.2, timestampMs: 2000 }).state, "PHASE1_DOWN");

        const trig = shake.processSample({ worldZ: 2.8, timestampMs: 2200 });
        assert.equal(trig.triggeredCommand, "BAJAR_BRAZO");
        assert.equal(trig.state, "PULSE_ACTIVE");
      },
    },
    {
      name: "Rechaza golpe <70 ms, pico sin frenado (>380 ms) y lecturas inválidas",
      fn: (assert) => {
        const shake = new ShakeEngine();

        // Golpe demasiado corto (< 70 ms): no debe confirmar
        shake.processSample({ worldZ: 6.5, timestampMs: 100 });
        const tooFast = shake.processSample({ worldZ: -4.5, timestampMs: 140 });
        assert.equal(tooFast.triggeredCommand, null, "Frenado <70 ms no debe disparar");

        // Expirar ventana > 380 ms sin frenado válido -> vuelve a IDLE sin disparar
        const expired = shake.processSample({ worldZ: 0.4, timestampMs: 520 });
        assert.equal(expired.state, "IDLE");
        assert.equal(expired.triggeredCommand, null);

        // Muestra NaN/null segura
        const bad = shake.processSample({ worldZ: NaN, timestampMs: 600 });
        assert.equal(bad.triggeredCommand, null);
      },
    },
  ];
}
