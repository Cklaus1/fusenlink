/**
 * Default step fragments: named, reusable step lists that playbooks invoke
 * with the `callSteps` action. Like playbooks and selectors, fragments are
 * plain data stored in chrome.storage and live-editable
 * (`fusenlink fragments get|push`); each has its own `version` for migration.
 *
 * Fragment shape:
 *   {
 *     version,                // bump to replace the stored copy on upgrade
 *     description,
 *     params: ['name', ...],  // required `with` keys, visible inside as $args.<name>
 *     steps: [...],           // run in the caller's variable scope
 *     returns: '<expr>'       // optional; stored in the calling step's `var`
 *   }
 *
 * Call:  { action: 'callSteps', fragment: 'addRecipient', with: { query: '$person' }, var: 'recipient' }
 *
 * `with` values are resolved in the caller's scope. A `break` inside a
 * fragment breaks the caller's enclosing loop, or ends the run at top level.
 * A playbook may define its own `fragments` map; those take precedence.
 */

export const DEFAULT_FRAGMENTS = {
  stop: {
    version: 1,
    description: 'Tell the user why the run cannot continue, then end it (break)',
    params: ['message'],
    steps: [
      { action: 'prompt', var: 'stopAck', title: "Couldn't continue", body: '$args.message', options: ['OK'] },
      { action: 'break' }
    ]
  },

  openCompose: {
    version: 1,
    description: 'Open LinkedIn\'s "New message" window unless its To field is already showing',
    params: [],
    steps: [
      { action: 'find', selector: 'composeRecipientInput', var: 'composeToInput' },
      {
        action: 'conditional',
        condition: '!$composeToInput',
        onTrue: [
          { action: 'find', selector: 'composeButton', var: 'composeBtn' },
          {
            action: 'conditional',
            condition: '!$composeBtn',
            onTrue: [{ action: 'callSteps', fragment: 'stop', with: { message: 'Could not find LinkedIn\'s "New message" button on this page.' } }]
          },
          { action: 'click', element: '$composeBtn' },
          { action: 'waitForElement', selector: 'composeRecipientInput', maxAttempts: 20, intervalMs: 300, var: 'composeReady' },
          {
            action: 'conditional',
            condition: '!$composeReady',
            onTrue: [{ action: 'callSteps', fragment: 'stop', with: { message: 'The new-message window did not open.' } }]
          }
        ]
      }
    ]
  },

  addRecipient: {
    version: 1,
    description: 'Type a name into the compose To field and pick the first matching connection; returns its display text',
    params: ['query'],
    steps: [
      { action: 'typeText', selector: 'composeRecipientInput', text: '$args.query' },
      { action: 'waitForElement', selector: 'composeTypeaheadResult', maxAttempts: 20, intervalMs: 300, var: 'typeaheadReady' },
      { action: 'find', selector: 'composeTypeaheadResult', var: 'recipientMatch' },
      {
        action: 'conditional',
        condition: '!$recipientMatch',
        onTrue: [{
          action: 'callSteps',
          fragment: 'stop',
          with: { message: "$args.query + ': no matching connection. LinkedIn only lets you message 1st-degree connections this way.'" }
        }]
      },
      { action: 'setVar', var: 'recipientName', value: '$recipientMatch.textContent' },
      { action: 'click', element: '$recipientMatch' },
      { action: 'wait', ms: 800 }
    ],
    returns: '$recipientName'
  },

  reviewAndSend: {
    version: 2,
    description: 'Show an editable final review; on Send, type the message into the open conversation and send it',
    params: ['to', 'draft', 'logAction', 'logName'],
    steps: [
      {
        action: 'prompt',
        var: 'sendChoice',
        title: 'Review before sending',
        body: "$args.to + '  (edit the message below, then Send)'",
        inputs: [{ var: 'message', label: 'Message', multiline: true, value: '$args.draft' }],
        options: ['Send', 'Cancel']
      },
      {
        action: 'conditional',
        condition: "$sendChoice !== 'Send' || !$message",
        onTrue: [{ action: 'log', message: 'Not sent.' }, { action: 'break' }]
      },
      { action: 'waitForElement', selector: 'messageInput', maxAttempts: 10, intervalMs: 300, var: 'messageBoxReady' },
      {
        action: 'conditional',
        condition: '!$messageBoxReady',
        onTrue: [{ action: 'callSteps', fragment: 'stop', with: { message: 'Could not find the message box. Nothing was sent.' } }]
      },
      { action: 'typeText', selector: 'messageInput', text: '$message' },
      { action: 'wait', ms: 500 },
      { action: 'find', selector: 'sendMessageButton', var: 'sendBtn' },
      {
        action: 'conditional',
        condition: '!$sendBtn',
        onTrue: [{ action: 'callSteps', fragment: 'stop', with: { message: 'Could not find the Send button. Your message is typed in the box. Send it manually.' } }]
      },
      { action: 'click', element: '$sendBtn', required: true },
      { action: 'setVar', var: 'processedCount', value: 1 },
      { action: 'storeData', collection: 'outreach', data: [{ action: '$args.logAction', name: '$args.logName', details: '$message' }] },
      { action: 'log', message: 'Message sent!' }
    ]
  }
};
