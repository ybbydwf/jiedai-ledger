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
    <meta name="app-version" content="<?= htmlspecialchars(APP_VERSION, ENT_QUOTES, 'UTF-8') ?>">
    <title>借贷本</title>
    <link rel="icon" href="favicon.ico" sizes="any">
    <link rel="apple-touch-icon" href="assets/img/logo.png">
    <link rel="stylesheet" href="assets/css/auth.css">
    <link rel="stylesheet" href="assets/css/app.css">
    <link rel="stylesheet" href="assets/css/manage.css">
</head>
<body>
    <header class="topbar">
        <div class="topbar-inner">
            <div class="topbar-left">
                <img class="topbar-brand" src="assets/img/logo.png" alt="借贷本">
                <div class="topbar-titles">
                    <h1>借贷本</h1>
                </div>
            </div>
            <div class="topbar-actions">
                <button type="button" class="topbar-btn" id="btn-manage">管理</button>
                <button type="button" class="topbar-btn" id="btn-logout">退出</button>
            </div>
        </div>
    </header>

    <main class="container">
        <section class="summary-grid" aria-label="汇总">
            <div class="summary-card summary-out">
                <div class="summary-head">
                    <div class="summary-label">应收总额</div>
                    <span class="dir-tag out">借出</span>
                </div>
                <div class="summary-amount" id="sum-out">¥0.00</div>
                <div class="summary-foot" id="sum-out-count">共 0 笔借出</div>
            </div>
            <div class="summary-card summary-in">
                <div class="summary-head">
                    <div class="summary-label">应付总额</div>
                    <span class="dir-tag in">借入</span>
                </div>
                <div class="summary-amount" id="sum-in">¥0.00</div>
                <div class="summary-foot" id="sum-in-count">共 0 笔借入</div>
            </div>
        </section>

        <div class="section-head">
            <h2>往来明细</h2>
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
