<?php
declare(strict_types=1);

require_once dirname(__DIR__) . '/lib/db.php';
require_once dirname(__DIR__) . '/lib/auth.php';

require_auth_api();
$pdo = db();
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

function tx(PDO $pdo, callable $fn): mixed
{
    $pdo->exec('BEGIN IMMEDIATE');
    try {
        $result = $fn();
        $pdo->exec('COMMIT');
        return $result;
    } catch (Throwable $e) {
        try { $pdo->exec('ROLLBACK'); } catch (Throwable) {}
        throw $e;
    }
}

function int_id(mixed $v): int
{
    return ctype_digit((string) ($v ?? '')) ? (int) $v : 0;
}

if ($method === 'GET') {
    $loans = $pdo->query(
        "SELECT l.id, l.loan_no, l.direction, l.amount_cents, l.borrow_date, l.due_date,
                l.pay_method, l.deleted_at, c.id AS contact_id, c.name AS contact_name, c.phone AS contact_phone,
                (SELECT COUNT(*) FROM repayments r WHERE r.loan_id = l.id AND r.deleted_at IS NULL) AS active_repayments,
                (SELECT COALESCE(SUM(r.amount_cents), 0) FROM repayments r WHERE r.loan_id = l.id AND r.deleted_at IS NULL) AS paid_cents
         FROM loans l JOIN contacts c ON c.id = l.contact_id
         WHERE l.deleted_at IS NOT NULL
         ORDER BY l.deleted_at DESC, l.id DESC"
    )->fetchAll();

    $repayments = $pdo->query(
        "SELECT r.id, r.loan_id, r.amount_cents, r.repay_date, r.pay_method, r.note, r.deleted_at,
                l.loan_no, l.direction, l.deleted_at AS loan_deleted_at,
                c.name AS contact_name, c.phone AS contact_phone
         FROM repayments r
         JOIN loans l ON l.id = r.loan_id
         JOIN contacts c ON c.id = l.contact_id
         WHERE r.deleted_at IS NOT NULL
         ORDER BY r.deleted_at DESC, r.id DESC"
    )->fetchAll();

    json_out(['ok' => true, 'loans' => $loans, 'repayments' => $repayments]);
}

if ($method === 'POST') {
    require_csrf();
    $body = read_json_body();
    $action = (string) ($body['action'] ?? '');
    $id = int_id($body['id'] ?? 0);

    try {
        switch ($action) {
            case 'restore_loan':
                if ($id <= 0) json_out(['ok' => false, 'error' => '参数无效'], 422);
                tx($pdo, static function () use ($pdo, $id): void {
                    $stmt = $pdo->prepare('SELECT loan_no FROM loans WHERE id = ? AND deleted_at IS NOT NULL');
                    $stmt->execute([$id]);
                    $loanNo = $stmt->fetchColumn();
                    if (!$loanNo) throw new InvalidArgumentException('回收站中无此单据');
                    $pdo->prepare("UPDATE loans SET deleted_at = NULL, updated_at = datetime('now','localtime') WHERE id = ?")->execute([$id]);
                    audit_log($pdo, 'LOAN_RESTORE', 'loan', $id, '从回收站恢复 ' . $loanNo);
                });
                json_out(['ok' => true]);

            case 'purge_loan':
                if ($id <= 0) json_out(['ok' => false, 'error' => '参数无效'], 422);
                tx($pdo, static function () use ($pdo, $id): void {
                    $stmt = $pdo->prepare('SELECT loan_no FROM loans WHERE id = ? AND deleted_at IS NOT NULL');
                    $stmt->execute([$id]);
                    $loanNo = $stmt->fetchColumn();
                    if (!$loanNo) throw new InvalidArgumentException('回收站中无此单据');
                    $pdo->prepare('DELETE FROM repayments WHERE loan_id = ?')->execute([$id]);
                    $pdo->prepare('DELETE FROM loans WHERE id = ?')->execute([$id]);
                    audit_log($pdo, 'LOAN_PURGE', 'loan', $id, '彻底删除 ' . $loanNo);
                });
                json_out(['ok' => true]);

            case 'restore_repayment':
                if ($id <= 0) json_out(['ok' => false, 'error' => '参数无效'], 422);
                tx($pdo, static function () use ($pdo, $id): void {
                    $stmt = $pdo->prepare(
                        'SELECT r.*, l.amount_cents AS loan_amount, l.loan_no, l.deleted_at AS loan_deleted_at
                         FROM repayments r JOIN loans l ON l.id = r.loan_id
                         WHERE r.id = ? AND r.deleted_at IS NOT NULL'
                    );
                    $stmt->execute([$id]);
                    $rep = $stmt->fetch();
                    if (!$rep) throw new InvalidArgumentException('回收站中无此还款明细');
                    if ($rep['loan_deleted_at'] !== null) {
                        throw new RuntimeException('所属单据仍在回收站，请先恢复单据');
                    }
                    $paid = (int) $pdo->query(
                        'SELECT COALESCE(SUM(amount_cents), 0) FROM repayments WHERE loan_id = ' . (int) $rep['loan_id'] . ' AND deleted_at IS NULL'
                    )->fetchColumn();
                    if ($paid + (int) $rep['amount_cents'] > (int) $rep['loan_amount']) {
                        throw new RuntimeException('恢复后还款合计将超过单据金额');
                    }
                    $pdo->prepare('UPDATE repayments SET deleted_at = NULL WHERE id = ?')->execute([$id]);
                    $pdo->prepare("UPDATE loans SET updated_at = datetime('now','localtime') WHERE id = ?")->execute([(int) $rep['loan_id']]);
                    audit_log($pdo, 'REPAYMENT_RESTORE', 'repayment', $id,
                        '从回收站恢复 ' . $rep['loan_no'] . ' ' . number_format((int) $rep['amount_cents'] / 100, 2) . '元');
                });
                json_out(['ok' => true]);

            case 'purge_repayment':
                if ($id <= 0) json_out(['ok' => false, 'error' => '参数无效'], 422);
                tx($pdo, static function () use ($pdo, $id): void {
                    $stmt = $pdo->prepare(
                        'SELECT r.amount_cents, l.loan_no FROM repayments r JOIN loans l ON l.id = r.loan_id
                         WHERE r.id = ? AND r.deleted_at IS NOT NULL'
                    );
                    $stmt->execute([$id]);
                    $rep = $stmt->fetch();
                    if (!$rep) throw new InvalidArgumentException('回收站中无此还款明细');
                    $pdo->prepare('DELETE FROM repayments WHERE id = ?')->execute([$id]);
                    audit_log($pdo, 'REPAYMENT_PURGE', 'repayment', $id,
                        '彻底删除 ' . $rep['loan_no'] . ' ' . number_format((int) $rep['amount_cents'] / 100, 2) . '元');
                });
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
