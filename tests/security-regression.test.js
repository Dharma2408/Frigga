const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const jwt = require('jsonwebtoken');
const test = require('node:test');

process.env.JWT_SECRET = 'security-regression-test-secret';

const Admin = require('../models/Admin');
const FAQ = require('../models/FAQ');
const Notification = require('../models/Notification');
const Question = require('../models/Question');
const User = require('../models/User');
const authRouter = require('../routes/auth');
const faqRouter = require('../routes/faq');
const questionsRouter = require('../routes/questions');

const studentId = '64b000000000000000000001';
const adminId = '64b000000000000000000002';
const questionId = '64b000000000000000000003';
const faqId = '64b000000000000000000004';
const askerId = '64b000000000000000000005';
const collisionId = '64b000000000000000000006';

function token(id, role, email) {
  return jwt.sign({ id, role, email }, process.env.JWT_SECRET, { expiresIn: '5m' });
}

function queryResult(value) {
  return {
    populate() {
      return this;
    },
    sort() {
      return this;
    },
    then(resolve, reject) {
      return Promise.resolve(value).then(resolve, reject);
    }
  };
}

async function request(server, method, path, { authToken, body } = {}) {
  const headers = {};
  if (authToken) headers['x-auth-token'] = authToken;
  if (body !== undefined) headers['content-type'] = 'application/json';

  const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(5000)
  });

  return {
    status: response.status,
    body: response.status === 204 ? null : await response.json()
  };
}

test('Admin authorization, FAQ creator references, promotion, and public reads', async (t) => {
  const originals = {
    adminFindById: Admin.findById,
    faqFind: FAQ.find,
    faqDistinct: FAQ.distinct,
    faqFindById: FAQ.findById,
    faqFindByIdAndDelete: FAQ.findByIdAndDelete,
    faqSave: FAQ.prototype.save,
    questionFindById: Question.findById,
    questionSave: Question.prototype.save,
    userFindById: User.findById,
    userSave: User.prototype.save,
    notificationSave: Notification.prototype.save
  };

  t.after(() => {
    Admin.findById = originals.adminFindById;
    FAQ.find = originals.faqFind;
    FAQ.distinct = originals.faqDistinct;
    FAQ.findById = originals.faqFindById;
    FAQ.findByIdAndDelete = originals.faqFindByIdAndDelete;
    FAQ.prototype.save = originals.faqSave;
    Question.findById = originals.questionFindById;
    Question.prototype.save = originals.questionSave;
    User.findById = originals.userFindById;
    User.prototype.save = originals.userSave;
    Notification.prototype.save = originals.notificationSave;
  });

  const createdFaqs = [];
  const notifications = [];
  const createdQuestions = [];
  let lastQuestionFindQuery;
  let updatedFaq;
  let deletedFaq = null;
  let savedQuestion;
  const asker = {
    _id: askerId,
    spurtiPoints: 10,
    async save() {}
  };

  const mockedAdmin = (id) => {
    if (id.toString() === adminId) return { _id: adminId, email: 'admin@example.test', name: 'Test Admin' };
    if (id.toString() === collisionId) return { _id: collisionId, email: 'admin-collision@example.test', name: 'Collision Admin' };
    return null;
  };
  Admin.findById = (id) => {
    const account = mockedAdmin(id);
    return {
      select: async () => account,
      then: (resolve, reject) => Promise.resolve(account).then(resolve, reject)
    };
  };
  User.findById = async (id) => {
    if (id.toString() === askerId) return asker;
    if (id.toString() === studentId) return { _id: studentId, email: 'student@example.test', name: 'Student', role: 'admin' };
    if (id.toString() === collisionId) return { _id: collisionId, email: 'user-collision@example.test', name: 'Collision User', role: 'admin' };
    return null;
  };
  FAQ.prototype.save = async function saveFaq() {
    if (!this._id) this._id = faqId;
    createdFaqs.push(this);
    if (this._id.toString() === faqId && updatedFaq === this) return this;
    return this;
  };
  FAQ.findById = async (id) => {
    if (id === faqId) return updatedFaq;
    return null;
  };
  FAQ.findByIdAndDelete = async (id) => {
    if (id === faqId) {
      deletedFaq = { _id: faqId };
      return deletedFaq;
    }
    return null;
  };
  FAQ.find = () => queryResult([]);
  FAQ.distinct = async () => ['General'];
  Question.find = (query) => {
    if (query) lastQuestionFindQuery = query;
    return queryResult([]);
  };
  Question.prototype.save = async function saveQuestion() {
    if (!this._id) this._id = questionId;
    createdQuestions.push(this);
    return this;
  };
  const question = {
    _id: questionId,
    question: 'Can I join?',
    createdBy: askerId,
    createdByModel: 'User',
    promotedToFAQ: 'none',
    status: 'approved',
    replies: [],
    reports: [],
    async save() {
      savedQuestion = this;
    }
  };
  const reply = { _id: faqId, createdBy: askerId, reports: [], isSolution: false };
  question.replies.push(reply);
  question.replies.id = (id) => id.toString() === faqId ? reply : null;
  const replies = question.replies;
  Question.findById = (id) => {
    const createdQuestion = createdQuestions.find((created) => created._id.toString() === id.toString());
    const found = createdQuestion || (id.toString() === questionId ? question : null);
    return queryResult(found);
  };
  Notification.prototype.save = async function saveNotification() {
    notifications.push(this);
    return this;
  };

  const app = express();
  app.use(express.json());
  app.use('/api/auth', authRouter);
  app.use('/api/faqs', faqRouter);
  app.use('/api/questions', questionsRouter);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  await t.test('missing and invalid tokens return 401 for FAQ mutations and promotion', async () => {
    for (const [method, path, body] of [
      ['POST', '/api/faqs', { question: 'Q', answer: 'A', section: 'General' }],
      ['PUT', `/api/faqs/${faqId}`, { question: 'Updated' }],
      ['DELETE', `/api/faqs/${faqId}`],
      ['POST', `/api/questions/${questionId}/approve`, {}]
    ]) {
      assert.equal((await request(server, method, path, { body })).status, 401);
      assert.equal((await request(server, method, path, { authToken: 'invalid-token', body })).status, 401);
    }
  });

  await t.test('student and forged admin-role tokens receive 403', async () => {
    for (const authToken of [token(studentId, 'student'), token(studentId, 'admin')]) {
      for (const [method, path, body] of [
        ['POST', '/api/faqs', { question: 'Q', answer: 'A', section: 'General' }],
        ['PUT', `/api/faqs/${faqId}`, { question: 'Updated' }],
        ['DELETE', `/api/faqs/${faqId}`],
        ['POST', `/api/questions/${questionId}/approve`, {}],
        ['GET', '/api/questions/pending'],
        ['GET', '/api/questions/faq-requests'],
        ['POST', `/api/questions/${questionId}/deny-faq`, {}],
        ['GET', '/api/questions/reported'],
        ['POST', `/api/questions/${questionId}/dismiss-reports`, {}],
        ['POST', `/api/questions/${questionId}/replies/${faqId}/dismiss-reports`, {}],
        ['PUT', `/api/questions/${questionId}`, { question: 'Updated' }],
        ['PUT', `/api/questions/${questionId}/replies/${faqId}`, { text: 'Updated' }],
        ['GET', '/api/auth/leaderboard/admins']
      ]) {
        assert.equal((await request(server, method, path, { authToken, body })).status, 403);
      }
    }
    assert.equal(createdFaqs.length, 0);
    assert.equal(savedQuestion, undefined);

    question.createdBy = askerId;
    question.replies = { id: () => ({ createdBy: askerId }) };
    assert.equal((await request(server, 'DELETE', `/api/questions/${questionId}`, {
      authToken: token(studentId, 'admin')
    })).status, 403);
    assert.equal((await request(server, 'DELETE', `/api/questions/${questionId}/replies/${faqId}`, {
      authToken: token(studentId, 'admin')
    })).status, 403);

    question.createdBy = studentId;
    question.createdByModel = 'Admin';
    assert.equal((await request(server, 'DELETE', `/api/questions/${questionId}`, {
      authToken: token(studentId, 'student')
    })).status, 403);
    reply.createdBy = studentId;
    reply.createdByModel = 'Admin';
    assert.equal((await request(server, 'DELETE', `/api/questions/${questionId}/replies/${faqId}`, {
      authToken: token(studentId, 'student')
    })).status, 403);
    question.createdBy = askerId;
    question.createdByModel = 'User';
    reply.createdBy = askerId;
    reply.createdByModel = 'User';
    question.replies = replies;
  });

  await t.test('admin-only moderation routes reject a non-Admin identity with an admin role claim', async () => {
    const result = await request(
      server,
      'POST',
      `/api/questions/${questionId}/dismiss-reports`,
      { authToken: token(studentId, 'admin'), body: {} }
    );
    assert.equal(result.status, 403);
  });

  await t.test('Admin database failures return a generic 500', async () => {
    Admin.findById = () => ({
      select: async () => {
        throw new Error('test database detail');
      }
    });

    const result = await request(server, 'POST', '/api/faqs', {
      authToken: token(adminId, 'admin'),
      body: { question: 'Q', answer: 'A', section: 'General' }
    });
    assert.equal(result.status, 500);
    assert.deepEqual(result.body, { message: 'Unable to verify administrator access' });

    Admin.findById = (id) => ({
      select: async () => mockedAdmin(id),
      then: (resolve, reject) => Promise.resolve(mockedAdmin(id)).then(resolve, reject)
    });
  });

  await t.test('Admins can create, update, and delete FAQs with Admin creator references', async () => {
    const authToken = token(adminId, 'student');
    const created = await request(server, 'POST', '/api/faqs', {
      authToken,
      body: { question: 'FAQ question', answer: 'FAQ answer', section: 'General' }
    });
    assert.equal(created.status, 201);
    assert.equal(createdFaqs[0].createdBy.toString(), adminId);
    assert.equal(createdFaqs[0].createdByModel, 'Admin');

    updatedFaq = new FAQ({
      _id: faqId,
      question: 'Old question',
      answer: 'Old answer',
      section: 'General',
      createdBy: adminId,
      createdByModel: 'Admin'
    });
    const updated = await request(server, 'PUT', `/api/faqs/${faqId}`, {
      authToken,
      body: { question: 'Updated question' }
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.question, 'Updated question');

    const deleted = await request(server, 'DELETE', `/api/faqs/${faqId}`, { authToken });
    assert.equal(deleted.status, 200);
    assert.equal(deletedFaq._id, faqId);
  });

  await t.test('promotion stores Admin creator and preserves asker points and notification', async () => {
    const result = await request(server, 'POST', `/api/questions/${questionId}/approve`, {
      authToken: token(adminId, 'admin'),
      body: { answer: 'Approved answer', section: 'General' }
    });
    assert.equal(result.status, 200);
    const promotedFaq = createdFaqs.at(-1);
    assert.equal(promotedFaq.createdBy.toString(), adminId);
    assert.equal(promotedFaq.createdByModel, 'Admin');
    assert.equal(savedQuestion.promotedToFAQ, 'approved');
    assert.equal(asker.spurtiPoints, 15);
    assert.equal(notifications.length, 1);
  });

  await t.test('question and reply creators use the persisted collection, not the JWT role', async () => {
    const userQuestion = await request(server, 'POST', '/api/questions', {
      authToken: token(studentId, 'admin'),
      body: { question: 'User account question' }
    });
    assert.equal(userQuestion.status, 201);
    const userQuestionDoc = createdQuestions.at(-1);
    assert.equal(userQuestionDoc.createdBy.toString(), studentId);
    assert.equal(userQuestionDoc.createdByModel, 'User');

    const adminQuestion = await request(server, 'POST', '/api/questions', {
      authToken: token(adminId, 'student'),
      body: { question: 'Admin account question' }
    });
    assert.equal(adminQuestion.status, 201);
    assert.equal(createdQuestions.at(-1).createdBy.toString(), adminId);
    assert.equal(createdQuestions.at(-1).createdByModel, 'Admin');

    const ambiguousIdentity = await request(server, 'POST', '/api/questions', {
      authToken: token(collisionId, 'admin'),
      body: { question: 'Ambiguous identity question' }
    });
    assert.equal(ambiguousIdentity.status, 403);

    const collidingUser = await request(server, 'POST', '/api/questions', {
      authToken: token(collisionId, 'admin', 'user-collision@example.test'),
      body: { question: 'Colliding User account question' }
    });
    assert.equal(collidingUser.status, 201);
    assert.equal(createdQuestions.at(-1).createdByModel, 'User');

    const collidingAdmin = await request(server, 'POST', '/api/questions', {
      authToken: token(collisionId, 'admin', 'admin-collision@example.test'),
      body: { question: 'Colliding Admin account question' }
    });
    assert.equal(collidingAdmin.status, 201);
    assert.equal(createdQuestions.at(-1).createdByModel, 'Admin');

    const userReply = await request(server, 'POST', `/api/questions/${questionId}/reply`, {
      authToken: token(studentId, 'admin'),
      body: { text: 'Reply from User collection' }
    });
    assert.equal(userReply.status, 201);
    assert.equal(question.replies.at(-1).createdBy.toString(), studentId);
    assert.equal(question.replies.at(-1).createdByModel, 'User');

    question.createdBy = adminId;
    question.createdByModel = 'Admin';
    const adminReply = await request(server, 'POST', `/api/questions/${questionId}/reply`, {
      authToken: token(adminId, 'student'),
      body: { text: 'Reply from Admin collection' }
    });
    assert.equal(adminReply.status, 201);
    assert.equal(question.replies.at(-1).createdBy.toString(), adminId);
    assert.equal(question.replies.at(-1).createdByModel, 'Admin');
    question.createdBy = askerId;
    question.createdByModel = 'User';
  });

  await t.test('my-questions lookup scopes by resolved model as well as account ID', async () => {
    const result = await request(server, 'GET', '/api/questions/my', {
      authToken: token(studentId, 'admin', 'student@example.test')
    });
    assert.equal(result.status, 200);
    assert.equal(lastQuestionFindQuery.createdBy.toString(), studentId);
    assert.equal(lastQuestionFindQuery.createdByModel, 'User');
  });

  await t.test('identity lookup failures return a generic 500', async () => {
    User.findById = async () => {
      throw new Error('test database detail');
    };
    const result = await request(server, 'POST', '/api/questions', {
      authToken: token(studentId, 'student'),
      body: { question: 'Lookup failure question' }
    });
    assert.equal(result.status, 500);
    assert.deepEqual(result.body, { message: 'Unable to verify account identity' });
    User.findById = async (id) => {
      if (id.toString() === askerId) return asker;
      if (id.toString() === studentId) return { _id: studentId, email: 'student@example.test', name: 'Student', role: 'admin' };
      if (id.toString() === collisionId) return { _id: collisionId, email: 'user-collision@example.test', name: 'Collision User', role: 'admin' };
      return null;
    };
  });

  await t.test('question/reply reporters and solution markers use resolved model names', async () => {
    question.reports = [];
    reply.reports = [];

    const userQuestionReport = await request(server, 'POST', `/api/questions/${questionId}/report`, {
      authToken: token(studentId, 'admin'),
      body: { reason: 'User report' }
    });
    assert.equal(userQuestionReport.status, 200);
    assert.equal(question.reports.at(-1).reportedBy.toString(), studentId);
    assert.equal(question.reports.at(-1).reportedByModel, 'User');

    const adminQuestionReport = await request(server, 'POST', `/api/questions/${questionId}/report`, {
      authToken: token(adminId, 'student'),
      body: { reason: 'Admin report' }
    });
    assert.equal(adminQuestionReport.status, 200);
    assert.equal(question.reports.at(-1).reportedBy.toString(), adminId);
    assert.equal(question.reports.at(-1).reportedByModel, 'Admin');

    const userReplyReport = await request(server, 'POST', `/api/questions/${questionId}/replies/${faqId}/report`, {
      authToken: token(studentId, 'admin'),
      body: { reason: 'User reply report' }
    });
    assert.equal(userReplyReport.status, 200);
    assert.equal(reply.reports.at(-1).reportedByModel, 'User');

    const adminReplyReport = await request(server, 'POST', `/api/questions/${questionId}/replies/${faqId}/report`, {
      authToken: token(adminId, 'student'),
      body: { reason: 'Admin reply report' }
    });
    assert.equal(adminReplyReport.status, 200);
    assert.equal(reply.reports.at(-1).reportedBy.toString(), adminId);
    assert.equal(reply.reports.at(-1).reportedByModel, 'Admin');

    const solution = await request(server, 'POST', `/api/questions/${questionId}/replies/${faqId}/solution`, {
      authToken: token(adminId, 'student'),
      body: {}
    });
    assert.equal(solution.status, 200);
    assert.equal(reply.markedSolutionBy.toString(), adminId);
    assert.equal(reply.markedSolutionByModel, 'Admin');
  });

  await t.test('legacy FAQ defaults and dynamic creator reference remain compatible', () => {
    const legacyFaq = new FAQ({
      question: 'Legacy question',
      answer: 'Legacy answer',
      section: 'General',
      createdBy: studentId
    });
    assert.equal(legacyFaq.createdByModel, 'User');
    assert.equal(FAQ.schema.path('createdBy').options.refPath, 'createdByModel');
    assert.deepEqual(FAQ.schema.path('createdByModel').enumValues, ['User', 'Admin']);
    assert.equal(legacyFaq.toObject().createdByModel, 'User');
  });

  await t.test('Question and Reply references use their declared discriminator paths', () => {
    const legacyQuestion = new Question({
      question: 'Legacy question',
      createdBy: studentId,
      replies: [{ text: 'Legacy reply', createdBy: studentId }]
    });
    assert.equal(legacyQuestion.createdByModel, 'User');
    assert.equal(legacyQuestion.replies[0].createdByModel, 'User');
    assert.equal(Question.schema.path('createdBy').options.refPath, 'createdByModel');
    const replySchema = Question.schema.path('replies').schema;
    assert.equal(replySchema.path('createdBy').options.refPath, 'replies.createdByModel');
    assert.equal(replySchema.path('markedSolutionBy').options.refPath, 'replies.markedSolutionByModel');
    assert.equal(replySchema.path('reports').schema.path('reportedBy').options.refPath, 'replies.reports.reportedByModel');
    assert.equal(Question.schema.path('reports').schema.path('reportedBy').options.refPath, 'reports.reportedByModel');
  });

  await t.test('public FAQ list and sections remain accessible without authentication', async () => {
    assert.equal((await request(server, 'GET', '/api/faqs')).status, 200);
    const sections = await request(server, 'GET', '/api/faqs/sections');
    assert.equal(sections.status, 200);
    assert.deepEqual(sections.body, ['General']);
  });
});
