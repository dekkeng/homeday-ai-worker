<?php
/*
 * homeday-ai-worker-server: lets a web app hand AI work to its users' own computers running Homeday AI Worker
 * (PROTOCOL.md). One file, PHP 7.4+, PDO (SQLite, MySQL / MariaDB or PostgreSQL). Plain PHP, Laravel, WordPress, …
 *
 *   $ai = new \HomedayAiWorker\AiWorker([
 *       'name' => 'My App', 'linkUrl' => 'https://app.example.com/ai-worker/link', 'secret' => getenv('AI_WORKER_SECRET'),
 *       'pdo' => new PDO('sqlite:' . __DIR__ . '/ai-worker.db'),
 *   ]);
 *   $ai->serveEndpoint();                                        // in /api/ai-worker
 *   $ai->serveLinkPage($userId, $userEmail);                     // in /ai-worker/link (signed in)
 *   $result = $ai->run(['user' => $userId, 'prompt' => 'สรุปข้อความนี้ …']);
 */

namespace HomedayAiWorker;

class AiWorkerError extends \RuntimeException
{
    /** "no_worker" (no computer took it in time), "failed", "limited" (the plan's limit), "timeout", "cancelled". */
    public $codeName;
    public $job;

    public function __construct(string $codeName, string $message, $job = null)
    {
        parent::__construct($message);
        $this->codeName = $codeName;
        $this->job = $job;
    }
}

class AiWorker
{
    const PROTOCOL = 1;
    const DEFAULT_CAN = ['claude' => ['web', 'input'], 'codex' => ['web', 'input', 'image'], 'antigravity' => ['web', 'input'], 'gemini' => ['web', 'input'], 'copilot' => ['web', 'input'], 'ollama' => ['input']];
    const CALLBACK = '#^http://(127\.0\.0\.1|localhost):\d{1,5}/callback$#';
    const TEXTS = [
        'en' => ['title' => 'Allow this computer?', 'ask' => 'Let the computer <b>%1$s</b> run the AI work of <b>%3$s</b> on %2$s? It uses that computer\'s own AI plans.',
            'allow' => 'Allow', 'deny' => "Don't allow", 'bad' => 'This link is not valid. Start again from Homeday AI Worker on your computer.', 'signin' => 'Sign in first.'],
        'th' => ['title' => 'อนุญาตเครื่องนี้ไหม?', 'ask' => 'ให้เครื่อง <b>%1$s</b> ทำงาน AI ของ <b>%3$s</b> ใน %2$s ไหม? งานจะใช้แพ็กเกจ AI ของเครื่องนั้นเอง',
            'allow' => 'อนุญาต', 'deny' => 'ไม่อนุญาต', 'bad' => 'ลิงก์นี้ใช้ไม่ได้ เริ่มใหม่จาก Homeday AI Worker บนเครื่องของคุณ', 'signin' => 'ล็อกอินก่อน'],
    ];

    private $name;
    private $linkUrl;
    private $secret;
    private $db;
    private $texts;
    private $heartbeat;

    /**
     * name: your app's name (shown on the worker). linkUrl: the full address of your allow page (same site as the
     * endpoint). secret: any long random string (signs the allow form). pdo: a PDO connection; the tables
     * hdw_connections, hdw_codes, hdw_jobs are made on first use. lang: "en" or "th".
     */
    public function __construct(array $o)
    {
        if (empty($o['name']) || empty($o['pdo'])) throw new \InvalidArgumentException('AiWorker: name and pdo are required');
        $this->name = $o['name'];
        $this->linkUrl = $o['linkUrl'] ?? '';
        $this->secret = $o['secret'] ?? '';
        if ($this->secret === '') throw new \InvalidArgumentException('AiWorker: secret is required (any long random string)');
        $this->db = $o['pdo'];
        $this->db->setAttribute(\PDO::ATTR_ERRMODE, \PDO::ERRMODE_EXCEPTION);
        $this->texts = self::TEXTS[$o['lang'] ?? 'en'] ?? self::TEXTS['en'];
        $this->heartbeat = $o['heartbeat'] ?? 120;
        $this->migrate();
    }

    /* ------------------------------------------------------------ storage ------------------------------------------------------------ */

    private function migrate(): void
    {
        $driver = $this->db->getAttribute(\PDO::ATTR_DRIVER_NAME);
        $id = $driver === 'mysql' ? 'BIGINT AUTO_INCREMENT PRIMARY KEY' : ($driver === 'pgsql' ? 'BIGSERIAL PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT');
        $text = $driver === 'mysql' ? 'LONGTEXT' : 'TEXT';
        $key = $driver === 'mysql' ? 'VARCHAR(191)' : 'TEXT';
        $this->db->exec("CREATE TABLE IF NOT EXISTS hdw_connections (id $id, user_id $key NOT NULL, token_hash $key NOT NULL UNIQUE, data $text NOT NULL)");
        $this->db->exec("CREATE TABLE IF NOT EXISTS hdw_codes (hash $key PRIMARY KEY, data $text NOT NULL)");
        $this->db->exec("CREATE TABLE IF NOT EXISTS hdw_jobs (id $id, user_id $key NOT NULL, status VARCHAR(20) NOT NULL, claimed_by BIGINT NULL, data $text NOT NULL)");
    }

    private function q(string $sql, array $args = []): \PDOStatement
    {
        $st = $this->db->prepare($sql);
        $st->execute($args);
        return $st;
    }

    private function conn(?array $row): ?array
    {
        return $row ? array_merge(json_decode($row['data'], true), ['id' => (int) $row['id']]) : null;
    }

    private function addConnection(array $c): int
    {
        $this->q('INSERT INTO hdw_connections (user_id, token_hash, data) VALUES (?, ?, ?)', [$c['user'], $c['token_hash'], json_encode($c)]);
        return (int) $this->db->lastInsertId();
    }

    private function connectionByToken(string $hash): ?array
    {
        return $this->conn($this->q('SELECT * FROM hdw_connections WHERE token_hash = ?', [$hash])->fetch(\PDO::FETCH_ASSOC) ?: null);
    }

    private function connection(int $id): ?array
    {
        return $this->conn($this->q('SELECT * FROM hdw_connections WHERE id = ?', [$id])->fetch(\PDO::FETCH_ASSOC) ?: null);
    }

    private function updateConnection(int $id, array $patch): void
    {
        $c = $this->connection($id);
        if (!$c) return;
        $c = array_merge($c, $patch);
        unset($c['id']);
        $this->q('UPDATE hdw_connections SET data = ? WHERE id = ?', [json_encode($c), $id]);
    }

    private function job(int $id): ?array
    {
        $row = $this->q('SELECT * FROM hdw_jobs WHERE id = ?', [$id])->fetch(\PDO::FETCH_ASSOC);
        return $row ? array_merge(json_decode($row['data'], true), ['id' => (int) $row['id'], 'status' => $row['status'], 'claimed_by' => $row['claimed_by'] === null ? null : (int) $row['claimed_by']]) : null;
    }

    /** Applies patch; with $ifStatus, only while the job still has that status. Returns whether it did. */
    private function updateJob(int $id, array $patch, ?string $ifStatus = null): bool
    {
        $j = $this->job($id);
        if (!$j || ($ifStatus && $j['status'] !== $ifStatus)) return false;
        $j = array_merge($j, $patch);
        $data = $j;
        unset($data['id']);
        $sql = 'UPDATE hdw_jobs SET status = ?, claimed_by = ?, data = ? WHERE id = ?' . ($ifStatus ? ' AND status = ?' : '');
        $args = [$j['status'], $j['claimed_by'] ?? null, json_encode($data), $id];
        if ($ifStatus) $args[] = $ifStatus;
        return $this->q($sql, $args)->rowCount() > 0;
    }

    private function rows(string $sql, array $args): array
    {
        $out = [];
        foreach ($this->q($sql, $args)->fetchAll(\PDO::FETCH_ASSOC) as $row) $out[] = $this->job((int) $row['id']);
        return $out;
    }

    /* ------------------------------------------------------------ the endpoint (PROTOCOL.md) ------------------------------------------------------------ */

    private static function b64url(string $bytes): string
    {
        return rtrim(strtr(base64_encode($bytes), '+/', '-_'), '=');
    }

    private static function sha(string $text): string
    {
        return self::b64url(hash('sha256', $text, true));
    }

    /** One call to the endpoint. Returns [status, body array]: send the body as JSON. */
    public function handle(string $method, array $body, string $authorization = ''): array
    {
        if ($method === 'GET') return [200, ['protocol' => self::PROTOCOL, 'name' => $this->name, 'link' => $this->linkUrl]];
        if ($method !== 'POST') return [405, ['error' => 'method not allowed']];
        try {
            if (($body['action'] ?? '') === 'link') return $this->link($body);
            $conn = preg_match('/^Bearer\s+(\S+)$/i', $authorization, $m) ? $this->connectionByToken(self::sha($m[1])) : null;
            if (!$conn || ($conn['status'] ?? '') !== 'active') return [401, ['error' => 'unknown or revoked token']];
            switch ($body['action'] ?? '') {
                case 'poll': return [200, $this->poll($conn, $body)];
                case 'input': $j = $this->mine($conn, $body['id'] ?? null); return [200, ['content' => $j['input'] ?? []]];
                case 'progress': return [200, $this->progress($conn, $body)];
                case 'finish': return [200, $this->finish($conn, $body)];
                default: return [400, ['error' => 'unknown action']];
            }
        } catch (\Throwable $e) {
            return [500, ['error' => $e->getMessage()]];
        }
    }

    /** Reads this request and answers it (plain PHP). Pictures make big bodies: allow ~50 MB (post_max_size). */
    public function serveEndpoint(): void
    {
        $method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
        $body = $method === 'POST' ? (json_decode(file_get_contents('php://input') ?: '{}', true) ?: []) : [];
        $auth = $_SERVER['HTTP_AUTHORIZATION'] ?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? (function_exists('getallheaders') ? (getallheaders()['Authorization'] ?? '') : '');
        [$status, $out] = $this->handle($method, $body, $auth);
        http_response_code($status);
        header('Content-Type: application/json');
        header('Cache-Control: no-store');
        echo json_encode($out, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    }

    private function link(array $b): array
    {
        if (!is_string($b['code'] ?? null) || !is_string($b['verifier'] ?? null)) return [400, ['error' => 'code and verifier are required']];
        $hash = self::sha($b['code']);
        $row = $this->q('SELECT data FROM hdw_codes WHERE hash = ?', [$hash])->fetch(\PDO::FETCH_ASSOC);
        $this->q('DELETE FROM hdw_codes WHERE hash = ?', [$hash]);
        $saved = $row ? json_decode($row['data'], true) : null;
        if (!$saved || $saved['expires_at'] < time() || !hash_equals($saved['challenge'], self::sha($b['verifier']))) return [400, ['error' => 'invalid or expired code']];
        $token = 'hdw_' . self::b64url(random_bytes(32));
        $this->addConnection(['user' => $saved['user'], 'user_label' => $saved['user_label'] ?? '', 'name' => $saved['computer'] ?: 'computer', 'token_hash' => self::sha($token),
            'status' => 'active', 'info' => new \stdClass(), 'seen_at' => 0, 'limited_until' => 0, 'created_at' => time()]);
        return [200, ['token' => $token, 'name' => $this->name, 'account' => $saved['user_label'] ?? '']];
    }

    private function poll(array $conn, array $b): array
    {
        $t = microtime(true);
        $info = is_array($b['info'] ?? null) ? $b['info'] : [];
        $this->updateConnection($conn['id'], ['seen_at' => $t, 'info' => $info ?: new \stdClass(), 'name' => mb_substr((string) ($info['name'] ?? $conn['name']), 0, 100)]);
        $stop = [];
        foreach ((array) ($b['running'] ?? []) as $id) {
            $j = $this->job((int) $id);
            if ($j && $j['status'] === 'running' && $j['claimed_by'] === $conn['id']) $this->updateJob((int) $id, ['beat_at' => $t], 'running');
            else $stop[] = $id;
        }
        foreach ($this->rows("SELECT id FROM hdw_jobs WHERE status = 'running' AND claimed_by = ?", [$conn['id']]) as $j) {
            if ($t - ($j['beat_at'] ?? $j['claimed_at'] ?? $t) > $this->heartbeat) $this->updateJob($j['id'], ['status' => 'failed', 'error' => 'the computer stopped answering', 'finished_at' => $t], 'running');
        }
        // the computer's owner says the plan's limit came back early: hand work again (a job that hits it pauses anew)
        if (($b['retry'] ?? false) === true && ($conn['limited_until'] ?? 0) > $t) {
            $this->updateConnection($conn['id'], ['limited_until' => 0]);
            $conn['limited_until'] = 0;
        }
        if (($conn['limited_until'] ?? 0) > $t) return ['status' => 'limited', 'limitedUntil' => gmdate('Y-m-d\TH:i:s\Z', (int) $conn['limited_until']), 'jobs' => [], 'stop' => $stop];
        $engines = array_values(array_filter(explode(',', (string) ($info['engines'] ?? ''))));
        $canMap = is_array($info['can'] ?? null) ? $info['can'] : null;
        $can = function ($e) use ($canMap) { return $canMap !== null ? explode(',', (string) ($canMap[$e] ?? '')) : (self::DEFAULT_CAN[$e] ?? []); };
        $free = (int) ($b['free'] ?? 0);
        $jobs = [];
        $queued = $free > 0 ? $this->rows("SELECT id FROM hdw_jobs WHERE user_id = ? AND status = 'queued' ORDER BY id LIMIT 50", [$conn['user']]) : [];
        foreach ($queued as $j) {
            if (count($jobs) >= $free) break;
            if (!empty($j['connection']) && (int) $j['connection'] !== $conn['id']) continue;
            $want = array_values(array_filter($j['tools'] ?? [], function ($x) { return $x === 'web' || $x === 'image' || $x === 'video'; }));
            if (!empty($j['input'])) $want[] = 'input';
            $engine = null;
            foreach (!empty($j['engine']) ? [$j['engine']] : $engines as $e) {
                if (in_array($e, $engines, true) && !array_diff($want, $can($e))) { $engine = $e; break; }
            }
            if (!$engine) continue;
            // no AI nor model named, and the worker has defaults (info.defaults): the worker picks its owner's default for the kind
            if (empty($j['engine']) && empty($j['model']) && is_array($info['defaults'] ?? null)) $engine = '';
            if ($this->updateJob($j['id'], ['status' => 'running', 'engine' => $engine, 'claimed_by' => $conn['id'], 'claimed_at' => $t, 'beat_at' => $t], 'queued')) {
                $wire = ['id' => $j['id'], 'engine' => $engine, 'model' => $j['model'] ?? '', 'system' => $j['system'] ?? '', 'prompt' => $j['prompt'] ?? '',
                    'label' => $j['label'] ?? '', 'tools' => $j['tools'] ?? [], 'input' => !empty($j['input'])];
                if (!empty($j['max_turns'])) $wire['maxTurns'] = $j['max_turns'];
                $jobs[] = $wire;
            }
        }
        return ['status' => 'active', 'limitedUntil' => null, 'jobs' => $jobs, 'stop' => $stop];
    }

    private function mine(array $conn, $id): ?array
    {
        $j = $id === null ? null : $this->job((int) $id);
        return $j && $j['status'] === 'running' && $j['claimed_by'] === $conn['id'] ? $j : null;
    }

    private function progress(array $conn, array $b): array
    {
        if (!$this->mine($conn, $b['id'] ?? null)) return ['keep' => false];
        $this->updateJob((int) $b['id'], ['output' => (string) ($b['output'] ?? ''), 'beat_at' => microtime(true)], 'running');
        return ['keep' => true];
    }

    private function finish(array $conn, array $m): array
    {
        $j = $this->mine($conn, $m['id'] ?? null);
        if (!$j) return ['ok' => false];
        $failed = !empty($m['error']);
        $this->updateJob($j['id'], [
            'status' => $failed ? 'failed' : 'done', 'output' => $failed ? '' : (string) ($m['output'] ?? ''), 'error' => (string) ($m['error'] ?? ''),
            'limited' => !empty($m['limited']), 'images' => $m['images'] ?? [], 'sources' => $m['sources'] ?? [], 'usage' => $m['usage'] ?? new \stdClass(),
            'engine' => $m['engine'] ?? $j['engine'], 'model' => $m['model'] ?? ($j['model'] ?? ''), 'finished_at' => microtime(true), 'input' => null,
        ], 'running');
        if (!empty($m['limited'])) {
            $until = !empty($m['resetsAt']) ? strtotime($m['resetsAt']) : false;
            $this->updateConnection($conn['id'], ['limited_until' => $until ?: time() + 3600]);
        }
        return ['ok' => true];
    }

    /* ------------------------------------------------------------ the allow page ------------------------------------------------------------ */

    private static function esc($v): string
    {
        return htmlspecialchars((string) $v, ENT_QUOTES, 'UTF-8');
    }

    /**
     * The "allow this computer" page. $user: the signed-in user's id (null: not signed in, send them to sign in
     * first). Returns [status, headers, body].
     */
    public function linkPage(string $method, array $query, array $form, $user, string $userLabel = ''): array
    {
        $p = $method === 'POST' ? $form : $query;
        [$name, $challenge, $state, $callback] = [(string) ($p['name'] ?? ''), (string) ($p['challenge'] ?? ''), (string) ($p['state'] ?? ''), (string) ($p['callback'] ?? '')];
        $tx = $this->texts;
        $headers = ['Content-Type' => 'text/html; charset=utf-8', 'Cache-Control' => 'no-store', 'X-Frame-Options' => 'DENY',
            'Content-Security-Policy' => "frame-ancestors 'none'; form-action 'self' http://127.0.0.1:* http://localhost:*", 'Referrer-Policy' => 'no-referrer'];
        $page = function ($status, $inner) use ($tx, $headers) {
            return [$status, $headers, '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' . self::esc($tx['title'])
                . '</title><body style="font:16px/1.6 system-ui,sans-serif;max-width:520px;margin:12vh auto;padding:0 20px">' . $inner . '</body>'];
        };
        if ($user === null || $user === '') return $page(401, '<p>' . self::esc($tx['signin']) . '</p>');
        if (!preg_match(self::CALLBACK, $callback) || !preg_match('/^[\w-]{20,100}$/', $challenge) || $state === '' || strlen($state) > 200) return $page(400, '<p>' . self::esc($tx['bad']) . '</p>');
        $sig = self::b64url(hash_hmac('sha256', implode("\n", [$user, $name, $challenge, $state, $callback]), $this->secret, true));
        if ($method !== 'POST') {
            $hidden = '';
            foreach (['name' => $name, 'challenge' => $challenge, 'state' => $state, 'callback' => $callback, 'sig' => $sig] as $k => $v) $hidden .= '<input type="hidden" name="' . $k . '" value="' . self::esc($v) . '">';
            $ask = sprintf($tx['ask'], self::esc($name ?: '?'), self::esc($this->name), self::esc($userLabel ?: $user));
            return $page(200, '<h2>' . self::esc($tx['title']) . '</h2><p>' . $ask . '</p><form method="post">' . $hidden
                . '<button name="decision" value="allow" style="font:inherit;padding:8px 18px">' . self::esc($tx['allow']) . '</button> '
                . '<button name="decision" value="deny" style="font:inherit;padding:8px 18px;margin-left:8px">' . self::esc($tx['deny']) . '</button></form>');
        }
        if (!hash_equals($sig, (string) ($form['sig'] ?? ''))) return $page(400, '<p>' . self::esc($tx['bad']) . '</p>');
        $params = ['state' => $state];
        if (($form['decision'] ?? '') === 'allow') {
            $code = self::b64url(random_bytes(32));
            $data = json_encode(['user' => (string) $user, 'user_label' => $userLabel, 'challenge' => $challenge, 'computer' => mb_substr($name, 0, 100), 'expires_at' => time() + 600]);
            $this->q('DELETE FROM hdw_codes WHERE hash = ?', [self::sha($code)]);
            $this->q('INSERT INTO hdw_codes (hash, data) VALUES (?, ?)', [self::sha($code), $data]);
            $params['code'] = $code;
        } else {
            $params['error'] = 'denied';
        }
        return [302, array_merge($headers, ['Location' => $callback . '?' . http_build_query($params)]), ''];
    }

    /** Answers the allow page for this request (plain PHP). */
    public function serveLinkPage($user, string $userLabel = ''): void
    {
        [$status, $headers, $body] = $this->linkPage($_SERVER['REQUEST_METHOD'] ?? 'GET', $_GET, $_POST, $user, $userLabel);
        http_response_code($status);
        foreach ($headers as $k => $v) header("$k: $v");
        echo $body;
    }

    /* ------------------------------------------------------------ keys, computers ------------------------------------------------------------ */

    /** A key for a computer without a browser: paste it in the worker ("เพิ่มระบบ"). $endpoint: your endpoint's full URL. */
    public function createKey($user, string $endpoint, string $userLabel = '', string $computer = 'key'): string
    {
        $token = 'hdw_' . self::b64url(random_bytes(32));
        $this->addConnection(['user' => (string) $user, 'user_label' => $userLabel, 'name' => $computer, 'token_hash' => self::sha($token), 'status' => 'active',
            'info' => new \stdClass(), 'seen_at' => 0, 'limited_until' => 0, 'created_at' => time()]);
        return 'hdw1.' . self::b64url(json_encode(['u' => $endpoint, 't' => $token, 'n' => $this->name], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE));
    }

    /**
     * The user's computers: id, name, online (seen in the last 30 s plus its own interval), poll_seconds (how often it
     * asks for work, 0 = not said), next_poll_at (when it should ask next), engines, info, status, seen_at.
     */
    public function computers($user): array
    {
        $out = [];
        foreach ($this->q('SELECT * FROM hdw_connections WHERE user_id = ? ORDER BY id', [(string) $user])->fetchAll(\PDO::FETCH_ASSOC) as $row) {
            $c = $this->conn($row);
            unset($c['token_hash']);
            $poll = max(0, min(86400, (float) ($c['info']['poll'] ?? 0)));
            $c['poll_seconds'] = $poll;
            $c['next_poll_at'] = ($c['seen_at'] ?? 0) + $poll;
            $c['online'] = ($c['status'] ?? '') === 'active' && microtime(true) - ($c['seen_at'] ?? 0) < 30 + $poll;
            $c['engines'] = array_values(array_filter(explode(',', (string) ($c['info']['engines'] ?? ''))));
            $out[] = $c;
        }
        return $out;
    }

    public function revoke($user, int $id): void
    {
        $c = $this->connection($id);
        if ($c && $c['user'] === (string) $user) $this->updateConnection($id, ['status' => 'revoked']);
    }

    /* ------------------------------------------------------------ running AI work ------------------------------------------------------------ */

    /**
     * Queues a job for one of the user's computers; returns its id. $job: user, prompt, system, kind ('text', 'image' or
     * 'video': what to make), engine (left out: the computer owner's default AI for the kind), model, tools (['web'], ['image'] to create pictures), images ([['data' => base64, 'media_type' => 'image/png']]),
     * input (content blocks), label, max_turns, computer (one computer's id).
     */
    public function submit(array $job): int
    {
        if (empty($job['user'])) throw new \InvalidArgumentException('submit: user is required');
        $blocks = $job['input'] ?? [];
        foreach ($job['images'] ?? [] as $img) {
            $mt = $img['media_type'] ?? 'image/png';
            $blocks[] = ['type' => $mt === 'application/pdf' ? 'document' : 'image', 'source' => ['type' => 'base64', 'media_type' => $mt, 'data' => $img['data']]];
        }
        $tools = array_values(array_unique(array_merge($job['tools'] ?? [], in_array($job['kind'] ?? '', ['image', 'video'], true) ? [$job['kind']] : [])));
        $data = ['user' => (string) $job['user'], 'connection' => $job['computer'] ?? null, 'engine' => $job['engine'] ?? '', 'model' => $job['model'] ?? '',
            'system' => $job['system'] ?? '', 'prompt' => $job['prompt'] ?? '', 'tools' => $tools, 'max_turns' => $job['max_turns'] ?? 0,
            'label' => mb_substr((string) ($job['label'] ?? ''), 0, 120), 'input' => $blocks ?: null, 'output' => '', 'images' => [], 'sources' => [],
            'usage' => new \stdClass(), 'error' => '', 'created_at' => microtime(true)];
        $this->q('INSERT INTO hdw_jobs (user_id, status, claimed_by, data) VALUES (?, ?, NULL, ?)', [$data['user'], 'queued', json_encode($data)]);
        return (int) $this->db->lastInsertId();
    }

    /** A job as it is now: status queued | running | done | failed | expired | cancelled, output (so far), images, … */
    public function getJob(int $id): ?array
    {
        $j = $this->job($id);
        if ($j) unset($j['input']);
        return $j;
    }

    public function cancel(int $id): bool
    {
        return $this->updateJob($id, ['status' => 'cancelled', 'finished_at' => microtime(true)], 'queued')
            || $this->updateJob($id, ['status' => 'cancelled', 'finished_at' => microtime(true)], 'running');
    }

    /**
     * Queues a job and waits for the answer: ['output', 'images', 'sources', 'engine', 'model', 'usage']. Throws
     * AiWorkerError: codeName "no_worker" when no computer took it within $wait seconds (use your API instead),
     * "failed", "limited", "timeout". Keep set_time_limit() above $timeout.
     */
    public function run(array $job, int $wait = 30, int $timeout = 1200): array
    {
        $id = $this->submit($job);
        $started = microtime(true);
        while (true) {
            usleep(400000);
            $j = $this->job($id);
            $age = microtime(true) - $started;
            if (!$j) throw new AiWorkerError('failed', 'job disappeared');
            if ($j['status'] === 'queued' && $age > $wait && $this->updateJob($id, ['status' => 'expired', 'finished_at' => microtime(true)], 'queued')) throw new AiWorkerError('no_worker', 'no computer took the job', $j);
            if ($j['status'] === 'running' && microtime(true) - ($j['beat_at'] ?? $j['claimed_at'] ?? microtime(true)) > $this->heartbeat
                && $this->updateJob($id, ['status' => 'failed', 'error' => 'the computer stopped answering', 'finished_at' => microtime(true)], 'running')) throw new AiWorkerError('failed', 'the computer stopped answering', $j);
            if ($j['status'] === 'done') return ['id' => $id, 'output' => $j['output'], 'images' => $j['images'] ?? [], 'sources' => $j['sources'] ?? [], 'engine' => $j['engine'] ?? '', 'model' => $j['model'] ?? '', 'usage' => $j['usage'] ?? []];
            if ($j['status'] === 'failed') throw new AiWorkerError(!empty($j['limited']) ? 'limited' : 'failed', $j['error'] ?: 'failed', $j);
            if ($j['status'] === 'cancelled') throw new AiWorkerError('cancelled', 'cancelled', $j);
            if ($age > $timeout) { $this->cancel($id); throw new AiWorkerError('timeout', 'took too long', $j); }
        }
    }
}
