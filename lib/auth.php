<?php
declare(strict_types=1);

if (realpath($_SERVER['SCRIPT_FILENAME'] ?? '') === __FILE__) {
    http_response_code(403);
    exit;
}

/** 访问口令与会话鉴权。口令哈希存放于 data/auth.json，禁止 Web 直访 data/。 */

const AUTH_FILE = __DIR__ . '/../data/auth.json';

function auth_session_start(): void
{
    if (session_status() === PHP_SESSION_NONE) {
        session_set_cookie_params([
            'httponly' => true,
            'samesite' => 'Lax',
        ]);
        session_start();
    }
}

function auth_record(): ?array
{
    if (!is_file(AUTH_FILE)) {
        return null;
    }
    $data = json_decode((string) file_get_contents(AUTH_FILE), true);
    return is_array($data) && !empty($data['hash']) ? $data : null;
}

function auth_status(): string
{
    auth_session_start();
    $record = auth_record();
    if ($record === null) {
        return 'SETUP';
    }
    return !empty($_SESSION['auth_ok']) ? 'OK' : 'LOGIN';
}

function require_auth_api(): void
{
    $status = auth_status();
    if ($status === 'SETUP') {
        json_out(['ok' => false, 'code' => 'AUTH_SETUP_REQUIRED', 'error' => '请先设置访问口令'], 401);
    }
    if ($status !== 'OK') {
        json_out(['ok' => false, 'code' => 'AUTH_REQUIRED', 'error' => '访问口令未验证'], 401);
    }
}

function auth_setup(string $password): string
{
    auth_session_start();
    if (auth_record() !== null) {
        throw new RuntimeException('访问口令已设置');
    }
    if (mb_strlen($password) < 6 || mb_strlen($password) > 64) {
        throw new InvalidArgumentException('口令长度须为 6 至 64 位');
    }
    $dir = dirname(AUTH_FILE);
    if (!is_dir($dir) && !mkdir($dir, 0755, true) && !is_dir($dir)) {
        throw new RuntimeException('无法创建数据目录');
    }
    $payload = json_encode([
        'hash' => password_hash($password, PASSWORD_DEFAULT),
        'created_at' => date('Y-m-d H:i:s'),
    ], JSON_UNESCAPED_UNICODE);
    if (file_put_contents(AUTH_FILE, $payload, LOCK_EX) === false) {
        throw new RuntimeException('保存口令失败');
    }
    session_regenerate_id(true);
    $_SESSION['auth_ok'] = true;
    unset($_SESSION['auth_fails'], $_SESSION['auth_lock_until']);
    return 'OK';
}

function auth_login(string $password): string
{
    auth_session_start();
    $record = auth_record();
    if ($record === null) {
        throw new InvalidArgumentException('请先设置访问口令');
    }
    $now = time();
    if (!empty($_SESSION['auth_lock_until']) && $now < (int) $_SESSION['auth_lock_until']) {
        throw new RuntimeException('尝试次数过多，请稍后再试');
    }
    if (!password_verify($password, (string) $record['hash'])) {
        $_SESSION['auth_fails'] = (int) ($_SESSION['auth_fails'] ?? 0) + 1;
        if ($_SESSION['auth_fails'] >= 5) {
            $_SESSION['auth_lock_until'] = $now + 60;
            $_SESSION['auth_fails'] = 0;
            throw new RuntimeException('连续输错 5 次，请 60 秒后再试');
        }
        throw new InvalidArgumentException('访问口令不正确');
    }
    session_regenerate_id(true);
    $_SESSION['auth_ok'] = true;
    unset($_SESSION['auth_fails'], $_SESSION['auth_lock_until']);
    return 'OK';
}

function auth_logout(): void
{
    auth_session_start();
    $_SESSION = [];
    if (ini_get('session.use_cookies')) {
        $p = session_get_cookie_params();
        setcookie(session_name(), '', time() - 42000, $p['path'], $p['domain'], $p['secure'], $p['httponly']);
    }
    session_destroy();
}
