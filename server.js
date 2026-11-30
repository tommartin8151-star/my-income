const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const sqlite = require('node:sqlite');
const crypto = require('crypto');
const path = require('path');

const SqliteDB = sqlite.Database || sqlite.DatabaseSync;
const app = express();
const PORT = process.env.PORT || 3000;

app.set('trust proxy', 1);

const ADMIN_6DIGIT_CODE = process.env.ADMIN_6DIGIT_CODE || '482916';
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'myincome.db');

const db = new SqliteDB(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

function runTx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch {}
    throw err;
  }
}

function isUniqueError(err) {
  return (
    err &&
    (err.code === 'SQLITE_CONSTRAINT_UNIQUE' ||
      err.errcode === 2067 ||
      (typeof err.message === 'string' && err.message.includes('UNIQUE constraint failed')))
  );
}

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    phone TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    balance REAL NOT NULL DEFAULT 0,
    referral_code TEXT NOT NULL UNIQUE,
    referred_by INTEGER,
    is_admin INTEGER NOT NULL DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (referred_by) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS deposits (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    method TEXT NOT NULL CHECK(method IN ('bKash', 'Nagad')),
    assigned_number TEXT,
    sender_number TEXT,
    trx_id TEXT UNIQUE,
    amount REAL NOT NULL CHECK(amount > 0),
    status TEXT NOT NULL DEFAULT 'WAITING_NUMBER' CHECK(status IN ('WAITING_NUMBER', 'NUMBER_SENT', 'PENDING', 'APPROVED', 'REJECTED')),
    reviewed_by INTEGER,
    reviewed_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id),
    FOREIGN KEY (reviewed_by) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS withdrawals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    method TEXT NOT NULL CHECK(method IN ('bKash', 'Nagad')),
    account_number TEXT NOT NULL,
    amount REAL NOT NULL CHECK(amount > 0),
    status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING', 'APPROVED', 'REJECTED')),
    reviewed_by INTEGER,
    reviewed_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id),
    FOREIGN KEY (reviewed_by) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    reward REAL NOT NULL CHECK(reward > 0)
  );

  CREATE TABLE IF NOT EXISTS task_claims (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    task_id INTEGER NOT NULL,
    claimed_date TEXT NOT NULL,
    reward REAL NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(user_id, task_id, claimed_date),
    FOREIGN KEY (user_id) REFERENCES users(id),
    FOREIGN KEY (task_id) REFERENCES tasks(id)
  );

  CREATE TABLE IF NOT EXISTS transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    type TEXT NOT NULL CHECK(type IN ('DEPOSIT', 'WITHDRAW', 'TASK_REWARD', 'REFERRAL_BONUS', 'WITHDRAW_REFUND')),
    amount REAL NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('PENDING', 'APPROVED', 'REJECTED', 'COMPLETED')),
    description TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );
`);

// Safe migration if older deposits table had NOT NULL on trx_id
try {
  const cols = db.prepare('PRAGMA table_info(deposits)').all();
  const trxCol = cols.find((c) => c.name === 'trx_id');
  if (trxCol && trxCol.notnull === 1) {
    db.exec(`
      ALTER TABLE deposits RENAME TO deposits_old;
      CREATE TABLE deposits (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        method TEXT NOT NULL CHECK(method IN ('bKash', 'Nagad')),
        assigned_number TEXT,
        sender_number TEXT,
        trx_id TEXT UNIQUE,
        amount REAL NOT NULL CHECK(amount > 0),
        status TEXT NOT NULL DEFAULT 'WAITING_NUMBER' CHECK(status IN ('WAITING_NUMBER', 'NUMBER_SENT', 'PENDING', 'APPROVED', 'REJECTED')),
        reviewed_by INTEGER,
        reviewed_at DATETIME,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id),
        FOREIGN KEY (reviewed_by) REFERENCES users(id)
      );
      INSERT INTO deposits (id, user_id, method, sender_number, trx_id, amount, status, reviewed_by, reviewed_at, created_at)
      SELECT id, user_id, method, sender_number, trx_id, amount, status, reviewed_by, reviewed_at, created_at FROM deposits_old;
      DROP TABLE deposits_old;
    `);
  }
} catch (e) {
  console.error('Migration check:', e.message);
}

function seedDatabase() {
  const adminExists = db.prepare('SELECT id FROM users WHERE is_admin = 1').get();
  if (!adminExists) {
    const hash = bcrypt.hashSync('Admin@1234', 10);
    db.prepare(`
      INSERT INTO users (name, phone, email, password_hash, balance, referral_code, is_admin)
      VALUES (?, ?, ?, ?, 0, ?, 1)
    `).run('System Admin', '01700000000', 'admin@myincome.demo', hash, 'MIADMIN1');
  }

  const setSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  setSetting.run('admin_whatsapp', '01700000000');
  setSetting.run('bkash_number', '01700-000000');
  setSetting.run('nagad_number', '01800-000000');

  const taskCount = db.prepare('SELECT COUNT(*) AS count FROM tasks').get().count;
  if (taskCount === 0) {
    const insertTask = db.prepare('INSERT INTO tasks (title, description, reward) VALUES (?, ?, ?)');
    insertTask.run('Daily Check-In', 'Open My Income and verify your active session today.', 25);
    insertTask.run('Explore Demo Wallet', 'Review your wallet summary and transaction ledger.', 35);
    insertTask.run('Share Referral Link', 'Copy your referral code to invite a demo friend.', 40);
    insertTask.run('Complete Profile Review', 'Confirm your account security and mobile details.', 50);
  }
}
seedDatabase();

app.use(express.json());
app.use(
  session({
    secret: SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, sameSite: 'lax', maxAge: 1000 * 60 * 60 * 12 }
  })
);
app.use(express.static(path.join(__dirname, 'public')));

function generateReferralCode() {
  return 'MI' + crypto.randomBytes(3).toString('hex').toUpperCase();
}

function getTodayDateString() {
  return new Date().toISOString().slice(0, 10);
}

function formatBdWhatsapp(raw) {
  let digits = String(raw || '').replace(/\D/g, '');
  if (digits.startsWith('01') && digits.length === 11) {
    digits = '88' + digits;
  }
  return digits;
}

function safePinCompare(inputPin, expectedPin) {
  const a = Buffer.from(String(inputPin || ''));
  const b = Buffer.from(String(expectedPin || ''));
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function requireUser(req, res, next) {
  if (!req.session.userId) return res.status(401).json({ error: 'Please log in first.' });
  const user = db.prepare('SELECT id, name, phone, email, balance, referral_code, is_admin, created_at FROM users WHERE id = ?').get(req.session.userId);
  if (!user) return res.status(401).json({ error: 'Session expired. Please log in again.' });
  req.user = user;
  next();
}

function requireAdmin(req, res, next) {
  if (!req.session.adminCandidateId || req.session.adminVerified !== true) {
    return res.status(403).json({ error: 'Admin authentication and 6-digit verification required.' });
  }
  const admin = db.prepare('SELECT id, name, email, is_admin FROM users WHERE id = ? AND is_admin = 1').get(req.session.adminCandidateId);
  if (!admin) return res.status(403).json({ error: 'Unauthorized admin account.' });
  req.admin = admin;
  next();
}

// ==================== AUTH ====================

app.post('/api/auth/register', (req, res) => {
  const { name, phone, email, password, referralCode } = req.body;
  if (!name || !phone || !email || !password) return res.status(400).json({ error: 'All fields are required.' });
  if (String(password).length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters.' });

  const normalizedEmail = String(email).trim().toLowerCase();
  const cleanPhone = String(phone).trim();
  const cleanName = String(name).trim();

  try {
    const userId = runTx(() => {
      let referrer = null;
      if (referralCode && String(referralCode).trim()) {
        referrer = db.prepare('SELECT id, name FROM users WHERE referral_code = ?').get(String(referralCode).trim().toUpperCase());
        if (!referrer) throw new Error('INVALID_REFERRAL');
      }
      const passwordHash = bcrypt.hashSync(password, 10);
      let newRefCode = generateReferralCode();
      while (db.prepare('SELECT id FROM users WHERE referral_code = ?').get(newRefCode)) {
        newRefCode = generateReferralCode();
      }
      const info = db.prepare(`
        INSERT INTO users (name, phone, email, password_hash, balance, referral_code, referred_by)
        VALUES (?, ?, ?, ?, 0, ?, ?)
      `).run(cleanName, cleanPhone, normalizedEmail, passwordHash, newRefCode, referrer ? referrer.id : null);
      const newUserId = Number(info.lastInsertRowid);

      if (referrer) {
        const bonus = 50;
        db.prepare('UPDATE users SET balance = balance + ? WHERE id = ?').run(bonus, referrer.id);
        db.prepare(`
          INSERT INTO transactions (user_id, type, amount, status, description)
          VALUES (?, 'REFERRAL_BONUS', ?, 'COMPLETED', ?)
        `).run(referrer.id, bonus, `Demo referral bonus for inviting ${cleanName}`);
      }
      return newUserId;
    });
    req.session.userId = userId;
    res.status(201).json({ message: 'Registration successful!' });
  } catch (err) {
    if (err.message === 'INVALID_REFERRAL') return res.status(400).json({ error: 'Invalid referral code.' });
    if (isUniqueError(err)) return res.status(409).json({ error: 'Email already exists.' });
    res.status(500).json({ error: 'Registration failed.' });
  }
});

app.post('/api/auth/login', (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) return res.status(400).json({ error: 'Email and password are required.' });
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(String(email).trim().toLowerCase());
  if (!user || !bcrypt.compareSync(password, user.password_hash)) {
    return res.status(401).json({ error: 'Invalid email or password.' });
  }
  req.session.userId = Number(user.id);
  res.json({ message: 'Logged in successfully.' });
});

app.post('/api/auth/logout', (req, res) => {
  req.session.userId = null;
  res.json({ message: 'Logged out.' });
});

// ==================== USER ROUTES ====================

app.get('/api/me', requireUser, (req, res) => {
  const stats = db.prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN type = 'DEPOSIT' AND status = 'APPROVED' THEN amount ELSE 0 END), 0) AS total_deposited,
      COALESCE(SUM(CASE WHEN type = 'TASK_REWARD' AND status = 'COMPLETED' THEN amount ELSE 0 END), 0) AS total_tasks,
      COALESCE(SUM(CASE WHEN type = 'REFERRAL_BONUS' AND status = 'COMPLETED' THEN amount ELSE 0 END), 0) AS total_referrals,
      COALESCE(SUM(CASE WHEN type = 'WITHDRAW' AND status = 'APPROVED' THEN amount ELSE 0 END), 0) AS total_withdrawn
    FROM transactions WHERE user_id = ?
  `).get(req.user.id);

  const pendingDeposits = db
    .prepare("SELECT COALESCE(SUM(amount), 0) AS total FROM deposits WHERE user_id = ? AND status IN ('WAITING_NUMBER', 'NUMBER_SENT', 'PENDING')")
    .get(req.user.id).total;

  res.json({ user: req.user, stats: { ...stats, pending_deposits: pendingDeposits } });
});

// Step 1: User requests deposit -> Creates WAITING_NUMBER row & returns WhatsApp link
app.post('/api/deposits/request', requireUser, (req, res) => {
  const { method, amount } = req.body;
  const numAmount = Number(amount);

  if (!['bKash', 'Nagad'].includes(method)) return res.status(400).json({ error: 'Select bKash or Nagad.' });
  if (!Number.isFinite(numAmount) || numAmount < 50 || numAmount > 100000) {
    return res.status(400).json({ error: 'Deposit amount must be between 50 and 100,000 Demo BDT.' });
  }

  const info = db.prepare(`
    INSERT INTO deposits (user_id, method, amount, status)
    VALUES (?, ?, ?, 'WAITING_NUMBER')
  `).run(req.user.id, method, numAmount);

  const depositId = Number(info.lastInsertRowid);
  const rawWa = db.prepare("SELECT value FROM settings WHERE key = 'admin_whatsapp'").get()?.value || '';
  const waDigits = formatBdWhatsapp(rawWa);

  const msg = `Assalamu Alaikum Admin,\nI want to deposit in My Income.\nRequest ID: #${depositId}\nName: ${req.user.name}\nPhone: ${req.user.phone}\nMethod: ${method}\nAmount: ${numAmount} Demo BDT\nPlease give me your ${method} number.`;
  const whatsappUrl = `https://wa.me/${waDigits}?text=${encodeURIComponent(msg)}`;

  res.status(201).json({
    depositId,
    whatsappUrl,
    message: 'Request created! Tap the WhatsApp button to message Admin and get the payment number.'
  });
});

// Step 2: User submits Sender Number & TrxID after sending money (Still NEVER adds balance!)
app.post('/api/deposits/:id/submit-trx', requireUser, (req, res) => {
  const depositId = Number(req.params.id);
  const { sender_number, trx_id } = req.body;

  if (!sender_number || String(sender_number).trim().length < 8) {
    return res.status(400).json({ error: 'Enter a valid sender number.' });
  }
  if (!trx_id || String(trx_id).trim().length < 4) {
    return res.status(400).json({ error: 'Enter a valid Transaction ID.' });
  }

  const cleanTrxId = String(trx_id).trim().toUpperCase();
  const cleanSender = String(sender_number).trim();

  try {
    runTx(() => {
      const upd = db.prepare(`
        UPDATE deposits
        SET sender_number = ?, trx_id = ?, status = 'PENDING'
        WHERE id = ? AND user_id = ? AND status IN ('WAITING_NUMBER', 'NUMBER_SENT')
      `).run(cleanSender, cleanTrxId, depositId, req.user.id);

      if (Number(upd.changes) !== 1) throw new Error('NOT_ELIGIBLE');

      const dep = db.prepare('SELECT * FROM deposits WHERE id = ?').get(depositId);
      db.prepare(`
        INSERT INTO transactions (user_id, type, amount, status, description)
        VALUES (?, 'DEPOSIT', ?, 'PENDING', ?)
      `).run(req.user.id, dep.amount, `${dep.method} deposit #${depositId} (TrxID: ${cleanTrxId}) - Awaiting Admin Approval`);
    });

    res.json({ message: 'TrxID submitted! Balance will be added after Admin verifies and approves it.' });
  } catch (err) {
    if (isUniqueError(err)) return res.status(409).json({ error: 'This Transaction ID has already been submitted.' });
    if (err.message === 'NOT_ELIGIBLE') return res.status(400).json({ error: 'Deposit request not found or already submitted.' });
    res.status(500).json({ error: 'Could not submit TrxID.' });
  }
});

app.get('/api/deposits', requireUser, (req, res) => {
  const rows = db
    .prepare('SELECT id, method, assigned_number, sender_number, trx_id, amount, status, created_at FROM deposits WHERE user_id = ? ORDER BY id DESC')
    .all(req.user.id);
  const rawWa = db.prepare("SELECT value FROM settings WHERE key = 'admin_whatsapp'").get()?.value || '';
  res.json({ deposits: rows, adminWhatsappDigits: formatBdWhatsapp(rawWa) });
});

// Withdrawals
app.post('/api/withdrawals', requireUser, (req, res) => {
  const { method, account_number, amount } = req.body;
  const numAmount = Number(amount);

  if (!['bKash', 'Nagad'].includes(method)) return res.status(400).json({ error: 'Select bKash or Nagad.' });
  if (!account_number || String(account_number).trim().length < 8) return res.status(400).json({ error: 'Enter a valid account number.' });
  if (!Number.isFinite(numAmount) || numAmount < 100 || numAmount > 50000) {
    return res.status(400).json({ error: 'Withdrawal amount must be between 100 and 50,000 Demo BDT.' });
  }

  const cleanAcc = String(account_number).trim();
  try {
    runTx(() => {
      const upd = db.prepare('UPDATE users SET balance = balance - ? WHERE id = ? AND balance >= ?').run(numAmount, req.user.id, numAmount);
      if (Number(upd.changes) !== 1) throw new Error('INSUFFICIENT_BALANCE');

      db.prepare('INSERT INTO withdrawals (user_id, method, account_number, amount, status) VALUES (?, ?, ?, ?, \'PENDING\')')
        .run(req.user.id, method, cleanAcc, numAmount);
      db.prepare("INSERT INTO transactions (user_id, type, amount, status, description) VALUES (?, 'WITHDRAW', ?, 'PENDING', ?)")
        .run(req.user.id, numAmount, `${method} demo withdrawal to ${cleanAcc} - Pending Review`);
    });
    res.status(201).json({ message: 'Withdrawal request submitted for admin review.' });
  } catch (err) {
    if (err.message === 'INSUFFICIENT_BALANCE') return res.status(400).json({ error: 'Insufficient demo wallet balance.' });
    res.status(500).json({ error: 'Could not submit withdrawal request.' });
  }
});

app.get('/api/withdrawals', requireUser, (req, res) => {
  const rows = db.prepare('SELECT id, method, account_number, amount, status, created_at FROM withdrawals WHERE user_id = ? ORDER BY id DESC').all(req.user.id);
  res.json({ withdrawals: rows });
});

// Daily Tasks
app.get('/api/tasks', requireUser, (req, res) => {
  const today = getTodayDateString();
  const tasks = db.prepare(`
    SELECT t.id, t.title, t.description, t.reward,
      CASE WHEN tc.id IS NOT NULL THEN 1 ELSE 0 END AS claimed_today
    FROM tasks t
    LEFT JOIN task_claims tc ON tc.task_id = t.id AND tc.user_id = ? AND tc.claimed_date = ?
    ORDER BY t.id ASC
  `).all(req.user.id, today);
  res.json({ tasks });
});

app.post('/api/tasks/:id/claim', requireUser, (req, res) => {
  const taskId = Number(req.params.id);
  const today = getTodayDateString();
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId);
  if (!task) return res.status(404).json({ error: 'Task not found.' });

  try {
    runTx(() => {
      db.prepare('INSERT INTO task_claims (user_id, task_id, claimed_date, reward) VALUES (?, ?, ?, ?)').run(req.user.id, task.id, today, task.reward);
      db.prepare('UPDATE users SET balance = balance + ? WHERE id = ?').run(task.reward, req.user.id);
      db.prepare("INSERT INTO transactions (user_id, type, amount, status, description) VALUES (?, 'TASK_REWARD', ?, 'COMPLETED', ?)")
        .run(req.user.id, task.reward, `Daily task completed: ${task.title}`);
    });
    res.json({ message: `+${task.reward} Demo BDT added for "${task.title}"!` });
  } catch (err) {
    if (isUniqueError(err)) return res.status(409).json({ error: 'Already claimed today.' });
    res.status(500).json({ error: 'Failed to claim task reward.' });
  }
});

// Referrals & History
app.get('/api/referrals', requireUser, (req, res) => {
  const invited = db.prepare('SELECT name, created_at FROM users WHERE referred_by = ? ORDER BY id DESC').all(req.user.id);
  const bonusTotal = db.prepare("SELECT COALESCE(SUM(amount), 0) AS total FROM transactions WHERE user_id = ? AND type = 'REFERRAL_BONUS'").get(req.user.id).total;
  res.json({ referral_code: req.user.referral_code, invited_count: invited.length, total_bonus: bonusTotal, invited_users: invited });
});

app.get('/api/transactions', requireUser, (req, res) => {
  const rows = db.prepare('SELECT id, type, amount, status, description, created_at FROM transactions WHERE user_id = ? ORDER BY id DESC LIMIT 100').all(req.user.id);
  res.json({ transactions: rows });
});

// ==================== ADMIN ROUTES ====================

app.get('/api/admin/status', (req, res) => {
  res.json({ hasCandidate: Boolean(req.session.adminCandidateId), verified: Boolean(req.session.adminVerified) });
});

app.post('/api/admin/login', (req, res) => {
  const { email, password } = req.body;
  const admin = db.prepare('SELECT * FROM users WHERE email = ? AND is_admin = 1').get(String(email || '').trim().toLowerCase());
  if (!admin || !bcrypt.compareSync(String(password || ''), admin.password_hash)) {
    return res.status(401).json({ error: 'Invalid admin credentials.' });
  }
  req.session.adminCandidateId = Number(admin.id);
  req.session.adminVerified = false;
  res.json({ message: 'Enter the 6-digit admin verification code.' });
});

app.post('/api/admin/verify-code', (req, res) => {
  if (!req.session.adminCandidateId) return res.status(401).json({ error: 'Complete step 1 login first.' });
  const code = String(req.body.code || '').trim();
  if (!/^\d{6}$/.test(code) || !safePinCompare(code, ADMIN_6DIGIT_CODE)) {
    return res.status(403).json({ error: 'Incorrect 6-digit verification code.' });
  }
  req.session.adminVerified = true;
  res.json({ message: 'Admin session verified.' });
});

app.post('/api/admin/logout', (req, res) => {
  req.session.adminCandidateId = null;
  req.session.adminVerified = false;
  res.json({ message: 'Admin locked.' });
});

app.get('/api/admin/dashboard', requireAdmin, (req, res) => {
  const deposits = db.prepare(`
    SELECT d.*, u.name AS user_name, u.email AS user_email, u.phone AS user_phone
    FROM deposits d JOIN users u ON u.id = d.user_id
    ORDER BY CASE WHEN d.status IN ('PENDING', 'WAITING_NUMBER', 'NUMBER_SENT') THEN 0 ELSE 1 END, d.id DESC
    LIMIT 100
  `).all();

  const withdrawals = db.prepare(`
    SELECT w.*, u.name AS user_name, u.email AS user_email
    FROM withdrawals w JOIN users u ON u.id = w.user_id
    ORDER BY CASE WHEN w.status = 'PENDING' THEN 0 ELSE 1 END, w.id DESC
    LIMIT 100
  `).all();

  const getSet = (k) => db.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value || '';
  const counts = {
    total_users: db.prepare('SELECT COUNT(*) AS c FROM users WHERE is_admin = 0').get().c,
    pending_deposits: db.prepare("SELECT COUNT(*) AS c FROM deposits WHERE status IN ('WAITING_NUMBER', 'NUMBER_SENT', 'PENDING')").get().c,
    pending_withdrawals: db.prepare("SELECT COUNT(*) AS c FROM withdrawals WHERE status = 'PENDING'").get().c
  };

  res.json({
    counts,
    deposits,
    withdrawals,
    payment_numbers: {
      admin_whatsapp: getSet('admin_whatsapp'),
      bkash_number: getSet('bkash_number'),
      nagad_number: getSet('nagad_number')
    }
  });
});

// Admin assigns payment number to a user's deposit request
app.post('/api/admin/deposits/:id/assign-number', requireAdmin, (req, res) => {
  const depositId = Number(req.params.id);
  const num = String(req.body.assigned_number || '').trim();
  if (num.length < 8) return res.status(400).json({ error: 'Enter a valid payment number.' });

  const upd = db.prepare(`
    UPDATE deposits SET assigned_number = ?, status = 'NUMBER_SENT'
    WHERE id = ? AND status IN ('WAITING_NUMBER', 'NUMBER_SENT')
  `).run(num, depositId);

  if (Number(upd.changes) !== 1) {
    return res.status(409).json({ error: 'Cannot assign number in current deposit status.' });
  }
  res.json({ message: 'Payment number sent to user.' });
});

// Admin approves deposit (STRICTLY prevents duplicate approvals & requires PENDING with TrxID)
app.post('/api/admin/deposits/:id/approve', requireAdmin, (req, res) => {
  const depositId = Number(req.params.id);
  try {
    runTx(() => {
      const upd = db.prepare(`
        UPDATE deposits SET status = 'APPROVED', reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP
        WHERE id = ? AND status = 'PENDING' AND trx_id IS NOT NULL
      `).run(req.admin.id, depositId);

      if (Number(upd.changes) !== 1) throw new Error('ALREADY_PROCESSED');
      const d = db.prepare('SELECT * FROM deposits WHERE id = ?').get(depositId);
      db.prepare('UPDATE users SET balance = balance + ? WHERE id = ?').run(d.amount, d.user_id);
      db.prepare("INSERT INTO transactions (user_id, type, amount, status, description) VALUES (?, 'DEPOSIT', ?, 'APPROVED', ?)")
        .run(d.user_id, d.amount, `${d.method} deposit approved by Admin (TrxID: ${d.trx_id})`);
    });
    res.json({ message: 'Deposit approved and demo balance credited.' });
  } catch {
    res.status(409).json({ error: 'Deposit already processed or user has not submitted TrxID yet.' });
  }
});

app.post('/api/admin/deposits/:id/reject', requireAdmin, (req, res) => {
  const depositId = Number(req.params.id);
  try {
    runTx(() => {
      const upd = db.prepare(`
        UPDATE deposits SET status = 'REJECTED', reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP
        WHERE id = ? AND status IN ('WAITING_NUMBER', 'NUMBER_SENT', 'PENDING')
      `).run(req.admin.id, depositId);
      if (Number(upd.changes) !== 1) throw new Error('ALREADY_PROCESSED');
      const d = db.prepare('SELECT * FROM deposits WHERE id = ?').get(depositId);
      db.prepare("INSERT INTO transactions (user_id, type, amount, status, description) VALUES (?, 'DEPOSIT', ?, 'REJECTED', ?)")
        .run(d.user_id, d.amount, `${d.method} deposit request #${d.id} rejected by Admin`);
    });
    res.json({ message: 'Deposit rejected.' });
  } catch {
    res.status(409).json({ error: 'Deposit already finalized.' });
  }
});

app.post('/api/admin/withdrawals/:id/approve', requireAdmin, (req, res) => {
  const withdrawId = Number(req.params.id);
  try {
    runTx(() => {
      const upd = db.prepare(`
        UPDATE withdrawals SET status = 'APPROVED', reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP
        WHERE id = ? AND status = 'PENDING'
      `).run(req.admin.id, withdrawId);
      if (Number(upd.changes) !== 1) throw new Error('ALREADY_PROCESSED');
      const w = db.prepare('SELECT * FROM withdrawals WHERE id = ?').get(withdrawId);
      db.prepare("INSERT INTO transactions (user_id, type, amount, status, description) VALUES (?, 'WITHDRAW', ?, 'APPROVED', ?)")
        .run(w.user_id, w.amount, `${w.method} demo withdrawal approved to ${w.account_number}`);
    });
    res.json({ message: 'Withdrawal marked as approved.' });
  } catch {
    res.status(409).json({ error: 'Withdrawal already processed.' });
  }
});

app.post('/api/admin/withdrawals/:id/reject', requireAdmin, (req, res) => {
  const withdrawId = Number(req.params.id);
  try {
    runTx(() => {
      const upd = db.prepare(`
        UPDATE withdrawals SET status = 'REJECTED', reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP
        WHERE id = ? AND status = 'PENDING'
      `).run(req.admin.id, withdrawId);
      if (Number(upd.changes) !== 1) throw new Error('ALREADY_PROCESSED');
      const w = db.prepare('SELECT * FROM withdrawals WHERE id = ?').get(withdrawId);
      db.prepare('UPDATE users SET balance = balance + ? WHERE id = ?').run(w.amount, w.user_id);
      db.prepare("INSERT INTO transactions (user_id, type, amount, status, description) VALUES (?, 'WITHDRAW_REFUND', ?, 'COMPLETED', ?)")
        .run(w.user_id, w.amount, `Refunded rejected ${w.method} withdrawal (#${w.id})`);
    });
    res.json({ message: 'Withdrawal rejected and demo balance refunded.' });
  } catch {
    res.status(409).json({ error: 'Withdrawal already processed.' });
  }
});

app.put('/api/admin/payment-numbers', requireAdmin, (req, res) => {
  const { admin_whatsapp, bkash_number, nagad_number } = req.body;
  if (!admin_whatsapp || !bkash_number || !nagad_number) {
    return res.status(400).json({ error: 'WhatsApp, bKash, and Nagad numbers are required.' });
  }
  const upsert = db.prepare(`
    INSERT INTO settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `);
  runTx(() => {
    upsert.run('admin_whatsapp', String(admin_whatsapp).trim());
    upsert.run('bkash_number', String(bkash_number).trim());
    upsert.run('nagad_number', String(nagad_number).trim());
  });
  res.json({ message: 'WhatsApp & payment numbers updated successfully.' });
});

app.listen(PORT, () => {
  console.log(`My Income running at http://localhost:${PORT}`);
});
