import test from 'node:test';
import assert from 'node:assert/strict';
import { closeEmails } from './registry.js';

const reg = ['ahmed_hassan@horizon.sch.sa', 'sara.mostafa@horizon.sch.sa', 'dina@horizon.sch.sa', 'omar_soliman@horizon.sch.sa'];

test('closeEmails: a typo, a wrong separator and swapped name parts point to the registered email', () => {
  assert.deepEqual(closeEmails('ahmed_hasan@horizon.sch.sa', reg), ['ahmed_hassan@horizon.sch.sa']);
  assert.deepEqual(closeEmails('sara_mostafa@horizon.sch.sa', reg), ['sara.mostafa@horizon.sch.sa']);
  assert.deepEqual(closeEmails('hassan_ahmed@horizon.sch.sa', reg), ['ahmed_hassan@horizon.sch.sa']);
  assert.deepEqual(closeEmails('omar_soliman@horizon.sch.com', reg), ['omar_soliman@horizon.sch.sa']);
});

test('closeEmails: unrelated or too short input gets no hint', () => {
  assert.deepEqual(closeEmails('zzzzzz@horizon.sch.sa', reg), []);
  assert.deepEqual(closeEmails('ab@horizon.sch.sa', reg), []);
});
