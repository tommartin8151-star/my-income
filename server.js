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
const RESET_CODE_TTL_MS = 15 * 60 * 1000;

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
      .then(() => cb && cb(null)).catch((er
