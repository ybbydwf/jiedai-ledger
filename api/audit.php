<?php
declare(strict_types=1);

require_once dirname(__DIR__) . '/lib/db.php';
require_once dirname(__DIR__) . '/lib/auth.php';

require_auth_api();
if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'GET') {
    json_out(['ok' => false, 'error' => '仅支持 GET 请求'], 405);
}

$pdo = db();
$page = ctype_digit((string) ($_GET['page'] ?? '')) ? max(1, (int) $_GET['page']) : 1;
$pageSize = ctype_digit((string) ($_GET['page_size'] ?? '')) ? (int) $_GET['page_size'] : 30;
if ($pageSize < 1) $pageSize = 30;
if ($pageSize > 100) $pageSize = 100;
$action = trim((string) ($_GET['action'] ?? ''));

$where = '';
$params = [];
if ($action !== '') {
    $where = 'WHERE action = :act';
    $params[':act'] = $action;
}

$countStmt = $pdo->prepare("SELECT COUNT(*) FROM audit_logs $where");
$countStmt->execute($params);
$total = (int) $countStmt->fetchColumn();

$stmt = $pdo->prepare(
    "SELECT id, action, entity_type, entity_id, detail, created_at
     FROM audit_logs $where
     ORDER BY id DESC
     LIMIT :lim OFFSET :off"
);
foreach ($params as $k => $v) $stmt->bindValue($k, $v);
$stmt->bindValue(':lim', $pageSize, PDO::PARAM_INT);
$stmt->bindValue(':off', ($page - 1) * $pageSize, PDO::PARAM_INT);
$stmt->execute();

json_out([
    'ok' => true,
    'items' => $stmt->fetchAll(),
    'total' => $total,
    'page' => $page,
    'page_size' => $pageSize,
    'has_more' => $page * $pageSize < $total,
]);
