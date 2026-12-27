<?php
declare(strict_types=1);

require_once __DIR__ . '/lib/db.php';
db(); // 打开首页即自动初始化数据库
$csrf = csrf_token();
?>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
    <meta name="csrf-token" content="<?= htmlspecialchars($csrf, ENT_QUOTES, 'UTF-8') ?>">
    <title>借贷本</title>
    <link rel="stylesheet" href="assets/css/auth.css">
    <link rel="stylesheet" href="assets/css/app.css">
    <link rel="stylesheet" href="assets/css/manage.css">
</head>
<body>
    <header class="topbar">
        <div class="topbar-inner">
            <h1>借贷本</h1>
            <span class="topbar-sub">借贷台账 · 分期明细自动核算 · v<?= htmlspecialchars(APP_VERSION, ENT_QUOTES, 'UTF-8') ?></span>
            <div class="topbar-actions">
                <button type="button" class="topbar-btn" id="btn-manage">管理</button>
                <button type="button" class="topbar-btn" id="btn-logout">退出</button>
            </div>
        </div>
    </header>

    <main class="container">
        <section class="summary-grid" aria-label="汇总">
            <div class="summary-card summary-out">
                <div class="summary-label">应收总额</div>
                <div class="summary-sub">别人一共欠我</div>
                <div class="summary-amount" id="sum-out">¥0.00</div>
                <div class="summary-foot" id="sum-out-count">共 0 笔借出</div>
            </div>
            <div class="summary-card summary-in">
                <div class="summary-label">应付总额</div>
                <div class="summary-sub">我一共欠别人</div>
                <div class="summary-amount" id="sum-in">¥0.00</div>
                <div class="summary-foot" id="sum-in-count">共 0 笔借入</div>
            </div>
        </section>

        <div class="summary-toolbar">
            <button type="button" class="link-btn" id="btn-pay-stats">按支付方式查看收支统计 →</button>
        </div>

        <section class="group">
            <div class="list" id="list-all"></div>
        </section>
    </main>

    <div class="fab-wrap" id="fab-wrap">
        <div class="fab-menu" id="fab-menu" hidden>
            <button type="button" class="fab-item" data-action="new-out">新增借出</button>
            <button type="button" class="fab-item" data-action="new-in">新增借入</button>
            <button type="button" class="fab-item" data-action="new-repayment">登记还款</button>
            <button type="button" class="fab-item fab-item-link" data-action="detail-search">明细查询</button>
        </div>
        <button type="button" class="fab" id="fab" aria-label="新增" aria-expanded="false">+</button>
    </div>

    <div id="modal-root"></div>
    <div id="toast-root" class="toast-root" aria-live="polite"></div>

    <script src="assets/js/auth.js"></script>
    <script src="assets/js/app.js"></script>
    <script src="assets/js/manage.js"></script>
</body>
</html>
