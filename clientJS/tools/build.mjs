// Production build: esbuild bundle with code splitting + content-hashed names, then prints gzip/brotli sizes.
// Usage: node tools/build.mjs [--dev] [--watch]
import { build, context } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync, rmSync, readdirSync, statSync } from 'node:fs';
import { gzipSync, brotliCompressSync } from 'node:zlib';
import { execSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { i18nPlugin } from './i18n/esbuildPlugin.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = process.env.CLIENTJS_OUT ? resolve(process.env.CLIENTJS_OUT) : join(root, 'dist');
const dev = process.argv.includes('--dev');
const watch = process.argv.includes('--watch');

/** Shown in the debug panel (perf/debugPanel.js): git commit (+ 'dirty' when the tree has changes under clientJS) and the build time. */
function buildId() {
    let sha = process.env.BUILD_SHA || 'nogit'; // the release image build has no .git: tools/release passes the commit in BUILD_SHA
    let dirty = '';
    if (!process.env.BUILD_SHA) try {
        sha = execSync('git rev-parse --short HEAD', { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
        if (execSync('git status --porcelain -- .', { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()) dirty = '+dirty';
    } catch { /* not a git checkout */ }
    return sha + dirty + (dev ? ' dev ' : ' ') + new Date().toISOString().slice(0, 19) + 'Z';
}

const options = {
    entryPoints: { app: join(root, 'src/boot.js'), 'demo/render': join(root, 'demo/render.js'), 'demo/world': join(root, 'demo/world.js'), 'demo/gui': join(root, 'demo/gui.js'), 'demo/gui-hud': join(root, 'demo/gui-hud.js'),'demo/gui-windows': join(root, 'demo/gui-windows.js'), 'demo/gui-input': join(root, 'demo/gui-input.js') },
    outdir: out,
    bundle: true,
    splitting: true,
    format: 'esm',
    target: ['es2020', 'chrome87', 'safari14'],
    // esbuild lists destructuring as unsupported for safari14 (an edge-case bug); PixiJS uses it, so assume it works.
    supported: { destructuring: true },
    minify: !dev,
    sourcemap: dev,
    entryNames: dev ? '[dir]/[name]' : '[dir]/[name]-[hash]',
    chunkNames: 'chunk-[hash]',
    define: { 'process.env.NODE_ENV': dev ? '"development"' : '"production"', __BUILD_ID__: JSON.stringify(buildId()) },
    metafile: true,
    plugins: [i18nPlugin()], // locales/ui.csv -> the per-language tables (tools/i18n)
    legalComments: 'none',
    logLevel: 'info',
};

function writeIndex(result) {
    const entry = Object.keys(result.metafile.outputs).find((f) => /[\/]app(-[^\/]+)?\.js$/.test(f));
    const file = entry.split(/[\/]/).pop();
    let html = readFileSync(join(root, 'index.html'), 'utf8');
    // CSS imported from the entry (ui/theme.css) comes out next to it as app[-hash].css: link it so the page is styled before the JS runs.
    const cssOut = Object.keys(result.metafile.outputs).find((f) => /[\/]app(-[^\/]+)?\.css$/.test(f));
    const link = cssOut ? `<link rel="stylesheet" href="./${cssOut.split(/[\/]/).pop()}">\n` : '';
    html = html.replace('<!--ENTRY-->', `${link}<script type="module" src="./${file}"></script>`);
    writeFileSync(join(out, 'index.html'), html);
    // Demo pages (demo/*.html -> dist/demo/*.html, each with its own entry script).
    mkdirSync(join(out, 'demo'), { recursive: true });
    for (const f of readdirSync(join(root, 'demo')).filter((n) => n.endsWith('.html'))) {
        const name = f.replace(/\.html$/, '');
        // Exact name (+ the content hash): 'gui' must not pick up 'gui-windows-<hash>.js'.
        const jsRe = new RegExp(`/demo/${name}(-[A-Z0-9]{8})?\\.js$`);
        const js = Object.keys(result.metafile.outputs).find((o) => jsRe.test(o));
        if (!js) continue;
        // A demo that imports CSS gets its stylesheet next to the script (demo/<name>[-hash].css).
        const cssRe = new RegExp(`/demo/${name}(-[A-Z0-9]{8})?\\.css$`);
        const css = Object.keys(result.metafile.outputs).find((o) => cssRe.test(o));
        const link = css ? `<link rel="stylesheet" href="./${css.split(/[\/]/).pop()}">\n` : '';
        const page = readFileSync(join(root, 'demo', f), 'utf8').replace('<!--ENTRY-->', `${link}<script type="module" src="./${js.split('/').pop()}"></script>`);
        writeFileSync(join(out, 'demo', f), page);
    }
    return result;
}

function report(result) {
    const rows = [];
    for (const f of Object.keys(result.metafile.outputs)) {
        if (f.endsWith('.map')) continue;
        const buf = readFileSync(resolve(f));
        rows.push({ file: f.split(/[\/]/).slice(f.includes('demo') ? -2 : -1).join('/'), raw: buf.length, gz: gzipSync(buf).length, br: brotliCompressSync(buf).length });
    }
    rows.sort((a, b) => b.raw - a.raw);
    console.log('\nfile'.padEnd(34) + 'raw'.padStart(10) + 'gzip'.padStart(10) + 'brotli'.padStart(10));
    for (const r of rows) console.log(r.file.padEnd(33) + String(r.raw).padStart(10) + String(r.gz).padStart(10) + String(r.br).padStart(10));
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
if (watch) {
    const ctx = await context({ ...options, plugins: [...options.plugins, { name: 'index', setup(b) { b.onEnd((r) => { if (r.metafile) writeIndex(r); }); } }] });
    await ctx.watch();
    console.log('watching src/ ...');
} else {
    const result = writeIndex(await build(options));
    report(result);
}
