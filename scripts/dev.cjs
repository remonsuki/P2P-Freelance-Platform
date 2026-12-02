const { spawn } = require('node:child_process');
const path = require('node:path');

const root = path.join(__dirname, '..');
const services = [
  { name: '後端', directory: 'yunbarter-backend', entry: 'server.js' },
  { name: '前端', directory: 'yunbarter-app', entry: 'node_modules/vite/bin/vite.js' },
];
const children = [];
let stopping = false;

function stop(exitCode) {
  if (stopping) return;
  stopping = true;
  process.exitCode = exitCode;
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
}

for (const { name, directory, entry } of services) {
  const child = spawn(process.execPath, [entry], {
    cwd: path.join(root, directory),
    stdio: 'inherit',
  });
  children.push(child);
  child.once('error', error => {
    console.error(`${name}啟動失敗`, error.code || error.name);
    stop(1);
  });
  child.once('exit', code => stop(code ?? 1));
}

process.once('SIGINT', () => stop(130));
process.once('SIGTERM', () => stop(143));
