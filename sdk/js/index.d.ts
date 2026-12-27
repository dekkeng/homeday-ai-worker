export const PROTOCOL: 1;

export interface ImageIn { data: string | Buffer; mediaType: string }
export interface ImageBlock { type: "image"; source: { type: "base64"; media_type: string; data: string } }

export interface JobInput {
  /** Your user's id: only that user's own computers get the job. */
  user: string | number;
  prompt: string;
  system?: string;
  /** What to make: "text" (the default), "image" or "video". */
  kind?: "text" | "image" | "video";
  /** "claude" | "codex" | "antigravity" | "gemini" | "copilot" | "ollama"; left out: the default AI the computer's owner set for the kind (else the first that can do it). */
  engine?: string;
  /** A model id for the engine named (e.g. "opus", "gemma3"); left out: that AI's own default. With no engine, leave it out. */
  model?: string;
  /** With no engine named: the model for whichever engine takes the job, e.g. { claude: "opus", ollama: "gemma3" }. */
  models?: Record<string, string>;
  /** "web": may search the web; "image": an image job (create pictures); "video": a video job. kind sets the last two. */
  tools?: Array<"web" | "image" | "video">;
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

export interface Computer {
  id: number; name: string; online: boolean; limited: boolean; limitedUntil?: number; engines: string[];
  /** How often it asks for work (seconds, 0 = not said) and when it should ask next (ms): a job submitted now starts by then. */
  pollSeconds: number; nextPollAt: number;
  can: Record<string, string[]>; models: Record<string, string[]>; status: "active" | "revoked"; seenAt: number; info: Record<string, unknown>;
}

export interface FollowOptions {
  /** How long a job may wait for a computer to take it (ms, default 30 s). */
  wait?: number;
  /** After `wait`, keep waiting while this says so (e.g. the computer is on but busy), up to maxWait. */
  keepWaiting?: (job: Job) => boolean | Promise<boolean>;
  maxWait?: number;
  /** In all (default 20 minutes). */
  timeout?: number;
  /** After a computer took it. */
  runTimeout?: number;
  every?: number;
  /** Aborting cancels the job. */
  signal?: AbortSignal;
}

export type FollowEvent =
  | { type: "text"; text: string; output: string }
  | { type: "waiting"; status: "queued" | "running" }
  | ({ type: "done" } & JobResult);

export interface Engine { id: string; can: string[]; models: string[] }
export function workerEngines(info?: Record<string, unknown>): Engine[];
export function pickEngine(engines: Engine[], job: Pick<JobInput, "engine" | "kind" | "tools" | "input">, defaults?: Record<string, string> | null): string;
export function cleanInfo(value: unknown): Record<string, unknown>;
export function cleanImages(value: unknown, options?: { max?: number; maxBytes?: number }): ImageBlock[];

export interface LinkRequest { name: string; challenge: string; state: string; callback: string }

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
  /** Optional: removes jobs created before `before` (ms since 1970) and expired codes. */
  prune?(before: number): Promise<void>;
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
  constructor(options: {
    name: string; linkUrl: string; secret?: string; store?: Store; lang?: "en" | "th"; heartbeatMs?: number;
    /** How tokens and link codes are hashed for the store (default SHA-256 base64url). */
    hashToken?: (token: string) => string;
    onlineMs?: number;
    limitPauseMs?: number;
  });
  handle(req: { method?: string; body?: object; authorization?: string }): Promise<{ status: number; body: object }>;
  linkPage(req: { method?: string; query?: Record<string, string>; form?: Record<string, string>; user?: string | number | null; userLabel?: string }): Promise<Page>;
  createKey(user: string | number, options: { endpoint: string; userLabel?: string; computer?: string }): Promise<string>;
  computers(user: string | number): Promise<Computer[]>;
  revoke(user: string | number, id: number): Promise<void>;
  submit(job: JobInput): Promise<number>;
  job(id: number): Promise<Job | null>;
  cancel(id: number): Promise<boolean>;
  run(job: JobInput, options?: FollowOptions & { onProgress?: (text: string) => void }): Promise<JobResult>;
  stream(job: JobInput, options?: FollowOptions): AsyncGenerator<FollowEvent>;
  follow(id: number, options?: FollowOptions): AsyncGenerator<FollowEvent>;
  /** The computer that would take this job now and the engine it would run on (its owner's default for the kind, else the first that can), or null. */
  ready(user: string | number, job?: Partial<JobInput>): Promise<(Computer & { engine: string }) | null>;
  parseLinkRequest(query: Record<string, unknown>): LinkRequest | null;
  allowLink(options: { user: string | number; userLabel?: string; request: LinkRequest | Record<string, unknown>; decision?: "allow" | "deny" }): Promise<string>;
  prune(options?: { days?: number }): Promise<void>;
  fetch(request: Request): Promise<Response>;
  node(options?: { limit?: number }): (req: any, res: any) => Promise<void>;
  nodeLinkPage(req: any, res: any, user: { user?: string | number | null; userLabel?: string }): Promise<void>;
}
