(() => {
    'use strict';

    const $ = (sel, root = document) => root.querySelector(sel);
    const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
    const form = $('#search-form');
    const input = $('[name="q"]', form);
    const suggestList = $('[data-suggest]', form);
    const outBtn = $('[data-query="OUT"]', form);
    const inBtn = $('[data-query="IN"]', form);

    let selectedContact = null;
    let currentDirection = '';

    // ---------- 通用工具 ----------

    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));

    function fmt(cents) {
        return '¥' + (Number(cents || 0) / 100).toFixed(2);
    }

    function payMethodText(row) {
        const method = String(row?.pay_method || '');
        const note = String(row?.pay_method_note || '').trim();
        if (!method) return '未记录';
        return (method === '其他' && note) ? `其他（${note}）` : method;
    }

    function daysBetween(a, b) {
        const [ay, am, ad] = a.split('-').map(Number);
        const [by, bm, bd] = b.split('-').map(Number);
        return Math.round((new Date(by, bm - 1, bd) - new Date(ay, am - 1, ad)) / 86400000);
    }

    function todayStr() {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }

    function statusOf(loan) {
        if (Number(loan.balance_cents) <= 0 || loan.due_status === 'SETTLED') {
            return { text: '已全部结清', cls: 'settled' };
        }
        if (loan.due_status === 'OVERDUE') {
            return { text: `已逾期 ${Math.abs(Number(loan.due_days ?? 0))} 天`, cls: 'overdue' };
        }
        if (loan.due_status === 'TODAY') return { text: '今日到期', cls: 'today' };
        if (loan.due_status === 'PENDING') {
            return { text: `距离到期还有 ${Number(loan.due_days ?? 0)} 天`, cls: '' };
        }
        const diff = daysBetween(todayStr(), loan.due_date);
        if (diff > 0) return { text: `距离到期还有 ${diff} 天`, cls: '' };
        if (diff === 0) return { text: '今日到期', cls: 'today' };
        return { text: `已逾期 ${-diff} 天`, cls: 'overdue' };
    }

    function toast(message, isError = false) {
        const el = document.createElement('div');
        el.className = 'toast' + (isError ? ' error' : '');
        el.textContent = message;
        $('#toast-root').appendChild(el);
        setTimeout(() => el.remove(), 3200);
    }

    async function apiGet(url) {
        const res = await fetch(url, { headers: { 'Accept': 'application/json' }, credentials: 'same-origin' });
        const data = await res.json().catch(() => ({ ok: false, error: '服务器响应异常' }));
        if (!res.ok || !data.ok) {
            if (res.status === 401 && window.AuthGuard) window.AuthGuard.showLogin();
            throw new Error(data.error || '请求失败');
        }
        return data;
    }

    // ---------- 姓名 / 手机号联想（数据源：SQLite contacts） ----------

    function setupContactSuggest() {
        let items = [];
        let active = -1;
        let timer = null;
        let inflight = null;
        let seq = 0;

        function renderList() {
            if (!input.value.trim() || selectedContact || !items.length) {
                suggestList.hidden = true;
                suggestList.innerHTML = '';
                return;
            }
            suggestList.innerHTML = items.map((it, i) =>
                `<div class="suggest-item${i === active ? ' active' : ''}" data-idx="${i}">${esc(it.name)}<span class="s-phone">${esc(it.phone)}</span></div>`
            ).join('');
            suggestList.hidden = false;
            $$('.suggest-item', suggestList).forEach((el) => {
                el.addEventListener('mousedown', (e) => {
                    e.preventDefault();
                    select(items[Number(el.dataset.idx)]);
                });
            });
            if (active >= 0) {
                const node = $(`.suggest-item[data-idx="${active}"]`, suggestList);
                if (node) node.scrollIntoView({ block: 'nearest' });
            }
        }

        function fetchSuggest(q) {
            const my = ++seq;
            return apiGet('api/contacts.php?q=' + encodeURIComponent(q)).then((res) => {
                if (my !== seq) return [];
                items = res.items || [];
                active = -1;
                renderList();
                return items;
            });
        }

        function scheduleQuery() {
            clearTimeout(timer);
            inflight = null;
            const q = input.value.trim();
            if (!q) { items = []; renderList(); return; }
            timer = setTimeout(() => { inflight = fetchSuggest(q); }, 200);
        }

        async function flushQuery() {
            clearTimeout(timer);
            timer = null;
            const q = input.value.trim();
            if (!q) return [];
            if (!inflight) inflight = fetchSuggest(q);
            const res = await inflight;
            return Array.isArray(res) ? res : items;
        }

        function select(item) {
            selectedContact = item;
            input.value = `${item.name} · ${item.phone}`;
            items = [];
            active = -1;
            renderList();
        }

        input.addEventListener('input', () => {
            selectedContact = null;
            scheduleQuery();
        });
        input.addEventListener('focus', () => { if (items.length) renderList(); });
        input.addEventListener('blur', () => setTimeout(() => { suggestList.hidden = true; }, 120));
        input.addEventListener('keydown', async (e) => {
            if (e.key === 'ArrowDown') {
                if (!suggestList.hidden && items.length) {
                    e.preventDefault();
                    e.stopImmediatePropagation();
                    active = (active + 1) % items.length;
                    renderList();
                }
                return;
            }
            if (e.key === 'ArrowUp') {
                if (!suggestList.hidden && items.length) {
                    e.preventDefault();
                    e.stopImmediatePropagation();
                    active = (active - 1 + items.length) % items.length;
                    renderList();
                }
                return;
            }
            if (e.key === 'Escape' && !suggestList.hidden) {
                e.preventDefault();
                e.stopImmediatePropagation();
                suggestList.hidden = true;
                return;
            }
            if (e.key !== 'Enter') return;
            e.preventDefault();
            e.stopImmediatePropagation();
            const found = await flushQuery();
            if (found.length > 0) select(found[active >= 0 ? active : 0]);
            outBtn.focus();
        });
    }

    // ---------- 查询与渲染 ----------

    let activeTab = 'loans';

    function renderSummary(s) {
        const box = $('#result-summary');
        box.hidden = false;
        box.innerHTML = `
            <div class="stat-box"><div class="stat-label">匹配单据</div><div class="stat-value stat-main">${s.loan_count} 笔</div></div>
            <div class="stat-box"><div class="stat-label">单据总额</div><div class="stat-value">${fmt(s.amount_cents)}</div></div>
            <div class="stat-box"><div class="stat-label">已收 / 已还</div><div class="stat-value stat-out">${fmt(s.paid_cents)}</div></div>
            <div class="stat-box"><div class="stat-label">剩余待收 / 待还</div><div class="stat-value stat-in">${fmt(s.balance_cents)}</div></div>`;
    }

    function renderLoans(loans) {
        const box = $('#result-loans');
        if (!loans.length) {
            box.innerHTML = '<div class="q-empty">没有符合条件的单据明细</div>';
            return;
        }
        box.innerHTML = `<div class="q-list">${loans.map((l) => {
            const isOut = l.direction === 'OUT';
            const st = statusOf(l);
            const paidLabel = isOut ? '已收' : '已还';
            const restLabel = isOut ? '待收' : '待还';
            const reps = l.repayments || [];
            const repTitle = isOut ? '回款' : '还款';
            const settled = Number(l.balance_cents) <= 0;
            return `<article class="q-card ${isOut ? 'dir-out' : 'dir-in'}">
                <div class="q-top">
                    <div class="q-main">
                        <div class="q-head">
                            <span class="dir-tag ${isOut ? 'out' : 'in'}">${isOut ? '借出' : '借入'}</span>
                            <span class="q-name">${esc(l.contact_name)}</span>
                            <span class="q-phone">${esc(l.contact_phone)}</span>
                            <span class="q-no">${esc(l.loan_no)}</span>
                        </div>
                        <div class="q-line">
                            <span>总额：<b>${fmt(l.amount_cents)}</b></span>
                            <span>${paidLabel}：<b>${fmt(l.paid_cents)}</b></span>
                            <span>${isOut ? '借出' : '借入'}方式：<b>${esc(payMethodText(l))}</b></span>
                            <span>借款日：<b>${esc(l.borrow_date)}</b></span>
                            <span>到期日：<b>${esc(l.due_date)}</b></span>
                            <span>最近：<b>${esc(l.last_activity_date)}</b></span>
                        </div>
                        <div class="q-foot">
                            <span class="item-status ${st.cls}">${st.text}</span>
                            <button type="button" class="link-btn" data-toggle-reps="${l.id}">${repTitle}明细（${reps.length} 笔） ▾</button>
                        </div>
                    </div>
                    <div class="q-amount-box">
                        <div class="q-amount-label">${settled ? '已结清' : restLabel}</div>
                        <div class="q-amount${settled ? ' settled' : ''}">${fmt(l.balance_cents)}</div>
                    </div>
                </div>
                <div class="q-reps" data-reps="${l.id}" hidden>
                    ${reps.length ? reps.map((r) => `<div class="q-rep-row">
                        <span>${esc(r.repay_date)} · ${esc(payMethodText(r))} · ${esc(r.note || '无备注')}</span>
                        <b>${fmt(r.amount_cents)}</b>
                    </div>`).join('') : `<div class="q-rep-row">暂无${repTitle}明细</div>`}
                </div>
            </article>`;
        }).join('')}</div>`;
        $$('[data-toggle-reps]', box).forEach((btn) => {
            btn.addEventListener('click', () => {
                const panel = $(`[data-reps="${btn.dataset.toggleReps}"]`, box);
                if (!panel) return;
                panel.hidden = !panel.hidden;
                btn.textContent = btn.textContent.replace(panel.hidden ? ' ▴' : ' ▾', panel.hidden ? ' ▾' : ' ▴');
            });
        });
    }

    function renderRepayments(rows) {
        const box = $('#result-repayments');
        if (!rows.length) {
            box.innerHTML = '<div class="q-empty">没有符合条件的还款流水</div>';
            return;
        }
        box.innerHTML = `<div class="table-wrap"><table class="flow-table">
            <thead><tr><th>日期</th><th>对方</th><th>方向</th><th>单据编号</th><th>金额</th><th>支付方式</th><th>备注</th></tr></thead>
            <tbody>${rows.map((r) => `<tr>
                <td>${esc(r.repay_date)}</td>
                <td>${esc(r.contact_name)}<span class="q-phone"> ${esc(r.contact_phone)}</span></td>
                <td><span class="dir-tag ${r.direction === 'OUT' ? 'out' : 'in'}">${r.direction === 'OUT' ? '借出回款' : '借入还款'}</span></td>
                <td>${esc(r.loan_no)}</td>
                <td class="num">${fmt(r.amount_cents)}</td>
                <td>${esc(payMethodText(r))}</td>
                <td>${esc(r.note || '—')}</td>
            </tr>`).join('')}</tbody>
        </table></div>`;
    }

    function markActiveBtn() {
        outBtn.classList.toggle('active', currentDirection === 'OUT');
        inBtn.classList.toggle('active', currentDirection === 'IN');
    }

    // ---------- CSV 导出（自定义弹窗，全量匹配结果） ----------

    let currentQueryParams = new URLSearchParams();

    function openExportModal(params) {
        const root = $('#modal-root');
        const mask = document.createElement('div');
        mask.className = 'modal-mask';
        const entry = (scope, title, desc) => {
            const p = new URLSearchParams(params);
            p.set('format', 'csv');
            p.set('scope', scope);
            return `<a class="export-entry" href="api/search.php?${p.toString()}" download>
                        <b>${title}</b><span>${desc}</span>
                    </a>`;
        };
        mask.innerHTML = `<div class="modal" role="dialog" aria-modal="true">
            <div class="modal-head"><h3>导出 CSV</h3><button type="button" class="modal-close" aria-label="关闭">×</button></div>
            <div class="modal-body">
                <p class="form-hint" style="margin:0 0 12px">按当前查询条件导出全量数据（不受分页限制），UTF-8 编码，可直接用 Excel 打开对账。</p>
                <div class="export-grid">
                    ${entry('loans', '单据明细', '含总额、已收/已还、剩余、支付方式与状态')}
                    ${entry('repayments', '还款流水', '按还款日期倒序，含支付方式与备注')}
                    ${entry('all', '对账流水（全部）', '单据与还款合并为一张按日期倒序的流水表')}
                </div>
            </div>
        </div>`;
        root.appendChild(mask);
        const close = () => mask.remove();
        const onEsc = (e) => {
            if (e.key === 'Escape' && mask.isConnected) {
                close();
                document.removeEventListener('keydown', onEsc);
            }
        };
        mask.querySelector('.modal-close').addEventListener('click', close);
        mask.addEventListener('mousedown', (e) => { if (e.target === mask) close(); });
        document.addEventListener('keydown', onEsc);
        mask.querySelector('.modal-close').focus();
    }

    let loadedLoans = [];
    let loadedRepayments = [];
    const moreBox = $('#result-more');

    function renderMore(data, direction, page) {
        if (!data.has_more) {
            moreBox.hidden = true;
            moreBox.innerHTML = '';
            return;
        }
        moreBox.hidden = false;
        moreBox.innerHTML = `<button type="button" class="load-more" data-more>加载更多（第 ${page} / ${data.total_pages} 页）</button>`;
        $('[data-more]', moreBox).addEventListener('click', (e) => {
            const btn = e.currentTarget;
            btn.disabled = true;
            btn.textContent = '加载中…';
            runQuery(direction, page + 1, true);
        });
    }

    async function runQuery(direction, page = 1, append = false) {
        currentDirection = direction;
        markActiveBtn();
        const params = new URLSearchParams();
        if (direction) params.set('direction', direction);
        if (selectedContact) {
            params.set('contact_id', String(selectedContact.id));
        } else {
            const q = input.value.trim();
            if (q) params.set('q', q);
        }
        const exportParams = new URLSearchParams(params);
        currentQueryParams = exportParams;
        params.set('page', String(page));
        params.set('page_size', '30');
        try {
            const data = await apiGet('api/search.php?' + params.toString());
            loadedLoans = append ? [...loadedLoans, ...(data.loans || [])] : (data.loans || []);
            loadedRepayments = append ? [...loadedRepayments, ...(data.repayments || [])] : (data.repayments || []);
            renderSummary(data.summary);
            renderLoans(loadedLoans);
            renderRepayments(loadedRepayments);
            renderMore(data, direction, page);
            if (page === 1) {
                history.replaceState(null, '', 'search.php' + (params.toString() ? '?' + params.toString() : ''));
            }
        } catch (err) {
            toast(err.message, true);
        }
    }

    // ---------- 初始化 ----------

    window.AuthGuard.ready.then((status) => {
        if (status !== 'OK') return;
        setupContactSuggest();
        form.addEventListener('submit', (e) => e.preventDefault());
        outBtn.addEventListener('click', () => runQuery('OUT'));
        inBtn.addEventListener('click', () => runQuery('IN'));
        $('#btn-export')?.addEventListener('click', () => openExportModal(currentQueryParams));
        [outBtn, inBtn].forEach((btn) => {
            btn.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') { e.preventDefault(); btn.click(); }
            });
        });

        $$('.tab').forEach((btn) => {
            btn.addEventListener('click', () => {
                activeTab = btn.dataset.tab;
                $$('.tab').forEach((b) => b.classList.toggle('active', b === btn));
                $('#result-loans').hidden = activeTab !== 'loans';
                $('#result-repayments').hidden = activeTab !== 'repayments';
            });
        });

        const initParams = new URLSearchParams(location.search);
        const initDir = initParams.get('direction');
        if (initDir === 'OUT' || initDir === 'IN') currentDirection = initDir;
        const initQ = initParams.get('q');
        if (initQ) input.value = initQ;
        markActiveBtn();
        input.focus();
        runQuery(currentDirection);
    });
})();
