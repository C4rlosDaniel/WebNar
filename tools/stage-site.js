'use strict';

/**
 * Monta a pasta dist/ apenas com os arquivos públicos da landing page.
 * Assim uma hospedagem estática (Netlify, por exemplo) nunca publica
 * mini-app/, supabase/, README.md, Acessos.txt, .env ou outros arquivos locais.
 */

const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const dist = path.join(root, 'dist');
const SITE_FILES = ['index.html', 'style.css', 'event-date.js', 'script.js'];
const SITE_DIRS = ['assets'];

function main() {
  fs.rmSync(dist, { recursive: true, force: true });
  fs.mkdirSync(dist, { recursive: true });

  for (const file of SITE_FILES) {
    const source = path.join(root, file);
    if (!fs.existsSync(source)) {
      throw new Error(`Arquivo do site não encontrado: ${file}`);
    }
    fs.copyFileSync(source, path.join(dist, file));
  }

  for (const dir of SITE_DIRS) {
    const source = path.join(root, dir);
    if (!fs.existsSync(source)) {
      throw new Error(`Pasta do site não encontrada: ${dir}`);
    }
    fs.cpSync(source, path.join(dist, dir), { recursive: true });
  }

  console.log('Site estático pronto em dist/: ' + SITE_FILES.join(', ') + ', ' + SITE_DIRS.join(', ') + '/.');
}

try {
  main();
} catch (error) {
  console.error('Falha ao preparar o site para publicação:', error.message || error);
  process.exit(1);
}
