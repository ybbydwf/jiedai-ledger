<?php
declare(strict_types=1);

require_once dirname(__DIR__) . '/lib/db.php';
require_once dirname(__DIR__) . '/lib/auth.php';

require_auth_api();
if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'GET') {
    json_out(['ok' => false, 'error' => '仅支持 GET 请求'], 405);
}

$pdo = db();

function empty_bucket(): array
{
    return [
        'out_count' => 0, 'out_cents' => 0,
        'in_count' => 0, 'in_cents' => 0,
        'in_repay_count' => 0, 'in_repay_cents' => 0,
        'out_repay_count' => 0, 'out_repay_cents' => 0,
        'inflow_cents' => 0, 'outflow_cents' => 0, 'net_cents' => 0,
    ];
}

$buckets = [];
$add = static function (string $key, string $method, string $note, string $field, int $cnt, int $cents) use (&$buckets): void {
    if (!isset($buckets[$key])) {
        $buckets[$key] = empty_bucket() + ['label' => pay_method_label($method, $note), 'method' => $method, 'note' => $note];
    }
    $buckets[$key][$field . '_count'] += $cnt;
    $buckets[$key][$field . '_cents'] += $cents;
};

// 借出单据=资金流出；借入单据=资金流入
$loanRows = $pdo->query(
    "SELECT pay_method, pay_method_note, direction, COUNT(*) AS cnt, COALESCE(SUM(amount_cents), 0) AS cents
     FROM loans WHERE deleted_at IS NULL
     GROUP BY pay_method, pay_method_note, direction"
)->fetchAll();
foreach ($loanRows as $r) {
    $method = (string) $r['pay_method'];
    $note = (string) $r['pay_method_note'];
    $field = $r['direction'] === 'OUT' ? 'out' : 'in';
    $add($method . "\0" . $note, $method, $note, $field, (int) $r['cnt'], (int) $r['cents']);
}

// 借出单据的回款=资金流入；借入单据的还款=资金流出
$repayRows = $pdo->query(
    "SELECT r.pay_method, r.pay_method_note, l.direction, COUNT(*) AS cnt, COALESCE(SUM(r.amount_cents), 0) AS cents
     FROM repayments r JOIN loans l ON l.id = r.loan_id
     WHERE r.deleted_at IS NULL AND l.deleted_at IS NULL
     GROUP BY r.pay_method, r.pay_method_note, l.direction"
)->fetchAll();
foreach ($repayRows as $r) {
    $method = (string) $r['pay_method'];
    $note = (string) $r['pay_method_note'];
    $field = $r['direction'] === 'OUT' ? 'in_repay' : 'out_repay';
    $add($method . "\0" . $note, $method, $note, $field, (int) $r['cnt'], (int) $r['cents']);
}

$finalize = static function (array $b): array {
    $b['inflow_cents'] = (int) $b['in_cents'] + (int) $b['in_repay_cents'];
    $b['outflow_cents'] = (int) $b['out_cents'] + (int) $b['out_repay_cents'];
    $b['net_cents'] = $b['inflow_cents'] - $b['outflow_cents'];
    return $b;
};

$methodOrder = array_flip(PAY_METHODS);
$byMethod = [];
$byLabel = [];
foreach ($buckets as $b) {
    $m = $b['method'];
    $order = $methodOrder[$m] ?? 999;
    if (!isset($byMethod[$m])) {
        $byMethod[$m] = empty_bucket() + ['label' => $m, 'method' => $m, '_order' => $order];
    }
    foreach (['out', 'in', 'in_repay', 'out_repay'] as $f) {
        $byMethod[$m][$f . '_count'] += $b[$f . '_count'];
        $byMethod[$m][$f . '_cents'] += $b[$f . '_cents'];
    }
    $byLabel[] = $finalize($b) + ['_order' => $order];
}

$cmp = static fn(array $a, array $b): int =>
    ($a['_order'] <=> $b['_order']) ?: strcmp($a['label'], $b['label']);
usort($byMethod, $cmp);
usort($byLabel, $cmp);
$strip = static function (array $rows): array {
    return array_map(static function (array $r): array {
        unset($r['_order']);
        return $r;
    }, $rows);
};

$total = empty_bucket();
foreach ($byMethod as $m) {
    foreach (['out', 'in', 'in_repay', 'out_repay'] as $f) {
        $total[$f . '_count'] += $m[$f . '_count'];
        $total[$f . '_cents'] += $m[$f . '_cents'];
    }
}
$total = $finalize($total);

json_out([
    'ok' => true,
    'by_method' => $strip($byMethod),
    'by_label' => $strip($byLabel),
    'total' => $total,
    'pay_methods' => PAY_METHODS,
]);
