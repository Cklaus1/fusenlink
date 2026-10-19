/**
 * Options Page Script — settings UI.
 * Uses shared constants for defaults (fixes bug #9: single source of truth).
 */

import { DEFAULT_SETTINGS } from '../shared/constants.js';
import { hostPermissionPattern } from '../shared/urls.js';

// DOM Elements
const form = document.getElementById('settingsForm');
const maxInvitesInput = document.getElementById('maxInvites');
const delayMsInput = document.getElementById('delayMs');
const toast = document.getElementById('toast');

// Load current settings
document.addEventListener('DOMContentLoaded', () => {
  chrome.runtime.sendMessage({ action: 'getSettings' }, (settings) => {
    if (chrome.runtime.lastError) {
      maxInvitesInput.value = DEFAULT_SETTINGS.maxInvites;
      delayMsInput.value = DEFAULT_SETTINGS.delayMs;
      return;
    }
    maxInvitesInput.value = (settings && settings.maxInvites) || DEFAULT_SETTINGS.maxInvites;
    delayMsInput.value = (settings && settings.delayMs) || DEFAULT_SETTINGS.delayMs;
  });
});

// Save settings
form.addEventListener('submit', (e) => {
  e.preventDefault();

  const maxInvites = parseInt(maxInvitesInput.value, 10);
  const delayMs = parseInt(delayMsInput.value, 10);

  if (isNaN(maxInvites) || maxInvites < 1) {
    maxInvitesInput.value = DEFAULT_SETTINGS.maxInvites;
    return;
  }

  if (isNaN(delayMs) || delayMs < 500) {
    delayMsInput.value = DEFAULT_SETTINGS.delayMs;
    return;
  }

  chrome.runtime.sendMessage({
    action: 'setSettings',
    settings: { maxInvites, delayMs }
  }, () => {
    if (chrome.runtime.lastError) return;
    showToast();
  });
});

function showToast(text = 'Settings saved!', isError = false) {
  toast.textContent = text;
  toast.style.background = isError ? '#d93025' : '';
  toast.classList.add('show');
  setTimeout(() => toast.classList.remove('show'), isError ? 6000 : 3000);
}

// --- Daily Limits ---
const limitsForm = document.getElementById('limitsForm');
const limitAccept = document.getElementById('limitAccept');
const limitConnect = document.getElementById('limitConnect');
const limitExtract = document.getElementById('limitExtract');

if (limitsForm) {
  // Load current limits via message router for consistency
  document.addEventListener('DOMContentLoaded', () => {
    chrome.runtime.sendMessage({ action: 'getDailyLimits' }, (limits) => {
      if (chrome.runtime.lastError || !limits) return;
      if (limits['accept-invites'] && limitAccept) limitAccept.value = limits['accept-invites'];
      if (limits['bulk-connect'] && limitConnect) limitConnect.value = limits['bulk-connect'];
      if (limits['extract-contacts'] && limitExtract) limitExtract.value = limits['extract-contacts'];
    });
  });

  limitsForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const limits = {
      'accept-invites': parseInt(limitAccept.value) || 5,
      'deny-invites': parseInt(limitAccept.value) || 5,
      'bulk-connect': parseInt(limitConnect.value) || 3,
      'extract-contacts': parseInt(limitExtract.value) || 10,
      'inbox-analysis': parseInt(limitExtract.value) || 10,
      'ai-profile-review': parseInt(limitExtract.value) || 10
    };
    chrome.runtime.sendMessage({ action: 'setDailyLimits', limits }, (response) => {
      if (chrome.runtime.lastError) {
        console.warn('Failed to set daily limits:', chrome.runtime.lastError.message);
        return;
      }
      if (response?.success) showToast();
    });
  });
}

// --- AI Config (guarded — elements may not exist if options.html is outdated) ---
const aiForm = document.getElementById('aiForm');
const aiProvider = document.getElementById('aiProvider');
const aiBaseUrl = document.getElementById('aiBaseUrl');
const aiApiKey = document.getElementById('aiApiKey');
const aiAuthStyle = document.getElementById('aiAuthStyle');
const aiModel = document.getElementById('aiModel');

// Provider → default base URL mapping. `authStyle` is only meaningful for the
// Anthropic-native path ('anthropic' / 'anthropic-proxy'); the OpenAI-compatible
// providers ignore it (they always send `Authorization: Bearer <key>`).
const providerDefaults = {
  ollama: { baseUrl: 'http://localhost:11434/v1', model: 'llama3.1:8b' },
  vllm: { baseUrl: 'http://localhost:8000/v1', model: 'google/gemma-3-27b-it' },
  sglang: { baseUrl: 'http://localhost:30000/v1', model: 'default' },
  openrouter: { baseUrl: 'https://openrouter.ai/api/v1', model: 'anthropic/claude-sonnet-4' },
  'nvidia-nim': { baseUrl: 'https://integrate.api.nvidia.com/v1', model: 'meta/llama-3.1-8b-instruct' },
  openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o' },
  anthropic: { baseUrl: 'https://api.anthropic.com/v1', model: 'claude-sonnet-4-20250514', authStyle: 'x-api-key' },
  // TrainLoop-style Anthropic bridge: Bearer auth, and the Sonnet endpoint is
  // keyless — leave the API Key empty (the auth header is then omitted entirely).
  'anthropic-proxy': { baseUrl: 'https://your-bridge.example/v1', model: 'claude-sonnet-4-20250514', authStyle: 'bearer' }
};

// Auto-fill defaults when provider changes (guarded for missing elements)
if (aiProvider && aiBaseUrl && aiModel) {
  aiProvider.addEventListener('change', () => {
    const defaults = providerDefaults[aiProvider.value];
    if (defaults) {
      aiBaseUrl.value = defaults.baseUrl;
      aiModel.value = defaults.model;
      if (aiAuthStyle && defaults.authStyle) aiAuthStyle.value = defaults.authStyle;
    }
    // A keyless bridge is the norm for the proxy preset — hint it in the field.
    if (aiApiKey) {
      aiApiKey.placeholder = aiProvider.value === 'anthropic-proxy'
        ? 'Optional — leave empty for a keyless bridge'
        : 'Leave empty for local providers';
    }
  });
}

// Load AI config
document.addEventListener('DOMContentLoaded', () => {
  chrome.runtime.sendMessage({ action: 'aiStatus' }, (status) => {
    if (chrome.runtime.lastError || !status) return;
    if (status.provider && aiProvider) aiProvider.value = status.provider;
  });

  chrome.storage.local.get('ai', (result) => {
    const config = result.ai || {};
    if (config.provider && aiProvider) aiProvider.value = config.provider;
    if (config.baseUrl && aiBaseUrl) aiBaseUrl.value = config.baseUrl;
    if (config.apiKey && aiApiKey) aiApiKey.value = config.apiKey;
    if (config.authStyle && aiAuthStyle) aiAuthStyle.value = config.authStyle;
    if (config.model && aiModel) aiModel.value = config.model;
    // Reflect the keyless-bridge hint for a saved proxy config too.
    if (aiApiKey && config.provider === 'anthropic-proxy') {
      aiApiKey.placeholder = 'Optional — leave empty for a keyless bridge';
    }
  });
});

// Save AI config
if (aiForm) {
  aiForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const config = {
      provider: aiProvider.value,
      baseUrl: aiBaseUrl.value,
      apiKey: aiApiKey.value,
      authStyle: aiAuthStyle ? aiAuthStyle.value : 'x-api-key',
      model: aiModel.value
    };
    const save = () => {
      chrome.runtime.sendMessage({ action: 'aiConfigure', config }, (result) => {
        if (chrome.runtime.lastError) {
          showToast(`Not saved: ${chrome.runtime.lastError.message}`, true);
        } else if (result && result.success === false) {
          showToast(`Not saved: ${result.error}`, true);
        } else {
          showToast();
        }
      });
    };
    // MV3: the extension can only fetch origins it holds host permission for.
    // The manifest ships with linkedin.com only; a self-hosted gateway (Ollama,
    // vLLM, a tailnet proxy, etc.) lives on some other origin the user enters
    // here. Request that exact origin at save time so the AI call isn't blocked
    // with an opaque "Failed to fetch". Built-in cloud providers (api.openai.com,
    // api.anthropic.com, openrouter.ai) and localhost don't need this.
    requestOriginPermission(config.baseUrl, save);
  });
}

/**
 * Request optional host permission for a custom baseUrl's origin, then continue.
 * No-ops (just calls `next`) when the origin can't be parsed or is already
 * granted. Failures are non-fatal — the save proceeds and the AI call will
 * surface a clear error if the grant was declined.
 */
function requestOriginPermission(baseUrl, next) {
  // Just the gateway's host (any port) — not every site on that scheme.
  const originPattern = hostPermissionPattern(baseUrl);
  if (!originPattern) {
    next();
    return;
  }
  const host = new URL(baseUrl).hostname.toLowerCase();
  // Well-known cloud SaaS endpoints don't need an optional grant — they aren't
  // user-specific origins worth prompting for. Everything else (localhost
  // gateways like Ollama, self-hosted/tailnet proxies) DOES need the grant:
  // in MV3 a service-worker fetch to an origin the extension lacks host
  // permission for is CORS-gated, and local servers (Ollama) send no CORS
  // headers, so the request fails with "No 'Access-Control-Allow-Origin'".
  // Requesting the exact origin here lets Chrome bypass CORS for it.
  const skipGrant =
    /(^|\.)openai\.com$/.test(host) ||
    /(^|\.)anthropic\.com$/.test(host) ||
    /(^|\.)openrouter\.ai$/.test(host) ||
    /(^|\.)nvidia\.com$/.test(host);
  if (skipGrant || !chrome.permissions || !chrome.permissions.request) {
    next();
    return;
  }
  chrome.permissions.contains({ origins: [originPattern] }, (has) => {
    if (chrome.runtime.lastError || has) {
      next();
      return;
    }
    chrome.permissions.request({ origins: [originPattern] }, () => {
      // Ignore lastError / denial — save anyway so config persists.
      next();
    });
  });
}

// --- Cohort Config ---
const cohortForm = document.getElementById('cohortForm');
const cohortName = document.getElementById('cohortName');
const cohortMembers = document.getElementById('cohortMembers');

const cohortSyncUrl = document.getElementById('cohortSyncUrl');
const cohortMySlug = document.getElementById('cohortMySlug');

if (cohortForm) {
  document.addEventListener('DOMContentLoaded', () => {
    chrome.storage.local.get('cohort', (result) => {
      const cohort = result.cohort || {};
      if (cohort.name && cohortName) cohortName.value = cohort.name;
      if (cohort.syncUrl && cohortSyncUrl) cohortSyncUrl.value = cohort.syncUrl;
      if (cohort.mySlug && cohortMySlug) cohortMySlug.value = cohort.mySlug;
      if (cohort.members && cohortMembers) {
        const urls = Array.isArray(cohort.members)
          ? cohort.members.map(m => typeof m === 'string' ? m : m?.linkedin).filter(Boolean)
          : [];
        cohortMembers.value = urls.join('\n');
      }
    });
  });

  cohortForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const memberUrls = (cohortMembers.value || '')
      .split('\n')
      .map(s => s.trim())
      .filter(s => s.includes('linkedin.com/in/'));

    chrome.storage.local.get('cohort', (result) => {
      const existing = result.cohort || {};
      const updated = {
        ...existing,
        name: cohortName.value.trim(),
        syncUrl: cohortSyncUrl?.value?.trim() || '',
        mySlug: cohortMySlug?.value?.trim() || '',
        members: existing.members && existing.members[0]?.name
          ? existing.members // Preserve rich member data from sync
          : memberUrls.map(url => ({ linkedin: url })),
        updatedAt: new Date().toISOString()
      };
      chrome.storage.local.set({ cohort: updated }, () => showToast());
    });
  });
}

// Bug 6: surface storage usage in a "Storage" section.
// Reads the sentinel `meta.quota` key written by storage.js.
document.addEventListener('DOMContentLoaded', () => {
  chrome.storage.local.get('meta.quota', (result) => {
    if (chrome.runtime.lastError) return;
    const q = result['meta.quota'];
    const el = document.getElementById('storageStats');
    if (!el) return;
    if (!q) {
      el.textContent = 'Storage usage: not yet measured.';
      return;
    }
    const usedMB = (q.bytes / 1024 / 1024).toFixed(2);
    const limitMB = (q.limit / 1024 / 1024).toFixed(0);
    const pct = Math.round(q.ratio * 100);
    const when = q.lastChecked ? new Date(q.lastChecked).toLocaleString() : 'unknown';
    el.textContent =
      `Storage usage: ${usedMB} MB / ${limitMB} MB (${pct}%) — last checked ${when}`;
  });
});

// Bug 7: surface the migration log in a "Recent Updates" section.
// Reads the `meta.migrations` array written by playbook-store.js.
document.addEventListener('DOMContentLoaded', () => {
  chrome.storage.local.get('meta.migrations', (result) => {
    if (chrome.runtime.lastError) return;
    const log = Array.isArray(result['meta.migrations']) ? result['meta.migrations'] : [];
    const el = document.getElementById('migrationLog');
    if (!el) return;
    if (log.length === 0) {
      el.textContent = 'No migrations recorded.';
      return;
    }
    el.innerHTML = '';
    log.slice(-10).reverse().forEach((entry) => {
      const div = document.createElement('div');
      div.className = 'migration-entry';
      const when = entry.migratedAt ? new Date(entry.migratedAt).toLocaleString() : 'unknown';
      const playbooks = (entry.changes && entry.changes.playbooks) || [];
      const selectors = (entry.changes && entry.changes.selectors) || [];
      const parts = [];
      if (playbooks.length) parts.push(`playbooks: ${playbooks.join(', ')}`);
      if (selectors.length) parts.push(`selectors: ${selectors.join(', ')}`);
      const summary = parts.join(' | ') || 'no playbook changes';
      div.textContent = `${when} — ${summary}`;
      el.appendChild(div);
    });
  });
});

// --- LinkedIn Session ---
const sessionStatusEl = document.getElementById('sessionStatus');
const sessionAutoSaveEl = document.getElementById('sessionAutoSave');
const sessionSaveBtn = document.getElementById('sessionSave');
const sessionClearBtn = document.getElementById('sessionClear');

function renderSession(session) {
  if (!sessionStatusEl) return;
  if (!session || session.status === 'none' || !session.cookie) {
    sessionStatusEl.textContent = 'No session saved. Log into LinkedIn (with auto-save on) or click "Save Now".';
    return;
  }
  const when = session.capturedAt ? new Date(session.capturedAt).toLocaleString() : 'unknown';
  const label = session.status === 'expired'
    ? '⚠️ EXPIRED — a headless run failed to authenticate. Log into LinkedIn again to refresh.'
    : '✓ Active';
  sessionStatusEl.textContent = `${label}  (captured ${when})`;
}

function loadSession() {
  chrome.runtime.sendMessage({ action: 'getSession' }, (session) => {
    if (chrome.runtime.lastError) return;
    renderSession(session);
  });
}

if (sessionStatusEl) {
  document.addEventListener('DOMContentLoaded', () => {
    loadSession();
    chrome.runtime.sendMessage({ action: 'getSettings' }, (settings) => {
      if (chrome.runtime.lastError) return;
      sessionAutoSaveEl.checked = settings?.sessionAutoSave !== false;
    });
  });

  sessionAutoSaveEl.addEventListener('change', () => {
    chrome.runtime.sendMessage({
      action: 'setSettings',
      settings: { sessionAutoSave: sessionAutoSaveEl.checked }
    }, () => {
      if (!chrome.runtime.lastError) showToast();
    });
  });

  sessionSaveBtn.addEventListener('click', () => {
    chrome.runtime.sendMessage({ action: 'captureSession' }, (result) => {
      if (chrome.runtime.lastError) return;
      if (result && result.loggedIn) {
        showToast();
      } else {
        sessionStatusEl.textContent = 'Not logged into LinkedIn — open a LinkedIn tab and log in first.';
      }
      loadSession();
    });
  });

  sessionClearBtn.addEventListener('click', () => {
    chrome.runtime.sendMessage({ action: 'clearSession' }, () => {
      if (!chrome.runtime.lastError) showToast();
      loadSession();
    });
  });
}

// Test Connection button
const testBtn = document.getElementById('testConnection');
const testResult = document.getElementById('testResult');

if (testBtn) {
  testBtn.addEventListener('click', () => {
    testResult.style.display = 'block';
    testResult.style.color = '#666';
    testResult.textContent = 'Testing connection...';

    // Test the form's values without saving them (Save does that). Request
    // the gateway's host permission first, as Save does — this click is a
    // user gesture, and without the grant the probe can't reach the host.
    const candidate = {
      provider: aiProvider?.value,
      baseUrl: aiBaseUrl?.value,
      apiKey: aiApiKey?.value,
      authStyle: aiAuthStyle?.value || 'x-api-key',
      model: aiModel?.value
    };
    requestOriginPermission(candidate.baseUrl, () => {
      chrome.runtime.sendMessage({ action: 'aiStatus', config: candidate }, (status) => {
        if (chrome.runtime.lastError) {
          testResult.style.color = '#d93025';
          testResult.textContent = 'Error: ' + chrome.runtime.lastError.message;
          return;
        }
        if (status?.reachable) {
          testResult.style.color = '#137333';
          testResult.textContent = `Connected! Provider: ${status.provider}, Model: ${status.model}`;
        } else {
          testResult.style.color = '#d93025';
          testResult.textContent = `Connection failed: ${status?.error || 'unreachable'}. Check the base URL and API key.`;
        }
      });
    });
  });
}
