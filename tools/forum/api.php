<?php
declare(strict_types=1);
ini_set('display_errors', '0');
ini_set('log_errors', '1');
@set_time_limit(300);
@ini_set('memory_limit', '256M');
set_exception_handler(static function (Throwable $e): void {
    http_response_code(500);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode(['error' => ['code' => 'internal_error', 'message' => 'origin error']], JSON_UNESCAPED_UNICODE);
});


header('Content-Type: application/json; charset=utf-8');
header('X-Content-Type-Options: nosniff');
header('X-Frame-Options: DENY');
header('Referrer-Policy: no-referrer');
header('Cache-Control: no-store');
$allowedOrigins = ['https://vl.zhanjhn.cn', 'https://account.zhanjhn.cn'];
$origin = (string)($_SERVER['HTTP_ORIGIN'] ?? '');
if (in_array($origin, $allowedOrigins, true)) {
    header('Access-Control-Allow-Origin: ' . $origin);
    header('Vary: Origin');
}
header('Access-Control-Allow-Headers: Content-Type, Authorization, X-User');
header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'OPTIONS') {
    http_response_code(204);
    exit;
}

$configFile = __DIR__ . '/_private.php';
if (!is_file($configFile)) {
    http_response_code(500);
    echo json_encode(['error' => ['code' => 'not_configured', 'message' => 'server config missing']], JSON_UNESCAPED_UNICODE);
    exit;
}
$cfg = require $configFile;
$accountUrl = rtrim((string)($cfg['account_url'] ?? 'https://account.zhanjhn.cn'), '/');

try {
    $pdo = new PDO($cfg['dsn'], $cfg['user'], $cfg['pass'], [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::ATTR_EMULATE_PREPARES => false,
    ]);
} catch (Throwable $e) {
    http_response_code(500);
    echo json_encode(['error' => ['code' => 'db_unavailable', 'message' => 'database unavailable']], JSON_UNESCAPED_UNICODE);
    exit;
}

function respond(array $data, int $code = 200): void
{
    http_response_code($code);
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

function fail(string $message, int $code = 400, string $error = 'bad_request'): void
{
    respond(['error' => ['code' => $error, 'message' => $message]], $code);
}


function account_introspect(string $url, string $key, string $session, string $host = ''): ?array
{
    if ($session === '' || $key === '') {
        return null;
    }
    $payload = json_encode(['session' => $session]);
    $context = stream_context_create([
        'http' => [
            'method' => 'POST',
            'header' => "Content-Type: application/json\r\nX-Service-Key: $key\r\n"
                . ($host !== '' ? "Host: $host\r\n" : ''),
            'content' => $payload,
            'timeout' => 8,
            'ignore_errors' => true,
        ],
    ]);
    $raw = @file_get_contents($url . '/api/auth/introspect', false, $context);
    if ($raw === false) {
        return null;
    }
    $data = json_decode($raw, true);
    if (!is_array($data) || empty($data['ok'])) {
        return null;
    }
    return $data['user'] ?? null;
}

function bearer_token(): string
{
    $header = $_SERVER['HTTP_AUTHORIZATION'] ?? '';
    if (preg_match('/^Bearer\s+(.+)$/i', $header, $m)) {
        return trim($m[1]);
    }
    $data = body();
    return trim((string)($data['session'] ?? ''));
}

function client_ip_for_limit(): string
{
    $cf = (string)($_SERVER['HTTP_CF_CONNECTING_IP'] ?? '');
    if ($cf !== '') {
        return $cf;
    }
    $xff = (string)($_SERVER['HTTP_X_FORWARDED_FOR'] ?? '');
    if ($xff !== '') {
        $parts = explode(',', $xff);
        return trim($parts[0]);
    }
    return (string)($_SERVER['REMOTE_ADDR'] ?? '');
}

function throttle(PDO $pdo, string $name, int $limit, int $window): void
{
    $key = substr($name . '|' . client_ip_for_limit(), 0, 160);
    $pdo->prepare('DELETE FROM api_rate_limits WHERE reset_at < NOW()')->execute();
    $pdo->prepare('INSERT INTO api_rate_limits (k, c, reset_at) VALUES (?, 1, DATE_ADD(NOW(), INTERVAL ? SECOND))
        ON DUPLICATE KEY UPDATE c = c + 1')->execute([$key, $window]);
    $stmt = $pdo->prepare('SELECT c FROM api_rate_limits WHERE k = ?');
    $stmt->execute([$key]);
    if ((int)$stmt->fetchColumn() > $limit) {
        fail('请求过于频繁，请稍后再试', 429, 'rate_limited');
    }
}

function body(): array
{
    $raw = file_get_contents('php://input') ?: '';
    if ($raw === '') {
        return $_POST ?: [];
    }
    $data = json_decode($raw, true);
    return is_array($data) ? $data : [];
}

function tags_for(PDO $pdo, array $ids): array
{
    if (!$ids) {
        return [];
    }
    $in = implode(',', array_fill(0, count($ids), '?'));
    $stmt = $pdo->prepare("SELECT post_id, t.name FROM post_tags pt JOIN tags t ON t.id = pt.tag_id WHERE pt.post_id IN ($in)");
    $stmt->execute(array_values($ids));
    $map = [];
    foreach ($stmt->fetchAll() as $row) {
        $map[(int)$row['post_id']][] = $row['name'];
    }
    return $map;
}

function excerpt(string $text, int $limit = 160): string
{
    $text = trim(preg_replace('/\s+/u', ' ', strip_tags($text)));
    return mb_strlen($text, 'UTF-8') > $limit ? mb_substr($text, 0, $limit, 'UTF-8') . '…' : $text;
}

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$path = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';
$path = preg_replace('#^/api#', '', $path) ?: '/';
$segments = array_values(array_filter(explode('/', $path), static fn($s) => $s !== ''));

// 默认只接受 POST；OpenAI 兼容的 /v1/models 允许 GET
$isModelsGet = ($method === 'GET'
    && ($segments[0] ?? '') === 'zhanjhnapi'
    && ($segments[1] ?? '') === 'v1'
    && ($segments[2] ?? '') === 'models');
if ($method !== 'POST' && !$isModelsGet) {
    fail('method not allowed: use POST', 405, 'method_not_allowed');
}
$allowedProjects = ['veinlauncher', 'zhanjhnapi'];
$project = (string)($segments[0] ?? '');
if (!in_array($project, $allowedProjects, true)) {
    fail('unknown project: ' . ($project !== '' ? $project : '(none)'), 404, 'unknown_project');
}
array_shift($segments);

// ---------------- ZHANJHN API 开放平台：转发到本地 Ollama
if ($project === 'zhanjhnapi') {
    $path = implode('/', $segments);
    $allowedPaths = ['v1/chat/completions', 'v1/embeddings', 'v1/models'];
    if (!in_array($path, $allowedPaths, true)) {
        fail('unsupported api path', 404, 'not_found');
    }
    $auth = (string)($_SERVER['HTTP_AUTHORIZATION'] ?? '');
    if (!preg_match('/^Bearer\s+(zhanjhn_sk_[a-f0-9]{48})$/i', $auth, $m)) {
        fail('缺少或无效的 API 密钥', 401, 'unauthorized');
    }
    try {
        $acc = new PDO($cfg['account_dsn'], $cfg['account_user'], $cfg['account_pass'], [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        ]);
    } catch (Throwable $e) {
        fail('账号库不可用', 503, 'unavailable');
    }
    $stmt = $acc->prepare('SELECT k.*, u.username, u.status FROM api_keys k JOIN users u ON u.id = k.user_id WHERE k.key_hash = ? AND k.enabled = 1 LIMIT 1');
    $stmt->execute([hash('sha256', $m[1])]);
    $key = $stmt->fetch();
    if (!$key || $key['status'] !== 'active') {
        fail('API 密钥无效或已禁用', 401, 'unauthorized');
    }
    $keyDay = date('Y-m-d');
    $dailyStmt = $acc->prepare('SELECT used_tokens FROM api_key_daily WHERE key_id = ? AND day = ?');
    $dailyStmt->execute([(int)$key['id'], $keyDay]);
    $dailyUsed = (int)($dailyStmt->fetchColumn() ?: 0);
    if ((int)$key['quota_tokens'] > 0 && $dailyUsed >= (int)$key['quota_tokens']) {
        fail('今日额度已用完，0 点自动重置', 429, 'quota_exceeded');
    }

    $payload = body();
    $ollamaBase = (string)($cfg['ollama_url'] ?? '') ?: (string)getenv('OLLAMA_URL') ?: 'http://127.0.0.1:11434';
    $upstream = rtrim($ollamaBase, '/') . '/' . $path;
    $method = $path === 'v1/models' ? 'GET' : 'POST';
    $bodyOut = $method === 'GET' ? null : json_encode($payload, JSON_UNESCAPED_UNICODE);
    if ($path === 'v1/chat/completions' && !empty($payload['stream'])) {
        while (ob_get_level() > 0) { @ob_end_flush(); }
        @set_time_limit(600);
        header('Content-Type: text/event-stream; charset=utf-8');
        header('Cache-Control: no-cache');
        header('X-Accel-Buffering: no');
        echo ": connected\n\n";
        @flush();
        $streamBuf = '';
        $ch = curl_init($upstream);
        curl_setopt_array($ch, [
            CURLOPT_POST => true,
            CURLOPT_POSTFIELDS => $bodyOut,
            CURLOPT_HTTPHEADER => ['Content-Type: application/json'],
            CURLOPT_TIMEOUT => 600,
            CURLOPT_CONNECTTIMEOUT => 10,
            CURLOPT_WRITEFUNCTION => function ($ch, $chunk) use (&$streamBuf) {
                $streamBuf .= $chunk;
                echo $chunk;
                @flush();
                return strlen($chunk);
            },
        ]);
        curl_exec($ch);
        $status = (int)curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        curl_close($ch);
        $replyChars = 0;
        foreach (explode("\n\n", $streamBuf) as $event) {
            foreach (explode("\n", $event) as $line) {
                if (strpos($line, 'data:') !== 0) continue;
                $obj = json_decode(trim(substr($line, 5)), true);
                if (is_array($obj)) {
                    $replyChars += strlen((string)($obj['choices'][0]['delta']['content'] ?? ''));
                }
            }
        }
        $total = max(1, (int)ceil(strlen((string)$bodyOut) / 4) + (int)ceil($replyChars / 4));
        $acc->prepare('UPDATE api_keys SET used_tokens = used_tokens + ?, last_used = NOW() WHERE id = ?')
            ->execute([$total, (int)$key['id']]);
        $acc->prepare('INSERT INTO api_key_daily (key_id, day, used_tokens) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE used_tokens = used_tokens + VALUES(used_tokens)')
            ->execute([(int)$key['id'], $keyDay, $total]);
        $acc->prepare('INSERT INTO api_usage (key_id, user_id, model, path, prompt_tokens, completion_tokens, total_tokens) VALUES (?, ?, ?, ?, ?, ?, ?)')
            ->execute([(int)$key['id'], (int)$key['user_id'], (string)($payload['model'] ?? ''), $path, $total, 0, $total]);
        echo "data: " . json_encode(['done' => true, 'usage' => ['total_tokens' => $total]], JSON_UNESCAPED_UNICODE) . "\n\n";
        @flush();
        exit;
    }

    $raw = '';
    $status = 0;
    if (function_exists('curl_init')) {
        $ch = curl_init($upstream);
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_CUSTOMREQUEST => $method,
            CURLOPT_HTTPHEADER => ['Content-Type: application/json'],
            CURLOPT_TIMEOUT => 180,
            CURLOPT_CONNECTTIMEOUT => 10,
        ]);
        if ($bodyOut !== null) {
            curl_setopt($ch, CURLOPT_POSTFIELDS, $bodyOut);
        }
        $raw = (string)curl_exec($ch);
        $status = (int)curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        $err = curl_error($ch);
        curl_close($ch);
        if ($raw === '' && $err !== '') {
            fail('上游模型服务不可用：' . $err, 502, 'upstream_error');
        }
    } else {
        $ctx = stream_context_create(['http' => [
            'method' => $method,
            'header' => "Content-Type: application/json\r\n",
            'content' => $bodyOut ?? '',
            'timeout' => 180,
            'ignore_errors' => true,
        ]]);
        $raw = (string)@file_get_contents($upstream, false, $ctx);
        if (isset($http_response_header[0]) && preg_match('/\s(\d{3})\s/', $http_response_header[0], $sm)) {
            $status = (int)$sm[1];
        }
    }
    if ($status >= 400) {
        $msg = '上游返回 ' . $status;
        $decoded = json_decode($raw, true);
        if (is_array($decoded) && isset($decoded['error']['message'])) {
            $msg = (string)$decoded['error']['message'];
        }
        fail($msg, $status ?: 502, 'upstream_error');
    }

    if ($path === 'v1/models') {
        header('Content-Type: application/json; charset=utf-8');
        echo $raw;
        exit;
    }

    $decoded = json_decode($raw, true);
    $usage = is_array($decoded) ? ($decoded['usage'] ?? []) : [];
    $promptTokens = (int)($usage['prompt_tokens'] ?? 0);
    $completionTokens = (int)($usage['completion_tokens'] ?? 0);
    $totalTokens = (int)($usage['total_tokens'] ?? 0);
    if ($totalTokens <= 0) {
        $estimate = (int)ceil((strlen($bodyOut ?? '') + strlen((string)($decoded['choices'][0]['message']['content'] ?? ''))) / 4);
        $totalTokens = max(1, $estimate);
        $promptTokens = $totalTokens;
    }
    $acc->prepare('UPDATE api_keys SET used_tokens = used_tokens + ?, last_used = NOW() WHERE id = ?')
        ->execute([$totalTokens, (int)$key['id']]);
    $acc->prepare('INSERT INTO api_key_daily (key_id, day, used_tokens) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE used_tokens = used_tokens + VALUES(used_tokens)')
        ->execute([(int)$key['id'], $keyDay, $totalTokens]);
    $acc->prepare('INSERT INTO api_usage (key_id, user_id, model, path, prompt_tokens, completion_tokens, total_tokens) VALUES (?, ?, ?, ?, ?, ?, ?)')
        ->execute([(int)$key['id'], (int)$key['user_id'], (string)($payload['model'] ?? ''), $path, $promptTokens, $completionTokens, $totalTokens]);
    header('Content-Type: application/json; charset=utf-8');
    header('X-Zhanjhn-Tokens: ' . $totalTokens);
    echo $raw;
    exit;
}


$ip = $_SERVER['REMOTE_ADDR'] ?? '';
$ua = $_SERVER['HTTP_USER_AGENT'] ?? '';
$ipHash = substr(sha1($ip . '|' . $ua), 0, 16);
$userKey = trim((string)($_SERVER['HTTP_X_USER'] ?? '')) ?: 'ip-' . $ipHash;

// POST /api/{project}/health
if ($method === 'POST' && (($segments[0] ?? '') === 'health' || $segments === [])) {
    respond([
        'ok' => true,
        'service' => 'vein-posts',
        'version' => '1.0.0',
        'time' => date('c'),
    ]);
}

// POST /api/{project}/announcements
if ($method === 'POST' && ($segments[0] ?? '') === 'announcements' && count($segments) === 1) {
    $file = __DIR__ . '/announcement.json';
    if (!is_file($file)) {
        fail('announcement not configured', 503, 'unavailable');
    }
    header('Cache-Control: public, max-age=60');
    readfile($file);
    exit;
}

// POST /api/{project}/tags
if ($method === 'POST' && ($segments[0] ?? '') === 'tags' && count($segments) === 1) {
    $rows = $pdo->query(
        'SELECT t.name, COUNT(pt.post_id) AS count
         FROM tags t LEFT JOIN post_tags pt ON pt.tag_id = t.id
         GROUP BY t.id, t.name ORDER BY count DESC, t.id ASC'
    )->fetchAll();
    respond(['items' => array_map(static fn($r) => ['name' => $r['name'], 'count' => (int)$r['count']], $rows)]);
}

// POST /api/{project}/posts
if ($method === 'POST' && ($segments[0] ?? '') === 'feed' && count($segments) === 1) {
    throttle($pdo, 'post', 20, 60);
    $data = body();
    $limit = min(50, max(1, (int)($data['limit'] ?? 20)));
    $page = max(1, (int)($data['page'] ?? 1));
    $sort = ($data['sort'] ?? 'hot') === 'new' ? 'new' : 'hot';
    $tag = trim((string)($data['tag'] ?? ''));

    $where = '';
    $params = [];
    if ($tag !== '') {
        $where = 'WHERE EXISTS (SELECT 1 FROM post_tags pt JOIN tags t ON t.id = pt.tag_id WHERE pt.post_id = p.id AND t.name = ?)';
        $params[] = $tag;
    }
    $order = $sort === 'new'
        ? 'p.created_at DESC, p.id DESC'
        : '(p.likes / POW(TIMESTAMPDIFF(HOUR, p.created_at, NOW()) + 2, 1.5)) DESC, p.created_at DESC';

    $countStmt = $pdo->prepare("SELECT COUNT(*) FROM posts p $where");
    $countStmt->execute($params);
    $total = (int)$countStmt->fetchColumn();

    $sql = "SELECT p.id, p.title, p.content, p.author_name, p.likes, p.created_at,
                   (p.likes / POW(TIMESTAMPDIFF(HOUR, p.created_at, NOW()) + 2, 1.5)) AS hot_score
            FROM posts p $where ORDER BY $order LIMIT $limit OFFSET " . (($page - 1) * $limit);
    $stmt = $pdo->prepare($sql);
    $stmt->execute($params);
    $rows = $stmt->fetchAll();
    $tagMap = tags_for($pdo, array_map(static fn($r) => (int)$r['id'], $rows));

    $items = array_map(static function (array $r) use ($tagMap): array {
        return [
            'id' => (int)$r['id'],
            'title' => $r['title'],
            'excerpt' => excerpt((string)$r['content']),
            'author_name' => $r['author_name'],
            'likes' => (int)$r['likes'],
            'tags' => $tagMap[(int)$r['id']] ?? [],
            'created_at' => str_replace(' ', 'T', $r['created_at']),
            'hot_score' => round((float)$r['hot_score'], 4),
        ];
    }, $rows);

    respond([
        'items' => $items,
        'page' => $page,
        'limit' => $limit,
        'total' => $total,
        'has_more' => $page * $limit < $total,
    ]);
}

// POST /api/{project}/posts/{id}
if ($method === 'POST' && ($segments[0] ?? '') === 'posts' && isset($segments[1]) && ctype_digit((string)$segments[1]) && count($segments) === 2) {
    $postId = (int)$segments[1];
    $stmt = $pdo->prepare('SELECT id, title, content, author_name, likes, created_at FROM posts WHERE id = ?');
    $stmt->execute([$postId]);
    $row = $stmt->fetch();
    if (!$row) {
        fail('post not found', 404, 'not_found');
    }
    $tagMap = tags_for($pdo, [$postId]);
    respond([
        'id' => (int)$row['id'],
        'title' => $row['title'],
        'content' => $row['content'],
        'author_name' => $row['author_name'],
        'likes' => (int)$row['likes'],
        'tags' => $tagMap[$postId] ?? [],
        'created_at' => str_replace(' ', 'T', $row['created_at']),
    ]);
}

// POST /api/posts
if ($method === 'POST' && ($segments[0] ?? '') === 'posts' && count($segments) === 1) {
    $data = body();
    $title = trim((string)($data['title'] ?? ''));
    $content = trim((string)($data['content'] ?? ''));
    $tags = $data['tags'] ?? [];
    // 必须登录：用账号服务校验 session 并取用户/权限组
    $session = bearer_token();
    $accountUser = account_introspect($accountUrl, (string)($cfg['service_key'] ?? ''), $session, (string)($cfg['account_host'] ?? ''));
    if (!$accountUser) {
        fail('请先登录（启动器 → 广场 → 登录）', 401, 'unauthorized');
    }
    $author = trim((string)($accountUser['username'] ?? ''));
    $groupId = (string)($accountUser['group']['key'] ?? 'member');
    $groupCanPost = !empty($accountUser['group']['can_post']);
    $groupMax = (int)($accountUser['group']['max_posts_per_day'] ?? 0);
    if (($accountUser['status'] ?? 'active') === 'banned' || !$groupCanPost) {
        fail('当前账号为只读（封禁或权限组不允许发帖）', 403, 'read_only');
    }

    if (mb_strlen($title, 'UTF-8') < 4 || mb_strlen($title, 'UTF-8') > 120) {
        fail('title must be 4-120 characters', 422, 'invalid_title');
    }
    if (mb_strlen($content, 'UTF-8') < 2 || mb_strlen($content, 'UTF-8') > 20000) {
        fail('content must be 2-20000 characters', 422, 'invalid_content');
    }

    if (!is_array($tags)) {
        $tags = [];
    }
    $tags = array_slice(array_values(array_unique(array_filter(array_map(
        static fn($t) => trim((string)$t),
        $tags
    )))), 0, 5);
    foreach ($tags as $tag) {
        if (mb_strlen($tag, 'UTF-8') > 32) {
            fail('tag too long', 422, 'invalid_tag');
        }
    }

    if ($groupMax > 0) {
        $stmt = $pdo->prepare('SELECT COUNT(*) FROM posts WHERE user_id = ? AND created_at >= CURDATE()');
        $stmt->execute([(int)$accountUser['id']]);
        if ((int)$stmt->fetchColumn() >= $groupMax) {
            fail('今日发帖数已达上限', 429, 'daily_limit');
        }
    }

    // 限流：同一 IP 每小时最多 3 篇
    $now = date('Y-m-d H:i:s');
    $stmt = $pdo->prepare('SELECT window_start, count FROM rate_limits WHERE ip_hash = ?');
    $stmt->execute([$ipHash]);
    $rl = $stmt->fetch();
    $count = 0;
    if ($rl) {
        $count = (time() - strtotime($rl['window_start'])) < 3600 ? (int)$rl['count'] : 0;
    }
    if ($count >= 3) {
        fail('too many posts, try again later', 429, 'rate_limited');
    }
    $stmt = $pdo->prepare('INSERT INTO rate_limits (ip_hash, window_start, count) VALUES (?, ?, 1)
        ON DUPLICATE KEY UPDATE window_start = IF(window_start < DATE_SUB(NOW(), INTERVAL 1 HOUR), VALUES(window_start), window_start),
        count = IF(window_start < DATE_SUB(NOW(), INTERVAL 1 HOUR), 1, count + 1)');
    $stmt->execute([$ipHash, $now]);

    $pdo->beginTransaction();
    try {
        $stmt = $pdo->prepare('INSERT INTO posts (title, content, author_id, author_name, author_group, user_id, ip_hash) VALUES (?, ?, ?, ?, ?, ?, ?)');
        $stmt->execute([$title, $content, 'user-' . (int)$accountUser['id'], $author, $groupId, (int)$accountUser['id'], $ipHash]);
        $postId = (int)$pdo->lastInsertId();

        foreach ($tags as $tag) {
            $stmt = $pdo->prepare('INSERT INTO tags (name) VALUES (?) ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id)');
            $stmt->execute([$tag]);
            $tagId = (int)$pdo->lastInsertId();
            $stmt = $pdo->prepare('INSERT IGNORE INTO post_tags (post_id, tag_id) VALUES (?, ?)');
            $stmt->execute([$postId, $tagId]);
        }
        $pdo->commit();
    } catch (Throwable $e) {
        $pdo->rollBack();
        fail('failed to save post', 500, 'save_failed');
    }

    respond([
        'id' => $postId,
        'title' => $title,
        'author_name' => $author,
        'author_group' => $groupId,
        'tags' => $tags,
        'created_at' => date('c'),
    ], 201);
}

// POST /api/posts/{id}/like
if ($method === 'POST' && ($segments[0] ?? '') === 'posts' && isset($segments[1]) && ctype_digit((string)$segments[1]) && ($segments[2] ?? '') === 'like') {
    throttle($pdo, 'like', 120, 60);
    $postId = (int)$segments[1];
    $stmt = $pdo->prepare('SELECT id FROM posts WHERE id = ?');
    $stmt->execute([$postId]);
    if (!$stmt->fetch()) {
        fail('post not found', 404, 'not_found');
    }
    $data = body();
    $key = trim((string)($data['user_key'] ?? $userKey));
    if ($key === '' || strlen($key) > 64) {
        $key = $userKey;
    }
    $stmt = $pdo->prepare('INSERT IGNORE INTO likes (post_id, user_key) VALUES (?, ?)');
    $stmt->execute([$postId, $key]);
    $liked = $stmt->rowCount() > 0;
    $pdo->prepare('UPDATE posts SET likes = (SELECT COUNT(*) FROM likes WHERE post_id = ?) WHERE id = ?')->execute([$postId, $postId]);
    $stmt = $pdo->prepare('SELECT likes FROM posts WHERE id = ?');
    $stmt->execute([$postId]);
    respond(['liked' => $liked, 'likes' => (int)$stmt->fetchColumn()]);
}

// POST /api/posts/{id}/delete
if ($method === 'POST' && ($segments[0] ?? '') === 'posts' && isset($segments[1]) && ctype_digit((string)$segments[1]) && ($segments[2] ?? '') === 'delete') {
    throttle($pdo, 'delete', 30, 60);
    $postId = (int)$segments[1];
    $session = bearer_token();
    $accountUser = account_introspect($accountUrl, (string)($cfg['service_key'] ?? ''), $session, (string)($cfg['account_host'] ?? ''));
    if (!$accountUser) {
        fail('请先登录（启动器 → 广场 → 登录）', 401, 'unauthorized');
    }
    $stmt = $pdo->prepare('SELECT author_name FROM posts WHERE id = ?');
    $stmt->execute([$postId]);
    $row = $stmt->fetch();
    if (!$row) {
        fail('post not found', 404, 'not_found');
    }
    $isAdmin = !empty($accountUser['group']['is_admin']);
    $isAuthor = (string)$row['author_name'] === (string)($accountUser['username'] ?? '');
    if (!$isAdmin && !$isAuthor) {
        fail('没有权限删除这条帖子', 403, 'forbidden');
    }
    $pdo->prepare('DELETE FROM likes WHERE post_id = ?')->execute([$postId]);
    $pdo->prepare('DELETE FROM post_tags WHERE post_id = ?')->execute([$postId]);
    $pdo->prepare('DELETE FROM posts WHERE id = ?')->execute([$postId]);
    respond(['ok' => true, 'deleted' => $postId]);
}

fail('not found', 404, 'not_found');
