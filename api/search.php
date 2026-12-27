<?php
declare(strict_types=1);

require_once dirname(__DIR__) . '/lib/db.php';
require_once dirname(__DIR__) . '/lib/auth.php';

require_auth_api();
if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'GET') {
    json_out(['ok' => false, 'error' => '仅支持 GET 请求'], 405);
}

$pdo = db();

$q = trim((string) ($_GET['q'] ?? ''));
$contactIdRaw = (string) ($_GET['contact_id'] ?? '');
$contactId = ctype_digit($contactIdRaw) ? (int) $contactIdRaw : 0;
$direction = (string) ($_GET['direction'] ?? '');
$status = (string) ($_GET['status'] ?? '');
$dateField = (string) ($_GET['date_field'] ?? 'borrow');
$dateFrom = trim((string) ($_GET['date_from'] ?? ''));
$dateTo = trim((string) ($_GET['date_to'] ?? ''));
$page = ctype_digit((string) ($_GET['page'] ?? '')) ? max(1, (int) $_GET['page']) : 1;
$pageSize = ctype_digit((string) ($_GET['page_size'] ?? '')) ? (int) $_GET['page_size'] : 30;
if ($pageSize < 1) $pageSize = 30;
if ($pageSize > 200) $pageSize = 200;

if (!in_array($direction, ['', 'OUT', 'IN'], true)) {
    json_out(['ok' => false, 'error' => '借贷方向无效'], 422);
}
if (!in_array($status, ['', 'OPEN', 'SETTLED', 'OVERDUE'], true)) {
    json_out(['ok' => false, 'error' => '单据状态无效'], 422);
}
if (!in_array($dateField, ['borrow', 'repay'], true)) {
    json_out(['ok' => false, 'error' => '日期字段无效'], 422);
}
$dateRe = '/^\d{4}-\d{2}-\d{2}$/';
foreach (['date_from' => $dateFrom, 'date_to' => $dateTo] as $k => $v) {
    if ($v !== '' && !preg_match($dateRe, $v)) {
        json_out(['ok' => false, 'error' => ($k === 'date_from' ? '开始' : '结束') . '日期格式无效'], 422);
    }
}
if ($dateFrom !== '' && $dateTo !== '' && $dateFrom > $dateTo) {
    json_out(['ok' => false, 'error' => '开始日期不能晚于结束日期'], 422);
}

$where = [];
$params = [];
$repayWhere = [];
$repayParams = [];

if ($contactId > 0) {
    $where[] = 's.contact_id = :cid';
    $params[':cid'] = $contactId;
} elseif ($q !== '') {
    $esc = static fn(string $s): string => str_replace(['\\', '%', '_'], ['\\\\', '\\%', '\\_'], $s);
    $like = '%' . $esc($q) . '%';
    $num = normalize_phone($q);
    $where[] = "(c.name LIKE :q ESCAPE '\\' OR c.phone LIKE :qphone ESCAPE '\\'
                 OR c.phone_norm LIKE :qnorm ESCAPE '\\' OR s.loan_no LIKE :qno ESCAPE '\\')";
    $params[':q'] = $like;
    $params[':qphone'] = $like;
    $params[':qnorm'] = '%' . $esc($num) . '%';
    $params[':qno'] = $like;
}
if ($direction !== '') {
    $where[] = 's.direction = :dir';
    $params[':dir'] = $direction;
}
if ($status === 'OPEN') {
    $where[] = 's.balance_cents > 0';
} elseif ($status === 'SETTLED') {
    $where[] = 's.balance_cents <= 0';
} elseif ($status === 'OVERDUE') {
    $where[] = 's.balance_cents > 0 AND s.due_date < :today';
    $params[':today'] = date('Y-m-d');
}

if ($dateField === 'borrow') {
    if ($dateFrom !== '') { $where[] = 's.borrow_date >= :from'; $params[':from'] = $dateFrom; }
    if ($dateTo !== '') { $where[] = 's.borrow_date <= :to'; $params[':to'] = $dateTo; }
} else {
    if ($dateFrom !== '') { $where[] = 'EXISTS (SELECT 1 FROM repayments rr WHERE rr.loan_id = s.id AND rr.deleted_at IS NULL AND rr.repay_date >= :from)'; $params[':from'] = $dateFrom; }
    if ($dateTo !== '') { $where[] = 'EXISTS (SELECT 1 FROM repayments rr WHERE rr.loan_id = s.id AND rr.deleted_at IS NULL AND rr.repay_date <= :to)'; $params[':to'] = $dateTo; }
}

// 还款流水与单据使用同一检索条件，日期字段按还款日期直接过滤
$repayWhere = $where;
$repayParams = $params;
if ($dateField === 'repay') {
    $repayWhere = array_values(array_filter($repayWhere, static fn(string $c): bool => !str_starts_with($c, 'EXISTS (')));
    if ($dateFrom !== '') { $repayWhere[] = 'r.repay_date >= :from'; }
    if ($dateTo !== '') { $repayWhere[] = 'r.repay_date <= :to'; }
}

$whereSql = $where ? 'WHERE ' . implode(' AND ', $where) : '';
$repayWhereSql = $repayWhere ? 'WHERE ' . implode(' AND ', $repayWhere) : '';

// ---------- CSV 导出（全量匹配结果，不受分页限制） ----------
if (($_GET['format'] ?? '') === 'csv') {
    $scope = (string) ($_GET['scope'] ?? 'all');
    if (!in_array($scope, ['loans', 'repayments', 'all'], true)) {
        json_out(['ok' => false, 'error' => '导出范围无效'], 422);
    }

    $money = static fn(int $cents): string => number_format($cents / 100, 2, '.', '');
    $safeCell = static function ($v): string {
        $s = (string) ($v ?? '');
        if (is_numeric($s) || preg_match('/^\+\d{6,15}$/', $s)) {
            return $s;
        }
        return preg_match('/^[=+\-@\t\r]/', $s) ? "'" . $s : $s;
    };
    $stamp = date('Ymd-His');
    header('Content-Type: text/csv; charset=UTF-8');
    header('Content-Disposition: attachment; filename="jiedai-' . $stamp . '.csv"; filename*=UTF-8\'\'' . rawurlencode('借贷明细_' . $stamp . '.csv'));
    header('Cache-Control: no-store');
    $fp = fopen('php://output', 'w');
    fwrite($fp, "\xEF\xBB\xBF");
    $write = static function (array $row) use ($fp, $safeCell): void {
        fputcsv($fp, array_map($safeCell, $row));
    };

    $loanRows = [];
    $repayRowsCsv = [];
    if ($scope !== 'repayments') {
        $stmt = $pdo->prepare(
            "SELECT s.*, c.name AS contact_name, c.phone AS contact_phone
             FROM loan_summary s JOIN contacts c ON c.id = s.contact_id
             $whereSql ORDER BY s.last_activity_date DESC, s.id DESC"
        );
        $stmt->execute($params);
        $loanRows = $stmt->fetchAll();
    }
    if ($scope !== 'loans') {
        $stmt = $pdo->prepare(
            "SELECT r.id, r.loan_id, r.amount_cents, r.repay_date, r.pay_method, r.pay_method_note, r.note,
                    s.loan_no, s.direction, c.name AS contact_name, c.phone AS contact_phone
             FROM repayments r
             JOIN loan_summary s ON s.id = r.loan_id
             JOIN contacts c ON c.id = s.contact_id
             WHERE r.deleted_at IS NULL" . ($repayWhere ? ' AND ' . implode(' AND ', $repayWhere) : '') . "
             ORDER BY r.repay_date DESC, r.id DESC"
        );
        $stmt->execute($repayParams);
        $repayRowsCsv = $stmt->fetchAll();
    }

    $sumAmount = $sumPaid = $sumBalance = $sumRepay = 0;
    foreach ($loanRows as $l) {
        $sumAmount += (int) $l['amount_cents'];
        $sumPaid += (int) $l['paid_cents'];
        $sumBalance += (int) $l['balance_cents'];
    }
    foreach ($repayRowsCsv as $r) {
        $sumRepay += (int) $r['amount_cents'];
    }

    if ($scope === 'loans') {
        $write(['单据编号', '方向', '对方姓名', '联系电话', '总额(元)', '已收/已还(元)', '剩余(元)', '状态',
                '借出/借入支付方式', '借款日期', '到期日', '最近往来日期', '备注']);
        foreach ($loanRows as $l) {
            $isOut = $l['direction'] === 'OUT';
            $statusText = $l['calc_status'] === 'SETTLED' ? '已结清'
                : ($l['due_status'] === 'OVERDUE' ? '已逾期'
                    : ($l['due_status'] === 'TODAY' ? '今日到期' : '未到期'));
            $write([
                $l['loan_no'], $isOut ? '借出(应收)' : '借入(应付)', $l['contact_name'], $l['contact_phone'],
                $money((int) $l['amount_cents']), $money((int) $l['paid_cents']), $money((int) $l['balance_cents']),
                $statusText, pay_method_label((string) $l['pay_method'], (string) $l['pay_method_note']),
                $l['borrow_date'], $l['due_date'], $l['last_activity_date'], $l['note'],
            ]);
        }
        $write(['合计', '', '', '', $money($sumAmount), $money($sumPaid), $money($sumBalance), '', '', '', '', '', '']);
    } elseif ($scope === 'repayments') {
        $write(['日期', '单据编号', '方向', '对方姓名', '联系电话', '金额(元)', '回款/还款支付方式', '备注']);
        foreach ($repayRowsCsv as $r) {
            $write([
                $r['repay_date'], $r['loan_no'], $r['direction'] === 'OUT' ? '借出回款' : '借入还款',
                $r['contact_name'], $r['contact_phone'], $money((int) $r['amount_cents']),
                pay_method_label((string) $r['pay_method'], (string) $r['pay_method_note']), $r['note'],
            ]);
        }
        $write(['合计', '', '', '', '', $money($sumRepay), '', '']);
    } else {
        $write(['记录类型', '日期', '单据编号', '方向', '对方姓名', '联系电话',
                '借出/借入金额(元)', '回款/还款金额(元)', '支付方式', '备注']);
        $flow = [];
        foreach ($loanRows as $l) {
            $flow[] = [
                'date' => (string) $l['borrow_date'],
                'sort' => (int) $l['id'],
                'row' => [
                    $l['direction'] === 'OUT' ? '借出单据' : '借入单据', $l['borrow_date'], $l['loan_no'],
                    $l['direction'] === 'OUT' ? '借出(应收)' : '借入(应付)', $l['contact_name'], $l['contact_phone'],
                    $money((int) $l['amount_cents']), '',
                    pay_method_label((string) $l['pay_method'], (string) $l['pay_method_note']), $l['note'],
                ],
            ];
        }
        foreach ($repayRowsCsv as $r) {
            $flow[] = [
                'date' => (string) $r['repay_date'],
                'sort' => 1000000 + (int) $r['id'],
                'row' => [
                    $r['direction'] === 'OUT' ? '借出回款' : '借入还款', $r['repay_date'], $r['loan_no'],
                    $r['direction'] === 'OUT' ? '借出(应收)' : '借入(应付)', $r['contact_name'], $r['contact_phone'],
                    '', $money((int) $r['amount_cents']),
                    pay_method_label((string) $r['pay_method'], (string) $r['pay_method_note']), $r['note'],
                ],
            ];
        }
        usort($flow, static fn(array $a, array $b): int =>
            strcmp($b['date'], $a['date']) ?: ($b['sort'] <=> $a['sort']));
        foreach ($flow as $item) {
            $write($item['row']);
        }
        $write(['合计', '', '', '', '', '', $money($sumAmount), $money($sumRepay), '', '']);
    }

    audit_log($pdo, 'SEARCH_EXPORT', 'search', 0,
        '范围=' . $scope . ' 方向=' . ($direction ?: '全部')
        . ' 条件=' . ($q !== '' ? $q : ($contactId > 0 ? '联系人#' . $contactId : '全部')));
    fclose($fp);
    exit;
}

// 汇总基于全量匹配结果，不受分页影响
$sumStmt = $pdo->prepare(
    "SELECT COUNT(*) AS loan_count,
            COALESCE(SUM(s.amount_cents), 0) AS amount_cents,
            COALESCE(SUM(s.paid_cents), 0) AS paid_cents,
            COALESCE(SUM(s.balance_cents), 0) AS balance_cents
     FROM loan_summary s JOIN contacts c ON c.id = s.contact_id
     $whereSql"
);
$sumStmt->execute($params);
$sumRow = $sumStmt->fetch();

$flowSumStmt = $pdo->prepare(
    "SELECT COUNT(*) AS cnt, COALESCE(SUM(r.amount_cents), 0) AS cents
     FROM repayments r
     JOIN loan_summary s ON s.id = r.loan_id
     JOIN contacts c ON c.id = s.contact_id
     WHERE r.deleted_at IS NULL" . ($repayWhere ? ' AND ' . implode(' AND ', $repayWhere) : '')
);
$flowSumStmt->execute($repayParams);
$flowSum = $flowSumStmt->fetch();

$loanStmt = $pdo->prepare(
    "SELECT s.*, c.name AS contact_name, c.phone AS contact_phone
     FROM loan_summary s JOIN contacts c ON c.id = s.contact_id
     $whereSql
     ORDER BY s.last_activity_date DESC, s.id DESC
     LIMIT :lim OFFSET :off"
);
foreach ($params as $k => $v) $loanStmt->bindValue($k, $v);
$loanStmt->bindValue(':lim', $pageSize, PDO::PARAM_INT);
$loanStmt->bindValue(':off', ($page - 1) * $pageSize, PDO::PARAM_INT);
$loanStmt->execute();
$loans = $loanStmt->fetchAll();

$repStmt = $pdo->prepare('SELECT * FROM repayments WHERE loan_id = ? AND deleted_at IS NULL ORDER BY repay_date DESC, id DESC');

$totalLoans = (int) $sumRow['loan_count'];
$totalRepayments = (int) $flowSum['cnt'];
$loanPageCount = (int) ceil($totalLoans / $pageSize);
$repayPageCount = (int) ceil($totalRepayments / $pageSize);

$flowStmt = $pdo->prepare(
    "SELECT r.id, r.loan_id, r.amount_cents, r.repay_date, r.pay_method, r.note,
            s.loan_no, s.direction, c.name AS contact_name, c.phone AS contact_phone
     FROM repayments r
     JOIN loan_summary s ON s.id = r.loan_id
     JOIN contacts c ON c.id = s.contact_id
     WHERE r.deleted_at IS NULL" . ($repayWhere ? ' AND ' . implode(' AND ', $repayWhere) : '') . "
     ORDER BY r.repay_date DESC, r.id DESC
     LIMIT :lim OFFSET :off"
);
foreach ($repayParams as $k => $v) $flowStmt->bindValue($k, $v);
$flowStmt->bindValue(':lim', $pageSize, PDO::PARAM_INT);
$flowStmt->bindValue(':off', ($page - 1) * $pageSize, PDO::PARAM_INT);
$flowStmt->execute();
$flow = $flowStmt->fetchAll();

foreach ($loans as &$l) {
    $repStmt->execute([$l['id']]);
    $l['repayments'] = $repStmt->fetchAll();
}
unset($l);

json_out([
    'ok' => true,
    'summary' => [
        'loan_count' => $totalLoans,
        'amount_cents' => (int) $sumRow['amount_cents'],
        'paid_cents' => (int) $sumRow['paid_cents'],
        'balance_cents' => (int) $sumRow['balance_cents'],
        'repayment_count' => $totalRepayments,
        'repayment_cents' => (int) $flowSum['cents'],
    ],
    'loans' => $loans,
    'repayments' => $flow,
    'page' => $page,
    'page_size' => $pageSize,
    'total_loans' => $totalLoans,
    'total_repayments' => $totalRepayments,
    'total_pages' => max($loanPageCount, $repayPageCount),
    'has_more' => $page < max($loanPageCount, $repayPageCount),
]);
