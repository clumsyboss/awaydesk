'use strict';
const { makeConfig } = require('../../src/config');
const { runMain } = require('../../src/main');

runMain(makeConfig(JSON.parse(process.env.HUBPIPE_TEST_CONFIG)));
process.stdin.setEncoding('utf8');
process.stdin.on('data', (line) => {
  const what = line.trim();
  setImmediate(() => {
    if (what === 'conn') {
      const err = new Error('read ECONNRESET');
      err.code = 'ECONNRESET';
      err.syscall = 'read';
      throw err;
    }
    if (what === 'bug') throw new TypeError('a bug');
  });
});
