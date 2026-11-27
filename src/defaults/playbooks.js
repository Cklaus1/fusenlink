/**
 * Default playbook definitions.
 * These define the built-in skills that ship with the extension.
 */

export const DEFAULT_PLAYBOOKS = {
  'accept-invites': {
    id: 'accept-invites',
    version: 12,
    name: 'Accept All Invitations',
    description: 'Bulk-accept pending LinkedIn connection invitations',
    urlPattern: 'linkedin\\.com/mynetwork/invitation-manager/',
    selectors: 'linkedin.invitations',
    buttonLabel: 'Accept All',
    settings: {
      delayMs: 500,
      securityCheckEnabled: true,
      securityCheckInterval: 5,
      scrollWaitMs: 2400,
      scrollRetries: 30,
      // Bring the tab to the front (restoring a minimized window): Chrome
      // throttles hidden tabs, and the 08:00 runs of Oct 23–26 crawled for
      // 30 minutes and accepted nobody.
      focusTab: true
    },
    // LinkedIn shows about 10 invitations per page load and loads no more
    // once those are answered: the rest appear only after a reload. The
    // background reloads the tab and runs another pass while this holds.
    // A tab already on this page is reloaded before the run: new
    // invitations don't appear on an open page (run-dispatch.js).
    freshPage: true,
    repeatAfterReload: { while: '$processedCount > 0 && $pendingAfter !== 0', maxPasses: 25 },
    resultVars: ['pendingBefore', 'pendingAfter'],
    fragments: {
      confirmAccept: {
        version: 1,
        description: 'If LinkedIn asks to confirm an accepted invitation ("Take care when connecting", Nov 27), click "Accept invite"; $clicked is then whether it was confirmed',
        steps: [
          { action: 'waitForElement', selector: 'acceptInviteConfirm', maxAttempts: 6, intervalMs: 200, var: 'confirmShown' },
          {
            action: 'conditional',
            condition: '$confirmShown',
            onTrue: [
              { action: 'find', selector: 'acceptInviteConfirm', var: 'confirmBtn' },
              { action: 'click', element: '$confirmBtn', var: 'clicked' },
              { action: 'wait', ms: 800 }
            ]
          }
        ]
      }
    },
    steps: [
      { action: 'ensureVisible', focus: '$settings.focusTab', var: 'visible' },
      {
        action: 'conditional',
        condition: '!$visible',
        onTrue: [{ action: 'report', fail: true, code: 'not_visible', quiet: true, message: 'The LinkedIn tab could not be brought to the front, so no invitations were accepted (Chrome slows hidden tabs to a crawl). A scheduled run tries again when you are back.' }]
      },
      { action: 'setVar', var: 'processedCount', value: 0 },
      { action: 'setVar', var: 'skippedCount', value: 0 },
      { action: 'setVar', var: 'lastSecurityCheckAt', value: 0 },
      // The count LinkedIn shows on the filter ("Focused (149)"); null if absent.
      { action: 'extract', var: 'pending', selectors: { count: { selector: 'pendingCount', attribute: 'number' } } },
      { action: 'setVar', var: 'pendingBefore', value: '$pending.count' },
      { action: 'countElements', selector: 'invitationCard', fallbackKey: 'invitationCardByButtons', var: 'totalCount' },
      { action: 'updateProgress', processed: '$processedCount', total: '$totalCount' },
      {
        action: 'loop',
        breakIf: '$stopRequested',
        steps: [
          // Security check
          {
            action: 'conditional',
            // Count since the last check, not processedCount % interval: the
            // count moves a page at a time, so the modulo rarely hit 0 (AR-21).
            condition: '$settings.securityCheckEnabled && $processedCount - $lastSecurityCheckAt >= $settings.securityCheckInterval',
            onTrue: [
              { action: 'checkSecurity' },
              { action: 'setVar', var: 'lastSecurityCheckAt', value: '$processedCount' }
            ]
          },
          { action: 'wait', ms: 100 },
          // Find accept buttons
          { action: 'findAll', selector: 'acceptButton', var: 'buttons' },
          {
            action: 'conditional',
            condition: '$buttons.length === 0',
            onTrue: [
              // No buttons — click "Load more" if LinkedIn shows one, else scroll and wait
              { action: 'scroll', direction: 'bottom' },
              { action: 'find', selector: 'loadMoreButton', var: 'loadMore' },
              {
                action: 'conditional',
                condition: '$loadMore',
                onTrue: [
                  { action: 'log', message: 'Clicking Load more...' },
                  { action: 'click', element: '$loadMore', var: 'loadMoreClicked' },
                  // A re-render can replace the button between find and
                  // click; find it again once rather than end the run with
                  // invitations left (AR-38).
                  {
                    action: 'conditional',
                    condition: '!$loadMoreClicked',
                    onTrue: [
                      { action: 'wait', ms: 500 },
                      { action: 'find', selector: 'loadMoreButton', var: 'loadMore' },
                      { action: 'conditional', condition: '$loadMore', onTrue: [{ action: 'click', element: '$loadMore' }] }
                    ]
                  },
                  { action: 'waitForElement', selector: 'acceptButton', maxAttempts: '$settings.scrollRetries', intervalMs: 300, var: 'foundMore' }
                ],
                onFalse: [
                  { action: 'log', message: 'Loading more invitations...' },
                  { action: 'waitForNew', selector: 'invitationCard', fallbackKey: 'invitationCardByButtons', maxAttempts: '$settings.scrollRetries', intervalMs: 300, var: 'foundMore' }
                ]
              },
              {
                action: 'conditional',
                condition: '!$foundMore',
                onTrue: [{ action: 'break' }]
              }
            ],
            onFalse: [
              // Process each button
              {
                action: 'forEach',
                items: '$buttons',
                itemVar: 'btn',
                breakIf: '$stopRequested',
                steps: [
                  // Count only invitations actually acted on: LinkedIn can re-render a
                  // card away, leaving the collected button detached (FL-45).
                  { action: 'click', element: '$btn', var: 'clicked' },
                  // LinkedIn may ask to confirm ("Take care when connecting",
                  // Nov 27); the invitation is accepted only on "Accept invite".
                  { action: 'callSteps', fragment: 'confirmAccept' },
                  {
                    action: 'conditional',
                    condition: '$clicked',
                    onTrue: [
                      { action: 'incrementVar', var: 'processedCount' },
                      { action: 'updateProgress', processed: '$processedCount', total: '$totalCount' },
                      { action: 'log', message: 'Processing invitation...' },
                      { action: 'dismissModal' },
                      { action: 'wait', ms: '$settings.delayMs' }
                    ],
                    onFalse: [{ action: 'incrementVar', var: 'skippedCount' }]
                  }
                ]
              },
              // After processing, scroll and recount
              { action: 'scroll', direction: 'bottom' },
              { action: 'wait', ms: 1000 },
              { action: 'countElements', selector: 'invitationCard', fallbackKey: 'invitationCardByButtons', var: 'totalCount' }
            ]
          }
        ]
      },
      { action: 'wait', ms: 1500 },
      { action: 'extract', var: 'pending', selectors: { count: { selector: 'pendingCount', attribute: 'number' } } },
      { action: 'setVar', var: 'pendingAfter', value: '$pending.count' },
      {
        action: 'conditional',
        condition: '$pendingAfter !== null',
        onTrue: [{ action: 'log', message: "$pendingAfter + ' invitations still pending on this page'" }]
      },
      {
        // Nothing accepted and no count on the page: it may not have loaded,
        // or LinkedIn changed it. Say so rather than a quiet "complete".
        action: 'conditional',
        condition: '$processedCount === 0 && $pendingBefore === null && $pendingAfter === null',
        onTrue: [{ action: 'report', message: 'accept-invites accepted nobody and found no pending count on the page; it may not have loaded, or LinkedIn changed it.' }]
      }
    ]
  },

  'deny-invites': {
    id: 'deny-invites',
    version: 8,
    name: 'Deny All Invitations',
    description: 'Bulk-deny/ignore pending LinkedIn connection invitations',
    urlPattern: 'linkedin\\.com/mynetwork/invitation-manager/',
    selectors: 'linkedin.invitations',
    buttonLabel: 'Deny All',
    settings: {
      delayMs: 500,
      securityCheckEnabled: true,
      securityCheckInterval: 5,
      scrollWaitMs: 2400,
      scrollRetries: 30
    },
    // Same page as accept-invites: more invitations appear only after a reload.
    // A tab already on this page is reloaded before the run: new
    // invitations don't appear on an open page (run-dispatch.js).
    freshPage: true,
    repeatAfterReload: { while: '$processedCount > 0 && $pendingAfter !== 0', maxPasses: 25 },
    resultVars: ['pendingBefore', 'pendingAfter'],
    steps: [
      { action: 'setVar', var: 'processedCount', value: 0 },
      { action: 'setVar', var: 'skippedCount', value: 0 },
      { action: 'setVar', var: 'lastSecurityCheckAt', value: 0 },
      { action: 'extract', var: 'pending', selectors: { count: { selector: 'pendingCount', attribute: 'number' } } },
      { action: 'setVar', var: 'pendingBefore', value: '$pending.count' },
      { action: 'countElements', selector: 'invitationCard', fallbackKey: 'invitationCardByButtons', var: 'totalCount' },
      { action: 'updateProgress', processed: '$processedCount', total: '$totalCount' },
      {
        action: 'loop',
        breakIf: '$stopRequested',
        steps: [
          {
            action: 'conditional',
            // Count since the last check, not processedCount % interval: the
            // count moves a page at a time, so the modulo rarely hit 0 (AR-21).
            condition: '$settings.securityCheckEnabled && $processedCount - $lastSecurityCheckAt >= $settings.securityCheckInterval',
            onTrue: [
              { action: 'checkSecurity' },
              { action: 'setVar', var: 'lastSecurityCheckAt', value: '$processedCount' }
            ]
          },
          { action: 'wait', ms: 100 },
          { action: 'findAll', selector: 'ignoreButton', var: 'buttons' },
          {
            action: 'conditional',
            condition: '$buttons.length === 0',
            onTrue: [
              // No buttons — click "Load more" if LinkedIn shows one, else scroll and wait
              { action: 'scroll', direction: 'bottom' },
              { action: 'find', selector: 'loadMoreButton', var: 'loadMore' },
              {
                action: 'conditional',
                condition: '$loadMore',
                onTrue: [
                  { action: 'log', message: 'Clicking Load more...' },
                  { action: 'click', element: '$loadMore', var: 'loadMoreClicked' },
                  // A re-render can replace the button between find and
                  // click; find it again once rather than end the run with
                  // invitations left (AR-38).
                  {
                    action: 'conditional',
                    condition: '!$loadMoreClicked',
                    onTrue: [
                      { action: 'wait', ms: 500 },
                      { action: 'find', selector: 'loadMoreButton', var: 'loadMore' },
                      { action: 'conditional', condition: '$loadMore', onTrue: [{ action: 'click', element: '$loadMore' }] }
                    ]
                  },
                  { action: 'waitForElement', selector: 'ignoreButton', maxAttempts: '$settings.scrollRetries', intervalMs: 300, var: 'foundMore' }
                ],
                onFalse: [
                  { action: 'log', message: 'Loading more invitations...' },
                  { action: 'waitForNew', selector: 'invitationCard', fallbackKey: 'invitationCardByButtons', maxAttempts: '$settings.scrollRetries', intervalMs: 300, var: 'foundMore' }
                ]
              },
              {
                action: 'conditional',
                condition: '!$foundMore',
                onTrue: [{ action: 'break' }]
              }
            ],
            onFalse: [
              {
                action: 'forEach',
                items: '$buttons',
                itemVar: 'btn',
                breakIf: '$stopRequested',
                steps: [
                  // Count only invitations actually acted on: LinkedIn can re-render a
                  // card away, leaving the collected button detached (FL-45).
                  { action: 'click', element: '$btn', var: 'clicked' },
                  {
                    action: 'conditional',
                    condition: '$clicked',
                    onTrue: [
                      { action: 'incrementVar', var: 'processedCount' },
                      { action: 'updateProgress', processed: '$processedCount', total: '$totalCount' },
                      { action: 'log', message: 'Processing invitation...' },
                      { action: 'dismissModal' },
                      { action: 'wait', ms: '$settings.delayMs' }
                    ],
                    onFalse: [{ action: 'incrementVar', var: 'skippedCount' }]
                  }
                ]
              },
              { action: 'scroll', direction: 'bottom' },
              { action: 'wait', ms: 1000 },
              { action: 'countElements', selector: 'invitationCard', fallbackKey: 'invitationCardByButtons', var: 'totalCount' }
            ]
          }
        ]
      },
      { action: 'wait', ms: 1500 },
      { action: 'extract', var: 'pending', selectors: { count: { selector: 'pendingCount', attribute: 'number' } } },
      { action: 'setVar', var: 'pendingAfter', value: '$pending.count' },
      {
        action: 'conditional',
        condition: '$pendingAfter !== null',
        onTrue: [{ action: 'log', message: "$pendingAfter + ' invitations still pending on this page'" }]
      }
    ]
  },

  'bulk-connect': {
    id: 'bulk-connect',
    version: 4,
    name: 'Connect All',
    description: 'Send connection requests to profiles in search results',
    urlPattern: 'linkedin\\.com/search/results/',
    selectors: 'linkedin.search',
    // The injector substitutes ≤ <maxItems> from user settings at runtime
    buttonLabel: 'Connect All ≤ 50',
    settings: {
      maxItems: 50,
      delayMs: 1500,
      securityCheckEnabled: true,
      securityCheckInterval: 5
    },
    steps: [
      { action: 'setVar', var: 'processedCount', value: 0 },
      { action: 'setVar', var: 'skippedCount', value: 0 },
      { action: 'setVar', var: 'lastSecurityCheckAt', value: 0 },
      { action: 'countElements', selector: 'searchResultCard', var: 'totalCount' },
      { action: 'updateProgress', processed: '$processedCount', total: '$settings.maxItems' },
      {
        action: 'loop',
        breakIf: '$stopRequested || $processedCount >= $settings.maxItems',
        steps: [
          // Security check
          {
            action: 'conditional',
            // Count since the last check, not processedCount % interval: the
            // count moves a page at a time, so the modulo rarely hit 0 (AR-21).
            condition: '$settings.securityCheckEnabled && $processedCount - $lastSecurityCheckAt >= $settings.securityCheckInterval',
            onTrue: [
              { action: 'checkSecurity' },
              { action: 'setVar', var: 'lastSecurityCheckAt', value: '$processedCount' }
            ]
          },
          // Find connect buttons
          { action: 'findAll', selector: 'connectButton', var: 'buttons' },
          {
            action: 'conditional',
            condition: '$buttons.length === 0',
            onTrue: [
              // No buttons — scroll or paginate
              { action: 'scroll', direction: 'bottom' },
              { action: 'log', message: 'Loading more results...' },
              { action: 'waitForNew', selector: 'searchResultCard', maxAttempts: 10, intervalMs: 200, var: 'foundMore' },
              {
                action: 'conditional',
                condition: '!$foundMore',
                onTrue: [
                  // Try next page
                  { action: 'log', message: 'Trying next page...' },
                  { action: 'navigateNext', var: 'navigated' },
                  {
                    action: 'conditional',
                    condition: '!$navigated',
                    onTrue: [{ action: 'break' }],
                    onFalse: [
                      { action: 'wait', ms: 2500 },
                      { action: 'scroll', direction: 'top' },
                      { action: 'wait', ms: 500 },
                      { action: 'waitForElement', selector: 'connectButton', maxAttempts: 15, intervalMs: 500 }
                    ]
                  }
                ]
              }
            ],
            onFalse: [
              // Process each connect button
              {
                action: 'forEach',
                items: '$buttons',
                itemVar: 'btn',
                breakIf: '$stopRequested || $processedCount >= $settings.maxItems',
                steps: [
                  { action: 'click', element: '$btn' },
                  { action: 'wait', ms: 500 },
                  { action: 'handleInviteModal', var: 'sent' },
                  {
                    action: 'conditional',
                    condition: '$sent',
                    onTrue: [
                      { action: 'incrementVar', var: 'processedCount' },
                      { action: 'updateProgress', processed: '$processedCount', total: '$settings.maxItems' },
                      { action: 'log', message: 'Sent connection request' }
                    ],
                    onFalse: [
                      { action: 'incrementVar', var: 'skippedCount' },
                      { action: 'log', message: 'Skipped profile' }
                    ]
                  },
                  { action: 'wait', ms: '$settings.delayMs' }
                ]
              }
            ]
          }
        ]
      }
    ]
  },

  // --- AI-Powered Playbooks ---

  'ai-profile-review': {
    id: 'ai-profile-review',
    version: 2,
    name: 'AI Profile Review',
    description: 'AI analyzes your LinkedIn profile and suggests improvements',
    urlPattern: 'linkedin\\.com/in/',
    selectors: 'linkedin.profile',
    buttonLabel: 'Review My Profile',
    trustLevel: 'auto',
    settings: { requiresAI: true },
    steps: [
      { action: 'log', message: 'Extracting profile data...' },
      {
        action: 'extract',
        var: 'profile',
        selectors: {
          name: { selector: 'profileName', attribute: 'textContent' },
          headline: { selector: 'profileHeadline', attribute: 'textContent' },
          location: { selector: 'profileLocation', attribute: 'textContent' },
          about: { selector: 'profileAbout', attribute: 'textContent' },
          experience: { selector: 'profileExperience', attribute: 'textContent', multiple: true },
          education: { selector: 'profileEducation', attribute: 'textContent', multiple: true },
          skills: { selector: 'profileSkills', attribute: 'textContent', multiple: true },
          connectionCount: { selector: 'profileConnections', attribute: 'textContent' }
        }
      },
      { action: 'log', message: 'Analyzing with AI...' },
      {
        action: 'aiCall',
        var: 'review',
        aiType: 'profile_review',
        input: '$profile'
      },
      {
        action: 'storeData',
        collection: 'profileReviews',
        data: '$review'
      },
      {
        action: 'prompt',
        var: 'userAck',
        title: 'Profile Review',
        body: '$review',
        options: ['Got it', 'Done']
      }
    ]
  },

  'extract-contacts': {
    id: 'extract-contacts',
    version: 2,
    name: 'Extract Contacts',
    description: 'Scrape your recent LinkedIn connections into structured data',
    urlPattern: 'linkedin\\.com/mynetwork/invite-connect/connections/',
    selectors: 'linkedin.connections',
    buttonLabel: 'Extract Contacts',
    trustLevel: 'auto',
    settings: { maxPages: 5, delayMs: 1000 },
    steps: [
      { action: 'setVar', var: 'allContacts', value: [] },
      { action: 'setVar', var: 'pageNum', value: 0 },
      {
        action: 'loop',
        breakIf: '$stopRequested || $pageNum >= $settings.maxPages',
        steps: [
          { action: 'wait', ms: 1000 },
          { action: 'scroll', direction: 'bottom' },
          { action: 'wait', ms: 1500 },
          {
            action: 'extractAll',
            var: 'pageContacts',
            containerSelector: 'connectionCard',
            fields: {
              name: { childSelector: 'connectionName', attribute: 'textContent' },
              headline: { childSelector: 'connectionHeadline', attribute: 'textContent' },
              profileUrl: { childSelector: 'connectionLink', attribute: 'href' },
              connectedDate: { childSelector: 'connectionDate', attribute: 'textContent' }
            }
          },
          { action: 'appendArray', var: 'allContacts', items: '$pageContacts' },
          { action: 'incrementVar', var: 'pageNum' },
          { action: 'updateProgress', processed: '$pageNum', total: '$settings.maxPages' },
          { action: 'log', message: 'Extracting contacts...' },
          { action: 'navigateNext', var: 'hasMore' },
          {
            action: 'conditional',
            condition: '!$hasMore',
            onTrue: [{ action: 'break' }]
          },
          { action: 'wait', ms: '$settings.delayMs' }
        ]
      },
      {
        action: 'storeData',
        collection: 'contacts',
        data: '$allContacts',
        mergeKey: 'profileUrl'
      },
      { action: 'log', message: 'Extraction complete' }
    ]
  },

  'send-message': {
    id: 'send-message',
    version: 4,
    name: 'Send Message',
    description: 'Send an AI-personalized message to a profile you are viewing',
    urlPattern: 'linkedin\\.com/in/',
    selectors: 'linkedin.profile',
    buttonLabel: 'Send AI Message',
    trustLevel: 'review',
    settings: { requiresAI: true },
    steps: [
      { action: 'log', message: 'Reading profile...' },
      {
        action: 'extract',
        var: 'profile',
        selectors: {
          name: { selector: 'profileName', attribute: 'textContent' },
          headline: { selector: 'profileHeadline', attribute: 'textContent' }
        }
      },
      {
        action: 'aiCall',
        var: 'draft',
        aiType: 'connection_note',
        input: '$profile'
      },
      {
        action: 'prompt',
        var: 'approval',
        title: 'Review before sending',
        body: "$profile.name + '  (edit the message below, then Send)'",
        inputs: [{ var: 'messageText', label: 'Message', multiline: true, value: '$draft.text' }],
        options: ['Send', 'Cancel']
      },
      {
        action: 'conditional',
        condition: "$approval === 'Send' && $messageText",
        onTrue: [
          { action: 'find', selector: 'messageButton', var: 'msgBtn' },
          { action: 'click', element: '$msgBtn', required: true },
          { action: 'wait', ms: 1000 },
          { action: 'typeText', selector: 'messageInput', text: '$messageText', scope: 'modal', required: true },
          { action: 'wait', ms: 500 },
          { action: 'find', selector: 'sendMessageButton', var: 'sendBtn', scope: 'modal' },
          { action: 'click', element: '$sendBtn', required: true },
          { action: 'setVar', var: 'processedCount', value: 1 },
          { action: 'log', message: 'Message sent!' },
          {
            action: 'storeData',
            collection: 'outreach',
            data: [{ name: '$profile.name', headline: '$profile.headline', action: 'message_sent', details: '$messageText' }]
          }
        ]
      }
    ]
  },

  'search-extract': {
    id: 'search-extract',
    version: 2,
    name: 'Extract Lead List',
    description: 'Scrape profiles from search results into a lead list (no connecting)',
    urlPattern: 'linkedin\\.com/search/results/',
    selectors: 'linkedin.search-extract',
    buttonLabel: 'Extract Leads',
    trustLevel: 'auto',
    settings: { maxPages: 5, delayMs: 1500 },
    steps: [
      { action: 'setVar', var: 'allLeads', value: [] },
      { action: 'setVar', var: 'pageNum', value: 0 },
      { action: 'setVar', var: 'processedCount', value: 0 },
      {
        action: 'loop',
        breakIf: '$stopRequested || $pageNum >= $settings.maxPages',
        steps: [
          { action: 'wait', ms: 1000 },
          { action: 'scroll', direction: 'bottom' },
          { action: 'wait', ms: 1000 },
          {
            action: 'extractAll',
            var: 'pageLeads',
            containerSelector: 'searchResultCard',
            fields: {
              name: { childSelector: 'cardName', attribute: 'textContent' },
              headline: { childSelector: 'cardHeadline', attribute: 'textContent' },
              profileUrl: { childSelector: 'cardLink', attribute: 'href' },
              location: { childSelector: 'cardLocation', attribute: 'textContent' },
              snippet: { childSelector: 'cardSnippet', attribute: 'textContent' }
            }
          },
          { action: 'appendArray', var: 'allLeads', items: '$pageLeads' },
          { action: 'incrementVar', var: 'pageNum' },
          { action: 'setVar', var: 'processedCount', value: '$allLeads.length' },
          { action: 'updateProgress', processed: '$pageNum', total: '$settings.maxPages' },
          { action: 'log', message: 'Extracting leads...' },
          { action: 'navigateNext', var: 'hasMore' },
          {
            action: 'conditional',
            condition: '!$hasMore',
            onTrue: [{ action: 'break' }]
          },
          { action: 'wait', ms: '$settings.delayMs' }
        ]
      },
      {
        action: 'storeData',
        collection: 'contacts',
        data: '$allLeads',
        mergeKey: 'profileUrl'
      },
      { action: 'log', message: 'Extraction complete' }
    ]
  },

  'smart-outreach': {
    id: 'smart-outreach',
    version: 2,
    name: 'Smart Outreach Sequence',
    description: 'AI-personalized 3-step message sequence to your lead list',
    urlPattern: 'linkedin\\.com/',
    selectors: 'linkedin.messaging',
    buttonLabel: null,
    trustLevel: 'review',
    settings: { requiresAI: true },
    steps: [
      { action: 'log', message: 'This playbook creates a sequence from your contact list. Run Extract Leads first, then use the CLI or Schedule tab to manage sequences.' },
      {
        action: 'prompt',
        var: 'action',
        title: 'Smart Outreach',
        body: 'This creates an AI-powered 3-step outreach sequence:\n\n1. Personalized intro message (Day 0)\n2. Follow-up with value offer (Day 3)\n3. Final check-in (Day 7)\n\nContacts from your lead list will be enrolled. The AI personalizes each message based on their profile.',
        options: ['Create Sequence', 'Cancel']
      }
    ]
  },

  'warm-outreach': {
    id: 'warm-outreach',
    version: 3,
    name: 'Warm Outreach',
    description: 'View profile + like posts + connect with AI note for each lead',
    urlPattern: 'linkedin\\.com/',
    selectors: 'linkedin.profile',
    buttonLabel: null,
    trustLevel: 'review',
    settings: {
      requiresAI: true,
      delayMs: 3000,
      maxItems: 10,
      likesPerProfile: 2
    },
    steps: [
      { action: 'setVar', var: 'processedCount', value: 0 },
      { action: 'setVar', var: 'skippedCount', value: 0 },
      { action: 'log', message: 'Loading your lead list...' },
      // This playbook is driven by stored contacts — it iterates through them
      // The sequence: visit profile → scroll to see posts → like 1-2 → connect with note
      {
        action: 'prompt',
        var: 'confirm',
        title: 'Warm Outreach',
        body: 'This will visit each lead\'s profile, like their recent posts, and send a connection request with an AI-personalized note.\n\nMake sure you\'ve run "Extract Leads" first.',
        options: ['Start', 'Cancel']
      },
      {
        action: 'conditional',
        condition: "$confirm === 'Start'",
        onTrue: [
          { action: 'log', message: 'Starting warm outreach...' },
          // NOTE: This playbook is meant to be triggered from the sequence/CLI
          // which passes the contact list. When run standalone, it shows instructions.
          {
            action: 'prompt',
            var: 'done',
            title: 'How to use Warm Outreach',
            body: 'Use the CLI to run this on your lead list:\n\nfusenlink seq create "Warm Campaign"\nfusenlink seq enroll <id>\n\nOr run individual steps:\n1. Navigate to a profile\n2. Click "Run" on this playbook\n\nThe playbook will like posts and send a connect request.',
            options: ['Got it']
          }
        ]
      }
    ]
  },

  'warm-visit': {
    id: 'warm-visit',
    version: 4,
    name: 'Warm Visit',
    description: 'Like recent posts + connect with AI note on the current profile',
    urlPattern: 'linkedin\\.com/in/',
    selectors: 'linkedin.profile',
    buttonLabel: 'Warm Connect',
    trustLevel: 'review',
    settings: {
      requiresAI: true,
      delayMs: 2000,
      likesPerProfile: 2
    },
    steps: [
      { action: 'setVar', var: 'processedCount', value: 0 },

      // Step 1: Extract profile info
      { action: 'log', message: 'Reading profile...' },
      {
        action: 'extract',
        var: 'profile',
        selectors: {
          name: { selector: 'profileName', attribute: 'textContent' },
          headline: { selector: 'profileHeadline', attribute: 'textContent' }
        }
      },

      // Step 2: Scroll down to see posts, then like 1-2
      { action: 'log', message: 'Looking for recent posts...' },
      { action: 'scroll', direction: 'bottom' },
      { action: 'wait', ms: 1500 },
      { action: 'scroll', direction: 'bottom' },
      { action: 'wait', ms: 1000 },
      {
        action: 'findAll',
        selector: 'likeButton',
        var: 'likeButtons'
      },
      {
        action: 'conditional',
        condition: '$likeButtons.length > 0',
        onTrue: [
          { action: 'log', message: 'Liking a recent post...' },
          { action: 'click', element: '$likeButtons.0' },
          { action: 'wait', ms: '$settings.delayMs' },
          {
            action: 'conditional',
            condition: '$likeButtons.length > 1 && $settings.likesPerProfile > 1',
            onTrue: [
              { action: 'click', element: '$likeButtons.1' },
              { action: 'wait', ms: '$settings.delayMs' }
            ]
          }
        ],
        onFalse: [
          { action: 'log', message: 'No recent posts found, skipping likes' }
        ]
      },

      // Step 3: Scroll back to top and connect
      { action: 'scroll', direction: 'top' },
      { action: 'wait', ms: 1000 },

      // Step 4: AI draft connection note
      { action: 'log', message: 'Drafting connection note...' },
      {
        action: 'aiCall',
        var: 'note',
        aiType: 'connection_note',
        input: '$profile'
      },
      {
        action: 'prompt',
        var: 'approval',
        title: "$profile.name + ': send a connection request?'",
        body: '$note',
        options: ['Connect', 'Skip']
      },
      {
        action: 'conditional',
        condition: "$approval === 'Connect'",
        onTrue: [
          // Click Connect button
          { action: 'find', selector: 'connectButton', var: 'connectBtn' },
          {
            action: 'conditional',
            condition: '$connectBtn',
            onTrue: [
              { action: 'click', element: '$connectBtn' },
              { action: 'wait', ms: 800 },

              // Try to add a note
              { action: 'find', selector: 'addNoteButton', var: 'noteBtn', scope: 'modal' },
              {
                action: 'conditional',
                condition: '$noteBtn',
                onTrue: [
                  { action: 'click', element: '$noteBtn' },
                  { action: 'wait', ms: 500 },
                  // No note box after "Add a note" → send without a note, as before.
                  { action: 'typeText', selector: 'noteTextarea', text: '$note.text', scope: 'modal', optional: true },
                  { action: 'wait', ms: 300 }
                ]
              },

              // Send
              { action: 'find', selector: 'sendConnectButton', var: 'sendBtn', scope: 'modal' },
              {
                action: 'conditional',
                condition: '$sendBtn',
                onTrue: [
                  { action: 'click', element: '$sendBtn', required: true },
                  { action: 'setVar', var: 'processedCount', value: 1 },
                  { action: 'log', message: 'Connection request sent with note!' },
                  {
                    action: 'storeData',
                    collection: 'outreach',
                    data: [{ name: '$profile.name', headline: '$profile.headline', action: 'warm_connect' }]
                  }
                ],
                onFalse: [
                  { action: 'handleInviteModal', var: 'sent' },
                  {
                    action: 'conditional',
                    condition: '$sent',
                    onTrue: [
                      { action: 'setVar', var: 'processedCount', value: 1 },
                      { action: 'log', message: 'Connection request sent!' }
                    ]
                  }
                ]
              }
            ],
            onFalse: [
              { action: 'log', message: 'No Connect button found — may already be connected' },
              { action: 'incrementVar', var: 'skippedCount' }
            ]
          }
        ]
      }
    ]
  },

  'inbox-analysis': {
    id: 'inbox-analysis',
    version: 4,
    name: 'Analyze Inbox',
    description: 'AI classifies and prioritizes your LinkedIn inbox',
    urlPattern: 'linkedin\\.com/messaging/',
    selectors: 'linkedin.messaging',
    buttonLabel: 'Analyze Inbox',
    trustLevel: 'auto',
    // maxConversations caps how many of the most-recent conversations get sent
    // to the AI. With ~75 in the inbox the prompt was ~1500 tokens and Sonnet
    // -> Qwen3.6 took 30-40s. Capped at 20 the prompt is ~400 tokens and the
    // round-trip drops to ~10-15s. Most actionable items live at the top of
    // the inbox anyway (most recent activity).
    settings: { requiresAI: true, maxConversations: 20 },
    steps: [
      { action: 'setVar', var: 'processedCount', value: 0 },
      { action: 'log', message: 'Scanning inbox (top 20)...' },
      // Single short scroll lazy-loads any off-screen rows we might want.
      // Two scrolls + waits used to be needed to pull the full inbox; with
      // a cap of 20 we just need the first viewport's worth, which is
      // always rendered.
      { action: 'wait', ms: 500 },
      {
        action: 'extractAll',
        var: 'conversations',
        containerSelector: 'conversationItem',
        limit: '$settings.maxConversations',
        fields: {
          name: { childSelector: 'conversationName', attribute: 'textContent' },
          preview: { childSelector: 'conversationPreview', attribute: 'textContent' },
          timestamp: { childSelector: 'conversationTime', attribute: 'textContent' },
          unread: { childSelector: 'conversationUnread', attribute: 'exists' },
          // threadUrl powers the result-panel action buttons (Star / Move /
          // Draft Reply jump straight to the thread). Extracted from the
          // anchor inside each conversation card.
          threadUrl: { childSelector: 'conversationLink', attribute: 'href' }
        }
      },
      { action: 'setVar', var: 'processedCount', value: '$conversations.length' },
      { action: 'log', message: 'Classifying conversations with AI...' },
      {
        action: 'aiCall',
        var: 'classification',
        aiType: 'classify_inbox',
        input: '$conversations'
      },
      {
        action: 'storeData',
        collection: 'inbox',
        data: '$classification'
      },
      {
        action: 'prompt',
        var: 'userAction',
        title: 'Inbox Analysis',
        // The panel detects this shape and renders rich rows with per-item
        // action buttons (Star / Move to Other / Draft Reply). It joins
        // classification items back to threadUrls via name match against
        // $conversations.
        body: {
          __type: 'inbox-analysis-result',
          classification: '$classification',
          conversations: '$conversations'
        },
        options: ['Done']
      }
    ]
  },

  'star-thread': {
    id: 'star-thread',
    version: 3,
    name: 'Star Thread',
    description: 'Toggle the star on the open conversation',
    urlPattern: 'linkedin\\.com/messaging/thread/',
    selectors: 'linkedin.messaging',
    buttonLabel: 'Star',
    // The user clicked the in-page Star button -- that IS the approval.
    // No AI involved, no batch operation, no destructive consequence
    // (star is reversible by clicking again). Re-prompting via review
    // mode would just be friction. Auto.
    trustLevel: 'auto',
    settings: {},
    steps: [
      { action: 'find', selector: 'starThreadButton', var: 'btn' },
      { action: 'click', element: '$btn', required: true },
      { action: 'setVar', var: 'processedCount', value: 1 },
      { action: 'log', message: 'Star toggled.' }
    ]
  },

  'mark-as-other': {
    id: 'mark-as-other',
    version: 3,
    name: 'Move to Other',
    description: 'Move the open conversation to the Other inbox (or back to Focused if already in Other)',
    urlPattern: 'linkedin\\.com/messaging/thread/',
    selectors: 'linkedin.messaging',
    buttonLabel: 'Move to Other',
    // User clicked the Move-to-Other button explicitly -- that's the
    // approval. Move is reversible (we can move back to Focused). Auto.
    trustLevel: 'auto',
    settings: {},
    steps: [
      { action: 'log', message: 'Opening overflow menu...' },

      // Open the overflow ("...") menu in the thread header.
      { action: 'find', selector: 'threadOverflowButton', var: 'overflow' },
      { action: 'click', element: '$overflow' },
      // Generous wait for the menu animation and React mount of menu items.
      // The 400ms we had before raced the animation on slower machines.
      { action: 'wait', ms: 1200 },
      { action: 'log', message: 'Looking for Move-to-Other...' },

      // The label flips depending on current folder. Try Move-to-Other first;
      // if not present (we're already in Other), fall back to Move-to-Focused.
      { action: 'find', selector: 'menuItemMoveToOther', var: 'moveOther' },
      {
        action: 'conditional',
        condition: '$moveOther',
        onTrue: [
          { action: 'log', message: 'Found Move-to-Other; clicking.' },
          { action: 'click', element: '$moveOther', required: true },
          { action: 'wait', ms: 600 },
          { action: 'setVar', var: 'processedCount', value: 1 },
          { action: 'log', message: 'Moved to Other.' }
        ],
        onFalse: [
          { action: 'find', selector: 'menuItemMoveToFocused', var: 'moveFocused' },
          {
            action: 'conditional',
            condition: '$moveFocused',
            onTrue: [
              { action: 'log', message: 'Found Move-to-Focused; clicking.' },
              { action: 'click', element: '$moveFocused', required: true },
              { action: 'wait', ms: 600 },
              { action: 'setVar', var: 'processedCount', value: 1 },
              { action: 'log', message: 'Moved to Focused.' }
            ],
            onFalse: [
              { action: 'dismissDropdown' },
              { action: 'log', message: 'No Move-to action available on this thread.' }
            ]
          }
        ]
      }
    ]
  },

  'draft-reply': {
    id: 'draft-reply',
    version: 5,
    name: 'Draft Reply',
    description: 'AI drafts a reply for the open thread; user reviews before sending',
    // Only inject on an open thread, not the inbox root.
    urlPattern: 'linkedin\\.com/messaging/thread/',
    selectors: 'linkedin.messaging',
    buttonLabel: 'Draft Reply',
    // The Send #1 / Send #2 prompt step itself is the user's review of the
    // AI drafts -- picking an option is the approval. Re-prompting on the
    // subsequent typeText/click via review mode would just be friction.
    trustLevel: 'auto',
    settings: { requiresAI: true },
    steps: [
      { action: 'log', message: 'Reading thread messages...' },

      // Pull every visible bubble (sender + text). Sender only appears on the
      // first bubble of each consecutive same-sender group; the AI infers
      // alternation from context. Threads typically render < 20 bubbles, so
      // ~600 prompt tokens — well under the TrainLoop limit even without
      // slicing.
      {
        action: 'extractAll',
        var: 'thread',
        containerSelector: 'messageBubble',
        fields: {
          sender: { childSelector: 'messageSender', attribute: 'textContent' },
          text: { childSelector: 'messageText', attribute: 'textContent' }
        }
      },

      { action: 'log', message: 'Drafting reply with AI...' },
      {
        action: 'aiCall',
        var: 'drafts',
        aiType: 'draft_reply',
        input: { thread: '$thread' }
      },

      // The panel detects __type: 'draft-reply-result' and renders the
      // drafts as labeled blocks instead of raw JSON. Cancel + manual typing
      // covers the edit case for now; an inline-textarea variant is a clean
      // follow-up.
      {
        action: 'prompt',
        var: 'choice',
        title: 'Draft Reply',
        body: {
          __type: 'draft-reply-result',
          drafts: '$drafts'
        },
        options: ['Send #1', 'Send #2', 'Cancel']
      },

      // Each branch types the chosen draft and clicks send. We can't index
      // into $drafts.options[N].text from a string interpolation today, so
      // each branch uses its own typeText path — verbose but no engine work.
      {
        action: 'conditional',
        condition: "$choice === 'Send #1'",
        onTrue: [
          { action: 'find', selector: 'messageInput', var: 'input' },
          { action: 'click', element: '$input', required: true },
          { action: 'wait', ms: 200 },
          { action: 'typeText', selector: 'messageInput', text: '$drafts.options[0].text' },
          { action: 'wait', ms: 500 },
          { action: 'find', selector: 'sendMessageButton', var: 'sendBtn' },
          { action: 'click', element: '$sendBtn', required: true },
          { action: 'setVar', var: 'processedCount', value: 1 },
          { action: 'log', message: 'Reply sent.' },
          {
            action: 'storeData',
            collection: 'outreach',
            data: [{ threadUrl: '$pageUrl', tone: '$drafts.options[0].tone',
                     text: '$drafts.options[0].text', action: 'reply_sent' }]
          }
        ]
      },
      {
        action: 'conditional',
        condition: "$choice === 'Send #2'",
        onTrue: [
          { action: 'find', selector: 'messageInput', var: 'input' },
          { action: 'click', element: '$input', required: true },
          { action: 'wait', ms: 200 },
          { action: 'typeText', selector: 'messageInput', text: '$drafts.options[1].text' },
          { action: 'wait', ms: 500 },
          { action: 'find', selector: 'sendMessageButton', var: 'sendBtn' },
          { action: 'click', element: '$sendBtn', required: true },
          { action: 'setVar', var: 'processedCount', value: 1 },
          { action: 'log', message: 'Reply sent.' },
          {
            action: 'storeData',
            collection: 'outreach',
            data: [{ threadUrl: '$pageUrl', tone: '$drafts.options[1].tone',
                     text: '$drafts.options[1].text', action: 'reply_sent' }]
          }
        ]
      }
    ]
  },

  // ==================== MARKETING PLAYBOOKS ====================

  'harvest-commenters': {
    id: 'harvest-commenters',
    version: 4,
    name: 'Harvest Post Commenters',
    description: 'Extract everyone who commented on a LinkedIn post into your lead list',
    urlPattern: 'linkedin\\.com/(feed/update|posts)/',
    selectors: 'linkedin.posts',
    buttonLabel: 'Extract Commenters',
    trustLevel: 'auto',
    settings: { maxComments: 100, delayMs: 500 },
    steps: [
      { action: 'setVar', var: 'allCommenters', value: [] },
      { action: 'setVar', var: 'processedCount', value: 0 },
      { action: 'log', message: 'Loading comments...' },

      // Expand all comments
      {
        action: 'loop',
        breakIf: '$stopRequested',
        safetyCap: 200, // a stuck "load more" button can't click forever
        steps: [
          { action: 'find', selector: 'loadMoreComments', var: 'loadMore' },
          {
            action: 'conditional',
            condition: '!$loadMore',
            onTrue: [{ action: 'break' }]
          },
          { action: 'click', element: '$loadMore' },
          { action: 'incrementVar', var: 'loadMoreClicks' },
          { action: 'wait', ms: 1000 }
        ]
      },

      // Extract all commenters
      { action: 'log', message: 'Extracting commenters...' },
      {
        action: 'extractAll',
        var: 'commenters',
        containerSelector: 'commenterContainer',
        fields: {
          name: { childSelector: 'commenterName', attribute: 'textContent' },
          profileUrl: { childSelector: 'commenterProfileLink', attribute: 'href' },
          headline: { childSelector: 'commenterHeadline', attribute: 'textContent' }
        }
      },
      { action: 'setVar', var: 'processedCount', value: '$commenters.length' },
      {
        action: 'storeData',
        collection: 'contacts',
        data: '$commenters',
        mergeKey: 'profileUrl'
      },
      { action: 'log', message: 'Commenters extracted to lead list!' }
    ]
  },

  'ai-draft-post': {
    id: 'ai-draft-post',
    version: 4,
    name: 'AI Draft Post',
    description: 'AI writes a LinkedIn post from your topic or prompt',
    urlPattern: 'linkedin\\.com/feed/',
    selectors: 'linkedin.feed',
    buttonLabel: 'Draft Post with AI',
    trustLevel: 'review',
    settings: { requiresAI: true },
    steps: [
      {
        action: 'prompt',
        var: 'topicChoice',
        title: 'What should the post be about?',
        body: 'Enter a topic, insight, or prompt. AI will draft a LinkedIn-native post.\n\nExamples:\n- "Why we pivoted our pricing model"\n- "3 lessons from our first 100 customers"\n- "Hot take: most SaaS metrics are vanity metrics"',
        inputs: [{ var: 'topic', label: 'Topic', multiline: true, value: '$params.topic' }],
        options: ['Draft It', 'Cancel']
      },
      {
        action: 'conditional',
        condition: "$topicChoice !== 'Draft It' || !$topic",
        onTrue: [],
        onFalse: [
          { action: 'log', message: 'Drafting post...' },
          {
            action: 'aiCall',
            var: 'draft',
            aiType: 'draft_post',
            input: '$topic'
          },
          {
            action: 'prompt',
            var: 'action',
            title: 'Your AI-Drafted Post',
            body: '$draft',
            options: ['Post It', 'Copy to Clipboard', 'Regenerate', 'Cancel']
          },
          {
            action: 'conditional',
            condition: "$action === 'Post It'",
            onTrue: [
              { action: 'find', selector: 'startPostButton', var: 'startBtn' },
              { action: 'click', element: '$startBtn' },
              { action: 'wait', ms: 1000 },
              { action: 'typeText', selector: 'postComposer', text: '$draft.text', scope: 'modal' },
              { action: 'wait', ms: 500 },
              {
                action: 'prompt',
                var: 'confirmPost',
                title: 'Ready to publish?',
                body: 'The post is in the composer. Review it and click Publish, or edit first.',
                options: ['Publish Now', 'I\'ll Edit First']
              },
              {
                action: 'conditional',
                condition: "$confirmPost === 'Publish Now'",
                onTrue: [
                  { action: 'find', selector: 'postSubmitButton', var: 'postBtn', scope: 'modal' },
                  { action: 'click', element: '$postBtn', required: true },
                  { action: 'setVar', var: 'processedCount', value: 1 },
                  { action: 'log', message: 'Post published!' },
                  {
                    action: 'storeData',
                    collection: 'outreach',
                    data: [{ action: 'post_published', details: '$topic' }]
                  }
                ]
              }
            ]
          }
        ]
      }
    ]
  },

  'ai-comment': {
    id: 'ai-comment',
    version: 3,
    name: 'AI Comment on Posts',
    description: 'AI writes substantive comments on posts in your feed',
    urlPattern: 'linkedin\\.com/feed/',
    selectors: 'linkedin.feed',
    buttonLabel: 'AI Engage Feed',
    trustLevel: 'review',
    settings: { requiresAI: true, maxPosts: 5, delayMs: 3000 },
    steps: [
      { action: 'setVar', var: 'processedCount', value: 0 },
      { action: 'setVar', var: 'skippedCount', value: 0 },
      { action: 'log', message: 'Scanning feed posts...' },

      { action: 'findAll', selector: 'feedPost', var: 'posts' },
      {
        action: 'forEach',
        items: '$posts',
        itemVar: 'post',
        breakIf: '$stopRequested || $processedCount >= $settings.maxPosts',
        steps: [
          // Extract post content
          {
            action: 'extract',
            var: 'postData',
            scopeElement: '$post',
            selectors: {
              author: { selector: 'postAuthor', attribute: 'textContent' },
              text: { selector: 'postText', attribute: 'textContent' }
            }
          },
          {
            action: 'conditional',
            condition: '$postData.text',
            onTrue: [
              // AI draft a comment
              {
                action: 'aiCall',
                var: 'comment',
                aiType: 'draft_comment',
                input: '$postData'
              },
              {
                action: 'prompt',
                var: 'approval',
                title: 'Post this comment?',
                body: '$comment.text',
                options: ['Comment', 'Skip']
              },
              {
                action: 'conditional',
                condition: "$approval === 'Comment'",
                onTrue: [
                  // Click comment button on this post
                  { action: 'find', selector: 'commentButton', var: 'cmtBtn', scopeElement: '$post' },
                  { action: 'click', element: '$cmtBtn', required: true },
                  { action: 'wait', ms: 800 },
                  // Everything scoped to this post, so the comment can't land on another one.
                  { action: 'typeText', selector: 'commentInput', text: '$comment.text', scopeElement: '$post' },
                  { action: 'wait', ms: 500 },
                  { action: 'find', selector: 'commentSubmit', var: 'submitBtn', scopeElement: '$post' },
                  { action: 'click', element: '$submitBtn', required: true },
                  { action: 'incrementVar', var: 'processedCount' },
                  { action: 'log', message: 'Comment posted!' },
                  { action: 'wait', ms: '$settings.delayMs' }
                ],
                onFalse: [
                  { action: 'incrementVar', var: 'skippedCount' }
                ]
              }
            ]
          }
        ]
      }
    ]
  },

  'track-posts': {
    id: 'track-posts',
    version: 2,
    name: 'Track My Posts',
    description: 'Capture engagement stats from your recent LinkedIn posts',
    urlPattern: 'linkedin\\.com/in/',
    selectors: 'linkedin.profile',
    buttonLabel: 'Track Posts',
    trustLevel: 'auto',
    settings: {},
    steps: [
      { action: 'setVar', var: 'processedCount', value: 0 },
      { action: 'log', message: 'Scrolling to recent activity...' },
      { action: 'scroll', direction: 'bottom' },
      { action: 'wait', ms: 1500 },
      { action: 'scroll', direction: 'bottom' },
      { action: 'wait', ms: 1500 },
      {
        action: 'extractAll',
        var: 'posts',
        containerSelector: 'recentPost',
        fields: {
          text: { childSelector: 'postText', attribute: 'textContent' },
          stats: { childSelector: 'postStats', attribute: 'textContent' }
        }
      },
      { action: 'setVar', var: 'processedCount', value: '$posts.length' },
      {
        action: 'storeData',
        collection: 'outreach',
        data: [{ action: 'posts_tracked', posts: '$posts' }]
      },
      {
        action: 'prompt',
        var: 'done',
        title: 'Post Performance',
        body: '$posts',
        options: ['Done']
      }
    ]
  },

  // ==================== ACCELERATOR PLAYBOOKS ====================

  'cohort-engage': {
    id: 'cohort-engage',
    version: 2,
    name: 'Cohort Engagement Pod',
    description: 'Like + AI-comment on recent posts from your accelerator cohort',
    urlPattern: 'linkedin\\.com/',
    selectors: 'linkedin.profile',
    buttonLabel: null,
    trustLevel: 'review',
    settings: {
      requiresAI: true,
      delayMs: 3000,
      likesPerMember: 2
    },
    steps: [
      { action: 'setVar', var: 'processedCount', value: 0 },
      {
        action: 'prompt',
        var: 'confirm',
        title: 'Cohort Engagement Pod',
        body: 'This will visit each cohort member\'s profile, like their recent posts, and leave an AI-drafted comment.\n\nMake sure your cohort list is configured in Settings.\n\nThe algorithm rewards early engagement — run this within 30 min of cohort members posting.',
        options: ['Start', 'Cancel']
      },
      {
        action: 'conditional',
        condition: "$confirm === 'Start'",
        onTrue: [
          { action: 'log', message: 'Cohort engagement pod active. Configure cohort in Settings > Accelerator.' }
        ]
      }
    ]
  },

  'cohort-repost': {
    id: 'cohort-repost',
    version: 4,
    name: 'Mega-Post Repost',
    description: 'Repost a cohort member\'s top post to amplify their reach',
    urlPattern: 'linkedin\\.com/feed/',
    selectors: 'linkedin.feed',
    buttonLabel: 'Repost This',
    trustLevel: 'review',
    settings: {},
    steps: [
      // Find the first visible repost button
      { action: 'findAll', selector: 'feedPost', var: 'posts' },
      {
        action: 'conditional',
        condition: '$posts.length > 0',
        onTrue: [
          {
            action: 'extract',
            var: 'postInfo',
            scopeElement: '$posts.0',
            selectors: {
              author: { selector: 'postAuthor', attribute: 'textContent' },
              text: { selector: 'postText', attribute: 'textContent' }
            }
          },
          {
            action: 'prompt',
            var: 'confirm',
            title: "$postInfo.author + ': repost this post?'",
            body: 'This will repost the top post in your feed to amplify a cohort member\'s reach.',
            options: ['Repost', 'Cancel']
          },
          {
            action: 'conditional',
            condition: "$confirm === 'Repost'",
            onTrue: [
              { action: 'find', selector: 'repostButton', var: 'repostBtn', scopeElement: '$posts.0' },
              { action: 'click', element: '$repostBtn', required: true },
              { action: 'wait', ms: 500 },
              { action: 'find', selector: 'repostNow', var: 'repostNowBtn' },
              { action: 'click', element: '$repostNowBtn', required: true },
              { action: 'setVar', var: 'processedCount', value: 1 },
              { action: 'log', message: 'Reposted!' },
              {
                action: 'storeData',
                collection: 'outreach',
                data: [{ action: 'cohort_repost', author: '$postInfo.author' }]
              }
            ]
          }
        ]
      }
    ]
  },

  'pull-unread': {
    id: 'pull-unread',
    version: 3,
    name: 'Pull Unread Messages',
    description: 'Collect the full text of unread conversations (fusenlink unread); marks them unread again',
    urlPattern: 'linkedin\\.com/messaging/',
    selectors: 'linkedin.messaging',
    buttonLabel: 'Pull Unread',
    trustLevel: 'auto',
    // maxConversations: how many conversations from the top of the (unread-
    // filtered) list to look at. keepUnread: opening a thread marks it read
    // on LinkedIn, so mark it unread again afterwards. LinkedIn's menus only
    // render in a visible tab, so the run brings its tab to the front
    // (focusTab) and opens nothing if it can't be made visible.
    // --param dryRun=true only lists the unread conversations.
    settings: { maxConversations: 20, delayMs: 1500, keepUnread: true, focusTab: true, useUnreadFilter: true },
    steps: [
      { action: 'setVar', var: 'processedCount', value: 0 },
      { action: 'setVar', var: 'skippedCount', value: 0 },
      { action: 'setVar', var: 'scanned', value: 0 },
      { action: 'setVar', var: 'restoredUnread', value: 0 },
      { action: 'setVar', var: 'notRestored', value: 0 },
      { action: 'setVar', var: 'unreadNames', value: [] },
      { action: 'setVar', var: 'filterTurnedOn', value: false },
      {
        action: 'conditional',
        condition: '!$params.dryRun',
        onTrue: [
          { action: 'ensureVisible', focus: '$settings.focusTab', var: 'visible' },
          {
            action: 'conditional',
            condition: '!$visible',
            onTrue: [
              { action: 'log', message: 'The LinkedIn tab is not visible, so nothing was opened (menus only work in a visible tab).' },
              { action: 'break' }
            ]
          }
        ]
      },
      {
        action: 'conditional',
        condition: '$settings.useUnreadFilter',
        onTrue: [
          // Only switch the filter on if the user hadn't already.
          { action: 'find', selector: 'unreadFilterSelected', var: 'filterWasOn' },
          {
            action: 'conditional',
            condition: '!$filterWasOn',
            onTrue: [
              { action: 'find', selector: 'unreadFilterChip', var: 'chip' },
              { action: 'click', element: '$chip', var: 'filterTurnedOn' },
              { action: 'wait', ms: 2500 }
            ]
          }
        ]
      },
      { action: 'wait', ms: 1500 },
      { action: 'findAll', selector: 'conversationItem', var: 'conversations' },
      { action: 'log', message: "$conversations.length + ' conversations in the list'" },
      {
        action: 'forEach',
        items: '$conversations',
        itemVar: 'conv',
        breakIf: '$stopRequested || $scanned >= $settings.maxConversations',
        steps: [
          { action: 'incrementVar', var: 'scanned' },
          {
            action: 'extract',
            var: 'meta',
            scopeElement: '$conv',
            selectors: {
              name: { selector: 'conversationName', attribute: 'textContent' },
              time: { selector: 'conversationTime', attribute: 'textContent' },
              unread: { selector: 'conversationUnread', attribute: 'textContent' }
            }
          },
          {
            action: 'conditional',
            condition: '$meta.unread',
            onTrue: [
              { action: 'appendArray', var: 'unreadNames', items: ['$meta.name'] },
              {
                action: 'conditional',
                condition: '$params.dryRun',
                onTrue: [{ action: 'log', message: "$meta.name + ' (unread)'" }],
                onFalse: [{ action: 'callSteps', fragment: 'collectThread' }]
              }
            ]
          }
        ]
      },
      {
        action: 'conditional',
        condition: '$filterTurnedOn',
        onTrue: [
          { action: 'find', selector: 'unreadFilterChip', var: 'chipAgain' },
          { action: 'click', element: '$chipAgain' }
        ]
      },
      { action: 'log', message: "$processedCount + ' collected, ' + $restoredUnread + ' marked unread again, ' + $notRestored + ' may still be read'" }
    ],
    fragments: {
      collectThread: {
        version: 2,
        description: 'Open $conv (in a visible tab), wait for its thread to replace the previous one, store the loaded messages, mark it unread again through the thread menu and check it',
        steps: [
          // The user may have switched tabs since the run started.
          { action: 'ensureVisible', focus: '$settings.focusTab', var: 'stillVisible' },
          {
            action: 'conditional',
            condition: '!$stillVisible',
            onTrue: [
              { action: 'log', message: 'The LinkedIn tab stopped being visible; stopping before opening more conversations.' },
              { action: 'break' }
            ]
          },
          // The previous thread stays on screen until the new one renders:
          // wait for the first message element to change, or this would
          // store the previous conversation's messages.
          { action: 'find', selector: 'messageBubble', var: 'previousFirst' },
          { action: 'find', selector: 'conversationLink', scopeElement: '$conv', var: 'link' },
          { action: 'click', element: '$link', var: 'opened' },
          { action: 'setVar', var: 'threadSwitched', value: false },
          {
            action: 'loop',
            breakIf: '$threadSwitched || !$opened',
            safetyCap: 20,
            steps: [
              { action: 'wait', ms: 300 },
              { action: 'find', selector: 'messageBubble', var: 'currentFirst' },
              { action: 'conditional', condition: '$currentFirst && $currentFirst !== $previousFirst', onTrue: [{ action: 'setVar', var: 'threadSwitched', value: true }] }
            ]
          },
          {
            action: 'conditional',
            condition: '$threadSwitched',
            onFalse: [
              { action: 'incrementVar', var: 'skippedCount' },
              { action: 'log', message: "$meta.name + ': thread did not open; skipped'" }
            ],
            onTrue: [
              { action: 'wait', ms: '$settings.delayMs' },
              {
                action: 'extractAll',
                var: 'messages',
                containerSelector: 'messageBubble',
                fields: {
                  sender: { childSelector: 'messageSender', attribute: 'textContent' },
                  text: { childSelector: 'messageText', attribute: 'textContent' }
                }
              },
              {
                action: 'storeData',
                collection: 'unread',
                mergeKey: 'name',
                data: [{ name: '$meta.name', time: '$meta.time', unread: '$meta.unread', messages: '$messages' }]
              },
              { action: 'incrementVar', var: 'processedCount' },
              {
                action: 'conditional',
                condition: '$settings.keepUnread',
                onTrue: [
                  // The open thread's own menu (threadOverflowButton excludes
                  // the card menus); worked live in a visible tab.
                  { action: 'find', selector: 'threadOverflowButton', var: 'threadMenu' },
                  { action: 'click', element: '$threadMenu', var: 'menuOpened' },
                  { action: 'wait', ms: 800 },
                  { action: 'find', selector: 'menuItemMarkUnread', var: 'markUnread' },
                  {
                    action: 'conditional',
                    condition: '$markUnread',
                    onTrue: [
                      { action: 'click', element: '$markUnread' },
                      { action: 'wait', ms: 1000 },
                      // Check the card shows unread again (when it's still in the list).
                      { action: 'extract', var: 'after', scopeElement: '$conv', selectors: { unread: { selector: 'conversationUnread', attribute: 'textContent' } } },
                      {
                        action: 'conditional',
                        condition: '$after.unread || !$conv.isConnected',
                        onTrue: [{ action: 'incrementVar', var: 'restoredUnread' }],
                        onFalse: [
                          { action: 'incrementVar', var: 'notRestored' },
                          { action: 'log', message: "$meta.name + ': clicked Mark as unread but it still shows read'" }
                        ]
                      }
                    ],
                    onFalse: [
                      { action: 'dismissDropdown' },
                      { action: 'incrementVar', var: 'notRestored' },
                      { action: 'log', message: "$meta.name + ': no Mark as unread option; it stays read'" }
                    ]
                  }
                ]
              }
            ]
          }
        ]
      }
    }
  },

  'message-person': {
    id: 'message-person',
    version: 1,
    name: 'Message Someone',
    description: 'Find a connection by name and message them: write it yourself or have AI draft it',
    urlPattern: 'linkedin\\.com/messaging/',
    selectors: 'linkedin.messaging',
    buttonLabel: 'Message Someone',
    // Nothing is sent without the explicit Send in the final review prompt.
    trustLevel: 'auto',
    settings: { delayMs: 500 },
    steps: [
      {
        action: 'prompt',
        var: 'mode',
        title: 'Message someone',
        body: 'Who do you want to message? Use their name as it appears on LinkedIn (1st-degree connections).',
        inputs: [{ var: 'person', label: 'Name', placeholder: 'e.g. Jane Doe', value: '$params.person' }],
        options: ['Write it myself', 'Draft with AI', 'Cancel']
      },
      {
        action: 'conditional',
        condition: "$mode === 'Cancel' || !$mode || !$person",
        onTrue: [{ action: 'break' }]
      },
      { action: 'callSteps', fragment: 'openCompose' },
      { action: 'callSteps', fragment: 'addRecipient', with: { query: '$person' }, var: 'recipient' },
      { action: 'setVar', var: 'draftText', value: '$params.message' },
      {
        action: 'conditional',
        condition: "$mode === 'Draft with AI'",
        onTrue: [
          {
            action: 'prompt',
            var: 'contextChoice',
            title: 'What should the message say?',
            body: '$recipient',
            inputs: [{ var: 'context', label: 'What you want to say (a line or two)', multiline: true, value: '$params.context' }],
            options: ['Draft', 'Cancel']
          },
          {
            action: 'conditional',
            condition: "$contextChoice !== 'Draft' || !$context",
            onTrue: [{ action: 'break' }]
          },
          { action: 'aiCall', var: 'draft', aiType: 'draft_message', input: { recipient: '$recipient', context: '$context' } },
          { action: 'setVar', var: 'draftText', value: '$draft.text' }
        ]
      },
      {
        action: 'callSteps',
        fragment: 'reviewAndSend',
        with: { to: '$recipient', draft: '$draftText', logAction: 'message_sent', logName: '$person' }
      }
    ]
  },

  'intro-two': {
    id: 'intro-two',
    version: 1,
    name: 'Introduce Two People',
    description: 'Start a group message introducing two of your connections: write it yourself or have AI draft it',
    urlPattern: 'linkedin\\.com/messaging/',
    selectors: 'linkedin.messaging',
    buttonLabel: 'Intro Two People',
    // Nothing is sent without the explicit Send in the final review prompt.
    trustLevel: 'auto',
    settings: { delayMs: 500 },
    steps: [
      {
        action: 'prompt',
        var: 'mode',
        title: 'Introduce two people',
        body: 'Both must be your 1st-degree connections. Use their names as they appear on LinkedIn.',
        inputs: [
          { var: 'person1', label: 'First person', placeholder: 'e.g. Jane Doe', value: '$params.person1' },
          { var: 'person2', label: 'Second person', placeholder: 'e.g. Sam Lee', value: '$params.person2' }
        ],
        options: ['Write it myself', 'Draft with AI', 'Cancel']
      },
      {
        action: 'conditional',
        condition: "$mode === 'Cancel' || !$mode || !$person1 || !$person2",
        onTrue: [{ action: 'break' }]
      },
      { action: 'callSteps', fragment: 'openCompose' },
      { action: 'callSteps', fragment: 'addRecipient', with: { query: '$person1' }, var: 'recipient1' },
      { action: 'callSteps', fragment: 'addRecipient', with: { query: '$person2' }, var: 'recipient2' },
      { action: 'setVar', var: 'draftText', value: '$params.message' },
      {
        action: 'conditional',
        condition: "$mode === 'Draft with AI'",
        onTrue: [
          {
            action: 'prompt',
            var: 'contextChoice',
            title: 'Why should they meet?',
            body: "$recipient1 + '  and  ' + $recipient2",
            inputs: [{ var: 'context', label: 'How you know them and why they should talk', multiline: true, value: '$params.context' }],
            options: ['Draft', 'Cancel']
          },
          {
            action: 'conditional',
            condition: "$contextChoice !== 'Draft' || !$context",
            onTrue: [{ action: 'break' }]
          },
          {
            action: 'aiCall',
            var: 'draft',
            aiType: 'draft_intro',
            input: { person1: '$recipient1', person2: '$recipient2', context: '$context' }
          },
          { action: 'setVar', var: 'draftText', value: '$draft.text' }
        ]
      },
      {
        action: 'callSteps',
        fragment: 'reviewAndSend',
        with: {
          to: "$recipient1 + ' & ' + $recipient2",
          draft: '$draftText',
          logAction: 'intro_sent',
          logName: "$person1 + ' & ' + $person2"
        }
      }
    ]
  },
  'reply-unread': {
    id: 'reply-unread',
    version: 7,
    name: 'Reply to Unread',
    description: 'Go through unread conversations: AI drafts up to 5 replies with a confidence each; pick, edit or write your own, then Send, Skip or Label as Jobs. Learns from your choices (fusenlink replies)',
    urlPattern: 'linkedin\\.com/messaging/',
    selectors: 'linkedin.messaging',
    buttonLabel: 'Reply to Unread',
    // Nothing is sent without your Send click in the dialog, so the run
    // itself is 'auto'. A skipped conversation is marked unread again.
    trustLevel: 'auto',
    // maxConversations: how many unread conversations to go through.
    // useUnreadFilter: switch LinkedIn's Unread filter on for the run (off
    // again afterwards). focusTab: LinkedIn's menus need a visible tab.
    // autoLabelJobsAt: a conversation the AI is at least this sure is a job
    // request is labeled Jobs (and left unread) without a dialog; 0 = never.
    // autoStarAt: a conversation the AI rates at least this likely to be one
    // the user would star (their pattern: GT/college founders, people who
    // met them, old colleagues, warm intros) is starred before the dialog.
    settings: { maxConversations: 10, delayMs: 1500, focusTab: true, useUnreadFilter: true, requiresAI: true, autoLabelJobsAt: 0.85, autoStarAt: 0.8 },
    steps: [
      { action: 'setVar', var: 'processedCount', value: 0 },
      { action: 'setVar', var: 'skippedCount', value: 0 },
      { action: 'setVar', var: 'handled', value: 0 },
      { action: 'setVar', var: 'labeledCount', value: 0 },
      { action: 'setVar', var: 'autoLabeledCount', value: 0 },
      { action: 'setVar', var: 'starredCount', value: 0 },
      // Index of the next conversation to look at. A reply drops out of the
      // Unread list; a skipped one stays, so it is passed over.
      { action: 'setVar', var: 'passOver', value: 0 },
      { action: 'setVar', var: 'stopAll', value: false },
      { action: 'setVar', var: 'filterOn', value: false },
      { action: 'setVar', var: 'filterTurnedOn', value: false },
      { action: 'ensureVisible', focus: '$settings.focusTab', var: 'visible' },
      {
        action: 'conditional',
        condition: '!$visible',
        onTrue: [
          { action: 'log', message: 'The LinkedIn tab is not visible, so nothing was opened.' },
          { action: 'break' }
        ]
      },
      {
        action: 'conditional',
        condition: '$settings.useUnreadFilter',
        onTrue: [
          { action: 'find', selector: 'unreadFilterSelected', var: 'filterWasOn' },
          {
            action: 'conditional',
            condition: '$filterWasOn',
            onTrue: [{ action: 'setVar', var: 'filterOn', value: true }],
            onFalse: [
              { action: 'find', selector: 'unreadFilterChip', var: 'chip' },
              { action: 'click', element: '$chip', var: 'filterTurnedOn' },
              { action: 'setVar', var: 'filterOn', value: '$filterTurnedOn' },
              { action: 'wait', ms: 2500 }
            ]
          }
        ]
      },
      { action: 'wait', ms: 1500 },
      {
        action: 'loop',
        breakIf: '$stopRequested || $stopAll || $handled >= $settings.maxConversations',
        safetyCap: 60,
        steps: [
          // Re-read the list each time: replies leave it, new messages join.
          { action: 'findAll', selector: 'conversationItem', var: 'convs' },
          {
            action: 'conditional',
            condition: '$passOver >= $convs.length',
            onTrue: [
              { action: 'log', message: 'No more unread conversations.' },
              { action: 'break' }
            ]
          },
          { action: 'setVar', var: 'conv', value: '$convs[$passOver]' },
          {
            action: 'extract',
            var: 'meta',
            scopeElement: '$conv',
            selectors: {
              name: { selector: 'conversationName', attribute: 'textContent' },
              time: { selector: 'conversationTime', attribute: 'textContent' },
              unread: { selector: 'conversationUnread', attribute: 'textContent' }
            }
          },
          {
            action: 'conditional',
            condition: '$meta.unread && $meta.name',
            onTrue: [
              { action: 'incrementVar', var: 'handled' },
              { action: 'callSteps', fragment: 'replyToThread' }
            ],
            onFalse: [{ action: 'incrementVar', var: 'passOver' }]
          }
        ]
      },
      {
        action: 'conditional',
        condition: '$filterTurnedOn',
        onTrue: [
          { action: 'find', selector: 'unreadFilterChip', var: 'chipAgain' },
          { action: 'click', element: '$chipAgain' }
        ]
      },
      { action: 'log', message: "$processedCount + ' replies sent, ' + $starredCount + ' starred, ' + $labeledCount + ' labeled Jobs (' + $autoLabeledCount + ' automatically), ' + $skippedCount + ' left unread'" }
    ],
    fragments: {
      replyToThread: {
        version: 1,
        description: 'Open $conv, draft reply options for it, and Send, Skip (mark unread again) or Stop as the user chooses',
        steps: [
          { action: 'ensureVisible', focus: '$settings.focusTab', var: 'stillVisible' },
          {
            action: 'conditional',
            condition: '!$stillVisible',
            onTrue: [
              { action: 'log', message: 'The LinkedIn tab stopped being visible; stopping.' },
              { action: 'setVar', var: 'stopAll', value: true },
              { action: 'break' }
            ]
          },
          // Wait for the thread to replace the previous one (as in pull-unread).
          { action: 'find', selector: 'messageBubble', var: 'previousFirst' },
          { action: 'find', selector: 'conversationLink', scopeElement: '$conv', var: 'link' },
          { action: 'click', element: '$link', var: 'opened' },
          { action: 'setVar', var: 'threadSwitched', value: false },
          {
            action: 'loop',
            breakIf: '$threadSwitched || !$opened',
            safetyCap: 20,
            steps: [
              { action: 'wait', ms: 300 },
              { action: 'find', selector: 'messageBubble', var: 'currentFirst' },
              { action: 'conditional', condition: '$currentFirst && $currentFirst !== $previousFirst', onTrue: [{ action: 'setVar', var: 'threadSwitched', value: true }] }
            ]
          },
          { action: 'wait', ms: '$settings.delayMs' },
          { action: 'find', selector: 'threadMessageInput', var: 'box' },
          { action: 'extract', var: 'head', selectors: { title: { selector: 'threadTitle', attribute: 'textContent' } } },
          {
            action: 'conditional',
            // No reply box (sponsored InMail, closed thread), or the open
            // thread isn't this conversation: don't draft, leave it unread.
            condition: '!$threadSwitched || !$box || $head.title !== $meta.name',
            onTrue: [
              { action: 'log', message: "$meta.name + ': no reply box here (sponsored or closed), or the thread did not open; left unread'" },
              { action: 'conditional', condition: '$threadSwitched', onTrue: [{ action: 'callSteps', fragment: 'keepUnread' }] },
              { action: 'incrementVar', var: 'skippedCount' },
              { action: 'incrementVar', var: 'passOver' }
            ],
            onFalse: [
              {
                action: 'extractAll',
                var: 'messages',
                containerSelector: 'messageBubble',
                fields: {
                  sender: { childSelector: 'messageSender', attribute: 'textContent' },
                  text: { childSelector: 'messageText', attribute: 'textContent' }
                }
              },
              { action: 'log', message: "$meta.name + ': drafting replies...'" },
              { action: 'aiCall', var: 'drafts', aiType: 'reply_options', input: { name: '$meta.name', messages: '$messages' }, breakOnError: false },
              {
                action: 'setVar',
                var: 'autoLabel',
                value: "$settings.autoLabelJobsAt > 0 && $drafts.category === 'job_seeker' && $drafts.categoryConfidence >= $settings.autoLabelJobsAt"
              },
              {
                action: 'conditional',
                condition: '$autoLabel',
                onTrue: [
                  { action: 'log', message: "$meta.name + ': job request (' + $drafts.categoryConfidence + '), labeling Jobs'" },
                  { action: 'callSteps', fragment: 'labelJobs' },
                  { action: 'incrementVar', var: 'autoLabeledCount' }
                ],
                onFalse: [
                  { action: 'setVar', var: 'autoStarred', value: false },
                  {
                    action: 'conditional',
                    condition: '$settings.autoStarAt > 0 && $drafts.star >= $settings.autoStarAt',
                    onTrue: [{ action: 'callSteps', fragment: 'starThread' }]
                  },
                  { action: 'callSteps', fragment: 'askUser' }
                ]
              }
            ]
          }
        ]
      },
      askUser: {
        version: 1,
        description: 'Show the reply options for $meta.name and act on the choice: Send, Skip, Label as Jobs or Stop',
        steps: [
              {
                action: 'prompt',
                var: 'decision',
                // One line: "Name (3/10) · what they want" (the summary is short).
                title: "$meta.name + ' (' + $handled + '/' + $settings.maxConversations + ')' + ($drafts.summary ? ' · ' + $drafts.summary : '')",
                body: { __type: 'reply-options', name: '$meta.name', category: '$drafts.category', starred: '$autoStarred', noReply: '$drafts.noReply', messages: '$messages', options: '$drafts.options', error: '$drafts.error' },
                inputs: [
                  { var: 'replyText', label: 'Your reply (edit before sending)', value: '$drafts.options[0].text', multiline: true },
                  { var: 'replyChoice', hidden: true, value: '0' }
                ],
                options: ['Send', 'Skip', 'Label as Jobs', 'Stop']
              },
              {
                action: 'conditional',
                condition: "$decision === 'Send' && $replyText",
                onTrue: [{ action: 'callSteps', fragment: 'sendReply' }],
                onFalse: [{
                  action: 'conditional',
                  condition: "$decision === 'Label as Jobs'",
                  onTrue: [{ action: 'callSteps', fragment: 'labelJobs' }],
                  onFalse: [
                  // Skip teaches the coach "no reply wanted"; Stop or Escape doesn't.
                  {
                    action: 'conditional',
                    condition: "$decision === 'Skip'",
                    onTrue: [{ action: 'storeData', collection: 'replyFeedback', data: [{ name: '$meta.name', choice: 'skip', options: '$drafts.options', messages: '$drafts.recent', summary: '$drafts.summary' }] }]
                  },
                  { action: 'callSteps', fragment: 'keepUnread' },
                  { action: 'incrementVar', var: 'skippedCount' },
                  { action: 'incrementVar', var: 'passOver' },
                  {
                    action: 'conditional',
                    condition: "$decision !== 'Skip' && $decision !== 'Send'",
                    onTrue: [
                      { action: 'setVar', var: 'stopAll', value: true },
                      { action: 'break' }
                    ]
                  }
                  ]
                }]
              }
        ]
      },
      sendReply: {
        version: 1,
        description: 'Type $replyText into the open thread and send it, after checking the thread is still $meta.name; record the decision',
        steps: [
          { action: 'extract', var: 'head', selectors: { title: { selector: 'threadTitle', attribute: 'textContent' } } },
          {
            action: 'conditional',
            condition: '$head.title !== $meta.name',
            onTrue: [
              { action: 'log', message: "$meta.name + ': not sent, the open conversation is ' + $head.title" },
              { action: 'incrementVar', var: 'skippedCount' },
              { action: 'incrementVar', var: 'passOver' }
            ],
            onFalse: [
              { action: 'find', selector: 'threadMessageInput', var: 'box' },
              { action: 'click', element: '$box', required: true },
              { action: 'wait', ms: 200 },
              { action: 'typeText', selector: 'threadMessageInput', text: '$replyText' },
              { action: 'wait', ms: 500 },
              { action: 'find', selector: 'threadSendButton', var: 'sendBtn' },
              { action: 'click', element: '$sendBtn', var: 'sent', required: true },
              {
                action: 'conditional',
                condition: '$sent',
                onTrue: [
                  { action: 'incrementVar', var: 'processedCount' },
                  { action: 'log', message: "$meta.name + ': reply sent'" },
                  { action: 'storeData', collection: 'replyFeedback', data: [{ name: '$meta.name', choice: '$replyChoice', sent: '$replyText', autoStarred: '$autoStarred', options: '$drafts.options', messages: '$drafts.recent', summary: '$drafts.summary' }] },
                  { action: 'storeData', collection: 'outreach', data: [{ name: '$meta.name', text: '$replyText', action: 'reply_sent' }] },
                  // Without the Unread filter the answered thread moves to the
                  // top of the list, shifting the rest down by one.
                  { action: 'conditional', condition: '!$filterOn', onTrue: [{ action: 'incrementVar', var: 'passOver' }] },
                  { action: 'wait', ms: 2500 }
                ],
                onFalse: [
                  { action: 'log', message: "$meta.name + ': could not press Send; your text is in the message box'" },
                  { action: 'setVar', var: 'stopAll', value: true },
                  { action: 'break' }
                ]
              }
            ]
          }
        ]
      },

    }
  },
  'harvest-replies': {
    id: 'harvest-replies',
    version: 2,
    name: 'Harvest Past Replies',
    description: 'Read your recent conversations and save each thread, to learn how you reply to each kind of message. Opens only already-read ones (unread ones: the list preview only). --param filter=starred for starred conversations. Changes nothing on LinkedIn',
    urlPattern: 'linkedin\\.com/messaging/',
    selectors: 'linkedin.messaging',
    buttonLabel: 'Harvest Past Replies',
    // Read-only: opens conversations that are already read (opening an
    // unread one would mark it read), never types or clicks a menu.
    trustLevel: 'auto',
    settings: { maxConversations: 200, delayMs: 800, focusTab: true },
    steps: [
      { action: 'setVar', var: 'processedCount', value: 0 },
      { action: 'setVar', var: 'i', value: 0 },
      { action: 'setVar', var: 'skippedUnread', value: 0 },
      { action: 'setVar', var: 'unnamed', value: 0 },
      { action: 'setVar', var: 'filterTurnedOff', value: false },
      { action: 'setVar', var: 'starredMode', value: "$params.filter === 'starred'" },
      { action: 'setVar', var: 'starredTurnedOn', value: false },
      { action: 'setVar', var: 'previews', value: 0 },
      { action: 'ensureVisible', focus: '$settings.focusTab', var: 'visible' },
      {
        action: 'conditional',
        condition: '!$visible',
        onTrue: [
          { action: 'log', message: 'The LinkedIn tab is not visible, so nothing was read.' },
          { action: 'break' }
        ]
      },
      // All conversations, not just unread ones: switch the Unread filter
      // off for the run if it's on (and back on afterwards).
      { action: 'find', selector: 'unreadFilterSelected', var: 'filterWasOn' },
      {
        action: 'conditional',
        condition: '$filterWasOn',
        onTrue: [
          { action: 'click', element: '$filterWasOn', var: 'filterTurnedOff' },
          { action: 'wait', ms: 2500 }
        ]
      },
      {
        action: 'conditional',
        condition: '$starredMode',
        onTrue: [
          { action: 'find', selector: 'starredFilterSelected', var: 'starredWasOn' },
          {
            action: 'conditional',
            condition: '!$starredWasOn',
            onTrue: [
              { action: 'find', selector: 'starredFilterChip', var: 'starChip' },
              { action: 'click', element: '$starChip', var: 'starredTurnedOn' },
              { action: 'wait', ms: 2500 }
            ]
          },
          {
            action: 'conditional',
            condition: '!$starredWasOn && !$starredTurnedOn',
            onTrue: [
              { action: 'log', message: 'No Starred filter on this page; nothing was read.' },
              { action: 'break' }
            ]
          }
        ]
      },
      { action: 'wait', ms: 1500 },
      {
        action: 'loop',
        breakIf: '$stopRequested || $i >= $settings.maxConversations',
        safetyCap: 400,
        steps: [
          { action: 'findAll', selector: 'conversationItem', var: 'convs' },
          {
            action: 'conditional',
            condition: '$i >= $convs.length',
            onTrue: [
              // Load more: LinkedIn adds conversations as the list scrolls.
              { action: 'scrollIntoView', element: '$convs[$convs.length - 1]' },
              { action: 'wait', ms: 2500 },
              { action: 'findAll', selector: 'conversationItem', var: 'convs' },
              {
                action: 'conditional',
                condition: '$i >= $convs.length',
                onTrue: [
                  { action: 'log', message: "$i + ' conversations: the end of the list'" },
                  { action: 'break' }
                ]
              }
            ]
          },
          { action: 'setVar', var: 'conv', value: '$convs[$i]' },
          { action: 'scrollIntoView', element: '$conv' },
          { action: 'wait', ms: 300 },
          {
            action: 'extract',
            var: 'meta',
            scopeElement: '$conv',
            selectors: {
              name: { selector: 'conversationName', attribute: 'textContent' },
              time: { selector: 'conversationTime', attribute: 'textContent' },
              unread: { selector: 'conversationUnread', attribute: 'textContent' },
              preview: { selector: 'conversationPreview', attribute: 'textContent' }
            }
          },
          {
            action: 'conditional',
            condition: '$meta.unread',
            // Opening it would mark it read and tell the sender it was seen:
            // keep only what the list shows.
            onTrue: [
              { action: 'incrementVar', var: 'skippedUnread' },
              {
                action: 'conditional',
                condition: '$meta.name',
                onTrue: [
                  { action: 'callSteps', fragment: 'store', with: { record: { name: '$meta.name', time: '$meta.time', preview: '$meta.preview', unread: true } } },
                  { action: 'incrementVar', var: 'previews' }
                ]
              }
            ],
            onFalse: [{
              action: 'conditional',
              condition: '$meta.name',
              onTrue: [{ action: 'callSteps', fragment: 'saveThread' }],
              onFalse: [{ action: 'incrementVar', var: 'unnamed' }]
            }]
          },
          { action: 'incrementVar', var: 'i' }
        ]
      },
      {
        action: 'conditional',
        condition: '$starredTurnedOn',
        onTrue: [
          { action: 'find', selector: 'starredFilterChip', var: 'starAgain' },
          { action: 'click', element: '$starAgain' },
          { action: 'wait', ms: 1500 }
        ]
      },
      {
        action: 'conditional',
        condition: '$filterTurnedOff',
        onTrue: [
          { action: 'find', selector: 'unreadFilterChip', var: 'chipAgain' },
          { action: 'click', element: '$chipAgain' }
        ]
      },
      { action: 'log', message: "$processedCount + ' threads saved; ' + $skippedUnread + ' unread left unopened (' + $previews + ' previews saved), ' + $unnamed + ' without a name'" }
    ],
    fragments: {
      store: {
        version: 1,
        description: 'Save $args.record to replyHistory, marked starred: true in starred mode (merged by name, so a plain run never clears it)',
        steps: [
          {
            action: 'conditional',
            condition: '$starredMode',
            onTrue: [{ action: 'storeData', collection: 'replyHistory', mergeKey: 'name', data: [{ name: '$args.record.name', time: '$args.record.time', preview: '$args.record.preview', unread: '$args.record.unread', messages: '$args.record.messages', starred: true }] }],
            onFalse: [{ action: 'storeData', collection: 'replyHistory', mergeKey: 'name', data: ['$args.record'] }]
          }
        ]
      },
      saveThread: {
        version: 1,
        description: 'Open the (already read) conversation $conv, wait for its thread, and save it to replyHistory',
        steps: [
          { action: 'find', selector: 'messageBubble', var: 'previousFirst' },
          { action: 'find', selector: 'conversationLink', scopeElement: '$conv', var: 'link' },
          { action: 'click', element: '$link', var: 'opened' },
          { action: 'setVar', var: 'threadSwitched', value: false },
          {
            action: 'loop',
            breakIf: '$threadSwitched || !$opened',
            safetyCap: 20,
            steps: [
              { action: 'wait', ms: 300 },
              { action: 'find', selector: 'messageBubble', var: 'currentFirst' },
              { action: 'conditional', condition: '$currentFirst && $currentFirst !== $previousFirst', onTrue: [{ action: 'setVar', var: 'threadSwitched', value: true }] }
            ]
          },
          {
            action: 'conditional',
            condition: '$threadSwitched',
            onFalse: [{ action: 'log', message: "$meta.name + ': thread did not open; skipped'" }],
            onTrue: [
              { action: 'wait', ms: '$settings.delayMs' },
              {
                action: 'extractAll',
                var: 'messages',
                containerSelector: 'messageBubble',
                fields: {
                  sender: { childSelector: 'messageSender', attribute: 'textContent' },
                  text: { childSelector: 'messageText', attribute: 'textContent' }
                }
              },
              { action: 'callSteps', fragment: 'store', with: { record: { name: '$meta.name', time: '$meta.time', preview: '$meta.preview', messages: '$messages' } } },
              { action: 'incrementVar', var: 'processedCount' },
              { action: 'updateProgress', processed: '$processedCount', total: '$settings.maxConversations' }
            ]
          }
        ]
      }
    }
  },
  'prepare-replies': {
    id: 'prepare-replies',
    version: 4,
    name: 'Prepare Replies',
    description: 'Draft replies for unread conversations ahead of time for the Review Queue: opens each (the sender sees it as seen), drafts, auto-labels job requests and auto-stars, then marks it unread again. Sends nothing',
    urlPattern: 'linkedin\\.com/messaging/',
    selectors: 'linkedin.messaging',
    buttonLabel: 'Prepare Replies',
    trustLevel: 'auto',
    settings: { maxConversations: 30, delayMs: 1200, focusTab: true, useUnreadFilter: true, requiresAI: true, autoLabelJobsAt: 0.85, autoStarAt: 0.8 },
    steps: [
      { action: 'setVar', var: 'processedCount', value: 0 },
      { action: 'setVar', var: 'skippedCount', value: 0 },
      { action: 'setVar', var: 'handled', value: 0 },
      { action: 'setVar', var: 'passOver', value: 0 },
      { action: 'setVar', var: 'stopAll', value: false },
      { action: 'setVar', var: 'labeledCount', value: 0 },
      { action: 'setVar', var: 'autoLabeledCount', value: 0 },
      { action: 'setVar', var: 'autoArchivedCount', value: 0 },
      { action: 'setVar', var: 'starredCount', value: 0 },
      { action: 'setVar', var: 'filterTurnedOn', value: false },
      { action: 'ensureVisible', focus: '$settings.focusTab', var: 'visible' },
      {
        action: 'conditional',
        condition: '!$visible',
        onTrue: [{ action: 'report', fail: true, code: 'not_visible', quiet: true, message: 'The LinkedIn tab could not be brought to the front, so no replies were prepared.' }]
      },
      {
        action: 'conditional',
        condition: '$settings.useUnreadFilter',
        onTrue: [
          { action: 'find', selector: 'unreadFilterSelected', var: 'filterWasOn' },
          {
            action: 'conditional',
            condition: '!$filterWasOn',
            onTrue: [
              { action: 'find', selector: 'unreadFilterChip', var: 'chip' },
              { action: 'click', element: '$chip', var: 'filterTurnedOn' },
              { action: 'wait', ms: 2500 }
            ]
          }
        ]
      },
      { action: 'wait', ms: 1500 },
      {
        action: 'loop',
        breakIf: '$stopRequested || $stopAll || $handled >= $settings.maxConversations',
        safetyCap: 120,
        steps: [
          { action: 'findAll', selector: 'conversationItem', var: 'convs' },
          {
            action: 'conditional',
            condition: '$passOver >= $convs.length',
            onTrue: [{ action: 'log', message: 'No more unread conversations.' }, { action: 'break' }]
          },
          { action: 'setVar', var: 'conv', value: '$convs[$passOver]' },
          {
            action: 'extract',
            var: 'meta',
            scopeElement: '$conv',
            selectors: {
              name: { selector: 'conversationName', attribute: 'textContent' },
              time: { selector: 'conversationTime', attribute: 'textContent' },
              unread: { selector: 'conversationUnread', attribute: 'textContent' }
            }
          },
          {
            action: 'conditional',
            condition: '$meta.unread && $meta.name',
            onTrue: [
              { action: 'incrementVar', var: 'handled' },
              { action: 'callSteps', fragment: 'prepareThread' }
            ],
            onFalse: [{ action: 'incrementVar', var: 'passOver' }]
          }
        ]
      },
      {
        action: 'conditional',
        condition: '$filterTurnedOn',
        onTrue: [
          { action: 'find', selector: 'unreadFilterChip', var: 'chipAgain' },
          { action: 'click', element: '$chipAgain' }
        ]
      },
      { action: 'log', message: "$processedCount + ' replies prepared for the Review Queue, ' + $autoLabeledCount + ' labeled Jobs, ' + $autoArchivedCount + ' cold pitches archived, ' + $starredCount + ' starred, ' + $skippedCount + ' passed over'" }
    ],
    fragments: {
      prepareThread: {
        version: 1,
        description: 'Open $conv, draft reply options, apply the automatic Jobs label or star, queue it for review and mark it unread again',
        steps: [
          { action: 'ensureVisible', focus: '$settings.focusTab', var: 'stillVisible' },
          {
            action: 'conditional',
            condition: '!$stillVisible',
            onTrue: [
              { action: 'log', message: 'The LinkedIn tab stopped being visible; stopping.' },
              { action: 'setVar', var: 'stopAll', value: true },
              { action: 'break' }
            ]
          },
          { action: 'find', selector: 'messageBubble', var: 'previousFirst' },
          { action: 'find', selector: 'conversationLink', scopeElement: '$conv', var: 'link' },
          { action: 'click', element: '$link', var: 'opened' },
          { action: 'setVar', var: 'threadSwitched', value: false },
          {
            action: 'loop',
            breakIf: '$threadSwitched || !$opened',
            safetyCap: 20,
            steps: [
              { action: 'wait', ms: 300 },
              { action: 'find', selector: 'messageBubble', var: 'currentFirst' },
              { action: 'conditional', condition: '$currentFirst && $currentFirst !== $previousFirst', onTrue: [{ action: 'setVar', var: 'threadSwitched', value: true }] }
            ]
          },
          { action: 'wait', ms: '$settings.delayMs' },
          { action: 'find', selector: 'threadMessageInput', var: 'box' },
          { action: 'extract', var: 'head', selectors: { title: { selector: 'threadTitle', attribute: 'textContent' } } },
          {
            action: 'conditional',
            condition: '!$threadSwitched || !$box || $head.title !== $meta.name',
            onTrue: [
              { action: 'log', message: "$meta.name + ': no reply box here (sponsored or closed), or the thread did not open; left unread'" },
              { action: 'conditional', condition: '$threadSwitched', onTrue: [{ action: 'callSteps', fragment: 'keepUnread' }] },
              { action: 'incrementVar', var: 'skippedCount' },
              { action: 'incrementVar', var: 'passOver' }
            ],
            onFalse: [
              {
                action: 'extractAll',
                var: 'messages',
                containerSelector: 'messageBubble',
                fields: {
                  sender: { childSelector: 'messageSender', attribute: 'textContent' },
                  text: { childSelector: 'messageText', attribute: 'textContent' }
                }
              },
              { action: 'getUrl', var: 'threadUrl' },
              { action: 'log', message: "$meta.name + ': drafting replies...'" },
              { action: 'aiCall', var: 'drafts', aiType: 'reply_options', input: { name: '$meta.name', messages: '$messages' }, breakOnError: false },
              {
                action: 'setVar',
                var: 'autoLabel',
                value: "$settings.autoLabelJobsAt > 0 && $drafts.category === 'job_seeker' && $drafts.categoryConfidence >= $settings.autoLabelJobsAt"
              },
              {
                action: 'conditional',
                condition: '$autoLabel',
                onTrue: [
                  { action: 'callSteps', fragment: 'labelJobs' },
                  { action: 'incrementVar', var: 'autoLabeledCount' }
                ],
                onFalse: [
                  { action: 'setVar', var: 'autoStarred', value: false },
                  {
                    action: 'conditional',
                    condition: '$settings.autoStarAt > 0 && $drafts.star >= $settings.autoStarAt',
                    onTrue: [{ action: 'callSteps', fragment: 'starThread' }]
                  },
                  { action: 'setVar', var: 'queueIt', value: true },
                  {
                    // A cold pitch the owner would never answer (reply profile's
                    // autoArchiveNoReplyAt): archived, listed in the queue as such.
                    action: 'conditional',
                    condition: '$drafts.autoArchive',
                    onTrue: [
                      { action: 'callSteps', fragment: 'archiveThread', var: 'wasArchived' },
                      {
                        action: 'conditional',
                        condition: '$wasArchived',
                        onTrue: [
                          { action: 'log', message: "$meta.name + ': cold pitch, no reply (' + $drafts.categoryConfidence + '), archived'" },
                          {
                            action: 'storeData', collection: 'replyQueue', mergeKey: 'name',
                            data: [{
                              name: '$meta.name', time: '$meta.time', threadUrl: '$threadUrl', status: 'archived', autoArchived: true,
                              summary: '$drafts.summary', category: '$drafts.category', categoryConfidence: '$drafts.categoryConfidence', noReply: true,
                              options: [], recent: '$drafts.recent', messages: '$messages'
                            }]
                          },
                          { action: 'setVar', var: 'queueIt', value: false },
                          { action: 'incrementVar', var: 'autoArchivedCount' },
                          // Archived conversations leave the list; pass over it only if it's still here.
                          { action: 'findAll', selector: 'conversationItem', var: 'convsNow' },
                          { action: 'extract', var: 'here', scopeElement: '$convsNow[$passOver]', selectors: { name: { selector: 'conversationName', attribute: 'textContent' } } },
                          { action: 'conditional', condition: '$here.name === $meta.name', onTrue: [{ action: 'incrementVar', var: 'passOver' }] }
                        ],
                        onFalse: [
                          { action: 'log', message: "$meta.name + ': no Archive option in the menu; queued instead'" }
                        ]
                      }
                    ]
                  },
                  {
                    action: 'conditional',
                    condition: '$queueIt',
                    onTrue: [
                  {
                    action: 'storeData',
                    collection: 'replyQueue',
                    mergeKey: 'name',
                    data: [{
                      name: '$meta.name', time: '$meta.time', threadUrl: '$threadUrl', status: 'pending',
                      summary: '$drafts.summary', category: '$drafts.category', star: '$drafts.star', starred: '$autoStarred', noReply: '$drafts.noReply',
                      options: '$drafts.options', recent: '$drafts.recent', messages: '$messages', error: '$drafts.error'
                    }]
                  },
                  { action: 'incrementVar', var: 'processedCount' },
                  { action: 'callSteps', fragment: 'keepUnread' },
                  { action: 'incrementVar', var: 'passOver' }
                    ]
                  }
                ]
              }
            ]
          }
        ]
      }
    }
  },

  'send-queued-reply': {
    id: 'send-queued-reply',
    version: 1,
    name: 'Send Queued Reply',
    description: 'Internal: send (or archive) one approved Review Queue item in the open thread; run by the background queue worker',
    urlPattern: 'linkedin\\.com/messaging/thread/',
    selectors: 'linkedin.messaging',
    trustLevel: 'auto',
    hidden: true,
    // $params: { name, text, mode: 'send' | 'archive' } from the queue worker
    // (an extension page or the sidecar; never a page script).
    settings: { delayMs: 500, focusTab: true },
    steps: [
      { action: 'ensureVisible', focus: '$settings.focusTab', var: 'visible' },
      {
        action: 'conditional',
        condition: '!$visible',
        onTrue: [{ action: 'report', fail: true, code: 'not_visible', quiet: true, message: 'The LinkedIn tab could not be brought to the front; nothing was sent.' }]
      },
      { action: 'setVar', var: 'titleSeen', value: null },
      {
        action: 'loop',
        breakIf: '$titleSeen',
        safetyCap: 25,
        steps: [
          { action: 'extract', var: 'head', selectors: { title: { selector: 'threadTitle', attribute: 'textContent' } } },
          { action: 'setVar', var: 'titleSeen', value: '$head.title' },
          { action: 'conditional', condition: '!$titleSeen', onTrue: [{ action: 'wait', ms: 400 }] }
        ]
      },
      {
        action: 'conditional',
        // The saved link must still open this person's conversation.
        condition: '$head.title !== $params.name',
        onTrue: [{ action: 'report', fail: true, code: 'wrong_thread', message: "The thread link opened a different conversation (or none), so nothing was done." }]
      },
      {
        action: 'conditional',
        condition: "$params.mode === 'archive'",
        onTrue: [
          { action: 'find', selector: 'threadOverflowButton', var: 'threadMenu' },
          { action: 'click', element: '$threadMenu', required: true },
          { action: 'wait', ms: 800 },
          { action: 'find', selector: 'menuItemArchive', var: 'archiveItem' },
          { action: 'conditional', condition: '!$archiveItem', onTrue: [{ action: 'dismissDropdown' }, { action: 'report', fail: true, code: 'no_archive', message: 'No Archive option in the conversation menu.' }] },
          { action: 'click', element: '$archiveItem', var: 'done', required: true },
          { action: 'setVar', var: 'processedCount', value: 1 },
          { action: 'wait', ms: 1200 }
        ],
        onFalse: [
          { action: 'find', selector: 'threadMessageInput', var: 'box' },
          { action: 'conditional', condition: '!$box', onTrue: [{ action: 'report', fail: true, code: 'no_box', message: 'This conversation has no message box.' }] },
          { action: 'click', element: '$box', required: true },
          { action: 'wait', ms: 200 },
          { action: 'typeText', selector: 'threadMessageInput', text: '$params.text' },
          { action: 'wait', ms: 500 },
          { action: 'find', selector: 'threadSendButton', var: 'sendBtn' },
          { action: 'click', element: '$sendBtn', var: 'sent', required: true },
          { action: 'conditional', condition: '!$sent', onTrue: [{ action: 'report', fail: true, code: 'not_sent', message: 'Send could not be pressed; the text is in the message box.' }] },
          { action: 'setVar', var: 'processedCount', value: 1 },
          { action: 'wait', ms: 1500 }
        ]
      }
    ]
  }
};
