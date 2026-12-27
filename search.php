<?php
declare(strict_types=1);

require_once __DIR__ . '/lib/db.php';
db();
?>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
    <meta name="csrf-token" content="<?= htmlspecialchars(csrf_token(), ENT_QUOTES, 'UTF-8') ?>">
    <title>明细查询 · 借贷本</title>
    <link rel="icon" href="favicon.ico" sizes="any">
    <link rel="apple-touch-icon" href="assets/img/logo.png">
    <link rel="stylesheet" href="assets/css/auth.css">
    <link rel="stylesheet" href="assets/css/app.css">
    <link rel="stylesheet" href="assets/css/search.css">
</head>
<body>
    <header class="topbar">
        <div class="topbar-inner">
            <div class="topbar-left">
                <a class="back-link" href="index.php">← 返回</a>
                <img class="topbar-brand" src="assets/img/logo.png" alt="借贷本">
                <div class="topbar-titles">
                    <h1>明细查询</h1>
                </div>
            </div>
        </div>
    </header>

    <main class="container">
        <section class="panel search-panel">
            <form id="search-form" novalidate>
                <div class="query-bar">
                    <div class="suggest-wrap query-input">
                        <input class="form-control" name="q" data-field="1" data-enter-custom="1"
                               autocomplete="off" placeholder="姓名或手机号">
                        <div class="suggest-list" data-suggest hidden></div>
                    </div>
                    <button type="button" class="btn btn-out query-btn" data-query="OUT">应收</button>
                    <button type="button" class="btn btn-in query-btn" data-query="IN">应付</button>
                </div>
            </form>
        </section>

        <section class="result-summary" id="result-summary" hidden></section>

        <section class="panel result-panel">
            <div class="result-head">
                <div class="tabs">
                    <button type="button" class="tab active" data-tab="loans">单据明细</button>
                    <button type="button" class="tab" data-tab="repayments">还款流水</button>
                </div>
                <button type="button" class="btn btn-ghost export-btn" id="btn-export">导出 CSV</button>
            </div>
            <div id="result-loans" class="result-body"></div>
            <div id="result-repayments" class="result-body" hidden></div>
            <div id="result-more" class="result-more" hidden></div>
        </section>
    </main>

    <div id="modal-root"></div>
    <div id="toast-root" class="toast-root" aria-live="polite"></div>

    <script src="assets/js/auth.js"></script>
    <script src="assets/js/search.js"></script>
</body>
</html>
