/**
 * Smoke tests for src/ui/popup.js.
 *
 * popup.js is IIFE-style and runs as soon as it is required (no exports).
 * The strategy here is integration-style: stub the DOM popup.html provides,
 * stub the chrome.* APIs popup.js calls during boot, then `require` the file
 * inside isolateModules and verify it does not throw.
 *
 * We also inline-test the local date helpers' observable behavior via the
 * same boot path: by stubbing `chrome.runtime.sendMessage` to return mixed
 * activity log entries we confirm `sumProcessedToday` does not double-count
 * checkpoints (Bug 4) by inspecting the rendered playbook list.
 */

describe('popup.js (smoke)', () => {
  let originalLocation;

  // Build the minimum DOM popup.js queries during boot/render.
  function setupDom() {
    document.body.innerHTML = `
      <div id="runningBanner"></div>
      <span id="runningText"></span>
      <button id="stopBtn"></button>
      <div id="aiBanner"></div>
      <a id="settingsLink"></a>
      <a id="setupAI"></a>
      <span id="version"></span>
      <div class="tab" data-tab="playbooks"></div>
      <div class="tab" data-tab="schedule"></div>
      <div class="tab" data-tab="history"></div>
      <div id="tab-playbooks" class="tab-content"></div>
      <div id="tab-schedule" class="tab-content"></div>
      <div id="tab-history" class="tab-content"></div>
      <ul id="playbooks"></ul>
      <div id="scheduleList"></div>
      <div id="historyList"></div>
      <div id="dataSection"></div>
      <div id="status"></div>
      <div id="pipelineFunnel"></div>
      <div id="pipelineSequences"></div>
      <div id="pipelineRecent"></div>
      <div id="cohortContent"></div>
    `;
  }

  beforeEach(() => {
    jest.resetModules();
    setupDom();

    originalLocation = window.location;

    // Reset chrome mocks for this suite
    if (chrome.runtime.sendMessage.mockReset) {
      chrome.runtime.sendMessage.mockReset();
    }

    // Provide manifest.version for `chrome.runtime.getManifest()`
    chrome.runtime.getManifest = jest.fn(() => ({ version: '1.0.0-test' }));
    chrome.runtime.openOptionsPage = jest.fn();
    // chrome.runtime.lastError is undefined by default in jest-chrome and
    // assigning null is rejected; leave it alone.

    // Stub storage events
    chrome.storage.onChanged = chrome.storage.onChanged || {};
    chrome.storage.onChanged.addListener = jest.fn();
    chrome.storage.onChanged.removeListener = jest.fn();

    // Stub chrome.storage.local.get
    chrome.storage.local.get = jest.fn((keys, callback) => callback({}));

    // Stub chrome.tabs API used by runPlaybook (not exercised in basic smoke)
    chrome.tabs = chrome.tabs || {};
    chrome.tabs.query = jest.fn((q, cb) => cb([{ id: 1, url: 'https://www.linkedin.com/' }]));
    chrome.tabs.update = jest.fn();
    chrome.tabs.onUpdated = chrome.tabs.onUpdated || { addListener: jest.fn(), removeListener: jest.fn() };
    chrome.tabs.onRemoved = chrome.tabs.onRemoved || { addListener: jest.fn(), removeListener: jest.fn() };
  });

  afterEach(() => {
    // Restore window.location if we replaced it
    Object.defineProperty(window, 'location', {
      value: originalLocation,
      writable: true,
      configurable: true
    });
  });

  test('boots without throwing when chrome APIs return canned responses', () => {
    chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
      if (!cb) return;
      switch (msg.action) {
        case 'getDailyLimits': return cb({});
        case 'aiStatus': return cb({ configured: true, reachable: true });
        case 'getPlaybookStatus': return cb({ status: 'idle' });
        case 'getAllPlaybooks': return cb({});
        case 'getData': return cb({ entries: [], items: {} });
        case 'getSequences': return cb({ items: {} });
        default: return cb(null);
      }
    });

    expect(() => {
      jest.isolateModules(() => {
        require('../src/ui/popup.js');
      });
    }).not.toThrow();

    // The version label should be populated by manifest
    expect(document.getElementById('version').textContent).toBe('v1.0.0-test');
    // AI banner should NOT be active (configured + reachable)
    expect(document.getElementById('aiBanner').classList.contains('active')).toBe(false);
  });

  test('a configured provider with no probe result is not treated as unreachable (review F5)', () => {
    chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
      if (!cb) return;
      switch (msg.action) {
        case 'aiStatus': return cb({ configured: true, reachable: undefined });
        case 'getPlaybookStatus': return cb({ status: 'idle' });
        case 'getAllPlaybooks': return cb({});
        case 'getData': return cb({ entries: [], items: {} });
        case 'getSequences': return cb({ items: {} });
        default: return cb({});
      }
    });
    jest.isolateModules(() => { require('../src/ui/popup.js'); });
    expect(document.getElementById('aiBanner').classList.contains('active')).toBe(false);
  });

  test('shows AI banner when aiStatus reports unconfigured', () => {
    chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
      if (!cb) return;
      switch (msg.action) {
        case 'getDailyLimits': return cb({});
        case 'aiStatus': return cb({ configured: false, reachable: false });
        case 'getPlaybookStatus': return cb({ status: 'idle' });
        case 'getAllPlaybooks': return cb({});
        case 'getData': return cb({ entries: [] });
        default: return cb(null);
      }
    });

    jest.isolateModules(() => {
      require('../src/ui/popup.js');
    });

    expect(document.getElementById('aiBanner').classList.contains('active')).toBe(true);
  });

  test('renders playbook list with today\'s run count from the background (FL-08: runs, not items)', () => {
    const today = Date.now();
    const playbooks = {
      'accept-invites': {
        id: 'accept-invites',
        name: 'Accept Invites',
        description: 'Accept pending',
        urlPattern: 'linkedin\\.com/mynetwork',
        selectors: 'linkedin.invitations',
        steps: [],
        version: 1
      }
    };

    // The activity log still has item counts (7 processed), but the limit is
    // runs per day: the popup must show the background's run counter (2).
    const entries = [
      { id: 'a', runId: 'r1', playbookId: 'accept-invites', timestamp: today, outcome: 'in_progress', processedCount: 3 },
      { id: 'b', runId: 'r1', playbookId: 'accept-invites', timestamp: today, outcome: 'in_progress', processedCount: 5 },
      { id: 'c', runId: 'r1', playbookId: 'accept-invites', timestamp: today, outcome: 'complete',    processedCount: 7 }
    ];

    chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
      if (!cb) return;
      switch (msg.action) {
        case 'getDailyLimits': return cb({ 'accept-invites': 25 });
        case 'getDailyRuns': return cb({ 'accept-invites': 2 });
        case 'aiStatus': return cb({ configured: true, reachable: true });
        case 'getPlaybookStatus': return cb({ status: 'idle' });
        case 'getAllPlaybooks': return cb(playbooks);
        case 'getData':
          if (msg.collection === 'activityLog') return cb({ entries });
          return cb({ entries: [], items: {} });
        case 'getSequences': return cb({ items: {} });
        default: return cb(null);
      }
    });

    jest.isolateModules(() => {
      require('../src/ui/popup.js');
    });

    const descText = document.querySelector('#playbooks .pdesc')?.textContent || '';
    expect(descText).toMatch(/2\/25 today/);
  });

  test('cohort tab escapes remote sync data in text and attributes (FL-40)', async () => {
    document.body.insertAdjacentHTML('beforeend', '<div class="tab" data-tab="cohort"></div><div id="tab-cohort" class="tab-content"></div>');
    const evil = 'x" data-pwn="1';
    chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
      if (!cb) return;
      switch (msg.action) {
        case 'getCohort': return cb({ name: 'C', mySlug: 'me', members: [{ name: 'A' }] });
        case 'getLeaderboard': return cb({ posts: { alice: '<img src=x id="pwn-score">' } });
        case 'getContentCalendar': return cb({});
        case 'getSharedTemplates': return cb([{ name: 'T', text: evil, category: 'c', replyRate: '<img src=x id="pwn-rate">' }]);
        case 'getAllPlaybooks': return cb({});
        case 'getData': return cb({ entries: [], items: {} });
        case 'getSequences': return cb({ items: {} });
        default: return cb(null);
      }
    });
    chrome.tabs.query.mockImplementation((q, cb) => cb && cb([{ url: 'https://www.linkedin.com/feed/' }]));
    jest.isolateModules(() => { require('../src/ui/popup.js'); });
    document.querySelector('.tab[data-tab="cohort"]').click();
    await new Promise(r => setTimeout(r, 20));
    const content = document.getElementById('cohortContent');
    expect(content.querySelector('.template-item')).not.toBeNull();
    expect(content.querySelectorAll('img')).toHaveLength(0);
    expect(content.querySelector('[data-pwn]')).toBeNull();
    expect(content.querySelector('.template-item').getAttribute('title')).toBe(evil);
  });

  describe('run replies (AR-15)', () => {
    const playbooks = { 'accept-invites': { id: 'accept-invites', name: 'Accept All', urlPattern: 'invitation-manager', settings: {} } };
    function boot(runReply) {
      chrome.tabs.query = jest.fn((q, cb) => {
        const tabs = [{ id: 7, url: 'https://www.linkedin.com/mynetwork/invitation-manager/' }];
        return cb ? cb(tabs) : Promise.resolve(tabs);
      });
      chrome.tabs.update = jest.fn((id, props, cb) => cb && cb());
      chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
        if (!cb) return;
        switch (msg.action) {
          case 'getDailyLimits': return cb({});
          case 'getDailyRuns': return cb({});
          case 'aiStatus': return cb({ configured: true, reachable: true });
          case 'getPlaybookStatus': return cb({ status: 'idle' });
          case 'getAllPlaybooks': return cb(playbooks);
          case 'runPlaybook': return cb(runReply);
          case 'getData': return cb({ entries: [], items: {} });
          case 'getSequences': return cb({ items: {} });
          default: return cb(null);
        }
      });
      jest.isolateModules(() => { require('../src/ui/popup.js'); });
    }
    const runIt = async () => {
      document.querySelector('#playbooks .run-btn').click();
      for (let i = 0; i < 20; i++) await new Promise(r => setTimeout(r, 5));
      return document.getElementById('status');
    };

    test('a refused run is reported, not "Started!"', async () => {
      boot({ error: 'daily_limit', used: 5, limit: 5 });
      const status = await runIt();
      expect(status.textContent).toMatch(/Daily limit reached \(5\/5\)/);
      expect(status.textContent).not.toMatch(/Started/);
    });

    test('an older extension\'s refusal shape is reported too', async () => {
      boot({ type: 'playbookStatus', status: 'error', data: { error: 'not_found' } });
      expect((await runIt()).textContent).toMatch(/not_found/);
    });

    test('a non-string error is shown, not thrown (AR-37)', async () => {
      boot({ error: { code: 500 } });
      const status = await runIt();
      expect(status.classList.contains('error')).toBe(true);
    });

    test('"Open LinkedIn tab" on already_running focuses the running tab, then closes', async () => {
      boot({ error: 'already_running', tabId: 42 });
      window.close = jest.fn();
      const status = await runIt();
      status.querySelector('button').click();
      expect(chrome.tabs.update).toHaveBeenCalledWith(42, { active: true }, expect.any(Function));
      expect(window.close).toHaveBeenCalled();
    });
  });

  test('a daily schedule shows its time and toggling keeps it', async () => {
    document.body.insertAdjacentHTML('beforeend', '<div class="tab" data-tab="schedule"></div><div id="tab-schedule" class="tab-content"><div id="scheduleList"></div></div>');
    chrome.runtime.sendMessage.mockImplementation((msg, cb) => {
      if (!cb) return;
      switch (msg.action) {
        case 'getAllPlaybooks': return cb({ 'accept-invites': { id: 'accept-invites', name: 'Accept All', urlPattern: 'x', settings: {} } });
        case 'getSchedules': return cb({ 'accept-invites': { enabled: true, at: '08:00' } });
        case 'getData': return cb({ entries: [], items: {} });
        case 'getSequences': return cb({ items: {} });
        default: return cb({});
      }
    });
    jest.isolateModules(() => { require('../src/ui/popup.js'); });
    document.querySelector('.tab[data-tab="schedule"]').click();
    await new Promise(r => setTimeout(r, 20));
    expect(document.body.textContent).toMatch(/Daily 08:00/);
    document.querySelector('.toggle').click();
    const call = chrome.runtime.sendMessage.mock.calls.find(c => c[0]?.action === 'setSchedule');
    expect(call[0].config).toMatchObject({ enabled: false, at: '08:00' });
    expect(call[0].config.intervalMinutes).toBeUndefined();
  });
});
