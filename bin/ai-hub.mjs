#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DEFAULT_CONFIG, resolveDataDir } from '../src/config.mjs';
import { canonicalizeDataDir, ensureCoreConnected } from '../src/ipc.mjs';

const hosts = new Set(['antigravity', 'claude-code', 'cursor', 'windsurf', 'generic']);
const shellQuote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";

async function main() {
  const [command, ...args] = process.argv.slice(2);
  const dataDir = path.resolve(resolveDataDir(args));
  if (command === 'mcp') {
    await import('../src/mcp-server.mjs');
    return;
  }

  if (command === 'init') {
    const host = args.find((arg) => arg.startsWith('--host='))?.slice('--host='.length) ?? 'generic';
    if (!hosts.has(host)) throw new Error(`Unknown host: ${host}. Expected ${[...hosts].join(', ')}.`);
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const configPath = path.join(dataDir, 'config.json');
    try {
      fs.writeFileSync(configPath, JSON.stringify(DEFAULT_CONFIG, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
    const dataDirArg = `--data_dir=${canonicalizeDataDir(dataDir)}`;
    const entry = { command: 'ai-hub', args: ['mcp', dataDirArg] };
    if (host === 'claude-code') entry.type = 'stdio';
    console.log(JSON.stringify({ mcpServers: { 'ai-hub': entry } }, null, 2));
    console.log(`\nStart the dashboard with ai-hub serve ${shellQuote(dataDirArg)}`);
    return;
  }

  if (command === 'serve') {
    const portArg = args.find((arg) => arg.startsWith('--port='));
    const httpPort = portArg === undefined ? undefined : Number(portArg.slice('--port='.length));
    if (httpPort !== undefined && (!Number.isInteger(httpPort) || httpPort < 1024 || httpPort > 65535)) {
      throw new Error('--port must be an integer from 1024 to 65535');
    }
    const client = await ensureCoreConnected({ dataDir, httpPort, requireHttp: true });
    const { httpUrl, canonicalDataDir, pid } = client.hello;
    let bootstrap;
    try {
      bootstrap = await client.request('core.createBootstrapToken');
    } finally {
      client.close();
    }
    console.log(`AI Hub core is running (PID ${pid}) at ${httpUrl}`);
    console.log(`Auth file ${path.join(canonicalDataDir, 'hub-auth.json')}`);
    if (args.includes('--no-open')) {
      console.log(bootstrap.url);
    } else {
      const browser = spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [bootstrap.url], { stdio: 'ignore' });
      browser.on('error', (err) => console.error(`Open ${bootstrap.url} in your browser (${err.message})`));
      browser.unref();
    }
    return;
  }

  console.error('Usage: ai-hub serve|mcp|init [--data_dir=...]');
  process.exitCode = command === '--help' || command === '-h' ? 0 : 2;
}

main().catch((err) => {
  console.error(`[ai-hub] ${err.message}`);
  process.exitCode = 1;
});
