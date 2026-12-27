<?php
declare(strict_types=1);

require_once dirname(__DIR__) . '/lib/db.php';
require_once dirname(__DIR__) . '/lib/auth.php';

$pdo = db(); // 首次请求即自动建库与迁移，保证审计表等结构就绪
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

if ($method === 'GET') {
    json_out(['ok' => true, 'status' => auth_status(), 'csrf' => csrf_token()]);
}

if ($method === 'POST') {
    require_csrf();
    $body = read_json_body();
    $action = (string) ($body['action'] ?? '');
    $password = (string) ($body['password'] ?? '');

    try {
        switch ($action) {
            case 'setup':
                if (auth_record() !== null) {
                    json_out(['ok' => false, 'error' => '访问口令已设置'], 409);
                }
                auth_setup($password);
                audit_log(db(), 'AUTH_SETUP', 'auth', 0, '首次设置访问口令');
                json_out(['ok' => true, 'status' => 'OK']);
            case 'login':
                auth_login($password);
                audit_log(db(), 'AUTH_LOGIN', 'auth', 0, '登录成功');
                json_out(['ok' => true, 'status' => 'OK']);
            case 'logout':
                require_auth_api();
                audit_log(db(), 'AUTH_LOGOUT', 'auth', 0, '退出登录');
                auth_logout();
                json_out(['ok' => true, 'status' => 'LOGIN']);
            default:
                json_out(['ok' => false, 'error' => '未知操作'], 400);
        }
    } catch (InvalidArgumentException $e) {
        json_out(['ok' => false, 'error' => $e->getMessage()], 422);
    } catch (RuntimeException $e) {
        json_out(['ok' => false, 'error' => $e->getMessage()], 409);
    }
}

json_out(['ok' => false, 'error' => '不支持的请求方式'], 405);
