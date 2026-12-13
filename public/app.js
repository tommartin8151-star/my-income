let currentUser = null;
let currentView = 'auth';
let deferredInstallPrompt = null;
let adminDataCache = null;
const watchedTaskIds = new Set();
const activeWatchTimers = {};

const ALL_VIEWS = ['auth', 'dashboard', 'wallet', 'deposit', 'withdraw', 'tasks', 'referrals', 'history', 'admin'];

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
});

window.addEventListener('appinstalled', () => {
  deferredInstallPrompt = null;
  document.getElementById('install-app-btn')?.classList.add('hidden');
  document.getElementById('auth-install-card')?.classList.add('hidden');
  showToast('My Income app installed!');
});

async function triggerInstallApp() {
  if (deferredInstallPrompt) {
    deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    return;
  }
  showToast('Tap browser menu (⋮) and choose "Install app" or "Add to Home screen".');
}

function escapeHtml(str) {
  return String(str ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function safeHttpUrl(url) {
  const s = String(url || '').trim();
  return /^https?:\/\/.+/i.test(s) ? s : '';
}

function getYouTubeEmbedUrl(url) {
  const clean = safeHttpUrl(url);
  if (!clean) return '';
  try {
    const u = new URL(clean);
    let vid = '';
    if (u.hostname.includes('youtu.be')) vid = u.pathname.replace('/', '').split('/')[0];
    else if (u.hostname.includes('youtube.com')) {
      if (u.pathname.startsWith('/shorts/')) vid = u.pathname.split('/shorts/')[1].split('/')[0];
      else if (u.pathname.startsWith('/embed/')) vid = u.pathname.split('/embed/')[1].split('/')[0];
      else vid = u.searchParams.get('v') || '';
    }
    return /^[a-zA-Z0-9_-]{6,20}$/.test(vid) ? `https://www.youtube.com/embed/${vid}?rel=0` : '';
  } catch {
    return '';
  }
}

function formatMoney(val, currency = 'BDT') {
  const num = Number(val || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return currency === 'vUSDT' ? `${num} vUSDT` : `${num} BDT ৳`;
}

function formatDateTime(str) {
  if (!str) return '-';
  const m = String(str).match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
  if (!m) return escapeHtml(str);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const dy = m[3], mo = months[Number(m[2]) - 1] || m[2], yr = m[1];
  let hr = Number(m[4]);
  const ampm = hr >= 12 ? 'PM' : 'AM';
  hr = hr % 12 || 12;
  return `${dy} ${mo} ${yr}, ${String(hr).padStart(2, '0')}:${m[5]} ${ampm}`;
}

function formatRemaining(ms) {
  const totalMin = Math.max(1, Math.ceil(Number(ms || 0) / 60000));
  return `${Math.floor(totalMin / 60)}h ${totalMin % 60}m`;
}

function formatDaysHours(ms) {
  const totalHrs = Math.max(1, Math.ceil(Number(ms || 0) / 3600000));
  const days = Math.floor(totalHrs / 24);
  return days > 0 ? `${days}d ${totalHrs % 24}h` : `${totalHrs}h`;
}

function showToast(message, type = 'success') {
  const container = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = `${type === 'error' ? 'bg-rose-600 text-white' : 'bg-slate-900 text-white'} pointer-events-auto px-4 py-3 rounded-xl shadow-lg text-sm font-medium transition-opacity duration-300`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; setTimeout(() => el.remove(), 300); }, 3200);
}

function copyText(text) {
  navigator.clipboard.writeText(text.trim());
  showToast('Copied to clipboard!');
}

function statusBadge(status) {
  const map = {
    WAITING_NUMBER: 'bg-sky-100 text-sky-800', NUMBER_SENT: 'bg-indigo-100 text-indigo-800',
    CODE_SENT: 'bg-indigo-100 text-indigo-800', PENDING: 'bg-amber-100 text-amber-800',
    APPROVED: 'bg-emerald-100 text-emerald-800', COMPLETED: 'bg-emerald-100 text-emerald-800',
    USED: 'bg-emerald-100 text-emerald-800', REJECTED: 'bg-rose-100 text-rose-800',
    LOCKED: 'bg-rose-100 text-rose-800', EXPIRED: 'bg-slate-200 text-slate-700'
  };
  return `<span class="text-[11px] font-bold px-2.5 py-0.5 rounded-full ${map[status] || 'bg-slate-100 text-slate-700'}">${escapeHtml(status)}</span>`;
}

async function api(url, options = {}) {
  const res = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...options });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

function toggleMobileMore(force) {
  const modal = document.getElementById('mobile-more-modal');
  const shouldShow = typeof force === 'boolean' ? force : modal.classList.contains('hidden');
  modal.classList.toggle('hidden', !shouldShow);
  modal.classList.toggle('flex', shouldShow);
}

function switchAuthTab(tab) {
  document.getElementById('login-form').classList.toggle('hidden', tab !== 'login');
  document.getElementById('register-form').classList.toggle('hidden', tab !== 'register');
  document.getElementById('forgot-box').classList.toggle('hidden', tab !== 'forgot');
  document.getElementById('tab-login').className = `flex-1 py-3 text-sm font-semibold border-b-2 ${tab === 'login' ? 'border-emerald-600 text-emerald-700' : 'border-transparent text-slate-500'}`;
  document.getElementById('tab-register').className = `flex-1 py-3 text-sm font-semibold border-b-2 ${tab === 'register' ? 'border-emerald-600 text-emerald-700' : 'border-transparent text-slate-500'}`;
}

function updateChromeVisibility(loggedIn) {
  document.getElementById('desktop-sidebar').classList.toggle('md:flex', loggedIn);
  document.getElementById('mobile-nav').classList.toggle('hidden', !loggedIn);
  document.getElementById('header-logout-btn').classList.toggle('hidden', !loggedIn);
  const pill = document.getElementById('header-balance-pill');
  pill.classList.toggle('hidden', !loggedIn);
  pill.classList.toggle('flex', loggedIn);
}

function highlightNav(view) {
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    const active = btn.dataset.nav === view;
    btn.classList.toggle('bg-emerald-50', active);
    btn.classList.toggle('text-emerald-700', active);
  });
  document.querySelectorAll('.m-nav-btn').forEach((btn) => {
    const active = btn.dataset.nav === view;
    btn.classList.toggle('text-emerald-600', active);
    btn.classList.toggle('text-slate-500', !active);
  });
}

async function navigateTo(view) {
  if (view !== 'auth' && view !== 'admin' && !currentUser) view = 'auth';
  currentView = view;
  ALL_VIEWS.forEach((v) => document.getElementById(`view-${v}`).classList.toggle('hidden', v !== view));
  highlightNav(view);

  if (view === 'dashboard') await loadDashboard();
  if (view === 'wallet') await loadWallet();
  if (view === 'deposit') await loadDepositPage();
  if (view === 'withdraw') await loadWithdrawPage();
  if (view === 'tasks') await loadTasks();
  if (view === 'referrals') await loadReferrals();
  if (view === 'history') await loadHistory();
  if (view === 'admin') await checkAdminState();
}

// ==================== AUTH & FORGOT PASSWORD ====================

async function handleLogin(e) {
  e.preventDefault();
  try {
    await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: document.getElementById('login-email').value, password: document.getElementById('login-password').value })
    });
    showToast('Welcome back!');
    await initSession();
  } catch (err) { showToast(err.message, 'error'); }
}

async function handleRegister(e) {
  e.preventDefault();
  try {
    await api('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        name: document.getElementById('reg-name').value, phone: document.getElementById('reg-phone').value,
        email: document.getElementById('reg-email').value, password: document.getElementById('reg-password').value,
        referralCode: document.getElementById('reg-referral').value
      })
    });
    showToast('Account created successfully!');
    await initSession();
  } catch (err) { showToast(err.message, 'error'); }
}

async function handleForgotRequest(e) {
  e.preventDefault();
  const email = document.getElementById('forgot-email').value.trim(), phone = document.getElementById('forgot-phone').value.trim();
  try {
    const res = await api('/api/auth/forgot-password', { method: 'POST', body: JSON.stringify({ email, phone }) });
    document.getElementById('reset-email').value = email;
    document.getElementById('forgot-wa-link').href = res.whatsappUrl;
    document.getElementById('forgot-wa-box').classList.remove('hidden');
    showToast(res.message);
  } catch (err) { showToast(err.message, 'error'); }
}

async function handleResetPassword(e) {
  e.preventDefault();
  const email = document.getElementById('reset-email').value.trim();
  try {
    const res = await api('/api/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({ email, code: document.getElementById('reset-code').value.trim(), newPassword: document.getElementById('reset-new-password').value })
    });
    showToast(res.message);
    document.getElementById('forgot-req-form').reset();
    document.getElementById('forgot-reset-form').reset();
    document.getElementById('forgot-wa-box').classList.add('hidden');
    document.getElementById('login-email').value = email;
    switchAuthTab('login');
  } catch (err) { showToast(err.message, 'error'); }
}

async function logoutUser() {
  await api('/api/auth/logout', { method: 'POST' });
  currentUser = null; updateChromeVisibility(false); navigateTo('auth'); showToast('Logged out.');
}

async function refreshUserSummary() {
  const data = await api('/api/me');
  currentUser = data.user;
  document.getElementById('header-balance-text').textContent = formatMoney(currentUser.earning_balance);
  return data;
}

async function initSession() {
  if (window.matchMedia('(display-mode: standalone)').matches) {
    document.getElementById('install-app-btn')?.classList.add('hidden');
    document.getElementById('auth-install-card')?.classList.add('hidden');
  }
  if (window.location.hash === '#admin') {
    updateChromeVisibility(false); await navigateTo('admin'); return;
  }
  try {
    await refreshUserSummary(); updateChromeVisibility(true); await navigateTo('dashboard');
  } catch {
    currentUser = null; updateChromeVisibility(false); await navigateTo('auth');
  }
}

window.addEventListener('hashchange', () => {
  if (window.location.hash === '#admin') { updateChromeVisibility(false); navigateTo('admin'); }
});

// ==================== DASHBOARD & WALLET ====================

async function loadDashboard() {
  const { user, notice } = await refreshUserSummary();
  document.getElementById('dash-name').textContent = user.name;
  document.getElementById('dash-balance').textContent = formatMoney(user.deposit_balance);
  document.getElementById('dash-earning-balance').textContent = formatMoney(user.earning_balance);
  document.getElementById('dash-sandbox-usdt').textContent = formatMoney(user.sandbox_usdt_balance, 'vUSDT');

  const noticeCard = document.getElementById('dash-notice-card');
  if (notice && notice.enabled && notice.body) {
    document.getElementById('dash-notice-title').textContent = `📢 ${notice.title || 'Notice'}`;
    document.getElementById('dash-notice-body').textContent = notice.body;
    noticeCard.classList.remove('hidden');
  } else {
    noticeCard.classList.add('hidden');
  }

  const { transactions } = await api('/api/transactions');
  const list = document.getElementById('dash-recent-list');
  if (!transactions.length) { list.innerHTML = '<p class="text-slate-400 text-sm">No transactions yet.</p>'; return; }
  list.innerHTML = transactions.slice(0, 5).map((t) => `
    <div class="flex items-center justify-between py-2 border-b border-slate-100 last:border-0">
      <div><p class="font-medium text-slate-800">${escapeHtml(t.description)}</p><p class="text-xs text-slate-400">${formatDateTime(t.created_at)}</p></div>
      <div class="text-right shrink-0 ml-3"><p class="font-bold text-sm">${formatMoney(t.amount, t.currency || 'BDT')}</p>${statusBadge(t.status)}</div>
    </div>`).join('');
}

async function loadWallet() {
  const { user, stats } = await refreshUserSummary();
  document.getElementById('wallet-available').textContent = formatMoney(user.earning_balance);
  document.getElementById('wallet-deposited').textContent = formatMoney(user.deposit_balance);
  document.getElementById('wallet-sandbox-usdt').textContent = formatMoney(user.sandbox_usdt_balance, 'vUSDT');
  document.getElementById('wallet-tasks').textContent = formatMoney(stats.total_tasks);
  document.getElementById('wallet-referrals').textContent = formatMoney(stats.total_referrals);
  document.getElementById('wallet-pending-dep').textContent = formatMoney(stats.pending_deposits);
  document.getElementById('wallet-withdrawn').textContent = formatMoney(stats.total_withdrawn);
}

// ==================== DEPOSIT (bKash, Nagad & SANDBOX USDT) ====================

function toggleDepositMethod() {
  const isUsdt = document.getElementById('dep-method').value === 'USDT_SANDBOX';
  document.getElementById('dep-bdt-fields').classList.toggle('hidden', isUsdt);
  document.getElementById('dep-usdt-fields').classList.toggle('hidden', !isUsdt);
}

function generateSandboxTxid() {
  const rand = Math.random().toString(36).substring(2, 8).toUpperCase();
  const ts = Date.now().toString(36).toUpperCase();
  document.getElementById('dep-usdt-trx').value = `SIM-TRC20-${ts}-${rand}`;
}

async function handleRequestDeposit(e) {
  e.preventDefault();
  try {
    const res = await api('/api/deposits/request', {
      method: 'POST',
      body: JSON.stringify({ method: document.getElementById('dep-method').value, amount: document.getElementById('dep-amount').value })
    });
    document.getElementById('wa-req-id').textContent = `#${res.shortId || res.depositId}`;
    document.getElementById('whatsapp-action-link').href = res.whatsappUrl;
    document.getElementById('whatsapp-action-box').classList.remove('hidden');
    showToast(res.message);
    await loadDepositPage();
  } catch (err) { showToast(err.message, 'error'); }
}

async function handleSandboxUsdtDeposit(e) {
  e.preventDefault();
  try {
    const res = await api('/api/deposits/sandbox-usdt', {
      method: 'POST',
      body: JSON.stringify({ amount: document.getElementById('dep-usdt-amount').value, trx_id: document.getElementById('dep-usdt-trx').value })
    });
    showToast(res.message); e.target.reset(); await loadDepositPage();
  } catch (err) { showToast(err.message, 'error'); }
}

async function handleSubmitTrx(e, depositId) {
  e.preventDefault();
  try {
    const res = await api(`/api/deposits/${depositId}/submit-trx`, {
      method: 'POST',
      body: JSON.stringify({ sender_number: document.getElementById(`trx-sender-${depositId}`).value, trx_id: document.getElementById(`trx-code-${depositId}`).value })
    });
    showToast(res.message); await loadDepositPage();
  } catch (err) { showToast(err.message, 'error'); }
}

async function loadDepositPage() {
  await refreshUserSummary();
  toggleDepositMethod();
  const { deposits, adminWhatsappDigits, sandboxUsdtSettings } = await api('/api/deposits');
  if (sandboxUsdtSettings) {
    document.getElementById('sandbox-usdt-addr-display').textContent = sandboxUsdtSettings.sandbox_usdt_address;
    const amtInput = document.getElementById('dep-usdt-amount');
    amtInput.min = sandboxUsdtSettings.sandbox_usdt_min_dep;
    amtInput.max = sandboxUsdtSettings.sandbox_usdt_max_dep;
  }

  const list = document.getElementById('user-deposits-list');
  if (!deposits.length) { list.innerHTML = '<p class="text-sm text-slate-400">No deposit requests yet.</p>'; return; }

  list.innerHTML = deposits.map((d) => {
    const id = escapeHtml(d.id), code = escapeHtml(d.short_id || d.id), isUsdt = d.method === 'USDT_SANDBOX';
    if (isUsdt) {
      return `
      <div class="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div><p class="font-bold text-sm">#${code} • USDT (TRC20 Sandbox) • ${formatMoney(d.amount, 'vUSDT')}</p><p class="text-xs text-slate-500">📅 ${formatDateTime(d.created_at)}</p></div>
          ${statusBadge(d.status)}
        </div>
        <p class="text-xs text-slate-600">Sim-TXID: <span class="font-mono font-semibold">${escapeHtml(d.trx_id || '-')}</span></p>
      </div>`;
    }
    const waText = encodeURIComponent(`Assalamu Alaikum Admin,\nDeposit Request ID: #${d.short_id || d.id}\nName: ${currentUser?.name || ''}\nMethod: ${d.method}\nAmount: ${d.amount} BDT\nPlease send ${d.method} number.`);
    return `
    <div class="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
      <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div><p class="font-bold text-sm">Request #${code} • ${escapeHtml(d.method)} • ${formatMoney(d.amount)}</p><p class="text-xs text-slate-500">📅 ${formatDateTime(d.created_at)}</p></div>
        ${statusBadge(d.status)}
      </div>
      ${d.assigned_number ? `<div class="p-3 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-between gap-2"><div><p class="text-[11px] font-bold uppercase text-emerald-700">Admin Sent ${escapeHtml(d.method)} Number:</p><p class="text-base font-extrabold text-emerald-900">${escapeHtml(d.assigned_number)}</p></div><button type="button" onclick="copyText('${escapeHtml(d.assigned_number)}')" class="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold">Copy</button></div>`
        : d.status === 'WAITING_NUMBER' ? `<div class="flex flex-wrap items-center justify-between gap-2 text-xs text-sky-800 bg-sky-50 border border-sky-200 p-3 rounded-xl"><span>Message Admin on WhatsApp to get the ${escapeHtml(d.method)} number.</span><a href="https://wa.me/${adminWhatsappDigits}?text=${waText}" target="_blank" rel="noopener noreferrer" class="px-3 py-1.5 rounded-lg bg-green-600 text-white font-semibold">💬 Open WhatsApp</a></div>` : ''}
      ${d.status === 'WAITING_NUMBER' || d.status === 'NUMBER_SENT' ? `<form onsubmit="handleSubmitTrx(event, '${id}')" class="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1"><input type="text" id="trx-sender-${id}" required placeholder="Your Sender Number" class="px-3 py-2 rounded-lg border border-slate-300 text-xs bg-white" /><input type="text" id="trx-code-${id}" required placeholder="Transaction ID (TrxID)" class="px-3 py-2 rounded-lg border border-slate-300 text-xs uppercase bg-white" /><button type="submit" class="px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-semibold">Submit TrxID</button></form>`
        : `<p class="text-xs text-slate-600">Sender: <strong>${escapeHtml(d.sender_number || '-')}</strong> • TrxID: <span class="font-mono font-semibold">${escapeHtml(d.trx_id || '-')}</span></p>`}
    </div>`;
  }).join('');
}

// ==================== WITHDRAW (bKash, Nagad & SANDBOX USDT) ====================

function toggleWithdrawMethod() {
  const isUsdt = document.getElementById('wd-method').value === 'USDT_SANDBOX';
  document.getElementById('wd-bdt-fields').classList.toggle('hidden', isUsdt);
  document.getElementById('wd-usdt-fields').classList.toggle('hidden', !isUsdt);
}

function fillSampleTrc20() {
  document.getElementById('wd-usdt-address').value = 'TSampleDemoWallet123456789ABCDEFGH';
}

async function loadWithdrawPage() {
  await refreshUserSummary();
  toggleWithdrawMethod();
  const data = await api('/api/withdrawals');
  document.getElementById('wd-usdt-avail').textContent = formatMoney(data.sandbox_usdt_balance, 'vUSDT');
  if (data.sandboxUsdtSettings) {
    document.getElementById('wd-usdt-fee-text').textContent = `${data.sandboxUsdtSettings.sandbox_usdt_fee.toFixed(2)} vUSDT`;
    const uAmt = document.getElementById('wd-usdt-amount');
    uAmt.min = data.sandboxUsdtSettings.sandbox_usdt_min_wd;
    uAmt.max = data.sandboxUsdtSettings.sandbox_usdt_max_wd;
  }

  document.getElementById('withdraw-status-banner').innerHTML = `
    <div class="space-y-2">
      <div class="bg-emerald-50 border border-emerald-200 rounded-2xl p-4 text-xs sm:text-sm text-emerald-900 flex flex-wrap justify-between gap-2">
        <span>Task Balance (BDT): <strong>${formatMoney(data.earning_balance)}</strong></span>
        <span>Sandbox USDT (Virtual): <strong>${formatMoney(data.sandbox_usdt_balance, 'vUSDT')}</strong></span>
      </div>
      ${data.remainingMs > 0 ? `<div class="bg-amber-50 border border-amber-200 rounded-2xl p-4 text-xs sm:text-sm text-amber-900">⏳ <strong>6-Day Cooldown (bKash/Nagad):</strong> Next BDT withdrawal in <strong>${formatDaysHours(data.remainingMs)}</strong>.</div>` : ''}
    </div>`;

  const submitBtn = document.getElementById('wd-submit-btn');
  if (submitBtn) {
    submitBtn.disabled = data.remainingMs > 0;
    submitBtn.classList.toggle('opacity-50', data.remainingMs > 0);
    submitBtn.classList.toggle('cursor-not-allowed', data.remainingMs > 0);
  }

  const list = document.getElementById('user-withdrawals-list');
  if (!data.withdrawals.length) { list.innerHTML = '<p class="text-sm text-slate-400">No withdrawal requests yet.</p>'; return; }
  list.innerHTML = data.withdrawals.map((w) => {
    const isUsdt = w.method === 'USDT_SANDBOX', cur = isUsdt ? 'vUSDT' : 'BDT';
    return `<div class="flex flex-col sm:flex-row sm:items-center justify-between p-3 rounded-xl bg-slate-50 border border-slate-200 gap-2"><div><p class="font-semibold text-sm">${escapeHtml(isUsdt ? 'USDT (TRC20 Sandbox)' : w.method)} • To: <span class="font-mono text-xs">${escapeHtml(w.account_number)}</span></p><p class="text-xs text-slate-500">📅 ${formatDateTime(w.created_at)}${isUsdt && w.network_fee !== undefined ? ` • Fee: ${w.network_fee} vUSDT (Net: ${w.net_amount} vUSDT)` : ''}</p></div><div class="flex items-center gap-3"><span class="font-bold text-sm">${formatMoney(w.amount, cur)}</span>${statusBadge(w.status)}</div></div>`;
  }).join('');
}

async function handleWithdraw(e) {
  e.preventDefault();
  try {
    const res = await api('/api/withdrawals', { method: 'POST', body: JSON.stringify({ method: document.getElementById('wd-method').value, account_number: document.getElementById('wd-account').value, amount: document.getElementById('wd-amount').value }) });
    showToast(res.message); e.target.reset(); await loadWithdrawPage();
  } catch (err) { showToast(err.message, 'error'); }
}

async function handleSandboxUsdtWithdraw(e) {
  e.preventDefault();
  try {
    const res = await api('/api/withdrawals/sandbox-usdt', { method: 'POST', body: JSON.stringify({ wallet_address: document.getElementById('wd-usdt-address').value, amount: document.getElementById('wd-usdt-amount').value }) });
    showToast(res.message); e.target.reset(); await loadWithdrawPage();
  } catch (err) { showToast(err.message, 'error'); }
}

// ==================== VIDEO TASKS, REFERRALS, HISTORY ====================

async function loadTasks() {
  await refreshUserSummary();
  const data = await api('/api/tasks'), banner = document.getElementById('tasks-status-banner'), list = document.getElementById('tasks-list');
  if (data.closedToday) { banner.innerHTML = `<div class="bg-rose-50 border border-rose-200 rounded-2xl p-6 text-center space-y-2"><p class="text-3xl">🏖️</p><p class="font-bold text-base text-rose-900">Today is Off Day (${escapeHtml(data.today)})</p><p class="text-sm text-rose-800">Tasks run 6 days a week and stay closed 1 day (${escapeHtml(data.offDay)}).</p></div>`; list.innerHTML = ''; return; }
  if (!data.unlocked) { banner.innerHTML = `<div class="bg-amber-50 border border-amber-200 rounded-2xl p-5 space-y-3"><p class="font-bold text-amber-900">🔒 Daily Video Tasks Locked</p><p class="text-sm text-amber-800">Deposit at least <strong>1,000 BDT</strong> (approved by Admin) via bKash/Nagad to unlock daily video tasks worth <strong>5% every 24 hours</strong>.</p><button onclick="navigateTo('deposit')" class="px-5 py-2.5 rounded-xl bg-emerald-600 text-white text-xs font-semibold">Deposit Now</button></div>`; list.innerHTML = ''; return; }
  if (!data.totalActiveTasks) { banner.innerHTML = `<div class="bg-sky-50 border border-sky-200 rounded-2xl p-5 text-sm text-sky-900">🎬 <strong>Video tasks are being updated by Admin.</strong> Please check back shortly!</div>`; list.innerHTML = ''; return; }
  banner.innerHTML = `<div class="bg-emerald-50 border border-emerald-200 rounded-2xl p-4 text-xs sm:text-sm text-emerald-900"><strong>Active 5% Video Plan:</strong> Approved Deposit: <strong>${formatMoney(data.totalDeposited)}</strong> • Daily Total: <strong>${formatMoney(data.dailyTotalReward)}</strong> (${formatMoney(data.perTaskReward)} per video)<br><span class="text-xs text-emerald-700">Weekly Off Day: <strong>${escapeHtml(data.offDay)}</strong>${data.remainingMs > 0 ? ` • Next unlock in ${formatRemaining(data.remainingMs)}` : ''}</span></div>`;
  if (!data.tasks.length) { list.innerHTML = `<div class="sm:col-span-2 bg-white p-6 rounded-2xl border border-slate-200 text-center space-y-2"><p class="text-2xl">⏳</p><p class="font-bold text-base">All video tasks completed for now!</p><p class="text-sm text-slate-500">Next unlock in <strong>${formatRemaining(data.remainingMs)}</strong>.</p></div>`; return; }

  list.innerHTML = data.tasks.map((t) => {
    const id = escapeHtml(t.id), rawUrl = safeHttpUrl(t.video_url), embedUrl = getYouTubeEmbedUrl(rawUrl), watched = watchedTaskIds.has(t.id);
    return `<div class="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm flex flex-col justify-between gap-4"><div class="space-y-3"><div class="flex items-center justify-between gap-2"><h3 class="font-bold text-base">🎬 ${escapeHtml(t.title)}</h3><span class="text-xs font-bold px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-800">+${formatMoney(t.reward)}</span></div><p class="text-sm text-slate-500">${escapeHtml(t.description)}</p>${embedUrl ? `<div class="aspect-video w-full rounded-xl overflow-hidden bg-slate-900"><iframe id="yt-frame-${id}" src="${escapeHtml(embedUrl)}" class="w-full h-full" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe></div>` : ''}${rawUrl ? `<a href="${escapeHtml(rawUrl)}" target="_blank" rel="noopener noreferrer" class="inline-block text-xs font-semibold text-indigo-600 hover:underline">Open Video Link ↗</a>` : ''}</div><div id="task-action-wrap-${id}">${watched ? `<button onclick="claimTask('${id}')" class="w-full py-2.5 rounded-xl bg-emerald-600 text-white text-sm font-semibold">✓ Claim +${formatMoney(t.reward)}</button>` : `<button id="watch-btn-${id}" onclick="startVideoWatch('${id}', '${escapeHtml(rawUrl)}', ${Boolean(embedUrl)}, ${Number(t.reward)})" class="w-full py-2.5 rounded-xl bg-slate-900 text-white text-sm font-semibold">▶ Watch Video (15s) to Unlock Claim</button>`}</div></div>`;
  }).join('');
}

function startVideoWatch(taskId, videoUrl, isEmbed, reward) {
  if (activeWatchTimers[taskId]) return;
  if (!isEmbed && videoUrl) window.open(videoUrl, '_blank', 'noopener,noreferrer');
  else { const frame = document.getElementById(`yt-frame-${taskId}`); if (frame && !frame.src.includes('autoplay=1')) frame.src += (frame.src.includes('?') ? '&' : '?') + 'autoplay=1'; }
  let sec = 15; const btn = document.getElementById(`watch-btn-${taskId}`);
  if (!btn) return; btn.disabled = true; btn.className = 'w-full py-2.5 rounded-xl bg-amber-500 text-white text-sm font-semibold cursor-wait'; btn.textContent = `⏳ Watching Video... ${sec}s`;
  activeWatchTimers[taskId] = setInterval(() => {
    sec -= 1;
    if (sec <= 0) { clearInterval(activeWatchTimers[taskId]); delete activeWatchTimers[taskId]; watchedTaskIds.add(taskId); const w = document.getElementById(`task-action-wrap-${taskId}`); if (w) w.innerHTML = `<button onclick="claimTask('${escapeHtml(taskId)}')" class="w-full py-2.5 rounded-xl bg-emerald-600 text-white text-sm font-semibold">✓ Claim +${formatMoney(reward)}</button>`; showToast('Video watched! Tap Claim.'); }
    else { const b = document.getElementById(`watch-btn-${taskId}`); if (b) b.textContent = `⏳ Watching Video... ${sec}s`; }
  }, 1000);
}

async function claimTask(id) {
  try { const res = await api(`/api/tasks/${id}/claim`, { method: 'POST' }); watchedTaskIds.delete(id); showToast(res.message); await loadTasks(); } catch (err) { showToast(err.message, 'error'); }
}

async function loadReferrals() {
  await refreshUserSummary();
  const data = await api('/api/referrals');
  document.getElementById('ref-code-display').textContent = data.referral_code;
  document.getElementById('ref-count').textContent = data.invited_count;
  document.getElementById('ref-bonus').textContent = formatMoney(data.total_bonus);
  document.getElementById('ref-users-list').innerHTML = data.invited_users.length
    ? data.invited_users.map((u) => `<div class="flex items-center justify-between py-2 border-b border-slate-100 last:border-0 text-sm"><span class="font-medium">${escapeHtml(u.name)}</span><span class="text-xs text-slate-400">${formatDateTime(u.created_at)}</span></div>`).join('')
    : '<p class="text-sm text-slate-400">No friends invited yet.</p>';
}

async function loadHistory() {
  await refreshUserSummary();
  const { transactions } = await api('/api/transactions');
  document.getElementById('history-list').innerHTML = transactions.length
    ? transactions.map((t) => `<div class="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2"><div><p class="font-semibold text-sm text-slate-900">${escapeHtml(t.description)}</p><p class="text-xs text-slate-400">${escapeHtml(t.type)} • ${formatDateTime(t.created_at)}</p></div><div class="flex items-center gap-3"><span class="font-bold text-sm">${formatMoney(t.amount, t.currency || 'BDT')}</span>${statusBadge(t.status)}</div></div>`).join('')
    : '<p class="p-6 text-sm text-slate-400">No transaction history found.</p>';
}

// ==================== ADMIN PORTAL ====================

function goHomeFromAdmin() { window.location.hash = ''; initSession(); }
function switchAdminTab(tab) {
  ['deposits', 'withdrawals', 'users', 'resets', 'content', 'history'].forEach((t) => document.getElementById(`adm-tab-${t}`).classList.toggle('hidden', t !== tab));
  document.querySelectorAll('.adm-tab-btn').forEach((b) => { b.className = `adm-tab-btn py-2 px-2 rounded-xl text-xs font-bold ${b.dataset.admTab === tab ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'}`; });
}
function clearDepFilter() { document.getElementById('adm-dep-date').value = ''; document.getElementById('adm-dep-status').value = 'ALL'; renderAdminDeposits(); }
function clearWdFilter() { document.getElementById('adm-wd-date').value = ''; document.getElementById('adm-wd-status').value = 'ALL'; renderAdminWithdrawals(); }

async function checkAdminState() {
  const status = await api('/api/admin/status'), gate = document.getElementById('admin-auth-gate'), panel = document.getElementById('admin-panel');
  if (status.verified) { gate.classList.add('hidden'); panel.classList.remove('hidden'); await loadAdminDashboard(); }
  else { panel.classList.add('hidden'); gate.classList.remove('hidden'); document.getElementById('admin-login-form').classList.toggle('hidden', status.hasCandidate); document.getElementById('admin-pin-form').classList.toggle('hidden', !status.hasCandidate); }
}

async function handleAdminLogin(e) {
  e.preventDefault();
  try { const res = await api('/api/admin/login', { method: 'POST', body: JSON.stringify({ email: document.getElementById('admin-email').value, password: document.getElementById('admin-password').value }) }); showToast(res.message); await checkAdminState(); } catch (err) { showToast(err.message, 'error'); }
}

async function handleAdminPin(e) {
  e.preventDefault();
  try { const res = await api('/api/admin/verify-code', { method: 'POST', body: JSON.stringify({ code: document.getElementById('admin-pin').value }) }); showToast(res.message); document.getElementById('admin-pin').value = ''; await checkAdminState(); } catch (err) { showToast(err.message, 'error'); }
}

async function logoutAdmin() { await api('/api/admin/logout', { method: 'POST' }); showToast('Admin locked.'); await checkAdminState(); }

async function loadAdminDashboard() {
  const data = await api('/api/admin/dashboard');
  adminDataCache = data;
  document.getElementById('adm-users-count').textContent = data.counts.total_users;
  document.getElementById('adm-dep-count').textContent = data.counts.pending_deposits;
  document.getElementById('adm-wd-count').textContent = data.counts.pending_withdrawals;
  document.getElementById('adm-whatsapp').value = data.payment_numbers.admin_whatsapp;
  document.getElementById('adm-bkash').value = data.payment_numbers.bkash_number;
  document.getElementById('adm-nagad').value = data.payment_numbers.nagad_number;

  if (data.sandboxUsdtSettings) {
    document.getElementById('adm-usdt-addr').value = data.sandboxUsdtSettings.sandbox_usdt_address;
    document.getElementById('adm-usdt-fee').value = data.sandboxUsdtSettings.sandbox_usdt_fee;
    document.getElementById('adm-usdt-min-dep').value = data.sandboxUsdtSettings.sandbox_usdt_min_dep;
    document.getElementById('adm-usdt-max-dep').value = data.sandboxUsdtSettings.sandbox_usdt_max_dep;
    document.getElementById('adm-usdt-min-wd').value = data.sandboxUsdtSettings.sandbox_usdt_min_wd;
    document.getElementById('adm-usdt-max-wd').value = data.sandboxUsdtSettings.sandbox_usdt_max_wd;
  }

  document.getElementById('adm-notice-enabled').checked = Boolean(data.notice?.enabled);
  document.getElementById('adm-notice-title').value = data.notice?.title || '';
  document.getElementById('adm-notice-body').value = data.notice?.body || '';
  document.getElementById('adm-off-day').value = data.workSchedule?.weekly_off_day || 'Friday';
  document.getElementById('adm-work-closed-now').checked = Boolean(data.workSchedule?.work_closed_now);

  renderAdminDeposits(); renderAdminWithdrawals(); renderAdminResets(); renderAdminUsers(); renderAdminTasks(); renderAdminTransactions();
}

function renderAdminDeposits() {
  if (!adminDataCache) return;
  const dateVal = document.getElementById('adm-dep-date')?.value || '', statusVal = document.getElementById('adm-dep-status')?.value || 'ALL';
  const items = (adminDataCache.deposits || []).filter((d) => (!dateVal || String(d.created_at || '').slice(0, 10) === dateVal) && (statusVal === 'ALL' || d.status === statusVal));
  const depList = document.getElementById('adm-deposits-list');
  if (!items.length) { depList.innerHTML = '<p class="text-sm text-slate-400">No deposits found.</p>'; return; }

  depList.innerHTML = items.map((d) => {
    const id = escapeHtml(d.id), code = escapeHtml(d.short_id || d.id), isUsdt = d.method === 'USDT_SANDBOX', cur = isUsdt ? 'vUSDT' : 'BDT';
    const defaultNum = d.assigned_number || (d.method === 'bKash' ? adminDataCache.payment_numbers.bkash_number : adminDataCache.payment_numbers.nagad_number);
    return `
    <div class="p-4 rounded-xl border border-slate-200 bg-slate-50 space-y-2.5">
      <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div>
          <div class="flex items-center gap-2"><span class="font-bold text-sm">#${code} • ${escapeHtml(d.user_name)}</span>${statusBadge(d.status)}</div>
          <p class="text-xs text-slate-600 mt-1">${escapeHtml(isUsdt ? 'USDT (TRC20 Sandbox)' : d.method)} • Amount: <strong>${formatMoney(d.amount, cur)}</strong> • Phone: ${escapeHtml(d.user_phone)}</p>
          <p class="text-xs text-slate-500 mt-0.5">📅 Date: <strong>${formatDateTime(d.created_at)}</strong>${d.reviewed_at ? ` • Reviewed: ${formatDateTime(d.reviewed_at)}` : ''}</p>
          ${d.trx_id ? `<p class="text-xs text-slate-700 mt-0.5">Sender: <strong>${escapeHtml(d.sender_number || '-')}</strong> • TXID: <span class="font-mono font-bold">${escapeHtml(d.trx_id)}</span></p>` : ''}
        </div>
        ${d.status === 'PENDING' ? `<div class="flex gap-2 shrink-0"><button onclick="adminDepositAction('${id}', 'approve')" class="px-3.5 py-2 rounded-lg bg-emerald-600 text-white text-xs font-semibold">Approve</button><button onclick="adminDepositAction('${id}', 'reject')" class="px-3.5 py-2 rounded-lg bg-rose-600 text-white text-xs font-semibold">Reject</button></div>` : ''}
      </div>
      ${!isUsdt && (d.status === 'WAITING_NUMBER' || d.status === 'NUMBER_SENT') ? `<form onsubmit="adminAssignNumber(event, '${id}')" class="flex flex-col sm:flex-row gap-2"><input type="text" id="assign-num-${id}" value="${escapeHtml(defaultNum)}" required class="flex-1 px-3 py-2 rounded-lg border border-slate-300 text-xs bg-white" /><div class="flex gap-2"><button type="submit" class="px-3.5 py-2 rounded-lg bg-indigo-600 text-white text-xs font-semibold">Send Number</button><button type="button" onclick="adminDepositAction('${id}', 'reject')" class="px-3.5 py-2 rounded-lg bg-rose-600 text-white text-xs font-semibold">Reject</button></div></form>` : ''}
    </div>`;
  }).join('');
}

function renderAdminWithdrawals() {
  if (!adminDataCache) return;
  const dateVal = document.getElementById('adm-wd-date')?.value || '', statusVal = document.getElementById('adm-wd-status')?.value || 'ALL';
  const items = (adminDataCache.withdrawals || []).filter((w) => (!dateVal || String(w.created_at || '').slice(0, 10) === dateVal) && (statusVal === 'ALL' || w.status === statusVal));
  const wdList = document.getElementById('adm-withdrawals-list');
  if (!items.length) { wdList.innerHTML = '<p class="text-sm text-slate-400">No withdrawals found.</p>'; return; }

  wdList.innerHTML = items.map((w) => {
    const isUsdt = w.method === 'USDT_SANDBOX', cur = isUsdt ? 'vUSDT' : 'BDT';
    return `<div class="p-4 rounded-xl border border-slate-200 bg-slate-50 flex flex-col sm:flex-row sm:items-center justify-between gap-3"><div><div class="flex items-center gap-2"><span class="font-bold text-sm">${escapeHtml(w.user_name)}</span>${statusBadge(w.status)}</div><p class="text-xs text-slate-600 mt-1">${escapeHtml(isUsdt ? 'USDT (TRC20 Sandbox)' : w.method)} • Amount: <strong>${formatMoney(w.amount, cur)}</strong> • To: <span class="font-mono font-semibold">${escapeHtml(w.account_number)}</span></p><p class="text-xs text-slate-500 mt-0.5">📅 Date: <strong>${formatDateTime(w.created_at)}</strong>${isUsdt && w.network_fee !== undefined ? ` • Fee: ${w.network_fee} (Net: ${w.net_amount})` : ''}</p></div>${w.status === 'PENDING' ? `<div class="flex gap-2 shrink-0"><button onclick="adminWithdrawAction('${escapeHtml(w.id)}', 'approve')" class="px-3.5 py-2 rounded-lg bg-emerald-600 text-white text-xs font-semibold">Approve</button><button onclick="adminWithdrawAction('${escapeHtml(w.id)}', 'reject')" class="px-3.5 py-2 rounded-lg bg-rose-600 text-white text-xs font-semibold">Reject & Refund</button></div>` : ''}</div>`;
  }).join('');
}

function renderAdminResets() {
  if (!adminDataCache) return;
  const resetList = document.getElementById('adm-resets-list'), resets = adminDataCache.passwordResets || [];
  resetList.innerHTML = resets.length ? resets.map((r) => {
    const id = escapeHtml(r.id);
    return `<div class="p-4 rounded-xl border border-slate-200 bg-slate-50 space-y-2"><div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2"><div><div class="flex items-center gap-2"><span class="font-bold text-sm">${escapeHtml(r.user_name)}</span>${statusBadge(r.status)}</div><p class="text-xs text-slate-600 mt-1">Email: ${escapeHtml(r.email)} • Mobile: <strong>${escapeHtml(r.phone)}</strong></p><p class="text-xs text-slate-400">📅 ${formatDateTime(r.created_at)}</p></div>${r.status === 'PENDING' || r.status === 'CODE_SENT' ? `<div class="flex gap-2 shrink-0"><button onclick="adminGenerateResetCode('${id}')" class="px-3.5 py-2 rounded-lg bg-indigo-600 text-white text-xs font-semibold">Generate 6-Digit Code</button><button onclick="adminRejectReset('${id}')" class="px-3.5 py-2 rounded-lg bg-rose-600 text-white text-xs font-semibold">Reject</button></div>` : ''}</div><div id="reset-code-out-${id}"></div></div>`;
  }).join('') : '<p class="text-sm text-slate-400">No password reset requests.</p>';
}

function renderAdminUsers() {
  if (!adminDataCache) return;
  const q = (document.getElementById('adm-user-search')?.value || '').trim().toLowerCase();
  const users = (adminDataCache.users || []).filter((u) => !q || String(u.name).toLowerCase().includes(q) || String(u.phone).toLowerCase().includes(q) || String(u.email).toLowerCase().includes(q));
  const el = document.getElementById('adm-users-list');
  el.innerHTML = users.length ? users.map((u) => {
    const id = escapeHtml(u.id);
    return `<div class="p-3.5 rounded-xl border border-slate-200 bg-slate-50 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"><div><p class="font-bold text-sm text-slate-900">${escapeHtml(u.name)} <span class="text-[11px] font-mono text-slate-500">(${escapeHtml(u.referral_code)})</span></p><p class="text-slate-600 mt-0.5">Phone: <strong>${escapeHtml(u.phone)}</strong> • Email: ${escapeHtml(u.email)}</p><p class="text-slate-400">📅 Joined: ${formatDateTime(u.created_at)}</p></div><div class="sm:text-right space-y-1"><p class="font-extrabold text-emerald-700">Task: ${formatMoney(u.earning_balance)} | Deposit: ${formatMoney(u.deposit_balance)}</p><p class="font-bold text-amber-700">Sandbox USDT: ${formatMoney(u.sandbox_usdt_balance, 'vUSDT')}</p><div class="flex sm:justify-end gap-1.5 pt-1"><button onclick="adminSandboxUsdt('${id}', 'grant', 100)" class="px-2.5 py-1 rounded-lg bg-amber-600 text-white font-semibold">+100 vUSDT</button><button onclick="adminSandboxUsdt('${id}', 'reset', 0)" class="px-2.5 py-1 rounded-lg bg-slate-200 text-slate-700 font-semibold">Reset vUSDT</button></div></div></div>`;
  }).join('') : '<p class="text-sm text-slate-400">No users found.</p>';
}

function renderAdminTasks() {
  if (!adminDataCache) return;
  const tasks = adminDataCache.tasks || [], el = document.getElementById('adm-tasks-list');
  el.innerHTML = tasks.length ? tasks.map((t) => {
    const id = escapeHtml(t.id);
    return `<div class="p-3.5 rounded-xl border border-slate-200 bg-slate-50 space-y-2 text-xs"><div class="grid grid-cols-1 sm:grid-cols-2 gap-2"><input type="text" id="edit-task-title-${id}" value="${escapeHtml(t.title)}" class="px-3 py-2 rounded-lg border border-slate-300 bg-white font-semibold" /><input type="text" id="edit-task-desc-${id}" value="${escapeHtml(t.description)}" class="px-3 py-2 rounded-lg border border-slate-300 bg-white" /></div><input type="url" id="edit-task-video-${id}" value="${escapeHtml(t.video_url || '')}" placeholder="Paste YouTube / Video Link (https://...)" class="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white" />${!t.video_url ? '<p class="text-[11px] text-amber-700 font-semibold">⚠ Paste a video link above and tap Save to activate.</p>' : ''}<div class="flex flex-wrap gap-2"><button type="button" onclick="adminEditTask('${id}')" class="px-3 py-1.5 rounded-lg bg-slate-900 text-white font-semibold">Save</button><button type="button" onclick="adminToggleTask('${id}')" class="px-3 py-1.5 rounded-lg font-semibold ${t.active ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'}">${t.active ? 'Active' : 'Paused'}</button><button type="button" onclick="adminDeleteTask('${id}')" class="px-3 py-1.5 rounded-lg bg-rose-100 text-rose-700 font-semibold">Delete</button></div></div>`;
  }).join('') : '<p class="text-sm text-slate-400">No video tasks yet.</p>';
}

function renderAdminTransactions() {
  if (!adminDataCache) return;
  const q = (document.getElementById('adm-tx-search')?.value || '').trim().toLowerCase();
  const txs = (adminDataCache.transactions || []).filter((t) => !q || String(t.description).toLowerCase().includes(q) || String(t.type).toLowerCase().includes(q) || String(t.status).toLowerCase().includes(q));
  document.getElementById('adm-tx-list').innerHTML = txs.length
    ? txs.map((t) => `<div class="p-3 rounded-xl border border-slate-200 bg-slate-50 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"><div><p class="font-semibold text-slate-900">${escapeHtml(t.description)}</p><p class="text-slate-400">${escapeHtml(t.type)} • ${formatDateTime(t.created_at)}</p></div><div class="flex items-center gap-2 shrink-0"><span class="font-bold">${formatMoney(t.amount, t.currency || 'BDT')}</span>${statusBadge(t.status)}</div></div>`).join('')
    : '<p class="text-sm text-slate-400">No transactions found.</p>';
}

async function adminSandboxUsdt(uid, action, amount) {
  try { const res = await api(`/api/admin/users/${uid}/sandbox-usdt`, { method: 'POST', body: JSON.stringify({ action, amount }) }); showToast(res.message); await loadAdminDashboard(); } catch (err) { showToast(err.message, 'error'); }
}

async function handleUpdateSandboxUsdtSettings(e) {
  e.preventDefault();
  try {
    const res = await api('/api/admin/sandbox-usdt-settings', {
      method: 'PUT',
      body: JSON.stringify({
        sandbox_usdt_address: document.getElementById('adm-usdt-addr').value, sandbox_usdt_fee: document.getElementById('adm-usdt-fee').value,
        sandbox_usdt_min_dep: document.getElementById('adm-usdt-min-dep').value, sandbox_usdt_max_dep: document.getElementById('adm-usdt-max-dep').value,
        sandbox_usdt_min_wd: document.getElementById('adm-usdt-min-wd').value, sandbox_usdt_max_wd: document.getElementById('adm-usdt-max-wd').value
      })
    });
    showToast(res.message); await loadAdminDashboard();
  } catch (err) { showToast(err.message, 'error'); }
}

async function handleUpdateWorkSchedule(e) {
  e.preventDefault();
  try { const res = await api('/api/admin/work-schedule', { method: 'PUT', body: JSON.stringify({ weekly_off_day: document.getElementById('adm-off-day').value, work_closed_now: document.getElementById('adm-work-closed-now').checked }) }); showToast(res.message); await loadAdminDashboard(); } catch (err) { showToast(err.message, 'error'); }
}

async function handleUpdateNotice(e) {
  e.preventDefault();
  try { const res = await api('/api/admin/notice', { method: 'PUT', body: JSON.stringify({ enabled: document.getElementById('adm-notice-enabled').checked, title: document.getElementById('adm-notice-title').value, body: document.getElementById('adm-notice-body').value }) }); showToast(res.message); await loadAdminDashboard(); } catch (err) { showToast(err.message, 'error'); }
}

async function handleAddTask(e) {
  e.preventDefault();
  try { const res = await api('/api/admin/tasks', { method: 'POST', body: JSON.stringify({ title: document.getElementById('adm-task-title').value, description: document.getElementById('adm-task-desc').value, video_url: document.getElementById('adm-task-video').value }) }); showToast(res.message); e.target.reset(); await loadAdminDashboard(); } catch (err) { showToast(err.message, 'error'); }
}

async function adminEditTask(id) {
  try { const res = await api(`/api/admin/tasks/${id}`, { method: 'PUT', body: JSON.stringify({ title: document.getElementById(`edit-task-title-${id}`).value, description: document.getElementById(`edit-task-desc-${id}`).value, video_url: document.getElementById(`edit-task-video-${id}`).value }) }); showToast(res.message); await loadAdminDashboard(); } catch (err) { showToast(err.message, 'error'); }
}

async function adminToggleTask(id) {
  try { const res = await api(`/api/admin/tasks/${id}/toggle`, { method: 'PATCH' }); showToast(res.message); await loadAdminDashboard(); } catch (err) { showToast(err.message, 'error'); }
}

async function adminDeleteTask(id) {
  try { const res = await api(`/api/admin/tasks/${id}`, { method: 'DELETE' }); showToast(res.message); await loadAdminDashboard(); } catch (err) { showToast(err.message, 'error'); }
}

async function adminGenerateResetCode(id) {
  try {
    const res = await api(`/api/admin/password-resets/${id}/generate-code`, { method: 'POST' });
    const box = document.getElementById(`reset-code-out-${id}`);
    if (box) box.innerHTML = `<div class="p-3 rounded-xl bg-emerald-50 border border-emerald-200 flex flex-wrap items-center justify-between gap-2 text-xs"><span>Reset Code (15 min): <strong class="text-base tracking-widest font-mono text-emerald-900">${escapeHtml(res.code)}</strong></span><div class="flex gap-2"><button type="button" onclick="copyText('${escapeHtml(res.code)}')" class="px-3 py-1.5 rounded-lg bg-slate-900 text-white font-semibold">Copy</button><a href="${escapeHtml(res.whatsappUrl)}" target="_blank" rel="noopener noreferrer" class="px-3 py-1.5 rounded-lg bg-green-600 text-white font-semibold">💬 Send on WhatsApp</a></div></div>`;
    showToast(res.message);
  } catch (err) { showToast(err.message, 'error'); }
}

async function adminRejectReset(id) {
  try { const res = await api(`/api/admin/password-resets/${id}/reject`, { method: 'POST' }); showToast(res.message); await loadAdminDashboard(); } catch (err) { showToast(err.message, 'error'); }
}

async function adminAssignNumber(e, depositId) {
  e.preventDefault();
  try { const res = await api(`/api/admin/deposits/${depositId}/assign-number`, { method: 'POST', body: JSON.stringify({ assigned_number: document.getElementById(`assign-num-${depositId}`).value }) }); showToast(res.message); await loadAdminDashboard(); } catch (err) { showToast(err.message, 'error'); }
}

async function adminDepositAction(id, action) {
  try { const res = await api(`/api/admin/deposits/${id}/${action}`, { method: 'POST' }); showToast(res.message); await loadAdminDashboard(); } catch (err) { showToast(err.message, 'error'); await loadAdminDashboard(); }
}

async function adminWithdrawAction(id, action) {
  try { const res = await api(`/api/admin/withdrawals/${id}/${action}`, { method: 'POST' }); showToast(res.message); await loadAdminDashboard(); } catch (err) { showToast(err.message, 'error'); await loadAdminDashboard(); }
}

async function handleUpdateNumbers(e) {
  e.preventDefault();
  try { const res = await api('/api/admin/payment-numbers', { method: 'PUT', body: JSON.stringify({ admin_whatsapp: document.getElementById('adm-whatsapp').value, bkash_number: document.getElementById('adm-bkash').value, nagad_number: document.getElementById('adm-nagad').value }) }); showToast(res.message); } catch (err) { showToast(err.message, 'error'); }
}

initSession();
