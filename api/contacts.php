<?php
declare(strict_types=1);

require_once dirname(__DIR__) . '/lib/db.php';
require_once dirname(__DIR__) . '/lib/auth.php';

require_auth_api();
$pdo = db();
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

if ($method === 'GET') {
    $id = ctype_digit((string) ($_GET['id'] ?? '')) ? (int) $_GET['id'] : 0;
    if ($id > 0) {
        $stmt = $pdo->prepare('SELECT id, name, phone, created_at, updated_at FROM contacts WHERE id = ?');
        $stmt->execute([$id]);
        $row = $stmt->fetch();
        if (!$row) {
            json_out(['ok' => false, 'error' => '联系人不存在'], 404);
        }
        json_out(['ok' => true, 'contact' => $row]);
    }

    if (($_GET['list'] ?? '') === '1') {
        $stmt = $pdo->query(
            "SELECT c.id, c.name, c.phone, c.created_at, c.updated_at,
                    (SELECT COUNT(*) FROM loans l WHERE l.contact_id = c.id AND l.deleted_at IS NULL) AS loan_count
             FROM contacts c ORDER BY c.updated_at DESC, c.id DESC"
        );
        json_out(['ok' => true, 'items' => $stmt->fetchAll()]);
    }

    $q = trim((string) ($_GET['q'] ?? ''));
    if ($q === '') {
        json_out(['ok' => true, 'items' => []]);
    }

    $esc = static fn(string $s): string => str_replace(['\\', '%', '_'], ['\\\\', '\\%', '\\_'], $s);
    $like = '%' . $esc($q) . '%';
    $prefix = $esc($q) . '%';
    $num = normalize_phone($q);
    $numLike = '%' . $esc($num) . '%';
    $numPrefix = $esc($num) . '%';

    $hasOpen = ($_GET['has_open'] ?? '') === '1';
    $openFilter = $hasOpen
        ? "AND EXISTS (SELECT 1 FROM loans l WHERE l.contact_id = contacts.id AND l.deleted_at IS NULL
                       AND l.amount_cents > COALESCE((SELECT SUM(r.amount_cents) FROM repayments r
                                                      WHERE r.loan_id = l.id AND r.deleted_at IS NULL), 0))"
        : '';

    $sql = <<<'SQL'
SELECT id, name, phone FROM contacts
WHERE (name LIKE :q ESCAPE '\' OR phone LIKE :qnum ESCAPE '\' OR phone_norm LIKE :qnorm ESCAPE '\')
/*OPEN_FILTER*/
ORDER BY
    CASE
        WHEN name = :exact THEN 0
        WHEN name LIKE :prefix ESCAPE '\' THEN 1
        WHEN phone_norm = :numeq THEN 2
        WHEN phone_norm LIKE :numprefix ESCAPE '\' THEN 3
        ELSE 4
    END,
    name, id
LIMIT 8
SQL;
    $stmt = $pdo->prepare(str_replace('/*OPEN_FILTER*/', $openFilter, $sql));
    $stmt->execute([
        ':q' => $like,
        ':qnum' => $like,
        ':qnorm' => $numLike,
        ':exact' => $q,
        ':prefix' => $prefix,
        ':numeq' => $num,
        ':numprefix' => $numPrefix,
    ]);
    json_out(['ok' => true, 'items' => $stmt->fetchAll()]);
}

if ($method === 'POST') {
    require_csrf();
    $body = read_json_body();
    $action = (string) ($body['action'] ?? 'create');

    try {
        switch ($action) {
            case 'create':
                $name = trim((string) ($body['name'] ?? ''));
                $phone = trim((string) ($body['phone'] ?? ''));
                $phoneNorm = normalize_phone($phone);

                if ($name === '' || mb_strlen($name) > 50) {
                    json_out(['ok' => false, 'error' => '请填写姓名（不超过 50 字）'], 422);
                }
                if (!valid_phone($phoneNorm)) {
                    json_out(['ok' => false, 'error' => '请填写有效的联系电话（手机 / 座机 / 短号 / 国际号码）'], 422);
                }

                $exists = $pdo->prepare('SELECT id, name, phone FROM contacts WHERE phone_norm = ?');
                $exists->execute([$phoneNorm]);
                $row = $exists->fetch();
                if ($row) {
                    json_out([
                        'ok' => false,
                        'code' => 'PHONE_EXISTS',
                        'error' => '该手机号已存在联系人档案',
                        'existing' => $row,
                    ], 409);
                }

                $stmt = $pdo->prepare('INSERT INTO contacts (name, phone, phone_norm) VALUES (?, ?, ?)');
                $stmt->execute([$name, $phone, $phoneNorm]);
                $id = (int) $pdo->lastInsertId();
                audit_log($pdo, 'CONTACT_CREATE', 'contact', $id, $name . ' · ' . $phone);
                json_out([
                    'ok' => true,
                    'contact' => ['id' => $id, 'name' => $name, 'phone' => $phone],
                ], 201);

            case 'update':
                $id = ctype_digit((string) ($body['id'] ?? '')) ? (int) $body['id'] : 0;
                $name = trim((string) ($body['name'] ?? ''));
                $phone = trim((string) ($body['phone'] ?? ''));
                $phoneNorm = normalize_phone($phone);
                if ($id <= 0 || $name === '' || mb_strlen($name) > 50 || !valid_phone($phoneNorm)) {
                    json_out(['ok' => false, 'error' => '姓名或联系电话无效'], 422);
                }
                $stmt = $pdo->prepare('SELECT * FROM contacts WHERE id = ?');
                $stmt->execute([$id]);
                $old = $stmt->fetch();
                if (!$old) {
                    json_out(['ok' => false, 'error' => '联系人不存在'], 404);
                }
                $dup = $pdo->prepare('SELECT id, name, phone FROM contacts WHERE phone_norm = ? AND id <> ?');
                $dup->execute([$phoneNorm, $id]);
                if ($dup->fetch()) {
                    json_out(['ok' => false, 'code' => 'PHONE_EXISTS', 'error' => '该手机号已属于其他联系人'], 409);
                }
                $pdo->prepare(
                    "UPDATE contacts SET name = ?, phone = ?, phone_norm = ?, updated_at = datetime('now','localtime') WHERE id = ?"
                )->execute([$name, $phone, $phoneNorm, $id]);
                audit_log($pdo, 'CONTACT_UPDATE', 'contact', $id,
                    $old['name'] . ' · ' . $old['phone'] . ' → ' . $name . ' · ' . $phone);
                json_out(['ok' => true, 'contact' => ['id' => $id, 'name' => $name, 'phone' => $phone]]);

            case 'delete':
                $id = ctype_digit((string) ($body['id'] ?? '')) ? (int) $body['id'] : 0;
                if ($id <= 0) {
                    json_out(['ok' => false, 'error' => '参数无效'], 422);
                }
                $stmt = $pdo->prepare('SELECT * FROM contacts WHERE id = ?');
                $stmt->execute([$id]);
                $old = $stmt->fetch();
                if (!$old) {
                    json_out(['ok' => false, 'error' => '联系人不存在'], 404);
                }
                $ref = $pdo->prepare('SELECT COUNT(*) FROM loans WHERE contact_id = ?');
                $ref->execute([$id]);
                if ((int) $ref->fetchColumn() > 0) {
                    json_out(['ok' => false, 'error' => '该联系人存在借贷记录，不能删除'], 409);
                }
                $pdo->prepare('DELETE FROM contacts WHERE id = ?')->execute([$id]);
                audit_log($pdo, 'CONTACT_DELETE', 'contact', $id, $old['name'] . ' · ' . $old['phone']);
                json_out(['ok' => true]);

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
