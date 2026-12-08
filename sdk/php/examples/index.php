<?php
// A whole app in one file: php -S localhost:3000 index.php, then in Homeday AI Worker "เพิ่มระบบ" type localhost:3000
// and allow. POST /ask {"prompt": "..."} sends a prompt to your computer.
// Everyone here is the user "demo": put your own login where $user is.
require __DIR__ . '/../src/AiWorker.php';

use HomedayAiWorker\AiWorker;
use HomedayAiWorker\AiWorkerError;

$base = getenv('PUBLIC_URL') ?: 'http://localhost:3000';
$ai = new AiWorker([
    'name' => 'Example App (PHP)',
    'linkUrl' => "$base/ai-worker/link",
    'secret' => getenv('AI_WORKER_SECRET') ?: 'change-me-to-a-long-random-string',
    'pdo' => new PDO('sqlite:' . sys_get_temp_dir() . '/ai-worker-example.db'),
    'lang' => 'th',
]);
$user = ['id' => 'demo', 'email' => 'demo@example.com'];

$path = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
if ($path === '/api/ai-worker') { $ai->serveEndpoint(); return; }
if ($path === '/ai-worker/link') { $ai->serveLinkPage($user['id'] ?? null, $user['email'] ?? ''); return; }
header('Content-Type: application/json');
if ($path === '/key' && $_SERVER['REQUEST_METHOD'] === 'POST') { echo json_encode(['key' => $ai->createKey($user['id'], "$base/api/ai-worker", $user['email'])]); return; }
if ($path === '/ask' && $_SERVER['REQUEST_METHOD'] === 'POST') {
    $req = json_decode(file_get_contents('php://input') ?: '{}', true) ?: [];
    set_time_limit(1300);
    try {
        echo json_encode($ai->run(['user' => $user['id'], 'prompt' => $req['prompt'] ?? '', 'engine' => $req['engine'] ?? ''], 20), JSON_UNESCAPED_UNICODE);
    } catch (AiWorkerError $e) { // codeName "no_worker": no computer is on, use your API here instead
        echo json_encode(['error' => $e->getMessage(), 'code' => $e->codeName]);
    }
    return;
}
echo json_encode(['app' => 'Example App (PHP)', 'connect' => $base]);
