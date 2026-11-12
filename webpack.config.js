const path = require('path');
const crypto = require('crypto');

/**
 * Writes dist/build-info.json: a hash of every bundle's content (SU-04). The
 * extension reports it to the sidecar on connect, so `fusenlink health` and
 * `fusenlink upgrade` can tell which build Chrome is actually running.
 * Content-derived — no clock, no git SHA — so `check:dist` stays
 * deterministic.
 */
class BuildInfoPlugin {
  apply(compiler) {
    const { Compilation, sources } = compiler.webpack;
    compiler.hooks.thisCompilation.tap('BuildInfoPlugin', (compilation) => {
      compilation.hooks.processAssets.tap(
        { name: 'BuildInfoPlugin', stage: Compilation.PROCESS_ASSETS_STAGE_REPORT },
        (assets) => {
          const hash = crypto.createHash('sha256');
          for (const name of Object.keys(assets).filter(n => n.endsWith('.js')).sort()) {
            hash.update(name).update(assets[name].source());
          }
          const info = { hash: hash.digest('hex').slice(0, 12) };
          compilation.emitAsset('build-info.json', new sources.RawSource(JSON.stringify(info) + '\n'));
        }
      );
    });
  }
}

module.exports = {
  mode: 'production',
  // Bug 24: explicitly disable source maps for shipping bundles. Production mode
  // already omits them by default, but this makes the intent unambiguous and
  // prevents any future mode change from accidentally enabling source map URLs
  // that cause DevTools 404 noise in the extension context.
  devtool: false,
  entry: {
    background: './src/background/index.js',
    content: './src/content/index.js',
    options: './src/ui/options.js',
    popup: './src/ui/popup.js',
    queue: './src/ui/queue.js'
  },
  output: {
    filename: '[name].bundle.js',
    path: path.resolve(__dirname, 'dist'),
    clean: true,
    // Bug 26: publicPath '' disables webpack's auto-publicPath detection (which
    // reads document.currentScript.src at runtime). With '' the chunk URL becomes
    // a bare filename. Dynamic imports (only engine.runInteractive's
    // page-observer chunk) require chunks to be pre-injected by the host — the
    // CDP shell does this. In the extension the chunk can't load: the bare URL
    // resolves against the LinkedIn page and there are no
    // web_accessible_resources (removed in FL-56). See
    // tasks/specs/DRAFT-interactive-mode.md (IM-01).
    // Do NOT change this value without coordinating with the CDP shell agent.
    publicPath: ''
  },
  plugins: [new BuildInfoPlugin()]
};