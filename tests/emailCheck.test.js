const test = require('node:test');
const assert = require('node:assert/strict');
const { getEmailProblem, suggestEmailFix } = require('../src/utils/emailCheck');

test('real email addresses are accepted', () => {
  for (const email of ['jane@gmail.com', 'jane.wanjiru+df@yahoo.co.uk', 'j_o@sightsavers.org', 'a@ke.co.ke', ' jane@gmail.com ']) {
    assert.equal(getEmailProblem(email), '', email);
  }
});

test('addresses that cannot receive email are refused with a plain reason', () => {
  assert.match(getEmailProblem('jane gmail.com'), /spaces/);
  assert.match(getEmailProblem('janegmail.com'), /@ sign/);
  assert.match(getEmailProblem('jane@@gmail.com'), /one @ sign/);
  assert.match(getEmailProblem('jane@gmail'), /gmail\.com/);
  assert.match(getEmailProblem('jane@gmail..com'), /two full stops/);
  assert.match(getEmailProblem('jane@gmail,com'), /comma/);
  assert.match(getEmailProblem('jane@gmail.c'), /end with/);
  assert.match(getEmailProblem('.jane@gmail.com'), /full stop/);
  assert.match(getEmailProblem('name@example.com'), /example address/);
  assert.match(getEmailProblem(''), /Enter your email/);
});

test('common misspellings of email providers are spotted', () => {
  assert.equal(suggestEmailFix('jane@gmial.com'), 'jane@gmail.com');
  assert.equal(suggestEmailFix('jane@gmail.con'), 'jane@gmail.com');
  assert.equal(suggestEmailFix('jane@gmail.co'), 'jane@gmail.com');
  assert.equal(suggestEmailFix('jane@yahooo.com'), 'jane@yahoo.com');
  assert.equal(suggestEmailFix('jane@hotmial.com'), 'jane@hotmail.com');
  assert.equal(suggestEmailFix('jane@outlok.com'), 'jane@outlook.com');
});

test('correct and unrelated addresses are left alone', () => {
  for (const email of ['jane@gmail.com', 'jane@mail.com', 'jane@ymail.com', 'jane@sightsavers.org', 'jane@uonbi.ac.ke']) {
    assert.equal(suggestEmailFix(email), null, email);
  }
});
