(() => {
    'use strict';

    const meta = document.querySelector('meta[name="csrf-token"]');
    let csrf = meta ? meta.content : '';
    let status = 'LOADING';

    const gate = document.createElement('div');
    gate.className = 'auth-gate';
    gate.id = 'auth-gate';
    gate.hidden = true;
    gate.innerHTML = `
        <div class="auth-card">
            <div class="auth-logo">账</div>
            <h2 class="auth-title" data-title>访问验证</h2>
            <p class="auth-desc" data-desc></p>
            <form class="auth-form" novalidate>
                <div class="auth-field">
                    <label for="auth-pass" data-pass-label>访问口令</label>
                    <input id="auth-pass" class="auth-input" type="password" autocomplete="current-password" placeholder="请输入访问口令">
                </div>
                <div class="auth-field" data-confirm-wrap hidden>
                    <label for="auth-confirm">确认口令</label>
                    <input id="auth-confirm" class="auth-input" type="password" autocomplete="new-password" placeholder="再次输入口令">
                </div>
                <button type="submit" class="auth-submit" data-submit>确定</button>
                <div class="auth-msg" data-msg aria-live="polite"></div>
            </form>
        </div>`;
    document.body.appendChild(gate);

    const passInput = gate.querySelector('#auth-pass');
    const confirmWrap = gate.querySelector('[data-confirm-wrap]');
    const confirmInput = gate.querySelector('#auth-confirm');
    const msgEl = gate.querySelector('[data-msg]');
    const submitBtn = gate.querySelector('[data-submit]');
    const form = gate.querySelector('.auth-form');

    function lock(mode, message = '') {
        status = mode;
        document.body.classList.add('auth-locked');
        gate.hidden = false;
        const isSetup = mode === 'SETUP';
        gate.querySelector('[data-title]').textContent = isSetup ? '首次使用 · 设置访问口令' : '访问验证';
        gate.querySelector('[data-desc]').textContent = isSetup
            ? '本机台账包含姓名、手机号与借贷明细，请设置 6 位以上口令后使用。口令保存在本地数据库中。'
            : '请输入访问口令以查看和编辑借贷台账。';
        gate.querySelector('[data-pass-label]').textContent = isSetup ? '设置访问口令' : '访问口令';
        confirmWrap.hidden = !isSetup;
        submitBtn.textContent = isSetup ? '设置并进入' : '进入';
        msgEl.textContent = message;
        passInput.value = '';
        confirmInput.value = '';
        passInput.autocomplete = isSetup ? 'new-password' : 'current-password';
        passInput.focus();
    }

    function unlock() {
        status = 'OK';
        gate.hidden = true;
        document.body.classList.remove('auth-locked');
    }

    // 表单键盘顺序：口令 → 确认口令（首次设置）→ 保存按钮
    form.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        const fields = [passInput, ...(confirmWrap.hidden ? [] : [confirmInput]), submitBtn];
        const idx = fields.indexOf(document.activeElement);
        if (idx >= 0 && idx < fields.length - 1) {
            fields[idx + 1].focus();
        } else {
            form.requestSubmit();
        }
    });

    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        msgEl.textContent = '';
        const password = passInput.value;
        const action = status === 'SETUP' ? 'setup' : 'login';
        if (!password) {
            msgEl.textContent = '请输入访问口令';
            passInput.focus();
            return;
        }
        if (action === 'setup' && password !== confirmInput.value) {
            msgEl.textContent = '两次输入的口令不一致';
            confirmInput.focus();
            return;
        }
        submitBtn.disabled = true;
        try {
            const res = await fetch('api/auth.php', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'X-CSRF-Token': csrf },
                credentials: 'same-origin',
                body: JSON.stringify({ action, password }),
            });
            const data = await res.json().catch(() => ({ ok: false, error: '服务器响应异常' }));
            if (!res.ok || !data.ok) {
                msgEl.textContent = data.error || '验证失败';
                if (data.csrf) csrf = data.csrf;
                passInput.focus();
                return;
            }
            location.reload();
        } catch {
            msgEl.textContent = '网络异常，请重试';
        } finally {
            submitBtn.disabled = false;
        }
    });

    const ready = (async () => {
        try {
            const res = await fetch('api/auth.php', { credentials: 'same-origin', headers: { 'Accept': 'application/json' } });
            const data = await res.json();
            if (data.csrf) csrf = data.csrf;
            if (data.status === 'OK') {
                unlock();
            } else {
                lock(data.status === 'SETUP' ? 'SETUP' : 'LOGIN');
            }
        } catch {
            lock('LOGIN', '无法连接服务，请刷新重试');
        }
        return status;
    })();

    window.AuthGuard = {
        ready,
        isReady: () => status === 'OK',
        getCsrf: () => csrf,
        showLogin: (message = '') => lock('LOGIN', message),
        async logout() {
            const res = await fetch('api/auth.php', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'X-CSRF-Token': csrf },
                credentials: 'same-origin',
                body: JSON.stringify({ action: 'logout' }),
            });
            const data = await res.json().catch(() => ({ ok: false }));
            if (data.csrf) csrf = data.csrf;
            lock('LOGIN', '已退出登录');
        },
    };
})();
