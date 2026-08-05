import { Session } from "../core/session";

export interface AdapterResult {
  sessions: Session[];
}

export interface Adapter {
  readonly name: string;
  readonly harness: Session["harness"];
  poll(): Promise<AdapterResult>;
}
