/**
 * E2E test: Permission grant flow (simulating options page)
 *
 * Tests:
 * 1. A custom gateway URL requests just that host (any port), not every site
 * 2. Localhost gateways (Ollama) request localhost too — MV3 CORS-gates them
 * 3. Cloud APIs request their host too (AR-25: without it the fetch depends
 *    on each vendor's CORS headers)
 * 4. Config is saved through the router
 *
 * Usage: node test-permission-grant-e2e.js
 */

import '../lib/node-chrome-stub.js';
import { route, ensureInitialized } from '../lib/router.js';

// The shipped helper (src/ui/options.js imports the same function), so this
// test can't drift from what the extension actually does.
import { requestHostPermission as requestOriginPermission } from '../../src/shared/permissions.js';

async function testPermissionGrantE2E() {
  await ensureInitialized();

  console.log('=== Permission Grant E2E Test ===\n');

  // Test 1: Custom gateway (non-localhost) — should request permission
  console.log('[1/4] Testing custom gateway (non-localhost)...');
  const baseUrl = 'http://192.168.50.131:11434/v1';
  let permissionGrantCalled = false;
  let grantedOrigins = [];

  const origRequest = globalThis.chrome.permissions.request;
  globalThis.chrome.permissions.request = function(perms, callback) {
    permissionGrantCalled = true;
    grantedOrigins = perms.origins || [];
    console.log(`  ✓ chrome.permissions.request called`);
    console.log(`    Pattern: ${JSON.stringify(perms.origins)}`);
    setTimeout(() => callback(true), 5);
  };

  const origContains = globalThis.chrome.permissions.contains;
  globalThis.chrome.permissions.contains = function(perms, callback) {
    setTimeout(() => callback(false), 2);
  };

  await new Promise((resolve) => {
    requestOriginPermission(baseUrl, resolve);
  });

  if (!permissionGrantCalled) {
    console.error('✗ Permission request was not called');
    return false;
  }

  if (grantedOrigins.length !== 1 || grantedOrigins[0] !== 'http://192.168.50.131/*') {
    console.error(`✗ Expected only http://192.168.50.131/* but got: ${JSON.stringify(grantedOrigins)}`);
    return false;
  }
  console.log('  ✓ Requested only the gateway host: http://192.168.50.131/*\n');

  // Test 2: Localhost — requested too (a service-worker fetch to Ollama is CORS-gated without it)
  console.log('[2/4] Testing localhost (should request http://localhost/*)...');
  permissionGrantCalled = false;
  globalThis.chrome.permissions.request = function(perms, callback) {
    permissionGrantCalled = true;
    grantedOrigins = perms.origins || [];
    callback(true);
  };

  await new Promise((resolve) => {
    requestOriginPermission('http://localhost:11434/v1', resolve);
  });

  if (!permissionGrantCalled || grantedOrigins[0] !== 'http://localhost/*') {
    console.error(`✗ Localhost should request http://localhost/* (got ${JSON.stringify(grantedOrigins)})`);
    return false;
  }
  console.log('  ✓ Localhost requested http://localhost/*\n');

  // Test 3: OpenAI — requests just its own host (AR-25)
  console.log('[3/4] Testing OpenAI API (requests its host)...');
  permissionGrantCalled = false;
  grantedOrigins = [];
  globalThis.chrome.permissions.contains = (perms, callback) => callback(false);
  globalThis.chrome.permissions.request = function(perms, callback) {
    permissionGrantCalled = true;
    grantedOrigins = perms.origins;
    callback(true);
  };

  await new Promise((resolve) => {
    requestOriginPermission('https://api.openai.com/v1', resolve);
  });

  if (!permissionGrantCalled || grantedOrigins.join() !== 'https://api.openai.com/*') {
    console.error(`✗ OpenAI should request https://api.openai.com/* (got ${JSON.stringify(grantedOrigins)})`);
    return false;
  }
  console.log('  ✓ OpenAI requested https://api.openai.com/*\n');

  // Test 4: Config save
  console.log('[4/4] Testing config save through router...');
  const config = {
    provider: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    apiKey: 'sk-test',
    model: 'gpt-4o',
    authStyle: 'bearer'
  };

  const saveResult = await route({
    action: 'aiConfigure',
    config
  });

  if (saveResult.error) {
    console.error(`✗ Config save failed: ${saveResult.error}`);
    return false;
  }
  console.log('  ✓ Config saved successfully\n');

  console.log('✅ E2E Test PASSED');
  console.log('   • Custom gateway gets just its own host');
  console.log('   • Localhost gateways get localhost');
  console.log('   • Cloud APIs get just their own host');
  console.log('   • Config persists via router');
  return true;
}

testPermissionGrantE2E()
  .then((ok) => process.exit(ok ? 0 : 1))
  .catch((err) => {
    console.error('✗ Test error:', err.message);
    process.exit(1);
  });
