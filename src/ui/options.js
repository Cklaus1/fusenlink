/**
 * Options Page Script — settings UI.
 * Uses shared constants for defaults (fixes bug #9: single source of truth).
 */

import { DEFAULT_SETTINGS, DEFAULT_AI_CONFIG, STORAGE_KEYS } from '../shared/constants.js';
import { requestHostPermission as requestOriginPermission } from '../shared/permissions.js';
import { installPageErrorReporting, reportError } from '../shared/error-reporter.js';
import { MIGRATIONS_KEY, readMigrationLog, describeMigration } from '../shared/migration-log.js';

installPageErrorReporting('options', window);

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

  // Say why nothing was saved instead of silently resetting the field (AR-37).
  if (isNaN(maxInvites) || maxInvites < 1) {
    maxInvitesInput.value = DEFAULT_SETTINGS.maxInvites;
    showToast('Max invites must be at least 1 — settings not saved.', true);
    return;
  }

  if (isNaN(delayMs) || delayMs < 500) {
    delayMsInput.value = DEFAULT_SETTINGS.delayMs;
    showToast('Delay must be at least 500 ms — settings not saved.', true);
    return;
  }

  chrome.runtime.sendMessage({
    action: 'setSettings',
    settings: { maxInvites, delayMs }
  }, (result) => {
    if (chrome.runtime.lastError) { reportError(chrome.runtime.lastError.message, { action: 'setSettings' }); return; }
    if (result?.error) showToast(result.error, true);
    else showToast();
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
    // Each field sets its labelled group. An empty field leaves that group's
    // limits as they are: saving merges (AR-07), and the old hard-coded
    // fallbacks (|| 5, || 10) overwrote them with numbers the user never
    // entered (AR-37).
    const groups = [
      [limitAccept, ['accept-invites', 'deny-invites']],
      [limitConnect, ['bulk-connect']],
      [limitExtract, ['extract-contacts', 'inbox-analysis', 'ai-profile-review']]
    ];
    const limits = {};
    for (const [input, ids] of groups) {
      const n = parseInt(input?.value, 10);
      if (Number.isInteger(n) && n >= 0) for (const id of ids) limits[id] = n;
    }
    chrome.runtime.sendMessage({ action: 'setDailyLimits', limits }, (response) => {
      if (chrome.runtime.lastError || !response?.success) {
        const why = chrome.runtime.lastError?.message || response?.error || 'not saved';
        reportError(why, { action: 'setDailyLimits' });
        showToast(`Limits not saved: ${why}`, true);
        return;
      }
      showToast();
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
const aiProviderOrder = document.getElementById('aiProviderOrder');
const aiProviderFallbacks = document.getElementById('aiProviderFallbacks');

// Provider → default base URL mapping. `authStyle` is only meaningful for the
// Anthropic-native path ('anthropic' / 'anthropic-proxy'); the OpenAI-compatible
// providers ignore it (they always send `Authorization: Bearer <key>`).
const providerDefaults = {
  ollama: { baseUrl: 'http://localhost:11434/v1', model: 'llama3.1:8b' },
  vllm: { baseUrl: 'http://localhost:8000/v1', model: 'google/gemma-3-27b-it' },
  sglang: { baseUrl: 'http://localhost:30000/v1', model: 'default' },
  openrouter: { baseUrl: 'https://openrouter.ai/api/v1', model: 'deepseek/deepseek-v4.1-flash-1017', providerOrder: 'inference-net/fp8' },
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
      if (aiProviderOrder) aiProviderOrder.value = defaults.providerOrder || '';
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

  chrome.storage.local.get(STORAGE_KEYS.AI_CONFIG, (result) => {
    // Nothing saved: show the default (OpenRouter + DeepSeek), not blanks.
    const config = { ...DEFAULT_AI_CONFIG, ...(result[STORAGE_KEYS.AI_CONFIG] || {}) };
    if (aiProviderOrder) aiProviderOrder.value = config.providerOrder || '';
    if (aiProviderFallbacks) aiProviderFallbacks.checked = config.providerFallbacks !== false;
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
      model: aiModel.value,
      ...(aiProviderOrder ? { providerOrder: aiProviderOrder.value.trim() } : {}),
      ...(aiProviderFallbacks ? { providerFallbacks: aiProviderFallbacks.checked } : {})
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


// --- Cohort Config ---
const cohortForm = document.getElementById('cohortForm');
const cohortName = document.getElementById('cohortName');
const cohortMembers = document.getElementById('cohortMembers');

const cohortSyncUrl = document.getElementById('cohortSyncUrl');
const cohortMySlug = document.getElementById('cohortMySlug');

if (cohortForm) {
  document.addEventListener('DOMContentLoaded', () => {
    chrome.storage.local.get(STORAGE_KEYS.COHORT, (result) => {
      const cohort = result[STORAGE_KEYS.COHORT] || {};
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

    // Applied in the background (under the cohort lock, so it can't race a
    // sync); kept members keep their synced name/company.
    chrome.runtime.sendMessage({
      action: 'saveCohort',
      edits: {
        name: cohortName.value.trim(),
        syncUrl: cohortSyncUrl?.value?.trim() || '',
        mySlug: cohortMySlug?.value?.trim() || '',
        memberUrls
      }
    }, (result) => {
      if (chrome.runtime.lastError || result?.error) showToast(`Not saved: ${chrome.runtime.lastError?.message || result.error}`, true);
      else showToast();
    });
  });
}

// Bug 6: surface storage usage in a "Storage" section.
// Reads the sentinel `meta.quota` key written by storage.js.
document.addEventListener('DOMContentLoaded', () => {
  chrome.storage.local.get(STORAGE_KEYS.META_QUOTA, (result) => {
    if (chrome.runtime.lastError) return;
    const q = result[STORAGE_KEYS.META_QUOTA];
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
// The migration log playbook-store.js writes (AR-14: read via the shared helper).
document.addEventListener('DOMContentLoaded', () => {
  chrome.storage.local.get(MIGRATIONS_KEY, (result) => {
    if (chrome.runtime.lastError) return;
    const { entries, truncated } = readMigrationLog(result[MIGRATIONS_KEY]);
    const el = document.getElementById('migrationLog');
    if (!el) return;
    if (entries.length === 0) {
      el.textContent = 'No migrations recorded.';
      return;
    }
    el.innerHTML = '';
    entries.slice(-10).reverse().forEach((entry) => {
      const div = document.createElement('div');
      div.className = 'migration-entry';
      const when = entry.migratedAt ? new Date(entry.migratedAt).toLocaleString() : 'unknown';
      div.textContent = `${when} — ${describeMigration(entry)}`;
      el.appendChild(div);
    });
    if (truncated) {
      const more = document.createElement('div');
      more.className = 'migration-entry';
      more.textContent = 'Older entries were trimmed.';
      el.appendChild(more);
    }
  });
});

// --- Screenshots ---
// chrome.tabs.captureVisibleTab needs <all_urls> (optional, granted here once).
const allowScreenshotsBtn = document.getElementById('allowScreenshots');
const screenshotStatusEl = document.getElementById('screenshotStatus');
const ALL_URLS = { origins: ['<all_urls>'] };

function showScreenshotStatus() {
  if (!screenshotStatusEl || !chrome.permissions?.contains) return;
  chrome.permissions.contains(ALL_URLS, (granted) => {
    const ok = !chrome.runtime.lastError && granted;
    screenshotStatusEl.textContent = ok ? 'Screenshots allowed.' : 'Screenshots not allowed.';
    if (allowScreenshotsBtn) allowScreenshotsBtn.textContent = ok ? 'Revoke screenshots' : 'Allow screenshots';
    if (allowScreenshotsBtn) allowScreenshotsBtn.dataset.granted = ok ? '1' : '';
  });
}

if (allowScreenshotsBtn) {
  allowScreenshotsBtn.addEventListener('click', () => {
    const done = () => showScreenshotStatus();
    if (allowScreenshotsBtn.dataset.granted) chrome.permissions.remove(ALL_URLS, done);
    else chrome.permissions.request(ALL_URLS, done);
  });
  document.addEventListener('DOMContentLoaded', showScreenshotStatus);
}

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
    }, (result) => {
      if (chrome.runtime.lastError) return;
      if (result?.error) showToast(result.error, true);
      else showToast();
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
        if (status?.reachable && status.probed === false) {
          testResult.style.color = '#137333';
          testResult.textContent = `Configured (this provider has no test endpoint; the first AI run checks it). Provider: ${status.provider}, Model: ${status.model}`;
        } else if (status?.reachable) {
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
