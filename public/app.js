let currentUser = null;
let currentView = 'auth';

const ALL_VIEWS = [
  'auth',
  'dashboard',
  'wallet',
  'deposit',
  'withdraw',
  'tasks',
  'referrals',
  'history',
  'admin'
];

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatMoney(val) {
  return `${Number(val || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Demo ৳`;
}

function showToast(message, type = 'success') {
  const container = document.getElementById('toast-container');
  const el = document.createElement('div');
  const colors =
    type === 'error'
      ? 'bg-rose-600 text-white'
      : 'bg-slate-900 text-white';
  el.className = `${colors} pointer-events-auto px-4 py-3 rounded-xl shadow-lg text-sm font-medium transition-opacity duration-300`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    setTimeout(() => el.remove(), 300);
  }, 3200);
}

function copyText(text) {
  navigator.clipboard.writeText(text.trim());
  showToast('Copied to clipboard!');
}

function statusBadge(status) {
  const map = {
    PENDING: 'bg-amber-100 text-amber-800',
    APPROVED: 'bg-emerald-100 text-emerald-800',
    COMPLETED: 'bg-emerald-100 text-emerald-800',
    REJECTED: 'bg-rose-100 text-rose-800'
  };
  return `<span class="text-[11px] font-bold px-2.5 py-0.5 rounded-full ${map[status] || 'bg-slate-100 text-slate-700'}">${escapeHtml(status)}</span>`;
}

async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...options
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || 'Request failed');
  }
  return data;
}

function toggleMobileMore(force) {
  const modal = document.getElementById('mobile-more-modal');
  const shouldShow = typeof force === 'boolean' ? force : modal.classList.contains('hidden');
  modal.classList.toggle('hidden', !shouldShow);
  modal.classList.toggle('flex', shouldShow);
}

function switchAuthTab(tab) {
  const isLogin = tab === 'login';
  document.getElementById('login-form').classList.toggle('hidden', !isLogin);
  document.getElementById('register-form').classList.toggle('hidden', isLogin);
  document.getElementById('tab-login').className = `flex-1 py-3 text-sm font-semibold border-b-2 ${
    isLogin ? 'border-emerald-600 text-emerald-700' : 'border-transparent text-slate-500'
  }`;
  document.getElementById('tab-register').className = `flex-1 py-3 text-sm font-semibold border-b-2 ${
    !isLogin ? 'border-emerald-600 text-emerald-700' : 'border-transparent text-slate-500'
  }`;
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
  if (view !== 'auth' && view !== 'admin' && !currentUser) {
    view = 'auth';
  }
  currentView = view;

  ALL_VIEWS.forEach((v) => {
    document.getElementById(`view-${v}`).classList.toggle('hidden', v !== view);
  });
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

async function handleLogin(e) {
  e.preventDefault();
  try {
    await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        email: document.getElementById('login-email').value,
        password: document.getElementById('login-password').value
      })
    });
    showToast('Welcome back!');
    await initSession();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function handleRegister(e) {
  e.preventDefault();
  try {
    await api('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        name: document.getElementById('reg-name').value,
        phone: document.getElementById('reg-phone').value,
        email: document.getElementById('reg-email').value,
        password: document.getElementById('reg-password').value,
        referralCode: document.getElementById('reg-referral').value
      })
    });
    showToast('Account created successfully!');
    await initSession();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function logoutUser() {
  await api('/api/auth/logout', { method: 'POST' });
  currentUser = null;
  updateChromeVisibility(false);
  navigateTo('auth');
  showToast('Logged out.');
}

async function refreshUserSummary() {
  const data = await api('/api/me');
  currentUser = data.user;
  document.getElementById('header-balance-text').textContent = formatMoney(currentUser.balance);
  return data;
}

async function initSession() {
  try {
    await refreshUserSummary();
    updateChromeVisibility(true);
    await navigateTo('dashboard');
  } catch {
    currentUser = null;
    updateChromeVisibility(false);
    await navigateTo('auth');
  }
}

async function loadDashboard() {
  const { user } = await refreshUserSummary();
  document.getElementById('dash-name').textContent = user.name;
  document.getElementById('dash-balance').textContent = formatMoney(user.balance);

  const { transactions } = await api('/api/transactions');
  const list = document.getElementById('dash-recent-list');
  if (!transactions.length) {
    list.innerHTML = '<p class="text-slate-400 text-sm">No transactions yet. Try completing a daily task!</p>';
    return;
  }
  list.innerHTML = transactions
    .slice(0, 5)
    .map(
      (t) => `
      <div class="flex items-center justify-between py-2 border-b border-slate-100 last:border-0">
        <div>
          <p class="font-medium text-slate-800">${escapeHtml(t.description)}</p>
          <p class="text-xs text-slate-400">${escapeHtml(t.created_at)}</p>
        </div>
        <div class="text-right shrink-0 ml-3">
          <p class="font-bold text-sm">${formatMoney(t.amount)}</p>
          ${statusBadge(t.status)}
        </div>
      </div>`
    )
    .join('');
}

async function loadWallet() {
  const { user, stats } = await refreshUserSummary();
  document.getElementById('wallet-available').textContent = formatMoney(user.balance);
  document.getElementById('wallet-deposited').textContent = formatMoney(stats.total_deposited);
  document.getElementById('wallet-tasks').textContent = formatMoney(stats.total_tasks);
  document.getElementById('wallet-referrals').textContent = formatMoney(stats.total_referrals);
  document.getElementById('wallet-pending-dep').textContent = formatMoney(stats.pending_deposits);
  document.getElementById('wallet-withdrawn').textContent = formatMoney(stats.total_withdrawn);
}

async function loadDepositPage() {
  await refreshUserSummary();
  const nums = await api('/api/payment-numbers');
  document.getElementById('deposit-bkash-num').textContent = nums.bkash_number;
  document.getElementById('deposit-nagad-num').textContent = nums.nagad_number;

  const { deposits } = await api('/api/deposits');
  const list = document.getElementById('user-deposits-list');
  if (!deposits.length) {
    list.innerHTML = '<p class="text-sm text-slate-400">No deposit requests submitted yet.</p>';
    return;
  }
  list.innerHTML = deposits
    .map(
      (d) => `
      <div class="flex flex-col sm:flex-row sm:items-center justify-between p-3 rounded-xl bg-slate-50 border border-slate-200 gap-2">
        <div>
          <p class="font-semibold text-sm">${escapeHtml(d.method)} • TrxID: <span class="font-mono">${escapeHtml(d.trx_id)}</span></p>
          <p class="text-xs text-slate-500">From: ${escapeHtml(d.sender_number)} • ${escapeHtml(d.created_at)}</p>
        </div>
        <div class="flex items-center gap-3">
          <span class="font-bold text-sm">${formatMoney(d.amount)}</span>
          ${statusBadge(d.status)}
        </div>
      </div>`
    )
    .join('');
}

async function handleDeposit(e) {
  e.preventDefault();
  try {
    const res = await api('/api/deposits', {
      method: 'POST',
      body: JSON.stringify({
        method: document.getElementById('dep-method').value,
        amount: document.getElementById('dep-amount').value,
        sender_number: document.getElementById('dep-sender').value,
        trx_id: document.getElementById('dep-trx').value
      })
    });
    showToast(res.message);
    e.target.reset();
    await loadDepositPage();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function loadWithdrawPage() {
  await refreshUserSummary();
  const { withdrawals } = await api('/api/withdrawals');
  const list = document.getElementById('user-withdrawals-list');
  if (!withdrawals.length) {
    list.innerHTML = '<p class="text-sm text-slate-400">No withdrawal requests yet.</p>';
    return;
  }
  list.innerHTML = withdrawals
    .map(
      (w) => `
      <div class="flex flex-col sm:flex-row sm:items-center justify-between p-3 rounded-xl bg-slate-50 border border-slate-200 gap-2">
        <div>
          <p class="font-semibold text-sm">${escapeHtml(w.method)} • To: ${escapeHtml(w.account_number)}</p>
          <p class="text-xs text-slate-500">${escapeHtml(w.created_at)}</p>
        </div>
        <div class="flex items-center gap-3">
          <span class="font-bold text-sm">${formatMoney(w.amount)}</span>
          ${statusBadge(w.status)}
        </div>
      </div>`
    )
    .join('');
}

async function handleWithdraw(e) {
  e.preventDefault();
  try {
    const res = await api('/api/withdrawals', {
      method: 'POST',
      body: JSON.stringify({
        method: document.getElementById('wd-method').value,
        account_number: document.getElementById('wd-account').value,
        amount: document.getElementById('wd-amount').value
      })
    });
    showToast(res.message);
    e.target.reset();
    await loadWithdrawPage();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function loadTasks() {
  await refreshUserSummary();
  const { tasks } = await api('/api/tasks');
  document.getElementById('tasks-list').innerHTML = tasks
    .map(
      (t) => `
      <div class="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm flex flex-col justify-between gap-4">
        <div>
          <div class="flex items-center justify-between gap-2">
            <h3 class="font-bold text-base">${escapeHtml(t.title)}</h3>
            <span class="text-xs font-bold px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-800">+${t.reward} Demo ৳</span>
          </div>
          <p class="text-sm text-slate-500 mt-1.5">${escapeHtml(t.description)}</p>
        </div>
        ${
          t.claimed_today
            ? `<button disabled class="w-full py-2.5 rounded-xl bg-slate-100 text-slate-500 text-sm font-semibold cursor-not-allowed">Completed Today ✓</button>`
            : `<button onclick="claimTask(${t.id})" class="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold transition">Claim Reward</button>`
        }
      </div>`
    )
    .join('');
}

async function claimTask(id) {
  try {
    const res = await api(`/api/tasks/${id}/claim`, { method: 'POST' });
    showToast(res.message);
    await loadTasks();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function loadReferrals() {
  await refreshUserSummary();
  const data = await api('/api/referrals');
  document.getElementById('ref-code-display').textContent = data.referral_code;
  document.getElementById('ref-count').textContent = data.invited_count;
  document.getElementById('ref-bonus').textContent = formatMoney(data.total_bonus);

  const list = document.getElementById('ref-users-list');
  if (!data.invited_users.length) {
    list.innerHTML = '<p class="text-sm text-slate-400">No friends invited yet.</p>';
    return;
  }
  list.innerHTML = data.invited_users
    .map(
      (u) => `
      <div class="flex items-center justify-between py-2 border-b border-slate-100 last:border-0 text-sm">
        <span class="font-medium">${escapeHtml(u.name)}</span>
        <span class="text-xs text-slate-400">${escapeHtml(u.created_at)}</span>
      </div>`
    )
    .join('');
}

async function loadHistory() {
  await refreshUserSummary();
  const { transactions } = await api('/api/transactions');
  const list = document.getElementById('history-list');
  if (!transactions.length) {
    list.innerHTML = '<p class="p-6 text-sm text-slate-400">No transaction history found.</p>';
    return;
  }
  list.innerHTML = transactions
    .map(
      (t) => `
      <div class="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div>
          <p class="font-semibold text-sm text-slate-900">${escapeHtml(t.description)}</p>
          <p class="text-xs text-slate-400">${escapeHtml(t.type)} • ${escapeHtml(t.created_at)}</p>
        </div>
        <div class="flex items-center gap-3">
          <span class="font-bold text-sm">${formatMoney(t.amount)}</span>
          ${statusBadge(t.status)}
        </div>
      </div>`
    )
    .join('');
}

async function checkAdminState() {
  const status = await api('/api/admin/status');
  const gate = document.getElementById('admin-auth-gate');
  const panel = document.getElementById('admin-panel');

  if (status.verified) {
    gate.classList.add('hidden');
    panel.classList.remove('hidden');
    await loadAdminDashboard();
  } else {
    panel.classList.add('hidden');
    gate.classList.remove('hidden');
    document.getElementById('admin-login-form').classList.toggle('hidden', status.hasCandidate);
    document.getElementById('admin-pin-form').classList.toggle('hidden', !status.hasCandidate);
  }
}

async function handleAdminLogin(e) {
  e.preventDefault();
  try {
    const res = await api('/api/admin/login', {
      method: 'POST',
      body: JSON.stringify({
        email: document.getElementById('admin-email').value,
        password: document.getElementById('admin-password').value
      })
    });
    showToast(res.message);
    await checkAdminState();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function handleAdminPin(e) {
  e.preventDefault();
  try {
    const res = await api('/api/admin/verify-code', {
      method: 'POST',
      body: JSON.stringify({ code: document.getElementById('admin-pin').value })
    });
    showToast(res.message);
    document.getElementById('admin-pin').value = '';
    await checkAdminState();
  } catch (err) {
    showToast(err.message, 'error');
  }
}

async function logoutAdmin() {
  await api('/api/admin/logout', { method: 'POST' });
  showToast('Admin locked.');
  await checkAdminState();
}

async function loadAdminDashboard() {
  const data = await api('/api/admin/dashboard');
  document.getElementById('adm-users-count').textContent = data.counts.total_users;
  document.getElementById('adm-dep-count').textContent = data.counts.pending_deposits;
  document.getElementById('adm-wd-count').textContent = data.counts.pending_withdrawals;

  document.getElementById('adm-bkash').value = data.payment_numbers.bkash_number;
  document.getElementById('adm-nagad').value = data.payment_numbers.nagad_number;

  const depList = document.getElementById('adm-deposits-list');
  if (!data.deposits.length) {
    depList.innerHTML = '<p class="text-sm text-slate-400">No deposits found.</p>';
  } else {
    depList.innerHTML = data.deposits
      .map(
        (d) => `
        <div class="p-4 rounded-xl border border-slate-200 bg-slate-50 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div class="flex items-center gap-2">
              <span class="font-bold text-sm">${escapeHtml(d.user_name)}</span>
              ${statusBadge(d.status)}
            </div>
            <p class="text-xs text-slate-600 mt-1">
              ${escapeHtml(d.method)} • Amount: <strong>${formatMoney(d.amount)}</strong> • TrxID: <span class="font-mono font-semibold">${escapeHtml(d.trx_id)}</span>
            </p>
            <p class="text-xs text-slate-400">Sender: ${escapeHtml(d.sender_number)} • ${escapeHtml(d.user_email)}</p>
          </div>
          ${
            d.status === 'PENDING'
              ? `<div class="flex gap-2 shrink-0">
                  <button onclick="adminDepositAction(${d.id}, 'approve')" class="px-3.5 py-2 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700">Approve</button>
                  <button onclick="adminDepositAction(${d.id}, 'reject')" class="px-3.5 py-2 rounded-lg bg-rose-600 text-white text-xs font-semibold hover:bg-rose-700">Reject</button>
                </div>`
              : ''
          }
        </div>`
      )
      .join('');
  }

  const wdList = document.getElementById('adm-withdrawals-list');
  if (!data.withdrawals.length) {
    wdList.innerHTML = '<p class="text-sm text-slate-400">No withdrawals found.</p>';
  } else {
    wdList.innerHTML = data.withdrawals
      .map(
        (w) => `
        <div class="p-4 rounded-xl border border-slate-200 bg-slate-50 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div class="flex items-center gap-2">
              <span class="font-bold text-sm">${escapeHtml(w.user_name)}</span>
              ${statusBadge(w.status)}
            </div>
            <p class="text-xs text-slate-600 mt-1">
              ${escapeHtml(w.method)} • Amount: <strong>${formatMoney(w.amount)}</strong> • Account: <span class="font-mono font-semibold">${escapeHtml(w.account_number)}</span>
            </p>
            <p class="text-xs text-slate-400">${escapeHtml(w.user_email)} • ${escapeHtml(w.created_at)}</p>
          </div>
          ${
            w.status === 'PENDING'
              ? `<div class="flex gap-2 shrink-0">
                  <button onclick="adminWithdrawAction(${w.id}, 'approve')" class="px-3.5 py-2 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700">Approve</button>
                  <button onclick="adminWithdrawAction(${w.id}, 'reject')" class="px-3.5 py-2 rounded-lg bg-rose-600 text-white text-xs font-semibold hover:bg-rose-700">Reject & Refund</button>
                </div>`
              : ''
          }
        </div>`
      )
      .join('');
  }
}

async function adminDepositAction(id, action) {
  try {
    const res = await api(`/api/admin/deposits/${id}/${action}`, { method: 'POST' });
    showToast(res.message);
    await loadAdminDashboard();
  } catch (err) {
    showToast(err.message, 'error');
    await loadAdminDashboard();
  }
}

async function adminWithdrawAction(id, action) {
  try {
    const res = await api(`/api/admin/withdrawals/${id}/${action}`, { method: 'POST' });
    showToast(res.message);
    await loadAdminDashboard();
  } catch (err) {
    showToast(err.message, 'error');
    await loadAdminDashboard();
  }
}

async function handleUpdateNumbers(e) {
  e.preventDefault();
  try {
    const res = await api('/api/admin/payment-numbers', {
      method: 'PUT',
      body: JSON.stringify({
        bkash_number: document.getElementById('adm-bkash').value,
        nagad_number: document.getElementById('adm-nagad').value
      })
    });
    showToast(res.message);
  } catch (err) {
    showToast(err.message, 'error');
  }
}

initSession();
