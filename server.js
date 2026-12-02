'use strict';
/*
  QuizHub backend
  - Node.js + Express
  - Data is saved in data/db.json (created automatically)
  - Passwords are hashed (scrypt), sessions use random tokens
  - Students never receive the correct answers
*/
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const DATA_DIR = path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

// Default admin account (change here, or set ADMIN_USER / ADMIN_PASS environment variables)
const ADMIN_USER = (process.env.ADMIN_USER || 'admin').toLowerCase();
const ADMIN_PASS = process.env.ADMIN_PASS || 'admin123';

const SESSION_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

/* ---------------- Database (JSON file) ---------------- */
let db = { users: [], quizzes: [], attempts: [], sessions: {} };

function loadDb() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (fs.existsSync(DB_FILE)) {
    const saved = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    db = Object.assign(db, saved);
  }
}
function saveDb() {
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DB_FILE);
}
const uid = () => crypto.randomBytes(6).toString('hex');

/* ---------------- Passwords ---------------- */
function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const h = crypto.scryptSync(pw, salt, 64).toString('hex');
  return salt + ':' + h;
}
function verifyPassword(pw, stored) {
  try {
    const [salt, h] = String(stored).split(':');
    const test = crypto.scryptSync(pw, salt, 64);
    const real = Buffer.from(h, 'hex');
    return test.length === real.length && crypto.timingSafeEqual(test, real);
  } catch (e) {
    return false;
  }
}

loadDb();
if (!db.users.some(u => u.role === 'admin')) {
  db.users.push({
    id: uid(), name: 'Administrator', username: ADMIN_USER, password: hashPassword(ADMIN_PASS),
    role: 'admin', createdAt: Date.now(), loginCount: 0, lastLogin: null
  });
  saveDb();
}

/* ---------------- Helpers ---------------- */
const app = express();
app.use(express.json({ limit: '300kb' }));

function fail(msg, status = 400) {
  const e = new Error(msg);
  e.status = status;
  throw e;
}
const wrap = fn => (req, res) => {
  try {
    fn(req, res);
  } catch (e) {
    res.status(e.status || 400).json({ error: e.message || 'Something went wrong.' });
  }
};
const publicUser = u => ({ id: u.id, name: u.name, username: u.username, role: u.role });

function newSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  db.sessions[token] = { userId, createdAt: Date.now() };
  return token;
}
function auth(req, res, next) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  const s = db.sessions[token];
  if (s && Date.now() - s.createdAt > SESSION_MS) {
    delete db.sessions[token];
    saveDb();
  }
  const session = db.sessions[token];
  const user = session && db.users.find(u => u.id === session.userId);
  if (!user) return res.status(401).json({ error: 'Session expired. Please login again.' });
  req.user = user;
  req.token = token;
  next();
}
const need = role => (req, res, next) =>
  req.user.role === role ? next() : res.status(403).json({ error: 'Not allowed.' });

// Simple protection against password guessing
const failed = {};
function checkLimit(key) {
  const f = failed[key];
  if (f && Date.now() < f.until && f.count >= 8) fail('Too many wrong attempts. Please try again in a few minutes.', 429);
}
function noteFail(key) {
  let f = failed[key];
  if (!f || Date.now() >= f.until) f = { count: 0, until: Date.now() + 15 * 60 * 1000 };
  f.count++;
  failed[key] = f;
}

function calc(quiz, att) {
  let mcq = 0, mcqTotal = 0, thTotal = 0, thGot = 0;
  quiz.questions.forEach((q, i) => {
    if (q.type === 'mcq') {
      mcqTotal++;
      if (att.answers[i] === q.correct) mcq++;
    } else {
      thTotal += q.marks;
      thGot += Number((att.theoryMarks || {})[i] || 0);
    }
  });
  return { mcq, mcqTotal, thTotal, thGot, total: mcq + thGot, max: mcqTotal + thTotal };
}
const hasTheory = quiz => quiz.questions.some(q => q.type === 'theory');

function cleanQuiz(b) {
  const subject = String(b.subject || '').trim().slice(0, 100);
  const title = String(b.title || '').trim().slice(0, 150);
  if (!subject || !title) fail('Subject and title are required.');
  if (!Array.isArray(b.questions) || !b.questions.length) fail('Add at least one question.');
  if (b.questions.length > 100) fail('Maximum 100 questions per quiz.');
  const questions = b.questions.map((q, i) => {
    const text = String(q.text || '').trim().slice(0, 2000);
    if (!text) fail(`Question ${i + 1} is empty.`);
    if (q.type === 'mcq') {
      const options = Array.isArray(q.options) ? q.options.map(o => String(o || '').trim().slice(0, 500)) : [];
      if (options.length !== 4 || options.some(o => !o)) fail(`Fill all 4 options in question ${i + 1}.`);
      const correct = Number(q.correct);
      if (![0, 1, 2, 3].includes(correct)) fail(`Select the correct option in question ${i + 1}.`);
      return { type: 'mcq', text, options, correct };
    }
    if (q.type === 'theory') {
      const marks = Math.max(1, Math.min(100, Math.round(Number(q.marks)) || 1));
      return { type: 'theory', text, marks };
    }
    return fail(`Question ${i + 1} has an invalid type.`);
  });
  return { subject, title, questions };
}

function ownQuiz(req) {
  const q = db.quizzes.find(x => x.id === req.params.id);
  if (!q || q.teacherId !== req.user.id) fail('Quiz not found.', 404);
  return q;
}

/* ---------------- Auth routes ---------------- */
app.post('/api/signup', wrap((req, res) => {
  const name = String(req.body.name || '').trim().slice(0, 60);
  const username = String(req.body.username || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const role = String(req.body.role || '');
  if (!['student', 'teacher'].includes(role)) fail('Invalid role.');
  if (!name) fail('Please enter your name.');
  if (!/^[a-z0-9_.]{3,30}$/.test(username)) fail('Username must be 3-30 characters (letters, numbers, _ or .).');
  if (password.length < 6) fail('Password must be at least 6 characters.');
  if (db.users.some(u => u.username === username)) fail('Username already taken.');
  const user = {
    id: uid(), name, username, password: hashPassword(password), role,
    createdAt: Date.now(), loginCount: 1, lastLogin: Date.now()
  };
  db.users.push(user);
  const token = newSession(user.id);
  saveDb();
  res.json({ token, user: publicUser(user) });
}));

app.post('/api/login', wrap((req, res) => {
  const username = String(req.body.username || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const role = String(req.body.role || '');
  const key = req.ip + '|' + username;
  checkLimit(key);
  const user = db.users.find(u => u.username === username && u.role === role);
  if (!user || !verifyPassword(password, user.password)) {
    noteFail(key);
    fail('Wrong username, password, or role.', 401);
  }
  delete failed[key];
  user.loginCount = (user.loginCount || 0) + 1;
  user.lastLogin = Date.now();
  const token = newSession(user.id);
  saveDb();
  res.json({ token, user: publicUser(user) });
}));

app.get('/api/me', auth, (req, res) => res.json(publicUser(req.user)));

app.post('/api/logout', auth, (req, res) => {
  delete db.sessions[req.token];
  saveDb();
  res.json({ ok: true });
});

/* ---------------- Teacher routes ---------------- */
app.get('/api/teacher/quizzes', auth, need('teacher'), (req, res) => {
  const list = db.quizzes
    .filter(q => q.teacherId === req.user.id)
    .map(q => ({
      id: q.id, subject: q.subject, title: q.title, questions: q.questions,
      submissions: db.attempts.filter(a => a.quizId === q.id).length
    }));
  res.json(list);
});

app.post('/api/quizzes', auth, need('teacher'), wrap((req, res) => {
  const data = cleanQuiz(req.body);
  const quiz = { id: uid(), teacherId: req.user.id, createdAt: Date.now(), ...data };
  db.quizzes.push(quiz);
  saveDb();
  res.json({ id: quiz.id });
}));

app.put('/api/quizzes/:id', auth, need('teacher'), wrap((req, res) => {
  const quiz = ownQuiz(req);
  if (db.attempts.some(a => a.quizId === quiz.id)) {
    fail('Students have already attempted this quiz, so it cannot be edited. Create a new quiz instead.', 409);
  }
  Object.assign(quiz, cleanQuiz(req.body));
  saveDb();
  res.json({ id: quiz.id });
}));

app.delete('/api/quizzes/:id', auth, need('teacher'), wrap((req, res) => {
  const quiz = ownQuiz(req);
  db.quizzes = db.quizzes.filter(q => q.id !== quiz.id);
  db.attempts = db.attempts.filter(a => a.quizId !== quiz.id);
  saveDb();
  res.json({ ok: true });
}));

app.get('/api/quizzes/:id/submissions', auth, need('teacher'), wrap((req, res) => {
  const quiz = ownQuiz(req);
  const submissions = db.attempts
    .filter(a => a.quizId === quiz.id)
    .sort((a, b) => b.submittedAt - a.submittedAt)
    .map(a => {
      const st = db.users.find(u => u.id === a.studentId);
      return {
        id: a.id,
        studentName: st ? st.name : 'Unknown',
        answers: a.answers,
        theoryMarks: a.theoryMarks || {},
        graded: a.graded,
        submittedAt: a.submittedAt,
        score: calc(quiz, a)
      };
    });
  res.json({
    quiz: { id: quiz.id, subject: quiz.subject, title: quiz.title, questions: quiz.questions },
    submissions
  });
}));

app.post('/api/attempts/:id/grade', auth, need('teacher'), wrap((req, res) => {
  const a = db.attempts.find(x => x.id === req.params.id);
  if (!a) fail('Submission not found.', 404);
  const quiz = db.quizzes.find(q => q.id === a.quizId);
  if (!quiz || quiz.teacherId !== req.user.id) fail('Submission not found.', 404);
  const input = req.body.marks || {};
  const marks = {};
  quiz.questions.forEach((q, i) => {
    if (q.type === 'theory') {
      const v = Number(input[i]);
      marks[i] = Math.max(0, Math.min(q.marks, Number.isFinite(v) ? v : 0));
    }
  });
  a.theoryMarks = marks;
  a.graded = true;
  saveDb();
  res.json({ ok: true, score: calc(quiz, a) });
}));

/* ---------------- Student routes ---------------- */
const forStudent = q =>
  q.type === 'mcq'
    ? { type: 'mcq', text: q.text, options: q.options }
    : { type: 'theory', text: q.text, marks: q.marks };

app.get('/api/student/quizzes', auth, need('student'), (req, res) => {
  const list = db.quizzes.map(q => {
    const a = db.attempts.find(x => x.quizId === q.id && x.studentId === req.user.id);
    return {
      id: q.id, subject: q.subject, title: q.title,
      attempt: a ? { graded: a.graded } : null
    };
  });
  res.json(list);
});

app.get('/api/student/quizzes/:id', auth, need('student'), wrap((req, res) => {
  const quiz = db.quizzes.find(q => q.id === req.params.id);
  if (!quiz) fail('Quiz not found.', 404);
  if (db.attempts.some(a => a.quizId === quiz.id && a.studentId === req.user.id)) {
    fail('You have already attempted this quiz.', 409);
  }
  res.json({ id: quiz.id, subject: quiz.subject, title: quiz.title, questions: quiz.questions.map(forStudent) });
}));

app.post('/api/student/quizzes/:id/attempt', auth, need('student'), wrap((req, res) => {
  const quiz = db.quizzes.find(q => q.id === req.params.id);
  if (!quiz) fail('Quiz not found.', 404);
  if (db.attempts.some(a => a.quizId === quiz.id && a.studentId === req.user.id)) {
    fail('You have already attempted this quiz.', 409);
  }
  const answers = req.body.answers;
  if (!Array.isArray(answers) || answers.length !== quiz.questions.length) fail('Invalid answers.');
  const clean = quiz.questions.map((q, i) => {
    const a = answers[i];
    if (q.type === 'mcq') return Number.isInteger(a) && a >= 0 && a <= 3 ? a : null;
    return String(a == null ? '' : a).trim().slice(0, 5000);
  });
  db.attempts.push({
    id: uid(), quizId: quiz.id, studentId: req.user.id, answers: clean,
    theoryMarks: {}, graded: !hasTheory(quiz), submittedAt: Date.now()
  });
  saveDb();
  res.json({ ok: true });
}));

app.get('/api/student/quizzes/:id/result', auth, need('student'), wrap((req, res) => {
  const quiz = db.quizzes.find(q => q.id === req.params.id);
  const a = quiz && db.attempts.find(x => x.quizId === quiz.id && x.studentId === req.user.id);
  if (!quiz || !a) fail('Result not found.', 404);
  res.json({
    subject: quiz.subject, title: quiz.title, submittedAt: a.submittedAt,
    graded: a.graded, hasTheory: hasTheory(quiz), score: calc(quiz, a)
  });
}));

/* ---------------- Admin routes ---------------- */
app.get('/api/admin/overview', auth, need('admin'), (req, res) => {
  const people = db.users.filter(u => u.role !== 'admin');
  const users = people.map(u => ({
    id: u.id, name: u.name, username: u.username, role: u.role,
    createdAt: u.createdAt, lastLogin: u.lastLogin, loginCount: u.loginCount || 0,
    activity: u.role === 'teacher'
      ? db.quizzes.filter(q => q.teacherId === u.id).length
      : db.attempts.filter(a => a.studentId === u.id).length
  }));
  const attempts = [...db.attempts]
    .sort((a, b) => b.submittedAt - a.submittedAt)
    .map(a => {
      const quiz = db.quizzes.find(q => q.id === a.quizId);
      if (!quiz) return null;
      const st = db.users.find(u => u.id === a.studentId);
      const te = db.users.find(u => u.id === quiz.teacherId);
      return {
        student: st ? st.name : 'Unknown', teacher: te ? te.name : 'Unknown',
        subject: quiz.subject, title: quiz.title,
        score: calc(quiz, a), graded: a.graded, submittedAt: a.submittedAt
      };
    })
    .filter(Boolean);
  res.json({
    stats: {
      users: people.length,
      teachers: people.filter(u => u.role === 'teacher').length,
      students: people.filter(u => u.role === 'student').length,
      totalLogins: people.reduce((s, u) => s + (u.loginCount || 0), 0),
      quizzes: db.quizzes.length,
      attempts: db.attempts.length
    },
    users,
    attempts
  });
});

app.delete('/api/admin/users/:id', auth, need('admin'), wrap((req, res) => {
  const u = db.users.find(x => x.id === req.params.id);
  if (!u || u.role === 'admin') fail('User not found.', 404);
  if (u.role === 'teacher') {
    const ids = db.quizzes.filter(q => q.teacherId === u.id).map(q => q.id);
    db.quizzes = db.quizzes.filter(q => q.teacherId !== u.id);
    db.attempts = db.attempts.filter(a => !ids.includes(a.quizId));
  } else {
    db.attempts = db.attempts.filter(a => a.studentId !== u.id);
  }
  db.users = db.users.filter(x => x.id !== u.id);
  Object.keys(db.sessions).forEach(t => {
    if (db.sessions[t].userId === u.id) delete db.sessions[t];
  });
  saveDb();
  res.json({ ok: true });
}));

/* ---------------- Static website ---------------- */
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));
// Only these 3 website files are public (server.js and data/ stay private)
['index.html', 'style.css', 'script.js'].forEach(f => {
  app.get('/' + (f === 'index.html' ? '' : f), (req, res) => res.sendFile(path.join(__dirname, f)));
});

app.listen(PORT, () => {
  console.log('QuizHub is running:  http://localhost:' + PORT);
  console.log('Admin login:         ' + ADMIN_USER + ' / ' + ADMIN_PASS + '  (change in server.js)');
});