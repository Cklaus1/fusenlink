/**
 * E2E test: Permission grant flow (simulating options page)
 *
 * Tests:
 * 1. requestOriginPermission() extracts correct wildcard pattern from custom gateway URL
 * 2. chrome.permissions.request() is called with that pattern
 * 3. Config is saved through the router
 * 4. Localhost is correctly skipped (no permission needed)
 *
 * Usage: node test-permission-grant-e2e.js
 */

import '../lib/node-chrome-stub.js';
import { route, ensureInitialized } from '../lib/router.js';

// Copy of requestOriginPermission from src/ui/options.js
function requestOriginPermission(baseUrl, next) {
  let host;
  let originPattern;
  try {
    const u = new URL(baseUrl);
    host = u.hostname.toLowerCase();
    const scheme = u.protocol.slice(0, -1);
    originPattern = `${scheme}://*/*`;
  } catch {
    next();
    return;
  }
  const skipGrant =
    host === 'localhost' ||
    host === '127.0.0.1' ||
    /(^|\.)openai\.com$/.test(host) ||
    /(^|\.)anthropic\.com$/.test(host) ||
    /(^|\.)openrouter\.ai$/.test(host) ||
    /(^|\.)nvidia\.com$/.test(host);
  if (skipGrant || !globalThis.chrome.permissions || !globalThis.chrome.permissions.request) {
    next();
    return;
  }
  globalThis.chrome.permissions.contains({ origins: [originPattern] }, (has) => {
    if (globalThis.chrome.runtime.lastError || has) {
      next();
      return;
    }
    globalThis.chrome.permissions.request({ origins: [originPattern] }, () => {
      next();
    });
  });
}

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

  if (!grantedOrigins.includes('http://*/*')) {
    console.error(`✗ Expected http://*/* but got: ${JSON.stringify(grantedOrigins)}`);
    return false;
  }
  console.log('  ✓ Correct wildcard pattern: http://*/*\n');

  // Test 2: Localhost — should NOT request permission
  console.log('[2/4] Testing localhost (should skip permission)...');
  permissionGrantCalled = false;
  globalThis.chrome.permissions.request = function(perms, callback) {
    permissionGrantCalled = true;
    callback(true);
  };

  await new Promise((resolve) => {
    requestOriginPermission('http://localhost:11434/v1', resolve);
  });

  if (permissionGrantCalled) {
    console.error('✗ Localhost should skip permission request');
    return false;
  }
  console.log('  ✓ Localhost correctly skipped\n');

  // Test 3: OpenAI — should NOT request permission
  console.log('[3/4] Testing OpenAI API (should skip permission)...');
  permissionGrantCalled = false;
  globalThis.chrome.permissions.request = function(perms, callback) {
    permissionGrantCalled = true;
    callback(true);
  };

  await new Promise((resolve) => {
    requestOriginPermission('https://api.openai.com/v1', resolve);
  });

  if (permissionGrantCalled) {
    console.error('✗ OpenAI should skip permission request');
    return false;
  }
  console.log('  ✓ OpenAI correctly skipped\n');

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
  console.log('   • Custom gateway gets http://*/* wildcard permission');
  console.log('   • Localhost skips permission request');
  console.log('   • Cloud APIs skip permission request');
  console.log('   • Config persists via router');
  return true;
}

testPermissionGrantE2E()
  .then((ok) => process.exit(ok ? 0 : 1))
  .catch((err) => {
    console.error('✗ Test error:', err.message);
    process.exit(1);
  });
