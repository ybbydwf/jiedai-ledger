(() => {
    'use strict';

    const UI = () => window.AppUI;
    const { apiGet, apiPost, esc, fmt, toast, openModal, confirmCustom, bindEnterFlow, payMethodText, validPhone } = UI();

    // 姓名联想：数据来自 SQLite contacts，绝不使用浏览器本地存储
    function attachSuggest(input, onPick, onNoMatch) {
        const list = document.createElement('div');
        list.className = 'm-suggest';
        list.hidden = true;
        input.parentNode.appendChild(list);
        input.parentNode.classList.add('m-suggest-wrap');

        let items = [];
        let active = -1;
        let timer = null;
        let seq = 0;

        function render() {
            if (!items.length || !input.value.trim()) {
                list.hidden = true;
                list.innerHTML = '';
                return;
            }
            list.innerHTML = items.map((it, i) =>
                `<div class="m-suggest-item${i === active ? ' active' : ''}" data-idx="${i}">${esc(it.name)}<span>${esc(it.phone)}</span></div>`
            ).join('');
            list.hidden = false;
            list.querySelectorAll('.m-suggest-item').forEach((el) => {
                el.addEventListener('mousedown', (e) => {
                    e.preventDefault();
                    const picked = items[Number(el.dataset.idx)];
                    items = [];
                    render();
                    onPick(picked);
                });
            });
        }

        function fetchItems(q) {
            const my = ++seq;
            return apiGet('api/contacts.php?q=' + encodeURIComponent(q)).then((res) => {
                if (my !== seq) return [];
                items = res.items || [];
                active = -1;
                render();
                return items;
            });
        }

        input.addEventListener('input', () => {
            clearTimeout(timer);
            const q = input.value.trim();
            if (!q) { items = []; render(); return; }
            timer = setTimeout(() => fetchItems(q), 200);
        });
        input.addEventListener('blur', () => setTimeout(() => { list.hidden = true; }, 120));
        input.addEventListener('keydown', async (e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                if (!list.hidden && items.length) {
                    e.preventDefault();
                    e.stopImmediatePropagation();
                    active = (active + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
                    render();
                }
                return;
            }
            if (e.key === 'Escape' && !list.hidden) {
                e.preventDefault();
                e.stopImmediatePropagation();
                list.hidden = true;
                return;
            }
            if (e.key !== 'Enter') return;
            e.preventDefault();
            e.stopImmediatePropagation();
            clearTimeout(timer);
            const q = input.value.trim();
            const found = q ? await fetchItems(q) : [];
            if (found.length) {
                const picked = found[active >= 0 ? active : 0];
                items = [];
                render();
                onPick(picked);
            } else {
                onNoMatch();
            }
        });
    }

    function formFields(form) {
        return Array.from(form.querySelectorAll('[data-field]')).filter((el) => !el.disabled && el.offsetParent !== null);
    }

    // ---------- 联系人管理 ----------

    function contactFormModal(contact, onSaved) {
        const isEdit = Boolean(contact);
        const title = isEdit ? '编辑联系人' : '新增联系人';
        openModal({
            title,
            bodyHtml: `
                <form id="m-contact-form" novalidate>
                    <div class="form-row">
                        <label>姓名<span class="req">*</span></label>
                        <input class="form-control" name="name" data-field="1" data-enter-custom="1"
                               autocomplete="off" placeholder="输入姓名或手机号联想，无候选按回车新增"
                               value="${esc(contact ? contact.name : '')}">
                    </div>
                    <div class="form-row">
                        <label>联系电话<span class="req">*</span></label>
                        <input class="form-control" name="phone" data-field="2" inputmode="tel"
                               autocomplete="off" placeholder="手机 / 座机 / 短号 / 国际号码" value="${esc(contact ? contact.phone : '')}">
                    </div>
                    <p class="m-hint">↑↓ 选择数据库已有联系人、回车确认；无候选则按新增处理。支持手机号、座机、短号与国际号码，数据仅存于本地 SQLite 数据库。</p>
                    <div class="modal-foot-inline">
                        <button type="button" class="btn btn-ghost" data-cancel>取消</button>
                        <button type="submit" class="btn btn-primary" data-save>${isEdit ? '保存修改' : '新增联系人'}</button>
                    </div>
                </form>`,
            onMount(mask, closeModal) {
                const form = mask.querySelector('#m-contact-form');
                const nameInput = form.querySelector('[name="name"]');
                const phoneInput = form.querySelector('[name="phone"]');
                const saveBtn = form.querySelector('[data-save]');
                const fields = formFields(form);
                const nextAfterName = () => phoneInput.focus();

                attachSuggest(nameInput, (picked) => {
                    if (isEdit && Number(picked.id) !== Number(contact.id)) {
                        nameInput.value = picked.name;
                        phoneInput.value = picked.phone;
                        toast('已切换到候选联系人，保存后将修改该档案');
                        form.dataset.targetId = String(picked.id);
                    } else if (!isEdit) {
                        nameInput.value = picked.name;
                        phoneInput.value = picked.phone;
                        form.dataset.targetId = String(picked.id);
                        toast('已选中已有联系人，保存将直接修改其档案');
                    }
                    nextAfterName();
                }, nextAfterName);

                bindEnterFlow(form, async () => {
                    const name = nameInput.value.trim();
                    const phone = phoneInput.value.trim();
                    if (!name || !phone) { toast('请填写姓名和联系电话', true); (name ? phoneInput : nameInput).focus(); return; }
                    if (!validPhone(phone)) {
                        toast('请填写有效的联系电话（手机 / 座机 / 短号 / 国际号码）', true);
                        phoneInput.focus();
                        return;
                    }
                    const targetId = form.dataset.targetId ? Number(form.dataset.targetId) : (isEdit ? Number(contact.id) : 0);
                    const action = targetId > 0 ? 'update' : 'create';
                    saveBtn.disabled = true;
                    try {
                        await apiPost('api/contacts.php', { action, id: targetId, name, phone });
                        toast(isEdit ? '联系人已更新' : '联系人已新增');
                        closeModal();
                        onSaved();
                    } catch (err) {
                        toast(err.message, true);
                        if (err.code === 'PHONE_EXISTS') phoneInput.focus();
                    } finally {
                        saveBtn.disabled = false;
                    }
                });
                mask.querySelector('[data-cancel]').addEventListener('click', closeModal);
                nameInput.focus();
            },
        });
    }

    async function openContacts() {
        const render = async () => {
            const data = await apiGet('api/contacts.php?list=1');
            const items = data.items || [];
            openModal({
                title: `联系人管理（共 ${items.length} 位）`,
                wide: true,
                bodyHtml: `
                    <div class="m-bar"><button type="button" class="btn btn-primary" data-add>新增联系人</button></div>
                    <div class="m-list">${items.length ? items.map((c) => `
                        <div class="m-row">
                            <div class="m-row-main">
                                <div class="m-row-title">${esc(c.name)}</div>
                                <div class="m-row-sub">${esc(c.phone)} · 关联 ${c.loan_count} 笔单据 · 更新于 ${esc(c.updated_at)}</div>
                            </div>
                            <div class="m-row-actions">
                                <button type="button" class="m-btn" data-edit="${c.id}">编辑</button>
                                <button type="button" class="m-btn danger" data-del="${c.id}">删除</button>
                            </div>
                        </div>`).join('') : '<div class="m-empty">暂无联系人</div>'}</div>`,
                onMount(mask, closeModal) {
                    mask.querySelector('[data-add]').addEventListener('click', () => contactFormModal(null, render));
                    mask.querySelectorAll('[data-edit]').forEach((btn) => {
                        btn.addEventListener('click', () => {
                            const c = items.find((x) => Number(x.id) === Number(btn.dataset.edit));
                            if (c) contactFormModal(c, render);
                        });
                    });
                    mask.querySelectorAll('[data-del]').forEach((btn) => {
                        btn.addEventListener('click', async () => {
                            const c = items.find((x) => Number(x.id) === Number(btn.dataset.del));
                            if (!c) return;
                            const ok = await confirmCustom(`确认删除联系人「${c.name} · ${c.phone}」？仅无关联单据的联系人可删除。`);
                            if (!ok) return;
                            try {
                                await apiPost('api/contacts.php', { action: 'delete', id: c.id });
                                toast('联系人已删除');
                                render();
                            } catch (err) { toast(err.message, true); }
                        });
                    });
                },
            });
        };
        await render();
    }

    // ---------- 备份与恢复 ----------

    async function openBackups() {
        const render = async () => {
            const data = await apiGet('api/backup.php?action=list');
            const items = data.items || [];
            openModal({
                title: '数据备份与恢复',
                wide: true,
                bodyHtml: `
                    <div class="m-bar">
                        <button type="button" class="btn btn-primary" data-create>立即生成备份</button>
                        <button type="button" class="btn btn-ghost" data-upload>上传备份恢复</button>
                    </div>
                    <p class="m-hint">备份为 SQLite 一致性快照，存放在本地 data/backups 目录。恢复前会自动为当前数据生成一份安全快照。</p>
                    <div class="m-list" style="margin-top:10px">${items.length ? items.map((b) => `
                        <div class="m-row">
                            <div class="m-row-main">
                                <div class="m-row-title">${esc(b.name)}</div>
                                <div class="m-row-sub">${(b.size / 1024).toFixed(1)} KB · ${esc(b.created_at)}</div>
                            </div>
                            <div class="m-row-actions">
                                <a class="m-btn" href="api/backup.php?action=download&name=${encodeURIComponent(b.name)}">下载</a>
                                <button type="button" class="m-btn success" data-restore="${esc(b.name)}">恢复</button>
                                <button type="button" class="m-btn danger" data-del="${esc(b.name)}">删除</button>
                            </div>
                        </div>`).join('') : '<div class="m-empty">暂无备份，点击「立即生成备份」创建</div>'}</div>`,
                onMount(mask, closeModal) {
                    mask.querySelector('[data-create]').addEventListener('click', async () => {
                        try {
                            await apiPost('api/backup.php', { action: 'create' });
                            toast('备份已生成');
                            render();
                        } catch (err) { toast(err.message, true); }
                    });
                    mask.querySelector('[data-upload]').addEventListener('click', () => {
                        openModal({
                            title: '上传备份文件并恢复',
                            bodyHtml: `
                                <form id="m-upload-form" novalidate>
                                    <div class="form-row">
                                        <label>备份文件（.db）<span class="req">*</span></label>
                                        <input class="form-control" type="file" name="file" accept=".db" data-field="1" data-enter-custom="1">
                                    </div>
                                    <p class="m-hint">恢复会覆盖当前全部联系人、单据与还款明细，恢复前自动生成安全快照。</p>
                                    <div class="modal-foot-inline">
                                        <button type="button" class="btn btn-ghost" data-cancel>取消</button>
                                        <button type="submit" class="btn btn-primary" data-save>上传并恢复</button>
                                    </div>
                                </form>`,
                            onMount(m2, close2) {
                                const form = m2.querySelector('#m-upload-form');
                                const fileInput = form.querySelector('[name="file"]');
                                const saveBtn = form.querySelector('[data-save]');
                                fileInput.addEventListener('keydown', (e) => {
                                    if (e.key === 'Enter') { e.preventDefault(); saveBtn.focus(); }
                                });
                                bindEnterFlow(form, async () => {
                                    if (!fileInput.files.length) { toast('请选择备份文件', true); fileInput.focus(); return; }
                                    const fd = new FormData();
                                    fd.append('action', 'upload_restore');
                                    fd.append('file', fileInput.files[0]);
                                    saveBtn.disabled = true;
                                    try {
                                        const res = await fetch('api/backup.php', {
                                            method: 'POST',
                                            headers: { 'X-CSRF-Token': window.AuthGuard.getCsrf(), 'Accept': 'application/json' },
                                            body: fd,
                                            credentials: 'same-origin',
                                        });
                                        const json = await res.json().catch(() => ({ ok: false, error: '服务器响应异常' }));
                                        if (!res.ok || !json.ok) throw new Error(json.error || '恢复失败');
                                        toast('已从上传文件恢复数据');
                                        close2();
                                        render();
                                    } catch (err) { toast(err.message, true); }
                                    finally { saveBtn.disabled = false; }
                                });
                                m2.querySelector('[data-cancel]').addEventListener('click', close2);
                                fileInput.focus();
                            },
                        });
                    });
                    mask.querySelectorAll('[data-restore]').forEach((btn) => {
                        btn.addEventListener('click', async () => {
                            const ok = await confirmCustom(`确认使用「${btn.dataset.restore}」恢复数据？当前数据将先自动快照备份。`, '确认恢复', false);
                            if (!ok) return;
                            try {
                                await apiPost('api/backup.php', { action: 'restore', name: btn.dataset.restore });
                                toast('数据已恢复');
                                window.AppUI.loadAll();
                                render();
                            } catch (err) { toast(err.message, true); }
                        });
                    });
                    mask.querySelectorAll('[data-del]').forEach((btn) => {
                        btn.addEventListener('click', async () => {
                            const ok = await confirmCustom(`确认删除备份「${btn.dataset.del}」？`);
                            if (!ok) return;
                            try {
                                await apiPost('api/backup.php', { action: 'delete', name: btn.dataset.del });
                                toast('备份已删除');
                                render();
                            } catch (err) { toast(err.message, true); }
                        });
                    });
                },
            });
        };
        await render();
    }

    // ---------- 回收站 ----------

    async function openTrash() {
        let tab = 'loans';
        const render = async () => {
            const data = await apiGet('api/trash.php');
            const loans = data.loans || [];
            const reps = data.repayments || [];
            openModal({
                title: `回收站（单据 ${loans.length} / 还款 ${reps.length}）`,
                wide: true,
                bodyHtml: `
                    <div class="m-tabs">
                        <button type="button" class="m-tab${tab === 'loans' ? ' active' : ''}" data-tab="loans">已删单据</button>
                        <button type="button" class="m-tab${tab === 'repayments' ? ' active' : ''}" data-tab="repayments">已删还款</button>
                    </div>
                    <div class="m-list">${tab === 'loans'
                        ? (loans.length ? loans.map((l) => `
                            <div class="m-row">
                                <div class="m-row-main">
                                    <div class="m-row-title">${esc(l.contact_name)} · ${l.direction === 'OUT' ? '借出' : '借入'} ${fmt(l.amount_cents)}</div>
                                    <div class="m-row-sub">${esc(l.loan_no)} · 删除于 ${esc(l.deleted_at)} · 已收/还 ${fmt(l.paid_cents)}</div>
                                </div>
                                <div class="m-row-actions">
                                    <button type="button" class="m-btn success" data-restore-loan="${l.id}">恢复</button>
                                    <button type="button" class="m-btn danger" data-purge-loan="${l.id}">彻底删除</button>
                                </div>
                            </div>`).join('') : '<div class="m-empty">回收站中无已删单据</div>')
                        : (reps.length ? reps.map((r) => `
                            <div class="m-row">
                                <div class="m-row-main">
                                    <div class="m-row-title">${esc(r.contact_name)} · ${fmt(r.amount_cents)}</div>
                                    <div class="m-row-sub">${esc(r.loan_no)} · ${esc(r.repay_date)} · ${esc(payMethodText(r))} · 删除于 ${esc(r.deleted_at)}</div>
                                </div>
                                <div class="m-row-actions">
                                    <button type="button" class="m-btn success" data-restore-rep="${r.id}">恢复</button>
                                    <button type="button" class="m-btn danger" data-purge-rep="${r.id}">彻底删除</button>
                                </div>
                            </div>`).join('') : '<div class="m-empty">回收站中无已删还款</div>')}</div>`,
                onMount(mask) {
                    mask.querySelectorAll('[data-tab]').forEach((btn) => {
                        btn.addEventListener('click', () => { tab = btn.dataset.tab; render(); });
                    });
                    const run = async (action, id, msg, label, danger = true) => {
                        const ok = await confirmCustom(msg, label, danger);
                        if (!ok) return;
                        try {
                            await apiPost('api/trash.php', { action, id: Number(id) });
                            toast(action.startsWith('restore') ? '已恢复' : '已彻底删除');
                            window.AppUI.loadAll();
                            render();
                        } catch (err) { toast(err.message, true); }
                    };
                    mask.querySelectorAll('[data-restore-loan]').forEach((b) => b.addEventListener('click', () =>
                        run('restore_loan', b.dataset.restoreLoan, '确认恢复该借贷单据及其还款明细？', '恢复单据', false)));
                    mask.querySelectorAll('[data-purge-loan]').forEach((b) => b.addEventListener('click', () =>
                        run('purge_loan', b.dataset.purgeLoan, '彻底删除后不可恢复，确认继续？', '彻底删除')));
                    mask.querySelectorAll('[data-restore-rep]').forEach((b) => b.addEventListener('click', () =>
                        run('restore_repayment', b.dataset.restoreRep, '确认恢复该笔还款明细？', '恢复还款', false)));
                    mask.querySelectorAll('[data-purge-rep]').forEach((b) => b.addEventListener('click', () =>
                        run('purge_repayment', b.dataset.purgeRep, '彻底删除后不可恢复，确认继续？', '彻底删除')));
                },
            });
        };
        await render();
    }

    // ---------- 操作日志 ----------

    async function openAudit() {
        let page = 1;
        let last = null;
        const render = async () => {
            const data = await apiGet(`api/audit.php?page=${page}&page_size=30`);
            last = data;
            openModal({
                title: `操作日志（共 ${data.total} 条）`,
                wide: true,
                bodyHtml: `
                    <div class="m-table-wrap"><table class="m-table">
                        <thead><tr><th>时间</th><th>操作</th><th>详情</th></tr></thead>
                        <tbody>${(data.items || []).map((r) => `
                            <tr><td>${esc(r.created_at)}</td><td>${esc(r.action)}</td><td class="m-detail">${esc(r.detail || '—')}</td></tr>`
                        ).join('') || '<tr><td colspan="3" class="m-empty">暂无日志</td></tr>'}</tbody>
                    </table></div>
                    <div class="m-pager">
                        <button type="button" data-prev ${page <= 1 ? 'disabled' : ''}>上一页</button>
                        <button type="button" data-next ${!data.has_more ? 'disabled' : ''}>下一页</button>
                    </div>`,
                onMount(mask) {
                    mask.querySelector('[data-prev]')?.addEventListener('click', () => { page--; render(); });
                    mask.querySelector('[data-next]')?.addEventListener('click', () => { if (last && last.has_more) { page++; render(); } });
                },
            });
        };
        await render();
    }

    // ---------- 支付方式收支统计 ----------

    async function openPayStats() {
        let view = 'method';
        const render = async () => {
            const data = await apiGet('api/stats.php');
            const rows = view === 'method' ? (data.by_method || []) : (data.by_label || []);
            const total = data.total || {};
            const cell = (cnt, cents) => `${cnt} 笔<br><b>${fmt(cents)}</b>`;
            const rowHtml = (r, isTotal) => `
                <tr${isTotal ? ' class="m-total"' : ''}>
                    <td><b>${esc(r.label || '未记录')}</b></td>
                    <td>${cell(r.out_count, r.out_cents)}</td>
                    <td>${cell(r.in_count, r.in_cents)}</td>
                    <td>${cell(r.in_repay_count, r.in_repay_cents)}</td>
                    <td>${cell(r.out_repay_count, r.out_repay_cents)}</td>
                    <td class="m-in">${fmt(r.inflow_cents)}</td>
                    <td class="m-out">${fmt(r.outflow_cents)}</td>
                    <td class="${Number(r.net_cents) >= 0 ? 'm-in' : 'm-out'}">${fmt(r.net_cents)}</td>
                </tr>`;
            openModal({
                title: '支付方式收支统计',
                wide: true,
                bodyHtml: `
                    <div class="m-tabs">
                        <button type="button" class="m-tab${view === 'method' ? ' active' : ''}" data-view="method">按支付方式</button>
                        <button type="button" class="m-tab${view === 'label' ? ' active' : ''}" data-view="label">含「其他」细分</button>
                    </div>
                    <div class="m-table-wrap"><table class="m-table m-stats-table">
                        <thead><tr><th>支付方式</th><th>借出</th><th>借入</th><th>回款</th><th>还款</th><th>流入</th><th>流出</th><th>净额</th></tr></thead>
                        <tbody>${rows.map((r) => rowHtml(r, false)).join('') || '<tr><td colspan="8" class="m-empty">暂无数据</td></tr>'}
                        ${rows.length ? rowHtml({ ...total, label: '合计' }, true) : ''}</tbody>
                    </table></div>
                    <p class="m-hint">口径：借出付款与借入还款计为流出；借入收款与借出回款计为流入；净额 = 流入 − 流出。按每笔单据/还款登记的支付方式统计，与剩余待收待还无关。</p>`,
                onMount(mask) {
                    mask.querySelectorAll('[data-view]').forEach((btn) => {
                        btn.addEventListener('click', () => { view = btn.dataset.view; render(); });
                    });
                },
            });
        };
        await render();
    }

    // ---------- 入口 ----------

    window.AuthGuard.ready.then((status) => {
        if (status !== 'OK' || !window.AppUI) return;
        window.AppUI.openPayStats = openPayStats;
        document.querySelector('#btn-manage')?.addEventListener('click', () => {
            window.AppUI.openModal({
                title: '系统管理',
                bodyHtml: `
                    <div class="manage-grid">
                        <button type="button" class="manage-entry" data-m="contacts"><b>联系人管理</b><span>新增、修改、删除联系人档案</span></button>
                        <button type="button" class="manage-entry" data-m="backups"><b>备份与恢复</b><span>生成快照、下载、上传恢复</span></button>
                        <button type="button" class="manage-entry" data-m="trash"><b>回收站</b><span>恢复误删单据与还款明细</span></button>
                        <button type="button" class="manage-entry" data-m="audit"><b>操作日志</b><span>查看全部账目变更记录</span></button>
                        <button type="button" class="manage-entry" data-m="stats"><b>支付方式统计</b><span>按微信、支付宝、现金等查看收支</span></button>
                    </div>`,
                onMount(mask, closeModal) {
                    mask.querySelectorAll('[data-m]').forEach((btn) => {
                        btn.addEventListener('click', async () => {
                            closeModal();
                            try {
                                const m = btn.dataset.m;
                                if (m === 'contacts') await openContacts();
                                else if (m === 'backups') await openBackups();
                                else if (m === 'trash') await openTrash();
                                else if (m === 'audit') await openAudit();
                                else if (m === 'stats') await openPayStats();
                            } catch (err) { toast(err.message, true); }
                        });
                    });
                },
            });
        });
    });
})();
