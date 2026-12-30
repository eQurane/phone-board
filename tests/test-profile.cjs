const { unlink, rmdir, readdir } = require('node:fs/promises');
const { join, dirname, basename, resolve } = require('node:path');
const { tmpdir } = require('node:os');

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
