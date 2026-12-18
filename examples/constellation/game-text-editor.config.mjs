import { fileURLToPath } from 'node:url';

export default {
  root: fileURLToPath(new URL('.', import.meta.url)),
  file: 'ko.json',
  reference: 'en.json',
  port: 5200,
};
