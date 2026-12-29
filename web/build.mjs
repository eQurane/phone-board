import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

for (const [entry, title] of [['editor', 'Phone Board — Редактор'], ['panel', 'Phone Board']]) {
  const output = new URL(`./dist/${entry}/`, import.meta.url);
  await mkdir(output, { recursive: true });
  await build({
    entryPoints: [fileURLToPath(new URL(`./src/${entry}.tsx`, import.meta.url))],
    outfile: fileURLToPath(new URL('app.js', output)),
    bundle: true,
    minify: true,
    target: 'es2022',
    define: { 'process.env.NODE_ENV': '"production"' },
    legalComments: 'linked',
  });
  await writeFile(new URL('index.html', output), `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="color-scheme" content="dark">
  <title>${title}</title>
  <link rel="stylesheet" href="./app.css">
  <script src="./app.js" defer></script>
</head>
<body>
  <div id="root"></div>
</body>
</html>
`);
}
