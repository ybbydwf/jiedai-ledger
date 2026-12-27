(() => {
    'use strict';

    const csrf = document.querySelector('meta[name="csrf-token"]').content;
    const $ = (sel, root = document) => root.querySelector(sel);
    const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

    let state = { summary: null, loans: [] };
    const modalStack = [];
    const PAY_METHODS = ['微信', '支付宝', '现金', '银行卡', '其他'];

    function payMethodOptions(selected = '') {
        return `<option value="">请选择</option>` + PAY_METHODS.map((m) =>
            `<option value="${m}"${m === selected ? ' selected' : ''}>${m}</option>`).join('');
    }

    function payMethodText(row) {
        const method = String(row?.pay_method || '');
        const note = String(row?.pay_method_note || '').trim();
        if (!method) return '未记录';
        return (method === '其他' && note) ? `其他（${note}）` : method;
    }

    function validPhone(phone) {
        let p = String(phone ?? '').replace(/[\s\-()（）]/g, '');
        if (p.startsWith('+86')) p = p.slice(3);
        else if (p.startsWith('0086')) p = p.slice(4);
        else if (p.startsWith('00')) p = '+' + p.slice(2);
        else if (p.startsWith('86') && p.length === 13) p = p.slice(2);
        if (!p || p.length > 20) return false;
        if (p.startsWith('+')) return /^\+[1-9]\d{6,14}$/.test(p);
        return /^(?:\d{3,6}|1[3-9]\d{9}|0\d{9,11}|\d{7,15})$/.test(p);
    }

    // ---------- 通用工具 ----------

    async function apiGet(url) {
        const res = await fetch(url, { headers: { 'Accept': 'application/json' }, credentials: 'same-origin' });
        const data = await res.json().catch(() => ({ ok: false, error: '服务器响应异常' }));
        if (!res.ok || !data.ok) {
            if (res.status === 401 && window.AuthGuard) window.AuthGuard.showLogin();
            const err = new Error(data.error || '请求失败');
            err.code = data.code || '';
            err.data = data;
            throw err;
        }
        return data;
    }

    async function apiPost(url, payload) {
        const token = window.AuthGuard ? window.AuthGuard.getCsrf() : csrf;
        const res = await fetch(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Accept': 'application/json',
                'X-CSRF-Token': token,
            },
            credentials: 'same-origin',
            body: JSON.stringify(payload),
        });
        const data = await res.json().catch(() => ({ ok: false, error: '服务器响应异常' }));
        if (!res.ok || !data.ok) {
            if (res.status === 401 && window.AuthGuard) window.AuthGuard.showLogin();
            const err = new Error(data.error || '请求失败');
            err.code = data.code || '';
            err.data = data;
            throw err;
        }
        return data;
    }

    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));

    function fmt(cents) {
        const n = Number(cents || 0);
        return '¥' + (n / 100).toFixed(2);
    }

    function yuanToCents(str) {
        const s = String(str ?? '').trim();
        if (!/^\d+(\.\d{1,2})?$/.test(s)) return NaN;
        const [i, f = ''] = s.split('.');
        const cents = Number(i) * 100 + Number(f.padEnd(2, '0'));
        return cents > 0 ? cents : NaN;
    }

    function dateStr(d) {
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
    }

    function today() { return dateStr(new Date()); }

    function addDays(n) {
        const d = new Date();
        d.setDate(d.getDate() + n);
        return dateStr(d);
    }

    function daysBetween(a, b) {
        const [ay, am, ad] = a.split('-').map(Number);
        const [by, bm, bd] = b.split('-').map(Number);
        return Math.round((new Date(by, bm - 1, bd) - new Date(ay, am - 1, ad)) / 86400000);
    }

    function statusOf(loan) {
        if (Number(loan.balance_cents) <= 0 || loan.calc_status === 'SETTLED' || loan.due_status === 'SETTLED') {
            return { text: '✅ 已全部结清', cls: 'settled' };
        }
        // 优先使用服务端到期状态（统一以数据库服务器日期为准）
        if (loan.due_status === 'OVERDUE') {
            return { text: `⚠️ 已逾期 ${Math.abs(Number(loan.due_days ?? 0))} 天`, cls: 'overdue' };
        }
        if (loan.due_status === 'TODAY') return { text: '⏰ 今日到期', cls: 'today' };
        if (loan.due_status === 'PENDING') {
            return { text: `距离到期还有 ${Number(loan.due_days ?? 0)} 天`, cls: '' };
        }
        const diff = daysBetween(today(), loan.due_date);
        if (diff > 0) return { text: `距离到期还有 ${diff} 天`, cls: '' };
        if (diff === 0) return { text: '⏰ 今日到期', cls: 'today' };
        return { text: `⚠️ 已逾期 ${-diff} 天`, cls: 'overdue' };
    }

    function toast(message, isError = false) {
        const el = document.createElement('div');
        el.className = 'toast' + (isError ? ' error' : '');
        el.textContent = message;
        $('#toast-root').appendChild(el);
        setTimeout(() => el.remove(), 3200);
    }

    // ---------- 自定义模态层（禁用系统弹窗） ----------

    function openModal({ title, bodyHtml, footHtml = '', wide = false, onMount, onClose }) {
        const mask = document.createElement('div');
        mask.className = 'modal-mask';
        mask.innerHTML = `
            <div class="modal${wide ? ' wide' : ''}" role="dialog" aria-modal="true">
                <div class="modal-head">
                    <h3>${esc(title)}</h3>
                    <button type="button" class="modal-close" aria-label="关闭">×</button>
                </div>
                <div class="modal-body">${bodyHtml}</div>
                ${footHtml ? `<div class="modal-foot">${footHtml}</div>` : ''}
            </div>`;
        $('#modal-root').appendChild(mask);
        modalStack.push(mask);

        const close = () => {
            const idx = modalStack.indexOf(mask);
            if (idx === -1) return;
            modalStack.splice(idx, 1);
            mask.remove();
            if (onClose) onClose();
        };
        mask._close = close;
        $('.modal-close', mask).addEventListener('click', close);
        mask.addEventListener('mousedown', (e) => { if (e.target === mask) close(); });
        if (onMount) onMount(mask, close);
        return { mask, close };
    }

    function closeTopModal() {
        if (modalStack.length) modalStack[modalStack.length - 1]._close();
    }

    function confirmCustom(message, okLabel = '确认删除', danger = true) {
        return new Promise((resolve) => {
            let confirmed = false;
            openModal({
                title: '请确认',
                bodyHtml: `<p style="margin:0">${esc(message)}</p>`,
                footHtml: `<button type="button" class="btn btn-ghost" data-cancel>取消</button>
                           <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-ok>${esc(okLabel)}</button>`,
                onMount(mask, closeModal) {
                    $('[data-cancel]', mask).addEventListener('click', closeModal);
                    $('[data-ok]', mask).addEventListener('click', () => {
                        confirmed = true;
                        closeModal();
                        resolve(true);
                    });
                    $('[data-ok]', mask).focus();
                },
                onClose: () => { if (!confirmed) resolve(false); },
            });
        });
    }

    // 通用回车流转：按当前可见的 data-field 顺序向下跳转，最后聚焦保存按钮，再按回车提交
    function bindEnterFlow(form, onSubmit) {
        const visibleFields = () => $$('[data-field]', form).filter((el) => !el.disabled && el.offsetParent !== null);
        const saveBtn = $('[data-save]', form) || $(`[data-save][form="${form.id}"]`, document);

        $$('[data-field]', form).forEach((el) => {
            if (el.dataset.enterCustom === '1') return;
            el.addEventListener('keydown', (e) => {
                if (e.key !== 'Enter') return;
                if (el.tagName === 'TEXTAREA' && e.shiftKey) return;
                e.preventDefault();
                if (e.ctrlKey || e.metaKey) {
                    form.requestSubmit();
                    return;
                }
                const fields = visibleFields();
                const idx = fields.indexOf(el);
                if (idx === -1 || idx === fields.length - 1) {
                    (saveBtn || fields[0] || el).focus();
                } else {
                    fields[idx + 1].focus();
                }
            });
        });

        if (saveBtn) {
            saveBtn.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    form.requestSubmit();
                }
            });
        }
        form.addEventListener('submit', (e) => {
            e.preventDefault();
            onSubmit();
        });
    }

    // ---------- 姓名联想 + 无结果弹窗建档 ----------

    function setupContactSuggest(form, initialContact) {
        const nameInput = $('[name="contact_name"]', form);
        const chip = $('[data-contact-chip]', form);
        const chipPhone = $('[data-chip-phone]', form);
        const changeBtn = $('[data-change-contact]', form);
        const suggestList = $('[data-suggest-list]', form);
        const nextField = () => {
            const amount = $('[name="amount"]', form);
            if (amount) amount.focus();
        };

        let contact = initialContact ? { ...initialContact } : null;
        let items = [];
        let active = -1;
        let timer = null;
        let inflight = null;
        let seq = 0;
        let selected = Boolean(initialContact);

        function renderChip() {
            if (contact && contact.id) {
                chipPhone.textContent = contact.phone;
                chip.hidden = false;
            } else {
                chip.hidden = true;
            }
        }

        function renderList() {
            const q = nameInput.value.trim();
            if (selected || !q || items.length === 0) {
                suggestList.hidden = true;
                suggestList.innerHTML = '';
                return;
            }
            const createIdx = items.length;
            suggestList.innerHTML = items.map((it, i) =>
                `<div class="suggest-item${i === active ? ' active' : ''}" data-idx="${i}">
                    ${esc(it.name)}<span class="s-phone">${esc(it.phone)}</span>
                 </div>`
            ).join('') + `<div class="suggest-item suggest-create${createIdx === active ? ' active' : ''}" data-idx="${createIdx}">
                    ＋ 新增联系人「${esc(q)}」
                 </div>`;
            suggestList.hidden = false;
            $$('.suggest-item', suggestList).forEach((el) => {
                el.addEventListener('mousedown', (e) => {
                    e.preventDefault();
                    const idx = Number(el.dataset.idx);
                    if (idx === createIdx) openNewContactModal(q);
                    else selectContact(items[idx]);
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
            const q = nameInput.value.trim();
            if (!q) { items = []; renderList(); return; }
            timer = setTimeout(() => { inflight = fetchSuggest(q); }, 200);
        }

        async function flushQuery() {
            clearTimeout(timer);
            timer = null;
            const q = nameInput.value.trim();
            if (!q) return [];
            if (!inflight) inflight = fetchSuggest(q);
            const res = await inflight;
            return Array.isArray(res) ? res : items;
        }

        function selectContact(c) {
            contact = { ...c };
            selected = true;
            items = [];
            active = -1;
            nameInput.value = c.name;
            renderChip();
            renderList();
            nextField();
        }

        function openNewContactModal(prefillName) {
            openModal({
                title: '新增联系人',
                bodyHtml: `
                    <form id="new-contact-form" novalidate>
                        <div class="form-row">
                            <label>姓名<span class="req">*</span></label>
                            <input class="form-control" name="name" data-field="1" data-autofocus
                                   value="${esc(prefillName)}" maxlength="50" placeholder="请输入姓名">
                        </div>
                        <div class="form-row">
                            <label>联系电话<span class="req">*</span></label>
                            <input class="form-control" name="phone" data-field="2" inputmode="tel"
                                   maxlength="20" placeholder="手机 / 座机 / 短号 / 国际号码（同名时用于区分）">
                        </div>
                        <div class="same-name-hint" data-same-name-hint hidden></div>
                    </form>`,
                footHtml: `<button type="button" class="btn btn-ghost" data-cancel>取消</button>
                           <button type="submit" form="new-contact-form" class="btn btn-primary" data-save>保存并选用</button>`,
                onMount(mask, closeModal) {
                    const f = $('form', mask);
                    const nameEl = $('[name="name"]', f);
                    const phoneEl = $('[name="phone"]', f);
                    const hintEl = $('[data-same-name-hint]', mask);
                    const cancelBtn = $('[data-cancel]', mask);
                    let hintTimer = null;
                    let hintSeq = 0;

                    async function refreshSameNameHint() {
                        const n = nameEl.value.trim();
                        const my = ++hintSeq;
                        if (!n) { hintEl.hidden = true; return; }
                        try {
                            const res = await apiGet('api/contacts.php?q=' + encodeURIComponent(n));
                            if (my !== hintSeq) return;
                            const same = (res.items || []).filter((it) => it.name === n);
                            if (!same.length) { hintEl.hidden = true; return; }
                            hintEl.innerHTML = `已有同名联系人（按手机号区分）：${same.map((it) => esc(`${it.name} ${it.phone}`)).join('、')}，请核对手机号避免重复建档`;
                            hintEl.hidden = false;
                        } catch {
                            hintEl.hidden = true;
                        }
                    }
                    nameEl.addEventListener('input', () => {
                        clearTimeout(hintTimer);
                        hintTimer = setTimeout(refreshSameNameHint, 200);
                    });
                    refreshSameNameHint();

                    cancelBtn.addEventListener('click', () => {
                        closeModal();
                        nameInput.focus();
                    });
                    bindEnterFlow(f, submitNew);
                    (nameEl.value.trim() ? phoneEl : nameEl).focus();

                    async function submitNew() {
                        const name = nameEl.value.trim();
                        const phone = phoneEl.value.trim();
                        if (!name) { toast('请填写姓名', true); nameEl.focus(); return; }
                        if (!validPhone(phone)) {
                            toast('请填写有效的联系电话（手机 / 座机 / 短号 / 国际号码）', true);
                            phoneEl.focus();
                            return;
                        }
                        try {
                            const res = await apiPost('api/contacts.php', { name, phone });
                            closeModal();
                            selectContact(res.contact);
                            toast('已新增联系人');
                        } catch (err) {
                            if (err.code === 'PHONE_EXISTS') {
                                const old = err.data.existing;
                                const useOld = await confirmCustom(
                                    `该手机号已关联联系人「${old.name}」，是否沿用已有档案？`,
                                    '沿用已有联系人',
                                    false
                                );
                                if (useOld) {
                                    closeModal();
                                    selectContact(old);
                                    toast('已选用已有联系人');
                                } else {
                                    phoneEl.focus();
                                }
                            } else {
                                toast(err.message, true);
                                phoneEl.focus();
                            }
                        }
                    }
                },
            });
        }

        nameInput.addEventListener('input', () => {
            selected = false;
            contact = null;
            renderChip();
            scheduleQuery();
        });

        nameInput.addEventListener('focus', () => {
            if (!selected && items.length) renderList();
        });

        nameInput.addEventListener('keydown', async (e) => {
            const total = items.length + 1; // 末尾固定「新增联系人」项
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                if (!suggestList.hidden && total > 1) {
                    active = (active + 1) % total;
                    renderList();
                }
                return;
            }
            if (e.key === 'ArrowUp') {
                e.preventDefault();
                if (!suggestList.hidden && total > 1) {
                    active = (active - 1 + total) % total;
                    renderList();
                }
                return;
            }
            if (e.key === 'Escape' && !suggestList.hidden) {
                e.preventDefault();
                e.stopPropagation();
                suggestList.hidden = true;
                return;
            }
            if (e.key !== 'Enter') return;

            e.preventDefault();
            if (!suggestList.hidden && items.length) {
                const pick = active >= 0 ? active : 0;
                if (pick === items.length) openNewContactModal(nameInput.value.trim());
                else selectContact(items[pick]);
                return;
            }
            // 防抖或请求尚未完成时，先同步完成查询再判定，避免误判为「无匹配」
            const found = await flushQuery();
            if (found.length > 0) {
                active = 0;
                renderList();
            } else {
                openNewContactModal(nameInput.value.trim());
            }
        });

        changeBtn.addEventListener('click', () => {
            contact = null;
            selected = false;
            nameInput.value = '';
            renderChip();
            renderList();
            nameInput.focus();
        });

        renderChip();
        return {
            getContact: () => contact,
            setContact(c) {
                contact = c ? { ...c } : null;
                selected = Boolean(c);
                nameInput.value = c ? c.name : '';
                renderChip();
            },
        };
    }

    // ---------- 登记还款：先选联系人，再按单据数量决定默认或弹窗 ----------

    function openLoanPicker(loans, onPicked) {
        let active = 0;
        openModal({
            title: `选择单据（共 ${loans.length} 张未结清）`,
            bodyHtml: `<div class="picker-list" data-picker-list>
                ${loans.map((l, i) => `
                    <button type="button" class="picker-item${i === 0 ? ' active' : ''}" data-idx="${i}">
                        <div class="picker-head">
                            <span class="picker-tag ${l.direction === 'OUT' ? 'out' : 'in'}">${l.direction === 'OUT' ? '借出' : '借入'}</span>
                            <b>${esc(l.loan_no)}</b>
                            <span class="picker-balance">剩余 ${fmt(l.balance_cents)}</span>
                        </div>
                        <div class="picker-meta">总额 ${fmt(l.amount_cents)} · 到期 ${esc(l.due_date)} · ${statusOf(l).text}</div>
                    </button>`).join('')}
            </div>`,
            footHtml: `<button type="button" class="btn btn-ghost" data-cancel>取消</button>`,
            onMount(mask, closeModal) {
                const items = $$('.picker-item', mask);
                const paint = () => {
                    items.forEach((el, i) => el.classList.toggle('active', i === active));
                    if (items[active]) items[active].scrollIntoView({ block: 'nearest' });
                };
                const pick = (i) => {
                    closeModal();
                    onPicked(loans[i]);
                };
                items.forEach((el, i) => {
                    el.addEventListener('click', () => pick(i));
                    el.addEventListener('mouseenter', () => { active = i; paint(); });
                });
                $('[data-cancel]', mask).addEventListener('click', closeModal);
                $('[data-picker-list]', mask).addEventListener('keydown', (e) => {
                    if (e.key === 'ArrowDown') { e.preventDefault(); active = (active + 1) % loans.length; paint(); }
                    else if (e.key === 'ArrowUp') { e.preventDefault(); active = (active - 1 + loans.length) % loans.length; paint(); }
                    else if (e.key === 'Enter') { e.preventDefault(); pick(active); }
                });
                items[0]?.focus();
            },
        });
    }

    function setupRepaymentContactSuggest(form, onPicked) {
        const input = $('[name="contact_search"]', form);
        const list = $('[data-contact-suggest]', form);
        const chip = $('[data-contact-chip]', form);
        const chipPhone = $('[data-chip-phone]', form);
        const changeBtn = $('[data-change-contact]', form);

        let items = [];
        let active = -1;
        let timer = null;
        let inflight = null;
        let seq = 0;
        let chosen = null;

        function renderChip() {
            if (!chosen) { chip.hidden = true; return; }
            chipPhone.textContent = chosen.phone;
            chip.hidden = false;
        }

        function renderList() {
            if (chosen || !input.value.trim() || !items.length) {
                list.hidden = true;
                list.innerHTML = '';
                return;
            }
            list.innerHTML = items.map((it, i) =>
                `<div class="suggest-item${i === active ? ' active' : ''}" data-idx="${i}">
                    ${esc(it.name)}<span class="s-phone">${esc(it.phone)}</span>
                 </div>`
            ).join('');
            list.hidden = false;
            $$('.suggest-item', list).forEach((el) => {
                el.addEventListener('mousedown', (e) => {
                    e.preventDefault();
                    selectContact(items[Number(el.dataset.idx)]);
                });
            });
            if (active >= 0) {
                const node = $(`.suggest-item[data-idx="${active}"]`, list);
                if (node) node.scrollIntoView({ block: 'nearest' });
            }
        }

        function fetchSuggest(q) {
            const my = ++seq;
            const url = 'api/contacts.php?has_open=1&q=' + encodeURIComponent(q);
            return apiGet(url).then((res) => {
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

        async function resolveLoans(c) {
            try {
                const res = await apiGet('api/loans.php?contact_id=' + c.id);
                const loans = res.items || [];
                if (!loans.length) {
                    toast('该联系人暂无未结清单据', true);
                    reset();
                    return;
                }
                if (loans.length === 1) {
                    onPicked(loans[0]);
                } else {
                    openLoanPicker(loans, onPicked);
                }
            } catch (err) {
                toast(err.message, true);
            }
        }

        function selectContact(c) {
            chosen = c;
            items = [];
            active = -1;
            input.value = `${c.name} · ${c.phone}`;
            renderList();
            renderChip();
            resolveLoans(c);
        }

        function reset() {
            chosen = null;
            items = [];
            active = -1;
            input.value = '';
            renderChip();
            renderList();
        }

        input.addEventListener('input', () => {
            chosen = null;
            renderChip();
            scheduleQuery();
        });
        input.addEventListener('focus', () => { if (!chosen && items.length) renderList(); });
        input.addEventListener('keydown', async (e) => {
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                if (!list.hidden && items.length) { active = (active + 1) % items.length; renderList(); }
                return;
            }
            if (e.key === 'ArrowUp') {
                e.preventDefault();
                if (!list.hidden && items.length) { active = (active - 1 + items.length) % items.length; renderList(); }
                return;
            }
            if (e.key === 'Escape' && !list.hidden) {
                e.preventDefault();
                e.stopPropagation();
                list.hidden = true;
                return;
            }
            if (e.key !== 'Enter') return;
            e.preventDefault();
            if (!list.hidden && items.length) { selectContact(items[active >= 0 ? active : 0]); return; }
            const found = await flushQuery();
            if (found.length > 0) { active = 0; renderList(); }
            else toast('未找到有未结清单据的联系人', true);
        });
        changeBtn.addEventListener('click', () => {
            reset();
            input.focus();
        });

        renderChip();
        return {
            getContact: () => chosen,
            pickAgain: () => { if (chosen) resolveLoans(chosen); },
        };
    }

    // ---------- 首页渲染 ----------

    function renderHome() {
        const s = state.summary;
        $('#sum-out').textContent = fmt(s.OUT.balance_cents);
        $('#sum-out-count').textContent = `共 ${s.OUT.open_count} 笔借出`;
        $('#sum-in').textContent = fmt(s.IN.balance_cents);
        $('#sum-in-count').textContent = `共 ${s.IN.open_count} 笔借入`;

        const box = $('#list-all');
        const groups = state.groups || [];
        if (!groups.length) {
            box.innerHTML = '<div class="list-empty">暂无借贷记录</div>';
            return;
        }
        box.innerHTML = groups.map((g) => {
            const isOut = g.direction === 'OUT';
            const st = statusOf({
                balance_cents: g.balance_cents,
                due_date: g.next_due_date,
                due_status: g.due_status,
                due_days: g.due_days,
            });
            const paidLabel = isOut ? '已收' : '已还';
            const restLabel = isOut ? '待收' : '待还';
            const settled = Number(g.balance_cents) <= 0;
            return `<article class="list-item ${isOut ? 'dir-out' : 'dir-in'}"
                              data-contact-id="${g.contact_id}" data-direction="${g.direction}">
                <div class="item-main">
                    <div class="item-head">
                        <div class="item-name">${esc(g.contact_name)}<span class="item-phone">${esc(g.contact_phone)}</span></div>
                        <span class="dir-tag ${isOut ? 'out' : 'in'}">${isOut ? '借出' : '借入'}</span>
                    </div>
                    <div class="item-line">
                        <span>总额：<b>${fmt(g.amount_cents)}</b></span>
                        <span>${paidLabel}：<b>${fmt(g.paid_cents)}</b></span>
                        <span>最近：<b>${esc(g.last_activity_date)}</b></span>
                    </div>
                    <div class="item-foot">
                        <span class="item-status ${st.cls}">${st.text}</span>
                        <span class="item-count">共 ${g.loan_count} 笔单据</span>
                    </div>
                </div>
                <div class="item-amount-box">
                    <div class="item-amount-label">${settled ? '已结清' : restLabel}</div>
                    <div class="item-amount${settled ? ' settled' : ''}">${fmt(g.balance_cents)}</div>
                </div>
            </article>`;
        }).join('');
        $$('.list-item', box).forEach((el) => {
            el.addEventListener('click', () => openContactLoansModal(
                Number(el.dataset.contactId), el.dataset.direction
            ));
        });
        if (state.has_more) {
            box.insertAdjacentHTML('beforeend', '<button type="button" class="load-more" data-load-more>加载更多</button>');
            $('[data-load-more]', box).addEventListener('click', async (e) => {
                const btn = e.currentTarget;
                btn.disabled = true;
                btn.textContent = '加载中…';
                try {
                    await loadAll(Number(state.page || 1) + 1, true);
                } catch (err) {
                    toast(err.message, true);
                    btn.disabled = false;
                    btn.textContent = '加载更多';
                }
            });
        }
    }

    function openContactLoansModal(contactId, direction) {
        const loans = state.loans.filter((l) => Number(l.contact_id) === contactId && l.direction === direction);
        if (!loans.length) return;
        if (loans.length === 1) { openDetail(loans[0].id); return; }
        const isOut = direction === 'OUT';
        openModal({
            title: `${loans[0].contact_name} · ${isOut ? '借出' : '借入'}单据（共 ${loans.length} 笔）`,
            wide: true,
            bodyHtml: `<div class="picker-list" data-loan-picker>
                ${loans.map((l) => {
                    const st = statusOf(l);
                    return `<button type="button" class="picker-item ${isOut ? 'dir-out' : 'dir-in'}" data-loan-id="${l.id}">
                        <div class="picker-head">
                            <b>${esc(l.loan_no)}</b>
                            <span class="picker-balance">${fmt(l.balance_cents)}</span>
                        </div>
                        <div class="picker-meta">总额 ${fmt(l.amount_cents)} · ${isOut ? '已收' : '已还'} ${fmt(l.paid_cents)} · ${esc(payMethodText(l))} · 借款 ${esc(l.borrow_date)} · 到期 ${esc(l.due_date)} · ${st.text}</div>
                    </button>`;
                }).join('')}
            </div>`,
            footHtml: `<button type="button" class="btn btn-ghost" data-cancel>关闭</button>`,
            onMount(mask, closeModal) {
                $('[data-cancel]', mask).addEventListener('click', closeModal);
                $$('[data-loan-id]', mask).forEach((btn) => {
                    btn.addEventListener('click', () => {
                        closeModal();
                        openDetail(Number(btn.dataset.loanId));
                    });
                });
            },
        });
    }

    async function loadAll(page = 1, append = false) {
        const data = await apiGet(`api/loans.php?page=${page}&page_size=20`);
        if (append) {
            state.groups = [...(state.groups || []), ...(data.groups || [])];
            state.loans = [...(state.loans || []), ...(data.loans || [])];
            state.summary = data.summary;
            state.page = data.page;
            state.page_size = data.page_size;
            state.total_groups = data.total_groups;
            state.has_more = data.has_more;
        } else {
            state = data;
        }
        renderHome();
    }

    // ---------- 单据表单（新增/编辑借出、借入） ----------

    function openLoanForm(direction, loan = null) {
        const isOut = direction === 'OUT';
        const title = `${loan ? '编辑' : '新增'}${isOut ? '借出' : '借入'}`;
        const contact = loan ? { id: loan.contact_id, name: loan.contact_name, phone: loan.contact_phone } : null;

        openModal({
            title,
            bodyHtml: `
                <form id="loan-form" novalidate>
                    <div class="form-row">
                        <label>对方姓名<span class="req">*</span></label>
                        <div class="suggest-wrap">
                            <input class="form-control" name="contact_name" data-field="1" data-enter-custom="1"
                                   autocomplete="off" placeholder="输入姓名或手机号联想"
                                   value="${esc(contact ? contact.name : '')}">
                            <div class="suggest-list" data-suggest-list hidden></div>
                        </div>
                        <div class="contact-chip" data-contact-chip hidden>
                            <span>手机号：<b data-chip-phone></b></span>
                            <button type="button" class="link-btn" data-change-contact>更换联系人</button>
                        </div>
                        <div class="form-hint">同名按手机号区分；↑↓ 选择、回车确认，末尾可直接新增；无匹配按回车新增</div>
                    </div>
                    <div class="form-row">
                        <label>${isOut ? '借出' : '借入'}金额（元）<span class="req">*</span></label>
                        <input class="form-control" name="amount" data-field="2" inputmode="decimal"
                               placeholder="0.00" value="${loan ? (loan.amount_cents / 100).toFixed(2) : ''}">
                    </div>
                    <div class="form-row">
                        <label>${isOut ? '借出' : '借入'}支付方式<span class="req">*</span></label>
                        <select class="form-control" name="pay_method" data-field="3">
                            ${payMethodOptions(loan ? loan.pay_method : '')}
                        </select>
                    </div>
                    <div class="form-row" data-pay-note-row hidden>
                        <label>支付方式说明<span class="req">*</span></label>
                        <input class="form-control" name="pay_method_note" data-field="3b" maxlength="50"
                               placeholder="如：建行尾号 8821、单位食堂代付"
                               value="${esc(loan ? (loan.pay_method_note || '') : '')}">
                    </div>
                    <div class="form-row">
                        <label>借款日期<span class="req">*</span></label>
                        <input class="form-control" type="date" name="borrow_date" data-field="4"
                               value="${loan ? loan.borrow_date : today()}">
                    </div>
                    <div class="form-row">
                        <label>约定最终到期日<span class="req">*</span></label>
                        <input class="form-control" type="date" name="due_date" data-field="5"
                               value="${loan ? loan.due_date : addDays(30)}">
                    </div>
                    <div class="form-row">
                        <label>备注</label>
                        <textarea class="form-control" name="note" data-field="6" maxlength="500"
                                  placeholder="可留空（Shift+Enter 换行）">${esc(loan ? loan.note : '')}</textarea>
                    </div>
                </form>`,
            footHtml: `<button type="button" class="btn btn-ghost" data-cancel>取消</button>
                       <button type="submit" form="loan-form" class="btn btn-primary" data-save>保存</button>`,
            onMount(mask, closeModal) {
                const form = $('form', mask);
                const suggest = setupContactSuggest(form, contact);
                const paySel = $('[name="pay_method"]', form);
                const payNoteRow = $('[data-pay-note-row]', form);
                const payNoteInput = $('[name="pay_method_note"]', form);
                const syncPayNote = () => {
                    const show = paySel.value === '其他';
                    payNoteRow.hidden = !show;
                    if (!show) payNoteInput.value = '';
                    if (show) payNoteInput.focus();
                };
                paySel.addEventListener('change', syncPayNote);
                if (paySel.value === '其他') { payNoteRow.hidden = false; }
                $('[data-cancel]', mask).addEventListener('click', closeModal);

                bindEnterFlow(form, submitLoan);
                $('[name="contact_name"]', form).focus();

                async function submitLoan() {
                    const c = suggest.getContact();
                    if (!c || !c.id) {
                        toast('请先通过联想选择或新增联系人', true);
                        $('[name="contact_name"]', form).focus();
                        return;
                    }
                    const amountCents = yuanToCents($('[name="amount"]', form).value);
                    if (!Number.isFinite(amountCents)) {
                        toast('请填写正确的金额（最多两位小数）', true);
                        $('[name="amount"]', form).focus();
                        return;
                    }
                    const payMethod = paySel.value;
                    const payMethodNote = payNoteInput.value.trim();
                    if (!payMethod) {
                        toast('请选择支付方式', true);
                        paySel.focus();
                        return;
                    }
                    if (payMethod === '其他' && !payMethodNote) {
                        toast('选择「其他」时请填写支付方式说明', true);
                        payNoteInput.focus();
                        return;
                    }
                    const payload = {
                        contact_id: c.id,
                        amount_cents: amountCents,
                        pay_method: payMethod,
                        pay_method_note: payMethodNote,
                        borrow_date: $('[name="borrow_date"]', form).value,
                        due_date: $('[name="due_date"]', form).value,
                        note: $('[name="note"]', form).value.trim(),
                    };
                    try {
                        if (loan) {
                            await apiPost('api/loans.php', { action: 'update', id: loan.id, ...payload });
                            toast('已保存修改');
                        } else {
                            await apiPost('api/loans.php', { action: 'create', direction, ...payload });
                            toast(isOut ? '已新增借出记录' : '已新增借入记录');
                        }
                        closeModal();
                        await loadAll();
                    } catch (err) {
                        toast(err.message, true);
                    }
                }
            },
        });
    }

    // ---------- 还款表单（登记/编辑还款） ----------

    function openRepaymentForm(options = {}) {
        const { loan = null, repayment = null } = options;
        const editing = Boolean(repayment);
        const needSearch = !editing && !loan;
        const title = editing ? '编辑还款明细' : '登记还款';
        const fixedInfo = (l) => {
            const limit = editing ? l.balance_cents + repayment.amount_cents : l.balance_cents;
            const label = editing ? '可登记上限' : '剩余';
            return `<div class="contact-chip" style="margin:0 0 14px"><span>
                ${l.direction === 'OUT' ? '借出' : '借入'}｜${esc(l.contact_name)} ${esc(l.contact_phone)}｜${label} ${fmt(limit)}｜${esc(l.loan_no)}
            </span></div>`;
        };
        const searchHtml = needSearch ? `
            <div class="form-row">
                <label>对方姓名 / 手机号<span class="req">*</span></label>
                <div class="suggest-wrap">
                    <input class="form-control" name="contact_search" data-field="1" data-enter-custom="1"
                           autocomplete="off" placeholder="输入姓名或手机号联想联系人">
                    <div class="suggest-list" data-contact-suggest hidden></div>
                </div>
                <div class="contact-chip" data-contact-chip hidden>
                    <span>手机号：<b data-chip-phone></b></span>
                    <button type="button" class="link-btn" data-change-contact>更换联系人</button>
                </div>
                <div class="form-hint">↑↓ 选择、回车确认；仅 1 张单据自动选用，多张单据弹窗选择</div>
            </div>
            <div class="contact-chip" data-loan-chip hidden style="margin:0 0 14px">
                <span data-loan-chip-text></span>
                <button type="button" class="link-btn" data-change-loan>更换单据</button>
            </div>` : fixedInfo(loan);

        openModal({
            title,
            bodyHtml: `
                <form id="repay-form" novalidate>
                    ${searchHtml}
                    <div class="form-row">
                        <label data-repay-amount-label>${loan && loan.direction === 'OUT' ? '本次回款金额' : '本次还款金额'}（元）<span class="req">*</span></label>
                        <input class="form-control" name="amount" data-field="${needSearch ? '2' : '1'}" inputmode="decimal"
                               placeholder="0.00" value="${repayment ? (repayment.amount_cents / 100).toFixed(2) : ''}">
                    </div>
                    <div class="form-row">
                        <label data-repay-pay-label>${loan && loan.direction === 'OUT' ? '回款支付方式' : '还款支付方式'}<span class="req">*</span></label>
                        <select class="form-control" name="pay_method" data-field="${needSearch ? '3' : '2'}">
                            ${payMethodOptions(repayment ? repayment.pay_method : '')}
                        </select>
                    </div>
                    <div class="form-row" data-pay-note-row hidden>
                        <label>支付方式说明<span class="req">*</span></label>
                        <input class="form-control" name="pay_method_note" data-field="${needSearch ? '3b' : '2b'}" maxlength="50"
                               placeholder="如：建行尾号 8821、单位食堂代付"
                               value="${esc(repayment ? (repayment.pay_method_note || '') : '')}">
                    </div>
                    <div class="form-row">
                        <label data-repay-date-label>${loan && loan.direction === 'OUT' ? '回款日期' : '还款日期'}<span class="req">*</span></label>
                        <input class="form-control" type="date" name="repay_date" data-field="${needSearch ? '4' : '3'}"
                               value="${repayment ? repayment.repay_date : today()}">
                    </div>
                    <div class="form-row">
                        <label>备注</label>
                        <textarea class="form-control" name="note" data-field="${needSearch ? '5' : '4'}" maxlength="500"
                                  placeholder="可留空（Shift+Enter 换行）">${esc(repayment ? repayment.note : '')}</textarea>
                    </div>
                </form>`,
            footHtml: `<button type="button" class="btn btn-ghost" data-cancel>取消</button>
                       <button type="submit" form="repay-form" class="btn btn-primary" data-save>保存</button>`,
            onMount(mask, closeModal) {
                const form = $('form', mask);
                const paySel = $('[name="pay_method"]', form);
                const payNoteRow = $('[data-pay-note-row]', form);
                const payNoteInput = $('[name="pay_method_note"]', form);
                const syncPayNote = () => {
                    const show = paySel.value === '其他';
                    payNoteRow.hidden = !show;
                    if (!show) payNoteInput.value = '';
                    if (show) payNoteInput.focus();
                };
                paySel.addEventListener('change', syncPayNote);
                if (paySel.value === '其他') { payNoteRow.hidden = false; }
                $('[data-cancel]', mask).addEventListener('click', closeModal);
                let chosenLoan = null;
                const contactSuggest = needSearch ? setupRepaymentContactSuggest(form, (l) => {
                    chosenLoan = l;
                    const isOut = l.direction === 'OUT';
                    $('[data-repay-amount-label]', form).innerHTML = `${isOut ? '本次回款金额' : '本次还款金额'}（元）<span class="req">*</span>`;
                    $('[data-repay-pay-label]', form).innerHTML = `${isOut ? '回款支付方式' : '还款支付方式'}<span class="req">*</span>`;
                    $('[data-repay-date-label]', form).innerHTML = `${isOut ? '回款日期' : '还款日期'}<span class="req">*</span>`;
                    $('[data-loan-chip-text]', form).textContent =
                        `${isOut ? '借出' : '借入'}｜剩余 ${fmt(l.balance_cents)}｜${l.loan_no}｜到期 ${l.due_date}`;
                    $('[data-loan-chip]', form).hidden = false;
                    $('[name="amount"]', form).focus();
                }) : null;
                $('[data-change-loan]', form)?.addEventListener('click', () => {
                    chosenLoan = null;
                    $('[data-loan-chip]', form).hidden = true;
                    contactSuggest.pickAgain();
                });
                bindEnterFlow(form, submitRepay);
                (needSearch ? $('[name="contact_search"]', form) : $('[name="amount"]', form)).focus();

                async function submitRepay() {
                    const target = needSearch ? chosenLoan : loan;
                    if (!target) {
                        toast('请先选择联系人与单据', true);
                        $('[name="contact_search"]', form).focus();
                        return;
                    }
                    const amountCents = yuanToCents($('[name="amount"]', form).value);
                    if (!Number.isFinite(amountCents)) {
                        toast('请填写正确的金额（最多两位小数）', true);
                        $('[name="amount"]', form).focus();
                        return;
                    }
                    const payMethod = paySel.value;
                    const payMethodNote = payNoteInput.value.trim();
                    if (!payMethod) {
                        toast('请选择支付方式', true);
                        paySel.focus();
                        return;
                    }
                    if (payMethod === '其他' && !payMethodNote) {
                        toast('选择「其他」时请填写支付方式说明', true);
                        payNoteInput.focus();
                        return;
                    }
                    const payload = {
                        amount_cents: amountCents,
                        pay_method: payMethod,
                        pay_method_note: payMethodNote,
                        repay_date: $('[name="repay_date"]', form).value,
                        note: $('[name="note"]', form).value.trim(),
                    };
                    try {
                        if (editing) {
                            await apiPost('api/loans.php', { action: 'update_repayment', id: repayment.id, ...payload });
                            toast('已保存还款明细');
                        } else {
                            await apiPost('api/loans.php', { action: 'add_repayment', loan_id: target.id, ...payload });
                            toast('已登记还款');
                        }
                        closeModal();
                        await loadAll();
                        if (typeof options.afterSuccess === 'function') await options.afterSuccess();
                    } catch (err) {
                        toast(err.message, true);
                    }
                }
            },
        });
    }

    // ---------- 详情弹窗 ----------

    async function openDetail(id) {
        let data;
        try {
            data = await apiGet('api/loans.php?id=' + id);
        } catch (err) {
            toast(err.message, true);
            return;
        }
        const l = data.loan;
        const reps = data.repayments;
        const isOut = l.direction === 'OUT';
        const st = statusOf(l);
        const paidLabel = isOut ? '已收回' : '已归还';
        const restLabel = isOut ? '剩余待收' : '剩余待还';
        const repayTitle = isOut ? '回款' : '还款';

        openModal({
            title: isOut ? '借出详情' : '借入详情',
            wide: true,
            bodyHtml: `
                <div class="detail-meta ${isOut ? 'dir-out' : 'dir-in'}">
                    <div><span>对方</span><b>${esc(l.contact_name)} ${esc(l.contact_phone)}</b></div>
                    <div><span>单据编号</span><b>${esc(l.loan_no)}</b></div>
                    <div><span>总额</span><b>${fmt(l.amount_cents)}</b></div>
                    <div><span>${paidLabel}</span><b>${fmt(l.paid_cents)}</b></div>
                    <div><span>${restLabel}</span><b class="detail-balance${Number(l.balance_cents) <= 0 ? ' settled' : ''}">${fmt(l.balance_cents)}</b></div>
                    <div><span>状态</span><b class="item-status ${st.cls}" style="margin:0">${st.text}</b></div>
                    <div><span>借款日期</span><b>${esc(l.borrow_date)}</b></div>
                    <div><span>约定最终到期日</span><b>${esc(l.due_date)}</b></div>
                    <div><span>${isOut ? '借出' : '借入'}支付方式</span><b>${esc(payMethodText(l))}</b></div>
                </div>
                ${l.note ? `<div class="form-hint" style="margin-bottom:10px">备注：${esc(l.note)}</div>` : ''}
                <div class="section-title">${repayTitle}明细（共 ${reps.length} 笔）</div>
                <div class="table-wrap">
                    <table class="detail-table">
                        <thead><tr><th>${repayTitle}日期</th><th>金额</th><th>支付方式</th><th>备注</th><th>操作</th></tr></thead>
                        <tbody>
                            ${reps.length ? reps.map((r) => `<tr>
                                <td>${esc(r.repay_date)}</td>
                                <td class="num">${fmt(r.amount_cents)}</td>
                                <td>${esc(payMethodText(r))}</td>
                                <td>${esc(r.note || '—')}</td>
                                <td>
                                    <button type="button" class="mini-btn" data-edit-rep="${r.id}">编辑</button>
                                    <button type="button" class="mini-btn danger" data-del-rep="${r.id}">删除</button>
                                </td>
                            </tr>`).join('') : '<tr><td colspan="5" style="color:var(--muted)">暂无明细</td></tr>'}
                        </tbody>
                    </table>
                </div>`,
            footHtml: `
                <button type="button" class="btn btn-danger" data-del-loan>删除单据</button>
                <button type="button" class="btn btn-ghost" data-edit-loan>编辑单据</button>
                <button type="button" class="btn btn-primary" data-add-rep${Number(l.balance_cents) <= 0 ? ' disabled' : ''}>新增${repayTitle}</button>`,
            onMount(mask, closeModal) {
                $('[data-add-rep]', mask).addEventListener('click', () => {
                    openRepaymentForm({
                        loan: l,
                        afterSuccess: async () => { closeModal(); await openDetail(id); },
                    });
                });
                $('[data-edit-loan]', mask).addEventListener('click', () => {
                    closeModal();
                    openLoanForm(l.direction, l);
                });
                $('[data-del-loan]', mask).addEventListener('click', async () => {
                    const ok = await confirmCustom('确认删除本条借贷记录，所有分期明细一并清除？');
                    if (!ok) return;
                    try {
                        await apiPost('api/loans.php', { action: 'delete_loan', id: l.id });
                        closeModal();
                        await loadAll();
                        toast('已删除单据');
                    } catch (err) { toast(err.message, true); }
                });
                $$('[data-edit-rep]', mask).forEach((btn) => {
                    btn.addEventListener('click', () => {
                        const rep = reps.find((r) => r.id === Number(btn.dataset.editRep));
                        if (rep) openRepaymentForm({
                            loan: l,
                            repayment: rep,
                            afterSuccess: async () => { closeModal(); await openDetail(id); },
                        });
                    });
                });
                $$('[data-del-rep]', mask).forEach((btn) => {
                    btn.addEventListener('click', async () => {
                        const ok = await confirmCustom('确认删除这笔还款记录？');
                        if (!ok) return;
                        try {
                            await apiPost('api/loans.php', { action: 'delete_repayment', id: Number(btn.dataset.delRep) });
                            await loadAll();
                            closeModal();
                            await openDetail(id);
                            toast('已删除还款明细');
                        } catch (err) { toast(err.message, true); }
                    });
                });
            },
        });
    }

    // ---------- 悬浮菜单与全局事件 ----------

    window.AppUI = {
        apiGet, apiPost, esc, fmt, toast, openModal, confirmCustom, bindEnterFlow, loadAll,
        payMethodText, validPhone,
    };

    window.AuthGuard.ready.then((status) => {
        if (status !== 'OK') return;
        $('#btn-logout')?.addEventListener('click', () => window.AuthGuard.logout());
        $('#btn-pay-stats')?.addEventListener('click', () => window.AppUI?.openPayStats?.());
        loadAll().catch((err) => toast(err.message, true));
    });

    const fab = $('#fab');
    const fabMenu = $('#fab-menu');
    const toggleFab = (show) => {
        fabMenu.hidden = !show;
        fab.setAttribute('aria-expanded', String(show));
    };
    fab.addEventListener('click', () => toggleFab(fabMenu.hidden));
    $$('.fab-item').forEach((btn) => {
        btn.addEventListener('click', () => {
            toggleFab(false);
            const act = btn.dataset.action;
            if (act === 'new-out') openLoanForm('OUT');
            else if (act === 'new-in') openLoanForm('IN');
            else if (act === 'new-repayment') openRepaymentForm();
            else if (act === 'detail-search') location.href = 'search.php';
        });
    });
    document.addEventListener('click', (e) => {
        if (!$('#fab-wrap').contains(e.target)) toggleFab(false);
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && modalStack.length) closeTopModal();
    });
})();
