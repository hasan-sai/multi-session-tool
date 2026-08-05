import { Session } from "../core/session";

export type ClientToServer =
  | { type: "subscribe"; wants: "all" }
  | { type: "seen"; id: string }
  | { type: "ping" };

export type ServerToClient =
  | { type: "hello"; version: string }
  | { type: "snapshot"; sessions: Session[] }
  | { type: "session:update"; session: Session }
  | { type: "session:remove"; id: string }
  | { type: "pong" };
