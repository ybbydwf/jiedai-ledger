<?php
declare(strict_types=1);

require_once dirname(__DIR__) . '/lib/db.php';
require_once dirname(__DIR__) . '/lib/auth.php';

require_auth_api();
$pdo = db();
$backupDir = dirname(__DIR__) . '/data/backups';
if (!is_dir($backupDir) && !mkdir($backupDir, 0755, true) && !is_dir($backupDir)) {
    json_out(['ok' => false, 'error' => '无法创建备份目录'], 500);
}

const BACKUP_NAME_RE = '/^backup-\d{8}-\d{6}(?:-\d+)?\.db$/';

function backup_files(string $dir): array
{
    $files = glob($dir . '/backup-*.db') ?: [];
    $out = [];
    foreach ($files as $path) {
        $name = basename($path);
        if (!preg_match(BACKUP_NAME_RE, $name)) continue;
        $out[] = [
            'name' => $name,
            'size' => filesize($path) ?: 0,
            'created_at' => date('Y-m-d H:i:s', filemtime($path) ?: time()),
        ];
    }
    usort($out, static fn(array $a, array $b): int => strcmp($b['name'], $a['name']));
    return $out;
}

function create_snapshot(PDO $pdo, string $dir): string
{
    $name = 'backup-' . date('Ymd-His') . (file_exists($dir . '/backup-' . date('Ymd-His') . '.db') ? '-' . random_int(1, 999) : '') . '.db';
    $path = $dir . '/' . $name;
    $sqlPath = str_replace("'", "''", $path);
    $pdo->exec("VACUUM INTO '" . $sqlPath . "'");
    return $name;
}

function table_columns(PDO $pdo, string $table): array
{
    $stmt = $pdo->query("PRAGMA table_info($table)");
    return $stmt->fetchAll(PDO::FETCH_COLUMN, 1);
}

function restore_from_file(PDO $pdo, string $path): void
{
    $check = new PDO('sqlite:' . $path, null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
    $integrity = $check->query('PRAGMA integrity_check')->fetchColumn();
    if ($integrity !== 'ok') {
        throw new RuntimeException('备份文件完整性校验失败');
    }
    $required = ['contacts', 'loans', 'repayments'];
    $srcColsMap = [];
    foreach ($required as $t) {
        $exists = $check->query("SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='$t'")->fetchColumn();
        if ((int) $exists === 0) {
            throw new RuntimeException('备份文件缺少必要数据表：' . $t);
        }
        $srcColsMap[$t] = table_columns($check, $t);
    }
    $check = null;

    $escaped = str_replace("'", "''", $path);
    $pdo->exec("ATTACH DATABASE '" . $escaped . "' AS src");
    try {
        $pdo->exec('BEGIN IMMEDIATE');
        $orders = ['repayments', 'loans', 'contacts'];
        foreach ($orders as $t) {
            $pdo->exec("DELETE FROM $t");
        }
        $insertOrder = ['contacts', 'loans', 'repayments'];
        foreach ($insertOrder as $t) {
            $dstCols = table_columns($pdo, $t);
            $srcCols = $srcColsMap[$t];
            $common = array_values(array_intersect($dstCols, $srcCols));
            $cols = [];
            $selects = [];
            foreach ($dstCols as $col) {
                if (in_array($col, $common, true)) {
                    $cols[] = $col;
                    $selects[] = $col;
                } elseif ($col === 'pay_method') {
                    $cols[] = $col;
                    $selects[] = "''";
                } elseif ($col === 'deleted_at') {
                    $cols[] = $col;
                    $selects[] = 'NULL';
                }
            }
            $pdo->exec(
                'INSERT INTO ' . $t . ' (' . implode(', ', $cols) . ') SELECT ' . implode(', ', $selects) . ' FROM src.' . $t
            );
        }
        $pdo->exec('COMMIT');
    } catch (Throwable $e) {
        try { $pdo->exec('ROLLBACK'); } catch (Throwable) {}
        throw $e;
    } finally {
        $pdo->exec('DETACH DATABASE src');
    }
}

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

if ($method === 'GET') {
    $action = (string) ($_GET['action'] ?? 'list');
    if ($action === 'list') {
        json_out(['ok' => true, 'items' => backup_files($backupDir)]);
    }
    if ($action === 'download') {
        $name = (string) ($_GET['name'] ?? '');
        if (!preg_match(BACKUP_NAME_RE, $name) || !is_file($backupDir . '/' . $name)) {
            json_out(['ok' => false, 'error' => '备份文件不存在'], 404);
        }
        audit_log($pdo, 'BACKUP_DOWNLOAD', 'backup', 0, $name);
        header('Content-Type: application/octet-stream');
        header('Content-Disposition: attachment; filename="' . $name . '"');
        header('Content-Length: ' . (string) filesize($backupDir . '/' . $name));
        header('Cache-Control: no-store');
        readfile($backupDir . '/' . $name);
        exit;
    }
    json_out(['ok' => false, 'error' => '未知操作'], 400);
}

if ($method === 'POST') {
    require_csrf();
    $body = read_json_body();
    $action = (string) ($_POST['action'] ?? $body['action'] ?? '');

    try {
        switch ($action) {
            case 'create':
                $name = create_snapshot($pdo, $backupDir);
                audit_log($pdo, 'BACKUP_CREATE', 'backup', 0, '生成快照 ' . $name);
                json_out(['ok' => true, 'name' => $name, 'items' => backup_files($backupDir)], 201);

            case 'restore':
                $name = (string) ($body['name'] ?? '');
                if (!preg_match(BACKUP_NAME_RE, $name) || !is_file($backupDir . '/' . $name)) {
                    json_out(['ok' => false, 'error' => '备份文件不存在'], 404);
                }
                $safety = create_snapshot($pdo, $backupDir);
                restore_from_file($pdo, $backupDir . '/' . $name);
                audit_log($pdo, 'BACKUP_RESTORE', 'backup', 0, '恢复 ' . $name . '（恢复前自动快照 ' . $safety . '）');
                json_out(['ok' => true, 'safety_backup' => $safety]);

            case 'upload_restore':
                $file = $_FILES['file'] ?? null;
                if (!is_array($file) || ($file['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK) {
                    json_out(['ok' => false, 'error' => '请选择要上传的备份文件'], 422);
                }
                if ((int) ($file['size'] ?? 0) > 20 * 1024 * 1024) {
                    json_out(['ok' => false, 'error' => '备份文件不能超过 20MB'], 422);
                }
                $tmp = (string) $file['tmp_name'];
                try {
                    $probe = new PDO('sqlite:' . $tmp, null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
                    if ($probe->query('PRAGMA integrity_check')->fetchColumn() !== 'ok') {
                        json_out(['ok' => false, 'error' => '上传文件不是有效的 SQLite 备份'], 422);
                    }
                    $probe = null;
                } catch (PDOException) {
                    json_out(['ok' => false, 'error' => '上传文件不是有效的 SQLite 备份'], 422);
                }
                $safeName = 'backup-' . date('Ymd-His') . '-up' . random_int(10, 99) . '.db';
                if (!move_uploaded_file($tmp, $backupDir . '/' . $safeName)) {
                    json_out(['ok' => false, 'error' => '保存上传备份失败'], 500);
                }
                $safety = create_snapshot($pdo, $backupDir);
                restore_from_file($pdo, $backupDir . '/' . $safeName);
                audit_log($pdo, 'BACKUP_UPLOAD_RESTORE', 'backup', 0, '上传恢复 ' . $safeName . '（恢复前自动快照 ' . $safety . '）');
                json_out(['ok' => true, 'safety_backup' => $safety]);

            case 'delete':
                $name = (string) ($body['name'] ?? '');
                if (!preg_match(BACKUP_NAME_RE, $name) || !is_file($backupDir . '/' . $name)) {
                    json_out(['ok' => false, 'error' => '备份文件不存在'], 404);
                }
                unlink($backupDir . '/' . $name);
                audit_log($pdo, 'BACKUP_DELETE', 'backup', 0, '删除备份 ' . $name);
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
