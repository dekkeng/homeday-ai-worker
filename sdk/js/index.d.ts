export const PROTOCOL: 1;

export interface ImageIn { data: string | Buffer; mediaType: string }
export interface ImageBlock { type: "image"; source: { type: "base64"; media_type: string; data: string } }

export interface JobInput {
  /** Your user's id: only that user's own computers get the job. */
  user: string | number;
  prompt: string;
  system?: string;
  /** "claude" | "codex" | "gemini" | "copilot" | "ollama"; left out: any engine the computer has that can do it. */
  engine?: string;
  /** A model id (e.g. "opus", "gemma3"); left out or "default": the default set on the computer, else the AI's own. */
  model?: string;
  /** "web": may search the web; "image": may create pictures (codex). */
  tools?: Array<"web" | "image">;
  /** Pictures / PDFs for the AI to read. */
  images?: ImageIn[];
  /** Claude content blocks, instead of images. */
  input?: object[];
  label?: string;
  maxTurns?: number;
  /** One computer only (its id from computers()). */
  computer?: number | string;
}

export interface JobResult { id: number; output: string; images: ImageBlock[]; sources: string[]; engine: string; model: string; usage: Record<string, unknown> }

export interface Job extends Record<string, unknown> {
  id: number; status: "queued" | "running" | "done" | "failed" | "expired" | "cancelled"; output: string; images: ImageBlock[]; error: string;
}

export interface Computer { id: number; name: string; online: boolean; engines: string[]; status: "active" | "revoked"; seenAt: number; info: Record<string, unknown> }

export class AiWorkerError extends Error {
  code: "no_worker" | "failed" | "limited" | "timeout" | "cancelled";
  job?: Job;
}

export interface Store {
  addConnection(conn: object): Promise<number>;
  connectionByToken(tokenHash: string): Promise<object | null>;
  connection(id: number): Promise<object | null>;
  updateConnection(id: number, patch: object): Promise<void>;
  connections(user: string): Promise<object[]>;
  saveCode(hash: string, data: object): Promise<void>;
  takeCode(hash: string): Promise<object | null>;
  addJob(job: object): Promise<number>;
  job(id: number): Promise<object | null>;
  updateJob(id: number, patch: object, ifStatus?: string): Promise<boolean>;
  queuedJobs(user: string, limit: number): Promise<object[]>;
  runningJobs(connectionId: number): Promise<object[]>;
}

export class MemoryStore implements Store { [k: string]: any }
export class SqliteStore implements Store { constructor(file?: string); [k: string]: any }

export interface Page { status: number; headers: Record<string, string>; body: string }

export class AiWorker {
  constructor(options: { name: string; linkUrl: string; secret?: string; store?: Store; lang?: "en" | "th"; heartbeatMs?: number });
  handle(req: { method?: string; body?: object; authorization?: string }): Promise<{ status: number; body: object }>;
  linkPage(req: { method?: string; query?: Record<string, string>; form?: Record<string, string>; user?: string | number | null; userLabel?: string }): Promise<Page>;
  createKey(user: string | number, options: { endpoint: string; userLabel?: string; computer?: string }): Promise<string>;
  computers(user: string | number): Promise<Computer[]>;
  revoke(user: string | number, id: number): Promise<void>;
  submit(job: JobInput): Promise<number>;
  job(id: number): Promise<Job | null>;
  cancel(id: number): Promise<boolean>;
  run(job: JobInput, options?: { wait?: number; timeout?: number; every?: number; onProgress?: (text: string) => void }): Promise<JobResult>;
  fetch(request: Request): Promise<Response>;
  node(options?: { limit?: number }): (req: any, res: any) => Promise<void>;
  nodeLinkPage(req: any, res: any, user: { user?: string | number | null; userLabel?: string }): Promise<void>;
}
