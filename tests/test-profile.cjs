const { unlink, rmdir, readdir, mkdtemp } = require('node:fs/promises');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createInterface } = require('node:readline');
const { join, dirname, basename, resolve } = require('node:path');
const { tmpdir } = require('node:os');

exports.editorProfile = async function editorProfile() {
  const dir = await mkdtemp(join(tmpdir(), 'phoneboard-builder-'));
  const exe = process.env.PHONEBOARD_EXE || join(__dirname, '../target/x86_64-pc-windows-gnullvm/release/phoneboard.exe');
  let agent;
  async function start() {
    agent = spawn(exe, ['--headless','--no-adb','--exit-on-eof'], {
      windowsHide:true, env:{...process.env, PHONEBOARD_TEST_PROFILE:dir, PHONEBOX_TEST_PROFILE:dir},
      stdio:['pipe','pipe','inherit'],
    });
    const output = createInterface({input:agent.stdout});
    try {
      return await Promise.race([
        once(output,'line').then(([line]) => new URL(line)),
        once(agent,'exit').then(() => { throw Error('Agent startup failed'); }),
      ]);
    } finally { output.close(); }
  }
  async function stop() {
    if (agent?.pid && agent.exitCode === null) {
      const closed = once(agent,'close');
      agent.stdin.end();
      await closed;
    }
  }
  return { dir, start, stop, async clean() { await stop(); await exports.cleanProfile(dir); } };
};

exports.cleanProfile = async function cleanProfile(dir) {
  if (dirname(resolve(dir)) !== resolve(tmpdir()) || !/^phoneboard-(builder|smoke)-[a-zA-Z0-9]{6}$/.test(basename(dir))) {
    throw new Error('Unexpected test profile path');
  }
  const folder = join(dir,'resources');
  for (const file of await readdir(folder).catch(() => [])) await unlink(join(folder,file));
  await rmdir(folder).catch(() => {});
  await unlink(join(dir,'profile.db')).catch(() => {});
  await rmdir(dir);
};
