import { EventEmitter } from "node:events";
import { Session } from "./session";

export interface Store {
  on(event: "update", listener: (session: Session) => void): this;
  on(event: "remove", listener: (id: string) => void): this;
  all(): Session[];
  get(id: string): Session | undefined;
  upsert(session: Session): boolean;
  remove(id: string): boolean;
}

export class SessionStore extends EventEmitter implements Store {
  private sessions = new Map<string, Session>();

  all(): Session[] {
    return [...this.sessions.values()];
  }

  get(id: string): Session | undefined {
    return this.sessions.get(id);
  }

  upsert(session: Session): boolean {
    const prev = this.sessions.get(session.id);
    const changed = !prev || JSON.stringify(prev) !== JSON.stringify(session);
    if (changed) {
      this.sessions.set(session.id, session);
      this.emit("update", session);
    }
    return changed;
  }

  remove(id: string): boolean {
    const had = this.sessions.delete(id);
    if (had) this.emit("remove", id);
    return had;
  }
}
