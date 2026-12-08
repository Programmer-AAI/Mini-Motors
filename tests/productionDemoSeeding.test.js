import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const testRoot = mkdtempSync(join(tmpdir(), 'mini-motors-seeding-'));
const databaseModule = pathToFileURL(join(process.cwd(), 'server/db/database.js')).href;

after(() => rmSync(testRoot, { recursive: true, force: true }));

function startFreshDatabase(environment) {
  const databasePath = join(testRoot, environment, 'store.sqlite');
  const script = `
    const { db } = await import(${JSON.stringify(databaseModule)});
    const counts = db.prepare("SELECT COUNT(*) AS products, COALESCE(SUM(is_sample), 0) AS samples FROM products").get();
    const seedState = db.prepare("SELECT demo_seeded FROM catalog_seed_state WHERE id = 1").get();
    db.close();
    console.log(JSON.stringify({ ...counts, demoSeeded: seedState.demo_seeded }));
  `;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
    env: {
      ...process.env,
      NODE_ENV: environment,
      MINI_MOTORS_DB_PATH: databasePath
    }
  });

  assert.equal(child.status, 0, `Database startup failed for NODE_ENV=${environment}: ${child.stderr}`);
  return JSON.parse(child.stdout.trim().split(/\r?\n/).at(-1));
}

test('production starts with an empty persistent database without demo products', () => {
  assert.deepEqual(startFreshDatabase('production'), {
    products: 0,
    samples: 0,
    demoSeeded: 1
  });
});

test('development retains demo seeding for a fresh database', () => {
  assert.deepEqual(startFreshDatabase('development'), {
    products: 8,
    samples: 8,
    demoSeeded: 1
  });
});

test('test retains demo seeding for disposable databases', () => {
  assert.deepEqual(startFreshDatabase('test'), {
    products: 8,
    samples: 8,
    demoSeeded: 1
  });
});
