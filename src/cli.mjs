#!/usr/bin/env node
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startEditor } from './server.mjs';

const argument = process.argv[2];
if (argument === '--help' || argument === '-h') {
  console.log('Usage: game-text-editor [game-text-editor.config.mjs]\nSet EDITOR_PORT to override the configured port.');
} else {
  const path = resolve(argument ?? 'game-text-editor.config.mjs');
  const { default: config } = await import(pathToFileURL(path).href);
  await startEditor(config, Number(process.env.EDITOR_PORT ?? config.port ?? 5198));
}
