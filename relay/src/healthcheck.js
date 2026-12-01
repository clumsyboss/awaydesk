'use strict';
const https = require('node:https');
const { loadConfig } = require('./config');

const config = loadConfig();
const host = ['::', '0.0.0.0'].includes(config.listen.host) ? '127.0.0.1' : config.listen.host;
const req = https.get({
  host, port: config.listen.port, servername: config.relayHost, path: '/v1/health',
  headers: { host: config.relayHost }, rejectUnauthorized: false, timeout: 4000, agent: false,
}, (res) => { res.resume(); process.exit(res.statusCode === 200 ? 0 : 1); });
req.on('timeout', () => req.destroy());
req.on('error', () => process.exit(1));
