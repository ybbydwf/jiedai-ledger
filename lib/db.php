<?php
declare(strict_types=1);

if (realpath($_SERVER['SCRIPT_FILENAME'] ?? '') === __FILE__) {
    http_response_code(403);
    exit;
}

/**
 * 数据库层：PDO 连接、自动建库、通用工具。
 */

const APP_VERSION = '1.0.0';

function db(): PDO
{
    static $pdo = null;
    if ($pdo instanceof PDO) {
        return $pdo;
    }

    $dir = dirname(__DIR__) . '/data';
    if (!is_dir($dir) && !mkdir($dir, 0755, true) && !is_dir($dir)) {
        throw new RuntimeException('无法创建数据目录');
    }

    $pdo = new PDO('sqlite:' . $dir . '/jiedai.db', null, null, [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::ATTR_EMULATE_PREPARES => false,
    ]);
    $pdo->exec('PRAGMA journal_mode=WAL');
    $pdo->exec('PRAGMA foreign_keys=ON');
    $pdo->exec('PRAGMA busy_timeout=5000');

    init_schema($pdo);
    return $pdo;
}

function init_schema(PDO $pdo): void
{
    $pdo->exec(<<<'SQL'
CREATE TABLE IF NOT EXISTS contacts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    phone TEXT NOT NULL,
    phone_norm TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

CREATE INDEX IF NOT EXISTS idx_contacts_name ON contacts(name);

CREATE TABLE IF NOT EXISTS loans (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    loan_no TEXT NOT NULL UNIQUE,
    direction TEXT NOT NULL CHECK (direction IN ('OUT', 'IN')),
    contact_id INTEGER NOT NULL REFERENCES contacts(id),
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    borrow_date TEXT NOT NULL,
    due_date TEXT NOT NULL CHECK (due_date >= borrow_date),
    note TEXT NOT NULL DEFAULT '',
    pay_method TEXT NOT NULL DEFAULT '',
    pay_method_note TEXT NOT NULL DEFAULT '',
    deleted_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

CREATE INDEX IF NOT EXISTS idx_loans_dir_contact ON loans(direction, contact_id);
CREATE INDEX IF NOT EXISTS idx_loans_due ON loans(due_date);
CREATE INDEX IF NOT EXISTS idx_loans_deleted ON loans(deleted_at);

CREATE TABLE IF NOT EXISTS repayments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    loan_id INTEGER NOT NULL REFERENCES loans(id) ON DELETE CASCADE,
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    repay_date TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    pay_method TEXT NOT NULL DEFAULT '',
    pay_method_note TEXT NOT NULL DEFAULT '',
    deleted_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

CREATE INDEX IF NOT EXISTS idx_repayments_loan ON repayments(loan_id, repay_date);

CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    action TEXT NOT NULL,
    entity_type TEXT NOT NULL DEFAULT '',
    entity_id INTEGER NOT NULL DEFAULT 0,
    detail TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at DESC, id DESC);
SQL);

    // 兼容已有库：先补齐列，再重建依赖新列的视图
    foreach (['loans', 'repayments'] as $table) {
        $cols = $pdo->query("PRAGMA table_info($table)")->fetchAll(PDO::FETCH_COLUMN, 1);
        if (!in_array('pay_method', $cols, true)) {
            $pdo->exec("ALTER TABLE $table ADD COLUMN pay_method TEXT NOT NULL DEFAULT ''");
        }
        if (!in_array('pay_method_note', $cols, true)) {
            $pdo->exec("ALTER TABLE $table ADD COLUMN pay_method_note TEXT NOT NULL DEFAULT ''");
        }
    }
    $repCols = $pdo->query('PRAGMA table_info(repayments)')->fetchAll(PDO::FETCH_COLUMN, 1);
    if (!in_array('deleted_at', $repCols, true)) {
        $pdo->exec('ALTER TABLE repayments ADD COLUMN deleted_at TEXT');
    }

    $pdo->exec(<<<'SQL'
CREATE INDEX IF NOT EXISTS idx_repayments_deleted ON repayments(deleted_at);

DROP VIEW IF EXISTS loan_summary;
CREATE VIEW loan_summary AS
SELECT l.*,
       COALESCE(SUM(r.amount_cents), 0) AS paid_cents,
       MAX(l.amount_cents - COALESCE(SUM(r.amount_cents), 0), 0) AS balance_cents,
       CASE WHEN COALESCE(SUM(r.amount_cents), 0) >= l.amount_cents
            THEN 'SETTLED' ELSE 'OPEN' END AS calc_status,
       CASE WHEN COALESCE(SUM(r.amount_cents), 0) >= l.amount_cents THEN 'SETTLED'
            WHEN l.due_date < date('now', 'localtime') THEN 'OVERDUE'
            WHEN l.due_date = date('now', 'localtime') THEN 'TODAY'
            ELSE 'PENDING' END AS due_status,
       CAST(julianday(l.due_date) - julianday(date('now', 'localtime')) AS INTEGER) AS due_days,
       MAX(l.borrow_date, COALESCE(MAX(r.repay_date), '')) AS last_activity_date
FROM loans l
LEFT JOIN repayments r ON r.loan_id = l.id AND r.deleted_at IS NULL
WHERE l.deleted_at IS NULL
GROUP BY l.id;
SQL);
}

function audit_log(PDO $pdo, string $action, string $entityType = '', int $entityId = 0, string $detail = ''): void
{
    $stmt = $pdo->prepare(
        'INSERT INTO audit_logs (action, entity_type, entity_id, detail) VALUES (?, ?, ?, ?)'
    );
    $stmt->execute([$action, $entityType, $entityId, $detail]);
}

const PAY_METHODS = ['微信', '支付宝', '现金', '银行卡', '其他'];

function valid_pay_method(string $method): bool
{
    return in_array($method, PAY_METHODS, true);
}

/** 校验「其他」支付方式的自定义说明；非「其他」时忽略说明。 */
function valid_pay_method_note(string $method, string $note): bool
{
    if ($method !== '其他') {
        return true;
    }
    return mb_strlen(trim($note)) > 0 && mb_strlen(trim($note)) <= 50;
}

function pay_method_label(string $method, string $note = ''): string
{
    $note = trim($note);
    return ($method === '其他' && $note !== '') ? '其他（' . $note . '）' : $method;
}

function normalize_phone(string $phone): string
{
    $p = preg_replace('/[\s\-()（）]/', '', $phone) ?? '';
    if (str_starts_with($p, '+86')) {
        $p = substr($p, 3);
    } elseif (str_starts_with($p, '0086')) {
        $p = substr($p, 4);
    } elseif (str_starts_with($p, '00')) {
        $p = '+' . substr($p, 2);
    } elseif (str_starts_with($p, '86') && strlen($p) === 13) {
        $p = substr($p, 2);
    }
    return $p;
}

/** 支持中国大陆手机号、座机/长途、短号与国际 E.164 号码（规范化后唯一）。 */
function valid_phone(string $phone): bool
{
    $p = normalize_phone($phone);
    if ($p === '' || strlen($p) > 20) {
        return false;
    }
    if (str_starts_with($p, '+')) {
        return (bool) preg_match('/^\+[1-9]\d{6,14}$/', $p);
    }
    return (bool) preg_match('/^(?:\d{3,6}|1[3-9]\d{9}|0\d{9,11}|\d{7,15})$/', $p);
}

function valid_date(string $date): bool
{
    if (!preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $date, $m)) {
        return false;
    }
    return checkdate((int) $m[2], (int) $m[3], (int) $m[1]);
}

function json_out(array $data, int $status = 200): void
{
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

function read_json_body(): array
{
    $raw = file_get_contents('php://input');
    $data = json_decode($raw ?: '{}', true);
    return is_array($data) ? $data : [];
}

function csrf_token(): string
{
    if (session_status() === PHP_SESSION_NONE) {
        session_start();
    }
    if (empty($_SESSION['csrf_token'])) {
        $_SESSION['csrf_token'] = bin2hex(random_bytes(24));
    }
    return $_SESSION['csrf_token'];
}

function require_csrf(): void
{
    $token = $_SERVER['HTTP_X_CSRF_TOKEN'] ?? '';
    $expected = csrf_token();
    if (!is_string($token) || !hash_equals($expected, $token)) {
        json_out(['ok' => false, 'error' => '请求校验失败，请刷新页面重试'], 403);
    }
}

function next_loan_no(PDO $pdo, string $direction): string
{
    $prefix = ($direction === 'OUT' ? 'OUT' : 'IN') . '-' . date('Ymd') . '-';
    $stmt = $pdo->prepare("SELECT loan_no FROM loans WHERE loan_no LIKE ? ORDER BY loan_no DESC LIMIT 1");
    $stmt->execute([$prefix . '%']);
    $last = $stmt->fetchColumn();
    $seq = $last ? (int) substr((string) $last, strlen($prefix)) + 1 : 1;
    return $prefix . str_pad((string) $seq, 4, '0', STR_PAD_LEFT);
}
