// scripts/doctor-server.sh: a server on the Taskdesk network (docs/mesh.md) is checked on its own node, and a missing
// Tailscale is no warning there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const file = new URL('./doctor-server.sh', import.meta.url);
const sh = fs.readFileSync(file, 'utf8');

test('doctor-server.sh: valid bash, checks the Taskdesk network, Tailscale optional with it', () => {
  execFileSync('bash', ['-n', file.pathname]);
  const mesh = sh.indexOf('echo "Taskdesk network"');
  const ts = sh.indexOf('echo "Tailscale"');
  assert.ok(mesh > 0 && mesh < ts, 'the Taskdesk network section comes before Tailscale');
  for (const k of ['taskdesk-headscale', 'taskdesk-mesh', '/run/taskdesk-mesh/tailscaled.sock', '.TCP["22"].TCPForward']) assert.ok(sh.includes(k), k);
  // With the Taskdesk network and no Tailscale up: a pass, never "Tailscale is not installed/up".
  const tsPart = sh.slice(ts, ts + 400);
  assert.match(tsPart, /if \[ -n "\$MESH_CONTROL" \] && ! \{ have tailscale && tailscale ip -4/);
  assert.ok(tsPart.indexOf('not used: devices reach this server over the Taskdesk network') < tsPart.indexOf('Tailscale is not installed'));
});

test('doctor-server.sh: a server Taskdesk still reaches over Tailscale is told to move (TAS-298, the release before it goes)', () => {
  const ts = sh.indexOf('echo "Tailscale"');
  const part = sh.slice(ts, sh.indexOf('echo "Sockets"'));
  assert.match(part, /Taskdesk stops supporting Tailscale with the next release/);
  assert.ok(part.includes('grep -qE "unix:.*taskdesk|127\\.0\\.0\\.1:$PORT"'), 'it looks for serve forwarding to Taskdesk');
});

// The backup check alone, with a stand-in systemctl: the timer is on, and the service is failed or not.
function backupCheck({ failed, lastOk }) {
  const start = sh.indexOf('if systemctl is-enabled -q taskdesk-backup.timer');
  const end = sh.indexOf('warn "no backups set up (backup.sh)"', start);
  const part = sh.slice(start, sh.indexOf('fi\n', end) + 3);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'td-doctor-backup-'));
  try {
    const bin = path.join(tmp, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'systemctl'), `#!/usr/bin/env bash\ncase "$1" in is-enabled) exit 0 ;; is-failed) exit ${failed ? 0 : 1} ;; *) exit 1 ;; esac\n`, { mode: 0o755 });
    const last = path.join(tmp, 'last-ok');
    if (lastOk) fs.writeFileSync(last, `${lastOk}\n`);
    const helpers = 'ok() { echo "ok $1"; }; warn() { echo "warn $1"; }; bad() { echo "bad $1"; }\n';
    return execFileSync('bash', ['-c', helpers + part], {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, BACKUP_LAST_OK: last },
      encoding: 'utf8',
    }).trim();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

test('doctor-server.sh: a backup run that failed after its snapshot is a failure, not a fresh backup', () => {
  const today = execFileSync('date', ['-Is'], { encoding: 'utf8' }).trim();
  // taskdesk-backup writes last-ok, then fails the run without Headscale's dump: the unit is failed.
  assert.match(backupCheck({ failed: true, lastOk: today }), /^bad the last backup run failed \(last good one: .+\): journalctl/);
  assert.match(backupCheck({ failed: true, lastOk: '' }), /^bad the last backup run failed \(last good one: none\)/);
  assert.equal(backupCheck({ failed: false, lastOk: today }), `ok last backup ${today}`);
  assert.match(backupCheck({ failed: false, lastOk: '' }), /^warn backups on, none finished yet/);
  assert.match(backupCheck({ failed: false, lastOk: '2020-01-01T03:15:00+00:00' }), /^bad last backup .* is older than 2 days/);
});
