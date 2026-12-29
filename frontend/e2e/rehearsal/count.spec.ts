import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test, expect } from '@playwright/test';

const ROOT = resolve(process.cwd(), '..');
const PYTHON = `${ROOT}/backend/venv/bin/python`;
const COUNT = `${ROOT}/scripts/ci/rehearsal-count.txt`;
const THIS_COPY = `${ROOT}/backend`;
const SECOND_COPY = '/tmp/second-copy/backend';
const SECOND_COMMIT = '7e9a58dcb84338809204c5dc28d5480f464e9af2';
const DATABASE = {
  DJANGO_DB_ENGINE: 'django.db.backends.mysql', DB_NAME: 'rehearsal', DB_USER: 'root', DB_PASSWORD: 'root', DB_HOST: 'localhost',
};
const TABLES = ['base_feature_app_paymentattempt', 'base_feature_app_wompitransaction', 'base_feature_app_order'];

const report = (name: string, data: unknown) => console.log(`REHEARSAL ${name}: ${JSON.stringify(data)}`);

function bash(command: string, cwd = ROOT) {
  const { status, stdout, stderr } = spawnSync('bash', ['-c', command], { cwd, env: { ...process.env, ...DATABASE }, encoding: 'utf8' });
  return { exit: status, out: stdout, err: stderr };
}

/** Runs a script in the shell of the store, with the same order that will be used outside of here. */
function run(script: string, cwd = THIS_COPY) {
  return bash(`timeout 120 ${PYTHON} manage.py shell -v 0 -c "$(cat ${script})"`, cwd);
}

function mysql(sql: string) {
  return bash(`mysql -uroot -proot --batch --skip-column-names rehearsal -e "${sql}"`).out.trim();
}

function variation(name: string, change: (text: string) => string) {
  const file = `/tmp/${name}.txt`;
  writeFileSync(file, change(readFileSync(COUNT, 'utf8')));
  return file;
}

function prepare() {
  const { exit, err } = bash(`bash scripts/ci/rehearsal-base.sh ${SECOND_COMMIT}`);
  if (exit !== 0) throw new Error(err);
}

function addRows() {
  const { exit, err } = run(`${ROOT}/scripts/ci/rehearsal-rows.txt`);
  if (exit !== 0) throw new Error(err);
}

const lines = (pending: number, error: number) => `COBROS_PENDIENTES=${pending}\nCOBROS_CON_ERROR=${error}\n`;
const sums = () => mysql(`CHECKSUM TABLE ${TABLES.join(', ')} EXTENDED`);

test('the four cases', () => {
  prepare();
  const setting = {
    script: createHash('sha256').update(readFileSync(COUNT)).digest('hex'),
    mysql: mysql('SELECT VERSION(), @@global.time_zone, NOW(), UTC_TIMESTAMP()'),
    thisBackend: bash('git rev-parse HEAD:backend').out.trim(),
    secondCopy: bash('git rev-parse HEAD', SECOND_COPY).out.trim(),
    secondCopyKnowsTheTable: bash('grep -rl PaymentAttempt base_feature_app --include=*.py | wc -l', SECOND_COPY).out.trim(),
  };
  const empty = run(COUNT);
  addRows();
  const rows = mysql('SELECT reference, status, created_at FROM base_feature_app_paymentattempt ORDER BY id').split('\n');
  const before = sums();
  const counted = run(COUNT);
  const after = sums();
  const second = run(COUNT, SECOND_COPY);
  const afterSecond = sums();
  report('setting', setting);
  report('case 1, empty', empty);
  report('rows', rows);
  report('case 2, counted', counted);
  report('case 3, sums', { before, after, afterSecond });
  report('case 4, second copy', second);

  expect(empty).toMatchObject({ exit: 0, out: lines(0, 0) });
  expect(counted).toMatchObject({ exit: 0, out: lines(2, 1) });
  expect([after, afterSecond]).toEqual([before, before]);
  expect(before.split('\n')).toHaveLength(TABLES.length);
  expect(setting).toMatchObject({ secondCopy: SECOND_COMMIT, secondCopyKnowsTheTable: '0' });
  expect(second).toMatchObject({ exit: 0, out: lines(2, 1) });
});

test('the two controls', () => {
  prepare();
  addRows();
  const withoutDays = run(variation('without-days', (text) => text.replace(' AND created_at >= NOW() - INTERVAL 7 DAY', '')));
  const write = run(variation('write', (text) => [
    ...text.split('\n').slice(0, 3),
    'c.execute("UPDATE base_feature_app_paymentattempt SET status=\'approved\'")',
  ].join('\n')));
  const statuses = mysql('SELECT status, COUNT(*) FROM base_feature_app_paymentattempt GROUP BY status ORDER BY status').split('\n');
  report('control of the days', withoutDays);
  report('control of the reading', { exit: write.exit, out: write.out, err: write.err.trim().split('\n').slice(-1), statuses });

  expect(withoutDays).toMatchObject({ exit: 0, out: lines(3, 1) });
  expect(write.exit).not.toBe(0);
  expect(write.err).toContain('1792');
  expect(statuses).toEqual(['approved\t1', 'error\t1', 'pending\t3']);
});
