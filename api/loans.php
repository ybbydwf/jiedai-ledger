<?php
declare(strict_types=1);

require_once dirname(__DIR__) . '/lib/db.php';
require_once dirname(__DIR__) . '/lib/auth.php';

require_auth_api();
$pdo = db();
$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

/** 以 BEGIN IMMEDIATE 获取写锁后再做校验，避免并发下余额校验被绕过。 */
function immediate_tx(PDO $pdo, callable $fn): mixed
{
    $pdo->exec('BEGIN IMMEDIATE');
    try {
        $result = $fn();
        $pdo->exec('COMMIT');
        return $result;
    } catch (Throwable $e) {
        try {
            $pdo->exec('ROLLBACK');
        } catch (Throwable) {
        }
        throw $e;
    }
}

function positive_int(mixed $value): int
{
    if (!is_numeric($value) || (int) $value <= 0 || (string) $value !== (string) (int) $value) {
        return 0;
    }
    return (int) $value;
}

function load_open_loan(PDO $pdo, int $id): ?array
{
    $stmt = $pdo->prepare('SELECT * FROM loans WHERE id = ? AND deleted_at IS NULL');
    $stmt->execute([$id]);
    return $stmt->fetch() ?: null;
}

function paid_cents(PDO $pdo, int $loanId, int $excludeRepaymentId = 0): int
{
    if ($excludeRepaymentId > 0) {
        $stmt = $pdo->prepare(
            'SELECT COALESCE(SUM(amount_cents), 0) FROM repayments WHERE loan_id = ? AND deleted_at IS NULL AND id <> ?'
        );
        $stmt->execute([$loanId, $excludeRepaymentId]);
    } else {
        $stmt = $pdo->prepare(
            'SELECT COALESCE(SUM(amount_cents), 0) FROM repayments WHERE loan_id = ? AND deleted_at IS NULL'
        );
        $stmt->execute([$loanId]);
    }
    return (int) $stmt->fetchColumn();
}

if ($method === 'GET') {
    if (isset($_GET['contact_id'])) {
        $contactId = positive_int($_GET['contact_id']);
        if ($contactId === 0) {
            json_out(['ok' => true, 'items' => []]);
        }
        $stmt = $pdo->prepare(
            "SELECT s.id, s.loan_no, s.direction, c.name AS contact_name, c.phone AS contact_phone,
                    s.amount_cents, s.paid_cents, s.balance_cents, s.borrow_date, s.due_date,
                    s.pay_method, s.pay_method_note,
                    s.calc_status, s.due_status, s.due_days, s.last_activity_date
             FROM loan_summary s JOIN contacts c ON c.id = s.contact_id
             WHERE s.contact_id = ? AND s.balance_cents > 0
             ORDER BY s.last_activity_date DESC, s.id DESC"
        );
        $stmt->execute([$contactId]);
        json_out(['ok' => true, 'items' => $stmt->fetchAll()]);
    }

    $id = positive_int($_GET['id'] ?? 0);
    if ($id > 0) {
        $stmt = $pdo->prepare(
            'SELECT s.*, c.name AS contact_name, c.phone AS contact_phone
             FROM loan_summary s JOIN contacts c ON c.id = s.contact_id
             WHERE s.id = ?'
        );
        $stmt->execute([$id]);
        $loan = $stmt->fetch();
        if (!$loan) {
            json_out(['ok' => false, 'error' => '单据不存在'], 404);
        }
        $rst = $pdo->prepare(
            'SELECT * FROM repayments WHERE loan_id = ? AND deleted_at IS NULL ORDER BY repay_date DESC, id DESC'
        );
        $rst->execute([$id]);
        json_out(['ok' => true, 'loan' => $loan, 'repayments' => $rst->fetchAll()]);
    }

    $page = max(1, positive_int($_GET['page'] ?? 1));
    $pageSize = positive_int($_GET['page_size'] ?? 20);
    if ($pageSize === 0) $pageSize = 20;
    if ($pageSize > 100) $pageSize = 100;

    $sumStmt = $pdo->query(
        'SELECT direction,
                COALESCE(SUM(balance_cents), 0) AS balance_cents,
                SUM(CASE WHEN balance_cents > 0 THEN 1 ELSE 0 END) AS open_count,
                COUNT(*) AS total_count
         FROM loan_summary GROUP BY direction'
    );
    $summary = ['OUT' => ['balance_cents' => 0, 'open_count' => 0, 'total_count' => 0],
                'IN'  => ['balance_cents' => 0, 'open_count' => 0, 'total_count' => 0]];
    foreach ($sumStmt->fetchAll() as $row) {
        $summary[$row['direction']] = [
            'balance_cents' => (int) $row['balance_cents'],
            'open_count' => (int) $row['open_count'],
            'total_count' => (int) $row['total_count'],
        ];
    }

    $totalGroups = (int) $pdo->query(
        'SELECT COUNT(*) FROM (SELECT contact_id, direction FROM loan_summary GROUP BY contact_id, direction)'
    )->fetchColumn();

    $grpStmt = $pdo->prepare(
        "SELECT s.contact_id, c.name AS contact_name, c.phone AS contact_phone, s.direction,
                COUNT(*) AS loan_count,
                SUM(s.amount_cents) AS amount_cents,
                SUM(s.paid_cents) AS paid_cents,
                SUM(s.balance_cents) AS balance_cents,
                MIN(CASE WHEN s.balance_cents > 0 THEN s.due_date END) AS next_due_date,
                CASE WHEN SUM(s.balance_cents) <= 0 THEN 'SETTLED'
                     WHEN MIN(CASE WHEN s.balance_cents > 0 THEN s.due_date END) < date('now','localtime') THEN 'OVERDUE'
                     WHEN MIN(CASE WHEN s.balance_cents > 0 THEN s.due_date END) = date('now','localtime') THEN 'TODAY'
                     ELSE 'PENDING' END AS due_status,
                CAST(julianday(MIN(CASE WHEN s.balance_cents > 0 THEN s.due_date END)) - julianday(date('now','localtime')) AS INTEGER) AS due_days,
                MAX(s.last_activity_date) AS last_activity_date
         FROM loan_summary s JOIN contacts c ON c.id = s.contact_id
         GROUP BY s.contact_id, s.direction
         ORDER BY MAX(s.last_activity_date) DESC,
                  c.name, s.contact_id, s.direction
         LIMIT ? OFFSET ?"
    );
    $grpStmt->bindValue(1, $pageSize, PDO::PARAM_INT);
    $grpStmt->bindValue(2, ($page - 1) * $pageSize, PDO::PARAM_INT);
    $grpStmt->execute();
    $groups = [];
    foreach ($grpStmt->fetchAll() as $g) {
        $g['loan_count'] = (int) $g['loan_count'];
        $g['amount_cents'] = (int) $g['amount_cents'];
        $g['paid_cents'] = (int) $g['paid_cents'];
        $g['balance_cents'] = (int) $g['balance_cents'];
        $g['next_due_date'] = $g['next_due_date'] ?? '9999-12-31';
        $groups[] = $g;
    }

    // 仅返回当前页分组下的单据，避免一次性拉取全量明细
    $loans = [];
    if ($groups) {
        $conds = [];
        $params = [];
        foreach ($groups as $g) {
            $conds[] = '(s.contact_id = ? AND s.direction = ?)';
            $params[] = (int) $g['contact_id'];
            $params[] = $g['direction'];
        }
        $loanStmt = $pdo->prepare(
            "SELECT s.*, c.name AS contact_name, c.phone AS contact_phone
             FROM loan_summary s JOIN contacts c ON c.id = s.contact_id
             WHERE " . implode(' OR ', $conds) . "
             ORDER BY s.last_activity_date DESC, s.id DESC"
        );
        $loanStmt->execute($params);
        $loans = $loanStmt->fetchAll();
    }

    json_out([
        'ok' => true,
        'summary' => $summary,
        'loans' => $loans,
        'groups' => $groups,
        'page' => $page,
        'page_size' => $pageSize,
        'total_groups' => $totalGroups,
        'has_more' => $page * $pageSize < $totalGroups,
    ]);
}

if ($method === 'POST') {
    require_csrf();
    $body = read_json_body();
    $action = (string) ($body['action'] ?? '');

    try {
        switch ($action) {
            case 'create':
                $direction = (string) ($body['direction'] ?? '');
                $contactId = positive_int($body['contact_id'] ?? 0);
                $amount = positive_int($body['amount_cents'] ?? 0);
                $borrowDate = (string) ($body['borrow_date'] ?? '');
                $dueDate = (string) ($body['due_date'] ?? '');
                $payMethod = trim((string) ($body['pay_method'] ?? ''));
                $payMethodNote = trim((string) ($body['pay_method_note'] ?? ''));
                $note = trim((string) ($body['note'] ?? ''));

                if (!in_array($direction, ['OUT', 'IN'], true)) {
                    json_out(['ok' => false, 'error' => '单据类型无效'], 422);
                }
                if ($contactId === 0) {
                    json_out(['ok' => false, 'error' => '请先选择或新增联系人'], 422);
                }
                if ($amount <= 0) {
                    json_out(['ok' => false, 'error' => '金额必须大于 0'], 422);
                }
                if (!valid_date($borrowDate) || !valid_date($dueDate) || $dueDate < $borrowDate) {
                    json_out(['ok' => false, 'error' => '借款日期或到期日无效'], 422);
                }
                if (!valid_pay_method($payMethod)) {
                    json_out(['ok' => false, 'error' => '请选择支付方式'], 422);
                }
                if (!valid_pay_method_note($payMethod, $payMethodNote)) {
                    json_out(['ok' => false, 'error' => '请选择「其他」时填写支付方式说明（不超过 50 字）'], 422);
                }
                if (mb_strlen($note) > 500) {
                    json_out(['ok' => false, 'error' => '备注不能超过 500 字'], 422);
                }

                $id = immediate_tx($pdo, static function () use ($pdo, $direction, $contactId, $amount, $borrowDate, $dueDate, $payMethod, $payMethodNote, $note): int {
                    $c = $pdo->prepare('SELECT name, phone FROM contacts WHERE id = ?');
                    $c->execute([$contactId]);
                    $contact = $c->fetch();
                    if (!$contact) {
                        throw new InvalidArgumentException('联系人不存在');
                    }
                    $loanNo = next_loan_no($pdo, $direction);
                    $stmt = $pdo->prepare(
                        'INSERT INTO loans (loan_no, direction, contact_id, amount_cents, borrow_date, due_date, pay_method, pay_method_note, note)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
                    );
                    $stmt->execute([$loanNo, $direction, $contactId, $amount, $borrowDate, $dueDate, $payMethod, $payMethodNote, $note]);
                    $id = (int) $pdo->lastInsertId();
                    audit_log($pdo, 'LOAN_CREATE', 'loan', $id,
                        $loanNo . ' ' . $contact['name'] . ' ' . number_format($amount / 100, 2) . '元 ' . pay_method_label($payMethod, $payMethodNote));
                    return $id;
                });
                json_out(['ok' => true, 'id' => $id], 201);

            case 'update':
                $id = positive_int($body['id'] ?? 0);
                $contactId = positive_int($body['contact_id'] ?? 0);
                $amount = positive_int($body['amount_cents'] ?? 0);
                $borrowDate = (string) ($body['borrow_date'] ?? '');
                $dueDate = (string) ($body['due_date'] ?? '');
                $payMethod = trim((string) ($body['pay_method'] ?? ''));
                $payMethodNote = trim((string) ($body['pay_method_note'] ?? ''));
                $note = trim((string) ($body['note'] ?? ''));

                if ($id === 0 || $contactId === 0 || $amount <= 0 || !valid_date($borrowDate)
                    || !valid_date($dueDate) || $dueDate < $borrowDate || !valid_pay_method($payMethod)
                    || !valid_pay_method_note($payMethod, $payMethodNote) || mb_strlen($note) > 500) {
                    json_out(['ok' => false, 'error' => '表单内容无效'], 422);
                }

                immediate_tx($pdo, static function () use ($pdo, $id, $contactId, $amount, $borrowDate, $dueDate, $payMethod, $payMethodNote, $note): void {
                    $loan = load_open_loan($pdo, $id);
                    if (!$loan) {
                        throw new InvalidArgumentException('单据不存在');
                    }
                    if (paid_cents($pdo, $id) > $amount) {
                        throw new RuntimeException('新金额不能小于已登记还款合计');
                    }
                    $minRepay = $pdo->prepare(
                        'SELECT MIN(repay_date) FROM repayments WHERE loan_id = ? AND deleted_at IS NULL'
                    );
                    $minRepay->execute([$id]);
                    $earliest = $minRepay->fetchColumn();
                    if ($earliest && $borrowDate > (string) $earliest) {
                        throw new InvalidArgumentException('借款日期不能晚于已有还款日期（' . $earliest . '）');
                    }
                    $c = $pdo->prepare('SELECT id FROM contacts WHERE id = ?');
                    $c->execute([$contactId]);
                    if (!$c->fetchColumn()) {
                        throw new InvalidArgumentException('联系人不存在');
                    }
                    $stmt = $pdo->prepare(
                        "UPDATE loans SET contact_id = ?, amount_cents = ?, borrow_date = ?, due_date = ?,
                                pay_method = ?, pay_method_note = ?, note = ?, updated_at = datetime('now', 'localtime') WHERE id = ?"
                    );
                    $stmt->execute([$contactId, $amount, $borrowDate, $dueDate, $payMethod, $payMethodNote, $note, $id]);
                    audit_log($pdo, 'LOAN_UPDATE', 'loan', $id,
                        $loan['loan_no'] . ' 金额' . number_format($amount / 100, 2) . '元 借款日' . $borrowDate . ' 到期日' . $dueDate . ' ' . pay_method_label($payMethod, $payMethodNote));
                });
                json_out(['ok' => true, 'id' => $id]);

            case 'add_repayment':
                $loanId = positive_int($body['loan_id'] ?? 0);
                $amount = positive_int($body['amount_cents'] ?? 0);
                $repayDate = (string) ($body['repay_date'] ?? '');
                $payMethod = trim((string) ($body['pay_method'] ?? ''));
                $payMethodNote = trim((string) ($body['pay_method_note'] ?? ''));
                $note = trim((string) ($body['note'] ?? ''));

                if ($loanId === 0 || $amount <= 0 || !valid_date($repayDate) || !valid_pay_method($payMethod)
                    || !valid_pay_method_note($payMethod, $payMethodNote) || mb_strlen($note) > 500) {
                    json_out(['ok' => false, 'error' => '还款表单内容无效'], 422);
                }

                $rid = immediate_tx($pdo, static function () use ($pdo, $loanId, $amount, $repayDate, $payMethod, $payMethodNote, $note): int {
                    $loan = load_open_loan($pdo, $loanId);
                    if (!$loan) {
                        throw new InvalidArgumentException('单据不存在');
                    }
                    if ($repayDate < $loan['borrow_date']) {
                        throw new InvalidArgumentException('还款日期不能早于借款日期');
                    }
                    $remain = (int) $loan['amount_cents'] - paid_cents($pdo, $loanId);
                    if ($amount > $remain) {
                        throw new RuntimeException('还款金额超过剩余待还金额（剩余 ' . number_format($remain / 100, 2) . ' 元）');
                    }
                    $stmt = $pdo->prepare(
                        'INSERT INTO repayments (loan_id, amount_cents, repay_date, pay_method, pay_method_note, note) VALUES (?, ?, ?, ?, ?, ?)'
                    );
                    $stmt->execute([$loanId, $amount, $repayDate, $payMethod, $payMethodNote, $note]);
                    $rid = (int) $pdo->lastInsertId();
                    $pdo->prepare("UPDATE loans SET updated_at = datetime('now', 'localtime') WHERE id = ?")->execute([$loanId]);
                    audit_log($pdo, 'REPAYMENT_CREATE', 'repayment', $rid,
                        $loan['loan_no'] . ' 登记' . number_format($amount / 100, 2) . '元 ' . $repayDate . ' ' . pay_method_label($payMethod, $payMethodNote));
                    return $rid;
                });
                json_out(['ok' => true, 'id' => $rid], 201);

            case 'update_repayment':
                $id = positive_int($body['id'] ?? 0);
                $amount = positive_int($body['amount_cents'] ?? 0);
                $repayDate = (string) ($body['repay_date'] ?? '');
                $payMethod = trim((string) ($body['pay_method'] ?? ''));
                $payMethodNote = trim((string) ($body['pay_method_note'] ?? ''));
                $note = trim((string) ($body['note'] ?? ''));

                if ($id === 0 || $amount <= 0 || !valid_date($repayDate) || !valid_pay_method($payMethod)
                    || !valid_pay_method_note($payMethod, $payMethodNote) || mb_strlen($note) > 500) {
                    json_out(['ok' => false, 'error' => '还款表单内容无效'], 422);
                }

                immediate_tx($pdo, static function () use ($pdo, $id, $amount, $repayDate, $payMethod, $payMethodNote, $note): void {
                    $rst = $pdo->prepare('SELECT * FROM repayments WHERE id = ? AND deleted_at IS NULL');
                    $rst->execute([$id]);
                    $rep = $rst->fetch();
                    if (!$rep) {
                        throw new InvalidArgumentException('还款明细不存在');
                    }
                    $loan = load_open_loan($pdo, (int) $rep['loan_id']);
                    if (!$loan) {
                        throw new InvalidArgumentException('单据不存在');
                    }
                    if ($repayDate < $loan['borrow_date']) {
                        throw new InvalidArgumentException('还款日期不能早于借款日期');
                    }
                    $remain = (int) $loan['amount_cents'] - paid_cents($pdo, (int) $rep['loan_id'], $id);
                    if ($amount > $remain) {
                        throw new RuntimeException('还款金额超过可登记上限（剩余 ' . number_format($remain / 100, 2) . ' 元）');
                    }
                    $stmt = $pdo->prepare(
                        'UPDATE repayments SET amount_cents = ?, repay_date = ?, pay_method = ?, pay_method_note = ?, note = ? WHERE id = ?'
                    );
                    $stmt->execute([$amount, $repayDate, $payMethod, $payMethodNote, $note, $id]);
                    audit_log($pdo, 'REPAYMENT_UPDATE', 'repayment', $id,
                        $loan['loan_no'] . ' 改为' . number_format($amount / 100, 2) . '元 ' . $repayDate . ' ' . pay_method_label($payMethod, $payMethodNote));
                });
                json_out(['ok' => true, 'id' => $id]);

            case 'delete_repayment':
                $id = positive_int($body['id'] ?? 0);
                if ($id === 0) {
                    json_out(['ok' => false, 'error' => '参数无效'], 422);
                }
                immediate_tx($pdo, static function () use ($pdo, $id): void {
                    $rst = $pdo->prepare('SELECT r.*, l.loan_no FROM repayments r JOIN loans l ON l.id = r.loan_id WHERE r.id = ? AND r.deleted_at IS NULL');
                    $rst->execute([$id]);
                    $rep = $rst->fetch();
                    if (!$rep) {
                        throw new InvalidArgumentException('还款明细不存在');
                    }
                    $pdo->prepare("UPDATE repayments SET deleted_at = datetime('now','localtime') WHERE id = ?")->execute([$id]);
                    $pdo->prepare("UPDATE loans SET updated_at = datetime('now','localtime') WHERE id = ?")->execute([(int) $rep['loan_id']]);
                    audit_log($pdo, 'REPAYMENT_DELETE', 'repayment', $id,
                        $rep['loan_no'] . ' 移入回收站 ' . number_format((int) $rep['amount_cents'] / 100, 2) . '元 ' . $rep['repay_date']);
                });
                json_out(['ok' => true]);

            case 'delete_loan':
                $id = positive_int($body['id'] ?? 0);
                if ($id === 0) {
                    json_out(['ok' => false, 'error' => '参数无效'], 422);
                }
                immediate_tx($pdo, static function () use ($pdo, $id): void {
                    $stmt = $pdo->prepare('SELECT loan_no FROM loans WHERE id = ? AND deleted_at IS NULL');
                    $stmt->execute([$id]);
                    $loanNo = $stmt->fetchColumn();
                    if (!$loanNo) {
                        throw new InvalidArgumentException('单据不存在');
                    }
                    $pdo->prepare(
                        "UPDATE loans SET deleted_at = datetime('now','localtime'),
                                updated_at = datetime('now','localtime')
                         WHERE id = ? AND deleted_at IS NULL"
                    )->execute([$id]);
                    audit_log($pdo, 'LOAN_DELETE', 'loan', $id, $loanNo . ' 移入回收站');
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
