const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const admin = require('firebase-admin');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
app.set('trust proxy', 1);

const ADMIN_6DIGIT_CODE = process.env.ADMIN_6DIGIT_CODE || '482916';
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'admin@myincome.com').trim().toLowerCase();
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'Admin@1234';
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');

const MIN_DEPOSIT = 1000;
const MAX_DEPOSIT = 10000;
const MIN_WITHDRAW = 300;
const MAX_WITHDRAW = 50000;
const DAILY_PERCENT = 0.05;
const TASK_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const WITHDRAW_COOLDOWN_MS = 6 * 24 * 60 * 60 * 1000; // 6 days
const RESET_CODE_TTL_MS = 15 * 60 * 1000;
const DAYS_OF_WEEK = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function loadServiceAccount() {
  const candidates = ['/etc/secrets/firebase.json', path.join(__dirname, 'firebase.json')];
  for (const filePath of candidates) {
    if (fs.existsSync(filePath)) return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  }
  if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    return JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
  }
  throw new Error('Firebase service account not found.');
}

admin.initializeApp({ credential: admin.credential.cert(loadServiceAccount()) });
const db = admin.firestore();

class FirestoreStore extends session.Store {
  get(sid, cb) {
    db.collection('sessions').doc(sid).get()
      .then((snap) => {
        if (!snap.exists) return cb(null, null);
        const doc = snap.data();
        if (doc.expiresAt && doc.expiresAt < Date.now()) {
          db.collection('sessions').doc(sid).delete().catch(() => {});
          return cb(null, null);
        }
        cb(null, JSON.parse(doc.data));
      })
      .catch((err) => cb(err));
  }
  set(sid, sess, cb) {
    const ttl = sess?.cookie?.maxAge || 1000 * 60 * 60 * 12;
    db.collection('sessions').doc(sid).set({
      data: JSON.stringify(sess),
      expiresAt: Date.now() + ttl
    }).then(() => cb && cb(null)).catch((err) => cb && cb(err));
  }
  destroy(sid, cb) {
    db.collection('sessions').doc(sid).delete()
      .then(() => cb && cb(null)).catch((err) => cb && cb(err));
  }
}

const bdDate = () => new Date(Date.now() + 6 * 60 * 60 * 1000);
const nowIso = () => bdDate().toISOString().replace('T', ' ').slice(0, 19);
const getTodayWeekday = () => DAYS_OF_WEEK[bdDate().getUTCDay()];
const sortByNewest = (arr) => arr.sort((a, b) => (b.created_at_ms || 0) - (a.created_at_ms || 0));
const sha256 = (str) => crypto.createHash('sha256').update(String(str)).digest('hex');

function generateReferralCode() {
  return 'MI' + crypto.randomBytes(3).toString('hex').toUpperCase();
}

function formatBdWhatsapp(raw) {
  let digits = String(raw || '').replace(/\D/g, '');
  if (digits.startsWith('01') && digits.length === 11) digits = '88' + digits;
  return digits;
}

function safeCompare(inputVal, expectedVal) {
  const a = Buffer.from(String(inputVal || ''));
  const b = Buffer.from(String(expectedVal || ''));
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function validateVideoUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return { valid: true, url: '' };
  if (/^https?:\/\/.+/i.test(s)) return { valid: true, url: s.slice(0, 500) };
  return { valid: false, url: '' };
}

function resolveUserBalances(userData, approvedDepositTotal) {
  if (userData.deposit_balance !== undefined && userData.earning_balance !== undefined) {
    const depBal = Number(userData.deposit_balance || 0);
    const earnBal = Number(userData.earning_balance || 0);
    return {
      deposit_balance: depBal,
      earning_balance: earnBal,
      total_balance: Number((depBal + earnBal).toFixed(2))
    };
  }
  // Safe backward compatibility for older accounts
  const depBal = Number(approvedDepositTotal || 0);
  const earnBal = Math.max(0, Number((Number(userData.balance || 0) - depBal).toFixed(2)));
  return {
    deposit_balance: depBal,
    earning_balance: earnBal,
    total_balance: Number((depBal + earnBal).toFixed(2))
  };
}

function checkWorkClosed(settingsData) {
  const offDay = settingsData?.weekly_off_day !== undefined ? settingsData.weekly_off_day : 'Friday';
  const closedNow = Boolean(settingsData?.work_closed_now);
  const today = getTodayWeekday();
  const isClosed = closedNow || (offDay && offDay !== 'None' && today === offDay);
  return { isClosed, offDay, closedNow, today };
}

async function seedDatabase() {
  try {
    const adminQuery = await db.collection('users').where('is_admin', '==', true).limit(1).get();
    if (adminQuery.empty) {
      const hash = bcrypt.hashSync(ADMIN_PASSWORD, 10);
      const userRef = db.collection('users').doc();
      await db.runTransaction(async (tx) => {
        const emailLockRef = db.collection('email_locks').doc(ADMIN_EMAIL);
        if (!(await tx.get(emailLockRef)).exists) {
          tx.set(emailLockRef, { uid: userRef.id });
          tx.set(userRef, {
            id: userRef.id,
            name: 'System Admin',
            phone: '01700000000',
            email: ADMIN_EMAIL,
            password_hash: hash,
            balance: 0,
            deposit_balance: 0,
            earning_balance: 0,
            referral_code: 'MIADMIN1',
            referred_by: null,
            is_admin: true,
            created_at: nowIso(),
            created_at_ms: Date.now()
          });
        }
      });
    }

    const setRef = db.collection('settings').doc('main');
    const setSnap = await setRef.get();
    if (!setSnap.exists) {
      await setRef.set({
        admin_whatsapp: '01700000000',
        bkash_number: '01700-000000',
        nagad_number: '01800-000000',
        notice_enabled: false,
        notice_title: 'Notice & Rules',
        notice_body: '',
        weekly_off_day: 'Friday',
        work_closed_now: false,
        tasks_v3_video_seeded: false
      });
    } else if (setSnap.data().weekly_off_day === undefined) {
      await setRef.set({ weekly_off_day: 'Friday', work_closed_now: false }, { merge: true });
    }

    const refreshedSet = await setRef.get();
    if (!refreshedSet.data()?.tasks_v3_video_seeded) {
      const oldTasks = await db.collection('tasks').get();
      const batch = db.batch();
      oldTasks.forEach((doc) => {
        if (!doc.data().video_url) batch.delete(doc.ref);
      });

      for (let i = 1; i <= 5; i++) {
        const ref = db.collection('tasks').doc(`video_task_${i}`);
        batch.set(ref, {
          id: ref.id,
          order: i,
          title: `Watch Video #${i}`,
          description: 'Watch this video for 15 seconds to earn your reward.',
          video_url: '',
          active: false,
          created_at_ms: Date.now() + i
        });
      }
      batch.set(setRef, { tasks_v3_video_seeded: true }, { merge: true });
      await batch.commit();
    }
  } catch (err) {
    console.error('Seed error:', err.message);
  }
}
seedDatabase();

app.use(express.json());
app.use(
  session({
    store: new FirestoreStore(),
    secret: SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, sameSite: 'lax', maxAge: 1000 * 60 * 60 * 12 }
  })
);
app.use(express.static(path.join(__dirname, 'public')));

async function requireUser(req, res, next) {
  if (!req.session.userId) return res.status(401).json({ error: 'Please log in first.' });
  const snap = await db.collection('users').doc(String(req.session.userId)).get();
  if (!snap.exists) return res.status(401).json({ error: 'Session expired. Please log in again.' });
  const u = snap.data();
  req.userRaw = u;
  req.user = {
    id: snap.id,
    name: u.name,
    phone: u.phone,
    email: u.email,
    referral_code: u.referral_code,
    is_admin: Boolean(u.is_admin),
    created_at: u.created_at
  };
  next();
}

async function requireAdmin(req, res, next) {
  if (!req.session.adminCandidateId || req.session.adminVerified !== true) {
    return res.status(403).json({ error: 'Admin authentication and 6-digit verification required.' });
  }
  const snap = await db.collection('users').doc(String(req.session.adminCandidateId)).get();
  if (!snap.exists || !snap.data().is_admin) {
    return res.status(403).json({ error: 'Unauthorized admin account.' });
  }
  req.admin = { id: snap.id, name: snap.data().name, email: snap.data().email };
  next();
}

// ==================== AUTH & FORGOT PASSWORD ====================

app.post('/api/auth/register', async (req, res) => {
  const { name, phone, email, password, referralCode } = req.body;
  if (!name || !phone || !email || !password) return res.status(400).json({ error: 'All fields are required.' });
  if (String(password).length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters.' });

  const normalizedEmail = String(email).trim().toLowerCase();
  const cleanPhone = String(phone).trim();
  const cleanName = String(name).trim();

  try {
    let referrerId = null;
    if (referralCode && String(referralCode).trim()) {
      const refQ = await db.collection('users')
        .where('referral_code', '==', String(referralCode).trim().toUpperCase())
        .limit(1).get();
      if (refQ.empty) return res.status(400).json({ error: 'Invalid referral code.' });
      referrerId = refQ.docs[0].id;
    }

    const userRef = db.collection('users').doc();
    const emailLockRef = db.collection('email_locks').doc(normalizedEmail);
    const passwordHash = bcrypt.hashSync(password, 10);
    const newRefCode = generateReferralCode();
    const ms = Date.now();
    const iso = nowIso();

    await db.runTransaction(async (tx) => {
      if ((await tx.get(emailLockRef)).exists) throw new Error('EMAIL_EXISTS');
      let refDocSnap = null;
      if (referrerId) refDocSnap = await tx.get(db.collection('users').doc(referrerId));

      tx.set(emailLockRef, { uid: userRef.id });
      tx.set(userRef, {
        id: userRef.id,
        name: cleanName,
        phone: cleanPhone,
        email: normalizedEmail,
        password_hash: passwordHash,
        balance: 0,
        deposit_balance: 0,
        earning_balance: 0,
        referral_code: newRefCode,
        referred_by: referrerId,
        is_admin: false,
        created_at: iso,
        created_at_ms: ms
      });

      if (refDocSnap && refDocSnap.exists) {
        const bonus = 50;
        const rd = refDocSnap.data();
        const depBal = Number(rd.deposit_balance ?? 0) + bonus;
        const earnBal = Number(rd.earning_balance ?? rd.balance ?? 0);
        tx.update(refDocSnap.ref, {
          deposit_balance: depBal,
          earning_balance: earnBal,
          balance: depBal + earnBal
        });
        const txRef = db.collection('transactions').doc();
        tx.set(txRef, {
          id: txRef.id,
          user_id: referrerId,
          type: 'REFERRAL_BONUS',
          amount: bonus,
          status: 'COMPLETED',
          description: `Referral bonus (added to deposit balance) for inviting ${cleanName}`,
          created_at: iso,
          created_at_ms: ms
        });
      }
    });

    req.session.userId = userRef.id;
    res.status(201).json({ message: 'Registration successful!' });
  } catch (err) {
    if (err.message === 'EMAIL_EXISTS') return res.status(409).json({ error: 'Email already exists.' });
    console.error(err);
    res.status(500).json({ error: 'Registration failed.' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) return res.status(400).json({ error: 'Email and password are required.' });
  const q = await db.collection('users').where('email', '==', String(email).trim().toLowerCase()).limit(1).get();
  if (q.empty || !bcrypt.compareSync(String(password), q.docs[0].data().password_hash)) {
    return res.status(401).json({ error: 'Invalid email or password.' });
  }
  req.session.userId = q.docs[0].id;
  res.json({ message: 'Logged in successfully.' });
});

app.post('/api/auth/logout', (req, res) => {
  req.session.userId = null;
  res.json({ message: 'Logged out.' });
});

app.post('/api/auth/forgot-password', async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const phone = String(req.body.phone || '').trim();
  if (!email || !phone) return res.status(400).json({ error: 'Email and mobile number are required.' });

  const setSnap = await db.collection('settings').doc('main').get();
  const waDigits = formatBdWhatsapp(setSnap.data()?.admin_whatsapp || '');
  const waMsg = `Assalamu Alaikum Admin,\nI forgot my My Income password.\nEmail: ${email}\nMobile: ${phone}\nPlease send me a 6-digit password reset code.`;
  const whatsappUrl = `https://wa.me/${waDigits}?text=${encodeURIComponent(waMsg)}`;

  const q = await db.collection('users').where('email', '==', email).limit(1).get();
  if (!q.empty) {
    const u = q.docs[0].data();
    if (!u.is_admin && String(u.phone || '').trim() === phone) {
      const ref = db.collection('password_resets').doc();
      await ref.set({
        id: ref.id,
        user_id: q.docs[0].id,
        user_name: u.name,
        email,
        phone,
        status: 'PENDING',
        code_hash: null,
        attempts: 0,
        expires_at_ms: 0,
        created_at: nowIso(),
        created_at_ms: Date.now()
      });
    }
  }

  res.json({
    whatsappUrl,
    message: 'If your email and mobile match, a reset request was sent. Contact Admin on WhatsApp for your 6-digit code.'
  });
});

app.post('/api/auth/reset-password', async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const code = String(req.body.code || '').trim();
  const newPassword = String(req.body.newPassword || '');

  if (!email || !/^\d{6}$/.test(code)) {
    return res.status(400).json({ error: 'Enter your email and valid 6-digit reset code.' });
  }
  if (newPassword.length < 6) {
    return res.status(400).json({ error: 'New password must be at least 6 characters.' });
  }

  try {
    await db.runTransaction(async (tx) => {
      const q = await tx.get(db.collection('password_resets').where('email', '==', email));
      const docs = sortByNewest(q.docs.map((d) => ({ ref: d.ref, ...d.data() })));
      const active = docs.find((d) => d.status === 'CODE_SENT');

      if (!active) throw new Error('NO_ACTIVE_CODE');
      if (Date.now() > Number(active.expires_at_ms || 0)) {
        tx.update(active.ref, { status: 'EXPIRED' });
        throw new Error('EXPIRED');
      }
      if (Number(active.attempts || 0) >= 5) {
        tx.update(active.ref, { status: 'LOCKED' });
        throw new Error('TOO_MANY_ATTEMPTS');
      }

      if (!safeCompare(sha256(code), active.code_hash)) {
        const nextAttempts = Number(active.attempts || 0) + 1;
        tx.update(active.ref, {
          attempts: nextAttempts,
          status: nextAttempts >= 5 ? 'LOCKED' : 'CODE_SENT'
        });
        throw new Error('WRONG_CODE');
      }

      const newHash = bcrypt.hashSync(newPassword, 10);
      tx.update(db.collection('users').doc(active.user_id), { password_hash: newHash });
      tx.update(active.ref, { status: 'USED', used_at: nowIso() });
    });

    res.json({ message: 'Password updated successfully! You can now sign in.' });
  } catch (err) {
    if (err.message === 'WRONG_CODE') return res.status(400).json({ error: 'Incorrect 6-digit reset code.' });
    if (err.message === 'EXPIRED') return res.status(400).json({ error: 'Reset code expired. Request a new one.' });
    if (err.message === 'TOO_MANY_ATTEMPTS') return res.status(429).json({ error: 'Too many wrong attempts. Request a new code.' });
    if (err.message === 'NO_ACTIVE_CODE') return res.status(400).json({ error: 'No active reset code found for this email.' });
    res.status(500).json({ error: 'Could not reset password.' });
  }
});

// ==================== USER ROUTES ====================

app.get('/api/me', requireUser, async (req, res) => {
  const [txSnap, depSnap, setSnap] = await Promise.all([
    db.collection('transactions').where('user_id', '==', req.user.id).get(),
    db.collection('deposits').where('user_id', '==', req.user.id).get(),
    db.collection('settings').doc('main').get()
  ]);

  let total_deposited = 0, total_tasks = 0, total_referrals = 0, total_withdrawn = 0, pending_deposits = 0;
  txSnap.forEach((d) => {
    const t = d.data();
    if (t.type === 'DEPOSIT' && t.status === 'APPROVED') total_deposited += Number(t.amount || 0);
    if (t.type === 'TASK_REWARD' && t.status === 'COMPLETED') total_tasks += Number(t.amount || 0);
    if (t.type === 'REFERRAL_BONUS' && t.status === 'COMPLETED') total_referrals += Number(t.amount || 0);
    if (t.type === 'WITHDRAW' && t.status === 'APPROVED') total_withdrawn += Number(t.amount || 0);
  });

  let approvedDepositDocs = 0;
  depSnap.forEach((d) => {
    const dep = d.data();
    if (dep.status === 'APPROVED') approvedDepositDocs += Number(dep.amount || 0);
    if (['WAITING_NUMBER', 'NUMBER_SENT', 'PENDING'].includes(dep.status)) pending_deposits += Number(dep.amount || 0);
  });

  const balances = resolveUserBalances(req.userRaw, approvedDepositDocs);
  const s = setSnap.data() || {};
  const workStatus = checkWorkClosed(s);

  res.json({
    user: {
      ...req.user,
      balance: balances.total_balance,
      deposit_balance: balances.deposit_balance,
      earning_balance: balances.earning_balance
    },
    stats: { total_deposited, total_tasks, total_referrals, total_withdrawn, pending_deposits },
    notice: {
      enabled: Boolean(s.notice_enabled),
      title: s.notice_title || 'Notice',
      body: s.notice_body || ''
    },
    workStatus
  });
});

app.post('/api/deposits/request', requireUser, async (req, res) => {
  const { method, amount } = req.body;
  const numAmount = Number(amount);

  if (!['bKash', 'Nagad'].includes(method)) return res.status(400).json({ error: 'Select bKash or Nagad.' });
  if (!Number.isFinite(numAmount) || numAmount < MIN_DEPOSIT || numAmount > MAX_DEPOSIT || numAmount % 1000 !== 0) {
    return res.status(400).json({ error: 'Deposit must be 1,000 to 10,000 BDT (1000, 2000, 3000...).' });
  }

  const depRef = db.collection('deposits').doc();
  const shortCode = 'D' + Date.now().toString().slice(-6);
  await depRef.set({
    id: depRef.id,
    short_id: shortCode,
    user_id: req.user.id,
    user_name: req.user.name,
    user_email: req.user.email,
    user_phone: req.user.phone,
    method,
    assigned_number: null,
    sender_number: null,
    trx_id: null,
    amount: numAmount,
    status: 'WAITING_NUMBER',
    created_at: nowIso(),
    created_at_ms: Date.now()
  });

  const setSnap = await db.collection('settings').doc('main').get();
  const waDigits = formatBdWhatsapp(setSnap.data()?.admin_whatsapp || '');
  const msg = `Assalamu Alaikum Admin,\nI want to deposit in My Income.\nRequest ID: #${shortCode}\nName: ${req.user.name}\nPhone: ${req.user.phone}\nMethod: ${method}\nAmount: ${numAmount} BDT\nPlease give me your ${method} number.`;
  const whatsappUrl = `https://wa.me/${waDigits}?text=${encodeURIComponent(msg)}`;

  res.status(201).json({
    depositId: depRef.id,
    shortId: shortCode,
    whatsappUrl,
    message: 'Request created! Tap the WhatsApp button to message Admin and get the payment number.'
  });
});

app.post('/api/deposits/:id/submit-trx', requireUser, async (req, res) => {
  const depositId = String(req.params.id);
  const { sender_number, trx_id } = req.body;

  if (!sender_number || String(sender_number).trim().length < 8) return res.status(400).json({ error: 'Enter a valid sender number.' });
  if (!trx_id || String(trx_id).trim().length < 4) return res.status(400).json({ error: 'Enter a valid Transaction ID.' });

  const cleanTrxId = String(trx_id).trim().toUpperCase().replace(/\//g, '_');
  const cleanSender = String(sender_number).trim();

  try {
    await db.runTransaction(async (tx) => {
      const depRef = db.collection('deposits').doc(depositId);
      const lockRef = db.collection('trx_locks').doc(cleanTrxId);
      const [depSnap, lockSnap] = await Promise.all([tx.get(depRef), tx.get(lockRef)]);

      if (!depSnap.exists) throw new Error('NOT_ELIGIBLE');
      const dep = depSnap.data();
      if (dep.user_id !== req.user.id || !['WAITING_NUMBER', 'NUMBER_SENT'].includes(dep.status)) {
        throw new Error('NOT_ELIGIBLE');
      }
      if (lockSnap.exists) throw new Error('DUPLICATE_TRX');

      tx.set(lockRef, { depositId, userId: req.user.id });
      tx.update(depRef, { sender_number: cleanSender, trx_id: cleanTrxId, status: 'PENDING' });

      const txRef = db.collection('transactions').doc();
      tx.set(txRef, {
        id: txRef.id,
        user_id: req.user.id,
        type: 'DEPOSIT',
        amount: dep.amount,
        status: 'PENDING',
        description: `${dep.method} deposit #${dep.short_id || depositId} (TrxID: ${cleanTrxId}) - Awaiting Admin Approval`,
        created_at: nowIso(),
        created_at_ms: Date.now()
      });
    });

    res.json({ message: 'TrxID submitted! Balance will be added after Admin verifies and approves it.' });
  } catch (err) {
    if (err.message === 'DUPLICATE_TRX') return res.status(409).json({ error: 'This Transaction ID has already been submitted.' });
    if (err.message === 'NOT_ELIGIBLE') return res.status(400).json({ error: 'Deposit request not found or already submitted.' });
    res.status(500).json({ error: 'Could not submit TrxID.' });
  }
});

app.get('/api/deposits', requireUser, async (req, res) => {
  const [depSnap, setSnap] = await Promise.all([
    db.collection('deposits').where('user_id', '==', req.user.id).get(),
    db.collection('settings').doc('main').get()
  ]);
  const deposits = sortByNewest(depSnap.docs.map((d) => ({ id: d.id, ...d.data() })));
  const waDigits = formatBdWhatsapp(setSnap.data()?.admin_whatsapp || '');
  res.json({ deposits, adminWhatsappDigits: waDigits });
});

// Withdraw: ONLY from Task Earning Balance (NOT Deposit Balance) & Once every 6 days!
app.post('/api/withdrawals', requireUser, async (req, res) => {
  const { method, account_number, amount } = req.body;
  const numAmount = Number(amount);

  if (!['bKash', 'Nagad'].includes(method)) return res.status(400).json({ error: 'Select bKash or Nagad.' });
  if (!account_number || String(account_number).trim().length < 8) return res.status(400).json({ error: 'Enter a valid account number.' });
  if (!Number.isFinite(numAmount) || numAmount < MIN_WITHDRAW || numAmount > MAX_WITHDRAW) {
    return res.status(400).json({ error: `Withdrawal amount must be between ${MIN_WITHDRAW} and ${MAX_WITHDRAW} BDT.` });
  }

  const cleanAcc = String(account_number).trim();
  try {
    await db.runTransaction(async (tx) => {
      const userRef = db.collection('users').doc(req.user.id);
      const wdQuery = db.collection('withdrawals').where('user_id', '==', req.user.id);
      const depQuery = db.collection('deposits').where('user_id', '==', req.user.id);

      const [userSnap, wdSnap, depSnap] = await Promise.all([
        tx.get(userRef),
        tx.get(wdQuery),
        tx.get(depQuery)
      ]);

      // Check 6-day withdrawal cooldown
      const now = Date.now();
      let latestNonRejectedMs = 0;
      wdSnap.forEach((doc) => {
        const w = doc.data();
        if (w.status !== 'REJECTED' && Number(w.created_at_ms || 0) > latestNonRejectedMs) {
          latestNonRejectedMs = Number(w.created_at_ms || 0);
        }
      });
      if (latestNonRejectedMs && now - latestNonRejectedMs < WITHDRAW_COOLDOWN_MS) {
        throw new Error('WITHDRAW_COOLDOWN');
      }

      let approvedDepSum = 0;
      depSnap.forEach((d) => {
        if (d.data().status === 'APPROVED') approvedDepSum += Number(d.data().amount || 0);
      });

      const balances = resolveUserBalances(userSnap.data(), approvedDepSum);
      if (balances.earning_balance < numAmount) {
        throw new Error('INSUFFICIENT_EARNING_BALANCE');
      }

      const newEarn = Number((balances.earning_balance - numAmount).toFixed(2));
      const newTotal = Number((balances.deposit_balance + newEarn).toFixed(2));

      tx.update(userRef, {
        deposit_balance: balances.deposit_balance,
        earning_balance: newEarn,
        balance: newTotal
      });

      const wdRef = db.collection('withdrawals').doc();
      const iso = nowIso();
      tx.set(wdRef, {
        id: wdRef.id,
        user_id: req.user.id,
        user_name: req.user.name,
        user_email: req.user.email,
        method,
        account_number: cleanAcc,
        amount: numAmount,
        status: 'PENDING',
        created_at: iso,
        created_at_ms: now
      });

      const txRef = db.collection('transactions').doc();
      tx.set(txRef, {
        id: txRef.id,
        user_id: req.user.id,
        type: 'WITHDRAW',
        amount: numAmount,
        status: 'PENDING',
        description: `${method} withdrawal from task earnings to ${cleanAcc} - Pending Review`,
        created_at: iso,
        created_at_ms: now
      });
    });

    res.status(201).json({ message: 'Withdrawal request submitted! Next withdrawal allowed after 6 days.' });
  } catch (err) {
    if (err.message === 'WITHDRAW_COOLDOWN') {
      return res.status(409).json({ error: 'You can only withdraw once every 6 days.' });
    }
    if (err.message === 'INSUFFICIENT_EARNING_BALANCE') {
      return res.status(400).json({ error: 'Insufficient withdrawable task earnings. Deposited money cannot be withdrawn.' });
    }
    res.status(500).json({ error: 'Could not submit withdrawal request.' });
  }
});

app.get('/api/withdrawals', requireUser, async (req, res) => {
  const [wdSnap, depSnap] = await Promise.all([
    db.collection('withdrawals').where('user_id', '==', req.user.id).get(),
    db.collection('deposits').where('user_id', '==', req.user.id).get()
  ]);

  const withdrawals = sortByNewest(wdSnap.docs.map((d) => ({ id: d.id, ...d.data() })));
  const latestNonRejected = withdrawals.find((w) => w.status !== 'REJECTED');
  const now = Date.now();
  const nextUnlockMs = latestNonRejected ? Number(latestNonRejected.created_at_ms || 0) + WITHDRAW_COOLDOWN_MS : 0;
  const remainingMs = nextUnlockMs > now ? nextUnlockMs - now : 0;

  let approvedDepSum = 0;
  depSnap.forEach((d) => {
    if (d.data().status === 'APPROVED') approvedDepSum += Number(d.data().amount || 0);
  });
  const balances = resolveUserBalances(req.userRaw, approvedDepSum);

  res.json({
    withdrawals,
    remainingMs,
    earning_balance: balances.earning_balance,
    deposit_balance: balances.deposit_balance
  });
});

// Video-Only Daily Tasks (closed on Weekly Off Day / Holiday!)
app.get('/api/tasks', requireUser, async (req, res) => {
  const [depSnap, tasksSnap, claimsSnap, setSnap] = await Promise.all([
    db.collection('deposits').where('user_id', '==', req.user.id).get(),
    db.collection('tasks').get(),
    db.collection('task_claims').where('user_id', '==', req.user.id).get(),
    db.collection('settings').doc('main').get()
  ]);

  const workStatus = checkWorkClosed(setSnap.data() || {});
  if (workStatus.isClosed) {
    return res.json({
      closedToday: true,
      offDay: workStatus.offDay,
      today: workStatus.today,
      unlocked: false,
      tasks: []
    });
  }

  let totalDeposited = 0;
  depSnap.forEach((d) => {
    if (d.data().status === 'APPROVED') totalDeposited += Number(d.data().amount || 0);
  });

  if (totalDeposited < MIN_DEPOSIT) {
    return res.json({
      closedToday: false,
      offDay: workStatus.offDay,
      unlocked: false,
      totalDeposited,
      minDepositRequired: MIN_DEPOSIT,
      dailyTotalReward: 0,
      tasks: [],
      remainingMs: 0
    });
  }

  const activeTasks = tasksSnap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((t) => t.active !== false && Boolean(t.video_url))
    .sort((a, b) => (a.order || 999) - (b.order || 999) || (a.created_at_ms || 0) - (b.created_at_ms || 0));

  const dailyTotalReward = Number((totalDeposited * DAILY_PERCENT).toFixed(2));
  const perTaskReward = activeTasks.length ? Number((dailyTotalReward / activeTasks.length).toFixed(2)) : 0;

  const now = Date.now();
  const claimMap = {};
  claimsSnap.forEach((d) => {
    claimMap[d.data().task_id] = Number(d.data().last_claimed_ms || 0);
  });

  const visibleTasks = [];
  let earliestUnlock = null;

  for (const t of activeTasks) {
    const lastClaimed = claimMap[t.id] || 0;
    const unlockAt = lastClaimed + TASK_COOLDOWN_MS;
    if (lastClaimed && now < unlockAt) {
      if (!earliestUnlock || unlockAt < earliestUnlock) earliestUnlock = unlockAt;
    } else {
      visibleTasks.push({
        id: t.id,
        title: t.title,
        description: t.description,
        video_url: t.video_url,
        reward: perTaskReward
      });
    }
  }

  res.json({
    closedToday: false,
    offDay: workStatus.offDay,
    unlocked: true,
    totalDeposited,
    dailyTotalReward,
    perTaskReward,
    totalActiveTasks: activeTasks.length,
    tasks: visibleTasks,
    remainingMs: earliestUnlock ? Math.max(0, earliestUnlock - now) : 0
  });
});

app.post('/api/tasks/:id/claim', requireUser, async (req, res) => {
  const taskId = String(req.params.id);
  const claimId = `${req.user.id}_${taskId}`;

  try {
    let perTaskReward = 0;
    let title = '';
    await db.runTransaction(async (tx) => {
      const setRef = db.collection('settings').doc('main');
      const taskRef = db.collection('tasks').doc(taskId);
      const claimRef = db.collection('task_claims').doc(claimId);
      const userRef = db.collection('users').doc(req.user.id);
      const depQuery = db.collection('deposits').where('user_id', '==', req.user.id);
      const allTasksQuery = db.collection('tasks');

      const [setSnap, taskSnap, claimSnap, userSnap, depSnap, allTasksSnap] = await Promise.all([
        tx.get(setRef),
        tx.get(taskRef),
        tx.get(claimRef),
        tx.get(userRef),
        tx.get(depQuery),
        tx.get(allTasksQuery)
      ]);

      const workStatus = checkWorkClosed(setSnap.data() || {});
      if (workStatus.isClosed) throw new Error('WORK_CLOSED_TODAY');
      if (!taskSnap.exists || taskSnap.data().active === false || !taskSnap.data().video_url) {
        throw new Error('NOT_FOUND');
      }

      let totalDeposited = 0;
      depSnap.forEach((d) => {
        if (d.data().status === 'APPROVED') totalDeposited += Number(d.data().amount || 0);
      });
      if (totalDeposited < MIN_DEPOSIT) throw new Error('DEPOSIT_REQUIRED');

      const activeCount = allTasksSnap.docs.filter((d) => d.data().active !== false && Boolean(d.data().video_url)).length || 1;
      const now = Date.now();
      if (claimSnap.exists && now - Number(claimSnap.data().last_claimed_ms || 0) < TASK_COOLDOWN_MS) {
        throw new Error('COOLDOWN_ACTIVE');
      }

      perTaskReward = Number(((totalDeposited * DAILY_PERCENT) / activeCount).toFixed(2));
      title = taskSnap.data().title;
      const balances = resolveUserBalances(userSnap.data(), totalDeposited);
      const newEarn = Number((balances.earning_balance + perTaskReward).toFixed(2));
      const newTotal = Number((balances.deposit_balance + newEarn).toFixed(2));
      const iso = nowIso();

      tx.set(claimRef, { user_id: req.user.id, task_id: taskId, last_claimed_ms: now, reward: perTaskReward, created_at: iso });
      tx.update(userRef, {
        deposit_balance: balances.deposit_balance,
        earning_balance: newEarn,
        balance: newTotal
      });

      const txRef = db.collection('transactions').doc();
      tx.set(txRef, {
        id: txRef.id,
        user_id: req.user.id,
        type: 'TASK_REWARD',
        amount: perTaskReward,
        status: 'COMPLETED',
        description: `Video task reward (Withdrawable): ${title}`,
        created_at: iso,
        created_at_ms: now
      });
    });

    res.json({ message: `+${perTaskReward} BDT added to Withdrawable Task Balance! Hidden for 24h.` });
  } catch (err) {
    if (err.message === 'WORK_CLOSED_TODAY') return res.status(403).json({ error: 'Today is the off day. Tasks are closed today!' });
    if (err.message === 'NOT_FOUND') return res.status(404).json({ error: 'Video task not found or paused.' });
    if (err.message === 'DEPOSIT_REQUIRED') return res.status(403).json({ error: `Approved deposit of at least ${MIN_DEPOSIT} BDT is required.` });
    if (err.message === 'COOLDOWN_ACTIVE') return res.status(409).json({ error: 'You can claim this task again after 24 hours.' });
    res.status(500).json({ error: 'Failed to claim task reward.' });
  }
});

app.get('/api/referrals', requireUser, async (req, res) => {
  const [invSnap, txSnap] = await Promise.all([
    db.collection('users').where('referred_by', '==', req.user.id).get(),
    db.collection('transactions').where('user_id', '==', req.user.id).where('type', '==', 'REFERRAL_BONUS').get()
  ]);
  let total_bonus = 0;
  txSnap.forEach((d) => { total_bonus += Number(d.data().amount || 0); });
  const invited_users = sortByNewest(invSnap.docs.map((d) => ({ name: d.data().name, created_at: d.data().created_at, created_at_ms: d.data().created_at_ms })));
  res.json({ referral_code: req.user.referral_code, invited_count: invited_users.length, total_bonus, invited_users });
});

app.get('/api/transactions', requireUser, async (req, res) => {
  const snap = await db.collection('transactions').where('user_id', '==', req.user.id).get();
  res.json({ transactions: sortByNewest(snap.docs.map((d) => ({ id: d.id, ...d.data() }))).slice(0, 100) });
});

// ==================== ADMIN ROUTES ====================

app.get('/api/admin/status', (req, res) => {
  res.json({ hasCandidate: Boolean(req.session.adminCandidateId), verified: Boolean(req.session.adminVerified) });
});

app.post('/api/admin/login', async (req, res) => {
  const { email, password } = req.body;
  const q = await db.collection('users').where('email', '==', String(email || '').trim().toLowerCase()).where('is_admin', '==', true).limit(1).get();
  if (q.empty || !bcrypt.compareSync(String(password || ''), q.docs[0].data().password_hash)) {
    return res.status(401).json({ error: 'Invalid admin credentials.' });
  }
  req.session.adminCandidateId = q.docs[0].id;
  req.session.adminVerified = false;
  res.json({ message: 'Enter the 6-digit admin verification code.' });
});

app.post('/api/admin/verify-code', (req, res) => {
  if (!req.session.adminCandidateId) return res.status(401).json({ error: 'Complete step 1 login first.' });
  const code = String(req.body.code || '').trim();
  if (!/^\d{6}$/.test(code) || !safeCompare(code, ADMIN_6DIGIT_CODE)) {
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

app.get('/api/admin/dashboard', requireAdmin, async (req, res) => {
  const [usersSnap, depSnap, wdSnap, resetSnap, tasksSnap, txSnap, setSnap] = await Promise.all([
    db.collection('users').where('is_admin', '==', false).get(),
    db.collection('deposits').orderBy('created_at_ms', 'desc').limit(100).get(),
    db.collection('withdrawals').orderBy('created_at_ms', 'desc').limit(100).get(),
    db.collection('password_resets').orderBy('created_at_ms', 'desc').limit(50).get(),
    db.collection('tasks').get(),
    db.collection('transactions').orderBy('created_at_ms', 'desc').limit(100).get(),
    db.collection('settings').doc('main').get()
  ]);

  const deposits = depSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const approvedByUser = {};
  deposits.forEach((d) => {
    if (d.status === 'APPROVED') {
      approvedByUser[d.user_id] = (approvedByUser[d.user_id] || 0) + Number(d.amount || 0);
    }
  });

  const users = sortByNewest(
    usersSnap.docs.map((doc) => {
      const u = doc.data();
      const bal = resolveUserBalances(u, approvedByUser[doc.id] || 0);
      return {
        id: doc.id,
        name: u.name,
        phone: u.phone,
        email: u.email,
        balance: bal.total_balance,
        deposit_balance: bal.deposit_balance,
        earning_balance: bal.earning_balance,
        total_deposited: approvedByUser[doc.id] || 0,
        referral_code: u.referral_code,
        created_at: u.created_at,
        created_at_ms: u.created_at_ms || 0
      };
    })
  );

  const withdrawals = wdSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const passwordResets = resetSnap.docs.map((d) => {
    const data = d.data();
    return { id: d.id, user_name: data.user_name, email: data.email, phone: data.phone, status: data.status, created_at: data.created_at };
  });
  const tasks = tasksSnap.docs
    .map((d) => ({ id: d.id, ...d.data(), video_url: d.data().video_url || '', active: d.data().active !== false }))
    .sort((a, b) => (a.order || 999) - (b.order || 999) || (a.created_at_ms || 0) - (b.created_at_ms || 0));

  const transactions = txSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const s = setSnap.data() || {};

  res.json({
    counts: {
      total_users: users.length,
      pending_deposits: deposits.filter((d) => ['WAITING_NUMBER', 'NUMBER_SENT', 'PENDING'].includes(d.status)).length,
      pending_withdrawals: withdrawals.filter((w) => w.status === 'PENDING').length
    },
    users,
    deposits,
    withdrawals,
    passwordResets,
    tasks,
    transactions,
    payment_numbers: {
      admin_whatsapp: s.admin_whatsapp || '',
      bkash_number: s.bkash_number || '',
      nagad_number: s.nagad_number || ''
    },
    notice: {
      enabled: Boolean(s.notice_enabled),
      title: s.notice_title || 'Notice & Rules',
      body: s.notice_body || ''
    },
    workSchedule: {
      weekly_off_day: s.weekly_off_day !== undefined ? s.weekly_off_day : 'Friday',
      work_closed_now: Boolean(s.work_closed_now)
    }
  });
});

app.put('/api/admin/work-schedule', requireAdmin, async (req, res) => {
  const offDay = String(req.body.weekly_off_day || 'Friday');
  const allowed = ['None', ...DAYS_OF_WEEK];
  if (!allowed.includes(offDay)) return res.status(400).json({ error: 'Invalid off day.' });

  await db.collection('settings').doc('main').set({
    weekly_off_day: offDay,
    work_closed_now: Boolean(req.body.work_closed_now)
  }, { merge: true });
  res.json({ message: 'Work schedule updated successfully.' });
});

app.put('/api/admin/notice', requireAdmin, async (req, res) => {
  const { enabled, title, body } = req.body;
  await db.collection('settings').doc('main').set({
    notice_enabled: Boolean(enabled),
    notice_title: String(title || 'Notice & Rules').trim().slice(0, 100),
    notice_body: String(body || '').trim().slice(0, 1500)
  }, { merge: true });
  res.json({ message: 'Notice / Rules updated successfully.' });
});

app.post('/api/admin/tasks', requireAdmin, async (req, res) => {
  const title = String(req.body.title || '').trim();
  const description = String(req.body.description || '').trim();
  const v = validateVideoUrl(req.body.video_url);
  if (!title || !description || !v.url) {
    return res.status(400).json({ error: 'Title, description, and a valid https:// video link are required.' });
  }

  const ref = db.collection('tasks').doc();
  await ref.set({ id: ref.id, title, description, video_url: v.url, active: true, order: 99, created_at_ms: Date.now() });
  res.status(201).json({ message: 'Video task added!' });
});

app.put('/api/admin/tasks/:id', requireAdmin, async (req, res) => {
  const taskId = String(req.params.id);
  const title = String(req.body.title || '').trim();
  const description = String(req.body.description || '').trim();
  const v = validateVideoUrl(req.body.video_url);
  if (!title || !description) return res.status(400).json({ error: 'Title and description are required.' });
  if (!v.valid) return res.status(400).json({ error: 'Video link must start with https:// or http://' });

  const ref = db.collection('tasks').doc(taskId);
  if (!(await ref.get()).exists) return res.status(404).json({ error: 'Task not found.' });
  await ref.update({ title, description, video_url: v.url, active: Boolean(v.url) });
  res.json({ message: v.url ? 'Video task saved & activated!' : 'Task saved (add a video link to activate).' });
});

app.patch('/api/admin/tasks/:id/toggle', requireAdmin, async (req, res) => {
  const taskId = String(req.params.id);
  const ref = db.collection('tasks').doc(taskId);
  const snap = await ref.get();
  if (!snap.exists) return res.status(404).json({ error: 'Task not found.' });
  const nextActive = snap.data().active === false;
  if (nextActive && !snap.data().video_url) {
    return res.status(400).json({ error: 'Paste a video link and tap Save first.' });
  }
  await ref.update({ active: nextActive });
  res.json({ message: `Task ${nextActive ? 'activated' : 'paused'}.` });
});

app.delete('/api/admin/tasks/:id', requireAdmin, async (req, res) => {
  await db.collection('tasks').doc(String(req.params.id)).delete();
  res.json({ message: 'Task deleted.' });
});

app.post('/api/admin/password-resets/:id/generate-code', requireAdmin, async (req, res) => {
  const resetId = String(req.params.id);
  const code = crypto.randomInt(100000, 1000000).toString();
  const expiresAt = Date.now() + RESET_CODE_TTL_MS;

  try {
    let targetPhone = '';
    let targetEmail = '';
    await db.runTransaction(async (tx) => {
      const ref = db.collection('password_resets').doc(resetId);
      const snap = await tx.get(ref);
      if (!snap.exists) throw new Error('NOT_FOUND');
      const d = snap.data();
      if (d.status === 'USED') throw new Error('ALREADY_USED');

      targetPhone = d.phone;
      targetEmail = d.email;
      tx.update(ref, { status: 'CODE_SENT', code_hash: sha256(code), attempts: 0, expires_at_ms: expiresAt, issued_by: req.admin.id });
    });

    const waDigits = formatBdWhatsapp(targetPhone);
    const waText = encodeURIComponent(`Your My Income password reset code is: ${code}\nEmail: ${targetEmail}\nValid for 15 minutes.`);
    res.json({ code, whatsappUrl: `https://wa.me/${waDigits}?text=${waText}`, message: `Reset code generated: ${code}` });
  } catch (err) {
    if (err.message === 'NOT_FOUND') return res.status(404).json({ error: 'Reset request not found.' });
    res.status(409).json({ error: 'Reset request already used.' });
  }
});

app.post('/api/admin/password-resets/:id/reject', requireAdmin, async (req, res) => {
  await db.collection('password_resets').doc(String(req.params.id)).update({ status: 'REJECTED' }).catch(() => {});
  res.json({ message: 'Reset request rejected.' });
});

app.post('/api/admin/deposits/:id/assign-number', requireAdmin, async (req, res) => {
  const depositId = String(req.params.id);
  const num = String(req.body.assigned_number || '').trim();
  if (num.length < 8) return res.status(400).json({ error: 'Enter a valid payment number.' });

  try {
    await db.runTransaction(async (tx) => {
      const ref = db.collection('deposits').doc(depositId);
      const snap = await tx.get(ref);
      if (!snap.exists || !['WAITING_NUMBER', 'NUMBER_SENT'].includes(snap.data().status)) throw new Error('INVALID_STATE');
      tx.update(ref, { assigned_number: num, status: 'NUMBER_SENT' });
    });
    res.json({ message: 'Payment number sent to user.' });
  } catch {
    res.status(409).json({ error: 'Cannot assign number in current deposit status.' });
  }
});

// Deposit approval credits NON-WITHDRAWABLE deposit_balance
app.post('/api/admin/deposits/:id/approve', requireAdmin, async (req, res) => {
  const depositId = String(req.params.id);
  try {
    await db.runTransaction(async (tx) => {
      const depRef = db.collection('deposits').doc(depositId);
      const depSnap = await tx.get(depRef);
      if (!depSnap.exists) throw new Error('ALREADY_PROCESSED');
      const d = depSnap.data();
      if (d.status !== 'PENDING' || !d.trx_id) throw new Error('ALREADY_PROCESSED');

      const userRef = db.collection('users').doc(d.user_id);
      const depQuery = db.collection('deposits').where('user_id', '==', d.user_id);
      const [userSnap, allUserDeps] = await Promise.all([tx.get(userRef), tx.get(depQuery)]);

      let prevApproved = 0;
      allUserDeps.forEach((doc) => {
        if (doc.data().status === 'APPROVED') prevApproved += Number(doc.data().amount || 0);
      });

      const balances = resolveUserBalances(userSnap.data(), prevApproved);
      const newDep = Number((balances.deposit_balance + Number(d.amount)).toFixed(2));
      const newTotal = Number((newDep + balances.earning_balance).toFixed(2));

      tx.update(depRef, { status: 'APPROVED', reviewed_by: req.admin.id, reviewed_at: nowIso() });
      tx.update(userRef, {
        deposit_balance: newDep,
        earning_balance: balances.earning_balance,
        balance: newTotal
      });
      const txRef = db.collection('transactions').doc();
      tx.set(txRef, {
        id: txRef.id,
        user_id: d.user_id,
        type: 'DEPOSIT',
        amount: d.amount,
        status: 'APPROVED',
        description: `${d.method} deposit approved (Non-withdrawable, unlocks 5% tasks, TrxID: ${d.trx_id})`,
        created_at: nowIso(),
        created_at_ms: Date.now()
      });
    });
    res.json({ message: 'Deposit approved and added to Deposit Balance!' });
  } catch {
    res.status(409).json({ error: 'Deposit already processed or user has not submitted TrxID yet.' });
  }
});

app.post('/api/admin/deposits/:id/reject', requireAdmin, async (req, res) => {
  const depositId = String(req.params.id);
  try {
    await db.runTransaction(async (tx) => {
      const depRef = db.collection('deposits').doc(depositId);
      const depSnap = await tx.get(depRef);
      if (!depSnap.exists || !['WAITING_NUMBER', 'NUMBER_SENT', 'PENDING'].includes(depSnap.data().status)) {
        throw new Error('ALREADY_PROCESSED');
      }
      const d = depSnap.data();
      tx.update(depRef, { status: 'REJECTED', reviewed_by: req.admin.id, reviewed_at: nowIso() });
      const txRef = db.collection('transactions').doc();
      tx.set(txRef, {
        id: txRef.id,
        user_id: d.user_id,
        type: 'DEPOSIT',
        amount: d.amount,
        status: 'REJECTED',
        description: `${d.method} deposit request #${d.short_id || depositId} rejected by Admin`,
        created_at: nowIso(),
        created_at_ms: Date.now()
      });
    });
    res.json({ message: 'Deposit rejected.' });
  } catch {
    res.status(409).json({ error: 'Deposit already finalized.' });
  }
});

app.post('/api/admin/withdrawals/:id/approve', requireAdmin, async (req, res) => {
  const withdrawId = String(req.params.id);
  try {
    await db.runTransaction(async (tx) => {
      const wdRef = db.collection('withdrawals').doc(withdrawId);
      const wdSnap = await tx.get(wdRef);
      if (!wdSnap.exists || wdSnap.data().status !== 'PENDING') throw new Error('ALREADY_PROCESSED');
      const w = wdSnap.data();
      tx.update(wdRef, { status: 'APPROVED', reviewed_by: req.admin.id, reviewed_at: nowIso() });
      const txRef = db.collection('transactions').doc();
      tx.set(txRef, {
        id: txRef.id,
        user_id: w.user_id,
        type: 'WITHDRAW',
        amount: w.amount,
        status: 'APPROVED',
        description: `${w.method} withdrawal approved to ${w.account_number}`,
        created_at: nowIso(),
        created_at_ms: Date.now()
      });
    });
    res.json({ message: 'Withdrawal marked as approved.' });
  } catch {
    res.status(409).json({ error: 'Withdrawal already processed.' });
  }
});

// Reject withdrawal refunds back to WITHDRAWABLE earning_balance
app.post('/api/admin/withdrawals/:id/reject', requireAdmin, async (req, res) => {
  const withdrawId = String(req.params.id);
  try {
    await db.runTransaction(async (tx) => {
      const wdRef = db.collection('withdrawals').doc(withdrawId);
      const wdSnap = await tx.get(wdRef);
      if (!wdSnap.exists || wdSnap.data().status !== 'PENDING') throw new Error('ALREADY_PROCESSED');
      const w = wdSnap.data();

      const userRef = db.collection('users').doc(w.user_id);
      const depQuery = db.collection('deposits').where('user_id', '==', w.user_id);
      const [userSnap, depSnap] = await Promise.all([tx.get(userRef), tx.get(depQuery)]);

      let approvedSum = 0;
      depSnap.forEach((d) => {
        if (d.data().status === 'APPROVED') approvedSum += Number(d.data().amount || 0);
      });
      const balances = resolveUserBalances(userSnap.data(), approvedSum);
      const newEarn = Number((balances.earning_balance + Number(w.amount)).toFixed(2));
      const newTotal = Number((balances.deposit_balance + newEarn).toFixed(2));

      tx.update(wdRef, { status: 'REJECTED', reviewed_by: req.admin.id, reviewed_at: nowIso() });
      tx.update(userRef, {
        deposit_balance: balances.deposit_balance,
        earning_balance: newEarn,
        balance: newTotal
      });
      const txRef = db.collection('transactions').doc();
      tx.set(txRef, {
        id: txRef.id,
        user_id: w.user_id,
        type: 'WITHDRAW_REFUND',
        amount: w.amount,
        status: 'COMPLETED',
        description: `Refunded rejected ${w.method} withdrawal to task earnings`,
        created_at: nowIso(),
        created_at_ms: Date.now()
      });
    });
    res.json({ message: 'Withdrawal rejected and refunded to Task Earnings.' });
  } catch {
    res.status(409).json({ error: 'Withdrawal already processed.' });
  }
});

app.put('/api/admin/payment-numbers', requireAdmin, async (req, res) => {
  const { admin_whatsapp, bkash_number, nagad_number } = req.body;
  if (!admin_whatsapp || !bkash_number || !nagad_number) {
    return res.status(400).json({ error: 'WhatsApp, bKash, and Nagad numbers are required.' });
  }
  await db.collection('settings').doc('main').set({
    admin_whatsapp: String(admin_whatsapp).trim(),
    bkash_number: String(bkash_number).trim(),
    nagad_number: String(nagad_number).trim()
  }, { merge: true });
  res.json({ message: 'WhatsApp & payment numbers updated successfully.' });
});

app.listen(PORT, () => {
  console.log(`My Income (Firestore) running on port ${PORT}`);
});
