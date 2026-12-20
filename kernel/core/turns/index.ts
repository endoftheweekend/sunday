import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { nextEventSeq, type KernelDB } from "../db/index.js";

export interface TurnEvent {
  seq: number;
  turn_id: string;
  session_id: string;
  event_type: string;
  payload: Record<string, unknown>;
}

interface ActiveTurn {
  turnId: string;
  controller: AbortController;
}

export class TurnRunner {
  private readonly emitter = new EventEmitter();
  private readonly active = new Map<string, ActiveTurn>();

  constructor(private readonly db: KernelDB) {
    this.emitter.setMaxListeners(100);
  }

  recoverOrphans(): number {
    const res = this.db
      .prepare("UPDATE turns SET status = 'interrupted', finished_at = datetime('now'), error_text = 'kernel_restarted' WHERE status = 'running'")
      .run();
    this.db.prepare("UPDATE sessions SET active_turn_id = NULL WHERE active_turn_id IS NOT NULL").run();
    return Number(res.changes);
  }

  isRunning(sessionId: string): boolean {
    return this.active.has(sessionId);
  }

  appendEvent(sessionId: string, turnId: string, eventType: string, payload: Record<string, unknown>): TurnEvent {
    const seq = nextEventSeq(this.db, sessionId);
    this.db
      .prepare("INSERT INTO turn_events (session_id, turn_id, seq, event_type, payload_json) VALUES (?, ?, ?, ?, ?)")
      .run(sessionId, turnId, seq, eventType, JSON.stringify(payload));
    const event: TurnEvent = { seq, turn_id: turnId, session_id: sessionId, event_type: eventType, payload };
    this.emitter.emit(sessionId, event);
    return event;
  }

  getEventsAfter(sessionId: string, afterSeq: number): TurnEvent[] {
    const rows = this.db
      .prepare("SELECT seq, turn_id, session_id, event_type, payload_json FROM turn_events WHERE session_id = ? AND seq > ? ORDER BY seq ASC")
      .all(sessionId, afterSeq) as Array<{
        seq: number;
        turn_id: string;
        session_id: string;
        event_type: string;
        payload_json: string;
      }>;
    return rows.map((r) => ({
      seq: Number(r.seq),
      turn_id: r.turn_id,
      session_id: r.session_id,
      event_type: r.event_type,
      payload: JSON.parse(r.payload_json) as Record<string, unknown>,
    }));
  }

  subscribe(sessionId: string, listener: (ev: TurnEvent) => void): () => void {
    this.emitter.on(sessionId, listener);
    return () => this.emitter.off(sessionId, listener);
  }

  startTurn(
    sessionId: string,
    model: string,
    stepLimit: number,
    work: (ctx: { turnId: string; signal: AbortSignal; emit: (type: string, payload: Record<string, unknown>) => void }) => Promise<"completed" | "paused_at_cap" | "awaiting_approval">,
  ): string {
    if (this.active.has(sessionId)) {
      throw new Error("session_busy");
    }
    const turnId = crypto.randomUUID();
    const controller = new AbortController();

    this.db
      .prepare("INSERT INTO turns (id, session_id, status, model, step_limit) VALUES (?, ?, 'running', ?, ?)")
      .run(turnId, sessionId, model, stepLimit);
    this.db
      .prepare("UPDATE sessions SET active_turn_id = ?, updated_at = datetime('now') WHERE id = ?")
      .run(turnId, sessionId);

    this.active.set(sessionId, { turnId, controller });
    const emit = (type: string, payload: Record<string, unknown>) => {
      this.appendEvent(sessionId, turnId, type, payload);
    };
    emit("turn_started", { model, step_limit: stepLimit });

    // Intentionally detached from any HTTP request lifecycle.
    queueMicrotask(async () => {
      try {
        const finalStatus = await work({ turnId, signal: controller.signal, emit });
        if (controller.signal.aborted) {
          this.finishTurn(sessionId, turnId, "stopped", "stopped_by_user");
          emit("turn_stopped", {});
        } else {
          this.finishTurn(sessionId, turnId, finalStatus, null);
          emit("turn_finished", { status: finalStatus });
        }
      } catch (err) {
        if (controller.signal.aborted) {
          this.finishTurn(sessionId, turnId, "stopped", "stopped_by_user");
          emit("turn_stopped", {});
        } else {
          const message = err instanceof Error ? err.message : String(err);
          this.finishTurn(sessionId, turnId, "failed", message);
          emit("turn_error", { error: message });
        }
      } finally {
        this.active.delete(sessionId);
      }
    });

    return turnId;
  }

  stop(sessionId: string): boolean {
    const entry = this.active.get(sessionId);
    if (!entry) return false;
    entry.controller.abort();
    return true;
  }

  private finishTurn(sessionId: string, turnId: string, status: string, errorText: string | null): void {
    this.db
      .prepare("UPDATE turns SET status = ?, error_text = ?, finished_at = datetime('now') WHERE id = ?")
      .run(status, errorText, turnId);
    this.db
      .prepare("UPDATE sessions SET active_turn_id = NULL, updated_at = datetime('now') WHERE id = ? AND active_turn_id = ?")
      .run(sessionId, turnId);
  }
}
