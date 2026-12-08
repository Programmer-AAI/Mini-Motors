import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { db } from './db/database.js';
import { hashAdminPassword } from './adminAuth.js';

function hiddenPrompt(label) {
  if (!stdin.isTTY || typeof stdin.setRawMode !== 'function') {
    return Promise.reject(new Error('Run this command in an interactive terminal so the password can be hidden.'));
  }
  return new Promise((resolve, reject) => {
    let value = '';
    stdout.write(label);
    stdin.setRawMode(true);
    stdin.resume();
    const onData = chunk => {
      for (const char of chunk.toString('utf8')) {
        if (char === '\u0003') {
          cleanup();
          reject(new Error('Admin setup cancelled.'));
          return;
        }
        if (char === '\r' || char === '\n') {
          cleanup();
          resolve(value);
          return;
        }
        if (char === '\u007f' || char === '\b') value = value.slice(0, -1);
        else if (char >= ' ') value += char;
      }
    };
    const cleanup = () => {
      stdin.off('data', onData);
      stdin.setRawMode(false);
      stdout.write('\n');
    };
    stdin.on('data', onData);
  });
}

const prompt = createInterface({ input: stdin, output: stdout });
try {
  const email = (await prompt.question('Admin email: ')).trim().toLowerCase();
  prompt.close();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw new Error('Enter a valid email address.');
  const password = await hiddenPrompt('Password (at least 12 characters, max 72 UTF-8 bytes): ');
  if (password.length < 12 || Buffer.byteLength(password, 'utf8') > 72) throw new Error('Use a password with at least 12 characters and no more than 72 UTF-8 bytes.');
  const confirmation = await hiddenPrompt('Confirm password: ');
  if (password !== confirmation) throw new Error('Passwords do not match.');
  const hash = await hashAdminPassword(password);
  db.prepare('INSERT INTO admin_accounts (email, password_hash, role) VALUES (?, ?, ?)').run(email, hash, 'super_admin');
  console.log(`Admin account created for ${email}.`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  prompt.close();
  db.close();
}
