/**
 * @file command-controller.test.js
 * Pruebas unitarias de control seguro (CommandController 5.2):
 * - Inicio DESARMADO + LOCAL y bloqueo remoto sin API+WSS.
 * - Exige postura NEUTRAL antes de armar y habilitación mantenida (soltar => DETENER).
 * - Estabilidad 250 ms anti-ráfagas; neutral y conflictos => DETENER.
 * - Suspende orientación durante sacudida y exige neutral antes de rearmar tras pulso 500 ms.
 * - Pérdida/ausencia de sensores, caída WSS y error HTTP => desarme, STOP y cero replay al reconectar.
 */

import { CommandController } from "../js/command-controller.js";

export function getCommandControllerTests() {
  return [
    {
      name: "Inicio seguro (DESARMADO/LOCAL), bloqueo remoto offline y exigencia de postura NEUTRAL antes de armar",
      fn: (assert) => {
        const sent = [];
        const ctrl = new CommandController({
          sendRemoteCommand: async (c) => {
            sent.push(c);
            return { ok: true, status: 200, data: { evento: "MOVIMIENTO_INDIVIDUAL" } };
          },
        });

        assert.equal(ctrl.mode, "LOCAL");
        assert.equal(ctrl.armed, false);
        assert.equal(ctrl.setMode("REMOTE").ok, false, "Bloqueado REMOTE sin API/WSS");

        ctrl.setChannelHealth({ apiAvailable: true, wsAvailable: true });
        assert.equal(ctrl.setMode("REMOTE").ok, true);
        ctrl.setSensorHealth(true);

        // Teléfono inclinado (NO neutral) -> PROHIBIDO armar
        ctrl.processOrientation({ command: "ADELANTE", status: "ACTIVE", isNeutral: false, priorityImmediate: false, gestureLabel: "Adelante" }, 100);
        const tryArmTilted = ctrl.setHoldActive(true);
        assert.equal(tryArmTilted.ok, false, "No debe permitir armar con teléfono inclinado");
        assert.equal(ctrl.armed, false);

        // Colocar teléfono en NEUTRAL -> ahora sí arma limpiamente
        ctrl.setHoldActive(false);
        ctrl.processOrientation({ command: null, status: "NEUTRAL", isNeutral: true, priorityImmediate: false, gestureLabel: "Neutral" }, 150);
        assert.equal(ctrl.setHoldActive(true).ok, true);
        assert.equal(ctrl.armed, true);
        assert.equal(sent.length, 0);
      },
    },
    {
      name: "Estabilidad 450 ms tranquila, pausa WSS 650 ms, anti-ráfagas y soltar habilitación => DETENER inmediato",
      fn: (assert) => {
        const sent = [];
        const ctrl = new CommandController({
          sendRemoteCommand: async (c) => {
            sent.push(c);
            return { ok: true, status: 200, data: { evento: "MOVIMIENTO_INDIVIDUAL" } };
          },
        });
        ctrl.setChannelHealth({ apiAvailable: true, wsAvailable: true });
        ctrl.setMode("REMOTE");
        ctrl.setSensorHealth(true);
        ctrl.processOrientation({ command: null, status: "NEUTRAL", isNeutral: true, priorityImmediate: false }, 0);
        ctrl.setHoldActive(true);

        const fwd = { command: "ADELANTE", status: "ACTIVE", isNeutral: false, priorityImmediate: false, gestureLabel: "Δβ -22°" };
        assert.equal(ctrl.processOrientation(fwd, 1000).action, "CONFIRMING");
        assert.equal(ctrl.processOrientation(fwd, 1300).action, "CONFIRMING");
        assert.equal(sent.length, 0, "No debe enviar antes de 450 ms");

        assert.equal(ctrl.processOrientation(fwd, 1460).action, "DISPATCHED");
        assert.equal(sent.length, 1);
        assert.equal(sent[0].id_comando, 1);
        assert.ok(sent[0].origen.length <= 30, "origen debe respetar max_length=30 del backend");

        // Muestras repetidas -> 0 ráfagas
        assert.equal(ctrl.processOrientation(fwd, 1600).action, "HOLD_ACTIVE");
        assert.equal(sent.length, 1);

        // Soltar botón de habilitación mantenida -> desarma y envía DETENER inmediato (0 ms)
        ctrl.setHoldActive(false);
        assert.equal(ctrl.armed, false);
        assert.equal(sent.length, 2);
        assert.equal(sent[1].nombre, "DETENER");
      },
    },
    {
      name: "Suspende orientación durante sacudida, ejecuta pulso 07 SUBIR_BRAZO y exige NEUTRAL antes de rearmar orientación",
      fn: (assert) => {
        const sent = [];
        const ctrl = new CommandController({
          sendRemoteCommand: async (c) => {
            sent.push(c);
            return { ok: true, status: 200, data: { evento: "MOVIMIENTO_INDIVIDUAL" } };
          },
        });
        ctrl.setChannelHealth({ apiAvailable: true, wsAvailable: true });
        ctrl.setMode("REMOTE");
        ctrl.setSensorHealth(true);
        ctrl.processOrientation({ command: null, status: "NEUTRAL", isNeutral: true, priorityImmediate: false }, 0);
        ctrl.setHoldActive(true);

        // Fase 1 de sacudida suspende orientación
        ctrl.processShake({ state: "PHASE1_UP", triggeredCommand: null, pulseJustEnded: false, suspendOrientation: true }, 100);
        const tilt = { command: "GIRAR_DERECHA", status: "ACTIVE", isNeutral: false, priorityImmediate: false, gestureLabel: "Giro" };
        assert.equal(ctrl.processOrientation(tilt, 150).action, "SUSPENDED_BY_SHAKE");

        // Confirmación de sacudida => envía 07 SUBIR_BRAZO
        assert.equal(
          ctrl.processShake({ state: "PULSE_ACTIVE", triggeredCommand: "SUBIR_BRAZO", pulseJustEnded: false, suspendOrientation: true, detail: "Arriba" }, 260).action,
          "SHAKE_DISPATCHED"
        );
        assert.equal(sent.length, 1);
        assert.equal(sent[0].nombre, "SUBIR_BRAZO");

        // Fin de pulso 500 ms => envía DETENER y exige NEUTRAL antes de rearmar orientación
        assert.equal(
          ctrl.processShake({ state: "IDLE", triggeredCommand: null, pulseJustEnded: true, suspendOrientation: false }, 800).action,
          "SHAKE_PULSE_END_STOP"
        );
        assert.equal(sent.length, 2);
        assert.equal(sent[1].nombre, "DETENER");

        // Inclinación sin haber pasado por neutral -> bloqueada en WAITING_NEUTRAL
        assert.equal(ctrl.processOrientation(tilt, 850).action, "WAITING_NEUTRAL");

        // Pasar por NEUTRAL -> habilita nuevamente orientación
        ctrl.processOrientation({ command: null, status: "NEUTRAL", isNeutral: true, priorityImmediate: false }, 900);
        assert.equal(ctrl.processOrientation(tilt, 950).action, "CONFIRMING");
      },
    },
    {
      name: "Ausencia de sensores (NO_DATA / stale), caída WSS y error HTTP => desarme, STOP y cero replay al reconectar",
      fn: async (assert) => {
        const sent = [];
        let failHttp = false;
        const ctrl = new CommandController({
          sendRemoteCommand: async (c) => {
            if (failHttp) {
              const e = new Error("HTTP 503 RDS no disponible");
              e.status = 503;
              throw e;
            }
            sent.push(c);
            return { ok: true, status: 200, data: { evento: "MOVIMIENTO_INDIVIDUAL" } };
          },
        });
        ctrl.setChannelHealth({ apiAvailable: true, wsAvailable: true });
        ctrl.setMode("REMOTE");
        ctrl.setSensorHealth(true);
        ctrl.processOrientation({ command: null, status: "NEUTRAL", isNeutral: true, priorityImmediate: false }, 0);
        ctrl.setHoldActive(true);

        const move = { command: "MOVER_IZQUIERDA", status: "ACTIVE", isNeutral: false, priorityImmediate: false, gestureLabel: "Cabina" };
        ctrl.processOrientation(move, 100);
        ctrl.processOrientation(move, 560);
        assert.equal(sent.length, 1);

        // Pérdida de lecturas de sensores -> desarma y envía STOP
        ctrl.setSensorHealth(false, "Datos atrasados > 750 ms");
        assert.equal(ctrl.armed, false);
        assert.equal(ctrl.getSnapshot().systemState, "ERROR");
        assert.equal(sent.length, 2);
        assert.equal(sent[1].nombre, "DETENER");

        // Restaurar sensores, rearmar y probar caída WSS + reconexión sin replay
        ctrl.setSensorHealth(true);
        ctrl.processOrientation({ command: null, status: "NEUTRAL", isNeutral: true, priorityImmediate: false }, 1500);
        ctrl.setHoldActive(true);
        ctrl.processOrientation(move, 1600);
        ctrl.processOrientation(move, 2060);
        assert.equal(sent.length, 3);

        ctrl.setChannelHealth({ wsAvailable: false });
        assert.equal(ctrl.armed, false);
        assert.equal(sent.length, 4);
        assert.equal(sent[3].nombre, "DETENER");

        ctrl.setChannelHealth({ wsAvailable: true });
        assert.equal(ctrl.armed, false, "Al reconectar WSS debe seguir desarmado");
        assert.equal(sent.length, 4, "Cero reproducción de comandos al reconectar");

        // Error HTTP desarma sin simular éxito
        ctrl.processOrientation({ command: null, status: "NEUTRAL", isNeutral: true, priorityImmediate: false }, 3000);
        ctrl.setHoldActive(true);
        failHttp = true;
        ctrl.processOrientation(move, 3100);
        ctrl.processOrientation(move, 3560);
        await new Promise((r) => setTimeout(r, 30));
        assert.equal(ctrl.armed, false);
        assert.equal(ctrl.lastHttpResult.ok, false);
      },
    },
    {
      name: "Correlación de eventos WSS sin atribuir ejecución física y descarte de respuesta tardía tras STOP",
      fn: async (assert) => {
        let resolveSlow;
        const slow = new Promise((r) => { resolveSlow = r; });
        const ctrl = new CommandController({
          sendRemoteCommand: async (c) => (c.nombre === "ADELANTE" ? slow : { ok: true, status: 200, data: { evento: "MOVIMIENTO_INDIVIDUAL" } }),
        });
        ctrl.setChannelHealth({ apiAvailable: true, wsAvailable: true });
        ctrl.setMode("REMOTE");
        ctrl.setSensorHealth(true);
        ctrl.processOrientation({ command: null, status: "NEUTRAL", isNeutral: true, priorityImmediate: false }, 0);
        ctrl.setHoldActive(true);

        const fwd = { command: "ADELANTE", status: "ACTIVE", isNeutral: false, priorityImmediate: false, gestureLabel: "Adelante" };
        ctrl.processOrientation(fwd, 100);
        ctrl.processOrientation(fwd, 560);
        assert.equal(ctrl.getSnapshot().systemState, "ENVIANDO");

        // STOP prioritario antes de que llegue la respuesta lenta
        ctrl.requestPriorityStop("STOP inmediato");
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(ctrl.activeCommand, "DETENER");

        resolveSlow({ ok: true, status: 200, data: { evento: "MOVIMIENTO_INDIVIDUAL", comando: "ADELANTE" } });
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(ctrl.activeCommand, "DETENER", "Respuesta tardía jamás debe reanudar ADELANTE tras STOP");

        ctrl.recordWsEvent({ evento: "MOVIMIENTO_INDIVIDUAL", id_vehiculo: 1, id_comando: 13, comando: "DETENER", origen: "PRIORIDAD-DETENER" });
        const snap = ctrl.getSnapshot();
        assert.equal(snap.lastWsEvent.correlated, true);
        assert.ok(snap.lastWsEvent.physicalDisclaimer.includes("watchdog hardware"));
      },
    },
  ];
}
